import { appendFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  captureTransferState,
  completeTransferToNewSession,
  restoreTransferState,
  rollbackFailedSummary,
} from "../../../src/session-transfer.ts";
import { createHandoffSummaryTool } from "../../../src/summary-tool.ts";

function logRecord(record: Record<string, unknown>): void {
  const logPath = process.env.HANDOFF_TRANSFER_LOG;
  if (logPath) appendFileSync(logPath, `${JSON.stringify(record)}\n`);
}

export default function transferHarness(pi: ExtensionAPI): void {
  pi.registerTool(
    defineTool({
      name: "transfer_marker",
      label: "Transfer Marker",
      description: "Marker tool used to verify tool restoration.",
      parameters: Type.Object({}),
      async execute() {
        return { content: [{ type: "text", text: "marker" }], details: {} };
      },
    }),
  );
  pi.registerTool(createHandoffSummaryTool(() => {}));

  pi.on("session_start", async (event, ctx) => {
    if (event.reason === "new") {
      await restoreTransferState(pi, ctx, event.reason);
    }
    logRecord({
      event: "session_start",
      reason: event.reason,
      sessionFile: ctx.sessionManager.getSessionFile() ?? null,
      model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null,
      thinkingLevel: pi.getThinkingLevel(),
      activeTools: pi.getActiveTools(),
    });
  });

  pi.registerCommand("transfer-demo", {
    description: "Run a new-session transfer demo",
    handler: async (_args, ctx) => {
      const targetModel = ctx.modelRegistry.find("mock", "mock-model-2");
      if (targetModel) await pi.setModel(targetModel);
      pi.setThinkingLevel("high");
      const active = pi.getActiveTools();
      pi.setActiveTools(active.filter((name) => name !== "bash"));

      const transferState = captureTransferState(pi, ctx);
      const image = {
        type: "image" as const,
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        mimeType: "image/png",
      };
      const result = await completeTransferToNewSession(ctx, {
        parentSession: ctx.sessionManager.getSessionFile(),
        summaryResult: "SUMMARY RESULT",
        cachedMessages: [
          { content: "first cached" },
          { content: [{ type: "text", text: "second cached" }, image] },
        ],
        transferState,
      });
      logRecord({ event: "transfer_result", result, transferState });
    },
  });

  pi.registerCommand("rollback-demo", {
    description: "Run a rollback demo",
    handler: async (_args, ctx) => {
      const preSummaryLeafId = ctx.sessionManager.getLeafId();
      pi.appendEntry("rollback-demo-failed-branch", { marker: true });

      let capturedText: string | undefined;
      ctx.ui.getEditorText = () => "existing draft";
      ctx.ui.setEditorText = (text: string) => {
        capturedText = text;
      };

      await rollbackFailedSummary(pi, ctx, {
        preSummaryLeafId: preSummaryLeafId!,
        cachedMessages: [{ content: "restore me" }, { content: "second restored" }],
      });

      logRecord({
        event: "rollback_result",
        preSummaryLeafId,
        leafIdAfter: ctx.sessionManager.getLeafId(),
        branchCustomTypes: ctx.sessionManager
          .getBranch()
          .filter((entry) => entry.type === "custom")
          .map((entry) => entry.customType),
        capturedText,
      });
    },
  });
}
