import * as path from "node:path";
import * as vscode from "vscode";
import type { BoardConfigStore } from "../boards/config-store";
import type { BoardDiscoveryService } from "../boards/discovery";
import type { BoardSelector } from "../boards/selector";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { ArduinoSettings } from "../config/settings";
import type { ArduinoLanguageServer } from "../language/server";
import {
  ensureSketchMainFile,
  resolveActiveSketchDir,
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
  const secrets = context.secrets;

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
        stateStore,
        secrets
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
          stateStore,
          secrets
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
        outputChannel,
        stateStore,
        secrets
      )
    )
  );
}

/**
 * Upload result for AI tools and task providers.
 */
export interface UploadResult {
  errors?: Array<{ file: string; line: number; message: string }>;
  success: boolean;
  updatedPortAddress?: string;
}

/**
 * Queries `SupportedUserFields` for the target board/protocol (e.g., Wi-Fi OTA
 * password) and resolves values from VS Code SecretStorage or user prompts.
 * Returns `null` if the user cancels a required prompt.
 */
export async function resolveUploadUserFields(
  client: ArduinoGrpcClient,
  fqbn: string,
  port: { address: string; protocol: string },
  secrets?: vscode.SecretStorage
): Promise<Record<string, string> | null> {
  if (typeof client.supportedUserFields !== "function") {
    return {};
  }

  let fields: Array<{
    label: string;
    name: string;
    secret: boolean;
    toolId: string;
  }>;
  try {
    const response = await client.supportedUserFields(fqbn, port.protocol);
    fields = response.userFields ?? [];
  } catch {
    return {};
  }

  if (fields.length === 0) {
    return {};
  }

  const values: Record<string, string> = {};
  for (const field of fields) {
    const secretKey = `arduinoUnified.uploadField:${port.protocol}:${port.address}:${field.toolId}:${field.name}`;
    const cached = secrets ? await secrets.get(secretKey) : undefined;
    if (cached !== undefined && cached !== "") {
      values[field.name] = cached;
      continue;
    }

    const entered = await vscode.window.showInputBox({
      prompt: `${field.label} (${port.address})`,
      password: field.secret,
      ignoreFocusOut: true,
    });

    if (entered === undefined) {
      return null;
    }

    values[field.name] = entered;
    if (secrets && entered) {
      await secrets.store(secretKey, entered);
    }
  }

  return values;
}

/**
 * Applies `UploadResult.updatedUploadPort` to `BoardSelector` when native-USB
 * boards re-enumerate onto a different port address after upload.
 */
function applyUpdatedUploadPort(
  uploadResponse: Record<string, unknown>,
  selector: BoardSelector,
  outputChannel: vscode.OutputChannel
): string | undefined {
  const updatedPort = (uploadResponse.updatedUploadPort ??
    uploadResponse.updated_upload_port) as
    | {
        address?: string;
        hardwareId?: string;
        label?: string;
        properties?: Record<string, string>;
        protocol?: string;
        protocolLabel?: string;
      }
    | undefined;

  if (!updatedPort?.address) {
    return undefined;
  }

  const current = selector.getSelection();
  if (updatedPort.address !== current.portAddress) {
    outputChannel.appendLine(
      `[Upload] Board re-enumerated on port ${updatedPort.address}`
    );
    selector.selectPort({
      address: updatedPort.address,
      protocol: updatedPort.protocol ?? current.port?.protocol ?? "serial",
      protocolLabel:
        updatedPort.protocolLabel ??
        updatedPort.label ??
        current.port?.protocolLabel ??
        "Serial Port",
      hardwareId: updatedPort.hardwareId ?? current.port?.hardwareId ?? "",
      properties: updatedPort.properties ?? current.port?.properties ?? {},
      boards: current.board ? [current.board] : (current.port?.boards ?? []),
    });
  }

  return updatedPort.address;
}

