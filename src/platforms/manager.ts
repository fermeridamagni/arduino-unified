import * as vscode from "vscode";
import type { BoardDiscoveryService } from "../boards/discovery";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { ArduinoCliConfig } from "../config/cli-config";
import type { ArduinoSettings } from "../config/settings";
import {
  type ExtensionStateStore,
  formatFriendlyError,
} from "../state/extension-state";
import type {
  PlatformItemDTO,
  PlatformWebviewRequest,
  PlatformWebviewResponse,
  WebviewOperation,
} from "../webview/protocol";
import type { WebviewProvider } from "../webview/webview-provider";
import { BOARD_URL_PRESETS, compareVersionsDesc } from "./board-url-presets";

/**
 * Platform (board package) info.
 */
export interface PlatformInfo {
  availableVersions?: string[];
  boards: Array<{ name: string; fqbn: string }>;
  id: string;
  installed: boolean;
  installedVersion: string;
  latestVersion: string;
  maintainer: string;
  name: string;
  type: string[];
  website: string;
}

const PLATFORM_PANEL_ID = "arduinoUnified.platformManager";

/**
 * PlatformManager provides platform (board package) search, install,
 * and uninstall via the Arduino CLI gRPC service.
 */
export class PlatformManager implements vscode.Disposable {
  private readonly outputChannel: vscode.OutputChannel;
  private readonly client: ArduinoGrpcClient;
  private readonly discovery: BoardDiscoveryService;
  private readonly webviewProvider: WebviewProvider;
  private readonly stateStore?: ExtensionStateStore;
  private readonly settings?: ArduinoSettings;
  private readonly cliConfig?: ArduinoCliConfig;

  private readonly _onDidChangePlatforms = new vscode.EventEmitter<void>();
  /** Fired after a board platform install/uninstall so IntelliSense can retry/refresh. */
  readonly onDidChangePlatforms: vscode.Event<void> =
    this._onDidChangePlatforms.event;

  constructor(
    outputChannel: vscode.OutputChannel,
    client: ArduinoGrpcClient,
    discovery: BoardDiscoveryService,
    webviewProvider: WebviewProvider,
    stateStore?: ExtensionStateStore,
    settings?: ArduinoSettings,
    cliConfig?: ArduinoCliConfig
  ) {
    this.outputChannel = outputChannel;
    this.client = client;
    this.discovery = discovery;
    this.webviewProvider = webviewProvider;
    this.stateStore = stateStore;
    this.settings = settings;
    this.cliConfig = cliConfig;
  }

  /**
   * Disposes the platform change event emitter.
   */
  dispose(): void {
    this._onDidChangePlatforms.dispose();
  }

