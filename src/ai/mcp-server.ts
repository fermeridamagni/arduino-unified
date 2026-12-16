import * as crypto from "node:crypto";
import * as http from "node:http";
import * as vscode from "vscode";
import type { MemoryBuildTracker } from "../analysis/memory-tracker";
import type { BoardConfigStore } from "../boards/config-store";
import type { BoardDiscoveryService } from "../boards/discovery";
import { resolveBoardPinout } from "../boards/pinout-service";
import type { BoardSelector } from "../boards/selector";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { EnvironmentSyncService } from "../environment/environment-sync";
import type { LibraryManager } from "../libraries/manager";
import type { ArduinoSerialMonitor } from "../monitor/serial-monitor";
import { resolveActiveSketchDir } from "../sketches/sketch-service";
import type { ExtensionStateStore } from "../state/extension-state";
import {
  buildMcpPromptResult,
  MCP_PROMPTS,
  MCP_PROTOCOL_VERSION,
  MCP_RESOURCES,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOLS,
} from "./mcp-catalog";
import {
  registerMcpSession,
  unregisterMcpSession,
} from "./mcp-session-registry";

export type { McpToolDefinition } from "./mcp-catalog";

export interface ArduinoMcpDependencies {
  boardSelector: BoardSelector;
  client: ArduinoGrpcClient;
  configStore: BoardConfigStore;
  discovery?: BoardDiscoveryService;
  environmentSync?: EnvironmentSyncService;
  libraryManager: LibraryManager;
  memoryTracker?: MemoryBuildTracker;
  outputChannel: vscode.OutputChannel;
  registryPath?: string;
  serialMonitor: ArduinoSerialMonitor;
  stateStore: ExtensionStateStore;
  workspaceFoldersProvider?: () => string[];
}

interface JsonRpcRequest {
  id?: number | string | null;
  jsonrpc?: string;
  method: string;
  params?: Record<string, unknown>;
}

interface ToolExecutionResult {
  isError?: boolean;
  text: string;
}

/**
 * Extension-managed localhost MCP Server bridging external AI agents
 * (Copilot Agent Mode, Claude Code, Cursor, Codex, Antigravity, Gemini CLI)
 * directly to Arduino Unified's live gRPC daemon, serial monitor, pinout inspector,
 * memory tracker, and environment sync engine.
 *
 * Security: binds strictly to `127.0.0.1` with a per-session Bearer token,
 * publishes live port/token metadata to `~/.arduino-unified/mcp-sessions.json` (`0600`)
 * for the reload-resilient stdio bridge, and prompts before destructive hardware actions.
 */
