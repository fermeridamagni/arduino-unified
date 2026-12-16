import * as vscode from "vscode";
import type { BoardConfigStore } from "../boards/config-store";
import type { BoardSelector } from "../boards/selector";
import type { ArduinoGrpcClient } from "../cli/grpc-client";
import type { LibraryManager } from "../libraries/manager";
import type { ArduinoSerialMonitor } from "../monitor/serial-monitor";
import type { ExtensionStateStore } from "../state/extension-state";
import { collectWorkspaceDiagnostics } from "./mcp-server";

const MAX_TOOL_ROUNDS = 5;
const MAX_CODE_CHARS = 6000;

/**
 * Builds an up-to-date context prompt with board, FQBN options, active sketch,
 * compiler diagnostics, memory summary, installed libraries, and environment state.
 */
export function buildArduinoSystemPrompt(context: {
  activeCode?: string;
  activeFileName?: string;
  board: string;
  diagnosticsSummary?: string;
  environmentSummary?: string;
  fqbn: string;
  installedLibraries: string[];
  memorySummary?: string;
  port: string;
}): string {
  const lines = [
    "You are an expert Arduino embedded programming assistant integrated into Arduino Unified.",
    "Use the available Arduino tools whenever compiling, checking board pinouts, installing libraries, or inspecting live serial output helps answer accurately.",
    "",
    "## Current Hardware & Project Context",
    `- **Board**: ${context.board || "Not selected"}`,
    `- **FQBN**: ${context.fqbn || "Not set"}`,
    `- **Port**: ${context.port || "Not connected"}`,
    context.installedLibraries.length > 0
      ? `- **Installed Libraries**: ${context.installedLibraries.join(", ")}`
      : "- **Installed Libraries**: None",
  ];

  if (context.environmentSummary) {
    lines.push(
      `- **Project Environment (sketch.yaml)**: ${context.environmentSummary}`
    );
  }
  if (context.memorySummary) {
    lines.push(`- **Last Build Memory**: ${context.memorySummary}`);
  }
  if (context.diagnosticsSummary) {
    lines.push(
      "",
      "## Active Compiler / IntelliSense Diagnostics",
      context.diagnosticsSummary
    );
  }
  if (context.activeCode) {
    lines.push(
      "",
      `## Active File (${context.activeFileName ?? "sketch.ino"})`,
      "```cpp",
      context.activeCode.slice(0, MAX_CODE_CHARS),
      "```"
    );
  }

  return lines.join("\n");
}

/**
 * Resolves the user's selected chat model (`request.model`) instead of hardcoding `gpt-4o`,
 * falling back to any available VS Code chat model only if `request.model` is absent.
 */
async function resolveChatModel(
  request: vscode.ChatRequest
): Promise<vscode.LanguageModelChat | undefined> {
  if (request.model) {
    return request.model;
  }
  const models = await vscode.lm.selectChatModels({});
  return models[0];
}

/**
 * Collects live editor, diagnostic, memory, and environment context for `@arduino`.
 */
function gatherLiveChatContext(
  selector: BoardSelector,
  configStore?: BoardConfigStore,
  stateStore?: ExtensionStateStore
): {
  activeCode?: string;
  activeFileName?: string;
  board: string;
  diagnosticsSummary?: string;
  environmentSummary?: string;
  fqbn: string;
  memorySummary?: string;
  port: string;
} {
  const selection = selector.getSelection();
  const fullFqbn =
    selection.fqbn && configStore
      ? configStore.getFqbnWithOptions(selection.fqbn)
      : selection.fqbn;

  const editor = vscode.window.activeTextEditor;
  const activeCode = editor?.document.getText();
  const activeFileName = editor?.document.fileName;

  const diags = collectWorkspaceDiagnostics().slice(0, 15);
  const diagnosticsSummary =
    diags.length > 0
      ? diags
          .map((d) => `- [${d.severity}] ${d.file}:${d.line}: ${d.message}`)
          .join("\n")
      : undefined;

  const state = stateStore?.getState();
  const memorySummary = state?.lastBuild?.executableSectionsSize
    ?.map((s) => `${s.name}: ${s.size}/${s.maxSize} B`)
    .join(" | ");

  const env = state?.environment;
  const environmentSummary = env?.hasManifest
    ? env.missingCount > 0
      ? `Profile "${env.activeProfile ?? "default"}" has ${env.missingCount} missing item(s) (${env.summary ?? ""})`
      : `Profile "${env.activeProfile ?? "default"}" is synced`
    : undefined;

  return {
    board: selection.board?.name ?? "",
    fqbn: fullFqbn,
    port: selection.portAddress,
    activeCode,
    activeFileName,
    diagnosticsSummary,
    memorySummary,
    environmentSummary,
  };
}