/**
 * Uploads the current sketch to the selected board with exclusive locking,
 * OTA user-field authentication, and post-upload port re-enumeration support.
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
  stateStore?: ExtensionStateStore,
  secrets?: vscode.SecretStorage,
  options?: { sketchPathOverride?: string }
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

  const sketchPath =
    options?.sketchPathOverride ??
    (await resolveActiveSketchDir({
      currentSketchDir: languageServer?.getCurrentSketchDir(),
    })) ??
    getSketchPath();
  if (!sketchPath) {
    await vscode.window.showErrorMessage(
      "No sketch file open. Open an .ino file first."
    );
    return null;
  }

  const sketchValidation = await ensureSketchMainFile(sketchPath, "upload");
  if (!sketchValidation) {
    return null;
  }

  const sketchDir = sketchValidation.sketchDir;
  const fqbn = configStore.getFqbnWithOptions(selection.fqbn ?? "");
  const port = {
    address: selection.port?.address ?? selection.portAddress ?? "",
    protocol: selection.port?.protocol ?? "serial",
  };

  const executeUpload = async (): Promise<UploadResult | null> => {
    // Auto-verify (compile) before upload if enabled (skip nested exclusive lock)
    if (settings.uploadAutoVerify) {
      const compileResult = await compileSketch(
        client,
        selector,
        configStore,
        settings,
        outputChannel,
        diagnosticCollection,
        languageServer,
        { skipExclusiveLock: true, sketchPathOverride: sketchDir },
        stateStore
      );
      if (!compileResult?.success) {
        return null;
      }
    }

    const userFields = await resolveUploadUserFields(
      client,
      fqbn,
      port,
      secrets
    );
    if (userFields === null) {
      return null;
    }

    outputChannel.show(true);
    outputChannel.appendLine("");
    outputChannel.appendLine("─".repeat(60));
    outputChannel.appendLine(`Uploading sketch: ${sketchDir}`);
    outputChannel.appendLine(
      `Board: ${selection.board?.name ?? fqbn} @ ${port.address}`
    );
    outputChannel.appendLine("─".repeat(60));

    discovery.pause();
    vscode.commands.executeCommand("arduinoUnified.monitor.pause");

    try {
      let updatedPortAddress: string | undefined;
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Uploading to ${selection.board?.name ?? fqbn}...`,
          cancellable: true,
        },
        async (progress, token) => {
          const abortController = new AbortController();
          const cancelSub = token.onCancellationRequested(() => {
            abortController.abort();
          });
          progress.report({ message: "Uploading..." });

          try {
            const uploadRes = await client.upload(
              {
                sketchPath: sketchDir,
                fqbn,
                port,
                verbose: settings.uploadVerbose,
                verify: settings.uploadVerify,
                userFields,
                signal: abortController.signal,
              },
              (data) => {
                const msg = data as { type: string; text: string };
                if (msg.type === "stdout" || msg.type === "stderr") {
                  outputChannel.append(msg.text);
                }
              }
            );

            updatedPortAddress = applyUpdatedUploadPort(
              uploadRes,
              selector,
              outputChannel
            );
            outputChannel.appendLine("");
            outputChannel.appendLine("✅ Upload successful");
            progress.report({ message: "Done!" });
          } finally {
            cancelSub.dispose();
          }
        }
      );

      await vscode.window.showInformationMessage("Upload successful!");
      return { success: true, updatedPortAddress };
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
      try {
        discovery.resume(client);
      } catch {
        // Ignore discovery resume failure so upload result is preserved
      }
      vscode.commands.executeCommand("arduinoUnified.monitor.resume");
    }
  };

  try {
    if (stateStore) {
      return await stateStore.runExclusiveOperation(
        "uploading",
        path.basename(sketchDir),
        executeUpload
      );
    }
    return await executeUpload();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await vscode.window.showWarningMessage(message);
    return null;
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
  stateStore?: ExtensionStateStore,
  secrets?: vscode.SecretStorage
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

  let programmer = configStore.getProgrammer(selection.fqbn ?? "");
  if (!programmer) {
    programmer = await promptForProgrammer(client, selection.fqbn ?? "");
    if (!programmer) {
      return;
    }
    await configStore.setProgrammer(selection.fqbn ?? "", programmer);
  }

  const sketchPath =
    (await resolveActiveSketchDir({
      currentSketchDir: languageServer?.getCurrentSketchDir(),
    })) ?? getSketchPath();
  if (!sketchPath) {
    await vscode.window.showErrorMessage("No sketch file open.");
    return;
  }

  const sketchValidation = await ensureSketchMainFile(sketchPath, "upload");
  if (!sketchValidation) {
    return;
  }

  const fqbn = configStore.getFqbnWithOptions(selection.fqbn ?? "");
  const sketchDir = sketchValidation.sketchDir;
  const port = {
    address: selection.portAddress ?? "",
    protocol: selection.port?.protocol ?? "serial",
  };

  const execute = async (): Promise<void> => {
    if (settings.uploadAutoVerify) {
      const compileResult = await compileSketch(
        client,
        selector,
        configStore,
        settings,
        outputChannel,
        diagnosticCollection,
        languageServer,
        { skipExclusiveLock: true, sketchPathOverride: sketchDir },
        stateStore
      );
      if (!compileResult?.success) {
        return;
      }
    }

    const userFields = await resolveUploadUserFields(
      client,
      fqbn,
      port,
      secrets
    );
    if (userFields === null) {
      return;
    }

    outputChannel.show(true);
    outputChannel.appendLine(`Uploading using programmer: ${programmer}`);

    discovery.pause();
    vscode.commands.executeCommand("arduinoUnified.monitor.pause");

    try {
      await client.uploadUsingProgrammer(
        {
          sketchPath: sketchDir,
          fqbn,
          port,
          programmer: programmer ?? "",
          verbose: settings.uploadVerbose,
          verify: settings.uploadVerify,
          userFields,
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
      try {
        discovery.resume(client);
      } catch {
        // Ignore discovery resume failure so upload result is preserved
      }
      vscode.commands.executeCommand("arduinoUnified.monitor.resume");
    }
  };

  try {
    if (stateStore) {
      await stateStore.runExclusiveOperation(
        "uploading",
        path.basename(sketchDir),
        execute
      );
    } else {
      await execute();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await vscode.window.showWarningMessage(message);
  }
}

/**
 * Burns bootloader to the selected board under exclusive locking.
 */
