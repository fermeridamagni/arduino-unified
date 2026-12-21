import * as vscode from "vscode";

/**
 * Lifecycle state of the managed Arduino CLI daemon and gRPC instance.
 */
export type CliStatus =
  | "uninitialized"
  | "initializing"
  | "ready"
  | "restarting"
  | "missing"
  | "error";

/**
 * Active long-running Arduino operation tracked to prevent conflicting runs.
 */
export type OperationKind =
  | "idle"
  | "compiling"
  | "uploading"
  | "installing-platform"
  | "uninstalling-platform"
  | "installing-library"
  | "uninstalling-library"
  | "updating-index"
  | "syncing-environment";

/**
 * Connection state of the Arduino Serial Monitor stream.
 */
export type SerialMonitorStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "paused"
  | "error";

/**
 * Snapshot of the most recent compile output for downstream features
 * (memory gauges, crash decoder, environment snapshot, sidebar, AI context).
 */
export interface LastBuildInfo {
  boardPlatform?: {
    id: string;
    installDir?: string;
    packageUrl?: string;
    version: string;
  };
  buildPath?: string;
  buildProperties?: string[];
  executableSectionsSize?: Array<{
    maxSize: number;
    name: string;
    size: number;
  }>;
  fqbn: string;
  sketchDir: string;
  success: boolean;
  timestamp: number;
  usedLibraries?: Array<{
    installDir?: string;
    name: string;
    version: string;
  }>;
}

/**
 * Summary of the active project's environment sync status for Sidebar & AI.
 */
export interface EnvironmentSummaryState {
  activeProfile?: string;
  hasManifest: boolean;
  manifestPath?: string;
  missingCount: number;
  sketchDir?: string;
  summary?: string;
  synced: boolean;
}

/**
 * Immutable snapshot of core extension runtime state.
 */
export interface ExtensionState {
  cli: {
    message?: string;
    status: CliStatus;
  };
  environment?: EnvironmentSummaryState;
  languageServerRunning: boolean;
  lastBuild?: LastBuildInfo;
  operation: {
    kind: OperationKind;
    message?: string;
    percent?: number;
    target?: string;
  };
  serialMonitor: {
    baudRate?: number;
    message?: string;
    portAddress?: string;
    status: SerialMonitorStatus;
  };
}

/**
 * User-facing error classification used by commands and webview error banners.
 */
export interface FriendlyErrorInfo {
  message: string;
  missingPlatformId?: string;
  retryable: boolean;
}

const MISSING_PLATFORM_REGEX =
  /Platform\s+'([^']+)'\s+not found:\s*platform not installed/i;
const NETWORK_ERROR_REGEX =
  /no such host|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network is unreachable|TLS handshake timeout|context deadline exceeded/i;
const CLI_NOT_READY_REGEX = /No instance created|Not connected to gRPC server/i;

/**
 * Classifies raw gRPC, network, and CLI errors into concise, actionable messages
 * with retryability metadata for webviews and notifications.
 */
export function formatFriendlyError(error: unknown): FriendlyErrorInfo {
  const raw = error instanceof Error ? error.message : String(error);

  const missingPlatform = raw.match(MISSING_PLATFORM_REGEX);
  if (missingPlatform?.[1]) {
    return {
      message: `Board platform '${missingPlatform[1]}' is not installed.`,
      missingPlatformId: missingPlatform[1],
      retryable: false,
    };
  }

  if (NETWORK_ERROR_REGEX.test(raw)) {
    return {
      message: `Network error: unable to reach Arduino servers. Check your internet connection (or disconnect from an offline board Wi-Fi AP) and try again. (${raw})`,
      retryable: true,
    };
  }

  if (CLI_NOT_READY_REGEX.test(raw)) {
    return {
      message:
        "Arduino CLI is still initializing or not running. Wait a moment and try again.",
      retryable: true,
    };
  }

  return {
    message: raw,
    retryable: true,
  };
}

interface ReadinessWaiter {
  reject: (err: Error) => void;
  resolve: () => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Centralized observable state store coordinating CLI readiness, exclusive
 * long-running operations, serial monitor status, and VS Code context keys.
 */
export class ExtensionStateStore implements vscode.Disposable {
  private state: ExtensionState = {
    cli: { status: "uninitialized" },
    languageServerRunning: false,
    operation: { kind: "idle" },
    serialMonitor: { status: "disconnected" },
  };

  private readonly _onDidChangeState =
    new vscode.EventEmitter<ExtensionState>();
  readonly onDidChangeState: vscode.Event<ExtensionState> =
    this._onDidChangeState.event;

  private readinessWaiters: ReadinessWaiter[] = [];

  /**
   * Returns a shallow-cloned snapshot of the current extension state.
   */
  getState(): Readonly<ExtensionState> {
    return {
      cli: { ...this.state.cli },
      environment: this.state.environment
        ? { ...this.state.environment }
        : undefined,
      languageServerRunning: this.state.languageServerRunning,
      lastBuild: this.state.lastBuild ? { ...this.state.lastBuild } : undefined,
      operation: { ...this.state.operation },
      serialMonitor: { ...this.state.serialMonitor },
    };
  }