export class ArduinoMcpServer implements vscode.Disposable {
  private readonly deps: ArduinoMcpDependencies;
  private readonly authToken: string;
  private readonly onDidChangeDefinitions = new vscode.EventEmitter<void>();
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
          this.publishSessionRecord();
          this.onDidChangeDefinitions.fire();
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
          onDidChangeMcpServerDefinitions?: vscode.Event<void>;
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
        onDidChangeMcpServerDefinitions: this.onDidChangeDefinitions.event,
        provideMcpServerDefinitions: () => {
          if (!this.port) {
            return [];
          }
          return [
            new McpHttpDef(
              "Arduino Unified Hardware Loop",
              vscode.Uri.parse(this.getEndpointUrl()),
              { Authorization: `Bearer ${this.authToken}` },
              MCP_SERVER_VERSION
            ),
          ];
        },
      }
    );
    context.subscriptions.push(disposable);
  }

  /**
   * Handles a JSON-RPC 2.0 MCP message directly (used by HTTP server and unit tests).
   * Returns `null` for JSON-RPC notifications (no `id`) per MCP 2025-03-26 spec.
   */
  async handleRpcMessage(
    msg: JsonRpcRequest
  ): Promise<Record<string, unknown> | null> {
    // JSON-RPC 2.0 notifications omit `id` and must not return an error response
    if (msg.id === undefined) {
      return null;
    }

    const id = msg.id;

    switch (msg.method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: {}, resources: {}, prompts: {} },
            serverInfo: {
              name: MCP_SERVER_NAME,
              version: MCP_SERVER_VERSION,
            },
          },
        };

      case "ping":
        return {
          jsonrpc: "2.0",
          id,
          result: {},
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
        const outcome = await this.executeToolStructured(toolName, args);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: outcome.text }],
            ...(outcome.isError ? { isError: true } : {}),
          },
        };
      }

      case "resources/list":
        return {
          jsonrpc: "2.0",
          id,
          result: { resources: MCP_RESOURCES },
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

      case "prompts/list":
        return {
          jsonrpc: "2.0",
          id,
          result: { prompts: MCP_PROMPTS },
        };

      case "prompts/get": {
        const promptName = String(msg.params?.name ?? "");
        const promptArgs = (msg.params?.arguments ?? {}) as Record<
          string,
          unknown
        >;
        const promptResult = buildMcpPromptResult(promptName, promptArgs);
        if (!promptResult) {
          return {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32_602,
              message: `Unknown prompt: ${promptName}`,
            },
          };
        }
        return {
          jsonrpc: "2.0",
          id,
          result: promptResult,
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

  private getWorkspaceFolders(): string[] {
    if (this.deps.workspaceFoldersProvider) {
      return this.deps.workspaceFoldersProvider();
    }
    return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  }

  private publishSessionRecord(): void {
    if (this.port <= 0) {
      return;
    }
    try {
      registerMcpSession(
        {
          pid: process.pid,
          port: this.port,
          token: this.authToken,
          url: this.getEndpointUrl(),
          workspaceFolders: this.getWorkspaceFolders(),
          updatedAt: Date.now(),
          version: MCP_SERVER_VERSION,
        },
        { registryPath: this.deps.registryPath }
      );
    } catch (err) {
      this.deps.outputChannel.appendLine(
        `[MCP] Warning: failed to update local session registry: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  private removeSessionRecord(portToRemove: number): void {
    if (portToRemove <= 0) {
      return;
    }
    try {
      unregisterMcpSession(process.pid, portToRemove, {
        registryPath: this.deps.registryPath,
      });
    } catch {
      // Best-effort cleanup on shutdown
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

    let rpc: JsonRpcRequest;
    try {
      rpc = JSON.parse(bodyText) as JsonRpcRequest;
    } catch {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32_700, message: "Parse error: invalid JSON" },
        })
      );
      return;
    }

    const response = await this.handleRpcMessage(rpc);
    if (response === null) {
      // MCP Streamable HTTP 2025-03-26: notifications return 202 Accepted with empty body
      res.statusCode = 202;
      res.end();
      return;
    }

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

  private buildMemoryUsagePayload(): Record<string, unknown> {
    const lastBuild = this.deps.stateStore.getLastBuild();
    const snapshots = this.deps.memoryTracker?.getLatestSnapshots() ?? [];

    if (!lastBuild) {
      return {
        hasBuild: false,
        message: "No build recorded yet. Run arduino_compile first.",
      };
    }

    const sections =
      snapshots.length > 0
        ? snapshots
        : (lastBuild.executableSectionsSize ?? []).map((sec) => ({
            name: sec.name,
            size: sec.size,
            maxSize: sec.maxSize,
            percent:
              sec.maxSize > 0 ? Math.round((sec.size / sec.maxSize) * 100) : 0,
          }));

    return {
      hasBuild: true,
      fqbn: lastBuild.fqbn,
      sketchDir: lastBuild.sketchDir,
      success: lastBuild.success,
      timestamp: lastBuild.timestamp,
      sections,
    };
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
    if (uri === "arduino://memory/last-build") {
      return JSON.stringify(this.buildMemoryUsagePayload(), null, 2);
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

  private async executeSelectBoardTool(
    args: Record<string, unknown>
  ): Promise<string> {
    const fqbn = typeof args.fqbn === "string" ? args.fqbn.trim() : "";
    if (!fqbn) {
      throw new Error("Missing required parameter: fqbn");
    }

    let boardName = typeof args.name === "string" ? args.name.trim() : "";
    if (!boardName) {
      try {
        const installed =
          await this.deps.boardSelector.listAllInstalledBoards(fqbn);
        const exact = installed.find((item) => item.fqbn === fqbn);
        boardName = exact?.name ?? fqbn;
      } catch {
        boardName = fqbn;
      }
    }

    this.deps.boardSelector.selectBoard({ name: boardName, fqbn });

    const portAddress = typeof args.port === "string" ? args.port.trim() : "";
    if (portAddress) {
      const detectedPorts = this.deps.discovery?.getDetectedPorts() ?? [];
      const matched = detectedPorts.find((p) => p.address === portAddress);
      this.deps.boardSelector.selectPort(
        matched ?? {
          address: portAddress,
          protocol: "serial",
          protocolLabel: "Serial Port",
          hardwareId: "",
          boards: [{ name: boardName, fqbn }],
          properties: {},
        }
      );
    }

    const selection = this.deps.boardSelector.getSelection();
    return JSON.stringify(
      {
        selected: true,
        board: selection.board?.name ?? boardName,
        fqbn: this.deps.configStore.getFqbnWithOptions(selection.fqbn || fqbn),
        port: selection.portAddress || "Not connected",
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
    arduino_list_ports: async () => {
      const ports = this.deps.discovery?.getDetectedPorts() ?? [];
      return JSON.stringify(
        ports.map((p) => ({
          address: p.address,
          protocol: p.protocol,
          protocolLabel: p.protocolLabel,
          boards: p.boards,
        })),
        null,
        2
      );
    },
    arduino_select_board: (args) => this.executeSelectBoardTool(args),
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
    arduino_memory_usage: async () =>
      JSON.stringify(this.buildMemoryUsagePayload(), null, 2),
    arduino_sync_environment: (args) => this.executeSyncEnvironmentTool(args),
  };

  private async executeToolStructured(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<ToolExecutionResult> {
    const handler = this.toolHandlers[toolName];
    if (!handler) {
      return { text: `Unknown tool: ${toolName}`, isError: true };
    }
    try {
      const text = await handler(args);
      return { text };
    } catch (error) {
      return {
        text: error instanceof Error ? error.message : String(error),
        isError: true,
      };
    }
  }

  async executeTool(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<string> {
    const outcome = await this.executeToolStructured(toolName, args);
    return outcome.text;
  }

  dispose(): void {
    const prevPort = this.port;
    if (this.server) {
      this.server.close();
      this.server = null;
      this.port = 0;
    }
    this.removeSessionRecord(prevPort);
    this.onDidChangeDefinitions.fire();
    this.onDidChangeDefinitions.dispose();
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
