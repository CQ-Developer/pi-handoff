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

function parsedSessions(agentDir: string) {
  return findSessionFiles(agentDir)
    .map((path) => ({ path, entries: readSessionEntries(path) }))
    .sort((left, right) => {
      const leftTime = String(left.entries[0]?.timestamp ?? "");
      const rightTime = String(right.entries[0]?.timestamp ?? "");
      return leftTime.localeCompare(rightTime);
    });
}

function sessionInfoNames(entries: any[]): string[] {
  return entries.filter((entry) => entry.type === "session_info").map((entry) => entry.name);
}

describe("bugfix T02 real-environment session name inheritance", () => {
  it("inherits a named parent, keeps the chain, and uses the latest child rename for the next handoff", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    env.server.enqueue(
      { text: "initial reply", usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } },
      { toolCalls: [{ name: "handoff_summary", arguments: { summary: "FIRST SUMMARY" } }] },
      { text: "first new session reply" },
      { toolCalls: [{ name: "handoff_summary", arguments: { summary: "SECOND SUMMARY" } }] },
      { text: "second new session reply" },
    );

    rpc = new PiRpcProcess(env, { extensions: [SOURCE_EXTENSION] });
    expect(await rpc.prompt("Start named task")).toBe("started");
    await rpc.waitForEvent((event) => event.type === "agent_settled", "initial run settled", 0);
    await rpc.send({ type: "set_session_name", name: "  Parent\nNamed  " });

    expect(await rpc.prompt("/handoff")).toBe("handled");
    await waitForRequests(env, 3);
    await sleep(200);

    let sessions = parsedSessions(env.agentDir);
    expect(sessions).toHaveLength(2);
    const [root, child] = sessions;
    expect(child.entries[0].parentSession).toBe(root.path);
    expect(sessionInfoNames(root.entries)).toContain("Parent Named");
    expect(sessionInfoNames(child.entries)).toContain("Parent Named");
    expect(
      sessionInfoNames(child.entries).every((name) => !name.includes("\n") && name === name.trim()),
    ).toBe(true);

    await rpc.send({ type: "set_session_name", name: "Child Renamed" });
    expect(await rpc.prompt("/handoff")).toBe("handled");
    await waitForRequests(env, 5);
    await sleep(200);

    sessions = parsedSessions(env.agentDir);
    expect(sessions).toHaveLength(3);
    const [first, second, third] = sessions;
    expect(second.entries[0].parentSession).toBe(first.path);
    expect(third.entries[0].parentSession).toBe(second.path);
    expect(sessionInfoNames(second.entries)).toContain("Child Renamed");
    expect(sessionInfoNames(third.entries)).toContain("Child Renamed");
    recordSessionArtifacts(env.env, third.path, "f02-session-name-chain");

    expect(hasTmux()).toBe(true);
    tmuxSocket = `pi-handoff-f02-${process.pid}-${Date.now()}`;
    const name = "session-name-tree";
    startTmuxSession({
      socket: tmuxSocket,
      name,
      cwd: env.cwd,
      env: { ...env.env, TERM: "xterm-256color" },
      width: 160,
      height: 40,
      command: [
        "pi",
        "--provider",
        "mock",
        "--model",
        "mock-model",
        "--agent-dir",
        env.agentDir,
        "--no-extensions",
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
    tmuxSendText(tmuxSocket, name, "/resume");
    tmuxSendKeys(tmuxSocket, name, "Enter");
    const pane = await waitForPane(
      tmuxSocket,
      name,
      (text) =>
        text.includes("Resume Session") && text.includes("Parent Named") && text.includes("Child Renamed"),
      "Resume Session threaded names",
    );
    expect(pane).toContain("Threaded");
    expect(pane).toContain("└─");
  });

  it("does not write session_info when the parent session is unnamed", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    env.server.enqueue(
      { text: "initial reply", usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } },
      { toolCalls: [{ name: "handoff_summary", arguments: { summary: "UNNAMED SUMMARY" } }] },
      { text: "unnamed new session reply" },
    );

    rpc = new PiRpcProcess(env, { extensions: [SOURCE_EXTENSION] });
    expect(await rpc.prompt("Start unnamed task")).toBe("started");
    await rpc.waitForEvent((event) => event.type === "agent_settled", "initial run settled", 0);
    expect(await rpc.prompt("/handoff")).toBe("handled");
    await waitForRequests(env, 3);
    await sleep(200);

    const sessions = parsedSessions(env.agentDir);
    expect(sessions).toHaveLength(2);
    const [root, child] = sessions;
    expect(child.entries[0].parentSession).toBe(root.path);
    expect(sessionInfoNames(root.entries)).toEqual([]);
    expect(sessionInfoNames(child.entries)).toEqual([]);
    recordSessionArtifacts(env.env, child.path, "f02-session-name-unnamed");
  });
});
