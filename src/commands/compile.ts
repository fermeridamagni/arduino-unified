import * as path from "node:path";
import * as vscode from "vscode";
import type { BoardConfigStore } from "../boards/config-store";
import type { BoardSelector } from "../boards/selector";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { ArduinoSettings } from "../config/settings";
import type { ArduinoLanguageServer } from "../language/server";
import {
  ensureSketchMainFile,
  resolveActiveSketchDir,
  validateBoardAndPortSelection,
} from "../sketches/sketch-service";
import {
  type ExtensionStateStore,
  formatFriendlyError,
} from "../state/extension-state";

/**
 * Related location/note attached to a compiler diagnostic (e.g. include chain or gcc note).
 */
export interface CompileDiagnosticRelated {
  column: number;
  file: string;
  line: number;
  message: string;
}

/**
 * Parsed compile error with file location and optional related notes/context.
 */
export interface CompileError {
  column: number;
  file: string;
  line: number;
  message: string;
  related?: CompileDiagnosticRelated[];
  severity: vscode.DiagnosticSeverity;
}

/**
 * Raw structured diagnostic emitted by Arduino CLI `BuilderResult.diagnostics`.
 */
export interface RawBuilderDiagnostic {
  column?: number | string;
  context?: Array<{
    column?: number | string;
    file?: string;
    line?: number | string;
    message?: string;
  }>;
  file?: string;
  line?: number | string;
  message?: string;
  notes?: Array<{
    column?: number | string;
    file?: string;
    line?: number | string;
    message?: string;
  }>;
  severity?: string;
}

/**
 * Compile result with memory usage, build properties, and libraries metadata.
 */
export interface CompileResult {
  buildPath?: string;
  buildProperties?: string[];
  cancelled?: boolean;
  errors: CompileError[];
  executableSectionsSize?: Array<{
    name: string;
    size: number;
    maxSize: number;
  }>;
  missingPlatformId?: string;
  success: boolean;
  usedLibraries?: Array<{ installDir?: string; name: string; version: string }>;
}

/**
 * Options for invoking `compileSketch` programmatically.
 */
export interface CompileSketchOptions {
  clean?: boolean;
  exportBinary?: boolean;
  fqbnOverride?: string;
  optimizeForDebug?: boolean;
  /** Suppresses modal/toast completion notifications (useful for tasks/AI tools). */
  silent?: boolean;
  sketchPathOverride?: string;
  /** Used when called inside an already-locked parent operation (e.g. auto-verify in upload). */
  skipExclusiveLock?: boolean;
}

const COMPILER_ERROR_PATTERN =
  /^(.+?):(\d+):(\d+):\s*(error|warning|note):\s*(.+)$/gm;

/**
 * Registers compile-related commands.
 */
export function registerCompileCommands(
  context: vscode.ExtensionContext,
  client: ArduinoGrpcClient,
  selector: BoardSelector,
  configStore: BoardConfigStore,
  settings: ArduinoSettings,
  outputChannel: vscode.OutputChannel,
  diagnosticCollection: vscode.DiagnosticCollection,
  languageServer?: ArduinoLanguageServer,
  stateStore?: ExtensionStateStore
): void {
  // Arduino: Compile Sketch
  context.subscriptions.push(
    vscode.commands.registerCommand("arduinoUnified.compile", () =>
      compileSketch(
        client,
        selector,
        configStore,
        settings,
        outputChannel,
        diagnosticCollection,
        languageServer,
        undefined,
        stateStore
      )
    )
  );

  // Arduino: Export Compiled Binary
  context.subscriptions.push(
    vscode.commands.registerCommand("arduinoUnified.exportBinary", () =>
      compileSketch(
        client,
        selector,
        configStore,
        settings,
        outputChannel,
        diagnosticCollection,
        languageServer,
        { exportBinary: true },
        stateStore
      )
    )
  );
}

/**
 * Synchronizes dirty editor buffers inside `sketchDir` before compiling:
 * - When `saveBeforeCompile` is true, saves modified sketch files to disk.
 * - When false, returns a `source_override` map (relative POSIX paths -> buffer text)
 *   so Arduino CLI compiles the unsaved in-memory code instead of stale files on disk.
 */
