#!/usr/bin/env bun

/**
 * Generates release draft artifacts from Git history so release owners can review
 * a detailed summary and categorized changes before mutating repository state.
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  ensureDirectory,
  getPackageVersion,
  parseArgs,
  runCommand,
  runCommandOptional,
} from "./lib";

interface CommitRecord {
  author: string;
  body: string;
  breaking: boolean;
  date: string;
  files: string[];
  scope: string | null;
  sha: string;
  shortSha: string;
  subject: string;
  type: CommitType;
}

type CommitType =
  | "feat"
  | "fix"
  | "perf"
  | "refactor"
  | "docs"
  | "test"
  | "build"
  | "ci"
  | "chore"
  | "other";

type SummarySource = "inline" | "file" | "cached" | "fallback" | "none";

interface DraftMeta {
  lastTag: string | null;
  title: string;
  toRef: string;
  version: string;
}

interface ResolvedSummary {
  content: string | undefined;
  source: SummarySource;
  summaryPath: string | null;
}

const recordDelimiter = "\u001e";
const fieldDelimiter = "\u001f";
const newlinePattern = /\r?\n/;
const changelogHeadingPattern = /^#\s*changelog\s*$/i;
const conventionalCommitPattern = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s+(.+)$/;
const breakingChangeBodyPattern = /^BREAKING[ -]CHANGE:\s*(.+)?$/m;
const leadingSummaryHeadingPattern = /^#{1,3}\s+summary\s*$/i;
const markdownHeadingPattern = /^(#{1,6})(\s+.*)$/;
const fencedCodePattern = /^(`{3,}|~{3,})/;

const commitTypeLabels: Record<CommitType, string> = {
  feat: "Features",
  fix: "Fixes",
  perf: "Performance",
  refactor: "Refactors",
  docs: "Documentation",
  test: "Tests",
  build: "Build",
  ci: "CI",
  chore: "Chores",
  other: "Other Changes",
};

const commitTypeSingularLabels: Record<CommitType, string> = {
  feat: "feature",
  fix: "bug fix",
  perf: "performance improvement",
  refactor: "refactor",
  docs: "documentation update",
  test: "test update",
  build: "build update",
  ci: "CI update",
  chore: "chore",
  other: "other change",
};

const commitTypePluralLabels: Record<CommitType, string> = {
  feat: "features",
  fix: "bug fixes",
  perf: "performance improvements",
  refactor: "refactors",
  docs: "documentation updates",
  test: "test updates",
  build: "build updates",
  ci: "CI updates",
  chore: "chores",
  other: "other changes",
};

const orderedCommitTypes: CommitType[] = [
  "feat",
  "fix",
  "perf",
  "refactor",
  "docs",
  "test",
  "build",
  "ci",
  "chore",
  "other",
];

const isKnownCommitType = (value: string): value is CommitType =>
  value === "feat" ||
  value === "fix" ||
  value === "perf" ||
  value === "refactor" ||
  value === "docs" ||
  value === "test" ||
  value === "build" ||
  value === "ci" ||
  value === "chore";

const parseConventionalCommit = (
  subject: string,
  body: string
): {
  breaking: boolean;
  description: string;
  scope: string | null;
  type: CommitType;
} => {
  const matched = subject.match(conventionalCommitPattern);
  const hasBreakingFooter = breakingChangeBodyPattern.test(body);

  if (!matched) {
    return {
      type: "other",
      scope: null,
      breaking: hasBreakingFooter,
      description: subject,
    };
  }

  const parsedType = matched[1];
  const scope = matched[2]?.trim() || null;
  const hasBreakingBang = Boolean(matched[3]);
  const description = matched[4].trim();

  return {
    type: isKnownCommitType(parsedType) ? parsedType : "other",
    scope,
    breaking: hasBreakingBang || hasBreakingFooter,
    description,
  };
};

const getLastTag = (providedTag: string | undefined): string | undefined => {
  if (providedTag) {
    return providedTag;
  }

  return runCommandOptional(["git", "describe", "--tags", "--abbrev=0"]);
};

/**
 * Collects commits and per-commit metadata (body, scope, breaking marker, and
 * touched files) in a single git log invocation so both the script fallback and
 * agent-authored summaries have rich context.
 */
