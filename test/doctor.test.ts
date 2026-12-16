import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  computeDirectorySize,
  detectConflictingExtensions,
  formatByteSize,
  formatDoctorMarkdown,
  sanitizeDiagnosticsText,
} from "../src/diagnostics/doctor";

suite("Environment & Connection Doctor Unit Tests", () => {
  test("formatByteSize formats B, KB, MB, and GB accurately", () => {
    assert.strictEqual(formatByteSize(512), "512 B");
    assert.strictEqual(formatByteSize(2048), "2.0 KB");
    assert.strictEqual(formatByteSize(5 * 1024 * 1024), "5.0 MB");
    assert.strictEqual(formatByteSize(2 * 1024 * 1024 * 1024), "2.00 GB");
  });

  test("detectConflictingExtensions flags clangd and legacy Arduino extensions", () => {
    const conflicts = detectConflictingExtensions([
      { id: "ms-vscode.vscode-arduino" },
      { id: "llvm-vs-code-extensions.vscode-clangd" },
      { id: "esbenp.prettier-vscode" },
    ]);
    assert.deepStrictEqual(conflicts, [
      "llvm-vs-code-extensions.vscode-clangd",
      "ms-vscode.vscode-arduino",
    ]);
  });

  test("sanitizeDiagnosticsText redacts home directory paths", () => {
    const home = os.homedir();
    const raw = `Config path: ${path.join(home, "Library", "Arduino15")}`;
    const sanitized = sanitizeDiagnosticsText(raw);
    assert.ok(!sanitized.includes(home));
    assert.ok(sanitized.includes("~"));
  });

  test("computeDirectorySize sums nested files and formatDoctorMarkdown produces clean report", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arduino-doc-"));
    try {
      fs.writeFileSync(path.join(tmpDir, "a.bin"), Buffer.alloc(1024));
      fs.mkdirSync(path.join(tmpDir, "nested"));
      fs.writeFileSync(
        path.join(tmpDir, "nested", "b.bin"),
        Buffer.alloc(2048)
      );

      const size = await computeDirectorySize(tmpDir);
      assert.strictEqual(size, 3072);

      const md = formatDoctorMarkdown(
        [
          { name: "Arduino CLI", status: "ok", detail: "Running v1.4.1" },
          {
            name: "Conflicting Extensions",
            status: "warning",
            detail: "Found vscode-clangd",
          },
        ],
        size
      );
      assert.ok(
        md.includes("Arduino Unified — Environment & Connection Doctor")
      );
      assert.ok(md.includes("3.0 KB"));
      assert.ok(md.includes("✅"));
      assert.ok(md.includes("⚠️"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
