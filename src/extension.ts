import * as path from "node:path";
import * as vscode from "vscode";
import {
  ensureStableBridgeSynced,
  formatGenericStdioSnippet,
  runConfigureAiAgentsWizard,
} from "./ai/agent-setup";
import { registerChatParticipant } from "./ai/chat-participant";
import { registerCodeActions } from "./ai/code-actions";
import { ArduinoMcpServer } from "./ai/mcp-server";
import { registerChatTools } from "./ai/tools";
import { openMemoryAnalyzerWebview } from "./analysis/elf-analyzer";
import { MemoryBuildTracker } from "./analysis/memory-tracker";
import { BoardConfigStore } from "./boards/config-store";
import { BoardDiscoveryService } from "./boards/discovery";
import { openBoardPinoutWebview } from "./boards/pinout-service";
import { BoardSelector } from "./boards/selector";
import { ArduinoDaemon } from "./cli/daemon";
import { ArduinoCliDownloader } from "./cli/downloader";
import { ArduinoGrpcClient } from "./cli/grpc-client";
import {
  checkVersionCompatibility,
  formatVersionDisplay,
  getSupportedVersionRange,
} from "./cli/version";
import { registerCompileCommands } from "./commands/compile";
import { registerUploadCommands } from "./commands/upload";
import { uploadFilesystemImage } from "./commands/upload-filesystem";
import { ArduinoCliConfig } from "./config/cli-config";
import { ArduinoSettings } from "./config/settings";
import { ArduinoDebugProvider } from "./debug/debug-provider";
import { cleanDownloadCache, executeDoctorCommand } from "./diagnostics/doctor";
import { EnvironmentSyncService } from "./environment/environment-sync";
import { ArduinoFormatter } from "./format/formatter";
import { LanguageBinariesManager } from "./language/binaries";
import { registerLanguageSupport } from "./language/language-client";
import { ArduinoLanguageServer } from "./language/server";
import { LibraryManager } from "./libraries/manager";
import { ArduinoSerialMonitor } from "./monitor/serial-monitor";
import { PlatformManager } from "./platforms/manager";
import { registerSketchCommands } from "./sketches/commands";
import {
  resolveActiveSketchDir,
  SketchService,
} from "./sketches/sketch-service";
import { ExtensionStateStore } from "./state/extension-state";
import { registerArduinoTaskProvider } from "./tasks/task-provider";
import { registerSerialTestRunner } from "./testing/serial-test-runner";
import { registerSidebarViews } from "./views/sidebar";
import { WebviewProvider } from "./webview/webview-provider";

/**
 * Arduino Unified extension activation.
 * Initializes all services, registers commands synchronously, and starts background daemon init.
 */
