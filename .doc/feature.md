# Automatic Handoff Extension Requirements

## 1. Background

When Pi Coding Agent works on long-running tasks, the model keeps thinking and calling tools, and context grows continuously. When context usage reaches the threshold, the extension must perform a handoff automatically: ask the model to summarize the current session and start a new session from that summary so work can continue. The default threshold is 90% (config value `0.9`).

Pi source location: `~/project/github/pi`.

Terminology:

- `summary_prompt`: the prompt template that asks the model to summarize the current session.
- `summary_result`: the `summary` string argument passed by the model when it calls the `handoff_summary` tool, i.e. the handover document text.

## 2. Scope and Assumptions

- The extension is implemented as an independent extension without modifying Pi itself.
- Pi's automatic compaction must be disabled when installing the extension (`compaction.enabled: false`). The extension does not detect, modify, or override whether the user later re-enables automatic compaction.
- The new session inherits the old session's current model, thinking level, and tool selection, and inherits the parent session's display name when the parent has a `session_info` name.
- No extra continuation instruction is appended to the new session; the requirement to continue unfinished work is included in `summary_prompt` and written into `summary_result` by the model.
- The `auto` setting only controls automatic triggering; manual `/handoff` remains available when `auto: false`.
- The optional output file is available only through manual `/handoff <file>`; automatic triggers and `/handoff` without arguments do not write files.
- Core handoff logic is not limited by run mode and triggers from the same events in Pi's TUI, RPC, print, and json modes; non-TUI modes show no additional prompts.
- `/handoff-settings` is available only in interactive TUI mode; non-TUI modes provide no settings screen and show no additional prompts.

## 3. Handoff Mechanism

1. When context reaches the threshold and handoff is triggered, `summary_prompt` is sent to the model as a user message, asking it to summarize the full current session.
2. Once `summary_result` is obtained, if manual `/handoff <file>` specified a target, write `summary_result` verbatim to that file before creating the new session. Missing parent directories are created; existing regular files are replaced atomically while following symbolic links and keeping the links intact; directory, special-file, or write failures are treated as handoff failures. If new-session creation is subsequently cancelled or fails, the already-written file is kept.
3. In the new session, the initial system prompt/tool message is persisted first, followed by `summary_result` as a real user message.
   - When triggered by a tool call: the new session messages are the system prompt and `summary_result`.
   - When triggered by user input: the new session messages are the system prompt, `summary_result`, and cached user messages in order; all are sent together in the first model request. Cached messages are staged through `sendMessage(..., { deliverAs: "nextTurn" })` with custom type `pi-handoff-cached-user` before the single `sendUserMessage(summary_result)` trigger; they persist as `custom_message` entries after `summary_result` and are converted to user-role model messages for the first request.
4. If the parent session has a manual `session_info` name, the new session records the same name through `session_info` during setup; an unnamed parent writes no `session_info`, and a later manual rename of a child overrides the inherited name for subsequent handoffs.

## 4. Triggering Mechanism

### 4.1 Threshold Rules

- Context usage is defined as the current context token count divided by the model's context window.
- If context usage is unavailable or cannot be determined, no handoff is triggered.
- Handoff triggers when context usage reaches the threshold (`>= threshold`).
- The threshold is checked at only two points: when a tool call is requested and when user input is received; it is not checked again after tool results return or after a user message is added to context.
- For tool-call triggers, the check happens when the tool call is requested, before tool results exist, so tool results do not participate in deciding whether the threshold is reached. After the threshold is reached, the tool runs normally and its result is sent to the model together with `summary_prompt`, so the tool result is included in the summarized context and reflected in `summary_result`.
- For user-input triggers, the check excludes the newly received, not-yet-sent user message; that message is cached and sent later in the new session.
- If the context only reaches the threshold after a tool result returns, handoff is not triggered immediately; it waits for the next tool-call request or next user input.

### 4.2 Tool-Call Trigger

