/**
 * Shared discriminated-union message protocol between the VS Code extension host
 * and React webview panels (Board Manager, Library Manager, Serial Plotter).
 *
 * Kept free of Node/VS Code runtime imports so both `src/` and `webview/src/`
 * import the exact same types with compile-time exhaustiveness checking.
 */

export type WebviewOperation =
  | "search"
  | "install"
  | "uninstall"
  | "update-index"
  | "list-installed"
  | "export";

export interface WebviewErrorMessage {
  message: string;
  operation: WebviewOperation;
  requestId?: number;
  retryable: boolean;
  targetId?: string;
  type: "ERROR";
}

// ── Platform Manager (Board Manager) ─────────────────────────

export interface PlatformItemDTO {
  availableVersions?: string[];
  boards?: Array<{ fqbn: string; name: string }>;
  description: string;
  id: string;
  installed: boolean;
  installedVersion?: string;
  latestVersion: string;
  maintainer: string;
  name: string;
}

export interface BoardUrlPresetDTO {
  id: string;
  name: string;
  url: string;
}

export type PlatformWebviewRequest =
  | { query: string; requestId?: number; type: "PLATFORM_SEARCH" }
  | { id: string; type: "PLATFORM_INSTALL"; version?: string }
  | { id: string; type: "PLATFORM_UNINSTALL" }
  | { type: "PLATFORM_UPDATE_INDEX" }
  | { type: "PLATFORM_GET_URLS" }
  | { type: "PLATFORM_SET_URLS"; urls: string[] };

export type PlatformWebviewResponse =
  | {
      data: PlatformItemDTO[];
      requestId?: number;
      type: "PLATFORM_SEARCH_RESULTS";
    }
  | {
      id: string;
      message?: string;
      percent?: number;
      type: "PLATFORM_PROGRESS";
    }
  | { id: string; installedVersion?: string; type: "PLATFORM_INSTALL_COMPLETE" }
  | { id: string; type: "PLATFORM_UNINSTALL_COMPLETE" }
  | { type: "PLATFORM_INDEX_UPDATED" }
  | {
      presets: BoardUrlPresetDTO[];
      type: "PLATFORM_URLS_UPDATED";
      urls: string[];
    }
  | WebviewErrorMessage;

// ── Library Manager ──────────────────────────────────────────

export interface LibraryItemDTO {
  author: string;
  availableVersions?: string[];
  category: string;
  installed: boolean;
  installedVersion?: string;
  name: string;
  providesIncludes?: string[];
  sentence: string;
  version: string;
}

export type LibraryWebviewRequest =
  | { query: string; requestId?: number; type: "LIBRARY_SEARCH" }
  | { requestId?: number; type: "LIBRARY_LIST_INSTALLED" }
  | { name: string; type: "LIBRARY_INSTALL"; version?: string }
  | { name: string; type: "LIBRARY_UNINSTALL"; version?: string }
  | { type: "LIBRARY_UPDATE_INDEX" }
  | { type: "LIBRARY_UPGRADE_ALL" }
  | { type: "LIBRARY_INSTALL_ZIP" }
  | { type: "LIBRARY_INSTALL_GIT"; url?: string }
  | { includes?: string[]; name: string; type: "LIBRARY_INSERT_INCLUDE" };

export type LibraryWebviewResponse =
  | {
      data: LibraryItemDTO[];
      requestId?: number;
      type: "LIBRARY_SEARCH_RESULTS";
    }
  | {
      data: LibraryItemDTO[];
      requestId?: number;
      type: "LIBRARY_INSTALLED_LIST";
    }
  | {
      message?: string;
      name: string;
      percent?: number;
      type: "LIBRARY_PROGRESS";
    }
  | {
      installedVersion?: string;
      name: string;
      type: "LIBRARY_INSTALL_COMPLETE";
    }
  | { name: string; type: "LIBRARY_UNINSTALL_COMPLETE" }
  | { type: "LIBRARY_INDEX_UPDATED" }
  | { type: "LIBRARY_UPGRADE_ALL_COMPLETE" }
  | WebviewErrorMessage;

