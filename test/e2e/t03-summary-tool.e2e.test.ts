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

const HARNESS_EXTENSION = resolve(import.meta.dirname, "extensions/t03-summary-tool-harness.ts");

let env: E2EEnvironment | undefined;

afterEach(() => {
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
});