Models call tools repeatedly on long-running tasks, and context grows with each step. When context reaches the threshold, handoff is triggered while sending the next tool-call result.

Flow:

1. A tool call is requested.
2. Check whether context has reached the threshold.
3. When the threshold is reached:
   1. Run the tool call normally and obtain the tool result.
   2. Send the tool result and `summary_prompt` to the model together.
   3. Obtain `summary_result` and send it directly as the new session's first user message.
4. When the threshold is not reached, run the tool normally and return the result.

Message order requirements:

- Regardless of whether the model calls tools in a batch, `summary_prompt` is always sent as the last user message, appended after all tool results.
- It is sent after the current assistant turn's tool calls and results finish and before the next model request.

Example old-session message order when triggered:

```text
{tool_result}
{tool_result}
{summary_prompt}
```

Example new-session message order:

```text
{system}
{summary_result}
```

### 4.3 User-Input Trigger

When the model responds normally without calling tools and context has already reached the threshold, handoff is not triggered immediately; it waits for the user's next input.

Flow:

1. User input arrives.
2. Check whether context has reached the threshold.
3. When the threshold is reached:
   1. Cache the user message.
   2. Send `summary_prompt` as a user message and obtain `summary_result`.
   3. Start a new session.
   4. In the new session, send `summary_result` followed by the cached user messages in order.
   5. Clear the user message cache.
4. When the threshold is not reached, continue the normal conversation.

User message caching rules:

- The user message that triggers the handoff and any messages sent during summarization are all cached in submission order.
- If N messages are cached, the new session sends `summary_result` followed by those N messages in order in the same initial model request.
- If the user sends multiple messages during summarization, their original order must be preserved.
- Caching covers the triggering user message and all user input arriving during summarization; messages injected by the extension or other extensions are excluded.
- Caching preserves complete message content, including text and image attachments. Input source is not limited to TUI; user input in RPC and other modes is cached by the same rules.

Example old-session message order when triggered:

```text
{summary_prompt}
```

Example new-session message order (all in the first model request; cached messages are persisted as `custom_message` entries and converted to user-role model messages):

```text
{system}
{summary_result}
{cached_user_message}
{cached_user_message}
```

### 4.4 Manual Trigger

The extension registers `/handoff` in TUI and RPC modes so the user can trigger handoff manually. Syntax: `/handoff [file]`.

- Argument parsing: trim leading and trailing whitespace; an empty or whitespace-only argument means no file; the entire remaining string is one path, so internal spaces are preserved and quotes are treated as literal characters (no quote parsing).
- Path resolution: `~` and `~/...` expand to the current user's home directory; absolute paths are used as-is; relative paths are resolved against `<cwd>` at command invocation time.
- Output file behavior: write the raw `summary_result` string exactly as received (no trimming, extra trailing newline, title, or timestamp); create missing parent directories recursively; replace an existing regular file atomically through a temporary file and rename in the same directory, preserving the existing file's permission bits and keeping symbolic links intact; follow multi-level links and create the final target of a dangling link; reject directory, special-file, symlink-cycle, and write errors. Never write a file when no argument is given, when triggered automatically, or when summarization fails, is aborted, or is truncated.
- `/handoff` without arguments when idle: follows the handoff mechanism in Section 3: sends `summary_prompt`, waits for `summary_result`, creates a new session, and sends `summary_result` as the first user message to trigger a model response.
- `/handoff` while the model is streaming: does not wait, reject, or abort the current run; `summary_prompt` is sent after the current assistant turn's tool calls and results finish and before the next model request; subsequent behavior matches the tool-call trigger.
- `/handoff <file>` uses the same idle/streaming flow and additionally writes `summary_result` to the resolved target before creating the new session.
- Ignored while a handoff is already in progress; the already-recorded target path is not replaced.

### 4.5 Summary Request Rules

