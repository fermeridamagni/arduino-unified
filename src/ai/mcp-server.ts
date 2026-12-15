import * as crypto from "node:crypto";
import * as http from "node:http";
import * as vscode from "vscode";
import type { BoardConfigStore } from "../boards/config-store";
import { resolveBoardPinout } from "../boards/pinout-service";
import type { BoardSelector } from "../boards/selector";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { EnvironmentSyncService } from "../environment/environment-sync";
import type { LibraryManager } from "../libraries/manager";
import type { ArduinoSerialMonitor } from "../monitor/serial-monitor";
import { resolveActiveSketchDir } from "../sketches/sketch-service";
import type { ExtensionStateStore } from "../state/extension-state";

export interface McpToolDefinition {
  description: string;
  inputSchema: Record<string, unknown>;
  name: string;
}

export interface ArduinoMcpDependencies {
  boardSelector: BoardSelector;
  client: ArduinoGrpcClient;
  configStore: BoardConfigStore;
  environmentSync?: EnvironmentSyncService;
  libraryManager: LibraryManager;
  outputChannel: vscode.OutputChannel;
  serialMonitor: ArduinoSerialMonitor;
  stateStore: ExtensionStateStore;
}

const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "arduino_compile",
    description:
      "Compile the active Arduino sketch and return compiler errors, warnings, and Flash/RAM memory usage.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_upload",
    description:
      "Upload the active Arduino sketch to the connected target board (prompts user confirmation if safety gate is enabled).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_board_info",
    description:
      "Get the selected board's FQBN, config options, parsed variant pins (pins_arduino.h), logic voltage, and safety warnings.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_list_boards",
    description: "List installed Arduino boards optionally filtered by query.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
    },
  },
  {
    name: "arduino_set_board_config",
    description:
      "Set a board FQBN configuration option (e.g., cpu=atmega328old, PartitionScheme=huge_app, CDCOnBoot=cdc).",
    inputSchema: {
      type: "object",
      properties: {
        option: { type: "string" },
        value: { type: "string" },
      },
      required: ["option", "value"],
    },
  },
  {
    name: "arduino_library_search",
    description: "Search the official Arduino library registry.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
  },
  {
    name: "arduino_install_library",
    description: "Install an Arduino library by name and optional version.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        version: { type: "string" },
      },
      required: ["name"],
    },
  },
  {
    name: "arduino_serial_read",
    description: "Read recent buffered Serial Monitor output lines.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_serial_capture",
    description:
      "Capture live Serial Monitor lines for up to timeoutMs milliseconds or maxLines lines.",
    inputSchema: {
      type: "object",
      properties: {
        timeoutMs: { type: "number" },
        maxLines: { type: "number" },
      },
    },
  },
  {
    name: "arduino_serial_write",
    description: "Send a string command to the connected board's serial port.",
    inputSchema: {
      type: "object",
      properties: { data: { type: "string" } },
      required: ["data"],
    },
  },
  {
    name: "arduino_reset_board",
    description: "Hardware-reset the connected board via DTR/RTS pulse.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_get_diagnostics",
    description:
      "Return current Arduino compiler and IntelliSense diagnostics across the workspace.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_sync_environment",
    description:
      "Audit the active sketch's sketch.yaml environment for missing boards, URLs, or libraries, and optionally auto-install them.",
    inputSchema: {
      type: "object",
      properties: { autoInstall: { type: "boolean" } },
    },
  },
];

interface JsonRpcRequest {
  id?: number | string | null;
  jsonrpc?: string;
  method: string;
  params?: Record<string, unknown>;
}

/**
 * Extension-managed localhost MCP Server bridging external AI agents
 * (Copilot Agent Mode, Claude Code, Cursor, Codex, Antigravity) directly to
 * Arduino Unified's live gRPC daemon, serial monitor, pinout inspector, and
 * environment sync engine.
 *
 * Security: binds strictly to `127.0.0.1` with a per-session Bearer token and
 * prompts before destructive hardware operations.
 */