async function burnBootloader(
  client: ArduinoGrpcClient,
  selector: BoardSelector,
  configStore: BoardConfigStore,
  settings: ArduinoSettings,
  discovery: BoardDiscoveryService,
  outputChannel: vscode.OutputChannel,
  stateStore?: ExtensionStateStore,
  secrets?: vscode.SecretStorage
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
  const port = {
    address: selection.portAddress,
    protocol: selection.port?.protocol ?? "serial",
  };

  const execute = async (): Promise<void> => {
    const userFields = await resolveUploadUserFields(
      client,
      fqbn,
      port,
      secrets
    );
    if (userFields === null) {
      return;
    }

    outputChannel.show(true);
    outputChannel.appendLine(
      `Burning bootloader to ${selection.board?.name ?? fqbn}...`
    );

    discovery.pause();
    vscode.commands.executeCommand("arduinoUnified.monitor.pause");

    try {
      await client.burnBootloader(
        {
          fqbn,
          port,
          programmer: programmer ?? "",
          verbose: settings.uploadVerbose,
          userFields,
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
      await vscode.window.showErrorMessage(
        `Burn bootloader failed: ${message}`
      );
    } finally {
      try {
        discovery.resume(client);
      } catch {
        // Ignore discovery resume failure so upload result is preserved
      }
      vscode.commands.executeCommand("arduinoUnified.monitor.resume");
    }
  };

  try {
    if (stateStore) {
      await stateStore.runExclusiveOperation("uploading", fqbn, execute);
    } else {
      await execute();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await vscode.window.showWarningMessage(message);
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

export { uploadSketch };
