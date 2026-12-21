import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { ArduinoSerialMonitor } from "../monitor/serial-monitor";

export interface DiscoveredHardwareTest {
  framework: "aunit" | "unity";
  line: number;
  name: string;
}

export interface ParsedSerialTestResult {
  detail?: string;
  name: string;
  status: "passed" | "failed" | "skipped";
}

const AUNIT_TEST_PATTERN =
  /^\s*(?:test|testing)\s*\(\s*([A-Za-z_]\w*)(?:\s*,\s*([A-Za-z_]\w*))?\s*\)/;
const UNITY_RUN_TEST_PATTERN = /\bRUN_TEST\s*\(\s*([A-Za-z_]\w*)\s*\)/;

const AUNIT_RESULT_PATTERN =
  /^Test\s+([^\s]+)\s+(passed|failed|skipped|timed out)\.?/i;
const UNITY_RESULT_PATTERN =
  /^(.+?):(\d+):([^:]+):(PASS|FAIL|IGNORE)(?::\s*(.*))?$/;
const TEST_SUMMARY_PATTERN =
  /^(?:TestRunner summary:|(?:\d+)\s+Tests\s+\d+\s+Failures\s+\d+\s+Ignored)/i;

/**
 * Discovers AUnit (`test(name)`, `test(fixture, name)`, `testing(name)`) and
 * Unity (`RUN_TEST(fnName)`) embedded test declarations in source text.
 */
export function discoverTestsInSource(
  content: string
): DiscoveredHardwareTest[] {
  const found: DiscoveredHardwareTest[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const aunitMatch = AUNIT_TEST_PATTERN.exec(line);
    if (aunitMatch) {
      const name = aunitMatch[2]
        ? `${aunitMatch[1]}_${aunitMatch[2]}`
        : aunitMatch[1];
      found.push({ framework: "aunit", name, line: i });
      continue;
    }

    const unityMatch = UNITY_RUN_TEST_PATTERN.exec(line);
    if (unityMatch?.[1]) {
      found.push({ framework: "unity", name: unityMatch[1], line: i });
    }
  }

  return found;
}

/**
 * Parses a single serial output line emitted by AUnit or Unity into a structured test result.
 */
export function parseSerialTestLine(
  line: string
): ParsedSerialTestResult | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }

  const aunit = AUNIT_RESULT_PATTERN.exec(trimmed);
  if (aunit) {
    const rawStatus = aunit[2].toLowerCase();
    const status =
      rawStatus === "passed"
        ? "passed"
        : rawStatus === "skipped"
          ? "skipped"
          : "failed";
    return { name: aunit[1], status, detail: trimmed };
  }

  const unity = UNITY_RESULT_PATTERN.exec(trimmed);
  if (unity) {
    const rawStatus = unity[4].toUpperCase();
    const status =
      rawStatus === "PASS"
        ? "passed"
        : rawStatus === "IGNORE"
          ? "skipped"
          : "failed";
    return {
      name: unity[3].trim(),
      status,
      detail: unity[5]?.trim() || trimmed,
    };
  }

  return null;
}

/**
 * Returns true if a serial line indicates the embedded test runner finished its suite.
 */
export function isTestRunnerSummaryLine(line: string): boolean {
  return TEST_SUMMARY_PATTERN.test(line.trim());
}

function collectLeafTestItems(
  controller: vscode.TestController,
  include?: readonly vscode.TestItem[]
): vscode.TestItem[] {
  const leafItems: vscode.TestItem[] = [];
  const collect = (item: vscode.TestItem): void => {
    if (item.children.size > 0) {
      for (const [, child] of item.children) {
        collect(child);
      }
    } else {
      leafItems.push(item);
    }
  };

  if (include?.length) {
    for (const item of include) {
      collect(item);
    }
  } else {
    for (const [, item] of controller.items) {
      collect(item);
    }
  }
  return leafItems;
}

