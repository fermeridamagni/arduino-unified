import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { ArduinoCliConfig } from "../config/cli-config";
import type { ArduinoSettings } from "../config/settings";
import type { LanguageBinariesManager } from "../language/binaries";
import type { ExtensionStateStore } from "../state/extension-state";

const execFileAsync = promisify(execFile);

const CONFLICTING_EXTENSION_IDS = [
  "llvm-vs-code-extensions.vscode-clangd",
  "ms-vscode.vscode-arduino",
  "vsciot-vscode.vscode-arduino",
  "platformio.platformio-ide",
] as const;

export interface DoctorCheckItem {
  detail: string;
  name: string;
  status: "ok" | "warning" | "error";
}

export interface DoctorReport {
  cacheSizeBytes: number;
  checks: DoctorCheckItem[];
  markdown: string;
}

export interface DoctorDependencies {
  binariesManager: LanguageBinariesManager;
  cliConfig: ArduinoCliConfig;
  client: ArduinoGrpcClient;
  outputChannel: vscode.OutputChannel;
  settings: ArduinoSettings;
  stateStore: ExtensionStateStore;
}

/**
 * Formats a byte count into human-readable units (B, KB, MB, GB).
 */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Replaces the user's home directory with `~` before copying diagnostics to GitHub issues.
 */
export function sanitizeDiagnosticsText(text: string): string {
  const home = os.homedir();
  if (!home) {
    return text;
  }
  return text.split(home).join("~");
}

/**
 * Recursively computes total disk usage of a directory (best-effort).
 */
export async function computeDirectorySize(dirPath: string): Promise<number> {
  let total = 0;
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += await computeDirectorySize(full);
      } else if (entry.isFile()) {
        const stat = await fs.promises.stat(full).catch(() => null);
        if (stat) {
          total += stat.size;
        }
      }
    }
  } catch {
    // Missing or unreadable dir -> 0
  }
  return total;
}

/**
 * Detects installed VS Code extensions known to conflict with Arduino Unified's
 * Clangd/ALS IntelliSense or serial/build commands.
 */
export function detectConflictingExtensions(
  allExtensions: readonly { id: string }[] = vscode.extensions?.all ?? []
): string[] {
  const installedIds = new Set(
    allExtensions.map((ext) => ext.id.toLowerCase())
  );
  return CONFLICTING_EXTENSION_IDS.filter((id) =>
    installedIds.has(id.toLowerCase())
  );
}

/**
 * Checks Linux `dialout` / `uucp` serial port group membership (no-op on macOS/Windows).
 */
export async function checkSerialPermissions(
  platform: NodeJS.Platform = os.platform()
): Promise<DoctorCheckItem> {
  if (platform === "linux") {
    try {
      const { stdout } = await execFileAsync("id", ["-Gn"]);
      const groups = stdout.trim().split(/\s+/);
      if (groups.includes("dialout") || groups.includes("uucp")) {
        return {
          name: "Serial Port Permissions (Linux)",
          status: "ok",
          detail: `User belongs to serial group (${groups.filter((g) => g === "dialout" || g === "uucp").join(", ")}).`,
        };
      }
      return {
        name: "Serial Port Permissions (Linux)",
        status: "warning",
        detail:
          "User is not in 'dialout' or 'uucp' group. Run `sudo usermod -aG dialout $USER` and re-login if uploads/serial fail with EACCES.",
      };
    } catch {
      return {
        name: "Serial Port Permissions (Linux)",
        status: "warning",
        detail: "Unable to query user groups via `id -Gn`.",
      };
    }
  }

  if (platform === "darwin") {
    return {
      name: "Serial Port Drivers (macOS)",
      status: "ok",
      detail:
        "macOS includes built-in CDC/FTDI drivers. For CH340/CP210x clones, ensure vendor VCP drivers are installed if ports don't appear.",
    };
  }

  return {
    name: "Serial Port Drivers (Windows)",
    status: "ok",
    detail:
      "If COM ports are missing for clone boards, install CH340 or Silicon Labs CP210x drivers and close other serial monitors holding the COM port.",
  };
}

/**
 * Formats a `DoctorReport` as a clean Markdown summary ready for preview or GitHub issues.
 */
export function formatDoctorMarkdown(
  checks: readonly DoctorCheckItem[],
  cacheSizeBytes: number
): string {
  const lines = [
    "# Arduino Unified — Environment & Connection Doctor",
    "",
    `- **OS:** ${os.platform()} ${os.release()} (${os.arch()})`,
    `- **VS Code:** ${vscode.version ?? "unknown"}`,
    `- **Download Cache Size:** ${formatByteSize(cacheSizeBytes)}`,
    "",
    "## Diagnostic Checks",
    "",
    "| Status | Check | Details |",
    "| :---: | :--- | :--- |",
  ];

  for (const check of checks) {
    const icon =
      check.status === "ok" ? "✅" : check.status === "warning" ? "⚠️" : "❌";
    lines.push(`| ${icon} | **${check.name}** | ${check.detail} |`);
  }

  return sanitizeDiagnosticsText(lines.join("\n"));
}

