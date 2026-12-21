import { Container, Text } from "@earendil-works/pi-tui";
import { defineTool, highlightCode, type Theme, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export const HANDOFF_SUMMARY_TOOL_NAME = "handoff_summary";

const COLLAPSED_SUMMARY_LINES = 10;

export interface HandoffSummaryRenderOptions {
  expanded: boolean;
  keyHint: (keybinding: "app.tools.expand", description: string) => string;
}

function trimTrailingEmptyLines(lines: readonly string[]): string[] {
  let end = lines.length;
  while (end > 0 && lines[end - 1] === "") {
    end--;
  }
  return lines.slice(0, end);
}

export function normalizeSummaryDisplayText(text: string): string {
  return text.replace(/\r/g, "").replace(/\t/g, "   ");
}

function highlightedSummaryLines(text: string, theme: Theme): string[] {
  try {
    return highlightCode(text, "markdown");
  } catch {
    return text.split("\n").map((line) => theme.fg("toolOutput", line));
  }
}

function summaryArgument(args: unknown): { valid: true; text: string } | { valid: false } {
  if (args === undefined || args === null) return { valid: true, text: "" };
  if (typeof args !== "object" || Array.isArray(args)) return { valid: false };
  const value = (args as { summary?: unknown }).summary;
  if (value === undefined || value === null) return { valid: true, text: "" };
  if (typeof value !== "string") return { valid: false };
  return { valid: true, text: value };
}

export function formatHandoffSummaryCall(
  args: unknown,
  options: HandoffSummaryRenderOptions,
  theme: Theme,
): string {
  let text = theme.fg("toolTitle", theme.bold(HANDOFF_SUMMARY_TOOL_NAME));
  const summary = summaryArgument(args);
  if (!summary.valid) {
    return `${text}\n\n${theme.fg("error", "[invalid summary arg - expected string]")}`;
  }
  if (summary.text.length === 0) return text;

  const normalized = normalizeSummaryDisplayText(summary.text);
  const sourceLines = trimTrailingEmptyLines(normalized.split("\n"));
  if (sourceLines.length === 0) return text;

  const renderedLines = highlightedSummaryLines(sourceLines.join("\n"), theme);
  const lines = trimTrailingEmptyLines(renderedLines);
  if (lines.length === 0) return text;

  const totalLines = lines.length;
  const maxLines = options.expanded ? totalLines : COLLAPSED_SUMMARY_LINES;
  const displayLines = lines.slice(0, maxLines);
  text += `\n\n${displayLines.join("\n")}`;
  const remaining = totalLines - maxLines;
  if (remaining > 0) {
    text += `${theme.fg("muted", `\n... (${remaining} more lines, ${totalLines} total,`)} ${options.keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
  }
  return text;
}

export function formatHandoffSummaryResult(
  result: { content: Array<{ type: string; text?: string }> },
  isError: boolean,
  theme: Theme,
): string | undefined {
  if (!isError) return undefined;
  const output = result.content
    .filter((content) => content.type === "text")
    .map((content) => content.text ?? "")
    .join("\n");
  if (!output) return undefined;
  return `\n${theme.fg("error", output)}`;
}

export function createHandoffSummaryTool(onSummary: (summary: string) => unknown): ToolDefinition {
  return defineTool({
    name: HANDOFF_SUMMARY_TOOL_NAME,
    label: "Handoff Summary",
    description:
      "Return the complete handover document for the current session so work can continue in a fresh session.",
    promptGuidelines: [
      "Do not call the handoff_summary tool on your own. Call handoff_summary only when tool_choice explicitly selects handoff_summary.",
    ],
    parameters: Type.Object({
      summary: Type.String({ description: "The complete handover document." }),
    }),
    constrainedSampling: { type: "json_schema", strict: "prefer" },
    async execute(_toolCallId, params) {
      const accepted = onSummary(params.summary) !== false;
      if (!accepted) {
        return {
          content: [
            {
              type: "text",
              text: "handoff_summary rejected: no handoff summarization request is in progress. Do not call handoff_summary unless tool_choice explicitly selects it; answer the user's request normally.",
            },
          ],
          details: {},
          isError: true,
        };
      }
      return {
        content: [{ type: "text", text: "Handoff summary recorded." }],
        details: {},
        terminate: true,
      };
    },
    renderCall(args, theme, context) {
      const component = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
      component.setText(
        formatHandoffSummaryCall(
          args,
          {
            expanded: context.expanded,
            keyHint: (keybinding, description) => context.keyHint(keybinding, description),
          },
          theme,
        ),
      );
      return component;
    },
    renderResult(result, _options, theme, context) {
      const output = formatHandoffSummaryResult(result, context.isError, theme);
      if (!output) {
        const component =
          context.lastComponent && typeof (context.lastComponent as Container).clear === "function"
            ? (context.lastComponent as Container)
            : new Container();
        component.clear();
        return component;
      }
      const component =
        context.lastComponent && typeof (context.lastComponent as Text).setText === "function"
          ? (context.lastComponent as Text)
          : new Text("", 0, 0);
      component.setText(output);
      return component;
    },
  });
}