const collectCommits = (
  lastTag: string | undefined,
  toRef: string
): CommitRecord[] => {
  const range = lastTag ? `${lastTag}..${toRef}` : toRef;
  const gitLogOutput = runCommand([
    "git",
    "log",
    range,
    "--date=short",
    "--name-only",
    "--pretty=format:%x1e%H%x1f%s%x1f%b%x1f%an%x1f%ad%x1f",
  ]);

  if (gitLogOutput.length === 0) {
    return [];
  }

  const rawRecords = gitLogOutput
    .split(recordDelimiter)
    .filter((chunk) => chunk.trim().length > 0);

  return rawRecords.map((rawRecord) => {
    const [
      sha = "",
      subject = "",
      rawBody = "",
      author = "",
      date = "",
      rawFiles = "",
    ] = rawRecord.split(fieldDelimiter);

    const body = rawBody.trim();
    const files = [
      ...new Set(
        rawFiles
          .split(newlinePattern)
          .map((filePath) => filePath.trim())
          .filter((filePath) => filePath.length > 0)
      ),
    ];
    const parsed = parseConventionalCommit(subject, body);

    return {
      sha: sha.trim(),
      shortSha: sha.trim().slice(0, 7),
      subject: subject.trim(),
      body,
      author: author.trim(),
      date: date.trim(),
      type: parsed.type,
      scope: parsed.scope,
      breaking: parsed.breaking,
      files,
    };
  });
};

const formatPhraseList = (items: string[]): string => {
  if (items.length === 0) {
    return "";
  }
  if (items.length === 1) {
    return items[0];
  }
  if (items.length === 2) {
    return `${items[0]} and ${items[1]}`;
  }
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
};

const formatCommitHighlight = (commit: CommitRecord): string => {
  const parsed = parseConventionalCommit(commit.subject, commit.body);
  const scopePrefix = parsed.scope ? `**${parsed.scope}**: ` : "";
  return `- ${scopePrefix}${parsed.description} (${commit.shortSha})`;
};

const buildCategoryBreakdown = (commits: CommitRecord[]): string[] => {
  const counts = new Map<CommitType, number>();
  for (const commit of commits) {
    counts.set(commit.type, (counts.get(commit.type) ?? 0) + 1);
  }

  const parts: string[] = [];
  for (const commitType of orderedCommitTypes) {
    const count = counts.get(commitType) ?? 0;
    if (count === 0) {
      continue;
    }
    const label =
      count === 1
        ? commitTypeSingularLabels[commitType]
        : commitTypePluralLabels[commitType];
    parts.push(`${count} ${label}`);
  }

  return parts;
};

const countUniqueTouchedFiles = (commits: CommitRecord[]): number => {
  const touchedFiles = new Set<string>();
  for (const commit of commits) {
    for (const filePath of commit.files) {
      touchedFiles.add(filePath);
    }
  }
  return touchedFiles.size;
};

const buildHighlightLines = (commits: CommitRecord[]): string[] => {
  const priorityCommits = commits.filter(
    (commit) =>
      commit.type === "feat" ||
      commit.type === "perf" ||
      commit.type === "fix" ||
      commit.breaking
  );
  const selected = (
    priorityCommits.length > 0 ? priorityCommits : commits
  ).slice(0, 6);

  if (selected.length === 0) {
    return [];
  }

  return ["", "### Highlights", ...selected.map(formatCommitHighlight)];
};

