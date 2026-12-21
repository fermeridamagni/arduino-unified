# Arduino Unified

<p align="center">
  <img src="resources/icon.png" alt="Arduino Unified Logo" width="128" height="128">
</p>

<p align="center">
  <strong>The Complete Arduino Development Environment for VS Code</strong><br>
  Zero-config toolchain • Real-time IntelliSense • Reproducible <code>sketch.yaml</code> workspaces • Multi-agent AI, MCP &amp; Agent Skills
</p>

<p align="center">
  <a href="https://github.com/fermeridamagni/arduino-unified"><img src="https://img.shields.io/github/license/fermeridamagni/arduino-unified" alt="License"></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=fermeridamagni.arduino-unified"><img src="https://img.shields.io/visual-studio-marketplace/v/fermeridamagni.arduino-unified" alt="Version"></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=fermeridamagni.arduino-unified"><img src="https://img.shields.io/visual-studio-marketplace/d/fermeridamagni.arduino-unified" alt="Downloads"></a>
</p>

---

## ✨ What is Arduino Unified?

**Arduino Unified** streamlines your embedded workflow by automating the installation and lifecycle of the official Arduino toolchain—including **Arduino CLI**, **Arduino Language Server**, and **Clangd**—directly inside VS Code. No fragmented extensions or hand-crafted `c_cpp_properties.json` files; just fast, reproducible hardware development built on the same gRPC + `arduino-cli` daemon foundation as Arduino IDE 2.x.

### 🎯 Key Highlights

- **🚀 Zero-Config Toolchain** — Auto-downloads and manages `arduino-cli`, `arduino-language-server`, and `clangd` with real-time `.ino`/`.pde` IntelliSense
- **🧭 Dedicated Activity Bar Sidebar** — Native *Workspace & Target*, *Quick Actions*, *Examples Explorer*, and *Connected Devices* views
- **📦 Reproducible `sketch.yaml` Workspaces** — Build profiles, environment snapshots, and automatic missing-dependency sync across machines
- **🎛️ Full Board & FQBN Control** — Search all installed/installable boards (including CH340/CP2102 generic USB-UART boards) and edit FQBN options live
- **📡 Pro Serial Studio, `uPlot` Plotter & Crash Decoder** — Terminal monitor, rich Serial Studio webview, high-speed `uPlot` charting, DTR/RTS reset, auto-reconnect, and live `addr2line` backtrace decoding
- **🔬 Embedded Firmware Tooling** — ELF Flash/RAM Memory Analyzer, LittleFS/SPIFFS/FatFS filesystem uploader, and interactive `pins_arduino.h` Board Pinout Inspector
- **🤖 Multi-Agent AI Hardware Loop** — Portable `arduino-unified` Agent Skill (`SKILL.md`), persistent reload-resilient `stdio` MCP bridge (16 tools, 4 resources, 3 prompts), one-click multi-agent setup wizard for Claude Code, Cursor, Codex, Antigravity, Gemini CLI, and Copilot, plus `@arduino` chat and smart header-install quick fixes
- **🧪 Native VS Code Workflows** — Built-in `arduino` `TaskProvider` (`tasks.json`), AUnit/Unity serial Test Explorer runner, and `cortex-debug` integration
- **🩺 Environment & Connection Doctor** — Built-in diagnostics, conflict detection, and download cache cleaner

---

## 🚀 Features

### 🧭 Activity Bar Sidebar & Examples Explorer

Open the **Arduino Unified** icon in the VS Code Activity Bar to access four native tree views:

- **Workspace & Target** — Active sketch, `sketch.yaml` profile, selected board, port status, clickable FQBN configuration options, and last build Flash/RAM usage summary
- **Quick Actions** — One-click access to Compile, Upload, Serial Monitor, Serial Studio, Serial Plotter, Board/Library Managers, Memory Analyzer, Pinout Inspector, Filesystem Uploader, Environment Doctor, and **Configure AI Agents (MCP & Skills)**
- **Examples** — Browse built-in, platform, and installed library example sketches and safely copy any example into a new editable sketch
- **Connected Devices** — Live USB/Serial/Network board list with quick board selection and inline Serial Monitor launch

### ⚡ Hardened Compile & Upload

