import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import { ArduinoTaskProvider } from "../src/tasks/task-provider";

suite("Native VS Code Arduino TaskProvider Tests", () => {
  test("provideTasks exposes compile, upload, exportBinary, and uploadFilesystem tasks", () => {
    const provider = new ArduinoTaskProvider();
    const provided = provider.provideTasks();
    assert.strictEqual(provided.length, 4);

    const actions = provided.map(
      (t) => (t.definition as unknown as { action: string }).action
    );
    assert.deepStrictEqual(actions, [
      "compile",
      "upload",
      "exportBinary",
      "uploadFilesystem",
    ]);
    assert.strictEqual(provided[0].group, vscode.TaskGroup.Build);
  });

  test("resolveTask resolves custom tasks.json arduino definitions and ignores non-arduino types", () => {
    const provider = new ArduinoTaskProvider();
    const customTask = new vscode.Task(
      { type: "arduino", action: "upload" },
      vscode.TaskScope.Workspace,
      "My Upload",
      "Arduino Unified"
    );

    const resolved = provider.resolveTask(customTask);
    assert.ok(resolved);
    assert.ok(resolved.execution instanceof vscode.CustomExecution);

    const foreignTask = new vscode.Task(
      { type: "shell", command: "echo hi" },
      vscode.TaskScope.Workspace,
      "Shell",
      "Shell"
    );
    assert.strictEqual(provider.resolveTask(foreignTask), undefined);
  });
});
