import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  computeEnvironmentHash,
  formatNameAndVersion,
  parseNameAndVersion,
  parseSketchYaml,
  scanSketchIncludes,
  serializeSketchYaml,
} from "../src/environment/sketch-yaml";

suite("sketch.yaml Parser & Serializer Unit Tests", () => {
  test("parseNameAndVersion and formatNameAndVersion handle versioned and unversioned specs", () => {
    assert.deepStrictEqual(parseNameAndVersion("esp32:esp32 (3.0.7)"), {
      name: "esp32:esp32",
      version: "3.0.7",
    });
    assert.deepStrictEqual(parseNameAndVersion("DHT sensor library"), {
      name: "DHT sensor library",
    });
    assert.strictEqual(
      formatNameAndVersion("ArduinoJson", "7.1.0"),
      "ArduinoJson (7.1.0)"
    );
    assert.strictEqual(formatNameAndVersion("Wire"), "Wire");
  });

  test("parseSketchYaml and serializeSketchYaml round-trip official Arduino CLI profiles cleanly", () => {
    const sample = `
default_profile: production
default_fqbn: esp32:esp32:esp32s3:CDCOnBoot=cdc,PartitionScheme=huge_app
default_programmer: esptool
default_port_config:
  baudrate: "115200"

profiles:
  production:
    fqbn: esp32:esp32:esp32s3:CDCOnBoot=cdc,PartitionScheme=huge_app
    platforms:
      - platform: esp32:esp32 (3.0.7)
        platform_index_url: https://espressif.github.io/arduino-esp32/package_esp32_index.json
    libraries:
      - ArduinoJson (7.1.0)
      - dir: ./libs/local_driver
      - git: https://github.com/example/custom-lib.git
    port_config:
      baudrate: "115200"
`;

    const parsed = parseSketchYaml(sample);
    assert.strictEqual(parsed.defaultProfile, "production");
    assert.strictEqual(
      parsed.defaultFqbn,
      "esp32:esp32:esp32s3:CDCOnBoot=cdc,PartitionScheme=huge_app"
    );

    const prod = parsed.profiles.production;
    assert.ok(prod);
    assert.strictEqual(prod.platforms.length, 1);
    assert.strictEqual(prod.platforms[0].id, "esp32:esp32");
    assert.strictEqual(prod.platforms[0].version, "3.0.7");
    assert.strictEqual(
      prod.platforms[0].platformIndexUrl,
      "https://espressif.github.io/arduino-esp32/package_esp32_index.json"
    );
    assert.strictEqual(prod.libraries.length, 3);
    assert.deepStrictEqual(prod.libraries[0], {
      kind: "index",
      name: "ArduinoJson",
      version: "7.1.0",
    });
    assert.deepStrictEqual(prod.libraries[1], {
      kind: "dir",
      path: "./libs/local_driver",
    });
    assert.deepStrictEqual(prod.libraries[2], {
      kind: "git",
      url: "https://github.com/example/custom-lib.git",
      name: undefined,
    });

    const serialized = serializeSketchYaml(parsed);
    const reparsed = parseSketchYaml(serialized);
    assert.strictEqual(
      computeEnvironmentHash(parsed, "production"),
      computeEnvironmentHash(reparsed, "production")
    );
  });

  test("scanSketchIncludes extracts header names from .ino and .h files", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arduino-inc-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, "Demo.ino"),
        '#include <DHT.h>\n#include "Adafruit_NeoPixel.h"\nvoid setup() {}\n'
      );
      const includes = await scanSketchIncludes(tmpDir);
      assert.ok(includes.includes("DHT.h"));
      assert.ok(includes.includes("Adafruit_NeoPixel.h"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
