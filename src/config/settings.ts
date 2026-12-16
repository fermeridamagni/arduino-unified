import * as vscode from "vscode";

/**
 * Namespace for all Arduino Unified settings.
 */
const SETTINGS_NAMESPACE = "arduinoUnified";

/**
 * Compiler warning levels.
 */
export type WarningLevel = "none" | "default" | "more" | "all";

/**
 * Line ending options for serial monitor.
 */
export type LineEnding = "none" | "nl" | "cr" | "nlcr";

/**
 * Behavior when installing a new library or platform in a project with `sketch.yaml`.
 */
export type AutoRecordDependencyMode = "prompt" | "always" | "never";

/**
 * Provides typed access to all Arduino Unified VSCode settings.
 * All settings are namespaced under `arduinoUnified.*`.
 */
export class ArduinoSettings {
  private get config(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration(SETTINGS_NAMESPACE);
  }

  // ── CLI Settings ──────────────────────────────────────────

  /** Custom path to arduino-cli binary. Empty = auto-managed. */
  get cliPath(): string {
    return this.config.get<string>("cli.path", "");
  }

  /** Arduino CLI version to auto-download. */
  get cliVersion(): string {
    return this.config.get<string>("cli.version", "1.4.1");
  }

  // ── Compile Settings ──────────────────────────────────────

  /** Show verbose output during compilation. */
  get compileVerbose(): boolean {
    return this.config.get<boolean>("compile.verbose", false);
  }

  /** Compiler warning level. */
  get compileWarnings(): WarningLevel {
    return this.config.get<WarningLevel>("compile.warnings", "none");
  }

  /** Optimize compilation output for debugging. */
  get compileOptimizeForDebug(): boolean {
    return this.config.get<boolean>("compile.optimizeForDebug", false);
  }

  /** Save dirty sketch files before compiling (when false, uses gRPC source_override). */
  get compileSaveBeforeCompile(): boolean {
    return this.config.get<boolean>("compile.saveBeforeCompile", true);
  }

  // ── Upload Settings ───────────────────────────────────────

  /** Show verbose output during upload. */
  get uploadVerbose(): boolean {
    return this.config.get<boolean>("upload.verbose", false);
  }

  /** Verify uploaded binary. */
  get uploadVerify(): boolean {
    return this.config.get<boolean>("upload.verify", false);
  }

  /** Auto-compile before uploading. */
  get uploadAutoVerify(): boolean {
    return this.config.get<boolean>("upload.autoVerify", true);
  }

  // ── Sketchbook Settings ───────────────────────────────────

  /** Path to the Arduino sketchbook folder. */
  get sketchbookPath(): string {
    return this.config.get<string>("sketchbook.path", "");
  }

  // ── Board Manager Settings ────────────────────────────────

  /** Additional board manager URLs for 3rd-party platforms (e.g., ESP32). */
  get additionalUrls(): string[] {
    return this.config.get<string[]>("boardManager.additionalUrls", []);
  }

  // ── Serial Monitor Settings ───────────────────────────────

  /** Default baud rate for serial monitor. */
  get monitorBaudRate(): number {
    return this.config.get<number>("monitor.baudRate", 9600);
  }

  /** Line ending to append when sending data. */
  get monitorLineEnding(): LineEnding {
    return this.config.get<LineEnding>("monitor.lineEnding", "nl");
  }

  /** Auto-scroll serial monitor output. */
  get monitorAutoScroll(): boolean {
    return this.config.get<boolean>("monitor.autoScroll", true);
  }

  /** Show timestamps in serial monitor. */
  get monitorTimestamp(): boolean {
    return this.config.get<boolean>("monitor.timestamp", false);
  }

  // ── Formatter Settings ────────────────────────────────────

  /** Path to custom clang-format binary. */
  get formatterPath(): string {
    return this.config.get<string>("formatter.path", "");
  }

  // ── Language Server Settings ──────────────────────────────

