import * as vscode from "vscode";
import type { BoardDiscoveryService } from "../boards/discovery";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import { compareVersionsDesc } from "../platforms/board-url-presets";
import {
  type ExtensionStateStore,
  formatFriendlyError,
} from "../state/extension-state";
import type {
  LibraryItemDTO,
  LibraryWebviewRequest,
  LibraryWebviewResponse,
  WebviewOperation,
} from "../webview/protocol";
import type { WebviewProvider } from "../webview/webview-provider";

/**
 * Library info from the Arduino library index.
 */
export interface LibraryInfo {
  architectures: string[];
  author: string;
  availableVersions: string[];
  category: string;
  examples?: string[];
  installed?: {
    version: string;
    installDir: string;
  };
  maintainer: string;
  name: string;
  paragraph: string;
  providesIncludes?: string[];
  sentence: string;
  types: string[];
  version: string;
  website: string;
}

/**
 * Simplified library info for webview consumption.
 */
export interface LibraryInfoForWebview {
  author: string;
  category: string;
  installed: boolean;
  installedVersion?: string;
  name: string;
  sentence: string;
  version: string;
}

const LIBRARY_PANEL_ID = "arduinoUnified.libraryManager";

/**
 * LibraryManager provides library search, install, uninstall, and listing
 * via the Arduino CLI gRPC service.
 */
export class LibraryManager implements vscode.Disposable {
  private readonly outputChannel: vscode.OutputChannel;
  private readonly client: ArduinoGrpcClient;
  private readonly discovery: BoardDiscoveryService;
  private readonly webviewProvider: WebviewProvider;
  private readonly stateStore?: ExtensionStateStore;

  private readonly _onDidChangeLibraries = new vscode.EventEmitter<void>();
  /** Fired after a library install/uninstall so IntelliSense can refresh. */
  readonly onDidChangeLibraries: vscode.Event<void> =
    this._onDidChangeLibraries.event;

  constructor(
    outputChannel: vscode.OutputChannel,
    client: ArduinoGrpcClient,
    discovery: BoardDiscoveryService,
    webviewProvider: WebviewProvider,
    stateStore?: ExtensionStateStore
  ) {
    this.outputChannel = outputChannel;
    this.client = client;
    this.discovery = discovery;
    this.webviewProvider = webviewProvider;
    this.stateStore = stateStore;
  }

  /**
   * Disposes the change event emitter.
   */
  dispose(): void {
    this._onDidChangeLibraries.dispose();
  }

