# 问题排查与修复记录

日期：2026-12-21

本文档记录在使用 `pi-handoff` 后于 Pi Session Tree 中观察到的问题、基于真实会话文件和 Pi 源码的排查结果，以及当前结论。相关代码修复已实施并在 `.doc/task.md` 中记录验证结果。

## 1. 新 handoff 会话中初始 system 消息不是第一条

### 现象

当新会话携带缓存的用户消息（`N > 0`）创建时，`pi-handoff` 创建的新会话中，初始 `role: "system"` 消息出现在注入的 `summary_result` 用户消息之后。

Session Tree（截图 1）：

```text
user: 交接文档...
[system]
user: 等待用户指示
...
```

在 `2026-12-21T03-38-03-663Z_01a296ad-840f-7269-b6b1-d512c32a2090.jsonl` 中确认：

```text
第 2 行  model_change
第 3 行  thinking_level_change
第 4 行  custom: pi-handoff-transfer
第 5 行  user: "# 交接文档（pc-agent：P-01～P-07 ...）"   <- summary_result
第 6 行  model_change                                     <- restoreTransferState 调用 setModel
第 7 行  system                                           <- 初始完整 prompt/tools
第 8 行  user: "等待用户指示"                              <- 缓存的触发输入
第 9 行  assistant toolCall bash
第 10 行 toolResult
第 11 行 assistant 最终回复
```

这是一次用户输入触发的 handoff，`N = 1`：`summary_result` 在 `setup` 中注入，`等待用户指示` 在 `withSession` 中发送以触发第一次模型运行。

作为对比，`2026-12-21T07-52-36-139Z_01a29796-8e2b-7269-b6b1-d51709cfdc96.jsonl` 是一次 `N = 0` 的 handoff，其顺序为：

```text
第 4 行  custom: pi-handoff-transfer
第 5 行  model_change
第 6 行  system       <- 第一条
第 7 行  user         <- summary_result
第 8 行  assistant
```

因此 `N = 0` 时初始 system 消息位于第一条，而 `N > 0` 时位置错误。

### 根因

在 `src/session-transfer.ts` 中，`completeTransferToNewSession` 向 `ctx.newSession()` 传入 `setup` 回调：

- `setup` 追加 `pi-handoff-transfer`，并在 `N > 0` 时通过 `sessionManager.appendMessage()` 直接追加 `summary_result` 以及前 `N - 1` 条缓存用户消息。
- 第一次 agent 运行直到 `withSession` 调用 `sendUserMessage(last cached message)` 或 `sendUserMessage(summary_result)` 时才被触发。

Pi 的 `AgentSessionRuntime.newSession`（`packages/coding-agent/src/core/agent-session-runtime.ts`）的执行顺序：

1. 创建替换用的 runtime/session；
2. 执行 `options.setup(sessionManager)` 和 `refreshContext()`；
3. 执行 `finishSessionReplacement()`：绑定扩展 / 触发 `session_start`，然后调用 `withSession`；
4. `withSession` 调用 `sendUserMessage`，启动第一次 agent 运行。

Pi 只在第一次 agent 运行期间创建并持久化初始 system 消息：

- `AgentSession._prepareRun()` 调用 `_preparePromptAndToolLoadout()`，将当前 prompt sections 与 `getCurrentSystemMessage(messages)` 对比；若尚不存在 system 消息，则返回完整 system 消息补丁。
- `agent-loop.ts` 的 `runAgentLoop()` 调用 `declareToolChanges()`，将初始工具声明附加到待处理的 system 消息上，并构建 `currentContext.messages = [...context.messages, ...initialMessages]`。
- `message_end` 通过 `sessionManager.appendMessage()` 持久化 system 消息。

由于 `setup` 已经持久化了用户消息，最终持久化顺序变成：

```text
user(summary_result)
user(前 N-1 条缓存消息)
system(初始 prompt + tools)
user(触发首轮请求的最后一条消息)
```

`refreshContext()` 加载的 `agent.state.messages` 也已经包含 `setup` 写入的用户消息，因此待处理的 system 消息被追加在它们之后，而不是索引 0 处。

### 影响

