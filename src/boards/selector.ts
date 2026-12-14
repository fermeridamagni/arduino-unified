import * as vscode from "vscode";
import type {
  BoardDiscoveryService,
  DetectedBoard,
  DetectedPort,
} from "./discovery";

/**
 * Currently selected board and port.
 */
export interface BoardSelection {
  board: DetectedBoard | null;
  fqbn: string;
  port: DetectedPort | null;
  portAddress: string;
}

const SELECTION_STORAGE_KEY = "arduinoUnified.lastBoardSelection";

interface PersistedBoardSelection {
  boardName?: string;
  fqbn?: string;
  portAddress?: string;
}

/**
 * BoardSelector manages the status bar board/port selector.
 * Shows the current board and port, and provides a quick pick UI for selection.
 */
export class BoardSelector implements vscode.Disposable {
  private readonly statusBarItem: vscode.StatusBarItem;
  private readonly outputChannel: vscode.OutputChannel;
  private readonly discovery: BoardDiscoveryService;
  private readonly workspaceState?: vscode.Memento;
  private readonly disposables: vscode.Disposable[] = [];

  private selectedBoard: DetectedBoard | null = null;
  private selectedPort: DetectedPort | null = null;
  private customFqbn = "";

  private readonly _onDidChangeSelection =
    new vscode.EventEmitter<BoardSelection>();
  readonly onDidChangeSelection: vscode.Event<BoardSelection> =
    this._onDidChangeSelection.event;

  constructor(
    outputChannel: vscode.OutputChannel,
    discovery: BoardDiscoveryService,
    workspaceState?: vscode.Memento
  ) {
    this.outputChannel = outputChannel;
    this.discovery = discovery;
    this.workspaceState = workspaceState;

    // Restore last workspace board selection so IntelliSense can start
    // without requiring the user to re-pick the board on every reload.
    this.restoreSelection();

    // Create status bar item (high priority, aligned left)
    this.statusBarItem = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      100
    );
    this.statusBarItem.command = "arduinoUnified.selectBoard";
    this.statusBarItem.tooltip = "Select Arduino Board & Port";
    this.updateStatusBar();
    this.statusBarItem.show();

    // Listen for board connect/disconnect changes to reflect live port state
    this.discovery.on("change", () => {
      this.reconcileDetectedPort();
      this.updateStatusBar();
    });

    // Register the select board command
    try {
      const selectCmd = vscode.commands.registerCommand(
        "arduinoUnified.selectBoard",
        () => this.showBoardPicker()
      );
      this.disposables.push(selectCmd);
    } catch {
      // Ignore if command is already registered (e.g., in test host environment)
    }