- One-click compilation with concurrency locking, task cancellation, and configurable warning levels
- **Unsaved buffer compilation** — Optionally compile unsaved editor buffers via gRPC `source_override` (`arduinoUnified.compile.saveBeforeCompile`)
- Structured compiler diagnostics surfaced directly in the VS Code **Problems** panel
- Direct upload, upload via programmer, bootloader burning, and compiled binary export
- **OTA & Custom Upload Authentication** — Interactive prompts for board-defined upload user fields (e.g., OTA passwords)
- Automatic Serial Monitor pause/resume around uploads so ports stay unlocked

### 🔍 Board Management & FQBN Configuration

- **Real-time board discovery** across USB, Serial, and Network ports
- **All-Boards Picker** — Shows connected boards first, followed by all installed boards (`boardListAll`) and searchable installable boards so CH340/CP2102/FTDI boards never require typing FQBNs manually
- **Interactive Board Configuration Options** (`Arduino Unified: Configure Board Options`) — Configure CPU/bootloader (`atmega328old`), ESP32 Partition Scheme, USB CDC On Boot, PSRAM, upload speed, and more with immediate IntelliSense refresh

### 📦 Reproducible Environments (`sketch.yaml`)

- Auto-detects `sketch.yaml` build profiles and lets you switch profiles (`Arduino Unified: Select Build Profile (sketch.yaml)`)
- **Snapshot Current Environment** — Save your active FQBN, options, pinned platform version, and used libraries into `sketch.yaml`
- **Cross-Project Environment Sync** — Automatically audits `sketch.yaml` on sketch open/switch and surfaces one-click installation for missing board URLs, platforms, or libraries
- Configurable dependency recording (`arduinoUnified.environment.autoRecordDependencies`: `prompt`, `always`, or `never`) when installing new libraries or platforms

### 📚 Library & Board Manager + Environment Doctor

- Modern React webviews for **Library Manager** and **Board Manager** with version selection dropdowns and **Update All**
- Install libraries from the official registry, local **`.zip` archives**, or **Git URLs**
- One-click **Insert `#include`** on installed library cards using real header metadata
- **Curated Board Manager URL Presets** — Add ESP32, ESP8266, RP2040/Pico, STM32duino, Teensy, MCUdude MiniCore, Seeed Studio, and Adafruit package indexes in one click
- **Environment & Connection Doctor** (`Arduino Unified: Run Environment & Connection Doctor`) — Verifies CLI/ALS/Clangd binaries, serial permissions, conflicting VS Code extensions, and cache size, with sanitized Markdown diagnostics ready for bug reports
- **Download Cache Cleaner** (`Arduino Unified: Clean Download Cache`) to reclaim disk space safely

### 🖥️ Serial Monitor, Pro Serial Studio, Plotter & Crash Decoder

- **Serial Monitor** — Integrated VS Code terminal with configurable baud rates (`300`–`921600`), line endings, timestamps, auto-scroll, and **DTR/RTS hardware reset** (`Arduino Unified: Reset Board (DTR/RTS)`)
- **Pro Serial Studio** (`Arduino Unified: Open Serial Studio`) — Dedicated webview terminal with auto-reconnect across board unplugs/uploads, filtering, history, and quick controls
- **Serial Plotter** (`Arduino Unified: Open Serial Plotter`) — High-throughput live multi-channel visualization powered by **`uPlot`**, supporting `label:value` parsing, pause/resume, and CSV export
- **Live Crash & Backtrace Decoder** — Automatically detects ESP32 backtraces, ESP8266 `epc` exceptions, and ARM Cortex-M fault registers in serial output and resolves source file/line frames via the board toolchain's `addr2line`

### 🔬 Embedded Firmware & Hardware Reference Tools

- **Flash/RAM ELF Memory Analyzer** (`Arduino Unified: Inspect Memory Usage (ELF Analyzer)`) — Inspects compiled `.elf` symbols using the toolchain's `nm` binary to break down Flash and RAM consumption by component (Sketch, Libraries, Core) and tracks build-to-build memory deltas
- **Filesystem Image Uploader** (`Arduino Unified: Upload Filesystem Image (LittleFS / SPIFFS)`) — Packs and flashes `data/` folders to LittleFS, SPIFFS, or FatFS partitions (parsing board partition tables automatically)
- **Interactive Board Pinout Inspector** (`Arduino Unified: Show Board Pinout & Reference`) — Parses the selected board variant's `pins_arduino.h` to display I2C, SPI, UART, Analog, LED, and GPIO mappings along with logic voltage and pin safety warnings

