import { HANDOFF_SUMMARY_TOOL_NAME } from "./summary-tool.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function forceOpenAICompletionsToolChoice(payload: Record<string, unknown>): unknown {
  return {
    ...payload,
    tool_choice: {
      type: "function",
      function: { name: HANDOFF_SUMMARY_TOOL_NAME },
    },
  };
}

function forceOpenAIResponsesToolChoice(payload: Record<string, unknown>): unknown {
  return {
    ...payload,
    tool_choice: {
      type: "function",
      name: HANDOFF_SUMMARY_TOOL_NAME,
    },
  };
}

function forceAnthropicToolChoice(payload: Record<string, unknown>): unknown {
  return {
    ...payload,
    tool_choice: {
      type: "tool",
      name: HANDOFF_SUMMARY_TOOL_NAME,
    },
  };
}

function forceGoogleFunctionCallingConfig(payload: Record<string, unknown>): unknown | undefined {
  const config = payload.config;
  if (!isRecord(config) || !isRecord(config.toolConfig)) return undefined;

  return {
    ...payload,
    config: {
      ...config,
      toolConfig: {
        ...config.toolConfig,
        functionCallingConfig: {
          mode: "ANY",
          allowedFunctionNames: [HANDOFF_SUMMARY_TOOL_NAME],
        },
      },
    },
  };
}

function forceGoogleInteractionsToolChoice(payload: Record<string, unknown>): unknown | undefined {
  const generationConfig = payload.generation_config;
  if (!isRecord(generationConfig)) return undefined;

  return {
    ...payload,
    generation_config: {
      ...generationConfig,
      tool_choice: {
        allowed_tools: {
          mode: "any",
          tools: [HANDOFF_SUMMARY_TOOL_NAME],
        },
      },
    },
  };
}

function forceMistralToolChoice(payload: Record<string, unknown>): unknown {
  return {
    ...payload,
    toolChoice: {
      type: "function",
      function: { name: HANDOFF_SUMMARY_TOOL_NAME },
    },
  };
}

function forceBedrockToolChoice(payload: Record<string, unknown>): unknown | undefined {
  const toolConfig = payload.toolConfig;
  if (!isRecord(toolConfig) || !Array.isArray(toolConfig.tools)) return undefined;

  return {
    ...payload,
    toolConfig: {
      ...toolConfig,
      tools: [...toolConfig.tools],
      toolChoice: {
        tool: { name: HANDOFF_SUMMARY_TOOL_NAME },
      },
    },
  };
}

function forcePiMessagesToolChoice(payload: Record<string, unknown>): unknown | undefined {
  const options = payload.options;
  if (!isRecord(options)) return undefined;

  return {
    ...payload,
    options: {
      ...options,
      toolChoice: {
        type: "function",
        function: { name: HANDOFF_SUMMARY_TOOL_NAME },
      },
    },
  };
}

function isSummaryToolDeclaration(tool: unknown): boolean {
  if (!isRecord(tool)) return false;
  if (tool.name === HANDOFF_SUMMARY_TOOL_NAME) return true;
  return isRecord(tool.function) && tool.function.name === HANDOFF_SUMMARY_TOOL_NAME;
}

function forceCodexResponsesToolChoice(payload: Record<string, unknown>): unknown | undefined {
  const tools = payload.tools;
  if (!Array.isArray(tools)) return undefined;

  const summaryTools = tools
    .filter(isSummaryToolDeclaration)
    .map((tool) => (isRecord(tool) ? { ...tool } : tool));
  if (summaryTools.length === 0) return undefined;

  return {
    ...payload,
    tools: summaryTools,
    tool_choice: "required",
  };
}

type PayloadHandler = (payload: Record<string, unknown>) => unknown | undefined;

const API_HANDLERS: Record<string, PayloadHandler> = {
  "openai-completions": forceOpenAICompletionsToolChoice,
  "openai-responses": forceOpenAIResponsesToolChoice,
  "azure-openai-responses": forceOpenAIResponsesToolChoice,
  "openai-codex-responses": forceCodexResponsesToolChoice,
  "anthropic-messages": forceAnthropicToolChoice,
  "google-generative-ai": forceGoogleFunctionCallingConfig,
  "google-vertex": forceGoogleFunctionCallingConfig,
  "google-interactions": forceGoogleInteractionsToolChoice,
  "mistral-conversations": forceMistralToolChoice,
  "bedrock-converse-stream": forceBedrockToolChoice,
  "pi-messages": forcePiMessagesToolChoice,
};

export function forceSummaryToolChoice(api: string, payload: unknown): unknown | undefined {
  if (!isRecord(payload)) return undefined;
  if (api === "pi-virtual") return undefined;
  const handler = API_HANDLERS[api];
  if (!handler) return undefined;
  return handler(payload);
}
