import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseHandoffFileArg, resolveHandoffFilePath, writeHandoffSummaryFile } from "../src/summary-file.ts";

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
    expect(resolveHandoffFilePath("~/handoffs/out.md", cwd, homeDir)).toBe("/home/tester/handoffs/out.md");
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

  it("TC-FILE-WRITE-06: follows a multi-level symlink and preserves the link", () => {
    const realDir = join(root, "real");
    const linkDir = join(root, "links");
    mkdirSync(realDir, { recursive: true });
    mkdirSync(linkDir, { recursive: true });
    const realTarget = join(realDir, "out.md");
    writeFileSync(realTarget, "old", "utf8");
    const middle = join(linkDir, "middle");
    const outer = join(linkDir, "outer");
    symlinkSync("../real/out.md", middle);
    symlinkSync("middle", outer);

    writeHandoffSummaryFile(outer, "through link");

    expect(readFileSync(realTarget, "utf8")).toBe("through link");
    expect(readFileSync(outer, "utf8")).toBe("through link");
    expect(lstatSync(outer).isSymbolicLink()).toBe(true);
    expect(readlinkSync(outer)).toBe("middle");
    expect(lstatSync(middle).isSymbolicLink()).toBe(true);
    expect(readlinkSync(middle)).toBe("../real/out.md");
    expect(readdirSync(realDir).filter((name) => name.startsWith(".handoff-"))).toEqual([]);
  });

  it("TC-FILE-WRITE-07: rejects a directory target without modifying it", () => {
    const target = join(root, "target-dir");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "keep.txt"), "keep", "utf8");

    expect(() => writeHandoffSummaryFile(target, "nope")).toThrow(/target is a directory/);
    expect(readdirSync(target)).toEqual(["keep.txt"]);
    expect(readFileSync(join(target, "keep.txt"), "utf8")).toBe("keep");
    expect(readdirSync(root).filter((name) => name.startsWith(".handoff-"))).toEqual([]);
  });

  it("TC-FILE-WRITE-08: rejects a FIFO target without blocking or damaging it", () => {
    if (process.platform === "win32") return;
    const target = join(root, "pipe.fifo");
    const result = spawnSync("mkfifo", [target]);
    if (result.status !== 0) return;

    expect(() => writeHandoffSummaryFile(target, "nope")).toThrow(/target is not a regular file/);
    expect(lstatSync(target).isFIFO()).toBe(true);
    expect(readdirSync(root).filter((name) => name.startsWith(".handoff-"))).toEqual([]);
  });

  it("TC-FILE-WRITE-09: fails when a parent path component is a regular file", () => {
    const blocker = join(root, "blocker");
    writeFileSync(blocker, "blocker", "utf8");
    const target = join(blocker, "out.md");

    expect(() => writeHandoffSummaryFile(target, "nope")).toThrow(/Failed to write handoff summary/);
    expect(readFileSync(blocker, "utf8")).toBe("blocker");
    expect(readdirSync(root).filter((name) => name.startsWith(".handoff-"))).toEqual([]);
  });

  it("TC-FILE-WRITE-10: includes resolved path, final target, and reason in errors", () => {
    const dirTarget = join(root, "dir-target");
    mkdirSync(dirTarget);
    let directoryError: Error | undefined;
    try {
      writeHandoffSummaryFile(dirTarget, "nope");
    } catch (error) {
      directoryError = error as Error;
    }
    expect(directoryError?.message).toBe(
      `Failed to write handoff summary to "${dirTarget}": target is a directory`,
    );

    const link = join(root, "link-to-dir");
    symlinkSync(dirTarget, link);
    expect(() => writeHandoffSummaryFile(link, "nope")).toThrow(
      `Failed to write handoff summary to "${link}" (target: "${dirTarget}"): target is a directory`,
    );

    const blocker = join(root, "blocker-file");
    writeFileSync(blocker, "x", "utf8");
    const blockedTarget = join(blocker, "out.md");
    expect(() => writeHandoffSummaryFile(blockedTarget, "nope")).toThrow(
      new RegExp(
        `Failed to write handoff summary to "${blockedTarget.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}": .+`,
      ),
    );
  });

  it("TC-FILE-WRITE-12: creates the final target of a dangling symlink and preserves the link", () => {
    const linkDir = join(root, "dangling-links");
    mkdirSync(linkDir, { recursive: true });
    const finalTarget = join(root, "created", "nested", "out.md");
    const middle = join(linkDir, "middle");
    const outer = join(linkDir, "outer");
    symlinkSync("../created/nested/out.md", middle);
    symlinkSync("middle", outer);

    writeHandoffSummaryFile(outer, "created through dangling link");

    expect(readFileSync(finalTarget, "utf8")).toBe("created through dangling link");
    expect(readFileSync(outer, "utf8")).toBe("created through dangling link");
    expect(lstatSync(outer).isSymbolicLink()).toBe(true);
    expect(readlinkSync(outer)).toBe("middle");
    expect(lstatSync(middle).isSymbolicLink()).toBe(true);
    expect(readlinkSync(middle)).toBe("../created/nested/out.md");
    expect(readdirSync(dirname(finalTarget)).filter((name) => name.startsWith(".handoff-"))).toEqual([]);
  });

  it("TC-FILE-WRITE-13: rejects a symlink cycle without touching files", () => {
    const first = join(root, "cycle-a");
    const second = join(root, "cycle-b");
    symlinkSync("cycle-b", first);
    symlinkSync("cycle-a", second);

    expect(() => writeHandoffSummaryFile(first, "nope")).toThrow(
      new RegExp(
        `Failed to write handoff summary to "${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}": symbolic link cycle detected`,
      ),
    );
    expect(lstatSync(first).isSymbolicLink()).toBe(true);
    expect(lstatSync(second).isSymbolicLink()).toBe(true);
    expect(readdirSync(root).filter((name) => name.startsWith(".handoff-"))).toEqual([]);
  });
});
