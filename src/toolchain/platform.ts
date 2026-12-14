import * as os from "node:os";

/**
 * Platform and architecture descriptor for toolchain downloads.
 */
export interface PlatformDescriptor {
  arch: string;
  archiveType: "tar.gz" | "zip";
  extension: string;
  os: string;
  rawArch: string;
  rawPlatform: NodeJS.Platform;
}

/**
 * Download base URLs.
 */
export const ARDUINO_CLI_DOWNLOAD_BASE =
  "https://downloads.arduino.cc/arduino-cli";
export const ALS_DOWNLOAD_BASE =
  "https://github.com/arduino/arduino-language-server/releases/download";
export const CLANGD_DOWNLOAD_BASE =
  "https://github.com/clangd/clangd/releases/download";

/**
 * Architecture mapping from Node.js arch identifiers to toolchain release naming.
 */
const ARCH_MAP: Record<string, string> = {
  arm: "ARMv7",
  arm64: "ARM64",
  ia32: "32bit",
  x64: "64bit",
};

/**
 * Detects the current or requested platform and architecture.
 *
 * @param customPlatform - Optional override for platform (useful for tests)
 * @param customArch - Optional override for architecture (useful for tests)
 * @returns PlatformDescriptor describing the target environment
 */
export function detectPlatform(
  customPlatform?: NodeJS.Platform,
  customArch?: string
): PlatformDescriptor {
  const platform = customPlatform ?? os.platform();
  const arch = customArch ?? os.arch();

  const mappedArch = ARCH_MAP[arch];
  if (!mappedArch) {
    throw new Error(`Unsupported architecture: ${arch}`);
  }

  switch (platform) {
    case "darwin":
      return {
        os: "macOS",
        arch: mappedArch,
        extension: ".tar.gz",
        archiveType: "tar.gz",
        rawPlatform: platform,
        rawArch: arch,
      };
    case "linux":
      return {
        os: "Linux",
        arch: mappedArch,
        extension: ".tar.gz",
        archiveType: "tar.gz",
        rawPlatform: platform,
        rawArch: arch,
      };
    case "win32":
      return {
        os: "Windows",
        arch: mappedArch,
        extension: ".zip",
        archiveType: "zip",
        rawPlatform: platform,
        rawArch: arch,
      };
    default:
      throw new Error(`Unsupported platform: ${platform}`);
  }
}

/**
 * Returns the platform-specific executable filename (appending .exe on Windows).
 *
 * @param baseName - Base executable name (e.g. "arduino-cli", "clangd")
 * @param platform - Target platform (defaults to current process platform)
 */
export function getBinaryName(
  baseName: string,
  platform: NodeJS.Platform = os.platform()
): string {
  return platform === "win32" ? `${baseName}.exe` : baseName;
}

/**
 * Constructs the download URL for an Arduino CLI release.
 */
export function getArduinoCliDownloadUrl(
  version: string,
  platform: PlatformDescriptor = detectPlatform()
): string {
  const filename = `arduino-cli_${version}_${platform.os}_${platform.arch}${platform.extension}`;
  return `${ARDUINO_CLI_DOWNLOAD_BASE}/${filename}`;
}

/**
 * Infers the archive format from a download URL so binaries whose release
 * format differs from the OS default (e.g. Clangd `.zip` archives on Linux
 * and macOS) are extracted with the right tool.
 */
export function getArchiveTypeFromUrl(url: string): "tar.gz" | "zip" {
  const pathname = url.split(/[?#]/, 1)[0].toLowerCase();
  if (pathname.endsWith(".zip")) {
    return "zip";
  }
  return "tar.gz";
}

/**
 * Constructs the download URL for an Arduino Language Server release.
 * Upstream ALS releases do not publish Windows ARM64 binaries, so Windows
 * ARM64 falls back to Windows 64-bit (runs under Windows x64 emulation).
 */
export function getAlsDownloadUrl(
  version: string,
  platform: PlatformDescriptor = detectPlatform()
): string {
  const arch =
    platform.rawPlatform === "win32" && platform.rawArch === "arm64"
      ? "64bit"
      : platform.arch;
  const filename = `arduino-language-server_${version}_${platform.os}_${arch}${platform.extension}`;
  return `${ALS_DOWNLOAD_BASE}/${version}/${filename}`;
}

/**
 * Constructs the download URL for a Clangd GitHub release.
 * Official Clangd GitHub releases ship universal binaries for macOS and
 * x86_64 zips for Linux and Windows.
 */
export function getClangdDownloadUrl(
  version: string,
  platform: NodeJS.Platform = os.platform(),
  arch: string = os.arch()
): string {
  let target: string;
  switch (platform) {
    case "darwin":
      target = "mac";
      break;
    case "linux":
      // Official clangd Linux release archives only ship x86_64 binaries;
      // fail early with an actionable message rather than downloading an
      // unexecutable binary on ARM/32-bit Linux hosts.
      if (arch !== "x64") {
        throw new Error(
          `Automatic Clangd download is only available for Linux x64 (detected: ${arch}). Install clangd via your system package manager and set 'arduinoUnified.clangd.path'.`
        );
      }
      target = "linux";
      break;
    case "win32":
      target = "windows";
      break;
    default:
      throw new Error(`Unsupported platform for clangd: ${platform}`);
  }

  const filename = `clangd-${target}-${version}.zip`;
  return `${CLANGD_DOWNLOAD_BASE}/${version}/${filename}`;
}
