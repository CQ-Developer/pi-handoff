import { spawnSync } from "node:child_process";

export interface TmuxSessionOptions {
  socket: string;
  name: string;
  command: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  width?: number;
  height?: number;
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function hasTmux(): boolean {
  const result = spawnSync("tmux", ["-V"], { encoding: "utf8" });
  return result.status === 0;
}

export function startTmuxSession(options: TmuxSessionOptions): void {
  const command = options.command.map(shellQuote).join(" ");
  const result = spawnSync(
    "tmux",
    [
      "-L",
      options.socket,
      "-f",
      "/dev/null",
      "new-session",
      "-d",
      "-x",
      String(options.width ?? 100),
      "-y",
      String(options.height ?? 30),
      "-s",
      options.name,
      "-c",
      options.cwd,
      command,
    ],
    { env: options.env, encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`tmux new-session failed: ${result.stderr || result.stdout}`);
  }
}

export function tmuxSendKeys(socket: string, name: string, ...keys: string[]): void {
  const result = spawnSync("tmux", ["-L", socket, "send-keys", "-t", name, ...keys], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`tmux send-keys failed: ${result.stderr || result.stdout}`);
  }
}

export function tmuxSendText(socket: string, name: string, text: string): void {
  const result = spawnSync("tmux", ["-L", socket, "send-keys", "-t", name, "-l", text], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`tmux send-keys -l failed: ${result.stderr || result.stdout}`);
  }
}

export function tmuxCapturePane(socket: string, name: string): string {
  const result = spawnSync("tmux", ["-L", socket, "capture-pane", "-p", "-t", name], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`tmux capture-pane failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

export function tmuxResizeWindow(socket: string, name: string, width: number, height: number): void {
  const result = spawnSync(
    "tmux",
    ["-L", socket, "resize-window", "-t", name, "-x", String(width), "-y", String(height)],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`tmux resize-window failed: ${result.stderr || result.stdout}`);
  }
}

export function tmuxKillServer(socket: string): void {
  spawnSync("tmux", ["-L", socket, "kill-server"], { encoding: "utf8" });
}

export async function waitForPane(
  socket: string,
  name: string,
  predicate: (pane: string) => boolean,
  description: string,
  timeoutMs = 15_000,
): Promise<string> {
  const start = Date.now();
  let pane = "";
  while (Date.now() - start < timeoutMs) {
    pane = tmuxCapturePane(socket, name);
    if (predicate(pane)) return pane;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error(`Timed out waiting for ${description}. Last pane:\n${pane}`);
}
