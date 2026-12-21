/**
 * Shared, vscode-free catalog of Arduino Unified MCP tools, resources, and prompts.
 *
 * Kept separate from `mcp-server.ts` so both the live VS Code MCP server and the
 * standalone stdio bridge can advertise identical capabilities even when an external
 * AI agent initializes before VS Code has finished opening.
 */

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_SERVER_NAME = "arduino-unified";
export const MCP_SERVER_VERSION = "2.0.0";

export interface McpToolDefinition {
  description: string;
  inputSchema: Record<string, unknown>;
  name: string;
}

export interface McpResourceDefinition {
  description: string;
  mimeType: string;
  name: string;
  uri: string;
}

export interface McpPromptArgument {
  description: string;
  name: string;
  required?: boolean;
}

export interface McpPromptDefinition {
  arguments?: McpPromptArgument[];
  description: string;
  name: string;
}

export interface McpPromptMessage {
  content: {
    text: string;
    type: "text";
  };
  role: "assistant" | "user";
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "arduino_compile",
    description:
      "Compile the active Arduino sketch and return compiler errors, warnings, and Flash/RAM memory usage.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_upload",
    description:
      "Upload the active Arduino sketch to the connected target board (prompts user confirmation if safety gate is enabled).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_board_info",
    description:
      "Get the selected board's FQBN, config options, parsed variant pins (pins_arduino.h), logic voltage, and safety warnings.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_list_boards",
    description: "List installed Arduino boards optionally filtered by query.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
    },
  },
  {
    name: "arduino_list_ports",
    description:
      "List currently connected USB, Serial, and Network ports along with any auto-detected Arduino boards.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_select_board",
    description:
      "Programmatically select the active Arduino board by FQBN and optional port address without opening a blocking UI picker.",
    inputSchema: {
      type: "object",
      properties: {
        fqbn: {
          type: "string",
          description:
            "Fully Qualified Board Name (e.g., arduino:avr:uno or esp32:esp32:esp32s3)",
        },
        name: {
          type: "string",
          description: "Optional human-friendly board display name",
        },
        port: {
          type: "string",
          description:
            "Optional serial or network port address (e.g., /dev/cu.usbmodem101 or COM3)",
        },
      },
      required: ["fqbn"],
    },
  },
  {
    name: "arduino_set_board_config",
    description:
      "Set a board FQBN configuration option (e.g., cpu=atmega328old, PartitionScheme=huge_app, CDCOnBoot=cdc).",
    inputSchema: {
      type: "object",
      properties: {
        option: { type: "string" },
        value: { type: "string" },
      },
      required: ["option", "value"],
    },
  },
  {
    name: "arduino_library_search",
    description: "Search the official Arduino library registry.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
  },
  {
    name: "arduino_install_library",
    description: "Install an Arduino library by name and optional version.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        version: { type: "string" },
      },
      required: ["name"],
    },
  },
  {
    name: "arduino_serial_read",
    description: "Read recent buffered Serial Monitor output lines.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_serial_capture",
    description:
      "Capture live Serial Monitor lines for up to timeoutMs milliseconds or maxLines lines.",
    inputSchema: {
      type: "object",
      properties: {
        timeoutMs: { type: "number" },
        maxLines: { type: "number" },
      },
    },
  },
  {
    name: "arduino_serial_write",
    description: "Send a string command to the connected board's serial port.",
    inputSchema: {
      type: "object",
      properties: { data: { type: "string" } },
      required: ["data"],
    },
  },
  {
    name: "arduino_reset_board",
    description: "Hardware-reset the connected board via DTR/RTS pulse.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_get_diagnostics",
    description:
      "Return current Arduino compiler and IntelliSense diagnostics across the workspace.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_memory_usage",
    description:
      "Return Flash and RAM section usage and build-over-build memory deltas from the most recent sketch build.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "arduino_sync_environment",
    description:
      "Audit the active sketch's sketch.yaml environment for missing boards, URLs, or libraries, and optionally auto-install them.",
    inputSchema: {
      type: "object",
      properties: { autoInstall: { type: "boolean" } },
    },
  },
];

