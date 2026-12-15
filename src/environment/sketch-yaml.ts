import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as YAML from "yaml";

/**
 * Platform requirement inside a `sketch.yaml` profile.
 * Format in YAML:
 *   - platform: esp32:esp32 (3.0.7)
 *     platform_index_url: https://...
 */
export interface SketchYamlPlatform {
  id: string;
  platformIndexUrl?: string;
  version?: string;
}

/**
 * Library requirement inside a `sketch.yaml` profile.
 * Supports standard Arduino CLI index/dir entries plus optional git/zip sources.
 */
export type SketchYamlLibrary =
  | { kind: "index"; name: string; version?: string }
  | { kind: "dir"; path: string }
  | { kind: "git"; name?: string; url: string }
  | { kind: "zip"; name?: string; path: string };

/**
 * Single build profile defined under `profiles.<name>` in `sketch.yaml`.
 */
export interface SketchYamlProfile {
  fqbn?: string;
  libraries: SketchYamlLibrary[];
  name: string;
  platforms: SketchYamlPlatform[];
  port?: string;
  portConfig?: Record<string, string>;
  programmer?: string;
  protocol?: string;
}

/**
 * Optional Arduino Unified editor metadata stored under `arduino_unified` in `sketch.yaml`.
 * Ignored gracefully by `arduino-cli` while keeping editor-level setup reproducible.
 */
export interface SketchYamlEditorMetadata {
  boardManagerUrls?: string[];
  lineEnding?: string;
  notes?: string;
}

/**
 * Typed representation of an official Arduino CLI `sketch.yaml` manifest.
 */
export interface SketchYamlDocument {
  defaultFqbn?: string;
  defaultPort?: string;
  defaultPortConfig?: Record<string, string>;
  defaultProfile?: string;
  defaultProgrammer?: string;
  defaultProtocol?: string;
  editorMetadata?: SketchYamlEditorMetadata;
  profiles: Record<string, SketchYamlProfile>;
}

const NAME_VERSION_PATTERN = /^(.+?)\s*\(([^)]+)\)\s*$/;
const INCLUDE_PATTERN =
  /^\s*#\s*include\s*[<"]([^>"]+\.(?:hpp|hxx|hh|h))[>"]/gm;
const SKETCH_SOURCE_EXTS = new Set([
  ".ino",
  ".pde",
  ".h",
  ".hpp",
  ".c",
  ".cpp",
]);

/**
 * Parses an Arduino CLI `"name (version)"` reference string (e.g. `"esp32:esp32 (3.0.7)"`).
 */
export function parseNameAndVersion(spec: string): {
  name: string;
  version?: string;
} {
  const trimmed = spec.trim();
  const match = NAME_VERSION_PATTERN.exec(trimmed);
  if (match) {
    return {
      name: match[1].trim(),
      version: match[2].trim() || undefined,
    };
  }
  return { name: trimmed };
}

/**
 * Formats a name and optional version in standard `sketch.yaml` notation: `"Name (1.2.3)"`.
 */
export function formatNameAndVersion(name: string, version?: string): string {
  return version?.trim() ? `${name.trim()} (${version.trim()})` : name.trim();
}

