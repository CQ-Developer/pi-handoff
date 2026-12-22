import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SYSTEM_SUMMARY_PROMPT } from "../src/config.ts";
import { HandoffController } from "../src/handoff-controller.ts";
import { ROLLBACK_ENTRY_TYPE } from "../src/session-transfer.ts";

let root: string;
let agentDir: string;
let cwd: string;
let originalAgentDir: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pi-handoff-controller-"));
  agentDir = join(root, "agent");
  cwd = join(root, "project");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  originalAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
});

afterEach(() => {
  if (originalAgentDir === undefined) {
    delete process.env.PI_CODING_AGENT_DIR;
  } else {
    process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  }
  rmSync(root, { recursive: true, force: true });
});

function writeFile(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content, "utf8");
}

function writeConfig(config: Record<string, unknown>): void {
  writeFile(join(agentDir, "pi-handoff", "handoff.json"), JSON.stringify(config));
}

function writeGlobalPrompt(prompt: string): void {
  writeFile(join(agentDir, "pi-handoff", "handoff.md"), prompt);
}

function createPi(overrides: Record<string, unknown> = {}) {
  return {
    on: vi.fn(),
    sendUserMessage: vi.fn(),
    getActiveTools: vi.fn(() => ["read"]),
    setActiveTools: vi.fn(),
    getThinkingLevel: vi.fn(() => "off"),
    setModel: vi.fn(async () => true),
    setThinkingLevel: vi.fn(),
    appendEntry: vi.fn(),
    getSessionName: vi.fn(() => undefined),
    ...overrides,
  } as any;
}

function createUi(initialDraft = "") {
  let draft = initialDraft;
  const ui = {
    notify: vi.fn(),
    custom: vi.fn(),
    getEditorText: vi.fn(() => draft),
    setEditorText: vi.fn((next: string) => {
      draft = next;
    }),
  };
  return { ui, getDraft: () => draft };
}

function createContext(
  options: {
    hasUI?: boolean;
    draft?: string;
    branchEntries?: any[];
    usage?: { tokens: number | null; percent: number | null; contextWindow: number } | undefined;
    idle?: boolean;
    newSessionCancelled?: boolean;
    invokeNewSessionCallbacks?: boolean;
    modelApi?: string;
  } = {},
) {
  const { ui, getDraft } = createUi(options.draft ?? "");
  const newSessionRecords: any[] = [];
  const model = {
    provider: "mock",
    id: "mock-model",
    api: options.modelApi ?? "openai-completions",
  };
  const sessionManager = {
    getLeafId: vi.fn(() => "leaf-before-summary"),
    getBranch: vi.fn(() => options.branchEntries ?? []),
    getEntries: vi.fn(() => options.branchEntries ?? []),
    getSessionFile: vi.fn(() => "/tmp/old-session.jsonl"),
  };
  const ctx: any = {
    mode: "tui",
    hasUI: options.hasUI ?? true,
    cwd,
    ui,
    sessionManager,
    model,
    modelRegistry: {
      find: vi.fn((provider: string, id: string) => ({ provider, id, api: "openai-completions" })),
    },
    isProjectTrusted: () => true,
    getContextUsage: vi.fn(() =>
      options.usage === undefined ? { tokens: 950, contextWindow: 1000, percent: 95 } : options.usage,
    ),
    isIdle: vi.fn(() => options.idle ?? true),
    waitForIdle: vi.fn(async () => {}),
    navigateTree: vi.fn(async () => ({ cancelled: false })),
    newSession: vi.fn(async (newSessionOptions: any) => {
      const record = {
        options: newSessionOptions,
        customEntries: [] as Array<{ customType: string; data: unknown }>,
        sessionInfoNames: [] as string[],
        messages: [] as any[],
        sentCustomMessages: [] as any[],
        sentUserMessages: [] as any[],
      };
      if (options.invokeNewSessionCallbacks !== false) {
        const sessionManagerStub = {
          appendCustomEntry: vi.fn((customType: string, data: unknown) => {
            record.customEntries.push({ customType, data });
            return "custom-id";
          }),
          appendSessionInfo: vi.fn((name: string) => {
            record.sessionInfoNames.push(name);
            return "info-id";
          }),
          appendMessage: vi.fn((message: any) => {
            record.messages.push(message);
            return "message-id";
          }),
        };
        await newSessionOptions.setup?.(sessionManagerStub);
        await newSessionOptions.withSession?.({
          sendMessage: vi.fn(async (message: any, sendOptions: any) => {
            record.sentCustomMessages.push({ message, options: sendOptions });
          }),
          sendUserMessage: vi.fn(async (content: any) => {
            record.sentUserMessages.push(content);
          }),
        });
      }
      newSessionRecords.push(record);
      return { cancelled: options.newSessionCancelled ?? false };
    }),
  };
  return { ctx, ui, getDraft, newSessionRecords };
}

async function startDefault(
  options: Parameters<typeof createContext>[0] = {},
  piOverrides: Record<string, unknown> = {},
) {
  const pi = createPi(piOverrides);
  const contextBundle = createContext(options);
  const controller = new HandoffController(pi);
  await controller.onSessionStart({ type: "session_start", reason: "startup" } as any, contextBundle.ctx);
  pi.sendUserMessage.mockClear();
  pi.setActiveTools.mockClear();
  pi.setModel.mockClear();
  pi.setThinkingLevel.mockClear();
  pi.appendEntry.mockClear();
  return { pi, controller, ...contextBundle };
}

function summaryPromptEvent(text = SYSTEM_SUMMARY_PROMPT) {
  return {
    type: "message_end",
    message: {
      role: "user",
      content: [{ type: "text", text }],
      timestamp: Date.now(),
    },
  } as any;
}

function pendingSummaryFilePath(controller: HandoffController): string | undefined {
  return (controller as unknown as { pendingSummaryFilePath?: string }).pendingSummaryFilePath;
}

async function finishManualSummarySuccess(controller: HandoffController, ctx: any, pi: any, summary = "doc") {
  await controller.onMessageEnd(summaryPromptEvent(), ctx);
  controller.onSummaryCaptured(summary);
  await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
  pi.sendUserMessage.mockClear();
  await controller.onHandoffCommand("", ctx);
}

