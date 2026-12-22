# pi-handoff

Automatic handoff extension for Pi: when context usage reaches the threshold, ask the model to summarize the current session and continue the task in a new session.

## Prerequisite

Disable Pi's automatic compaction before using this extension (`compaction.enabled: false`). Edit `~/.pi/agent/settings.json`:

```json
{
  "compaction": {
    "enabled": false
  }
}
```

The extension does not detect, modify, or override this setting. If automatic compaction is re-enabled later, you are responsible for any interaction between compaction and handoff.

## Install

Support is available for local directories, Git repositories, and npm packages (replace the example paths and sources as needed):

```bash
# Local directory
pi install ./pi-handoff

# Git repository (optionally pin a branch, tag, or commit)
pi install git:github.com/CQ-Developer/pi-handoff@v1.1.0

# npm package
pi install npm:@chen_hu_hu/pi-handoff@1.1.0
```

Try it without installing:

```bash
pi -e ./pi-handoff/src/index.ts
```

## Commands

- `/handoff [file]`: manually trigger handoff; the optional `file` also writes the summary to that file before continuing in a new session.
  - Argument parsing: leading/trailing whitespace is trimmed; empty or whitespace-only arguments mean no file; the whole remaining argument is one path, so internal spaces are kept and quotes are literal characters.
  - Path resolution: `~` and `~/...` expand to the current user's home directory; absolute paths are used as-is; relative paths resolve against `<cwd>` at invocation time.
  - File behavior: writes the raw `summary_result` verbatim (no trimming, timestamp, title, or added trailing newline), creates missing parent directories recursively, and atomically replaces existing files via a same-directory temporary file plus rename. Symbolic links are followed (including dangling links) while keeping the link intact, and existing file permission bits are preserved. Directory targets, special files, symlink cycles, and write errors are rejected.
  - No file is written for `/handoff` without arguments, for automatic triggers, or when summarization fails, is aborted, or is truncated. If new-session creation is later cancelled or fails, an already-written file is kept.
  - On file write failure: no new session is created; the old session rolls back to the pre-summary branch, cached input is restored, and in TUI an error notification containing the resolved target path and reason is shown after rollback. Successful handoffs show no extra notification, and non-TUI modes produce no extra output.
  - When idle, sends the summary prompt immediately and starts summarization.
  - While the model is streaming, queues the summary prompt through steering; it is sent after the current turn's tool calls and results finish.
  - Ignored if a handoff is already in progress; the already-recorded target path is not replaced.
  - Still available when `auto: false`.
- `/handoff-settings`: opens the `Auto-Handoff` settings screen in TUI mode only; returns silently in non-TUI modes.
  - `<Up>` / `<Down>`: moves the selection between the `auto` and `threshold` rows (the arrow marks the selected row) without changing values.
  - `<Left>` / `<Right>`: toggles `true` / `false` when `auto` is selected; adjusts the threshold by `±1%` when `threshold` is selected.
  - `<Esc>`: closes the screen.
  - Every change is written to the config file immediately; if writing fails, the old value is kept and an error is shown.

## Automatic Triggering

The default config is `{"auto":true,"threshold":0.9}`, which triggers at 90% context usage. The extension checks the threshold at two points only:

- When a tool call is requested: if the threshold is reached, the tool runs normally and `summary_prompt` is queued through steering as the last user message.
- When user input arrives: if the threshold is reached, the input is cached; summarization runs first, then the cached input is sent in the new session together with `summary_result`.

User input received during summarization is cached in order (text and images preserved) and never enters the old session. On success, a new session is created with the initial system message first, followed by `summary_result` and all cached user messages; cached messages are staged with `deliverAs: "nextTurn"` as `pi-handoff-cached-user` custom messages (persisted as `custom_message` entries and sent to the model as user-role messages) so they all enter the first model request in order. The new session inherits the old session's model, thinking level, non-MCP tool selection, and parent session name when the parent was named. If summarization fails, optional file writing fails, or new-session creation is cancelled, the session tree rolls back to the pre-summary branch, a rollback marker is appended, and cached user messages are restored to the editor. Automatic triggers never write output files.

## Configuration and Summary Prompt

- Config file: `~/.pi/agent/pi-handoff/handoff.json`
  - `auto`: boolean, default `true`; controls automatic triggering only and does not affect manual `/handoff`.
  - `threshold`: `0.7`–`0.95`, default `0.9`; values outside the range are clamped.
  - If the file is missing, defaults are used. Parse failures, missing fields, or wrong types fall back per field to defaults and produce warnings when a UI is available.
- Summary prompt priority:
  1. Project `.pi/pi-handoff/handoff.md` (only when the project is trusted)
  2. Global `~/.pi/agent/pi-handoff/handoff.md`
  3. Built-in system prompt
  - Missing files, read failures, or content that is empty after trimming fall back to the next priority; valid content is used verbatim.

Config and prompt are read when the extension loads or the session initializes. External file changes take effect after `/reload`; changes made through `/handoff-settings` take effect immediately without `/reload`.

## How It Works and Limitations

- The `handoff_summary` tool stays permanently active, and summary requests are forced to call it through `before_provider_request`. Only Pi's built-in chat APIs are supported; request payloads are left unchanged for `pi-virtual` and unknown custom APIs.
- `handoff_summary` is rendered like the built-in `write` tool: a Markdown-highlighted preview of the first 10 lines with an expandable line-count footer, full document when expanded, and no success confirmation text; errors are shown in red.
- Summarization succeeds only when the request completes normally and `handoff_summary` is called successfully; missing tool calls, errors, aborts, and truncation all trigger failure rollback. Unsolicited `handoff_summary` calls outside an active summarization are rejected with an error result without terminating the current run.
- Pi itself is not modified and there are no third-party runtime dependencies; Pi host packages are declared in `peerDependencies`.

## Development

```bash
npm install
npm run check
npm run test:unit
npm run test:e2e
```

- `npm run check` runs `typecheck`, `lint`, `format:check`, and `test` (unit + end-to-end tests) in order.
- End-to-end tests start the real `pi` CLI against a local mock OpenAI-completions server and never call a real model; TUI tests require `tmux`.