export async function collectSourceOverrides(
  sketchDir: string,
  saveBeforeCompile: boolean,
  documents: readonly vscode.TextDocument[] = vscode.workspace.textDocuments ??
    []
): Promise<Record<string, string>> {
  const overrides: Record<string, string> = {};
  const resolvedSketchDir = path.resolve(sketchDir);

  for (const doc of documents) {
    if (!doc.isDirty || doc.isUntitled) {
      continue;
    }
    const resolvedDocPath = path.resolve(doc.fileName);
    const rel = path.relative(resolvedSketchDir, resolvedDocPath);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      continue;
    }

    if (saveBeforeCompile) {
      try {
        await doc.save();
      } catch {
        // Fall back to source_override if saving fails (e.g., read-only file)
        overrides[rel.split(path.sep).join("/")] = doc.getText();
      }
    } else {
      overrides[rel.split(path.sep).join("/")] = doc.getText();
    }
  }

  return overrides;
}

function mapDiagnosticSeverity(severity?: string): vscode.DiagnosticSeverity {
  const normalized = (severity ?? "").toLowerCase();
  if (normalized === "error" || normalized === "fatal") {
    return vscode.DiagnosticSeverity.Error;
  }
  if (normalized === "warning") {
    return vscode.DiagnosticSeverity.Warning;
  }
  return vscode.DiagnosticSeverity.Information;
}

function extractRelatedLocations(
  entries:
    | Array<{
        column?: number | string;
        file?: string;
        line?: number | string;
        message?: string;
      }>
    | undefined
): CompileDiagnosticRelated[] {
  const related: CompileDiagnosticRelated[] = [];
  for (const item of entries ?? []) {
    if (item.file && item.message) {
      related.push({
        file: item.file,
        line: Math.max(1, Number(item.line ?? 1)),
        column: Math.max(1, Number(item.column ?? 1)),
        message: item.message,
      });
    }
  }
  return related;
}

/**
 * Converts structured `BuilderResult.diagnostics` into `CompileError` entries
 * preserving include-chain `context` and compiler `notes` as related info.
 */
export function convertBuilderDiagnostics(
  rawDiagnostics: RawBuilderDiagnostic[] | undefined,
  fallbackFile?: string
): CompileError[] {
  if (!Array.isArray(rawDiagnostics) || rawDiagnostics.length === 0) {
    return [];
  }

  const results: CompileError[] = [];
  for (const diag of rawDiagnostics) {
    const file = diag.file || fallbackFile || "";
    if (!(file && diag.message)) {
      continue;
    }

    const related = [
      ...extractRelatedLocations(diag.context),
      ...extractRelatedLocations(diag.notes),
    ];

    results.push({
      file,
      line: Math.max(1, Number(diag.line ?? 1)),
      column: Math.max(1, Number(diag.column ?? 1)),
      message: diag.message,
      severity: mapDiagnosticSeverity(diag.severity),
      related: related.length > 0 ? related : undefined,
    });
  }

  return results;
}

/**
 * Extracts normalized executable section sizes from a `CompileResponse.result`.
 */
function extractExecutableSections(
  raw: unknown
): Array<{ maxSize: number; name: string; size: number }> | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  return raw.map((section: Record<string, unknown>) => ({
    name: String(section.name ?? ""),
    size: Number(section.size ?? 0),
    maxSize: Number(section.maxSize ?? section.max_size ?? 0),
  }));
}

/**
 * Extracts normalized `usedLibraries` metadata from a `CompileResponse.result`.
 */
function extractUsedLibraries(
  raw: unknown
): Array<{ installDir?: string; name: string; version: string }> | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  return raw
    .map((lib: Record<string, unknown>) => ({
      name: String(lib.name ?? ""),
      version: String(lib.version ?? ""),
      installDir: (lib.installDir ?? lib.install_dir) as string | undefined,
    }))
    .filter((lib) => Boolean(lib.name));
}

/**
 * Extracts normalized `boardPlatform` reference from a `CompileResponse.result`.
 */
function extractBoardPlatform(raw: unknown):
  | {
      id: string;
      installDir?: string;
      packageUrl?: string;
      version: string;
    }
  | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const id = String(obj.id ?? "");
  if (!id) {
    return undefined;
  }
  return {
    id,
    version: String(obj.version ?? ""),
    installDir: (obj.installDir ?? obj.install_dir) as string | undefined,
    packageUrl: (obj.packageUrl ?? obj.package_url) as string | undefined,
  };
}

