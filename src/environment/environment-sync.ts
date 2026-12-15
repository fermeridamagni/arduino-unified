import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  type BoardConfigStore,
  parseFqbnOptions,
  stripFqbnOptions,
} from "../boards/config-store";
import type { BoardSelector } from "../boards/selector";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { ArduinoCliConfig } from "../config/cli-config";
import type { ArduinoSettings } from "../config/settings";
import type { LanguageBinariesManager } from "../language/binaries";
import type { LibraryManager } from "../libraries/manager";
import type { PlatformManager } from "../platforms/manager";
import { resolveActiveSketchDir } from "../sketches/sketch-service";
import {
  type ExtensionStateStore,
  formatFriendlyError,
} from "../state/extension-state";
import {
  computeEnvironmentHash,
  readSketchYaml,
  type SketchYamlDocument,
  type SketchYamlLibrary,
  type SketchYamlPlatform,
  type SketchYamlProfile,
  scanSketchIncludes,
  writeSketchYaml,
} from "./sketch-yaml";

/**
 * Category of a missing or mismatched development environment dependency.
 */
export type MissingItemKind =
  | "board-url"
  | "platform"
  | "library"
  | "toolchain"
  | "workspace-setting";

/**
 * A single missing or out-of-sync item discovered when auditing a project's `sketch.yaml`.
 */
export interface MissingEnvironmentItem {
  detail: string;
  id: string;
  installedVersion?: string;
  kind: MissingItemKind;
  label: string;
  payload: Record<string, unknown>;
  requiredVersion?: string;
}

/**
 * Result of auditing a sketch directory's `sketch.yaml` against the local machine.
 */
export interface EnvironmentAuditResult {
  activeProfile?: string;
  availableProfiles: string[];
  hasManifest: boolean;
  manifestHash: string;
  manifestPath?: string;
  missingItems: MissingEnvironmentItem[];
  sketchDir: string;
  synced: boolean;
}

/**
 * Summary returned after installing/applying missing environment items.
 */
export interface EnvironmentInstallSummary {
  applied: string[];
  cancelled: boolean;
  failed: Array<{ error: string; item: MissingEnvironmentItem }>;
}

const DISMISSED_HASHES_KEY = "arduinoUnified.environmentDismissedHashes";
const ACTIVE_PROFILE_MAP_KEY = "arduinoUnified.activeProfileBySketch";

export interface EnvironmentSyncDependencies {
  binariesManager?: LanguageBinariesManager;
  boardSelector: BoardSelector;
  cliConfig: ArduinoCliConfig;
  client: ArduinoGrpcClient;
  configStore: BoardConfigStore;
  libraryManager: LibraryManager;
  outputChannel: vscode.OutputChannel;
  platformManager: PlatformManager;
  settings: ArduinoSettings;
  stateStore: ExtensionStateStore;
  workspaceState?: vscode.Memento;
}

/**
 * Summarizes missing items by category for concise VS Code notifications.
 */
export function formatMissingItemsSummary(
  items: readonly MissingEnvironmentItem[]
): string {
  const counts: Record<MissingItemKind, number> = {
    "board-url": 0,
    platform: 0,
    library: 0,
    toolchain: 0,
    "workspace-setting": 0,
  };
  for (const item of items) {
    counts[item.kind] += 1;
  }

  const parts: string[] = [];
  if (counts["board-url"] > 0) {
    parts.push(
      `${counts["board-url"]} board URL${counts["board-url"] === 1 ? "" : "s"}`
    );
  }
  if (counts.platform > 0) {
    parts.push(
      `${counts.platform} board platform${counts.platform === 1 ? "" : "s"}`
    );
  }
  if (counts.library > 0) {
    parts.push(`${counts.library} librar${counts.library === 1 ? "y" : "ies"}`);
  }
  if (counts.toolchain > 0) {
    parts.push(
      `${counts.toolchain} toolchain bin${counts.toolchain === 1 ? "ary" : "aries"}`
    );
  }
  if (counts["workspace-setting"] > 0) {
    parts.push(
      `${counts["workspace-setting"]} target setting${counts["workspace-setting"] === 1 ? "" : "s"}`
    );
  }
  return parts.join(", ");
}

/**
 * EnvironmentSyncService keeps Arduino project environments reproducible across
 * projects and machines using official `sketch.yaml` profiles.
 *
 * It audits board URLs, board platforms/versions, libraries/versions, toolchain
 * binaries, and target board/options/monitor settings, showing a VS Code
 * notification with one-click auto-install whenever items are missing.
 */
