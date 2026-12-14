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
  boards?: Array<{ fqbn: string; name: string }>;
  description: string;
  id: string;
  installed: boolean;
  installedVersion?: string;
  latestVersion: string;
  maintainer: string;
  name: string;
}

export type PlatformWebviewRequest =
  | { query: string; requestId?: number; type: "PLATFORM_SEARCH" }
  | { id: string; type: "PLATFORM_INSTALL" }
  | { id: string; type: "PLATFORM_UNINSTALL" }
  | { type: "PLATFORM_UPDATE_INDEX" };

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
  | { id: string; type: "PLATFORM_INSTALL_COMPLETE" }
  | { id: string; type: "PLATFORM_UNINSTALL_COMPLETE" }
  | { type: "PLATFORM_INDEX_UPDATED" }
  | WebviewErrorMessage;

// ── Library Manager ──────────────────────────────────────────

export interface LibraryItemDTO {
  author: string;
  category: string;
  installed: boolean;
  installedVersion?: string;
  name: string;
  sentence: string;
  version: string;
}

export type LibraryWebviewRequest =
  | { query: string; requestId?: number; type: "LIBRARY_SEARCH" }
  | { requestId?: number; type: "LIBRARY_LIST_INSTALLED" }
  | { name: string; type: "LIBRARY_INSTALL" }
  | { name: string; type: "LIBRARY_UNINSTALL"; version?: string }
  | { type: "LIBRARY_UPDATE_INDEX" };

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
  | { name: string; type: "LIBRARY_INSTALL_COMPLETE" }
  | { name: string; type: "LIBRARY_UNINSTALL_COMPLETE" }
  | { type: "LIBRARY_INDEX_UPDATED" }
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
  | { csv: string; type: "SERIAL_EXPORT_CSV" };
