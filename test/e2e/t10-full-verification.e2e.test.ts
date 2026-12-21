import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SOURCE_EXTENSION,
  createE2EEnvironment,
  findSessionFiles,
  readSessionEntries,
  recordSessionArtifacts,
  type E2EEnvironment,
} from "./helpers.ts";
import { PiRpcProcess } from "./rpc.ts";
import {
  hasTmux,
  startTmuxSession,
  tmuxCapturePane,
  tmuxKillServer,
  tmuxResizeWindow,
  tmuxSendKeys,
  tmuxSendText,
  waitForPane,
} from "./tmux.ts";

let env: E2EEnvironment | undefined;
let rpc: PiRpcProcess | undefined;
let tmuxSocket: string | undefined;

afterEach(async () => {
  if (rpc) {
    await rpc.stop();
    rpc = undefined;
  }
  if (tmuxSocket) {
    tmuxKillServer(tmuxSocket);
    tmuxSocket = undefined;
  }
  env?.cleanup();
  env = undefined;
});

async function sleep(ms: number): Promise<void> {
  await new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function waitForRequests(server: E2EEnvironment, count: number, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (server.server.requests.length >= count) return;
    await sleep(25);
  }
  throw new Error(`Timed out waiting for ${count} mock requests; got ${server.server.requests.length}`);
}

function userMessageText(content: any): string {
  if (typeof content === "string") return content;
  return content
    .filter((block: any) => block.type === "text")
    .map((block: any) => block.text)
    .join("\n");
}

function findNewSession(agentDir: string) {
  const files = findSessionFiles(agentDir);
  const parsed = files.map((path) => ({ path, entries: readSessionEntries(path) }));
  const newFile = parsed.find(
    (file) => file.entries[0]?.type === "session" && typeof file.entries[0].parentSession === "string",
  );
  const oldFile = parsed.find(
    (file) => file.entries[0]?.type === "session" && !file.entries[0].parentSession,
  );
  return { newFile, oldFile, parsed };
}

