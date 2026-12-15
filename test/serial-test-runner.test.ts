import * as assert from "node:assert/strict";
import {
  discoverTestsInSource,
  isTestRunnerSummaryLine,
  parseSerialTestLine,
} from "../src/testing/serial-test-runner";

suite("Hardware-in-the-Loop Serial Test Runner Unit Tests", () => {
  test("discoverTestsInSource finds AUnit test/testing macros and Unity RUN_TEST calls", () => {
    const source = `
#include <AUnit.h>

test(led_blink_timing) {
  assertEqual(1, 1);
}

test(SensorSuite, reads_temperature) {
  assertTrue(true);
}

void loop() {
  RUN_TEST(test_i2c_bus_scan);
}
`;
    const found = discoverTestsInSource(source);
    assert.strictEqual(found.length, 3);
    assert.deepStrictEqual(found[0], {
      framework: "aunit",
      name: "led_blink_timing",
      line: 3,
    });
    assert.deepStrictEqual(found[1], {
      framework: "aunit",
      name: "SensorSuite_reads_temperature",
      line: 7,
    });
    assert.deepStrictEqual(found[2], {
      framework: "unity",
      name: "test_i2c_bus_scan",
      line: 12,
    });
  });

  test("parseSerialTestLine parses AUnit and Unity PASS/FAIL/SKIP serial lines", () => {
    assert.deepStrictEqual(
      parseSerialTestLine("Test led_blink_timing passed."),
      {
        name: "led_blink_timing",
        status: "passed",
        detail: "Test led_blink_timing passed.",
      }
    );

    const failed = parseSerialTestLine("Test i2c_probe failed.");
    assert.strictEqual(failed?.name, "i2c_probe");
    assert.strictEqual(failed?.status, "failed");

    const unityPass = parseSerialTestLine(
      "test_sensor.ino:42:test_i2c_bus_scan:PASS"
    );
    assert.strictEqual(unityPass?.name, "test_i2c_bus_scan");
    assert.strictEqual(unityPass?.status, "passed");

    const unityFail = parseSerialTestLine(
      "test_sensor.ino:55:test_adc_range:FAIL: Expected 512 Was 0"
    );
    assert.strictEqual(unityFail?.name, "test_adc_range");
    assert.strictEqual(unityFail?.status, "failed");
    assert.strictEqual(unityFail?.detail, "Expected 512 Was 0");

    assert.strictEqual(
      isTestRunnerSummaryLine(
        "TestRunner summary: 3 passed, 0 failed, 0 skipped, 0 timed out"
      ),
      true
    );
    assert.strictEqual(
      isTestRunnerSummaryLine("4 Tests 1 Failures 0 Ignored"),
      true
    );
    assert.strictEqual(isTestRunnerSummaryLine("Setup complete"), false);
  });
});
