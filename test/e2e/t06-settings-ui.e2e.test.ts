import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createE2EEnvironment, recordSessionArtifacts, runPi, type E2EEnvironment } from "./helpers.ts";
import {
  hasTmux,
  startTmuxSession,
  tmuxCapturePane,
  tmuxKillServer,
  tmuxSendKeys,
  tmuxSendText,
  waitForPane,
} from "./tmux.ts";

const HARNESS_EXTENSION = resolve(import.meta.dirname, "extensions/t06-settings-harness.ts");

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

function configPath(environment: E2EEnvironment): string {
  return join(environment.agentDir, "pi-handoff", "handoff.json");
}

function readConfig(environment: E2EEnvironment): { auto: boolean; threshold: number } {
  return JSON.parse(readFileSync(configPath(environment), "utf8"));
}

function hasThresholdValue(pane: string, value: string): boolean {
  return pane.split("\n").some((line) => /threshold\s+\d+%/.test(line) && line.includes(value));
}

describe("T06 settings UI e2e: real Pi TUI and silent non-TUI behavior", () => {
  it("opens /handoff-settings in the real TUI, moves selection with Up/Down, edits with Left/Right, and persists", async () => {
    expect(hasTmux()).toBe(true);
    env = await createE2EEnvironment();
    tmuxSocket = `pi-handoff-t06-${process.pid}-${Date.now()}`;
    const name = "settings";
    const tuiEnv: NodeJS.ProcessEnv = {
      ...env.env,
      TERM: "xterm-256color",
    };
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

    tmuxSendText(tmuxSocket, name, "/handoff-settings");
    tmuxSendKeys(tmuxSocket, name, "Enter");
    let pane = await waitForPane(
      tmuxSocket,
      name,
      (text) => text.includes("Auto-Handoff"),
      "settings screen",
    );
    expect(pane).toContain("auto");
    expect(pane).toContain("true");
    expect(pane).toContain("threshold");
    expect(pane).toContain("90%");
    expect(pane).toContain("Up/Down select");

    // Left/Right toggles auto while auto is selected.
    tmuxSendKeys(tmuxSocket, name, "Left");
    await waitForPane(
      tmuxSocket,
      name,
      (text) => text.includes("Auto-Handoff") && /\bfalse\b/.test(text),
      "auto false",
    );
    expect(readConfig(env)).toEqual({ auto: false, threshold: 0.9 });

    // Down moves the selection arrow to threshold; Right adjusts the selected threshold.
    tmuxSendKeys(tmuxSocket, name, "Down");
    tmuxSendKeys(tmuxSocket, name, "Right");
    await waitForPane(tmuxSocket, name, (text) => hasThresholdValue(text, "91%"), "threshold 91%");
    expect(readConfig(env)).toEqual({ auto: false, threshold: 0.91 });

    tmuxSendKeys(tmuxSocket, name, "Right", "Right", "Right", "Right");
    await waitForPane(tmuxSocket, name, (text) => hasThresholdValue(text, "95%"), "threshold clamped to 95%");
    expect(readConfig(env)).toEqual({ auto: false, threshold: 0.95 });

    tmuxSendKeys(tmuxSocket, name, "Right");
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 400));
    pane = tmuxCapturePane(tmuxSocket, name);
    expect(hasThresholdValue(pane, "95%")).toBe(true);
    expect(readConfig(env)).toEqual({ auto: false, threshold: 0.95 });

    // Up returns selection to auto; Right toggles auto back to true.
    tmuxSendKeys(tmuxSocket, name, "Up");
    tmuxSendKeys(tmuxSocket, name, "Right");
    await waitForPane(
      tmuxSocket,
      name,
      (text) => text.includes("Auto-Handoff") && /\btrue\b/.test(text),
      "auto true",
    );
    expect(readConfig(env)).toEqual({ auto: true, threshold: 0.95 });

    tmuxSendKeys(tmuxSocket, name, "Escape");
    await waitForPane(tmuxSocket, name, (text) => !text.includes("Auto-Handoff"), "settings screen to close");
    expect(readConfig(env)).toEqual({ auto: true, threshold: 0.95 });
  });

  it("returns silently for /handoff-settings outside TUI mode", async () => {
    env = await createE2EEnvironment();
    mkdirSync(join(env.agentDir, "pi-handoff"), { recursive: true });
    writeFileSync(
      join(env.agentDir, "pi-handoff", "handoff.json"),
      JSON.stringify({ auto: true, threshold: 0.85 }),
    );
    const result = await runPi(env, "json", {
      prompt: "/handoff-settings",
      extensions: [HARNESS_EXTENSION],
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.events.filter((event) => event.type === "extension_ui_request")).toEqual([]);
    expect(JSON.parse(readFileSync(configPath(env), "utf8"))).toEqual({ auto: true, threshold: 0.85 });
    expect(existsSync(configPath(env))).toBe(true);
    recordSessionArtifacts(env.env, undefined, "t06-settings");
  });
});
