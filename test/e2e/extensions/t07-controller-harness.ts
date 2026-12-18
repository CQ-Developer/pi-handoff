import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { HandoffController } from "../../../src/handoff-controller.ts";
import { createHandoffSummaryTool } from "../../../src/summary-tool.ts";

export default function controllerHarness(pi: ExtensionAPI): void {
  const controller = new HandoffController(pi);

  pi.registerTool(createHandoffSummaryTool((summary) => controller.onSummaryCaptured(summary)));

  pi.on("session_start", (event, ctx) => controller.onSessionStart(event, ctx));
  pi.on("session_shutdown", () => controller.onSessionShutdown());
  pi.on("input", (event, ctx) => controller.onInput(event, ctx));
  pi.on("tool_call", (event, ctx) => controller.onToolCall(event, ctx));
  pi.on("message_end", (event, ctx) => controller.onMessageEnd(event, ctx));
  pi.on("before_provider_request", (event, ctx) => controller.onBeforeProviderRequest(event, ctx));
  pi.on("agent_settled", (event, ctx) => controller.onAgentSettled(event, ctx));

  pi.registerCommand("handoff", {
    description: "Summarize the current session and continue in a new session",
    handler: (args, ctx) => controller.onHandoffCommand(args, ctx),
  });
}
