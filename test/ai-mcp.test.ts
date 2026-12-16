import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { buildArduinoSystemPrompt } from "../src/ai/chat-participant";
import { ArduinoMcpServer } from "../src/ai/mcp-server";
import { MemoryBuildTracker } from "../src/analysis/memory-tracker";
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

function createTempRegistryPath(): {
  cleanup: () => void;
  registryPath: string;
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arduino-mcp-test-"));
  return {
    registryPath: path.join(tmpDir, "mcp-sessions.json"),
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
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

  test("ArduinoMcpServer enforces Bearer auth, MCP 2025-03-26 protocol, prompts, resources, and tool parity", async () => {
    const { registryPath, cleanup } = createTempRegistryPath();
    const output = vscode.window.createOutputChannel("Test");
    const discovery = new BoardDiscoveryService(output);
    const configStore = new BoardConfigStore(createMockMemento());
    const stateStore = new ExtensionStateStore();
    const memoryTracker = new MemoryBuildTracker(
      stateStore,
      createMockMemento()
    );
    const boardSelector = new BoardSelector(
      output,
      discovery,
      createMockMemento(),
      undefined,
      configStore,
      stateStore
    );
    boardSelector.selectBoard({ name: "Arduino Uno", fqbn: "arduino:avr:uno" });

    // Record a build so memory_usage and arduino://memory/last-build have live data
    stateStore.setLastBuild({
      fqbn: "arduino:avr:uno",
      sketchDir: "/tmp/Blink",
      success: true,
      timestamp: Date.now(),
      executableSectionsSize: [
        { name: "text", size: 924, maxSize: 32_256 },
        { name: "data", size: 9, maxSize: 2048 },
      ],
    });

    const mockDiscovery = {
      getDetectedPorts: () => [
        {
          address: "/dev/cu.usbmodem101",
          protocol: "serial",
          protocolLabel: "Serial Port (USB)",
          hardwareId: "1234",
          boards: [{ name: "Arduino Uno", fqbn: "arduino:avr:uno" }],
          properties: {},
        },
      ],
    } as unknown as BoardDiscoveryService;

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
      discovery: mockDiscovery,
      libraryManager: {
        search: async () => [],
        install: async () => {},
      } as unknown as LibraryManager,
      memoryTracker,
      outputChannel: output,
      registryPath,
      serialMonitor: {
        getRecentOutput: () => ["Boot OK", "Temp: 24.5"],
        write: () => {},
        resetBoard: async () => true,
        captureOutput: async () => ["Line 1"],
      } as unknown as ArduinoSerialMonitor,
      stateStore,
      workspaceFoldersProvider: () => ["/tmp/Blink"],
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

      // 2. Handles notifications/initialized with HTTP 202 Accepted (MCP 2025-03-26)
      const notifRes = await fetch(mcp.getEndpointUrl(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mcp.getAuthToken()}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
      });
      assert.strictEqual(notifRes.status, 202);

      // 3. Supports ping and advertises prompts capability on initialize
      const initRes = await mcp.handleRpcMessage({
        id: 10,
        method: "initialize",
      });
      assert.ok(initRes);
      const caps = (initRes.result as { capabilities: Record<string, unknown> })
        .capabilities;
      assert.ok("prompts" in caps);
      assert.ok("tools" in caps);
      assert.ok("resources" in caps);

      const pingRes = await mcp.handleRpcMessage({ id: 11, method: "ping" });
      assert.deepStrictEqual(pingRes?.result, {});

      // 4. Serves expanded 16-tool catalog over HTTP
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
      assert.strictEqual(listBody.result.tools.length, 16);
      assert.ok(
        listBody.result.tools.some((t) => t.name === "arduino_list_ports")
      );
      assert.ok(
        listBody.result.tools.some((t) => t.name === "arduino_select_board")
      );
      assert.ok(
        listBody.result.tools.some((t) => t.name === "arduino_memory_usage")
      );

      // 5. Invokes arduino_serial_read, arduino_list_ports, arduino_select_board, arduino_memory_usage
      const serialRes = await mcp.handleRpcMessage({
        id: 3,
        method: "tools/call",
        params: { name: "arduino_serial_read", arguments: {} },
      });
      const serialText = (
        serialRes?.result as { content: Array<{ text: string }> }
      ).content[0].text;
      assert.ok(serialText.includes("Temp: 24.5"));

      const portsRes = await mcp.handleRpcMessage({
        id: 4,
        method: "tools/call",
        params: { name: "arduino_list_ports", arguments: {} },
      });
      const portsText = (
        portsRes?.result as { content: Array<{ text: string }> }
      ).content[0].text;
      assert.ok(portsText.includes("/dev/cu.usbmodem101"));

      const selectRes = await mcp.handleRpcMessage({
        id: 5,
        method: "tools/call",
        params: {
          name: "arduino_select_board",
          arguments: {
            fqbn: "esp32:esp32:esp32s3",
            name: "ESP32-S3 Dev Module",
            port: "/dev/cu.usbmodem101",
          },
        },
      });
      const selectText = (
        selectRes?.result as { content: Array<{ text: string }> }
      ).content[0].text;
      assert.ok(selectText.includes("esp32:esp32:esp32s3"));
      assert.strictEqual(
        boardSelector.getSelection().fqbn,
        "esp32:esp32:esp32s3"
      );
      assert.strictEqual(
        boardSelector.getSelection().portAddress,
        "/dev/cu.usbmodem101"
      );

      const memRes = await mcp.handleRpcMessage({
        id: 6,
        method: "tools/call",
        params: { name: "arduino_memory_usage", arguments: {} },
      });
      const memText = (memRes?.result as { content: Array<{ text: string }> })
        .content[0].text;
      assert.ok(memText.includes("924"));

      // 6. Serves MCP prompts/list & prompts/get and arduino://memory/last-build resource
      const promptsList = await mcp.handleRpcMessage({
        id: 7,
        method: "prompts/list",
      });
      const prompts = (
        promptsList?.result as { prompts: Array<{ name: string }> }
      ).prompts;
      assert.strictEqual(prompts.length, 3);

      const promptGet = await mcp.handleRpcMessage({
        id: 8,
        method: "prompts/get",
        params: {
          name: "arduino_compile_and_fix",
          arguments: { focus: "I2C init" },
        },
      });
      const promptMsg = (
        promptGet?.result as {
          messages: Array<{ content: { text: string } }>;
        }
      ).messages[0].content.text;
      assert.ok(promptMsg.includes("I2C init"));

      const memResource = await mcp.handleRpcMessage({
        id: 9,
        method: "resources/read",
        params: { uri: "arduino://memory/last-build" },
      });
      const resourceText = (
        memResource?.result as { contents: Array<{ text: string }> }
      ).contents[0].text;
      assert.ok(resourceText.includes('"hasBuild": true'));

      // 7. Returns isError: true on unknown tool
      const unknownTool = await mcp.handleRpcMessage({
        id: 12,
        method: "tools/call",
        params: { name: "arduino_nonexistent", arguments: {} },
      });
      assert.strictEqual(
        (unknownTool?.result as { isError?: boolean }).isError,
        true
      );
    } finally {
      mcp.dispose();
      memoryTracker.dispose();
      boardSelector.dispose();
      configStore.dispose();
      stateStore.dispose();
      discovery.dispose();
      cleanup();
    }
  });
});
