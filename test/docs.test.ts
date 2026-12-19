import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

function read(path: string): string {
  return readFileSync(join(ROOT, path), "utf8");
}

describe("T09 documentation consistency", () => {
  it("README covers installation, compaction precondition, commands, paths, and reload behavior", () => {
    const readme = read("README.md");
    expect(readme).toContain("pi install");
    expect(readme).toContain("git:");
    expect(readme).toContain("npm:@chen_hu_hu/pi-handoff");
    expect(readme).toContain("./pi-handoff");
    expect(readme).toContain("compaction.enabled: false");
    expect(readme).toContain("/handoff");
    expect(readme).toContain("/handoff-settings");
    expect(readme).toContain("~/.pi/agent/pi-handoff/handoff.json");
    expect(readme).toContain("~/.pi/agent/pi-handoff/handoff.md");
    expect(readme).toContain(".pi/pi-handoff/handoff.md");
    expect(readme).toContain("/reload");
    expect(readme).toContain("Left");
    expect(readme).toContain("Right");
    expect(readme).toContain("Esc");
    expect(readme).toContain("0.7");
    expect(readme).toContain("0.95");
  });

  it("design document matches implemented modules and has no unresolved discussion placeholders", () => {
    const design = read(".doc/design.md");
    expect(design).not.toContain("待讨论");
    for (const symbol of [
      "HandoffController",
      "loadHandoffSettings",
      "writeHandoffConfig",
      "createHandoffSummaryTool",
      "forceSummaryToolChoice",
      "captureTransferState",
      "restoreTransferState",
      "completeTransferToNewSession",
      "rollbackFailedSummary",
      "registerHandoffSettingsCommand",
      "filterTransferableTools",
      "buildNewSessionMessagePlan",
      "formatRollbackText",
      "resolveSettingsKeyAction",
    ]) {
      expect(design, symbol).toContain(symbol);
    }
    expect(design).toContain("settings-ui.test.ts");
    expect(design).toContain("index.test.ts");
  });

  it("release metadata and workflows are present", () => {
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.name).toBe("@chen_hu_hu/pi-handoff");
    expect(pkg.publishConfig?.access).toBe("public");
    expect(pkg.files).toContain("src");
    expect(read("LICENSE")).toContain("MIT License");
    expect(read("CHANGELOG.md")).toContain("## [0.1.0]");
    expect(read(".github/workflows/release.yml")).toContain("npm publish --access public --provenance");
    expect(read(".github/workflows/release.yml")).toContain("@chen_hu_hu/pi-handoff");
    expect(read(".github/workflows/ci.yml")).toContain("branches:\n      - main");
  });

  it("feature document paths and defaults match implementation", () => {
    const feature = read(".doc/feature.md");
    const config = read("src/config.ts");
    expect(feature).toContain("~/.pi/agent/pi-handoff/handoff.json");
    expect(feature).toContain(".pi/pi-handoff/handoff.md");
    expect(feature).toContain("~/.pi/agent/pi-handoff/handoff.md");
    expect(config).toContain("auto: true");
    expect(config).toContain("threshold: 0.9");
    expect(config).toContain("MIN_THRESHOLD = 0.7");
    expect(config).toContain("MAX_THRESHOLD = 0.95");
  });
});
