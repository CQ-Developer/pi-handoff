import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { MAX_THRESHOLD, MIN_THRESHOLD, clampThreshold, type HandoffConfig } from "./config.ts";

export interface HandoffSettingsOptions {
  getConfig(): HandoffConfig;
  saveConfig(next: HandoffConfig): Promise<void> | void;
}

export type SettingsKeyAction =
  { type: "close" } | { type: "update"; config: HandoffConfig } | { type: "none" };

export function formatThresholdPercent(threshold: number): string {
  return `${Math.round(threshold * 100)}%`;
}

export function adjustThreshold(threshold: number, delta: number): number {
  const rounded = Math.round((threshold + delta) * 100) / 100;
  return clampThreshold(rounded);
}

export function resolveSettingsKeyAction(config: HandoffConfig, data: string): SettingsKeyAction {
  if (matchesKey(data, "escape")) {
    return { type: "close" };
  }
  if (matchesKey(data, "tab")) {
    return { type: "update", config: { ...config, auto: !config.auto } };
  }

  let delta: number | undefined;
  if (matchesKey(data, "ctrl+up")) {
    delta = 0.1;
  } else if (matchesKey(data, "ctrl+down")) {
    delta = -0.1;
  } else if (matchesKey(data, "up")) {
    delta = 0.01;
  } else if (matchesKey(data, "down")) {
    delta = -0.01;
  }

  if (delta === undefined) {
    return { type: "none" };
  }
  const threshold = adjustThreshold(config.threshold, delta);
  if (threshold === config.threshold) {
    return { type: "none" };
  }
  return { type: "update", config: { ...config, threshold } };
}

function renderSettingsScreen(config: HandoffConfig, error: string | undefined, theme: Theme): string[] {
  const labelWidth = 12;
  const row = (cursor: string, label: string, value: string) =>
    `${cursor}${label.padEnd(labelWidth)}${value}`;
  const lines = [
    theme.fg("accent", theme.bold("Auto-Handoff")),
    "",
    row(theme.fg("accent", "→ "), theme.fg("accent", "auto"), theme.fg("accent", String(config.auto))),
    row("  ", theme.fg("muted", "threshold"), theme.fg("muted", formatThresholdPercent(config.threshold))),
    "",
    theme.fg("dim", "Automatically hand off to a new session when context usage reaches the threshold."),
    theme.fg("dim", "Keep Pi auto-compact disabled (compaction.enabled: false) while using this plugin."),
    theme.fg("dim", "Tab toggle auto · Up/Down ±1% · Ctrl-Up/Ctrl-Down ±10% · Esc close"),
  ];
  if (error) {
    lines.push("", theme.fg("error", error));
  }
  return lines;
}

export function registerHandoffSettingsCommand(pi: ExtensionAPI, options: HandoffSettingsOptions): void {
  pi.registerCommand("handoff-settings", {
    description: "Configure Auto-Handoff settings",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") return;

      await ctx.ui.custom<undefined>((tui, theme, _keybindings, done) => {
        let config: HandoffConfig = { ...options.getConfig() };
        let error: string | undefined;
        let cachedWidth: number | undefined;
        let cachedLines: string[] | undefined;

        const invalidate = () => {
          cachedWidth = undefined;
          cachedLines = undefined;
        };
        const requestRender = () => {
          invalidate();
          tui.requestRender();
        };
        const handleSaved = (next: HandoffConfig) => {
          config = { ...next };
          error = undefined;
          requestRender();
        };
        const handleError = (err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          error = `Failed to save handoff settings: ${message}`;
          requestRender();
        };
        const applyChange = (next: HandoffConfig) => {
          let result: Promise<void> | void;
          try {
            result = options.saveConfig(next);
          } catch (err) {
            handleError(err);
            return;
          }
          if (result && typeof (result as Promise<void>).then === "function") {
            void (result as Promise<void>).then(
              () => handleSaved(next),
              (err) => handleError(err),
            );
          } else {
            handleSaved(next);
          }
        };

        return {
          render(width: number): string[] {
            if (cachedLines !== undefined && cachedWidth === width) return cachedLines;
            cachedWidth = width;
            cachedLines = renderSettingsScreen(config, error, theme).map((line) =>
              truncateToWidth(line, width),
            );
            return cachedLines;
          },
          handleInput(data: string): void {
            const action = resolveSettingsKeyAction(config, data);
            if (action.type === "close") {
              done(undefined);
              return;
            }
            if (action.type === "update") {
              applyChange(action.config);
            }
          },
          invalidate,
        };
      });
    },
  });
}

export { MAX_THRESHOLD, MIN_THRESHOLD };
