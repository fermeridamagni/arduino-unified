# Changelog

All notable changes to the "arduino-unified" extension are documented in this file.

## v2.0.0 - 2026-12-21

Compared to `v1.2.0`

### Summary

Arduino Unified **v2.0.0** is a major milestone that transforms the extension into a complete embedded development environment inside VS Code and Open VSX editors. It introduces a dedicated Activity Bar sidebar, reproducible `sketch.yaml` project environments, an upgraded serial and crash-debugging suite, Flash/RAM and filesystem tooling, native Tasks and hardware Testing integration, and full multi-agent AI support via a bundled MCP server and portable Agent Skill—while consolidating the extension's own build and workspace toolchain onto Bun.

#### Highlights

- **Dedicated Activity Bar Sidebar & Examples Explorer**: Adds the **Arduino Unified** Activity Bar container with four native tree views (*Workspace & Target*, *Quick Actions*, *Examples*, and *Connected Devices*) plus a safe copy-to-sketch workflow for exploring board and library examples without modifying installed packages.
- **Upgraded Board Picker, FQBN Configuration & Smart Library Quick Fix**: Expands board selection to list all installed and installable boards (`boardListAll` / `boardSearch`), adds interactive **Configure Board Options** (`cpu`, `PartitionScheme`, `CDCOnBoot`, and more) synced live to IntelliSense, and wires missing-header compiler diagnostics to one-click library search and installation.
- **Reproducible `sketch.yaml` Profiles & Environment Sync**: Supports switching `sketch.yaml` build profiles, snapshotting active board/library environments, auditing projects automatically on open with one-click missing-dependency installation, and keeping `sketch.yaml` updated as packages are installed (`autoRecordDependencies`).
- **Hardened Compile & Upload Pipeline**: Adds concurrency locking, task cancellation, unsaved-buffer compilation (`arduinoUnified.compile.saveBeforeCompile` via gRPC `source_override`), structured compiler diagnostics, and interactive OTA/user-field upload authentication.
- **Package Manager Power-Up & Environment Doctor**: Adds version selection dropdowns, **Update All**, `.zip` and Git URL library installation, `#include` insertion, curated one-click Board Manager URL presets (ESP32, ESP8266, RP2040, STM32, Teensy, MCUdude MiniCore, Seeed Studio, and Adafruit), **Run Environment & Connection Doctor**, and **Clean Download Cache**.
- **Pro Serial Studio, `uPlot` Serial Plotter & Live Crash Decoder**: Rebuilds the Serial Plotter on `uPlot` with multi-channel `label:value` parsing, introduces the **Pro Serial Studio** webview with auto-reconnect and DTR/RTS board reset, and adds live `addr2line` crash/backtrace decoding for ESP32, ESP8266, and ARM Cortex-M targets.
- **ELF Memory Analyzer, Filesystem Uploader & Board Pinout Inspector**: Adds symbol- and component-level Flash/RAM ELF memory inspection with build-over-build delta tracking, a LittleFS/SPIFFS/FatFS filesystem image uploader, and an interactive `pins_arduino.h` Board Pinout Inspector.
- **Native Arduino Tasks & Hardware Serial Test Explorer**: Registers a native `type: "arduino"` `TaskProvider` for `tasks.json` (`compile`, `upload`, `exportBinary`, `uploadFilesystem`) and integrates AUnit/Unity serial hardware test discovery and execution directly into VS Code's Testing sidebar.
- **Multi-Agent AI Workflow (MCP Server, Persistent `stdio` Bridge & Portable Agent Skill)**: Upgrades `@arduino` with multi-round tool calling across 16 Language Model Tools, bundles a localhost Bearer-authenticated MCP server (`2025-03-26` protocol parity with 16 tools, 4 resources, and 3 workflow prompts) backed by a reload-resilient `stdio` bridge (`~/.arduino-unified/mcp-bridge.js`) and hardware-action confirmation gates, ships a portable `skills/arduino-unified/` Agent Skill (`contributes.chatSkills` / `agentskills.io`), and adds a one-click **Configure AI Agents (MCP & Skills)** setup wizard for Claude Code, Cursor, Codex, VS Code / Copilot, Antigravity, and Gemini CLI.
- **Unified Bun Workspace & Native `Bun.build` Bundler**: Consolidates root and `webview` packages into a single Bun workspace (`bun@1.4.5`, single `bun.lock`) and replaces `esbuild`, `pnpm`, and `npm-run-all` with native `Bun.build` (`build.ts`) and `bun run --parallel`, alongside updated CI, publish workflows, and release tooling.

#### Migration Notes

- **Extension users**: No breaking changes to existing sketches, boards, or settings; the minimum VS Code version remains `>=1.107.0`.
- **Contributors building from source**: `pnpm` (`pnpm-lock.yaml`, `pnpm-workspace.yaml`), `esbuild`, and `npm-run-all` have been removed. Install dependencies and run scripts with **Bun** (`bun install`, `bun run compile`, `bun run test:bun`).

### Changes