  async openWebview() {
    const defaultViewColumn = vscode.ViewColumn.Active;
    const panel = await this.webviewProvider.openWebview(
      LIBRARY_PANEL_ID,
      "Arduino: Library Manager",
      "libraries",
      defaultViewColumn
    );

    const post = (response: LibraryWebviewResponse): void => {
      panel.webview.postMessage(response);
    };

    // Single message handler per panel ID so revealing an open panel never
    // stacks duplicate install/uninstall listeners.
    this.webviewProvider.setMessageHandler<LibraryWebviewRequest>(
      LIBRARY_PANEL_ID,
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
            case "LIBRARY_SEARCH": {
              operation = "search";
              requestId = message.requestId;
              const query = message.query?.trim() ?? "";
              if (query) {
                const results = await this.search(query, 20);
                post({
                  type: "LIBRARY_SEARCH_RESULTS",
                  data: results.map((lib) => this.toWebviewFormat(lib)),
                  requestId,
                });
              } else {
                const installed = await this.listInstalled();
                post({
                  type: "LIBRARY_SEARCH_RESULTS",
                  data: installed.map((lib) => this.toWebviewFormat(lib)),
                  requestId,
                });
              }
              break;
            }
            case "LIBRARY_LIST_INSTALLED": {
              operation = "list-installed";
              requestId = message.requestId;
              const installed = await this.listInstalled();
              post({
                type: "LIBRARY_INSTALLED_LIST",
                data: installed.map((lib) => this.toWebviewFormat(lib)),
                requestId,
              });
              break;
            }
            case "LIBRARY_INSTALL": {
              operation = "install";
              targetId = message.name;
              const requestedVersion = message.version || undefined;
              const runInstall = async () => {
                await this.install(
                  message.name,
                  requestedVersion,
                  (msg, percent) => {
                    post({
                      type: "LIBRARY_PROGRESS",
                      name: message.name,
                      message: msg,
                      percent,
                    });
                  }
                );
              };
              if (this.stateStore) {
                await this.stateStore.runExclusiveOperation(
                  "installing-library",
                  message.name,
                  runInstall
                );
              } else {
                await runInstall();
              }
              post({
                type: "LIBRARY_INSTALL_COMPLETE",
                name: message.name,
                installedVersion: requestedVersion,
              });
              break;
            }
            case "LIBRARY_UNINSTALL": {
              operation = "uninstall";
              targetId = message.name;
              const runUninstall = async () => {
                await this.uninstall(
                  message.name,
                  message.version || "",
                  (msg) => {
                    post({
                      type: "LIBRARY_PROGRESS",
                      name: message.name,
                      message: msg,
                    });
                  }
                );
              };
              if (this.stateStore) {
                await this.stateStore.runExclusiveOperation(
                  "uninstalling-library",
                  message.name,
                  runUninstall
                );
              } else {
                await runUninstall();
              }
              post({
                type: "LIBRARY_UNINSTALL_COMPLETE",
                name: message.name,
              });
              break;
            }
            case "LIBRARY_UPDATE_INDEX": {
              operation = "update-index";
              const runUpdate = async () => {
                await this.client.updateLibrariesIndex();
                await this.client.initInstance();
              };
              if (this.stateStore) {
                await this.stateStore.runExclusiveOperation(
                  "updating-index",
                  "libraries",
                  runUpdate
                );
              } else {
                await runUpdate();
              }
              post({ type: "LIBRARY_INDEX_UPDATED" });
              break;
            }
            case "LIBRARY_UPGRADE_ALL": {
              operation = "install";
              const runUpgrade = async () => {
                await this.upgradeAll();
              };
              if (this.stateStore) {
                await this.stateStore.runExclusiveOperation(
                  "installing-library",
                  "upgrade-all",
                  runUpgrade
                );
              } else {
                await runUpgrade();
              }
              post({ type: "LIBRARY_UPGRADE_ALL_COMPLETE" });
              break;
            }
            case "LIBRARY_INSTALL_ZIP": {
              operation = "install";
              const uris = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: { "ZIP Archives": ["zip"] },
                openLabel: "Install Library .ZIP",
              });
              if (uris?.[0]) {
                await this.installFromZip(uris[0].fsPath);
                post({ type: "LIBRARY_UPGRADE_ALL_COMPLETE" });
              }
              break;
            }
            case "LIBRARY_INSTALL_GIT": {
              operation = "install";
              const gitUrl =
                message.url?.trim() ||
                (await vscode.window.showInputBox({
                  prompt: "Enter Git repository URL for the Arduino library",
                  placeHolder: "https://github.com/owner/library.git",
                }));
              if (gitUrl?.trim()) {
                await this.installFromGit(gitUrl.trim());
                post({ type: "LIBRARY_UPGRADE_ALL_COMPLETE" });
              }
              break;
            }
            case "LIBRARY_INSERT_INCLUDE": {
              await this.insertIncludeDirective(message.name, message.includes);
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
   * Searches the Arduino library index and merges with installation status.
   * Limits results to avoid performance issues with large result sets.
   */
  async search(query: string, limit = 100): Promise<LibraryInfo[]> {
    // Get search results from Arduino library index
    const result = await this.client.librarySearch(query);
    const libraries = (result.libraries ?? []) as Record<string, unknown>[];

    // Get list of installed libraries to merge installation status
    const installed = await this.listInstalled();
    const installedMap = new Map(
      installed.map((lib) => [lib.name, lib.installed])
    );

    // Limit results to avoid performance issues
    const limitedLibraries = libraries.slice(0, limit);

    // Parse and merge installation status into search results
    return limitedLibraries.map((lib) => {
      const parsed = this.parseLibraryInfo(lib);
      const name = parsed.name;

      // If library is installed, use the installed info from listInstalled
      if (installedMap.has(name)) {
        parsed.installed = installedMap.get(name);
      }

      return parsed;
    });
  }

  /**
   * Converts LibraryInfo to a DTO for the Library Manager webview.
   */
  private toWebviewFormat(lib: LibraryInfo): LibraryItemDTO {
    const versions =
      lib.availableVersions.length > 0
        ? [...lib.availableVersions].sort(compareVersionsDesc)
        : lib.version
          ? [lib.version]
          : [];
    return {
      author: lib.author,
      availableVersions: versions,
      category: lib.category,
      installed: !!lib.installed,
      installedVersion: lib.installed?.version,
      name: lib.name,
      providesIncludes: lib.providesIncludes,
      sentence: lib.sentence,
      version: lib.version,
    };
  }

  /**
   * Upgrades all installed libraries to their latest index versions.
   */
  async upgradeAll(): Promise<void> {
    this.discovery.pause();
    this.outputChannel.appendLine("[Library] Upgrading all libraries...");
    try {
      await this.client.libraryUpgradeAll();
      this.outputChannel.appendLine("[Library] Upgraded all libraries");
      this._onDidChangeLibraries.fire();
    } finally {
      this.discovery.resume(this.client);
    }
  }

  /**
   * Installs a library from a local `.zip` archive file.
   */
  async installFromZip(zipPath: string): Promise<void> {
    this.discovery.pause();
    this.outputChannel.appendLine(`[Library] Installing from ZIP: ${zipPath}`);
    try {
      await this.client.zipLibraryInstall(zipPath, true);
      this.outputChannel.appendLine(
        `[Library] Installed ZIP library: ${zipPath}`
      );
      this._onDidChangeLibraries.fire();
    } finally {
      this.discovery.resume(this.client);
    }
  }

  /**
   * Installs a library from a Git repository URL.
   */
  async installFromGit(gitUrl: string): Promise<void> {
    this.discovery.pause();
    this.outputChannel.appendLine(`[Library] Installing from Git: ${gitUrl}`);
    try {
      await this.client.gitLibraryInstall(gitUrl, true);
      this.outputChannel.appendLine(
        `[Library] Installed Git library: ${gitUrl}`
      );
      this._onDidChangeLibraries.fire();
    } finally {
      this.discovery.resume(this.client);
    }
  }

  /**
   * Inserts `#include <header.h>` directive(s) for a library at the top of the active editor.
   */
  async insertIncludeDirective(
    libraryName: string,
    providesIncludes?: string[]
  ): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      await vscode.window.showInformationMessage(
        "Open a sketch (.ino/.h/.cpp) file first to insert #include."
      );
      return;
    }