  async openWebview() {
    const panel = await this.webviewProvider.openWebview(
      PLATFORM_PANEL_ID,
      "Arduino: Board Manager",
      "platforms"
    );

    const post = (response: PlatformWebviewResponse): void => {
      panel.webview.postMessage(response);
    };

    this.webviewProvider.setMessageHandler<PlatformWebviewRequest>(
      PLATFORM_PANEL_ID,
      panel,
      async (message) => {
        let operation: WebviewOperation = "search";
        let targetId: string | undefined;
        let requestId: number | undefined;

        try {
          if (this.stateStore) {
            await this.stateStore.waitUntilCliReady();
          }

          switch (message.type) {
            case "PLATFORM_SEARCH": {
              operation = "search";
              requestId = message.requestId;
              const results = await this.search(message.query || undefined);
              post({
                type: "PLATFORM_SEARCH_RESULTS",
                data: results.map((p) => this.toWebviewFormat(p)),
                requestId,
              });
              break;
            }
            case "PLATFORM_INSTALL": {
              operation = "install";
              targetId = message.id;
              const requestedVersion = message.version || undefined;
              const runInstall = async () => {
                await this.install(
                  message.id,
                  requestedVersion,
                  (msg, percent) => {
                    post({
                      type: "PLATFORM_PROGRESS",
                      id: message.id,
                      message: msg,
                      percent,
                    });
                  }
                );
              };
              if (this.stateStore) {
                await this.stateStore.runExclusiveOperation(
                  "installing-platform",
                  message.id,
                  runInstall
                );
              } else {
                await runInstall();
              }
              post({
                type: "PLATFORM_INSTALL_COMPLETE",
                id: message.id,
                installedVersion: requestedVersion,
              });
              break;
            }
            case "PLATFORM_UNINSTALL": {
              operation = "uninstall";
              targetId = message.id;
              const runUninstall = async () => {
                await this.uninstall(message.id, (msg) => {
                  post({
                    type: "PLATFORM_PROGRESS",
                    id: message.id,
                    message: msg,
                  });
                });
              };
              if (this.stateStore) {
                await this.stateStore.runExclusiveOperation(
                  "uninstalling-platform",
                  message.id,
                  runUninstall
                );
              } else {
                await runUninstall();
              }
              post({
                type: "PLATFORM_UNINSTALL_COMPLETE",
                id: message.id,
              });
              break;
            }
            case "PLATFORM_UPDATE_INDEX": {
              operation = "update-index";
              const runUpdate = async () => {
                await this.client.updateIndex();
                await this.client.initInstance();
              };
              if (this.stateStore) {
                await this.stateStore.runExclusiveOperation(
                  "updating-index",
                  "platforms",
                  runUpdate
                );
              } else {
                await runUpdate();
              }
              post({ type: "PLATFORM_INDEX_UPDATED" });
              break;
            }
            case "PLATFORM_GET_URLS": {
              post({
                type: "PLATFORM_URLS_UPDATED",
                urls: this.settings?.additionalUrls ?? [],
                presets: [...BOARD_URL_PRESETS],
              });
              break;
            }
            case "PLATFORM_SET_URLS": {
              operation = "update-index";
              const normalized = [
                ...new Set(message.urls.map((u) => u.trim()).filter(Boolean)),
              ];
              if (this.settings) {
                await this.settings.update(
                  "boardManager.additionalUrls",
                  normalized
                );
              }
              if (this.cliConfig) {
                await this.cliConfig.syncToCliDaemon(this.client);
              }
              const runRefresh = async () => {
                await this.client.updateIndex();
                await this.client.initInstance();
              };
              if (this.stateStore) {
                await this.stateStore.runExclusiveOperation(
                  "updating-index",
                  "platforms",
                  runRefresh
                );
              } else {
                await runRefresh();
              }
              post({
                type: "PLATFORM_URLS_UPDATED",
                urls: normalized,
                presets: [...BOARD_URL_PRESETS],
              });
              post({ type: "PLATFORM_INDEX_UPDATED" });
              break;
            }
            default:
              break;
          }
        } catch (e) {
          const friendly = formatFriendlyError(e);
          this.outputChannel.appendLine(
            `[Webview] Error handling ${message.type}: ${friendly.message}`
          );
          post({
            type: "ERROR",
            operation,
            targetId,
            requestId,
            message: friendly.message,
            retryable: friendly.retryable,
          });
        }
      }
    );

    return panel;
  }

  /**
   * Formats PlatformInfo for the Board Manager webview, populating a readable
   * board summary in `description`.
   */
  private toWebviewFormat(platform: PlatformInfo): PlatformItemDTO {
    const boardNames = platform.boards
      .map((b) => b.name)
      .filter((n) => n.trim().length > 0);
    const preview = boardNames.slice(0, 5).join(", ");
    const overflow =
      boardNames.length > 5 ? ` (+${boardNames.length - 5} more)` : "";
    const description =
      boardNames.length > 0
        ? `Boards: ${preview}${overflow}`
        : `Board platform package (${platform.id})`;

    return {
      availableVersions: platform.availableVersions,
      id: platform.id,
      name: platform.name,
      maintainer: platform.maintainer,
      description,
      installed: platform.installed,
      installedVersion: platform.installedVersion || undefined,
      latestVersion: platform.latestVersion,
      boards: platform.boards,
    };
  }

  /**
   * Searches for platforms in the index.
   */
  async search(query?: string): Promise<PlatformInfo[]> {
    const result = await this.client.platformSearch(query);
    const searchOutput = (result.searchOutput ?? []) as Record<
      string,
      unknown
    >[];
    return searchOutput.map((p) => this.parsePlatformInfo(p));
  }