#### Features
- feat(release): add detailed release summaries by default (9a1e856)
- feat(ai): add portable Agent Skill, persistent stdio MCP bridge, and multi-agent setup wizard (91f872b)
- feat(workflow): add native Arduino TaskProvider and AUnit/Unity serial Test Explorer runner (0666fe6)
- feat(ai): add interactive board pinout inspector, upgraded @arduino tool loop, and bundled MCP server (a6277f4)
- feat(embedded): add Flash/RAM ELF memory analyzer and LittleFS/SPIFFS filesystem uploader (6ec13c5)
- feat(serial): overhaul Serial Plotter and add Pro Serial Studio with auto-reconnect and crash decoder (fc493f0)
- feat(managers): add version selection, ZIP/Git installs, board URL presets, and Environment Doctor (522bcde)
- feat(views): add Arduino Unified Activity Bar sidebar and Examples Explorer (d394a2e)
- feat(environment): add sketch.yaml profiles, cross-project environment sync, and auto-install notifications (977e846)
- feat(build): harden compile and upload with locking, cancellation, diagnostics, and OTA auth (ec39620)
- feat(boards): add all-boards picker, FQBN config options, and smart header library quick fix (14c805a)

#### Fixes
- fix(test): support sketchPathOverride in uploadSketch to avoid mutating getter-only activeTextEditor (dda3310)

#### Refactors
- refactor(build): consolidate package management and bundling on Bun (8b7b451)

#### Documentation
- docs(repo): align README, changelog, and contributor docs with Bun consolidation (95692c1)
- docs(repo): align README, security policy, changelog, workflows, and metadata with multi-agent support (67a853d)
- docs(repo): align README, repo metadata, packaging, and CI with v2 state (ed2a1b1)

#### Other Changes
- Merge pull request #14 from fermeridamagni/fermeridamagni/feat/v2 (7038dab)

## v1.2.0 - 2026-12-14

Compared to `v1.1.2`

### Summary

Arduino Unified **v1.2.0** delivers real-time Arduino IntelliSense powered by the official Arduino Language Server and Clangd, alongside a major overhaul of extension/webview state management and serial monitor reliability.

- **Real-Time IntelliSense with Arduino Language Server & Clangd**: Replaces the legacy stub client with a full `vscode-languageclient` integration backed by auto-managed `arduino-language-server` (`0.7.7`) and `clangd` (`14.0.0`) binaries. Includes cross-platform toolchain downloading and archive extraction (with Windows PowerShell zip handling, Linux Clangd `.zip`/symlink support, Windows ARM64 fallback, and safe uninstall), a dedicated `.ino` TextMate grammar, new configuration settings (`languageServer.version`, `clangd.version`, `languageServer.log`), directory-scoped `RelativePattern` document selectors, build-completion refresh (`ino/didCompleteBuild`), dynamic fallback formatter handoff, sticky multi-sketch focus, `.pde` support, and automatic restart on platform or settings changes.
- **Unified Extension & Webview State Management**: Adds `ExtensionStateStore` for CLI readiness guards, exclusive operation tracking, VS Code context keys, friendly error classification, and a one-click **Install Platform** recovery action when compilation fails due to a missing core. Introduces a shared discriminated-union webview protocol and single-handler `WebviewProvider.setMessageHandler()` to prevent duplicate listeners. Migrates both **Board Manager** and **Library Manager** webviews to `packageManagerReducer` with dismissible error banners, one-click retry, semantic progress bars, stale-search cancellation, index refresh, fixed library uninstall version selection, and richer board-derived platform descriptions.
- **Board Discovery, Serial Monitor & Serial Plotter Improvements**: Makes `BoardDiscoveryService` pause/resume reference-counted, adds disconnected-port status and `workspaceState` persistence to `BoardSelector`, improves serial stream error/end tracking across `ArduinoGrpcClient` and `ArduinoSerialMonitor` (removing a duplicate `startMonitor` call), and wires `SERIAL_STATE` syncing, CSV export, and `ResizeObserver` sizing into the Serial Plotter.
- **Test Suite, Tooling & CI Modernization**: Moves the test suite to a top-level `test/` directory, expands regression coverage for IntelliSense, state store, webview reducer, discovery, formatter, sketch service, and serial monitor, updates workspace/CI tooling to pnpm `11.25.0` (`allowBuilds`) and Node.js 24, and keeps the minimum VS Code engine at `>=1.107.0`.

### Features
- feat(state): add unified state handlers across extension and webviews (8c13f93)
- feat: implement Arduino Language Server integration for real-time IntelliSense (dd7e288)

### Fixes
- fix(intellisense): harden ALS protocol, cross-platform toolchain, and lifecycle (5dee582)
- fix: update minimum VS Code engine requirement in package.json (a51678c)
- fix: normalize paths for duplicate detection in document selector (3997be3)

### Refactors
- refactor(test): move test suite to top-level test directory (278c2b0)

### Documentation
- docs: update AGENTS.md project guidelines (7afa0b5)
- docs: clarify project purpose and update tooling guidelines (d77a10a)

### CI
- ci: run CI only on Node.js 24 (42a6974)