const buildBreakingChangeLines = (commits: CommitRecord[]): string[] => {
  const breakingCommits = commits.filter((commit) => commit.breaking);
  if (breakingCommits.length === 0) {
    return [];
  }

  const lines = ["", "### Breaking Changes"];
  for (const commit of breakingCommits) {
    const footerMatch = commit.body.match(breakingChangeBodyPattern);
    const footerDetail = footerMatch?.[1]?.trim();
    const suffix = footerDetail ? ` — ${footerDetail}` : "";
    lines.push(`- ${commit.subject} (${commit.shortSha})${suffix}`);
  }
  return lines;
};

/**
 * Generates a deterministic structured summary when no agent-authored summary
 * has been supplied yet, ensuring standalone runs still produce a complete note.
 */
const buildFallbackSummary = (params: {
  lastTag: string | undefined;
  commits: CommitRecord[];
}): string => {
  if (params.commits.length === 0) {
    return "No commits were found in this release range.";
  }

  const breakdownParts = buildCategoryBreakdown(params.commits);
  const touchedFileCount = countUniqueTouchedFiles(params.commits);
  const commitWord = params.commits.length === 1 ? "commit" : "commits";
  const comparison = params.lastTag
    ? `since \`${params.lastTag}\``
    : "from the initial repository history";
  const fileClause =
    touchedFileCount > 0
      ? ` across ${touchedFileCount} ${touchedFileCount === 1 ? "file" : "files"}`
      : "";

  const lines: string[] = [
    `This release includes ${params.commits.length} ${commitWord} ${comparison}, covering ${formatPhraseList(breakdownParts)}${fileClause}.`,
    ...buildHighlightLines(params.commits),
    ...buildBreakingChangeLines(params.commits),
  ];

  return lines.join("\n");
};

const stripLeadingSummaryHeading = (markdown: string): string => {
  const lines = markdown.trim().split(newlinePattern);
  if (lines.length === 0) {
    return "";
  }

  if (!leadingSummaryHeadingPattern.test(lines[0].trim())) {
    return lines.join("\n").trim();
  }

  let startIndex = 1;
  while (startIndex < lines.length && lines[startIndex].trim().length === 0) {
    startIndex += 1;
  }

  return lines.slice(startIndex).join("\n").trim();
};

const isFenceToggle = (
  trimmedLine: string,
  activeFence: string | null
): { nextFence: string | null; toggled: boolean } => {
  const fenceMatch = trimmedLine.match(fencedCodePattern);
  if (!fenceMatch) {
    return { nextFence: activeFence, toggled: false };
  }

  const marker = fenceMatch[1];
  if (activeFence === null) {
    return { nextFence: marker, toggled: true };
  }

  const sameChar = marker[0] === activeFence[0];
  const longEnough = marker.length >= activeFence.length;
  if (sameChar && longEnough) {
    return { nextFence: null, toggled: true };
  }

  return { nextFence: activeFence, toggled: false };
};

const findLowestHeadingLevel = (lines: string[]): number | undefined => {
  let activeFence: string | null = null;
  let lowestLevel: number | undefined;

  for (const line of lines) {
    const fenceState = isFenceToggle(line.trimStart(), activeFence);
    activeFence = fenceState.nextFence;
    if (fenceState.toggled || activeFence !== null) {
      continue;
    }

    const headingMatch = line.match(markdownHeadingPattern);
    if (!headingMatch) {
      continue;
    }

    const level = headingMatch[1].length;
    if (lowestLevel === undefined || level < lowestLevel) {
      lowestLevel = level;
    }
  }

  return lowestLevel;
};

/**
 * Strips any redundant top-level Summary heading and shifts nested headings so
 * the summary fits cleanly under `## Summary` (min level 3) or `### Summary`
 * (min level 4) without altering comments inside fenced code blocks.
 */