  /** Path to arduino-language-server binary. */
  get languageServerPath(): string {
    return this.config.get<string>("languageServer.path", "");
  }

  /** Arduino Language Server version to auto-download. */
  get languageServerVersion(): string {
    return this.config.get<string>("languageServer.version", "0.7.7");
  }

  /** Path to clangd binary. */
  get clangdPath(): string {
    return this.config.get<string>("clangd.path", "");
  }

  /** Clangd version to auto-download. */
  get clangdVersion(): string {
    return this.config.get<string>("clangd.version", "14.0.0");
  }

  /** Whether to enable verbose logging for arduino-language-server. */
  get languageServerLog(): boolean {
    return this.config.get<boolean>("languageServer.log", false);
  }

  // ── General ───────────────────────────────────────────────

  /** Template for new sketches (custom .ino content). */
  get sketchTemplate(): string {
    return this.config.get<string>(
      "sketch.template",
      "void setup() {\n  // put your setup code here, to run once:\n}\n\nvoid loop() {\n  // put your main code here, to run repeatedly:\n}\n"
    );
  }

  // ── Environment Sync Settings ─────────────────────────────

  /** Automatically audit sketch.yaml and notify when development dependencies are missing. */
  get environmentAutoCheck(): boolean {
    return this.config.get<boolean>("environment.autoCheck", true);
  }

  /** Whether newly installed libraries/platforms should be recorded in sketch.yaml. */
  get environmentAutoRecordDependencies(): AutoRecordDependencyMode {
    return this.config.get<AutoRecordDependencyMode>(
      "environment.autoRecordDependencies",
      "prompt"
    );
  }

  /**
   * Registers a listener for settings changes.
   * Returns a disposable to unregister.
   */
  onDidChange(
    callback: (e: vscode.ConfigurationChangeEvent) => void
  ): vscode.Disposable {
    return vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(SETTINGS_NAMESPACE)) {
        callback(e);
      }
    });
  }

  /**
   * Updates a setting value programmatically.
   */
  async update(key: string, value: unknown, global = true): Promise<void> {
    const target = global
      ? vscode.ConfigurationTarget.Global
      : vscode.ConfigurationTarget.Workspace;
    await this.config.update(key, value, target);
  }
}

/**
 * Returns the full settings contribution for package.json.
 * This is used as documentation; the actual values are in package.json.
 */
