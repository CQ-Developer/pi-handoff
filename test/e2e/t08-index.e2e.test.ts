import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SOURCE_EXTENSION,
  createE2EEnvironment,
  findSessionFiles,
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

describe("T08 index e2e: the packaged extension entrypoint", () => {
  it("performs an automatic tool-triggered handoff using src/index.ts", async () => {
    env = await createE2EEnvironment({ contextWindow: 1000 });
    const summaryText = "# Packaged Handoff\n\nContinue work.";
    env.server.enqueue(
      {
        toolCalls: [{ name: "bash", arguments: { command: "echo packaged" } }],
        usage: { prompt_tokens: 900, completion_tokens: 50, total_tokens: 950 },
      },
      {
        toolCalls: [{ name: "handoff_summary", arguments: { summary: summaryText } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      },
      { text: "continued in new session" },
    );

    const result = await runPi(env, "json", {
      prompt: "Start packaged task",
      extensions: [SOURCE_EXTENSION],
    });
    expect(result.code, result.stderr).toBe(0);
    expect(env.server.requests).toHaveLength(3);

    const firstToolNames = (env.server.requests[0].tools ?? []).map(
      (tool: any) => tool.function?.name ?? tool.name,
    );
    expect(firstToolNames).toContain("handoff_summary");
    expect(env.server.requests[1].tool_choice).toEqual({
      type: "function",
      function: { name: "handoff_summary" },
    });

    const sessionFiles = findSessionFiles(env.agentDir);
    const parsed = sessionFiles.map((path) => ({ path, entries: readSessionEntries(path) }));
    const newFile = parsed.find(
      (file) => file.entries[0]?.type === "session" && typeof file.entries[0].parentSession === "string",
    );
    expect(newFile).toBeTruthy();
    const newSessionUserTexts = newFile!.entries
      .filter((entry) => entry.type === "message" && entry.message.role === "user")
      .map((entry) =>
        Array.isArray(entry.message.content)
          ? entry.message.content
              .filter((block: any) => block.type === "text")
              .map((block: any) => block.text)
              .join("\n")
          : entry.message.content,
      );
    expect(newSessionUserTexts).toEqual([summaryText]);
    recordSessionArtifacts(env.env, newFile!.path, "t08-index");
  });

  it("opens /handoff-settings from src/index.ts in the real TUI and persists changes", async () => {
    expect(hasTmux()).toBe(true);
    env = await createE2EEnvironment();
    tmuxSocket = `pi-handoff-t08-${process.pid}-${Date.now()}`;
    const name = "index-settings";
    const tuiEnv: NodeJS.ProcessEnv = { ...env.env, TERM: "xterm-256color" };
    startTmuxSession({
      socket: tmuxSocket,
      name,
      cwd: env.cwd,
      env: tuiEnv,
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
    const pane = await waitForPane(
      tmuxSocket,
      name,
      (text) => text.includes("Auto-Handoff"),
      "settings screen",
    );
    expect(pane).toContain("threshold");
    expect(pane).toContain("90%");

    tmuxSendKeys(tmuxSocket, name, "Right");
    await waitForPane(tmuxSocket, name, (text) => /\bfalse\b/.test(text), "auto false");
    expect(JSON.parse(readFileSync(join(env.agentDir, "pi-handoff", "handoff.json"), "utf8"))).toEqual({
      auto: false,
      threshold: 0.9,
    });

    tmuxSendKeys(tmuxSocket, name, "Down");
    tmuxSendKeys(tmuxSocket, name, "Left");
    await waitForPane(tmuxSocket, name, (text) => text.includes("89%"), "threshold 89%");
    expect(JSON.parse(readFileSync(join(env.agentDir, "pi-handoff", "handoff.json"), "utf8"))).toEqual({
      auto: false,
      threshold: 0.89,
    });

    tmuxSendKeys(tmuxSocket, name, "Escape");
    await waitForPane(tmuxSocket, name, (text) => !text.includes("Auto-Handoff"), "settings screen to close");
  });
});