function applyParsedTestResults(
  run: vscode.TestRun,
  targetItems: readonly vscode.TestItem[],
  lines: readonly string[]
): void {
  const parsedResults = new Map<string, ParsedSerialTestResult>();
  for (const line of lines) {
    run.appendOutput(`${line}\r\n`);
    const parsed = parseSerialTestLine(line);
    if (parsed) {
      parsedResults.set(parsed.name, parsed);
    }
  }

  for (const item of targetItems) {
    const match = parsedResults.get(item.label);
    if (!match || match.status === "skipped") {
      run.skipped(item);
    } else if (match.status === "passed") {
      run.passed(item);
    } else {
      run.failed(
        item,
        new vscode.TestMessage(match.detail ?? `${item.label} failed`)
      );
    }
  }
}

/**
 * Registers the native VS Code Test Explorer controller for Hardware-in-the-Loop
 * AUnit / Unity serial test execution.
 */
export function registerSerialTestRunner(
  context: vscode.ExtensionContext,
  serialMonitor: ArduinoSerialMonitor,
  outputChannel: vscode.OutputChannel
): void {
  if (typeof vscode.tests?.createTestController !== "function") {
    return;
  }

  const controller = vscode.tests.createTestController(
    "arduinoUnifiedHardwareTests",
    "Arduino Hardware Tests (AUnit / Unity)"
  );
  context.subscriptions.push(controller);

  const discoverWorkspaceTests = async (): Promise<void> => {
    const files = await vscode.workspace.findFiles(
      "**/*.{ino,cpp,h}",
      "**/node_modules/**",
      100
    );
    controller.items.replace([]);

    for (const uri of files) {
      let content = "";
      try {
        content = await fs.promises.readFile(uri.fsPath, "utf8");
      } catch {
        continue;
      }
      const discovered = discoverTestsInSource(content);
      if (discovered.length === 0) {
        continue;
      }

      const fileItem = controller.createTestItem(
        uri.toString(),
        path.basename(uri.fsPath),
        uri
      );
      for (const testCase of discovered) {
        const item = controller.createTestItem(
          `${uri.toString()}::${testCase.name}`,
          testCase.name,
          uri
        );
        item.range = new vscode.Range(testCase.line, 0, testCase.line, 80);
        fileItem.children.add(item);
      }
      controller.items.add(fileItem);
    }
  };

  controller.refreshHandler = async () => {
    await discoverWorkspaceTests();
  };

  controller.createRunProfile(
    "Run on Connected Arduino",
    vscode.TestRunProfileKind.Run,
    async (request, token) => {
      const run = controller.createTestRun(request);
      const targetItems = collectLeafTestItems(controller, request.include);
      for (const item of targetItems) {
        run.started(item);
      }

      const failAll = (msg: string): void => {
        for (const item of targetItems) {
          run.errored(item, new vscode.TestMessage(msg));
        }
      };

      try {
        const uploadResult = (await vscode.commands.executeCommand(
          "arduinoUnified.upload"
        )) as { success?: boolean } | null;

        if (!uploadResult?.success || token.isCancellationRequested) {
          failAll(
            "Upload failed or cancelled — cannot execute hardware tests."
          );
          return;
        }

        const connected = await serialMonitor.connectStream();
        if (!connected) {
          failAll("Failed to connect Serial Monitor to capture test results.");
          return;
        }

        const timeoutMs = vscode.workspace
          .getConfiguration("arduinoUnified")
          .get<number>("testing.timeoutMs", 30_000);

        outputChannel.appendLine(
          `[TestRunner] Capturing AUnit/Unity serial output (timeout: ${timeoutMs}ms)...`
        );
        const lines = await serialMonitor.captureOutput({
          timeoutMs,
          maxLines: 2000,
          stopPredicate: isTestRunnerSummaryLine,
        });

        applyParsedTestResults(run, targetItems, lines);
      } finally {
        run.end();
      }
    },
    true
  );

  discoverWorkspaceTests().catch(() => {});
}
