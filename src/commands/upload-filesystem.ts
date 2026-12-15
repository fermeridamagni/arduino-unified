import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import type { BoardConfigStore } from "../boards/config-store";
import type { BoardDiscoveryService } from "../boards/discovery";
import type { BoardSelector } from "../boards/selector";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { ArduinoLanguageServer } from "../language/server";
import {
  resolveActiveSketchDir,
  validateBoardAndPortSelection,
} from "../sketches/sketch-service";
import {
  type ExtensionStateStore,
  formatFriendlyError,
} from "../state/extension-state";

const execFileAsync = promisify(execFile);

export type FilesystemType = "littlefs" | "spiffs" | "fatfs";

export interface Esp32PartitionEntry {
  name: string;
  offset: number;
  size: number;
  subType: string;
  type: string;
}

/**
 * Parses Arduino `key=value` build_properties strings into a lookup map.
 */
export function parseBuildPropertiesMap(
  properties: readonly string[] | undefined
): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of properties ?? []) {
    const idx = line.indexOf("=");
    if (idx > 0) {
      map.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
    }
  }
  return map;
}

/**
 * Parses an ESP32 `partitions/*.csv` file and locates filesystem data partitions
 * (`spiffs`, `littlefs`, `fat`).
 */
export function parseEsp32PartitionCsv(
  csvContent: string
): Esp32PartitionEntry[] {
  const entries: Esp32PartitionEntry[] = [];
  for (const rawLine of csvContent.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const cols = trimmed.split(",").map((c) => c.trim());
    if (cols.length < 5) {
      continue;
    }
    const [name, type, subType, offsetStr, sizeStr] = cols;
    const offset = parseSizeOrHex(offsetStr);
    const size = parseSizeOrHex(sizeStr);
    if (offset >= 0 && size > 0) {
      entries.push({ name, type, subType, offset, size });
    }
  }
  return entries;
}

function parseSizeOrHex(value: string): number {
  const v = value.trim().toLowerCase();
  if (!v) {
    return 0;
  }
  if (v.startsWith("0x")) {
    return Number.parseInt(v, 16);
  }
  if (v.endsWith("k")) {
    return Number.parseInt(v.slice(0, -1), 10) * 1024;
  }
  if (v.endsWith("m")) {
    return Number.parseInt(v.slice(0, -1), 10) * 1024 * 1024;
  }
  return Number.parseInt(v, 10) || 0;
}

/**
 * Finds the best matching filesystem partition (`spiffs` / `littlefs` / `fat`) from CSV entries.
 */
export function findFilesystemPartition(
  entries: readonly Esp32PartitionEntry[],
  fsType: FilesystemType
): Esp32PartitionEntry | undefined {
  const targetSub = fsType === "fatfs" ? "fat" : "spiffs";
  return (
    entries.find(
      (e) =>
        e.type.toLowerCase() === "data" &&
        (e.subType.toLowerCase() === targetSub ||
          e.subType.toLowerCase() === fsType)
    ) ??
    entries.find(
      (e) =>
        e.type.toLowerCase() === "data" &&
        /spiffs|littlefs|fat/i.test(`${e.name}:${e.subType}`)
    )
  );
}

/**
 * Detects whether an FQBN belongs to a supported filesystem-upload architecture.
 */
export function detectSupportedFsArchitecture(
  fqbn: string
): "esp32" | "esp8266" | "rp2040" | null {
  const lower = fqbn.toLowerCase();
  if (lower.includes(":esp32:")) {
    return "esp32";
  }
  if (lower.includes(":esp8266:")) {
    return "esp8266";
  }
  if (lower.includes(":rp2040:")) {
    return "rp2040";
  }
  return null;
}

async function resolveToolBinary(
  props: Map<string, string>,
  candidates: readonly string[]
): Promise<string | null> {
  const ext = process.platform === "win32" ? ".exe" : "";
  for (const key of candidates) {
    const dir = props.get(`runtime.tools.${key}.path`);
    if (dir) {
      const bin = path.join(dir, `${key}${ext}`);
      const exists = await fs.promises
        .access(bin, fs.constants.F_OK)
        .then(() => true)
        .catch(() => false);
      if (exists) {
        return bin;
      }
    }
  }
  return null;
}

