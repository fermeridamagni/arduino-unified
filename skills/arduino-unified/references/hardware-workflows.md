# Embedded Hardware Workflows & Safety Reference

Load this guide when debugging wiring, MCU quirks, runtime crashes, serial tests, or Flash/RAM limits.

## 1. Microcontroller Pinout & Voltage Safety Checklist

Always confirm details with `arduino_board_info` before recommending pin numbers:

- **Logic Voltage (3.3 V vs 5 V)**:
  - **5 V boards** (Arduino Uno R3, Nano AVR, Mega 2560, Leonardo): Driving 3.3 V sensors directly from 5 V GPIOs without level shifting can permanently damage the peripheral.
  - **3.3 V boards** (ESP32, ESP32-S3, ESP32-C3, ESP8266, RP2040/Pico, Arduino Uno R4/Due/Zero/MKR, STM32): Most pins are **not** 5 V tolerant; warn before connecting 5 V signals.
- **ESP32 Family Gotchas**:
  - **Input-only GPIOs** (classic ESP32): GPIO 34–39 have no internal pull-ups/pull-downs and cannot be used as `OUTPUT`.
  - **SPI Flash pins** (classic ESP32): GPIO 6–11 are connected to internal SPI flash; never reassign them.
  - **Strapping pins**: GPIO 0, 2, 12, 15 (ESP32) or GPIO 0, 3, 45, 46 (ESP32-S3) affect boot mode and flash voltage if pulled externally at reset.
  - **ADC2 + Wi-Fi**: ADC2 channels cannot be read while Wi-Fi is active; use ADC1 pins for analog sensors alongside Wi-Fi.
  - **Native USB CDC**: On ESP32-S3/C3/S2 boards using USB-C directly without a UART bridge, `Serial.print()` output requires `CDCOnBoot=cdc` (set via `arduino_set_board_config`).
- **Arduino Uno / Nano (ATmega328P)**:
  - Pins `0` (`RX`) and `1` (`TX`) share the USB-UART upload interface; avoid external loads on them during flashing.
  - Older Nano clones require `cpu=atmega328old` (`arduino_set_board_config`) when avrdude fails to sync.

## 2. Diagnosing Runtime Crashes & Backtraces

When `arduino_serial_capture` or `arduino_serial_read` shows crash output:

- **ESP32**: Look for `Guru Meditation Error: Core <N> panic'ed (<Reason>)` followed by `Backtrace: 0x400d...`.
  - Common causes: null pointer dereference (`LoadProhibited`), watchdog starvation (`Interrupt wdt timeout` / `Task watchdog got triggered` — add `yield()` or `vTaskDelay()` in long loops), stack overflow (`Stack canary watchpoint triggered`), or ISR calling non-`IRAM_ATTR` / blocking code.
- **ESP8266**: Look for `Exception (<N>): epc1=0x...` and `>>>stack>>>`.
  - Often caused by blocking loops starving the Wi-Fi stack (`yield()` needed) or heap fragmentation from heavy `String` concatenation.
- **ARM Cortex-M (RP2040, SAMD, STM32, Uno R4)**: Look for HardFault register dumps (`PC`, `LR`, `CFSR`, `BFAR`).
- Arduino Unified's **Pro Serial Studio** automatically decodes ELF backtraces via `addr2line` when opened in VS Code; reference the last compiled sketch and inspect the suspect function directly.

## 3. Hardware-in-the-Loop Testing (AUnit / Unity)

Arduino Unified discovers **AUnit** (`test(name)` / `testing(name)`) and **Unity** (`RUN_TEST(...)`) tests natively in VS Code's Testing view:
- Keep test sketches self-contained and print clear serial markers at a standard baud rate (e.g. `115200`).
- When verifying tests over MCP: compile with `arduino_compile` → flash with `arduino_upload` → capture output with `arduino_serial_capture` (`timeoutMs` long enough for the test suite, e.g. `10000`) → confirm every test reports `passed` and zero `failed`.

## 4. Flash & RAM Optimization Tactics

When `arduino_memory_usage` shows Flash or RAM approaching >= 80%:

- **RAM (SRAM / `.data` + `.bss`)**:
  - Move constant string literals to Flash (`F("...")` on AVR, `PROGMEM` / `const` arrays).
  - Replace dynamic Arduino `String` concatenation in loops with fixed-size `char` buffers + `snprintf`.
  - Audit large global buffers, JSON documents (`StaticJsonDocument` / `JsonDocument`), and display framebuffers.
- **Flash (Program Storage / `.text`)**:
  - Check ESP32 partition scheme via `arduino_board_info`; switching `PartitionScheme` to `huge_app` or `min_spiffs` via `arduino_set_board_config` frees substantial app flash when OTA isn't required.
  - Disable unused library features/debug macros and avoid pulling `printf` float formatting or unused heavy headers unless needed.
  - Remind the user they can inspect exact per-symbol and per-library byte attribution in VS Code via **Arduino Unified: Inspect Memory Usage (ELF Analyzer)**.

## 5. Filesystem Images (LittleFS / SPIFFS)

For web assets or config files stored in a sketch's `data/` directory on ESP32, ESP8266, or RP2040:
- Keep static assets inside `<sketchDir>/data/`.
- Confirm the active board's `PartitionScheme` reserves filesystem space before advising the user to run **Arduino Unified: Upload Filesystem Image (LittleFS / SPIFFS)** in VS Code.
