import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  parseHandoffFileArg,
  resolveHandoffFilePath,
  writeHandoffSummaryFile,
} from "../src/summary-file.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pi-handoff-summary-file-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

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

describe("writeHandoffSummaryFile (TC-FILE-WRITE)", () => {
  it("TC-FILE-WRITE-01: recursively creates missing parent directories", () => {
    const target = join(root, "notes", "nested", "deep", "out.md");
    writeHandoffSummaryFile(target, "hello");
    expect(readFileSync(target, "utf8")).toBe("hello");
  });

  it("TC-FILE-WRITE-02: creates a new target file", () => {
    const target = join(root, "out.md");
    expect(existsSync(target)).toBe(false);
    writeHandoffSummaryFile(target, "content");
    expect(readFileSync(target, "utf8")).toBe("content");
  });

  it("TC-FILE-WRITE-03: writes summary bytes verbatim", () => {
    const target = join(root, "raw.md");
    const summary = "  leading and trailing whitespace\n\nline two\n空行与 Unicode ✅  \n";
    writeHandoffSummaryFile(target, summary);
    expect(readFileSync(target)).toEqual(Buffer.from(summary, "utf8"));
  });

  it("TC-FILE-WRITE-04: does not add or remove trailing newlines", () => {
    const withoutNewline = join(root, "without.md");
    writeHandoffSummaryFile(withoutNewline, "no newline");
    expect(readFileSync(withoutNewline, "utf8")).toBe("no newline");

    const withNewline = join(root, "with.md");
    writeHandoffSummaryFile(withNewline, "with newline\n");
    expect(readFileSync(withNewline, "utf8")).toBe("with newline\n");
  });

  it("TC-FILE-WRITE-05: atomically replaces an existing file with shorter content", () => {
    const dir = join(root, "out");
    mkdirSync(dir, { recursive: true });
    const target = join(dir, "out.md");
    writeFileSync(target, "a much longer previous handover document", "utf8");

    writeHandoffSummaryFile(target, "new");

    expect(readFileSync(target, "utf8")).toBe("new");
    expect(readdirSync(dir).filter((name) => name.startsWith(".handoff-"))).toEqual([]);
  });

  it("TC-FILE-WRITE-11: keeps an existing file intact when writing fails", () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const dir = join(root, "locked");
    mkdirSync(dir, { recursive: true });
    const target = join(dir, "existing.md");
    writeFileSync(target, "old content", "utf8");
    chmodSync(dir, 0o500);
    try {
      expect(() => writeHandoffSummaryFile(target, "new content")).toThrow();
      expect(readFileSync(target, "utf8")).toBe("old content");
      expect(readdirSync(dir).filter((name) => name.startsWith(".handoff-"))).toEqual([]);
    } finally {
      chmodSync(dir, 0o700);
    }
  });

  it("TC-FILE-WRITE-14: preserves an existing file's permission bits", () => {
    if (process.platform === "win32") return;
    const target = join(root, "mode.md");
    writeFileSync(target, "old", "utf8");
    chmodSync(target, 0o640);

    writeHandoffSummaryFile(target, "new");

    expect(readFileSync(target, "utf8")).toBe("new");
    expect(statSync(target).mode & 0o7777).toBe(0o640);
    expect(readdirSync(dirname(target)).filter((name) => name.startsWith(".handoff-"))).toEqual([]);
  });
});
