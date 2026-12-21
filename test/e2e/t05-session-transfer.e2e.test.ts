import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CACHED_USER_MESSAGE_TYPE } from "../../src/session-transfer.ts";
import {
  createE2EEnvironment,
  findSessionFiles,
  readSessionEntries,
  recordSessionArtifacts,
  runPi,
  type E2EEnvironment,
} from "./helpers.ts";

const HARNESS_EXTENSION = resolve(import.meta.dirname, "extensions/t05-transfer-harness.ts");

const THINKING_LEVEL_MAP = {
  off: "none",
  minimal: null,
  low: "low",
  medium: null,
  high: "high",
  xhigh: null,
  max: "max",
};

let env: E2EEnvironment | undefined;

afterEach(() => {
  env?.cleanup();
  env = undefined;
});

function readLog(path: string): any[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

function createTransferEnv() {
  return createE2EEnvironment({
    reasoning: true,
    extraModelConfig: { thinkingLevelMap: THINKING_LEVEL_MAP },
    extraModels: [
      {
        id: "mock-model-2",
        name: "Mock Model 2",
        reasoning: true,
        input: ["text", "image"],
        contextWindow: 100_000,
        maxTokens: 4096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        thinkingLevelMap: THINKING_LEVEL_MAP,
      },
    ],
  });
}

function contentText(content: any): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block: any) => block.type === "text")
    .map((block: any) => block.text)
    .join("\n");
}

function transcriptInputTexts(entries: any[]): string[] {
  return entries.flatMap((entry) => {
    if (entry.type === "message" && entry.message.role === "user")
      return [contentText(entry.message.content)];
    if (entry.type === "custom_message" && entry.customType === CACHED_USER_MESSAGE_TYPE) {
      return [contentText(entry.content)];
    }
    return [];
  });
}

function requestToolNames(body: any): string[] {
  return (body.tools ?? []).map((tool: any) => tool.function?.name ?? tool.name).filter(Boolean);
}