/**
 * Logs section sizes and records successful build artifacts/metadata into state.
 */
function finalizeSuccessfulCompile(params: {
  compileResult: Record<string, unknown>;
  expectedMainFile: string;
  fqbn: string;
  languageServer?: ArduinoLanguageServer;
  outputChannel: vscode.OutputChannel;
  sketchDir: string;
  stateStore?: ExtensionStateStore;
  stderrBuffer: string;
}): CompileResult {
  const {
    compileResult,
    expectedMainFile,
    fqbn,
    languageServer,
    outputChannel,
    sketchDir,
    stateStore,
    stderrBuffer,
  } = params;

  const structured = convertBuilderDiagnostics(
    compileResult.diagnostics as RawBuilderDiagnostic[] | undefined,
    expectedMainFile
  );
  const errors =
    structured.length > 0 ? structured : parseCompileErrors(stderrBuffer);

  const sections = extractExecutableSections(
    compileResult.executableSectionsSize ??
      compileResult.executable_sections_size
  );
  const usedLibraries = extractUsedLibraries(
    compileResult.usedLibraries ?? compileResult.used_libraries
  );
  const buildProperties = (compileResult.buildProperties ??
    compileResult.build_properties) as string[] | undefined;
  const boardPlatform = extractBoardPlatform(
    compileResult.boardPlatform ?? compileResult.board_platform
  );

  if (sections) {
    outputChannel.appendLine("");
    for (const section of sections) {
      const percent =
        section.maxSize > 0
          ? Math.round((section.size / section.maxSize) * 100)
          : 0;
      outputChannel.appendLine(
        `${section.name}: ${section.size} bytes (${percent}% of ${section.maxSize} bytes)`
      );
    }
  }

  outputChannel.appendLine("");
  outputChannel.appendLine("✅ Compilation successful");

  const buildPath = (compileResult.buildPath ?? compileResult.build_path) as
    | string
    | undefined;
  if (buildPath) {
    languageServer?.notifyBuildCompleted(buildPath);
  }

  stateStore?.setLastBuild({
    sketchDir,
    fqbn,
    buildPath,
    timestamp: Date.now(),
    success: true,
    usedLibraries,
    executableSectionsSize: sections,
    buildProperties,
    boardPlatform,
  });

  return {
    success: true,
    buildPath,
    buildProperties,
    usedLibraries,
    executableSectionsSize: sections,
    errors,
  };
}

/**
 * Displays post-compile user notifications when not running in silent mode.
 */
async function showCompileOutcomeNotification(
  result: CompileResult,
  outputChannel: vscode.OutputChannel
): Promise<void> {
  if (result.cancelled) {
    await vscode.window.showInformationMessage("Compilation cancelled.");
    return;
  }
  if (result.success) {
    await vscode.window.showInformationMessage("Compilation successful!");
    return;
  }
  if (result.missingPlatformId) {
    const action = await vscode.window.showErrorMessage(
      `Platform '${result.missingPlatformId}' is not installed. Install it to compile for this board.`,
      "Install Platform",
      "Show Output"
    );
    if (action === "Install Platform") {
      await vscode.commands.executeCommand("arduinoUnified.installPlatform");
    } else if (action === "Show Output") {
      outputChannel.show();
    }
    return;
  }
  const action = await vscode.window.showErrorMessage(
    "Compilation failed. See output for details.",
    "Show Output"
  );
  if (action === "Show Output") {
    outputChannel.show();
  }
}

/**
 * Executes the gRPC compile stream inside a cancellable VS Code progress notification.
 */
