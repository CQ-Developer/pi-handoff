import { spawn, spawnSync, type SpawnOptions } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const SOURCE_EXTENSION = join(REPO_ROOT, "src/index.ts");

export interface MockToolCall {
  id?: string;
  name: string;
  arguments: Record<string, unknown> | string;
}

export interface MockResponse {
  text?: string;
  toolCalls?: MockToolCall[];
  finishReason?: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  status?: number;
  errorBody?: string;
  delayMs?: number;
}

export type MockHandler = (request: { body: any; index: number }) => MockResponse | Promise<MockResponse>;

export class MockModelServer {
  readonly requests: any[] = [];
  private queue: MockResponse[] = [];
  private handler: MockHandler | undefined;
  private server: Server | undefined;
  private port = 0;

  enqueue(...responses: MockResponse[]): void {
    this.queue.push(...responses);
  }

  setHandler(handler: MockHandler | undefined): void {
    this.handler = handler;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}/v1`;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolveListen) => {
      this.server!.listen(0, "127.0.0.1", () => resolveListen());
    });
    const address = this.server.address();
    if (!address || typeof address === "string") {
      throw new Error("Mock server did not bind to a TCP port");
    }
    this.port = address.port;
  }

  async close(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolveClose) => {
      this.server!.close(() => resolveClose());
    });
    this.server = undefined;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Not found" } }));
      return;
    }

    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      raw += chunk;
    });
    await new Promise<void>((resolveEnd) => {
      req.on("end", () => resolveEnd());
    });

    let body: any;
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid JSON" } }));
      return;
    }

    const index = this.requests.length;
    this.requests.push(body);
    const response = this.queue.shift() ?? (await this.handler?.({ body, index })) ?? { text: "ok" };

    if (response.status && response.status >= 400) {
      res.writeHead(response.status, { "content-type": "application/json" });
      res.end(response.errorBody ?? JSON.stringify({ error: { message: "Mock error" } }));
      return;
    }

    if (response.delayMs) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, response.delayMs));
    }

    if (res.writableEnded || res.destroyed) return;
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });

    const base = {
      id: `chatcmpl-mock-${index}`,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: body.model ?? "mock-model",
    };

    const writeChunk = (chunk: Record<string, unknown>) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      }
    };

    if (response.text !== undefined && response.text.length > 0) {
      writeChunk({
        ...base,
        choices: [{ index: 0, delta: { role: "assistant", content: response.text }, finish_reason: null }],
      });
    }

    if (response.toolCalls && response.toolCalls.length > 0) {
      writeChunk({
        ...base,
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              tool_calls: response.toolCalls.map((toolCall, toolIndex) => ({
                index: toolIndex,
                id: toolCall.id ?? `call_${index}_${toolIndex}`,
                type: "function",
                function: {
                  name: toolCall.name,
                  arguments:
                    typeof toolCall.arguments === "string"
                      ? toolCall.arguments
                      : JSON.stringify(toolCall.arguments),
                },
              })),
            },
            finish_reason: null,
          },
        ],
      });
    }

    const finishReason = response.finishReason ?? (response.toolCalls?.length ? "tool_calls" : "stop");
    const usage = {
      prompt_tokens: response.usage?.prompt_tokens ?? 10,
      completion_tokens: response.usage?.completion_tokens ?? 5,
      total_tokens: response.usage?.total_tokens ?? 15,
    };
    writeChunk({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage,
    });
    if (!res.writableEnded && !res.destroyed) {
      res.write("data: [DONE]\n\n");
      res.end();
    }
  }
}

export interface E2EEnvironment {
  root: string;
  agentDir: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  server: MockModelServer;
  cleanup: () => void;
}

export interface CreateE2EOptions {
  contextWindow?: number;
  modelId?: string;
  provider?: string;
  reasoning?: boolean;
  extraModelConfig?: Record<string, unknown>;
  extraModels?: Array<Record<string, unknown>>;
  settings?: Record<string, unknown>;
  setupAgentDir?: (agentDir: string) => void;
  setupCwd?: (cwd: string) => void;
}

export function sanitizedPiEnv(
  agentDir: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (key.startsWith("PI_")) continue;
    env[key] = value;
  }
  env.PI_CODING_AGENT_DIR = agentDir;
  env.PI_OFFLINE = "1";
  return env;
}

export async function createE2EEnvironment(options: CreateE2EOptions = {}): Promise<E2EEnvironment> {
  const server = new MockModelServer();
  await server.start();

  const root = mkdtempSync(join(tmpdir(), "pi-handoff-e2e-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "cwd");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });

  const provider = options.provider ?? "mock";
  const modelId = options.modelId ?? "mock-model";
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify(
      {
        providers: {
          [provider]: {
            baseUrl: server.baseUrl,
            api: "openai-completions",
            apiKey: "mock-key",
            models: [
              {
                id: modelId,
                name: "Mock Model",
                reasoning: options.reasoning ?? false,
                input: ["text", "image"],
                contextWindow: options.contextWindow ?? 100_000,
                maxTokens: 4096,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                ...options.extraModelConfig,
              },
              ...(options.extraModels ?? []),
            ],
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify(
      {
        compaction: { enabled: false },
        theme: "dark",
        quietStartup: true,
        ...options.settings,
      },
      null,
      2,
    ),
  );
  options.setupAgentDir?.(agentDir);
  options.setupCwd?.(cwd);

  const env = sanitizedPiEnv(agentDir);
  return {
    root,
    agentDir,
    cwd,
    env,
    server,
    cleanup: () => {
      void server.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export interface RunPiOptions {
  prompt?: string;
  prompts?: string[];
  args?: string[];
  extensions?: string[];
  provider?: string;
  model?: string;
  thinking?: string;
  timeoutMs?: number;
}

export interface RunPiResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  events: any[];
}

export async function runPi(
  env: E2EEnvironment,
  mode: "json" | "text",
  options: RunPiOptions = {},
): Promise<RunPiResult> {
  const args: string[] = [
    "--mode",
    mode,
    "--provider",
    options.provider ?? "mock",
    "--model",
    options.model ?? "mock-model",
    "--agent-dir",
    env.agentDir,
    "--no-extensions",
    "--no-context-files",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--offline",
    "--thinking",
    options.thinking ?? "off",
  ];
  for (const extension of options.extensions ?? [SOURCE_EXTENSION]) {
    args.push("--extension", extension);
  }
  args.push(...(options.args ?? []));
  const prompts = options.prompts ?? (options.prompt !== undefined ? [options.prompt] : []);
  if (prompts.length > 0) {
    args.push("--", ...prompts);
  }

  const spawnOptions: SpawnOptions = {
    cwd: env.cwd,
    env: env.env,
    stdio: ["ignore", "pipe", "pipe"],
  };
  const child = spawn(process.env.PI_BIN ?? "pi", args, spawnOptions);
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });

  const timeoutMs = options.timeoutMs ?? 30_000;
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
  }, timeoutMs);

  const { code, signal } = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveExit, rejectExit) => {
      child.once("error", rejectExit);
      child.once("exit", (exitCode, exitSignal) => resolveExit({ code: exitCode, signal: exitSignal }));
    },
  );
  clearTimeout(timer);

  const events: any[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // Non-JSON output is kept in stdout only.
    }
  }

  return { code, signal, stdout, stderr, events };
}

export function assistantTexts(events: any[]): string[] {
  const texts: string[] = [];
  for (const event of events) {
    if (event.type !== "message_end" || event.message?.role !== "assistant") continue;
    const content = event.message.content;
    if (!Array.isArray(content)) continue;
    const text = content
      .filter((block: any) => block.type === "text")
      .map((block: any) => block.text)
      .join("");
    if (text.length > 0) texts.push(text);
  }
  return texts;
}

export function findSessionFiles(agentDir: string): string[] {
  const sessionsDir = join(agentDir, "sessions");
  if (!existsSync(sessionsDir)) return [];
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const fullPath = join(dir, entry);
      const stat = statSync(fullPath);
      if (stat.isDirectory()) {
        walk(fullPath);
      } else if (entry.endsWith(".jsonl")) {
        files.push(fullPath);
      }
    }
  };
  walk(sessionsDir);
  return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
}

export function findLatestSessionFile(agentDir: string): string | undefined {
  return findSessionFiles(agentDir)[0];
}

export function readSessionEntries(sessionPath: string): any[] {
  return readFileSync(sessionPath, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

export function exportSessionHtml(sessionPath: string, outputPath: string, env: NodeJS.ProcessEnv): string {
  mkdirSync(dirname(outputPath), { recursive: true });
  const result = spawnSync(process.env.PI_BIN ?? "pi", ["--export", sessionPath, outputPath], {
    env,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`pi --export failed (${result.status}): ${result.stderr || result.stdout}`);
  }
  return outputPath;
}

/**
 * When HANDOFF_VERIFY_DIR is set, copies the session JSONL and exports an HTML page
 * so the verification run has browser-inspectable artifacts.
 */
export function recordSessionArtifacts(
  env: NodeJS.ProcessEnv,
  sessionPath: string | undefined,
  name: string,
): { session?: string; html?: string } | undefined {
  const verifyDir = process.env.HANDOFF_VERIFY_DIR;
  if (!verifyDir || !sessionPath) return undefined;
  mkdirSync(verifyDir, { recursive: true });
  const sessionOut = join(verifyDir, `${name}.jsonl`);
  const htmlOut = join(verifyDir, `${name}.html`);
  writeFileSync(sessionOut, readFileSync(sessionPath));
  exportSessionHtml(sessionOut, htmlOut, env);
  return { session: sessionOut, html: htmlOut };
}
