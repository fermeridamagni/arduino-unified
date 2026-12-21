import * as assert from "node:assert/strict";
import {
  extractCrashAddresses,
  parseAddr2LineOutput,
  resolveAddr2LinePath,
} from "../src/monitor/crash-decoder";

suite("Serial Crash Backtrace Decoder Unit Tests", () => {
  test("extractCrashAddresses parses ESP32 Backtrace, ESP8266 epc, and ARM HardFault lines", () => {
    assert.deepStrictEqual(
      extractCrashAddresses(
        "Backtrace: 0x400d1234:0x3ffb1234 0x400d5678:0x3ffb5678"
      ),
      ["0x400d1234", "0x400d5678"]
    );
    assert.deepStrictEqual(
      extractCrashAddresses(
        "epc1=0x40201020 epc2=0x00000000 excvaddr=0x4020abcd"
      ),
      ["0x40201020", "0x00000000", "0x4020abcd"]
    );
    assert.deepStrictEqual(
      extractCrashAddresses("HardFault PC: 0x08001234 LR=0x08005678"),
      ["0x08001234", "0x08005678"]
    );
    assert.deepStrictEqual(extractCrashAddresses("Sensor reading: 23.4"), []);
  });

  test("resolveAddr2LinePath derives addr2line from Arduino build_properties", () => {
    const resolved = resolveAddr2LinePath([
      "compiler.path=/opt/tools/xtensa-esp32-elf/bin/",
      "compiler.c.elf.cmd=xtensa-esp32-elf-gcc",
    ]);
    assert.ok(resolved?.includes("xtensa-esp32-elf-addr2line"));
  });

  test("parseAddr2LineOutput extracts function, file, and line numbers", () => {
    const stdout = [
      "0x400d1234: loop() at /projects/IoT/IoT.ino:42",
      "0x400d5678: app_main at /esp-idf/main.cpp:128 (discriminator 2)",
    ].join("\n");

    const frames = parseAddr2LineOutput(stdout);
    assert.strictEqual(frames.length, 2);
    assert.deepStrictEqual(frames[0], {
      address: "0x400d1234",
      fn: "loop()",
      file: "/projects/IoT/IoT.ino",
      line: 42,
    });
    assert.strictEqual(frames[1].line, 128);
  });
});
