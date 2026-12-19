import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { MAX_THRESHOLD, MIN_THRESHOLD, clampThreshold, type HandoffConfig } from "./config.ts";

export interface HandoffSettingsOptions {
  getConfig(): HandoffConfig;
  saveConfig(next: HandoffConfig): Promise<void> | void;
}

export type SettingsSelection = "auto" | "threshold";

export type SettingsKeyAction =
  | { type: "close" }
  | { type: "select"; selection: SettingsSelection }
  | { type: "update"; config: HandoffConfig }
  | { type: "none" };

export function formatThresholdPercent(threshold: number): string {
  return `${Math.round(threshold * 100)}%`;
}

export function adjustThreshold(threshold: number, delta: number): number {
  const rounded = Math.round((threshold + delta) * 100) / 100;
  return clampThreshold(rounded);
}

export function resolveSettingsKeyAction(
  selection: SettingsSelection,
  config: HandoffConfig,
  data: string,
): SettingsKeyAction {
  if (matchesKey(data, "escape")) {
    return { type: "close" };
  }
  if (matchesKey(data, "up")) {
    return selection === "threshold" ? { type: "select", selection: "auto" } : { type: "none" };
  }
  if (matchesKey(data, "down")) {
    return selection === "auto" ? { type: "select", selection: "threshold" } : { type: "none" };
  }
  const isLeft = matchesKey(data, "left");
  const isRight = matchesKey(data, "right");
  if (!isLeft && !isRight) {
    return { type: "none" };
  }

  if (selection === "auto") {
    return { type: "update", config: { ...config, auto: !config.auto } };
  }
  const delta = isLeft ? -0.01 : 0.01;
  const threshold = adjustThreshold(config.threshold, delta);
  if (threshold === config.threshold) {
    return { type: "none" };
  }
  return { type: "update", config: { ...config, threshold } };
}

function renderSettingsScreen(
  config: HandoffConfig,
  selection: SettingsSelection,
  error: string | undefined,
  theme: Theme,
): string[] {
  const labelWidth = 12;
  const row = (selected: boolean, label: string, value: string) => {
    const cursor = selected ? theme.fg("accent", "→ ") : "  ";
    const labelText = label.padEnd(labelWidth);
    const labelStyled = selected ? theme.fg("accent", labelText) : labelText;
    const valueStyled = selected ? theme.fg("accent", value) : theme.fg("muted", value);
    return `${cursor}${labelStyled}${valueStyled}`;
  };
  const description =
    selection === "auto" ? "Enable or disable automatic handoff" : "Context usage threshold (70%–95%)";
  const lines = [
    theme.fg("accent", theme.bold("Auto-Handoff")),
    "",
    row(selection === "auto", "auto", String(config.auto)),
    row(selection === "threshold", "threshold", formatThresholdPercent(config.threshold)),
    "",
    theme.fg("dim", description),
    "",
    theme.fg("dim", "Up/Down select · Left/Right change · Esc close"),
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
        let selection: SettingsSelection = "auto";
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
            const border = theme.fg("border", "─".repeat(Math.max(1, width)));
            cachedLines = [
              border,
              ...renderSettingsScreen(config, selection, error, theme).map((line) =>
                truncateToWidth(line, width),
              ),
              border,
            ];
            return cachedLines;
          },
          handleInput(data: string): void {
            const action = resolveSettingsKeyAction(selection, config, data);
            if (action.type === "close") {
              done(undefined);
              return;
            }
            if (action.type === "select") {
              if (selection !== action.selection) {
                selection = action.selection;
                requestRender();
              }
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