async function resolvePartitionLayout(
  arch: "esp32" | "esp8266" | "rp2040",
  fsType: FilesystemType,
  props: Map<string, string>
): Promise<{ fsSize: number; offset: number }> {
  if (arch === "esp32") {
    const platformPath = props.get("runtime.platform.path") ?? "";
    const partitionsName = props.get("build.partitions") ?? "default";
    const csvPath = path.join(
      platformPath,
      "tools",
      "partitions",
      `${partitionsName}.csv`
    );
    try {
      const csv = await fs.promises.readFile(csvPath, "utf8");
      const part = findFilesystemPartition(parseEsp32PartitionCsv(csv), fsType);
      if (part) {
        return { offset: part.offset, fsSize: part.size };
      }
    } catch {
      // Fallback below
    }
    return { offset: 0, fsSize: 0 };
  }

  const offset = parseSizeOrHex(
    props.get("build.spiffs_start") ?? props.get("build.fs_start") ?? ""
  );
  const end = parseSizeOrHex(
    props.get("build.spiffs_end") ?? props.get("build.fs_end") ?? ""
  );
  return { offset, fsSize: end > offset ? end - offset : 0 };
}

/**
 * Uploads the active sketch's `data/` directory to a board's flash filesystem
 * (LittleFS / SPIFFS / FatFS) using installed platform tools, auto-pausing
 * BoardDiscoveryService and Serial Monitor during flashing.
 */
