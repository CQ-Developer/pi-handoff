import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  CACHED_USER_MESSAGE_TYPE,
  ROLLBACK_ENTRY_TYPE,
  TRANSFER_ENTRY_TYPE,
  captureTransferState,
  completeTransferToNewSession,
  filterTransferableTools,
  formatRollbackText,
  restoreTransferState,
  rollbackFailedSummary,
} from "../src/session-transfer.ts";

function createFakePi(overrides: Record<string, unknown> = {}) {
  const pi: any = {
    getActiveTools: vi.fn(() => [
      "read",
      "mcp__server__tool",
      "list_mcp_resources",
      "list_mcp_resource_templates",
      "read_mcp_resource",
      "handoff_summary",
      "write",
    ]),
    getThinkingLevel: vi.fn(() => "high"),
    setModel: vi.fn(async () => true),
    setThinkingLevel: vi.fn(),
    setActiveTools: vi.fn(),
    appendEntry: vi.fn(),
    ...overrides,
  };
  return pi;
}

function createFakeUi(draft = "") {
  let text = draft;
  const ui = {
    getEditorText: vi.fn(() => text),
    setEditorText: vi.fn((next: string) => {
      text = next;
    }),
  };
  return { ui, getText: () => text };
}

describe("captureTransferState and tool filtering (TC-XFR-01, TC-XFR-02)", () => {
  it("TC-XFR-01: captures model provider/id, thinking level, and filtered active tools", () => {
    const pi = createFakePi();
    const ctx: any = { model: { provider: "mock", id: "model-1" } };
    const state = captureTransferState(pi, ctx);
    expect(state).toEqual({
      model: { provider: "mock", id: "model-1" },
      thinkingLevel: "high",
      activeTools: ["read", "write"],
    });
  });

  it("TC-XFR-02: filters MCP tools, MCP resource tools, and handoff_summary", () => {
    const tools = [
      "read",
      "mcp__docs__search",
      "list_mcp_resources",
      "list_mcp_resource_templates",
      "read_mcp_resource",
      "handoff_summary",
      "write",
      "read",
    ];
    expect(filterTransferableTools(tools)).toEqual(["read", "write"]);
  });
});

describe("restoreTransferState (TC-XFR-03 ~ TC-XFR-05)", () => {
  function ctxWithTransfer(data: unknown) {
    const model = { provider: "mock", id: "model-1" };
    return {
      ctx: {
        modelRegistry: { find: vi.fn(() => model) },
        sessionManager: {
          getBranch: () => [{ type: "custom", customType: TRANSFER_ENTRY_TYPE, data }],
        },
      } as any,
      model,
    };
  }

  it("TC-XFR-03: new session restores model, thinking level, and tools with handoff_summary", async () => {
    const pi = createFakePi();
    const { ctx, model } = ctxWithTransfer({
      model: { provider: "mock", id: "model-1" },
      thinkingLevel: "high",
      activeTools: ["read", "write"],
    });
    await restoreTransferState(pi, ctx, "new");
    expect(ctx.modelRegistry.find).toHaveBeenCalledWith("mock", "model-1");
    expect(pi.setModel).toHaveBeenCalledWith(model);
    expect(pi.setThinkingLevel).toHaveBeenCalledWith("high");
    expect(pi.setActiveTools).toHaveBeenCalledWith(["read", "write", "handoff_summary"]);
  });

  it("TC-XFR-04: non-new reasons and missing entries do not override current state", async () => {
    const pi = createFakePi();
    const { ctx } = ctxWithTransfer({
      model: { provider: "mock", id: "model-1" },
      thinkingLevel: "high",
      activeTools: ["read"],
    });
    await restoreTransferState(pi, ctx, "reload");
    await restoreTransferState(pi, ctx, "resume");
    await restoreTransferState(pi, ctx, "startup");
    expect(pi.setModel).not.toHaveBeenCalled();
    expect(pi.setThinkingLevel).not.toHaveBeenCalled();
    expect(pi.setActiveTools).not.toHaveBeenCalled();

    const noEntryPi = createFakePi();
    const noEntryCtx: any = {
      modelRegistry: { find: vi.fn() },
      sessionManager: { getBranch: () => [{ type: "custom", customType: "other", data: {} }] },
    };
    await restoreTransferState(noEntryPi, noEntryCtx, "new");
    expect(noEntryPi.setModel).not.toHaveBeenCalled();
    expect(noEntryPi.setThinkingLevel).not.toHaveBeenCalled();
    expect(noEntryPi.setActiveTools).not.toHaveBeenCalled();
  });

  it("TC-XFR-05: unavailable model or failed setModel does not crash or block other restores", async () => {
    const missingModelPi = createFakePi();
    const { ctx: missingCtx } = ctxWithTransfer({
      model: { provider: "mock", id: "missing" },
      thinkingLevel: "low",
      activeTools: ["read"],
    });
    missingCtx.modelRegistry.find = vi.fn(() => undefined);
    await expect(restoreTransferState(missingModelPi, missingCtx, "new")).resolves.toBeUndefined();
    expect(missingModelPi.setModel).not.toHaveBeenCalled();
    expect(missingModelPi.setThinkingLevel).toHaveBeenCalledWith("low");
    expect(missingModelPi.setActiveTools).toHaveBeenCalledWith(["read", "handoff_summary"]);

    const failedPi = createFakePi({ setModel: vi.fn(async () => false) });
    const { ctx: failedCtx } = ctxWithTransfer({
      model: { provider: "mock", id: "model-1" },
      thinkingLevel: "medium",
      activeTools: ["write"],
    });
    await expect(restoreTransferState(failedPi, failedCtx, "new")).resolves.toBeUndefined();
    expect(failedPi.setModel).toHaveBeenCalledTimes(1);
    expect(failedPi.setActiveTools).toHaveBeenCalledWith(["write", "handoff_summary"]);

    const throwingPi = createFakePi({
      setModel: vi.fn(async () => {
        throw new Error("auth failed");
      }),
    });
    const { ctx: throwingCtx } = ctxWithTransfer({
      model: { provider: "mock", id: "model-1" },
      thinkingLevel: "medium",
      activeTools: ["write"],
    });
    await expect(restoreTransferState(throwingPi, throwingCtx, "new")).resolves.toBeUndefined();
  });
});

