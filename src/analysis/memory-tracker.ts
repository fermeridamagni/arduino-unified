import * as vscode from "vscode";
import type {
  ExtensionStateStore,
  LastBuildInfo,
} from "../state/extension-state";

const MEMORY_HISTORY_KEY = "arduinoUnified.lastMemoryByTarget";

export interface MemorySectionSnapshot {
  delta?: number;
  maxSize: number;
  name: string;
  percent: number;
  size: number;
}

/**
 * Formats a signed byte delta cleanly (e.g. `+1.4 KB`, `-256 B`, `±0 B`).
 */
export function formatDeltaBytes(delta: number): string {
  if (delta === 0) {
    return "±0 B";
  }
  const sign = delta > 0 ? "+" : "-";
  const abs = Math.abs(delta);
  if (abs < 1024) {
    return `${sign}${abs} B`;
  }
  return `${sign}${(abs / 1024).toFixed(1)} KB`;
}

/**
 * Computes normalized section percentages and deltas relative to a previous build.
 */
export function computeMemoryDeltas(
  current: ReadonlyArray<{ maxSize: number; name: string; size: number }>,
  previous?: ReadonlyArray<{ maxSize: number; name: string; size: number }>
): MemorySectionSnapshot[] {
  const prevByName = new Map(
    (previous ?? []).map((sec) => [sec.name.toLowerCase(), sec.size])
  );

  return current.map((sec) => {
    const prevSize = prevByName.get(sec.name.toLowerCase());
    const delta = prevSize === undefined ? undefined : sec.size - prevSize;
    const percent =
      sec.maxSize > 0 ? Math.round((sec.size / sec.maxSize) * 100) : 0;
    return {
      name: sec.name,
      size: sec.size,
      maxSize: sec.maxSize,
      percent,
      delta,
    };
  });
}

function classifyFlashAndRam(sections: readonly MemorySectionSnapshot[]): {
  flash?: MemorySectionSnapshot;
  ram?: MemorySectionSnapshot;
} {
  const flash =
    sections.find((s) => /text|flash|program/i.test(s.name)) ?? sections[0];
  const ram =
    sections.find((s) => /data|ram|bss|dynamic/i.test(s.name)) ?? sections[1];
  return { flash, ram };
}

/**
 * MemoryBuildTracker watches `ExtensionStateStore` compile builds, persists
 * previous sizes per `(sketchDir, fqbn)` for delta tracking, and renders a
 * compact Flash/RAM gauge in the VS Code status bar.
 */
export class MemoryBuildTracker implements vscode.Disposable {
  private readonly statusBarItem: vscode.StatusBarItem;
  private readonly workspaceState?: vscode.Memento;
  private readonly subscription: vscode.Disposable;
  private history: Record<
    string,
    Array<{ maxSize: number; name: string; size: number }>
  >;
  private latestSnapshots: MemorySectionSnapshot[] = [];
  private lastBuildTimestamp = 0;

  constructor(
    stateStore: ExtensionStateStore,
    workspaceState?: vscode.Memento
  ) {
    this.workspaceState = workspaceState;
    this.history =
      workspaceState?.get<
        Record<string, Array<{ maxSize: number; name: string; size: number }>>
      >(MEMORY_HISTORY_KEY, {}) ?? {};

    this.statusBarItem = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      97
    );
    this.statusBarItem.command = "arduinoUnified.inspectMemoryUsage";

    this.subscription = stateStore.onDidChangeState((state) => {
      const build = state.lastBuild;
      if (
        build?.success &&
        build.executableSectionsSize?.length &&
        build.timestamp !== this.lastBuildTimestamp
      ) {
        this.recordBuild(build);
      }
    });
  }

  /**
   * Returns the latest section snapshots with build-over-build deltas.
   */
  getLatestSnapshots(): MemorySectionSnapshot[] {
    return [...this.latestSnapshots];
  }

  recordBuild(build: LastBuildInfo): MemorySectionSnapshot[] {
    const sections = build.executableSectionsSize ?? [];
    if (sections.length === 0) {
      return [];
    }
    this.lastBuildTimestamp = build.timestamp;
    const key = `${build.sketchDir}::${build.fqbn}`;
    const prev = this.history[key];
    const snapshots = computeMemoryDeltas(sections, prev);
    this.latestSnapshots = snapshots;

    this.history[key] = sections.map((s) => ({ ...s }));
    Promise.resolve(
      this.workspaceState?.update(MEMORY_HISTORY_KEY, this.history)
    ).catch(() => {});

    this.updateStatusBar(snapshots);
    return snapshots;
  }

  private updateStatusBar(snapshots: readonly MemorySectionSnapshot[]): void {
    const { flash, ram } = classifyFlashAndRam(snapshots);
    const parts: string[] = [];
    let highUsage = false;

    if (flash) {
      const deltaStr =
        flash.delta === undefined ? "" : ` (${formatDeltaBytes(flash.delta)})`;
      parts.push(`Flash: ${flash.percent}%${deltaStr}`);
      if (flash.percent >= 80) {
        highUsage = true;
      }
    }
    if (ram && ram !== flash) {
      const deltaStr =
        ram.delta === undefined ? "" : ` (${formatDeltaBytes(ram.delta)})`;
      parts.push(`RAM: ${ram.percent}%${deltaStr}`);
      if (ram.percent >= 80) {
        highUsage = true;
      }
    }

    if (parts.length === 0) {
      this.statusBarItem.hide();
      return;
    }

    this.statusBarItem.text = `$(pie-chart) ${parts.join(" | ")}`;
    this.statusBarItem.tooltip =
      "Click to open Arduino Unified ELF Memory Analyzer";
    this.statusBarItem.backgroundColor = highUsage
      ? new vscode.ThemeColor("statusBarItem.warningBackground")
      : undefined;
    this.statusBarItem.show();
  }

  dispose(): void {
    this.subscription.dispose();
    this.statusBarItem.dispose();
  }
}