- 违反 `.doc/feature.md` §3 要求的消息顺序：`system -> summary_result -> 缓存用户消息`，且都在首次模型请求中发送。
- 违反 `packages/coding-agent/docs/session-format.md` 中记录的 Pi 会话格式约定：首次请求写入位于开头的 system 消息，用于声明 prompt 和工具集。
- 对 `supportsMidConvoSystemMessages: true` 的模型/API，Pi 的 `resolveTranscript()` 会原位保留 system 消息，因此 provider 请求可能出现用户消息位于开头 system prompt/工具声明之前。
- 对不支持中间 system 消息的 API，`collapseSystemMessages()` 会把 system 消息折叠到开头，掩盖请求层的问题，但持久化 transcript、Session Tree 和 HTML 导出中初始 system 消息仍然不在首位。
- 现有 e2e 测试只断言用户消息内容和经过 Pi provider 层折叠后的 `requests[2].messages[0].role`，因此没有发现原始 transcript 的顺序问题。

### 验证

使用现有 mock OpenAI-completions RPC e2e 环境复现：用户输入触发、`N = 1` 的 handoff 生成的原始会话顺序为 `user(summary_result) -> model_change -> system -> user(cached input) -> assistant`。

### 更新后 Pi 源码检查

检查 Pi 源码 HEAD `ff0200b823`（版本 1.10.0）与之前检查的提交 `07896219eb` 对比，以下相关文件没有变化：

- `packages/coding-agent/src/core/agent-session-runtime.ts`
- `packages/coding-agent/src/core/agent-session.ts`
- `packages/agent/src/agent-loop.ts`
- `packages/coding-agent/src/core/session-manager.ts`
- `packages/coding-agent/src/core/system-prompt.ts`
- `packages/coding-agent/docs/session-format.md`
- `packages/coding-agent/docs/extensions.md`

`newSession` 的执行顺序、首次运行创建 system 消息以及 transcript 持久化行为均未改变，因此根因在更新后的 Pi 源码中仍然存在。

### 修复方向（已实施）

避免在第一次 agent 运行创建并持久化初始 system 消息之前，将用户消息注入新会话的 `SessionManager`。实际采用公开扩展 API 的 `nextTurn` 暂存方案：

- `setup` 只写入 `pi-handoff-transfer` 与可选 `session_info`，不写用户消息；
- `withSession` 先以 `replacedCtx.sendMessage({ customType: "pi-handoff-cached-user", content, display: true }, { deliverAs: "nextTurn" })` 按顺序暂存全部缓存消息，再调用一次 `replacedCtx.sendUserMessage(summary_result)` 启动唯一首次运行；
- 首次请求顺序为 `system -> summary_result(user) -> 缓存消息(user 角色)`，JSONL 中缓存消息保存为 `custom_message`；`N = 0` 与 `N > 0` 均保持这一顺序。
- 回归测试已同时断言原始新会话 JSONL 顺序与首次模型请求内容，见 `test/e2e/f01-system-order.e2e.test.ts`。

## 2. Session Tree 中出现多条 `[system]` 消息

### 现象

Session Tree 中会显示第二条 `[system]` 条目，例如位于第一次 assistant 回复和下一次用户消息之间（截图 2）。

### 排查结果

提供的两个会话文件中都恰好有两条 system 消息，第二条是 Pi 正常的 prompt section 增量更新，不是 `pi-handoff` 重复插入。

`2026-12-21T07-52-36-139Z_01a29796-8e2b-7269-b6b1-d51709cfdc96.jsonl` 中的证据：

- 第 6 行（`07:52:36.446Z`）：包含全部 prompt sections 和工具的初始 system 消息。
  - `codemode` section：
    ```text
    - mcp__mermaid_mcp (connecting: its tools are not listed yet; a call to one by name waits for it)
    ```
  - `toolsAdded`：`read`、`bash`、`edit`、`write`、`codemode`、`handoff_summary`。
- 第 11 行（`07:58:49.330Z`）：第二条 system 消息仅包含：
  ```json
  "sections": {
    "codemode": "<codemode>\nNamespaces of tools scripts can call; ...\n- mcp__mermaid_mcp\n</codemode>"
  }
  ```
  没有 `toolsAdded`、没有 `toolsRemoved`、没有模型变化。
- 第 12 行（`07:58:49.330Z`）：紧接着的下一条用户消息。

`2026-12-21T03-38-03-663Z_01a296ad-840f-7269-b6b1-d512c32a2090.jsonl` 中出现相同模式：

- 第 7 行：包含 `mcp__mermaid_mcp (connecting: ...)` 的初始 system 消息。
- 第 12 行（`03:48:43.787Z`）：仅包含更新后的 `codemode` section 的 system 增量消息。
- 第 13 行（`03:48:43.788Z`）：下一条用户消息。

### 根因

Pi 将 system prompt 和工具变化作为 transcript 中的 `role: "system"` 消息持久化：

