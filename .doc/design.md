# Automatic Handoff Extension Design

Requirements are in [`feature.md`](./feature.md). This document records the architecture design, technology choices, project structure plan, and core structural design.

## 1. Architecture Design

### 1.1 Goals and Constraints

- Implemented as an independent Pi extension without modifying Pi itself.
- Core handoff logic shares the same triggering and session flow across Pi's TUI, RPC, print, and json modes.
- TUI-specific parts include the `/handoff` command and the `/handoff-settings` screen; non-TUI modes show no additional prompts.
- The extension does not detect, modify, or override Pi's automatic compaction setting.
- Config and prompt are read when the extension loads or the session initializes; external edits take effect via Pi's `/reload`; TUI settings changes update in-memory config immediately after a successful file write.

### 1.2 Pi Platform Research Findings

#### 1.2.1 Context Usage

- `ctx.getContextUsage()` returns `{ tokens, contextWindow, percent }`, where `percent` is 0–100 and `percent = tokens / contextWindow * 100`.
- After context compaction and before the next model reply, `tokens` / `percent` may be `null`; without an available model or when `contextWindow <= 0`, it returns `undefined`.
- The required threshold checks use this usage data when a tool call is requested or user input is received.

#### 1.2.2 Steering, Events, and Extension Commands

- `Agent` maintains an internal steering queue; `AgentSession` enqueues via `steer()`, `prompt(..., { streamingBehavior: "steer" })`, and `sendUserMessage(..., { deliverAs: "steer" })`.
- After an assistant turn's tool calls finish and tool results are appended, and before the next model request, the agent loop reads the steering queue and injects user messages; tool calls in the current assistant message are not skipped.
- Extension commands are handled before the `input` event and message queue, and command handlers run immediately even while the model streams. Therefore when `/handoff` is invoked during model output, the summary request injection timing must be scheduled inside the command handler.
- Relevant events and timing: `tool_call`, `tool_result`, `turn_end` (including boundary drafts), `agent_before_settle`, `agent_settled`, `input`, `session_start`, `session_shutdown`, etc. The `turn_end` / `agent_before_settle` boundaries support returning `continue: true` to request one more model request, and submitting drafts such as `context_edit`. Aborted runs skip `agent_before_settle`.
- There is no public extension hook to discard a message before persistence: `message_end` can only replace a message with the same role, after which `AgentSession` still writes it to the session.
- Pi provides an append-only context cleanup mechanism: a `context_edit` entry with `replacement: null` excludes a target message (user / assistant / toolResult / custom_message) from later model context and projections; it can be submitted via a `turn_end` or `agent_before_settle` boundary draft. The mechanism does not modify original session JSONL entries, and TUI history rendering still follows original entries.
- Final failure determination must distinguish retries from aborts: cleanup must not happen on the first error (a retry might succeed); final non-aborted failures can submit cleanup in `agent_before_settle`, while aborted paths skip `agent_before_settle` and need handling at boundaries such as `turn_end` with `outcome: "aborted"`.

> Note: The `context_edit` cleanup mechanism above is platform research only; the implemented rollback uses the session-tree rollback described in Section 1.4 (`ctx.navigateTree` + `pi-handoff-rollback` marker + editor restoration), not `context_edit` cleanup.

#### 1.2.3 Summary Request: Forced Structured Tool Call and Provider Payload Mapping

- Summary results are no longer parsed from assistant text, but returned by forcing the model to call the dedicated `handoff_summary` tool with JSON arguments `{ summary: string }`.
- `pi-ai`'s `SimpleStreamOptions.toolChoice` type only allows `"auto" | "none"`, which cannot express a named tool; the extension session request API also does not expose `toolChoice` or `response_format`. `pi-ai` has no generic `response_format` request option (only tool-level `constrainedSampling`).
- Pi's existing structured tool capabilities are sufficient:
  - Tool definitions support `constrainedSampling: { type: "json_schema", strict: "prefer" }`; providers that support strict tool schemas constrain tool arguments with strict JSON schema, and fall back to the normal schema otherwise.
  - When a tool's `execute` returns `terminate: true`, Pi ends the turn once every tool in the batch terminates and makes no further model requests; the official example `examples/extensions/structured-output.ts` uses this pattern.
- `before_provider_request` can replace the raw payload finally sent to the provider; each chat adapter invokes it through `options.onPayload` after request parameter construction and before sending. All built-in chat adapters support this callback.
- Verified forced `handoff_summary` call mappings for Pi's built-in chat APIs:

