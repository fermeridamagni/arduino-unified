import os from "node:os";
import path from "node:path";
import { defineConfig } from "@vscode/test-cli";

// Keep --user-data-dir under os.tmpdir() so Unix domain sockets stay well
// below the 103-character path limit on macOS/Linux (e.g. inside worktrees).
const userDataDir = path.join(os.tmpdir(), "arduino-unified-vscode-test");

export default defineConfig({
  files: "out/test/**/*.test.js",
  launchArgs: [`--user-data-dir=${userDataDir}`],
  mocha: {
    timeout: 20_000,
  },
});