### 🤖 Multi-Agent AI Assistance, MCP Server & Portable Skill

#### `@arduino` Chat Participant

Ask questions and drive hardware iterations directly in GitHub Copilot Chat:

```txt
@arduino How do I wire and read a DHT22 temperature sensor on this board?
@arduino Compile my sketch and fix any errors or missing libraries
@arduino Why is Flash usage so high in my last build?
```

`@arduino` uses your currently selected VS Code chat model, supports multi-round tool calling (up to 5 rounds), and automatically attaches live context for:

- Current board, full FQBN options, and port status
- Active `.ino`/C++ file and workspace compiler/IntelliSense diagnostics
- Installed libraries, `sketch.yaml` environment status, and last build memory usage

#### 16 Language Model & MCP Tools

Both `@arduino`/Copilot Agent Mode and external MCP agents can invoke these tools:

| Tool | Capability |
| :--- | :--- |
| `arduino_compile` | Compile the active sketch and return errors, warnings, and Flash/RAM usage |
| `arduino_upload` | Flash the active sketch to the selected board |
| `arduino_board_info` | Query FQBN, config options, parsed `pins_arduino.h` pinout, logic voltage, and warnings |
| `arduino_list_boards` | List installed Arduino boards (optionally filtered by query) |
| `arduino_list_ports` | List live connected USB, Serial, and Network ports and auto-detected boards |
| `arduino_select_board` | Select the active board and optional port (programmatically via FQBN or via picker) |
| `arduino_set_board_config` | Set an FQBN config option (e.g. `cpu`, `PartitionScheme`, `CDCOnBoot`) |
| `arduino_library_search` | Search the official Arduino library registry |
| `arduino_install_library` | Install a library by name and optional pinned version |
| `arduino_serial_read` | Read recent buffered Serial Monitor output |
| `arduino_serial_capture` | Capture live serial lines for a timeout window or line count |
| `arduino_serial_write` | Send string commands to the connected board's serial port |
| `arduino_reset_board` | Pulse DTR/RTS to hardware-reset the connected board |
| `arduino_get_diagnostics` | Read active compiler and IntelliSense diagnostics across the workspace |
| `arduino_memory_usage` | Inspect Flash/RAM section sizes and build-over-build deltas from the last build |
| `arduino_sync_environment` | Audit `sketch.yaml` for missing dependencies and optionally auto-install them |

#### 🔌 Multi-Agent Support: Persistent MCP Bridge & Portable Agent Skill

Arduino Unified works across **Claude Code**, **Cursor**, **OpenAI Codex CLI**, **Antigravity**, **Gemini CLI**, **GitHub Copilot**, **Windsurf**, **Cline**, and **OpenCode**—not just GitHub Copilot inside VS Code.

##### Quick Setup

1. **In VS Code (Recommended)** — Run **`Arduino Unified: Configure AI Agents (MCP & Skills)`** from the Command Palette or the **Quick Actions** sidebar to non-destructively merge MCP configs and install the portable `arduino-unified` Agent Skill for your selected agents (workspace or global scope).
2. **Standalone Agent Skill CLI** — Install the portable `agentskills.io` skill directly from this repository into any supported agent:

```bash
npx skills add fermeridamagni/arduino-unified
```

3. **Manual Clipboard Config** — Run **`Arduino Unified: Copy Local MCP Server Config`** to copy either the **Persistent `stdio` Bridge** snippet (recommended) or the **Current Session HTTP Endpoint** snippet.

##### Supported AI Agents

| Agent | MCP Config Path (Workspace / Global) | Agent Skill Path | Transport & Discovery |
| :--- | :--- | :--- | :--- |
| **Claude Code** | `.mcp.json` / `~/.claude.json` | `.claude/skills/arduino-unified/` | Persistent `stdio` bridge (`mcpServers`) |
| **Cursor** | `.cursor/mcp.json` / `~/.cursor/mcp.json` | `.cursor/skills/arduino-unified/` | Persistent `stdio` bridge (`mcpServers`) |
| **OpenAI Codex CLI** | `.codex/config.toml` / `~/.codex/config.toml` | `.agents/skills/arduino-unified/` | Persistent `stdio` bridge (`[mcp_servers.arduino-unified]`) |
| **VS Code / GitHub Copilot** | Native `mcpServerDefinitionProviders` (+ optional `.vscode/mcp.json`) | Native `chatSkills` (+ optional `.github/skills/arduino-unified/`) | Auto-registered HTTP MCP + bundled `SKILL.md` |
| **Antigravity / Gemini CLI** | `.gemini/settings.json` / `~/.gemini/settings.json` | `.agents/skills/arduino-unified/` | Persistent `stdio` bridge (`mcpServers`) |
| **Windsurf / Cline / Roo / OpenCode** | Generic `stdio` JSON snippet (copied by wizard) | `.agents/skills/arduino-unified/` | Persistent `stdio` bridge (`mcpServers`) |

