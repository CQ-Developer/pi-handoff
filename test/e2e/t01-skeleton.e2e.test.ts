import { afterEach, describe, expect, it } from "vitest";
import {
  assistantTexts,
  createE2EEnvironment,
  findLatestSessionFile,
  recordSessionArtifacts,
  runPi,
  type E2EEnvironment,
} from "./helpers.ts";

let env: E2EEnvironment | undefined;

afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe("T01 skeleton e2e: real Pi loads the extension", () => {
  it("runs a mock-model conversation with the skeleton extension loaded", async () => {
    env = await createE2EEnvironment();
    env.server.enqueue({ text: "Pi extension skeleton loaded." });

    const result = await runPi(env, "json", { prompt: "Say hello" });
    expect(result.code, result.stderr).toBe(0);
    expect(assistantTexts(result.events)).toContain("Pi extension skeleton loaded.");
    expect(env.server.requests.length).toBeGreaterThan(0);

    const sessionFile = findLatestSessionFile(env.agentDir);
    expect(sessionFile).toBeTruthy();
    recordSessionArtifacts(env.env, sessionFile, "t01-skeleton");
  });
});