- Define the summary tool `handoff_summary` with JSON parameter shape `{ "summary": string }`, where `summary` is the handover document text.
- `handoff_summary` stays permanently active: it is always in the active tool list and declared to the model throughout the session. Its `description` describes its purpose normally, and `promptGuidelines` states the calling rule: the model must not call it on its own unless explicitly selected through `tool_choice`. The extension maintains this tool permanently; it is excluded from user tool selection and from the new-session tool inheritance list.
- On successful summarization, the old session keeps the `summary_prompt` user message, the assistant tool-call message for `handoff_summary`, and the corresponding tool-result message.
- Message cleanup on failed summarization is described in Section 5.
- Summary requests use the current session model and current thinking level, with no extra output length cap; limits are determined by Pi and the model's own maximum output and context constraints.
- `summary_prompt` requires the model to call `handoff_summary` exactly once and put the complete handover document in the `summary` argument; it must not call other tools or write files; `summary` contains only the document itself, with no extra preamble or suffix.
- Summary requests force `handoff_summary` through request parameters; only Pi's built-in chat APIs are supported, and unrecognized custom APIs are not handled.
- A successful `handoff_summary` call ends with terminating behavior and does not trigger an extra follow-up model request; `summary_result` is taken directly from the tool argument's `summary` field without trimming or modification.
- `handoff_summary` TUI rendering matches the built-in `write` tool: a bold `handoff_summary` title with a Markdown-highlighted preview of the first 10 lines, a muted `... (N more lines, T total, <expand hint>)` footer when truncated, full content when expanded, no success result text (`Handoff summary recorded.` hidden), and red error text on failure; partial or invalid arguments render safely without crashing.
- Success condition: the summary request completes normally and the model calls the `handoff_summary` tool; tool parameters are validated by Pi against the schema. If the model does not call the tool, the run errors, the run is aborted, or the response is truncated by output length, it is treated as failure.
- Unsolicited `handoff_summary` calls outside an active summarization are rejected by the tool with an error result and do not terminate the current run or record a summary, so a normal conversation cannot be hijacked by a model that misreads a handover document as a summary instruction.

### 4.6 User Input and Commands During Summarization and Streaming

- While the model is still streaming and summarization has not started: user input is neither intercepted nor cached, and follows Pi's native input handling; streaming user input alone never starts handoff, which still occurs on a tool-call request or when user-input trigger conditions are met.
- Once summarization has started: user messages are cached in order and intercepted, and do not enter the old session.
- Entering `/handoff` again during summarization is ignored; handoff is not restarted.
- Other extension commands and built-in commands during summarization (such as `/new`, `/compact`, `/quit`) are not intercepted by the extension and run with Pi's native behavior; if they cause the current session to switch, be replaced, or exit, the extension clears the handoff state and stops the flow.

## 5. Failure Handling

- No additional retry mechanism is implemented; Pi's built-in retry mechanism is used.
- When the summary request fails after retries are exhausted, is aborted, does not complete normally, or does not produce a valid `handoff_summary` tool result:
  - No new session is created;
  - The old session's current branch is rolled back to the position before this summary request; this summary's `summary_prompt` and assistant tool call/response (including errors or partial responses) no longer belong to the current branch, do not enter later context, and are not shown in the current chat UI;
  - After rollback, an extension state entry is recorded to persist the rolled-back branch position; immediately exiting or reopening the session still lands on the rolled-back branch;
  - The abandoned summary branch remains in the session tree and is not physically deleted.
  - Cached user messages are restored to the editor: text is joined in original order with blank lines `\n\n`, placed before any existing editor text (also separated by a blank line), preserving existing drafts; path text from pasted images in TUI is preserved verbatim; actual image attachments are written to temporary image files and their temporary file paths are inserted at the corresponding positions in the restored text.
