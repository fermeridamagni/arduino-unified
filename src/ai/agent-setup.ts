import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  getStableBridgePath,
  syncStableBridgeScript,
} from "./mcp-session-registry";

export type AgentTargetId =
  | "claude-code"
  | "cursor"
  | "codex"
  | "vscode-copilot"
  | "antigravity-gemini"
  | "universal-skill";

export type AgentSetupScope = "workspace" | "global";
export type AgentSetupComponents = "both" | "mcp-only" | "skill-only";

export type AgentConfigFormat =
  | "json-mcpServers"
  | "json-vscodeServers"
  | "toml-codex"
  | "clipboard-only";

export interface AgentTargetSpec {
  configFormat: AgentConfigFormat;
  description: string;
  globalMcpPath?: string;
  globalSkillPath: string;
  id: AgentTargetId;
  label: string;
  workspaceMcpPath?: string;
  workspaceSkillPath: string;
}

export interface AgentSetupReport {
  clipboardSnippet?: string;
  errors: Array<{ message: string; target: AgentTargetId }>;
  writtenConfigs: string[];
  writtenSkillDirs: string[];
}

export const MCP_SERVER_KEY = "arduino-unified";
export const SKILL_DIR_NAME = "arduino-unified";

const TOML_SECTION_HEADER_REGEX = /^\s*\[[^\]]+\]\s*(?:#.*)?$/;

/**
 * Supported AI coding agents and their canonical MCP configuration & Agent Skills paths.
 */
export const AGENT_TARGETS: readonly AgentTargetSpec[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    description: ".mcp.json / ~/.claude.json + .claude/skills/arduino-unified",
    configFormat: "json-mcpServers",
    workspaceMcpPath: ".mcp.json",
    globalMcpPath: ".claude.json",
    workspaceSkillPath: path.join(".claude", "skills", SKILL_DIR_NAME),
    globalSkillPath: path.join(".claude", "skills", SKILL_DIR_NAME),
  },
  {
    id: "cursor",
    label: "Cursor",
    description:
      ".cursor/mcp.json / ~/.cursor/mcp.json + .cursor/skills/arduino-unified",
    configFormat: "json-mcpServers",
    workspaceMcpPath: path.join(".cursor", "mcp.json"),
    globalMcpPath: path.join(".cursor", "mcp.json"),
    workspaceSkillPath: path.join(".cursor", "skills", SKILL_DIR_NAME),
    globalSkillPath: path.join(".cursor", "skills", SKILL_DIR_NAME),
  },
  {
    id: "codex",
    label: "OpenAI Codex CLI",
    description:
      ".codex/config.toml / ~/.codex/config.toml + .agents/skills/arduino-unified",
    configFormat: "toml-codex",
    workspaceMcpPath: path.join(".codex", "config.toml"),
    globalMcpPath: path.join(".codex", "config.toml"),
    workspaceSkillPath: path.join(".agents", "skills", SKILL_DIR_NAME),
    globalSkillPath: path.join(".agents", "skills", SKILL_DIR_NAME),
  },
  {
    id: "vscode-copilot",
    label: "VS Code / GitHub Copilot",
    description:
      ".vscode/mcp.json + .github/skills/arduino-unified (auto-registered natively too)",
    configFormat: "json-vscodeServers",
    workspaceMcpPath: path.join(".vscode", "mcp.json"),
    workspaceSkillPath: path.join(".github", "skills", SKILL_DIR_NAME),
    globalSkillPath: path.join(".agents", "skills", SKILL_DIR_NAME),
  },
  {
    id: "antigravity-gemini",
    label: "Antigravity / Gemini CLI",
    description:
      ".gemini/settings.json / ~/.gemini/settings.json + .agents/skills/arduino-unified",
    configFormat: "json-mcpServers",
    workspaceMcpPath: path.join(".gemini", "settings.json"),
    globalMcpPath: path.join(".gemini", "settings.json"),
    workspaceSkillPath: path.join(".agents", "skills", SKILL_DIR_NAME),
    globalSkillPath: path.join(".agents", "skills", SKILL_DIR_NAME),
  },
  {
    id: "universal-skill",
    label: "Other Agents (Windsurf, Cline, Roo, OpenCode)",
    description:
      "Installs .agents/skills/arduino-unified + copies stdio MCP JSON snippet",
    configFormat: "clipboard-only",
    workspaceSkillPath: path.join(".agents", "skills", SKILL_DIR_NAME),
    globalSkillPath: path.join(".agents", "skills", SKILL_DIR_NAME),
  },
];

