import * as vscode from "vscode";

export type ArduinoTaskAction =
  | "compile"
  | "upload"
  | "exportBinary"
  | "uploadFilesystem";

export interface ArduinoTaskDefinition extends vscode.TaskDefinition {
  action: ArduinoTaskAction;
  fqbn?: string;
  optimizeForDebug?: boolean;
  sketchPath?: string;
  type: "arduino";
}

const ACTION_CONFIG: Record<
  ArduinoTaskAction,
  { command: string; group?: vscode.TaskGroup; label: string }
> = {
  compile: {
    label: "Compile Sketch",
    command: "arduinoUnified.compile",
    group: vscode.TaskGroup.Build,
  },
  upload: {
    label: "Upload Sketch",
    command: "arduinoUnified.upload",
    group: vscode.TaskGroup.Build,
  },
  exportBinary: {
    label: "Export Compiled Binary",
    command: "arduinoUnified.exportBinary",
    group: vscode.TaskGroup.Build,
  },
  uploadFilesystem: {
    label: "Upload Filesystem Image (LittleFS / SPIFFS)",
    command: "arduinoUnified.uploadFilesystem",
    group: vscode.TaskGroup.Build,
  },
};

/**
 * Pseudoterminal execution backing native VS Code `type: "arduino"` tasks.
 * Reuses the live Arduino CLI gRPC daemon and returns exit code 0/1 so
 * `Ctrl+Shift+B` and `preLaunchTask` for hardware debugging work seamlessly.
 */
class ArduinoTaskTerminal implements vscode.Pseudoterminal {
  private readonly writeEmitter = new vscode.EventEmitter<string>();
  private readonly closeEmitter = new vscode.EventEmitter<number>();
  readonly onDidWrite = this.writeEmitter.event;
  readonly onDidClose = this.closeEmitter.event;
  private readonly definition: ArduinoTaskDefinition;

  constructor(definition: ArduinoTaskDefinition) {
    this.definition = definition;
  }

  open(): void {
    this.run().catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      this.writeEmitter.fire(`\x1b[1;31mTask failed: ${msg}\x1b[0m\r\n`);
      this.closeEmitter.fire(1);
    });
  }

  close(): void {
    this.writeEmitter.dispose();
    this.closeEmitter.dispose();
  }

  private async run(): Promise<void> {
    const config = ACTION_CONFIG[this.definition.action];
    if (!config) {
      this.writeEmitter.fire(
        `\x1b[1;31mUnknown Arduino task action: ${this.definition.action}\x1b[0m\r\n`
      );
      this.closeEmitter.fire(1);
      return;
    }

    this.writeEmitter.fire(
      `\x1b[1;36m▶ Arduino Unified Task: ${config.label}\x1b[0m\r\n`
    );

    const result = await vscode.commands.executeCommand(config.command);
    const succeeded =
      result === true ||
      (typeof result === "object" &&
        result !== null &&
        (result as { success?: boolean }).success === true);

    if (succeeded) {
      this.writeEmitter.fire(
        "\x1b[1;32m✓ Task completed successfully.\x1b[0m\r\n"
      );
      this.closeEmitter.fire(0);
    } else {
      this.writeEmitter.fire(
        "\x1b[1;31m✗ Task failed (check Arduino Unified output / Problems panel).\x1b[0m\r\n"
      );
      this.closeEmitter.fire(1);
    }
  }
}

/**
 * Native VS Code `TaskProvider` for `type: "arduino"` tasks.
 */
export class ArduinoTaskProvider implements vscode.TaskProvider {
  static readonly taskType = "arduino";

  provideTasks(): vscode.Task[] {
    const actions: ArduinoTaskAction[] = [
      "compile",
      "upload",
      "exportBinary",
      "uploadFilesystem",
    ];
    return actions.map((action) => this.buildTask({ type: "arduino", action }));
  }

  resolveTask(task: vscode.Task): vscode.Task | undefined {
    const def = task.definition as Partial<ArduinoTaskDefinition>;
    if (def.type !== ArduinoTaskProvider.taskType || !def.action) {
      return undefined;
    }
    return this.buildTask(def as ArduinoTaskDefinition, task.scope);
  }

  private buildTask(
    definition: ArduinoTaskDefinition,
    scope: vscode.WorkspaceFolder | vscode.TaskScope = vscode.TaskScope
      .Workspace
  ): vscode.Task {
    const config = ACTION_CONFIG[definition.action] ?? ACTION_CONFIG.compile;
    const execution = new vscode.CustomExecution(
      async () => new ArduinoTaskTerminal(definition)
    );
    const task = new vscode.Task(
      definition,
      scope,
      config.label,
      "Arduino Unified",
      execution
    );
    if (config.group) {
      task.group = config.group;
    }
    return task;
  }
}

/**
 * Registers the Arduino Unified `TaskProvider` with VS Code.
 */
export function registerArduinoTaskProvider(
  context: vscode.ExtensionContext
): void {
  if (typeof vscode.tasks?.registerTaskProvider !== "function") {
    return;
  }
  context.subscriptions.push(
    vscode.tasks.registerTaskProvider(
      ArduinoTaskProvider.taskType,
      new ArduinoTaskProvider()
    )
  );
}
