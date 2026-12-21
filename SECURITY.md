# Security Policy

## 🔒 Reporting Security Vulnerabilities

The Arduino Unified team takes security seriously. We appreciate your efforts to responsibly disclose your findings and will make every effort to acknowledge your contributions.

### ⚠️ Please Do Not

- **Do not** open a public GitHub issue for security vulnerabilities
- **Do not** disclose the vulnerability publicly until it has been addressed
- **Do not** exploit the vulnerability beyond what is necessary to demonstrate it

### ✅ Please Do

**Report security vulnerabilities via GitHub Security Advisories:**

1. Go to the [Security tab](https://github.com/fermeridamagni/arduino-unified/security) of this repository
2. Click "Report a vulnerability"
3. Fill out the vulnerability report form with as much detail as possible

### 📋 What to Include in Your Report

To help us understand and address the issue quickly, please include:

1. **Description**: Clear description of the vulnerability
2. **Impact**: What an attacker could achieve by exploiting this
3. **Affected versions**: Which versions of the extension are affected
4. **Steps to reproduce**: Detailed steps to reproduce the vulnerability
5. **Proof of concept**: Code or screenshots demonstrating the issue
6. **Suggested fix**: If you have ideas on how to fix it (optional)
7. **Your contact information**: For follow-up questions

### Example Report

```
**Vulnerability Type**: Remote Code Execution

**Description**: 
The extension executes user-provided board manager URLs without validation,
potentially allowing execution of arbitrary code.

**Impact**: 
An attacker could craft a malicious board manager URL that executes code
when the extension fetches and parses the JSON index.

**Affected Versions**: 
All versions up to and including 1.2.0

**Steps to Reproduce**:
1. Open VS Code settings
2. Add a malicious URL to arduinoUnified.boardManager.additionalUrls
3. Trigger board manager index update
4. Observe code execution

**Proof of Concept**:
[Attach code or screenshot]

**Suggested Fix**:
Validate and sanitize all URLs before fetching. Use a whitelist of
allowed protocols (https only) and validate JSON structure.
```

---

## 🛡️ Security Best Practices for Users

### Safe Configuration

#### ✅ Safe Board Manager URLs

Only add board manager URLs from trusted sources:

```jsonc
{
  "arduinoUnified.boardManager.additionalUrls": [
    // Official ESP32 (Espressif)
    "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
    
    // Official ESP8266 Community
    "https://arduino.esp8266.com/stable/package_esp8266com_index.json",
    
    // Official STM32
    "https://github.com/stm32duino/BoardManagerFiles/raw/main/package_stmicroelectronics_index.json"
  ]
}
```

**⚠️ Warning:** Adding untrusted board manager URLs can expose your system to security risks.

#### ✅ Custom Binary Paths

If providing a custom Arduino CLI path:

```json
{
  "arduinoUnified.cli.path": "/usr/local/bin/arduino-cli"
}
```

**Ensure:**
- The binary is from a trusted source (official Arduino releases)
- The binary has not been tampered with
- File permissions are appropriate (not world-writable)

### Managed Toolchain Binaries

The extension auto-downloads official binaries when custom paths are not configured:

1. **Arduino CLI**: https://github.com/arduino/arduino-cli/releases
2. **Arduino Language Server**: https://github.com/arduino/arduino-language-server/releases
3. **Clangd**: https://github.com/clangd/clangd/releases

All downloads occur exclusively over HTTPS.

### Network Security

The extension communicates with:
- **localhost only (`127.0.0.1`)** — `arduino-cli` gRPC daemon and the optional local MCP server bind strictly to loopback
- **Arduino & configured package servers** — For board/library indexes (HTTPS)
- **GitHub Releases** — For downloading managed toolchain binaries (`arduino-cli`, `arduino-language-server`, `clangd`) over HTTPS

**No telemetry or user code is sent to third-party servers** by the extension itself (AI chat features use whichever model the user explicitly selects in VS Code).

### Local MCP Server & Multi-Agent Bridge Security

When `arduinoUnified.mcp.enabled` is enabled:
- The HTTP MCP endpoint binds strictly to `127.0.0.1` on an ephemeral port (`http://127.0.0.1:<port>/mcp`)
- Every request requires a per-session 192-bit random `Bearer` token generated at activation
- Live window discovery metadata (port, URL, workspace paths, and per-session Bearer token) is written atomically to `~/.arduino-unified/mcp-sessions.json` with owner-only POSIX permissions (`0600` file inside a `0700` directory) and automatically prunes exited PIDs
- External AI agents connect through a version-independent user bridge (`~/.arduino-unified/mcp-bridge.js`, synced via SHA-256 verification) so **no Bearer tokens or ephemeral secrets are ever written into workspace MCP configuration files** (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `.codex/config.toml`, `.gemini/settings.json`)
- The `Configure AI Agents (MCP & Skills)` wizard merges JSON/TOML entries non-destructively and refuses to overwrite malformed JSON files
- Destructive or side-effecting hardware actions (uploading firmware, installing project dependencies) prompt for explicit user confirmation by default (`arduinoUnified.mcp.confirmHardwareActions: true`)

### Permissions

The extension requires permissions to:
- **File system access** — Read/write sketches, `sketch.yaml`, Arduino configuration, managed toolchain binaries, `~/.arduino-unified/` MCP session/bridge files, and opt-in agent config/skill files written when the user runs `Configure AI Agents`
- **Process spawning** — Launch `arduino-cli`, `arduino-language-server`, `clangd`, `clang-format`, and board toolchain tools (`nm`, `addr2line`, upload/filesystem tools)
- **Network access** — Download managed toolchain binaries, fetch board/library indexes, and install libraries/platforms
- **Serial port access** — Communicate with and reset connected Arduino boards

---

## 🔐 Security Features

### Sandboxing

- **Arduino CLI daemon** runs as a separate process (isolated from VS Code)
- **gRPC communication** is limited to localhost (no external access)
- **Sketch compilation** runs in Arduino CLI's sandboxed environment

### Input Validation & Diagnostics Privacy

The extension validates:
- ✅ Board manager URLs (protocol checks)
- ✅ File paths (prevent directory traversal)
- ✅ Serial port names (prevent command injection)
- ✅ gRPC & local MCP server endpoints (loopback binding and auth token verification)
- ✅ Environment Doctor reports redact the local home directory (`~`) before copying diagnostics to public issues

### Dependency Security

Dependencies are:
- Locked via a single deterministic workspace lockfile (`bun.lock`) and enforced in CI with `bun install --frozen-lockfile`
- Installed with third-party lifecycle scripts blocked by default via Bun's security model, explicitly allowlisted only in `trustedDependencies` (`["protobufjs"]`)
- Regularly updated to patch vulnerabilities and scanned for known CVEs
- Kept minimal (4 runtime dependencies, bundled via Bun's native `Bun.build` with no external bundler binary downloads)

Current runtime dependencies:
- `@grpc/grpc-js` — gRPC client (maintained by Google)
- `@grpc/proto-loader` — Protocol buffer loader (maintained by Google)
- `vscode-languageclient` — Official VS Code Language Server Protocol client (maintained by Microsoft)
- `yaml` — YAML parser/serializer for `sketch.yaml` profiles

---

## 📦 Supply Chain Security

### Package Integrity

The extension is:
- Built from source in a clean CI environment using `bun install --frozen-lockfile` and `build.ts` (`Bun.build --production`)
- Signed and verified by the VS Code Marketplace
- Distributed only through official channels (VS Code Marketplace, Open VSX Registry, and GitHub Releases)

### Third-Party Components

The extension bundles:
1. **Arduino CLI Protocol Buffers** (Apache 2.0) - From official arduino-cli repo
2. **Google Protocol Buffers** (BSD 3-Clause) - Standard Google protobuf definitions

Both are from trusted, verified sources and are included in source form (`.proto` files).

---

## 🚨 Known Security Considerations

### 1. Code Execution via Arduino CLI

**Nature**: The extension executes the Arduino CLI binary, which can compile and upload code to hardware.

**Mitigation**:
- Only official Arduino CLI binaries are used
- SHA256 checksums verified on download
- Users can inspect sketches before compilation

**Risk Level**: Low (inherent to Arduino development)

### 2. Serial Port Access

**Nature**: The extension reads/writes to serial ports to communicate with Arduino boards.

**Mitigation**:
- User explicitly selects ports
- No automatic execution of serial commands
- Serial data is not interpreted as commands

**Risk Level**: Low (standard Arduino workflow)

### 3. Third-Party Board Packages, ZIP/Git Libraries & `sketch.yaml` Sync

**Nature**: Users can install 3rd-party board packages (ESP32, STM32, etc.), install libraries from `.zip` files or Git URLs, or run one-click environment sync from a project's `sketch.yaml`.

**Mitigation**:
- Only uses official presets or explicitly configured URLs
- Arduino CLI handles package verification
- Environment sync prompts before installing missing dependencies from `sketch.yaml`

**Risk Level**: Medium (depends on package/repository source trustworthiness)

**Recommendation**: Only install board packages, `.zip`/Git libraries, and `sketch.yaml` environments from trusted sources.

---

## 🔄 Security Update Process

When a security vulnerability is reported:

1. **Acknowledgment** - Within 48 hours
2. **Assessment** - Severity evaluation (Critical, High, Medium, Low)
3. **Fix development** - Patch created and tested
4. **Security advisory** - Published on GitHub Security Advisories
5. **Release** - Patched version released to VS Code Marketplace
6. **Notification** - Users notified via GitHub Security Advisory
7. **Disclosure** - Full details published after patched version is widely adopted

### Timeline Goals

- **Critical vulnerabilities**: Patch within 7 days
- **High severity**: Patch within 30 days
- **Medium/Low severity**: Patch in next regular release

---

## 📊 Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 1.2.x   | :white_check_mark: |
| < 1.2.0 | :x:                |

Only the latest version receives security updates. Please update to the latest version to ensure you have the latest security patches.

---

## 🏆 Security Hall of Fame

We recognize and thank security researchers who have responsibly disclosed vulnerabilities:

- *[Your name could be here!]*

---

## 📚 Additional Resources

- [VS Code Extension Security](https://code.visualstudio.com/api/references/extension-manifest#extension-security)
- [Arduino CLI Security](https://arduino.github.io/arduino-cli/)
- [OWASP Secure Coding Practices](https://owasp.org/www-project-secure-coding-practices-quick-reference-guide/)

---

## 📬 Questions?

If you have questions about this security policy or the security of Arduino Unified:

- **GitHub Security Advisories**: [Report a vulnerability](https://github.com/fermeridamagni/arduino-unified/security/advisories/new)
- **GitHub Discussions**: [Security topic](https://github.com/fermeridamagni/arduino-unified/discussions)

---

**Thank you for helping keep Arduino Unified and its users safe!** 🙏
