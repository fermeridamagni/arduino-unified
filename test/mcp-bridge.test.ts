import * as assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import * as vscode from "vscode";
import { ArduinoMcpServer } from "../src/ai/mcp-server";
import {
  readMcpSessions,
  registerMcpSession,
  resolveActiveMcpSession,
  syncStableBridgeScript,
  unregisterMcpSession,
} from "../src/ai/mcp-session-registry";
import { McpStdioBridge } from "../src/ai/mcp-stdio-bridge";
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

function createServerFixture(options: {
  registryPath: string;
  serialLines: string[];
  workspaceDir: string;
}): {
  cleanup: () => void;
  mcp: ArduinoMcpServer;
} {
  const output = vscode.window.createOutputChannel("BridgeTest");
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
    discovery,
    libraryManager: {
      search: async () => [],
      install: async () => {},
    } as unknown as LibraryManager,
    outputChannel: output,
    registryPath: options.registryPath,
    serialMonitor: {
      getRecentOutput: () => options.serialLines,
      write: () => {},
      resetBoard: async () => true,
      captureOutput: async () => options.serialLines,
    } as unknown as ArduinoSerialMonitor,
    stateStore,
    workspaceFoldersProvider: () => [options.workspaceDir],
  });

  return {
    mcp,
    cleanup: () => {
      mcp.dispose();
      boardSelector.dispose();
      configStore.dispose();
      stateStore.dispose();
      discovery.dispose();
    },
  };
}