describe("T05 session-transfer e2e: real Pi session replacement and rollback", () => {
  it("creates a new session with transferred state, ordered messages, and images", async () => {
    env = await createTransferEnv();
    const logPath = join(env.root, "transfer.log");
    env.env.HANDOFF_TRANSFER_LOG = logPath;
    env.server.enqueue({ text: "seed reply" }, { text: "new session reply" });

    const result = await runPi(env, "json", {
      prompts: ["Seed message", "/transfer-demo"],
      extensions: [HARNESS_EXTENSION],
    });
    expect(result.code, result.stderr).toBe(0);
    expect(env.server.requests).toHaveLength(2);

    const sessionFiles = findSessionFiles(env.agentDir);
    expect(sessionFiles.length).toBeGreaterThanOrEqual(2);
    const parsedFiles = sessionFiles.map((path) => ({ path, entries: readSessionEntries(path) }));
    const oldEntry = parsedFiles.find(
      (file) => file.entries[0]?.type === "session" && !file.entries[0].parentSession,
    );
    const newEntry = parsedFiles.find(
      (file) => file.entries[0]?.type === "session" && typeof file.entries[0].parentSession === "string",
    );
    expect(oldEntry, JSON.stringify(parsedFiles.map((file) => file.entries[0]))).toBeTruthy();
    expect(newEntry).toBeTruthy();
    expect(newEntry!.entries[0].parentSession).toBe(oldEntry!.path);

    const transferEntry = newEntry!.entries.find(
      (entry) => entry.type === "custom" && entry.customType === "pi-handoff-transfer",
    );
    expect(transferEntry?.data).toMatchObject({
      model: { provider: "mock", id: "mock-model-2" },
      thinkingLevel: "high",
      activeTools: expect.arrayContaining(["transfer_marker"]),
    });
    expect(transferEntry?.data.activeTools).not.toContain("bash");
    expect(transferEntry?.data.activeTools).not.toContain("handoff_summary");

    const systemIndex = newEntry!.entries.findIndex(
      (entry) => entry.type === "message" && entry.message.role === "system",
    );
    const firstInputIndex = newEntry!.entries.findIndex(
      (entry) =>
        (entry.type === "message" && entry.message.role === "user") ||
        (entry.type === "custom_message" && entry.customType === CACHED_USER_MESSAGE_TYPE),
    );
    expect(systemIndex).toBeGreaterThanOrEqual(0);
    expect(systemIndex).toBeLessThan(firstInputIndex);

    const messageUsers = newEntry!.entries
      .filter((entry) => entry.type === "message" && entry.message.role === "user")
      .map((entry) => contentText(entry.message.content));
    expect(messageUsers).toEqual(["SUMMARY RESULT"]);
    expect(transcriptInputTexts(newEntry!.entries)).toEqual([
      "SUMMARY RESULT",
      "first cached",
      "second cached",
    ]);

    const cachedEntries = newEntry!.entries.filter(
      (entry) => entry.type === "custom_message" && entry.customType === CACHED_USER_MESSAGE_TYPE,
    );
    expect(cachedEntries).toHaveLength(2);
    expect(cachedEntries[0].content).toBe("first cached");
    expect(Array.isArray(cachedEntries[1].content)).toBe(true);
    expect(cachedEntries[1].content[0].type).toBe("text");
    expect(cachedEntries[1].content[0].text).toContain("second cached");
    expect(cachedEntries[1].content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(Buffer.from(cachedEntries[1].content[1].data, "base64").length).toBeGreaterThan(0);

    const newRequest = env.server.requests[1];
    expect(newRequest.model).toBe("mock-model-2");
    expect(newRequest.reasoning_effort).toBe("high");
    const requestUsers = newRequest.messages.filter((message: any) => message.role === "user");
    expect(requestUsers.map((message: any) => contentText(message.content))).toEqual([
      "SUMMARY RESULT",
      "first cached",
      "second cached",
    ]);
    expect(JSON.stringify(requestUsers[2].content)).toContain("image_url");
    expect(requestToolNames(newRequest)).toEqual(
      expect.arrayContaining(["transfer_marker", "handoff_summary"]),
    );
    expect(requestToolNames(newRequest)).not.toContain("bash");

    const log = readLog(logPath);
    const starts = log.filter((record) => record.event === "session_start");
    expect(starts.some((record) => record.reason === "new" && record.model === "mock/mock-model-2")).toBe(
      true,
    );
    expect(starts.some((record) => record.reason === "new" && record.thinkingLevel === "high")).toBe(true);
    recordSessionArtifacts(env.env, newEntry!.path, "t05-session-transfer");
  });

  it("rolls back to the pre-summary branch and persists the rollback marker in the real session tree", async () => {
    env = await createTransferEnv();
    const logPath = join(env.root, "transfer.log");
    env.env.HANDOFF_TRANSFER_LOG = logPath;
    env.server.enqueue({ text: "seed reply" });

    const result = await runPi(env, "json", {
      prompts: ["Seed message", "/rollback-demo"],
      extensions: [HARNESS_EXTENSION],
    });
    expect(result.code, result.stderr).toBe(0);

    const log = readLog(logPath);
    const rollback = log.find((record) => record.event === "rollback_result");
    expect(rollback).toBeTruthy();
    expect(rollback.preSummaryLeafId).toBeTruthy();
    expect(rollback.leafIdAfter).not.toBe(rollback.preSummaryLeafId);
    expect(rollback.branchCustomTypes).toEqual(["pi-handoff-rollback"]);
    expect(rollback.capturedText).toBe("restore me\n\nsecond restored\n\nexisting draft");

    const sessionFile = findSessionFiles(env.agentDir).find((path) => {
      const entries = readSessionEntries(path);
      return entries.some((entry) => entry.type === "custom" && entry.customType === "pi-handoff-rollback");
    });
    expect(sessionFile).toBeTruthy();
    const entries = readSessionEntries(sessionFile!);
    const failedBranch = entries.find(
      (entry) => entry.type === "custom" && entry.customType === "rollback-demo-failed-branch",
    );
    const rollbackEntry = entries.find(
      (entry) => entry.type === "custom" && entry.customType === "pi-handoff-rollback",
    );
    expect(failedBranch?.parentId).toBe(rollbackEntry?.parentId);
    expect(rollbackEntry?.data).toEqual({ preSummaryLeafId: rollback.preSummaryLeafId });
    expect(rollbackEntry?.parentId).toBe(rollback.preSummaryLeafId);
    recordSessionArtifacts(env.env, sessionFile, "t05-rollback");
  });
});
