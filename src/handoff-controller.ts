import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type {
  AgentSettledEvent,
  BeforeProviderRequestEvent,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  InputEvent,
  InputEventResult,
  MessageEndEvent,
  SessionStartEvent,
  ToolCallEvent,
} from "@earendil-works/pi-coding-agent";
import {
  DEFAULT_HANDOFF_CONFIG,
  SYSTEM_SUMMARY_PROMPT,
  loadHandoffSettings,
  type HandoffConfig,
} from "./config.ts";
import { forceSummaryToolChoice } from "./providers.ts";
import {
  captureTransferState,
  completeTransferToNewSession,
  restoreCachedMessagesToEditor,
  restoreTransferState,
  rollbackFailedSummary,
  type CachedContent,
  type CachedUserMessage,
} from "./session-transfer.ts";
import { HANDOFF_SUMMARY_TOOL_NAME } from "./summary-tool.ts";
import { parseHandoffFileArg, resolveHandoffFilePath, writeHandoffSummaryFile } from "./summary-file.ts";

export type HandoffState = "idle" | "summaryPending" | "summarizing" | "finalizing";
export type PendingInternalAction = "start-idle-summary" | "finalize-success" | "finalize-failure";

function summarizeContentText(content: CachedContent): string {
  if (typeof content === "string") return content;
  return content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

function isSummaryPromptMessage(content: CachedContent, summaryPrompt: string): boolean {
  return summarizeContentText(content) === summaryPrompt;
}

function isAgentIdle(ctx: ExtensionContext): boolean {
  return typeof ctx.isIdle === "function" ? ctx.isIdle() : true;
}

export class HandoffController {
  private readonly pi: ExtensionAPI;
  private state: HandoffState = "idle";
  private config: HandoffConfig | undefined;
  private summaryPrompt: string | undefined;
  private preSummaryLeafId: string | null = null;
  private summaryToolResult: string | undefined;
  private cachedUserMessages: CachedUserMessage[] = [];
  private pendingInternalAction: PendingInternalAction | null = null;
  private pendingSummaryFilePath: string | undefined;
  private inputTriggerTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(pi: ExtensionAPI) {
    this.pi = pi;
  }

  getState(): HandoffState {
    return this.state;
  }

  getConfig(): HandoffConfig | undefined {
    return this.config ? { ...this.config } : undefined;
  }

  updateConfig(next: HandoffConfig): void {
    this.config = { ...next };
  }

  private clearInputTriggerTimer(): void {
    if (this.inputTriggerTimer !== undefined) {
      clearTimeout(this.inputTriggerTimer);
      this.inputTriggerTimer = undefined;
    }
  }

  private resetCycleState(): void {
    this.clearInputTriggerTimer();
    this.state = "idle";
    this.preSummaryLeafId = null;
    this.summaryToolResult = undefined;
    this.cachedUserMessages = [];
    this.pendingInternalAction = null;
    this.pendingSummaryFilePath = undefined;
  }

  private beginCycle(): void {
    this.clearInputTriggerTimer();
    this.preSummaryLeafId = null;
    this.summaryToolResult = undefined;
    this.cachedUserMessages = [];
    this.pendingInternalAction = null;
    this.pendingSummaryFilePath = undefined;
    this.state = "summaryPending";
  }

  private getSummaryPrompt(): string {
    return this.summaryPrompt ?? SYSTEM_SUMMARY_PROMPT;
  }

  private ensureSummaryToolActive(): void {
    const active = this.pi.getActiveTools();
    if (!active.includes(HANDOFF_SUMMARY_TOOL_NAME)) {
      this.pi.setActiveTools([...active, HANDOFF_SUMMARY_TOOL_NAME]);
    }
  }

  private isAutoEnabled(): boolean {
    return this.config?.auto ?? DEFAULT_HANDOFF_CONFIG.auto;
  }

  private isThresholdReached(ctx: ExtensionContext): boolean {
    const usage = ctx.getContextUsage();
    if (!usage) return false;
    if (usage.tokens === null || usage.tokens === undefined) return false;
    if (usage.percent === null || usage.percent === undefined) return false;
    const threshold = this.config?.threshold ?? DEFAULT_HANDOFF_CONFIG.threshold;
    return usage.percent / 100 >= threshold;
  }

  private cacheInput(event: InputEvent): void {
    let content: CachedContent;
    if (event.images && event.images.length > 0) {
      content = [
        ...(event.text.length > 0 ? [{ type: "text" as const, text: event.text }] : []),
        ...event.images.map((image: ImageContent) => ({
          type: "image" as const,
          data: image.data,
          mimeType: image.mimeType,
        })),
      ];
    } else {
      content = event.text;
    }
    this.cachedUserMessages.push({ content });
  }

  private scheduleInputTriggeredCommand(): void {
    this.clearInputTriggerTimer();
    this.inputTriggerTimer = setTimeout(() => {
      this.inputTriggerTimer = undefined;
      if (this.pendingInternalAction !== "start-idle-summary") return;
      this.pi.sendUserMessage("/handoff", { expandPromptTemplates: true });
    }, 0);
  }

  async onSessionStart(event: SessionStartEvent, ctx: ExtensionContext): Promise<void> {
    const loaded = loadHandoffSettings(ctx);
    this.config = { ...loaded.config };
    this.summaryPrompt = loaded.summaryPrompt;
    this.resetCycleState();

    if (ctx.hasUI) {
      for (const warning of loaded.warnings) {
        ctx.ui.notify(warning, "warning");
      }
    }

    if (event.reason === "new") {
      await restoreTransferState(this.pi, ctx, event.reason);
    }
    this.ensureSummaryToolActive();
  }

  onSessionShutdown(): void {
    this.resetCycleState();
  }

  async onInput(event: InputEvent, ctx: ExtensionContext): Promise<InputEventResult | undefined> {
    if (event.source === "extension") return undefined;

    if (this.state === "summaryPending" || this.state === "summarizing") {
      this.cacheInput(event);
      return { action: "handled" };
    }

    if (this.state !== "idle") return undefined;
    if (!this.isAutoEnabled()) return undefined;
    if (!this.isThresholdReached(ctx)) return undefined;

    this.beginCycle();
    this.cacheInput(event);
    this.pendingInternalAction = "start-idle-summary";
    this.scheduleInputTriggeredCommand();
    return { action: "handled" };
  }

  async onToolCall(_event: ToolCallEvent, ctx: ExtensionContext): Promise<void> {
    if (this.state !== "idle") return;
    if (!this.isAutoEnabled()) return;
    if (!this.isThresholdReached(ctx)) return;

    this.beginCycle();
    this.pi.sendUserMessage(this.getSummaryPrompt(), { deliverAs: "steer" });
  }

  async onMessageEnd(event: MessageEndEvent, ctx: ExtensionContext): Promise<void> {
    if (this.state !== "summaryPending") return;
    if (event.message?.role !== "user") return;
    if (!isSummaryPromptMessage(event.message.content, this.getSummaryPrompt())) return;

    this.preSummaryLeafId = ctx.sessionManager.getLeafId();
    this.state = "summarizing";
  }

  onSummaryCaptured(summary: string): boolean {
    if (this.state !== "summarizing") return false;
    this.summaryToolResult = summary;
    return true;
  }

  onBeforeProviderRequest(event: BeforeProviderRequestEvent, ctx: ExtensionContext): unknown {
    if (this.state !== "summarizing") return undefined;
    const api = ctx.model?.api;
    if (!api) return undefined;
    return forceSummaryToolChoice(api, event.payload);
  }

  private summaryResponseFailed(ctx: ExtensionContext): boolean {
    const entries = typeof ctx.sessionManager?.getBranch === "function" ? ctx.sessionManager.getBranch() : [];
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index] as {
        type?: string;
        message?: { role?: string; stopReason?: string };
      };
      if (entry.type === "message" && entry.message?.role === "assistant") {
        const stopReason = entry.message.stopReason;
        return stopReason === "error" || stopReason === "aborted" || stopReason === "length";
      }
    }
    return false;
  }

  async onAgentSettled(event: AgentSettledEvent, ctx: ExtensionContext): Promise<void> {
    if (this.state !== "summaryPending" && this.state !== "summarizing") return;
    const success =
      !event.aborted && this.summaryToolResult !== undefined && !this.summaryResponseFailed(ctx);
    this.state = "finalizing";
    this.pendingInternalAction = success ? "finalize-success" : "finalize-failure";
    this.pi.sendUserMessage("/handoff", { expandPromptTemplates: true });
  }

  private async rollbackAndRestore(ctx: ExtensionCommandContext): Promise<void> {
    const cachedMessages = this.cachedUserMessages.map((message) => ({ ...message }));
    try {
      if (this.preSummaryLeafId !== null) {
        await rollbackFailedSummary(this.pi, ctx, {
          preSummaryLeafId: this.preSummaryLeafId,
          cachedMessages,
        });
      } else {
        await restoreCachedMessagesToEditor(ctx, cachedMessages);
      }
    } catch {
      // Keep the failure flow best-effort and let the caller clear controller state.
    }
  }

  private async finalizeSuccess(ctx: ExtensionCommandContext): Promise<void> {
    const summaryResult = this.summaryToolResult;
    if (summaryResult === undefined) {
      await this.finalizeFailure(ctx);
      return;
    }

    if (this.pendingSummaryFilePath !== undefined) {
      try {
        writeHandoffSummaryFile(this.pendingSummaryFilePath, summaryResult);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await this.finalizeFailure(ctx, () => {
          if (ctx.hasUI) ctx.ui.notify(message, "error");
        });
        return;
      }
    }

    try {
      const transferState = captureTransferState(this.pi, ctx);
      const parentSessionName = this.pi.getSessionName();
      const result = await completeTransferToNewSession(ctx, {
        parentSession: ctx.sessionManager.getSessionFile(),
        ...(parentSessionName !== undefined ? { parentSessionName } : {}),
        summaryResult,
        cachedMessages: this.cachedUserMessages.map((message) => ({ ...message })),
        transferState,
      });
      if (result.cancelled) {
        await this.rollbackAndRestore(ctx);
      }
    } catch {
      await this.rollbackAndRestore(ctx);
    } finally {
      this.resetCycleState();
    }
  }

  private async finalizeFailure(ctx: ExtensionCommandContext, onRolledBack?: () => void): Promise<void> {
    try {
      await this.rollbackAndRestore(ctx);
    } finally {
      this.resetCycleState();
    }
    onRolledBack?.();
  }

  private async executeInternalAction(
    action: PendingInternalAction,
    ctx: ExtensionCommandContext,
  ): Promise<void> {
    if (action === "start-idle-summary") {
      this.pi.sendUserMessage(this.getSummaryPrompt());
      return;
    }
    if (action === "finalize-success") {
      this.state = "finalizing";
      await this.finalizeSuccess(ctx);
      return;
    }
    this.state = "finalizing";
    await this.finalizeFailure(ctx);
  }

  async onHandoffCommand(args: string, ctx: ExtensionCommandContext): Promise<void> {
    const pending = this.pendingInternalAction;
    if (pending !== null) {
      this.pendingInternalAction = null;
      await this.executeInternalAction(pending, ctx);
      return;
    }

    if (this.state !== "idle") return;
    const fileArg = parseHandoffFileArg(args);
    const summaryFilePath = fileArg === undefined ? undefined : resolveHandoffFilePath(fileArg, ctx.cwd);

    const prompt = this.getSummaryPrompt();
    this.beginCycle();
    this.pendingSummaryFilePath = summaryFilePath;
    if (isAgentIdle(ctx)) {
      this.pi.sendUserMessage(prompt);
    } else {
      this.pi.sendUserMessage(prompt, { deliverAs: "steer" });
    }
  }
}