    // Register the select port command
    try {
      const portCmd = vscode.commands.registerCommand(
        "arduinoUnified.selectPort",
        () => this.showPortPicker()
      );
      this.disposables.push(portCmd);
    } catch {
      // Ignore if command is already registered (e.g., in test host environment)
    }
  }

  /**
   * Returns the current board selection.
   */
  getSelection(): BoardSelection {
    return {
      board: this.selectedBoard,
      port: this.selectedPort,
      fqbn: this.selectedBoard?.fqbn ?? this.customFqbn,
      portAddress: this.selectedPort?.address ?? "",
    };
  }

  /**
   * Programmatically sets the selected board.
   */
  selectBoard(board: DetectedBoard): void {
    this.selectedBoard = board;
    this.persistSelection();
    this.updateStatusBar();
    this._onDidChangeSelection.fire(this.getSelection());
  }

  /**
   * Programmatically sets the selected port.
   */
  selectPort(port: DetectedPort): void {
    this.selectedPort = port;
    // Auto-select board if port has a matched board
    if (port.boards.length > 0 && !this.selectedBoard) {
      this.selectedBoard = port.boards[0];
    }
    this.persistSelection();
    this.updateStatusBar();
    this._onDidChangeSelection.fire(this.getSelection());
  }

  /**
   * Shows the board picker quick pick UI.
   */
  async showBoardPicker(): Promise<void> {
    const detectedPorts = this.discovery.getDetectedPorts();

    interface BoardPickItem extends vscode.QuickPickItem {
      action?: string;
      board?: DetectedBoard;
      port?: DetectedPort;
    }

    const items: BoardPickItem[] = [];

    // Add detected boards
    for (const port of detectedPorts) {
      if (port.boards.length > 0) {
        for (const board of port.boards) {
          const isSelected =
            this.selectedBoard?.fqbn === board.fqbn &&
            this.selectedPort?.address === port.address;

          items.push({
            label: `$(circuit-board) ${board.name}`,
            description: port.address,
            detail: board.fqbn,
            picked: isSelected,
            board,
            port,
          });
        }
      } else {
        items.push({
          label: `$(plug) ${port.address}`,
          description: port.protocolLabel,
          detail: "Unknown board",
          port,
        });
      }
    }

    if (items.length > 0) {
      items.push({ label: "", kind: vscode.QuickPickItemKind.Separator });
    }

    // Add manual FQBN entry option
    items.push({
      label: "$(edit) Enter FQBN manually...",
      description: "For boards not auto-detected",
      action: "manual",
    });

    const selected = await vscode.window.showQuickPick(items, {
      placeHolder: "Select Arduino Board & Port",
      matchOnDescription: true,
      matchOnDetail: true,
    });

    if (!selected) {
      return;
    }

    if (selected.action === "manual") {
      const fqbn = await vscode.window.showInputBox({
        prompt: "Enter the Fully Qualified Board Name (FQBN)",
        placeHolder: "e.g., arduino:avr:uno",
        value: this.customFqbn,
      });
      if (fqbn) {
        this.customFqbn = fqbn;
        this.selectedBoard = { name: fqbn.split(":").pop() ?? fqbn, fqbn };
        this.selectedPort = null;
        // Also prompt for port
        await this.showPortPicker();
      }
    } else if (selected.board && selected.port) {
      this.selectedBoard = selected.board;
      this.selectedPort = selected.port;
    } else if (selected.port) {
      this.selectedPort = selected.port;
    }

    this.persistSelection();
    this.updateStatusBar();
    this.outputChannel.appendLine(
      `[Board] Selected: ${this.selectedBoard?.name ?? "none"} @ ${this.selectedPort?.address ?? "none"}`
    );
    this._onDidChangeSelection.fire(this.getSelection());
  }

  /**
   * Shows the port picker quick pick UI.
   */
  async showPortPicker(): Promise<void> {
    const ports = this.discovery.getDetectedPorts();

    interface PortPickItem extends vscode.QuickPickItem {
      port?: DetectedPort;
    }

    const items: PortPickItem[] = ports.map((port) => {
      const boardNames = port.boards.map((b) => b.name).join(", ");
      return {
        label: `$(plug) ${port.address}`,
        description: `${port.protocolLabel}${boardNames ? ` — ${boardNames}` : ""}`,
        picked: this.selectedPort?.address === port.address,
        port,
      };
    });

    if (items.length === 0) {
      await vscode.window.showInformationMessage(
        "No serial ports detected. Connect an Arduino board and try again."
      );
      return;
    }

    const selected = await vscode.window.showQuickPick(items, {
      placeHolder: "Select Serial Port",
    });

    if (selected?.port) {
      this.selectedPort = selected.port;
      this.persistSelection();
      this.updateStatusBar();
      this._onDidChangeSelection.fire(this.getSelection());
    }
  }

  /**
   * Returns true if a port is selected and currently present in board discovery.
   */
  isSelectedPortConnected(): boolean {
    if (!this.selectedPort?.address) {
      return false;
    }
    return Boolean(this.discovery.findPortByAddress(this.selectedPort.address));
  }

  /**
   * Restores previously saved board/port selection from workspaceState.
   */
  private restoreSelection(): void {
    const saved = this.workspaceState?.get<PersistedBoardSelection>(
      SELECTION_STORAGE_KEY
    );
    if (!saved?.fqbn) {
      return;
    }
    this.customFqbn = saved.fqbn;
    this.selectedBoard = {
      name: saved.boardName || saved.fqbn.split(":").pop() || saved.fqbn,
      fqbn: saved.fqbn,
    };
    if (saved.portAddress) {
      this.selectedPort = {
        address: saved.portAddress,
        boards: [this.selectedBoard],
        hardwareId: "",
        properties: {},
        protocol: "serial",
        protocolLabel: "Serial Port",
      };
    }
  }

  /**
   * Persists the current selection to workspaceState (best-effort).
   */
  private persistSelection(): void {
    if (!this.workspaceState) {
      return;
    }
    const selection = this.getSelection();
    const payload: PersistedBoardSelection = {
      fqbn: selection.fqbn || undefined,
      boardName: selection.board?.name,
      portAddress: selection.portAddress || undefined,
    };
    Promise.resolve(
      this.workspaceState.update(SELECTION_STORAGE_KEY, payload)
    ).catch(() => {});
  }

  /**
   * Refreshes cached port metadata when a previously selected port reconnects.
   */
  private reconcileDetectedPort(): void {
    if (!this.selectedPort?.address) {
      return;
    }
    const livePort = this.discovery.findPortByAddress(
      this.selectedPort.address
    );
    if (livePort) {
      this.selectedPort = livePort;
    }
  }

  /**
   * Updates the status bar item text, flagging disconnected ports clearly.
   */
  private updateStatusBar(): void {
    const boardName = this.selectedBoard?.name ?? "No Board";
    const portAddress = this.selectedPort?.address ?? "No Port";
    const hasSelectedPort = Boolean(this.selectedPort?.address);
    const portDisconnected =
      hasSelectedPort &&
      this.discovery.getDetectedPorts().length >= 0 &&
      !this.discovery.findPortByAddress(portAddress);

    if (!this.selectedBoard) {
      this.statusBarItem.text = `$(circuit-board) ${boardName} @ ${portAddress}`;
      this.statusBarItem.tooltip = "Select Arduino Board & Port";
      this.statusBarItem.backgroundColor = new vscode.ThemeColor(
        "statusBarItem.warningBackground"
      );
      return;
    }

    if (portDisconnected) {
      this.statusBarItem.text = `$(warning) ${boardName} @ ${portAddress} (disconnected)`;
      this.statusBarItem.tooltip = `Port ${portAddress} is currently disconnected. Reconnect the board or click to select another port.`;
      this.statusBarItem.backgroundColor = new vscode.ThemeColor(
        "statusBarItem.warningBackground"
      );
      return;
    }

    this.statusBarItem.text = `$(circuit-board) ${boardName} @ ${portAddress}`;
    this.statusBarItem.tooltip = `Board: ${this.selectedBoard.fqbn}${hasSelectedPort ? `\nPort: ${portAddress}` : ""}`;
    this.statusBarItem.backgroundColor = undefined;
  }

  /**
   * Disposes all resources.
   */
  dispose(): void {
    this._onDidChangeSelection.dispose();
    this.statusBarItem.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
