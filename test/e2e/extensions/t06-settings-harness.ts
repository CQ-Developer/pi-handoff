import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { DEFAULT_HANDOFF_CONFIG, loadHandoffSettings, writeHandoffConfig } from "../../../src/config.ts";
import { registerHandoffSettingsCommand } from "../../../src/settings-ui.ts";

export default function settingsHarness(pi: ExtensionAPI): void {
  let config = { ...DEFAULT_HANDOFF_CONFIG };

  pi.on("session_start", (_event, ctx) => {
    config = loadHandoffSettings(ctx).config;
  });

  registerHandoffSettingsCommand(pi, {
    getConfig: () => config,
    saveConfig: (next) => {
      writeHandoffConfig(next);
      config = { ...next };
    },
  });
}