export async function uploadFilesystemImage(params: {
  client: ArduinoGrpcClient;
  configStore: BoardConfigStore;
  discovery: BoardDiscoveryService;
  languageServer?: ArduinoLanguageServer;
  outputChannel: vscode.OutputChannel;
  selector: BoardSelector;
  stateStore: ExtensionStateStore;
}): Promise<boolean> {
  const {
    client,
    configStore,
    discovery,
    languageServer,
    outputChannel,
    selector,
    stateStore,
  } = params;

  try {
    await stateStore.waitUntilCliReady();
  } catch (error) {
    await vscode.window.showErrorMessage(formatFriendlyError(error).message);
    return false;
  }

  const selection = selector.getSelection();
  if (
    !(await validateBoardAndPortSelection(selection, { requirePort: true }))
  ) {
    return false;
  }

  const arch = detectSupportedFsArchitecture(selection.fqbn);
  if (!arch) {
    await vscode.window.showWarningMessage(
      `Filesystem image upload is supported for ESP32, ESP8266, and RP2040 boards (selected: ${selection.fqbn}).`
    );
    return false;
  }

  const sketchDir = await resolveActiveSketchDir({
    currentSketchDir: languageServer?.getCurrentSketchDir(),
  });
  if (!sketchDir) {
    await vscode.window.showErrorMessage(
      "Open an Arduino sketch with a data/ folder first."
    );
    return false;
  }

  const dataDir = path.join(sketchDir, "data");
  const hasDataDir = await fs.promises
    .stat(dataDir)
    .then((s) => s.isDirectory())
    .catch(() => false);

  if (!hasDataDir) {
    await vscode.window.showWarningMessage(
      `No "data/" folder found inside "${path.basename(sketchDir)}". Create a data/ directory containing files to flash.`
    );
    return false;
  }

  const fsPick = await vscode.window.showQuickPick(
    [
      {
        label: "LittleFS (Recommended)",
        description: "Modern wear-leveled flash filesystem",
        fsType: "littlefs" as FilesystemType,
      },
      {
        label: "SPIFFS",
        description: "Legacy SPI Flash File System",
        fsType: "spiffs" as FilesystemType,
      },
    ],
    { placeHolder: "Select filesystem image format" }
  );
  if (!fsPick) {
    return false;
  }

  const fqbn = configStore.getFqbnWithOptions(selection.fqbn);
  const details = await client.boardDetails(fqbn);
  const props = parseBuildPropertiesMap(
    (details.buildProperties ?? details.build_properties) as
      | string[]
      | undefined
  );

  const { offset, fsSize } = await resolvePartitionLayout(
    arch,
    fsPick.fsType,
    props
  );

  if (fsSize <= 0) {
    await vscode.window.showErrorMessage(
      `Could not determine filesystem partition size for ${fqbn}. Check your board's Partition Scheme / Flash Size option.`
    );
    return false;
  }

  const mkTool = await resolveToolBinary(
    props,
    fsPick.fsType === "littlefs" ? ["mklittlefs"] : ["mkspiffs"]
  );
  const flashTool = await resolveToolBinary(
    props,
    arch === "rp2040" ? ["pqt-picotool", "picotool"] : ["esptool_py", "esptool"]
  );

  if (!(mkTool && flashTool)) {
    await vscode.window.showErrorMessage(
      `Required platform tools (${fsPick.fsType === "littlefs" ? "mklittlefs" : "mkspiffs"} / ${arch === "rp2040" ? "picotool" : "esptool"}) were not found in the installed platform.`
    );
    return false;
  }

  const imagePath = path.join(
    os.tmpdir(),
    `arduino-unified-${fsPick.fsType}-${Date.now()}.bin`
  );
  const blockSize = props.get("build.spiffs_blocksize") ?? "4096";
  const pageSize = props.get("build.spiffs_pagesize") ?? "256";
  const uploadSpeed = props.get("upload.speed") ?? "460800";
  const mcu = props.get("build.mcu") ?? "esp32";

  const runFlash = async (): Promise<boolean> => {
    outputChannel.show(true);
    outputChannel.appendLine("─".repeat(60));
    outputChannel.appendLine(
      `Building ${fsPick.fsType.toUpperCase()} image from ${dataDir} (${fsSize} bytes @ 0x${offset.toString(16)})`
    );

    discovery.pause();
    vscode.commands.executeCommand("arduinoUnified.monitor.pause");

    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Uploading ${fsPick.fsType.toUpperCase()} filesystem to ${selection.board?.name ?? fqbn}...`,
        },
        async (progress) => {
          progress.report({ message: "Packing data/ directory..." });
          const mkRes = await execFileAsync(mkTool, [
            "-c",
            dataDir,
            "-p",
            pageSize,
            "-b",
            blockSize,
            "-s",
            String(fsSize),
            imagePath,
          ]);
          if (mkRes.stdout) {
            outputChannel.append(mkRes.stdout);
          }

          progress.report({ message: "Flashing filesystem partition..." });
          const flashArgs =
            arch === "rp2040"
              ? [
                  "load",
                  "-t",
                  "bin",
                  imagePath,
                  "-o",
                  `0x${offset.toString(16)}`,
                ]
              : [
                  "--chip",
                  mcu,
                  "--port",
                  selection.portAddress,
                  "--baud",
                  uploadSpeed,
                  "write_flash",
                  `0x${offset.toString(16)}`,
                  imagePath,
                ];
          const flashRes = await execFileAsync(flashTool, flashArgs);
          if (flashRes.stdout) {
            outputChannel.append(flashRes.stdout);
          }
          if (flashRes.stderr) {
            outputChannel.append(flashRes.stderr);
          }
        }
      );

      outputChannel.appendLine("✅ Filesystem upload successful");
      await vscode.window.showInformationMessage(
        `${fsPick.fsType.toUpperCase()} filesystem uploaded successfully!`
      );
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      outputChannel.appendLine(`❌ Filesystem upload failed: ${msg}`);
      await vscode.window.showErrorMessage(`Filesystem upload failed: ${msg}`);
      return false;
    } finally {
      fs.promises.rm(imagePath, { force: true }).catch(() => {});
      try {
        discovery.resume(client);
      } catch {
        // Ignore resume errors
      }
      vscode.commands.executeCommand("arduinoUnified.monitor.resume");
    }
  };

  try {
    return await stateStore.runExclusiveOperation(
      "uploading",
      `${path.basename(sketchDir)}:fs`,
      runFlash
    );
  } catch (error) {
    await vscode.window.showWarningMessage(
      error instanceof Error ? error.message : String(error)
    );
    return false;
  }
}
