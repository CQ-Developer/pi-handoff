import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CACHED_USER_MESSAGE_TYPE } from "../../src/session-transfer.ts";
import {
  SOURCE_EXTENSION,
  createE2EEnvironment,
  findSessionFiles,
  readSessionEntries,
  recordSessionArtifacts,
  type E2EEnvironment,
} from "./helpers.ts";
import { PiRpcProcess } from "./rpc.ts";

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

async function sleep(ms: number): Promise<void> {
  await new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function waitForRequests(
  environment: E2EEnvironment,
  count: number,
  timeoutMs = 15_000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (environment.server.requests.length >= count) return;
    await sleep(25);
  }
  throw new Error(`Timed out waiting for ${count} mock requests; got ${environment.server.requests.length}`);
}

function contentText(content: any): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block: any) => block.type === "text")
    .map((block: any) => block.text)
    .join("\n");
}

function findNewSession(agentDir: string) {
  return findSessionFiles(agentDir)
    .map((path) => ({ path, entries: readSessionEntries(path) }))
    .find((file) => file.entries[0]?.type === "session" && typeof file.entries[0].parentSession === "string");
}

describe("bugfix T01 real-environment system ordering", () => {
  it("persists system before summary_result and multiple cached inputs including images in one initial request", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    const summaryText = "MULTI INPUT SUMMARY";
    const image = {
      type: "image" as const,
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      mimeType: "image/png",
    };
    env.server.enqueue(
      {
        text: "first reply with high usage",
        usage: { prompt_tokens: 900, completion_tokens: 50, total_tokens: 950 },
      },
      {
        toolCalls: [{ name: "handoff_summary", arguments: { summary: summaryText } }],
        delayMs: 500,
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      },
      { text: "new session reply" },
    );

    rpc = new PiRpcProcess(env, { extensions: [SOURCE_EXTENSION] });
    expect(await rpc.prompt("First message")).toBe("started");
    await rpc.waitForEvent((event) => event.type === "agent_settled", "first run settled", 0);

    expect(await rpc.prompt("first cached")).toBe("handled");
    await waitForRequests(env, 2);
    const secondResponse = await rpc.send({
      type: "prompt",
      message: "second cached",
      images: [image],
    });
    expect(secondResponse.data?.disposition).toBe("handled");

    await waitForRequests(env, 3);
    await sleep(200);
    expect(env.server.requests).toHaveLength(3);

    const newRequest = env.server.requests[2];
    expect(newRequest.messages[0].role).toBe("system");
    const requestUsers = newRequest.messages.filter((message: any) => message.role === "user");
    expect(requestUsers.map((message: any) => contentText(message.content))).toEqual([
      summaryText,
      "first cached",
      "second cached",
    ]);
    expect(JSON.stringify(requestUsers[2].content)).toContain("image_url");

    const newFile = findNewSession(env.agentDir);
    expect(newFile).toBeTruthy();
    const transcriptEntries = newFile!.entries.filter(
      (entry) => entry.type === "message" || entry.type === "custom_message",
    );
    const roleOrder = transcriptEntries.map((entry) =>
      entry.type === "custom_message" ? `custom:${entry.customType}` : entry.message.role,
    );
    expect(roleOrder[0]).toBe("system");
    expect(roleOrder.indexOf("system")).toBeLessThan(roleOrder.indexOf("user"));
    expect(roleOrder.indexOf("user")).toBeLessThan(roleOrder.indexOf(`custom:${CACHED_USER_MESSAGE_TYPE}`));

    const messageEntries = newFile!.entries.filter((entry) => entry.type === "message");
    expect(messageEntries.find((entry) => entry.message.role !== "assistant")?.message.role).toBe("system");
    expect(
      messageEntries
        .filter((entry) => entry.message.role === "user")
        .map((entry) => contentText(entry.message.content)),
    ).toEqual([summaryText]);

    const cachedEntries = newFile!.entries.filter(
      (entry) => entry.type === "custom_message" && entry.customType === CACHED_USER_MESSAGE_TYPE,
    );
    expect(cachedEntries).toHaveLength(2);
    expect(cachedEntries[0].content).toBe("first cached");
    expect(cachedEntries[1].content[0]).toEqual({ type: "text", text: "second cached" });
    expect(cachedEntries[1].content[1]).toMatchObject({ type: "image", mimeType: "image/png" });

    const duplicatedSummary = newFile!.entries.filter(
      (entry) =>
        entry.type === "message" &&
        entry.message.role === "user" &&
        contentText(entry.message.content) === summaryText,
    );
    expect(duplicatedSummary).toHaveLength(1);
    recordSessionArtifacts(env.env, join(newFile!.path), "f01-system-order");
  });

  it("keeps N=0 handoff order system -> summary_result without cached entries", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    const summaryText = "ZERO CACHE SUMMARY";
    env.server.enqueue(
      {
        text: "initial reply",
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      },
      { toolCalls: [{ name: "handoff_summary", arguments: { summary: summaryText } }] },
      { text: "manual new session reply" },
    );

    rpc = new PiRpcProcess(env, { extensions: [SOURCE_EXTENSION] });
    expect(await rpc.prompt("First message")).toBe("started");
    await rpc.waitForEvent((event) => event.type === "agent_settled", "first run settled", 0);
    expect(await rpc.prompt("/handoff")).toBe("handled");
    await waitForRequests(env, 3);
    await sleep(150);

    expect(env.server.requests).toHaveLength(3);
    const request = env.server.requests[2];
    expect(request.messages[0].role).toBe("system");
    expect(
      request.messages
        .filter((message: any) => message.role === "user")
        .map((m: any) => contentText(m.content)),
    ).toEqual([summaryText]);

    const newFile = findNewSession(env.agentDir);
    expect(newFile).toBeTruthy();
    const transcriptEntries = newFile!.entries.filter(
      (entry) => entry.type === "message" || entry.type === "custom_message",
    );
    expect(transcriptEntries[0]?.type).toBe("message");
    expect(transcriptEntries[0].message.role).toBe("system");
    expect(transcriptEntries[1]?.type).toBe("message");
    expect(transcriptEntries[1].message.role).toBe("user");
    expect(contentText(transcriptEntries[1].message.content)).toBe(summaryText);
    expect(
      newFile!.entries.filter(
        (entry) => entry.type === "custom_message" && entry.customType === CACHED_USER_MESSAGE_TYPE,
      ),
    ).toEqual([]);
    recordSessionArtifacts(env.env, join(newFile!.path), "f01-zero-cache-order");
  });
});
