import { writeFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createHandoffSummaryTool } from "../../../src/summary-tool.ts";

export default function summaryToolHarness(pi: ExtensionAPI): void {
  pi.registerTool(
    createHandoffSummaryTool((summary) => {
      const capturePath = process.env.HANDOFF_CAPTURE_FILE;
      if (capturePath) writeFileSync(capturePath, summary, "utf8");
    }),
  );
}
