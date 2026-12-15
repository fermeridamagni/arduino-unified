import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { BoardConfigStore } from "../boards/config-store";
import type { BoardDiscoveryService, DetectedPort } from "../boards/discovery";
import type { BoardSelector } from "../boards/selector";
import type { ArduinoCliConfig } from "../config/cli-config";
import type { EnvironmentSyncService } from "../environment/environment-sync";
import type { LibraryManager } from "../libraries/manager";
import type { SketchService } from "../sketches/sketch-service";
import type { ExtensionStateStore } from "../state/extension-state";
import { ActionsTreeProvider } from "./actions-tree";
import { DevicesTreeProvider, type DeviceTreeNode } from "./devices-tree";
import { ExamplesTreeProvider, type ExampleTreeNode } from "./examples-tree";
import { WorkspaceTreeProvider } from "./workspace-tree";

export interface SidebarDependencies {
  boardSelector: BoardSelector;
  cliConfig: ArduinoCliConfig;
  configStore: BoardConfigStore;
  discovery: BoardDiscoveryService;
  environmentSync?: EnvironmentSyncService;
  libraryManager: LibraryManager;
  sketchService: SketchService;
  stateStore: ExtensionStateStore;
}

/**
 * Finds the main `.ino` file inside an example sketch directory.
 */
async function findExampleMainFile(exampleDir: string): Promise<string | null> {
  const folderName = path.basename(exampleDir);
  const preferred = path.join(exampleDir, `${folderName}.ino`);
  const exists = await fs.promises
    .access(preferred, fs.constants.F_OK)
    .then(() => true)
    .catch(() => false);
  if (exists) {
    return preferred;
  }
  try {
    const entries = await fs.promises.readdir(exampleDir);
    const ino = entries.find((e) => e.toLowerCase().endsWith(".ino"));
    return ino ? path.join(exampleDir, ino) : null;
  } catch {
    return null;
  }
}

/**
 * Registers all four Arduino Unified Activity Bar views and sidebar helper commands.
 */
export function registerSidebarViews(
  context: vscode.ExtensionContext,
  deps: SidebarDependencies
): void {
  const workspaceTree = new WorkspaceTreeProvider(
    deps.boardSelector,
    deps.configStore,
    deps.discovery,
    deps.stateStore,
    deps.environmentSync
  );
  const actionsTree = new ActionsTreeProvider(deps.stateStore);
  const examplesTree = new ExamplesTreeProvider(
    deps.libraryManager,
    deps.boardSelector,
    deps.cliConfig,
    deps.stateStore
  );
  const devicesTree = new DevicesTreeProvider(
    deps.discovery,
    deps.boardSelector
  );

  context.subscriptions.push(
    workspaceTree,
    actionsTree,
    examplesTree,
    devicesTree,
    vscode.window.registerTreeDataProvider(
      "arduinoUnified.workspaceView",
      workspaceTree
    ),
    vscode.window.registerTreeDataProvider(
      "arduinoUnified.actionsView",
      actionsTree
    ),
    vscode.window.registerTreeDataProvider(
      "arduinoUnified.examplesView",
      examplesTree
    ),
    vscode.window.registerTreeDataProvider(
      "arduinoUnified.devicesView",
      devicesTree
    )
  );

  const openExampleInCopy = async (
    exampleDir: string,
    exampleName: string
  ): Promise<void> => {
    const baseDir =
      deps.cliConfig.getDefaultSketchbookDir() ||
      path.join(os.tmpdir(), "arduino-unified-examples");
    const targetName = await vscode.window.showInputBox({
      prompt: "New editable sketch name (prevents editing installed libraries)",
      value: `${exampleName}_copy`,
    });
    if (!targetName?.trim()) {
      return;
    }
    const mainFile = await deps.sketchService.copySketch(
      exampleDir,
      baseDir,
      targetName.trim()
    );
    const doc = await vscode.workspace.openTextDocument(mainFile);
    await vscode.window.showTextDocument(doc);
  };

  const openExamplePreview = async (exampleDir: string): Promise<void> => {
    const mainFile = await findExampleMainFile(exampleDir);
    if (!mainFile) {
      await vscode.window.showErrorMessage(
        `No .ino sketch file found in ${exampleDir}.`
      );
      return;
    }
    const doc = await vscode.workspace.openTextDocument(mainFile);
    await vscode.window.showTextDocument(doc, { preview: true });
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("arduinoUnified.refreshSidebar", () => {
      workspaceTree.refresh();
      actionsTree.refresh();
      examplesTree.refresh();
      devicesTree.refresh();
    }),
    vscode.commands.registerCommand(
      "arduinoUnified.openExample",
      async (exampleDir?: string, label?: string) => {
        if (!exampleDir) {
          return;
        }
        const exampleName = label ?? path.basename(exampleDir);
        const choice = await vscode.window.showQuickPick(
          [
            {
              label: "$(files) Copy to New Editable Sketch",
              description: "Recommended — keeps installed library unmodified",
              action: "copy",
            },
            {
              label: "$(eye) Open Preview",
              description: exampleDir,
              action: "preview",
            },
          ],
          { placeHolder: `Open Example: ${exampleName}` }
        );
        if (choice?.action === "copy") {
          await openExampleInCopy(exampleDir, exampleName);
        } else if (choice?.action === "preview") {
          await openExamplePreview(exampleDir);
        }
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.copyExampleToSketch",
      async (node?: ExampleTreeNode) => {
        if (node?.exampleDir) {
          await openExampleInCopy(node.exampleDir, node.label);
        }
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.selectDeviceFromTree",
      async (portOrNode?: DetectedPort | DeviceTreeNode) => {
        const port =
          portOrNode && "port" in portOrNode ? portOrNode.port : portOrNode;
        if (!port) {
          return;
        }
        if (port.boards.length > 0) {
          deps.boardSelector.selectBoard(port.boards[0]);
        }
        deps.boardSelector.selectPort(port);
        await vscode.window.showInformationMessage(
          `Selected ${port.boards[0]?.name ?? "port"} @ ${port.address}`
        );
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.openMonitorForDevice",
      async (node?: DeviceTreeNode) => {
        if (node?.port) {
          if (node.port.boards.length > 0) {
            deps.boardSelector.selectBoard(node.port.boards[0]);
          }
          deps.boardSelector.selectPort(node.port);
        }
        await vscode.commands.executeCommand(
          "arduinoUnified.openSerialMonitor"
        );
      }
    )
  );
}
