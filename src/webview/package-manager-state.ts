import type { WebviewOperation } from "./protocol";

/**
 * Retryable action captured whenever an async webview request fails so the
 * user can re-trigger the exact failed operation with one click.
 */
export type RetryablePackageAction =
  | { query: string; type: "search" }
  | { id: string; type: "install" }
  | { id: string; type: "uninstall"; version?: string }
  | { type: "update-index" };

export interface PackageProgressState {
  message?: string;
  percent?: number;
  targetId: string;
}

export interface PackageErrorState {
  message: string;
  operation: WebviewOperation;
  retryable: boolean;
  targetId?: string;
}

export interface PackageManagerState<T> {
  activeRequestId: number;
  error: PackageErrorState | null;
  installingId: string | null;
  lastFailedAction: RetryablePackageAction | null;
  loading: boolean;
  progress: PackageProgressState | null;
  refreshingIndex: boolean;
  results: T[];
  uninstallingId: string | null;
}

export type PackageManagerAction<T> =
  | { requestId: number; type: "SEARCH_START" }
  | { data: T[]; requestId?: number; type: "SEARCH_RESULTS" }
  | { id: string; type: "INSTALL_START" }
  | {
      id: string;
      message?: string;
      percent?: number;
      type: "PROGRESS";
    }
  | {
      id: string;
      mapInstalled: (item: T) => T;
      type: "INSTALL_COMPLETE";
    }
  | { id: string; type: "UNINSTALL_START" }
  | {
      id: string;
      mapUninstalled: (item: T) => T;
      type: "UNINSTALL_COMPLETE";
    }
  | { type: "INDEX_UPDATE_START" }
  | { type: "INDEX_UPDATED" }
  | {
      error: PackageErrorState;
      failedAction: RetryablePackageAction | null;
      requestId?: number;
      type: "ERROR";
    }
  | { type: "DISMISS_ERROR" };

export function createInitialPackageManagerState<T>(): PackageManagerState<T> {
  return {
    activeRequestId: 0,
    error: null,
    installingId: null,
    lastFailedAction: null,
    loading: false,
    progress: null,
    refreshingIndex: false,
    results: [],
    uninstallingId: null,
  };
}

/**
 * Pure reducer governing Board Manager and Library Manager webview states.
 * Guarantees that any ERROR event clears every in-flight loading/install/
 * uninstall/progress flag so buttons can never become permanently stuck.
 */
export function packageManagerReducer<T>(
  state: PackageManagerState<T>,
  action: PackageManagerAction<T>
): PackageManagerState<T> {
  switch (action.type) {
    case "SEARCH_START":
      return {
        ...state,
        activeRequestId: action.requestId,
        error: null,
        lastFailedAction: null,
        loading: true,
      };

    case "SEARCH_RESULTS":
      if (
        action.requestId !== undefined &&
        action.requestId !== state.activeRequestId
      ) {
        return state;
      }
      return {
        ...state,
        loading: false,
        results: action.data,
      };

    case "INSTALL_START":
      return {
        ...state,
        error: null,
        installingId: action.id,
        lastFailedAction: null,
        progress: { message: "Starting installation...", targetId: action.id },
      };

    case "PROGRESS":
      if (
        state.installingId !== action.id &&
        state.uninstallingId !== action.id
      ) {
        return state;
      }
      return {
        ...state,
        progress: {
          message: action.message,
          percent: action.percent,
          targetId: action.id,
        },
      };

    case "INSTALL_COMPLETE":
      return {
        ...state,
        installingId: null,
        progress: null,
        results: state.results.map(action.mapInstalled),
      };

    case "UNINSTALL_START":
      return {
        ...state,
        error: null,
        lastFailedAction: null,
        progress: { message: "Uninstalling...", targetId: action.id },
        uninstallingId: action.id,
      };

    case "UNINSTALL_COMPLETE":
      return {
        ...state,
        progress: null,
        results: state.results.map(action.mapUninstalled),
        uninstallingId: null,
      };

    case "INDEX_UPDATE_START":
      return {
        ...state,
        error: null,
        lastFailedAction: null,
        refreshingIndex: true,
      };

    case "INDEX_UPDATED":
      return {
        ...state,
        refreshingIndex: false,
      };

    case "ERROR":
      if (
        action.error.operation === "search" &&
        action.requestId !== undefined &&
        action.requestId !== state.activeRequestId
      ) {
        return state;
      }
      return {
        ...state,
        error: action.error,
        installingId: null,
        lastFailedAction: action.error.retryable ? action.failedAction : null,
        loading: false,
        progress: null,
        refreshingIndex: false,
        uninstallingId: null,
      };

    case "DISMISS_ERROR":
      return {
        ...state,
        error: null,
        lastFailedAction: null,
      };

    default:
      return state;
  }
}