##### How Persistence & Safety Work

- **Reload-Resilient `stdio` Bridge** — On activation, Arduino Unified syncs its standalone zero-dependency bridge to `~/.arduino-unified/mcp-bridge.js` and publishes live window port/token metadata to `~/.arduino-unified/mcp-sessions.json` (`0600`). External agents stay connected across VS Code reloads and extension version upgrades without storing Bearer tokens in workspace files.
- **Portable Agent Skill (`skills/arduino-unified/`)** — Bundles `SKILL.md` plus modular reference guides (`references/mcp-tools.md`, `references/hardware-workflows.md`, `references/sketch-yaml.md`) teaching agents pinout/voltage safety checks, compile-flash-serial loops, crash decoding, and `sketch.yaml` management.
- **MCP Resources (4)** — `arduino://board/active`, `arduino://environment`, `arduino://diagnostics`, and `arduino://memory/last-build`.
- **MCP Prompts (3)** — `arduino_compile_and_fix`, `arduino_hardware_verify`, and `arduino_sync_environment`.
- **Hardware Safety Gate** — Flashing firmware (`arduino_upload`) and auto-installing `sketch.yaml` dependencies (`arduino_sync_environment`) prompt for user confirmation inside VS Code by default (`arduinoUnified.mcp.confirmHardwareActions`).

#### 💡 Smart Code Actions

- **Search & Install Missing Library** quick fix on `'Header.h' file not found` diagnostics
- Suggest `pinMode()` calls for undeclared pins
- **"Explain Error with Copilot"** quick fix on compilation errors

### 🧠 Language Support, Native Tasks, Testing & Debugging

- **Real-Time IntelliSense** powered by auto-managed `arduino-language-server` (`0.7.7`) and `clangd` (`14.0.0`), with `.ino`/`.pde` TextMate grammar, build-completion refresh, and `clang-format` code formatting
- **Native VS Code `TaskProvider`** — Define `type: "arduino"` tasks in `.vscode/tasks.json` for `compile`, `upload`, `exportBinary`, and `uploadFilesystem`
- **Hardware Serial Test Explorer** — Discovers **AUnit** (`test(...)`, `testing(...)`) and **Unity** (`RUN_TEST(...)`) tests in your workspace, flashes the board, and streams live pass/fail/skip results into VS Code's Testing sidebar
- **Hardware Debugging** — JTAG/SWD debugging via `cortex-debug`, optimize-for-debug builds, and per-board debug support checks

---

## 📦 Installation

### From VS Code Marketplace or Open VSX

1. Open VS Code (or a compatible editor using Open VSX)
2. Go to Extensions (`Ctrl+Shift+X` / `Cmd+Shift+X`)
3. Search for **"Arduino Unified"**
4. Click **Install**

### First Launch

On first activation in an Arduino workspace (or when opening a `.ino`/`.pde` file), Arduino Unified will:

1. Download and configure `arduino-cli`, `arduino-language-server`, and `clangd` (if custom paths are not configured)
2. Initialize the Arduino configuration and update package/library indexes
3. Start the local `arduino-cli` gRPC daemon and real-time board discovery

---

## 🎓 Getting Started

