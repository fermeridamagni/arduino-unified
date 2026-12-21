# Reproducible Environments (`sketch.yaml`) Reference

Arduino Unified uses the official `arduino-cli` `sketch.yaml` profile specification so projects compile identically across developer machines, CI pipelines, and AI agents.

## Standard `sketch.yaml` Structure

```yaml
default_profile: esp32s3_dev

profiles:
  esp32s3_dev:
    fqbn: esp32:esp32:esp32s3:CDCOnBoot=cdc,PartitionScheme=huge_app
    platforms:
      - platform: esp32:esp32 (3.1.1)
        platform_index_url: https://espressif.github.io/arduino-esp32/package_esp32_index.json
    libraries:
      - ArduinoJson (7.3.0)
      - Adafruit BME280 Library (2.2.4)
    port_config:
      baudrate: "115200"
```

## Key Guidelines for Agents

1. **Audit before mutating**: Run `arduino_sync_environment` (`{ "autoInstall": false }`) to see whether the workspace already has a `sketch.yaml` and what is missing.
2. **Pin versions explicitly**: Prefer `"Library Name (x.y.z)"` and `"packager:arch (x.y.z)"` over floating versions so teammates and CI get deterministic builds.
3. **Include `platform_index_url` for 3rd-party cores**: Official `arduino:*` platforms do not need a custom URL, but ESP32, ESP8266, RP2040, STM32, Teensy, MiniCore, Seeed, and Adafruit cores require their package index URL so Arduino Unified can auto-register and install them.
4. **Respect user confirmation**: Passing `{ "autoInstall": true }` to `arduino_sync_environment` triggers a confirmation prompt in VS Code when `arduinoUnified.mcp.confirmHardwareActions` is enabled.

## Curated 3rd-Party Board Manager Index URLs

| Platform | `platform_index_url` |
| :--- | :--- |
| **Espressif ESP32** | `https://espressif.github.io/arduino-esp32/package_esp32_index.json` |
| **ESP8266 Community** | `https://arduino.esp8266.com/stable/package_esp8266com_index.json` |
| **Raspberry Pi Pico / RP2040** | `https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json` |
| **STM32duino** | `https://github.com/stm32duino/BoardManagerFiles/raw/main/package_stmicroelectronics_index.json` |
| **Teensy (PJRC)** | `https://www.pjrc.com/teensy/package_teensy_index.json` |
| **MCUdude MiniCore** | `https://mcudude.github.io/MiniCore/package_MCUdude_MiniCore_index.json` |
| **Seeed Studio (XIAO / SAMD / nRF52)** | `https://files.seeedstudio.com/arduino/package_seeeduino_index.json` |
| **Adafruit Boards** | `https://adafruit.github.io/arduino-board-index/package_adafruit_index.json` |
