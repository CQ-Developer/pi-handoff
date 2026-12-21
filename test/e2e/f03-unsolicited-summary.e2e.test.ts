import { afterEach, describe, expect, it } from "vitest";
import {
  SOURCE_EXTENSION,
  createE2EEnvironment,
  findSessionFiles,
  readSessionEntries,
  runPi,
  type E2EEnvironment,
} from "./helpers.ts";

let env: E2EEnvironment | undefined;

afterEach(() => {
  env?.cleanup();
  env = undefined;
});

function contentText(content: any): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block: any) => block.type === "text")
    .map((block: any) => block.text)
    .join("\n");
}

describe("bugfix: unsolicited handoff_summary rejection", () => {
  it("returns a non-terminating error and lets the normal conversation continue", async () => {
    env = await createE2EEnvironment({ contextWindow: 100000 });
    env.server.enqueue(
      { toolCalls: [{ name: "handoff_summary", arguments: { summary: "UNSOLICITED SUMMARY" } }] },
      { text: "normal reply after rejected call" },
    );

    const result = await runPi(env, "json", {
      prompt: "Hello",
      extensions: [SOURCE_EXTENSION],
    });
    expect(result.code, result.stderr).toBe(0);
    expect(env.server.requests).toHaveLength(2);

    const sessionFile = findSessionFiles(env.agentDir)[0];
    expect(sessionFile).toBeTruthy();
    const entries = readSessionEntries(sessionFile!);
    const toolResult = entries.find(
      (entry) => entry.type === "message" && entry.message.role === "toolResult",
    );
    expect(toolResult?.message.toolName).toBe("handoff_summary");
    expect(toolResult?.message.isError).toBe(true);
    expect(contentText(toolResult?.message.content)).toContain("rejected");
    expect(contentText(toolResult?.message.content)).not.toBe("Handoff summary recorded.");

    const assistantTexts = entries
      .filter((entry) => entry.type === "message" && entry.message.role === "assistant")
      .map((entry) => contentText(entry.message.content));
    expect(assistantTexts).toContain("normal reply after rejected call");
    expect(
      entries.some((entry) => entry.type === "custom" && entry.customType === "pi-handoff-transfer"),
    ).toBe(false);
    expect(entries[0]?.parentSession).toBeUndefined();
  });
});
