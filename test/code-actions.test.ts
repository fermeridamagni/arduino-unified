import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import {
  ArduinoCodeActionProvider,
  extractMissingHeader,
} from "../src/ai/code-actions";

suite("Smart Missing-Header Quick Fix Unit Tests", () => {
  test("extractMissingHeader parses clangd and gcc missing-header messages", () => {
    assert.strictEqual(extractMissingHeader("'DHT.h' file not found"), "DHT.h");
    assert.strictEqual(
      extractMissingHeader(
        "fatal error: Adafruit_NeoPixel.h: No such file or directory"
      ),
      "Adafruit_NeoPixel.h"
    );
    assert.strictEqual(
      extractMissingHeader("No such file: ArduinoJson.hpp"),
      "ArduinoJson.hpp"
    );
    assert.strictEqual(
      extractMissingHeader("'LED_BUILTIN' was not declared in this scope"),
      null
    );
  });

  test("provideCodeActions offers Search & Install Library instead of duplicating #include", () => {
    const provider = new ArduinoCodeActionProvider();
    const doc = {
      uri: vscode.Uri.file("/tmp/Blink/Blink.ino"),
      getText: () => "#include <DHT.h>\nvoid setup() {}\nvoid loop() {}\n",
      positionAt: () => new vscode.Position(0, 0),
    } as unknown as vscode.TextDocument;

    const diag = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 16),
      "fatal error: DHT.h: No such file or directory",
      vscode.DiagnosticSeverity.Error
    );
    (diag as unknown as { source: string }).source = "Arduino";

    const actions = provider.provideCodeActions(
      doc,
      new vscode.Range(0, 0, 0, 16),
      {
        diagnostics: [diag],
        only: undefined,
        triggerKind: 1,
      } as unknown as vscode.CodeActionContext
    );

    const installAction = actions.find((a) =>
      a.title.includes("Search & Install Library for <DHT.h>")
    );
    assert.ok(installAction, "Should offer library install quick fix");
    assert.strictEqual(installAction.edit, undefined);
    assert.strictEqual(
      (installAction.command as { command: string }).command,
      "arduinoUnified.installLibraryForHeader"
    );
    assert.deepStrictEqual(
      (installAction.command as { arguments: unknown[] }).arguments,
      ["DHT.h"]
    );

    const duplicateInclude = actions.find((a) =>
      a.title.includes("Add #include <DHT.h>")
    );
    assert.strictEqual(
      duplicateInclude,
      undefined,
      "Must NOT offer duplicate #include insertion for missing header"
    );
  });
});
