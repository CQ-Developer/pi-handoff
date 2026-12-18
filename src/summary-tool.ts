import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export const HANDOFF_SUMMARY_TOOL_NAME = "handoff_summary";

export function createHandoffSummaryTool(onSummary: (summary: string) => void): ToolDefinition {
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
      onSummary(params.summary);
      return {
        content: [{ type: "text", text: "Handoff summary recorded." }],
        details: {},
        terminate: true,
      };
    },
  });
}
