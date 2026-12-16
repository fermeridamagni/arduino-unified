---
name: arduino-unified
description: Build, compile, flash, test, debug, and manage Arduino and embedded C++ projects (.ino, .pde, sketch.yaml) using the Arduino Unified MCP server and toolchain. Trigger this skill whenever the user works with Arduino sketches, ESP32, ESP8266, RP2040/Pico, STM32, AVR/Uno/Nano/Mega, Teensy, microcontroller pinouts, FQBN board options, Arduino libraries, serial monitor output, hardware crash backtraces, Flash/RAM memory budgets, LittleFS/SPIFFS filesystems, or sketch.yaml build profiles—even if they do not explicitly mention "Arduino Unified" or "MCP".
---

# Arduino Unified Hardware Workflow

Drive real Arduino hardware development safely and reproducibly through the **Arduino Unified MCP server** (`arduino-unified`). Instead of guessing board pinouts, library versions, or compiler flags from memory, always ground your edits in live toolchain inspection, compilation diagnostics, and serial feedback.

## 1. Orient Before Writing Hardware Code

Embedded targets vary drastically in logic voltage (3.3 V vs 5 V), peripheral pins, flash partition layouts, and USB serial behavior. Before editing code or suggesting wiring:

1. **Inspect the active board and pinout**: Call `arduino_board_info` (or read `arduino://board/active`). Verify the exact FQBN, active config options, parsed `pins_arduino.h` constants (`SDA`, `SCL`, `MOSI`, `MISO`, `SCK`, `LED_BUILTIN`, etc.), logic voltage, and hardware pin warnings.
2. **Check connected hardware if needed**: Call `arduino_list_ports` to see attached USB/Serial/Network boards. If no board is selected (or the wrong target is active), call `arduino_list_boards` and `arduino_select_board` with `{ "fqbn": "...", "port": "..." }`.
3. **Check reproducible environment state**: If the workspace contains `sketch.yaml`, call `arduino_sync_environment` (`{ "autoInstall": false }`) before installing libraries ad hoc so you respect pinned platform/library versions and profiles.

## 2. Edit, Compile, and Resolve Diagnostics

Never assume Arduino code compiles cleanly—preprocessing (`.ino` prototype generation), core macros, and library APIs differ across AVR, ESP32, RP2040, and STM32.

1. Run `arduino_compile` after making code changes.
2. Inspect structured compiler and IntelliSense errors via `arduino_get_diagnostics` (or `arduino://diagnostics`).
3. When a header is missing (e.g. `DHT.h: No such file or directory`), search with `arduino_library_search` to confirm the exact library name before calling `arduino_install_library`. Prefer pinned versions when working in a `sketch.yaml` project.
4. When a board requires specific build flags (e.g., ESP32-S3 native USB serial `CDCOnBoot=cdc`, larger app partition `PartitionScheme=huge_app`, or old Nano bootloader `cpu=atmega328old`), update them with `arduino_set_board_config` and recompile.
5. Check Flash and RAM headroom after compiling via `arduino_memory_usage` (or `arduino://memory/last-build`), especially on constrained targets (AVR 2 KB SRAM, ESP32 default app partitions).

## 3. Safe Hardware-in-the-Loop Verification (Flash & Serial)

Flashing writes directly to physical hardware that may drive motors, relays, or radios.

1. **Always compile cleanly before flashing** so broken builds never leave hardware in a partial state.
2. **Warn about confirmation prompts**: `arduino_upload` and `arduino_sync_environment` (`autoInstall: true`) may pause for an interactive Allow/Deny prompt inside VS Code when `arduinoUnified.mcp.confirmHardwareActions` is enabled. Let the user know if they need to approve the prompt in VS Code.
3. **Verify empirically on the board**:
   - Call `arduino_serial_capture` (`{ "timeoutMs": 3000, "maxLines": 100 }`) to observe live output after upload.
   - If the sketch prints only during `setup()` and boot logs were missed before capture started, pulse a clean reset with `arduino_reset_board` and capture again.
   - Use `arduino_serial_write` to exercise interactive serial commands or trigger test routines.
   - Use `arduino_serial_read` to inspect buffered output already printed before your turn.

## 4. When the MCP Bridge Is Offline

The `arduino-unified` stdio MCP bridge connects dynamically to a running VS Code window with Arduino Unified active (automatically surviving VS Code reloads).

If a tool call returns an offline error stating that the Arduino Unified VS Code extension is not running:
- Ask the user to open the sketch workspace in VS Code with Arduino Unified enabled (and `arduinoUnified.mcp.enabled: true`), then retry the tool call.
- If the user explicitly wants to proceed without opening VS Code, you may inspect files directly and—only if `arduino-cli` is installed on `PATH`—run non-destructive `arduino-cli` commands (such as `arduino-cli board list` or `arduino-cli compile --fqbn <fqbn>`) while noting that live VS Code Serial Monitor, diagnostics, and board selection state will not update until VS Code is open.

## Reference Guides

Load these references on demand when a task requires deeper detail:

- **`references/mcp-tools.md`**: Full catalog of all 16 MCP tools, 4 resources, and 3 prompts with exact parameter schemas and safety gates. Read when unsure of an argument name or resource URI.
- **`references/hardware-workflows.md`**: MCU safety checklists (3.3 V vs 5 V, ESP32 strapping/ADC2 pins, USB CDC), crash backtrace decoding, AUnit/Unity serial testing, LittleFS/SPIFFS notes, and Flash/RAM optimization tactics. Read when debugging hardware behavior, pin conflicts, crashes, or memory pressure.
- **`references/sketch-yaml.md`**: Official `sketch.yaml` profile syntax, pinned platform/library fields, and curated 3rd-party board index URLs. Read when creating or modifying `sketch.yaml`.
