import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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
  tmuxKillServer,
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

function findSessionFilesParsed(agentDir: string) {
  return findSessionFiles(agentDir).map((path) => ({ path, entries: readSessionEntries(path) }));
}

function findNewSession(agentDir: string) {
  const parsed = findSessionFilesParsed(agentDir);
  return {
    parsed,
    newFile: parsed.find(
      (file) => file.entries[0]?.type === "session" && typeof file.entries[0].parentSession === "string",
    ),
    oldFile: parsed.find((file) => file.entries[0]?.type === "session" && !file.entries[0].parentSession),
  };
}

async function waitForRollbackMarker(environment: E2EEnvironment): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < 15_000) {
    for (const file of findSessionFiles(environment.agentDir)) {
      try {
        const entries = readSessionEntries(file);
        if (entries.some((entry) => entry.type === "custom" && entry.customType === "pi-handoff-rollback")) {
          return;
        }
      } catch {
        // The session file may still be mid-write.
      }
    }
    await sleep(25);
  }
  throw new Error("Timed out waiting for pi-handoff-rollback marker");
}

function enqueueManualSuccess(environment: E2EEnvironment, summaryText: string): void {
  environment.server.enqueue(
    {
      text: "initial reply",
      usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
    },
    {
      toolCalls: [{ name: "handoff_summary", arguments: { summary: summaryText } }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    },
    { text: "new session reply" },
  );
}

async function runManualSuccessHandoff(
  environment: E2EEnvironment,
  args: string,
  summaryText: string,
): Promise<void> {
  enqueueManualSuccess(environment, summaryText);
  rpc = new PiRpcProcess(environment, { extensions: [SOURCE_EXTENSION] });
  expect(await rpc.prompt("Start manual task")).toBe("started");
  await rpc.waitForEvent((event) => event.type === "agent_settled", "initial run settled");
  expect(await rpc.prompt(`/handoff ${args}`)).toBe("handled");
  await waitForRequests(environment, 3);
  await sleep(150);
  expect(environment.server.requests).toHaveLength(3);
}

function newSessionRequestUsers(environment: E2EEnvironment): string[] {
  return environment.server.requests[2].messages
    .filter((message: any) => message.role === "user")
    .map((message: any) => userMessageText(message.content));
}

describe("T11 real Pi RPC file output e2e", () => {
  it("TC-FILE-E2E-01: writes a nested relative path and continues in a new session", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    const summaryText = "  NESTED SUMMARY\nline two\n";
    await runManualSuccessHandoff(env, "notes/nested/handoff.md", summaryText);

    const target = join(env.cwd, "notes", "nested", "handoff.md");
    expect(readFileSync(target, "utf8")).toBe(summaryText);
    expect(newSessionRequestUsers(env)).toEqual([summaryText]);
    const { newFile } = findNewSession(env.agentDir);
    expect(newFile).toBeTruthy();
    recordSessionArtifacts(env.env, newFile!.path, "t11-e2e-01");
  });

  it("TC-FILE-E2E-02: overwrites an existing target file", async () => {
    env = await createE2EEnvironment({
      contextWindow: 1000,
      setupCwd: (cwd) => {
        mkdirSync(join(cwd, "notes"), { recursive: true });
        writeFileSync(join(cwd, "notes", "handoff.md"), "old content much longer than new", "utf8");
      },
    });
    const summaryText = "new summary";
    await runManualSuccessHandoff(env, "notes/handoff.md", summaryText);

    const target = join(env.cwd, "notes", "handoff.md");
    expect(readFileSync(target, "utf8")).toBe(summaryText);
    expect(readdirSync(join(env.cwd, "notes")).filter((name) => name.startsWith(".handoff-"))).toEqual([]);
  });

  it("TC-FILE-E2E-03: writes an absolute path outside cwd", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    const target = join(env.root, "outside", "absolute.md");
    const summaryText = "ABS SUMMARY\n";
    await runManualSuccessHandoff(env, target, summaryText);

    expect(readFileSync(target, "utf8")).toBe(summaryText);
    expect(newSessionRequestUsers(env)).toEqual([summaryText]);
  });

  it("TC-FILE-E2E-04: treats a path containing spaces as one path", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    const summaryText = "SPACE PATH SUMMARY";
    await runManualSuccessHandoff(env, "notes dir/my hand.md", summaryText);

    const target = join(env.cwd, "notes dir", "my hand.md");
    expect(readFileSync(target, "utf8")).toBe(summaryText);
  });

  it("TC-FILE-E2E-05: expands ~ against the process HOME and creates missing directories", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    const homeDir = join(env.root, "custom-home");
    env.env.HOME = homeDir;
    const summaryText = "HOME SUMMARY";
    await runManualSuccessHandoff(env, "~/handoffs/out.md", summaryText);

    expect(readFileSync(join(homeDir, "handoffs", "out.md"), "utf8")).toBe(summaryText);
  });

  it("TC-FILE-E2E-06: no-argument /handoff does not write any output file", async () => {
    env = await createE2EEnvironment({
      contextWindow: 1000,
      setupCwd: (cwd) => writeFileSync(join(cwd, "keep.txt"), "keep", "utf8"),
    });
    enqueueManualSuccess(env, "NO ARG SUMMARY");
    rpc = new PiRpcProcess(env, { extensions: [SOURCE_EXTENSION] });
    expect(await rpc.prompt("Start manual task")).toBe("started");
    await rpc.waitForEvent((event) => event.type === "agent_settled", "initial run settled");
    expect(await rpc.prompt("/handoff")).toBe("handled");
    await waitForRequests(env, 3);
    await sleep(150);

    expect(readdirSync(env.cwd).sort()).toEqual(["keep.txt"]);
    expect(readFileSync(join(env.cwd, "keep.txt"), "utf8")).toBe("keep");
    expect(newSessionRequestUsers(env)).toEqual(["NO ARG SUMMARY"]);
  });

  it("TC-FILE-E2E-07: threshold automatic trigger does not write any output file", async () => {
    env = await createE2EEnvironment({
      contextWindow: 1000,
      setupCwd: (cwd) => writeFileSync(join(cwd, "keep.txt"), "keep", "utf8"),
    });
    env.server.enqueue(
      {
        text: "high usage reply",
        usage: { prompt_tokens: 900, completion_tokens: 50, total_tokens: 950 },
      },
      { toolCalls: [{ name: "handoff_summary", arguments: { summary: "AUTO SUMMARY" } }] },
      { text: "auto new session reply" },
    );
    rpc = new PiRpcProcess(env, { extensions: [SOURCE_EXTENSION] });
    expect(await rpc.prompt("First message")).toBe("started");
    await rpc.waitForEvent((event) => event.type === "agent_settled", "first run settled");
    expect(await rpc.prompt("queued user message")).toBe("handled");
    await waitForRequests(env, 3);
    await sleep(150);

    expect(readdirSync(env.cwd).sort()).toEqual(["keep.txt"]);
    expect(readFileSync(join(env.cwd, "keep.txt"), "utf8")).toBe("keep");
    expect(newSessionRequestUsers(env)).toEqual(["AUTO SUMMARY", "queued user message"]);
  });

  it("TC-FILE-E2E-08: streaming /handoff <file> writes the target after the stream finishes", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    const summaryText = "STREAMING FILE SUMMARY";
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
    expect(await rpc.prompt("/handoff out.md")).toBe("handled");
    await waitForRequests(env, 3);
    await sleep(150);

    expect(readFileSync(join(env.cwd, "out.md"), "utf8")).toBe(summaryText);
    expect(newSessionRequestUsers(env)).toEqual([summaryText]);
    const { newFile } = findNewSession(env.agentDir);
    expect(newFile).toBeTruthy();
  });

  it("TC-FILE-E2E-09: directory target write failure rolls back without creating a new session", async () => {
    env = await createE2EEnvironment({
      contextWindow: 1000,
      setupCwd: (cwd) => {
        mkdirSync(join(cwd, "existing-dir"), { recursive: true });
        writeFileSync(join(cwd, "existing-dir", "keep.txt"), "keep", "utf8");
      },
    });
    env.server.enqueue(
      {
        text: "initial reply",
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      },
      { toolCalls: [{ name: "handoff_summary", arguments: { summary: "UNWRITABLE SUMMARY" } }] },
    );
    rpc = new PiRpcProcess(env, { extensions: [SOURCE_EXTENSION] });
    expect(await rpc.prompt("Start manual task")).toBe("started");
    await rpc.waitForEvent((event) => event.type === "agent_settled", "initial run settled");
    expect(await rpc.prompt("/handoff existing-dir")).toBe("handled");
    await waitForRequests(env, 2);
    await waitForRollbackMarker(env);

    expect(env.server.requests).toHaveLength(2);
    const { newFile, oldFile } = findNewSession(env.agentDir);
    expect(newFile).toBeUndefined();
    expect(oldFile).toBeTruthy();
    const rollbackEntries = oldFile!.entries.filter(
      (entry) => entry.type === "custom" && entry.customType === "pi-handoff-rollback",
    );
    expect(rollbackEntries).toHaveLength(1);
    expect(readdirSync(join(env.cwd, "existing-dir"))).toEqual(["keep.txt"]);
    expect(readFileSync(join(env.cwd, "existing-dir", "keep.txt"), "utf8")).toBe("keep");
  });

  it("TC-FILE-E2E-10: missing handoff_summary does not create the target or a new session", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    env.server.enqueue(
      {
        text: "initial reply",
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      },
      { text: "summary response without tool call" },
    );
    rpc = new PiRpcProcess(env, { extensions: [SOURCE_EXTENSION] });
    expect(await rpc.prompt("Start manual task")).toBe("started");
    await rpc.waitForEvent((event) => event.type === "agent_settled", "initial run settled");
    expect(await rpc.prompt("/handoff absent.md")).toBe("handled");
    await waitForRequests(env, 2);
    await waitForRollbackMarker(env);

    expect(env.server.requests).toHaveLength(2);
    expect(existsSync(join(env.cwd, "absent.md"))).toBe(false);
    const { newFile, oldFile } = findNewSession(env.agentDir);
    expect(newFile).toBeUndefined();
    expect(oldFile).toBeTruthy();
  });

  it("TC-FILE-E2E-11: summary failure keeps an existing target file unchanged", async () => {
    env = await createE2EEnvironment({
      contextWindow: 1000,
      setupCwd: (cwd) => writeFileSync(join(cwd, "existing.md"), "original content", "utf8"),
    });
    env.server.enqueue(
      {
        text: "initial reply",
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      },
      { text: "summary response without tool call" },
    );
    rpc = new PiRpcProcess(env, { extensions: [SOURCE_EXTENSION] });
    expect(await rpc.prompt("Start manual task")).toBe("started");
    await rpc.waitForEvent((event) => event.type === "agent_settled", "initial run settled");
    expect(await rpc.prompt("/handoff existing.md")).toBe("handled");
    await waitForRequests(env, 2);
    await waitForRollbackMarker(env);

    expect(env.server.requests).toHaveLength(2);
    expect(readFileSync(join(env.cwd, "existing.md"), "utf8")).toBe("original content");
    const { newFile } = findNewSession(env.agentDir);
    expect(newFile).toBeUndefined();
  });

  it("TC-FILE-E2E-12: TUI shows write failure notification with path and reason", async () => {
    expect(hasTmux()).toBe(true);
    env = await createE2EEnvironment({
      contextWindow: 1000,
      setupCwd: (cwd) => {
        mkdirSync(join(cwd, "target-dir"), { recursive: true });
        writeFileSync(join(cwd, "target-dir", "keep.txt"), "keep", "utf8");
      },
    });
    const targetDir = join(env.cwd, "target-dir");
    env.server.enqueue(
      {
        text: "initial tui reply",
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      },
      { toolCalls: [{ name: "handoff_summary", arguments: { summary: "TUI FAILURE SUMMARY" } }] },
    );

    tmuxSocket = `pi-handoff-t11-${process.pid}-${Date.now()}`;
    const name = "file-failure";
    startTmuxSession({
      socket: tmuxSocket,
      name,
      cwd: env.cwd,
      env: { ...env.env, TERM: "xterm-256color" },
      width: 200,
      height: 50,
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
    tmuxSendText(tmuxSocket, name, "Start TUI task");
    tmuxSendKeys(tmuxSocket, name, "Enter");
    await waitForRequests(env, 1);
    await waitForPane(tmuxSocket, name, (pane) => pane.includes("initial tui reply"), "initial TUI reply");
    await sleep(200);

    tmuxSendText(tmuxSocket, name, "/handoff target-dir");
    tmuxSendKeys(tmuxSocket, name, "Enter");
    await waitForRequests(env, 2);
    const pane = await waitForPane(
      tmuxSocket,
      name,
      (text) =>
        text.includes("Failed to write handoff summary to") &&
        text.includes(targetDir) &&
        text.includes("target is a directory"),
      "TUI write failure notification",
    );
    expect(pane).toContain(`Failed to write handoff summary to "${targetDir}": target is a directory`);
    expect(env.server.requests).toHaveLength(2);
    expect(readdirSync(targetDir)).toEqual(["keep.txt"]);
    expect(readFileSync(join(targetDir, "keep.txt"), "utf8")).toBe("keep");
    const { newFile, oldFile } = findNewSession(env.agentDir);
    expect(newFile).toBeUndefined();
    expect(oldFile).toBeTruthy();
    expect(
      oldFile!.entries.some((entry) => entry.type === "custom" && entry.customType === "pi-handoff-rollback"),
    ).toBe(true);
  });
});