/**
 * Builds the stdio MCP server configuration block pointing at the stable bridge script.
 */
export function buildStdioServerEntry(
  bridgePath: string,
  format: "json-mcpServers" | "json-vscodeServers"
): Record<string, unknown> {
  if (format === "json-vscodeServers") {
    return {
      type: "stdio",
      command: "node",
      args: [bridgePath],
    };
  }
  return {
    command: "node",
    args: [bridgePath],
  };
}

/**
 * Formats a ready-to-paste generic `mcpServers` stdio JSON snippet for external agents.
 */
export function formatGenericStdioSnippet(bridgePath: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        [MCP_SERVER_KEY]: buildStdioServerEntry(bridgePath, "json-mcpServers"),
      },
    },
    null,
    2
  );
}

/**
 * Non-destructively merges an MCP server definition into an existing JSON config file.
 * Throws a clear error if the existing file contains invalid JSON so user configs are never clobbered.
 */
export function mergeJsonMcpConfig(
  existingText: string | undefined,
  rootKey: "mcpServers" | "servers",
  serverName: string,
  entry: Record<string, unknown>
): string {
  let parsed: Record<string, unknown> = {};

  if (existingText && existingText.trim().length > 0) {
    let candidate: unknown;
    try {
      candidate = JSON.parse(existingText);
    } catch (error) {
      throw new Error(
        `Existing JSON configuration is malformed and was not modified: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      throw new Error(
        "Existing JSON configuration root must be a JSON object."
      );
    }
    parsed = { ...(candidate as Record<string, unknown>) };
  }

  const existingSection = parsed[rootKey];
  if (
    existingSection !== undefined &&
    (typeof existingSection !== "object" ||
      existingSection === null ||
      Array.isArray(existingSection))
  ) {
    throw new Error(
      `Existing "${rootKey}" property is not an object and was not modified.`
    );
  }

  const mergedSection: Record<string, unknown> = {
    ...((existingSection as Record<string, unknown> | undefined) ?? {}),
    [serverName]: entry,
  };

  parsed[rootKey] = mergedSection;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

function isTargetCodexHeader(line: string, serverName: string): boolean {
  const trimmed = line.trim();
  const bare = `[mcp_servers.${serverName}]`;
  const quoted = `[mcp_servers."${serverName}"]`;
  return (
    trimmed === bare ||
    trimmed === quoted ||
    trimmed.startsWith(`${bare} `) ||
    trimmed.startsWith(`${bare}#`) ||
    trimmed.startsWith(`${quoted} `) ||
    trimmed.startsWith(`${quoted}#`)
  );
}

/**
 * Non-destructively upserts a `[mcp_servers.<name>]` table in an OpenAI Codex `config.toml` file.
 * Preserves all unrelated TOML tables, keys, and comments.
 */
export function upsertCodexTomlMcpConfig(
  existingText: string | undefined,
  serverName: string,
  command: string,
  args: readonly string[]
): string {
  const encodedArgs = args.map((item) => JSON.stringify(item)).join(", ");
  const blockLines = [
    `[mcp_servers.${serverName}]`,
    `command = ${JSON.stringify(command)}`,
    `args = [${encodedArgs}]`,
  ];

  if (!existingText || existingText.trim().length === 0) {
    return `${blockLines.join("\n")}\n`;
  }

  const lines = existingText.split(/\r?\n/);
  let startIdx = -1;
  let endIdx = lines.length;

  for (let i = 0; i < lines.length; i++) {
    if (isTargetCodexHeader(lines[i], serverName)) {
      startIdx = i;
      endIdx = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        if (TOML_SECTION_HEADER_REGEX.test(lines[j])) {
          endIdx = j;
          break;
        }
      }
      break;
    }
  }

  if (startIdx >= 0) {
    // Preserve a trailing blank line before the next TOML table if present
    const hasTrailingSection = endIdx < lines.length;
    const replacement = hasTrailingSection ? [...blockLines, ""] : blockLines;
    const updated = [
      ...lines.slice(0, startIdx),
      ...replacement,
      ...lines.slice(endIdx),
    ];
    return `${updated.join("\n").replace(/\n*$/, "")}\n`;
  }

  const trimmedExisting = existingText.replace(/\s+$/, "");
  return `${trimmedExisting}\n\n${blockLines.join("\n")}\n`;
}

/**
 * Recursively installs the bundled Agent Skill (`SKILL.md` + `references/`) into a target directory.
 */
export function installAgentSkillFiles(
  sourceSkillDir: string,
  targetSkillDir: string
): string[] {
  if (!fs.existsSync(sourceSkillDir)) {
    throw new Error(`Bundled skill directory not found: ${sourceSkillDir}`);
  }

  const written: string[] = [];
  const copyRecursive = (srcDir: string, destDir: string): void => {
    fs.mkdirSync(destDir, { recursive: true });
    const entries = fs.readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      const srcPath = path.join(srcDir, entry.name);
      const destPath = path.join(destDir, entry.name);
      if (entry.isDirectory()) {
        copyRecursive(srcPath, destPath);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, destPath);
        written.push(destPath);
      }
    }
  };

  copyRecursive(sourceSkillDir, targetSkillDir);
  return written;
}