function buildChatMessages(
  systemPrompt: string,
  history: vscode.ChatContext["history"],
  currentPrompt: string
): vscode.LanguageModelChatMessage[] {
  const messages: vscode.LanguageModelChatMessage[] = [
    vscode.LanguageModelChatMessage.User(systemPrompt),
  ];

  for (const turn of history) {
    if (turn instanceof vscode.ChatRequestTurn) {
      messages.push(vscode.LanguageModelChatMessage.User(turn.prompt));
    } else if (turn instanceof vscode.ChatResponseTurn) {
      const responseText = turn.response
        .map((part) =>
          part instanceof vscode.ChatResponseMarkdownPart
            ? part.value.value
            : ""
        )
        .join("");
      messages.push(vscode.LanguageModelChatMessage.Assistant(responseText));
    }
  }

  messages.push(vscode.LanguageModelChatMessage.User(currentPrompt));
  return messages;
}

async function runToolCallingLoop(params: {
  messages: vscode.LanguageModelChatMessage[];
  model: vscode.LanguageModelChat;
  request: vscode.ChatRequest;
  stream: vscode.ChatResponseStream;
  token: vscode.CancellationToken;
  tools: vscode.LanguageModelChatTool[];
}): Promise<void> {
  const { messages, model, request, stream, token, tools } = params;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    if (token.isCancellationRequested) {
      return;
    }
    const response = await model.sendRequest(
      messages,
      tools.length > 0 ? { tools } : {},
      token
    );

    const toolCalls: vscode.LanguageModelToolCallPart[] = [];
    for await (const part of response.stream) {
      if (token.isCancellationRequested) {
        return;
      }
      if (part instanceof vscode.LanguageModelTextPart) {
        stream.markdown(part.value);
      } else if (part instanceof vscode.LanguageModelToolCallPart) {
        toolCalls.push(part);
      }
    }

    if (toolCalls.length === 0 || typeof vscode.lm.invokeTool !== "function") {
      return;
    }

    messages.push(vscode.LanguageModelChatMessage.Assistant(toolCalls));
    const toolResults: vscode.LanguageModelToolResultPart[] = [];
    for (const call of toolCalls) {
      stream.progress(`Running ${call.name}...`);
      const result = await vscode.lm.invokeTool(
        call.name,
        {
          input: call.input,
          toolInvocationToken: request.toolInvocationToken,
        },
        token
      );
      toolResults.push(
        new vscode.LanguageModelToolResultPart(call.callId, result.content)
      );
    }
    messages.push(vscode.LanguageModelChatMessage.User(toolResults));
  }
}

/**
 * Registers the modernized `@arduino` Chat Participant with `request.model`,
 * live workspace/diagnostics/memory context attachment, and multi-turn tool calling.
 */
export function registerChatParticipant(
  context: vscode.ExtensionContext,
  _client: ArduinoGrpcClient,
  selector: BoardSelector,
  libraryManager: LibraryManager,
  _serialMonitor: ArduinoSerialMonitor,
  configStore?: BoardConfigStore,
  stateStore?: ExtensionStateStore
): void {
  if (!vscode.chat?.createChatParticipant) {
    return;
  }

  const participant = vscode.chat.createChatParticipant(
    "arduino-unified.arduino",
    async (
      request: vscode.ChatRequest,
      chatContext: vscode.ChatContext,
      stream: vscode.ChatResponseStream,
      token: vscode.CancellationToken
    ) => {
      const model = await resolveChatModel(request);
      if (!model) {
        stream.markdown(
          "⚠️ No chat language model is currently available. Please sign in to a supported AI provider in VS Code."
        );
        return;
      }

      let installedLibraries: string[] = [];
      try {
        const libs = await libraryManager.listInstalled();
        installedLibraries = libs.map((l) => l.name);
      } catch {
        // Ignore if CLI daemon not ready
      }

      const liveContext = gatherLiveChatContext(
        selector,
        configStore,
        stateStore
      );
      const systemPrompt = buildArduinoSystemPrompt({
        ...liveContext,
        installedLibraries,
      });
      const messages = buildChatMessages(
        systemPrompt,
        chatContext.history,
        request.prompt
      );
      const arduinoTools = (vscode.lm.tools ?? []).filter((t) =>
        t.name.startsWith("arduino_")
      );

      try {
        await runToolCallingLoop({
          messages,
          model,
          request,
          stream,
          token,
          tools: arduinoTools,
        });
      } catch (error) {
        if (error instanceof vscode.LanguageModelError) {
          stream.markdown(`⚠️ AI Error: ${error.message}`);
        } else {
          throw error;
        }
      }
    }
  );

  participant.iconPath = new vscode.ThemeIcon("circuit-board");
  context.subscriptions.push(participant);
}