export class EnvironmentSyncService implements vscode.Disposable {
  private readonly deps: EnvironmentSyncDependencies;
  private readonly statusBarItem: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];
  private lastAudit: EnvironmentAuditResult | null = null;
  private activeProfileBySketch: Record<string, string>;
  private dismissedHashes: Record<string, string>;
  private activeNotificationKey: string | null = null;

  private readonly _onDidChangeAudit =
    new vscode.EventEmitter<EnvironmentAuditResult | null>();
  readonly onDidChangeAudit: vscode.Event<EnvironmentAuditResult | null> =
    this._onDidChangeAudit.event;

  constructor(deps: EnvironmentSyncDependencies) {
    this.deps = deps;
    this.activeProfileBySketch =
      deps.workspaceState?.get<Record<string, string>>(
        ACTIVE_PROFILE_MAP_KEY,
        {}
      ) ?? {};
    this.dismissedHashes =
      deps.workspaceState?.get<Record<string, string>>(
        DISMISSED_HASHES_KEY,
        {}
      ) ?? {};

    this.statusBarItem = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      98
    );
    this.statusBarItem.command = "arduinoUnified.selectProfile";
    this.disposables.push(this.statusBarItem);
  }

  /**
   * Returns the latest audit snapshot for Sidebar / AI consumption.
   */
  getLastAudit(): EnvironmentAuditResult | null {
    return this.lastAudit;
  }

  /**
   * Returns the active `sketch.yaml` profile name for a sketch directory, if any.
   */
  getActiveProfile(sketchDir: string): string | undefined {
    return this.activeProfileBySketch[path.resolve(sketchDir)];
  }

  /**
   * Resolves which profile in `doc` should be active for `sketchDir`.
   */
  private resolveProfile(
    sketchDir: string,
    doc: SketchYamlDocument,
    explicitProfile?: string
  ): SketchYamlProfile | undefined {
    const names = Object.keys(doc.profiles);
    if (names.length === 0) {
      return undefined;
    }
    const saved = this.activeProfileBySketch[path.resolve(sketchDir)];
    const candidate =
      explicitProfile ?? saved ?? doc.defaultProfile ?? names[0];
    if (candidate === "__global__") {
      return undefined;
    }
    return doc.profiles[candidate] ?? doc.profiles[names[0]];
  }

  /**
   * Audits `<sketchDir>/sketch.yaml` against installed board URLs, platforms,
   * libraries, toolchain binaries, and active workspace target configuration.
   */
  async auditSketch(
    sketchDir: string,
    explicitProfile?: string
  ): Promise<EnvironmentAuditResult> {
    const manifest = await readSketchYaml(sketchDir);
    if (!manifest) {
      const emptyResult: EnvironmentAuditResult = {
        sketchDir,
        hasManifest: false,
        availableProfiles: [],
        manifestHash: "",
        missingItems: [],
        synced: true,
      };
      this.publishAudit(emptyResult);
      return emptyResult;
    }

    const { doc, filePath } = manifest;
    const availableProfiles = Object.keys(doc.profiles);
    const activeProfileObj = this.resolveProfile(
      sketchDir,
      doc,
      explicitProfile
    );
    const activeProfile = activeProfileObj?.name;
    const manifestHash = computeEnvironmentHash(doc, activeProfile);

    const missingItems: MissingEnvironmentItem[] = [];

    // 1. Check 3rd-party Board Manager URLs
    this.auditBoardUrls(doc, activeProfileObj, missingItems);

    // 2. Check Board Platforms
    await this.auditPlatforms(doc, activeProfileObj, missingItems);

    // 3. Check Libraries
    await this.auditLibraries(sketchDir, activeProfileObj, missingItems);

    // 4. Check Toolchain Binaries (ALS / Clangd)
    await this.auditToolchain(missingItems);

    // 5. Check Workspace Target Settings (FQBN, Board Options, Programmer, Baud Rate)
    this.auditWorkspaceSettings(doc, activeProfileObj, missingItems);

    const result: EnvironmentAuditResult = {
      sketchDir,
      manifestPath: filePath,
      hasManifest: true,
      activeProfile,
      availableProfiles,
      manifestHash,
      missingItems,
      synced: missingItems.length === 0,
    };

    this.publishAudit(result);
    return result;
  }

  private auditBoardUrls(
    doc: SketchYamlDocument,
    profile: SketchYamlProfile | undefined,
    missingItems: MissingEnvironmentItem[]
  ): void {
    const requiredUrls = new Set<string>();
    for (const plat of profile?.platforms ?? []) {
      if (plat.platformIndexUrl) {
        requiredUrls.add(plat.platformIndexUrl.trim());
      }
    }
    for (const url of doc.editorMetadata?.boardManagerUrls ?? []) {
      requiredUrls.add(url.trim());
    }

    const configured = new Set(
      this.deps.settings.additionalUrls.map((u) => u.trim())
    );
    for (const url of requiredUrls) {
      if (!configured.has(url)) {
        missingItems.push({
          kind: "board-url",
          id: `url:${url}`,
          label: `Board Manager URL: ${url}`,
          detail: "Required 3rd-party board package index URL",
          payload: { url },
        });
      }
    }
  }

  private async auditPlatforms(
    doc: SketchYamlDocument,
    profile: SketchYamlProfile | undefined,
    missingItems: MissingEnvironmentItem[]
  ): Promise<void> {
    const requiredPlatforms: SketchYamlPlatform[] = [
      ...(profile?.platforms ?? []),
    ];

    // If profile specifies an FQBN without an explicit platforms list, infer `pkg:arch`
    const targetFqbn = profile?.fqbn ?? doc.defaultFqbn;
    if (requiredPlatforms.length === 0 && targetFqbn) {
      const parts = stripFqbnOptions(targetFqbn).split(":");
      if (parts.length >= 2) {
        requiredPlatforms.push({ id: `${parts[0]}:${parts[1]}` });
      }
    }

    if (requiredPlatforms.length === 0) {
      return;
    }

    let installed: Array<{ id: string; installedVersion: string }> = [];
    try {
      installed = await this.deps.platformManager.listInstalled();
    } catch {
      // Daemon may not be ready yet; skip rather than false-positive
      return;
    }
    const installedById = new Map(installed.map((p) => [p.id, p]));

    for (const req of requiredPlatforms) {
      const match = installedById.get(req.id);
      if (!match) {
        missingItems.push({
          kind: "platform",
          id: `platform:${req.id}@${req.version ?? "latest"}`,
          label: `Board Platform: ${req.id}${req.version ? ` (${req.version})` : ""}`,
          detail: "Board platform is not installed",
          requiredVersion: req.version,
          payload: {
            platformId: req.id,
            version: req.version,
            platformIndexUrl: req.platformIndexUrl,
          },
        });
      } else if (req.version && match.installedVersion !== req.version) {
        missingItems.push({
          kind: "platform",
          id: `platform:${req.id}@${req.version}`,
          label: `Board Platform: ${req.id} (${req.version})`,
          detail: `Installed v${match.installedVersion}, project expects v${req.version}`,
          requiredVersion: req.version,
          installedVersion: match.installedVersion,
          payload: {
            platformId: req.id,
            version: req.version,
            platformIndexUrl: req.platformIndexUrl,
          },
        });
      }
    }
  }

  private async auditSingleLibrary(
    sketchDir: string,
    req: SketchYamlLibrary,
    installedByName: Map<
      string,
      { installed?: { version: string }; name: string }
    >
  ): Promise<MissingEnvironmentItem | null> {
    if (req.kind === "index") {
      const match = installedByName.get(req.name.toLowerCase());
      if (!match) {
        return {
          kind: "library",
          id: `library:${req.name}@${req.version ?? "latest"}`,
          label: `Library: ${req.name}${req.version ? ` (${req.version})` : ""}`,
          detail: "Library is not installed",
          requiredVersion: req.version,
          payload: { kind: "index", name: req.name, version: req.version },
        };
      }
      if (
        req.version &&
        match.installed?.version &&
        match.installed.version !== req.version
      ) {
        return {
          kind: "library",
          id: `library:${req.name}@${req.version}`,
          label: `Library: ${req.name} (${req.version})`,
          detail: `Installed v${match.installed.version}, project expects v${req.version}`,
          requiredVersion: req.version,
          installedVersion: match.installed.version,
          payload: { kind: "index", name: req.name, version: req.version },
        };
      }
      return null;
    }

    if (req.kind === "dir") {
      const resolved = path.isAbsolute(req.path)
        ? req.path
        : path.resolve(sketchDir, req.path);
      const exists = await fs.promises
        .access(resolved, fs.constants.F_OK)
        .then(() => true)
        .catch(() => false);
      return exists
        ? null
        : {
            kind: "library",
            id: `library-dir:${req.path}`,
            label: `Local Library Path: ${req.path}`,
            detail: `Directory not found at ${resolved}`,
            payload: { kind: "dir", path: req.path },
          };
    }

    const alreadyInstalled = req.name
      ? installedByName.has(req.name.toLowerCase())
      : false;
    if (alreadyInstalled) {
      return null;
    }

    if (req.kind === "git") {
      return {
        kind: "library",
        id: `library-git:${req.url}`,
        label: `Git Library: ${req.name ?? req.url}`,
        detail: `Install from ${req.url}`,
        payload: { kind: "git", url: req.url, name: req.name },
      };
    }

    return {
      kind: "library",
      id: `library-zip:${req.path}`,
      label: `ZIP Library: ${req.name ?? req.path}`,
      detail: `Install from ${req.path}`,
      payload: { kind: "zip", path: req.path, name: req.name },
    };
  }

  private async auditLibraries(
    sketchDir: string,
    profile: SketchYamlProfile | undefined,
    missingItems: MissingEnvironmentItem[]
  ): Promise<void> {
    const requiredLibs = profile?.libraries ?? [];
    if (requiredLibs.length === 0) {
      return;
    }

    let installed: Array<{ installed?: { version: string }; name: string }> =
      [];
    try {
      installed = await this.deps.libraryManager.listInstalled();
    } catch {
      return;
    }
    const installedByName = new Map(
      installed.map((lib) => [lib.name.toLowerCase(), lib])
    );

    for (const req of requiredLibs) {
      const missing = await this.auditSingleLibrary(
        sketchDir,
        req,
        installedByName
      );
      if (missing) {
        missingItems.push(missing);
      }
    }
  }

  private async auditToolchain(
    missingItems: MissingEnvironmentItem[]
  ): Promise<void> {
    if (!this.deps.binariesManager) {
      return;
    }
    try {
      const alsPath = await this.deps.binariesManager.als.resolvePath();
      const clangdPath = await this.deps.binariesManager.clangd.resolvePath();
      if (!(alsPath && clangdPath)) {
        missingItems.push({
          kind: "toolchain",
          id: "toolchain:intellisense",
          label: "Toolchain: Arduino Language Server & Clangd",
          detail: "Required for full C/C++/Arduino IntelliSense",
          payload: { alsMissing: !alsPath, clangdMissing: !clangdPath },
        });
      }
    } catch {
      // Ignore probe error
    }
  }

  private auditWorkspaceSettings(
    doc: SketchYamlDocument,
    profile: SketchYamlProfile | undefined,
    missingItems: MissingEnvironmentItem[]
  ): void {
    const targetFqbnRaw = profile?.fqbn ?? doc.defaultFqbn;
    if (targetFqbnRaw) {
      const { baseFqbn, options } = parseFqbnOptions(targetFqbnRaw);
      const currentSelection = this.deps.boardSelector.getSelection();
      const currentBaseFqbn = stripFqbnOptions(currentSelection.fqbn);
      const currentOptions = currentBaseFqbn
        ? this.deps.configStore.getConfigOptions(currentBaseFqbn)
        : {};
      const optionsMismatch = Object.entries(options).some(
        ([k, v]) => currentOptions[k] !== v
      );

      if (currentBaseFqbn !== baseFqbn || optionsMismatch) {
        missingItems.push({
          kind: "workspace-setting",
          id: `setting:fqbn:${targetFqbnRaw}`,
          label: `Target Board: ${targetFqbnRaw}`,
          detail: `Current board is ${currentBaseFqbn || "not selected"}`,
          payload: { settingType: "fqbn", fqbn: targetFqbnRaw },
        });
      }
    }

    const targetProgrammer = profile?.programmer ?? doc.defaultProgrammer;
    if (targetProgrammer && targetFqbnRaw) {
      const currentProg = this.deps.configStore.getProgrammer(targetFqbnRaw);
      if (currentProg !== targetProgrammer) {
        missingItems.push({
          kind: "workspace-setting",
          id: `setting:programmer:${targetProgrammer}`,
          label: `Programmer: ${targetProgrammer}`,
          detail: `Current programmer is ${currentProg || "default"}`,
          payload: {
            settingType: "programmer",
            fqbn: targetFqbnRaw,
            programmer: targetProgrammer,
          },
        });
      }
    }

    const baudStr =
      profile?.portConfig?.baudrate ?? doc.defaultPortConfig?.baudrate;
    if (baudStr) {
      const targetBaud = Number.parseInt(baudStr, 10);
      if (
        !Number.isNaN(targetBaud) &&
        this.deps.settings.monitorBaudRate !== targetBaud
      ) {
        missingItems.push({
          kind: "workspace-setting",
          id: `setting:baudrate:${targetBaud}`,
          label: `Serial Baud Rate: ${targetBaud}`,
          detail: `Current baud rate is ${this.deps.settings.monitorBaudRate}`,
          payload: { settingType: "baudrate", baudRate: targetBaud },
        });
      }
    }
  }

  /**
   * Audits the sketch and shows an actionable VS Code notification if any items
   * are missing (respecting per-project hash dismissal unless `force` is true).
   */
  async checkAndNotify(
    sketchDir: string,
    options: { force?: boolean } = {}
  ): Promise<EnvironmentAuditResult> {
    const audit = await this.auditSketch(sketchDir);
    if (!audit.hasManifest) {
      if (options.force) {
        const createAction = await vscode.window.showInformationMessage(
          "No sketch.yaml environment file found in this sketch.",
          "Snapshot Current Environment"
        );
        if (createAction === "Snapshot Current Environment") {
          await this.snapshotCurrentEnvironment(sketchDir);
        }
      }
      return audit;
    }

    if (audit.missingItems.length === 0) {
      if (options.force) {
        await vscode.window.showInformationMessage(
          `Arduino Unified: Project environment for "${path.basename(sketchDir)}" is fully synced!`
        );
      }
      return audit;
    }

    const resolvedKey = path.resolve(sketchDir);
    if (
      !options.force &&
      (!this.deps.settings.environmentAutoCheck ||
        this.dismissedHashes[resolvedKey] === audit.manifestHash)
    ) {
      return audit;
    }

    const notifKey = `${resolvedKey}:${audit.manifestHash}`;
    if (!options.force && this.activeNotificationKey === notifKey) {
      return audit;
    }

    this.activeNotificationKey = notifKey;
    try {
      const summary = formatMissingItemsSummary(audit.missingItems);
      const count = audit.missingItems.length;
      const installLabel = `Install All (${count})`;
      const choice = await vscode.window.showWarningMessage(
        `Arduino Unified: "${path.basename(sketchDir)}" is missing ${count} development item${count === 1 ? "" : "s"} (${summary}).`,
        installLabel,
        "Review Items...",
        "Ignore for This Project"
      );

      if (choice === installLabel) {
        await this.installMissingItems(audit, audit.missingItems);
      } else if (choice === "Review Items...") {
        await this.showReviewItemsPicker(audit);
      } else if (choice === "Ignore for This Project") {
        this.dismissedHashes[resolvedKey] = audit.manifestHash;
        await this.deps.workspaceState?.update(
          DISMISSED_HASHES_KEY,
          this.dismissedHashes
        );
      }
    } finally {
      if (this.activeNotificationKey === notifKey) {
        this.activeNotificationKey = null;
      }
    }

    return this.lastAudit ?? audit;
  }

  /**
   * Lets the user inspect and selectively pick which missing items to install/apply.
   */
  async showReviewItemsPicker(audit: EnvironmentAuditResult): Promise<void> {
    if (audit.missingItems.length === 0) {
      await vscode.window.showInformationMessage(
        "All project environment items are already installed."
      );
      return;
    }

    const pickItems = audit.missingItems.map((item) => ({
      label: item.label,
      description: item.kind,
      detail: item.detail,
      picked: true,
      item,
    }));

    const selected = await vscode.window.showQuickPick(pickItems, {
      canPickMany: true,
      placeHolder: "Select environment items to install or apply",
      matchOnDescription: true,
      matchOnDetail: true,
    });

    if (!selected?.length) {
      return;
    }

    await this.installMissingItems(
      audit,
      selected.map((s) => s.item)
    );
  }

  private async runInstallQueue(
    sketchDir: string,
    items: readonly MissingEnvironmentItem[],
    summary: EnvironmentInstallSummary,
    progress: vscode.Progress<{ message?: string }>,
    token: vscode.CancellationToken
  ): Promise<EnvironmentInstallSummary> {
    const urlItems = items.filter((i) => i.kind === "board-url");
    if (urlItems.length > 0 && !token.isCancellationRequested) {
      await this.installBoardUrls(urlItems, summary, progress);
    }

    await this.runCancellableBatch(
      items.filter((i) => i.kind === "platform"),
      summary,
      token,
      (item) => this.installPlatformItem(item, summary, progress)
    );

    const libraryItems = items.filter((i) => i.kind === "library");
    if (libraryItems.length > 0 && !token.isCancellationRequested) {
      await this.installLibraryItems(
        sketchDir,
        libraryItems,
        summary,
        progress,
        token
      );
    }

    await this.runCancellableBatch(
      items.filter((i) => i.kind === "toolchain"),
      summary,
      token,
      (item) => this.installToolchainItem(item, summary, progress)
    );

    await this.runCancellableBatch(
      items.filter((i) => i.kind === "workspace-setting"),
      summary,
      token,
      (item) => this.applyWorkspaceSettingItem(item, summary)
    );

    return summary;
  }

  private async runCancellableBatch(
    batch: MissingEnvironmentItem[],
    summary: EnvironmentInstallSummary,
    token: vscode.CancellationToken,
    handler: (item: MissingEnvironmentItem) => Promise<void>
  ): Promise<void> {
    for (const item of batch) {
      if (token.isCancellationRequested) {
        summary.cancelled = true;
        return;
      }
      await handler(item);
    }
  }

  /**
   * Installs and applies selected missing environment items in strict dependency order:
   * 1. Board Manager URLs (+ index refresh)
   * 2. Board Platforms (pinned versions)
   * 3. Libraries (pinned versions / Git / ZIP)
   * 4. Toolchain Binaries
   * 5. Workspace Board / Options / Programmer / Baud Rate settings
   */
  async installMissingItems(
    audit: EnvironmentAuditResult,
    items: readonly MissingEnvironmentItem[]
  ): Promise<EnvironmentInstallSummary> {
    const summary: EnvironmentInstallSummary = {
      applied: [],
      failed: [],
      cancelled: false,
    };

    if (items.length === 0) {
      return summary;
    }

    const execute = async (): Promise<EnvironmentInstallSummary> =>
      vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Syncing environment for ${path.basename(audit.sketchDir)}...`,
          cancellable: true,
        },
        (progress, token) =>
          this.runInstallQueue(audit.sketchDir, items, summary, progress, token)
      );

    try {
      await this.deps.stateStore.runExclusiveOperation(
        "syncing-environment",
        path.basename(audit.sketchDir),
        execute
      );
    } catch (error) {
      const friendly = formatFriendlyError(error);
      await vscode.window.showWarningMessage(friendly.message);
      return summary;
    }

    // Re-audit to update status bar, context keys, and sidebar
    await this.auditSketch(audit.sketchDir, audit.activeProfile);

    if (summary.cancelled) {
      await vscode.window.showInformationMessage(
        `Environment sync cancelled (${summary.applied.length} item(s) installed before cancelling).`
      );
    } else if (summary.failed.length > 0) {
      const failedNames = summary.failed.map((f) => f.item.label).join(", ");
      await vscode.window.showWarningMessage(
        `Environment sync finished with ${summary.failed.length} error(s): ${failedNames}`
      );
    } else {
      await vscode.window.showInformationMessage(
        `Arduino Unified: Installed & synced ${summary.applied.length} environment item(s)!`
      );
    }

    return summary;
  }

  private async installBoardUrls(
    urlItems: MissingEnvironmentItem[],
    summary: EnvironmentInstallSummary,
    progress: vscode.Progress<{ message?: string }>
  ): Promise<void> {
    progress.report({
      message: "Adding Board Manager URLs & updating index...",
    });
    const merged = new Set(this.deps.settings.additionalUrls);
    for (const item of urlItems) {
      const url = String(item.payload.url ?? "");
      if (url) {
        merged.add(url);
      }
    }
    try {
      await this.deps.settings.update("boardManager.additionalUrls", [
        ...merged,
      ]);
      await this.deps.cliConfig.syncToCliDaemon(this.deps.client);
      await this.deps.client.updateIndex();
      await this.deps.client.initInstance();
      for (const item of urlItems) {
        summary.applied.push(item.label);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      for (const item of urlItems) {
        summary.failed.push({ item, error: msg });
      }
    }
  }

  private async installPlatformItem(
    item: MissingEnvironmentItem,
    summary: EnvironmentInstallSummary,
    progress: vscode.Progress<{ message?: string }>
  ): Promise<void> {
    const platformId = String(item.payload.platformId ?? "");
    const version = item.payload.version as string | undefined;
    progress.report({ message: `Installing ${platformId}...` });
    try {
      await this.deps.platformManager.install(platformId, version, (msg) => {
        progress.report({ message: `${platformId}: ${msg}` });
      });
      summary.applied.push(item.label);
    } catch (error) {
      summary.failed.push({
        item,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async installSingleLibraryItem(
    sketchDir: string,
    item: MissingEnvironmentItem,
    summary: EnvironmentInstallSummary,
    progress: vscode.Progress<{ message?: string }>
  ): Promise<void> {
    const kind = String(item.payload.kind ?? "index");
    try {
      if (kind === "index") {
        const name = String(item.payload.name ?? "");
        const version = item.payload.version as string | undefined;
        progress.report({ message: `Installing library ${name}...` });
        await this.deps.libraryManager.install(name, version, (msg) => {
          progress.report({ message: `${name}: ${msg}` });
        });
        summary.applied.push(item.label);
      } else if (kind === "git") {
        const url = String(item.payload.url ?? "");
        progress.report({ message: `Installing Git library ${url}...` });
        await this.deps.libraryManager.installFromGit(url);
        summary.applied.push(item.label);
      } else if (kind === "zip") {
        const rawZipPath = String(item.payload.path ?? "");
        const resolvedZip = path.isAbsolute(rawZipPath)
          ? rawZipPath
          : path.resolve(sketchDir, rawZipPath);
        progress.report({ message: `Installing ZIP library ${rawZipPath}...` });
        await this.deps.libraryManager.installFromZip(resolvedZip);
        summary.applied.push(item.label);
      } else if (kind === "dir") {
        summary.failed.push({
          item,
          error: `Local directory "${String(item.payload.path ?? "")}" must exist relative to ${sketchDir}`,
        });
      }
    } catch (error) {
      summary.failed.push({
        item,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async installLibraryItems(
    sketchDir: string,
    libraryItems: MissingEnvironmentItem[],
    summary: EnvironmentInstallSummary,
    progress: vscode.Progress<{ message?: string }>,
    token: vscode.CancellationToken
  ): Promise<void> {
    if (libraryItems.some((i) => i.payload.kind === "index")) {
      progress.report({ message: "Updating library index..." });
      try {
        await this.deps.client.updateLibrariesIndex();
      } catch {
        // Proceed using cached index if offline/up-to-date
      }
    }

    await this.runCancellableBatch(libraryItems, summary, token, (item) =>
      this.installSingleLibraryItem(sketchDir, item, summary, progress)
    );
  }

  private async installToolchainItem(
    item: MissingEnvironmentItem,
    summary: EnvironmentInstallSummary,
    progress: vscode.Progress<{ message?: string }>
  ): Promise<void> {
    if (!this.deps.binariesManager) {
      return;
    }
    progress.report({
      message: "Downloading Arduino Language Server & Clangd...",
    });
    try {
      await this.deps.binariesManager.ensureBinaries(progress);
      summary.applied.push(item.label);
    } catch (error) {
      summary.failed.push({
        item,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async applyWorkspaceSettingItem(
    item: MissingEnvironmentItem,
    summary: EnvironmentInstallSummary
  ): Promise<void> {
    const settingType = String(item.payload.settingType ?? "");
    try {
      if (settingType === "fqbn") {
        const rawFqbn = String(item.payload.fqbn ?? "");
        const { baseFqbn, options } = parseFqbnOptions(rawFqbn);
        this.deps.boardSelector.selectBoard({
          name: baseFqbn.split(":").pop() ?? baseFqbn,
          fqbn: baseFqbn,
        });
        if (Object.keys(options).length > 0) {
          await this.deps.configStore.setConfigOptions(baseFqbn, options);
        }
        summary.applied.push(item.label);
      } else if (settingType === "programmer") {
        const rawFqbn = String(item.payload.fqbn ?? "");
        const programmer = String(item.payload.programmer ?? "");
        await this.deps.configStore.setProgrammer(rawFqbn, programmer);
        summary.applied.push(item.label);
      } else if (settingType === "baudrate") {
        const baudRate = Number(item.payload.baudRate ?? 9600);
        await this.deps.settings.update("monitor.baudRate", baudRate, false);
        summary.applied.push(item.label);
      }
    } catch (error) {
      summary.failed.push({
        item,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async collectSnapshotPlatforms(
    baseFqbn: string
  ): Promise<SketchYamlPlatform[]> {
    const parts = baseFqbn.split(":");
    if (parts.length < 2) {
      return [];
    }
    const platformId = `${parts[0]}:${parts[1]}`;
    const lastBuildPlatform =
      this.deps.stateStore.getLastBuild()?.boardPlatform;
    let version =
      lastBuildPlatform?.id === platformId
        ? lastBuildPlatform.version
        : undefined;
    let platformIndexUrl =
      lastBuildPlatform?.id === platformId
        ? lastBuildPlatform.packageUrl
        : undefined;

    if (!version) {
      try {
        const installedPlatforms =
          await this.deps.platformManager.listInstalled();
        version = installedPlatforms.find(
          (p) => p.id === platformId
        )?.installedVersion;
      } catch {
        // Best-effort lookup
      }
    }

    if (!platformIndexUrl && parts[0] && parts[0] !== "arduino") {
      platformIndexUrl = this.deps.settings.additionalUrls.find((u) =>
        u.toLowerCase().includes(parts[0].toLowerCase())
      );
    }

    return [{ id: platformId, version, platformIndexUrl }];
  }

  private async collectSnapshotLibraries(
    sketchDir: string
  ): Promise<SketchYamlLibrary[]> {
    const lastBuildLibs = this.deps.stateStore.getLastBuild()?.usedLibraries;
    if (lastBuildLibs?.length) {
      return lastBuildLibs.map((lib) => ({
        kind: "index",
        name: lib.name,
        version: lib.version || undefined,
      }));
    }

    const headers = await scanSketchIncludes(sketchDir);
    if (headers.length === 0) {
      return [];
    }

    const libraries: SketchYamlLibrary[] = [];
    try {
      const installedLibs = await this.deps.libraryManager.listInstalled();
      const lowerHeaders = new Set(headers.map((h) => h.toLowerCase()));
      for (const lib of installedLibs) {
        const matches = (lib.providesIncludes ?? []).some((inc) =>
          lowerHeaders.has(inc.toLowerCase())
        );
        if (matches) {
          libraries.push({
            kind: "index",
            name: lib.name,
            version: lib.installed?.version ?? (lib.version || undefined),
          });
        }
      }
    } catch {
      // Best-effort
    }
    return libraries;
  }

  /**
   * Snapshots the current board, FQBN options, installed platform + 3rd-party URL,
   * used libraries (from last build or `#include` scan), programmer, and monitor
   * settings into `<sketchDir>/sketch.yaml`.
   */
  async snapshotCurrentEnvironment(
    sketchDirOverride?: string
  ): Promise<string | null> {
    const sketchDir = sketchDirOverride ?? (await resolveActiveSketchDir({}));
    if (!sketchDir) {
      await vscode.window.showErrorMessage(
        "No active Arduino sketch found to snapshot."
      );
      return null;
    }

    const selection = this.deps.boardSelector.getSelection();
    if (!selection.fqbn) {
      await vscode.window.showWarningMessage(
        "Select a board first so it can be recorded in sketch.yaml."
      );
      return null;
    }

    const existing = await readSketchYaml(sketchDir);
    const defaultProfileName =
      existing?.doc.defaultProfile ??
      stripFqbnOptions(selection.fqbn).split(":").pop() ??
      "default";

    const profileName = await vscode.window.showInputBox({
      prompt: "Profile name in sketch.yaml",
      value: defaultProfileName,
      placeHolder: "e.g., default, prod-esp32s3, proto-uno",
    });
    if (!profileName?.trim()) {
      return null;
    }

    const trimmedProfile = profileName.trim();
    const fullFqbn = this.deps.configStore.getFqbnWithOptions(selection.fqbn);
    const baseFqbn = stripFqbnOptions(fullFqbn);
    const programmer = this.deps.configStore.getProgrammer(baseFqbn);
    const platforms = await this.collectSnapshotPlatforms(baseFqbn);
    const libraries = await this.collectSnapshotLibraries(sketchDir);

    const doc: SketchYamlDocument = existing?.doc ?? { profiles: {} };
    doc.defaultProfile = trimmedProfile;
    doc.defaultFqbn = fullFqbn;
    if (programmer) {
      doc.defaultProgrammer = programmer;
    }
    doc.defaultPortConfig = {
      baudrate: String(this.deps.settings.monitorBaudRate),
    };
    doc.profiles[trimmedProfile] = {
      name: trimmedProfile,
      fqbn: fullFqbn,
      programmer,
      portConfig: {
        baudrate: String(this.deps.settings.monitorBaudRate),
      },
      platforms,
      libraries,
    };

    const writtenPath = await writeSketchYaml(sketchDir, doc);

    try {
      await this.deps.client.setSketchDefaults({
        sketchPath: sketchDir,
        defaultFqbn: fullFqbn,
        defaultProgrammer: programmer,
      });
    } catch {
      // File already written directly
    }

    this.activeProfileBySketch[path.resolve(sketchDir)] = trimmedProfile;
    await this.deps.workspaceState?.update(
      ACTIVE_PROFILE_MAP_KEY,
      this.activeProfileBySketch
    );
    await this.auditSketch(sketchDir, trimmedProfile);

    this.deps.outputChannel.appendLine(
      `[Environment] Saved profile "${trimmedProfile}" to ${writtenPath}`
    );
    await vscode.window.showInformationMessage(
      `Saved environment profile "${trimmedProfile}" to sketch.yaml (${platforms.length} platform, ${libraries.length} libraries).`
    );
    return writtenPath;
  }

  /**
   * Opens a QuickPick to switch active `sketch.yaml` build profiles or snapshot a new one.
   */
  async selectProfile(sketchDirOverride?: string): Promise<void> {
    const sketchDir = sketchDirOverride ?? (await resolveActiveSketchDir({}));
    if (!sketchDir) {
      await vscode.window.showInformationMessage(
        "Open an Arduino sketch first to select a build profile."
      );
      return;
    }

    const manifest = await readSketchYaml(sketchDir);
    const profiles = Object.values(manifest?.doc.profiles ?? {});
    const current =
      this.activeProfileBySketch[path.resolve(sketchDir)] ??
      manifest?.doc.defaultProfile;

    interface ProfilePick extends vscode.QuickPickItem {
      action?: "snapshot" | "check" | "global";
      profileName?: string;
    }

    const items: ProfilePick[] = profiles.map((p) => ({
      label: `${p.name === current ? "$(check) " : "$(layers) "}${p.name}`,
      description: p.fqbn ?? "",
      detail: `${p.platforms.length} platform(s), ${p.libraries.length} library(ies)`,
      profileName: p.name,
    }));

    items.push({
      label: `${current === "__global__" ? "$(check) " : "$(globe) "}Global Environment (No Profile)`,
      description: "Use globally installed cores and libraries",
      action: "global",
    });

    items.push({ label: "", kind: vscode.QuickPickItemKind.Separator });
    items.push({
      label: "$(save-all) Save Current Environment to sketch.yaml...",
      description: "Snapshot board, options, platform & libraries",
      action: "snapshot",
    });
    if (manifest) {
      items.push({
        label: "$(sync) Check & Sync Project Environment",
        description: "Audit missing dependencies and install",
        action: "check",
      });
    }

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: `Select build profile for ${path.basename(sketchDir)}`,
    });

    if (!picked) {
      return;
    }

    if (picked.action === "snapshot") {
      await this.snapshotCurrentEnvironment(sketchDir);
      return;
    }
    if (picked.action === "check") {
      await this.checkAndNotify(sketchDir, { force: true });
      return;
    }

    const chosenName =
      picked.action === "global" ? "__global__" : (picked.profileName ?? "");
    this.activeProfileBySketch[path.resolve(sketchDir)] = chosenName;
    await this.deps.workspaceState?.update(
      ACTIVE_PROFILE_MAP_KEY,
      this.activeProfileBySketch
    );

    if (chosenName !== "__global__") {
      try {
        await this.deps.client.initInstance(undefined, {
          profile: chosenName,
          sketchPath: sketchDir,
        });
      } catch {
        // Fallback to standard instance if profile references uninstalled items
      }
    }

    await this.checkAndNotify(sketchDir);
  }

  /**
   * Records a newly installed library into the active sketch's `sketch.yaml`
   * when `arduinoUnified.environment.autoRecordDependencies` allows it.
   */
  async recordLibraryIfConfigured(
    libraryName: string,
    version?: string
  ): Promise<void> {
    const mode = this.deps.settings.environmentAutoRecordDependencies;
    if (mode === "never") {
      return;
    }

    const sketchDir = await resolveActiveSketchDir({});
    if (!sketchDir) {
      return;
    }
    const manifest = await readSketchYaml(sketchDir);
    if (!manifest) {
      return;
    }

    const profile = this.resolveProfile(sketchDir, manifest.doc);
    if (!profile) {
      return;
    }

    const alreadyPresent = profile.libraries.some(
      (l) =>
        l.kind === "index" &&
        l.name.toLowerCase() === libraryName.toLowerCase() &&
        (!version || l.version === version)
    );
    if (alreadyPresent) {
      return;
    }

    if (mode === "prompt") {
      const choice = await vscode.window.showInformationMessage(
        `Add "${libraryName}" to sketch.yaml profile "${profile.name}"?`,
        "Add to sketch.yaml",
        "Skip"
      );
      if (choice !== "Add to sketch.yaml") {
        return;
      }
    }

    profile.libraries = profile.libraries.filter(
      (l) =>
        !(
          l.kind === "index" &&
          l.name.toLowerCase() === libraryName.toLowerCase()
        )
    );
    profile.libraries.push({ kind: "index", name: libraryName, version });
    await writeSketchYaml(sketchDir, manifest.doc);
    await this.auditSketch(sketchDir, profile.name);
  }

  private publishAudit(audit: EnvironmentAuditResult): void {
    this.lastAudit = audit;
    const summaryText =
      audit.missingItems.length > 0
        ? formatMissingItemsSummary(audit.missingItems)
        : undefined;

    this.deps.stateStore.setEnvironmentState({
      hasManifest: audit.hasManifest,
      manifestPath: audit.manifestPath,
      sketchDir: audit.sketchDir,
      activeProfile: audit.activeProfile,
      missingCount: audit.missingItems.length,
      synced: audit.synced,
      summary: summaryText,
    });

    this.updateStatusBar(audit, summaryText);
    this._onDidChangeAudit.fire(audit);
  }

  private updateStatusBar(
    audit: EnvironmentAuditResult,
    summaryText?: string
  ): void {
    if (!audit.hasManifest) {
      this.statusBarItem.hide();
      return;
    }
    const profileLabel = audit.activeProfile ?? "sketch.yaml";
    if (audit.missingItems.length > 0) {
      this.statusBarItem.text = `$(warning) ${profileLabel} (${audit.missingItems.length} missing)`;
      this.statusBarItem.tooltip = `Missing project items: ${summaryText}\nClick to sync or switch profile.`;
      this.statusBarItem.backgroundColor = new vscode.ThemeColor(
        "statusBarItem.warningBackground"
      );
    } else {
      this.statusBarItem.text = `$(layers) ${profileLabel}`;
      this.statusBarItem.tooltip = `Active sketch.yaml profile: ${profileLabel} (synced)`;
      this.statusBarItem.backgroundColor = undefined;
    }
    this.statusBarItem.show();
  }

  dispose(): void {
    this._onDidChangeAudit.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