async function beginToolSummary(
  controller: HandoffController,
  ctx: any,
  pi: any,
  prompt = SYSTEM_SUMMARY_PROMPT,
) {
  await controller.onToolCall({ type: "tool_call", toolName: "bash", toolCallId: "call_1" } as any, ctx);
  await controller.onMessageEnd(summaryPromptEvent(prompt), ctx);
  pi.sendUserMessage.mockClear();
}

describe("session start and lifecycle (TC-CTL-01 ~ TC-CTL-03, TC-CTL-20)", () => {
  it("TC-CTL-01: loads settings and notifies warnings only when UI is available", async () => {
    writeConfig({ auto: "bad", threshold: 0.8 });
    writeGlobalPrompt("CUSTOM PROMPT");

    const pi = createPi();
    const { ctx, ui } = createContext({ hasUI: true });
    const controller = new HandoffController(pi);
    await controller.onSessionStart({ type: "session_start", reason: "startup" } as any, ctx);

    expect(controller.getConfig()).toEqual({ auto: true, threshold: 0.8 });
    expect(ui.notify).toHaveBeenCalled();
    expect(ui.notify.mock.calls.every((call: any[]) => call[1] === "warning")).toBe(true);

    pi.sendUserMessage.mockClear();
    await controller.onHandoffCommand("", ctx);
    expect(pi.sendUserMessage).toHaveBeenCalledWith("CUSTOM PROMPT");
  });

  it("TC-CTL-02: does not notify without UI or when there are no warnings", async () => {
    writeConfig({ auto: "bad", threshold: 0.8 });
    const noUi = createContext({ hasUI: false });
    const controllerWithWarnings = new HandoffController(createPi());
    await controllerWithWarnings.onSessionStart(
      { type: "session_start", reason: "startup" } as any,
      noUi.ctx,
    );
    expect(noUi.ui.notify).not.toHaveBeenCalled();

    writeConfig({ auto: true, threshold: 0.8 });
    const withUi = createContext({ hasUI: true });
    const controllerWithoutWarnings = new HandoffController(createPi());
    await controllerWithoutWarnings.onSessionStart(
      { type: "session_start", reason: "startup" } as any,
      withUi.ctx,
    );
    expect(withUi.ui.notify).not.toHaveBeenCalled();
  });

  it("TC-CTL-03: ensures handoff_summary is active and restores transfer state on new sessions", async () => {
    const pi = createPi({ getActiveTools: vi.fn(() => ["read"]) });
    const startup = createContext();
    const startupController = new HandoffController(pi);
    await startupController.onSessionStart({ type: "session_start", reason: "startup" } as any, startup.ctx);
    expect(pi.setActiveTools).toHaveBeenCalledWith(["read", "handoff_summary"]);

    pi.setActiveTools.mockClear();
    pi.setModel.mockClear();
    pi.setThinkingLevel.mockClear();
    const restoredModel = { provider: "mock", id: "transferred", api: "openai-completions" };
    const newSession = createContext({
      branchEntries: [
        {
          type: "custom",
          customType: "pi-handoff-transfer",
          data: {
            model: { provider: "mock", id: "transferred" },
            thinkingLevel: "high",
            activeTools: ["read", "write"],
          },
        },
      ],
    });
    newSession.ctx.modelRegistry.find = vi.fn(() => restoredModel);
    const newController = new HandoffController(pi);
    await newController.onSessionStart({ type: "session_start", reason: "new" } as any, newSession.ctx);
    expect(newSession.ctx.modelRegistry.find).toHaveBeenCalledWith("mock", "transferred");
    expect(pi.setModel).toHaveBeenCalledWith(restoredModel);
    expect(pi.setThinkingLevel).toHaveBeenCalledWith("high");
    expect(pi.setActiveTools).toHaveBeenCalledWith(["read", "write", "handoff_summary"]);
  });

  it("TC-CTL-21: rejects unsolicited summary capture outside summarizing", async () => {
    const { controller, ctx, pi } = await startDefault();
    expect(controller.onSummaryCaptured("unsolicited")).toBe(false);
    expect(controller.getState()).toBe("idle");

    await beginToolSummary(controller, ctx, pi);
    expect(controller.getState()).toBe("summarizing");
    expect(controller.onSummaryCaptured("expected")).toBe(true);
  });

  it("TC-NAME-03: captures parent session name before newSession and writes session_info", async () => {
    const getSessionName = vi.fn(() => "Parent Session Name");
    const { pi, controller, ctx, newSessionRecords } = await startDefault({}, { getSessionName });
    await beginToolSummary(controller, ctx, pi);
    controller.onSummaryCaptured("doc");
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    await controller.onHandoffCommand("", ctx);

    expect(getSessionName).toHaveBeenCalled();
    expect(newSessionRecords).toHaveLength(1);
    expect(newSessionRecords[0].sessionInfoNames).toEqual(["Parent Session Name"]);
    expect(newSessionRecords[0].customEntries).toHaveLength(1);
    expect(newSessionRecords[0].customEntries[0].customType).toBe("pi-handoff-transfer");
  });

  it("TC-CTL-20: shutdown clears in-progress state, cache, and pending internal action", async () => {
    const { pi, controller, ctx, ui } = await startDefault();
    await controller.onInput({ type: "input", text: "queued", source: "interactive" } as any, ctx);
    expect(controller.getState()).toBe("summaryPending");
    pi.sendUserMessage.mockClear();

    controller.onSessionShutdown();
    expect(controller.getState()).toBe("idle");

    await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
    expect(pi.sendUserMessage).not.toHaveBeenCalledWith("/handoff", { expandPromptTemplates: true });

    await controller.onInput({ type: "input", text: "new trigger", source: "interactive" } as any, ctx);
    await controller.onHandoffCommand("", ctx);
    await controller.onMessageEnd(summaryPromptEvent(), ctx);
    controller.onSummaryCaptured("doc");
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    await controller.onHandoffCommand("", ctx);
    expect(ui.getEditorText()).toBe("");
    expect(ui.setEditorText).not.toHaveBeenCalled();
  });
});

