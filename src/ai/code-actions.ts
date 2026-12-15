import * as vscode from "vscode";
import type { LibraryManager } from "../libraries/manager";
import {
  type ExtensionStateStore,
  formatFriendlyError,
} from "../state/extension-state";

const MISSING_HEADER_PATTERNS = [
  /'([^']+\.(?:hpp|hxx|hh|h))'\s+file not found/i,
  /fatal error:\s*([^\s:]+\.(?:hpp|hxx|hh|h)):\s*No such file or directory/i,
  /No such file(?:\s+or directory)?:\s*['"]?([^\s'"]+\.(?:hpp|hxx|hh|h))['"]?/i,
];

const UNDECLARED_PIN_PATTERN = /'(\w+)' was not declared/;
const PIN_NAME_PATTERN = /^(LED_BUILTIN|A\d+|D\d+|\d+)$/;
const SETUP_FN_PATTERN = /void\s+setup\s*\(\s*\)\s*\{/;

/**
 * Extracts the missing header filename (e.g. `DHT.h`) from compiler or clangd diagnostics.
 */
export function extractMissingHeader(message: string): string | null {
  for (const pattern of MISSING_HEADER_PATTERNS) {
    const match = pattern.exec(message);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return null;
}

/**
 * Arduino-specific Code Action provider.
 * Provides quick fixes for missing library headers, undeclared pins, and AI explanations.
 */
export class ArduinoCodeActionProvider implements vscode.CodeActionProvider {
  static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix];

  provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range | vscode.Selection,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];

    for (const diagnostic of context.diagnostics) {
      // Accept diagnostics from both Arduino compiler and clangd/ALS
      const source = (diagnostic.source ?? "").toLowerCase();
      if (
        source &&
        source !== "arduino" &&
        !source.includes("clang") &&
        !source.includes("arduino")
      ) {
        continue;
      }

      // Fix: Missing header file -> Search & Install Library instead of duplicating #include
      const missingHeader = extractMissingHeader(diagnostic.message);
      if (missingHeader) {
        const installAction = new vscode.CodeAction(
          `Search & Install Library for <${missingHeader}>`,
          vscode.CodeActionKind.QuickFix
        );
        installAction.command = {
          command: "arduinoUnified.installLibraryForHeader",
          title: `Search & Install Library for <${missingHeader}>`,
          arguments: [missingHeader],
        };
        installAction.diagnostics = [diagnostic];
        installAction.isPreferred = true;
        actions.push(installAction);
      }

      // Fix: Suggest pinMode for undeclared pins
      const pinMatch = UNDECLARED_PIN_PATTERN.exec(diagnostic.message);
      if (pinMatch) {
        const varName = pinMatch[1];
        if (PIN_NAME_PATTERN.test(varName)) {
          const action = new vscode.CodeAction(
            `Add pinMode(${varName}, OUTPUT) in setup()`,
            vscode.CodeActionKind.QuickFix
          );

          const text = document.getText();
          const setupMatch = SETUP_FN_PATTERN.exec(text);

          if (setupMatch?.index !== undefined) {
            const insertPosition = document.positionAt(
              setupMatch.index + setupMatch[0].length
            );
            action.edit = new vscode.WorkspaceEdit();
            action.edit.insert(
              document.uri,
              insertPosition,
              `\n  pinMode(${varName}, OUTPUT);`
            );
          }

          action.diagnostics = [diagnostic];
          actions.push(action);
        }
      }

      // Offer: Explain with Copilot (only if Chat API is available)
      if (typeof vscode.chat?.createChatParticipant === "function") {
        const explainAction = new vscode.CodeAction(
          "$(sparkle) Explain Error with Copilot",
          vscode.CodeActionKind.QuickFix
        );
        explainAction.command = {
          command: "arduinoUnified.explainError",
          title: "Explain Error",
          arguments: [diagnostic.message, document.uri, range],
        };
        explainAction.diagnostics = [diagnostic];
        actions.push(explainAction);
      }
    }

    return actions;
  }
}

/**
 * Registers the Arduino code action provider and related commands.
 */
