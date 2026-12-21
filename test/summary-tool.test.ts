import { initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import {
  HANDOFF_SUMMARY_TOOL_NAME,
  createHandoffSummaryTool,
  formatHandoffSummaryCall,
  formatHandoffSummaryResult,
} from "../src/summary-tool.ts";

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

  it("rejects an unsolicited call without terminating the normal run", async () => {
    const onSummary = vi.fn(() => false);
    const tool = createHandoffSummaryTool(onSummary);
    const result = await executeTool(tool, "unsolicited");
    expect(onSummary).toHaveBeenCalledWith("unsolicited");
    expect(result.isError).toBe(true);
    expect(result.terminate).not.toBe(true);
    expect(result.details).toEqual({});
    expect(result.content[0]?.type).toBe("text");
    expect((result.content[0] as { text?: string } | undefined)?.text).toContain("rejected");
  });
});

function createFakeTheme() {
  const fg = vi.fn((color: string, text: string) => `<${color}>${text}</${color}>`);
  const bold = vi.fn((text: string) => `<bold>${text}</bold>`);
  return { theme: { fg, bold } as unknown as Theme, fg, bold };
}

function createRenderContext(overrides: Record<string, unknown> = {}) {
  return {
    expanded: false,
    isError: false,
    lastComponent: undefined,
    keyHint: vi.fn((_keybinding: string, description: string) => `ctrl+o ${description}`),
    ...overrides,
  } as any;
}

const ESC = String.fromCharCode(27);
const ANSI_SEQUENCE = new RegExp(`${ESC}\\[[0-9;]*m`, "g");
const ANSI_START = new RegExp(`${ESC}\\[\\d+m`);

function plainText(value: string): string {
  return value.replace(ANSI_SEQUENCE, "").replace(/<\/?(?:toolTitle|bold|toolOutput|muted|error)>/g, "");
}

function renderLines(component: { render(width: number): readonly string[] }): readonly string[] {
  return component.render(10_000);
}

