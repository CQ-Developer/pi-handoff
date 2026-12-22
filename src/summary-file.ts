import { randomBytes } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readlinkSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from "node:fs";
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

const MAX_SYMLINK_HOPS = 40;

interface ResolvedTarget {
  finalPath: string;
  stats: Stats | undefined;
  hadSymlink: boolean;
}

function resolveFinalTarget(filePath: string): ResolvedTarget {
  let current = filePath;
  let hadSymlink = false;
  let hops = 0;

  while (true) {
    let stats: Stats;
    try {
      stats = lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { finalPath: current, stats: undefined, hadSymlink };
      }
      throw error;
    }

    if (!stats.isSymbolicLink()) return { finalPath: current, stats, hadSymlink };

    if (hops >= MAX_SYMLINK_HOPS) throw new Error("symbolic link cycle detected");
    hops += 1;
    hadSymlink = true;
    const linkTarget = readlinkSync(current);
    current = isAbsolute(linkTarget) ? linkTarget : resolve(dirname(current), linkTarget);
  }
}

function validateFinalTarget(resolved: ResolvedTarget): void {
  if (resolved.stats === undefined) return;
  if (resolved.stats.isDirectory()) throw new Error("target is a directory");
  if (!resolved.stats.isFile()) throw new Error("target is not a regular file");
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatWriteError(filePath: string, resolved: ResolvedTarget | undefined, reason: string): string {
  const targetInfo =
    resolved?.hadSymlink && resolved.finalPath !== filePath ? ` (target: "${resolved.finalPath}")` : "";
  return `Failed to write handoff summary to "${filePath}"${targetInfo}: ${reason}`;
}

export function writeHandoffSummaryFile(filePath: string, summary: string): void {
  let resolved: ResolvedTarget | undefined;
  try {
    resolved = resolveFinalTarget(filePath);
    validateFinalTarget(resolved);
    const finalPath = resolved.finalPath;
    mkdirSync(dirname(finalPath), { recursive: true });
    const mode = resolved.stats === undefined ? undefined : resolved.stats.mode & 0o7777;
    const tempPath = join(
      dirname(finalPath),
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
      renameSync(tempPath, finalPath);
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
  } catch (error) {
    throw new Error(formatWriteError(filePath, resolved, reasonOf(error)), { cause: error });
  }
}