describe("T10 full real-environment verification", () => {
  it("manual /handoff while idle summarizes and continues in a new session", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    const summaryText = "MANUAL IDLE SUMMARY";
    env.server.enqueue(
      {
        text: "initial reply",
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      },
      {
        toolCalls: [{ name: "handoff_summary", arguments: { summary: summaryText } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      },
      { text: "manual new session reply" },
    );

    rpc = new PiRpcProcess(env, { extensions: [SOURCE_EXTENSION] });
    expect(await rpc.prompt("Start manual task")).toBe("started");
    await rpc.waitForEvent((event) => event.type === "agent_settled", "initial run settled");

    expect(await rpc.prompt("/handoff")).toBe("handled");
    await waitForRequests(env, 3);
    await sleep(150);

    expect(env.server.requests).toHaveLength(3);
    expect(env.server.requests[1].tool_choice).toEqual({
      type: "function",
      function: { name: "handoff_summary" },
    });
    const newSessionUsers = env.server.requests[2].messages
      .filter((message: any) => message.role === "user")
      .map((message: any) => userMessageText(message.content));
    expect(newSessionUsers).toEqual([summaryText]);

    const { newFile, oldFile } = findNewSession(env.agentDir);
    expect(newFile).toBeTruthy();
    expect(oldFile).toBeTruthy();
    expect(newFile!.entries[0].parentSession).toBe(oldFile!.path);
    const oldMessages = oldFile!.entries
      .filter((entry) => entry.type === "message")
      .map((entry) => entry.message);
    expect(
      oldMessages.some(
        (message) =>
          message.role === "user" &&
          userMessageText(message.content).includes("Review the entire conversation"),
      ),
    ).toBe(true);
    expect(
      oldMessages.some(
        (message) =>
          message.role === "assistant" &&
          message.content.some((block: any) => block.type === "toolCall" && block.name === "handoff_summary"),
      ),
    ).toBe(true);
    expect(
      oldMessages.some((message) => message.role === "toolResult" && message.toolName === "handoff_summary"),
    ).toBe(true);
    const newUsers = newFile!.entries
      .filter((entry) => entry.type === "message" && entry.message.role === "user")
      .map((entry) => userMessageText(entry.message.content));
    expect(newUsers).toEqual([summaryText]);
    expect(JSON.stringify(newFile!.entries)).toContain("manual new session reply");
    recordSessionArtifacts(env.env, newFile!.path, "t10-manual-idle");
  });

  it("manual /handoff during streaming queues the summary prompt and continues in a new session", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    const summaryText = "MANUAL STREAMING SUMMARY";
    env.server.enqueue(
      {
        text: "streamed first reply",
        delayMs: 600,
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      },
      { toolCalls: [{ name: "handoff_summary", arguments: { summary: summaryText } }] },
      { text: "streaming new session reply" },
    );

    rpc = new PiRpcProcess(env, { extensions: [SOURCE_EXTENSION] });
    expect(await rpc.prompt("Start streaming task")).toBe("started");
    await waitForRequests(env, 1);
    expect(await rpc.prompt("/handoff")).toBe("handled");
    await waitForRequests(env, 3);
    await sleep(150);

    expect(env.server.requests).toHaveLength(3);
    const summaryRequest = env.server.requests[1];
    expect(summaryRequest.tool_choice).toEqual({
      type: "function",
      function: { name: "handoff_summary" },
    });
    const summaryMessages = summaryRequest.messages;
    const lastMessage = summaryMessages[summaryMessages.length - 1];
    expect(lastMessage.role).toBe("user");
    expect(userMessageText(lastMessage.content)).toContain("Review the entire conversation");
    expect(summaryMessages.some((message: any) => message.role === "assistant")).toBe(true);

    const newSessionUsers = env.server.requests[2].messages
      .filter((message: any) => message.role === "user")
      .map((message: any) => userMessageText(message.content));
    expect(newSessionUsers).toEqual([summaryText]);
    const { newFile } = findNewSession(env.agentDir);
    expect(newFile).toBeTruthy();
    recordSessionArtifacts(env.env, newFile!.path, "t10-manual-streaming");
  });

  it("user-input threshold trigger carries summary_result and cached messages into the new session", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    const summaryText = "USER INPUT SUMMARY";
    env.server.enqueue(
      {
        text: "reply with high usage",
        usage: { prompt_tokens: 900, completion_tokens: 50, total_tokens: 950 },
      },
      {
        toolCalls: [{ name: "handoff_summary", arguments: { summary: summaryText } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      },
      { text: "user input new session reply" },
    );

    rpc = new PiRpcProcess(env, { extensions: [SOURCE_EXTENSION] });
    expect(await rpc.prompt("First message")).toBe("started");
    await rpc.waitForEvent((event) => event.type === "agent_settled", "first run settled");
    expect(await rpc.prompt("queued user message")).toBe("handled");
    await waitForRequests(env, 3);
    await sleep(150);

    expect(env.server.requests).toHaveLength(3);
    expect(env.server.requests[1].tool_choice).toEqual({
      type: "function",
      function: { name: "handoff_summary" },
    });
    const newSessionRequestMessages = env.server.requests[2].messages;
    const newSessionUsers = newSessionRequestMessages
      .filter((message: any) => message.role === "user")
      .map((message: any) => userMessageText(message.content));
    expect(newSessionUsers).toEqual([summaryText, "queued user message"]);

    const { newFile, oldFile } = findNewSession(env.agentDir);
    expect(newFile).toBeTruthy();
    expect(oldFile).toBeTruthy();
    const newMessageEntries = newFile!.entries.filter((entry) => entry.type === "message");
    expect(newMessageEntries.find((entry) => entry.message.role !== "assistant")?.message.role).toBe(
      "system",
    );
    const newUsers = newMessageEntries
      .filter((entry) => entry.message.role === "user")
      .map((entry) => userMessageText(entry.message.content));
    expect(newUsers).toEqual([summaryText]);
    const cachedEntries = newFile!.entries.filter(
      (entry) => entry.type === "custom_message" && entry.customType === "pi-handoff-cached-user",
    );
    expect(cachedEntries.map((entry) => userMessageText(entry.content))).toEqual(["queued user message"]);
    expect(JSON.stringify(newFile!.entries)).toContain("user input new session reply");
    const oldCustomEntries = oldFile!.entries.filter((entry) => entry.type === "custom");
    expect(oldCustomEntries.some((entry) => entry.customType === "pi-handoff-rollback")).toBe(false);
    recordSessionArtifacts(env.env, newFile!.path, "t10-user-input-success");
  });

  it("TUI settings stays usable after resizing to a narrow terminal and closes with Esc", async () => {
    expect(hasTmux()).toBe(true);
    env = await createE2EEnvironment();
    tmuxSocket = `pi-handoff-t10-${process.pid}-${Date.now()}`;
    const name = "narrow-settings";
    startTmuxSession({
      socket: tmuxSocket,
      name,
      cwd: env.cwd,
      env: { ...env.env, TERM: "xterm-256color" },
      width: 100,
      height: 30,
      command: [
        "pi",
        "--provider",
        "mock",
        "--model",
        "mock-model",
        "--agent-dir",
        env.agentDir,
        "--no-extensions",
        "--extension",
        SOURCE_EXTENSION,
        "--no-context-files",
        "--no-skills",
        "--no-prompt-templates",
        "--no-themes",
        "--no-mcp",
        "--offline",
        "--thinking",
        "off",
        "--tui-mode",
        "regular",
      ],
    });

    await waitForPane(
      tmuxSocket,
      name,
      (pane) => pane.includes("mock-model") || pane.includes("π"),
      "Pi TUI startup",
    );
    tmuxSendText(tmuxSocket, name, "/handoff-settings");
    tmuxSendKeys(tmuxSocket, name, "Enter");
    await waitForPane(tmuxSocket, name, (text) => text.includes("Auto-Handoff"), "settings screen");
    tmuxResizeWindow(tmuxSocket, name, 46, 20);
    await sleep(250);
    const pane = tmuxCapturePane(tmuxSocket, name);
    expect(pane).toContain("Auto-Handoff");
    expect(pane).toContain("90%");
    expect(pane).toContain("threshold");

    tmuxSendKeys(tmuxSocket, name, "Down");
    tmuxSendKeys(tmuxSocket, name, "Right");
    await waitForPane(tmuxSocket, name, (text) => text.includes("91%"), "narrow threshold 91%");
    expect(JSON.parse(readFileSync(join(env.agentDir, "pi-handoff", "handoff.json"), "utf8"))).toEqual({
      auto: true,
      threshold: 0.91,
    });
    tmuxSendKeys(tmuxSocket, name, "Escape");
    await waitForPane(tmuxSocket, name, (text) => !text.includes("Auto-Handoff"), "settings screen to close");
  });
});
