import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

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
