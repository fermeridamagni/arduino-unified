import * as fs from "node:fs";
import * as vscode from "vscode";
import type { BoardDiscoveryService } from "../boards/discovery";
import type { BoardSelector } from "../boards/selector";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { ArduinoSettings, LineEnding } from "../config/settings";
import type {
  ExtensionStateStore,
  SerialMonitorStatus,
} from "../state/extension-state";
import type {
  SerialPlotterHostMessage,
  SerialPlotterWebviewRequest,
  SerialStudioHostMessage,
  SerialStudioWebviewRequest,
} from "../webview/protocol";
import type { WebviewProvider } from "../webview/webview-provider";
import { decodeCrashBacktrace, extractCrashAddresses } from "./crash-decoder";
import { SerialLineBuffer } from "./plotter-parser";

const PLOTTER_PANEL_ID = "arduinoUnified.serialPlotter";
const STUDIO_PANEL_ID = "arduinoUnified.serialStudio";

/**
 * Line ending byte sequences.
 */
const LINE_ENDINGS: Record<LineEnding, string> = {
  none: "",
  nl: "\n",
  cr: "\r",
  nlcr: "\r\n",
};

interface MonitorConnectionHandle {
  cancel: () => void;
  onData: (callback: (data: Uint8Array) => void) => void;
  onEnd?: (callback: () => void) => void;
  onError?: (callback: (error: Error) => void) => void;
  updateConfig?: (config: Record<string, string>) => void;
  write: (data: Uint8Array) => void;
}

/**
 * ArduinoSerialMonitor manages the Arduino CLI gRPC serial stream and serves
 * the lightweight Pseudoterminal, the Serial Plotter, and the Pro Serial Studio
 * with auto-reconnect, DTR/RTS reset, session logging, and crash decoding.
 */
export class ArduinoSerialMonitor implements vscode.Disposable {
  private readonly outputChannel: vscode.OutputChannel;
  private readonly client: ArduinoGrpcClient;
  private readonly selector: BoardSelector;
  private readonly settings: ArduinoSettings;
  private readonly stateStore?: ExtensionStateStore;
  private readonly discovery?: BoardDiscoveryService;
  private readonly disposables: vscode.Disposable[] = [];

  private terminal: vscode.Terminal | null = null;
  private writeEmitter: vscode.EventEmitter<string> | null = null;
  private monitorConnection: MonitorConnectionHandle | null = null;
  private connected = false;
  private paused = false;
  private autoReconnect = true;
  private pendingAutoReconnect = false;
  private connectionStatus: SerialMonitorStatus = "disconnected";
  private lastStatusMessage?: string;
  private activePortAddress?: string;
  private activeFqbn?: string;
  private activeBaudRate?: number;
  private currentWebviewPanel?: vscode.WebviewPanel;
  private studioWebviewPanel?: vscode.WebviewPanel;
  private logStream: fs.WriteStream | null = null;
  private logFilePath?: string;

  private readonly lineBuffer = new SerialLineBuffer();
  private readonly lineListeners = new Set<(line: string) => void>();

  /** Stores recent serial output for AI analysis */
  private outputBuffer: string[] = [];
  private readonly maxBufferLines = 500;

  constructor(
    outputChannel: vscode.OutputChannel,
    client: ArduinoGrpcClient,
    selector: BoardSelector,
    settings: ArduinoSettings,
    stateStore?: ExtensionStateStore,
    discovery?: BoardDiscoveryService
  ) {
    this.outputChannel = outputChannel;
    this.client = client;
    this.selector = selector;
    this.settings = settings;
    this.stateStore = stateStore;
    this.discovery = discovery;

    this.registerCommands();
    this.setupAutoReconnectWatcher();
  }

  private setupAutoReconnectWatcher(): void {
    if (!this.discovery) {
      return;
    }
    const onDiscoveryChange = (): void => {
      if (
        !(
          this.autoReconnect &&
          this.pendingAutoReconnect &&
          !this.connected &&
          !this.paused
        )
      ) {
        return;
      }
      const targetPort =
        this.selector.getSelection().portAddress || this.activePortAddress;
      const targetFqbn = this.selector.getSelection().fqbn || this.activeFqbn;
      if (!(targetPort && targetFqbn)) {
        return;
      }
      if (this.discovery?.findPortByAddress(targetPort)) {
        this.pendingAutoReconnect = false;
        this.outputChannel.appendLine(
          `[Monitor] Auto-reconnecting to ${targetPort}...`
        );
        this.writeEmitter?.fire(
          `\x1b[90m── Reconnected to ${targetPort} ──\x1b[0m\r\n`
        );
        this.startMonitor(
          targetPort,
          targetFqbn,
          this.activeBaudRate ?? this.settings.monitorBaudRate
        );
      }
    };
    this.discovery.on("change", onDiscoveryChange);
    this.disposables.push(
      new vscode.Disposable(() =>
        this.discovery?.off("change", onDiscoveryChange)
      )
    );
  }

