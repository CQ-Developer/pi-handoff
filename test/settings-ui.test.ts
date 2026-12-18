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
  ctrlUp: "\x1b[1;5A",
  ctrlDown: "\x1b[1;5B",
};

function createFakeTheme() {
  const fg = vi.fn((color: string, text: string) => `<${color}>${text}</${color}>`);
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

  it("TC-UI-03: steps and clamps thresholds and detects boundary no-ops", () => {
    expect(adjustThreshold(0.9, 0.01)).toBe(0.91);
    expect(adjustThreshold(0.9, -0.01)).toBe(0.89);
    expect(adjustThreshold(0.9, 0.1)).toBe(0.95);
    expect(adjustThreshold(0.9, -0.1)).toBe(0.8);
    expect(adjustThreshold(0.7, -0.1)).toBe(0.7);
    expect(adjustThreshold(0.95, 0.1)).toBe(0.95);

    const base = { auto: true, threshold: 0.9 };
    expect(resolveSettingsKeyAction(base, KEY.up)).toEqual({
      type: "update",
      config: { auto: true, threshold: 0.91 },
    });
    expect(resolveSettingsKeyAction(base, KEY.down)).toEqual({
      type: "update",
      config: { auto: true, threshold: 0.89 },
    });
    expect(resolveSettingsKeyAction(base, KEY.ctrlUp)).toEqual({
      type: "update",
      config: { auto: true, threshold: 0.95 },
    });
    expect(resolveSettingsKeyAction(base, KEY.ctrlDown)).toEqual({
      type: "update",
      config: { auto: true, threshold: 0.8 },
    });
    expect(resolveSettingsKeyAction({ auto: true, threshold: 0.95 }, KEY.up)).toEqual({ type: "none" });
    expect(resolveSettingsKeyAction({ auto: true, threshold: 0.95 }, KEY.ctrlUp)).toEqual({
      type: "none",
    });
    expect(resolveSettingsKeyAction({ auto: true, threshold: 0.7 }, KEY.down)).toEqual({ type: "none" });
    expect(resolveSettingsKeyAction({ auto: true, threshold: 0.7 }, KEY.ctrlDown)).toEqual({
      type: "none",
    });
    expect(resolveSettingsKeyAction(base, "x")).toEqual({ type: "none" });
    expect(resolveSettingsKeyAction(base, KEY.escape)).toEqual({ type: "close" });
  });
});

describe("settings component interactions (TC-UI-04 ~ TC-UI-08)", () => {
  it("TC-UI-04: Tab toggles auto and calls saveConfig", async () => {
    const harness = createHarness();
    const { component } = await harness.open();

    component.handleInput(KEY.tab);
    expect(harness.getSaveConfig()).toHaveBeenCalledTimes(1);
    expect(harness.getSaveConfig()).toHaveBeenCalledWith({ auto: false, threshold: 0.9 });
    expect(harness.getConfig()).toEqual({ auto: false, threshold: 0.9 });

    component.handleInput(KEY.tab);
    expect(harness.getSaveConfig()).toHaveBeenLastCalledWith({ auto: true, threshold: 0.9 });
  });

  it("TC-UI-05: Up/Down adjust threshold by 1% and call saveConfig", async () => {
    const harness = createHarness();
    const { component } = await harness.open();

    component.handleInput(KEY.up);
    expect(harness.getSaveConfig()).toHaveBeenLastCalledWith({ auto: true, threshold: 0.91 });

    component.handleInput(KEY.down);
    expect(harness.getSaveConfig()).toHaveBeenLastCalledWith({ auto: true, threshold: 0.9 });
  });

  it("TC-UI-06: Ctrl-Up/Ctrl-Down adjust threshold by 10% and call saveConfig", async () => {
    const harness = createHarness();
    const { component } = await harness.open();

    component.handleInput(KEY.ctrlDown);
    expect(harness.getSaveConfig()).toHaveBeenLastCalledWith({ auto: true, threshold: 0.8 });

    component.handleInput(KEY.ctrlUp);
    expect(harness.getSaveConfig()).toHaveBeenLastCalledWith({ auto: true, threshold: 0.9 });
  });

  it("TC-UI-07: presses at the boundaries do not change or call saveConfig", async () => {
    const harness = createHarness({ auto: true, threshold: 0.95 });
    const { component } = await harness.open();

    component.handleInput(KEY.up);
    component.handleInput(KEY.ctrlUp);
    expect(harness.getSaveConfig()).not.toHaveBeenCalled();

    harness.setConfig({ auto: true, threshold: 0.7 });
    const lowHarness = createHarness({ auto: true, threshold: 0.7 });
    const low = await lowHarness.open();
    low.component.handleInput(KEY.down);
    low.component.handleInput(KEY.ctrlDown);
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

    component.handleInput(KEY.tab);
    await flushMicrotasks();
    expect(component.render(120).join("\n")).toContain("Failed to save handoff settings: disk full");
    expect(component.render(120).join("\n")).toContain("<accent>true</accent>");
    expect(tui.requestRender).toHaveBeenCalled();

    const rendersBefore = tui.requestRender.mock.calls.length;
    component.handleInput(KEY.tab);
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

    component.handleInput(KEY.up);
    let rendered = component.render(120).join("\n");
    expect(rendered).toContain("<accent>true</accent>");
    expect(rendered).toContain("<muted>90%</muted>");
    expect(rendered).toContain("Failed to save handoff settings: read only");
    expect(tui.requestRender).toHaveBeenCalled();

    const asyncHarness = createHarness();
    asyncHarness.setSaveConfig(vi.fn(() => Promise.reject(new Error("async failure"))));
    const asyncOpened = await asyncHarness.open();
    asyncOpened.component.handleInput(KEY.ctrlUp);
    await flushMicrotasks();
    rendered = asyncOpened.component.render(120).join("\n");
    expect(rendered).toContain("<muted>90%</muted>");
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
    expect(theme.fg).toHaveBeenCalled();
    expect(theme.bold).toHaveBeenCalled();

    const firstRender = component.render(34);
    for (const line of firstRender) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(34);
    }
    expect(component.render(34)).toBe(firstRender);

    component.handleInput(KEY.tab);
    expect(tui.requestRender).toHaveBeenCalledTimes(1);
    const secondRender = component.render(120);
    expect(secondRender).not.toBe(firstRender);
    expect(secondRender.join("\n")).toContain("false");

    harness.setSaveConfig(
      vi.fn(() => {
        throw new Error("a very long error message that should be truncated by the ui width");
      }),
    );
    component.handleInput(KEY.tab);
    const narrow = component.render(30);
    for (const line of narrow) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(30);
    }
    expect(narrow.join("\n")).toContain("...");
    expect(tui.requestRender).toHaveBeenCalledTimes(2);
  });
});
