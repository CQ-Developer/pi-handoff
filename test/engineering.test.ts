import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");

function readJson(path: string): any {
  return JSON.parse(readFileSync(join(ROOT, path), "utf8"));
}

describe("TC-ENG-01 engineering skeleton manifest", () => {
  it("declares Pi package metadata, peer/dev dependencies, and scripts", () => {
    const pkg = readJson("package.json");
    expect(pkg.name).toBe("@chen_hu_hu/pi-handoff");
    expect(pkg.type).toBe("module");
    expect(pkg.pi?.extensions).toEqual(["./src/index.ts"]);
    expect(pkg.keywords).toContain("pi-package");

    const hostPackages = [
      "@earendil-works/pi-coding-agent",
      "@earendil-works/pi-ai",
      "@earendil-works/pi-agent-core",
      "@earendil-works/pi-tui",
      "typebox",
    ];
    expect(Object.keys(pkg.peerDependencies).sort()).toEqual([...hostPackages].sort());
    for (const name of hostPackages) {
      expect(pkg.peerDependencies[name]).toBe("*");
    }
    expect(pkg.dependencies).toBeUndefined();

    const devDependencies = [
      "@eslint/js",
      "@types/node",
      "eslint",
      "prettier",
      "typescript",
      "typescript-eslint",
      "vitest",
    ];
    for (const name of devDependencies) {
      expect(pkg.devDependencies[name]).toBeTruthy();
    }

    const scripts = ["typecheck", "test", "lint", "format", "format:check", "check"];
    for (const name of scripts) {
      expect(typeof pkg.scripts[name]).toBe("string");
    }
    expect(pkg.scripts.typecheck).toBe("tsc --noEmit");
    expect(pkg.scripts.lint).toBe("eslint .");
    expect(pkg.scripts.test).toBe("vitest run");
  });

  it("contains the engineering configuration and module skeletons", () => {
    const files = [
      "tsconfig.json",
      "vitest.config.ts",
      "eslint.config.js",
      ".prettierrc.json",
      ".prettierignore",
      "src/index.ts",
      "src/config.ts",
      "src/summary-tool.ts",
      "src/providers.ts",
      "src/session-transfer.ts",
      "src/settings-ui.ts",
      "src/handoff-controller.ts",
      "src/summary-file.ts",
    ];
    for (const file of files) {
      expect(existsSync(join(ROOT, file)), file).toBe(true);
    }
    expect(JSON.parse(readFileSync(join(ROOT, "tsconfig.json"), "utf8")).compilerOptions.strict).toBe(true);
    expect(JSON.parse(readFileSync(join(ROOT, "tsconfig.json"), "utf8")).compilerOptions.noEmit).toBe(true);
  });
});
