import { readFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";

export interface HandoffConfig {
  auto: boolean;
  threshold: number;
}

export interface LoadedHandoffSettings {
  config: HandoffConfig;
  summaryPrompt: string;
  warnings: string[];
}

export const MIN_THRESHOLD = 0.7;
export const MAX_THRESHOLD = 0.95;

export const DEFAULT_HANDOFF_CONFIG: HandoffConfig = {
  auto: true,
  threshold: 0.9,
};

export const SYSTEM_SUMMARY_PROMPT = `Review the entire conversation and create a handover document by calling the \`handoff_summary\` tool exactly once. Pass the complete document as the \`summary\` argument. Do not call any other tools and do not write any files.

Write the handover document in the same language as the user's messages. The \`summary\` argument must contain only the document itself, without any preamble or closing remark.

The document must be self-contained and concise enough to serve as the first message of a fresh session, while retaining everything needed to continue the work. Include:

- Task overview, objectives, and background.
- Completed work and deliverables, including files created or modified and any uncommitted changes.
- Current state, pending items, a concrete follow-up plan, and the immediate next step.
- Key commands, tests, and verification results relevant to continuing the work.
- Relevant docs, repositories, file paths, and references.
- Relevant commits and branches.
- User context:
  - User goals and requests.
  - Information and context stated by the user.
  - User preferences, habits, and style choices.
  - Working modes explicitly requested by the user: collaboration style, execution flow, approval gates, communication cadence, and ask-before-acting policy.
- Questions from the user that remain unanswered.
- Effective methods and techniques learned during the work.
- Issues and mistakes encountered, with avoidance tips.
- End with a clear instruction telling the next session to continue the unfinished task from where it left off without waiting for the user to ask, unless the user's next message gives a new instruction.`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNotFoundError(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function configPath(): string {
  return join(getAgentDir(), "pi-handoff", "handoff.json");
}

function globalPromptPath(): string {
  return join(getAgentDir(), "pi-handoff", "handoff.md");
}

function projectPromptPath(cwd: string): string {
  return join(cwd, CONFIG_DIR_NAME, "pi-handoff", "handoff.md");
}

export function clampThreshold(value: number): number {
  return Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, value));
}

function readConfigFile(): { config: HandoffConfig; warnings: string[] } {
  const path = configPath();
  const warnings: string[] = [];
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (!isNotFoundError(error)) {
      warnings.push(`Failed to read handoff config at ${path}: ${errorMessage(error)}`);
    }
    return { config: { ...DEFAULT_HANDOFF_CONFIG }, warnings };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    warnings.push(`Invalid JSON in handoff config at ${path}: ${errorMessage(error)}`);
    return { config: { ...DEFAULT_HANDOFF_CONFIG }, warnings };
  }

  if (!isRecord(parsed)) {
    warnings.push(`Invalid handoff config at ${path}: expected a JSON object`);
    return { config: { ...DEFAULT_HANDOFF_CONFIG }, warnings };
  }

  let auto = DEFAULT_HANDOFF_CONFIG.auto;
  if (!("auto" in parsed)) {
    warnings.push(`Missing "auto" in handoff config at ${path}; using default ${auto}`);
  } else if (typeof parsed.auto !== "boolean") {
    warnings.push(`Invalid "auto" in handoff config at ${path}: expected boolean; using default ${auto}`);
  } else {
    auto = parsed.auto;
  }

  let threshold = DEFAULT_HANDOFF_CONFIG.threshold;
  if (!("threshold" in parsed)) {
    warnings.push(`Missing "threshold" in handoff config at ${path}; using default ${threshold}`);
  } else if (typeof parsed.threshold !== "number" || !Number.isFinite(parsed.threshold)) {
    warnings.push(
      `Invalid "threshold" in handoff config at ${path}: expected number; using default ${threshold}`,
    );
  } else {
    threshold = clampThreshold(parsed.threshold);
  }

  return { config: { auto, threshold }, warnings };
}

function readPromptCandidate(path: string, warnings: string[]): string | undefined {
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    if (!isNotFoundError(error)) {
      warnings.push(`Failed to read handoff prompt at ${path}: ${errorMessage(error)}`);
    }
    return undefined;
  }
  return content.trim().length > 0 ? content : undefined;
}

function readSummaryPrompt(ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">): {
  summaryPrompt: string;
  warnings: string[];
} {
  const warnings: string[] = [];

  if (ctx.isProjectTrusted()) {
    const projectPrompt = readPromptCandidate(projectPromptPath(ctx.cwd), warnings);
    if (projectPrompt !== undefined) {
      return { summaryPrompt: projectPrompt, warnings };
    }
  }

  const globalPrompt = readPromptCandidate(globalPromptPath(), warnings);
  if (globalPrompt !== undefined) {
    return { summaryPrompt: globalPrompt, warnings };
  }

  return { summaryPrompt: SYSTEM_SUMMARY_PROMPT, warnings };
}

export function loadHandoffSettings(
  ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">,
): LoadedHandoffSettings {
  const configResult = readConfigFile();
  const promptResult = readSummaryPrompt(ctx);
  return {
    config: configResult.config,
    summaryPrompt: promptResult.summaryPrompt,
    warnings: [...configResult.warnings, ...promptResult.warnings],
  };
}

export function writeHandoffConfig(config: HandoffConfig): void {
  const filePath = configPath();
  const directory = dirname(filePath);
  mkdirSync(directory, { recursive: true });

  const tempPath = join(
    directory,
    `.handoff.json.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  const payload = `${JSON.stringify({ auto: config.auto, threshold: config.threshold }, null, 2)}\n`;

  try {
    writeFileSync(tempPath, payload, "utf8");
    renameSync(tempPath, filePath);
  } catch (error) {
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // Best-effort cleanup of the temporary file.
    }
    throw error instanceof Error ? error : new Error(String(error));
  }
}
