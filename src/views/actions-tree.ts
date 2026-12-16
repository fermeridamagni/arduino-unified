import * as vscode from "vscode";
import type { ExtensionStateStore } from "../state/extension-state";

export interface ActionTreeItemNode {
  command: string;
  description?: string;
  icon: string;
  id: string;
  label: string;
}

const STATIC_ACTIONS: readonly ActionTreeItemNode[] = [
  {
    id: "compile",
    label: "Compile / Verify Sketch",
    icon: "check",
    command: "arduinoUnified.compile",
  },
  {
    id: "upload",
    label: "Upload Sketch",
    icon: "arrow-up",
    command: "arduinoUnified.upload",
  },
  {
    id: "uploadProgrammer",
    label: "Upload Using Programmer",
    icon: "rocket",
    command: "arduinoUnified.uploadUsingProgrammer",
  },
  {
    id: "serialMonitor",
    label: "Open Serial Monitor",
    icon: "plug",
    command: "arduinoUnified.openSerialMonitor",
  },
  {
    id: "serialPlotter",
    label: "Open Serial Plotter",
    icon: "graph-line",
    command: "arduinoUnified.openSerialPlotter",
  },
  {
    id: "boardManager",
    label: "Board Manager",
    icon: "circuit-board",
    command: "arduinoUnified.installPlatform",
  },
  {
    id: "libraryManager",
    label: "Library Manager",
    icon: "library",
    command: "arduinoUnified.installLibrary",
  },
  {
    id: "syncEnvironment",
    label: "Check & Sync Environment",
    icon: "sync",
    command: "arduinoUnified.checkEnvironment",
  },
  {
    id: "snapshotEnvironment",
    label: "Save Environment (sketch.yaml)",
    icon: "save-all",
    command: "arduinoUnified.snapshotEnvironment",
  },
  {
    id: "debug",
    label: "Start Hardware Debugging",
    icon: "debug-alt",
    command: "arduinoUnified.startDebug",
  },
  {
    id: "configureAiAgents",
    label: "Configure AI Agents (MCP & Skills)",
    icon: "sparkle",
    command: "arduinoUnified.configureAiAgents",
  },
];

/**
 * TreeDataProvider for the "Quick Actions" sidebar view.
 */
export class ActionsTreeProvider
  implements vscode.TreeDataProvider<ActionTreeItemNode>, vscode.Disposable
{
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<
    ActionTreeItemNode | undefined
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly stateStore: ExtensionStateStore;
  private readonly subscription: vscode.Disposable;

  constructor(stateStore: ExtensionStateStore) {
    this.stateStore = stateStore;
    this.subscription = stateStore.onDidChangeState(() => this.refresh());
  }

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: ActionTreeItemNode): vscode.TreeItem {
    const item = new vscode.TreeItem(
      element.label,
      vscode.TreeItemCollapsibleState.None
    );
    item.description = element.description;
    item.iconPath = new vscode.ThemeIcon(element.icon);
    item.command = {
      command: element.command,
      title: element.label,
    };
    return item;
  }

  getChildren(): ActionTreeItemNode[] {
    const state = this.stateStore.getState();
    const busyKind =
      state.operation.kind === "idle" ? undefined : state.operation.kind;

    return STATIC_ACTIONS.map((action) => {
      if (busyKind && action.id === "compile" && busyKind === "compiling") {
        return { ...action, description: "Running..." };
      }
      if (busyKind && action.id === "upload" && busyKind === "uploading") {
        return { ...action, description: "Uploading..." };
      }
      if (
        action.id === "syncEnvironment" &&
        state.environment &&
        state.environment.missingCount > 0
      ) {
        return {
          ...action,
          description: `${state.environment.missingCount} missing`,
        };
      }
      return action;
    });
  }

  dispose(): void {
    this.subscription.dispose();
    this._onDidChangeTreeData.dispose();
  }
}