export function getSettingsSchema(): Record<string, unknown> {
  return {
    "arduinoUnified.cli.path": {
      type: "string",
      default: "",
      description:
        "Custom path to arduino-cli binary. Leave empty to auto-download.",
    },
    "arduinoUnified.cli.version": {
      type: "string",
      default: "1.4.1",
      description: "Arduino CLI version to auto-download.",
    },
    "arduinoUnified.compile.verbose": {
      type: "boolean",
      default: false,
      description: "Show verbose output during compilation.",
    },
    "arduinoUnified.compile.warnings": {
      type: "string",
      default: "none",
      enum: ["none", "default", "more", "all"],
      description: "Compiler warning level.",
    },
    "arduinoUnified.compile.optimizeForDebug": {
      type: "boolean",
      default: false,
      description:
        "Optimize compilation output for debugging (disables optimizations).",
    },
    "arduinoUnified.compile.saveBeforeCompile": {
      type: "boolean",
      default: true,
      description:
        "Automatically save modified sketch files before compiling. When disabled, unsaved buffers are passed directly to the compiler.",
    },
    "arduinoUnified.upload.verbose": {
      type: "boolean",
      default: false,
      description: "Show verbose output during upload.",
    },
    "arduinoUnified.upload.verify": {
      type: "boolean",
      default: false,
      description: "Verify uploaded binary after upload completes.",
    },
    "arduinoUnified.upload.autoVerify": {
      type: "boolean",
      default: true,
      description: "Automatically compile sketch before uploading.",
    },
    "arduinoUnified.sketchbook.path": {
      type: "string",
      default: "",
      description:
        "Path to Arduino sketchbook folder. Leave empty for default location.",
    },
    "arduinoUnified.boardManager.additionalUrls": {
      type: "array",
      items: { type: "string" },
      default: [],
      description:
        "Additional board manager URLs for 3rd-party platforms (e.g., ESP32, STM32).",
    },
    "arduinoUnified.monitor.baudRate": {
      type: "number",
      default: 9600,
      enum: [
        300, 1200, 2400, 4800, 9600, 19_200, 38_400, 57_600, 115_200, 230_400,
        460_800, 921_600,
      ],
      description: "Default baud rate for the serial monitor.",
    },
    "arduinoUnified.monitor.lineEnding": {
      type: "string",
      default: "nl",
      enum: ["none", "nl", "cr", "nlcr"],
      enumDescriptions: [
        "No line ending",
        "Newline (\\n)",
        "Carriage return (\\r)",
        "Both (\\r\\n)",
      ],
      description: "Line ending to append when sending serial data.",
    },
    "arduinoUnified.monitor.autoScroll": {
      type: "boolean",
      default: true,
      description: "Auto-scroll serial monitor output.",
    },
    "arduinoUnified.monitor.timestamp": {
      type: "boolean",
      default: false,
      description: "Show timestamps in serial monitor output.",
    },
    "arduinoUnified.formatter.path": {
      type: "string",
      default: "",
      description: "Custom path to clang-format binary for code formatting.",
    },
    "arduinoUnified.languageServer.path": {
      type: "string",
      default: "",
      description: "Custom path to arduino-language-server binary.",
    },
    "arduinoUnified.languageServer.version": {
      type: "string",
      default: "0.7.7",
      description:
        "Arduino Language Server version to auto-download when no custom path is set.",
    },
    "arduinoUnified.clangd.path": {
      type: "string",
      default: "",
      description: "Custom path to clangd binary.",
    },
    "arduinoUnified.clangd.version": {
      type: "string",
      default: "14.0.0",
      description:
        "Clangd version to auto-download when no custom path is set.",
    },
    "arduinoUnified.languageServer.log": {
      type: "boolean",
      default: false,
      description: "Enable verbose logging for arduino-language-server.",
    },
    "arduinoUnified.sketch.template": {
      type: "string",
      default:
        "void setup() {\n  // put your setup code here, to run once:\n}\n\nvoid loop() {\n  // put your main code here, to run repeatedly:\n}\n",
      description: "Template content for new Arduino sketches.",
    },
    "arduinoUnified.environment.autoCheck": {
      type: "boolean",
      default: true,
      description:
        "Automatically check sketch.yaml when opening or switching sketches and show a notification with one-click auto-install if any boards, libraries, URLs, or tools are missing.",
    },
    "arduinoUnified.environment.autoRecordDependencies": {
      type: "string",
      default: "prompt",
      enum: ["prompt", "always", "never"],
      enumDescriptions: [
        "Ask whether to add newly installed libraries/platforms to sketch.yaml",
        "Automatically keep sketch.yaml updated when installing libraries or platforms",
        "Never modify sketch.yaml automatically",
      ],
      description:
        "Keep sketch.yaml in sync when installing new libraries or board platforms.",
    },
    "arduinoUnified.mcp.enabled": {
      type: "boolean",
      default: true,
      description:
        "Run the extension-managed MCP server and persistent stdio bridge for AI agents (Claude Code, Cursor, Codex, Antigravity, Gemini CLI, Copilot).",
    },
    "arduinoUnified.mcp.confirmHardwareActions": {
      type: "boolean",
      default: true,
      description:
        "Prompt for user confirmation before an external MCP client flashes firmware or installs project dependencies.",
    },
    "arduinoUnified.testing.timeoutMs": {
      type: "number",
      default: 30_000,
      description:
        "Maximum time (in milliseconds) to wait for AUnit/Unity serial test results after flashing.",
    },
  };
}
