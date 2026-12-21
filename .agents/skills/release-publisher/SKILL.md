---
name: release-publisher
description: Automate releasing packages/apps/products to GitHub repositories. Use this whenever the user asks to release, publish, ship a new version, bump a version, create tags, generate changelog/release notes, or prepare a GitHub Release. Always use this skill for release automation requests, including npm/GitHub Packages/VS Code Marketplace/Open VSX publishing and release workflow setup.
---

# Release Publisher

Use this skill to run an end-to-end release flow with deterministic outputs, a detailed human-readable release summary by default, and explicit user approval before mutating repository state.

## Why this skill exists

Releases often fail or leave users guessing what changed because teams run release tasks manually and publish raw commit logs with no context. This skill standardizes the process so every release has:

1. Commits gathered since the last release/tag (including commit bodies, scopes, breaking flags, and changed files)
2. Draft release notes and changelog content with a detailed structured summary ahead of the categorized changes list (by default)
3. A clear confirmation checkpoint
4. A created tag + GitHub Release
5. Workflow-based publishing (with automatic `release.yml` creation when missing)

## Trigger guidance

Use this skill when users ask for anything related to:

- publish/release/ship/version bump
- changelog generation or release notes drafting
- tagging versions and creating GitHub releases
- release automation via GitHub Actions
- publishing to npm, GitHub Packages, VS Code Marketplace, Open VSX, or another registry

## Required inputs

Collect these before execution:

- `version` (for example: `1.4.0`)
- target registries (for example: `npm,github-packages`)
- release channel (`stable` or `prerelease`)
- whether the user wants a `draft` release first
- optional: whether to omit the detailed summary (default: **included**; only skip when the user explicitly requests changes-only / no summary)

## Release workflow

Follow these steps in order.

### 1) Ensure release workflow exists

Detect whether a release workflow already exists in `.github/workflows/`. If none exists or it needs to be updated for a specific registry, read the corresponding guide in the `guides/` directory of this skill:
- `guides/npm.md` for npm registry
- `guides/github-packages.md` for GitHub Packages
- `guides/vscode-marketplace.md` for VS Code Marketplace
- `guides/open-vsx.md` for Open VSX Registry

Use these guides to create or update `.github/workflows/release.yml`. If the registry requires manual setup from the user (e.g., configuring Trusted Publishing in NPM, setting up Azure DevOps PAT for VS Code Marketplace, claiming a namespace on Open VSX, or adding a scope in `package.json`), you MUST explain these steps to the user clearly.

### 2) Build release draft and detailed summary (default)

#### 2a) Collect commit history

Gather commits since the latest tag/release and generate initial draft artifacts:

```bash
bun run .agents/skills/release-publisher/scripts/prepare-release.ts --version 1.4.0
```

Artifacts written to `.release/`:
- `commits.json` (includes `sha`, `shortSha`, `subject`, `body`, `author`, `date`, `type`, `scope`, `breaking`, and `files`)
- `draft-meta.json` (tracks the current draft version/title so summaries from older releases are never reused accidentally)
- `release-notes.md`
- `changelog-entry.md`

**Important:** Because this step creates a `.release` folder in the project root, ensure that `.release/` or `.release` is added to the repository's `.gitignore` file to avoid pushing it into the remote repository.

#### 2b) Author the detailed summary (included by default)

Raw commit lists force readers to piece together what actually matters in a release. By default, write a detailed, human-readable summary that appears ahead of the categorized changes list in **both** GitHub Release notes (`.release/release-notes.md`) and `CHANGELOG.md` (`.release/changelog-entry.md`).

1. Read `.release/commits.json` thoroughly. When commit subjects or bodies are terse, inspect the relevant commits or diffs (`git show <sha>` / `git diff <lastTag>..HEAD --stat`) so the summary is grounded in what actually changed.
2. Write `.release/summary.md` using this structured overview format (do not include a top-level `## Summary` heading; the script adds it and adjusts heading levels automatically for `CHANGELOG.md`):
   - **Overview paragraph** (2–4 sentences): explain what this release delivers, who it affects, and the main themes or motivation behind the changes.
   - **`### Highlights`**: concise, user-facing bullet points synthesizing the most important features, fixes, and improvements—group related commits together and explain *impact* rather than repeating raw commit subjects verbatim.
   - **`### Breaking Changes` / `### Migration Notes`** (include only when breaking changes or upgrade steps exist): clearly describe what changed and how users should migrate.
3. Regenerate the release drafts with your authored summary:

```bash
bun run .agents/skills/release-publisher/scripts/prepare-release.ts \
  --version 1.4.0 \
  --summary-file .release/summary.md
```

**Opting out:** Only if the user explicitly asks for a changes-only release with no summary, skip writing `.release/summary.md` and run:

```bash
bun run .agents/skills/release-publisher/scripts/prepare-release.ts \
  --version 1.4.0 \
  --no-summary
```

### 3) **Mandatory confirmation checkpoint**

Before mutating files, tags, or GitHub releases:

1. Show the generated release notes and changelog drafts to the user (including the detailed summary and categorized changes list so they can review or refine the wording)
2. Show the planned tag and release title
3. Show whether `release.yml` will be created/updated
4. Ask for explicit confirmation

Do not continue until the user confirms.

### 4) Apply changelog update after approval

Pass the same summary option used for the approved draft so `CHANGELOG.md` matches what the user reviewed:

```bash
bun run .agents/skills/release-publisher/scripts/prepare-release.ts \
  --version 1.4.0 \
  --summary-file .release/summary.md \
  --apply-changelog
```

(If the user opted out of a summary, pass `--no-summary --apply-changelog` instead.)

### 5) Create tag and GitHub release

```bash
bun run .agents/skills/release-publisher/scripts/publish-release.ts \
  --version 1.4.0 \
  --confirm
```

Optional flags:
- `--draft`
- `--prerelease`
- `--tag v1.4.0`
- `--title "v1.4.0"`

## Output format

Respond with this structure:

```markdown
## Release plan
- Version:
- Last tag:
- Commits found:
- Summary: detailed (default) / omitted (--no-summary)
- Registries:
- Workflow status:

## Draft notes
<content from .release/release-notes.md>

## Draft changelog entry
<content from .release/changelog-entry.md>

## Confirmation required
Proceed with changelog + tag + GitHub Release? (yes/no)
```

After completion:

```markdown
## Release complete
- Tag:
- GitHub Release:
- Changelog path:
- Workflow path:
- Publishing trigger:
```

## Safety rules

- Fail fast on command errors; do not silently continue.
- Never create a release without user confirmation.
- Ground every claim in the detailed summary in actual commits or diffs—never invent features, metrics, or breaking changes that are not in the commit history.
- If no previous tag exists, use full commit history and state this clearly.
- Do not edit unrelated files.
