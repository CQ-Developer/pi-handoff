# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-12-22

### Added

- `handoff_summary` now renders like the built-in `write` tool: a Markdown-highlighted preview of the first 10 lines with an expandable line-count footer, full content when expanded, hidden success text, red error text, and safe handling of partial or invalid arguments.
- New handoff sessions inherit the parent session's `session_info` name when the parent was named; unnamed parents keep the default `firstMessage` display, and later manual renames override the inherited name.
- Unsolicited `handoff_summary` calls outside an active summarization are rejected with an error result without terminating the current run or recording a summary.
- Added regression and real-environment tests for message ordering, session name inheritance, summary rendering, and unsolicited summary rejection.

### Changed

- New-session injection now stages cached user messages with `sendMessage(..., { deliverAs: "nextTurn" })` as `pi-handoff-cached-user` custom messages before sending `summary_result`, so the initial system message is persisted first and all cached inputs enter the same first model request in order.
- Updated design, requirements, and README documentation for the new session ordering, session name inheritance, summary rendering, and unsolicited tool-call guard.
- Archived the 2026-12-22 bugfix delivery record under `.doc/archive/archive-20261222.md`.

### Fixed

- Fixed the new handoff session's initial `system` message being persisted after `summary_result` and cached user messages when cached inputs existed.
- Fixed child sessions being able to hijack a normal turn by calling `handoff_summary` on their own.

## [1.0.0] - 2026-12-19

### Added

- GitHub Actions CI and release workflows; releases publish `@chen_hu_hu/pi-handoff` via npm Trusted Publishing and create GitHub Releases with tarball and checksums.
- Release metadata, `files` allowlist, `LICENSE`, and scoped package name `@chen_hu_hu/pi-handoff`.

### Changed

- `/handoff-settings` now uses list selection: `<Up>`/`<Down>` move the arrow, `<Left>`/`<Right>` toggle `auto` or adjust `threshold` by 1%.
- `/handoff-settings` uses top and bottom border lines, a short dynamic description, and spacing matching Pi's native `/settings` style.
- Project documentation translated to English; completed task specification archived under `.doc/archive/archive-20261219.md`.

### Fixed

- TUI settings end-to-end test waits for the threshold row value instead of matching the description text.

## [0.1.0] - 2026-12-19

### Added

- Initial release.
- Automatic handoff triggered by tool calls or user input when context usage reaches the configured threshold.
- Manual `/handoff` command, working both when idle and while the model is streaming.
- `/handoff-settings` TUI screen for toggling automatic handoff and adjusting the threshold.
- Structured `handoff_summary` tool forced through `before_provider_request` for all built-in chat APIs.
- New session transfer of model, thinking level, and non-MCP tool selection, plus session-tree rollback on failure.
- Config and prompt loading from Pi's global and trusted project directories.
