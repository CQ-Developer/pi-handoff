import { randomBytes } from "node:crypto";
import { closeSync, fchmodSync, mkdirSync, openSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export function parseHandoffFileArg(args: string): string | undefined {
  const trimmed = args.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function resolveHandoffFilePath(file: string, cwd: string, homeDir = homedir()): string {
  if (file === "~") return resolve(homeDir);
  if (file.startsWith("~/")) return resolve(homeDir, file.slice(2));
  if (isAbsolute(file)) return file;
  return resolve(cwd, file);
}

function existingFileMode(filePath: string): number | undefined {
  try {
    return statSync(filePath).mode & 0o7777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function writeHandoffSummaryFile(filePath: string, summary: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const mode = existingFileMode(filePath);
  const tempPath = join(
    dirname(filePath),
    `.handoff-${process.pid}-${randomBytes(6).toString("hex")}.tmp`,
  );

  let fd: number | undefined;
  let tempExists = false;
  try {
    fd = openSync(tempPath, "wx", 0o666);
    tempExists = true;
    if (mode !== undefined) fchmodSync(fd, mode);
    writeFileSync(fd, summary, { encoding: "utf8" });
    closeSync(fd);
    fd = undefined;
    renameSync(tempPath, filePath);
    tempExists = false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Best-effort cleanup; the original failure is more important.
      }
    }
    if (tempExists) {
      try {
        unlinkSync(tempPath);
      } catch {
        // Best-effort cleanup; the original failure is more important.
      }
    }
  }
}