  /**
   * Opens the serial monitor terminal and connects to the board.
   */
  async connect(): Promise<void> {
    const selection = this.selector.getSelection();

    if (!selection.portAddress) {
      await vscode.window.showErrorMessage(
        "No port selected. Please select a port first."
      );
      return;
    }

    if (!selection.fqbn) {
      await vscode.window.showErrorMessage(
        "No board selected. Please select a board first."
      );
      return;
    }

    // Close existing terminal/connection cleanly
    this.disconnect();

    const writeEmitter = new vscode.EventEmitter<string>();
    this.writeEmitter = writeEmitter;

    const baudRate = this.settings.monitorBaudRate;
    let monitorStarted = false;
    const ensureStarted = (): void => {
      if (monitorStarted) {
        return;
      }
      monitorStarted = true;
      this.startMonitor(selection.portAddress, selection.fqbn, baudRate);
    };

    const pty: vscode.Pseudoterminal = {
      onDidWrite: writeEmitter.event,
      open: () => {
        writeEmitter.fire(
          "\x1b[1;34m── Arduino Serial Monitor ──\x1b[0m\r\n" +
            `\x1b[90mPort: ${selection.portAddress} | Baud: ${baudRate}\x1b[0m\r\n` +
            "\x1b[90mPress Ctrl+C to disconnect\x1b[0m\r\n\r\n"
        );
        ensureStarted();
      },
      close: () => {
        this.disconnect();
      },
      handleInput: (data: string) => {
        this.handleInput(data);
      },
    };

    this.terminal = vscode.window.createTerminal({
      name: `Serial Monitor (${selection.portAddress})`,
      pty,
      iconPath: new vscode.ThemeIcon("plug"),
    });

    ensureStarted();
    this.terminal.show();
    vscode.commands.executeCommand(
      "setContext",
      "arduinoUnified.serialMonitorOpen",
      true
    );
  }

  /**
   * Connects the underlying serial stream directly (for Serial Studio / AI / Test Runner)
   * without requiring a Pseudoterminal window.
   */
  async connectStream(baudRateOverride?: number): Promise<boolean> {
    const selection = this.selector.getSelection();
    if (!(selection.portAddress && selection.fqbn)) {
      await vscode.window.showErrorMessage(
        "Select both a board and a serial port before connecting."
      );
      return false;
    }
    if (this.connected) {
      return true;
    }
    this.startMonitor(
      selection.portAddress,
      selection.fqbn,
      baudRateOverride ?? this.settings.monitorBaudRate
    );
    return this.connected;
  }

  /**
   * Disconnects the serial monitor and closes any active session log file.
   */
  disconnect(): void {
    this.pendingAutoReconnect = false;
    if (this.monitorConnection) {
      this.monitorConnection.cancel();
      this.monitorConnection = null;
    }
    this.connected = false;
    this.paused = false;
    this.lineBuffer.clear();
    this.stopLogging();
    this.writeEmitter?.fire("\r\n\x1b[1;33m── Disconnected ──\x1b[0m\r\n");
    this.writeEmitter?.dispose();
    this.writeEmitter = null;
    this.updateMonitorState("disconnected");
    vscode.commands.executeCommand(
      "setContext",
      "arduinoUnified.serialMonitorOpen",
      false
    );
  }

  /**
   * Pauses the monitor (used during uploads / filesystem flashing).
   */
  pause(): void {
    if (this.connected) {
      this.paused = true;
      this.monitorConnection?.cancel();
      this.monitorConnection = null;
      this.connected = false;
      this.writeEmitter?.fire(
        "\r\n\x1b[90m── Monitor paused for upload ──\x1b[0m\r\n"
      );
      this.updateMonitorState("paused", "Paused for upload");
    }
  }