export async function activate(
  context: vscode.ExtensionContext
): Promise<void> {
  // ── Output Channel ────────────────────────────────────────
  const outputChannel = vscode.window.createOutputChannel("Arduino Unified");
  context.subscriptions.push(outputChannel);
  outputChannel.appendLine("Arduino Unified is activating...");

  // ── Settings ──────────────────────────────────────────────
  const settings = new ArduinoSettings();

  // ── Storage Path ──────────────────────────────────────────
  const storagePath = context.globalStorageUri.fsPath;

  // ── CLI Downloader & Config ────────────────────────────────
  const downloader = new ArduinoCliDownloader(outputChannel, storagePath);
  const cliConfig = new ArduinoCliConfig(outputChannel, settings, storagePath);

  // ── Daemon & gRPC Client ──────────────────────────────────
  const daemon = new ArduinoDaemon(outputChannel);
  const grpcClient = new ArduinoGrpcClient(outputChannel);

  context.subscriptions.push({
    dispose: () => {
      grpcClient.disconnect();
      daemon.stop();
    },
  });

  // ── Diagnostics ───────────────────────────────────────────
  const diagnosticCollection =
    vscode.languages.createDiagnosticCollection("arduino");
  context.subscriptions.push(diagnosticCollection);

  // ── Centralized Runtime State ─────────────────────────────
  const stateStore = new ExtensionStateStore();
  context.subscriptions.push(stateStore);
  stateStore.setCliState("initializing");

  const memoryTracker = new MemoryBuildTracker(
    stateStore,
    context.workspaceState
  );
  context.subscriptions.push(memoryTracker);

  // ── Board Discovery, Selector & Store ─────────────────────
  const discovery = new BoardDiscoveryService(outputChannel);
  context.subscriptions.push({ dispose: () => discovery.dispose() });

  const configStore = new BoardConfigStore(context.globalState);
  context.subscriptions.push(configStore);

  const boardSelector = new BoardSelector(
    outputChannel,
    discovery,
    context.workspaceState,
    grpcClient,
    configStore,
    stateStore
  );
  context.subscriptions.push(boardSelector);

  // ── Webview Provider & Core Services ──────────────────────
  const webviewProvider = new WebviewProvider(context);
  context.subscriptions.push(webviewProvider);
  const sketchService = new SketchService(outputChannel, grpcClient, settings);
  const libraryManager = new LibraryManager(
    outputChannel,
    grpcClient,
    discovery,
    webviewProvider,
    stateStore
  );
  context.subscriptions.push(libraryManager);
  const platformManager = new PlatformManager(
    outputChannel,
    grpcClient,
    discovery,
    webviewProvider,
    stateStore,
    settings,
    cliConfig
  );
  context.subscriptions.push(platformManager);
  const serialMonitor = new ArduinoSerialMonitor(
    outputChannel,
    grpcClient,
    boardSelector,
    settings,
    stateStore,
    discovery
  );
  const debugProvider = new ArduinoDebugProvider(
    outputChannel,
    grpcClient,
    boardSelector,
    configStore
  );

  context.subscriptions.push(serialMonitor);
  context.subscriptions.push(debugProvider);

  // ── CLI Version Status Bar ────────────────────────────────
  const versionStatusBar = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    99
  );
  versionStatusBar.command = "arduinoUnified.showOutput";
  context.subscriptions.push(versionStatusBar);

  // ── Synchronous Command Registrations ──────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand("arduinoUnified.showOutput", () => {
      outputChannel.show();
    }),
    vscode.commands.registerCommand(
      "arduinoUnified.installLibrary",
      async () => {
        await libraryManager.openWebview();
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.installPlatform",
      async () => {
        await platformManager.openWebview();
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.openSerialPlotter",
      async () => {
        await serialMonitor.openPlotterWebview(webviewProvider);
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.openSerialStudio",
      async () => {
        await serialMonitor.openStudioWebview(webviewProvider);
      }
    )
  );

  registerSketchCommands(context, sketchService);

  // Language Server, Support & Formatter
  registerLanguageSupport(context);
  const binariesManager = new LanguageBinariesManager(
    storagePath,
    settings,
    outputChannel
  );
  const environmentSync = new EnvironmentSyncService({
    binariesManager,
    boardSelector,
    cliConfig,
    client: grpcClient,
    configStore,
    libraryManager,
    outputChannel,
    platformManager,
    settings,
    stateStore,
    workspaceState: context.workspaceState,
  });
  context.subscriptions.push(environmentSync);

  // Activity Bar Sidebar & Examples Browser
  registerSidebarViews(context, {
    boardSelector,
    cliConfig,
    configStore,
    discovery,
    environmentSync,
    libraryManager,
    sketchService,
    stateStore,
  });

  // Native VS Code TaskProvider & Hardware-in-the-Loop Serial Test Runner
  registerArduinoTaskProvider(context);
  registerSerialTestRunner(context, serialMonitor, outputChannel);

  context.subscriptions.push(
    vscode.commands.registerCommand(
      "arduinoUnified.selectProfile",
      async () => {
        await environmentSync.selectProfile();
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.snapshotEnvironment",
      async () => {
        await environmentSync.snapshotCurrentEnvironment();
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.checkEnvironment",
      async () => {
        const sketchDir = await resolveActiveSketchDir({
          currentSketchDir: languageServer.getCurrentSketchDir(),
        });
        if (!sketchDir) {
          await vscode.window.showInformationMessage(
            "Open an Arduino sketch first to check its environment."
          );
          return;
        }
        await environmentSync.checkAndNotify(sketchDir, { force: true });
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.installMissingEnvironment",
      async () => {
        const sketchDir = await resolveActiveSketchDir({
          currentSketchDir: languageServer.getCurrentSketchDir(),
        });
        if (!sketchDir) {
          await vscode.window.showInformationMessage(
            "Open an Arduino sketch first to install missing dependencies."
          );
          return;
        }
        const audit = await environmentSync.auditSketch(sketchDir);
        if (audit.missingItems.length === 0) {
          await vscode.window.showInformationMessage(
            "All project environment items are already installed."
          );
          return;
        }
        await environmentSync.installMissingItems(audit, audit.missingItems);
      }
    ),
    vscode.commands.registerCommand("arduinoUnified.runDoctor", async () => {
      await executeDoctorCommand({
        binariesManager,
        cliConfig,
        client: grpcClient,
        outputChannel,
        settings,
        stateStore,
      });
    }),
    vscode.commands.registerCommand(
      "arduinoUnified.cleanDownloadCache",
      async () => {
        await cleanDownloadCache({
          client: grpcClient,
          outputChannel,
          stateStore,
        });
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.inspectMemoryUsage",
      async () => {
        await openMemoryAnalyzerWebview(
          webviewProvider,
          stateStore,
          memoryTracker
        );
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.uploadFilesystem",
      async () => {
        await uploadFilesystemImage({
          client: grpcClient,
          configStore,
          discovery,
          languageServer,
          outputChannel,
          selector: boardSelector,
          stateStore,
        });
      }
    )
  );
  const languageServer = new ArduinoLanguageServer({
    storagePath,
    settings,
    configStore,
    outputChannel,
    binariesManager,
    getDaemonInfo: () => ({
      port: daemon.getPort(),
      instanceId: grpcClient.getInstanceId(),
    }),
    // Scope C/C++ IntelliSense to sketchbook + board platform library
    // folders so ALS serves library headers without stealing C/C++ files
    // from unrelated projects in the same workspace.
    getLibraryDirs: async (fqbn: string) => {
      const dirs: string[] = [];
      const [packager, architecture] = fqbn.split(":");
      const sketchbookDir = cliConfig.getDefaultSketchbookDir();
      if (sketchbookDir) {
        dirs.push(path.join(sketchbookDir, "libraries"));
      }
      if (packager && architecture) {
        dirs.push(
          path.join(
            cliConfig.getDefaultDataDir(),
            "packages",
            packager,
            "hardware",
            architecture
          )
        );
      }
      return dirs;
    },
  });
  context.subscriptions.push(languageServer);

  // Restart IntelliSense when libraries or board platforms change
  context.subscriptions.push(
    libraryManager.onDidChangeLibraries(() => {
      languageServer.handleLibraryChange();
    }),
    platformManager.onDidChangePlatforms(() => {
      languageServer.handlePlatformChange();
    }),
    languageServer.onDidChangeRunning((running) => {
      stateStore.setLanguageServerRunning(running);
    })
  );

  // Track the active sketch folder so IntelliSense & environment sync follow the edited .ino
  let lastAuditedSketchDir: string | null = null;
  const triggerEnvironmentAudit = (sketchDir: string | null): void => {
    if (!sketchDir || stateStore.getState().cli.status !== "ready") {
      return;
    }
    if (lastAuditedSketchDir === sketchDir) {
      return;
    }
    lastAuditedSketchDir = sketchDir;
    environmentSync.checkAndNotify(sketchDir).catch((err) => {
      outputChannel.appendLine(
        `[Environment] Audit error: ${err instanceof Error ? err.message : String(err)}`
      );
    });
  };

  const updateIntelliSenseSketch = (): void => {
    resolveActiveSketchDir({
      currentSketchDir: languageServer.getCurrentSketchDir(),
    })
      .then((sketchDir) => {
        languageServer.handleSketchChange(sketchDir);
        triggerEnvironmentAudit(sketchDir);
      })
      .catch(() => {
        // Sketch resolution is best-effort; keep current state on failure.
      });
  };
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => {
      updateIntelliSenseSketch();
    })
  );

  // Watch sketch.yaml edits across workspace folders to re-audit immediately
  if (typeof vscode.workspace.createFileSystemWatcher === "function") {
    const sketchYamlWatcher =
      vscode.workspace.createFileSystemWatcher("**/sketch.yaml");
    const onSketchYamlChanged = (uri: vscode.Uri): void => {
      const sketchDir = path.dirname(uri.fsPath);
      lastAuditedSketchDir = null;
      if (stateStore.getState().cli.status === "ready") {
        environmentSync.checkAndNotify(sketchDir).catch(() => {});
      }
    };
    sketchYamlWatcher.onDidCreate(onSketchYamlChanged);
    sketchYamlWatcher.onDidChange(onSketchYamlChanged);
    sketchYamlWatcher.onDidDelete(onSketchYamlChanged);
    context.subscriptions.push(sketchYamlWatcher);
  }

  // Compile and upload commands both report `ino/didCompleteBuild` to ALS
  registerCompileCommands(
    context,
    grpcClient,
    boardSelector,
    configStore,
    settings,
    outputChannel,
    diagnosticCollection,
    languageServer,
    stateStore
  );
  registerUploadCommands(
    context,
    grpcClient,
    boardSelector,
    configStore,
    settings,
    discovery,
    outputChannel,
    diagnosticCollection,
    languageServer,
    stateStore
  );

  const formatter = new ArduinoFormatter(
    outputChannel,
    settings,
    storagePath,
    () => languageServer.isRunning(),
    languageServer.onDidChangeRunning
  );
  context.subscriptions.push(formatter);

  context.subscriptions.push(
    boardSelector.onDidChangeSelection((selection) => {
      languageServer.handleSelectionChange(selection);
    }),
    configStore.onDidChangeConfig(() => {
      languageServer.handleSelectionChange(boardSelector.getSelection());
    })
  );
  registerCodeActions(context, libraryManager, stateStore);

  // AI Features & Bundled MCP Server
  registerChatParticipant(
    context,
    grpcClient,
    boardSelector,
    libraryManager,
    serialMonitor,
    configStore,
    stateStore
  );
  registerChatTools(
    context,
    grpcClient,
    boardSelector,
    libraryManager,
    serialMonitor,
    configStore,
    environmentSync,
    discovery,
    stateStore,
    memoryTracker
  );

  const mcpServer = new ArduinoMcpServer({
    boardSelector,
    client: grpcClient,
    configStore,
    discovery,
    environmentSync,
    libraryManager,
    memoryTracker,
    outputChannel,
    serialMonitor,
    stateStore,
    workspaceFoldersProvider: () =>
      (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
  });
  context.subscriptions.push(mcpServer);

  const mcpEnabled = vscode.workspace
    .getConfiguration("arduinoUnified")
    .get<boolean>("mcp.enabled", true);
  if (mcpEnabled) {
    try {
      ensureStableBridgeSynced(context.extensionPath);
    } catch (bridgeErr) {
      outputChannel.appendLine(
        `[MCP] Warning: failed to sync stdio bridge script: ${bridgeErr instanceof Error ? bridgeErr.message : String(bridgeErr)}`
      );
    }
    mcpServer.registerWithVsCode(context);
    mcpServer.start().catch((err) => {
      outputChannel.appendLine(
        `[MCP] Failed to start local MCP server: ${err instanceof Error ? err.message : String(err)}`
      );
    });
  }

  context.subscriptions.push(
    vscode.commands.registerCommand(
      "arduinoUnified.showBoardPinout",
      async () => {
        await openBoardPinoutWebview(
          webviewProvider,
          grpcClient,
          boardSelector,
          configStore
        );
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.configureAiAgents",
      async () => {
        await runConfigureAiAgentsWizard(context, outputChannel);
      }
    ),
    vscode.commands.registerCommand(
      "arduinoUnified.copyMcpConfig",
      async () => {
        if (!mcpServer.getPort()) {
          await mcpServer.start();
        }
        const mode = await vscode.window.showQuickPick(
          [
            {
              label: "$(plug) Persistent stdio Bridge (Recommended)",
              description:
                "Survives VS Code reloads and extension updates (Claude Code, Cursor, Codex, Antigravity)",
              kindId: "stdio" as const,
            },
            {
              label: "$(globe) Current Session HTTP Endpoint",
              description: `Ephemeral localhost URL (${mcpServer.getEndpointUrl()}) with Bearer token`,
              kindId: "http" as const,
            },
          ],
          {
            placeHolder: "Select MCP config format to copy to clipboard",
          }
        );

        if (!mode) {
          return;
        }

        if (mode.kindId === "stdio") {
          const bridgePath = ensureStableBridgeSynced(context.extensionPath);
          const snippet = formatGenericStdioSnippet(bridgePath);
          await vscode.env.clipboard?.writeText(snippet);
          await vscode.window.showInformationMessage(
            `Copied persistent Arduino Unified stdio MCP config (${bridgePath}) to clipboard.`
          );
          return;
        }

        const snippet = JSON.stringify(
          {
            "arduino-unified": {
              url: mcpServer.getEndpointUrl(),
              headers: {
                Authorization: `Bearer ${mcpServer.getAuthToken()}`,
              },
            },
          },
          null,
          2
        );
        await vscode.env.clipboard?.writeText(snippet);
        await vscode.window.showInformationMessage(
          `Copied Arduino Unified HTTP MCP config (${mcpServer.getEndpointUrl()}) to clipboard.`
        );
      }
    )
  );

  // Settings Change Handler
  context.subscriptions.push(
    settings.onDidChange(async (e) => {
      try {
        if (
          e.affectsConfiguration(
            "arduinoUnified.boardManager.additionalUrls"
          ) ||
          e.affectsConfiguration("arduinoUnified.sketchbook.path")
        ) {
          outputChannel.appendLine("[Config] Settings changed, syncing...");
          await cliConfig.syncToCliDaemon(grpcClient);
          await grpcClient.initInstance();
        }

        if (
          e.affectsConfiguration("arduinoUnified.languageServer.path") ||
          e.affectsConfiguration("arduinoUnified.languageServer.version") ||
          e.affectsConfiguration("arduinoUnified.languageServer.log") ||
          e.affectsConfiguration("arduinoUnified.clangd.path") ||
          e.affectsConfiguration("arduinoUnified.clangd.version") ||
          e.affectsConfiguration("arduinoUnified.sketchbook.path")
        ) {
          outputChannel.appendLine(
            "[Config] IntelliSense settings changed, refreshing language server..."
          );
          languageServer.handleConfigChange();
        }

        if (e.affectsConfiguration("arduinoUnified.cli.path")) {
          const response = await vscode.window.showInformationMessage(
            "CLI path changed. Reload window to apply?",
            "Reload"
          );
          if (response === "Reload") {
            await vscode.commands.executeCommand(
              "workbench.action.reloadWindow"
            );
          }
        }
      } catch (err) {
        outputChannel.appendLine(`[Config Error] ${err}`);
      }
    })
  );

  // ── Background Daemon & CLI Initialization ────────────────
  vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Window,
      title: "Arduino Unified: Initializing...",
    },
    async (progress) => {
      try {
        const cliPath = await resolveCliPath(settings, downloader, progress);

        if (!cliPath) {
          outputChannel.appendLine(
            "[Init] Arduino CLI not configured. Extension will have limited functionality."
          );
          stateStore.setCliState("missing");
          versionStatusBar.text = "$(warning) Arduino CLI: Not installed";
          versionStatusBar.backgroundColor = new vscode.ThemeColor(
            "statusBarItem.warningBackground"
          );
          versionStatusBar.show();
          return;
        }

        progress.report({ message: "Starting Arduino CLI daemon..." });
        const configPath = await cliConfig.ensureConfigFile();
        const port = await daemon.start(cliPath, configPath);

        progress.report({ message: "Connecting to CLI..." });
        await grpcClient.connect(port);

        const versionString = await grpcClient.getVersion();
        const versionInfo = checkVersionCompatibility(versionString);

        if (versionInfo.compatible) {
          outputChannel.appendLine(`[Init] ${versionInfo.message}`);
          versionStatusBar.text = formatVersionDisplay(versionInfo);
          versionStatusBar.tooltip = `Arduino CLI version ${versionString}\nSupported: ${getSupportedVersionRange()}`;
          versionStatusBar.show();
        } else {
          outputChannel.appendLine(`[Init] WARNING: ${versionInfo.message}`);
          versionStatusBar.text = formatVersionDisplay(versionInfo);
          versionStatusBar.backgroundColor = new vscode.ThemeColor(
            "statusBarItem.warningBackground"
          );
          versionStatusBar.tooltip = `${versionInfo.message}\nSupported: ${getSupportedVersionRange()}`;
          versionStatusBar.show();

          await vscode.window
            .showWarningMessage(
              versionInfo.message,
              "Continue Anyway",
              "Download Compatible Version"
            )
            .then(async (action) => {
              if (action === "Download Compatible Version") {
                const newPath = await downloader.download(undefined, progress);
                await settings.update("cli.path", newPath);
                await vscode.commands.executeCommand(
                  "workbench.action.reloadWindow"
                );
              }
            });
        }

        progress.report({ message: "Initializing Arduino Core..." });
        await grpcClient.createInstance();
        await grpcClient.initInstance((progressData) => {
          const taskProgress = progressData as { name?: string };
          if (taskProgress.name) {
            progress.report({ message: taskProgress.name });
          }
        });

        await cliConfig.syncToCliDaemon(grpcClient);
        discovery.startWatching(grpcClient);
        stateStore.setCliState("ready");

        // Audit active sketch's sketch.yaml once CLI is ready so missing items prompt immediately
        resolveActiveSketchDir({
          currentSketchDir: languageServer.getCurrentSketchDir(),
        })
          .then((sketchDir) => {
            if (sketchDir) {
              lastAuditedSketchDir = sketchDir;
              return environmentSync.checkAndNotify(sketchDir);
            }
          })
          .catch((envErr) => {
            outputChannel.appendLine(
              `[Environment] Startup audit error: ${envErr instanceof Error ? envErr.message : String(envErr)}`
            );
          });

        daemon.on("exit", async (code: number) => {
          try {
            await languageServer.stop();
            stateStore.setCliState(
              "error",
              `Arduino CLI daemon exited unexpectedly (code ${code}).`
            );
            if (code !== 0) {
              const action = await vscode.window.showErrorMessage(
                `Arduino CLI daemon exited unexpectedly (code ${code}).`,
                "Restart",
                "Show Output"
              );
              if (action === "Restart") {
                stateStore.setCliState("restarting");
                const newPort = await daemon.restart(cliPath, configPath);
                await grpcClient.connect(newPort);
                await grpcClient.createInstance();
                await grpcClient.initInstance();
                await cliConfig.syncToCliDaemon(grpcClient);
                discovery.startWatching(grpcClient);
                stateStore.setCliState("ready");
                languageServer.handleDaemonRestart();
              } else if (action === "Show Output") {
                outputChannel.show();
              }
            }
          } catch (exitErr) {
            const msg =
              exitErr instanceof Error ? exitErr.message : String(exitErr);
            stateStore.setCliState("error", msg);
            outputChannel.appendLine(
              `[Daemon Exit Error] Restart attempt failed: ${exitErr}`
            );
          }
        });

        // ── Resolve Language Server & Clangd ──────────────────────
        // Run isolated from CLI initialization so missing binaries or download
        // errors never mark Arduino CLI as failed or block the CLI init toast.
        resolveAndStartLanguageServer(
          binariesManager,
          languageServer,
          boardSelector,
          settings,
          outputChannel
        ).catch((lsError) => {
          const message =
            lsError instanceof Error ? lsError.message : String(lsError);
          outputChannel.appendLine(
            `[Init] Language server setup failed: ${message}`
          );
          vscode.window.showWarningMessage(
            `Arduino IntelliSense setup failed: ${message}`
          );
        });

        outputChannel.appendLine("Arduino Unified activated successfully! 🚀");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        stateStore.setCliState("error", message);
        outputChannel.appendLine(`[Init] Activation error: ${message}`);
        versionStatusBar.text = "$(error) Arduino CLI: Error";
        versionStatusBar.backgroundColor = new vscode.ThemeColor(
          "statusBarItem.errorBackground"
        );
        versionStatusBar.show();

        vscode.window
          .showErrorMessage(
            `Arduino Unified failed to initialize: ${message}`,
            "Show Output",
            "Retry"
          )
          .then(async (action) => {
            if (action === "Show Output") {
              outputChannel.show();
            } else if (action === "Retry") {
              await vscode.commands.executeCommand(
                "workbench.action.reloadWindow"
              );
            }
          });
      }
    }
  );
}

/**
 * Extension deactivation — cleanup is handled by disposables.
 */
export function deactivate(): void {
  // Disposables handle cleanup
}

/**
 * Resolves the Arduino CLI binary path, downloading or prompting if missing.
 */
async function resolveCliPath(
  settings: ArduinoSettings,
  downloader: ArduinoCliDownloader,
  progress: vscode.Progress<{ message?: string; increment?: number }>
): Promise<string | null> {
  if (settings.cliPath) {
    return settings.cliPath;
  }

  if (await downloader.isCliInstalled()) {
    return downloader.getCliBinaryPath();
  }

  progress.report({ message: "Downloading Arduino CLI..." });
  const shouldInstall = await vscode.window.showInformationMessage(
    "Arduino CLI is not installed. Would you like to download it?",
    "Download",
    "Set Path Manually"
  );

  if (shouldInstall === "Download") {
    return downloader.download(settings.cliVersion, progress);
  }

  if (shouldInstall === "Set Path Manually") {
    const uri = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      openLabel: "Select arduino-cli binary",
    });
    if (uri?.[0]) {
      const selectedPath = uri[0].fsPath;
      await settings.update("cli.path", selectedPath);
      return selectedPath;
    }
  }

  return null;
}

/**
 * Resolves ALS and Clangd binaries, downloading or prompting if needed, and starts IntelliSense.
 */
async function resolveAndStartLanguageServer(
  binariesManager: LanguageBinariesManager,
  languageServer: ArduinoLanguageServer,
  boardSelector: BoardSelector,
  settings: ArduinoSettings,
  outputChannel: vscode.OutputChannel
): Promise<void> {
  let alsPath = await binariesManager.als.resolvePath();
  let clangdPath = await binariesManager.clangd.resolvePath();

  if (!(alsPath && clangdPath)) {
    const shouldDownload = await vscode.window.showInformationMessage(
      "Arduino Language Server and Clangd are required for real IntelliSense. Would you like to download them?",
      "Download",
      "Set Paths Manually"
    );

    if (shouldDownload === "Download") {
      const resolved = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Arduino Unified: Downloading IntelliSense tools...",
        },
        (downloadProgress) => binariesManager.ensureBinaries(downloadProgress)
      );
      alsPath = resolved.alsPath;
      clangdPath = resolved.clangdPath;
    } else if (shouldDownload === "Set Paths Manually") {
      if (!alsPath) {
        const uri = await vscode.window.showOpenDialog({
          canSelectFiles: true,
          canSelectFolders: false,
          openLabel: "Select arduino-language-server binary",
        });
        if (uri?.[0]) {
          alsPath = uri[0].fsPath;
          await settings.update("languageServer.path", alsPath);
        }
      }
      if (!clangdPath) {
        const uri = await vscode.window.showOpenDialog({
          canSelectFiles: true,
          canSelectFolders: false,
          openLabel: "Select clangd binary",
        });
        if (uri?.[0]) {
          clangdPath = uri[0].fsPath;
          await settings.update("clangd.path", clangdPath);
        }
      }
    }
  }

  if (alsPath && clangdPath) {
    languageServer.setBinaries(alsPath, clangdPath);
    // IntelliSense compiles the sketch folder, so it must know the sketch
    // before the first board-driven start.
    const sketchDir = await resolveActiveSketchDir({
      currentSketchDir: languageServer.getCurrentSketchDir(),
    });
    languageServer.handleSketchChange(sketchDir);
    languageServer.handleSelectionChange(boardSelector.getSelection());
  } else {
    outputChannel.appendLine(
      "[Init] Language server or clangd not configured. IntelliSense will be unavailable."
    );
  }
}
