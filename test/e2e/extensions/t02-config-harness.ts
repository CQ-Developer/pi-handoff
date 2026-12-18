import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadHandoffSettings, writeHandoffConfig } from "../../../src/config.ts";

export default function configHarness(pi: ExtensionAPI): void {
  pi.registerTool(
    defineTool({
      name: "config_probe",
      label: "Config Probe",
      description: "Return loaded handoff settings as JSON.",
      parameters: Type.Object({}),
      async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
        const loaded = loadHandoffSettings(ctx);
        return {
          content: [{ type: "text", text: JSON.stringify(loaded) }],
          details: {},
        };
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: "config_write",
      label: "Config Write",
      description: "Write a test handoff config and return the reloaded settings as JSON.",
      parameters: Type.Object({}),
      async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
        writeHandoffConfig({ auto: false, threshold: 0.8 });
        const loaded = loadHandoffSettings(ctx);
        return {
          content: [{ type: "text", text: JSON.stringify(loaded) }],
          details: {},
        };
      },
    }),
  );
}