describe("threshold and automatic triggers (TC-CTL-04 ~ TC-CTL-09)", () => {
  it("TC-CTL-04: triggers only when usage is available, non-null, and at/above threshold", async () => {
    const cases: Array<{ usage: any; shouldTrigger: boolean }> = [
      { usage: { tokens: 900, percent: 90, contextWindow: 1000 }, shouldTrigger: true },
      { usage: { tokens: 950, percent: 95, contextWindow: 1000 }, shouldTrigger: true },
      { usage: { tokens: 899, percent: 89.9, contextWindow: 1000 }, shouldTrigger: false },
      { usage: undefined, shouldTrigger: false },
      { usage: { tokens: null, percent: 95, contextWindow: 1000 }, shouldTrigger: false },
      { usage: { tokens: 950, percent: null, contextWindow: 1000 }, shouldTrigger: false },
    ];

    for (const testCase of cases) {
      const { pi, controller, ctx } = await startDefault({ usage: testCase.usage });
      if (testCase.usage === undefined) {
        ctx.getContextUsage.mockReturnValue(undefined);
      }
      await controller.onToolCall({ type: "tool_call", toolName: "bash", toolCallId: "call" } as any, ctx);
      if (testCase.shouldTrigger) {
        expect(pi.sendUserMessage, JSON.stringify(testCase.usage)).toHaveBeenCalledWith(
          SYSTEM_SUMMARY_PROMPT,
          { deliverAs: "steer" },
        );
        expect(controller.getState()).toBe("summaryPending");
      } else {
        expect(pi.sendUserMessage, JSON.stringify(testCase.usage)).not.toHaveBeenCalled();
        expect(controller.getState()).toBe("idle");
      }
    }
  });

  it("TC-CTL-05: tool_call enters summaryPending, steers summary_prompt, and dedupes siblings", async () => {
    const { pi, controller, ctx } = await startDefault();
    await controller.onToolCall({ type: "tool_call", toolName: "bash", toolCallId: "call_1" } as any, ctx);
    await controller.onToolCall({ type: "tool_call", toolName: "read", toolCallId: "call_2" } as any, ctx);
    expect(controller.getState()).toBe("summaryPending");
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(1);
    expect(pi.sendUserMessage).toHaveBeenCalledWith(SYSTEM_SUMMARY_PROMPT, { deliverAs: "steer" });
  });

  it("TC-CTL-06: auto disabled, below threshold, or non-idle does not start handoff", async () => {
    const disabled = await startDefault();
    disabled.controller.updateConfig({ auto: false, threshold: 0.9 });
    await disabled.controller.onToolCall(
      { type: "tool_call", toolName: "bash", toolCallId: "call" } as any,
      disabled.ctx,
    );
    expect(disabled.pi.sendUserMessage).not.toHaveBeenCalled();

    const below = await startDefault({ usage: { tokens: 100, percent: 10, contextWindow: 1000 } });
    await below.controller.onToolCall(
      { type: "tool_call", toolName: "bash", toolCallId: "call" } as any,
      below.ctx,
    );
    expect(below.pi.sendUserMessage).not.toHaveBeenCalled();

    const busy = await startDefault();
    await busy.controller.onHandoffCommand("", busy.ctx);
    busy.pi.sendUserMessage.mockClear();
    await busy.controller.onToolCall(
      { type: "tool_call", toolName: "bash", toolCallId: "call" } as any,
      busy.ctx,
    );
    expect(busy.pi.sendUserMessage).not.toHaveBeenCalled();
  });

  it("TC-CTL-07: extension-sourced input is ignored even during a summary", async () => {
    const { pi, controller, ctx } = await startDefault();
    const result = await controller.onInput(
      { type: "input", text: "from extension", source: "extension" } as any,
      ctx,
    );
    expect(result).toBeUndefined();
    expect(pi.sendUserMessage).not.toHaveBeenCalled();
    expect(controller.getState()).toBe("idle");

    await beginToolSummary(controller, ctx, pi);
    const during = await controller.onInput(
      { type: "input", text: "extension during summary", source: "extension" } as any,
      ctx,
    );
    expect(during).toBeUndefined();

    await controller.onAgentSettled({ type: "agent_settled", aborted: true } as any, ctx);
    await controller.onHandoffCommand("", ctx);
    expect(ctx.ui.setEditorText).not.toHaveBeenCalled();
  });

  it("TC-CTL-08: input trigger caches the message, schedules the internal command, and handles input", async () => {
    const { pi, controller, ctx } = await startDefault();
    const result = await controller.onInput(
      { type: "input", text: "user trigger", source: "interactive" } as any,
      ctx,
    );
    expect(result).toEqual({ action: "handled" });
    expect(controller.getState()).toBe("summaryPending");
    expect(pi.sendUserMessage).not.toHaveBeenCalled();

    await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
    expect(pi.sendUserMessage).toHaveBeenCalledWith("/handoff", { expandPromptTemplates: true });
    pi.sendUserMessage.mockClear();

    await controller.onHandoffCommand("", ctx);
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(1);
    expect(pi.sendUserMessage).toHaveBeenCalledWith(SYSTEM_SUMMARY_PROMPT);
  });

  it("TC-CTL-09: caches all user inputs in order during summary, including images", async () => {
    const { controller, ctx, newSessionRecords } = await startDefault();
    const image = { type: "image", data: "aW1hZ2U=", mimeType: "image/png" };
    expect(
      await controller.onInput({ type: "input", text: "first", source: "interactive" } as any, ctx),
    ).toEqual({ action: "handled" });
    expect(await controller.onHandoffCommand("", ctx)).toBeUndefined();

    await controller.onMessageEnd(summaryPromptEvent(), ctx);
    expect(
      await controller.onInput(
        { type: "input", text: "second", images: [image], source: "interactive" } as any,
        ctx,
      ),
    ).toEqual({ action: "handled" });
    expect(
      await controller.onInput({ type: "input", text: "third", source: "interactive" } as any, ctx),
    ).toEqual({ action: "handled" });

    controller.onSummaryCaptured("SUMMARY");
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    await controller.onHandoffCommand("", ctx);

    expect(newSessionRecords).toHaveLength(1);
    const record = newSessionRecords[0];
    expect(record.customEntries).toHaveLength(1);
    expect(record.customEntries[0].customType).toBe("pi-handoff-transfer");
    expect(record.messages).toEqual([]);
    expect(record.sentCustomMessages).toEqual([
      {
        message: { customType: "pi-handoff-cached-user", content: "first", display: true },
        options: { deliverAs: "nextTurn" },
      },
      {
        message: {
          customType: "pi-handoff-cached-user",
          content: [
            { type: "text", text: "second" },
            { type: "image", data: "aW1hZ2U=", mimeType: "image/png" },
          ],
          display: true,
        },
        options: { deliverAs: "nextTurn" },
      },
      {
        message: { customType: "pi-handoff-cached-user", content: "third", display: true },
        options: { deliverAs: "nextTurn" },
      },
    ]);
    expect(record.sentUserMessages).toEqual(["SUMMARY"]);
  });
});

