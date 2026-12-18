import { spawn, type ChildProcess } from "node:child_process";
import type { E2EEnvironment } from "./helpers.ts";
import { SOURCE_EXTENSION } from "./helpers.ts";

export interface RpcStartOptions {
  extensions?: string[];
  args?: string[];
  prompt?: string;
  timeoutMs?: number;
}

export class PiRpcProcess {
  readonly events: any[] = [];
  stderr = "";
  private child: ChildProcess;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<
    string,
    { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(env: E2EEnvironment, options: RpcStartOptions = {}) {
    const args = [
      "--mode",
      "rpc",
      "--provider",
      "mock",
      "--model",
      "mock-model",
      "--agent-dir",
      env.agentDir,
      "--no-extensions",
      "--no-context-files",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--offline",
      "--thinking",
      "off",
    ];
    for (const extension of options.extensions ?? [SOURCE_EXTENSION]) {
      args.push("--extension", extension);
    }
    args.push(...(options.args ?? []));

    this.child = spawn(process.env.PI_BIN ?? "pi", args, {
      cwd: env.cwd,
      env: env.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout?.setEncoding("utf8");
    this.child.stderr?.setEncoding("utf8");
    this.child.stdout?.on("data", (chunk: string) => this.handleData(chunk));
    this.child.stderr?.on("data", (chunk: string) => {
      this.stderr += chunk;
    });
    this.child.once("exit", (code, signal) => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error(`Pi RPC exited (code=${code} signal=${signal}). Stderr: ${this.stderr}`));
      }
      this.pending.clear();
    });
  }

  private handleData(chunk: string): void {
    this.buffer += chunk;
    for (let newline = this.buffer.indexOf("\n"); newline !== -1; newline = this.buffer.indexOf("\n")) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, "");
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim().length === 0) continue;
      let record: any;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      if (record.type === "response" && record.id && this.pending.has(record.id)) {
        const pending = this.pending.get(record.id)!;
        this.pending.delete(record.id);
        clearTimeout(pending.timer);
        if (record.success) pending.resolve(record);
        else pending.reject(new Error(record.error ?? `RPC command failed: ${record.command}`));
        continue;
      }
      this.events.push(record);
    }
  }

  async send(command: Record<string, unknown>, timeoutMs = 20_000): Promise<any> {
    const id = `rpc_${this.nextId++}`;
    const payload = `${JSON.stringify({ ...command, id })}\n`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for RPC response to ${command.type}. Stderr: ${this.stderr}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin?.write(payload);
    });
  }

  async prompt(message: string): Promise<string> {
    const response = await this.send({ type: "prompt", message });
    return response.data?.disposition;
  }

  async waitForCondition<T>(
    check: () => T | undefined | false,
    description: string,
    timeoutMs = 20_000,
  ): Promise<T> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const value = check();
      if (value) return value;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
    }
    throw new Error(
      `Timed out waiting for ${description}. Recent events: ${JSON.stringify(this.events.slice(-10))}`,
    );
  }

  async waitForEvent(
    predicate: (event: any) => boolean,
    description: string,
    startIndex = 0,
    timeoutMs = 20_000,
  ): Promise<any> {
    return await this.waitForCondition(
      () => this.events.slice(startIndex).find(predicate),
      description,
      timeoutMs,
    );
  }

  async getEntries(): Promise<{ entries: any[]; leafId: string | null }> {
    const response = await this.send({ type: "get_entries" });
    return response.data;
  }

  async getMessages(): Promise<any[]> {
    const response = await this.send({ type: "get_messages" });
    return response.data?.messages ?? [];
  }

  async getState(): Promise<any> {
    const response = await this.send({ type: "get_state" });
    return response.data;
  }

  async stop(): Promise<void> {
    if (this.child.exitCode !== null) return;
    this.child.stdin?.end();
    await new Promise<void>((resolveStop) => {
      const timer = setTimeout(() => {
        this.child.kill("SIGKILL");
        resolveStop();
      }, 2000);
      this.child.once("exit", () => {
        clearTimeout(timer);
        resolveStop();
      });
    });
  }
}