    const directives =
      providesIncludes && providesIncludes.length > 0
        ? providesIncludes.map((inc) => `#include <${inc}>`)
        : [this.getIncludeDirective(libraryName)];

    const existingText = editor.document.getText();
    const toInsert = directives.filter((d) => !existingText.includes(d));
    if (toInsert.length === 0) {
      await vscode.window.showInformationMessage(
        `Include directive for "${libraryName}" is already present.`
      );
      return;
    }

    await editor.edit((editBuilder) => {
      editBuilder.insert(new vscode.Position(0, 0), `${toInsert.join("\n")}\n`);
    });
  }

  /**
   * Lists installed libraries.
   */
  async listInstalled(options?: {
    updatable?: boolean;
    fqbn?: string;
  }): Promise<LibraryInfo[]> {
    const result = await this.client.libraryList({
      updatable: options?.updatable,
      all: true,
      fqbn: options?.fqbn,
    });
    const installedLibraries = (result.installedLibraries ?? []) as Array<{
      library: Record<string, unknown>;
    }>;
    return installedLibraries.map((item) => {
      const lib = item.library ?? item;
      const parsed = this.parseLibraryInfo(lib as Record<string, unknown>);
      // Libraries from libraryList are always installed
      // The version in the library object IS the installed version
      if (!parsed.installed) {
        parsed.installed = {
          version: parsed.version,
          installDir: ((lib as Record<string, unknown>).installDir ??
            (lib as Record<string, unknown>).install_dir ??
            "") as string,
        };
      }
      return parsed;
    });
  }

  /**
   * Installs a library, optionally at a specific version.
   * Pauses board discovery during installation.
   */
  async install(
    name: string,
    version?: string,
    onProgress?: (message: string, percent?: number) => void
  ): Promise<void> {
    this.discovery.pause();
    this.outputChannel.appendLine(
      `[Library] Installing ${name}${version ? `@${version}` : ""}...`
    );

    try {
      await this.client.libraryInstall(name, version, (data: unknown) => {
        const progress = data as {
          progress?: {
            downloaded?: number | string;
            file?: string;
            totalSize?: number | string;
          };
          taskProgress?: { message?: string; name?: string; percent?: number };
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
            : "Downloading library...";
          onProgress?.(file, percent);
        }
      });

      this.outputChannel.appendLine(`[Library] Installed ${name} successfully`);
      this._onDidChangeLibraries.fire();
    } finally {
      this.discovery.resume(this.client);
    }
  }

  /**
   * Uninstalls a library.
   */
  async uninstall(
    name: string,
    version: string,
    onProgress?: (message: string) => void
  ): Promise<void> {
    this.discovery.pause();
    this.outputChannel.appendLine(
      `[Library] Uninstalling ${name}@${version}...`
    );

    try {
      await this.client.libraryUninstall(name, version, (data: unknown) => {
        const progress = data as { taskProgress?: { name: string } };
        if (progress.taskProgress) {
          onProgress?.(progress.taskProgress.name);
        }
      });

      this.outputChannel.appendLine(
        `[Library] Uninstalled ${name} successfully`
      );
      this._onDidChangeLibraries.fire();
    } finally {
      this.discovery.resume(this.client);
    }
  }

  /**
   * Resolves dependencies for a library before installation.
   */
  async resolveDependencies(
    name: string,
    version?: string
  ): Promise<
    Array<{ name: string; versionRequired: string; versionInstalled?: string }>
  > {
    const result = await this.client.libraryResolveDependencies(name, version);
    return (result.dependencies ?? []) as Array<{
      name: string;
      versionRequired: string;
      versionInstalled?: string;
    }>;
  }

  /**
   * Generates the #include directive for a library.
   */
  getIncludeDirective(libraryName: string): string {
    // Convert library name to header file name
    // Most Arduino libraries use the library name as the header
    const headerName = libraryName.replace(/\s+/g, "_");
    return `#include <${headerName}.h>`;
  }

  /**
   * Searches the library index for libraries that likely provide a given C/C++ header file
   * (e.g., `DHT.h` or `Adafruit_NeoPixel.h`), prioritizing exact `providesIncludes` matches.
   */
  async findLibrariesForHeader(
    headerName: string,
    limit = 15
  ): Promise<LibraryInfo[]> {
    const cleanHeader = headerName.trim();
    const stem = cleanHeader
      .replace(/^.*\//, "")
      .replace(/\.(h|hpp|hh|hxx)$/i, "");
    const normalizedHeader = cleanHeader.toLowerCase();
    const searchQuery = stem.replace(/[_-]+/g, " ").trim() || cleanHeader;

    const results = await this.search(searchQuery, 40);
    const ranked = [...results].sort((a, b) => {
      const aExact = (a.providesIncludes ?? []).some(
        (inc) => inc.toLowerCase() === normalizedHeader
      );
      const bExact = (b.providesIncludes ?? []).some(
        (inc) => inc.toLowerCase() === normalizedHeader
      );
      if (aExact !== bExact) {
        return aExact ? -1 : 1;
      }
      const aNameMatch = a.name.toLowerCase().includes(stem.toLowerCase());
      const bNameMatch = b.name.toLowerCase().includes(stem.toLowerCase());
      if (aNameMatch !== bNameMatch) {
        return aNameMatch ? -1 : 1;
      }
      return 0;
    });

    return ranked.slice(0, limit);
  }

  /**
   * Parses a raw library object into a typed LibraryInfo.
   */
  private parseLibraryInfo(raw: Record<string, unknown>): LibraryInfo {
    const latest = (raw.latest ?? raw) as Record<string, unknown>;
    const release = (raw.release ?? {}) as Record<string, unknown>;
    const rawAvailable = raw.availableVersions;
    let availableVersions: string[] = [];
    if (Array.isArray(rawAvailable)) {
      availableVersions = rawAvailable.filter(
        (v): v is string => typeof v === "string"
      );
    } else if (typeof release.version === "string" && release.version) {
      availableVersions = [release.version];
    }

    const rawProvides =
      latest.providesIncludes ??
      latest.provides_includes ??
      raw.providesIncludes ??
      raw.provides_includes;
    const providesIncludes = Array.isArray(rawProvides)
      ? rawProvides.filter((v): v is string => typeof v === "string")
      : [];

    const rawExamples = raw.examples ?? latest.examples;
    const examples = Array.isArray(rawExamples)
      ? rawExamples.filter((v): v is string => typeof v === "string")
      : [];

    return {
      name: (latest.name ?? raw.name ?? "") as string,
      version: (latest.version ?? raw.version ?? "") as string,
      author: (latest.author ?? "") as string,
      maintainer: (latest.maintainer ?? "") as string,
      sentence: (latest.sentence ?? "") as string,
      paragraph: (latest.paragraph ?? "") as string,
      website: (latest.website ?? "") as string,
      category: (latest.category ?? "") as string,
      architectures: (latest.architectures ?? []) as string[],
      types: (latest.types ?? []) as string[],
      providesIncludes,
      examples,
      installed: raw.installedVersion
        ? {
            version: raw.installedVersion as string,
            installDir: (raw.installDir ?? "") as string,
          }
        : undefined,
      availableVersions,
    };
  }
}
