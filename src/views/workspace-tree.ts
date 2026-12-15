import * as path from "node:path";
import * as vscode from "vscode";
import {
  type BoardConfigStore,
  stripFqbnOptions,
} from "../boards/config-store";
import type { BoardDiscoveryService } from "../boards/discovery";
import type { BoardSelector } from "../boards/selector";
import type { EnvironmentSyncService } from "../environment/environment-sync";
import { resolveActiveSketchDir } from "../sketches/sketch-service";
import type { ExtensionStateStore } from "../state/extension-state";

export interface WorkspaceTreeItemNode {
  command?: vscode.Command;
  contextValue?: string;
  description?: string;
  icon?: string;
  id: string;
  kind:
    | "sketch"
    | "profile"
    | "environment"
    | "board"
    | "port"
    | "options-group"
    | "option-item"
    | "programmer"
    | "memory-group"
    | "memory-item";
  label: string;
  tooltip?: string;
}

/**
 * Formats a compact visual progress bar for Flash/RAM utilization (e.g. `████░░░░ 52%`).
 */
export function formatMemoryGauge(used: number, max: number): string {
  if (max <= 0) {
    return `${used} B`;
  }
  const percent = Math.min(100, Math.round((used / max) * 100));
  const filled = Math.round(percent / 12.5);
  const bar = `${"█".repeat(filled)}${"░".repeat(Math.max(0, 8 - filled))}`;
  const usedKb = (used / 1024).toFixed(1);
  const maxKb = (max / 1024).toFixed(0);
  return `${bar} ${percent}% (${usedKb}/${maxKb} KB)`;
}

/**
 * TreeDataProvider for the "Workspace & Target" view in the Arduino Unified Activity Bar.
 */
