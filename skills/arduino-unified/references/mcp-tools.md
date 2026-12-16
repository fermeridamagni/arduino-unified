# Arduino Unified MCP Reference

Complete reference for the **Arduino Unified** MCP server (`2025-03-26`), exposed natively to VS Code via `mcpServerDefinitionProviders` and to external AI agents (Claude Code, Cursor, OpenAI Codex CLI, Antigravity, Gemini CLI, Windsurf, Cline, OpenCode) via the persistent stdio bridge (`~/.arduino-unified/mcp-bridge.js`).

## Tools (16)

### Build & Diagnostics
| Tool | Parameters | Safety Gate | Purpose |
| :--- | :--- | :---: | :--- |
| `arduino_compile` | `{}` | No | Compile the active sketch; returns errors, warnings, and Flash/RAM section sizes. |
| `arduino_upload` | `{}` | **Yes** | Compile (if `upload.autoVerify`) and flash firmware to the active board and port. |
| `arduino_get_diagnostics` | `{}` | No | Return active compiler and clangd/ALS diagnostics across workspace files. |
| `arduino_memory_usage` | `{}` | No | Return Flash/RAM section sizes, percentages, and build-over-build deltas from the latest build. |

### Boards, Ports & FQBN Options
| Tool | Parameters | Safety Gate | Purpose |
| :--- | :--- | :---: | :--- |
| `arduino_board_info` | `{}` | No | Selected board's FQBN, config options, parsed `pins_arduino.h` pinout, logic voltage, and hardware warnings. |
| `arduino_list_boards` | `{ query?: string }` | No | List installed Arduino boards (up to 50), optionally filtered by query. |
| `arduino_list_ports` | `{}` | No | List live connected USB, Serial, and Network ports plus auto-detected boards. |
| `arduino_select_board` | `{ fqbn: string, name?: string, port?: string }` | No | Programmatically select the active board (and optional port) without opening a blocking UI picker. |
| `arduino_set_board_config` | `{ option: string, value: string }` | No | Set an FQBN menu option (e.g. `cpu=atmega328old`, `PartitionScheme=huge_app`, `CDCOnBoot=cdc`). |

### Libraries & Environment Sync
| Tool | Parameters | Safety Gate | Purpose |
| :--- | :--- | :---: | :--- |
| `arduino_library_search` | `{ query: string }` | No | Search the official Arduino library registry (returns name, version, installed flag, description). |
| `arduino_install_library` | `{ name: string, version?: string }` | No | Install an Arduino library by exact name and optional pinned version. |
| `arduino_sync_environment` | `{ autoInstall?: boolean }` | **Yes** (when `autoInstall: true`) | Audit `sketch.yaml` for missing URLs, platforms, libraries, or tools, and optionally install them. |

### Serial Monitor & Hardware Control
| Tool | Parameters | Safety Gate | Purpose |
| :--- | :--- | :---: | :--- |
| `arduino_serial_read` | `{}` | No | Read recent buffered lines from the connected Serial Monitor. |
| `arduino_serial_capture` | `{ timeoutMs?: number, maxLines?: number }` | No | Stream and capture live serial output (defaults: `3000` ms, `100` lines). |
| `arduino_serial_write` | `{ data: string }` | No | Send a string payload to the connected board's serial port. |
| `arduino_reset_board` | `{}` | No | Hardware-reset the connected board via a DTR/RTS pulse. |

> **Safety Gate Note**: Tools marked **Yes** prompt the user inside VS Code (`Allow` / `Deny`) whenever `arduinoUnified.mcp.confirmHardwareActions` is `true` (default).

## Resources (4)

| URI | MIME Type | Contents |
| :--- | :--- | :--- |
| `arduino://board/active` | `application/json` | Active board selection, full FQBN with options, parsed `pins_arduino.h` pinout, and warnings. |
| `arduino://environment` | `application/json` | Latest `sketch.yaml` environment audit summary and missing items count. |
| `arduino://diagnostics` | `application/json` | Active workspace compiler and IntelliSense diagnostics. |
| `arduino://memory/last-build` | `application/json` | Latest Flash/RAM section breakdown and deltas. |

## Prompts (3)

| Prompt Name | Optional Arguments | Workflow |
| :--- | :--- | :--- |
| `arduino_compile_and_fix` | `focus` | Orient on board → compile → inspect diagnostics → install missing libs → fix → re-verify & check memory. |
| `arduino_hardware_verify` | `expectedOutput` | Check pinout & ports → compile → upload → capture serial output (with reset if needed). |
| `arduino_sync_environment` | `autoInstall` (`"true"` / `"false"`) | Audit `sketch.yaml` and reconcile missing board URLs, platforms, or libraries. |