describe("message_end, provider payload, and settle handling (TC-CTL-10 ~ TC-CTL-15)", () => {
  it("TC-CTL-10: summary_prompt message_end records leaf and switches to summarizing", async () => {
    const { controller, ctx } = await startDefault();
    await controller.onToolCall({ type: "tool_call", toolName: "bash", toolCallId: "call" } as any, ctx);
    expect(controller.getState()).toBe("summaryPending");
    ctx.sessionManager.getLeafId.mockReturnValue("leaf-42");
    await controller.onMessageEnd(summaryPromptEvent(), ctx);
    expect(ctx.sessionManager.getLeafId).toHaveBeenCalled();
    expect(controller.getState()).toBe("summarizing");

    controller.onSummaryCaptured("doc");
    await controller.onAgentSettled({ type: "agent_settled", aborted: true } as any, ctx);
    await controller.onHandoffCommand("", ctx);
    expect(ctx.navigateTree).toHaveBeenCalledWith("leaf-42", { summarize: false });
  });

  it("TC-CTL-11/12: forces tool choice only while summarizing", async () => {
    const { controller, ctx } = await startDefault();
    const payload = { model: "mock-model", messages: [] };
    expect(
      controller.onBeforeProviderRequest({ type: "before_provider_request", payload } as any, ctx),
    ).toBeUndefined();

    await controller.onToolCall({ type: "tool_call", toolName: "bash", toolCallId: "call" } as any, ctx);
    expect(
      controller.onBeforeProviderRequest({ type: "before_provider_request", payload } as any, ctx),
    ).toBeUndefined();

    await controller.onMessageEnd(summaryPromptEvent(), ctx);
    const result = controller.onBeforeProviderRequest(
      { type: "before_provider_request", payload } as any,
      ctx,
    );
    expect(result).toEqual({
      model: "mock-model",
      messages: [],
      tool_choice: { type: "function", function: { name: "handoff_summary" } },
    });
    expect(controller.getState()).toBe("summarizing");
  });

  it("TC-CTL-13/14: success settles to finalizing and creates a new session with the captured summary", async () => {
    const { pi, controller, ctx, newSessionRecords } = await startDefault();
    await beginToolSummary(controller, ctx, pi);
    controller.onSummaryCaptured("doc");
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    expect(controller.getState()).toBe("finalizing");
    expect(pi.sendUserMessage).toHaveBeenCalledWith("/handoff", { expandPromptTemplates: true });

    pi.sendUserMessage.mockClear();
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    expect(pi.sendUserMessage).not.toHaveBeenCalled();

    await controller.onHandoffCommand("", ctx);
    expect(controller.getState()).toBe("idle");
    expect(newSessionRecords).toHaveLength(1);
    const record = newSessionRecords[0];
    expect(record.options.parentSession).toBe("/tmp/old-session.jsonl");
    expect(record.customEntries).toHaveLength(1);
    expect(record.customEntries[0].customType).toBe("pi-handoff-transfer");
    expect(record.sessionInfoNames).toEqual([]);
    expect(record.customEntries[0].data).toMatchObject({
      model: { provider: "mock", id: "mock-model" },
      thinkingLevel: "off",
      activeTools: ["read"],
    });
    expect(record.messages).toEqual([]);
    expect(record.sentUserMessages).toEqual(["doc"]);
  });

  it("TC-CTL-15: missing summary or aborted settle finalizes as failure and rolls back", async () => {
    const noSummary = await startDefault();
    await beginToolSummary(noSummary.controller, noSummary.ctx, noSummary.pi);
    await noSummary.controller.onAgentSettled(
      { type: "agent_settled", aborted: false } as any,
      noSummary.ctx,
    );
    expect(noSummary.controller.getState()).toBe("finalizing");
    expect(noSummary.pi.sendUserMessage).toHaveBeenCalledWith("/handoff", {
      expandPromptTemplates: true,
    });
    await noSummary.controller.onHandoffCommand("", noSummary.ctx);
    expect(noSummary.ctx.navigateTree).toHaveBeenCalledWith("leaf-before-summary", {
      summarize: false,
    });
    expect(noSummary.pi.appendEntry).toHaveBeenCalledWith(ROLLBACK_ENTRY_TYPE, {
      preSummaryLeafId: "leaf-before-summary",
    });
    expect(noSummary.controller.getState()).toBe("idle");

    const aborted = await startDefault();
    await beginToolSummary(aborted.controller, aborted.ctx, aborted.pi);
    aborted.controller.onSummaryCaptured("doc");
    await aborted.controller.onAgentSettled({ type: "agent_settled", aborted: true } as any, aborted.ctx);
    await aborted.controller.onHandoffCommand("", aborted.ctx);
    expect(aborted.ctx.navigateTree).toHaveBeenCalled();
    expect(aborted.ctx.newSession).not.toHaveBeenCalled();
    expect(aborted.controller.getState()).toBe("idle");

    const truncated = await startDefault({
      branchEntries: [
        {
          type: "message",
          message: { role: "assistant", content: [], stopReason: "length" },
        },
      ],
    });
    await beginToolSummary(truncated.controller, truncated.ctx, truncated.pi);
    truncated.controller.onSummaryCaptured("partial doc");
    await truncated.controller.onAgentSettled(
      { type: "agent_settled", aborted: false } as any,
      truncated.ctx,
    );
    await truncated.controller.onHandoffCommand("", truncated.ctx);
    expect(truncated.ctx.navigateTree).toHaveBeenCalled();
    expect(truncated.ctx.newSession).not.toHaveBeenCalled();
    expect(truncated.controller.getState()).toBe("idle");
  });
});