describe("handoff_summary renderer (TC-RENDER-01 ~ TC-RENDER-09)", () => {
  function createSummary(lines: number): string {
    return Array.from({ length: lines }, (_, index) => `line ${index + 1}`).join("\n");
  }

  it("TC-RENDER-01: renders collapsed preview with 10 lines and write-style footer", () => {
    const { theme } = createFakeTheme();
    const summary = ["# Handover", ...Array.from({ length: 170 }, (_, index) => `line ${index + 2}`), ""];
    const text = formatHandoffSummaryCall(
      { summary: summary.join("\n") },
      { expanded: false, keyHint: (_key, description) => `ctrl+o ${description}` },
      theme,
    );
    const plain = plainText(text);
    expect(plain).toContain("handoff_summary");
    expect(plain).toContain("# Handover");
    expect(plain).toContain("line 10");
    expect(plain).not.toContain("line 11");
    expect(plain).toContain("... (161 more lines, 171 total, ctrl+o to expand)");
    expect(plain).not.toContain("\\n");
    expect(plain.split("\n").length).toBe(13);
  });

  it("TC-RENDER-02: expanded rendering shows all lines without footer", () => {
    const { theme } = createFakeTheme();
    const summary = createSummary(171);
    const text = plainText(
      formatHandoffSummaryCall(
        { summary },
        { expanded: true, keyHint: (_key, description) => `ctrl+o ${description}` },
        theme,
      ),
    );
    expect(text).toContain("line 1");
    expect(text).toContain("line 171");
    expect(text).not.toContain("more lines");
    expect(text).not.toContain("\\n");
  });

  it("TC-RENDER-03: summaries with 10 or fewer lines have no footer", () => {
    const { theme } = createFakeTheme();
    for (const count of [1, 10]) {
      const text = plainText(
        formatHandoffSummaryCall(
          { summary: createSummary(count) },
          { expanded: false, keyHint: () => "ctrl+o to expand" },
          theme,
        ),
      );
      expect(text).toContain(`line ${count}`);
      expect(text).not.toContain("more lines");
    }
  });

  it("TC-RENDER-04: removes CR, expands tabs, and trims trailing empty lines", () => {
    const { theme } = createFakeTheme();
    const text = plainText(
      formatHandoffSummaryCall(
        { summary: "# Title\r\n\tindented\r\n\n\n" },
        { expanded: false, keyHint: () => "ctrl+o to expand" },
        theme,
      ),
    );
    expect(text).toContain("indented");
    expect(text).not.toContain("\r");
    expect(text).not.toContain("\t");
    expect(text.endsWith("\n")).toBe(false);
    expect(text.split("\n").slice(2)).toEqual(["# Title", "   indented"]);
  });

  it("TC-RENDER-05: renders Markdown content with syntax highlighting", () => {
    initTheme("dark", false);
    const { theme } = createFakeTheme();
    const raw = formatHandoffSummaryCall(
      { summary: "# Heading\n\nParagraph with `code`." },
      { expanded: false, keyHint: () => "ctrl+o to expand" },
      theme,
    );
    const plain = plainText(raw);
    expect(plain).toContain("# Heading");
    expect(plain).toContain("Paragraph with `code`.");
    expect(raw).toMatch(ANSI_START);
  });

  it("TC-RENDER-06: handles missing, partial, and invalid summary arguments safely", () => {
    const { theme } = createFakeTheme();
    const options = { expanded: false, keyHint: () => "ctrl+o to expand" };
    expect(plainText(formatHandoffSummaryCall(undefined, options, theme))).toBe("handoff_summary");
    expect(plainText(formatHandoffSummaryCall({}, options, theme))).toBe("handoff_summary");
    expect(plainText(formatHandoffSummaryCall({ summary: 123 }, options, theme))).toContain(
      "[invalid summary arg - expected string]",
    );
    expect(plainText(formatHandoffSummaryCall({ summary: "# Partial" }, options, theme))).toContain(
      "# Partial",
    );
  });

  it("TC-RENDER-07: hides success result text with an empty component", () => {
    const { theme } = createFakeTheme();
    const result = formatHandoffSummaryResult(
      { content: [{ type: "text", text: "Handoff summary recorded." }] },
      false,
      theme,
    );
    expect(result).toBeUndefined();
    const tool = createHandoffSummaryTool(() => {});
    const component = tool.renderResult!(
      { content: [{ type: "text", text: "Handoff summary recorded." }], details: undefined },
      { expanded: false, isPartial: false },
      theme,
      createRenderContext(),
    );
    expect(renderLines(component)).toEqual([]);
  });

  it("TC-RENDER-08: renders error content in red and tolerates empty errors", () => {
    const { theme } = createFakeTheme();
    const errorText = formatHandoffSummaryResult(
      { content: [{ type: "text", text: "summary failed" }] },
      true,
      theme,
    );
    expect(errorText).toBe("\n<error>summary failed</error>");
    expect(formatHandoffSummaryResult({ content: [] }, true, theme)).toBeUndefined();
    const tool = createHandoffSummaryTool(() => {});
    const component = tool.renderResult!(
      { content: [{ type: "text", text: "summary failed" }], details: undefined },
      { expanded: false, isPartial: false },
      theme,
      createRenderContext({ isError: true }),
    );
    expect(plainText(renderLines(component).join("\n"))).toContain("summary failed");
  });

  it("TC-RENDER-09: keeps the default shell and reuses compatible components safely", () => {
    const tool = createHandoffSummaryTool(() => {});
    const { theme } = createFakeTheme();
    expect(tool.renderShell).toBeUndefined();
    expect("renderShell" in tool).toBe(false);
    const context = createRenderContext();
    const first = tool.renderCall!({ summary: "# First" }, theme, context);
    const second = tool.renderCall!({ summary: "# Second" }, theme, { ...context, lastComponent: first });
    expect(second).toBe(first);
    expect(plainText(renderLines(second).join("\n"))).toContain("# Second");
  });
});
