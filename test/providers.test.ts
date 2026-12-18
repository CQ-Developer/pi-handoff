import { describe, expect, it } from "vitest";
import { forceSummaryToolChoice } from "../src/providers.ts";

const SUMMARY = "handoff_summary";

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

describe("providers forceSummaryToolChoice (TC-PRV-01 ~ TC-PRV-12)", () => {
  it("TC-PRV-01: openai-completions sets function tool_choice", () => {
    const result = forceSummaryToolChoice("openai-completions", { model: "m", messages: [] }) as any;
    expect(result.tool_choice).toEqual({ type: "function", function: { name: SUMMARY } });
  });

  it("TC-PRV-02: openai-responses and azure-openai-responses set responses tool_choice", () => {
    for (const api of ["openai-responses", "azure-openai-responses"]) {
      const result = forceSummaryToolChoice(api, { model: "m", input: [] }) as any;
      expect(result.tool_choice).toEqual({ type: "function", name: SUMMARY });
    }
  });

  it("TC-PRV-03: anthropic-messages sets tool tool_choice", () => {
    const result = forceSummaryToolChoice("anthropic-messages", { model: "m", messages: [] }) as any;
    expect(result.tool_choice).toEqual({ type: "tool", name: SUMMARY });
  });

  it("TC-PRV-04: google-generative-ai and google-vertex set functionCallingConfig", () => {
    for (const api of ["google-generative-ai", "google-vertex"]) {
      const payload = {
        model: "m",
        contents: [],
        config: {
          tools: [{ functionDeclarations: [{ name: SUMMARY }] }],
          toolConfig: { functionCallingConfig: { mode: "AUTO" } },
          temperature: 0.2,
        },
      };
      const result = forceSummaryToolChoice(api, payload) as any;
      expect(result.config.toolConfig.functionCallingConfig).toEqual({
        mode: "ANY",
        allowedFunctionNames: [SUMMARY],
      });
      expect(result.config.tools).toEqual(payload.config.tools);
      expect(result.config.temperature).toBe(0.2);
    }
  });

  it("TC-PRV-05: google-interactions sets allowed_tools tool_choice", () => {
    const payload = {
      model: "m",
      input: [],
      generation_config: { max_output_tokens: 128, thinking_level: "high" },
    };
    const result = forceSummaryToolChoice("google-interactions", payload) as any;
    expect(result.generation_config.tool_choice).toEqual({
      allowed_tools: { mode: "any", tools: [SUMMARY] },
    });
    expect(result.generation_config.max_output_tokens).toBe(128);
    expect(result.generation_config.thinking_level).toBe("high");
  });

  it("TC-PRV-06: mistral-conversations sets camelCase toolChoice", () => {
    const result = forceSummaryToolChoice("mistral-conversations", { model: "m", messages: [] }) as any;
    expect(result.toolChoice).toEqual({ type: "function", function: { name: SUMMARY } });
  });

  it("TC-PRV-07: bedrock-converse-stream preserves tools and sets toolConfig.toolChoice", () => {
    const tools = [
      { toolSpec: { name: SUMMARY, inputSchema: { json: {} } } },
      { toolSpec: { name: "bash", inputSchema: { json: {} } } },
    ];
    const payload = {
      modelId: "m",
      toolConfig: { tools, toolChoice: { auto: {} }, extra: true },
    };
    const result = forceSummaryToolChoice("bedrock-converse-stream", payload) as any;
    expect(result.toolConfig.tools).toEqual(tools);
    expect(result.toolConfig.toolChoice).toEqual({ tool: { name: SUMMARY } });
    expect(result.toolConfig.extra).toBe(true);
  });

  it("TC-PRV-08: pi-messages sets options.toolChoice", () => {
    const payload = { model: "m", context: {}, options: { maxTokens: 42, sessionId: "s" } };
    const result = forceSummaryToolChoice("pi-messages", payload) as any;
    expect(result.options.toolChoice).toEqual({ type: "function", function: { name: SUMMARY } });
    expect(result.options.maxTokens).toBe(42);
    expect(result.options.sessionId).toBe("s");
  });

  it("TC-PRV-09: openai-codex-responses narrows tools and requires a tool call", () => {
    const summaryTool = { type: "function", name: SUMMARY, description: "summary", parameters: {} };
    const otherTool = { type: "function", name: "bash", description: "bash", parameters: {} };
    const payload = {
      model: "m",
      input: [],
      tools: [summaryTool, otherTool],
      parallel_tool_calls: true,
    };
    const result = forceSummaryToolChoice("openai-codex-responses", payload) as any;
    expect(result.tools).toEqual([summaryTool]);
    expect(result.tool_choice).toBe("required");
    expect(result.parallel_tool_calls).toBe(true);
  });

  it("TC-PRV-10: pi-virtual and unknown APIs return undefined without modifying payload", () => {
    const payload = { model: "m", tool_choice: "auto" };
    const snapshot = JSON.stringify(payload);
    expect(forceSummaryToolChoice("pi-virtual", payload)).toBeUndefined();
    expect(forceSummaryToolChoice("custom-unknown-api", payload)).toBeUndefined();
    expect(JSON.stringify(payload)).toBe(snapshot);
  });

  it("TC-PRV-11: malformed payloads and missing containers return undefined without throwing", () => {
    for (const api of [
      "openai-completions",
      "openai-responses",
      "azure-openai-responses",
      "anthropic-messages",
      "google-generative-ai",
      "google-vertex",
      "google-interactions",
      "mistral-conversations",
      "bedrock-converse-stream",
      "pi-messages",
      "openai-codex-responses",
    ]) {
      expect(forceSummaryToolChoice(api, null)).toBeUndefined();
      expect(forceSummaryToolChoice(api, undefined)).toBeUndefined();
      expect(forceSummaryToolChoice(api, "string")).toBeUndefined();
      expect(forceSummaryToolChoice(api, [])).toBeUndefined();
      expect(forceSummaryToolChoice(api, 42)).toBeUndefined();
    }

    expect(forceSummaryToolChoice("google-generative-ai", {})).toBeUndefined();
    expect(forceSummaryToolChoice("google-generative-ai", { config: "bad" })).toBeUndefined();
    expect(forceSummaryToolChoice("google-generative-ai", { config: { toolConfig: "bad" } })).toBeUndefined();
    expect(forceSummaryToolChoice("google-interactions", {})).toBeUndefined();
    expect(forceSummaryToolChoice("bedrock-converse-stream", {})).toBeUndefined();
    expect(forceSummaryToolChoice("bedrock-converse-stream", { toolConfig: {} })).toBeUndefined();
    expect(forceSummaryToolChoice("pi-messages", {})).toBeUndefined();
    expect(forceSummaryToolChoice("openai-codex-responses", {})).toBeUndefined();
    expect(
      forceSummaryToolChoice("openai-codex-responses", {
        tools: [{ type: "function", name: "other" }],
      }),
    ).toBeUndefined();
  });

  it("TC-PRV-12: only target fields are changed and the input payload is not mutated", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["openai-completions", { model: "m", messages: [], temperature: 0.5, stream: true }],
      ["openai-responses", { model: "m", input: [], temperature: 0.5 }],
      ["azure-openai-responses", { model: "m", input: [], stream: true }],
      ["anthropic-messages", { model: "m", messages: [], max_tokens: 99 }],
      [
        "google-generative-ai",
        {
          model: "m",
          contents: [],
          config: { toolConfig: { functionCallingConfig: { mode: "AUTO" } }, temperature: 0.5 },
        },
      ],
      [
        "google-vertex",
        {
          model: "m",
          contents: [],
          config: { toolConfig: { functionCallingConfig: { mode: "AUTO" } }, temperature: 0.5 },
        },
      ],
      ["google-interactions", { model: "m", input: [], generation_config: { max_output_tokens: 10 } }],
      ["mistral-conversations", { model: "m", messages: [], temperature: 0.5 }],
      [
        "bedrock-converse-stream",
        { modelId: "m", messages: [], toolConfig: { tools: [{ toolSpec: { name: SUMMARY } }], extra: 1 } },
      ],
      ["pi-messages", { model: "m", context: {}, options: { maxTokens: 10, temperature: 0.5 } }],
      [
        "openai-codex-responses",
        { model: "m", input: [], tools: [{ type: "function", name: SUMMARY }], metadata: { a: 1 } },
      ],
    ];

    for (const [api, payload] of cases) {
      const snapshot = JSON.parse(JSON.stringify(payload));
      deepFreeze(payload);
      const result = forceSummaryToolChoice(api, payload);
      expect(result, api).toBeDefined();
      expect(JSON.stringify(payload)).toBe(JSON.stringify(snapshot));
      expect(result).not.toBe(payload);
    }
  });
});