- Cancellation of new-session creation is treated as failure: no retry, remain in the old session; cached user messages, if any, are restored to the editor. An output file already written before new-session creation is kept.
- If writing the optional output file fails:
  - No new session is created; perform the same failure rollback described above, including appending the rollback state marker and restoring cached user messages to the editor;
  - Existing target file contents remain unchanged, and temporary files are cleaned up;
  - In TUI mode (`ctx.hasUI` true), show one error notification after rollback completes, containing the resolved target path (and the final target path when reached through a symbolic link) and the failure reason; show no extra notification on success and no extra output in non-TUI modes.
- If the summary fails, is aborted, or is truncated, do not create or modify the output file even when `/handoff <file>` was requested.
- If the user submits input again later and context is still at or above the threshold, the user-input trigger runs again.

## 6. `summary_prompt` Configuration

### 6.1 Built-in Prompt

The built-in `summary_prompt` is:

```text
Review the entire conversation and create a handover document by calling the `handoff_summary` tool exactly once. Pass the complete document as the `summary` argument. Do not call any other tools and do not write any files.

Write the handover document in the same language as the user's messages. The `summary` argument must contain only the document itself, without any preamble or closing remark.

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
- End with a clear instruction telling the next session to continue the unfinished task from where it left off without waiting for the user to ask, unless the user's next message gives a new instruction.
```

### 6.2 Custom Prompts

Users can customize `summary_prompt` in two locations:

- Global: `~/.pi/agent/pi-handoff/handoff.md`
- Project: `.pi/pi-handoff/handoff.md`

Priority from highest to lowest:

1. `.pi/pi-handoff/handoff.md` (effective only when the project is trusted)
2. `~/.pi/agent/pi-handoff/handoff.md`
3. Built-in prompt

If the project is not trusted, the project-level `handoff.md` is ignored and loading falls back to the global file or the built-in prompt.

## 7. Config File and TUI Settings

### 7.1 Config File

The config file path is `~/.pi/agent/pi-handoff/handoff.json`.

Default config:

```json
{"auto":true,"threshold":0.9}
```

- `threshold` range is `0.7`–`0.95`.
- Out-of-range values are clamped to the nearest boundary.

### 7.2 TUI Settings

The extension registers a separate `/handoff-settings` command to configure `Auto-Handoff` interactively in TUI. It opens a standalone settings screen similar to `/settings`; all settings are displayed and changed only there, with no changes to the TUI chat area. Pi's built-in `/settings` has no extension settings entry point, so Pi itself is not modified.

Settings and keys:

- `<Up>` / `<Down>` move the current selection between the `auto` and `threshold` rows; the arrow `→` marks the selected row and values are not changed directly.
- `auto`: when `auto` is selected, `<Left>` / `<Right>` toggle `true` / `false`.
- `threshold`:
  - Displayed as a percentage (e.g. `90%`), while the stored config value remains a decimal (e.g. `0.9`);
  - Range is `0.7`–`0.95`;
  - When `threshold` is selected, `<Left>` / `<Right>` adjust it by 1% per step (internal step `0.01`);
  - No further change at the boundaries.
- Press `<Esc>` to close the settings screen.

For every settings change: first write the config back to `~/.pi/agent/pi-handoff/handoff.json` (creating the file if needed), then update the in-memory config only after the write succeeds.

### 7.3 Reading Config and Prompt, and When Changes Take Effect

- The extension loads config and prompt at startup and session initialization; it does not re-read files on every trigger.
- After external edits to `handoff.json` or `handoff.md`, use Pi's `/reload` to apply them.
- Changes made through `/handoff-settings` write the config back to `handoff.json` first and update in-memory config after a successful write; no `/reload` is needed.
- If `handoff.json` is missing or unreadable, defaults are used; on JSON parse failure, missing fields, or wrong field types, fall back per field to defaults or ignore invalid values; out-of-range `threshold` is clamped to `0.7`–`0.95`. Warnings are shown if the current mode has UI; non-TUI modes show no extra prompts.
- If `handoff.md` is missing, unreadable, or empty after trimming whitespace, that priority is treated as not providing a prompt and loading falls back to the next priority (project → global → built-in).