async function checkArduinoCliStatus(
  deps: DoctorDependencies
): Promise<DoctorCheckItem> {
  const state = deps.stateStore.getState();
  if (state.cli.status !== "ready") {
    return {
      name: "Arduino CLI",
      status: "error",
      detail: `Daemon state is "${state.cli.status}"${state.cli.message ? `: ${state.cli.message}` : ""}`,
    };
  }
  try {
    const version = await deps.client.getVersion();
    let updateNote = "";
    try {
      const update = await deps.client.checkForArduinoCLIUpdates(false);
      if (update.newestVersion && update.newestVersion !== version) {
        updateNote = ` (Update available: v${update.newestVersion})`;
      }
    } catch {
      // Offline or rate-limited
    }
    return {
      name: "Arduino CLI",
      status: updateNote ? "warning" : "ok",
      detail: `Running v${version}${updateNote}`,
    };
  } catch (error) {
    return {
      name: "Arduino CLI",
      status: "error",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Runs a comprehensive check of CLI, ALS, Clangd, serial permissions,
 * conflicting extensions, download cache, and project environment sync.
 */
export async function runEnvironmentDoctor(
  deps: DoctorDependencies
): Promise<DoctorReport> {
  const checks: DoctorCheckItem[] = [];
  const state = deps.stateStore.getState();

  checks.push(await checkArduinoCliStatus(deps));

  const alsPath = await deps.binariesManager.als.resolvePath();
  const clangdPath = await deps.binariesManager.clangd.resolvePath();
  checks.push({
    name: "IntelliSense Toolchain",
    status: alsPath && clangdPath ? "ok" : "warning",
    detail:
      alsPath && clangdPath
        ? `ALS & Clangd installed (running: ${state.languageServerRunning ? "yes" : "idle"})`
        : `Missing: ${[!alsPath && "arduino-language-server", !clangdPath && "clangd"].filter(Boolean).join(", ")}`,
  });

  const conflicts = detectConflictingExtensions();
  checks.push({
    name: "Conflicting Extensions",
    status: conflicts.length === 0 ? "ok" : "warning",
    detail:
      conflicts.length === 0
        ? "No conflicting C/C++ or Arduino extensions detected."
        : `Found potentially conflicting extensions: ${conflicts.join(", ")}`,
  });

  checks.push(await checkSerialPermissions());

  const stagingDir = path.join(deps.cliConfig.getDefaultDataDir(), "staging");
  const cacheSizeBytes = await computeDirectorySize(stagingDir);
  checks.push({
    name: "CLI Config & Download Cache",
    status: cacheSizeBytes > 500 * 1024 * 1024 ? "warning" : "ok",
    detail: `Config: ${deps.cliConfig.getConfigFilePath()} | Cache: ${formatByteSize(cacheSizeBytes)}`,
  });

  const env = state.environment;
  if (env?.hasManifest) {
    checks.push({
      name: "Project Environment (sketch.yaml)",
      status: env.missingCount === 0 ? "ok" : "warning",
      detail:
        env.missingCount === 0
          ? `Profile "${env.activeProfile ?? "default"}" is fully synced.`
          : `${env.missingCount} missing item(s): ${env.summary ?? "run Check Environment"}`,
    });
  }

  const markdown = formatDoctorMarkdown(checks, cacheSizeBytes);
  return { checks, cacheSizeBytes, markdown };
}

/**
 * Interactive command handler for `Arduino Unified: Run Doctor`.
 */
export async function executeDoctorCommand(
  deps: DoctorDependencies
): Promise<DoctorReport> {
  const report = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Arduino Unified: Running Environment Doctor...",
    },
    () => runEnvironmentDoctor(deps)
  );

  deps.outputChannel.clear();
  deps.outputChannel.appendLine(report.markdown);
  deps.outputChannel.show(true);

  const actions = ["Copy Report for GitHub Issue"];
  if (report.cacheSizeBytes > 0) {
    actions.push(`Clean Cache (${formatByteSize(report.cacheSizeBytes)})`);
  }

  const choice = await vscode.window.showInformationMessage(
    `Arduino Unified Doctor finished (${report.checks.filter((c) => c.status !== "ok").length} warning/error item(s)).`,
    ...actions
  );

  if (choice === "Copy Report for GitHub Issue") {
    await vscode.env.clipboard?.writeText(report.markdown);
    await vscode.window.showInformationMessage(
      "Diagnostics copied to clipboard (home paths sanitized)."
    );
  } else if (choice?.startsWith("Clean Cache")) {
    await cleanDownloadCache(deps);
  }

  return report;
}

/**
 * Cleans Arduino CLI's staging download cache directory via gRPC.
 */
export async function cleanDownloadCache(
  deps: Pick<DoctorDependencies, "client" | "outputChannel" | "stateStore">
): Promise<void> {
  try {
    await deps.stateStore.waitUntilCliReady();
    await deps.client.cleanDownloadCacheDirectory();
    deps.outputChannel.appendLine(
      "[Doctor] Cleaned Arduino CLI download cache directory."
    );
    await vscode.window.showInformationMessage(
      "Arduino Unified: Download cache cleaned successfully."
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    await vscode.window.showErrorMessage(`Failed to clean cache: ${msg}`);
  }
}
