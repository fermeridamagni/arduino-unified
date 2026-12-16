import * as readline from "node:readline";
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
  type McpSessionRecord,
  resolveActiveMcpSession,
} from "./mcp-session-registry";

interface JsonRpcMessage {
  id?: number | string | null;
  jsonrpc?: string;
  method?: string;
  params?: Record<string, unknown>;
}

export interface McpStdioBridgeOptions {
  cwd?: string;
  fetchImpl?: typeof fetch;
  registryPath?: string;
}

const OFFLINE_GUIDANCE =
  "Arduino Unified VS Code extension is not currently running for this workspace. " +
  "Open your Arduino sketch workspace in VS Code with the Arduino Unified extension enabled " +
  "(and `arduinoUnified.mcp.enabled` set to true), then retry this tool call.";

/**
 * Reload-resilient stdio-to-HTTP MCP bridge for external AI agents
 * (Claude Code, Cursor, Codex CLI, Antigravity, Gemini CLI, Windsurf, Cline, OpenCode).
 *
 * Dynamically resolves the active VS Code extension's localhost port and Bearer token
 * from `~/.arduino-unified/mcp-sessions.json` and automatically reconnects if VS Code
 * reloads or restarts on a new port/token.
 */
export class McpStdioBridge {
  private readonly cwd: string;
  private readonly fetchImpl: typeof fetch;
  private readonly registryPath?: string;
  private cachedSession: McpSessionRecord | null = null;

  constructor(options: McpStdioBridgeOptions = {}) {
    this.cwd =
      options.cwd ??
      process.env.ARDUINO_UNIFIED_WORKSPACE ??
      process.env.CLAUDE_PROJECT_DIR ??
      process.cwd();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.registryPath = options.registryPath;
  }

