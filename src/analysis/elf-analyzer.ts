import { execFile } from "node:child_process";
import * as path from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import { findCompiledElf } from "../monitor/crash-decoder";
import type { ExtensionStateStore } from "../state/extension-state";
import type {
  MemoryAnalyzerHostMessage,
  MemoryAnalyzerWebviewRequest,
  MemoryComponentBreakdownDTO,
  MemorySymbolDTO,
} from "../webview/protocol";
import type { WebviewProvider } from "../webview/webview-provider";
import type { MemoryBuildTracker } from "./memory-tracker";

const execFileAsync = promisify(execFile);
const MEMORY_PANEL_ID = "arduinoUnified.memoryAnalyzer";
const NM_LINE_PATTERN = /^([0-9a-fA-F]+)\s+(\d+)\s+([a-zA-Z])\s+(.+)$/;
const SOURCE_LOC_PATTERN = /^(.+):(\d+)$/;

/**
 * Resolves the board toolchain's `nm` binary from `BuilderResult.buildProperties`.
 */
export function resolveNmPath(
  buildProperties: readonly string[] | undefined
): string | null {
  if (!buildProperties?.length) {
    return null;
  }
  const props = new Map<string, string>();
  for (const entry of buildProperties) {
    const idx = entry.indexOf("=");
    if (idx > 0) {
      props.set(entry.slice(0, idx).trim(), entry.slice(idx + 1).trim());
    }
  }
  const compilerPath = props.get("compiler.path") ?? "";
  const elfCmd =
    props.get("compiler.c.elf.cmd") ??
    props.get("compiler.cpp.cmd") ??
    props.get("compiler.c.cmd") ??
    "";
  if (!(compilerPath && elfCmd)) {
    return null;
  }

  const baseCmd = elfCmd.replace(/\.exe$/i, "");
  const nmCmd = baseCmd.replace(/(?:g\+\+|gcc|clang\+\+|clang)$/i, "nm");
  if (nmCmd === baseCmd) {
    return null;
  }
  const ext = process.platform === "win32" ? ".exe" : "";
  return path.join(compilerPath, `${nmCmd}${ext}`);
}

/**
 * Classifies an ELF `nm` symbol type character into Flash vs RAM region.
 */
function classifySymbolRegion(typeChar: string): "flash" | "ram" | null {
  const upper = typeChar.toUpperCase();
  if (upper === "T" || upper === "R" || upper === "W") {
    return "flash";
  }
  if (upper === "D" || upper === "B" || upper === "G" || upper === "S") {
    return "ram";
  }
  return null;
}

/**
 * Infers a human-friendly owner label (Library name, Sketch, or Core/Toolchain)
 * from a symbol's source file path.
 */
export function attributeSymbolOwner(
  sourceFile: string | undefined,
  sketchDir: string
): string {
  if (!sourceFile) {
    return "Core / Precompiled";
  }
  const normalized = sourceFile.replaceAll("\\", "/");
  const normalizedSketch = sketchDir.replaceAll("\\", "/");
  if (normalized.startsWith(normalizedSketch)) {
    return `Sketch (${path.basename(sketchDir)})`;
  }
  const libMatch = /\/libraries\/([^/]+)\//i.exec(normalized);
  if (libMatch?.[1]) {
    return `Library: ${libMatch[1]}`;
  }
  const coreMatch = /\/cores\/([^/]+)\//i.exec(normalized);
  if (coreMatch?.[1]) {
    return `Core: ${coreMatch[1]}`;
  }
  return "Core / Toolchain";
}

/**
 * Parses `nm --print-size --size-sort --radix=d -C -l` output into structured
 * symbols and aggregated component (library/sketch/core) totals.
 */
