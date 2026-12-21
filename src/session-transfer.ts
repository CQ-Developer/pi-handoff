import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { HANDOFF_SUMMARY_TOOL_NAME } from "./summary-tool.ts";

export const TRANSFER_ENTRY_TYPE = "pi-handoff-transfer";
export const CACHED_USER_MESSAGE_TYPE = "pi-handoff-cached-user";
export const ROLLBACK_ENTRY_TYPE = "pi-handoff-rollback";

const MCP_RESOURCE_TOOLS = new Set([
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
]);

const THINKING_LEVELS: ReadonlySet<string> = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export interface TransferState {
  model?: { provider: string; id: string };
  thinkingLevel?: ThinkingLevel;
  activeTools: string[];
}

export type CachedContent = string | (TextContent | ImageContent)[];

export interface CachedUserMessage {
  content: CachedContent;
}

export interface NewSessionTransferInput {
  parentSession?: string;
  parentSessionName?: string;
  summaryResult: string;
  cachedMessages: CachedUserMessage[];
  transferState: TransferState;
}

export interface RollbackSummaryInput {
  preSummaryLeafId: string;
  cachedMessages: CachedUserMessage[];
}

export interface NewSessionMessagePlan {
  kickoffMessage: string;
  nextTurnMessages: CachedUserMessage[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function filterTransferableTools(tools: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const name of tools) {
    if (typeof name !== "string") continue;
    if (name === HANDOFF_SUMMARY_TOOL_NAME) continue;
    if (name.startsWith("mcp__") || MCP_RESOURCE_TOOLS.has(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    result.push(name);
  }
  return result;
}

export function cloneCachedContent(content: CachedContent): CachedContent {
  if (typeof content === "string") return content;
  return content.map((block) => ({ ...block }));
}

export function buildNewSessionMessagePlan(
  summaryResult: string,
  cachedMessages: readonly CachedUserMessage[],
): NewSessionMessagePlan {
  return {
    kickoffMessage: summaryResult,
    nextTurnMessages: cachedMessages.map((message) => ({
      content: cloneCachedContent(message.content),
    })),
  };
}

export function captureTransferState(pi: ExtensionAPI, ctx: ExtensionContext): TransferState {
  const state: TransferState = {
    activeTools: filterTransferableTools(pi.getActiveTools()),
  };
  if (ctx.model) {
    state.model = { provider: ctx.model.provider, id: ctx.model.id };
  }
  const thinkingLevel = pi.getThinkingLevel();
  if (thinkingLevel) {
    state.thinkingLevel = thinkingLevel;
  }
  return state;
}

function parseTransferState(data: unknown): TransferState | undefined {
  if (!isRecord(data)) return undefined;
  if (!Array.isArray(data.activeTools) || data.activeTools.some((name) => typeof name !== "string")) {
    return undefined;
  }

  const state: TransferState = {
    activeTools: filterTransferableTools(data.activeTools as string[]),
  };
  if (isRecord(data.model) && typeof data.model.provider === "string" && typeof data.model.id === "string") {
    state.model = { provider: data.model.provider, id: data.model.id };
  }
  if (typeof data.thinkingLevel === "string" && THINKING_LEVELS.has(data.thinkingLevel)) {
    state.thinkingLevel = data.thinkingLevel as ThinkingLevel;
  }
  return state;
}

function findTransferState(ctx: ExtensionContext): TransferState | undefined {
  const entries =
    typeof ctx.sessionManager.getBranch === "function"
      ? ctx.sessionManager.getBranch()
      : (ctx.sessionManager.getEntries?.() ?? []);
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index] as { type?: string; customType?: string; data?: unknown };
    if (entry.type === "custom" && entry.customType === TRANSFER_ENTRY_TYPE) {
      return parseTransferState(entry.data);
    }
  }
  return undefined;
}

export async function restoreTransferState(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  reason?: SessionStartEvent["reason"],
): Promise<void> {
  if (reason !== undefined && reason !== "new") return;

  const transfer = findTransferState(ctx);
  if (!transfer) return;

  if (transfer.model) {
    let model: ReturnType<typeof ctx.modelRegistry.find> | undefined;
    try {
      model = ctx.modelRegistry.find(transfer.model.provider, transfer.model.id);
    } catch {
      model = undefined;
    }
    if (model) {
      try {
        await pi.setModel(model);
      } catch {
        // Keep the replacement session's default model when restoring fails.
      }
    }
  }

  if (transfer.thinkingLevel) {
    try {
      pi.setThinkingLevel(transfer.thinkingLevel);
    } catch {
      // Keep the replacement session's default thinking level when restoring fails.
    }
  }

  const tools = filterTransferableTools(transfer.activeTools);
  if (!tools.includes(HANDOFF_SUMMARY_TOOL_NAME)) {
    tools.push(HANDOFF_SUMMARY_TOOL_NAME);
  }
  pi.setActiveTools(tools);
}

export async function completeTransferToNewSession(
  ctx: ExtensionCommandContext,
  input: NewSessionTransferInput,
): Promise<{ cancelled: boolean }> {
  const plan = buildNewSessionMessagePlan(input.summaryResult, input.cachedMessages);
  const transferState: TransferState = {
    ...(input.transferState.model ? { model: { ...input.transferState.model } } : {}),
    ...(input.transferState.thinkingLevel ? { thinkingLevel: input.transferState.thinkingLevel } : {}),
    activeTools: [...input.transferState.activeTools],
  };

  const result = await ctx.newSession({
    ...(input.parentSession !== undefined ? { parentSession: input.parentSession } : {}),
    setup: async (sessionManager) => {
      sessionManager.appendCustomEntry(TRANSFER_ENTRY_TYPE, transferState);
      if (input.parentSessionName !== undefined && input.parentSessionName.trim().length > 0) {
        sessionManager.appendSessionInfo(input.parentSessionName);
      }
    },
    withSession: async (replacedCtx) => {
      for (const message of plan.nextTurnMessages) {
        await replacedCtx.sendMessage(
          {
            customType: CACHED_USER_MESSAGE_TYPE,
            content: cloneCachedContent(message.content),
            display: true,
          },
          { deliverAs: "nextTurn" },
        );
      }
      await replacedCtx.sendUserMessage(plan.kickoffMessage);
    },
  });
  return { cancelled: result.cancelled };
}

function imageExtension(mimeType: string): string {
  const subtype = mimeType.split("/")[1]?.split(";")[0]?.trim().toLowerCase();
  switch (subtype) {
    case "jpeg":
    case "jpg":
      return "jpg";
    case "png":
    case "gif":
    case "webp":
    case "bmp":
      return subtype;
    default:
      return subtype && /^[a-z0-9]+$/.test(subtype) ? subtype : "img";
  }
}

export type ImagePathResolver = (image: ImageContent, index: number) => string;

export function formatRollbackText(
  cachedMessages: readonly CachedUserMessage[],
  existingDraft: string,
  resolveImagePath: ImagePathResolver,
): string {
  const segments: string[] = [];
  let imageIndex = 0;

  for (const message of cachedMessages) {
    if (typeof message.content === "string") {
      if (message.content.length > 0) segments.push(message.content);
      continue;
    }
    for (const block of message.content) {
      if (block.type === "text") {
        if (block.text.length > 0) segments.push(block.text);
      } else if (block.type === "image") {
        segments.push(resolveImagePath(block, imageIndex++));
      }
    }
  }

  const cachedText = segments.join("\n\n");
  if (cachedText.length === 0) return existingDraft;
  if (existingDraft.length === 0) return cachedText;
  return `${cachedText}\n\n${existingDraft}`;
}

function createTempImageWriter(): ImagePathResolver {
  let directory: string | undefined;
  return (image, index) => {
    if (directory === undefined) {
      directory = mkdtempSync(join(tmpdir(), "pi-handoff-images-"));
    }
    const filePath = join(directory, `image-${index + 1}.${imageExtension(image.mimeType)}`);
    writeFileSync(filePath, Buffer.from(image.data, "base64"));
    return filePath;
  };
}

export async function restoreCachedMessagesToEditor(
  ctx: Pick<ExtensionContext, "ui">,
  cachedMessages: readonly CachedUserMessage[],
): Promise<void> {
  if (cachedMessages.length === 0) return;
  const existingDraft = ctx.ui.getEditorText();
  const text = formatRollbackText(cachedMessages, existingDraft, createTempImageWriter());
  if (text !== existingDraft || cachedMessages.length > 0) {
    ctx.ui.setEditorText(text);
  }
}

export async function rollbackFailedSummary(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  input: RollbackSummaryInput,
): Promise<void> {
  await ctx.waitForIdle();
  try {
    const result = await ctx.navigateTree(input.preSummaryLeafId, { summarize: false });
    if (!result?.cancelled) {
      pi.appendEntry(ROLLBACK_ENTRY_TYPE, { preSummaryLeafId: input.preSummaryLeafId });
    }
  } finally {
    await restoreCachedMessagesToEditor(ctx, input.cachedMessages);
  }
}
