import type { BoardUrlPresetDTO } from "../webview/protocol";

/**
 * Curated third-party Arduino Board Manager package index URLs.
 * Lets users add ESP32, ESP8266, RP2040, STM32, Teensy, ATTiny, Seeed,
 * and Adafruit boards in one click without hunting down JSON URLs manually.
 */
export const BOARD_URL_PRESETS: readonly BoardUrlPresetDTO[] = [
  {
    id: "esp32",
    name: "Espressif ESP32",
    url: "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
  },
  {
    id: "esp8266",
    name: "ESP8266 Community",
    url: "https://arduino.esp8266.com/stable/package_esp8266com_index.json",
  },
  {
    id: "rp2040",
    name: "Raspberry Pi Pico / RP2040 (Earle Philhower)",
    url: "https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json",
  },
  {
    id: "stm32",
    name: "STM32duino (STMicroelectronics)",
    url: "https://github.com/stm32duino/BoardManagerFiles/raw/main/package_stmicroelectronics_index.json",
  },
  {
    id: "teensy",
    name: "Teensy (PJRC)",
    url: "https://www.pjrc.com/teensy/package_teensy_index.json",
  },
  {
    id: "mcudude-minicore",
    name: "MCUdude MiniCore (ATmega328/168/88/8)",
    url: "https://mcudude.github.io/MiniCore/package_MCUdude_MiniCore_index.json",
  },
  {
    id: "seeed",
    name: "Seeed Studio (XIAO / SAMD / nRF52)",
    url: "https://files.seeedstudio.com/arduino/package_seeeduino_boards_index.json",
  },
  {
    id: "adafruit",
    name: "Adafruit Boards (SAMD / Feather / nRF52)",
    url: "https://adafruit.github.io/arduino-board-index/package_adafruit_index.json",
  },
];

/**
 * Compares two semver-like version strings in descending order (newest first).
 */
export function compareVersionsDesc(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((s) => Number.parseInt(s, 10));
  const pb = b.split(/[.-]/).map((s) => Number.parseInt(s, 10));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = Number.isNaN(pa[i]) ? 0 : (pa[i] ?? 0);
    const nb = Number.isNaN(pb[i]) ? 0 : (pb[i] ?? 0);
    if (na !== nb) {
      return nb - na;
    }
  }
  return b.localeCompare(a);
}
