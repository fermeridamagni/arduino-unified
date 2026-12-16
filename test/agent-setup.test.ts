import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  applyAgentSetup,
  mergeJsonMcpConfig,
  upsertCodexTomlMcpConfig,
} from "../src/ai/agent-setup";

function resolveRepoRoot(): string {
  const parent = path.resolve(__dirname, "..");
  if (fs.existsSync(path.join(parent, "package.json"))) {
    return parent;
  }
  return path.resolve(__dirname, "..", "..");
}

const REPO_ROOT = resolveRepoRoot();
const SKILL_DIR = path.join(REPO_ROOT, "skills", "arduino-unified");
const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---/;
const REFERENCE_LINK_REGEX = /`?(references\/[a-zA-Z0-9._-]+\.md)`?/g;

suite("Multi-Agent Setup Wizard & Portable Agent Skill Validation", () => {
  test("mergeJsonMcpConfig preserves existing keys and rejects malformed JSON safely", () => {
    const existing = JSON.stringify(
      {
        theme: "dark",
        mcpServers: {
          context7: { command: "npx", args: ["-y", "@upstash/context7-mcp"] },
        },
      },
      null,
      2
    );

    const merged = mergeJsonMcpConfig(
      existing,
      "mcpServers",
      "arduino-unified",
      {
        command: "node",
        args: ["/Users/dev/.arduino-unified/mcp-bridge.js"],
      }
    );

    const parsed = JSON.parse(merged) as {
      mcpServers: Record<string, { args: string[]; command: string }>;
      theme: string;
    };
    assert.strictEqual(parsed.theme, "dark");
    assert.ok(parsed.mcpServers.context7);
    assert.strictEqual(parsed.mcpServers["arduino-unified"].command, "node");
    assert.deepStrictEqual(parsed.mcpServers["arduino-unified"].args, [
      "/Users/dev/.arduino-unified/mcp-bridge.js",
    ]);

    // Must throw without silently wiping corrupt JSON
    assert.throws(() => {
      mergeJsonMcpConfig("{ broken json", "mcpServers", "arduino-unified", {
        command: "node",
      });
    }, /malformed/i);
  });

  test("upsertCodexTomlMcpConfig inserts cleanly and updates idempotently without disturbing other tables", () => {
    const initialToml = [
      'model = "o3"',
      "",
      "[mcp_servers.context7]",
      'command = "npx"',
      'args = ["-y", "@upstash/context7-mcp"]',
      "",
      "[profiles.fast]",
      'model = "gpt-5"',
      "",
    ].join("\n");

    const inserted = upsertCodexTomlMcpConfig(
      initialToml,
      "arduino-unified",
      "node",
      ["/Users/dev/.arduino-unified/mcp-bridge.js"]
    );
    assert.ok(inserted.includes("[mcp_servers.context7]"));
    assert.ok(inserted.includes("[profiles.fast]"));
    assert.ok(inserted.includes("[mcp_servers.arduino-unified]"));
    assert.ok(
      inserted.includes('args = ["/Users/dev/.arduino-unified/mcp-bridge.js"]')
    );

    // Updating an existing table replaces it in place with no duplicates
    const updated = upsertCodexTomlMcpConfig(
      inserted,
      "arduino-unified",
      "node",
      ["/Users/other/.arduino-unified/mcp-bridge.js"]
    );
    const occurrences = updated.match(/\[mcp_servers\.arduino-unified\]/g);
    assert.strictEqual(occurrences?.length, 1);
    assert.ok(
      updated.includes('args = ["/Users/other/.arduino-unified/mcp-bridge.js"]')
    );
    assert.ok(updated.includes("[mcp_servers.context7]"));
    assert.ok(updated.includes("[profiles.fast]"));
  });

  test("applyAgentSetup writes workspace configs and deduplicates shared Agent Skill folders", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arduino-agent-ws-"));
    const bridgePath = path.join(tmpDir, ".arduino-unified", "mcp-bridge.js");

    try {
      const report = applyAgentSetup({
        targets: [
          "claude-code",
          "cursor",
          "codex",
          "vscode-copilot",
          "antigravity-gemini",
          "universal-skill",
        ],
        scope: "workspace",
        components: "both",
        bridgePath,
        sourceSkillDir: SKILL_DIR,
        workspaceRoot: tmpDir,
        homeDir: tmpDir,
      });

      assert.strictEqual(report.errors.length, 0);
      // 5 config files written (Claude, Cursor, Codex, VS Code, Gemini) + clipboard snippet for universal
      assert.strictEqual(report.writtenConfigs.length, 5);
      assert.ok(report.clipboardSnippet?.includes("arduino-unified"));

      // Claude Code (.mcp.json)
      const claudeCfg = JSON.parse(
        fs.readFileSync(path.join(tmpDir, ".mcp.json"), "utf8")
      ) as { mcpServers: Record<string, { args: string[]; command: string }> };
      assert.strictEqual(
        claudeCfg.mcpServers["arduino-unified"].command,
        "node"
      );
      assert.deepStrictEqual(claudeCfg.mcpServers["arduino-unified"].args, [
        bridgePath,
      ]);

      // VS Code (.vscode/mcp.json uses `servers` + `type: "stdio"`)
      const vscodeCfg = JSON.parse(
        fs.readFileSync(path.join(tmpDir, ".vscode", "mcp.json"), "utf8")
      ) as {
        servers: Record<
          string,
          { args: string[]; command: string; type: string }
        >;
      };
      assert.strictEqual(vscodeCfg.servers["arduino-unified"].type, "stdio");

      // Codex (.codex/config.toml)
      const codexToml = fs.readFileSync(
        path.join(tmpDir, ".codex", "config.toml"),
        "utf8"
      );
      assert.ok(codexToml.includes("[mcp_servers.arduino-unified]"));

      // Skill folders deduplicated across Codex / Antigravity / Universal (.agents/skills/arduino-unified)
      // Total unique skill dirs: .claude/skills, .cursor/skills, .agents/skills, .github/skills = 4
      assert.strictEqual(report.writtenSkillDirs.length, 4);
      for (const skillDir of report.writtenSkillDirs) {
        assert.strictEqual(
          fs.existsSync(path.join(skillDir, "SKILL.md")),
          true
        );
        assert.strictEqual(
          fs.existsSync(path.join(skillDir, "references", "mcp-tools.md")),
          true
        );
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("bundled skills/arduino-unified/SKILL.md conforms to Agent Skills standard and package.json contributions", () => {
    const skillPath = path.join(SKILL_DIR, "SKILL.md");
    assert.strictEqual(fs.existsSync(skillPath), true);

    const content = fs.readFileSync(skillPath, "utf8");
    const lines = content.split(/\r?\n/);
    assert.ok(
      lines.length < 500,
      `SKILL.md should stay concise (<500 lines), got ${lines.length}`
    );

    const fmMatch = FRONTMATTER_REGEX.exec(content);
    assert.ok(fmMatch, "SKILL.md must begin with valid YAML frontmatter");
    const frontmatter = fmMatch[1];
    assert.ok(/^name:\s*arduino-unified\s*$/m.test(frontmatter));
    assert.ok(/^description:\s*.{40,}/m.test(frontmatter));

    // Verify every referenced file under references/ exists and is non-empty
    const referencedFiles = new Set<string>();
    for (const match of content.matchAll(REFERENCE_LINK_REGEX)) {
      if (match[1]) {
        referencedFiles.add(match[1]);
      }
    }
    assert.ok(
      referencedFiles.size >= 3,
      "Expected at least 3 modular reference guides linked from SKILL.md"
    );
    for (const relRef of referencedFiles) {
      const absRef = path.join(SKILL_DIR, relRef);
      assert.strictEqual(
        fs.existsSync(absRef),
        true,
        `Missing referenced skill file: ${relRef}`
      );
      assert.ok(
        fs.readFileSync(absRef, "utf8").trim().length > 100,
        `Referenced skill file is unexpectedly short: ${relRef}`
      );
    }

    // Verify package.json declares chatSkills and mcpServerDefinitionProviders properly
    const pkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")
    ) as {
      contributes: {
        chatSkills?: Array<{ path: string }>;
        mcpServerDefinitionProviders?: Array<{ id: string; label: string }>;
      };
    };

    assert.ok(
      pkg.contributes.chatSkills?.some(
        (s) => s.path === "./skills/arduino-unified/SKILL.md"
      )
    );
    assert.ok(
      pkg.contributes.mcpServerDefinitionProviders?.some(
        (p) => p.id === "arduinoUnified.mcpProvider"
      )
    );
  });
});
