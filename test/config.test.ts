import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_HANDOFF_CONFIG,
  SYSTEM_SUMMARY_PROMPT,
  clampThreshold,
  loadHandoffSettings,
  writeHandoffConfig,
} from "../src/config.ts";

let root: string;
let agentDir: string;
let cwd: string;
let originalAgentDir: string | undefined;

function configPath(): string {
  return join(agentDir, "pi-handoff", "handoff.json");
}

function globalPromptPath(): string {
  return join(agentDir, "pi-handoff", "handoff.md");
}

function projectPromptPath(): string {
  return join(cwd, ".pi", "pi-handoff", "handoff.md");
}

function writeFile(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content, "utf8");
}

function load(isProjectTrusted = true) {
  return loadHandoffSettings({ cwd, isProjectTrusted: () => isProjectTrusted });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pi-handoff-config-"));
  agentDir = join(root, "agent");
  cwd = join(root, "project");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  originalAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
});

afterEach(() => {
  if (originalAgentDir === undefined) {
    delete process.env.PI_CODING_AGENT_DIR;
  } else {
    process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  }
  rmSync(root, { recursive: true, force: true });
});

describe("config loading (TC-CFG-01 ~ TC-CFG-06)", () => {
  it("TC-CFG-01: missing handoff.json returns defaults without warnings", () => {
    const loaded = load();
    expect(loaded.config).toEqual({ auto: true, threshold: 0.9 });
    expect(loaded.warnings).toEqual([]);
  });

  it("TC-CFG-02: reads valid auto and threshold", () => {
    writeFile(configPath(), JSON.stringify({ auto: false, threshold: 0.8 }));
    const loaded = load();
    expect(loaded.config).toEqual({ auto: false, threshold: 0.8 });
    expect(loaded.warnings).toEqual([]);
  });

  it("TC-CFG-03: invalid JSON and unreadable config fall back to defaults with warnings", () => {
    writeFile(configPath(), "{ not json");
    let loaded = load();
    expect(loaded.config).toEqual(DEFAULT_HANDOFF_CONFIG);
    expect(loaded.warnings.length).toBeGreaterThan(0);

    rmSync(configPath());
    mkdirSync(configPath(), { recursive: true });
    loaded = load();
    expect(loaded.config).toEqual(DEFAULT_HANDOFF_CONFIG);
    expect(loaded.warnings.length).toBeGreaterThan(0);
  });

  it("TC-CFG-04: wrong field types and missing fields fall back per field with warnings", () => {
    writeFile(configPath(), JSON.stringify({ auto: "yes", threshold: "90" }));
    let loaded = load();
    expect(loaded.config).toEqual(DEFAULT_HANDOFF_CONFIG);
    expect(loaded.warnings).toHaveLength(2);

    writeFile(configPath(), JSON.stringify({ auto: false }));
    loaded = load();
    expect(loaded.config).toEqual({ auto: false, threshold: 0.9 });
    expect(loaded.warnings).toHaveLength(1);

    writeFile(configPath(), JSON.stringify({ auto: true, threshold: 0.8 }));
    loaded = load();
    expect(loaded.config).toEqual({ auto: true, threshold: 0.8 });
    expect(loaded.warnings).toEqual([]);
  });

  it("TC-CFG-05: ignores unknown fields without warnings", () => {
    writeFile(configPath(), JSON.stringify({ auto: true, threshold: 0.85, extra: "ignored" }));
    const loaded = load();
    expect(loaded.config).toEqual({ auto: true, threshold: 0.85 });
    expect(loaded.warnings).toEqual([]);
  });

  it("TC-CFG-06: clamps threshold values and clampThreshold boundaries", () => {
    writeFile(configPath(), JSON.stringify({ auto: true, threshold: 0.5 }));
    expect(load().config.threshold).toBe(0.7);

    writeFile(configPath(), JSON.stringify({ auto: true, threshold: 0.99 }));
    expect(load().config.threshold).toBe(0.95);

    writeFile(configPath(), JSON.stringify({ auto: true, threshold: 0.7 }));
    expect(load().config.threshold).toBe(0.7);

    writeFile(configPath(), JSON.stringify({ auto: true, threshold: 0.95 }));
    expect(load().config.threshold).toBe(0.95);

    expect(clampThreshold(0.5)).toBe(0.7);
    expect(clampThreshold(0.7)).toBe(0.7);
    expect(clampThreshold(0.9)).toBe(0.9);
    expect(clampThreshold(0.95)).toBe(0.95);
    expect(clampThreshold(0.99)).toBe(0.95);
  });
});

