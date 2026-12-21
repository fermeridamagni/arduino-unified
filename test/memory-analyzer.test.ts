import * as assert from "node:assert/strict";
import {
  attributeSymbolOwner,
  parseNmOutput,
  resolveNmPath,
} from "../src/analysis/elf-analyzer";
import {
  computeMemoryDeltas,
  formatDeltaBytes,
} from "../src/analysis/memory-tracker";

suite("Flash & RAM Memory Analyzer Unit Tests", () => {
  test("formatDeltaBytes and computeMemoryDeltas calculate signed build deltas", () => {
    assert.strictEqual(formatDeltaBytes(0), "±0 B");
    assert.strictEqual(formatDeltaBytes(256), "+256 B");
    assert.strictEqual(formatDeltaBytes(-1536), "-1.5 KB");

    const deltas = computeMemoryDeltas(
      [
        { name: "text", size: 22_000, maxSize: 32_256 },
        { name: "data", size: 1024, maxSize: 2048 },
      ],
      [
        { name: "text", size: 20_000, maxSize: 32_256 },
        { name: "data", size: 1280, maxSize: 2048 },
      ]
    );
    assert.strictEqual(deltas[0].delta, 2000);
    assert.strictEqual(deltas[0].percent, 68);
    assert.strictEqual(deltas[1].delta, -256);
    assert.strictEqual(deltas[1].percent, 50);
  });

  test("resolveNmPath derives toolchain nm binary from buildProperties", () => {
    const nm = resolveNmPath([
      "compiler.path=/opt/avr/bin/",
      "compiler.c.elf.cmd=avr-gcc",
    ]);
    assert.ok(nm?.includes("avr-nm"));
  });

  test("parseNmOutput attributes Flash and RAM symbols to sketch, libraries, and core", () => {
    const sampleNm = [
      "00001000 00004096 T loop()\t/workspace/SmartLamp/SmartLamp.ino:42",
      "00002000 00008192 T WiFiClass::begin(char const*)\t/home/user/Arduino/libraries/WiFi/src/WiFi.cpp:12",
      "3ffb0000 00002048 B rxBuffer\t/home/user/Arduino/libraries/ArduinoJson/src/Json.hpp:88",
      "00004000 00000512 R lookupTable\t/packages/esp32/cores/esp32/wiring.c:10",
    ].join("\n");

    const parsed = parseNmOutput(sampleNm, "/workspace/SmartLamp");
    assert.strictEqual(parsed.symbols.length, 4);
    assert.strictEqual(parsed.symbols[0].name, "WiFiClass::begin(char const*)");
    assert.strictEqual(parsed.symbols[0].region, "flash");
    assert.strictEqual(parsed.symbols[0].owner, "Library: WiFi");

    const jsonComp = parsed.components.find(
      (c) => c.name === "Library: ArduinoJson"
    );
    assert.strictEqual(jsonComp?.ramBytes, 2048);
    assert.strictEqual(jsonComp?.flashBytes, 0);

    assert.strictEqual(
      attributeSymbolOwner(
        "/workspace/SmartLamp/helper.cpp",
        "/workspace/SmartLamp"
      ),
      "Sketch (SmartLamp)"
    );
  });
});