// ── Serial Plotter ───────────────────────────────────────────

export type PlotterConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "paused"
  | "error";

export type SerialPlotterHostMessage =
  | { data: string; type: "SERIAL_DATA" }
  | {
      baudRate?: number;
      message?: string;
      portAddress?: string;
      status: PlotterConnectionStatus;
      type: "SERIAL_STATE";
    };

export type SerialPlotterWebviewRequest =
  | { type: "SERIAL_PLOTTER_READY" }
  | { csv: string; type: "SERIAL_EXPORT_CSV" }
  | { data: string; lineEnding?: string; type: "SERIAL_SEND" };

// ── Pro Serial Studio ────────────────────────────────────────

export interface CrashFrameDTO {
  address: string;
  file: string;
  fn: string;
  line: number;
}

export type SerialStudioHostMessage =
  | {
      bytes: number[];
      data: string;
      timestamp: number;
      type: "STUDIO_RX";
    }
  | {
      autoReconnect: boolean;
      baudRate?: number;
      lineEnding: string;
      loggingPath?: string;
      message?: string;
      portAddress?: string;
      status: PlotterConnectionStatus;
      type: "STUDIO_STATE";
    }
  | {
      frames: CrashFrameDTO[];
      rawLine: string;
      type: "STUDIO_CRASH_DECODED";
    };

export type SerialStudioWebviewRequest =
  | { type: "STUDIO_READY" }
  | { data: string; lineEnding?: string; type: "STUDIO_SEND" }
  | { type: "STUDIO_CONNECT" }
  | { type: "STUDIO_DISCONNECT" }
  | { type: "STUDIO_RESET_BOARD" }
  | { baudRate: number; type: "STUDIO_SET_BAUD" }
  | { enabled: boolean; type: "STUDIO_SET_AUTO_RECONNECT" }
  | { type: "STUDIO_TOGGLE_LOG" }
  | { file: string; line: number; type: "STUDIO_OPEN_LOCATION" };

// ── Flash & RAM ELF Memory Analyzer ──────────────────────────

export interface MemorySectionDTO {
  delta?: number;
  maxSize: number;
  name: string;
  percent: number;
  size: number;
}

export interface MemoryComponentBreakdownDTO {
  flashBytes: number;
  name: string;
  ramBytes: number;
  symbolCount: number;
}

export interface MemorySymbolDTO {
  file?: string;
  line?: number;
  name: string;
  owner: string;
  region: "flash" | "ram";
  section: string;
  size: number;
}

export interface MemoryAnalyzerHostMessage {
  components: MemoryComponentBreakdownDTO[];
  fqbn: string;
  note?: string;
  sections: MemorySectionDTO[];
  sketchName: string;
  symbols: MemorySymbolDTO[];
  type: "MEMORY_ANALYSIS_DATA";
}

export type MemoryAnalyzerWebviewRequest =
  | { type: "MEMORY_READY" }
  | { type: "MEMORY_REFRESH" }
  | { file: string; line?: number; type: "MEMORY_OPEN_LOCATION" };

// ── Interactive Board Pinout & Hardware Reference ────────────

export interface PinDefinitionDTO {
  name: string;
  role: string;
  value: string;
}

export interface PinWarningDTO {
  pins: string;
  severity: "info" | "warning" | "error";
  text: string;
}

export interface BoardPinoutHostMessage {
  boardName: string;
  fqbn: string;
  logicVoltage: string;
  pinoutUrl?: string;
  pins: PinDefinitionDTO[];
  type: "PINOUT_DATA";
  variantHeaderPath?: string;
  warnings: PinWarningDTO[];
}

export type BoardPinoutWebviewRequest =
  | { type: "PINOUT_READY" }
  | { type: "PINOUT_REFRESH" }
  | { filePath: string; type: "PINOUT_OPEN_HEADER" };
