import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { BoardConfigStore } from "../src/boards/config-store";
import { BoardDiscoveryService } from "../src/boards/discovery";
import { BoardSelector } from "../src/boards/selector";
import type { ArduinoGrpcClient } from "../src/cli/grpc-client";
import {
  collectSourceOverrides,
  compileSketch,
  convertBuilderDiagnostics,
} from "../src/commands/compile";
import { resolveUploadUserFields, uploadSketch } from "../src/commands/upload";
import { ArduinoSettings } from "../src/config/settings";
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

function createMockSecrets(): vscode.SecretStorage {
  const map = new Map<string, string>();
  const emitter = new vscode.EventEmitter<vscode.SecretStorageChangeEvent>();
  return {
    get: async (key: string) => map.get(key),
    store: async (key: string, value: string) => {
      map.set(key, value);
    },
    delete: async (key: string) => {
      map.delete(key);
    },
    keys: async () => [...map.keys()],
    onDidChange: emitter.event,
  };
}

suite("Compile & Upload Pipeline Hardening Tests", () => {
  test("collectSourceOverrides saves dirty sketch files when saveBeforeCompile is true, or returns source_override map when false", async () => {
    const sketchDir = path.join(os.tmpdir(), "arduino-test-sketch");
    let saved = false;
    const docs = [
      {
        fileName: path.join(sketchDir, "Blink.ino"),
        isDirty: true,
        isUntitled: false,
        getText: () => "void setup() {}\nvoid loop() {}\n",
        save: async () => {
          saved = true;
          return true;
        },
      },
      {
        fileName: path.join(os.tmpdir(), "other-project", "main.cpp"),
        isDirty: true,
        isUntitled: false,
        getText: () => "// outside",
        save: async () => true,
      },
    ] as unknown as vscode.TextDocument[];

    const overridesOff = await collectSourceOverrides(sketchDir, false, docs);
    assert.strictEqual(saved, false);
    assert.deepStrictEqual(overridesOff, {
      "Blink.ino": "void setup() {}\nvoid loop() {}\n",
    });

    const overridesOn = await collectSourceOverrides(sketchDir, true, docs);
    assert.strictEqual(saved, true);
    assert.deepStrictEqual(overridesOn, {});
  });

  test("convertBuilderDiagnostics maps structured diagnostics, include context, and notes", () => {
    const converted = convertBuilderDiagnostics([
      {
        severity: "error",
        message: "expected ';' before '}' token",
        file: "/tmp/Blink/Blink.ino",
        line: 12,
        column: 3,
        context: [
          {
            file: "/tmp/Blink/helper.h",
            line: 4,
            column: 1,
            message: "In file included from helper.h",
          },
        ],
        notes: [
          {
            file: "/tmp/Blink/Blink.ino",
            line: 11,
            column: 10,
            message: "note: previous declaration here",
          },
        ],
      },
    ]);

    assert.strictEqual(converted.length, 1);
    assert.strictEqual(converted[0].severity, vscode.DiagnosticSeverity.Error);
    assert.strictEqual(converted[0].line, 12);
    assert.strictEqual(converted[0].related?.length, 2);
    assert.strictEqual(converted[0].related?.[0].file, "/tmp/Blink/helper.h");
  });

  test("resolveUploadUserFields prompts once for OTA password and caches in SecretStorage", async () => {
    const secrets = createMockSecrets();
    const mockClient = {
      supportedUserFields: async () => ({
        userFields: [
          {
            toolId: "espota",
            name: "password",
            label: "OTA Password",
            secret: true,
          },
        ],
      }),
    } as unknown as ArduinoGrpcClient;

    let promptCount = 0;
    const originalShowInputBox = vscode.window.showInputBox;
    (vscode.window as unknown as Record<string, unknown>).showInputBox =
      async () => {
        promptCount += 1;
        return "super-secret-ota";
      };

    try {
      const first = await resolveUploadUserFields(
        mockClient,
        "esp32:esp32:esp32",
        { address: "192.168.1.50", protocol: "network" },
        secrets
      );
      assert.deepStrictEqual(first, { password: "super-secret-ota" });
      assert.strictEqual(promptCount, 1);

      // Second call uses SecretStorage cache without prompting
      const second = await resolveUploadUserFields(
        mockClient,
        "esp32:esp32:esp32",
        { address: "192.168.1.50", protocol: "network" },
        secrets
      );
      assert.deepStrictEqual(second, { password: "super-secret-ota" });
      assert.strictEqual(promptCount, 1);
    } finally {
      (vscode.window as unknown as Record<string, unknown>).showInputBox =
        originalShowInputBox;
    }
  });

  test("compileSketch records LastBuildInfo and uploadSketch updates re-enumerated port", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arduino-p2-"));
    const sketchDir = path.join(tmpDir, "MySketch");
    fs.mkdirSync(sketchDir, { recursive: true });
    fs.writeFileSync(
      path.join(sketchDir, "MySketch.ino"),
      "void setup() {}\nvoid loop() {}\n"
    );

    const output = vscode.window.createOutputChannel("Test");
    const discovery = new BoardDiscoveryService(output);
    const configStore = new BoardConfigStore(createMockMemento());
    const stateStore = new ExtensionStateStore();
    stateStore.setCliState("ready");

    const selector = new BoardSelector(
      output,
      discovery,
      createMockMemento(),
      undefined,
      configStore,
      stateStore
    );
    selector.selectBoard({ name: "ESP32-S3", fqbn: "esp32:esp32:esp32s3" });
    selector.selectPort({
      address: "/dev/cu.usbmodem101",
      protocol: "serial",
      protocolLabel: "Serial Port",
      hardwareId: "",
      properties: {},
      boards: [],
    });

    const diagCollection =
      vscode.languages.createDiagnosticCollection("test-p2");
    const settings = new ArduinoSettings();

    const mockClient = {
      compile: async () => ({
        buildPath: path.join(tmpDir, "build"),
        executableSectionsSize: [
          { name: "text", size: 2048, maxSize: 1_310_720 },
          { name: "data", size: 512, maxSize: 327_680 },
        ],
        usedLibraries: [{ name: "WiFi", version: "3.0.7" }],
        buildProperties: ["compiler.path=/usr/bin/"],
        boardPlatform: { id: "esp32:esp32", version: "3.0.7" },
      }),
      supportedUserFields: async () => ({ userFields: [] }),
      upload: async () => ({
        updatedUploadPort: {
          address: "/dev/cu.usbmodem102",
          protocol: "serial",
          protocolLabel: "Serial Port",
        },
      }),
    } as unknown as ArduinoGrpcClient;

    try {
      const compileRes = await compileSketch(
        mockClient,
        selector,
        configStore,
        settings,
        output,
        diagCollection,
        undefined,
        { sketchPathOverride: sketchDir, silent: true },
        stateStore
      );

      assert.ok(compileRes?.success);
      const lastBuild = stateStore.getLastBuild();
      assert.strictEqual(lastBuild?.success, true);
      assert.strictEqual(lastBuild?.boardPlatform?.id, "esp32:esp32");
      assert.strictEqual(lastBuild?.usedLibraries?.[0].name, "WiFi");

      // Set active editor to sketch file so uploadSketch resolves it
      const originalActive = vscode.window.activeTextEditor;
      (vscode.window as unknown as Record<string, unknown>).activeTextEditor = {
        document: {
          fileName: path.join(sketchDir, "MySketch.ino"),
          languageId: "ino",
        },
      };

      try {
        const uploadRes = await uploadSketch(
          mockClient,
          selector,
          configStore,
          settings,
          discovery,
          output,
          diagCollection,
          undefined,
          stateStore,
          createMockSecrets()
        );
        assert.ok(uploadRes?.success);
        assert.strictEqual(
          uploadRes?.updatedPortAddress,
          "/dev/cu.usbmodem102"
        );
        assert.strictEqual(
          selector.getSelection().portAddress,
          "/dev/cu.usbmodem102"
        );
      } finally {
        (vscode.window as unknown as Record<string, unknown>).activeTextEditor =
          originalActive;
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      diagCollection.dispose();
      selector.dispose();
      configStore.dispose();
      stateStore.dispose();
      discovery.dispose();
    }
  });
});