1. **Create or Open a Sketch**: Run `Arduino Unified: New Sketch` or open any folder containing a `.ino`/`.pde` file.
2. **Select Your Board & Options**: Click the board item in the status bar (or open the **Arduino Unified** Activity Bar sidebar) → `Arduino Unified: Select Board & Port`, then tune FQBN options via `Arduino Unified: Configure Board Options`.
3. **Compile**: Click the `✓` icon in the editor title bar or run `Arduino Unified: Compile Sketch`.
4. **Upload**: Click the `↑` icon in the editor title bar or run `Arduino Unified: Upload Sketch`.
5. **Monitor & Plot**: Click the `🔌` or `📈` icons in the editor title bar, or launch `Arduino Unified: Open Serial Studio`.
6. **Connect AI Agents (Optional)**: Run `Arduino Unified: Configure AI Agents (MCP & Skills)` to set up Claude Code, Cursor, Codex CLI, Antigravity, Gemini CLI, or Copilot with the persistent `stdio` MCP bridge and portable `arduino-unified` Agent Skill (or run `npx skills add fermeridamagni/arduino-unified`).

### Example `tasks.json` Integration

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "type": "arduino",
      "action": "compile",
      "label": "Arduino: Compile",
      "group": { "kind": "build", "isDefault": true }
    },
    {
      "type": "arduino",
      "action": "upload",
      "label": "Arduino: Upload"
    }
  ]
}
```

---

## ⚙️ Configuration

All settings are namespaced under `arduinoUnified.*`:

```jsonc
{
  // Toolchain & Language Server (leave paths empty for auto-managed downloads)
  "arduinoUnified.cli.path": "",
  "arduinoUnified.cli.version": "1.4.1",
  "arduinoUnified.languageServer.path": "",
  "arduinoUnified.languageServer.version": "0.7.7",
  "arduinoUnified.languageServer.log": false,
  "arduinoUnified.clangd.path": "",
  "arduinoUnified.clangd.version": "14.0.0",
  "arduinoUnified.formatter.path": "",

  // Sketchbook & Board Manager
  "arduinoUnified.sketchbook.path": "",
  "arduinoUnified.boardManager.additionalUrls": [
    "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
    "https://arduino.esp8266.com/stable/package_esp8266com_index.json"
  ],

  // Compilation & Upload
  "arduinoUnified.compile.verbose": false,
  "arduinoUnified.compile.warnings": "none", // "none" | "default" | "more" | "all"
  "arduinoUnified.compile.optimizeForDebug": false,
  "arduinoUnified.compile.saveBeforeCompile": true,
  "arduinoUnified.upload.verbose": false,
  "arduinoUnified.upload.verify": false,
  "arduinoUnified.upload.autoVerify": true,

  // Serial Monitor
  "arduinoUnified.monitor.baudRate": 9600,
  "arduinoUnified.monitor.lineEnding": "nl", // "none" | "nl" | "cr" | "nlcr"
  "arduinoUnified.monitor.autoScroll": true,
  "arduinoUnified.monitor.timestamp": false,

  // Reproducible Environment Sync (sketch.yaml)
  "arduinoUnified.environment.autoCheck": true,
  "arduinoUnified.environment.autoRecordDependencies": "prompt", // "prompt" | "always" | "never"

  // Local MCP Server, Persistent stdio Bridge & Hardware Testing
  "arduinoUnified.mcp.enabled": true,
  "arduinoUnified.mcp.confirmHardwareActions": true,
  "arduinoUnified.testing.timeoutMs": 30000,

  // New Sketch Template
  "arduinoUnified.sketch.template": "void setup() {\n  // put your setup code here, to run once:\n}\n\nvoid loop() {\n  // put your main code here, to run repeatedly:\n}\n"
}
```

---

## 🌐 Supported Boards

### Official Arduino Boards

- Arduino UNO (R3 / R4), Mega, Nano, Micro, Leonardo
- Arduino Due, Zero, MKR series
- Arduino Portenta, Opta, Giga, Nicla

### Built-In One-Click 3rd-Party Presets

Open **Board Manager** → **Manage Board URLs** to enable curated official package indexes in one click:

- **Espressif ESP32** (`https://espressif.github.io/arduino-esp32/package_esp32_index.json`)
- **ESP8266 Community** (`https://arduino.esp8266.com/stable/package_esp8266com_index.json`)
- **Raspberry Pi Pico / RP2040** (Earle Philhower)
- **STM32duino** (STMicroelectronics)
- **Teensy** (PJRC)
- **MCUdude MiniCore** (ATmega328/168/88/8)
- **Seeed Studio** (XIAO / SAMD / nRF52)
- **Adafruit Boards** (SAMD / Feather / nRF52)
- Plus any custom Arduino Board Manager URL

---

## 🎨 Screenshots

### Board Selection & Compilation

![Board Selection](resources/screenshots/board-selection.png)