| API                                           | Fields modified in `before_provider_request`                                                                                                                                                                           |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openai-completions`                          | `payload.tool_choice = { type: "function", function: { name: "handoff_summary" } }`                                                                                                                                    |
| `openai-responses` / `azure-openai-responses` | `payload.tool_choice = { type: "function", name: "handoff_summary" }`                                                                                                                                                  |
| `anthropic-messages`                          | `payload.tool_choice = { type: "tool", name: "handoff_summary" }`                                                                                                                                                      |
| `google-generative-ai` / `google-vertex`      | `payload.config.toolConfig.functionCallingConfig = { mode: "ANY", allowedFunctionNames: ["handoff_summary"] }`                                                                                                         |
| `google-interactions`                         | `payload.generation_config.tool_choice = { allowed_tools: { mode: "any", tools: ["handoff_summary"] } }`                                                                                                               |
| `mistral-conversations`                       | `payload.toolChoice = { type: "function", function: { name: "handoff_summary" } }` (camelCase during `onPayload`, converted to wire field `tool_choice` before sending)                                                |
| `bedrock-converse-stream`                     | Keep `toolConfig.tools`; set `payload.toolConfig.toolChoice = { tool: { name: "handoff_summary" } }`                                                                                                                   |
| `pi-messages`                                 | `payload.options.toolChoice = { type: "function", function: { name: "handoff_summary" } }`                                                                                                                             |
| `openai-codex-responses`                      | The type only supports `auto/none/required`, so named tool choice cannot be confirmed; fall back to narrowing `payload.tools` to only the `handoff_summary` declaration and setting `payload.tool_choice = "required"` |

- `pi-ai`'s `KnownApi` defines 11 built-in chat APIs: `openai-completions`, `openai-responses`, `azure-openai-responses`, `openai-codex-responses`, `anthropic-messages`, `google-generative-ai`, `google-vertex`, `google-interactions`, `mistral-conversations`, `bedrock-converse-stream`, `pi-messages`.
- When a custom provider specifies an API type via `models.json` or `ProviderConfig.api`, it uses one of the built-in API implementations above (commonly `openai-completions` or `anthropic-messages`), so it is covered by the table.
- Only Pi's built-in chat APIs (the `KnownApi` chat APIs above) are supported; unrecognized custom APIs (such as a custom `streamSimple` protocol) are not handled.
- The `before_provider_request` event does not carry model info; use `ctx.model.api` to determine the API. Virtual models are not considered for now; when `ctx.model.api` is `"pi-virtual"` or an unknown API, payload is not modified.

#### 1.2.4 Session Replacement, New Sessions, and Extension Reload

- `ctx.newSession()` is only available on `ExtensionCommandContext`; the `ctx` passed to event handlers does not have it. Automatic triggering must enter a command context through an internal command or similar mechanism.
- `ctx.newSession({ parentSession, setup, withSession })` creates a new runtime first, then runs `setup(sessionManager)`, then provides the replacement session context through `withSession(ctx)`; `teardownCurrent` aborts current session activity.
- The new session runtime is created before `setup`; the empty session initializes model, thinking level, and tools from settings/startup args. `session_start` fires when the new session binds extensions (after `setup`).
- Pi persists the initial system prompt/tool message during the first agent run, so user messages appended in `setup` would be persisted before it. After switching, `sendUserMessage` starts a run immediately, while `sendMessage(..., { deliverAs: "nextTurn" })` stages custom messages without starting a run; Pi queues them into the first request after the triggering user message when `sendUserMessage` is called. Pi's default `steeringMode: "one-at-a-time"` only drains one steering message before the first request, so staging multiple cached inputs relies on the `nextTurn` queue rather than steering.
- `/reload` / `ctx.reload()` requires that no streaming output or compaction is active: it triggers `session_shutdown` (`reason: "reload"`), invalidates the old extension runtime, reloads settings and resources (clears the extension cache, re-imports extension modules, and calls factories), and finally triggers `session_start` with `reason: "reload"`.
- Session creation, resume, fork, and other replacements also reload/rebind extensions and trigger the corresponding `session_start` (`new` / `resume` / `fork`).

#### 1.2.5 Config Directories and Project Trust

- The global agent directory is `~/.pi/agent/`; the project config directory uses Pi's `CONFIG_DIR_NAME` (default `.pi`).
- Whether project-level resources are available is determined by `ctx.isProjectTrusted()`; when the project is untrusted, project-level `handoff.md` is ignored.

#### 1.2.6 Session Tree, Leaf Pointer, and Rollback

- Session entries form a tree via `id` / `parentId`, and `SessionManager.leafId` points to the end of the current branch; context is built only along the path from leaf to root.
- `SessionManager.branch(entryId)` only moves the in-memory leaf without modifying or deleting existing entries; subsequently appended messages become children of that entry, forming a new branch.
- Extensions can call `ctx.navigateTree(targetId, { summarize: false })` in command context; it requires no streaming output, compaction, or other tree navigation in progress. It moves the leaf internally, rebuilds agent context, and emits `session_tree`; another extension's `session_before_tree` may cancel it.
- For user / custom messages, `resolveTreeNavigationTarget()` moves the leaf to their parent and returns the message text as `editorText`; TUI places `editorText` into an empty editor. Therefore rollback targets must directly specify the entry before summarization, not the `summary_prompt` entry itself.
- In TUI, the `navigateTree` command clears the chat area and re-renders the new active branch; abandoned branches remain in the session tree and can be viewed via `/tree`, and the original JSONL keeps entries and cost/export statistics.
- `SessionHeader` does not store leafId; when reopening a session `_buildIndex()` sets leafId to the last entry in the file. Therefore moving only the leaf does not preserve position after immediate exit/resume.
- `pi.appendEntry(customType, data?)` can append a `custom` entry as a child after rollback, making the last entry in the file lie on the rolled-back branch and thus persisting the rollback position; `custom` entries do not participate in LLM context and are hidden in chat by default.

### 1.3 Overall Architecture

- `src/index.ts`: extension factory that creates `HandoffController`, registers the always-active `handoff_summary` tool, 7 event handlers (`session_start`, `session_shutdown`, `input`, `tool_call`, `message_end`, `before_provider_request`, `agent_settled`), and `/handoff` and `/handoff-settings` commands; on settings save it writes the file first and then updates in-memory config.
- `src/config.ts`: reads/validates `handoff.json` per Pi directory conventions, reads prompts by priority, clamps threshold, and atomically writes config; independent of the event system.
- `src/summary-file.ts`: parses the optional `/handoff <file>` argument, resolves `~`/relative/absolute paths, resolves symbolic-link chains (including dangling links), validates the final target, and writes the summary atomically with `rename`; independent of Pi events and the controller.
- `src/summary-tool.ts`: defines the always-active `handoff_summary` tool; on execute it invokes the summary callback and returns `terminate: true` only when accepted (otherwise an `isError` result without `terminate`); provides `write`-style `renderCall`/`renderResult` TUI rendering.
- `src/providers.ts`: pure-function mapping for `before_provider_request` that rewrites forced tool-call fields per built-in chat API.
- `src/handoff-controller.ts`: maintains the `idle → summaryPending → summarizing → finalizing` state machine and coordinates threshold checks, input caching, event handling, internal command dispatch, optional output-file state and write timing, successful transfer, and failure rollback/notification.
- `src/session-transfer.ts`: captures/restores cross-session state, builds and executes `newSession` transfer, and handles session-tree rollback and editor restoration on failure.
- `src/settings-ui.ts`: `/handoff-settings` TUI screen and key calculation; keeps old values and shows errors when saving fails.

### 1.4 Key Architecture Decisions

#### Confirmed: Structured Tool Call for Summarization (Direction 2)

- Summary tool definition: name `handoff_summary`, parameter schema `{ summary: string }` (`summary` required); `constrainedSampling: { type: "json_schema", strict: "prefer" }`; accepted `execute` calls return a minimal confirmation result with `terminate: true`, while rejected unsolicited calls return `isError: true` without `terminate`.
- `handoff_summary` is always active: it is activated when the extension registers and stays in the active tool list, keeping the tool declaration list stable across requests and avoiding prompt-cache prefix changes from temporary activation.
- Tool `description` describes its purpose normally; `promptGuidelines` states the calling rule: the model must not call it on its own unless explicitly selected through `tool_choice`.
- `session_start` ensures `handoff_summary` is active; the extension maintains this tool permanently and excludes it from user tool selection and cross-session inheritance.
- `summary_prompt` asks the model to call `handoff_summary` once and place the complete handover document in the `summary` argument; the old session keeps the `summary_prompt` user message, the assistant's `handoff_summary` tool-call message (whose `arguments.summary` is `summary_result`), and the corresponding tool-result message.
- `summary_result` is taken directly from the `summary` field of the `handoff_summary` tool-call arguments, without trimming or modification.
- Success condition: the summary request completes normally and the model calls `handoff_summary`; tool arguments are validated by Pi against the schema. The tool executes successfully while the controller state is `summarizing` and returns `terminate: true`, producing no follow-up model request. Missing tool call, run error/abort, or truncation by output length is treated as failure. Unsolicited calls outside `summarizing` are rejected with an error result and do not terminate the run.
- Request parameter mappings that drive the model to call `handoff_summary` are in 1.2.3; only Pi's built-in chat APIs are handled, and unrecognized custom APIs are not considered.
- No temporary `context` injection or `message_end` content clearing; because TUI displays tool calls/results in real time during summarization, normal display is preserved.
- `handoff_summary` TUI rendering matches the built-in `write` tool: default boxed shell; `renderCall` shows a bold `handoff_summary` title, blank line, normalized Markdown-highlighted summary body (`highlightCode(..., "markdown")`), first 10 lines collapsed with muted `... (N more lines, T total, <expand key hint>)` footer using `context.keyHint("app.tools.expand", "to expand")`, and all lines when expanded; `renderResult` returns an empty component on success and renders error text in the error theme color on failure. Partial/invalid arguments render safely and compatible components are reused via `context.lastComponent`.

#### Confirmed: Rollback Cleanup Through the Session Tree on Failure/Abort

- `preSummaryLeafId` capture timing: when the `summary_prompt` user message is observed in `message_end` (before persistence), record the current leafId, i.e. the last position before the summary request.
- After confirming summarization ultimately failed, wait for the session to be idle and call `ctx.navigateTree(preSummaryLeafId, { summarize: false })` via an internal command to restore the old session to the pre-summary branch; then call `pi.appendEntry(...)` to append a `custom` marker entry so rollback position persists after immediate exit/reopen.
- Rollback removes `summary_prompt`, assistant tool calls/responses, and their tool results; because `handoff_summary` is permanent and the tool list is unchanged, no temporary tool changes need restoration; tool results produced by the original task in the current turn remain before the rollback target. `handoff_summary` remains permanently active.
- The failed branch remains in the session tree but is not on the current branch, does not enter later context, and is not displayed in the current chat UI; cached user messages are restored to the editor.
- How summary requests are started:
  - Tool-call trigger or `/handoff` during model streaming: `pi.sendUserMessage(summary_prompt, { deliverAs: "steer" })` queues `summary_prompt` as a real user message; it is sent after the current assistant turn's tool calls and results finish and before the next model request, becoming the last user message.
  - User-input trigger or `/handoff` while idle: send the `summary_prompt` user message directly in the old session, starting a normal model run, and obtain `summary_result` after the run finishes.
  - Messages injected by the extension itself with source `extension` do not enter the user message cache.

#### Confirmed: State Machine and Event Responsibilities

- States: `idle` → `summaryPending` (handoff triggered, summary request pending) → `summarizing` (observed `summary_prompt`, waiting for tool-call result) → `finalizing` (creating new session or rolling back after failure; anti-reentrancy).
- State data: current config and resolved `summary_prompt`, `preSummaryLeafId`, `summaryToolResult` (`arguments.summary`), `cachedUserMessages`, trigger source, and cross-session transfer state (model, thinking level, non-MCP tool list).
- `session_start`: loads config and prompt; ensures `handoff_summary` is active; handles the new-session transfer marker (restores model, thinking level, and non-MCP tools when `reason === "new"`).
- `input`: ignores `source === "extension"`; while in `summaryPending` / `summarizing`, caches messages in order and returns `handled`; when `idle`, `auto` is on, and threshold is reached, caches the trigger message, enters `summaryPending`, schedules the summary request to start later, and returns `handled`; otherwise passes through.
- `tool_call`: when `idle`, `auto` is on, and threshold is reached, enters `summaryPending` and queues `summary_prompt` through steering; later `tool_call` events do not retrigger because state is no longer `idle`.
- `message_end`: when in `summaryPending` and observing the `summary_prompt` user message, records current leafId as `preSummaryLeafId` before persistence and switches to `summarizing`. `summary_result` is recorded by `onSummaryCaptured`, called when the `handoff_summary` tool executes successfully, and is no longer parsed from assistant text.
- `agent_settled`: one-time result decision; on success computes `summary_result`, enters `finalizing`, and creates a new session through an internal command; on failure/abort/invalid tool call enters `finalizing` and performs session-tree rollback, appends a `custom` marker, and restores cached messages to the editor through an internal command.
- `session_shutdown`: clears in-memory state (including in-progress summary state and caches).
- State enters `summaryPending` immediately after handoff is triggered, so user input arriving after triggering is cached; user input during model streaming before triggering is still handled by Pi's native mechanism. `/handoff` is ignored when state is not `idle`; other built-in/extension commands during summarization follow Pi's native behavior, and if they cause `session_shutdown` or session replacement, state is cleared and the flow stops.

#### Confirmed: Internal Command Execution Mechanism

- Only the user-visible `/handoff` command is registered; no additional internal commands are registered.
- `HandoffController` maintains `pendingInternalAction` (`"start-idle-summary" | "finalize-success" | "finalize-failure" | null`).
- When command context is needed, set `pendingInternalAction` and call `pi.sendUserMessage("/handoff", { expandPromptTemplates: true })`: during `agent_settled`, Pi defers it until all settled handlers finish; when user input triggers an idle summary, the extension defers it until the current input handler returns.
- The command handler checks and consumes `pendingInternalAction` first:
  - With an internal action, it runs the corresponding summary start / new-session creation / failure rollback;
  - Without an internal action, it handles a user manual `/handoff`; ignored when state is not `idle`.
- `/handoff` without an argument, or when dispatched via `expandPromptTemplates: true`, does not trigger a model request, does not produce a user message, and does not enter the user message cache. When no internal action is pending, manual `/handoff [file]` parses and resolves the optional file argument at invocation time; internal empty-argument `/handoff` dispatches never overwrite or clear an already-recorded target path.

#### Confirmed: New-Session Message Injection and State Inheritance

- Before switching, capture old-session state: current model provider/id, current thinking level, currently active non-MCP tool list (excluding `mcp__*`, MCP resource tools, and the extension's permanent `handoff_summary`), old session file path (as `parentSession`), and the parent session display name via `pi.getSessionName()`.
- Call `ctx.newSession({ parentSession: oldSessionFile, setup, withSession })`.
- In `setup(sessionManager)`:
  - Append a custom entry `pi-handoff-transfer` carrying the model, thinking level, and non-MCP tool list to inherit;
  - If the captured parent session name is non-empty after trimming, append `session_manager.appendSessionInfo(name)` so the child inherits the name; do not append `session_info` for an unnamed parent and do not store the name only inside the transfer entry;
  - Do not append user messages in `setup`; the initial system message must be persisted before any user message.
- When a new extension instance detects the `pi-handoff-transfer` entry in `session_start` with `reason === "new"`, restore state:
  - Find the model through the model registry and call `await pi.setModel(model)`;
  - Call `pi.setThinkingLevel(level)` to restore the old thinking level;
  - Call `pi.setActiveTools([...nonMcpTools, "handoff_summary"])` to restore non-MCP user tool selection while keeping `handoff_summary` permanently active.
  - Restore only on the new session's first `session_start`, avoiding overwriting new user settings on later `/reload` or resumed sessions.
- MCP tools are not recorded: exclude `mcp__*` tools and MCP resource tools (`list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource`); in the new session the MCP extension connects configured servers automatically and restores tool exposure. If a MCP tool was manually disabled in the old session, the new session does not inherit that disabled state; declarations loaded via `tool_search` are not carried to the new session either.
- In `withSession(replacedCtx)`:
  - Stage every cached message first with `replacedCtx.sendMessage({ customType: "pi-handoff-cached-user", content, display: true }, { deliverAs: "nextTurn" })` in submission order (cloning text/image blocks); this does not start a run.
  - Then call `replacedCtx.sendUserMessage(summary_result)` once to start the only first run. Pi emits and persists `system` first, then `summary_result` as a real user message, then each cached message as a `custom_message` entry; `convertToLlm()` turns each custom message into a user-role model message, so the first model request contains `system -> summary_result -> all cached messages in order`.
  - N = 0 follows the same path without staged custom messages; `summary_result` alone triggers the run.

#### Confirmed: Optional File Output and Failure Notification

- Manual-only output: `/handoff [file]` is available on the existing command handler; automatic triggers and `/handoff` without arguments never set a path or write a file. Repeating `/handoff` while a handoff is active is ignored and does not replace the current target path.
- Argument and path parsing: `parseHandoffFileArg(args)` trims leading/trailing whitespace, returns `undefined` for empty/whitespace-only input, and otherwise returns the remainder as one path (internal spaces retained, quotes literal). `resolveHandoffFilePath(file, cwd, homeDir?)` expands `~` and `~/...` to the home directory, keeps absolute paths as-is, and resolves relative paths against the call-time `cwd`.
- Controller state: `HandoffController` keeps a private `pendingSummaryFilePath`, cleared in `beginCycle()` and `resetCycleState()` (including session start/shutdown). `onHandoffCommand` consumes `pendingInternalAction` first so internal empty-argument `/handoff` commands preserve the path; when no internal action is pending, it ignores non-idle invocations before parsing args, then parses/resolves and records the path after `beginCycle()`. Auto triggers call `beginCycle()` without setting a path.
- Write timing: in `finalizeSuccess`, after confirming `summaryResult !== undefined`, write the file when a path is recorded, then continue the existing transfer/new-session flow. If new-session creation is cancelled or throws, the already-written file is kept. Missing `summaryResult`, aborted summaries, and truncated summaries never call the write path.
- Atomic target handling: resolve symlink chains with `lstat`/`readlink` (relative links resolve against the link's directory; limit 40 hops, otherwise `symbolic link cycle detected`). A dangling link is followed and its final target created while preserving the link. If the final target exists it must be a regular file; directories and special files are rejected. Missing final parent directories are created recursively.
- Atomic write: create a unique temporary file `.handoff-<pid>-<random>.tmp` in the final target's directory with exclusive create (`wx`), write the UTF-8 `summary` verbatim, close it, then `rename` it onto the final target; clean up residual temporary files in `finally`. No `fsync` is performed. When replacing an existing file, copy its permission bits (`mode & 0o7777`) to the temporary file; new files use default `0o666 & ~umask`, owned by the current user (ACL/xattrs are not preserved).
- Error handling and notification: `writeHandoffSummaryFile` throws plain `Error` with `Failed to write handoff summary to "<resolvedPath>": <reason>` (or ` (target: "<finalTargetPath>")` before the colon when a symbolic link resolves elsewhere). Validation reasons use clear English messages; system callback failures retain Node's error message/code. A write failure does not call `newSession`, keeps existing target contents intact, and uses the existing `finalizeFailure` rollback/cleanup path. Only after rollback completes, when `ctx.hasUI` is true, `ctx.ui.notify(error.message, "error")` is called once; success produces no notification and non-TUI modes stay silent. Notifying after rollback is required because TUI `navigateTree()` clears the chat area during rollback.

#### Confirmed: Config, Prompt, and `/handoff-settings` Screen

- Paths are built uniformly from Pi's exported `getAgentDir()` and `CONFIG_DIR_NAME`: config file `<agentDir>/pi-handoff/handoff.json`, global prompt `<agentDir>/pi-handoff/handoff.md`, project prompt `<cwd>/<CONFIG_DIR_NAME>/pi-handoff/handoff.md`.
- Config and prompt are read in `session_start` (the extension factory phase has no `ctx`, so cwd and project trust state are unavailable):
  - Missing `handoff.json` silently uses defaults; JSON parse failure, missing fields, or wrong types fall back per field to defaults, and unknown fields are ignored; `threshold` outside `0.7`–`0.95` is clamped; anomalies are collected as warnings and shown via `ctx.ui.notify` in `session_start` when `ctx.hasUI` is true, while non-TUI stays silent.
  - Prompt loading priority is "project (only when `ctx.isProjectTrusted()`) → global → built-in prompt"; missing files, read failures, or content empty after `trim()` count as not provided and fall back to the next priority; valid content is kept verbatim without modifying its body.
  - Triggers use only the config and prompt loaded in memory, without re-reading files; external edits take effect after `/reload` retriggers `session_start`.
- Config writing flow: for each change, construct complete JSON from the new in-memory values, write a temp file in the same directory and rename it to `handoff.json` (creating the directory if needed), and update in-memory config and displayed values only after the write succeeds; on failure, keep in-memory and displayed values unchanged and show an error inside the settings screen.
- `/handoff-settings` opens only when `ctx.mode === "tui"`; non-TUI returns directly with no output.
- The settings screen is drawn with `ctx.ui.custom`, visually and structurally referencing Pi's native `/settings` (`SettingsList` style): top/bottom full-width border lines drawn with `theme.fg("border", ...)` matching native `DynamicBorder` (separating it from the message area above and metrics below), with Pi theme, title/label-value columns, selection indicator, a short description line that changes with the selected item and bottom key hints (one blank line between description and key hints), and `truncateToWidth` for narrow terminals, without modifying the chat area.
- Settings items and interaction:
  - Title/group name: `Auto-Handoff`;
  - `<Up>` / `<Down>` move the selection between `auto` and `threshold` rows; the arrow marks the selected row and values are not changed directly;
  - `auto` row shows `true` / `false`; when `auto` is selected, `<Left>` / `<Right>` toggles it;
  - `threshold` row shows a percentage (such as `90%`); when `threshold` is selected, `<Left>` / `<Right>` changes it by `±1%` per step, stopping at the `70%` / `95%` boundaries;
  - `<Esc>` closes the settings screen.
- The component caches rendered lines internally and calls `invalidate()` plus `tui.requestRender()` when state changes.

#### Technology Choices and Project Structure

- See Sections 2–4 for technology choices, project structure, and module interfaces.

## 2. Technology Choices

- **Language/runtime**: TypeScript running in the Pi extension environment (Pi source requires Node >= 22.19); Pi loads TypeScript source directly through jiti with no build/bundle step.
- **Packaging**: standard Pi package; root `package.json` declares the extension entry through `pi.extensions: ["./src/index.ts"]`.
- **Runtime dependencies**: no third-party runtime dependencies; only Node standard library (`fs`, `path`, `os`, etc.); Pi host packages belong in `peerDependencies` (range `"*"`), not `dependencies`:
  - `@earendil-works/pi-coding-agent`
  - `@earendil-works/pi-ai`
  - `@earendil-works/pi-agent-core`
  - `@earendil-works/pi-tui`
  - `typebox`
- **Extension APIs**: `ExtensionAPI`'s `pi.on`, `pi.registerTool`, `pi.registerCommand`, `pi.sendUserMessage`, `pi.appendEntry`, `ctx.newSession`, `ctx.navigateTree`, `ctx.ui.custom`, `before_provider_request`, etc.; Pi itself is not modified.
- **UI**: `ctx.ui.custom` plus `@earendil-works/pi-tui` components, theme, and key-matching utilities for the settings screen; no extra UI library.
- **Config and files**: Node `fs`/`path`; JSON config, Markdown/plain-text prompt.
- **Type constraints**: `tsconfig.json` strict mode, `noEmit: true`; relative imports use `.ts` suffixes; erasable TypeScript syntax only (no `enum`, `namespace`, parameter properties, etc.).
- **Dev dependencies**: `typescript`, `@types/node`, `vitest`, `prettier`, `eslint`, `@eslint/js`, `typescript-eslint`.
- **Tooling config**:
  - `tsconfig.json`: strict type-checking;
  - `vitest.config.ts`: Vitest test config;
  - `eslint.config.js`: ESLint flat config + `typescript-eslint`;
  - `.prettierrc.json` / `.prettierignore`: Prettier config;
  - `package.json` scripts: `typecheck` (`tsc --noEmit`), `test` (`vitest run`), `lint` (`eslint .`), `format` / `format:check` (Prettier), `check` (typecheck / lint / format:check / test in order).

## 3. Project Structure Plan

```text
pi-handoff/
├── .doc/
│   ├── feature.md
│   ├── design.md
│   └── archive/
│       ├── archive-20261219.md
│       └── archive-20261222.md
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── eslint.config.js
├── .prettierrc.json
├── .prettierignore
├── src/
│   ├── index.ts              # extension factory: load config, register tools/commands/events, wire modules
│   ├── config.ts             # path construction, config/prompt loading and validation, config writing
│   ├── summary-tool.ts       # handoff_summary tool definition and tool-call result extraction
│   ├── summary-file.ts       # optional output file parsing, path/symlink resolution, atomic write
│   ├── providers.ts          # before_provider_request per-API tool_choice mappings
│   ├── handoff-controller.ts # state machine, trigger checks, event handling, summary flow coordination
│   ├── session-transfer.ts   # newSession setup/withSession, message injection, and state inheritance
│   └── settings-ui.ts        # /handoff-settings screen component and config save calls
└── test/
    ├── config.test.ts
    ├── summary-file.test.ts
    ├── providers.test.ts
    ├── summary-tool.test.ts
    ├── settings-ui.test.ts
    ├── handoff-controller.test.ts
    ├── session-transfer.test.ts
    ├── index.test.ts
    ├── engineering.test.ts
    └── e2e/                  # real Pi CLI + local mock model server + tmux TUI tests
                              # includes f01 system order, f02 session name, f03 unsolicited summary rejection
                              # and t11 file output (RPC + TUI)
