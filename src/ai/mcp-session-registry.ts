import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Persisted descriptor for a running Arduino Unified VS Code MCP server instance.
 * Stored with owner-only permissions (`0600`) so external stdio bridges can discover
 * live ports and Bearer tokens across VS Code reloads without editing agent configs.
 */
export interface McpSessionRecord {
  pid: number;
  port: number;
  token: string;
  updatedAt: number;
  url: string;
  version: string;
  workspaceFolders: string[];
}

interface SessionRegistryFile {
  sessions: McpSessionRecord[];
  version: 1;
}

const REGISTRY_ENV_VAR = "ARDUINO_UNIFIED_MCP_REGISTRY";
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const EXEC_MODE = 0o755;

/**
 * Returns the user-scoped `~/.arduino-unified` directory used for persistent
 * bridge binaries and live session discovery metadata.
 */
export function getArduinoUnifiedHomeDir(homeDirOverride?: string): string {
  const baseHome = homeDirOverride ?? os.homedir();
  return path.join(baseHome, ".arduino-unified");
}

/**
 * Returns the active session registry path, honoring `ARDUINO_UNIFIED_MCP_REGISTRY`
 * for isolated tests or custom deployments.
 */
export function getDefaultRegistryPath(homeDirOverride?: string): string {
  const envOverride = process.env[REGISTRY_ENV_VAR];
  if (!homeDirOverride && envOverride && envOverride.trim().length > 0) {
    return path.resolve(envOverride.trim());
  }
  return path.join(
    getArduinoUnifiedHomeDir(homeDirOverride),
    "mcp-sessions.json"
  );
}

/**
 * Returns the stable path for the synced stdio MCP bridge script (`~/.arduino-unified/mcp-bridge.js`).
 * Using a version-independent user path ensures external agent configs keep working
 * when the VS Code extension upgrades to a new version directory.
 */
export function getStableBridgePath(homeDirOverride?: string): string {
  return path.join(getArduinoUnifiedHomeDir(homeDirOverride), "mcp-bridge.js");
}

/**
 * Checks whether a local process ID is still running.
 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === "EPERM";
  }
}

function normalizePathForCompare(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  const trimmed =
    resolved.length > 1 && resolved.endsWith(path.sep)
      ? resolved.slice(0, -1)
      : resolved;
  if (process.platform === "win32" || process.platform === "darwin") {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

function isValidSessionRecord(value: unknown): value is McpSessionRecord {
  if (!value || typeof value !== "object") {
    return false;
  }
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.pid === "number" &&
    typeof rec.port === "number" &&
    typeof rec.token === "string" &&
    typeof rec.url === "string" &&
    typeof rec.updatedAt === "number" &&
    typeof rec.version === "string" &&
    Array.isArray(rec.workspaceFolders)
  );
}

function ensurePrivateDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: DIR_MODE });
  try {
    fs.chmodSync(dirPath, DIR_MODE);
  } catch {
    // Best-effort on platforms/filesystems without POSIX chmod semantics
  }
}

function writeRegistryAtomic(
  registryPath: string,
  sessions: McpSessionRecord[]
): void {
  const dir = path.dirname(registryPath);
  ensurePrivateDir(dir);

  const payload: SessionRegistryFile = {
    version: 1,
    sessions,
  };
  const tmpPath = path.join(
    dir,
    `.mcp-sessions.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
  );

  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: FILE_MODE,
  });
  try {
    fs.chmodSync(tmpPath, FILE_MODE);
  } catch {
    // Ignore on non-POSIX filesystems
  }
  fs.renameSync(tmpPath, registryPath);
}

/**
 * Reads all registered MCP sessions, pruning stale entries whose VS Code process exited.
 */