  /**
   * Resumes the monitor after a pause (honoring updated port after upload).
   */
  async resume(): Promise<void> {
    if (this.paused && (this.writeEmitter || this.studioWebviewPanel)) {
      this.paused = false;
      const selection = this.selector.getSelection();
      if (selection.portAddress && selection.fqbn) {
        this.writeEmitter?.fire("\x1b[90m── Monitor resuming... ──\x1b[0m\r\n");
        this.updateMonitorState("connecting", "Reconnecting...");
        await new Promise((resolve) => setTimeout(resolve, 1500));
        this.startMonitor(
          selection.portAddress,
          selection.fqbn,
          this.activeBaudRate ?? this.settings.monitorBaudRate
        );
      }
    }
  }

  /**
   * Resets the connected board by pulsing DTR/RTS over the live gRPC monitor stream.
   */
  async resetBoard(): Promise<boolean> {
    if (!(this.connected && this.monitorConnection?.updateConfig)) {
      await vscode.window.showWarningMessage(
        "Connect the Serial Monitor before resetting the board."
      );
      return false;
    }
    this.monitorConnection.updateConfig({ dtr: "off", rts: "on" });
    await new Promise((resolve) => setTimeout(resolve, 120));
    this.monitorConnection?.updateConfig?.({ dtr: "on", rts: "off" });
    this.outputChannel.appendLine("[Monitor] Pulsed DTR/RTS to reset board.");
    return true;
  }

