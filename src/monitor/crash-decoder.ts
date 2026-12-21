import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ESP32_BACKTRACE_PATTERN =
  /Backtrace:\s*((?:0x[0-9a-fA-F]+(?::0x[0-9a-fA-F]+)?\s*)+)/i;
const ESP_HEX_ADDR_PATTERN = /0x4[0-9a-fA-F]{7}/g;
const ESP8266_EPC_PATTERN =
  /\b(?:epc[123]|excvaddr)\s*=\s*(0x[0-9a-fA-F]{8})/gi;
const ARM_FAULT_PATTERN = /\b(?:PC|LR|MSP|PSP)\s*[:=]\s*(0x[0-9a-fA-F]{6,8})/gi;
const ADDR2LINE_LINE_PATTERN = /^([^:]+):(\d+|\?)(?:\s|$)/;

/**
 * Single decoded stack frame produced by `addr2line`.
 */
export interface DecodedStackFrame {
  address: string;
  file: string;
  fn: string;
  line: number;
}

/**
 * Extracts instruction/crash hex addresses from ESP32, ESP8266, or ARM Cortex-M
 * exception/panic serial log lines.
 */
export function extractCrashAddresses(line: string): string[] {
  const addresses: string[] = [];
  const seen = new Set<string>();
  const add = (addr: string): void => {
    const normalized = addr.toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      addresses.push(normalized);
    }
  };

  // ESP32 Backtrace: `Backtrace: 0x400d1234:0x3ffb1234 0x400d5678:0x3ffb5678`
  const esp32Match = ESP32_BACKTRACE_PATTERN.exec(line);
  if (esp32Match?.[1]) {
    for (const pair of esp32Match[1].trim().split(/\s+/)) {
      const pc = pair.split(":")[0];
      if (pc?.startsWith("0x")) {
        add(pc);
      }
    }
    return addresses;
  }

  // ESP8266 epc registers
  ESP8266_EPC_PATTERN.lastIndex = 0;
  let match = ESP8266_EPC_PATTERN.exec(line);
  while (match !== null) {
    if (match[1]) {
      add(match[1]);
    }
    match = ESP8266_EPC_PATTERN.exec(line);
  }

  // ARM Cortex-M HardFault registers
  ARM_FAULT_PATTERN.lastIndex = 0;
  match = ARM_FAULT_PATTERN.exec(line);
  while (match !== null) {
    if (match[1]) {
      add(match[1]);
    }
    match = ARM_FAULT_PATTERN.exec(line);
  }

  // ESP8266 / ESP32 raw instruction pointer dump lines (e.g. inside >>>stack>>>)
  if (
    addresses.length === 0 &&
    /0x4[0-9a-fA-F]{7}/.test(line) &&
    /panic|exception|guru|stack|fault/i.test(line)
  ) {
    ESP_HEX_ADDR_PATTERN.lastIndex = 0;
    match = ESP_HEX_ADDR_PATTERN.exec(line);
    while (match !== null) {
      add(match[0]);
      match = ESP_HEX_ADDR_PATTERN.exec(line);
    }
  }

  return addresses;
}

/**
 * Resolves the toolchain `addr2line` executable from `BuilderResult.build_properties`.
 */
export function resolveAddr2LinePath(
  buildProperties: readonly string[] | undefined
): string | null {
  if (!buildProperties?.length) {
    return null;
  }

  const props = new Map<string, string>();
  for (const entry of buildProperties) {
    const idx = entry.indexOf("=");
    if (idx > 0) {
      props.set(entry.slice(0, idx).trim(), entry.slice(idx + 1).trim());
    }
  }

  const compilerPath = props.get("compiler.path") ?? "";
  const elfCmd =
    props.get("compiler.c.elf.cmd") ??
    props.get("compiler.cpp.cmd") ??
    props.get("compiler.c.cmd") ??
    "";

  if (!(compilerPath && elfCmd)) {
    return null;
  }

  const baseCmd = elfCmd.replace(/\.(exe)$/i, "");
  const addr2lineCmd = baseCmd.replace(
    /(?:g\+\+|gcc|clang\+\+|clang)$/i,
    "addr2line"
  );
  if (addr2lineCmd === baseCmd) {
    return null;
  }

  const ext = process.platform === "win32" ? ".exe" : "";
  return path.join(compilerPath, `${addr2lineCmd}${ext}`);
}

/**
 * Locates the compiled `.elf` file inside `buildPath`.
 */
export async function findCompiledElf(
  buildPath: string
): Promise<string | null> {
  try {
    const entries = await fs.promises.readdir(buildPath);
    const elf = entries.find((e) => e.toLowerCase().endsWith(".elf"));
    return elf ? path.join(buildPath, elf) : null;
  } catch {
    return null;
  }
}

/**
 * Parses `addr2line -pfiaC` stdout into structured stack frames.
 */
export function parseAddr2LineOutput(stdout: string): DecodedStackFrame[] {
  const frames: DecodedStackFrame[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    // Typical format: `0x400d1234: loop() at /path/to/Sketch.ino:42`
    const addrEnd = trimmed.indexOf(":");
    if (addrEnd <= 0) {
      continue;
    }
    const address = trimmed.slice(0, addrEnd).trim();
    const rest = trimmed.slice(addrEnd + 1).trim();
    const atIndex = rest.lastIndexOf(" at ");
    if (atIndex === -1) {
      continue;
    }
    const fn = rest.slice(0, atIndex).trim();
    const loc = rest.slice(atIndex + 4).trim();
    const locMatch = ADDR2LINE_LINE_PATTERN.exec(loc);
    const file = locMatch?.[1] ?? loc;
    const lineNum =
      locMatch?.[2] && locMatch[2] !== "?"
        ? Number.parseInt(locMatch[2], 10)
        : 0;

    frames.push({
      address,
      fn: fn || "??",
      file,
      line: Number.isNaN(lineNum) ? 0 : lineNum,
    });
  }
  return frames;
}

/**
 * Decodes crash addresses against the last compiled `.elf` using the board's `addr2line`.
 */
export async function decodeCrashBacktrace(
  addresses: readonly string[],
  buildPath: string | undefined,
  buildProperties: readonly string[] | undefined
): Promise<DecodedStackFrame[]> {
  if (!(addresses.length && buildPath)) {
    return [];
  }

  const addr2linePath = resolveAddr2LinePath(buildProperties);
  if (!addr2linePath) {
    return [];
  }

  const elfPath = await findCompiledElf(buildPath);
  if (!elfPath) {
    return [];
  }

  try {
    const { stdout } = await execFileAsync(addr2linePath, [
      "-pfiaC",
      "-e",
      elfPath,
      ...addresses,
    ]);
    return parseAddr2LineOutput(stdout);
  } catch {
    return [];
  }
}
