import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createE2EEnvironment,
  findLatestSessionFile,
  recordSessionArtifacts,
  runPi,
  type E2EEnvironment,
} from "./helpers.ts";

const HARNESS_EXTENSION = resolve(import.meta.dirname, "extensions/t04-providers-harness.ts");

let env: E2EEnvironment | undefined;

afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe("T04 providers e2e: payload rewrite reaches a real Pi provider request", () => {
  it("forces handoff_summary tool_choice in the actual OpenAI-completions request payload", async () => {
    env = await createE2EEnvironment();
    env.server.enqueue({
      toolCalls: [{ name: "handoff_summary", arguments: { summary: "forced summary" } }],
    });

    const result = await runPi(env, "json", {
      prompt: "Summarize now",
      extensions: [HARNESS_EXTENSION],
    });
    expect(result.code, result.stderr).toBe(0);
    expect(env.server.requests).toHaveLength(1);
    expect(env.server.requests[0].tool_choice).toEqual({
      type: "function",
      function: { name: "handoff_summary" },
    });

    const sessionFile = findLatestSessionFile(env.agentDir);
    expect(sessionFile).toBeTruthy();
    recordSessionArtifacts(env.env, sessionFile, "t04-providers");
  });
});
