# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-19

### Added

- Initial release.
- Automatic handoff triggered by tool calls or user input when context usage reaches the configured threshold.
- Manual `/handoff` command, working both when idle and while the model is streaming.
- `/handoff-settings` TUI screen for toggling automatic handoff and adjusting the threshold.
- Structured `handoff_summary` tool forced through `before_provider_request` for all built-in chat APIs.
- New session transfer of model, thinking level, and non-MCP tool selection, plus session-tree rollback on failure.
- Config and prompt loading from Pi's global and trusted project directories.