function resolveTargetPaths(
  spec: AgentTargetSpec,
  scope: AgentSetupScope,
  workspaceRoot: string | undefined,
  homeDir: string
): { mcpPath?: string; skillPath: string } {
  if (scope === "workspace") {
    if (!workspaceRoot) {
      throw new Error(
        "Open a workspace folder first to install workspace configs."
      );
    }
    return {
      mcpPath: spec.workspaceMcpPath
        ? path.join(workspaceRoot, spec.workspaceMcpPath)
        : undefined,
      skillPath: path.join(workspaceRoot, spec.workspaceSkillPath),
    };
  }

  return {
    mcpPath: spec.globalMcpPath
      ? path.join(homeDir, spec.globalMcpPath)
      : undefined,
    skillPath: path.join(homeDir, spec.globalSkillPath),
  };
}

function writeMcpConfigForTarget(
  spec: AgentTargetSpec,
  mcpPath: string,
  bridgePath: string
): void {
  const existing = fs.existsSync(mcpPath)
    ? fs.readFileSync(mcpPath, "utf8")
    : undefined;

  let nextContent: string;
  if (spec.configFormat === "toml-codex") {
    nextContent = upsertCodexTomlMcpConfig(existing, MCP_SERVER_KEY, "node", [
      bridgePath,
    ]);
  } else if (spec.configFormat === "json-vscodeServers") {
    nextContent = mergeJsonMcpConfig(
      existing,
      "servers",
      MCP_SERVER_KEY,
      buildStdioServerEntry(bridgePath, "json-vscodeServers")
    );
  } else {
    nextContent = mergeJsonMcpConfig(
      existing,
      "mcpServers",
      MCP_SERVER_KEY,
      buildStdioServerEntry(bridgePath, "json-mcpServers")
    );
  }

  fs.mkdirSync(path.dirname(mcpPath), { recursive: true });
  fs.writeFileSync(mcpPath, nextContent, "utf8");
}

