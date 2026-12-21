import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SYSTEM_SUMMARY_PROMPT } from "../src/config.ts";
import piHandoffExtension from "../src/index.ts";

let root: string;
let agentDir: string;
let cwd: string;
let originalAgentDir: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pi-handoff-index-"));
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

function createFakePi() {
  const events = new Map<string, Array<(event: any, ctx: any) => any>>();
  const tools: any[] = [];
  const commands = new Map<string, any>();
  const pi: any = {
    on: vi.fn((eventName: string, handler: (event: any, ctx: any) => any) => {
      const list = events.get(eventName) ?? [];
      list.push(handler);
      events.set(eventName, list);
      return () => {};
    }),
    registerTool: vi.fn((tool: any) => {
      tools.push(tool);
    }),
    registerCommand: vi.fn((name: string, options: any) => {
      commands.set(name, options);
    }),
    sendUserMessage: vi.fn(),
    getActiveTools: vi.fn(() => ["read"]),
    setActiveTools: vi.fn(),
    getThinkingLevel: vi.fn(() => "off"),
    setModel: vi.fn(async () => true),
    setThinkingLevel: vi.fn(),
    appendEntry: vi.fn(),
    getSessionName: vi.fn(() => undefined),
  };
  return { pi, events, tools, commands };
}

async function emit(
  events: Map<string, Array<(event: any, ctx: any) => any>>,
  name: string,
  event: any,
  ctx: any,
): Promise<any> {
  let result: any;
  for (const handler of events.get(name) ?? []) {
    result = await handler(event, ctx);
  }
  return result;
}

function createRuntimeContext(options: { newSessionRecords?: any[]; draft?: string } = {}) {
  const records = options.newSessionRecords ?? [];
  const ui = {
    notify: vi.fn(),
    custom: vi.fn(),
    getEditorText: vi.fn(() => options.draft ?? ""),
    setEditorText: vi.fn(),
  };
  const ctx: any = {
    mode: "tui",
    hasUI: true,
    cwd,
    ui,
    sessionManager: {
      getLeafId: vi.fn(() => "leaf-idx"),
      getBranch: vi.fn(() => []),
      getEntries: vi.fn(() => []),
      getSessionFile: vi.fn(() => "/tmp/idx-old.jsonl"),
    },
    model: { provider: "mock", id: "mock-model", api: "openai-completions" },
    modelRegistry: {
      find: vi.fn((provider: string, id: string) => ({ provider, id, api: "openai-completions" })),
    },
    isProjectTrusted: () => true,
    getContextUsage: vi.fn(() => ({ tokens: 950, contextWindow: 1000, percent: 95 })),
    isIdle: vi.fn(() => true),
    waitForIdle: vi.fn(async () => {}),
    navigateTree: vi.fn(async () => ({ cancelled: false })),
    newSession: vi.fn(async (newSessionOptions: any) => {
      const record = {
        options: newSessionOptions,
        customEntries: [] as any[],
        sessionInfoNames: [] as string[],
        messages: [] as any[],
        sentCustomMessages: [] as any[],
        sentUserMessages: [] as any[],
      };
      const sessionManager = {
        appendCustomEntry: vi.fn((customType: string, data: unknown) =>
          record.customEntries.push({ customType, data }),
        ),
        appendSessionInfo: vi.fn((name: string) => record.sessionInfoNames.push(name)),
        appendMessage: vi.fn((message: any) => record.messages.push(message)),
      };
      await newSessionOptions.setup?.(sessionManager);
      await newSessionOptions.withSession?.({
        sendMessage: vi.fn(async (message: any, options: any) =>
          record.sentCustomMessages.push({ message, options }),
        ),
        sendUserMessage: vi.fn(async (content: any) => record.sentUserMessages.push(content)),
      });
      records.push(record);
      return { cancelled: false };
    }),
  };
  return { ctx, records };
}

async function openSettingsComponent(handler: (args: string, ctx: any) => Promise<void>) {
  const theme = {
    fg: (_color: string, text: string) => text,
    bold: (text: string) => text,
  };
  const tui = { requestRender: vi.fn() };
  const done = vi.fn();
  let component: any;
  const custom = vi.fn((factory: any) => {
    component = factory(tui, theme, {}, done);
    return Promise.resolve(undefined);
  });
  const ctx: any = { mode: "tui", ui: { custom, notify: vi.fn() } };
  const pending = handler("", ctx);
  await Promise.resolve();
  return { component, tui, done, pending, ctx };
}

