import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { BoardSelector } from "../boards/selector";
import type { ArduinoCliConfig } from "../config/cli-config";
import type { LibraryManager } from "../libraries/manager";
import type { ExtensionStateStore } from "../state/extension-state";

export interface ExampleTreeNode {
  children?: ExampleTreeNode[];
  exampleDir?: string;
  icon: string;
  id: string;
  kind: "category" | "group" | "example";
  label: string;
}

/**
 * Recursively finds sketch folders (directories containing a matching `<dirName>.ino`
 * or any `.ino` file) under `rootDir` up to `maxDepth`.
 */
export async function discoverExampleSketches(
  rootDir: string,
  maxDepth = 3
): Promise<ExampleTreeNode[]> {
  if (maxDepth <= 0) {
    return [];
  }

  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: ExampleTreeNode[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) {
      continue;
    }
    const dirPath = path.join(rootDir, entry.name);
    const matchingIno = path.join(dirPath, `${entry.name}.ino`);
    const hasMain = await fs.promises
      .access(matchingIno, fs.constants.F_OK)
      .then(() => true)
      .catch(() => false);

    if (hasMain) {
      results.push({
        id: `ex:${dirPath}`,
        kind: "example",
        label: entry.name,
        exampleDir: dirPath,
        icon: "file-code",
      });
    } else {
      const nested = await discoverExampleSketches(dirPath, maxDepth - 1);
      if (nested.length > 0) {
        results.push({
          id: `grp:${dirPath}`,
          kind: "group",
          label: entry.name,
          icon: "folder",
          children: nested,
        });
      }
    }
  }

  return results.sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * TreeDataProvider for the "Examples" sidebar view, grouped into Built-in,
 * Active Board Platform, and Installed Library examples.
 */
export class ExamplesTreeProvider
  implements vscode.TreeDataProvider<ExampleTreeNode>, vscode.Disposable
{
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<
    ExampleTreeNode | undefined
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly libraryManager: LibraryManager;
  private readonly boardSelector: BoardSelector;
  private readonly cliConfig: ArduinoCliConfig;
  private readonly stateStore: ExtensionStateStore;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    libraryManager: LibraryManager,
    boardSelector: BoardSelector,
    cliConfig: ArduinoCliConfig,
    stateStore: ExtensionStateStore
  ) {
    this.libraryManager = libraryManager;
    this.boardSelector = boardSelector;
    this.cliConfig = cliConfig;
    this.stateStore = stateStore;
    this.disposables.push(
      libraryManager.onDidChangeLibraries(() => this.refresh()),
      boardSelector.onDidChangeSelection(() => this.refresh()),
      stateStore.onDidChangeState((state) => {
        if (state.cli.status === "ready") {
          this.refresh();
        }
      })
    );
  }

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: ExampleTreeNode): vscode.TreeItem {
    const collapsible =
      element.kind === "example"
        ? vscode.TreeItemCollapsibleState.None
        : vscode.TreeItemCollapsibleState.Collapsed;

    const item = new vscode.TreeItem(element.label, collapsible);
    item.iconPath = new vscode.ThemeIcon(element.icon);
    item.contextValue = element.kind;
    if (element.kind === "example" && element.exampleDir) {
      item.tooltip = element.exampleDir;
      item.command = {
        command: "arduinoUnified.openExample",
        title: "Open Example Sketch",
        arguments: [element.exampleDir, element.label],
      };
    }
    return item;
  }

  async getChildren(element?: ExampleTreeNode): Promise<ExampleTreeNode[]> {
    if (!element) {
      return [
        {
          id: "cat:builtin",
          kind: "category",
          label: "Built-in Examples",
          icon: "book",
        },
        {
          id: "cat:platform",
          kind: "category",
          label: "Board Platform Examples",
          icon: "circuit-board",
        },
        {
          id: "cat:libraries",
          kind: "category",
          label: "Installed Library Examples",
          icon: "library",
        },
      ];
    }

    if (element.children) {
      return element.children;
    }

    if (element.id === "cat:builtin") {
      return this.getBuiltinExamples();
    }
    if (element.id === "cat:platform") {
      return this.getPlatformExamples();
    }
    if (element.id === "cat:libraries") {
      return this.getLibraryExamples();
    }
    return [];
  }

  private async getBuiltinExamples(): Promise<ExampleTreeNode[]> {
    const candidates = [
      path.join(this.cliConfig.getDefaultDataDir(), "builtin", "examples"),
      path.join(this.cliConfig.getDefaultSketchbookDir(), "examples"),
    ];
    const items: ExampleTreeNode[] = [];
    for (const dir of candidates) {
      const found = await discoverExampleSketches(dir, 3);
      items.push(...found);
    }
    return items;
  }

  private async getPlatformExamples(): Promise<ExampleTreeNode[]> {
    const fqbn = this.boardSelector.getSelection().fqbn;
    if (!fqbn) {
      return [];
    }
    const [packager, arch] = fqbn.split(":");
    if (!(packager && arch)) {
      return [];
    }
    const archDir = path.join(
      this.cliConfig.getDefaultDataDir(),
      "packages",
      packager,
      "hardware",
      arch
    );

    let versions: fs.Dirent[];
    try {
      versions = await fs.promises.readdir(archDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const versionDir = versions.find((v) => v.isDirectory());
    if (!versionDir) {
      return [];
    }

    const libsDir = path.join(archDir, versionDir.name, "libraries");
    let libDirs: fs.Dirent[];
    try {
      libDirs = await fs.promises.readdir(libsDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const groups: ExampleTreeNode[] = [];
    for (const libEntry of libDirs) {
      if (!libEntry.isDirectory()) {
        continue;
      }
      const exDir = path.join(libsDir, libEntry.name, "examples");
      const found = await discoverExampleSketches(exDir, 3);
      if (found.length > 0) {
        groups.push({
          id: `platlib:${libEntry.name}`,
          kind: "group",
          label: libEntry.name,
          icon: "folder-library",
          children: found,
        });
      }
    }
    return groups.sort((a, b) => a.label.localeCompare(b.label));
  }

  private async getLibraryExamples(): Promise<ExampleTreeNode[]> {
    if (this.stateStore.getState().cli.status !== "ready") {
      return [];
    }
    try {
      const libs = await this.libraryManager.listInstalled();
      const groups: ExampleTreeNode[] = [];
      for (const lib of libs) {
        const examplePaths = lib.examples ?? [];
        if (examplePaths.length === 0) {
          continue;
        }
        const children: ExampleTreeNode[] = examplePaths.map((exPath) => ({
          id: `libex:${exPath}`,
          kind: "example",
          label: path.basename(exPath),
          exampleDir: exPath,
          icon: "file-code",
        }));
        groups.push({
          id: `lib:${lib.name}`,
          kind: "group",
          label: lib.name,
          icon: "library",
          children: children.sort((a, b) => a.label.localeCompare(b.label)),
        });
      }
      return groups.sort((a, b) => a.label.localeCompare(b.label));
    } catch {
      return [];
    }
  }

  dispose(): void {
    this._onDidChangeTreeData.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