const normalizeSummaryMarkdown = (
  rawSummary: string,
  minHeadingLevel: number
): string => {
  const stripped = stripLeadingSummaryHeading(rawSummary);
  if (stripped.length === 0) {
    return "";
  }

  const lines = stripped.split(newlinePattern);
  const lowestLevel = findLowestHeadingLevel(lines);
  if (lowestLevel === undefined || lowestLevel >= minHeadingLevel) {
    return stripped;
  }

  const shift = minHeadingLevel - lowestLevel;
  let activeFence: string | null = null;

  const adjustedLines = lines.map((line) => {
    const fenceState = isFenceToggle(line.trimStart(), activeFence);
    activeFence = fenceState.nextFence;
    if (fenceState.toggled || activeFence !== null) {
      return line;
    }

    const headingMatch = line.match(markdownHeadingPattern);
    if (!headingMatch) {
      return line;
    }

    const nextLevel = Math.min(6, headingMatch[1].length + shift);
    return `${"#".repeat(nextLevel)}${headingMatch[2]}`;
  });

  return adjustedLines.join("\n").trim();
};

const renderCommitSections = (
  commits: CommitRecord[],
  headingLevel: number
): string => {
  if (commits.length === 0) {
    return "_No commits found in this range._";
  }

  const grouped = new Map<CommitType, CommitRecord[]>();
  for (const commitType of orderedCommitTypes) {
    grouped.set(commitType, []);
  }

  for (const commit of commits) {
    grouped.get(commit.type)?.push(commit);
  }

  const headingPrefix = "#".repeat(headingLevel);
  const sections: string[] = [];
  for (const commitType of orderedCommitTypes) {
    const entries = grouped.get(commitType);
    if (!entries || entries.length === 0) {
      continue;
    }

    sections.push(`${headingPrefix} ${commitTypeLabels[commitType]}`);
    for (const entry of entries) {
      sections.push(`- ${entry.subject} (${entry.shortSha})`);
    }
    sections.push("");
  }

  return sections.join("\n").trimEnd();
};

const createReleaseNotes = (params: {
  title: string;
  releaseDate: string;
  lastTag: string | undefined;
  commits: CommitRecord[];
  summary: string | undefined;
}): string => {
  const lines: string[] = [
    `# ${params.title}`,
    "",
    `Release date: ${params.releaseDate}`,
    `Commits included: ${params.commits.length}`,
    params.lastTag
      ? `Previous tag: ${params.lastTag}`
      : "Previous tag: none (full history)",
    "",
  ];

  if (params.summary) {
    const normalizedSummary = normalizeSummaryMarkdown(params.summary, 3);
    if (normalizedSummary.length > 0) {
      lines.push("## Summary", "", normalizedSummary, "");
    }
  }

  lines.push("## Changes", "", renderCommitSections(params.commits, 3), "");

  return lines.join("\n");
};

const createChangelogEntry = (params: {
  title: string;
  releaseDate: string;
  lastTag: string | undefined;
  commits: CommitRecord[];
  summary: string | undefined;
}): { sectionHeading: string; content: string } => {
  const sectionHeading = `## ${params.title} - ${params.releaseDate}`;
  const lines: string[] = [
    sectionHeading,
    "",
    params.lastTag
      ? `Compared to \`${params.lastTag}\``
      : "Compared to the initial repository history",
    "",
  ];

  if (params.summary) {
    const normalizedSummary = normalizeSummaryMarkdown(params.summary, 4);
    if (normalizedSummary.length > 0) {
      lines.push("### Summary", "", normalizedSummary, "");
    }
  }

  lines.push("### Changes", "", renderCommitSections(params.commits, 4), "");

  return {
    sectionHeading,
    content: lines.join("\n"),
  };
};

const readDraftMeta = (outputDir: string): DraftMeta | undefined => {
  const metaPath = join(outputDir, "draft-meta.json");
  if (!existsSync(metaPath)) {
    return;
  }

  try {
    return JSON.parse(readFileSync(metaPath, "utf8")) as DraftMeta;
  } catch {
    return;
  }
};

