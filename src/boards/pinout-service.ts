import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import { parseBuildPropertiesMap } from "../commands/upload-filesystem";
import type {
  BoardPinoutHostMessage,
  BoardPinoutWebviewRequest,
  PinDefinitionDTO,
  PinWarningDTO,
} from "../webview/protocol";
import type { WebviewProvider } from "../webview/webview-provider";
import type { BoardConfigStore } from "./config-store";
import type { BoardSelector } from "./selector";

const PINOUT_PANEL_ID = "arduinoUnified.boardPinout";

const DEFINE_PIN_PATTERN =
  /^\s*#\s*define\s+(SDA|SCL|MOSI|MISO|SCK|SS|LED_BUILTIN|TX|RX|PIN_SERIAL_TX|PIN_SERIAL_RX|A\d{1,2}|D\d{1,2}|NUM_DIGITAL_PINS|NUM_ANALOG_INPUTS)\s+\(?([^/\n)]+)\)?/gm;

const CONST_PIN_PATTERN =
  /^\s*static\s+const\s+(?:uint8_t|int|unsigned\s+char)\s+(SDA|SCL|MOSI|MISO|SCK|SS|LED_BUILTIN|TX|RX|A\d{1,2}|D\d{1,2})\s*=\s*([^;]+);/gm;

export interface BoardPinoutData {
  boardName: string;
  fqbn: string;
  logicVoltage: string;
  pinoutUrl?: string;
  pins: PinDefinitionDTO[];
  variantHeaderPath?: string;
  warnings: PinWarningDTO[];
}

function classifyPinRole(name: string): string {
  if (name === "SDA" || name === "SCL") {
    return "I2C";
  }
  if (name === "MOSI" || name === "MISO" || name === "SCK" || name === "SS") {
    return "SPI";
  }
  if (name.includes("TX") || name.includes("RX")) {
    return "UART";
  }
  if (name === "LED_BUILTIN") {
    return "LED";
  }
  if (/^A\d+$/.test(name)) {
    return "Analog";
  }
  if (name.startsWith("NUM_")) {
    return "Info";
  }
  return "GPIO";
}

/**
 * Parses a board variant's `pins_arduino.h` file to extract real bus and I/O
 * pin mappings (`SDA`, `SCL`, `MOSI`, `MISO`, `SCK`, `SS`, `LED_BUILTIN`, `TX/RX`, `A0..`).
 */