  /**
   * Processes a single newline-delimited JSON-RPC 2.0 message from stdin.
   * Returns `null` for notifications that must not produce a stdout response.
   */
  async processLine(rawLine: string): Promise<string | null> {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      return null;
    }

    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(trimmed) as JsonRpcMessage;
    } catch {
      return JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32_700, message: "Parse error: invalid JSON" },
      });
    }

    const response = await this.handleMessage(msg);
    return response ? JSON.stringify(response) : null;
  }

  /**
   * Handles a parsed JSON-RPC 2.0 MCP message, forwarding to the live VS Code server
   * when available and gracefully falling back to static catalog discovery when offline.
   */
  async handleMessage(
    msg: JsonRpcMessage
  ): Promise<Record<string, unknown> | null> {
    const isNotification = msg.id === undefined;
    const id = msg.id ?? null;
    const method = msg.method ?? "";

    // Notifications (e.g., notifications/initialized, notifications/cancelled)
    // never emit a JSON-RPC response over stdio.
    if (isNotification) {
      await this.forwardBestEffort(msg);
      return null;
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "initialize") {
      const forwarded = await this.forwardWithReconnect(msg);
      if (forwarded) {
        return forwarded;
      }
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
        },
      };
    }

    // Try forwarding to the live VS Code ArduinoMcpServer first (with reload reconnect)
    const forwarded = await this.forwardWithReconnect(msg);
    if (forwarded) {
      return forwarded;
    }

    // Offline fallbacks: keep discovery methods working so agents starting before
    // VS Code opens still learn the full tool/resource/prompt catalog.
    return this.handleOfflineFallback(id, method, msg.params);
  }

  private handleOfflineFallback(
    id: number | string | null,
    method: string,
    params?: Record<string, unknown>
  ): Record<string, unknown> {
    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
    }
    if (method === "resources/list") {
      return { jsonrpc: "2.0", id, result: { resources: MCP_RESOURCES } };
    }
    if (method === "prompts/list") {
      return { jsonrpc: "2.0", id, result: { prompts: MCP_PROMPTS } };
    }
    if (method === "prompts/get") {
      const promptName = String(params?.name ?? "");
      const promptArgs = (params?.arguments ?? {}) as Record<string, unknown>;
      const promptResult = buildMcpPromptResult(promptName, promptArgs);
      if (promptResult) {
        return { jsonrpc: "2.0", id, result: promptResult };
      }
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32_602, message: `Unknown prompt: ${promptName}` },
      };
    }
    if (method === "tools/call") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: OFFLINE_GUIDANCE }],
          isError: true,
        },
      };
    }
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32_002, message: OFFLINE_GUIDANCE },
    };
  }

  private resolveSession(forceRefresh = false): McpSessionRecord | null {
    if (forceRefresh || !this.cachedSession) {
      this.cachedSession = resolveActiveMcpSession({
        cwd: this.cwd,
        registryPath: this.registryPath,
      });
    }
    return this.cachedSession;
  }

  private async postToSession(
    session: McpSessionRecord,
    msg: JsonRpcMessage
  ): Promise<{
    body: Record<string, unknown> | null;
    retryable: boolean;
  }> {
    try {
      const res = await this.fetchImpl(session.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify(msg),
      });

      if (res.status === 401) {
        // VS Code likely reloaded with a fresh per-session Bearer token
        return { body: null, retryable: true };
      }

      if (res.status === 202 || res.status === 204) {
        return { body: null, retryable: false };
      }

      if (!res.ok) {
        const errorText = await res.text().catch(() => res.statusText);
        return {
          body: {
            jsonrpc: "2.0",
            id: msg.id ?? null,
            error: {
              code: -32_603,
              message: `MCP server HTTP ${res.status}: ${errorText}`,
            },
          },
          retryable: false,
        };
      }

      const text = await res.text();
      if (!text.trim()) {
        return { body: null, retryable: false };
      }
      return {
        body: JSON.parse(text) as Record<string, unknown>,
        retryable: false,
      };
    } catch {
      // Connection refused / reset: VS Code may have reloaded on a new port
      return { body: null, retryable: true };
    }
  }

  private async forwardWithReconnect(
    msg: JsonRpcMessage
  ): Promise<Record<string, unknown> | null> {
    const initial = this.resolveSession(false);
    if (!initial) {
      return null;
    }

    const firstAttempt = await this.postToSession(initial, msg);
    if (!firstAttempt.retryable) {
      return firstAttempt.body;
    }

    // Re-read the session registry in case VS Code reloaded with a new port/token
    const refreshed = this.resolveSession(true);
    if (!refreshed) {
      return null;
    }

    const secondAttempt = await this.postToSession(refreshed, msg);
    return secondAttempt.body;
  }

  private async forwardBestEffort(msg: JsonRpcMessage): Promise<void> {
    const session = this.resolveSession(false);
    if (!session) {
      return;
    }
    const attempt = await this.postToSession(session, msg);
    if (attempt.retryable) {
      const refreshed = this.resolveSession(true);
      if (refreshed) {
        await this.postToSession(refreshed, msg);
      }
    }
  }
}

function parseCliArgs(argv: readonly string[]): McpStdioBridgeOptions {
  let cwd: string | undefined;
  let registryPath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--workspace" && argv[i + 1]) {
      cwd = argv[i + 1];
      i++;
    } else if (arg === "--registry" && argv[i + 1]) {
      registryPath = argv[i + 1];
      i++;
    }
  }

  return { cwd, registryPath };
}

function startStdioLoop(): void {
  const options = parseCliArgs(process.argv.slice(2));
  const bridge = new McpStdioBridge(options);
  const debug = process.env.ARDUINO_UNIFIED_MCP_DEBUG === "1";

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Number.POSITIVE_INFINITY,
  });

  // Serialize line handling so stdio responses preserve deterministic ordering
  let queue = Promise.resolve();

  rl.on("line", (line) => {
    queue = queue
      .then(async () => {
        const out = await bridge.processLine(line);
        if (out !== null) {
          process.stdout.write(`${out}\n`);
        }
      })
      .catch((error) => {
        if (debug) {
          process.stderr.write(
            `[arduino-unified-mcp-bridge] ${error instanceof Error ? error.message : String(error)}\n`
          );
        }
      });
  });

  rl.on("close", () => {
    queue.finally(() => {
      process.exit(0);
    });
  });
}

if (typeof require !== "undefined" && require.main === module) {
  startStdioLoop();
}