- 首次模型请求写入一条完整的 system 消息，包含所有 prompt sections 和初始工具声明；
- 之后的 prompt section 或工具变化会追加另一条 system 消息，仅包含变化的 `sections`（`null` 表示删除该 section）和/或 `toolsAdded` / `toolsRemoved`；
- `Session Tree` 将每条 `role: "system"` 消息渲染为 `[system]`。

这里 MCP 扩展会异步连接服务。`codemode` prompt section 列出 MCP namespaces，初始把 `mcp__mermaid_mcp` 显示为 connecting。服务连接完成后，`codemode` 变为已连接列表。在下一次模型请求时，`AgentSession._preparePromptAndToolLoadout()` 对比 sections，追加一条只更新 `codemode` 的 system 消息。

### 结论

- 多条 `[system]` 是 Pi 处理 prompt/工具增量的预期行为，例如 MCP server 连接完成、工具启用/禁用、模型切换或扩展修改 prompt sections 时会触发。
- `pi-handoff` 正常 handoff 流程不会重复追加 system 消息。
- 该行为无需修复。

## 3. 相关观察：重复的 `model_change`

在两次 handoff 创建的会话中，`restoreTransferState` 即使新会话已经使用相同的 provider/model，仍会调用 `pi.setModel()`，从而产生一条模型相同的额外 `model_change` 条目（例如 `03-38` 文件第 6 行、`07-52` 文件第 5 行）。这与 system 消息问题无关，不会产生 `[system]` 条目；如果当前模型已经匹配则跳过 `setModel`，可以避免这条冗余记录。

## 4. 决策：将父会话名称带入新的 handoff 会话

Resume Session 列表优先显示会话自身的 `session_info` 名称，没有时显示第一条用户消息（handoff 会话中为 `summary_result`）。当前父会话名称不会继承，因为 `pi-handoff` 只在 `setup` 中写入 `pi-handoff-transfer` 和用户消息。

决策：

- 在 `ctx.newSession()` 之前通过 `pi.getSessionName()`（或 `ctx.sessionManager.getSessionName()`）捕获父会话名称。
- 将可选名称传入新会话 transfer 流程，并在 `setup(sessionManager)` 中通过 `sessionManager.appendSessionInfo(parentName)` 写入有名称时的父会话名称。
- 父会话没有名称时不写入 `session_info` 条目，子会话继续使用默认的 `firstMessage` 显示。
- 不要只在 `pi-handoff-transfer` 自定义条目中保存名称；在 `setup` 中直接写入 `session_info` 是首选机制。由于最新的 `session_info` 条目生效，之后手动重命名子会话仍会覆盖继承名称。
- `appendSessionInfo()` 会清理换行和首尾空白；子会话在 footer、Session Tree 和 Resume Session 列表中显示继承的名称。

实现说明（已完成）：

- 为 `NewSessionTransferInput` 增加可选 `parentSessionName` 字段，并在 `HandoffController.finalizeSuccess` 中通过 `pi.getSessionName()` 捕获名称。
- 扩展 `completeTransferToNewSession`，在 `setup` 中名称非空时调用 `sessionManager.appendSessionInfo(name)`。
- 已增加父会话已命名/未命名/空白/多代继承与重命名覆盖的单元测试和 `test/e2e/f02-session-name.e2e.test.ts` e2e 覆盖。

## 5. 决策：让 `handoff_summary` 的展示效果模仿内置 `write` 工具

### 当前行为

`src/summary-tool.ts` 定义 `handoff_summary` 时没有提供 `renderCall` 或 `renderResult`，因此 `ToolExecutionComponent` 使用通用 fallback：

- `formatToolCallWithArgs()` 将 `handoff_summary summary=...` 渲染为截断到 100 个字符的 JSON 转义字符串，Markdown 换行显示为 `\n`，文档预览不可读。
- 通用结果 fallback 在预览下方显示 `Handoff summary recorded.`。
- 展开时通过 fallback 显示完整的转义参数，而不是可读的文档预览。

证据：`pi-handoff-test/p3/Snipaste_2026-12-21_15-52-54.png`（当前效果）和 `pi-handoff-test/p3/Snipaste_2026-12-21_22-59-18.png`（内置 `write` 目标效果）。

### 目标行为

匹配内置 `write` 工具渲染器（`packages/coding-agent/src/core/tools/renderers/write.ts`）：