export class WorkspaceTreeProvider
  implements vscode.TreeDataProvider<WorkspaceTreeItemNode>, vscode.Disposable
{
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<
    WorkspaceTreeItemNode | undefined
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly boardSelector: BoardSelector;
  private readonly configStore: BoardConfigStore;
  private readonly stateStore: ExtensionStateStore;
  private readonly environmentSync?: EnvironmentSyncService;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    boardSelector: BoardSelector,
    configStore: BoardConfigStore,
    discovery: BoardDiscoveryService,
    stateStore: ExtensionStateStore,
    environmentSync?: EnvironmentSyncService
  ) {
    this.boardSelector = boardSelector;
    this.configStore = configStore;
    this.stateStore = stateStore;
    this.environmentSync = environmentSync;
    this.disposables.push(
      boardSelector.onDidChangeSelection(() => this.refresh()),
      configStore.onDidChangeConfig(() => this.refresh()),
      stateStore.onDidChangeState(() => this.refresh()),
      vscode.window.onDidChangeActiveTextEditor(() => this.refresh())
    );
    if (environmentSync) {
      this.disposables.push(
        environmentSync.onDidChangeAudit(() => this.refresh())
      );
    }
    const onDiscoveryChange = (): void => this.refresh();
    discovery.on("change", onDiscoveryChange);
    this.disposables.push(
      new vscode.Disposable(() => discovery.off("change", onDiscoveryChange))
    );
  }

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: WorkspaceTreeItemNode): vscode.TreeItem {
    const collapsible =
      element.kind === "options-group" || element.kind === "memory-group"
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None;

    const item = new vscode.TreeItem(element.label, collapsible);
    item.description = element.description;
    item.tooltip = element.tooltip ?? element.description ?? element.label;
    item.contextValue = element.contextValue ?? element.kind;
    if (element.icon) {
      item.iconPath = new vscode.ThemeIcon(element.icon);
    }
    if (element.command) {
      item.command = element.command;
    }
    return item;
  }

  async getChildren(
    element?: WorkspaceTreeItemNode
  ): Promise<WorkspaceTreeItemNode[]> {
    if (!element) {
      return this.getRootItems();
    }
    if (element.kind === "options-group") {
      return this.getBoardOptionItems();
    }
    if (element.kind === "memory-group") {
      return this.getMemoryItems();
    }
    return [];
  }

  private buildEnvironmentNodes(
    sketchDir: string | null
  ): WorkspaceTreeItemNode[] {
    const env = this.stateStore.getState().environment;
    const audit = this.environmentSync?.getLastAudit();

    if (!env?.hasManifest) {
      if (!sketchDir) {
        return [];
      }
      return [
        {
          id: "environment",
          kind: "environment",
          label: "Environment",
          description: "No sketch.yaml — click to snapshot",
          tooltip:
            "Save current board, options, platform & libraries to sketch.yaml",
          icon: "save-all",
          command: {
            command: "arduinoUnified.snapshotEnvironment",
            title: "Save Current Environment to sketch.yaml",
          },
        },
      ];
    }

    const hasMissing = env.missingCount > 0;
    return [
      {
        id: "profile",
        kind: "profile",
        label: "Profile",
        description: env.activeProfile ?? "sketch.yaml",
        tooltip: "Click to switch sketch.yaml build profile",
        icon: "layers",
        command: {
          command: "arduinoUnified.selectProfile",
          title: "Select Build Profile",
        },
      },
      {
        id: "environment",
        kind: "environment",
        contextValue: hasMissing ? "environmentMissing" : "environmentSynced",
        label: "Environment",
        description: hasMissing
          ? `${env.missingCount} missing — click to install`
          : "Synced",
        tooltip: hasMissing
          ? `Missing items: ${env.summary ?? audit?.missingItems.map((i) => i.label).join(", ")}`
          : "All boards, libraries, and settings in sketch.yaml are installed",
        icon: hasMissing ? "warning" : "pass-filled",
        command: {
          command: hasMissing
            ? "arduinoUnified.installMissingEnvironment"
            : "arduinoUnified.checkEnvironment",
          title: hasMissing
            ? "Install Missing Project Dependencies"
            : "Check Project Environment",
        },
      },
    ];
  }

  private async getRootItems(): Promise<WorkspaceTreeItemNode[]> {
    const items: WorkspaceTreeItemNode[] = [];
    const sketchDir = await resolveActiveSketchDir({});
    const selection = this.boardSelector.getSelection();
    const state = this.stateStore.getState();

    items.push({
      id: "sketch",
      kind: "sketch",
      label: "Sketch",
      description: sketchDir ? path.basename(sketchDir) : "None open",
      tooltip: sketchDir ?? "Open an .ino file to activate a sketch",
      icon: "file-code",
    });

    items.push(...this.buildEnvironmentNodes(sketchDir));

    items.push({
      id: "board",
      kind: "board",
      label: "Board",
      description: selection.board?.name ?? "Select Board...",
      tooltip: selection.fqbn
        ? this.configStore.getFqbnWithOptions(selection.fqbn)
        : "Click to select target board",
      icon: "circuit-board",
      command: {
        command: "arduinoUnified.selectBoard",
        title: "Select Board & Port",
      },
    });

    const portConnected = this.boardSelector.isSelectedPortConnected();
    const portDesc = selection.portAddress
      ? `${selection.portAddress}${portConnected ? "" : " (disconnected)"}`
      : "Select Port...";
    items.push({
      id: "port",
      kind: "port",
      label: "Port",
      description: portDesc,
      tooltip: selection.portAddress
        ? `${selection.portAddress} (${portConnected ? "connected" : "disconnected"})`
        : "Click to select serial/network port",
      icon: portConnected ? "plug" : "debug-disconnect",
      command: {
        command: "arduinoUnified.selectPort",
        title: "Select Port",
      },
    });

    if (selection.fqbn) {
      const configuredCount = Object.keys(
        this.configStore.getConfigOptions(selection.fqbn)
      ).length;
      items.push({
        id: "options-group",
        kind: "options-group",
        label: "Board Options",
        description:
          configuredCount > 0 ? `${configuredCount} customized` : "Defaults",
        tooltip: "Expand to edit board options inline (CPU, Partition, CDC...)",
        icon: "settings-gear",
      });

      const programmer = this.configStore.getProgrammer(selection.fqbn);
      if (programmer) {
        items.push({
          id: "programmer",
          kind: "programmer",
          label: "Programmer",
          description: programmer,
          icon: "tools",
        });
      }
    }

    if (state.lastBuild?.executableSectionsSize?.length) {
      items.push({
        id: "memory-group",
        kind: "memory-group",
        label: "Last Build Memory",
        description: state.lastBuild.success ? "OK" : "Failed",
        icon: "pie-chart",
      });
    }

    return items;
  }

  private async getBoardOptionItems(): Promise<WorkspaceTreeItemNode[]> {
    const selection = this.boardSelector.getSelection();
    if (!selection.fqbn) {
      return [];
    }
    const baseFqbn = stripFqbnOptions(selection.fqbn);
    const stored = this.configStore.getConfigOptions(baseFqbn);

    try {
      const options = await this.boardSelector.getBoardConfigOptions(baseFqbn);
      if (options.length === 0) {
        return [
          {
            id: "option-none",
            kind: "option-item",
            label: "No configurable options",
            icon: "info",
          },
        ];
      }
      return options.map((opt) => {
        const storedVal = stored[opt.option];
        const current =
          opt.values.find((v) =>
            storedVal ? v.value === storedVal : v.selected
          ) ?? opt.values[0];
        return {
          id: `opt:${opt.option}`,
          kind: "option-item",
          label: opt.optionLabel,
          description: current?.valueLabel ?? current?.value ?? "",
          tooltip: `Click to change ${opt.optionLabel} (${opt.option}=${current?.value ?? ""})`,
          icon: "symbol-property",
          command: {
            command: "arduinoUnified.configureBoardOptions",
            title: `Configure ${opt.optionLabel}`,
            arguments: [opt.option],
          },
        };
      });
    } catch {
      return [
        {
          id: "option-configure",
          kind: "option-item",
          label: "Configure Board Options...",
          icon: "settings-gear",
          command: {
            command: "arduinoUnified.configureBoardOptions",
            title: "Configure Board Options",
          },
        },
      ];
    }
  }

  private getMemoryItems(): WorkspaceTreeItemNode[] {
    const sections = this.stateStore.getLastBuild()?.executableSectionsSize;
    if (!sections?.length) {
      return [];
    }
    return sections.map((sec) => {
      const percent = sec.maxSize > 0 ? (sec.size / sec.maxSize) * 100 : 0;
      return {
        id: `mem:${sec.name}`,
        kind: "memory-item",
        label: sec.name,
        description: formatMemoryGauge(sec.size, sec.maxSize),
        icon: percent >= 80 ? "warning" : "dashboard",
      };
    });
  }

  dispose(): void {
    this._onDidChangeTreeData.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