export class ArduinoMcpServer implements vscode.Disposable {
  private readonly deps: ArduinoMcpDependencies;
  private readonly authToken: string;
  private server: http.Server | null = null;
  private port = 0;

  constructor(deps: ArduinoMcpDependencies) {
    this.deps = deps;
    this.authToken = crypto.randomBytes(24).toString("hex");
  }

  getPort(): number {
    return this.port;
  }

  getEndpointUrl(): string {
    return this.port > 0 ? `http://127.0.0.1:${this.port}/mcp` : "";
  }

  getAuthToken(): string {
    return this.authToken;
  }

  async start(): Promise<number> {
    if (this.server) {
      return this.port;
    }

    return new Promise<number>((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        this.handleHttpRequest(req, res).catch((err) => {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              error: {
                code: -32_603,
                message: err instanceof Error ? err.message : String(err),
              },
            })
          );
        });
      });

      srv.on("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        if (addr && typeof addr === "object") {
          this.port = addr.port;
          this.server = srv;
          this.deps.outputChannel.appendLine(
            `[MCP] Arduino Unified MCP server listening on http://127.0.0.1:${this.port}/mcp`
          );
          resolve(this.port);
        } else {
          reject(new Error("Failed to bind localhost MCP server"));
        }
      });
    });
  }

  /**
   * Registers this local MCP server with VS Code's built-in MCP discovery API
   * when supported by the host VS Code version.
   */
  registerWithVsCode(context: vscode.ExtensionContext): void {
    const lmApi = vscode.lm as unknown as {
      registerMcpServerDefinitionProvider?: (
        id: string,
        provider: {
          provideMcpServerDefinitions: () => unknown[];
        }
      ) => vscode.Disposable;
    };

    const McpHttpDef = (
      vscode as unknown as {
        McpHttpServerDefinition?: new (
          label: string,
          uri: vscode.Uri,
          headers?: Record<string, string>,
          version?: string
        ) => unknown;
      }
    ).McpHttpServerDefinition;

    if (
      typeof lmApi?.registerMcpServerDefinitionProvider !== "function" ||
      !McpHttpDef
    ) {
      return;
    }

    const disposable = lmApi.registerMcpServerDefinitionProvider(
      "arduinoUnified.mcpProvider",
      {
        provideMcpServerDefinitions: () => {
          if (!this.port) {
            return [];
          }
          return [
            new McpHttpDef(
              "Arduino Unified Hardware Loop",
              vscode.Uri.parse(this.getEndpointUrl()),
              { Authorization: `Bearer ${this.authToken}` },
              "2.0.0"
            ),
          ];
        },
      }
    );
    context.subscriptions.push(disposable);
  }

  /**
   * Handles a JSON-RPC 2.0 MCP message directly (used by HTTP server and unit tests).
   */
  async handleRpcMessage(
    msg: JsonRpcRequest
  ): Promise<Record<string, unknown>> {
    const id = msg.id ?? null;

    switch (msg.method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: "arduino-unified", version: "2.0.0" },
          },
        };

      case "tools/list":
        return {
          jsonrpc: "2.0",
          id,
          result: { tools: MCP_TOOLS },
        };

      case "tools/call": {
        const toolName = String(msg.params?.name ?? "");
        const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
        const text = await this.executeTool(toolName, args);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text }],
          },
        };
      }

      case "resources/list":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            resources: [
              {
                uri: "arduino://board/active",
                name: "Active Arduino Board & Pinout",
                mimeType: "application/json",
              },
              {
                uri: "arduino://environment",
                name: "Active Project Environment (sketch.yaml)",
                mimeType: "application/json",
              },
              {
                uri: "arduino://diagnostics",
                name: "Current Arduino Diagnostics",
                mimeType: "application/json",
              },
            ],
          },
        };

      case "resources/read": {
        const uri = String(msg.params?.uri ?? "");
        const text = await this.readResource(uri);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [{ uri, mimeType: "application/json", text }],
          },
        };
      }

      default:
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32_601, message: `Method not found: ${msg.method}` },
        };
    }
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const authHeader = req.headers.authorization ?? "";
    if (authHeader !== `Bearer ${this.authToken}`) {
      res.statusCode = 401;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    if (req.method !== "POST") {
      res.statusCode = 405;
      res.end();
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const bodyText = Buffer.concat(chunks).toString("utf8");
    const rpc = JSON.parse(bodyText) as JsonRpcRequest;
    const response = await this.handleRpcMessage(rpc);

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(response));
  }

  private async confirmHardwareAction(label: string): Promise<boolean> {
    const requireConfirm = vscode.workspace
      .getConfiguration("arduinoUnified")
      .get<boolean>("mcp.confirmHardwareActions", true);
    if (!requireConfirm) {
      return true;
    }
    const choice = await vscode.window.showWarningMessage(
      `An AI agent via MCP requested: ${label}. Allow?`,
      "Allow",
      "Deny"
    );
    return choice === "Allow";
  }

  private async readResource(uri: string): Promise<string> {
    if (uri === "arduino://board/active") {
      const sel = this.deps.boardSelector.getSelection();
      const fqbn = sel.fqbn
        ? this.deps.configStore.getFqbnWithOptions(sel.fqbn)
        : "";
      const pinout = fqbn
        ? await resolveBoardPinout(this.deps.client, fqbn, sel.board?.name)
        : null;
      return JSON.stringify({ selection: sel, fqbn, pinout }, null, 2);
    }
    if (uri === "arduino://environment") {
      return JSON.stringify(
        this.deps.environmentSync?.getLastAudit() ??
          this.deps.stateStore.getState().environment ??
          {},
        null,
        2
      );
    }
    if (uri === "arduino://diagnostics") {
      return JSON.stringify(collectWorkspaceDiagnostics(), null, 2);
    }
    return JSON.stringify({ error: `Unknown resource: ${uri}` });
  }

  private async executeSyncEnvironmentTool(
    args: Record<string, unknown>
  ): Promise<string> {
    if (!this.deps.environmentSync) {
      return "EnvironmentSyncService not available.";
    }
    const sketchDir = await resolveActiveSketchDir({});
    if (!sketchDir) {
      return "No active Arduino sketch found.";
    }
    const audit = await this.deps.environmentSync.auditSketch(sketchDir);
    if (args.autoInstall && audit.missingItems.length > 0) {
      const allowed = await this.confirmHardwareAction(
        `Install ${audit.missingItems.length} missing project dependencies from sketch.yaml`
      );
      if (!allowed) {
        return "Auto-install denied by user.";
      }
      const res = await this.deps.environmentSync.installMissingItems(
        audit,
        audit.missingItems
      );
      return JSON.stringify(res, null, 2);
    }
    return JSON.stringify(audit, null, 2);
  }

  private async executeBoardInfoTool(): Promise<string> {
    const sel = this.deps.boardSelector.getSelection();
    if (!sel.fqbn) {
      return "No board selected.";
    }
    const fqbn = this.deps.configStore.getFqbnWithOptions(sel.fqbn);
    const pinout = await resolveBoardPinout(
      this.deps.client,
      fqbn,
      sel.board?.name
    );
    return JSON.stringify(
      {
        board: pinout.boardName,
        fqbn: pinout.fqbn,
        port: sel.portAddress || "Not connected",
        logicVoltage: pinout.logicVoltage,
        pins: pinout.pins,
        warnings: pinout.warnings,
      },
      null,
      2
    );
  }

  private readonly toolHandlers: Record<
    string,
    (args: Record<string, unknown>) => Promise<string>
  > = {
    arduino_compile: async () => {
      const res = await vscode.commands.executeCommand(
        "arduinoUnified.compile"
      );
      return JSON.stringify(res ?? { success: false }, null, 2);
    },
    arduino_upload: async () => {
      const allowed = await this.confirmHardwareAction(
        "Upload firmware to connected Arduino board"
      );
      if (!allowed) {
        return "Upload denied by user.";
      }
      const res = await vscode.commands.executeCommand("arduinoUnified.upload");
      return JSON.stringify(res ?? { success: false }, null, 2);
    },
    arduino_board_info: () => this.executeBoardInfoTool(),
    arduino_list_boards: async (args) => {
      const query = typeof args.query === "string" ? args.query : undefined;
      const boards =
        await this.deps.boardSelector.listAllInstalledBoards(query);
      return JSON.stringify(boards.slice(0, 50), null, 2);
    },
    arduino_set_board_config: async (args) => {
      const sel = this.deps.boardSelector.getSelection();
      if (!sel.fqbn) {
        return "No board selected.";
      }
      const option = String(args.option ?? "");
      const value = String(args.value ?? "");
      await this.deps.configStore.setConfigOption(sel.fqbn, option, value);
      return `Updated ${option}=${value}. Active FQBN: ${this.deps.configStore.getFqbnWithOptions(sel.fqbn)}`;
    },
    arduino_library_search: async (args) => {
      const libs = await this.deps.libraryManager.search(
        String(args.query ?? ""),
        15
      );
      return JSON.stringify(
        libs.map((l) => ({
          name: l.name,
          version: l.version,
          installed: Boolean(l.installed),
          sentence: l.sentence,
        })),
        null,
        2
      );
    },
    arduino_install_library: async (args) => {
      const name = String(args.name ?? "");
      const version =
        typeof args.version === "string" ? args.version : undefined;
      await this.deps.libraryManager.install(name, version);
      return `Installed library ${name}${version ? `@${version}` : ""}.`;
    },
    arduino_serial_read: async () =>
      this.deps.serialMonitor.getRecentOutput().join("\n") || "(empty)",
    arduino_serial_capture: async (args) => {
      const lines = await this.deps.serialMonitor.captureOutput({
        timeoutMs: Number(args.timeoutMs ?? 3000),
        maxLines: Number(args.maxLines ?? 100),
      });
      return lines.join("\n") || "(no lines captured)";
    },
    arduino_serial_write: async (args) => {
      this.deps.serialMonitor.write(String(args.data ?? ""));
      return "Sent.";
    },
    arduino_reset_board: async () => {
      const ok = await this.deps.serialMonitor.resetBoard();
      return ok ? "Board reset pulsed via DTR/RTS." : "Monitor not connected.";
    },
    arduino_get_diagnostics: async () =>
      JSON.stringify(collectWorkspaceDiagnostics(), null, 2),
    arduino_sync_environment: (args) => this.executeSyncEnvironmentTool(args),
  };

  async executeTool(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<string> {
    const handler = this.toolHandlers[toolName];
    if (!handler) {
      return `Unknown tool: ${toolName}`;
    }
    return handler(args);
  }

  dispose(): void {
    if (this.server) {
      this.server.close();
      this.server = null;
      this.port = 0;
    }
  }
}

/**
 * Collects current Arduino/Clangd diagnostics across open workspace documents.
 */
export function collectWorkspaceDiagnostics(): Array<{
  file: string;
  line: number;
  message: string;
  severity: string;
}> {
  if (typeof vscode.languages?.getDiagnostics !== "function") {
    return [];
  }
  const all = vscode.languages.getDiagnostics();
  const out: Array<{
    file: string;
    line: number;
    message: string;
    severity: string;
  }> = [];

  for (const [uri, diagnostics] of all) {
    for (const d of diagnostics) {
      const sev =
        d.severity === vscode.DiagnosticSeverity.Error
          ? "error"
          : d.severity === vscode.DiagnosticSeverity.Warning
            ? "warning"
            : "info";
      out.push({
        file: uri.fsPath,
        line: d.range.start.line + 1,
        message: d.message,
        severity: sev,
      });
    }
  }
  return out;
}
