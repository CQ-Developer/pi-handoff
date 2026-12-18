import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

const HARNESS_EXTENSION = resolve(import.meta.dirname, "extensions/t02-config-harness.ts");

let env: E2EEnvironment | undefined;

afterEach(() => {
  env?.cleanup();
  env = undefined;
});

function writeFile(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content, "utf8");
}

function lastToolResultFromRequest(body: any): any {
  const messages: any[] = body.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "tool") {
      return JSON.parse(messages[i].content);
    }
  }
  throw new Error("No tool result message found in provider request");
}

describe("T02 config e2e: settings inside a real Pi runtime", () => {
  it("loads project prompt and invalid-config warnings, then writes config atomically", async () => {
    env = await createE2EEnvironment();
    writeFile(join(env.agentDir, "pi-handoff", "handoff.json"), "{ broken");
    writeFile(join(env.cwd, ".pi", "pi-handoff", "handoff.md"), "PROJECT PROMPT BODY");

    env.server.enqueue(
      { toolCalls: [{ name: "config_probe", arguments: {} }] },
      { toolCalls: [{ name: "config_write", arguments: {} }] },
      { text: "probe and write complete" },
    );

    const result = await runPi(env, "json", {
      prompt: "Run config probe then config write",
      args: ["--approve"],
      extensions: [HARNESS_EXTENSION],
    });
    expect(result.code, result.stderr).toBe(0);
    expect(env.server.requests).toHaveLength(3);

    const probe = lastToolResultFromRequest(env.server.requests[1]);
    expect(probe.config).toEqual({ auto: true, threshold: 0.9 });
    expect(probe.summaryPrompt).toBe("PROJECT PROMPT BODY");
    expect(probe.warnings.length).toBeGreaterThan(0);

    const written = lastToolResultFromRequest(env.server.requests[2]);
    expect(written.config).toEqual({ auto: false, threshold: 0.8 });
    expect(written.summaryPrompt).toBe("PROJECT PROMPT BODY");
    expect(written.warnings).toEqual([]);

    const onDisk = JSON.parse(readFileSync(join(env.agentDir, "pi-handoff", "handoff.json"), "utf8"));
    expect(onDisk).toEqual({ auto: false, threshold: 0.8 });

    const sessionFile = findLatestSessionFile(env.agentDir);
    expect(sessionFile).toBeTruthy();
    const entries = readSessionEntries(sessionFile!);
    expect(entries.some((entry) => entry.type === "message" && entry.message.role === "toolResult")).toBe(
      true,
    );
    recordSessionArtifacts(env.env, sessionFile, "t02-config");
  });
});