function parsePortConfig(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (val !== undefined && val !== null) {
      result[key] = String(val);
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function parsePlatformEntry(entry: unknown): SketchYamlPlatform | null {
  if (typeof entry === "string" && entry.trim()) {
    const parsed = parseNameAndVersion(entry);
    return { id: parsed.name, version: parsed.version };
  }
  if (!entry || typeof entry !== "object") {
    return null;
  }
  const obj = entry as Record<string, unknown>;
  const rawPlatform = typeof obj.platform === "string" ? obj.platform : "";
  if (!rawPlatform.trim()) {
    return null;
  }
  const parsed = parseNameAndVersion(rawPlatform);
  const url =
    typeof obj.platform_index_url === "string" && obj.platform_index_url.trim()
      ? obj.platform_index_url.trim()
      : undefined;
  return {
    id: parsed.name,
    version: parsed.version,
    platformIndexUrl: url,
  };
}

function parseLibraryEntry(entry: unknown): SketchYamlLibrary | null {
  if (typeof entry === "string" && entry.trim()) {
    const parsed = parseNameAndVersion(entry);
    return { kind: "index", name: parsed.name, version: parsed.version };
  }
  if (!entry || typeof entry !== "object") {
    return null;
  }
  const obj = entry as Record<string, unknown>;
  if (typeof obj.dir === "string" && obj.dir.trim()) {
    return { kind: "dir", path: obj.dir.trim() };
  }
  if (typeof obj.git === "string" && obj.git.trim()) {
    return {
      kind: "git",
      url: obj.git.trim(),
      name: typeof obj.name === "string" ? obj.name.trim() : undefined,
    };
  }
  if (typeof obj.zip === "string" && obj.zip.trim()) {
    return {
      kind: "zip",
      path: obj.zip.trim(),
      name: typeof obj.name === "string" ? obj.name.trim() : undefined,
    };
  }
  return null;
}

function parseProfileObject(
  name: string,
  raw: Record<string, unknown>
): SketchYamlProfile {
  const platforms: SketchYamlPlatform[] = [];
  if (Array.isArray(raw.platforms)) {
    for (const item of raw.platforms) {
      const parsed = parsePlatformEntry(item);
      if (parsed) {
        platforms.push(parsed);
      }
    }
  }

  const libraries: SketchYamlLibrary[] = [];
  if (Array.isArray(raw.libraries)) {
    for (const item of raw.libraries) {
      const parsed = parseLibraryEntry(item);
      if (parsed) {
        libraries.push(parsed);
      }
    }
  }

  return {
    name,
    fqbn: typeof raw.fqbn === "string" ? raw.fqbn.trim() : undefined,
    programmer:
      typeof raw.programmer === "string" ? raw.programmer.trim() : undefined,
    port: typeof raw.port === "string" ? raw.port.trim() : undefined,
    protocol:
      typeof raw.protocol === "string" ? raw.protocol.trim() : undefined,
    portConfig: parsePortConfig(raw.port_config),
    platforms,
    libraries,
  };
}

/**
 * Parses a `sketch.yaml` string into a typed `SketchYamlDocument`.
 */
export function parseSketchYaml(content: string): SketchYamlDocument {
  const raw = (YAML.parse(content) ?? {}) as Record<string, unknown>;
  const profiles: Record<string, SketchYamlProfile> = {};

  if (
    raw.profiles &&
    typeof raw.profiles === "object" &&
    !Array.isArray(raw.profiles)
  ) {
    for (const [profileName, profileVal] of Object.entries(
      raw.profiles as Record<string, unknown>
    )) {
      if (profileVal && typeof profileVal === "object") {
        profiles[profileName] = parseProfileObject(
          profileName,
          profileVal as Record<string, unknown>
        );
      }
    }
  }

  let editorMetadata: SketchYamlEditorMetadata | undefined;
  const rawMeta = raw.arduino_unified;
  if (rawMeta && typeof rawMeta === "object" && !Array.isArray(rawMeta)) {
    const metaObj = rawMeta as Record<string, unknown>;
    const urls = Array.isArray(metaObj.board_manager_urls)
      ? metaObj.board_manager_urls.filter(
          (u): u is string => typeof u === "string" && u.trim().length > 0
        )
      : undefined;
    editorMetadata = {
      boardManagerUrls: urls,
      lineEnding:
        typeof metaObj.line_ending === "string"
          ? metaObj.line_ending
          : undefined,
      notes: typeof metaObj.notes === "string" ? metaObj.notes : undefined,
    };
  }

  return {
    defaultProfile:
      typeof raw.default_profile === "string"
        ? raw.default_profile.trim()
        : undefined,
    defaultFqbn:
      typeof raw.default_fqbn === "string"
        ? raw.default_fqbn.trim()
        : undefined,
    defaultPort:
      typeof raw.default_port === "string"
        ? raw.default_port.trim()
        : undefined,
    defaultProtocol:
      typeof raw.default_protocol === "string"
        ? raw.default_protocol.trim()
        : undefined,
    defaultProgrammer:
      typeof raw.default_programmer === "string"
        ? raw.default_programmer.trim()
        : undefined,
    defaultPortConfig: parsePortConfig(raw.default_port_config),
    profiles,
    editorMetadata,
  };
}

function serializeLibrary(lib: SketchYamlLibrary): unknown {
  if (lib.kind === "index") {
    return formatNameAndVersion(lib.name, lib.version);
  }
  if (lib.kind === "dir") {
    return { dir: lib.path };
  }
  if (lib.kind === "git") {
    return lib.name ? { git: lib.url, name: lib.name } : { git: lib.url };
  }
  return lib.name ? { zip: lib.path, name: lib.name } : { zip: lib.path };
}

function serializeProfile(p: SketchYamlProfile): Record<string, unknown> {
  const entry: Record<string, unknown> = {};
  if (p.fqbn) {
    entry.fqbn = p.fqbn;
  }
  if (p.programmer) {
    entry.programmer = p.programmer;
  }
  if (p.port) {
    entry.port = p.port;
  }
  if (p.protocol) {
    entry.protocol = p.protocol;
  }
  if (p.portConfig && Object.keys(p.portConfig).length > 0) {
    entry.port_config = p.portConfig;
  }
  if (p.platforms.length > 0) {
    entry.platforms = p.platforms.map((plat) => {
      const item: Record<string, string> = {
        platform: formatNameAndVersion(plat.id, plat.version),
      };
      if (plat.platformIndexUrl) {
        item.platform_index_url = plat.platformIndexUrl;
      }
      return item;
    });
  }
  if (p.libraries.length > 0) {
    entry.libraries = p.libraries.map(serializeLibrary);
  }
  return entry;
}

function serializeEditorMetadata(
  meta: SketchYamlEditorMetadata
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (meta.boardManagerUrls?.length) {
    out.board_manager_urls = meta.boardManagerUrls;
  }
  if (meta.lineEnding) {
    out.line_ending = meta.lineEnding;
  }
  if (meta.notes) {
    out.notes = meta.notes;
  }
  return out;
}

/**
 * Serializes a `SketchYamlDocument` back to clean, `arduino-cli`-compatible YAML.
 */
export function serializeSketchYaml(doc: SketchYamlDocument): string {
  const out: Record<string, unknown> = {};

  if (doc.defaultProfile) {
    out.default_profile = doc.defaultProfile;
  }
  if (doc.defaultFqbn) {
    out.default_fqbn = doc.defaultFqbn;
  }
  if (doc.defaultPort) {
    out.default_port = doc.defaultPort;
  }
  if (doc.defaultProtocol) {
    out.default_protocol = doc.defaultProtocol;
  }
  if (doc.defaultProgrammer) {
    out.default_programmer = doc.defaultProgrammer;
  }
  if (doc.defaultPortConfig && Object.keys(doc.defaultPortConfig).length > 0) {
    out.default_port_config = doc.defaultPortConfig;
  }

  const profileNames = Object.keys(doc.profiles);
  if (profileNames.length > 0) {
    const serializedProfiles: Record<string, unknown> = {};
    for (const name of profileNames) {
      serializedProfiles[name] = serializeProfile(doc.profiles[name]);
    }
    out.profiles = serializedProfiles;
  }

  if (doc.editorMetadata) {
    const meta = serializeEditorMetadata(doc.editorMetadata);
    if (Object.keys(meta).length > 0) {
      out.arduino_unified = meta;
    }
  }

  return YAML.stringify(out, { indent: 2 });
}

/**
 * Reads and parses `<sketchDir>/sketch.yaml` if present.
 */
export async function readSketchYaml(
  sketchDir: string
): Promise<{ doc: SketchYamlDocument; filePath: string; raw: string } | null> {
  const filePath = path.join(sketchDir, "sketch.yaml");
  try {
    const raw = await fs.promises.readFile(filePath, "utf8");
    return {
      filePath,
      raw,
      doc: parseSketchYaml(raw),
    };
  } catch {
    return null;
  }
}

/**
 * Writes `<sketchDir>/sketch.yaml`.
 */
export async function writeSketchYaml(
  sketchDir: string,
  doc: SketchYamlDocument
): Promise<string> {
  const filePath = path.join(sketchDir, "sketch.yaml");
  const content = serializeSketchYaml(doc);
  await fs.promises.writeFile(filePath, content, "utf8");
  return filePath;
}

/**
 * Computes a deterministic hash of the declared environment so snoozed
 * missing-item notifications automatically re-trigger when `sketch.yaml` changes.
 */
export function computeEnvironmentHash(
  doc: SketchYamlDocument,
  activeProfile?: string
): string {
  const payload = JSON.stringify({
    activeProfile: activeProfile ?? doc.defaultProfile ?? "",
    doc,
  });
  return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 16);
}

/**
 * Scans top-level source files inside `sketchDir` for `#include <Header.h>` directives.
 * Used when snapshotting a sketch before its first full compile.
 */
export async function scanSketchIncludes(sketchDir: string): Promise<string[]> {
  const headers = new Set<string>();
  try {
    const entries = await fs.promises.readdir(sketchDir, {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (!entry.isFile()) {
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (!SKETCH_SOURCE_EXTS.has(ext)) {
        continue;
      }
      const content = await fs.promises.readFile(
        path.join(sketchDir, entry.name),
        "utf8"
      );
      INCLUDE_PATTERN.lastIndex = 0;
      let match = INCLUDE_PATTERN.exec(content);
      while (match !== null) {
        if (match[1]) {
          headers.add(match[1]);
        }
        match = INCLUDE_PATTERN.exec(content);
      }
    }
  } catch {
    // Best-effort scan
  }
  return [...headers];
}
