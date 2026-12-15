import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import { buildArduinoSystemPrompt } from "../src/ai/chat-participant";
import { ArduinoMcpServer } from "../src/ai/mcp-server";
import { BoardConfigStore } from "../src/boards/config-store";
import { BoardDiscoveryService } from "../src/boards/discovery";
import { BoardSelector } from "../src/boards/selector";
import type { ArduinoGrpcClient } from "../src/cli/grpc-client";
import type { LibraryManager } from "../src/libraries/manager";
import type { ArduinoSerialMonitor } from "../src/monitor/serial-monitor";
import { ExtensionStateStore } from "../src/state/extension-state";

function createMockMemento(): vscode.Memento {
  const storage = new Map<string, unknown>();
  return {
    keys: () => [...storage.keys()],
    get: <T>(key: string, defaultValue?: T): T =>
      (storage.has(key) ? storage.get(key) : defaultValue) as T,
    update: async (key: string, value: unknown): Promise<void> => {
      storage.set(key, value);
    },
  };
}

suite("Agentic AI & Bundled MCP Server Unit Tests", () => {
  test("buildArduinoSystemPrompt attaches active sketch, diagnostics, memory, and sketch.yaml state", () => {
    const prompt = buildArduinoSystemPrompt({
      board: "ESP32-S3",
      fqbn: "esp32:esp32:esp32s3:CDCOnBoot=cdc",
      port: "/dev/cu.usbmodem101",
      installedLibraries: ["ArduinoJson"],
      environmentSummary: 'Profile "prod" has 1 missing item(s)',
      memorySummary: "text: 2048/1310720 B",
      diagnosticsSummary: "- [error] Blink.ino:10: missing ';'",
      activeFileName: "Blink.ino",
      activeCode: "void setup() {}\nvoid loop() {}\n",
    });

    assert.ok(prompt.includes("ESP32-S3"));
    assert.ok(prompt.includes("CDCOnBoot=cdc"));
    assert.ok(prompt.includes("ArduinoJson"));
    assert.ok(prompt.includes("missing ';'"));
    assert.ok(prompt.includes("void setup()"));
  });

  test("ArduinoMcpServer enforces Bearer auth over HTTP and serves MCP tools/resources", async () => {
    const output = vscode.window.createOutputChannel("Test");
    const discovery = new BoardDiscoveryService(output);
    const configStore = new BoardConfigStore(createMockMemento());
    const stateStore = new ExtensionStateStore();
    const boardSelector = new BoardSelector(
      output,
      discovery,
      createMockMemento(),
      undefined,
      configStore,
      stateStore
    );
    boardSelector.selectBoard({ name: "Arduino Uno", fqbn: "arduino:avr:uno" });

    const mcp = new ArduinoMcpServer({
      boardSelector,
      client: {
        boardDetails: async () => ({
          name: "Arduino Uno",
          fqbn: "arduino:avr:uno",
          buildProperties: [],
        }),
      } as unknown as ArduinoGrpcClient,
      configStore,
      libraryManager: {
        search: async () => [],
        install: async () => {},
      } as unknown as LibraryManager,
      outputChannel: output,
      serialMonitor: {
        getRecentOutput: () => ["Boot OK", "Temp: 24.5"],
        write: () => {},
        resetBoard: async () => true,
        captureOutput: async () => ["Line 1"],
      } as unknown as ArduinoSerialMonitor,
      stateStore,
    });

    try {
      const port = await mcp.start();
      assert.ok(port > 0);

      // 1. Rejects unauthenticated requests
      const unauth = await fetch(mcp.getEndpointUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      assert.strictEqual(unauth.status, 401);

      // 2. Serves tools/list with valid Bearer token
      const authed = await fetch(mcp.getEndpointUrl(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mcp.getAuthToken()}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      assert.strictEqual(authed.status, 200);
      const listBody = (await authed.json()) as {
        result: { tools: Array<{ name: string }> };
      };
      assert.ok(
        listBody.result.tools.some((t) => t.name === "arduino_compile")
      );
      assert.ok(
        listBody.result.tools.some((t) => t.name === "arduino_sync_environment")
      );

      // 3. Invokes arduino_serial_read via tools/call
      const callRes = await mcp.handleRpcMessage({
        id: 3,
        method: "tools/call",
        params: { name: "arduino_serial_read", arguments: {} },
      });
      const content = (callRes.result as { content: Array<{ text: string }> })
        .content[0].text;
      assert.ok(content.includes("Temp: 24.5"));
    } finally {
      mcp.dispose();
      boardSelector.dispose();
      configStore.dispose();
      stateStore.dispose();
      discovery.dispose();
    }
  });
});
