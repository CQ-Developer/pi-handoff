import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { forceSummaryToolChoice } from "../../../src/providers.ts";
import { HANDOFF_SUMMARY_TOOL_NAME, createHandoffSummaryTool } from "../../../src/summary-tool.ts";

export default function providersHarness(pi: ExtensionAPI): void {
  pi.registerTool(createHandoffSummaryTool(() => {}));

  pi.on("before_provider_request", (event, ctx) => {
    const api = ctx.model?.api;
    if (!api) return;
    const updated = forceSummaryToolChoice(api, event.payload);
    if (updated !== undefined) return updated;
  });

  // Keep the constant referenced so the tool name and provider mapping stay aligned in this harness.
  void HANDOFF_SUMMARY_TOOL_NAME;
}