### Serial Monitor & Plotter

![Serial Monitor](resources/screenshots/serial-monitor.png)

### Library Manager

![Library Manager](resources/screenshots/library-manager.png)

### AI Chat Assistant

![AI Chat](resources/screenshots/ai-chat.png)

---

## 🏗️ Architecture

```txt
┌─────────────────────────────────────────────────────────────────────────┐
│     External AI Agents (Claude Code, Cursor, Codex, Antigravity…)       │
│  skills/arduino-unified/SKILL.md  •  ~/.arduino-unified/mcp-bridge.js   │
└──────────────────────────────────────────────┬──────────────────────────┘
                                               │ stdio ↔ 127.0.0.1 HTTP
┌──────────────────────────────────────────────▼──────────────────────────┐
│                          VS Code Extension Host                         │
│                                                                         │
│  ┌──────────────┐  ┌───────────────┐  ┌──────────────┐  ┌────────────┐ │
│  │ Activity Bar │  │ React/Vite    │  │ @arduino AI  │  │ Tasks &    │ │
│  │ TreeViews &  │  │ Webviews (6)  │  │ 16 Tools,    │  │ Serial     │ │
│  │ Commands     │  │ (uPlot, etc.) │  │ MCP & Skill  │  │ TestRunner │ │
│  └──────┬───────┘  └───────┬───────┘  └──────┬───────┘  └─────┬──────┘ │
│         └──────────────────┴────────┬────────┴────────────────┘        │
│                                     │                                   │
│  ┌──────────────────────┐   ┌───────▼────────┐   ┌───────────────────┐ │
│  │ ExtensionStateStore  │◄─►│  gRPC Client   │   │ Language Client   │ │
│  │ & sketch.yaml Sync   │   │ (Proto-based)  │   │ (ALS + Clangd)    │ │
│  └──────────────────────┘   └───────┬────────┘   └─────────┬─────────┘ │
└─────────────────────────────────────┼──────────────────────┼───────────┘
                                      │                      │
                             ┌────────▼────────┐    ┌────────▼─────────┐
                             │  arduino-cli    │    │ arduino-language │
                             │     daemon      │    │ -server + clangd │
                             └────────┬────────┘    └──────────────────┘
                                      │
          ┌───────────────┬───────────┼───────────┬───────────────┐
     ┌────▼────┐     ┌────▼────┐ ┌────▼────┐ ┌────▼────┐    ┌─────▼─────┐
     │  Board  │     │ Compile │ │ Upload  │ │ Serial  │    │ ELF / FS  │
     │Discovery│     │ & Core  │ │ & OTA   │ │ Monitor │    │ & Crash   │
     └─────────┘     └─────────┘ └─────────┘ └─────────┘    │ Tooling   │
                                                            └───────────┘
```

### Key Components

- **gRPC Communication** — Type-safe protobuf client communicating with a local `arduino-cli` daemon
- **Language Server Integration** — Auto-managed `arduino-language-server` + `clangd` backed by `vscode-languageclient`
- **React 19 + Vite 8 + Tailwind CSS v4 Webviews** — Six panels in the `webview/` workspace: Library Explorer, Board/Platform Manager, Pro Serial Studio, `uPlot` Serial Plotter, ELF Memory Analyzer, and Board Pinout Inspector
- **Multi-Agent AI, MCP & Agent Skill** — `@arduino` chat participant, 16 Language Model & MCP tools, 4 resources, 3 workflow prompts, persistent reload-resilient `stdio` MCP bridge (`~/.arduino-unified/mcp-bridge.js`), portable `skills/arduino-unified/` Agent Skill (`agentskills.io` + `contributes.chatSkills`), and one-click multi-agent setup wizard
- **Reproducible Workspace Engine** — `sketch.yaml` profile parser, environment auditor, and one-click dependency sync
- **Unified Bun Workspace & Native Bundler** — Single root + `webview` Bun workspace (`bun.lock`) with `build.ts` (`Bun.build`) compiling `dist/extension.js` and `dist/mcp-bridge.js` for Node.js CJS

---

## 🔧 Development

### Prerequisites

- **Bun** 1.4+ (pinned via `packageManager` in `package.json`; sole package manager, workspace manager, `Bun.build` bundler, script runner, and unit test runner)
- **Node.js** 24+ (`engines.node: >=24.0.0`; runtime only for VS Code Extension Host integration tests, `dist/mcp-bridge.js`, and VSIX CLIs)
- **VS Code** 1.107.0+