function createNewSessionCtx(result = { cancelled: false }) {
  const customEntries: Array<{ type: string; data: unknown }> = [];
  const sessionInfoNames: string[] = [];
  const messages: Array<{ role: string; content: unknown }> = [];
  const order: string[] = [];
  const sendMessage = vi.fn(async (message: any) => {
    order.push(`custom:${JSON.stringify(message.content)}`);
  });
  const sendUserMessage = vi.fn(async (content: any) => {
    order.push(`user:${String(content)}`);
  });
  const newSession = vi.fn(async (options: any) => {
    const sessionManager = {
      appendCustomEntry: vi.fn((customType: string, data: unknown) => {
        customEntries.push({ type: customType, data });
        return "entry-id";
      }),
      appendSessionInfo: vi.fn((name: string) => {
        sessionInfoNames.push(name);
        return "info-id";
      }),
      appendMessage: vi.fn((message: any) => {
        messages.push(message);
        return "message-id";
      }),
    };
    await options.setup?.(sessionManager);
    await options.withSession?.({ sendMessage, sendUserMessage });
    return result;
  });
  return {
    ctx: { newSession } as any,
    newSession,
    customEntries,
    sessionInfoNames,
    messages,
    sendMessage,
    sendUserMessage,
    order,
  };
}

describe("completeTransferToNewSession (TC-ORD-01, TC-ORD-02, TC-ORD-04, TC-XFR-09)", () => {
  const state = {
    model: { provider: "mock", id: "model-1" },
    thinkingLevel: "high" as const,
    activeTools: ["read"],
  };

  it("TC-ORD-01: N=0 appends only transfer entry and sends summary_result", async () => {
    const fake = createNewSessionCtx();
    const result = await completeTransferToNewSession(fake.ctx, {
      parentSession: "/tmp/old.jsonl",
      summaryResult: "SUMMARY",
      cachedMessages: [],
      transferState: state,
    });
    expect(result).toEqual({ cancelled: false });
    expect(fake.newSession).toHaveBeenCalledTimes(1);
    expect(fake.newSession.mock.calls[0][0].parentSession).toBe("/tmp/old.jsonl");
    expect(fake.customEntries).toEqual([{ type: TRANSFER_ENTRY_TYPE, data: state }]);
    expect(fake.messages).toEqual([]);
    expect(fake.sendMessage).not.toHaveBeenCalled();
    expect(fake.sendUserMessage).toHaveBeenCalledWith("SUMMARY");
  });

  it("TC-ORD-02: N=2 stages nextTurn custom messages before sending summary_result", async () => {
    const fake = createNewSessionCtx();
    await completeTransferToNewSession(fake.ctx, {
      parentSession: "/tmp/old.jsonl",
      summaryResult: "SUMMARY",
      cachedMessages: [{ content: "first cached" }, { content: "second cached" }],
      transferState: state,
    });
    expect(fake.messages).toEqual([]);
    expect(fake.customEntries).toEqual([{ type: TRANSFER_ENTRY_TYPE, data: state }]);
    expect(fake.sendMessage.mock.calls).toEqual([
      [
        {
          customType: CACHED_USER_MESSAGE_TYPE,
          content: "first cached",
          display: true,
        },
        { deliverAs: "nextTurn" },
      ],
      [
        {
          customType: CACHED_USER_MESSAGE_TYPE,
          content: "second cached",
          display: true,
        },
        { deliverAs: "nextTurn" },
      ],
    ]);
    expect(fake.sendUserMessage).toHaveBeenCalledWith("SUMMARY");
    expect(fake.order).toEqual(['custom:"first cached"', 'custom:"second cached"', "user:SUMMARY"]);
  });

  it("TC-ORD-04: preserves and clones text and image content in nextTurn staging", async () => {
    const fake = createNewSessionCtx();
    const imageA = { type: "image", data: "aW1hZ2UtYQ==", mimeType: "image/png" };
    const imageB = { type: "image", data: "aW1hZ2UtYg==", mimeType: "image/jpeg" };
    const first = [{ type: "text", text: "first" }, imageA];
    const last = [
      { type: "image", data: imageB.data, mimeType: imageB.mimeType },
      { type: "text", text: "last" },
    ];

    await completeTransferToNewSession(fake.ctx, {
      summaryResult: "SUMMARY",
      cachedMessages: [{ content: first as any }, { content: last }],
      transferState: state,
    });
    expect(fake.sendMessage).toHaveBeenCalledTimes(2);
    expect(fake.sendMessage.mock.calls[0][0].content).toEqual(first);
    expect(fake.sendMessage.mock.calls[1][0].content).toEqual(last);
    expect(fake.sendMessage.mock.calls[0][0].content).not.toBe(first);
    expect((fake.sendMessage.mock.calls[0][0].content as any)[1]).not.toBe(imageA);
    expect(fake.sendUserMessage).toHaveBeenCalledWith("SUMMARY");
  });

  it("TC-NAME-01: appends session_info in setup when parent session is named", async () => {
    const fake = createNewSessionCtx();
    await completeTransferToNewSession(fake.ctx, {
      parentSession: "/tmp/old.jsonl",
      parentSessionName: "Parent Session Name",
      summaryResult: "SUMMARY",
      cachedMessages: [],
      transferState: state,
    });
    expect(fake.sessionInfoNames).toEqual(["Parent Session Name"]);
    expect(fake.customEntries).toEqual([{ type: TRANSFER_ENTRY_TYPE, data: state }]);
  });

  it("TC-NAME-02/06: skips session_info for missing or blank parent names", async () => {
    for (const parentSessionName of [undefined, "", "   "]) {
      const fake = createNewSessionCtx();
      await completeTransferToNewSession(fake.ctx, {
        parentSession: "/tmp/old.jsonl",
        ...(parentSessionName !== undefined ? { parentSessionName } : {}),
        summaryResult: "SUMMARY",
        cachedMessages: [],
        transferState: state,
      });
      expect(fake.sessionInfoNames).toEqual([]);
    }
  });

  it("TC-NAME-06: passes non-blank names with surrounding whitespace/newlines to appendSessionInfo", async () => {
    const fake = createNewSessionCtx();
    await completeTransferToNewSession(fake.ctx, {
      parentSessionName: "  Parent\nName  ",
      summaryResult: "SUMMARY",
      cachedMessages: [],
      transferState: state,
    });
    expect(fake.sessionInfoNames).toEqual(["  Parent\nName  "]);
  });

  it("TC-XFR-09: returns cancelled result from newSession", async () => {
    const fake = createNewSessionCtx({ cancelled: true });
    const result = await completeTransferToNewSession(fake.ctx, {
      summaryResult: "SUMMARY",
      cachedMessages: [{ content: "first" }],
      transferState: state,
    });
    expect(result).toEqual({ cancelled: true });
  });
});