export function registerCodeActions(
  context: vscode.ExtensionContext,
  libraryManager?: LibraryManager,
  stateStore?: ExtensionStateStore
): void {
  // Register code action provider
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      { scheme: "file", pattern: "**/*.{ino,pde,cpp,c,h,hpp}" },
      new ArduinoCodeActionProvider(),
      {
        providedCodeActionKinds:
          ArduinoCodeActionProvider.providedCodeActionKinds,
      }
    )
  );

  // Register "Search & Install Library for Header" quick fix command
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "arduinoUnified.installLibraryForHeader",
      async (headerName?: string) => {
        if (!headerName) {
          await vscode.commands.executeCommand("arduinoUnified.installLibrary");
          return;
        }

        if (!libraryManager) {
          await vscode.commands.executeCommand("arduinoUnified.installLibrary");
          return;
        }

        if (stateStore) {
          try {
            await stateStore.waitUntilCliReady();
          } catch (error) {
            const friendly = formatFriendlyError(error);
            await vscode.window.showErrorMessage(friendly.message);
            return;
          }
        }

        const candidates = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Searching libraries providing <${headerName}>...`,
          },
          () => libraryManager.findLibrariesForHeader(headerName)
        );

        if (candidates.length === 0) {
          const action = await vscode.window.showInformationMessage(
            `No Arduino library found providing <${headerName}>.`,
            "Open Library Manager"
          );
          if (action === "Open Library Manager") {
            await vscode.commands.executeCommand(
              "arduinoUnified.installLibrary"
            );
          }
          return;
        }

        const normalizedHeader = headerName.toLowerCase();
        const items = candidates.map((lib) => {
          const isExact = (lib.providesIncludes ?? []).some(
            (inc) => inc.toLowerCase() === normalizedHeader
          );
          const status = lib.installed
            ? `Installed v${lib.installed.version}`
            : `v${lib.version}`;
          return {
            label: `${isExact ? "$(star-full) " : "$(library) "}${lib.name}`,
            description: `${status}${isExact ? " • exact header match" : ""}`,
            detail: lib.sentence || lib.author,
            lib,
          };
        });

        const selected = await vscode.window.showQuickPick(items, {
          placeHolder: `Install library providing <${headerName}>`,
          matchOnDescription: true,
          matchOnDetail: true,
        });

        if (!selected) {
          return;
        }

        if (selected.lib.installed) {
          await vscode.window.showInformationMessage(
            `Library "${selected.lib.name}" is already installed (v${selected.lib.installed.version}).`
          );
          return;
        }

        try {
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `Installing library ${selected.lib.name}...`,
            },
            async (progress) => {
              const doInstall = () =>
                libraryManager.install(selected.lib.name, undefined, (msg) => {
                  progress.report({ message: msg });
                });
              if (stateStore) {
                await stateStore.runExclusiveOperation(
                  "installing-library",
                  selected.lib.name,
                  doInstall
                );
              } else {
                await doInstall();
              }
            }
          );

          await vscode.window.showInformationMessage(
            `Installed library "${selected.lib.name}".`
          );
        } catch (error) {
          const friendly = formatFriendlyError(error);
          await vscode.window.showErrorMessage(
            `Failed to install "${selected.lib.name}": ${friendly.message}`
          );
        }
      }
    )
  );

  // Register the "Explain Error" command
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "arduinoUnified.explainError",
      async (
        errorMessage: string,
        _documentUri: vscode.Uri,
        _range: vscode.Range
      ) => {
        // Open Copilot chat with the error context
        const prompt = [
          "I got this Arduino compile error:",
          "",
          "```",
          errorMessage,
          "```",
          "",
          "Please explain what this error means and how to fix it.",
          "Keep the explanation beginner-friendly.",
        ].join("\n");

        // Try to use chat API, fallback to opening a new chat
        try {
          await vscode.commands.executeCommand(
            "workbench.panel.chat.view.copilot.focus"
          );
          await vscode.commands.executeCommand("workbench.action.chat.open", {
            query: `@arduino ${prompt}`,
          });
        } catch {
          await vscode.window.showInformationMessage(
            `Error: ${errorMessage}. Enable GitHub Copilot for AI-powered explanations.`
          );
        }
      }
    )
  );
}
