import * as vscode from "vscode";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { ExtensionStateStore } from "../state/extension-state";
import {
  type BoardConfigStore,
  parseFqbnOptions,
  stripFqbnOptions,
} from "./config-store";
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

/**
 * Board configuration option returned by `boardDetails`.
 */
export interface BoardConfigOptionItem {
  option: string;
  optionLabel: string;
  values: Array<{
    selected: boolean;
    value: string;
    valueLabel: string;
  }>;
}

const SELECTION_STORAGE_KEY = "arduinoUnified.lastBoardSelection";

interface PersistedBoardSelection {
  boardName?: string;
  fqbn?: string;
  portAddress?: string;
}

interface RawBoardListItem {
  fqbn?: string;
  isHidden?: boolean;
  name?: string;
  platform?: {
    metadata?: { id?: string; maintainer?: string };
    release?: { installed?: boolean; name?: string; version?: string };
  };
}

/**
 * BoardSelector manages the status bar board/port selector.
 * Shows the current board and port, provides an all-boards quick pick UI,
 * and exposes interactive board configuration options (`FQBN` menu).
 */
export class BoardSelector implements vscode.Disposable {
  private readonly statusBarItem: vscode.StatusBarItem;
  private readonly outputChannel: vscode.OutputChannel;
  private readonly discovery: BoardDiscoveryService;
  private readonly workspaceState?: vscode.Memento;
  private readonly client?: ArduinoGrpcClient;
  private readonly configStore?: BoardConfigStore;
  private readonly stateStore?: ExtensionStateStore;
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
    workspaceState?: vscode.Memento,
    client?: ArduinoGrpcClient,
    configStore?: BoardConfigStore,
    stateStore?: ExtensionStateStore
  ) {
    this.outputChannel = outputChannel;
    this.discovery = discovery;
    this.workspaceState = workspaceState;
    this.client = client;
    this.configStore = configStore;
    this.stateStore = stateStore;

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

    // Keep status bar tooltip synced when board options change
    if (this.configStore) {
      this.disposables.push(
        this.configStore.onDidChangeConfig(() => {
          this.updateStatusBar();
        })
      );
    }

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

    // Register the configure board options command
    try {
      const configCmd = vscode.commands.registerCommand(
        "arduinoUnified.configureBoardOptions",
        (optionId?: string) => this.showBoardConfigOptionsPicker(optionId)
      );
      this.disposables.push(configCmd);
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
   * Programmatically sets the selected board (normalizing inline FQBN options
   * into `BoardConfigStore` when present).
   */
  selectBoard(board: DetectedBoard): void {
    const { baseFqbn, options } = parseFqbnOptions(board.fqbn);
    const normalizedBoard: DetectedBoard = {
      name: board.name,
      fqbn: baseFqbn,
    };
    this.customFqbn = baseFqbn;
    this.selectedBoard = normalizedBoard;
    if (this.configStore && Object.keys(options).length > 0) {
      Promise.resolve(
        this.configStore.setConfigOptions(baseFqbn, options)
      ).catch(() => {});
    }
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
   * Fetches all boards across installed platforms via `boardListAll`.
   */
  async listAllInstalledBoards(searchArgs?: string): Promise<
    Array<{
      fqbn: string;
      name: string;
      platformId?: string;
      platformName?: string;
    }>
  > {
    if (!this.client) {
      return [];
    }
    try {
      const result = await this.client.boardListAll(searchArgs);
      const boards = (result.boards ?? []) as RawBoardListItem[];
      return boards
        .filter((b) => Boolean(b.fqbn && b.name && !b.isHidden))
        .map((b) => ({
          fqbn: b.fqbn ?? "",
          name: b.name ?? "",
          platformId: b.platform?.metadata?.id,
          platformName: b.platform?.release?.name,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      this.outputChannel.appendLine(
        `[Board] Unable to list all installed boards: ${error instanceof Error ? error.message : String(error)}`
      );
      return [];
    }
  }

  /**
   * Fetches board configuration options (`configOptions`) for the given FQBN.
   */
  async getBoardConfigOptions(fqbn: string): Promise<BoardConfigOptionItem[]> {
    if (!(this.client && fqbn)) {
      return [];
    }
    const fullFqbn = this.configStore
      ? this.configStore.getFqbnWithOptions(fqbn)
      : fqbn;
    const details = await this.client.boardDetails(fullFqbn);
    const rawOptions = (details.configOptions ??
      details.config_options ??
      []) as Array<{
      option?: string;
      optionLabel?: string;
      option_label?: string;
      values?: Array<{
        selected?: boolean;
        value?: string;
        valueLabel?: string;
        value_label?: string;
      }>;
    }>;

    return rawOptions
      .filter((opt) => Boolean(opt.option && opt.values?.length))
      .map((opt) => ({
        option: opt.option ?? "",
        optionLabel: opt.optionLabel ?? opt.option_label ?? opt.option ?? "",
        values: (opt.values ?? []).map((v) => ({
          value: v.value ?? "",
          valueLabel: v.valueLabel ?? v.value_label ?? v.value ?? "",
          selected: Boolean(v.selected),
        })),
      }));
  }

  /**
   * Builds QuickPick items for Connected Boards, All Installed Boards, and Actions.
   */
  private buildBoardPickerItems(
    detectedPorts: DetectedPort[],
    installedBoards: Array<{
      fqbn: string;
      name: string;
      platformId?: string;
      platformName?: string;
    }>
  ): Array<
    vscode.QuickPickItem & {
      action?: "manual" | "search" | "configure-options";
      board?: DetectedBoard;
      port?: DetectedPort;
    }
  > {
    const items: Array<
      vscode.QuickPickItem & {
        action?: "manual" | "search" | "configure-options";
        board?: DetectedBoard;
        port?: DetectedPort;
      }
    > = [];

    if (detectedPorts.length > 0) {
      items.push({
        label: "Connected Boards & Ports",
        kind: vscode.QuickPickItemKind.Separator,
      });

      for (const port of detectedPorts) {
        if (port.boards.length === 0) {
          items.push({
            label: `$(plug) ${port.address}`,
            description: port.protocolLabel,
            detail: "Unknown board (pick an installed board below to pair)",
            port,
          });
          continue;
        }
        for (const board of port.boards) {
          const isSelected =
            stripFqbnOptions(this.selectedBoard?.fqbn ?? "") ===
              stripFqbnOptions(board.fqbn) &&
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
      }
    }

    if (installedBoards.length > 0) {
      items.push({
        label: "All Installed Boards",
        kind: vscode.QuickPickItemKind.Separator,
      });

      const selectedBaseFqbn = stripFqbnOptions(
        this.selectedBoard?.fqbn ?? this.customFqbn
      );
      for (const board of installedBoards) {
        const isSelected = selectedBaseFqbn === stripFqbnOptions(board.fqbn);
        items.push({
          label: `${isSelected ? "$(check) " : "$(chip) "}${board.name}`,
          description: board.platformName ?? board.platformId ?? "",
          detail: board.fqbn,
          picked: isSelected,
          board: { name: board.name, fqbn: board.fqbn },
        });
      }
    }

    items.push({
      label: "Actions",
      kind: vscode.QuickPickItemKind.Separator,
    });

    if (this.selectedBoard?.fqbn && this.client) {
      items.push({
        label: "$(settings-gear) Configure Board Options...",
        description: this.selectedBoard.name,
        detail: "Set CPU, Partition Scheme, USB CDC, PSRAM, Upload Speed, etc.",
        action: "configure-options",
      });
    }

    if (this.client) {
      items.push({
        label: "$(search) Search Installable Boards...",
        description: "Find boards across all platforms & open Board Manager",
        action: "search",
      });
    }

    items.push({
      label: "$(edit) Enter FQBN manually...",
      description: "For custom or third-party boards",
      action: "manual",
    });

    return items;
  }

  /**
   * Prompts the user to manually enter an FQBN (with optional `:k=v` options).
   */
  private async promptManualFqbn(
    detectedPorts: DetectedPort[]
  ): Promise<boolean> {
    const fqbnInput = await vscode.window.showInputBox({
      prompt: "Enter the Fully Qualified Board Name (FQBN)",
      placeHolder: "e.g., arduino:avr:uno or arduino:avr:nano:cpu=atmega328old",
      value: this.configStore
        ? this.configStore.getFqbnWithOptions(this.customFqbn)
        : this.customFqbn,
    });
    if (!fqbnInput) {
      return false;
    }
    const { baseFqbn, options } = parseFqbnOptions(fqbnInput);
    this.customFqbn = baseFqbn;
    this.selectedBoard = {
      name: baseFqbn.split(":").pop() ?? baseFqbn,
      fqbn: baseFqbn,
    };
    if (this.configStore && Object.keys(options).length > 0) {
      await this.configStore.setConfigOptions(baseFqbn, options);
    }
    if (!this.selectedPort && detectedPorts.length > 0) {
      await this.showPortPicker();
    }
    return true;
  }

  /**
   * Shows the board picker quick pick UI with Connected Boards, All Installed
   * Boards (`boardListAll`), Search Installable Boards (`boardSearch`), and
   * manual FQBN fallback.
   */
  async showBoardPicker(): Promise<void> {
    const detectedPorts = this.discovery.getDetectedPorts();
    const installedBoards = await this.listAllInstalledBoards();
    const items = this.buildBoardPickerItems(detectedPorts, installedBoards);

    const selected = await vscode.window.showQuickPick(items, {
      placeHolder: "Select Arduino Board & Port",
      matchOnDescription: true,
      matchOnDetail: true,
    });

    if (!selected) {
      return;
    }

    if (selected.action === "configure-options") {
      await this.showBoardConfigOptionsPicker();
      return;
    }
    if (selected.action === "search") {
      await this.showSearchableBoardsPicker();
      return;
    }
    if (selected.action === "manual") {
      const entered = await this.promptManualFqbn(detectedPorts);
      if (!entered) {
        return;
      }
    } else if (selected.board) {
      const baseFqbn = stripFqbnOptions(selected.board.fqbn);
      this.customFqbn = baseFqbn;
      this.selectedBoard = { name: selected.board.name, fqbn: baseFqbn };
      if (selected.port) {
        this.selectedPort = selected.port;
      } else if (!this.selectedPort && detectedPorts.length > 0) {
        this.persistSelection();
        this.updateStatusBar();
        this._onDidChangeSelection.fire(this.getSelection());
        await this.showPortPicker();
        return;
      }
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
   * Searches installable boards via `boardSearch()` and either selects an
   * already-installed board or jumps straight into Board Manager.
   */
  async showSearchableBoardsPicker(): Promise<void> {
    if (!this.client) {
      return;
    }

    const query = await vscode.window.showInputBox({
      prompt: "Search for a board across all platforms",
      placeHolder: "e.g., ESP32, Nano, Pico, STM32, Uno R4",
    });
    if (!query?.trim()) {
      return;
    }

    try {
      const result = await this.client.boardSearch(query.trim());
      const boards = (result.boards ?? []) as RawBoardListItem[];

      if (boards.length === 0) {
        const openManager = await vscode.window.showInformationMessage(
          `No boards matched "${query}". You may need to add a 3rd-party Board Manager URL.`,
          "Open Board Manager"
        );
        if (openManager === "Open Board Manager") {
          await vscode.commands.executeCommand(
            "arduinoUnified.installPlatform"
          );
        }
        return;
      }

      interface SearchPickItem extends vscode.QuickPickItem {
        fqbn?: string;
        installed: boolean;
        name: string;
        platformId?: string;
      }

      const items: SearchPickItem[] = boards
        .filter((b) => Boolean(b.name))
        .map((b) => {
          const installed = Boolean(b.platform?.release?.installed && b.fqbn);
          const platformId = b.platform?.metadata?.id;
          return {
            label: `${installed ? "$(circuit-board)" : "$(cloud-download)"} ${b.name}`,
            description: installed
              ? (b.fqbn ?? "")
              : `Install required (${platformId ?? "Board Manager"})`,
            detail: b.platform?.release?.name ?? platformId ?? "",
            fqbn: b.fqbn,
            installed,
            name: b.name ?? "",
            platformId,
          };
        });

      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: `Boards matching "${query}"`,
        matchOnDescription: true,
        matchOnDetail: true,
      });

      if (!picked) {
        return;
      }

      if (picked.installed && picked.fqbn) {
        this.selectBoard({ name: picked.name, fqbn: picked.fqbn });
        if (
          !this.selectedPort &&
          this.discovery.getDetectedPorts().length > 0
        ) {
          await this.showPortPicker();
        }
      } else {
        await vscode.commands.executeCommand("arduinoUnified.installPlatform");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await vscode.window.showErrorMessage(`Board search failed: ${message}`);
    }
  }

  /**
   * Prompts the user to pick which board config option to edit (or reset all).
   */
  private async pickBoardConfigOption(
    baseFqbn: string,
    boardDisplayName: string,
    options: BoardConfigOptionItem[]
  ): Promise<{ reset?: boolean; option?: BoardConfigOptionItem } | null> {
    const storedOptions = this.configStore?.getConfigOptions(baseFqbn) ?? {};

    interface OptionPickItem extends vscode.QuickPickItem {
      action?: "reset";
      configOption?: BoardConfigOptionItem;
    }

    const optionItems: OptionPickItem[] = options.map((opt) => {
      const storedValue = storedOptions[opt.option];
      const currentValue =
        opt.values.find((v) =>
          storedValue ? v.value === storedValue : v.selected
        ) ?? opt.values[0];
      return {
        label: `$(settings-gear) ${opt.optionLabel}`,
        description: currentValue?.valueLabel ?? currentValue?.value ?? "",
        detail: `${opt.option}=${currentValue?.value ?? ""}`,
        configOption: opt,
      };
    });

    if (Object.keys(storedOptions).length > 0 && this.configStore) {
      optionItems.push({
        label: "",
        kind: vscode.QuickPickItemKind.Separator,
      });
      optionItems.push({
        label: "$(discard) Reset All Options to Default",
        description: baseFqbn,
        action: "reset",
      });
    }

    const pickedOption = await vscode.window.showQuickPick(optionItems, {
      placeHolder: `Configure options for ${boardDisplayName}`,
      matchOnDescription: true,
      matchOnDetail: true,
    });

    if (!pickedOption) {
      return null;
    }
    if (pickedOption.action === "reset") {
      return { reset: true };
    }
    return { option: pickedOption.configOption };
  }

  /**
   * Prompts the user to pick a value for a specific board config option and persists it.
   */
  private async pickBoardConfigValue(
    baseFqbn: string,
    chosenOption: BoardConfigOptionItem
  ): Promise<void> {
    const storedValue =
      this.configStore?.getConfigOptions(baseFqbn)[chosenOption.option];
    const valueItems = chosenOption.values.map((v) => {
      const isCurrent = storedValue ? v.value === storedValue : v.selected;
      return {
        label: `${isCurrent ? "$(check) " : ""}${v.valueLabel}`,
        description: isCurrent ? "Current" : "",
        detail: `${chosenOption.option}=${v.value}`,
        value: v.value,
        valueLabel: v.valueLabel,
      };
    });

    const pickedValue = await vscode.window.showQuickPick(valueItems, {
      placeHolder: `Select ${chosenOption.optionLabel}`,
      matchOnDescription: true,
      matchOnDetail: true,
    });

    if (!pickedValue) {
      return;
    }

    if (this.configStore) {
      await this.configStore.setConfigOption(
        baseFqbn,
        chosenOption.option,
        pickedValue.value
      );
    }

    this.updateStatusBar();
    this.outputChannel.appendLine(
      `[Board] Set ${chosenOption.optionLabel} (${chosenOption.option}) = ${pickedValue.valueLabel} (${pickedValue.value})`
    );
    this._onDidChangeSelection.fire(this.getSelection());
  }

  /**
   * Interactive FQBN configuration options picker powered by `boardDetails`.
   * Persists selections via `BoardConfigStore` and fires `onDidChangeSelection`
   * so IntelliSense updates board-specific `#define` macros immediately.
   */
  async showBoardConfigOptionsPicker(targetOptionId?: string): Promise<void> {
    if (!this.client) {
      await vscode.window.showErrorMessage(
        "Arduino CLI client is not available."
      );
      return;
    }

    if (this.stateStore) {
      try {
        await this.stateStore.waitUntilCliReady();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await vscode.window.showErrorMessage(message);
        return;
      }
    }

    const selection = this.getSelection();
    if (!selection.fqbn) {
      const action = await vscode.window.showWarningMessage(
        "No board selected. Select a board before configuring board options.",
        "Select Board"
      );
      if (action === "Select Board") {
        await this.showBoardPicker();
      }
      return;
    }

    const baseFqbn = stripFqbnOptions(selection.fqbn);
    let options: BoardConfigOptionItem[];
    try {
      options = await this.getBoardConfigOptions(baseFqbn);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await vscode.window.showErrorMessage(
        `Failed to load board options for ${baseFqbn}: ${message}`
      );
      return;
    }

    if (options.length === 0) {
      await vscode.window.showInformationMessage(
        `Board "${selection.board?.name ?? baseFqbn}" has no configurable options.`
      );
      return;
    }

    let chosenOption = targetOptionId
      ? options.find((opt) => opt.option === targetOptionId)
      : undefined;

    if (!chosenOption) {
      const choice = await this.pickBoardConfigOption(
        baseFqbn,
        selection.board?.name ?? baseFqbn,
        options
      );
      if (!choice) {
        return;
      }
      if (choice.reset && this.configStore) {
        await this.configStore.resetConfigOptions(baseFqbn);
        this.updateStatusBar();
        this._onDidChangeSelection.fire(this.getSelection());
        this.outputChannel.appendLine(
          `[Board] Reset configuration options for ${baseFqbn}`
        );
        return;
      }
      chosenOption = choice.option;
    }

    if (!chosenOption) {
      return;
    }

    await this.pickBoardConfigValue(baseFqbn, chosenOption);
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
    const baseFqbn = stripFqbnOptions(saved.fqbn);
    this.customFqbn = baseFqbn;
    this.selectedBoard = {
      name: saved.boardName || baseFqbn.split(":").pop() || baseFqbn,
      fqbn: baseFqbn,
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

    const displayFqbn = this.configStore
      ? this.configStore.getFqbnWithOptions(this.selectedBoard.fqbn)
      : this.selectedBoard.fqbn;

    if (portDisconnected) {
      this.statusBarItem.text = `$(warning) ${boardName} @ ${portAddress} (disconnected)`;
      this.statusBarItem.tooltip = `Board: ${displayFqbn}\nPort ${portAddress} is currently disconnected. Reconnect the board or click to select another port.`;
      this.statusBarItem.backgroundColor = new vscode.ThemeColor(
        "statusBarItem.warningBackground"
      );
      return;
    }

    this.statusBarItem.text = `$(circuit-board) ${boardName} @ ${portAddress}`;
    this.statusBarItem.tooltip = `Board: ${displayFqbn}${hasSelectedPort ? `\nPort: ${portAddress}` : ""}`;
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
