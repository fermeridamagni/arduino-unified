import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { BoardConfigStore } from "../src/boards/config-store";
import { BoardDiscoveryService } from "../src/boards/discovery";
import { BoardSelector } from "../src/boards/selector";
import type { ArduinoGrpcClient } from "../src/cli/grpc-client";
import type { ArduinoCliConfig } from "../src/config/cli-config";
import type { ArduinoSettings } from "../src/config/settings";
import {
  EnvironmentSyncService,
  formatMissingItemsSummary,
} from "../src/environment/environment-sync";
import { writeSketchYaml } from "../src/environment/sketch-yaml";
import type { LibraryManager } from "../src/libraries/manager";
import type { PlatformManager } from "../src/platforms/manager";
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

suite("Cross-Project Environment Sync & Auto-Install Tests", () => {
  test("audits missing board URL, platform, library, and target FQBN, then auto-installs everything in dependency order", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arduino-env-"));
    const sketchDir = path.join(tmpDir, "IoTNode");
    fs.mkdirSync(sketchDir, { recursive: true });
    fs.writeFileSync(
      path.join(sketchDir, "IoTNode.ino"),
      "void setup() {}\nvoid loop() {}\n"
    );

    const espUrl =
      "https://espressif.github.io/arduino-esp32/package_esp32_index.json";

    await writeSketchYaml(sketchDir, {
      defaultProfile: "prod",
      profiles: {
        prod: {
          name: "prod",
          fqbn: "esp32:esp32:esp32s3:CDCOnBoot=cdc",
          platforms: [
            {
              id: "esp32:esp32",
              version: "3.0.7",
              platformIndexUrl: espUrl,
            },
          ],
          libraries: [{ kind: "index", name: "ArduinoJson", version: "7.1.0" }],
        },
      },
    });

    const installOrder: string[] = [];
    const configuredUrls: string[] = [];
    const installedPlatforms: Array<{ id: string; installedVersion: string }> =
      [];
    const installedLibraries: Array<{
      installed: { installDir: string; version: string };
      name: string;
    }> = [];

    const output = vscode.window.createOutputChannel("Test");
    const discovery = new BoardDiscoveryService(output);
    const configStore = new BoardConfigStore(createMockMemento());
    const stateStore = new ExtensionStateStore();
    stateStore.setCliState("ready");
    const boardSelector = new BoardSelector(
      output,
      discovery,
      createMockMemento(),
      undefined,
      configStore,
      stateStore
    );

    const mockSettings = {
      get additionalUrls() {
        return [...configuredUrls];
      },
      get monitorBaudRate() {
        return 9600;
      },
      get environmentAutoCheck() {
        return true;
      },
      get environmentAutoRecordDependencies() {
        return "never" as const;
      },
      update: async (key: string, value: unknown) => {
        if (key === "boardManager.additionalUrls" && Array.isArray(value)) {
          configuredUrls.splice(
            0,
            configuredUrls.length,
            ...(value as string[])
          );
          installOrder.push("board-url");
        }
      },
    } as unknown as ArduinoSettings;

    const mockCliConfig = {
      syncToCliDaemon: async () => {
        installOrder.push("sync-cli-config");
      },
    } as unknown as ArduinoCliConfig;

    const mockClient = {
      updateIndex: async () => {
        installOrder.push("update-index");
      },
      initInstance: async () => {
        installOrder.push("init-instance");
      },
      updateLibrariesIndex: async () => {
        installOrder.push("update-lib-index");
      },
    } as unknown as ArduinoGrpcClient;

    const mockPlatformManager = {
      listInstalled: async () => [...installedPlatforms],
      install: async (id: string, version?: string) => {
        installOrder.push(`platform:${id}@${version ?? ""}`);
        installedPlatforms.push({
          id,
          installedVersion: version ?? "latest",
        });
      },
    } as unknown as PlatformManager;

    const mockLibraryManager = {
      listInstalled: async () => [...installedLibraries],
      install: async (name: string, version?: string) => {
        installOrder.push(`library:${name}@${version ?? ""}`);
        installedLibraries.push({
          name,
          installed: { version: version ?? "latest", installDir: "/tmp" },
        });
      },
    } as unknown as LibraryManager;

    const envSync = new EnvironmentSyncService({
      boardSelector,
      cliConfig: mockCliConfig,
      client: mockClient,
      configStore,
      libraryManager: mockLibraryManager,
      outputChannel: output,
      platformManager: mockPlatformManager,
      settings: mockSettings,
      stateStore,
      workspaceState: createMockMemento(),
    });

    try {
      const audit = await envSync.auditSketch(sketchDir);
      assert.strictEqual(audit.hasManifest, true);
      assert.strictEqual(audit.synced, false);
      assert.strictEqual(audit.missingItems.length, 4);
      assert.ok(
        formatMissingItemsSummary(audit.missingItems).includes("1 board URL")
      );
      assert.ok(
        formatMissingItemsSummary(audit.missingItems).includes(
          "1 board platform"
        )
      );
      assert.ok(
        formatMissingItemsSummary(audit.missingItems).includes("1 library")
      );

      // Simulate clicking "Install All (4)" in the VS Code notification
      const originalShowWarning = vscode.window.showWarningMessage;
      (vscode.window as unknown as Record<string, unknown>).showWarningMessage =
        async (_msg: string, ...buttons: string[]) => buttons[0];

      try {
        const postAudit = await envSync.checkAndNotify(sketchDir);
        assert.strictEqual(postAudit.synced, true);
        assert.strictEqual(postAudit.missingItems.length, 0);
      } finally {
        (
          vscode.window as unknown as Record<string, unknown>
        ).showWarningMessage = originalShowWarning;
      }

      // Verify strict dependency ordering: URL -> index -> platform -> library
      assert.ok(
        installOrder.indexOf("board-url") <
          installOrder.indexOf("platform:esp32:esp32@3.0.7")
      );
      assert.ok(
        installOrder.indexOf("platform:esp32:esp32@3.0.7") <
          installOrder.indexOf("library:ArduinoJson@7.1.0")
      );

      // Verify workspace FQBN + board config options were applied
      assert.strictEqual(
        configStore.getFqbnWithOptions(boardSelector.getSelection().fqbn),
        "esp32:esp32:esp32s3:CDCOnBoot=cdc"
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      envSync.dispose();
      boardSelector.dispose();
      configStore.dispose();
      stateStore.dispose();
      discovery.dispose();
    }
  });

  test("dismissing notification snoozes current manifest hash and re-triggers when sketch.yaml changes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arduino-snooze-"));
    const sketchDir = path.join(tmpDir, "SnoozeSketch");
    fs.mkdirSync(sketchDir, { recursive: true });
    await writeSketchYaml(sketchDir, {
      defaultProfile: "dev",
      profiles: {
        dev: {
          name: "dev",
          platforms: [],
          libraries: [{ kind: "index", name: "DHT sensor library" }],
        },
      },
    });

    const output = vscode.window.createOutputChannel("Test");
    const discovery = new BoardDiscoveryService(output);
    const configStore = new BoardConfigStore(createMockMemento());
    const stateStore = new ExtensionStateStore();
    stateStore.setCliState("ready");
    const boardSelector = new BoardSelector(
      output,
      discovery,
      createMockMemento(),
      undefined,
      configStore,
      stateStore
    );

    const envSync = new EnvironmentSyncService({
      boardSelector,
      cliConfig: {
        syncToCliDaemon: async () => {},
      } as unknown as ArduinoCliConfig,
      client: {} as unknown as ArduinoGrpcClient,
      configStore,
      libraryManager: {
        listInstalled: async () => [],
      } as unknown as LibraryManager,
      outputChannel: output,
      platformManager: {
        listInstalled: async () => [],
      } as unknown as PlatformManager,
      settings: {
        additionalUrls: [],
        monitorBaudRate: 9600,
        environmentAutoCheck: true,
        environmentAutoRecordDependencies: "never",
      } as unknown as ArduinoSettings,
      stateStore,
      workspaceState: createMockMemento(),
    });

    let promptCount = 0;
    const originalShowWarning = vscode.window.showWarningMessage;
    (vscode.window as unknown as Record<string, unknown>).showWarningMessage =
      async () => {
        promptCount += 1;
        return "Ignore for This Project";
      };

    try {
      await envSync.checkAndNotify(sketchDir);
      assert.strictEqual(promptCount, 1);

      // Re-checking unchanged manifest stays quiet
      await envSync.checkAndNotify(sketchDir);
      assert.strictEqual(promptCount, 1);

      // Updating sketch.yaml with a new library changes hash -> notifies again
      await writeSketchYaml(sketchDir, {
        defaultProfile: "dev",
        profiles: {
          dev: {
            name: "dev",
            platforms: [],
            libraries: [
              { kind: "index", name: "DHT sensor library" },
              { kind: "index", name: "Servo" },
            ],
          },
        },
      });

      await envSync.checkAndNotify(sketchDir);
      assert.strictEqual(promptCount, 2);
    } finally {
      (vscode.window as unknown as Record<string, unknown>).showWarningMessage =
        originalShowWarning;
      fs.rmSync(tmpDir, { recursive: true, force: true });
      envSync.dispose();
      boardSelector.dispose();
      configStore.dispose();
      stateStore.dispose();
      discovery.dispose();
    }
  });
});