```

Module responsibilities:

- `handoff-controller.ts`: manages the `idle / summaryPending / summarizing / finalizing` state machine and event routing;
- `session-transfer.ts`: handles old/new session switching, message injection, and model/thinking/tool inheritance;
- `providers.ts`: only modifies payloads per API; pure functions for unit testing;
- `config.ts`: file reading/writing and validation, independent of the Pi event system;
- `settings-ui.ts`: only the settings screen and calls to the config save interface;
- `summary-tool.ts`: only defines and creates the `handoff_summary` tool;
- `summary-file.ts`: only parses/resolves optional output paths and performs atomic file writes with error formatting;
- `handoff-controller.ts`: manages the handoff state machine, optional output path state, and failure rollback/notification;
- `index.ts`: wires the modules above and registers tools, events, and commands.

## 4. Core Structure Design

### 4.1 `config.ts`

```ts
interface HandoffConfig {
  auto: boolean;
  threshold: number;
}

interface LoadedHandoffSettings {
  config: HandoffConfig;
  summaryPrompt: string;
  warnings: string[];
}

const DEFAULT_HANDOFF_CONFIG: HandoffConfig; // fallback for the assembly layer before config is loaded

function loadHandoffSettings(ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">): LoadedHandoffSettings;

function writeHandoffConfig(config: HandoffConfig): void; // throws on failure

function clampThreshold(value: number): number; // pure function
```

- `loadHandoffSettings` is called on `session_start`: reads and validates `handoff.json`, falling back to defaults and collecting warnings when needed; reads `handoff.md` by project trust and priority and returns the resolved prompt; does not modify Pi state or write files.
- `warnings` collects non-fatal anomalies (JSON parse failures, field type errors, read failures, etc.), displayed by the caller via `ctx.ui.notify(..., "warning")` when `ctx.hasUI` is true; not shown in non-TUI modes.
- `writeHandoffConfig` only writes the complete config to `handoff.json` (temp file + rename, creating directories automatically) and throws on failure; callers ensure memory config and UI update only after a successful write.
- `clampThreshold` clamps the threshold to `0.7`–`0.95` and is tested separately as a pure function.
- Paths, default config, built-in prompt text, and warning messages are encapsulated inside the module.

### 4.2 `summary-tool.ts`

```ts
const HANDOFF_SUMMARY_TOOL_NAME = "handoff_summary";

function createHandoffSummaryTool(onSummary: (summary: string) => void): ToolDefinition;

function formatHandoffSummaryCall(args: unknown, options: HandoffSummaryRenderOptions, theme: Theme): string;
function formatHandoffSummaryResult(
  result: { content: Array<{ type: string; text?: string }> },
  isError: boolean,
  theme: Theme,
): string | undefined;
```

- Tool name `handoff_summary`, permanently active (does not set `defaultActive: false` at registration).
- Parameter schema: `Type.Object({ summary: Type.String({ description: "The complete handover document." }) })`.
- `description` describes its purpose normally; `promptGuidelines` states "do not call on your own; only call when explicitly selected by `tool_choice`".
- `constrainedSampling: { type: "json_schema", strict: "prefer" }`; `promptSnippet` is not set.
- `execute(toolCallId, params)`: Pi has validated params against the schema; call `onSummary(params.summary)`. `HandoffController.onSummaryCaptured` accepts only while state is `summarizing` and returns a boolean; when rejected, the tool returns an `isError: true` result with guidance to continue normally and does **not** set `terminate`, so unsolicited model calls cannot hijack a normal turn. Accepted calls return the minimal confirmation result (`content` confirmation text, `details: {}`, `terminate: true`).
- `renderCall`/`renderResult` follow the built-in `write` renderer layout and behavior described in Section 1.4 (default boxed shell, Markdown highlighting via `highlightCode`, collapsed 10-line preview with expandable footer, hidden success result, visible error result, safe handling of partial/invalid args, `Text`/`Container` reuse).
- `index.ts` calls `pi.registerTool(createHandoffSummaryTool((summary) => controller.onSummaryCaptured(summary)))` during extension load.

### 4.3 `providers.ts`

```ts
function forceSummaryToolChoice(api: string, payload: unknown): unknown | undefined;
```

- Pure function independent of Pi events or context; takes the API name and raw payload, modifies per the mappings in 1.2.3, and returns the modified payload.
- Unsupported APIs (including `pi-virtual` and unknown custom APIs) return `undefined`, meaning payload is unchanged.
- Internally split into per-API handlers for Vitest coverage by API; the Codex Responses fallback ("narrow tools + `tool_choice: "required"`") is handled internally too.
- Virtual models are not considered for now; the caller passes only `ctx.model.api`.

### 4.4 `handoff-controller.ts`

```ts
class HandoffController {
  constructor(pi: ExtensionAPI);

  onSessionStart(event: SessionStartEvent, ctx: ExtensionContext): Promise<void>;
  onSessionShutdown(): void;

  onInput(event: InputEvent, ctx: ExtensionContext): Promise<InputEventResult | undefined>;
  onToolCall(event: ToolCallEvent, ctx: ExtensionContext): Promise<void>;
  onMessageEnd(event: MessageEndEvent, ctx: ExtensionContext): Promise<void>;
  onBeforeProviderRequest(event: BeforeProviderRequestEvent, ctx: ExtensionContext): unknown;
  onAgentSettled(event: AgentSettledEvent, ctx: ExtensionContext): Promise<void>;

  onSummaryCaptured(summary: string): boolean;
  onHandoffCommand(args: string, ctx: ExtensionCommandContext): Promise<void>;

  getConfig(): HandoffConfig | undefined;
  updateConfig(next: HandoffConfig): void;
}
```

- Holds the state machine: `idle` / `summaryPending` / `summarizing` / `finalizing`; exposes read-only `getState()` for testing and debugging.
- Holds state data: `preSummaryLeafId`, `summaryToolResult`, `cachedUserMessages`, `pendingInternalAction`, `pendingSummaryFilePath`, current `config`, and `summaryPrompt`.
- `onSessionStart`: loads config and prompt, ensures `handoff_summary` is active, and restores cross-session transfer state.
- `onInput`: ignores `extension` source; caches input and returns `handled` during summarization; when idle, checks `auto` and threshold to decide whether to enter `summaryPending`.
- `onToolCall`: when idle, checks `auto` and threshold to decide whether to enter `summaryPending` and send `summary_prompt` through steering.
- `onMessageEnd`: recognizes the `summary_prompt` user message during summarization, records `preSummaryLeafId` before persistence, and switches to `summarizing`.
- `onBeforeProviderRequest`: when in `summarizing`, calls `providers.forceSummaryToolChoice(ctx.model.api, event.payload)`.
- `onSummaryCaptured`: called by the `handoff_summary` tool; accepts and records `summaryToolResult` only when state is `summarizing`, otherwise returns `false` so the tool reports an error without terminating the run.
- `onAgentSettled`: final success/failure decision (missing `summary_result`, `aborted`, or latest assistant message `stopReason` of `error` / `aborted` / `length` are all failures), sets `pendingInternalAction`, and schedules the internal `/handoff`.
- `onHandoffCommand`: consumes `pendingInternalAction` first (start idle summary / create new session / failure rollback); otherwise, when `state === "idle"`, parses/resolves the optional file argument, calls `beginCycle()`, records `pendingSummaryFilePath`, and sends the summary prompt (steer while streaming); non-idle manual invocations are ignored without touching the recorded path. `beginCycle()`/`resetCycleState()` clear the path.
- `finalizeSuccess`: after `summaryResult` is present, writes `pendingSummaryFilePath` via `writeHandoffSummaryFile` before capturing transfer state and calling `newSession`; write errors are handled separately from `newSession` errors, reuse `finalizeFailure` rollback/cleanup, and notify once after rollback when `ctx.hasUI` is true (`error.message`). If `newSession` is cancelled or fails, the written file is retained.
- `finalizeFailure`: rolls back/restores cached input (or restores editor-only fallback), resets cycle state in `finally`, and optionally invokes a post-rollback callback used for write-failure notification.
- `onSessionShutdown`: clears in-memory state.
- `getConfig` / `updateConfig` let `/handoff-settings` read and update in-memory config (`updateConfig` updates memory only, without writing files).

### 4.5 `session-transfer.ts`

```ts
interface TransferState {
  model?: { provider: string; id: string };
  thinkingLevel?: ThinkingLevel;
  activeTools: string[]; // non-MCP, non-handoff_summary user tools
}

interface CachedUserMessage {
  content: string | (TextContent | ImageContent)[];
}

interface NewSessionTransferInput {
  parentSession?: string;
  parentSessionName?: string;
  summaryResult: string;
  cachedMessages: CachedUserMessage[];
  transferState: TransferState;
}

const CACHED_USER_MESSAGE_TYPE = "pi-handoff-cached-user";

interface NewSessionMessagePlan {
  kickoffMessage: string;
  nextTurnMessages: CachedUserMessage[];
}

function captureTransferState(pi: ExtensionAPI, ctx: ExtensionContext): TransferState;
function restoreTransferState(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  reason?: SessionStartEvent["reason"],
): Promise<void>;
function completeTransferToNewSession(
  ctx: ExtensionCommandContext,
  input: NewSessionTransferInput,
): Promise<{ cancelled: boolean }>;
function rollbackFailedSummary(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  input: { preSummaryLeafId: string; cachedMessages: CachedUserMessage[] },
): Promise<void>;
```

- `captureTransferState`: captures the old session's current model `provider/id`, current thinking level (`pi.getThinkingLevel()`), and active tool list (filtering out `mcp__*`, MCP resource tools, and `handoff_summary`).
- `restoreTransferState`: on a new extension instance's `session_start` with `reason === "new"` (the optional `reason` parameter lets callers guard; omitting it performs restoration), reads the `pi-handoff-transfer` custom entry, finds the model, then restores model, thinking level, and `[...tools, "handoff_summary"]`; if the model is missing or restoration fails, it does not overwrite defaults and continues restoring thinking level and tools.
- `completeTransferToNewSession`: calls `ctx.newSession({ parentSession, setup, withSession })`; `setup` appends the `pi-handoff-transfer` custom entry and, when `parentSessionName` is non-empty after trimming, appends `session_manager.appendSessionInfo(parentSessionName)` with no user messages; `withSession` stages each cached message via `replacedCtx.sendMessage({ customType: CACHED_USER_MESSAGE_TYPE, content, display: true }, { deliverAs: "nextTurn" })` in order and then calls `replacedCtx.sendUserMessage(summary_result)`; returns `{ cancelled }`.
- `buildNewSessionMessagePlan(summaryResult, cachedMessages)` returns `{ kickoffMessage: summaryResult, nextTurnMessages }` with cloned cached content; `rollbackFailedSummary` waits for idle, calls `ctx.navigateTree(preSummaryLeafId, { summarize: false })`, appends a `custom` marker entry to persist the leaf, joins cached text with `\n\n` before existing editor text, writes real `ImageContent` to temp files, and inserts paths at matching positions.
- Pure logic for filtering inherited tools, building the new-session message sequence, and formatting rollback text is split into independently testable functions: `filterTransferableTools`, `buildNewSessionMessagePlan`, `formatRollbackText`; `restoreCachedMessagesToEditor` restores editor content for failure rollback and when `preSummaryLeafId` is missing.

### 4.6 `settings-ui.ts`

```ts
function registerHandoffSettingsCommand(
  pi: ExtensionAPI,
  options: {
    getConfig(): HandoffConfig;
    saveConfig(next: HandoffConfig): Promise<void> | void;
  },
): void;
```

- Registers the `/handoff-settings` command; non-TUI modes return directly with no notification.
- Draws a standalone settings screen with `ctx.ui.custom`, visually referencing native `/settings`'s `SettingsList` style; uses Pi theme and `truncateToWidth`.
- Layout: top/bottom borders (`theme.fg("border", "─".repeat(width))`, matching Pi native `DynamicBorder`'s `theme.fg("border", ...)`), title, label/value columns, blank line, a short description that changes with the selected item, blank line, and bottom key hints; the description is `Enable or disable automatic handoff` when `auto` is selected and `Context usage threshold (70%–95%)` when `threshold` is selected.
- Screen state: a local config copy initialized from `getConfig()`, current selection `auto` / `threshold` (initially `auto`), and an error message string.
- Keys: `<Up>/<Down>` switch selection between `auto` / `threshold` without saving config; when `auto` is selected, `<Left>/<Right>` toggles `auto` between `true` / `false`; when `threshold` is selected, `<Left>/<Right>` adjusts `threshold ± 0.01`; threshold is clamped to `0.7`–`0.95` and reaching a boundary does not trigger a save; `<Esc>` closes.
- Every change calls `saveConfig(next)`; success updates local config and clears errors, while failure keeps local config and displayed values unchanged and shows the error inside the screen.
- State changes call `invalidate()` and `tui.requestRender()`; threshold formatting, step clamping, and key actions are split into pure functions `formatThresholdPercent`, `adjustThreshold`, and `resolveSettingsKeyAction` for testing.

### 4.7 `index.ts`

```ts
export default function (pi: ExtensionAPI): void;
```

- Creates `HandoffController(pi)`.
- During extension load, calls `pi.registerTool(createHandoffSummaryTool((summary) => controller.onSummaryCaptured(summary)))`.
- Registers all event handlers and delegates them to the controller: `session_start`, `session_shutdown`, `input`, `tool_call`, `message_end`, `before_provider_request`, `agent_settled`.
- Registers `/handoff` and calls `controller.onHandoffCommand(args, ctx)` in its handler, forwarding the optional file argument unchanged.
- Registers `/handoff-settings`: `getConfig: () => controller.getConfig() ?? DEFAULT_HANDOFF_CONFIG`; `saveConfig` calls `writeHandoffConfig(next)` first and calls `controller.updateConfig(next)` only after success.

### 4.8 `summary-file.ts`

```ts
function parseHandoffFileArg(args: string): string | undefined;
function resolveHandoffFilePath(file: string, cwd: string, homeDir?: string): string;
function writeHandoffSummaryFile(filePath: string, summary: string): void;
```

- `parseHandoffFileArg`: trims leading/trailing whitespace; empty/whitespace-only returns `undefined`; otherwise returns the whole trimmed remainder as one path, keeping internal spaces and literal quote characters.
- `resolveHandoffFilePath`: expands bare `~` or `~/...` using `homeDir` (default `os.homedir()`), returns absolute paths as-is, and resolves relative paths with `path.resolve(cwd, file)` using the cwd captured at command invocation time.
- `writeHandoffSummaryFile`: resolves multi-level symlink chains (including dangling links) with `lstat`/`readlink` up to 40 hops, rejects symlink cycles/directories/special files with clear reasons, recursively creates missing final parent directories, writes UTF-8 summary content verbatim to an exclusive same-directory temp file (preserving existing permission bits when replacing), and renames it onto the final target; cleans up temp files on failure and wraps all errors as `Failed to write handoff summary to "<resolvedPath>"...: <reason>`. It performs no `fsync` and does not preserve ACLs/xattrs.

## 5. Open Issues

None. Implementation and design remain consistent.
