import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import type { ArduinoSettings } from "../config/settings";

const execFileAsync = promisify(execFile);

/**
 * Default Arduino clang-format style configuration.
 */
const DEFAULT_CLANG_FORMAT_STYLE = JSON.stringify({
  BasedOnStyle: "LLVM",
  IndentWidth: 2,
  TabWidth: 2,
  UseTab: "Never",
  BreakBeforeBraces: "Attach",
  AllowShortIfStatementsOnASingleLine: true,
  IndentCaseLabels: true,
  ColumnLimit: 0,
});

/**
 * Document selector for fallback clang-format formatting of Arduino sketches.
 */
const FORMATTER_SELECTOR: vscode.DocumentSelector = [
  { scheme: "file", pattern: "**/*.ino" },
  { scheme: "file", pattern: "**/*.pde" },
];

/**
 * ArduinoFormatter provides clang-format based code formatting
 * for .ino and .pde files when Arduino Language Server is not running.
 *
 * When ALS is active, this provider unregisters itself so VS Code delegates
 * formatting directly to ALS's `DocumentFormattingProvider` without hitting a
 * multi-provider conflict where returning `[]` would suppress formatting.
 */
export class ArduinoFormatter
  implements vscode.DocumentFormattingEditProvider, vscode.Disposable
{
  private readonly outputChannel: vscode.OutputChannel;
  private readonly settings: ArduinoSettings;
  private readonly storagePath?: string;
  private readonly isLanguageServerRunning?: () => boolean;
  private providerRegistration: vscode.Disposable | null = null;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    outputChannel: vscode.OutputChannel,
    settings: ArduinoSettings,
    storagePath?: string,
    isLanguageServerRunning?: () => boolean,
    onDidChangeLanguageServerRunning?: vscode.Event<boolean>
  ) {
    this.outputChannel = outputChannel;
    this.settings = settings;
    this.storagePath = storagePath;
    this.isLanguageServerRunning = isLanguageServerRunning;

    // Register fallback formatter only while ALS is not active.
    this.syncProviderRegistration(Boolean(isLanguageServerRunning?.()));

    if (onDidChangeLanguageServerRunning) {
      this.disposables.push(
        onDidChangeLanguageServerRunning((running) => {
          this.syncProviderRegistration(running);
        })
      );
    }
  }

  /**
   * Returns true if the fallback formatting provider is currently registered.
   */
  isFallbackRegistered(): boolean {
    return this.providerRegistration !== null;
  }

  /**
   * Dynamically registers or unregisters the fallback formatting provider so
   * it never competes with ALS when the language server is active.
   */
  private syncProviderRegistration(languageServerRunning: boolean): void {
    if (languageServerRunning) {
      if (this.providerRegistration) {
        this.providerRegistration.dispose();
        this.providerRegistration = null;
      }
      return;
    }

    if (!this.providerRegistration) {
      this.providerRegistration =
        vscode.languages.registerDocumentFormattingEditProvider(
          FORMATTER_SELECTOR,
          this
        );
    }
  }

  /**
   * Provides formatting edits for the entire document.
   */
  async provideDocumentFormattingEdits(
    document: vscode.TextDocument,
    options: vscode.FormattingOptions
  ): Promise<vscode.TextEdit[]> {
    if (this.isLanguageServerRunning?.()) {
      this.outputChannel.appendLine(
        "[Formatter] Arduino Language Server is running; formatting handled by language server."
      );
      return [];
    }

    const clangFormatPath = await this.findClangFormat();

    if (!clangFormatPath) {
      this.outputChannel.appendLine(
        "[Formatter] clang-format not found. Install it or set the path in settings."
      );
      return [];
    }

    try {
      const originalText = document.getText();
      const stylePath = await this.findStyleFile(document.uri);

      const args = [`--assume-filename=${document.fileName}`];

      if (stylePath) {
        args.push(`--style=file:${stylePath}`);
      } else {
        args.push(`--style=${DEFAULT_CLANG_FORMAT_STYLE}`);
      }

      // Single child process execution with stdin streaming
      const formatted = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          clangFormatPath,
          args,
          { encoding: "utf8", maxBuffer: 10 * 1024 * 1024, timeout: 10_000 },
          (error, stdout) => {
            if (error) {
              reject(error);
            } else {
              resolve(stdout);
            }
          }
        );

        if (child.stdin) {
          child.stdin.write(originalText);
          child.stdin.end();
        }
      });

      if (formatted === originalText) {
        return [];
      }

      const fullRange = new vscode.Range(
        document.positionAt(0),
        document.positionAt(originalText.length)
      );

      return [vscode.TextEdit.replace(fullRange, formatted)];
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.outputChannel.appendLine(`[Formatter] Error: ${message}`);
      return [];
    }
  }

  /**
   * Helper to check file existence asynchronously.
   */
  private async fileExists(filePath: string): Promise<boolean> {
    try {
      await fs.promises.access(filePath, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Finds the clang-format binary.
   * Checks: settings path → storage bin → system PATH → common locations
   */
  private async findClangFormat(): Promise<string | null> {
    // Check user setting
    const settingsPath = this.settings.formatterPath;
    if (settingsPath && (await this.fileExists(settingsPath))) {
      return settingsPath;
    }

    // Check managed storage bin (e.g. extracted from clangd release)
    if (this.storagePath) {
      const binName =
        process.platform === "win32" ? "clang-format.exe" : "clang-format";
      const managedPath = path.join(this.storagePath, "bin", binName);
      if (await this.fileExists(managedPath)) {
        return managedPath;
      }
    }

    // Check system PATH using platform-appropriate lookup tool
    const cmd = process.platform === "win32" ? "where" : "which";
    try {
      const { stdout } = await execFileAsync(cmd, ["clang-format"]);
      const systemPath = stdout.trim().split(/\r?\n/)[0];
      if (systemPath && (await this.fileExists(systemPath))) {
        return systemPath;
      }
    } catch {
      // Not in PATH
    }

    // Check common locations
    const commonPaths = [
      "/usr/bin/clang-format",
      "/usr/local/bin/clang-format",
      "/opt/homebrew/bin/clang-format",
    ];

    for (const p of commonPaths) {
      if (await this.fileExists(p)) {
        return p;
      }
    }

    return null;
  }

  /**
   * Searches for a .clang-format style file in the project hierarchy.
   * Search order: sketch folder → parent dirs → null (use default)
   */
  private async findStyleFile(documentUri: vscode.Uri): Promise<string | null> {
    let dir = path.dirname(documentUri.fsPath);

    // Walk up directory tree looking for .clang-format
    for (let i = 0; i < 10; i++) {
      const stylePath = path.join(dir, ".clang-format");
      if (await this.fileExists(stylePath)) {
        return stylePath;
      }

      const parent = path.dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }

    return null;
  }

  /**
   * Disposes resources.
   */
  dispose(): void {
    if (this.providerRegistration) {
      this.providerRegistration.dispose();
      this.providerRegistration = null;
    }
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