async function runCompileStream(params: {
  boardLabel: string;
  client: ArduinoGrpcClient;
  expectedMainFile: string;
  fqbn: string;
  languageServer?: ArduinoLanguageServer;
  options?: CompileSketchOptions;
  outputChannel: vscode.OutputChannel;
  settings: ArduinoSettings;
  sketchDir: string;
  stateStore?: ExtensionStateStore;
}): Promise<CompileResult> {
  const {
    boardLabel,
    client,
    expectedMainFile,
    fqbn,
    languageServer,
    options,
    outputChannel,
    settings,
    sketchDir,
    stateStore,
  } = params;

  const sourceOverride = await collectSourceOverrides(
    sketchDir,
    settings.compileSaveBeforeCompile
  );

  outputChannel.show(true);
  outputChannel.appendLine("");
  outputChannel.appendLine("─".repeat(60));
  outputChannel.appendLine(`Compiling sketch: ${sketchDir}`);
  outputChannel.appendLine(`Board: ${boardLabel}`);
  if (Object.keys(sourceOverride).length > 0) {
    outputChannel.appendLine(
      `Using in-memory overrides for ${Object.keys(sourceOverride).length} unsaved file(s)`
    );
  }
  outputChannel.appendLine("─".repeat(60));

  return vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Compiling for ${boardLabel}...`,
      cancellable: true,
    },
    async (progress, token) => {
      const abortController = new AbortController();
      const cancelSub = token.onCancellationRequested(() => {
        abortController.abort();
      });
      let stderrBuffer = "";

      try {
        const compileResult = await client.compile(
          {
            sketchPath: sketchDir,
            fqbn,
            verbose: settings.compileVerbose,
            warnings: settings.compileWarnings,
            exportDir: options?.exportBinary ? sketchDir : undefined,
            optimizeForDebug:
              options?.optimizeForDebug ?? settings.compileOptimizeForDebug,
            clean: options?.clean,
            sourceOverride,
            signal: abortController.signal,
          },
          (data) => {
            const msg = data as { type: string; text: string };
            if (msg.type === "stdout") {
              outputChannel.append(msg.text);
            } else if (msg.type === "stderr") {
              outputChannel.append(msg.text);
              stderrBuffer += msg.text;
            }
          }
        );

        const finalized = finalizeSuccessfulCompile({
          compileResult,
          expectedMainFile,
          fqbn,
          languageServer,
          outputChannel,
          sketchDir,
          stateStore,
          stderrBuffer,
        });
        progress.report({ message: "Done!" });
        return finalized;
      } catch (error) {
        const isCancelled =
          abortController.signal.aborted ||
          (error instanceof Error &&
            error.message.includes("Operation cancelled"));
        if (isCancelled) {
          outputChannel.appendLine("");
          outputChannel.appendLine("⚠️ Compilation cancelled");
          return { success: false, cancelled: true, errors: [] };
        }

        const errors = parseCompileErrors(stderrBuffer);
        const friendly = formatFriendlyError(error);
        const message = error instanceof Error ? error.message : String(error);
        outputChannel.appendLine("");
        outputChannel.appendLine(`❌ Compilation failed: ${message}`);

        stateStore?.setLastBuild({
          sketchDir,
          fqbn,
          timestamp: Date.now(),
          success: false,
        });

        return {
          success: false,
          errors,
          missingPlatformId: friendly.missingPlatformId,
        };
      } finally {
        cancelSub.dispose();
      }
    }
  );
}

/**
 * Compiles the current sketch with progress reporting, exclusive locking,
 * cancellation support, dirty-buffer syncing, and structured diagnostics.
 */
async function compileSketch(
  client: ArduinoGrpcClient,
  selector: BoardSelector,
  configStore: BoardConfigStore,
  settings: ArduinoSettings,
  outputChannel: vscode.OutputChannel,
  diagnosticCollection: vscode.DiagnosticCollection,
  languageServer?: ArduinoLanguageServer,
  options?: CompileSketchOptions,
  stateStore?: ExtensionStateStore
): Promise<CompileResult | null> {
  if (stateStore) {
    try {
      await stateStore.waitUntilCliReady();
    } catch (error) {
      const friendly = formatFriendlyError(error);
      if (!options?.silent) {
        await vscode.window.showErrorMessage(friendly.message);
      }
      return null;
    }
  }

  const selection = selector.getSelection();
  const effectiveBaseFqbn = options?.fqbnOverride ?? selection.fqbn;

  if (
    !(await validateBoardAndPortSelection(
      { fqbn: effectiveBaseFqbn, portAddress: selection.portAddress },
      { requirePort: false }
    ))
  ) {
    return null;
  }

  const sketchPath =
    options?.sketchPathOverride ??
    (await resolveActiveSketchDir({
      currentSketchDir: languageServer?.getCurrentSketchDir(),
    })) ??
    getSketchPath();

  if (!sketchPath) {
    if (!options?.silent) {
      await vscode.window.showErrorMessage(
        "No sketch file open. Open an .ino file first."
      );
    }
    return null;
  }

  diagnosticCollection.clear();

  const sketchValidation = await ensureSketchMainFile(sketchPath, "compile");
  if (!sketchValidation) {
    return null;
  }

  const sketchDir = sketchValidation.sketchDir;
  const fqbn = options?.fqbnOverride
    ? options.fqbnOverride
    : configStore.getFqbnWithOptions(selection.fqbn ?? "");
  const boardLabel = selection.board?.name ?? fqbn;

  const executeCompile = () =>
    runCompileStream({
      boardLabel,
      client,
      expectedMainFile: sketchValidation.expectedMainFile,
      fqbn,
      languageServer,
      options,
      outputChannel,
      settings,
      sketchDir,
      stateStore,
    });

  let result: CompileResult;
  try {
    if (stateStore && !options?.skipExclusiveLock) {
      result = await stateStore.runExclusiveOperation(
        "compiling",
        path.basename(sketchDir),
        executeCompile
      );
    } else {
      result = await executeCompile();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!options?.silent) {
      await vscode.window.showWarningMessage(message);
    }
    return null;
  }

  applyDiagnostics(result.errors, diagnosticCollection);

  if (!options?.silent) {
    await showCompileOutcomeNotification(result, outputChannel);
  }

  return result;
}

/**
 * Fallback helper returning the path to the current sketch (.ino file or folder).
 */
function getSketchPath(): string | null {
  const editor = vscode.window.activeTextEditor;
  if (
    editor?.document.languageId === "ino" ||
    editor?.document.fileName.endsWith(".ino")
  ) {
    return editor.document.fileName;
  }

  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders?.length) {
    return null;
  }

  return workspaceFolders[0].uri.fsPath;
}

/**
 * Parses compiler error output into structured errors.
 * Matches patterns like: `/path/to/file.ino:10:5: error: message`
 */
function parseCompileErrors(stderr: string): CompileError[] {
  const errors: CompileError[] = [];
  COMPILER_ERROR_PATTERN.lastIndex = 0;

  let match = COMPILER_ERROR_PATTERN.exec(stderr);
  while (match !== null) {
    let severity: vscode.DiagnosticSeverity;
    if (match[4] === "error") {
      severity = vscode.DiagnosticSeverity.Error;
    } else if (match[4] === "warning") {
      severity = vscode.DiagnosticSeverity.Warning;
    } else {
      severity = vscode.DiagnosticSeverity.Information;
    }

    errors.push({
      file: match[1],
      line: Number.parseInt(match[2], 10),
      column: Number.parseInt(match[3], 10),
      message: match[5],
      severity,
    });
    match = COMPILER_ERROR_PATTERN.exec(stderr);
  }

  return errors;
}

/**
 * Applies parsed compile errors as VSCode diagnostics, including related notes/context.
 */
function applyDiagnostics(
  errors: CompileError[],
  diagnosticCollection: vscode.DiagnosticCollection
): void {
  const diagnosticMap = new Map<string, vscode.Diagnostic[]>();

  for (const error of errors) {
    const uri = vscode.Uri.file(error.file);
    const key = uri.toString();

    if (!diagnosticMap.has(key)) {
      diagnosticMap.set(key, []);
    }

    const range = new vscode.Range(
      Math.max(0, error.line - 1),
      Math.max(0, error.column - 1),
      Math.max(0, error.line - 1),
      Number.MAX_SAFE_INTEGER
    );

    const diagnostic = new vscode.Diagnostic(
      range,
      error.message,
      error.severity
    );
    diagnostic.source = "Arduino";

    if (error.related?.length) {
      diagnostic.relatedInformation = error.related.map((rel) => {
        const relRange = new vscode.Range(
          Math.max(0, rel.line - 1),
          Math.max(0, rel.column - 1),
          Math.max(0, rel.line - 1),
          Number.MAX_SAFE_INTEGER
        );
        return new vscode.DiagnosticRelatedInformation(
          new vscode.Location(vscode.Uri.file(rel.file), relRange),
          rel.message
        );
      });
    }

    diagnosticMap.get(key)?.push(diagnostic);
  }

  for (const [uriString, diagnostics] of diagnosticMap) {
    diagnosticCollection.set(vscode.Uri.parse(uriString), diagnostics);
  }
}

export { compileSketch, getSketchPath, parseCompileErrors };
