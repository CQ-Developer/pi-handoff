import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createE2EEnvironment,
  findLatestSessionFile,
  readSessionEntries,
  recordSessionArtifacts,
  runPi,
  type E2EEnvironment,
} from "./helpers.ts";
import {
  hasTmux,
  startTmuxSession,
  tmuxKillServer,
  tmuxSendKeys,
  tmuxSendText,
  waitForPane,
} from "./tmux.ts";

const HARNESS_EXTENSION = resolve(import.meta.dirname, "extensions/t03-summary-tool-harness.ts");

let env: E2EEnvironment | undefined;
let tmuxSocket: string | undefined;

afterEach(() => {
  if (tmuxSocket) {
    tmuxKillServer(tmuxSocket);
    tmuxSocket = undefined;
  }
  env?.cleanup();
  env = undefined;
});

describe("T03 summary tool e2e: real Pi registration and terminate behavior", () => {
  it("executes handoff_summary, captures summary verbatim, and stops without another model request", async () => {
    env = await createE2EEnvironment();
    const capturePath = join(env.root, "captured-summary.txt");
    env.env.HANDOFF_CAPTURE_FILE = capturePath;

    const summary = "# Handover\n\nContinue the task from here.";
    env.server.enqueue({
      toolCalls: [{ name: "handoff_summary", arguments: { summary } }],
    });

    const result = await runPi(env, "json", {
      prompt: "Summarize the session",
      extensions: [HARNESS_EXTENSION],
    });
    expect(result.code, result.stderr).toBe(0);
    expect(env.server.requests).toHaveLength(1);
    expect(readFileSync(capturePath, "utf8")).toBe(summary);

    const sessionFile = findLatestSessionFile(env.agentDir);
    expect(sessionFile).toBeTruthy();
    const entries = readSessionEntries(sessionFile!);
    const toolResult = entries.find(
      (entry) => entry.type === "message" && entry.message.role === "toolResult",
    );
    expect(toolResult?.message.toolName).toBe("handoff_summary");
    expect(toolResult?.message.content).toEqual([{ type: "text", text: "Handoff summary recorded." }]);
    recordSessionArtifacts(env.env, sessionFile, "t03-summary-tool");
  });

  it("renders handoff_summary in the real TUI with a write-style collapsed preview", async () => {
    expect(hasTmux()).toBe(true);
    env = await createE2EEnvironment();
    tmuxSocket = `pi-handoff-t03-${process.pid}-${Date.now()}`;
    const name = "summary-render";
    const summary = ["# Handover", ...Array.from({ length: 170 }, (_, index) => `line ${index + 2}`)].join(
      "\n",
    );
    env.server.enqueue({ toolCalls: [{ name: "handoff_summary", arguments: { summary } }] });
    startTmuxSession({
      socket: tmuxSocket,
      name,
      cwd: env.cwd,
      width: 160,
      height: 40,
      env: { ...env.env, TERM: "xterm-256color" },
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
        HARNESS_EXTENSION,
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
    tmuxSendText(tmuxSocket, name, "Summarize this session");
    tmuxSendKeys(tmuxSocket, name, "Enter");
    const pane = await waitForPane(
      tmuxSocket,
      name,
      (text) =>
        text.includes("handoff_summary") && text.includes("161 more lines") && text.includes("171 total"),
      "summary renderer collapsed preview",
    );
    expect(pane).toContain("# Handover");
    expect(pane).toContain("line 10");
    expect(pane).not.toContain("line 11");
    expect(pane).not.toContain("summary=");
    expect(pane).not.toContain("Handoff summary recorded.");

    tmuxSendKeys(tmuxSocket, name, "C-o");
    const expandedPane = await waitForPane(
      tmuxSocket,
      name,
      (text) => text.includes("line 171") && !text.includes("161 more lines"),
      "summary renderer expanded preview",
    );
    expect(expandedPane).toContain("line 171");
  });
});