const persistInlineSummary = (
  outputDir: string,
  defaultSummaryPath: string,
  inlineSummary: string
): ResolvedSummary => {
  const trimmed = inlineSummary.trim();
  if (trimmed.length === 0) {
    throw new Error("--summary cannot be empty.");
  }

  ensureDirectory(outputDir);
  writeFileSync(defaultSummaryPath, `${trimmed}\n`, "utf8");
  return {
    content: trimmed,
    source: "inline",
    summaryPath: defaultSummaryPath,
  };
};

const loadSummaryFile = (
  outputDir: string,
  defaultSummaryPath: string,
  summaryFileArg: string
): ResolvedSummary => {
  if (!existsSync(summaryFileArg)) {
    throw new Error(`Summary file not found at "${summaryFileArg}".`);
  }

  const trimmed = readFileSync(summaryFileArg, "utf8").trim();
  if (trimmed.length === 0) {
    throw new Error(`Summary file "${summaryFileArg}" is empty.`);
  }

  ensureDirectory(outputDir);
  if (resolve(summaryFileArg) !== resolve(defaultSummaryPath)) {
    writeFileSync(defaultSummaryPath, `${trimmed}\n`, "utf8");
  }

  return {
    content: trimmed,
    source: "file",
    summaryPath: defaultSummaryPath,
  };
};

const loadCachedOrCleanStaleSummary = (
  outputDir: string,
  defaultSummaryPath: string,
  version: string,
  title: string
): ResolvedSummary | undefined => {
  const previousMeta = readDraftMeta(outputDir);
  const isSameRelease =
    previousMeta?.version === version && previousMeta?.title === title;

  if (!isSameRelease) {
    if (existsSync(defaultSummaryPath)) {
      rmSync(defaultSummaryPath, { force: true });
    }
    return;
  }

  if (!existsSync(defaultSummaryPath)) {
    return;
  }

  const cached = readFileSync(defaultSummaryPath, "utf8").trim();
  if (cached.length === 0) {
    return;
  }

  return {
    content: cached,
    source: "cached",
    summaryPath: defaultSummaryPath,
  };
};

/**
 * Resolves the summary text according to CLI options and same-version draft
 * state. Cleans up stale `.release/summary.md` files when starting a different
 * version so prior release summaries are never leaked accidentally.
 */
const resolveSummary = (params: {
  outputDir: string;
  version: string;
  title: string;
  lastTag: string | undefined;
  commits: CommitRecord[];
  inlineSummary: string | undefined;
  summaryFileArg: string | undefined;
  noSummary: boolean;
}): ResolvedSummary => {
  const hasExplicitSummary =
    params.inlineSummary !== undefined || params.summaryFileArg !== undefined;

  if (params.noSummary && hasExplicitSummary) {
    throw new Error(
      "Cannot combine --no-summary with --summary or --summary-file."
    );
  }

  if (params.noSummary) {
    return { content: undefined, source: "none", summaryPath: null };
  }

  const defaultSummaryPath = join(params.outputDir, "summary.md");

  if (params.inlineSummary !== undefined) {
    return persistInlineSummary(
      params.outputDir,
      defaultSummaryPath,
      params.inlineSummary
    );
  }

  if (params.summaryFileArg !== undefined) {
    return loadSummaryFile(
      params.outputDir,
      defaultSummaryPath,
      params.summaryFileArg
    );
  }

  const cachedSummary = loadCachedOrCleanStaleSummary(
    params.outputDir,
    defaultSummaryPath,
    params.version,
    params.title
  );
  if (cachedSummary) {
    return cachedSummary;
  }

  return {
    content: buildFallbackSummary({
      lastTag: params.lastTag,
      commits: params.commits,
    }),
    source: "fallback",
    summaryPath: null,
  };
};

