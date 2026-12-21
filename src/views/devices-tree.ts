import * as vscode from "vscode";
import type { BoardDiscoveryService, DetectedPort } from "../boards/discovery";
import type { BoardSelector } from "../boards/selector";

export interface DeviceTreeNode {
  id: string;
  isSelected: boolean;
  port: DetectedPort;
}

/**
 * TreeDataProvider for the "Connected Devices" sidebar view.
 * Reflects live USB/Network ports from `BoardDiscoveryService` with VID/PID
 * metadata and one-click selection.
 */
export class DevicesTreeProvider
  implements vscode.TreeDataProvider<DeviceTreeNode>, vscode.Disposable
{
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<
    DeviceTreeNode | undefined
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly discovery: BoardDiscoveryService;
  private readonly boardSelector: BoardSelector;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(discovery: BoardDiscoveryService, boardSelector: BoardSelector) {
    this.discovery = discovery;
    this.boardSelector = boardSelector;
    const onChange = (): void => this.refresh();
    discovery.on("change", onChange);
    this.disposables.push(
      new vscode.Disposable(() => discovery.off("change", onChange)),
      boardSelector.onDidChangeSelection(() => this.refresh())
    );
  }

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: DeviceTreeNode): vscode.TreeItem {
    const { port, isSelected } = element;
    const primaryBoard = port.boards[0];
    const label = primaryBoard ? primaryBoard.name : port.address;
    const item = new vscode.TreeItem(
      label,
      vscode.TreeItemCollapsibleState.None
    );

    item.description = primaryBoard
      ? `${port.address} (${port.protocolLabel})`
      : port.protocolLabel;

    const vid = port.properties.vid ?? port.properties.VID;
    const pid = port.properties.pid ?? port.properties.PID;
    const tooltipLines = [
      `Port: ${port.address}`,
      `Protocol: ${port.protocolLabel}`,
    ];
    if (primaryBoard) {
      tooltipLines.push(`Board: ${primaryBoard.name} (${primaryBoard.fqbn})`);
    }
    if (vid || pid) {
      tooltipLines.push(`VID/PID: ${vid ?? "?"} / ${pid ?? "?"}`);
    }
    item.tooltip = tooltipLines.join("\n");
    item.contextValue = "connectedDevice";
    item.iconPath = new vscode.ThemeIcon(
      isSelected ? "pass-filled" : primaryBoard ? "circuit-board" : "plug"
    );
    item.command = {
      command: "arduinoUnified.selectDeviceFromTree",
      title: "Use This Board & Port",
      arguments: [port],
    };
    return item;
  }

  getChildren(): DeviceTreeNode[] {
    const activePort = this.boardSelector.getSelection().portAddress;
    return this.discovery.getDetectedPorts().map((port) => ({
      id: port.address,
      port,
      isSelected: port.address === activePort,
    }));
  }

  dispose(): void {
    this._onDidChangeTreeData.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