### Building from Source

```bash
# Clone the repository
git clone https://github.com/fermeridamagni/arduino-unified.git
cd arduino-unified

# Install root and webview workspace dependencies (single unified bun.lock)
bun install

# Type-check, lint, and build the extension + webviews
bun run compile

# Watch mode: rebuild webview, Bun.build bundles, and tsc concurrently
bun run watch

# Create a production build (minified, no sourcemaps)
bun run package

# Package a local .vsix archive
bunx @vscode/vsce package --no-dependencies
```

### Common Scripts

| Script | What It Does |
| :--- | :--- |
| `bun run compile` | Builds `webview/`, type-checks, lints with Ultracite, and bundles `dist/extension.js` + `dist/mcp-bridge.js` via `build.ts` |
| `bun run compile-webview` | Builds only the `webview/` React + Vite workspace (`bun run --filter webview build`) |
| `bun run watch` | Runs `watch:webview`, `watch:bundle`, and `watch:tsc` concurrently via `bun run --parallel` |
| `bun run package` | Production build (`bun build.ts --production`, removes stale `.map` files) |
| `bun run test:bun` | Fast mocked unit tests across `test/` via `bun test` + `bunfig.toml` |
| `bun run test` | Full VS Code Extension Host integration tests via `@vscode/test-cli` |
| `bun run check-types` | Strict TypeScript verification (`tsc --noEmit`) |
| `bun run check` / `bun run fix` | Ultracite / Biome lint & format check or auto-fix |

### Running Tests

```bash
# Fast mocked unit tests (Bun)
bun run test:bun

# Full VS Code Extension Host integration tests
bun run test
```

### Code Quality

This project uses [Ultracite](https://github.com/haydenbleasel/ultracite) (Biome preset) and strict TypeScript:

```bash
# Type-check TypeScript
bun run check-types

# Check formatting & lint rules
bun run check

# Auto-fix formatting & lint issues
bun run fix
```

---

## 🤝 Contributing

We welcome contributions! Please see [CONTRIBUTING.md](CONTRIBUTING.md) for details on:

- Code of conduct
- Development workflow
- Coding standards
- Pull request process

---

## 🐛 Reporting Issues

Found a bug or have a feature request? Please run **`Arduino Unified: Run Environment & Connection Doctor`** to capture sanitized environment diagnostics, then open an issue on [GitHub Issues](https://github.com/fermeridamagni/arduino-unified/issues).

For security vulnerabilities, please see [SECURITY.md](SECURITY.md).

---

## 📄 License

This project is licensed under the **GNU General Public License v3.0** — see the [LICENSE](LICENSE) file for details.

### Third-Party Components

Arduino Unified includes the following third-party components:

#### Arduino CLI Protocol Buffer Definitions

- **Copyright**: 2024 ARDUINO SA [Arduino](https://www.arduino.cc/)
- **License**: Apache License 2.0
- **Source**: [Arduino CLI](https://github.com/arduino/arduino-cli)
- **Files**: `src/cli/proto/cc/arduino/cli/commands/v1/*.proto`

These protocol buffer definitions are used for gRPC communication with the Arduino CLI daemon.

#### Protocol Buffers - Google's Data Interchange Format

- **Copyright**: 2008 Google Inc.
- **License**: BSD 3-Clause License
- **Source**: [Protocol Buffers](https://github.com/protocolbuffers/protobuf)
- **Files**: `src/cli/proto/google/protobuf/*.proto`, `src/cli/proto/google/rpc/*.proto`

These are standard Google Protocol Buffer definitions used for message serialization.

---

## 🙏 Acknowledgments

- **Arduino Team** — For Arduino CLI and Arduino Language Server
- **Microsoft** — For VS Code and GitHub Copilot
- **Community** — For feedback, bug reports, and contributions

---

## 📮 Support

- **Documentation**: [GitHub Wiki](https://github.com/fermeridamagni/arduino-unified/wiki)
- **Discussions**: [GitHub Discussions](https://github.com/fermeridamagni/arduino-unified/discussions)
- **Issues**: [GitHub Issues](https://github.com/fermeridamagni/arduino-unified/issues)

---

<p align="center">
  Made with ❤️ by fermeridamagni
</p>