describe("command handling and failure paths (TC-CTL-16 ~ TC-CTL-19)", () => {
  it("TC-CTL-16: onHandoffCommand consumes start-idle-summary and starts the summary", async () => {
    const { pi, controller, ctx } = await startDefault();
    await controller.onInput({ type: "input", text: "trigger", source: "interactive" } as any, ctx);
    await controller.onHandoffCommand("", ctx);
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(1);
    expect(pi.sendUserMessage).toHaveBeenCalledWith(SYSTEM_SUMMARY_PROMPT);
    expect(controller.getState()).toBe("summaryPending");

    await controller.onHandoffCommand("", ctx);
    expect(pi.sendUserMessage).toHaveBeenCalledTimes(1);
  });

  it("TC-CTL-17: consumes finalize-success and finalize-failure internal actions", async () => {
    const success = await startDefault();
    await beginToolSummary(success.controller, success.ctx, success.pi);
    success.controller.onSummaryCaptured("doc");
    await success.controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, success.ctx);
    await success.controller.onHandoffCommand("", success.ctx);
    expect(success.ctx.newSession).toHaveBeenCalledTimes(1);
    expect(success.controller.getState()).toBe("idle");

    const failure = await startDefault();
    await beginToolSummary(failure.controller, failure.ctx, failure.pi);
    await failure.controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, failure.ctx);
    await failure.controller.onHandoffCommand("", failure.ctx);
    expect(failure.ctx.navigateTree).toHaveBeenCalledTimes(1);
    expect(failure.ctx.newSession).not.toHaveBeenCalled();
    expect(failure.controller.getState()).toBe("idle");
  });

  it("TC-CTL-18: manual /handoff behavior for idle, streaming, busy, and arguments", async () => {
    const idle = await startDefault();
    await idle.controller.onHandoffCommand("", idle.ctx);
    expect(idle.pi.sendUserMessage).toHaveBeenCalledWith(SYSTEM_SUMMARY_PROMPT);
    expect(idle.controller.getState()).toBe("summaryPending");

    idle.pi.sendUserMessage.mockClear();
    await idle.controller.onHandoffCommand("", idle.ctx);
    expect(idle.pi.sendUserMessage).not.toHaveBeenCalled();

    const streaming = await startDefault({ idle: false });
    await streaming.controller.onHandoffCommand("", streaming.ctx);
    expect(streaming.pi.sendUserMessage).toHaveBeenCalledWith(SYSTEM_SUMMARY_PROMPT, {
      deliverAs: "steer",
    });
    expect(streaming.controller.getState()).toBe("summaryPending");

    const withArgs = await startDefault();
    const withArgsCwd = join(root, "with-args-cwd");
    withArgs.ctx.cwd = withArgsCwd;
    await withArgs.controller.onHandoffCommand("do it", withArgs.ctx);
    expect(withArgs.pi.sendUserMessage).toHaveBeenCalledWith(SYSTEM_SUMMARY_PROMPT);
    expect(withArgs.controller.getState()).toBe("summaryPending");
    expect(pendingSummaryFilePath(withArgs.controller)).toBe(join(withArgsCwd, "do it"));

    const manualWithAutoDisabled = await startDefault();
    manualWithAutoDisabled.controller.updateConfig({ auto: false, threshold: 0.9 });
    await manualWithAutoDisabled.controller.onHandoffCommand("", manualWithAutoDisabled.ctx);
    expect(manualWithAutoDisabled.pi.sendUserMessage).toHaveBeenCalledWith(SYSTEM_SUMMARY_PROMPT);
  });

  it("TC-CTL-19: cancelled newSession rolls back the branch and restores cached input", async () => {
    const { pi, controller, ctx, ui, newSessionRecords } = await startDefault({
      newSessionCancelled: true,
      invokeNewSessionCallbacks: false,
    });
    await controller.onInput({ type: "input", text: "queued input", source: "interactive" } as any, ctx);
    await controller.onHandoffCommand("", ctx);
    ctx.sessionManager.getLeafId.mockReturnValue("leaf-before");
    await controller.onMessageEnd(summaryPromptEvent(), ctx);
    controller.onSummaryCaptured("doc");
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    await controller.onHandoffCommand("", ctx);

    expect(newSessionRecords).toHaveLength(1);
    expect(newSessionRecords[0].options.parentSession).toBe("/tmp/old-session.jsonl");
    expect(ctx.navigateTree).toHaveBeenCalledWith("leaf-before", { summarize: false });
    expect(pi.appendEntry).toHaveBeenCalledWith(ROLLBACK_ENTRY_TYPE, { preSummaryLeafId: "leaf-before" });
    expect(ui.setEditorText).toHaveBeenCalledWith("queued input");
    expect(controller.getState()).toBe("idle");
  });

  it("cleans up state when newSession throws", async () => {
    const { pi, controller, ctx } = await startDefault();
    ctx.newSession.mockRejectedValueOnce(new Error("switch failed"));
    await beginToolSummary(controller, ctx, pi);
    controller.onSummaryCaptured("doc");
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    await expect(controller.onHandoffCommand("", ctx)).resolves.toBeUndefined();
    expect(ctx.navigateTree).toHaveBeenCalled();
    expect(controller.getState()).toBe("idle");
    expect(controller.getConfig()).toEqual({ auto: true, threshold: 0.9 });
  });
});