const updateChangelog = (
  changelogPath: string,
  sectionHeading: string,
  changelogEntry: string
): void => {
  const normalizedEntry = `${changelogEntry.trim()}\n\n`;
  if (!existsSync(changelogPath)) {
    const created = `# Changelog\n\n${normalizedEntry}`;
    writeFileSync(changelogPath, created, "utf8");
    return;
  }

  const current = readFileSync(changelogPath, "utf8");
  if (current.includes(sectionHeading)) {
    return;
  }

  const lines = current.split(newlinePattern);
  const changelogHeadingIndex = lines.findIndex((line) =>
    changelogHeadingPattern.test(line.trim())
  );

  if (changelogHeadingIndex === -1) {
    const updated = `# Changelog\n\n${normalizedEntry}${current.trimStart()}\n`;
    writeFileSync(changelogPath, updated, "utf8");
    return;
  }

  const before = lines
    .slice(0, changelogHeadingIndex + 1)
    .join("\n")
    .trimEnd();
  const after = lines
    .slice(changelogHeadingIndex + 1)
    .join("\n")
    .trimStart();
  const updated = `${before}\n\n${normalizedEntry}${after ? `${after}\n` : ""}`;
  writeFileSync(changelogPath, updated, "utf8");
};

const main = (): void => {
  const args = parseArgs(process.argv.slice(2));

  const autoVersion = getPackageVersion(process.cwd());
  const version = args.values.get("version") ?? autoVersion;
  if (!version) {
    throw new Error(
      "Version is required. Pass --version or set package.json version."
    );
  }

  const toRef = args.values.get("to-ref") ?? "HEAD";
  const outputDir = args.values.get("output-dir") ?? ".release";
  const changelogPath = args.values.get("changelog-path") ?? "CHANGELOG.md";
  const releaseDate =
    args.values.get("date") ?? new Date().toISOString().slice(0, 10);
  const title = args.values.get("title") ?? `v${version}`;

  const lastTag = getLastTag(args.values.get("from-tag"));
  const commits = collectCommits(lastTag, toRef);
  const resolvedSummary = resolveSummary({
    outputDir,
    version,
    title,
    lastTag,
    commits,
    inlineSummary: args.values.get("summary"),
    summaryFileArg: args.values.get("summary-file"),
    noSummary: args.flags.has("no-summary"),
  });

  const releaseNotes = createReleaseNotes({
    title,
    releaseDate,
    lastTag,
    commits,
    summary: resolvedSummary.content,
  });
  const changelogEntry = createChangelogEntry({
    title,
    releaseDate,
    lastTag,
    commits,
    summary: resolvedSummary.content,
  });

  const draftMeta: DraftMeta = {
    version,
    title,
    lastTag: lastTag ?? null,
    toRef,
  };

  ensureDirectory(outputDir);
  writeFileSync(
    join(outputDir, "commits.json"),
    `${JSON.stringify(commits, null, 2)}\n`,
    "utf8"
  );
  writeFileSync(
    join(outputDir, "draft-meta.json"),
    `${JSON.stringify(draftMeta, null, 2)}\n`,
    "utf8"
  );
  writeFileSync(join(outputDir, "release-notes.md"), releaseNotes, "utf8");
  writeFileSync(
    join(outputDir, "changelog-entry.md"),
    changelogEntry.content,
    "utf8"
  );

  const applyChangelog = args.flags.has("apply-changelog");
  if (applyChangelog) {
    updateChangelog(
      changelogPath,
      changelogEntry.sectionHeading,
      changelogEntry.content
    );
  }

  const breakingChangeCount = commits.filter(
    (commit) => commit.breaking
  ).length;
  const summary = {
    version,
    title,
    lastTag: lastTag ?? null,
    commitCount: commits.length,
    breakingChangeCount,
    summaryIncluded: Boolean(resolvedSummary.content),
    summarySource: resolvedSummary.source,
    summaryPath: resolvedSummary.summaryPath,
    outputDir,
    changelogPath,
    changelogApplied: applyChangelog,
  };

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
};

main();
