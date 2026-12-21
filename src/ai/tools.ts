import * as vscode from "vscode";
import type { MemoryBuildTracker } from "../analysis/memory-tracker";
import type { BoardConfigStore } from "../boards/config-store";
import type { BoardDiscoveryService } from "../boards/discovery";
import { resolveBoardPinout } from "../boards/pinout-service";
import type { BoardSelector } from "../boards/selector";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { EnvironmentSyncService } from "../environment/environment-sync";
import type { LibraryManager } from "../libraries/manager";
import type { ArduinoSerialMonitor } from "../monitor/serial-monitor";
import { resolveActiveSketchDir } from "../sketches/sketch-service";
import type { ExtensionStateStore } from "../state/extension-state";
import { collectWorkspaceDiagnostics } from "./mcp-server";

function textResult(text: string): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([
    new vscode.LanguageModelTextPart(text),
  ]);
}

/**
 * Registers Arduino-specific Language Model Tools for Copilot, `@arduino`,
 * and agentic hardware workflows.
 */
export function registerChatTools(
  context: vscode.ExtensionContext,
  client: ArduinoGrpcClient,
  selector: BoardSelector,
  libraryManager: LibraryManager,
  serialMonitor: ArduinoSerialMonitor,
  configStore?: BoardConfigStore,
  environmentSync?: EnvironmentSyncService,
  discovery?: BoardDiscoveryService,
  stateStore?: ExtensionStateStore,
  memoryTracker?: MemoryBuildTracker
): void {
  if (!vscode.lm?.registerTool) {
    return;
  }

  // Tool: arduino_compile
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_compile", {
      async invoke(): Promise<vscode.LanguageModelToolResult> {
        try {
          const result = (await vscode.commands.executeCommand(
            "arduinoUnified.compile"
          )) as {
            errors: Array<{ file: string; line: number; message: string }>;
            executableSectionsSize?: Array<{
              maxSize: number;
              name: string;
              size: number;
            }>;
            success: boolean;
          } | null;

          if (!result) {
            return textResult(
              "Compilation was not started. Make sure a sketch is open and a board is selected."
            );
          }

          let details = result.success
            ? "Compilation successful!"
            : `Compilation failed with ${result.errors.length} error(s).`;

          if (result.errors.length > 0) {
            details += "\n\nErrors:\n";
            for (const err of result.errors) {
              details += `- ${err.file}:${err.line}: ${err.message}\n`;
            }
          }

          if (result.executableSectionsSize) {
            details += "\n\nMemory usage:\n";
            for (const section of result.executableSectionsSize) {
              const percent =
                section.maxSize > 0
                  ? Math.round((section.size / section.maxSize) * 100)
                  : 0;
              details += `- ${section.name}: ${section.size}/${section.maxSize} bytes (${percent}%)\n`;
            }
          }
          return textResult(details);
        } catch (error) {
          return textResult(
            `Compilation error: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      },
    })
  );

  // Tool: arduino_upload
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_upload", {
      async invoke(): Promise<vscode.LanguageModelToolResult> {
        try {
          const result = (await vscode.commands.executeCommand(
            "arduinoUnified.upload"
          )) as {
            errors?: Array<{ file: string; line: number; message: string }>;
            success: boolean;
          } | null;

          if (!result) {
            return textResult(
              "Upload was not started. Make sure a sketch is open and a board/port are selected."
            );
          }

          let details = result.success
            ? "Upload successful!"
            : `Upload failed with ${result.errors?.length ?? 0} error(s).`;
          if (result.errors?.length) {
            details += "\n\nErrors:\n";
            for (const err of result.errors) {
              details += `- ${err.file}:${err.line}: ${err.message}\n`;
            }
          }
          return textResult(details);
        } catch (error) {
          return textResult(
            `Upload error: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      },
    })
  );

  // Tool: arduino_serial_write
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_serial_write", {
      async invoke(
        options: vscode.LanguageModelToolInvocationOptions<unknown>
      ): Promise<vscode.LanguageModelToolResult> {
        const input = options.input as { data?: string } | undefined;
        const data = input?.data ?? "";
        if (!data) {
          return textResult("Please provide data to write to the serial port.");
        }
        try {
          serialMonitor.write(data);
          return textResult(`Sent to serial: ${data}`);
        } catch (error) {
          return textResult(
            `Serial write error: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      },
    })
  );

  // Tool: arduino_select_board (programmatic when fqbn provided, QuickPick fallback otherwise)
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_select_board", {
      async invoke(
        options: vscode.LanguageModelToolInvocationOptions<unknown>
      ): Promise<vscode.LanguageModelToolResult> {
        const input = options.input as
          | { fqbn?: string; name?: string; port?: string }
          | undefined;
        try {
          if (input?.fqbn?.trim()) {
            const fqbn = input.fqbn.trim();
            const boardName = input.name?.trim() || fqbn;
            selector.selectBoard({ name: boardName, fqbn });
            if (input.port?.trim()) {
              const portAddress = input.port.trim();
              const detected = discovery
                ?.getDetectedPorts()
                .find((p) => p.address === portAddress);
              selector.selectPort(
                detected ?? {
                  address: portAddress,
                  protocol: "serial",
                  protocolLabel: "Serial Port",
                  hardwareId: "",
                  boards: [{ name: boardName, fqbn }],
                  properties: {},
                }
              );
            }
          } else {
            await selector.showBoardPicker();
          }
          const selection = selector.getSelection();
          if (!selection.board) {
            return textResult("No board selected.");
          }
          return textResult(
            `Selected board: ${selection.board.name} (${selection.fqbn})${selection.portAddress ? ` on ${selection.portAddress}` : ""}`
          );
        } catch (error) {
          return textResult(
            `Board selection error: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      },
    })
  );

  // Tool: arduino_list_ports
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_list_ports", {
      async invoke(): Promise<vscode.LanguageModelToolResult> {
        const ports = discovery?.getDetectedPorts() ?? [];
        if (ports.length === 0) {
          return textResult("No connected ports detected.");
        }
        return textResult(
          ports
            .map((p) => {
              const boards =
                p.boards.length > 0
                  ? p.boards.map((b) => `${b.name} (${b.fqbn})`).join(", ")
                  : "Unknown board";
              return `- ${p.address} [${p.protocolLabel || p.protocol}]: ${boards}`;
            })
            .join("\n")
        );
      },
    })
  );

  // Tool: arduino_board_info (enriched with parsed pins_arduino.h + MCU safety warnings)
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_board_info", {
      async invoke(): Promise<vscode.LanguageModelToolResult> {
        const selection = selector.getSelection();
        if (!selection.fqbn) {
          return textResult(
            "No board selected. Ask the user to select a board first."
          );
        }

        const fullFqbn = configStore
          ? configStore.getFqbnWithOptions(selection.fqbn)
          : selection.fqbn;

        try {
          const pinout = await resolveBoardPinout(
            client,
            fullFqbn,
            selection.board?.name
          );
          const lines = [
            `Board: ${pinout.boardName}`,
            `FQBN: ${pinout.fqbn}`,
            `Port: ${selection.portAddress || "Not connected"}`,
            `Logic Voltage: ${pinout.logicVoltage}`,
          ];

          if (pinout.pins.length > 0) {
            lines.push("", "Pin Definitions (from pins_arduino.h):");
            for (const pin of pinout.pins) {
              lines.push(`- ${pin.name} = ${pin.value} (${pin.role})`);
            }
          }

          if (pinout.warnings.length > 0) {
            lines.push("", "Hardware Pin Gotchas:");
            for (const warn of pinout.warnings) {
              lines.push(
                `- [${warn.severity.toUpperCase()}] ${warn.pins}: ${warn.text}`
              );
            }
          }

          return textResult(lines.join("\n"));
        } catch (error) {
          return textResult(
            `Failed to get board info: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      },
    })
  );

  // Tool: arduino_library_search
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_library_search", {
      async invoke(
        options: vscode.LanguageModelToolInvocationOptions<unknown>
      ): Promise<vscode.LanguageModelToolResult> {
        const input = options.input as { query?: string } | undefined;
        const query = input?.query ?? "";
        if (!query) {
          return textResult("Please provide a search query for the library.");
        }
        try {
          const results = await libraryManager.search(query);
          const topResults = results.slice(0, 10);
          if (topResults.length === 0) {
            return textResult(`No libraries found matching "${query}".`);
          }
          let resultText = `Found ${results.length} libraries matching "${query}":\n\n`;
          for (const lib of topResults) {
            resultText += `**${lib.name}** v${lib.version}${lib.installed ? " (installed)" : ""}\n`;
            resultText += `  ${lib.sentence}\n`;
            resultText += `  Author: ${lib.author} | Category: ${lib.category}\n\n`;
          }
          return textResult(resultText);
        } catch (error) {
          return textResult(
            `Library search failed: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      },
    })
  );

  // Tool: arduino_install_library
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_install_library", {
      async invoke(
        options: vscode.LanguageModelToolInvocationOptions<unknown>
      ): Promise<vscode.LanguageModelToolResult> {
        const input = options.input as
          | { name?: string; version?: string }
          | undefined;
        if (!input?.name) {
          return textResult("Please provide the library name to install.");
        }
        try {
          await libraryManager.install(input.name, input.version);
          return textResult(
            `Installed library "${input.name}"${input.version ? `@${input.version}` : ""}.`
          );
        } catch (error) {
          return textResult(
            `Failed to install library: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      },
    })
  );

  // Tool: arduino_set_board_config
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_set_board_config", {
      async invoke(
        options: vscode.LanguageModelToolInvocationOptions<unknown>
      ): Promise<vscode.LanguageModelToolResult> {
        const input = options.input as
          | { option?: string; value?: string }
          | undefined;
        const sel = selector.getSelection();
        if (!sel.fqbn) {
          return textResult("No board selected.");
        }
        if (!(input?.option && input?.value && configStore)) {
          return textResult("Provide both option and value.");
        }
        await configStore.setConfigOption(sel.fqbn, input.option, input.value);
        return textResult(
          `Set ${input.option}=${input.value}. Active FQBN is now ${configStore.getFqbnWithOptions(sel.fqbn)}.`
        );
      },
    })
  );

  // Tool: arduino_list_boards
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_list_boards", {
      async invoke(
        options: vscode.LanguageModelToolInvocationOptions<unknown>
      ): Promise<vscode.LanguageModelToolResult> {
        const input = options.input as { query?: string } | undefined;
        const boards = await selector.listAllInstalledBoards(input?.query);
        if (boards.length === 0) {
          return textResult("No matching installed boards found.");
        }
        return textResult(
          boards
            .slice(0, 30)
            .map((b) => `- ${b.name} (${b.fqbn})`)
            .join("\n")
        );
      },
    })
  );

  // Tool: arduino_serial_read
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_serial_read", {
      async invoke(): Promise<vscode.LanguageModelToolResult> {
        const output = serialMonitor.getRecentOutput();
        if (output.length === 0) {
          return textResult(
            "No serial output available. Make sure the Serial Monitor is connected."
          );
        }
        return textResult(
          `Recent serial output (last ${output.length} lines):\n\n${output.join("\n")}`
        );
      },
    })
  );

  // Tool: arduino_serial_capture
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_serial_capture", {
      async invoke(
        options: vscode.LanguageModelToolInvocationOptions<unknown>
      ): Promise<vscode.LanguageModelToolResult> {
        const input = options.input as
          | { maxLines?: number; timeoutMs?: number }
          | undefined;
        const lines = await serialMonitor.captureOutput({
          timeoutMs: input?.timeoutMs ?? 3000,
          maxLines: input?.maxLines ?? 100,
        });
        return textResult(
          lines.length > 0
            ? `Captured ${lines.length} line(s):\n\n${lines.join("\n")}`
            : "No serial lines received during capture window."
        );
      },
    })
  );

  // Tool: arduino_reset_board
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_reset_board", {
      async invoke(): Promise<vscode.LanguageModelToolResult> {
        const ok = await serialMonitor.resetBoard();
        return textResult(
          ok
            ? "Board reset pulsed via DTR/RTS."
            : "Serial Monitor is not connected."
        );
      },
    })
  );

  // Tool: arduino_get_diagnostics
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_get_diagnostics", {
      async invoke(): Promise<vscode.LanguageModelToolResult> {
        const diags = collectWorkspaceDiagnostics();
        if (diags.length === 0) {
          return textResult("No active diagnostics.");
        }
        return textResult(
          diags
            .slice(0, 50)
            .map((d) => `[${d.severity}] ${d.file}:${d.line}: ${d.message}`)
            .join("\n")
        );
      },
    })
  );

  // Tool: arduino_memory_usage
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_memory_usage", {
      async invoke(): Promise<vscode.LanguageModelToolResult> {
        const lastBuild = stateStore?.getLastBuild();
        if (!lastBuild) {
          return textResult(
            "No build recorded yet. Run arduino_compile first."
          );
        }
        const snapshots = memoryTracker?.getLatestSnapshots() ?? [];
        const sections =
          snapshots.length > 0
            ? snapshots
            : (lastBuild.executableSectionsSize ?? []).map((s) => ({
                name: s.name,
                size: s.size,
                maxSize: s.maxSize,
                percent:
                  s.maxSize > 0 ? Math.round((s.size / s.maxSize) * 100) : 0,
              }));
        const lines = [
          `Target: ${lastBuild.fqbn}`,
          `Success: ${lastBuild.success}`,
          ...sections.map(
            (s) => `- ${s.name}: ${s.size}/${s.maxSize} bytes (${s.percent}%)`
          ),
        ];
        return textResult(lines.join("\n"));
      },
    })
  );

  // Tool: arduino_sync_environment
  context.subscriptions.push(
    vscode.lm.registerTool("arduino_sync_environment", {
      async invoke(
        options: vscode.LanguageModelToolInvocationOptions<unknown>
      ): Promise<vscode.LanguageModelToolResult> {
        if (!environmentSync) {
          return textResult("Environment sync service is unavailable.");
        }
        const sketchDir = await resolveActiveSketchDir({});
        if (!sketchDir) {
          return textResult("No active Arduino sketch found.");
        }
        const audit = await environmentSync.auditSketch(sketchDir);
        const input = options.input as { autoInstall?: boolean } | undefined;
        if (input?.autoInstall && audit.missingItems.length > 0) {
          const res = await environmentSync.installMissingItems(
            audit,
            audit.missingItems
          );
          return textResult(
            `Installed ${res.applied.length} item(s), ${res.failed.length} failed.`
          );
        }
        return textResult(JSON.stringify(audit, null, 2));
      },
    })
  );
}
