import { describe, expect, it } from "vitest";
import { parseHandoffFileArg } from "../src/summary-file.ts";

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
