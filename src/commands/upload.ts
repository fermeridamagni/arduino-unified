import * as vscode from "vscode";
import type { BoardConfigStore } from "../boards/config-store";
import type { BoardDiscoveryService } from "../boards/discovery";
import type { BoardSelector } from "../boards/selector";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { ArduinoSettings } from "../config/settings";
import type { ArduinoLanguageServer } from "../language/server";
import {
  ensureSketchMainFile,
  validateBoardAndPortSelection,
} from "../sketches/sketch-service";
import {
  type ExtensionStateStore,
  formatFriendlyError,
} from "../state/extension-state";
import { compileSketch, getSketchPath } from "./compile";

/**
 * Registers upload-related commands.
 */
export function registerUploadCommands(
  context: vscode.ExtensionContext,
  client: ArduinoGrpcClient,
  selector: BoardSelector,
  configStore: BoardConfigStore,
  settings: ArduinoSettings,
  discovery: BoardDiscoveryService,
  outputChannel: vscode.OutputChannel,
  diagnosticCollection: vscode.DiagnosticCollection,
  languageServer?: ArduinoLanguageServer,
  stateStore?: ExtensionStateStore
): void {
  // Arduino: Upload Sketch
  context.subscriptions.push(
    vscode.commands.registerCommand("arduinoUnified.upload", () =>
      uploadSketch(
        client,
        selector,
        configStore,
        settings,
        discovery,
        outputChannel,
        diagnosticCollection,
        languageServer,
        stateStore
      )
    )
  );

  // Arduino: Upload Using Programmer
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "arduinoUnified.uploadUsingProgrammer",
      () =>
        uploadUsingProgrammer(
          client,
          selector,
          configStore,
          settings,
          discovery,
          outputChannel,
          diagnosticCollection,
          languageServer,
          stateStore
        )
    )
  );

  // Arduino: Burn Bootloader
  context.subscriptions.push(
    vscode.commands.registerCommand("arduinoUnified.burnBootloader", () =>
      burnBootloader(
        client,
        selector,
        configStore,
        settings,
        discovery,
        outputChannel
      )
    )
  );
}

/**
 * Upload result for AI tools.
 */
interface UploadResult {
  errors?: Array<{ file: string; line: number; message: string }>;
  success: boolean;
}

/**
 * Uploads the current sketch to the selected board.
 */
