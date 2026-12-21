/**
 * Extension and MCP bridge bundler powered by Bun's native `Bun.build` API.
 *
 * Replaces `esbuild` so the repository uses a single toolchain (Bun) for
 * package management, bundling, and unit testing while targeting Node.js CJS
 * for the VS Code Extension Host and the standalone MCP stdio bridge.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Minimal ambient types for `Bun.build` so `build.ts` stays dependency-free
 * without installing `@types/bun` (which can clash with `@types/node` and Mocha globals).
 */
interface BunBuildLog {
  level: string;
  message: string;
  position?: {
    column: number;
    file: string;
    line: number;
  } | null;
}

interface BunBuildResult {
  logs: BunBuildLog[];
  success: boolean;
}

declare const Bun: {
  build(options: {
    banner?: string;
    entrypoints: string[];
    external?: string[];
    format: "cjs" | "esm" | "iife";
    minify?: boolean;
    naming: string;
    outdir: string;
    sourcemap?: "none" | "linked" | "inline" | "external";
    target: "node" | "bun" | "browser";
  }): Promise<BunBuildResult>;
};

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");
const rootDir = import.meta.dirname;
const distDir = path.join(rootDir, "dist");

/**
 * Recursively copies a directory asynchronously so `.proto` definitions stay
 * co-located under `dist/proto` next to the bundled `dist/extension.js`.
 */
async function copyDirAsync(src: string, dest: string): Promise<void> {
  try {
    await fs.promises.access(src, fs.constants.F_OK);
  } catch {
    return;
  }

  await fs.promises.mkdir(dest, { recursive: true });
  const entries = await fs.promises.readdir(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      await copyDirAsync(srcPath, destPath);
    } else {
      await fs.promises.copyFile(srcPath, destPath);
    }
  }
}

/**
 * Prints bundler diagnostics in the exact format matched by `.vscode/tasks.json`'s
 * background problem matcher so F5 launch tasks surface build errors inline.
 */
function reportLogs(logs: BunBuildLog[]): void {
  for (const log of logs) {
    const prefix =
      log.level === "error" ? "✘ [ERROR]" : `▲ [${log.level.toUpperCase()}]`;
    console.error(`${prefix} ${log.message}`);
    if (log.position) {
      console.error(
        `    ${log.position.file}:${log.position.line}:${log.position.column}:`
      );
    }
  }
}

/**
 * Bundles both `dist/extension.js` and `dist/mcp-bridge.js`, then copies
 * Arduino CLI gRPC proto definitions into `dist/proto`.
 */
async function runBuild(): Promise<boolean> {
  console.log("[watch] build started");

  const sourcemap = production ? "none" : "linked";

  if (production) {
    // Ensure stale development sourcemaps are never left behind in dist/ on production builds.
    await Promise.all([
      fs.promises.rm(path.join(distDir, "extension.js.map"), { force: true }),
      fs.promises.rm(path.join(distDir, "mcp-bridge.js.map"), { force: true }),
    ]);
  }

  // Bundle the VS Code extension host entrypoint and the standalone MCP stdio
  // bridge concurrently; the bridge has zero VS Code dependency so external AI
  // agents stay connected across VS Code window reloads.
  const [extensionResult, bridgeResult] = await Promise.all([
    Bun.build({
      entrypoints: [path.join(rootDir, "src", "extension.ts")],
      outdir: distDir,
      naming: "extension.js",
      target: "node",
      format: "cjs",
      external: ["vscode"],
      minify: production,
      sourcemap,
    }),
    Bun.build({
      entrypoints: [path.join(rootDir, "src", "ai", "mcp-stdio-bridge.ts")],
      outdir: distDir,
      naming: "mcp-bridge.js",
      target: "node",
      format: "cjs",
      banner: "#!/usr/bin/env node",
      minify: production,
      sourcemap,
    }),
  ]);

  reportLogs(extensionResult.logs);
  reportLogs(bridgeResult.logs);

  const ok = extensionResult.success && bridgeResult.success;
  if (ok) {
    if (process.platform !== "win32") {
      await fs.promises.chmod(path.join(distDir, "mcp-bridge.js"), 0o755);
    }
    await copyDirAsync(
      path.join(rootDir, "src", "cli", "proto"),
      path.join(distDir, "proto")
    );
    console.log("[proto] Copied proto files to dist/proto");
  }

  console.log("[watch] build finished");
  return ok;
}

async function main(): Promise<void> {
  const initialOk = await runBuild();

  if (!watch) {
    if (!initialOk) {
      process.exit(1);
    }
    return;
  }

  // Bun.build does not expose a native watch context yet, so watch src/
  // recursively with a short debounce and serialized rebuilds.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let building = false;
  let queued = false;

  const triggerRebuild = async (): Promise<void> => {
    if (building) {
      queued = true;
      return;
    }
    building = true;
    try {
      await runBuild();
    } catch (error) {
      console.error("✘ [ERROR]", error);
      console.log("[watch] build finished");
    } finally {
      building = false;
      if (queued) {
        queued = false;
        triggerRebuild();
      }
    }
  };

  const watcher = fs.watch(
    path.join(rootDir, "src"),
    { recursive: true },
    () => {
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        triggerRebuild();
      }, 50);
    }
  );

  const shutdown = (): void => {
    watcher.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
