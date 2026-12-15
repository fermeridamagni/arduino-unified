import * as assert from "node:assert/strict";
import {
  detectSupportedFsArchitecture,
  findFilesystemPartition,
  parseBuildPropertiesMap,
  parseEsp32PartitionCsv,
} from "../src/commands/upload-filesystem";

suite("LittleFS / SPIFFS Filesystem Uploader Unit Tests", () => {
  test("detectSupportedFsArchitecture recognizes ESP32, ESP8266, and RP2040", () => {
    assert.strictEqual(
      detectSupportedFsArchitecture("esp32:esp32:esp32s3"),
      "esp32"
    );
    assert.strictEqual(
      detectSupportedFsArchitecture("esp8266:esp8266:nodemcuv2"),
      "esp8266"
    );
    assert.strictEqual(
      detectSupportedFsArchitecture("rp2040:rp2040:rpipico"),
      "rp2040"
    );
    assert.strictEqual(detectSupportedFsArchitecture("arduino:avr:uno"), null);
  });

  test("parseEsp32PartitionCsv and findFilesystemPartition extract exact offset and size", () => {
    const csv = `
# Name,   Type, SubType, Offset,  Size, Flags
nvs,      data, nvs,     0x9000,  0x5000,
otadata,  data, ota,     0xe000,  0x2000,
app0,     app,  ota_0,   0x10000, 0x140000,
spiffs,   data, spiffs,  0x290000,0x160000,
`;
    const entries = parseEsp32PartitionCsv(csv);
    assert.strictEqual(entries.length, 4);

    const part = findFilesystemPartition(entries, "littlefs");
    assert.ok(part);
    assert.strictEqual(part.offset, 0x29_00_00);
    assert.strictEqual(part.size, 0x16_00_00);
  });

  test("parseBuildPropertiesMap parses key=value properties cleanly", () => {
    const map = parseBuildPropertiesMap([
      "build.partitions=huge_app",
      "build.mcu=esp32s3",
      "upload.speed=921600",
    ]);
    assert.strictEqual(map.get("build.partitions"), "huge_app");
    assert.strictEqual(map.get("build.mcu"), "esp32s3");
    assert.strictEqual(map.get("upload.speed"), "921600");
  });
});