/**
 * Executes MCP configuration and/or Agent Skill installation for the requested targets.
 * Pure filesystem logic separated from VS Code QuickPick UI for deterministic testing.
 */
export function applyAgentSetup(options: {
  bridgePath: string;
  components: AgentSetupComponents;
  homeDir?: string;
  scope: AgentSetupScope;
  sourceSkillDir: string;
  targets: readonly AgentTargetId[];
  workspaceRoot?: string;
}): AgentSetupReport {
  const homeDir = options.homeDir ?? os.homedir();
  const report: AgentSetupReport = {
    writtenConfigs: [],
    writtenSkillDirs: [],
    errors: [],
  };
  const installedSkillDirs = new Set<string>();
  const writtenConfigPaths = new Set<string>();

  const includeMcp =
    options.components === "both" || options.components === "mcp-only";
  const includeSkill =
    options.components === "both" || options.components === "skill-only";

  for (const targetId of options.targets) {
    const spec = AGENT_TARGETS.find((item) => item.id === targetId);
    if (!spec) {
      continue;
    }

    try {
      const resolved = resolveTargetPaths(
        spec,
        options.scope,
        options.workspaceRoot,
        homeDir
      );

      if (includeMcp) {
        if (spec.configFormat === "clipboard-only") {
          report.clipboardSnippet = formatGenericStdioSnippet(
            options.bridgePath
          );
        } else if (
          resolved.mcpPath &&
          !writtenConfigPaths.has(resolved.mcpPath)
        ) {
          writeMcpConfigForTarget(spec, resolved.mcpPath, options.bridgePath);
          writtenConfigPaths.add(resolved.mcpPath);
          report.writtenConfigs.push(resolved.mcpPath);
        }
      }

      if (includeSkill && !installedSkillDirs.has(resolved.skillPath)) {
        installAgentSkillFiles(options.sourceSkillDir, resolved.skillPath);
        installedSkillDirs.add(resolved.skillPath);
        report.writtenSkillDirs.push(resolved.skillPath);
      }
    } catch (error) {
      report.errors.push({
        target: targetId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return report;
}

/**
 * Ensures `~/.arduino-unified/mcp-bridge.js` is synced from the installed extension bundle.
 */
export function ensureStableBridgeSynced(
  extensionPath: string,
  homeDirOverride?: string
): string {
  const sourceBridge = path.join(extensionPath, "dist", "mcp-bridge.js");
  const targetBridge = getStableBridgePath(homeDirOverride);
  if (fs.existsSync(sourceBridge)) {
    syncStableBridgeScript(sourceBridge, targetBridge);
  }
  return targetBridge;
}

/**
 * Interactive VS Code wizard for one-click multi-agent MCP & Agent Skill setup.
 */
export async function runConfigureAiAgentsWizard(
  context: vscode.ExtensionContext,
  outputChannel: vscode.OutputChannel
): Promise<void> {
  const bridgePath = ensureStableBridgeSynced(context.extensionPath);
  const sourceSkillDir = path.join(
    context.extensionPath,
    "skills",
    SKILL_DIR_NAME
  );

  const selectedTargets = await vscode.window.showQuickPick(
    AGENT_TARGETS.map((target) => ({
      label: target.label,
      description: target.description,
      picked: target.id === "claude-code" || target.id === "cursor",
      targetId: target.id,
    })),
    {
      canPickMany: true,
      title: "Configure AI Agents for Arduino Unified (1/3)",
      placeHolder: "Select the AI coding agents you want to configure",
    }
  );

  if (!selectedTargets || selectedTargets.length === 0) {
    return;
  }

  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const scopeOptions: Array<{
    description: string;
    label: string;
    scope: AgentSetupScope;
  }> = [];

  if (workspaceRoot) {
    scopeOptions.push({
      label: "$(folder) Workspace (Recommended)",
      description: `Install inside ${path.basename(workspaceRoot)}`,
      scope: "workspace",
    });
  }
  scopeOptions.push({
    label: "$(home) Global (User Profile)",
    description: "Available across all Arduino sketches on this machine",
    scope: "global",
  });

  const selectedScope = await vscode.window.showQuickPick(scopeOptions, {
    title: "Configure AI Agents for Arduino Unified (2/3)",
    placeHolder: "Choose where to write MCP configs and skills",
  });

  if (!selectedScope) {
    return;
  }

  const selectedComponents = await vscode.window.showQuickPick(
    [
      {
        label: "$(sparkle) MCP Server + Agent Skill (Recommended)",
        description:
          "Configure persistent stdio MCP bridge and install SKILL.md",
        components: "both" as AgentSetupComponents,
      },
      {
        label: "$(plug) MCP Server Config Only",
        description: "Write MCP server entries without installing SKILL.md",
        components: "mcp-only" as AgentSetupComponents,
      },
      {
        label: "$(book) Agent Skill Only (SKILL.md)",
        description: "Install portable arduino-unified skill files only",
        components: "skill-only" as AgentSetupComponents,
      },
    ],
    {
      title: "Configure AI Agents for Arduino Unified (3/3)",
      placeHolder: "Choose what to install",
    }
  );

  if (!selectedComponents) {
    return;
  }

  const report = applyAgentSetup({
    targets: selectedTargets.map((item) => item.targetId),
    scope: selectedScope.scope,
    components: selectedComponents.components,
    bridgePath,
    sourceSkillDir,
    workspaceRoot,
  });

  if (report.clipboardSnippet) {
    await vscode.env.clipboard?.writeText(report.clipboardSnippet);
  }

  outputChannel.appendLine("[AI Agents] Setup complete:");
  for (const cfg of report.writtenConfigs) {
    outputChannel.appendLine(`  • MCP config updated: ${cfg}`);
  }
  for (const dir of report.writtenSkillDirs) {
    outputChannel.appendLine(`  • Agent Skill installed: ${dir}`);
  }
  for (const err of report.errors) {
    outputChannel.appendLine(`  • Error (${err.target}): ${err.message}`);
  }

  if (report.errors.length > 0) {
    await vscode.window
      .showWarningMessage(
        `Arduino Unified AI setup finished with ${report.errors.length} issue(s). See Output channel for details.`,
        "Show Output"
      )
      .then((choice) => {
        if (choice === "Show Output") {
          outputChannel.show();
        }
      });
    return;
  }

  const summaryParts: string[] = [];
  if (report.writtenConfigs.length > 0) {
    summaryParts.push(`${report.writtenConfigs.length} MCP config(s)`);
  }
  if (report.writtenSkillDirs.length > 0) {
    summaryParts.push(`${report.writtenSkillDirs.length} skill folder(s)`);
  }
  if (report.clipboardSnippet) {
    summaryParts.push("copied generic stdio MCP snippet");
  }

  const summary =
    summaryParts.length > 0
      ? `Configured ${summaryParts.join(", ")} using persistent bridge (${bridgePath}).`
      : "No files were modified.";

  const actions: string[] = [];
  if (report.writtenConfigs[0]) {
    actions.push("Open Config");
  }
  if (report.writtenSkillDirs[0]) {
    actions.push("Open Skill");
  }

  const choice = await vscode.window.showInformationMessage(
    summary,
    ...actions
  );
  if (choice === "Open Config" && report.writtenConfigs[0]) {
    const doc = await vscode.workspace.openTextDocument(
      report.writtenConfigs[0]
    );
    await vscode.window.showTextDocument(doc);
  } else if (choice === "Open Skill" && report.writtenSkillDirs[0]) {
    const doc = await vscode.workspace.openTextDocument(
      path.join(report.writtenSkillDirs[0], "SKILL.md")
    );
    await vscode.window.showTextDocument(doc);
  }
}