  /**
   * Updates the tracked project environment sync summary and context key.
   */
  setEnvironmentState(env: EnvironmentSummaryState | undefined): void {
    this.state = {
      ...this.state,
      environment: env ? { ...env } : undefined,
    };
    this.setContextSafe(
      "arduinoUnified.environmentHasMissing",
      Boolean(env && env.missingCount > 0)
    );
    this.emitChange();
  }

  /**
   * Records the most recent compile build result for reuse across views and tools.
   */
  setLastBuild(info: LastBuildInfo): void {
    this.state = {
      ...this.state,
      lastBuild: { ...info },
    };
    this.emitChange();
  }

  /**
   * Returns the latest recorded build info, if any.
   */
  getLastBuild(): LastBuildInfo | undefined {
    return this.state.lastBuild ? { ...this.state.lastBuild } : undefined;
  }

  /**
   * Updates the Arduino CLI daemon/instance lifecycle state and wakes any
   * callers waiting on CLI readiness.
   */
  setCliState(status: CliStatus, message?: string): void {
    this.state = {
      ...this.state,
      cli: { status, message },
    };
    this.setContextSafe("arduinoUnified.cliReady", status === "ready");
    this.emitChange();

    if (status === "ready") {
      this.resolveReadinessWaiters();
    } else if (status === "missing" || status === "error") {
      const reason =
        status === "missing"
          ? "Arduino CLI is not installed. Configure or download Arduino CLI first."
          : (message ?? "Arduino CLI failed to initialize.");
      this.rejectReadinessWaiters(new Error(reason));
    }
  }

  /**
   * Waits until the Arduino CLI daemon and gRPC instance are ready.
   * Resolves immediately when already ready, waits during startup/restart,
   * and rejects with a clear error when CLI is missing, failed, or times out.
   */
  waitUntilCliReady(timeoutMs = 30_000): Promise<void> {
    const { status, message } = this.state.cli;
    if (status === "ready") {
      return Promise.resolve();
    }
    if (status === "missing") {
      return Promise.reject(
        new Error(
          "Arduino CLI is not installed. Configure or download Arduino CLI first."
        )
      );
    }
    if (status === "error") {
      return Promise.reject(
        new Error(message ?? "Arduino CLI failed to initialize.")
      );
    }

    return new Promise<void>((resolve, reject) => {
      const waiter: ReadinessWaiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.readinessWaiters = this.readinessWaiters.filter(
            (w) => w !== waiter
          );
          reject(
            new Error(
              "Timed out waiting for Arduino CLI to finish initializing."
            )
          );
        }, timeoutMs),
      };
      this.readinessWaiters.push(waiter);
    });
  }

  /**
   * Updates the tracked language server running flag and VS Code context key.
   */
  setLanguageServerRunning(running: boolean): void {
    if (this.state.languageServerRunning === running) {
      return;
    }
    this.state = {
      ...this.state,
      languageServerRunning: running,
    };
    this.setContextSafe("arduinoUnified.languageServerRunning", running);
    this.emitChange();
  }

  /**
   * Updates the tracked serial monitor connection state.
   */
  setSerialMonitorState(serialMonitor: ExtensionState["serialMonitor"]): void {
    this.state = {
      ...this.state,
      serialMonitor: { ...serialMonitor },
    };
    this.emitChange();
  }

  /**
   * Runs a long-running operation exclusively so overlapping compiles, uploads,
   * or package installs cannot corrupt shared daemon/discovery state.
   */
  async runExclusiveOperation<T>(
    kind: Exclude<OperationKind, "idle">,
    target: string | undefined,
    fn: (
      reportProgress: (message?: string, percent?: number) => void
    ) => Promise<T>
  ): Promise<T> {
    if (this.state.operation.kind !== "idle") {
      throw new Error(
        `Another Arduino operation (${this.state.operation.kind}) is already in progress. Please wait for it to finish.`
      );
    }

    this.state = {
      ...this.state,
      operation: { kind, target },
    };
    this.setContextSafe("arduinoUnified.busy", true);
    this.emitChange();

    const reportProgress = (message?: string, percent?: number): void => {
      this.state = {
        ...this.state,
        operation: {
          ...this.state.operation,
          message,
          percent,
        },
      };
      this.emitChange();
    };

    try {
      return await fn(reportProgress);
    } finally {
      this.state = {
        ...this.state,
        operation: { kind: "idle" },
      };
      this.setContextSafe("arduinoUnified.busy", false);
      this.emitChange();
    }
  }

  dispose(): void {
    this.rejectReadinessWaiters(new Error("Extension is shutting down."));
    this._onDidChangeState.dispose();
  }

  private resolveReadinessWaiters(): void {
    const waiters = this.readinessWaiters;
    this.readinessWaiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
  }

  private rejectReadinessWaiters(error: Error): void {
    const waiters = this.readinessWaiters;
    this.readinessWaiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  private emitChange(): void {
    this._onDidChangeState.fire(this.getState());
  }

  private setContextSafe(key: string, value: unknown): void {
    try {
      const result = vscode.commands.executeCommand("setContext", key, value);
      if (result && typeof result.then === "function") {
        Promise.resolve(result).catch(() => {});
      }
    } catch {
      // Ignore in test environments where executeCommand is mocked or absent
    }
  }
}
