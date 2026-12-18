import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createE2EEnvironment,
  findSessionFiles,
  readSessionEntries,
  recordSessionArtifacts,
  runPi,
  type E2EEnvironment,
} from "./helpers.ts";
import { PiRpcProcess } from "./rpc.ts";

const HARNESS_EXTENSION = resolve(import.meta.dirname, "extensions/t07-controller-harness.ts");

let env: E2EEnvironment | undefined;
let rpc: PiRpcProcess | undefined;

afterEach(async () => {
  if (rpc) {
    await rpc.stop();
    rpc = undefined;
  }
  env?.cleanup();
  env = undefined;
});

function userMessageText(content: any): string {
  if (typeof content === "string") return content;
  return content
    .filter((block: any) => block.type === "text")
    .map((block: any) => block.text)
    .join("\n");
}

describe("T07 controller e2e: real Pi auto handoff flows", () => {
  it("tool-call trigger summarizes, forces handoff_summary, and opens a new session", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    const summaryText = "# Handoff E2E\n\nContinue from here.";
    env.server.enqueue(
      {
        toolCalls: [{ name: "bash", arguments: { command: "echo hi" } }],
        usage: { prompt_tokens: 900, completion_tokens: 50, total_tokens: 950 },
      },
      {
        toolCalls: [{ name: "handoff_summary", arguments: { summary: summaryText } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      },
      {
        text: "new session reply",
        usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
      },
    );

    const result = await runPi(env, "json", {
      prompt: "Start the task",
      extensions: [HARNESS_EXTENSION],
    });
    expect(result.code, result.stderr).toBe(0);
    expect(env.server.requests.length).toBe(3);

    const summaryRequest = env.server.requests[1];
    expect(summaryRequest.tool_choice).toEqual({
      type: "function",
      function: { name: "handoff_summary" },
    });
    expect(JSON.stringify(summaryRequest.messages)).toContain("echo hi");
    const summaryMessages = summaryRequest.messages;
    const lastSummaryMessage = summaryMessages[summaryMessages.length - 1];
    expect(lastSummaryMessage.role).toBe("user");
    expect(userMessageText(lastSummaryMessage.content)).toContain("Review the entire conversation");
    expect(
      summaryMessages.some(
        (message: any) => message.role === "tool" && JSON.stringify(message.content).includes("hi"),
      ),
    ).toBe(true);

    const newSessionRequest = env.server.requests[2];
    const userMessages = newSessionRequest.messages.filter((message: any) => message.role === "user");
    expect(userMessages.map((message: any) => userMessageText(message.content))).toEqual([summaryText]);

    const sessionFiles = findSessionFiles(env.agentDir);
    const parsed = sessionFiles.map((path) => ({ path, entries: readSessionEntries(path) }));
    const newFile = parsed.find(
      (file) => file.entries[0]?.type === "session" && typeof file.entries[0].parentSession === "string",
    );
    const oldFile = parsed.find(
      (file) => file.entries[0]?.type === "session" && !file.entries[0].parentSession,
    );
    expect(newFile).toBeTruthy();
    expect(oldFile).toBeTruthy();
    expect(newFile!.entries[0].parentSession).toBe(oldFile!.path);

    const oldMessages = oldFile!.entries
      .filter((entry) => entry.type === "message")
      .map((entry) => entry.message);
    expect(
      oldMessages.some((message) => message.role === "user" && userMessageText(message.content) === ""),
    ).toBe(false);
    expect(
      oldMessages.some(
        (message) =>
          message.role === "assistant" &&
          message.content.some((block: any) => block.type === "toolCall" && block.name === "handoff_summary"),
      ),
    ).toBe(true);

    const newUserMessages = newFile!.entries
      .filter((entry) => entry.type === "message" && entry.message.role === "user")
      .map((entry) => userMessageText(entry.message.content));
    expect(newUserMessages).toEqual([summaryText]);
    expect(env.server.requests[2].messages[0].role).toBe("system");
    expect(result.events.some((event) => event.type === "agent_settled")).toBe(true);
    recordSessionArtifacts(env.env, newFile!.path, "t07-tool-trigger");
  });

  it("user-input trigger failure rolls back the session tree and restores the cached input in RPC mode", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    env.server.enqueue(
      {
        text: "First reply",
        usage: { prompt_tokens: 900, completion_tokens: 50, total_tokens: 950 },
      },
      { text: "summary request failed to call the tool" },
    );

    rpc = new PiRpcProcess(env, { extensions: [HARNESS_EXTENSION] });
    const firstDisposition = await rpc.prompt("First message");
    expect(firstDisposition).toBe("started");
    await rpc.waitForEvent((event) => event.type === "agent_settled", "first run settled", 0);
    const afterFirstState = await rpc.getState();
    expect(afterFirstState.isStreaming).toBe(false);

    const eventStart = rpc.events.length;
    const secondDisposition = await rpc.prompt("queued user message");
    expect(secondDisposition).toBe("handled");

    const editorEvent = await rpc.waitForEvent(
      (event) =>
        event.type === "extension_ui_request" &&
        event.method === "set_editor_text" &&
        event.text === "queued user message",
      "rollback editor text",
      eventStart,
    );
    expect(editorEvent.text).toBe("queued user message");

    const entriesResult = await rpc.getEntries();
    const rollbackEntry = entriesResult.entries.find(
      (entry) => entry.type === "custom" && entry.customType === "pi-handoff-rollback",
    );
    expect(rollbackEntry).toBeTruthy();
    expect(entriesResult.leafId).toBe(rollbackEntry.id);
    const failedPrompt = entriesResult.entries.find(
      (entry) =>
        entry.type === "message" &&
        entry.message.role === "user" &&
        userMessageText(entry.message.content).includes("Review the entire conversation"),
    );
    expect(failedPrompt).toBeTruthy();
    expect(rollbackEntry.parentId).not.toBe(failedPrompt.id);

    const activeMessages = await rpc.getMessages();
    const activeUserMessages = activeMessages
      .filter((message) => message.role === "user")
      .map((message) => userMessageText(message.content));
    expect(activeUserMessages).toEqual(["First message"]);
    expect(env.server.requests).toHaveLength(2);
    expect(env.server.requests[1].tool_choice).toEqual({
      type: "function",
      function: { name: "handoff_summary" },
    });
    expect(await rpc.getState()).toMatchObject({ isStreaming: false });

    const sessionFile = findSessionFiles(env.agentDir).find((path) => {
      const entries = readSessionEntries(path);
      return entries.some((entry) => entry.type === "custom" && entry.customType === "pi-handoff-rollback");
    });
    expect(sessionFile).toBeTruthy();
    expect(readFileSync(sessionFile!, "utf8")).toContain("pi-handoff-rollback");
    recordSessionArtifacts(env.env, sessionFile, "t07-failure-rollback");
  });
});