export function readMcpSessions(options?: {
  pruneDeadPids?: boolean;
  registryPath?: string;
}): McpSessionRecord[] {
  const registryPath = options?.registryPath ?? getDefaultRegistryPath();
  const pruneDead = options?.pruneDeadPids ?? true;

  if (!fs.existsSync(registryPath)) {
    return [];
  }

  try {
    const raw = fs.readFileSync(registryPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<SessionRegistryFile>;
    const valid = (parsed.sessions ?? []).filter(isValidSessionRecord);
    if (!pruneDead) {
      return valid;
    }
    return valid.filter((session) => isProcessAlive(session.pid));
  } catch {
    return [];
  }
}

/**
 * Registers or updates a live Arduino Unified MCP server session in the local registry.
 */
export function registerMcpSession(
  record: McpSessionRecord,
  options?: { registryPath?: string }
): void {
  const registryPath = options?.registryPath ?? getDefaultRegistryPath();
  const existing = readMcpSessions({ registryPath, pruneDeadPids: true });
  const normalizedRecord: McpSessionRecord = {
    ...record,
    workspaceFolders: record.workspaceFolders.map((folder) =>
      path.resolve(folder)
    ),
  };

  const filtered = existing.filter(
    (entry) =>
      !(
        entry.pid === normalizedRecord.pid &&
        entry.port === normalizedRecord.port
      )
  );
  filtered.push(normalizedRecord);
  writeRegistryAtomic(registryPath, filtered);
}

/**
 * Removes a stopped Arduino Unified MCP server session from the local registry.
 */
export function unregisterMcpSession(
  pid: number,
  port: number,
  options?: { registryPath?: string }
): void {
  const registryPath = options?.registryPath ?? getDefaultRegistryPath();
  if (!fs.existsSync(registryPath)) {
    return;
  }
  const existing = readMcpSessions({ registryPath, pruneDeadPids: true });
  const remaining = existing.filter(
    (entry) => !(entry.pid === pid && entry.port === port)
  );
  writeRegistryAtomic(registryPath, remaining);
}

/**
 * Resolves the best live MCP session for a given working directory using longest
 * workspace folder prefix matching, falling back to the most recently updated window.
 */
export function resolveActiveMcpSession(options?: {
  cwd?: string;
  registryPath?: string;
}): McpSessionRecord | null {
  const liveSessions = readMcpSessions({
    registryPath: options?.registryPath,
    pruneDeadPids: true,
  });
  if (liveSessions.length === 0) {
    return null;
  }

  const normalizedCwd = options?.cwd
    ? normalizePathForCompare(options.cwd)
    : undefined;

  if (normalizedCwd) {
    let bestSession: McpSessionRecord | null = null;
    let bestMatchLen = -1;

    for (const session of liveSessions) {
      for (const folder of session.workspaceFolders) {
        const normalizedFolder = normalizePathForCompare(folder);
        const isMatch =
          normalizedCwd === normalizedFolder ||
          normalizedCwd.startsWith(`${normalizedFolder}${path.sep}`);

        if (!isMatch) {
          continue;
        }

        const isBetterLength = normalizedFolder.length > bestMatchLen;
        const isNewerTie =
          normalizedFolder.length === bestMatchLen &&
          bestSession !== null &&
          session.updatedAt > bestSession.updatedAt;

        if (isBetterLength || isNewerTie) {
          bestSession = session;
          bestMatchLen = normalizedFolder.length;
        }
      }
    }

    if (bestSession) {
      return bestSession;
    }
  }

  // Fallback: pick the most recently active VS Code window
  let newest = liveSessions[0];
  for (const session of liveSessions.slice(1)) {
    if (session.updatedAt > newest.updatedAt) {
      newest = session;
    }
  }
  return newest;
}

function sha256(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * Copies the extension-bundled `dist/mcp-bridge.js` into `~/.arduino-unified/mcp-bridge.js`
 * only when missing or changed so external agent configs always reference a stable path.
 */
export function syncStableBridgeScript(
  sourceBridgePath: string,
  targetBridgePath = getStableBridgePath()
): { bridgePath: string; updated: boolean } {
  const sourceContent = fs.readFileSync(sourceBridgePath);
  const targetDir = path.dirname(targetBridgePath);
  ensurePrivateDir(targetDir);

  if (fs.existsSync(targetBridgePath)) {
    try {
      const existingContent = fs.readFileSync(targetBridgePath);
      if (sha256(existingContent) === sha256(sourceContent)) {
        return { bridgePath: targetBridgePath, updated: false };
      }
    } catch {
      // Rewrite if unreadable
    }
  }

  const tmpPath = path.join(
    targetDir,
    `.mcp-bridge.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
  );
  fs.writeFileSync(tmpPath, sourceContent, { mode: EXEC_MODE });
  try {
    fs.chmodSync(tmpPath, EXEC_MODE);
  } catch {
    // Ignore on non-POSIX filesystems
  }
  fs.renameSync(tmpPath, targetBridgePath);
  return { bridgePath: targetBridgePath, updated: true };
}