export function parsePinsArduinoHeader(content: string): PinDefinitionDTO[] {
  const byName = new Map<string, PinDefinitionDTO>();

  const record = (name: string, rawVal: string): void => {
    const value = rawVal
      .trim()
      .replace(/\/\*.*?\*\//g, "")
      .trim();
    if (!value || byName.has(name)) {
      return;
    }
    byName.set(name, {
      name,
      value,
      role: classifyPinRole(name),
    });
  };

  DEFINE_PIN_PATTERN.lastIndex = 0;
  let match = DEFINE_PIN_PATTERN.exec(content);
  while (match !== null) {
    record(match[1], match[2]);
    match = DEFINE_PIN_PATTERN.exec(content);
  }

  CONST_PIN_PATTERN.lastIndex = 0;
  match = CONST_PIN_PATTERN.exec(content);
  while (match !== null) {
    record(match[1], match[2]);
    match = CONST_PIN_PATTERN.exec(content);
  }

  return [...byName.values()];
}

/**
 * Returns curated MCU voltage and pin safety warnings for popular Arduino architectures.
 */
export function getHardwareMetadataForFqbn(fqbn: string): {
  logicVoltage: string;
  warnings: PinWarningDTO[];
} {
  const lower = fqbn.toLowerCase();

  if (lower.includes("esp32s3")) {
    return {
      logicVoltage: "3.3V (NOT 5V tolerant)",
      warnings: [
        {
          pins: "GPIO0, GPIO3, GPIO45, GPIO46",
          severity: "warning",
          text: "Strapping pins — avoid pulling to unexpected logic levels during boot.",
        },
        {
          pins: "GPIO19, GPIO20",
          severity: "info",
          text: "Native USB D-/D+ pins — avoid reassigning when using USB CDC Serial.",
        },
        {
          pins: "GPIO35–GPIO37",
          severity: "warning",
          text: "Reserved for Octal PSRAM/Flash on OPI modules.",
        },
      ],
    };
  }

  if (lower.includes(":esp32:")) {
    return {
      logicVoltage: "3.3V (NOT 5V tolerant)",
      warnings: [
        {
          pins: "GPIO34–GPIO39",
          severity: "warning",
          text: "Input-only pins — no internal pull-up/pull-down resistors and cannot output.",
        },
        {
          pins: "GPIO0, GPIO2, GPIO5, GPIO12, GPIO15",
          severity: "warning",
          text: "Boot strapping pins — pulling GPIO12 HIGH at boot can cause flash voltage failure.",
        },
        {
          pins: "ADC2 (GPIO0,2,4,12–15,25–27)",
          severity: "warning",
          text: "ADC2 channels cannot be used for analogRead() while Wi-Fi is active; use ADC1 (GPIO32–39).",
        },
        {
          pins: "GPIO6–GPIO11",
          severity: "error",
          text: "Connected to integrated SPI flash — never use for general I/O.",
        },
      ],
    };
  }

  if (lower.includes(":esp8266:")) {
    return {
      logicVoltage: "3.3V (NOT 5V tolerant; ADC max 1.0V/3.3V via divider)",
      warnings: [
        {
          pins: "GPIO0, GPIO2, GPIO15",
          severity: "warning",
          text: "Boot mode pins — GPIO15 must stay LOW and GPIO0/2 HIGH at boot.",
        },
        {
          pins: "GPIO16 (D0)",
          severity: "info",
          text: "Supports wake from deep sleep; no PWM, I2C, or external interrupts.",
        },
      ],
    };
  }

  if (lower.includes(":rp2040:")) {
    return {
      logicVoltage: "3.3V (NOT 5V tolerant)",
      warnings: [
        {
          pins: "GP26–GP29 (A0–A3)",
          severity: "info",
          text: "Only GP26–GP29 support 12-bit ADC input (max 3.3V).",
        },
        {
          pins: "GP23–GP25",
          severity: "info",
          text: "On Raspberry Pi Pico, GP25 is LED_BUILTIN (or WL_GPIO0 on Pico W via CYW43).",
        },
      ],
    };
  }

  if (lower.includes("renesas_uno")) {
    return {
      logicVoltage: "5V (RA4M1 8 mA max per GPIO)",
      warnings: [
        {
          pins: "All GPIOs",
          severity: "warning",
          text: "UNO R4 GPIO sink/source limit is 8 mA per pin (much lower than AVR UNO's 20–40 mA).",
        },
        {
          pins: "A0 (DAC)",
          severity: "info",
          text: "Pin A0 supports true 12-bit analog DAC output.",
        },
      ],
    };
  }

  if (lower.includes(":avr:")) {
    return {
      logicVoltage: "5V (40 mA absolute max, 20 mA recommended per pin)",
      warnings: [
        {
          pins: "D0 (RX), D1 (TX)",
          severity: "warning",
          text: "Shared with USB-Serial uploader — disconnect peripherals during sketch upload.",
        },
        {
          pins: "A6, A7 (Nano/Mini)",
          severity: "info",
          text: "Analog input-only pins — cannot be used with digitalWrite().",
        },
      ],
    };
  }

  return {
    logicVoltage: "Check board datasheet (3.3V or 5V)",
    warnings: [],
  };
}

/**
 * Resolves full pinout definitions and hardware warnings for an FQBN by
 * querying `boardDetails()` and reading the installed `pins_arduino.h`.
 */
export async function resolveBoardPinout(
  client: ArduinoGrpcClient,
  fqbn: string,
  boardNameFallback?: string
): Promise<BoardPinoutData> {
  const meta = getHardwareMetadataForFqbn(fqbn);
  let boardName = boardNameFallback ?? fqbn;
  let pinoutUrl: string | undefined;
  let variantHeaderPath: string | undefined;
  let pins: PinDefinitionDTO[] = [];

  try {
    const details = await client.boardDetails(fqbn);
    if (typeof details.name === "string" && details.name) {
      boardName = details.name;
    }
    if (typeof details.pinout === "string" && details.pinout) {
      pinoutUrl = details.pinout;
    }
    const props = parseBuildPropertiesMap(
      (details.buildProperties ?? details.build_properties) as
        | string[]
        | undefined
    );
    const variantPath = props.get("build.variant.path");
    if (variantPath) {
      const candidate = path.join(variantPath, "pins_arduino.h");
      try {
        const headerText = await fs.promises.readFile(candidate, "utf8");
        variantHeaderPath = candidate;
        pins = parsePinsArduinoHeader(headerText);
      } catch {
        // Variant header not found
      }
    }
  } catch {
    // Graceful fallback to curated hardware metadata
  }

  return {
    boardName,
    fqbn,
    logicVoltage: meta.logicVoltage,
    pins,
    pinoutUrl,
    variantHeaderPath,
    warnings: meta.warnings,
  };
}

/**
 * Opens the Interactive Board Pinout & Hardware Reference webview panel.
 */
export async function openBoardPinoutWebview(
  webviewProvider: WebviewProvider,
  client: ArduinoGrpcClient,
  selector: BoardSelector,
  configStore: BoardConfigStore
): Promise<void> {
  const selection = selector.getSelection();
  if (!selection.fqbn) {
    await vscode.window.showInformationMessage(
      "Select a board first to inspect its pinout and hardware reference."
    );
    return;
  }

  const panel = await webviewProvider.openWebview(
    PINOUT_PANEL_ID,
    "Arduino: Board Pinout & Reference",
    "pinout",
    vscode.ViewColumn.Beside
  );

  const pushPinout = async (): Promise<void> => {
    const cur = selector.getSelection();
    if (!cur.fqbn) {
      return;
    }
    const fullFqbn = configStore.getFqbnWithOptions(cur.fqbn);
    const data = await resolveBoardPinout(client, fullFqbn, cur.board?.name);
    const msg: BoardPinoutHostMessage = {
      type: "PINOUT_DATA",
      ...data,
    };
    panel.webview.postMessage(msg);
  };

  webviewProvider.setMessageHandler<BoardPinoutWebviewRequest>(
    PINOUT_PANEL_ID,
    panel,
    async (message) => {
      if (
        message.type === "PINOUT_READY" ||
        message.type === "PINOUT_REFRESH"
      ) {
        await pushPinout();
      } else if (message.type === "PINOUT_OPEN_HEADER" && message.filePath) {
        const doc = await vscode.workspace.openTextDocument(message.filePath);
        await vscode.window.showTextDocument(doc, { preview: true });
      }
    }
  );

  await pushPinout();
}
