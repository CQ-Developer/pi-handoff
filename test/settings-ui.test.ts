import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import {
  adjustThreshold,
  formatThresholdPercent,
  registerHandoffSettingsCommand,
  resolveSettingsKeyAction,
} from "../src/settings-ui.ts";

const KEY = {
  tab: "\t",
  escape: "\x1b",
  up: "\x1bOA",
  down: "\x1bOB",
  left: "\x1b[D",
  right: "\x1b[C",
  ctrlUp: "\x1b[1;5A",
  ctrlDown: "\x1b[1;5B",
};

function createFakeTheme() {
  const fg = vi.fn((color: string, text: string) =>
    color === "border" ? text : `<${color}>${text}</${color}>`,
  );
  const bold = vi.fn((text: string) => `<bold>${text}</bold>`);
  return { fg, bold };
}

function createHarness(initialConfig = { auto: true, threshold: 0.9 }) {
  let commandHandler: ((args: string, ctx: any) => Promise<void>) | undefined;
  const pi: any = {
    registerCommand: vi.fn((name: string, options: any) => {
      if (name === "handoff-settings") commandHandler = options.handler;
    }),
  };

  let currentConfig = { ...initialConfig };
  let saveConfig: (next: { auto: boolean; threshold: number }) => void | Promise<void> = vi.fn(
    (next: { auto: boolean; threshold: number }) => {
      currentConfig = { ...next };
    },
  );

  registerHandoffSettingsCommand(pi, {
    getConfig: () => currentConfig,
    saveConfig: (next) => saveConfig(next),
  });

  const tui = { requestRender: vi.fn() };
  const theme = createFakeTheme();
  const done = vi.fn();
  let component: any;
  const custom = vi.fn((factory: any) => {
    component = factory(tui, theme, {}, done);
    return Promise.resolve(undefined);
  });
  const ctx: any = { mode: "tui", ui: { custom, notify: vi.fn() } };

  const open = async () => {
    await commandHandler!("", ctx);
    return { component, tui, theme, done, ctx };
  };

  return {
    pi,
    get handler() {
      return commandHandler;
    },
    open,
    custom,
    tui,
    theme,
    done,
    ctx,
    getSaveConfig: () => saveConfig,
    setSaveConfig: (fn: any) => {
      saveConfig = fn;
    },
    getConfig: () => currentConfig,
    setConfig: (next: { auto: boolean; threshold: number }) => {
      currentConfig = { ...next };
    },
  };
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("settings UI command registration (TC-UI-01)", () => {
  it("TC-UI-01: non-TUI modes return silently without custom UI or notifications", async () => {
    for (const mode of ["rpc", "json", "print"]) {
      const harness = createHarness();
      const custom = vi.fn();
      const notify = vi.fn();
      await harness.handler!("", { mode, ui: { custom, notify } });
      expect(custom, mode).not.toHaveBeenCalled();
      expect(notify, mode).not.toHaveBeenCalled();
    }
  });
});

describe("settings pure helpers (TC-UI-02, TC-UI-03)", () => {
  it("TC-UI-02: formats thresholds as percentages", () => {
    expect(formatThresholdPercent(0.9)).toBe("90%");
    expect(formatThresholdPercent(0.7)).toBe("70%");
    expect(formatThresholdPercent(0.95)).toBe("95%");
    expect(formatThresholdPercent(0.85)).toBe("85%");
  });

  it("TC-UI-03: selection, 1% stepping, clamping, and key actions are pure", () => {
    expect(adjustThreshold(0.9, 0.01)).toBe(0.91);
    expect(adjustThreshold(0.9, -0.01)).toBe(0.89);
    expect(adjustThreshold(0.7, -0.01)).toBe(0.7);
    expect(adjustThreshold(0.95, 0.01)).toBe(0.95);

    const base = { auto: true, threshold: 0.9 };
    expect(resolveSettingsKeyAction("auto", base, KEY.up)).toEqual({ type: "none" });
    expect(resolveSettingsKeyAction("auto", base, KEY.down)).toEqual({
      type: "select",
      selection: "threshold",
    });
    expect(resolveSettingsKeyAction("auto", base, KEY.left)).toEqual({
      type: "update",
      config: { auto: false, threshold: 0.9 },
    });
    expect(resolveSettingsKeyAction("auto", base, KEY.right)).toEqual({
      type: "update",
      config: { auto: false, threshold: 0.9 },
    });
    expect(resolveSettingsKeyAction("auto", base, KEY.tab)).toEqual({ type: "none" });
    expect(resolveSettingsKeyAction("auto", base, KEY.ctrlUp)).toEqual({ type: "none" });
    expect(resolveSettingsKeyAction("auto", base, KEY.ctrlDown)).toEqual({ type: "none" });
    expect(resolveSettingsKeyAction("auto", base, KEY.escape)).toEqual({ type: "close" });

    expect(resolveSettingsKeyAction("threshold", base, KEY.up)).toEqual({
      type: "select",
      selection: "auto",
    });
    expect(resolveSettingsKeyAction("threshold", base, KEY.down)).toEqual({ type: "none" });
    expect(resolveSettingsKeyAction("threshold", base, KEY.right)).toEqual({
      type: "update",
      config: { auto: true, threshold: 0.91 },
    });
    expect(resolveSettingsKeyAction("threshold", base, KEY.left)).toEqual({
      type: "update",
      config: { auto: true, threshold: 0.89 },
    });
    expect(resolveSettingsKeyAction("threshold", base, KEY.ctrlUp)).toEqual({ type: "none" });
    expect(resolveSettingsKeyAction("threshold", base, KEY.ctrlDown)).toEqual({ type: "none" });
    expect(resolveSettingsKeyAction("threshold", base, KEY.tab)).toEqual({ type: "none" });
    expect(resolveSettingsKeyAction("threshold", { auto: true, threshold: 0.95 }, KEY.right)).toEqual({
      type: "none",
    });
    expect(resolveSettingsKeyAction("threshold", { auto: true, threshold: 0.7 }, KEY.left)).toEqual({
      type: "none",
    });
    expect(resolveSettingsKeyAction("threshold", base, "x")).toEqual({ type: "none" });
    expect(resolveSettingsKeyAction("threshold", base, KEY.escape)).toEqual({ type: "close" });
  });
});

describe("settings component interactions (TC-UI-04 ~ TC-UI-08)", () => {
  it("TC-UI-04: Left/Right toggle auto and call saveConfig when auto is selected", async () => {
    const harness = createHarness();
    const { component } = await harness.open();

    component.handleInput(KEY.left);
    expect(harness.getSaveConfig()).toHaveBeenCalledTimes(1);
    expect(harness.getSaveConfig()).toHaveBeenCalledWith({ auto: false, threshold: 0.9 });
    expect(harness.getConfig()).toEqual({ auto: false, threshold: 0.9 });

    component.handleInput(KEY.right);
    expect(harness.getSaveConfig()).toHaveBeenLastCalledWith({ auto: true, threshold: 0.9 });
    expect(harness.getConfig()).toEqual({ auto: true, threshold: 0.9 });
  });

  it("TC-UI-05: Up/Down move the selection arrow without changing values", async () => {
    const harness = createHarness();
    const { component, tui } = await harness.open();

    const initialLines = component.render(120);
    expect(initialLines.find((line: string) => line.includes("auto"))).toContain("<accent>→ </accent>");
    expect(initialLines.find((line: string) => line.includes("threshold"))).not.toContain("→");
    expect(initialLines.join("\n")).toContain("Enable or disable automatic handoff");
    const initialDescriptionIndex = initialLines.findIndex((line: string) =>
      line.includes("Enable or disable automatic handoff"),
    );
    const initialHintIndex = initialLines.findIndex((line: string) => line.includes("Esc close"));
    expect(initialLines[initialDescriptionIndex + 1]).toBe("");
    expect(initialHintIndex).toBe(initialDescriptionIndex + 2);

    component.handleInput(KEY.down);
    expect(harness.getSaveConfig()).not.toHaveBeenCalled();
    expect(tui.requestRender).toHaveBeenCalledTimes(1);
    const thresholdSelected = component.render(120);
    expect(thresholdSelected.find((line: string) => line.includes("threshold"))).toContain(
      "<accent>→ </accent>",
    );
    expect(thresholdSelected.find((line: string) => line.includes("auto"))).not.toContain("→");
    const thresholdJoined = thresholdSelected.join("\n");
    expect(thresholdJoined).toContain("Context usage threshold (70%–95%)");
    expect(thresholdJoined).not.toContain("Enable or disable automatic handoff");
    const thresholdDescriptionIndex = thresholdSelected.findIndex((line: string) =>
      line.includes("Context usage threshold (70%–95%)"),
    );
    const thresholdHintIndex = thresholdSelected.findIndex((line: string) => line.includes("Esc close"));
    expect(thresholdSelected[thresholdDescriptionIndex + 1]).toBe("");
    expect(thresholdHintIndex).toBe(thresholdDescriptionIndex + 2);

    component.handleInput(KEY.down);
    expect(tui.requestRender).toHaveBeenCalledTimes(1);
    component.handleInput(KEY.up);
    expect(tui.requestRender).toHaveBeenCalledTimes(2);
    const autoSelected = component.render(120);
    expect(autoSelected.find((line: string) => line.includes("auto"))).toContain("<accent>→ </accent>");
    expect(autoSelected.join("\n")).toContain("Enable or disable automatic handoff");
    component.handleInput(KEY.up);
    expect(tui.requestRender).toHaveBeenCalledTimes(2);
    expect(harness.getSaveConfig()).not.toHaveBeenCalled();
  });

  it("TC-UI-06: Left/Right adjust threshold by 1% only when threshold is selected", async () => {
    const harness = createHarness();
    const { component } = await harness.open();

    component.handleInput(KEY.down);
    component.handleInput(KEY.right);
    expect(harness.getSaveConfig()).toHaveBeenLastCalledWith({ auto: true, threshold: 0.91 });
    expect(harness.getSaveConfig()).toHaveBeenCalledTimes(1);

    component.handleInput(KEY.left);
    expect(harness.getSaveConfig()).toHaveBeenLastCalledWith({ auto: true, threshold: 0.9 });
    expect(harness.getSaveConfig()).toHaveBeenCalledTimes(2);

    component.handleInput(KEY.tab);
    component.handleInput(KEY.ctrlUp);
    component.handleInput(KEY.ctrlDown);
    expect(harness.getSaveConfig()).toHaveBeenCalledTimes(2);
  });

  it("TC-UI-07: presses at the boundaries do not change or call saveConfig", async () => {
    const highHarness = createHarness({ auto: true, threshold: 0.95 });
    const high = await highHarness.open();
    high.component.handleInput(KEY.down);
    high.component.handleInput(KEY.right);
    expect(highHarness.getSaveConfig()).not.toHaveBeenCalled();

    const lowHarness = createHarness({ auto: true, threshold: 0.7 });
    const low = await lowHarness.open();
    low.component.handleInput(KEY.down);
    low.component.handleInput(KEY.left);
    expect(lowHarness.getSaveConfig()).not.toHaveBeenCalled();
  });

  it("TC-UI-08: Esc closes the component through the done callback", async () => {
    const harness = createHarness();
    const { component, done } = await harness.open();
    component.handleInput(KEY.escape);
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(undefined);
    expect(harness.getSaveConfig()).not.toHaveBeenCalled();
  });
});

describe("settings save behavior and rendering (TC-UI-09 ~ TC-UI-11)", () => {
  it("TC-UI-09: successful save updates local display and clears previous error", async () => {
    const harness = createHarness();
    const saveConfig = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValueOnce(undefined);
    harness.setSaveConfig(saveConfig);
    const { component, tui } = await harness.open();

    component.handleInput(KEY.right);
    await flushMicrotasks();
    expect(component.render(120).join("\n")).toContain("Failed to save handoff settings: disk full");
    expect(component.render(120).join("\n")).toContain("<accent>true</accent>");
    expect(tui.requestRender).toHaveBeenCalled();

    const rendersBefore = tui.requestRender.mock.calls.length;
    component.handleInput(KEY.right);
    await flushMicrotasks();
    expect(saveConfig).toHaveBeenLastCalledWith({ auto: false, threshold: 0.9 });
    const rendered = component.render(120).join("\n");
    expect(rendered).toContain("<accent>false</accent>");
    expect(rendered).not.toContain("Failed to save handoff settings");
    expect(tui.requestRender.mock.calls.length).toBeGreaterThan(rendersBefore);
  });

  it("TC-UI-10: failed save keeps old value and shows the error in the screen", async () => {
    const harness = createHarness();
    const syncError = new Error("read only");
    harness.setSaveConfig(
      vi.fn(() => {
        throw syncError;
      }),
    );
    const { component, tui } = await harness.open();

    component.handleInput(KEY.down);
    component.handleInput(KEY.right);
    let rendered = component.render(120).join("\n");
    expect(rendered).toContain("<muted>true</muted>");
    expect(rendered).toContain("<accent>90%</accent>");
    expect(rendered).toContain("Failed to save handoff settings: read only");
    expect(tui.requestRender).toHaveBeenCalled();

    const asyncHarness = createHarness();
    asyncHarness.setSaveConfig(vi.fn(() => Promise.reject(new Error("async failure"))));
    const asyncOpened = await asyncHarness.open();
    asyncOpened.component.handleInput(KEY.down);
    asyncOpened.component.handleInput(KEY.right);
    await flushMicrotasks();
    rendered = asyncOpened.component.render(120).join("\n");
    expect(rendered).toContain("<accent>90%</accent>");
    expect(rendered).toContain("Failed to save handoff settings: async failure");
  });

  it("TC-UI-11: renders themed, truncated lines and invalidates on state changes", async () => {
    const harness = createHarness();
    const { component, tui, theme } = await harness.open();

    const wideLines = component.render(120);
    expect(wideLines.length).toBeGreaterThan(3);
    const joined = wideLines.join("\n");
    expect(joined).toContain("Auto-Handoff");
    expect(joined).toContain("auto");
    expect(joined).toContain("true");
    expect(joined).toContain("threshold");
    expect(joined).toContain("90%");
    expect(joined).toContain("Esc close");
    expect(joined).toContain("Up/Down select");
    expect(joined).toContain("Left/Right change");
    expect(wideLines[0]).toBe("─".repeat(120));
    expect(wideLines[wideLines.length - 1]).toBe("─".repeat(120));
    expect(theme.fg).toHaveBeenCalledWith("border", expect.any(String));
    expect(theme.bold).toHaveBeenCalled();

    const firstRender = component.render(34);
    expect(firstRender[0]).toBe("─".repeat(34));
    expect(firstRender[firstRender.length - 1]).toBe("─".repeat(34));
    for (const line of firstRender) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(34);
    }
    expect(component.render(34)).toBe(firstRender);

    component.handleInput(KEY.right);
    expect(tui.requestRender).toHaveBeenCalledTimes(1);
    const secondRender = component.render(120);
    expect(secondRender).not.toBe(firstRender);
    expect(secondRender.join("\n")).toContain("false");

    harness.setSaveConfig(
      vi.fn(() => {
        throw new Error("a very long error message that should be truncated by the ui width");
      }),
    );
    component.handleInput(KEY.right);
    const narrow = component.render(30);
    expect(narrow[0]).toBe("─".repeat(30));
    expect(narrow[narrow.length - 1]).toBe("─".repeat(30));
    for (const line of narrow) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(30);
    }
    expect(narrow.join("\n")).toContain("...");
    expect(tui.requestRender).toHaveBeenCalledTimes(2);
  });
});
