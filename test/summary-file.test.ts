import { describe, expect, it } from "vitest";
import { parseHandoffFileArg, resolveHandoffFilePath } from "../src/summary-file.ts";

describe("parseHandoffFileArg (TC-FILE-ARG)", () => {
  it("TC-FILE-ARG-01: treats an empty string as no file argument", () => {
    expect(parseHandoffFileArg("")).toBeUndefined();
  });

  it("TC-FILE-ARG-02: treats whitespace-only input as no file argument", () => {
    expect(parseHandoffFileArg("   \t\n  ")).toBeUndefined();
  });

  it("TC-FILE-ARG-03: trims leading and trailing whitespace", () => {
    expect(parseHandoffFileArg("  notes/a.md  ")).toBe("notes/a.md");
    expect(parseHandoffFileArg("\n\t notes/a.md \t\n")).toBe("notes/a.md");
  });

  it("TC-FILE-ARG-04: keeps internal spaces as a single path", () => {
    expect(parseHandoffFileArg("notes dir/my hand.md")).toBe("notes dir/my hand.md");
  });

  it("TC-FILE-ARG-05: preserves quotes literally", () => {
    expect(parseHandoffFileArg('"notes/a.md"')).toBe('"notes/a.md"');
    expect(parseHandoffFileArg("'notes/a.md'")).toBe("'notes/a.md'");
  });
});

describe("resolveHandoffFilePath (TC-FILE-PATH)", () => {
  const cwd = "/workspace/project";
  const homeDir = "/home/tester";

  it("TC-FILE-PATH-01: uses an absolute path as-is", () => {
    expect(resolveHandoffFilePath("/tmp/nested/out.md", cwd, homeDir)).toBe("/tmp/nested/out.md");
  });

  it("TC-FILE-PATH-02: resolves a relative path against cwd", () => {
    expect(resolveHandoffFilePath("notes/sub/out.md", cwd, homeDir)).toBe(
      "/workspace/project/notes/sub/out.md",
    );
    expect(resolveHandoffFilePath("../outside.md", cwd, homeDir)).toBe("/workspace/outside.md");
  });

  it("TC-FILE-PATH-03: expands ~/ against homeDir", () => {
    expect(resolveHandoffFilePath("~/handoffs/out.md", cwd, homeDir)).toBe(
      "/home/tester/handoffs/out.md",
    );
  });

  it("TC-FILE-PATH-04: expands bare ~ to homeDir", () => {
    expect(resolveHandoffFilePath("~", cwd, homeDir)).toBe("/home/tester");
  });
});