async function uploadSketch(
  client: ArduinoGrpcClient,
  selector: BoardSelector,
  configStore: BoardConfigStore,
  settings: ArduinoSettings,
  discovery: BoardDiscoveryService,
  outputChannel: vscode.OutputChannel,
  diagnosticCollection: vscode.DiagnosticCollection,
  languageServer?: ArduinoLanguageServer,
  stateStore?: ExtensionStateStore
): Promise<UploadResult | null> {
  if (stateStore) {
    try {
      await stateStore.waitUntilCliReady();
    } catch (error) {
      const friendly = formatFriendlyError(error);
      await vscode.window.showErrorMessage(friendly.message);
      return null;
    }
  }
  const selection = selector.getSelection();

  if (
    !(await validateBoardAndPortSelection(selection, { requirePort: true }))
  ) {
    return null;
  }

  const sketchPath = getSketchPath();
  if (!sketchPath) {
    await vscode.window.showErrorMessage(
      "No sketch file open. Open an .ino file first."
    );
    return null;
  }

  // Auto-verify (compile) before upload if enabled
  if (settings.uploadAutoVerify) {
    const compileResult = await compileSketch(
      client,
      selector,
      configStore,
      settings,
      outputChannel,
      diagnosticCollection,
      languageServer,
      undefined,
      stateStore
    );
    if (!compileResult?.success) {
      return null; // Compile failed, abort upload
    }
  }

  const sketchValidation = await ensureSketchMainFile(sketchPath, "upload");
  if (!sketchValidation) {
    return null;
  }

  const fqbn = configStore.getFqbnWithOptions(selection.fqbn ?? "");
  const port = selection.port;
  const sketchDir = sketchValidation.sketchDir;

  outputChannel.show(true);
  outputChannel.appendLine("");
  outputChannel.appendLine("─".repeat(60));
  outputChannel.appendLine(`Uploading sketch: ${sketchDir}`);
  outputChannel.appendLine(
    `Board: ${selection.board?.name ?? fqbn} @ ${selection.portAddress}`
  );
  outputChannel.appendLine("─".repeat(60));

  // Pause board discovery during upload
  discovery.pause();

  // Emit event to pause serial monitor
  vscode.commands.executeCommand("arduinoUnified.monitor.pause");

  try {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Uploading to ${selection.board?.name ?? fqbn}...`,
        cancellable: false,
      },
      async (progress) => {
        progress.report({ message: "Uploading..." });

        await client.upload(
          {
            sketchPath: sketchDir,
            fqbn,
            port: {
              address: port?.address ?? selection.portAddress ?? "",
              protocol: port?.protocol ?? "serial",
            },
            verbose: settings.uploadVerbose,
            verify: settings.uploadVerify,
          },
          (data) => {
            const msg = data as { type: string; text: string };
            if (msg.type === "stdout" || msg.type === "stderr") {
              outputChannel.append(msg.text);
            }
          }
        );

        outputChannel.appendLine("");
        outputChannel.appendLine("✅ Upload successful");
        progress.report({ message: "Done!" });
      }
    );

    await vscode.window.showInformationMessage("Upload successful!");
    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    outputChannel.appendLine("");
    outputChannel.appendLine(`❌ Upload failed: ${message}`);
    await vscode.window.showErrorMessage(`Upload failed: ${message}`);
    return {
      success: false,
      errors: [{ file: "", line: 0, message }],
    };
  } finally {
    // Resume board discovery
    discovery.resume(client);
    // Resume serial monitor
    vscode.commands.executeCommand("arduinoUnified.monitor.resume");
  }
}

/**
 * Uploads using a programmer (bypassing bootloader).
 */
async function uploadUsingProgrammer(
  client: ArduinoGrpcClient,
  selector: BoardSelector,
  configStore: BoardConfigStore,
  settings: ArduinoSettings,
  discovery: BoardDiscoveryService,
  outputChannel: vscode.OutputChannel,
  diagnosticCollection: vscode.DiagnosticCollection,
  languageServer?: ArduinoLanguageServer,
  stateStore?: ExtensionStateStore
): Promise<void> {
  if (stateStore) {
    try {
      await stateStore.waitUntilCliReady();
    } catch (error) {
      const friendly = formatFriendlyError(error);
      await vscode.window.showErrorMessage(friendly.message);
      return;
    }
  }
  const selection = selector.getSelection();

  if (
    !(await validateBoardAndPortSelection(selection, { requirePort: true }))
  ) {
    return;
  }

  // Get or prompt for programmer
  let programmer = configStore.getProgrammer(selection.fqbn ?? "");
  if (!programmer) {
    programmer = await promptForProgrammer(client, selection.fqbn ?? "");
    if (!programmer) {
      return;
    }
    await configStore.setProgrammer(selection.fqbn ?? "", programmer);
  }

  const sketchPath = getSketchPath();
  if (!sketchPath) {
    await vscode.window.showErrorMessage("No sketch file open.");
    return;
  }

  // Auto-compile if needed
  if (settings.uploadAutoVerify) {
    const compileResult = await compileSketch(
      client,
      selector,
      configStore,
      settings,
      outputChannel,
      diagnosticCollection,
      languageServer,
      undefined,
      stateStore
    );
    if (!compileResult?.success) {
      return;
    }
  }

  const sketchValidation = await ensureSketchMainFile(sketchPath, "upload");
  if (!sketchValidation) {
    return;
  }

  const fqbn = configStore.getFqbnWithOptions(selection.fqbn ?? "");
  const sketchDir = sketchValidation.sketchDir;

  outputChannel.show(true);
  outputChannel.appendLine(`Uploading using programmer: ${programmer}`);

  discovery.pause();

  try {
    await client.uploadUsingProgrammer(
      {
        sketchPath: sketchDir,
        fqbn,
        port: {
          address: selection.portAddress ?? "",
          protocol: selection.port?.protocol ?? "serial",
        },
        programmer,
        verbose: settings.uploadVerbose,
        verify: settings.uploadVerify,
      },
      (data) => {
        const msg = data as { type?: string; text?: string };
        if (msg.text) {
          outputChannel.append(msg.text);
        }
      }
    );

    outputChannel.appendLine("✅ Upload using programmer successful");
    await vscode.window.showInformationMessage(
      "Upload using programmer successful!"
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    outputChannel.appendLine(`❌ Upload failed: ${message}`);
    await vscode.window.showErrorMessage(`Upload failed: ${message}`);
  } finally {
    discovery.resume(client);
  }
}

/**
 * Burns bootloader to the selected board.
 */
async function burnBootloader(
  client: ArduinoGrpcClient,
  selector: BoardSelector,
  configStore: BoardConfigStore,
  settings: ArduinoSettings,
  discovery: BoardDiscoveryService,
  outputChannel: vscode.OutputChannel
): Promise<void> {
  const selection = selector.getSelection();

  if (
    !(await validateBoardAndPortSelection(selection, { requirePort: true }))
  ) {
    return;
  }

  let programmer = configStore.getProgrammer(selection.fqbn);
  if (!programmer) {
    programmer = await promptForProgrammer(client, selection.fqbn);
    if (!programmer) {
      return;
    }
    await configStore.setProgrammer(selection.fqbn, programmer);
  }

  const confirm = await vscode.window.showWarningMessage(
    "Burning the bootloader will erase the current sketch. Continue?",
    { modal: true },
    "Burn Bootloader"
  );

  if (confirm !== "Burn Bootloader") {
    return;
  }

  const fqbn = configStore.getFqbnWithOptions(selection.fqbn);

  outputChannel.show(true);
  outputChannel.appendLine(
    `Burning bootloader to ${selection.board?.name ?? fqbn}...`
  );

  discovery.pause();

  try {
    await client.burnBootloader(
      {
        fqbn,
        port: {
          address: selection.portAddress,
          protocol: selection.port?.protocol ?? "serial",
        },
        programmer,
        verbose: settings.uploadVerbose,
      },
      (data) => {
        outputChannel.appendLine(JSON.stringify(data));
      }
    );

    outputChannel.appendLine("✅ Bootloader burned successfully");
    await vscode.window.showInformationMessage(
      "Bootloader burned successfully!"
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    outputChannel.appendLine(`❌ Burn bootloader failed: ${message}`);
    await vscode.window.showErrorMessage(`Burn bootloader failed: ${message}`);
  } finally {
    discovery.resume(client);
  }
}

/**
 * Prompts the user to select a programmer from available options.
 */
async function promptForProgrammer(
  client: ArduinoGrpcClient,
  fqbn: string
): Promise<string | undefined> {
  try {
    const result = await client.listProgrammers(fqbn);
    const programmers = (result.programmers ?? []) as Array<{
      id: string;
      name: string;
      platform: string;
    }>;

    if (programmers.length === 0) {
      await vscode.window.showErrorMessage(
        "No programmers available for this board."
      );
      return undefined;
    }

    const items = programmers.map((p) => ({
      label: p.name,
      description: p.id,
      detail: p.platform,
      programmerId: p.id,
    }));

    const selected = await vscode.window.showQuickPick(items, {
      placeHolder: "Select Programmer",
    });

    return selected?.programmerId;
  } catch {
    await vscode.window.showErrorMessage("Failed to list programmers.");
    return undefined;
  }
}