export const MCP_RESOURCES: readonly McpResourceDefinition[] = [
  {
    uri: "arduino://board/active",
    name: "Active Arduino Board & Pinout",
    description:
      "Selected board FQBN, port, parsed pins_arduino.h definitions, logic voltage, and hardware warnings.",
    mimeType: "application/json",
  },
  {
    uri: "arduino://environment",
    name: "Active Project Environment (sketch.yaml)",
    description:
      "Current sketch.yaml profile status and missing dependency audit summary.",
    mimeType: "application/json",
  },
  {
    uri: "arduino://diagnostics",
    name: "Current Arduino Diagnostics",
    description:
      "Active compiler and clangd/ALS diagnostics across workspace files.",
    mimeType: "application/json",
  },
  {
    uri: "arduino://memory/last-build",
    name: "Last Build Memory Usage",
    description:
      "Flash and RAM section sizes, percentages, and build-over-build deltas from the latest build.",
    mimeType: "application/json",
  },
];

export const MCP_PROMPTS: readonly McpPromptDefinition[] = [
  {
    name: "arduino_compile_and_fix",
    description:
      "Compile the active Arduino sketch, inspect diagnostics and missing libraries, apply fixes, and re-verify.",
    arguments: [
      {
        name: "focus",
        description:
          "Optional error message, file path, or feature area to focus on.",
        required: false,
      },
    ],
  },
  {
    name: "arduino_hardware_verify",
    description:
      "Verify pinout and logic voltage, compile, flash the connected board, and capture live serial output to confirm runtime behavior.",
    arguments: [
      {
        name: "expectedOutput",
        description:
          "Optional serial log line or behavior expected after flashing.",
        required: false,
      },
    ],
  },
  {
    name: "arduino_sync_environment",
    description:
      "Audit the project's sketch.yaml manifest for missing board URLs, platforms, or libraries and bring the environment into sync.",
    arguments: [
      {
        name: "autoInstall",
        description:
          'Set to "true" to request installation of missing dependencies (subject to user confirmation).',
        required: false,
      },
    ],
  },
];

/**
 * Renders structured MCP prompt messages for `prompts/get`.
 */
export function buildMcpPromptResult(
  name: string,
  args: Record<string, unknown> = {}
): { description: string; messages: McpPromptMessage[] } | null {
  switch (name) {
    case "arduino_compile_and_fix": {
      const focus =
        typeof args.focus === "string" && args.focus.trim()
          ? ` Focus specifically on: ${args.focus.trim()}.`
          : "";
      return {
        description:
          "Compile the active Arduino sketch, diagnose errors, install missing headers if needed, and re-verify.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                "Run an Arduino compile-and-fix pass on the active sketch.",
                "1. Call `arduino_board_info` to confirm the target board, FQBN options, and logic voltage.",
                "2. Call `arduino_compile` and `arduino_get_diagnostics` to inspect compiler errors and warnings.",
                "3. If a library header is missing, call `arduino_library_search` and `arduino_install_library` (or `arduino_sync_environment` if `sketch.yaml` exists).",
                "4. Fix the code, re-run `arduino_compile` until it succeeds, and report Flash/RAM memory usage via `arduino_memory_usage`.",
                focus,
              ]
                .filter(Boolean)
                .join("\n"),
            },
          },
        ],
      };
    }

    case "arduino_hardware_verify": {
      const expected =
        typeof args.expectedOutput === "string" && args.expectedOutput.trim()
          ? `Expected serial output or behavior: ${args.expectedOutput.trim()}`
          : "Verify clean boot and expected runtime logs over serial.";
      return {
        description:
          "Validate board pinout, compile, flash firmware, and observe live serial output.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                "Perform a full hardware-in-the-loop verification on the connected Arduino board.",
                "1. Call `arduino_board_info` and `arduino_list_ports` to verify target board, port, pin assignments, and 3.3V/5V safety.",
                "2. Call `arduino_compile` to ensure the sketch compiles cleanly before flashing.",
                "3. Call `arduino_upload` (notify the user if VS Code prompts to confirm flashing).",
                "4. Call `arduino_serial_capture` (and `arduino_reset_board` if boot logs were missed) to inspect runtime output.",
                expected,
              ].join("\n"),
            },
          },
        ],
      };
    }

    case "arduino_sync_environment": {
      const autoInstall =
        args.autoInstall === true ||
        String(args.autoInstall ?? "").toLowerCase() === "true";
      return {
        description:
          "Audit and reconcile sketch.yaml dependencies for the active project.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                "Audit the active Arduino project's reproducible environment (`sketch.yaml`).",
                `1. Call \`arduino_sync_environment\` with \`{ "autoInstall": ${autoInstall} }\`.`,
                "2. Summarize the active profile, installed platforms/libraries, and any missing items.",
                "3. If missing items remain and autoInstall was false, explain what is missing and offer to install them.",
              ].join("\n"),
            },
          },
        ],
      };
    }

    default:
      return null;
  }
}