describe("index extension assembly (TC-IDX-01 ~ TC-IDX-04)", () => {
  it("TC-IDX-01: registers tool, commands, and all event handlers", () => {
    const { pi, events, tools, commands } = createFakePi();
    piHandoffExtension(pi);

    expect(tools.map((tool) => tool.name)).toEqual(["handoff_summary"]);
    expect([...commands.keys()].sort()).toEqual(["handoff", "handoff-settings"]);
    for (const eventName of [
      "session_start",
      "session_shutdown",
      "input",
      "tool_call",
      "message_end",
      "before_provider_request",
      "agent_settled",
    ]) {
      expect(events.get(eventName)?.length, eventName).toBe(1);
    }
  });

  it("TC-IDX-02: handoff_summary execution forwards the captured summary to the controller", async () => {
    const { pi, events, tools, commands } = createFakePi();
    piHandoffExtension(pi);
    const { ctx, records } = createRuntimeContext();

    await emit(events, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await commands.get("handoff").handler("", ctx);
    await emit(
      events,
      "message_end",
      {
        type: "message_end",
        message: {
          role: "user",
          content: [{ type: "text", text: SYSTEM_SUMMARY_PROMPT }],
          timestamp: Date.now(),
        },
      },
      ctx,
    );
    await tools[0].execute("call_1", { summary: "BOUND SUMMARY" }, undefined, undefined, ctx);
    await emit(events, "agent_settled", { type: "agent_settled", aborted: false }, ctx);
    await commands.get("handoff").handler("", ctx);

    expect(records).toHaveLength(1);
    expect(records[0].messages).toEqual([]);
    expect(records[0].sentUserMessages).toEqual(["BOUND SUMMARY"]);
  });

  it("TC-IDX-03: /handoff-settings writes the config file before updating controller memory", async () => {
    const { pi, events, commands } = createFakePi();
    piHandoffExtension(pi);
    const { ctx } = createRuntimeContext();
    await emit(events, "session_start", { type: "session_start", reason: "startup" }, ctx);

    const settingsHandler = commands.get("handoff-settings").handler;
    const first = await openSettingsComponent(settingsHandler);
    first.component.handleInput("\x1b[B"); // Down: select threshold
    first.component.handleInput("\x1b[C"); // Right: 0.90 -> 0.91
    expect(JSON.parse(readFileSync(join(agentDir, "pi-handoff", "handoff.json"), "utf8"))).toEqual({
      auto: true,
      threshold: 0.91,
    });
    expect(first.tui.requestRender).toHaveBeenCalled();

    const second = await openSettingsComponent(settingsHandler);
    const rendered = second.component.render(120).join("\n");
    expect(rendered).toContain("91%");
  });

  it("TC-IDX-04: /handoff-settings write failure shows an error and does not update controller memory", async () => {
    writeFile(join(agentDir, "pi-handoff", "handoff.json"), JSON.stringify({ auto: true, threshold: 0.9 }));
    const { pi, events, commands } = createFakePi();
    piHandoffExtension(pi);
    const { ctx } = createRuntimeContext();
    await emit(events, "session_start", { type: "session_start", reason: "startup" }, ctx);

    const settingsHandler = commands.get("handoff-settings").handler;
    const first = await openSettingsComponent(settingsHandler);

    // Make the config directory path unwritable by replacing it with a file.
    rmSync(join(agentDir, "pi-handoff"), { recursive: true, force: true });
    writeFile(join(agentDir, "pi-handoff"), "blocked");
    first.component.handleInput("\x1b[C"); // Right: toggle auto
    const failedRender = first.component.render(160).join("\n");
    expect(failedRender).toContain("Failed to save handoff settings");
    expect(failedRender).toContain("true");

    rmSync(join(agentDir, "pi-handoff"), { force: true });
    const second = await openSettingsComponent(settingsHandler);
    const reopened = second.component.render(120).join("\n");
    expect(reopened).toContain("true");
    expect(reopened).toContain("90%");
  });
});