function createRollbackCtx(options: { draft?: string; cancelled?: boolean } = {}) {
  const { ui, getText } = createFakeUi(options.draft ?? "");
  const order: string[] = [];
  const ctx: any = {
    ui,
    waitForIdle: vi.fn(async () => {
      order.push("waitForIdle");
    }),
    navigateTree: vi.fn(async () => {
      order.push("navigateTree");
      return { cancelled: options.cancelled ?? false };
    }),
  };
  return { ctx, ui, getText, order };
}

describe("rollbackFailedSummary and formatting (TC-XFR-10 ~ TC-XFR-12)", () => {
  it("TC-XFR-10: waits for idle, navigates tree with summarize false, appends rollback entry, restores editor", async () => {
    const pi = createFakePi({
      appendEntry: vi.fn(() => {
        ctxRecorder.order.push("appendEntry");
      }),
    });
    const { ctx, ui, getText, order } = createRollbackCtx();
    const ctxRecorder = { order };
    await rollbackFailedSummary(pi, ctx, {
      preSummaryLeafId: "leaf-123",
      cachedMessages: [{ content: "cached text" }],
    });
    expect(order).toEqual(["waitForIdle", "navigateTree", "appendEntry"]);
    expect(ctx.waitForIdle).toHaveBeenCalledTimes(1);
    expect(ctx.navigateTree).toHaveBeenCalledWith("leaf-123", { summarize: false });
    expect(pi.appendEntry).toHaveBeenCalledWith(ROLLBACK_ENTRY_TYPE, { preSummaryLeafId: "leaf-123" });
    expect(ui.getEditorText).toHaveBeenCalled();
    expect(ui.setEditorText).toHaveBeenCalledWith("cached text");
    expect(getText()).toBe("cached text");
  });

  it("TC-XFR-11: joins cached text with blank lines before the existing draft", () => {
    expect(formatRollbackText([{ content: "one" }, { content: "two" }], "", () => "")).toBe("one\n\ntwo");
    expect(formatRollbackText([{ content: "one" }, { content: "two" }], "draft", () => "")).toBe(
      "one\n\ntwo\n\ndraft",
    );
    expect(formatRollbackText([], "draft", () => "")).toBe("draft");
    expect(formatRollbackText([{ content: "only" }], "  keep draft  ", () => "")).toBe(
      "only\n\n  keep draft  ",
    );
  });

  it("TC-XFR-11 (rollback): keeps existing draft and ignores empty cache without changing editor", async () => {
    const pi = createFakePi();
    const { ctx, ui } = createRollbackCtx({ draft: "existing draft" });
    await rollbackFailedSummary(pi, ctx, {
      preSummaryLeafId: "leaf-1",
      cachedMessages: [{ content: "queued message" }],
    });
    expect(ui.setEditorText).toHaveBeenCalledWith("queued message\n\nexisting draft");

    const second = createRollbackCtx({ draft: "existing draft" });
    await rollbackFailedSummary(createFakePi(), second.ctx, {
      preSummaryLeafId: "leaf-1",
      cachedMessages: [],
    });
    expect(second.ui.setEditorText).not.toHaveBeenCalled();
  });

  it("TC-XFR-12: writes images to temp files, inserts paths in order, and does not mutate source data", async () => {
    const pi = createFakePi();
    const { ctx, ui, getText } = createRollbackCtx({ draft: "draft text" });
    const bytes = Buffer.from("fake png bytes");
    const image = { type: "image" as const, data: bytes.toString("base64"), mimeType: "image/png" };
    const content = [
      { type: "text" as const, text: "before image" },
      image,
      { type: "text" as const, text: "after image" },
    ];
    const snapshotData = image.data;
    const snapshotContent = JSON.parse(JSON.stringify(content));

    await rollbackFailedSummary(pi, ctx, {
      preSummaryLeafId: "leaf-image",
      cachedMessages: [{ content }, { content: "trailing message" }],
    });

    const restored = getText();
    const lines = restored.split("\n\n");
    expect(lines[0]).toBe("before image");
    expect(lines[1]).toMatch(/image-1\.png$/);
    expect(lines[2]).toBe("after image");
    expect(lines[3]).toBe("trailing message");
    expect(lines[4]).toBe("draft text");
    expect(ui.setEditorText).toHaveBeenCalledWith(restored);

    const imagePath = lines[1];
    expect(existsSync(imagePath)).toBe(true);
    expect(readFileSync(imagePath)).toEqual(bytes);
    expect(image.data).toBe(snapshotData);
    expect(content).toEqual(snapshotContent);
  });

  it("TC-XFR-12 (plan): applies custom resolver for image position in pure formatter", () => {
    const image = { type: "image" as const, data: "YQ==", mimeType: "image/jpeg" };
    const text = formatRollbackText(
      [{ content: [{ type: "text", text: "one" }, image, { type: "text", text: "two" }] }],
      "draft",
      (_img, index) => `/tmp/img-${index}.jpg`,
    );
    expect(text).toBe("one\n\n/tmp/img-0.jpg\n\ntwo\n\ndraft");
  });
});
