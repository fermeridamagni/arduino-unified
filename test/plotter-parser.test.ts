import * as assert from "node:assert/strict";
import {
  parsePlotterLine,
  SerialLineBuffer,
} from "../src/monitor/plotter-parser";

suite("Serial Plotter Parser & Line Buffer Tests", () => {
  test("SerialLineBuffer assembles split USB chunks cleanly without mid-number spikes", () => {
    const buf = new SerialLineBuffer();
    assert.deepStrictEqual(buf.push("temp:24."), []);
    assert.deepStrictEqual(buf.push("5, hum:60.2\r\ntemp:25"), [
      "temp:24.5, hum:60.2",
    ]);
    assert.deepStrictEqual(buf.push(".1, hum:61.0\n"), ["temp:25.1, hum:61.0"]);
    assert.strictEqual(buf.flush(), null);
  });

  test("parsePlotterLine parses label:value, label=value, CSV, tab-delimited, and scientific floats", () => {
    assert.deepStrictEqual(parsePlotterLine("temp:24.5, humidity:60.1"), [
      { label: "temp", value: 24.5 },
      { label: "humidity", value: 60.1 },
    ]);
    assert.deepStrictEqual(parsePlotterLine("x = -1.5e-2 y = 42"), [
      { label: "x", value: -0.015 },
      { label: "y", value: 42 },
    ]);
    assert.deepStrictEqual(parsePlotterLine("10\t20.5\t-3"), [
      { value: 10 },
      { value: 20.5 },
      { value: -3 },
    ]);
    assert.deepStrictEqual(parsePlotterLine("Booting WiFi... OK"), []);
  });
});