### Chores
- chore: downgrade vscode types to version 1.107.0 (9f71cfa)
- chore: bump vscode and node engine requirements (032f929)
- chore: increase test timeout and use real vscode APIs (ba630dc)
- chore(deps): bump vscode test tooling versions (fa036d5)
- chore(ci): update Node.js setup and version (47d6b96)
- chore(ci): use setup-node built-in pnpm cache (d88a3a3)
- chore(ci): update actions/cache to v6 (84e13d9)
- chore: migrate pnpm config to allowBuilds (47c1a89)
- chore(ci): update pnpm action to v6 (ecefb08)
- chore(ci): update pnpm version to 11.25.0 (c10bc72)
- chore: updated package manager version (ee20a6b)
- chore: move dependency build config to workspace (a4ba98b)
- chore(deps): update dependencies (2027791)

### Other Changes
- Merge pull request #13 from fermeridamagni/fermeridamagni/feat-real-intellisense (56c84b2)
- Merge branch 'main' into fermeridamagni/feat-real-intellisense (cc6bb47)

## v1.1.2 - 2026-07-21

Compared to `v1.1.1`

### Fixes
- fix(workflow): correct pull request event type in auto-assign workflow (0bb9631)

### Refactors
- refactor(core): deduplicate sketch logic and enforce strict TypeScript typing (9071c4c)

### Documentation
- docs: add PNPM package management rule to AGENTS.md (e075abb)
- docs: remove Bun package manager requirement from AGENTS.md (a5ac21a)
- docs: add AGENTS.md and rename GEMINI.md to ULTRACITE.md (bb74a4a)
- docs: remove outdated publishing guide (000614f)

### Tests
- test: add VS Code API mock framework and expand unit test coverage (d7e1184)

### Build
- build: convert esbuild config to TypeScript and add Bun configuration (605cba0)

### Chores
- chore: ignore .release directory for release-publisher (2b2725d)
- chore: initialized codegraph (2949cad)
- chore: reorganize .gitignore entries (dfe6a01)

### Other Changes
- sec(cli): harden downloader operations and gRPC client lifecycle (0525172)

## [1.1.1] - 2026-04-28

### 🐛 Bug Fixes
- Fix YAML parsing errors when Arduino CLI config contains Windows paths with backslashes
  - Changed directory paths in generated `arduino-cli.yaml` to use single quotes
  - Prevents YAML parser from reinterpreting escape sequences (e.g., `\U`)
  - Fixes "did not find expected hexdecimal number" parsing errors
  - Added regression test to verify single-quoted path generation

### 👥 Contributors
Thanks to [@CharlesWiiFlowers](https://github.com/CharlesWiiFlowers) for this fix!

## [1.1.0] - 2026-04-08

### ✨ Features
- Add new Arduino tools for upload, serial write, and board selection
  - Introduced `arduino_upload`, `arduino_serial_write`, and `arduino_select_board` Language Model Tools for enhanced Copilot integration
  - Improved upload command error handling and serial monitor write capabilities
- Enhance search functionality and improve package metadata handling
  - Better library search in Library Manager with improved metadata handling in webview
- Enhance library info handling for webview with installation status
  - Improved library information retrieval with installation status tracking in webview explorer

## [1.0.1] - 2026-04-07

### 🐛 Bug Fixes
- **Critical**: Fix webview build not included in published extension
  - Add `compile-webview` step to package script to ensure webview is built before packaging
  - Include `webview/dist/` in published extension via `.vscodeignore` exclusion rule
  - Resolves "Webview build not found" error when using Install Library command
- Correct formatting in FUNDING.yml for GitHub Sponsors configuration
- Ensure CI triggers on specified paths for push and pull_request events

### ♻️ Other Changes
- Update `.vscodeignore` to include additional directories and files
- Remove PLAN.md file containing project research and implementation details

## [1.0.0] - 2026-04-07

Arduino Unified 1.0.0 is the first stable release of the extension.

### ✨ Features
- Add Arduino-specific Chat Tools for Copilot integration.
- Implement activation logic for Arduino Unified extension with service initialization and command registration.
- Implement LibraryManager for managing Arduino libraries with search, install, and uninstall functionality.
- Implement webview for library and platform management.
- Add comprehensive test suite for Arduino Unified extension.
- Add GitHub issue templates and CI/CD workflows for better project management.
- Add publishing guide for Arduino Unified to VS Code Marketplace and Open VSX Registry.
- Add new resource icons and screenshots for improved user experience.
- Update CI configuration and package settings for Node.js 20+ compatibility.
- Normalize paths for cross-platform testing in extension tests.
- Add .gitattributes file to manage line endings and binary files.
- Upgrade GitHub Actions to latest versions and update Node.js to 22.
- Upgrade GitHub Actions and pnpm to latest versions.
- Reorder Node.js setup and pnpm installation in CI workflows.
- Update VS Code version requirements to 1.107.0 in documentation and configuration files.

### 🐛 Bug Fixes
- Update copyright and source links in README.md for clarity.
- Update the VSCE package command to exclude dependencies in CI and publishing workflows.

### ♻️ Other Changes
- Update dependencies.