  /**
   * Captures live serial lines until `maxLines` are received or `timeoutMs` elapses.
   * Used by AI tools (`arduino_serial_capture`) and the Serial Unit Test Runner.
   */
  captureOutput(options: {
    maxLines?: number;
    stopPredicate?: (line: string) => boolean;
    timeoutMs?: number;
  }): Promise<string[]> {
    const maxLines = options.maxLines ?? 200;
    const timeoutMs = options.timeoutMs ?? 5000;

    return new Promise<string[]>((resolve) => {
      const captured: string[] = [];
      let finished = false;

      const finish = (): void => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(timer);
        this.lineListeners.delete(onLine);
        resolve(captured);
      };

      const onLine = (line: string): void => {
        captured.push(line);
        if (captured.length >= maxLines || options.stopPredicate?.(line)) {
          finish();
        }
      };

      const timer = setTimeout(finish, timeoutMs);
      this.lineListeners.add(onLine);
    });
  }

  /**
   * Returns the recent serial output buffer (for AI analysis).
   */
  getRecentOutput(): string[] {
    return [...this.outputBuffer];
  }

  /**
   * Returns whether the monitor is currently connected.
   */
  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Disposes all resources.
   */
  dispose(): void {
    this.disconnect();
    this.terminal?.dispose();
    this.lineListeners.clear();
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  /**
   * Writes data to the serial monitor with optional line ending.
   */
  write(data: string, lineEnding?: LineEnding): void {
    if (!(this.connected && this.monitorConnection)) {
      return;
    }
    const suffix = lineEnding ? LINE_ENDINGS[lineEnding] : "";
    const encoded = new TextEncoder().encode(`${data}${suffix}`);
    this.monitorConnection.write(encoded);
  }

  /**
   * Registers serial monitor commands.
   */
  private registerCommands(): void {
    const cmds: [string, (...args: unknown[]) => unknown][] = [
      ["arduinoUnified.openSerialMonitor", () => this.connect()],
      ["arduinoUnified.closeSerialMonitor", () => this.disconnect()],
      ["arduinoUnified.monitor.pause", () => this.pause()],
      ["arduinoUnified.monitor.resume", () => this.resume()],
      ["arduinoUnified.changeBaudRate", () => this.changeBaudRate()],
      ["arduinoUnified.resetBoard", () => this.resetBoard()],
    ];

    for (const [name, fn] of cmds) {
      try {
        this.disposables.push(vscode.commands.registerCommand(name, fn));
      } catch {
        // Ignore if command already registered
      }
    }

    vscode.commands.executeCommand(
      "setContext",
      "arduinoUnified.serialMonitorOpen",
      false
    );
  }

  /**
   * Opens the Serial Plotter Webview and attaches it for data, TX, and state relay.
   */
  async openPlotterWebview(webviewProvider: WebviewProvider) {
    if (!this.connected) {
      vscode.window.showWarningMessage(
        "Open the Serial Monitor and start a stream to use the Plotter."
      );
    }

    const panel = await webviewProvider.openWebview(
      PLOTTER_PANEL_ID,
      "Arduino: Serial Plotter",
      "plotter",
      vscode.ViewColumn.Two
    );
    this.currentWebviewPanel = panel;

    panel.onDidDispose(() => {
      if (this.currentWebviewPanel === panel) {
        this.currentWebviewPanel = undefined;
      }
    });

    webviewProvider.setMessageHandler?.<SerialPlotterWebviewRequest>(
      PLOTTER_PANEL_ID,
      panel,
      async (message) => {
        if (message.type === "SERIAL_PLOTTER_READY") {
          this.postPlotterState();
        } else if (message.type === "SERIAL_SEND") {
          const ending =
            (message.lineEnding as LineEnding | undefined) ??
            this.settings.monitorLineEnding;
          this.write(message.data, ending);
        } else if (message.type === "SERIAL_EXPORT_CSV") {
          const uri = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file("serial-plotter-data.csv"),
            filters: { "CSV Files": ["csv"] },
            saveLabel: "Export CSV",
          });
          if (uri) {
            await fs.promises.writeFile(uri.fsPath, message.csv, "utf8");
            vscode.window.showInformationMessage(
              `Exported serial data to ${uri.fsPath}`
            );
          }
        }
      }
    );

    this.postPlotterState();
    return panel;
  }

  /**
   * Opens the Pro Serial Studio Webview (line-buffered TX, command history,
   * macros, Hex/ASCII, DTR/RTS reset, auto-reconnect, logging, and crash decoder).
   */
  async openStudioWebview(webviewProvider: WebviewProvider) {
    const panel = await webviewProvider.openWebview(
      STUDIO_PANEL_ID,
      "Arduino: Serial Studio",
      "studio",
      vscode.ViewColumn.Two
    );
    this.studioWebviewPanel = panel;

    panel.onDidDispose(() => {
      if (this.studioWebviewPanel === panel) {
        this.studioWebviewPanel = undefined;
      }
    });

    webviewProvider.setMessageHandler?.<SerialStudioWebviewRequest>(
      STUDIO_PANEL_ID,
      panel,
      async (message) => {
        await this.handleStudioMessage(message);
      }
    );

    if (!this.connected) {
      const sel = this.selector.getSelection();
      if (sel.portAddress && sel.fqbn) {
        this.startMonitor(
          sel.portAddress,
          sel.fqbn,
          this.settings.monitorBaudRate
        );
      }
    }

    this.postStudioState();
    return panel;
  }

  private async handleStudioMessage(
    message: SerialStudioWebviewRequest
  ): Promise<void> {
    switch (message.type) {
      case "STUDIO_READY":
        this.postStudioState();
        break;
      case "STUDIO_SEND": {
        const ending =
          (message.lineEnding as LineEnding | undefined) ??
          this.settings.monitorLineEnding;
        this.write(message.data, ending);
        break;
      }
      case "STUDIO_CONNECT":
        await this.connectStream();
        break;
      case "STUDIO_DISCONNECT":
        this.disconnect();
        break;
      case "STUDIO_RESET_BOARD":
        await this.resetBoard();
        break;
      case "STUDIO_SET_BAUD":
        await this.settings.update("monitor.baudRate", message.baudRate);
        this.activeBaudRate = message.baudRate;
        if (this.connected && this.monitorConnection?.updateConfig) {
          this.monitorConnection.updateConfig({
            baudrate: String(message.baudRate),
          });
          this.updateMonitorState("connected");
        }
        break;
      case "STUDIO_SET_AUTO_RECONNECT":
        this.autoReconnect = message.enabled;
        this.postStudioState();
        break;
      case "STUDIO_TOGGLE_LOG":
        await this.toggleSessionLogging();
        break;
      case "STUDIO_OPEN_LOCATION": {
        const doc = await vscode.workspace.openTextDocument(message.file);
        const lineIdx = Math.max(0, message.line - 1);
        const pos = new vscode.Position(lineIdx, 0);
        await vscode.window.showTextDocument(doc, {
          selection: new vscode.Range(pos, pos),
        });
        break;
      }
      default:
        break;
    }
  }

  private async toggleSessionLogging(): Promise<void> {
    if (this.logStream) {
      this.stopLogging();
      this.postStudioState();
      return;
    }
    const uri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file("arduino-serial-session.log"),
      filters: { "Log Files": ["log", "txt"] },
      saveLabel: "Start Logging",
    });
    if (!uri) {
      return;
    }
    this.logFilePath = uri.fsPath;
    this.logStream = fs.createWriteStream(uri.fsPath, { flags: "a" });
    this.postStudioState();
  }

  private stopLogging(): void {
    if (this.logStream) {
      this.logStream.end();
      this.logStream = null;
      this.logFilePath = undefined;
    }
  }

  /**
   * Starts the gRPC monitor connection.
   */
  private startMonitor(
    portAddress: string,
    fqbn: string,
    baudRate: number
  ): void {
    if (this.connected) {
      return;
    }
    this.activePortAddress = portAddress;
    this.activeFqbn = fqbn;
    this.activeBaudRate = baudRate;
    this.pendingAutoReconnect = false;
    this.updateMonitorState("connecting");

    try {
      const connection = this.client.openMonitor(
        { address: portAddress, protocol: "serial" },
        fqbn,
        { baudrate: String(baudRate) }
      );
      this.monitorConnection = connection;
      this.connected = true;
      this.updateMonitorState("connected");

      connection.onData((data) => {
        this.handleIncomingBytes(data);
      });

      connection.onError?.((error) => {
        if (this.monitorConnection !== connection) {
          return;
        }
        this.monitorConnection = null;
        this.connected = false;
        this.pendingAutoReconnect = this.autoReconnect && !this.paused;
        this.writeEmitter?.fire(
          `\r\n\x1b[1;31m── Connection error: ${error.message} ──\x1b[0m\r\n`
        );
        this.outputChannel.appendLine(
          `[Monitor] Stream error: ${error.message}`
        );
        this.updateMonitorState("error", error.message);
        vscode.commands.executeCommand(
          "setContext",
          "arduinoUnified.serialMonitorOpen",
          false
        );
      });

      connection.onEnd?.(() => {
        if (this.monitorConnection !== connection) {
          return;
        }
        this.monitorConnection = null;
        this.connected = false;
        if (!this.paused) {
          this.pendingAutoReconnect = this.autoReconnect;
          this.writeEmitter?.fire(
            "\r\n\x1b[1;33m── Port disconnected ──\x1b[0m\r\n"
          );
          this.outputChannel.appendLine("[Monitor] Stream ended");
          this.updateMonitorState(
            "disconnected",
            this.autoReconnect
              ? "Port disconnected (waiting to auto-reconnect...)"
              : "Port disconnected"
          );
          vscode.commands.executeCommand(
            "setContext",
            "arduinoUnified.serialMonitorOpen",
            false
          );
        }
      });

      this.outputChannel.appendLine(
        `[Monitor] Connected to ${portAddress} at ${baudRate} baud`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.connected = false;
      this.monitorConnection = null;
      this.writeEmitter?.fire(
        `\r\n\x1b[1;31mFailed to connect: ${message}\x1b[0m\r\n`
      );
      this.outputChannel.appendLine(`[Monitor] Connection failed: ${message}`);
      this.updateMonitorState("error", message);
    }
  }

  private handleIncomingBytes(data: Uint8Array): void {
    const text = new TextDecoder().decode(data);
    const displayText = this.formatOutput(text);
    this.writeEmitter?.fire(displayText);

    if (this.logStream) {
      this.logStream.write(text);
    }

    // Complete-line buffering for AI buffer, capture listeners, and crash decoder
    const completeLines = this.lineBuffer.push(text);
    for (const line of completeLines) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      this.outputBuffer.push(trimmed);
      if (this.outputBuffer.length > this.maxBufferLines) {
        this.outputBuffer.shift();
      }
      for (const listener of this.lineListeners) {
        listener(trimmed);
      }
      this.inspectLineForCrash(trimmed);
    }

    if (this.currentWebviewPanel) {
      const msg: SerialPlotterHostMessage = {
        type: "SERIAL_DATA",
        data: text,
      };
      this.currentWebviewPanel.webview.postMessage(msg);
    }

    if (this.studioWebviewPanel) {
      const msg: SerialStudioHostMessage = {
        type: "STUDIO_RX",
        data: text,
        bytes: Array.from(data),
        timestamp: Date.now(),
      };
      this.studioWebviewPanel.webview.postMessage(msg);
    }
  }

  private inspectLineForCrash(line: string): void {
    const addresses = extractCrashAddresses(line);
    if (addresses.length === 0) {
      return;
    }
    const lastBuild = this.stateStore?.getLastBuild();
    if (!lastBuild?.buildPath) {
      return;
    }

    decodeCrashBacktrace(
      addresses,
      lastBuild.buildPath,
      lastBuild.buildProperties
    )
      .then((frames) => {
        if (frames.length === 0) {
          return;
        }
        this.outputChannel.appendLine("[Crash Decoder] Decoded stack trace:");
        for (const frame of frames) {
          this.outputChannel.appendLine(
            `  ${frame.address}: ${frame.fn} at ${frame.file}:${frame.line}`
          );
        }
        if (this.studioWebviewPanel) {
          const msg: SerialStudioHostMessage = {
            type: "STUDIO_CRASH_DECODED",
            rawLine: line,
            frames,
          };
          this.studioWebviewPanel.webview.postMessage(msg);
        }
      })
      .catch(() => {
        // Ignore decoding failures gracefully
      });
  }

  /**
   * Synchronizes monitor status with ExtensionStateStore, Plotter, and Serial Studio.
   */
  private updateMonitorState(
    status: SerialMonitorStatus,
    message?: string
  ): void {
    this.connectionStatus = status;
    this.lastStatusMessage = message;
    this.stateStore?.setSerialMonitorState({
      status,
      portAddress: this.activePortAddress,
      baudRate: this.activeBaudRate,
      message,
    });
    this.postPlotterState();
    this.postStudioState();
  }

  private postPlotterState(): void {
    if (!this.currentWebviewPanel) {
      return;
    }
    const msg: SerialPlotterHostMessage = {
      type: "SERIAL_STATE",
      status: this.connectionStatus,
      portAddress: this.activePortAddress,
      baudRate: this.activeBaudRate,
      message: this.lastStatusMessage,
    };
    this.currentWebviewPanel.webview.postMessage(msg);
  }

  private postStudioState(): void {
    if (!this.studioWebviewPanel) {
      return;
    }
    const msg: SerialStudioHostMessage = {
      type: "STUDIO_STATE",
      status: this.connectionStatus,
      portAddress: this.activePortAddress,
      baudRate: this.activeBaudRate ?? this.settings.monitorBaudRate,
      lineEnding: this.settings.monitorLineEnding,
      autoReconnect: this.autoReconnect,
      loggingPath: this.logFilePath,
      message: this.lastStatusMessage,
    };
    this.studioWebviewPanel.webview.postMessage(msg);
  }

  /**
   * Handles user input from the pseudo-terminal.
   */
  private handleInput(data: string): void {
    if (!(this.connected && this.monitorConnection)) {
      return;
    }

    if (data === "\x03") {
      this.disconnect();
      return;
    }

    if (data === "\r") {
      this.writeEmitter?.fire("\r\n");
    } else {
      this.writeEmitter?.fire(data);
    }

    if (data === "\r") {
      const lineEnding = LINE_ENDINGS[this.settings.monitorLineEnding];
      const fullData = data.replace("\r", "") + lineEnding;
      const encoded = new TextEncoder().encode(fullData);
      this.monitorConnection.write(encoded);
    } else {
      const encoded = new TextEncoder().encode(data);
      this.monitorConnection.write(encoded);
    }
  }

  /**
   * Formats serial output text, converting newlines for terminal display.
   */
  private formatOutput(text: string): string {
    let result = text.replace(/\n/g, "\r\n");

    if (this.settings.monitorTimestamp) {
      const now = new Date();
      const timestamp = `${now.getHours().toString().padStart(2, "0")}:${now.getMinutes().toString().padStart(2, "0")}:${now.getSeconds().toString().padStart(2, "0")}.${now.getMilliseconds().toString().padStart(3, "0")}`;
      result = result.replace(/\r\n/g, `\r\n\x1b[90m[${timestamp}]\x1b[0m `);
    }

    return result;
  }

  /**
   * Prompts user to change baud rate.
   */
  private async changeBaudRate(): Promise<void> {
    const baudRates = [
      300, 1200, 2400, 4800, 9600, 19_200, 38_400, 57_600, 115_200, 230_400,
      460_800, 921_600,
    ];
    const current = this.settings.monitorBaudRate;

    const items = baudRates.map((rate) => ({
      label: `${rate}`,
      description: rate === current ? "(current)" : undefined,
      rate,
    }));

    const selected = await vscode.window.showQuickPick(items, {
      placeHolder: "Select baud rate",
    });

    if (selected) {
      await this.settings.update("monitor.baudRate", selected.rate);

      if (this.connected) {
        this.disconnect();
        await this.connect();
      }
    }
  }
}