  /**
   * Lists installed platforms.
   */
  async listInstalled(): Promise<PlatformInfo[]> {
    const all = await this.search("");
    return all.filter((p) => p.installed);
  }

  /**
   * Installs a platform.
   * Pauses board discovery during installation.
   */
  async install(
    platformId: string,
    version?: string,
    onProgress?: (message: string, percent?: number) => void
  ): Promise<void> {
    const [packageName, architecture] = platformId.split(":");

    this.discovery.pause();
    this.outputChannel.appendLine(
      `[Platform] Installing ${platformId}${version ? `@${version}` : ""}...`
    );

    try {
      await this.client.platformInstall(
        packageName,
        architecture,
        version,
        (data) => {
          const progress = data as {
            progress?: {
              completed?: boolean;
              downloaded?: number | string;
              file?: string;
              totalSize?: number | string;
            };
            taskProgress?: {
              message?: string;
              name?: string;
              percent?: number;
            };
          };
          if (progress.taskProgress) {
            const label =
              progress.taskProgress.message ||
              progress.taskProgress.name ||
              "Installing...";
            onProgress?.(label, progress.taskProgress.percent);
          } else if (progress.progress) {
            const downloaded = Number(progress.progress.downloaded ?? 0);
            const total = Number(progress.progress.totalSize ?? 0);
            const percent =
              total > 0
                ? Math.min(100, Math.round((downloaded / total) * 100))
                : undefined;
            const file = progress.progress.file
              ? `Downloading ${progress.progress.file}...`
              : "Downloading platform files...";
            onProgress?.(file, percent);
          }
        }
      );

      this.outputChannel.appendLine(
        `[Platform] Installed ${platformId} successfully`
      );
      this._onDidChangePlatforms.fire();
    } finally {
      this.discovery.resume(this.client);
    }
  }

  /**
   * Uninstalls a platform.
   */
  async uninstall(
    platformId: string,
    onProgress?: (message: string) => void
  ): Promise<void> {
    const [packageName, architecture] = platformId.split(":");

    this.discovery.pause();
    this.outputChannel.appendLine(`[Platform] Uninstalling ${platformId}...`);

    try {
      await this.client.platformUninstall(packageName, architecture, (data) => {
        const progress = data as { taskProgress?: { name: string } };
        if (progress.taskProgress) {
          onProgress?.(progress.taskProgress.name);
        }
      });

      this.outputChannel.appendLine(
        `[Platform] Uninstalled ${platformId} successfully`
      );
      this._onDidChangePlatforms.fire();
    } finally {
      this.discovery.resume(this.client);
    }
  }

  /**
   * Gets details for a specific board.
   */
  async getBoardDetails(fqbn: string): Promise<Record<string, unknown> | null> {
    try {
      return await this.client.boardDetails(fqbn);
    } catch {
      return null;
    }
  }

  /**
   * Parses a raw platform object into typed PlatformInfo.
   */
  private parsePlatformInfo(raw: Record<string, unknown>): PlatformInfo {
    const metadata = (raw.metadata ?? raw) as Record<string, unknown>;
    const releases = raw.releases as
      | Record<string, Record<string, unknown>>
      | undefined;
    const installedVersion = (raw.installedVersion ?? "") as string;

    // Get latest release info
    let latestVersion = "";
    let availableVersions: string[] = [];
    let boards: Array<{ name: string; fqbn: string }> = [];
    let types: string[] = [];

    if (releases) {
      availableVersions = Object.keys(releases).sort(compareVersionsDesc);
      latestVersion = availableVersions[0] ?? "";
      const latestRelease = releases[latestVersion];
      if (latestRelease) {
        boards = ((latestRelease.boards ?? []) as Record<string, string>[]).map(
          (b) => ({ name: b.name ?? "", fqbn: b.fqbn ?? "" })
        );
        types = (latestRelease.type ?? []) as string[];
      }
    }

    return {
      availableVersions,
      id: (metadata.id ?? "") as string,
      name: (raw.name ?? metadata.id ?? "") as string,
      maintainer: (metadata.maintainer ?? "") as string,
      website: (metadata.websiteUrl ?? "") as string,
      installed: Boolean(installedVersion),
      installedVersion,
      latestVersion,
      boards,
      type: types,
    };
  }
}