describe("file output parameter and cycle state (TC-FILE-CTL-01 ~ 06, 08, 18)", () => {
  it("TC-FILE-CTL-01: manual /handoff <file> in idle resolves against call-time cwd", async () => {
    const { pi, controller, ctx } = await startDefault();
    const callCwd = join(root, "call-time-cwd");
    ctx.cwd = callCwd;

    await controller.onHandoffCommand("  notes/a.md  ", ctx);

    expect(controller.getState()).toBe("summaryPending");
    expect(pi.sendUserMessage).toHaveBeenCalledWith(SYSTEM_SUMMARY_PROMPT);
    expect(pendingSummaryFilePath(controller)).toBe(join(callCwd, "notes/a.md"));

    ctx.cwd = join(root, "later-cwd");
    await controller.onHandoffCommand("other.md", ctx);
    expect(pendingSummaryFilePath(controller)).toBe(join(callCwd, "notes/a.md"));
  });

  it("TC-FILE-CTL-02: manual /handoff <file> while streaming steers and writes the target", async () => {
    const { pi, controller, ctx } = await startDefault({ idle: false });

    await controller.onHandoffCommand("notes/a.md", ctx);

    expect(controller.getState()).toBe("summaryPending");
    expect(pi.sendUserMessage).toHaveBeenCalledWith(SYSTEM_SUMMARY_PROMPT, { deliverAs: "steer" });
    expect(pendingSummaryFilePath(controller)).toBe(join(cwd, "notes/a.md"));

    await finishManualSummarySuccess(controller, ctx, pi, "stream summary");
    expect(readFileSync(join(cwd, "notes/a.md"), "utf8")).toBe("stream summary");
  });

  it("TC-FILE-CTL-03: no-argument /handoff records no output path", async () => {
    const { pi, controller, ctx, newSessionRecords } = await startDefault();

    await controller.onHandoffCommand("", ctx);
    expect(pendingSummaryFilePath(controller)).toBeUndefined();

    await finishManualSummarySuccess(controller, ctx, pi, "manual summary");
    expect(controller.getState()).toBe("idle");
    expect(newSessionRecords).toHaveLength(1);
    expect(newSessionRecords[0].sentUserMessages).toEqual(["manual summary"]);
    expect(pendingSummaryFilePath(controller)).toBeUndefined();
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("TC-FILE-CTL-04: automatic tool-call trigger records no output path", async () => {
    const { pi, controller, ctx, newSessionRecords } = await startDefault();

    await controller.onToolCall({ type: "tool_call", toolName: "bash", toolCallId: "call_auto" } as any, ctx);
    expect(controller.getState()).toBe("summaryPending");
    expect(pendingSummaryFilePath(controller)).toBeUndefined();

    await finishManualSummarySuccess(controller, ctx, pi, "auto summary");
    expect(newSessionRecords).toHaveLength(1);
    expect(pendingSummaryFilePath(controller)).toBeUndefined();
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("TC-FILE-CTL-05: automatic user-input trigger records no output path", async () => {
    const { pi, controller, ctx, newSessionRecords } = await startDefault();

    const result = await controller.onInput(
      { type: "input", text: "trigger user input", source: "interactive" } as any,
      ctx,
    );
    expect(result).toEqual({ action: "handled" });
    expect(pendingSummaryFilePath(controller)).toBeUndefined();

    await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
    pi.sendUserMessage.mockClear();
    await controller.onHandoffCommand("", ctx);
    expect(pendingSummaryFilePath(controller)).toBeUndefined();

    await finishManualSummarySuccess(controller, ctx, pi, "auto input summary");
    expect(newSessionRecords).toHaveLength(1);
    expect(newSessionRecords[0].sentUserMessages).toEqual(["auto input summary"]);
    expect(newSessionRecords[0].sentCustomMessages).toHaveLength(1);
    expect(newSessionRecords[0].sentCustomMessages[0].message.content).toBe("trigger user input");
    expect(pendingSummaryFilePath(controller)).toBeUndefined();
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("TC-FILE-CTL-06: repeated commands during summaryPending/summarizing/finalizing do not replace the path", async () => {
    const pending = await startDefault();
    await pending.controller.onHandoffCommand("first.md", pending.ctx);
    pending.pi.sendUserMessage.mockClear();
    await pending.controller.onHandoffCommand("other.md", pending.ctx);
    expect(pending.controller.getState()).toBe("summaryPending");
    expect(pending.pi.sendUserMessage).not.toHaveBeenCalled();
    expect(pendingSummaryFilePath(pending.controller)).toBe(join(cwd, "first.md"));

    await pending.controller.onMessageEnd(summaryPromptEvent(), pending.ctx);
    await pending.controller.onHandoffCommand("other.md", pending.ctx);
    expect(pending.controller.getState()).toBe("summarizing");
    expect(pending.pi.sendUserMessage).not.toHaveBeenCalled();
    expect(pendingSummaryFilePath(pending.controller)).toBe(join(cwd, "first.md"));

    const finalizing = await startDefault();
    await finalizing.controller.onHandoffCommand("first.md", finalizing.ctx);
    await finalizing.controller.onMessageEnd(summaryPromptEvent(), finalizing.ctx);
    finalizing.controller.onSummaryCaptured("doc");
    await finalizing.controller.onAgentSettled(
      { type: "agent_settled", aborted: false } as any,
      finalizing.ctx,
    );
    expect(finalizing.controller.getState()).toBe("finalizing");

    let observedPath: string | undefined;
    const originalNewSession = finalizing.ctx.newSession;
    finalizing.ctx.newSession = vi.fn(async (options: any) => {
      observedPath = pendingSummaryFilePath(finalizing.controller);
      return originalNewSession(options);
    });
    await finalizing.controller.onHandoffCommand("other.md", finalizing.ctx);

    expect(observedPath).toBe(join(cwd, "first.md"));
    expect(finalizing.ctx.newSession).toHaveBeenCalledTimes(1);
    expect(finalizing.controller.getState()).toBe("idle");
    expect(pendingSummaryFilePath(finalizing.controller)).toBeUndefined();
  });

  it("TC-FILE-CTL-07: writes raw summary before newSession and keeps transfer state", async () => {
    const { pi, controller, ctx, newSessionRecords } = await startDefault();
    const summary = "  raw summary line\n\n- tail  ";
    const target = join(cwd, "notes", "out.md");
    let existsBeforeNewSession = false;
    let contentBeforeNewSession: string | undefined;
    const originalNewSession = ctx.newSession;
    ctx.newSession = vi.fn(async (options: any) => {
      existsBeforeNewSession = existsSync(target);
      if (existsBeforeNewSession) contentBeforeNewSession = readFileSync(target, "utf8");
      return originalNewSession(options);
    });

    await controller.onHandoffCommand("notes/out.md", ctx);
    await finishManualSummarySuccess(controller, ctx, pi, summary);

    expect(existsBeforeNewSession).toBe(true);
    expect(contentBeforeNewSession).toBe(summary);
    expect(readFileSync(target, "utf8")).toBe(summary);
    expect(newSessionRecords).toHaveLength(1);
    expect(newSessionRecords[0].sentUserMessages).toEqual([summary]);
    expect(newSessionRecords[0].customEntries[0].customType).toBe("pi-handoff-transfer");
    expect(newSessionRecords[0].customEntries[0].data).toMatchObject({
      model: { provider: "mock", id: "mock-model" },
      thinkingLevel: "off",
      activeTools: ["read"],
    });
  });

  it("TC-FILE-CTL-08: internal empty-argument /handoff keeps the recorded path", async () => {
    const { pi, controller, ctx, newSessionRecords } = await startDefault();
    await controller.onHandoffCommand("out.md", ctx);
    await controller.onMessageEnd(summaryPromptEvent(), ctx);
    await controller.onInput(
      { type: "input", text: "cached during summary", source: "interactive" } as any,
      ctx,
    );
    controller.onSummaryCaptured("summary doc");
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    expect(pendingSummaryFilePath(controller)).toBe(join(cwd, "out.md"));

    let observedPath: string | undefined;
    const originalNewSession = ctx.newSession;
    ctx.newSession = vi.fn(async (options: any) => {
      observedPath = pendingSummaryFilePath(controller);
      return originalNewSession(options);
    });
    await controller.onHandoffCommand("", ctx);

    expect(observedPath).toBe(join(cwd, "out.md"));
    expect(newSessionRecords).toHaveLength(1);
    expect(newSessionRecords[0].sentUserMessages).toEqual(["summary doc"]);
    expect(newSessionRecords[0].sentCustomMessages).toHaveLength(1);
    expect(newSessionRecords[0].sentCustomMessages[0].message.content).toBe("cached during summary");
    expect(readFileSync(join(cwd, "out.md"), "utf8")).toBe("summary doc");
    expect(pendingSummaryFilePath(controller)).toBeUndefined();
  });

  it("TC-FILE-CTL-09: keeps the written file and rolls back when newSession is cancelled", async () => {
    const { pi, controller, ctx, ui, newSessionRecords } = await startDefault({
      newSessionCancelled: true,
      invokeNewSessionCallbacks: false,
    });
    const target = join(cwd, "cancelled.md");

    await controller.onHandoffCommand("cancelled.md", ctx);
    await controller.onMessageEnd(summaryPromptEvent(), ctx);
    await controller.onInput(
      { type: "input", text: "queued during summary", source: "interactive" } as any,
      ctx,
    );
    controller.onSummaryCaptured("cancelled summary");
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    await controller.onHandoffCommand("", ctx);

    expect(readFileSync(target, "utf8")).toBe("cancelled summary");
    expect(newSessionRecords).toHaveLength(1);
    expect(ctx.navigateTree).toHaveBeenCalledWith("leaf-before-summary", { summarize: false });
    expect(pi.appendEntry).toHaveBeenCalledWith(ROLLBACK_ENTRY_TYPE, {
      preSummaryLeafId: "leaf-before-summary",
    });
    expect(ui.setEditorText).toHaveBeenCalledWith("queued during summary");
    expect(controller.getState()).toBe("idle");
    expect(pendingSummaryFilePath(controller)).toBeUndefined();
  });

  it("TC-FILE-CTL-10: keeps the written file when newSession throws", async () => {
    const { pi, controller, ctx } = await startDefault();
    const target = join(cwd, "throw.md");
    ctx.newSession.mockRejectedValueOnce(new Error("switch failed"));

    await controller.onHandoffCommand("throw.md", ctx);
    await finishManualSummarySuccess(controller, ctx, pi, "thrown summary");

    expect(readFileSync(target, "utf8")).toBe("thrown summary");
    expect(ctx.navigateTree).toHaveBeenCalled();
    expect(controller.getState()).toBe("idle");
    expect(controller.getConfig()).toEqual({ auto: true, threshold: 0.9 });
    expect(pendingSummaryFilePath(controller)).toBeUndefined();
  });

  it("TC-FILE-CTL-11: missing summary does not create or modify the target file", async () => {
    const missing = await startDefault();
    await missing.controller.onHandoffCommand("absent.md", missing.ctx);
    await missing.controller.onMessageEnd(summaryPromptEvent(), missing.ctx);
    await missing.controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, missing.ctx);
    await missing.controller.onHandoffCommand("", missing.ctx);

    expect(existsSync(join(cwd, "absent.md"))).toBe(false);
    expect(missing.ctx.newSession).not.toHaveBeenCalled();
    expect(missing.ctx.navigateTree).toHaveBeenCalledWith("leaf-before-summary", { summarize: false });
    expect(missing.controller.getState()).toBe("idle");

    const existing = await startDefault();
    const existingTarget = join(cwd, "existing.md");
    writeFileSync(existingTarget, "keep me", "utf8");
    await existing.controller.onHandoffCommand("existing.md", existing.ctx);
    await existing.controller.onMessageEnd(summaryPromptEvent(), existing.ctx);
    await existing.controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, existing.ctx);
    await existing.controller.onHandoffCommand("", existing.ctx);

    expect(readFileSync(existingTarget, "utf8")).toBe("keep me");
    expect(existing.ctx.newSession).not.toHaveBeenCalled();
    expect(existing.controller.getState()).toBe("idle");
  });

  it("TC-FILE-CTL-12: aborted summary does not write the target file", async () => {
    const { pi, controller, ctx } = await startDefault();
    await controller.onHandoffCommand("aborted.md", ctx);
    await controller.onMessageEnd(summaryPromptEvent(), ctx);
    controller.onSummaryCaptured("partial summary");
    await controller.onAgentSettled({ type: "agent_settled", aborted: true } as any, ctx);
    pi.sendUserMessage.mockClear();
    await controller.onHandoffCommand("", ctx);

    expect(existsSync(join(cwd, "aborted.md"))).toBe(false);
    expect(ctx.newSession).not.toHaveBeenCalled();
    expect(ctx.navigateTree).toHaveBeenCalled();
    expect(controller.getState()).toBe("idle");
  });

  it("TC-FILE-CTL-13: truncated summary does not write the target file", async () => {
    const { pi, controller, ctx } = await startDefault({
      branchEntries: [{ type: "message", message: { role: "assistant", content: [], stopReason: "length" } }],
    });
    await controller.onHandoffCommand("truncated.md", ctx);
    await controller.onMessageEnd(summaryPromptEvent(), ctx);
    controller.onSummaryCaptured("partial summary");
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    pi.sendUserMessage.mockClear();
    await controller.onHandoffCommand("", ctx);

    expect(existsSync(join(cwd, "truncated.md"))).toBe(false);
    expect(ctx.newSession).not.toHaveBeenCalled();
    expect(ctx.navigateTree).toHaveBeenCalled();
    expect(controller.getState()).toBe("idle");
  });

  it("TC-FILE-CTL-14: write failure rolls back the old session and restores cached input", async () => {
    const { pi, controller, ctx, ui, newSessionRecords } = await startDefault();
    const targetDir = join(cwd, "target-dir");
    mkdirSync(targetDir);

    await controller.onHandoffCommand("target-dir", ctx);
    await controller.onMessageEnd(summaryPromptEvent(), ctx);
    await controller.onInput(
      { type: "input", text: "cached before write failure", source: "interactive" } as any,
      ctx,
    );
    controller.onSummaryCaptured("doc");
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    pi.sendUserMessage.mockClear();
    await controller.onHandoffCommand("", ctx);

    expect(newSessionRecords).toHaveLength(0);
    expect(ctx.newSession).not.toHaveBeenCalled();
    expect(ctx.navigateTree).toHaveBeenCalledWith("leaf-before-summary", { summarize: false });
    expect(pi.appendEntry).toHaveBeenCalledWith(ROLLBACK_ENTRY_TYPE, {
      preSummaryLeafId: "leaf-before-summary",
    });
    expect(ui.setEditorText).toHaveBeenCalledWith("cached before write failure");
    expect(controller.getState()).toBe("idle");
    expect(pendingSummaryFilePath(controller)).toBeUndefined();
    expect(readdirSync(targetDir)).toEqual([]);
  });

  it("TC-FILE-CTL-15: write failure with UI notifies once with path and reason after rollback", async () => {
    const { pi, controller, ctx, ui } = await startDefault();
    const targetDir = join(cwd, "notify-dir");
    mkdirSync(targetDir);

    let navigateCompleted = false;
    let notifyAfterNavigate = false;
    let stateAtNotify: string | undefined;
    const originalNavigate = ctx.navigateTree;
    ctx.navigateTree = vi.fn(async (...args: any[]) => {
      const result = await originalNavigate(...args);
      navigateCompleted = true;
      return result;
    });
    ui.notify.mockImplementation(() => {
      notifyAfterNavigate = navigateCompleted;
      stateAtNotify = controller.getState();
    });

    await controller.onHandoffCommand("notify-dir", ctx);
    await controller.onMessageEnd(summaryPromptEvent(), ctx);
    controller.onSummaryCaptured("doc");
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    pi.sendUserMessage.mockClear();
    await controller.onHandoffCommand("", ctx);

    expect(ctx.newSession).not.toHaveBeenCalled();
    expect(ui.notify).toHaveBeenCalledTimes(1);
    expect(ui.notify).toHaveBeenCalledWith(
      `Failed to write handoff summary to "${targetDir}": target is a directory`,
      "error",
    );
    expect(notifyAfterNavigate).toBe(true);
    expect(stateAtNotify).toBe("idle");
  });

  it("TC-FILE-CTL-16: write failure without UI skips notify but still rolls back", async () => {
    const { pi, controller, ctx, ui, newSessionRecords } = await startDefault({ hasUI: false });
    const targetDir = join(cwd, "no-ui-dir");
    mkdirSync(targetDir);

    await controller.onHandoffCommand("no-ui-dir", ctx);
    await controller.onMessageEnd(summaryPromptEvent(), ctx);
    controller.onSummaryCaptured("doc");
    await controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, ctx);
    pi.sendUserMessage.mockClear();
    await controller.onHandoffCommand("", ctx);

    expect(ui.notify).not.toHaveBeenCalled();
    expect(newSessionRecords).toHaveLength(0);
    expect(ctx.newSession).not.toHaveBeenCalled();
    expect(ctx.navigateTree).toHaveBeenCalledWith("leaf-before-summary", { summarize: false });
    expect(pi.appendEntry).toHaveBeenCalledWith(ROLLBACK_ENTRY_TYPE, {
      preSummaryLeafId: "leaf-before-summary",
    });
    expect(controller.getState()).toBe("idle");
  });

  it("TC-FILE-CTL-17: successful handoff with UI sends no notification", async () => {
    const { pi, controller, ctx, ui } = await startDefault();

    await controller.onHandoffCommand("ok.md", ctx);
    await finishManualSummarySuccess(controller, ctx, pi, "ok summary");

    expect(ui.notify).not.toHaveBeenCalled();
    expect(readFileSync(join(cwd, "ok.md"), "utf8")).toBe("ok summary");
  });

  it("TC-FILE-CTL-18: clears the path after success and failure so the next cycle writes nothing", async () => {
    const success = await startDefault();
    await success.controller.onHandoffCommand("first.md", success.ctx);
    expect(pendingSummaryFilePath(success.controller)).toBe(join(cwd, "first.md"));
    await finishManualSummarySuccess(success.controller, success.ctx, success.pi, "first");
    expect(readFileSync(join(cwd, "first.md"), "utf8")).toBe("first");
    expect(pendingSummaryFilePath(success.controller)).toBeUndefined();

    await success.controller.onHandoffCommand("", success.ctx);
    expect(success.controller.getState()).toBe("summaryPending");
    expect(pendingSummaryFilePath(success.controller)).toBeUndefined();
    await finishManualSummarySuccess(success.controller, success.ctx, success.pi, "second");
    expect(pendingSummaryFilePath(success.controller)).toBeUndefined();
    expect(readdirSync(cwd).sort()).toEqual(["first.md"]);

    const failure = await startDefault();
    await failure.controller.onHandoffCommand("bad.md", failure.ctx);
    await failure.controller.onMessageEnd(summaryPromptEvent(), failure.ctx);
    await failure.controller.onAgentSettled({ type: "agent_settled", aborted: false } as any, failure.ctx);
    await failure.controller.onHandoffCommand("", failure.ctx);
    expect(failure.controller.getState()).toBe("idle");
    expect(pendingSummaryFilePath(failure.controller)).toBeUndefined();
    expect(existsSync(join(cwd, "bad.md"))).toBe(false);

    await failure.controller.onHandoffCommand("", failure.ctx);
    expect(failure.controller.getState()).toBe("summaryPending");
    expect(pendingSummaryFilePath(failure.controller)).toBeUndefined();
    await finishManualSummarySuccess(failure.controller, failure.ctx, failure.pi, "third");
    expect(readdirSync(cwd).sort()).toEqual(["first.md"]);

    await failure.controller.onToolCall(
      { type: "tool_call", toolName: "bash", toolCallId: "call_after_cycle" } as any,
      failure.ctx,
    );
    expect(pendingSummaryFilePath(failure.controller)).toBeUndefined();
    await finishManualSummarySuccess(failure.controller, failure.ctx, failure.pi, "fourth");
    expect(readdirSync(cwd).sort()).toEqual(["first.md"]);
  });
});
