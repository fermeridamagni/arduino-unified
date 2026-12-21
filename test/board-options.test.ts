import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import {
  BoardConfigStore,
  parseFqbnOptions,
  stripFqbnOptions,
} from "../src/boards/config-store";
import { BoardDiscoveryService } from "../src/boards/discovery";
import { BoardSelector } from "../src/boards/selector";
import type { ArduinoGrpcClient } from "../src/cli/grpc-client";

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

suite("Board Picker & FQBN Options Unit Tests", () => {
  test("parseFqbnOptions splits base FQBN and inline options accurately", () => {
    const parsed = parseFqbnOptions(
      "esp32:esp32:esp32s3:CDCOnBoot=cdc,PartitionScheme=huge_app"
    );
    assert.strictEqual(parsed.baseFqbn, "esp32:esp32:esp32s3");
    assert.deepStrictEqual(parsed.options, {
      CDCOnBoot: "cdc",
      PartitionScheme: "huge_app",
    });
    assert.strictEqual(
      stripFqbnOptions("arduino:avr:nano:cpu=atmega328old"),
      "arduino:avr:nano"
    );
  });

  test("BoardConfigStore normalizes FQBN keys and avoids duplicate option suffixes", async () => {
    const store = new BoardConfigStore(createMockMemento());
    const changed: string[] = [];
    store.onDidChangeConfig((fqbn) => changed.push(fqbn));

    await store.setConfigOption(
      "arduino:avr:nano:cpu=atmega328",
      "cpu",
      "atmega328old"
    );

    assert.strictEqual(
      store.getFqbnWithOptions("arduino:avr:nano"),
      "arduino:avr:nano:cpu=atmega328old"
    );
    assert.strictEqual(
      store.getFqbnWithOptions("arduino:avr:nano:cpu=atmega328"),
      "arduino:avr:nano:cpu=atmega328old"
    );
    assert.deepStrictEqual(changed, ["arduino:avr:nano"]);

    await store.resetConfigOptions("arduino:avr:nano");
    assert.strictEqual(
      store.getFqbnWithOptions("arduino:avr:nano"),
      "arduino:avr:nano"
    );
    store.dispose();
  });

  test("BoardSelector lists installed boards via boardListAll and configures options via boardDetails", async () => {
    const output = vscode.window.createOutputChannel("Test");
    const discovery = new BoardDiscoveryService(output);
    const configStore = new BoardConfigStore(createMockMemento());

    const mockClient = {
      boardListAll: async () => ({
        boards: [
          {
            name: "Arduino Nano",
            fqbn: "arduino:avr:nano",
            platform: {
              metadata: { id: "arduino:avr" },
              release: { name: "Arduino AVR Boards", installed: true },
            },
          },
          {
            name: "ESP32S3 Dev Module",
            fqbn: "esp32:esp32:esp32s3",
            platform: {
              metadata: { id: "esp32:esp32" },
              release: { name: "esp32", installed: true },
            },
          },
        ],
      }),
      boardDetails: async () => ({
        fqbn: "arduino:avr:nano",
        name: "Arduino Nano",
        configOptions: [
          {
            option: "cpu",
            optionLabel: "Processor",
            values: [
              { value: "atmega328", valueLabel: "ATmega328P", selected: true },
              {
                value: "atmega328old",
                valueLabel: "ATmega328P (Old Bootloader)",
                selected: false,
              },
            ],
          },
        ],
      }),
    } as unknown as ArduinoGrpcClient;

    const selector = new BoardSelector(
      output,
      discovery,
      createMockMemento(),
      mockClient,
      configStore
    );

    const installed = await selector.listAllInstalledBoards();
    assert.strictEqual(installed.length, 2);
    assert.strictEqual(installed[0].fqbn, "arduino:avr:nano");

    selector.selectBoard({ name: "Arduino Nano", fqbn: "arduino:avr:nano" });

    const originalShowQuickPick = vscode.window.showQuickPick;
    let pickStep = 0;
    const selectionEvents: string[] = [];
    selector.onDidChangeSelection((sel) => selectionEvents.push(sel.fqbn));

    (vscode.window as unknown as Record<string, unknown>).showQuickPick =
      async (
        items: Array<{ label: string; value?: string; configOption?: unknown }>
      ) => {
        pickStep += 1;
        if (pickStep === 1) {
          return items[0]; // Processor option
        }
        return items.find((i) => i.value === "atmega328old");
      };

    try {
      await selector.showBoardConfigOptionsPicker();
    } finally {
      (vscode.window as unknown as Record<string, unknown>).showQuickPick =
        originalShowQuickPick;
    }

    assert.strictEqual(
      configStore.getFqbnWithOptions("arduino:avr:nano"),
      "arduino:avr:nano:cpu=atmega328old"
    );
    assert.strictEqual(selectionEvents.length, 1);

    selector.dispose();
    configStore.dispose();
    discovery.dispose();
  });
});