suite("MCP Session Registry & Reload-Resilient Stdio Bridge Tests", () => {
  test("session registry enforces 0600 permissions, prunes dead PIDs, and routes by longest workspace prefix", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arduino-reg-test-"));
    const registryPath = path.join(tmpDir, "mcp-sessions.json");

    try {
      const rootWs = path.join(tmpDir, "projects");
      const nestedWs = path.join(tmpDir, "projects", "esp32-sensor");
      const deepSubdir = path.join(nestedWs, "src", "drivers");

      // Register a dead PID + two live workspace sessions
      registerMcpSession(
        {
          pid: 999_999_999,
          port: 40_000,
          token: "dead-token",
          url: "http://127.0.0.1:40000/mcp",
          workspaceFolders: [nestedWs],
          updatedAt: Date.now() + 10_000,
          version: "2.0.0",
        },
        { registryPath }
      );

      registerMcpSession(
        {
          pid: process.pid,
          port: 41_001,
          token: "root-token",
          url: "http://127.0.0.1:41001/mcp",
          workspaceFolders: [rootWs],
          updatedAt: Date.now(),
          version: "2.0.0",
        },
        { registryPath }
      );

      registerMcpSession(
        {
          pid: process.pid,
          port: 41_002,
          token: "nested-token",
          url: "http://127.0.0.1:41002/mcp",
          workspaceFolders: [nestedWs],
          updatedAt: Date.now() + 1,
          version: "2.0.0",
        },
        { registryPath }
      );

      // Verify owner-only file permissions on POSIX
      if (process.platform !== "win32") {
        const mode = fs.statSync(registryPath).mode % 0o1000;
        assert.strictEqual(mode, 0o600);
      }

      const live = readMcpSessions({ registryPath });
      assert.strictEqual(live.length, 2);
      assert.ok(live.every((s) => s.pid === process.pid));

      // Nested subdir must match the more specific nested workspace session
      const matchedNested = resolveActiveMcpSession({
        cwd: deepSubdir,
        registryPath,
      });
      assert.strictEqual(matchedNested?.port, 41_002);
      assert.strictEqual(matchedNested?.token, "nested-token");

      // Unregister nested session and verify fallback to root workspace
      unregisterMcpSession(process.pid, 41_002, { registryPath });
      const fallback = resolveActiveMcpSession({
        cwd: deepSubdir,
        registryPath,
      });
      assert.strictEqual(fallback?.port, 41_001);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("syncStableBridgeScript copies once and skips redundant writes when unchanged", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arduino-sync-test-"));
    try {
      const src = path.join(tmpDir, "dist-bridge.js");
      const dest = path.join(tmpDir, ".arduino-unified", "mcp-bridge.js");
      fs.writeFileSync(src, "#!/usr/bin/env node\nconsole.log('v1');\n");

      const first = syncStableBridgeScript(src, dest);
      assert.strictEqual(first.updated, true);
      assert.strictEqual(fs.existsSync(dest), true);

      const second = syncStableBridgeScript(src, dest);
      assert.strictEqual(second.updated, false);

      fs.writeFileSync(src, "#!/usr/bin/env node\nconsole.log('v2');\n");
      const third = syncStableBridgeScript(src, dest);
      assert.strictEqual(third.updated, true);
      assert.ok(fs.readFileSync(dest, "utf8").includes("v2"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("McpStdioBridge reconnects seamlessly across VS Code server reloads and handles offline mode cleanly", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "arduino-bridge-reload-")
    );
    const registryPath = path.join(tmpDir, "mcp-sessions.json");
    const workspaceDir = path.join(tmpDir, "MySketch");
    fs.mkdirSync(workspaceDir, { recursive: true });

    const bridge = new McpStdioBridge({ cwd: workspaceDir, registryPath });

    try {
      // 1. Offline before VS Code opens: initialize & tools/list succeed, tools/call returns actionable error
      const offlineInit = await bridge.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
      });
      assert.ok(offlineInit?.result);

      const offlineList = await bridge.handleMessage({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      });
      assert.strictEqual(
        (offlineList?.result as { tools: unknown[] }).tools.length,
        16
      );

      const offlineCall = await bridge.handleMessage({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "arduino_serial_read", arguments: {} },
      });
      assert.strictEqual(
        (offlineCall?.result as { isError?: boolean }).isError,
        true
      );

      // 2. Start Session #1
      const fixture1 = createServerFixture({
        registryPath,
        workspaceDir,
        serialLines: ["SESSION_ONE_BOOT"],
      });
      const port1 = await fixture1.mcp.start();

      const call1 = await bridge.handleMessage({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "arduino_serial_read", arguments: {} },
      });
      const text1 = (call1?.result as { content: Array<{ text: string }> })
        .content[0].text;
      assert.ok(text1.includes("SESSION_ONE_BOOT"));

      // 3. Simulate VS Code Reload: dispose Session #1 and start Session #2 on a new port & token
      fixture1.cleanup();

      const fixture2 = createServerFixture({
        registryPath,
        workspaceDir,
        serialLines: ["SESSION_TWO_AFTER_RELOAD"],
      });
      try {
        const port2 = await fixture2.mcp.start();
        assert.notStrictEqual(port1, port2);

        // Same bridge instance automatically re-reads registry and reconnects!
        const call2 = await bridge.handleMessage({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: { name: "arduino_serial_read", arguments: {} },
        });
        const text2 = (call2?.result as { content: Array<{ text: string }> })
          .content[0].text;
        assert.ok(text2.includes("SESSION_TWO_AFTER_RELOAD"));
      } finally {
        fixture2.cleanup();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("spawns stdio bridge process over real stdin/stdout against live ArduinoMcpServer", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "arduino-bridge-proc-")
    );
    const registryPath = path.join(tmpDir, "mcp-sessions.json");
    const workspaceDir = path.join(tmpDir, "SubprocessSketch");
    fs.mkdirSync(workspaceDir, { recursive: true });

    const fixture = createServerFixture({
      registryPath,
      workspaceDir,
      serialLines: ["SUBPROCESS_BRIDGE_OK"],
    });

    const parentDir = path.resolve(__dirname, "..");
    const repoRoot = fs.existsSync(path.join(parentDir, "package.json"))
      ? parentDir
      : path.resolve(__dirname, "..", "..");
    const bundledBridge = path.join(repoRoot, "dist", "mcp-bridge.js");
    const sourceBridge = path.join(
      repoRoot,
      "src",
      "ai",
      "mcp-stdio-bridge.ts"
    );
    const useBundled = fs.existsSync(bundledBridge);
    const cmd = useBundled ? "node" : "bun";
    const entry = useBundled ? bundledBridge : sourceBridge;

    try {
      await fixture.mcp.start();

      const child = spawn(
        cmd,
        [entry, "--workspace", workspaceDir, "--registry", registryPath],
        { stdio: ["pipe", "pipe", "pipe"] }
      );

      const responses: Record<string, unknown>[] = [];
      const rl = readline.createInterface({ input: child.stdout });
      const waitForCount = (expected: number): Promise<void> =>
        new Promise((resolve, reject) => {
          const timeout = setTimeout(
            () =>
              reject(new Error(`Timed out waiting for ${expected} responses`)),
            5000
          );
          const check = (): void => {
            if (responses.length >= expected) {
              clearTimeout(timeout);
              resolve();
            }
          };
          rl.on("line", (line) => {
            if (line.trim()) {
              responses.push(JSON.parse(line) as Record<string, unknown>);
              check();
            }
          });
          check();
        });

      const done = waitForCount(2);
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`
      );
      // Notification produces NO stdout line
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`
      );
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "arduino_serial_read", arguments: {} },
        })}\n`
      );
      child.stdin.end();

      await done;
      rl.close();

      assert.strictEqual(responses.length, 2);
      assert.strictEqual(responses[0].id, 1);
      const toolOut = (
        responses[1].result as { content: Array<{ text: string }> }
      ).content[0].text;
      assert.ok(toolOut.includes("SUBPROCESS_BRIDGE_OK"));
    } finally {
      fixture.cleanup();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