- 保留默认带背景的 boxed shell（`renderShell` 不设置 / `"default"`）。
- `renderCall` 显示加粗 `toolTitle` 标题行 `handoff_summary`（不伪造文件路径），后接空行和可读的多行 summary 正文。
- 规范化显示文本（去除 `\r`、tab 替换为空格）、裁剪末尾空行，并使用 `highlightCode("markdown")`（或等价的受支持语法高亮）按 Markdown 渲染 summary，而不是转义换行。
- 折叠状态显示前 10 行，与 `write` 的 `maxLines = 10` 一致。若还有更多行，追加 muted 样式的 footer：
  ```text
  ... (N more lines, T total, <expand key hint>)
  ```
  使用 `context.keyHint("app.tools.expand", "to expand")`，以遵循自定义快捷键配置。
- 展开状态（`context.expanded`）显示全部 summary 行，不显示截断 footer。
- `renderResult` 成功时返回空组件，从而不显示 `Handoff summary recorded.`；出错时以 `theme.fg("error", ...)` 显示错误文本，匹配 `write` 的 `formatWriteResult` 行为。
- 处理流式/不完整参数（`args.summary` 可能缺失或不完整），并复用 `context.lastComponent` 在流式期间稳定渲染。

实现说明（已完成）：

- 在 `src/summary-tool.ts` 的 `createHandoffSummaryTool()` 中增加 `renderCall` 和 `renderResult`，使用 `@earendil-works/pi-tui` 的 `Text`/`Container` 和 `@earendil-works/pi-coding-agent` 导出的 `highlightCode`。
- 使用 render context 的 `keyHint()` 生成展开提示，未直接导入 `keyHint`。
- 已增加 `TC-RENDER-01` ~ `TC-RENDER-09` 单元测试，并在 `test/e2e/t03-summary-tool.e2e.test.ts` 中用真实 TUI 验证折叠/展开渲染。

## 6. 手动真实环境发现：子会话自行调用 `handoff_summary`

### 现象

在手动真实环境测试中，handoff 创建的子会话在普通对话里自行调用了 `handoff_summary`；调用后工具返回成功并 `terminate: true`，导致该轮正常回复被提前结束。

### 原因

1. 测试用汇总提示词要求模型在交接文档中包含“用户偏好与约束”，模型把本次 `summary_prompt` 和 `handoff_summary` 调用规则写入了交接文档；子会话模型读到这份 `summary_result` 后误把它当成当前指令，于是自行调用 `handoff_summary`。
2. 扩展侧 `createHandoffSummaryTool` 的 `execute` 无条件接受调用并返回 `terminate: true`；`HandoffController.onSummaryCaptured` 也无论状态都记录结果，导致非总结状态下的误调用会终止正常 run。
3. 手动测试环境 `maxTokens: 1024` 配合 `thinking: low` 导致推理模型出现两次 `stopReason: "length"` 的空回复（其中一次触发了失败回滚），需要提高输出预算或关闭 thinking。

### 修复

- `HandoffController.onSummaryCaptured()` 仅在状态为 `summarizing` 时接受并记录摘要，否则返回 `false`。
- `handoff_summary` 工具在回调返回 `false` 时返回 `isError: true` 的错误结果（不设置 `terminate`），让模型继续正常回答，不记录 summary，也不触发新会话。
- 单元测试覆盖拒绝路径；新增 `test/e2e/f03-unsolicited-summary.e2e.test.ts` 验证真实 Pi 中误调用被拒绝且正常对话继续。
- 手动测试环境调整：`handoff.md` 明确禁止把总结请求、system prompt、工具名或 `handoff_summary` 调用规则写入交接文档；`models.json` 改为 `contextWindow: 10000`、`maxTokens: 2048`，启动脚本使用 `--thinking off` 避免截断。

## 参考资料

- `.doc/feature.md` §3（`Handoff Mechanism`）
- `.doc/design.md` §1.2.4（`Session Replacement, New Sessions, and Extension Reload`）、§1.4（`New-Session Message Injection and State Inheritance`）
- Pi 源码：`packages/coding-agent/src/core/agent-session-runtime.ts`、`packages/coding-agent/src/core/agent-session.ts`、`packages/agent/src/agent-loop.ts`、`packages/coding-agent/src/core/system-prompt.ts`、`packages/coding-agent/src/extensions/mcp/index.ts`
- Pi 文档：`packages/coding-agent/docs/session-format.md`、`packages/coding-agent/docs/extensions.md`
- 分析的会话文件：`2026-12-21T03-38-03-663Z_01a296ad-840f-7269-b6b1-d512c32a2090.jsonl`、`2026-12-21T07-52-36-139Z_01a29796-8e2b-7269-b6b1-d51709cfdc96.jsonl`
