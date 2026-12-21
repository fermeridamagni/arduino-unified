import * as assert from "node:assert/strict";
import {
  BOARD_URL_PRESETS,
  compareVersionsDesc,
} from "../src/platforms/board-url-presets";

suite("Package Manager Power-Up Tests", () => {
  test("BOARD_URL_PRESETS includes key 3rd-party ecosystems with valid HTTPS index URLs", () => {
    const ids = BOARD_URL_PRESETS.map((p) => p.id);
    assert.ok(ids.includes("esp32"));
    assert.ok(ids.includes("esp8266"));
    assert.ok(ids.includes("rp2040"));
    assert.ok(ids.includes("stm32"));
    assert.ok(ids.includes("teensy"));

    for (const preset of BOARD_URL_PRESETS) {
      assert.ok(preset.url.startsWith("https://"));
      assert.ok(preset.url.endsWith(".json"));
    }
  });

  test("compareVersionsDesc sorts semantic versions newest-first", () => {
    const sorted = ["1.8.6", "2.0.17", "3.0.7", "1.10.2", "3.0.11"].sort(
      compareVersionsDesc
    );
    assert.deepStrictEqual(sorted, [
      "3.0.11",
      "3.0.7",
      "2.0.17",
      "1.10.2",
      "1.8.6",
    ]);
  });
});