describe("summary prompt priority (TC-CFG-07 ~ TC-CFG-11)", () => {
  it("TC-CFG-07: trusted project uses project prompt when all candidates exist", () => {
    writeFile(projectPromptPath(), "project prompt");
    writeFile(globalPromptPath(), "global prompt");
    const loaded = load(true);
    expect(loaded.summaryPrompt).toBe("project prompt");
    expect(loaded.warnings).toEqual([]);
  });

  it("TC-CFG-08: untrusted project ignores project prompt and uses global prompt", () => {
    writeFile(projectPromptPath(), "project prompt");
    writeFile(globalPromptPath(), "global prompt");
    const loaded = load(false);
    expect(loaded.summaryPrompt).toBe("global prompt");
  });

  it("TC-CFG-09: missing or blank project prompt falls back to global prompt", () => {
    writeFile(globalPromptPath(), "global prompt");
    let loaded = load(true);
    expect(loaded.summaryPrompt).toBe("global prompt");

    writeFile(projectPromptPath(), "  \n\t\n");
    loaded = load(true);
    expect(loaded.summaryPrompt).toBe("global prompt");
  });

  it("TC-CFG-10: missing, blank, or unreadable prompts fall back to the system prompt", () => {
    let loaded = load(true);
    expect(loaded.summaryPrompt).toBe(SYSTEM_SUMMARY_PROMPT);
    expect(loaded.warnings).toEqual([]);

    writeFile(globalPromptPath(), " \n ");
    writeFile(projectPromptPath(), "\n\t");
    loaded = load(true);
    expect(loaded.summaryPrompt).toBe(SYSTEM_SUMMARY_PROMPT);

    rmSync(globalPromptPath());
    rmSync(projectPromptPath(), { force: true });
    mkdirSync(globalPromptPath(), { recursive: true });
    loaded = load(true);
    expect(loaded.summaryPrompt).toBe(SYSTEM_SUMMARY_PROMPT);
    expect(loaded.warnings.length).toBeGreaterThan(0);
  });

  it("TC-CFG-11: returns valid prompt content verbatim without trimming", () => {
    const content = "  \n# Handover\n\nKeep  spacing  and trailing newline\n\n";
    writeFile(projectPromptPath(), content);
    const loaded = load(true);
    expect(loaded.summaryPrompt).toBe(content);
  });
});

describe("config writing (TC-CFG-12)", () => {
  it("creates directories, writes complete JSON atomically, and can be read back", () => {
    writeHandoffConfig({ auto: false, threshold: 0.85 });
    const raw = readFileSync(configPath(), "utf8");
    expect(JSON.parse(raw)).toEqual({ auto: false, threshold: 0.85 });
    expect(raw.endsWith("\n")).toBe(true);

    const loaded = load();
    expect(loaded.config).toEqual({ auto: false, threshold: 0.85 });
    expect(loaded.warnings).toEqual([]);

    writeHandoffConfig({ auto: true, threshold: 0.7 });
    expect(JSON.parse(readFileSync(configPath(), "utf8"))).toEqual({ auto: true, threshold: 0.7 });

    // No temporary files are left behind after a successful write.
    const dirEntries = readdirSync(join(agentDir, "pi-handoff"));
    expect(dirEntries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("throws on write failure and does not leave temporary files", () => {
    writeFile(join(agentDir, "pi-handoff"), "not a directory");
    expect(() => writeHandoffConfig({ auto: true, threshold: 0.9 })).toThrow();

    rmSync(join(agentDir, "pi-handoff"), { force: true });
    mkdirSync(join(agentDir, "pi-handoff"), { recursive: true });
    mkdirSync(configPath(), { recursive: true });
    expect(() => writeHandoffConfig({ auto: true, threshold: 0.9 })).toThrow();
    const dirEntries = readdirSync(join(agentDir, "pi-handoff"));
    expect(dirEntries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});
