import { describe, expect, it, vi } from "vitest";
import { HANDOFF_SUMMARY_TOOL_NAME, createHandoffSummaryTool } from "../src/summary-tool.ts";

function executeTool(tool: ReturnType<typeof createHandoffSummaryTool>, summary: string) {
  return tool.execute("call_1", { summary }, undefined, undefined, {} as any);
}

describe("summary tool (TC-TOOL-01 ~ TC-TOOL-05)", () => {
  it("TC-TOOL-01: exposes the handoff_summary name and summary string schema", () => {
    const tool = createHandoffSummaryTool(() => {});
    expect(HANDOFF_SUMMARY_TOOL_NAME).toBe("handoff_summary");
    expect(tool.name).toBe("handoff_summary");

    const parameters = tool.parameters as any;
    expect(parameters.type).toBe("object");
    expect(parameters.required).toContain("summary");
    expect(parameters.properties.summary.type).toBe("string");
    expect(parameters.properties.summary.description).toBe("The complete handover document.");
  });

  it("TC-TOOL-02: provides metadata with constrained sampling and prompt guidelines", () => {
    const tool = createHandoffSummaryTool(() => {});
    expect(typeof tool.description).toBe("string");
    expect(tool.description.length).toBeGreaterThan(0);
    expect(tool.promptGuidelines?.join(" ")).toMatch(/Do not call/i);
    expect(tool.promptGuidelines?.join(" ")).toMatch(/tool_choice/i);
    expect(tool.promptGuidelines?.join(" ")).toContain("handoff_summary");
    expect(tool.constrainedSampling).toEqual({ type: "json_schema", strict: "prefer" });
    expect(tool.promptSnippet).toBeUndefined();
    expect("promptSnippet" in tool).toBe(false);
  });

  it("TC-TOOL-03: calls onSummary once and returns a terminating result", async () => {
    const onSummary = vi.fn();
    const tool = createHandoffSummaryTool(onSummary);
    const result = await executeTool(tool, "doc");

    expect(onSummary).toHaveBeenCalledTimes(1);
    expect(onSummary).toHaveBeenCalledWith("doc");
    expect(result.terminate).toBe(true);
    expect(result.details).toEqual({});
    expect(result.content).toEqual([{ type: "text", text: "Handoff summary recorded." }]);
  });

  it("TC-TOOL-04: is active by default (does not set defaultActive: false)", () => {
    const tool = createHandoffSummaryTool(() => {});
    expect(tool.defaultActive).not.toBe(false);
    expect("defaultActive" in tool).toBe(false);
  });

  it("TC-TOOL-05: passes summaries verbatim across calls including empty and whitespace", async () => {
    const received: string[] = [];
    const tool = createHandoffSummaryTool((summary) => received.push(summary));

    const documents = ["", "  leading and trailing  \n", "# Handover\n\nBody"] as const;
    for (const document of documents) {
      const result = await executeTool(tool, document);
      expect(result.terminate).toBe(true);
    }
    expect(received).toEqual([...documents]);
  });
});