export function parseNmOutput(
  stdout: string,
  sketchDir: string
): {
  components: MemoryComponentBreakdownDTO[];
  symbols: MemorySymbolDTO[];
} {
  const symbols: MemorySymbolDTO[] = [];
  const componentMap = new Map<
    string,
    { flashBytes: number; name: string; ramBytes: number; symbolCount: number }
  >();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    const [leftPart, locPart] = trimmed.split("\t");
    const match = NM_LINE_PATTERN.exec(leftPart.trim());
    if (!match) {
      continue;
    }
    const size = Number.parseInt(match[2], 10);
    const typeChar = match[3];
    const name = match[4].trim();
    const region = classifySymbolRegion(typeChar);
    if (!region || Number.isNaN(size) || size <= 0) {
      continue;
    }

    let file: string | undefined;
    let line: number | undefined;
    if (locPart) {
      const locMatch = SOURCE_LOC_PATTERN.exec(locPart.trim());
      if (locMatch) {
        file = locMatch[1];
        line = Number.parseInt(locMatch[2], 10);
      } else {
        file = locPart.trim();
      }
    }

    const owner = attributeSymbolOwner(file, sketchDir);
    symbols.push({
      name,
      size,
      region,
      section: typeChar,
      owner,
      file,
      line,
    });

    const existing = componentMap.get(owner) ?? {
      name: owner,
      flashBytes: 0,
      ramBytes: 0,
      symbolCount: 0,
    };
    if (region === "flash") {
      existing.flashBytes += size;
    } else {
      existing.ramBytes += size;
    }
    existing.symbolCount += 1;
    componentMap.set(owner, existing);
  }

  symbols.sort((a, b) => b.size - a.size);
  const components = [...componentMap.values()].sort(
    (a, b) => b.flashBytes + b.ramBytes - (a.flashBytes + a.ramBytes)
  );

  return {
    symbols: symbols.slice(0, 300),
    components,
  };
}

/**
 * Runs ELF symbol analysis for the latest build and opens the interactive Memory Analyzer webview.
 */
export async function openMemoryAnalyzerWebview(
  webviewProvider: WebviewProvider,
  stateStore: ExtensionStateStore,
  memoryTracker: MemoryBuildTracker
): Promise<void> {
  const lastBuild = stateStore.getLastBuild();
  if (!lastBuild?.buildPath) {
    const action = await vscode.window.showInformationMessage(
      "Compile your sketch first to inspect ELF Flash & RAM memory usage.",
      "Compile Sketch"
    );
    if (action === "Compile Sketch") {
      await vscode.commands.executeCommand("arduinoUnified.compile");
    }
    return;
  }

  const panel = await webviewProvider.openWebview(
    MEMORY_PANEL_ID,
    "Arduino: Memory Analyzer",
    "memory",
    vscode.ViewColumn.Beside
  );

  const sendAnalysis = async (): Promise<void> => {
    const currentBuild = stateStore.getLastBuild();
    if (!currentBuild?.buildPath) {
      return;
    }

    let symbols: MemorySymbolDTO[] = [];
    let components: MemoryComponentBreakdownDTO[] = [];
    let note: string | undefined;

    const nmPath = resolveNmPath(currentBuild.buildProperties);
    const elfPath = await findCompiledElf(currentBuild.buildPath);

    if (nmPath && elfPath) {
      try {
        const { stdout } = await execFileAsync(nmPath, [
          "--print-size",
          "--size-sort",
          "--radix=d",
          "-C",
          "-l",
          elfPath,
        ]);
        const parsed = parseNmOutput(stdout, currentBuild.sketchDir);
        symbols = parsed.symbols;
        components = parsed.components;
      } catch (err) {
        note = `Toolchain nm analysis unavailable: ${err instanceof Error ? err.message : String(err)}`;
      }
    } else {
      note =
        "Symbol-level ELF breakdown unavailable (showing section totals from last compile).";
    }

    const msg: MemoryAnalyzerHostMessage = {
      type: "MEMORY_ANALYSIS_DATA",
      fqbn: currentBuild.fqbn,
      sketchName: path.basename(currentBuild.sketchDir),
      sections: memoryTracker.getLatestSnapshots(),
      components,
      symbols,
      note,
    };
    panel.webview.postMessage(msg);
  };

  webviewProvider.setMessageHandler<MemoryAnalyzerWebviewRequest>(
    MEMORY_PANEL_ID,
    panel,
    async (message) => {
      if (
        message.type === "MEMORY_READY" ||
        message.type === "MEMORY_REFRESH"
      ) {
        await sendAnalysis();
      } else if (message.type === "MEMORY_OPEN_LOCATION") {
        const doc = await vscode.workspace.openTextDocument(message.file);
        const lineIdx = Math.max(0, (message.line ?? 1) - 1);
        const pos = new vscode.Position(lineIdx, 0);
        await vscode.window.showTextDocument(doc, {
          selection: new vscode.Range(pos, pos),
        });
      }
    }
  );

  await sendAnalysis();
}
