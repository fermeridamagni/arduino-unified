import * as assert from "node:assert/strict";
import {
  getHardwareMetadataForFqbn,
  parsePinsArduinoHeader,
} from "../src/boards/pinout-service";

suite("Interactive Board Pinout & Variant Inspector Tests", () => {
  test("parsePinsArduinoHeader extracts #define and static const pin mappings", () => {
    const sampleHeader = `
#define LED_BUILTIN 13
#define NUM_DIGITAL_PINS 20
static const uint8_t SDA = 21;
static const uint8_t SCL = 22;
static const uint8_t MOSI = 23;
static const uint8_t MISO = 19;
static const uint8_t SCK = 18;
static const uint8_t SS = 5;
#define A0 (14)
`;
    const pins = parsePinsArduinoHeader(sampleHeader);
    const byName = new Map(pins.map((p) => [p.name, p]));

    assert.strictEqual(byName.get("LED_BUILTIN")?.value, "13");
    assert.strictEqual(byName.get("LED_BUILTIN")?.role, "LED");
    assert.strictEqual(byName.get("SDA")?.value, "21");
    assert.strictEqual(byName.get("SDA")?.role, "I2C");
    assert.strictEqual(byName.get("MOSI")?.role, "SPI");
    assert.strictEqual(byName.get("A0")?.value, "14");
    assert.strictEqual(byName.get("A0")?.role, "Analog");
  });

  test("getHardwareMetadataForFqbn returns curated voltage and MCU gotchas", () => {
    const esp32 = getHardwareMetadataForFqbn("esp32:esp32:esp32");
    assert.ok(esp32.logicVoltage.includes("3.3V"));
    assert.ok(esp32.warnings.some((w) => w.pins.includes("ADC2")));
    assert.ok(esp32.warnings.some((w) => w.pins.includes("GPIO34")));

    const unoR4 = getHardwareMetadataForFqbn("arduino:renesas_uno:unor4wifi");
    assert.ok(unoR4.logicVoltage.includes("5V"));
    assert.ok(unoR4.warnings.some((w) => w.text.includes("8 mA")));
  });
});
