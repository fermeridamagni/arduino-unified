import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { BoardConfigStore } from "../src/boards/config-store";
import { BoardDiscoveryService } from "../src/boards/discovery";
import { BoardSelector } from "../src/boards/selector";
import type { ArduinoCliConfig } from "../src/config/cli-config";
import type { LibraryManager } from "../src/libraries/manager";
import { ExtensionStateStore } from "../src/state/extension-state";
import { ActionsTreeProvider } from "../src/views/actions-tree";
import { DevicesTreeProvider } from "../src/views/devices-tree";
import {
  discoverExampleSketches,
  ExamplesTreeProvider,
} from "../src/views/examples-tree";
import {
  formatMemoryGauge,
  WorkspaceTreeProvider,
} from "../src/views/workspace-tree";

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

suite("Activity Bar Sidebar & Examples Browser Tests", () => {
  test("formatMemoryGauge renders bar and percentage accurately", () => {
    const gauge = formatMemoryGauge(16_384, 32_768);
    assert.ok(gauge.includes("50%"));
    assert.ok(gauge.includes("16.0/32 KB"));
  });

  test("WorkspaceTreeProvider reflects environment missing items, board selection, and memory usage", async () => {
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
    stateStore.setEnvironmentState({
      hasManifest: true,
      activeProfile: "prod",
      missingCount: 2,
      synced: false,
      summary: "1 board platform, 1 library",
    });
    stateStore.setLastBuild({
      sketchDir: "/tmp/Blink",
      fqbn: "arduino:avr:uno",
      success: true,
      timestamp: Date.now(),
      executableSectionsSize: [{ name: "text", size: 28_000, maxSize: 32_256 }],
    });

    const provider = new WorkspaceTreeProvider(
      boardSelector,
      configStore,
      discovery,
      stateStore
    );

    const roots = await provider.getChildren();
    const envNode = roots.find((n) => n.id === "environment");
    assert.ok(envNode);
    assert.strictEqual(envNode.contextValue, "environmentMissing");
    assert.strictEqual(
      envNode.command?.command,
      "arduinoUnified.installMissingEnvironment"
    );

    const memGroup = roots.find((n) => n.id === "memory-group");
    assert.ok(memGroup);
    const memChildren = await provider.getChildren(memGroup);
    assert.strictEqual(memChildren.length, 1);
    assert.strictEqual(memChildren[0].icon, "warning");

    provider.dispose();
    boardSelector.dispose();
    configStore.dispose();
    stateStore.dispose();
    discovery.dispose();
  });

  test("ActionsTreeProvider shows live busy indicators and missing environment count", () => {
    const stateStore = new ExtensionStateStore();
    stateStore.setEnvironmentState({
      hasManifest: true,
      missingCount: 3,
      synced: false,
    });
    const provider = new ActionsTreeProvider(stateStore);
    const items = provider.getChildren();
    const syncItem = items.find((i) => i.id === "syncEnvironment");
    assert.strictEqual(syncItem?.description, "3 missing");

    provider.dispose();
    stateStore.dispose();
  });

  test("discoverExampleSketches and ExamplesTreeProvider list nested and installed library examples", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arduino-ex-"));
    try {
      const blinkDir = path.join(tmpDir, "01.Basics", "Blink");
      fs.mkdirSync(blinkDir, { recursive: true });
      fs.writeFileSync(path.join(blinkDir, "Blink.ino"), "void setup() {}\n");

      const discovered = await discoverExampleSketches(tmpDir);
      assert.strictEqual(discovered.length, 1);
      assert.strictEqual(discovered[0].label, "01.Basics");
      assert.strictEqual(discovered[0].children?.[0].label, "Blink");

      const output = vscode.window.createOutputChannel("Test");
      const discovery = new BoardDiscoveryService(output);
      const stateStore = new ExtensionStateStore();
      stateStore.setCliState("ready");
      const selector = new BoardSelector(output, discovery);

      const examplesProvider = new ExamplesTreeProvider(
        {
          onDidChangeLibraries: new vscode.EventEmitter<void>().event,
          listInstalled: async () => [
            {
              name: "Servo",
              examples: ["/libs/Servo/examples/Sweep"],
            },
          ],
        } as unknown as LibraryManager,
        selector,
        {
          getDefaultDataDir: () => tmpDir,
          getDefaultSketchbookDir: () => tmpDir,
        } as unknown as ArduinoCliConfig,
        stateStore
      );

      const categories = await examplesProvider.getChildren();
      assert.strictEqual(categories.length, 3);
      const libExamples = await examplesProvider.getChildren(categories[2]);
      assert.strictEqual(libExamples.length, 1);
      assert.strictEqual(libExamples[0].label, "Servo");
      assert.strictEqual(libExamples[0].children?.[0].label, "Sweep");

      examplesProvider.dispose();
      selector.dispose();
      stateStore.dispose();
      discovery.dispose();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("DevicesTreeProvider displays detected ports and highlights active port", () => {
    const output = vscode.window.createOutputChannel("Test");
    const discovery = new BoardDiscoveryService(output);
    const selector = new BoardSelector(output, discovery);

    const fakePort = {
      address: "/dev/cu.usbserial-1410",
      protocol: "serial",
      protocolLabel: "Serial Port (USB)",
      hardwareId: "1A86:7523",
      properties: { vid: "0x1A86", pid: "0x7523" },
      boards: [{ name: "Arduino Nano", fqbn: "arduino:avr:nano" }],
    };

    // Stub getDetectedPorts
    (discovery as unknown as Record<string, unknown>).getDetectedPorts = () => [
      fakePort,
    ];
    selector.selectPort(fakePort);

    const provider = new DevicesTreeProvider(discovery, selector);
    const nodes = provider.getChildren();
    assert.strictEqual(nodes.length, 1);
    assert.strictEqual(nodes[0].isSelected, true);

    const treeItem = provider.getTreeItem(nodes[0]);
    assert.strictEqual(treeItem.label, "Arduino Nano");
    assert.ok(String(treeItem.tooltip).includes("0x1A86"));

    provider.dispose();
    selector.dispose();
    discovery.dispose();
  });
});
