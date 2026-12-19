# 自动 Handoff 插件设计文档

需求说明见 [`feature.md`](./feature.md)。本文档记录插件的架构设计、技术选型、工程结构规划与核心结构设计。

## 1. 架构设计

### 1.1 架构目标与约束

- 以独立 Pi extension 实现，不修改 Pi 本体。
- 核心 handoff 逻辑在 Pi 支持的 TUI、RPC、print、json 模式下共用同一套触发和会话流程。
- TUI 专属部分包括 `/handoff` 命令、`/handoff-settings` 设置界面；非 TUI 模式不做额外提示。
- 插件不检测、修改或干预 Pi 的自动 compact 设置。
- 配置与提示词在 extension 加载 / 会话初始化时读取；外部修改通过 Pi 的 `/reload` 生效；TUI 设置修改写文件成功后立即更新内存配置。

### 1.2 Pi 平台调研结论

#### 1.2.1 上下文用量

- `ctx.getContextUsage()` 返回 `{ tokens, contextWindow, percent }`，其中 `percent` 为 0–100，计算关系为 `percent = tokens / contextWindow * 100`。
- 上下文压缩后、下一次模型回复前，`tokens` / `percent` 可能为 `null`；没有可用模型或 `contextWindow <= 0` 时返回 `undefined`。
- 需求规定的阈值判定使用该用量数据，在收到工具调用请求或收到用户输入时判定。

#### 1.2.2 steering、事件与扩展命令

- `Agent` 内部维护 steering 队列；`AgentSession` 通过 `steer()`、`prompt(..., { streamingBehavior: "steer" })`、`sendUserMessage(..., { deliverAs: "steer" })` 入队。
- agent loop 在完成当前 assistant turn 的工具调用并追加工具结果后、下一次模型请求前读取 steering 队列并注入用户消息；当前 assistant 消息的工具调用不会被跳过。
- 扩展命令在 `input` 事件和消息队列之前处理，即使模型正在流式输出也会立即执行命令处理函数。因此 `/handoff` 在模型输出中调用时，需要在命令处理函数内部安排总结请求的注入时机。
- 相关事件与时序：`tool_call`、`tool_result`、`turn_end`（含边界草案）、`agent_before_settle`、`agent_settled`、`input`、`session_start`、`session_shutdown` 等；`turn_end` / `agent_before_settle` 边界支持返回 `continue: true` 以请求一次后续模型请求，也支持提交 `context_edit` 等草案。被中止的运行会跳过 `agent_before_settle`。
- 消息持久化前没有可丢弃消息的公共扩展钩子：`message_end` 只能替换同 role 的消息，随后 `AgentSession` 仍会将其写入会话。
- Pi 提供追加式的上下文清理机制：`context_edit` 条目可以 `replacement: null` 将目标消息（user / assistant / toolResult / custom_message）从后续模型上下文与投影中排除；可通过 `turn_end` 或 `agent_before_settle` 边界草案提交。该机制不修改原始会话 JSONL 条目，TUI 的历史渲染仍按原始条目显示。
- 终态失败判定需区分重试与中止：不能因第一次错误就清理（可能重试成功）；非中止的最终失败可在 `agent_before_settle` 提交清理，中止路径跳过了 `agent_before_settle`，需要在 `turn_end` 的 `outcome: "aborted"` 等边界处理。

#### 1.2.3 总结请求：强制结构化工具调用与 provider payload 映射

- 总结结果不再从 assistant 文本解析，而是通过强制模型调用专用工具 `handoff_summary` 返回，工具参数 JSON 为 `{ summary: string }`。
- `pi-ai` 的 `SimpleStreamOptions.toolChoice` 类型只有 `"auto" | "none"`，不能表达指定工具；扩展的会话请求 API 也没有暴露 `toolChoice` 或 `response_format`。`pi-ai` 没有通用的 `response_format` 请求选项（只有工具级 `constrainedSampling`）。
- Pi 对工具结构化的既有能力完整：
  - Tool 定义支持 `constrainedSampling: { type: "json_schema", strict: "prefer" }`；支持 strict tool schema 的 provider 会以 strict JSON schema 约束工具参数，不支持时 fallback 普通 schema。
  - Tool `execute` 返回 `terminate: true` 时，Pi 在当前工具批次全部终止后结束本轮，不再发起后续模型请求；官方示例 `examples/extensions/structured-output.ts` 使用该模式。
- `before_provider_request` 可以替换最终发给 provider 的原始 payload；它由各聊天适配器的 `options.onPayload` 调用，发生在 provider 请求参数构造之后、发送之前。各内置聊天适配器都支持该回调。
- 已核对 Pi 内置聊天 API 的强制调用 `handoff_summary` 映射：

| API | `before_provider_request` 中修改的字段 |
|---|---|
| `openai-completions` | `payload.tool_choice = { type: "function", function: { name: "handoff_summary" } }` |
| `openai-responses` / `azure-openai-responses` | `payload.tool_choice = { type: "function", name: "handoff_summary" }` |
| `anthropic-messages` | `payload.tool_choice = { type: "tool", name: "handoff_summary" }` |
| `google-generative-ai` / `google-vertex` | `payload.config.toolConfig.functionCallingConfig = { mode: "ANY", allowedFunctionNames: ["handoff_summary"] }` |
| `google-interactions` | `payload.generation_config.tool_choice = { allowed_tools: { mode: "any", tools: ["handoff_summary"] } }` |
| `mistral-conversations` | `payload.toolChoice = { type: "function", function: { name: "handoff_summary" } }`（`onPayload` 阶段为 camelCase，发送前转换为 wire 字段 `tool_choice`） |
| `bedrock-converse-stream` | 保持 `toolConfig.tools`，设置 `payload.toolConfig.toolChoice = { tool: { name: "handoff_summary" } }` |
| `pi-messages` | `payload.options.toolChoice = { type: "function", function: { name: "handoff_summary" } }` |
| `openai-codex-responses` | 类型仅支持 `auto/none/required`，无法确认命名工具选择；回退为将 `payload.tools` 缩小为只包含 `handoff_summary` 声明，并设置 `payload.tool_choice = "required"` |

- `pi-ai` 的 `KnownApi` 定义了 11 个内置聊天 API：`openai-completions`、`openai-responses`、`azure-openai-responses`、`openai-codex-responses`、`anthropic-messages`、`google-generative-ai`、`google-vertex`、`google-interactions`、`mistral-conversations`、`bedrock-converse-stream`、`pi-messages`。
- 自定义 provider 通过 `models.json` 或 `ProviderConfig.api` 指定 API 类型时，使用的是上述内置 API 实现（常见为 `openai-completions` 或 `anthropic-messages`），因此都在上表覆盖范围内。
- 仅支持 Pi 内置聊天 API（即上述 `KnownApi` 中的聊天 API），不考虑无法识别的自定义 API（如自定义 `streamSimple` 协议）。
- `before_provider_request` 事件本身不携带 model 信息；使用 `ctx.model.api` 判断 API。暂不考虑虚拟模型；当 `ctx.model.api` 为 `"pi-virtual"` 或未知 API 时不修改 payload。

#### 1.2.4 会话替换、新会话与扩展 reload

- `ctx.newSession()` 只在 `ExtensionCommandContext` 中可用，事件处理函数的 `ctx` 没有该方法；自动触发需要通过内部命令或其他方式进入命令上下文。
- `ctx.newSession({ parentSession, setup, withSession })` 会先创建新 runtime，再执行 `setup(sessionManager)`，随后通过 `withSession(ctx)` 提供替代会话上下文；`teardownCurrent` 会中止当前会话活动。
- 新会话的 runtime 在 `setup` 之前创建，空会话按设置/启动参数初始化模型、思考级别和工具；`session_start` 在新会话绑定扩展时触发（在 `setup` 之后）。
- `/reload` / `ctx.reload()` 要求当前不处于流式输出和 compaction 中：触发 `session_shutdown`（`reason: "reload"`）并作废旧 extension runtime，重新加载 settings 与资源（清理 extension 缓存、重新导入 extension 模块并调用 factory），最后以 `reason: "reload"` 触发 `session_start`。
- 会话新建、恢复、fork 等会话替换也会重新加载/绑定 extension，并触发对应 `session_start`（`new` / `resume` / `fork`）。

#### 1.2.5 配置目录与项目信任

- 全局 agent 目录为 `~/.pi/agent/`；项目配置目录使用 Pi 的 `CONFIG_DIR_NAME`（默认 `.pi`）。
- 项目级资源是否可用通过 `ctx.isProjectTrusted()` 判断；项目不受信任时忽略项目级 `handoff.md`。

#### 1.2.6 会话树、leaf 指针与回滚

- 会话条目通过 `id` / `parentId` 组成树，`SessionManager.leafId` 指向当前分支末端；上下文只沿 leaf 到根的路径构建。
- `SessionManager.branch(entryId)` 只移动内存中的 leaf，不修改或删除已有条目；后续追加的消息会成为该 entry 的子节点，形成新分支。
- 扩展可在命令上下文中调用 `ctx.navigateTree(targetId, { summarize: false })`：要求当前不在流式输出、compaction 或其他 tree navigation 中；内部移动 leaf、重建 agent 上下文并发出 `session_tree` 事件；可能被其他扩展的 `session_before_tree` 取消。
- `resolveTreeNavigationTarget()` 对 user / custom 消息会把 leaf 移到其父节点，并返回该消息文本作为 `editorText`；TUI 会将 `editorText` 放入空编辑器。因此回滚目标应直接指定总结前的条目，而不是 `summary_prompt` 条目本身。
- 在 TUI 中，`navigateTree` 命令动作会清空聊天区并按新 active branch 重新渲染；被放弃分支仍保留在会话树中，可通过 `/tree` 查看，原始 JSONL 仍保留条目和费用/导出统计。
- `SessionHeader` 不保存 leafId；重新打开会话时 `_buildIndex()` 将 leafId 设为文件中的最后一条 entry。因此仅移动 leaf 不会在立即退出/恢复后保留位置。
- 可通过 `pi.appendEntry(customType, data?)` 追加 `custom` entry 作为回滚后的子节点，使文件最后一条位于回滚后的分支上，从而持久化回滚位置；`custom` entry 不参与 LLM 上下文，默认不显示在聊天中。

### 1.3 总体架构

- `src/index.ts`：扩展工厂，创建 `HandoffController`，注册常驻工具 `handoff_summary`、7 个事件处理器（`session_start`、`session_shutdown`、`input`、`tool_call`、`message_end`、`before_provider_request`、`agent_settled`）、`/handoff` 与 `/handoff-settings` 命令，并在设置保存时先写文件再更新内存配置。
- `src/config.ts`：按 Pi 目录约定读取/校验 `handoff.json`、按优先级读取提示词、夹紧阈值、原子写入配置；不依赖事件系统。
- `src/summary-tool.ts`：定义常驻工具 `handoff_summary`，执行时回调摘要并返回 `terminate: true`。
- `src/providers.ts`：`before_provider_request` 的纯函数映射，按内置聊天 API 改写强制调用字段。
- `src/handoff-controller.ts`：维护 `idle → summaryPending → summarizing → finalizing` 状态机，负责阈值判定、输入缓存、事件编排、内部命令调度、成功转移与失败回退。
- `src/session-transfer.ts`：捕获/恢复跨会话状态、构造并执行 `newSession` 迁移、失败时会话树回退与编辑器恢复。
- `src/settings-ui.ts`：`/handoff-settings` TUI 界面与按键计算，保存失败时保留旧值并显示错误。

### 1.4 关键架构决策

#### 已确认：总结采用结构化工具调用（方向 2）

- 总结工具定义：名称为 `handoff_summary`，参数 schema 为 `{ summary: string }`（`summary` 必填）；设置 `constrainedSampling: { type: "json_schema", strict: "prefer" }`；`execute` 返回最小确认结果并设置 `terminate: true`。
- `handoff_summary` 常驻激活：插件注册时即激活并始终保留在激活工具列表，使每次请求的工具声明列表稳定，不因总结触发而变化，避免临时激活导致的提示缓存前缀变化。
- 工具 `description` 正常描述用途；通过 `promptGuidelines` 明确调用规则：模型不要主动调用该工具，除非通过 `tool_choice` 机制明确指定。
- `session_start` 确保 `handoff_summary` 处于激活状态；该工具由插件常驻维护，不计入用户工具选择与跨会话继承列表。
- `summary_prompt` 要求模型只调用 `handoff_summary` 一次，并将完整交接文档放入 `summary` 参数；旧会话保留 `summary_prompt` 用户消息、assistant 的 `handoff_summary` 工具调用消息（其 `arguments.summary` 即 `summary_result`）以及对应的工具结果消息。
- `summary_result` 直接取 `handoff_summary` 工具调用参数中的 `summary` 字段内容，不裁剪、不修改。
- 成功条件：总结请求正常完成且模型调用了 `handoff_summary` 工具；工具参数由 Pi 按 schema 校验。工具执行成功并返回 `terminate: true`，不产生后续模型请求。未出现该工具调用、运行报错/中止/因输出长度截断，均按失败处理。
- 驱动模型调用 `handoff_summary` 的请求参数映射见 1.2.3；仅处理 Pi 内置聊天 API，不考虑无法识别的自定义 API。
- 不做 `context` 临时注入或 `message_end` 内容清空；由于 TUI 在总结生成过程中会实时显示工具调用/结果，保留正常显示。

#### 已确认：失败/中止时通过会话树回退清理

- `preSummaryLeafId` 捕获时机：在 `message_end` 阶段观察到 `summary_prompt` 用户消息时（持久化之前）记录当前 leafId，即总结请求产生前的最后位置。
- 在确认最终无法成功总结后，待会话空闲通过内部命令调用 `ctx.navigateTree(preSummaryLeafId, { summarize: false })`，将旧会话恢复到总结前分支；随后调用 `pi.appendEntry(...)` 追加一条 `custom` 标记 entry，使回滚位置在立即退出/重新打开后仍持久化。
- 回滚移除 `summary_prompt`、assistant 工具调用/响应及其工具结果；由于 `handoff_summary` 常驻且工具列表不变，不存在临时工具变更需要恢复；原任务在当前 turn 产生的工具结果保留在回退目标之前。`handoff_summary` 常驻状态保持。 
- 失败分支保留在会话树中，但不属于当前分支、不进入后续上下文、不显示在当前聊天界面；缓存用户消息回退到输入框。
- 总结请求启动方式：
  - 工具调用触发或模型流式输出中调用 `/handoff`：通过 `pi.sendUserMessage(summary_prompt, { deliverAs: "steer" })` 将 `summary_prompt` 作为真实用户消息排队，在当前 assistant turn 的工具调用及结果完成后、下一次模型请求之前发送，成为最后一条用户消息。
  - 用户输入触发或空闲时调用 `/handoff`：在旧会话中直接发送 `summary_prompt` 用户消息，启动一次正常模型运行，等待运行结束后取得 `summary_result`。
  - 插件自身以 `extension` 来源注入的消息不进入用户消息缓存。

#### 已确认：状态机与事件职责

- 状态：`idle` → `summaryPending`（handoff 已触发、总结请求待发出）→ `summarizing`（已观察到 `summary_prompt`，等待工具调用结果）→ `finalizing`（正在创建新会话或失败回退，防重入）。
- 状态数据：当前配置与解析后的 `summary_prompt`、`preSummaryLeafId`、`summaryToolResult`（`arguments.summary`）、`cachedUserMessages`、触发来源、跨会话转移状态（模型、思考级别、非 MCP 工具列表）。
- `session_start`：加载配置与提示词；确保 `handoff_summary` 处于激活状态；处理新会话转移标记（`reason === "new"` 时恢复模型、思考级别和非 MCP 工具）。
- `input`：忽略 `source === "extension"`；处于 `summaryPending` / `summarizing` 时按顺序缓存消息并返回 `handled`；`idle`、`auto` 开启且达到阈值时缓存触发消息、进入 `summaryPending`、延迟启动总结请求并返回 `handled`；其他情况放行。
- `tool_call`：`idle`、`auto` 开启且达到阈值时进入 `summaryPending`，通过 steering 排队 `summary_prompt`；后续 `tool_call` 因状态非 `idle` 不重复触发。
- `message_end`：处于 `summaryPending` 且观察到 `summary_prompt` 用户消息时，在持久化前记录当前 leafId 为 `preSummaryLeafId`，并切换到 `summarizing`。`summary_result` 由 `handoff_summary` 工具执行成功时的回调 `onSummaryCaptured` 记录，不再从 assistant 文本解析。
- `agent_settled`：一次性判定结果；成功则计算 `summary_result`，进入 `finalizing`，通过内部命令创建新会话；失败/中止/无效工具调用则进入 `finalizing`，通过内部命令执行会话树回退、追加 `custom` 标记并恢复缓存消息到输入框。
- `session_shutdown`：清理内存状态（包括进行中的总结状态与缓存）。
- 触发 handoff 后立即进入 `summaryPending`，因此触发后到达的用户输入都进入缓存；触发前模型流式输出期间的用户输入仍按 Pi 原生机制处理。`/handoff` 在非 `idle` 状态忽略；总结期间其他内置/扩展命令按 Pi 原生行为执行，若导致 `session_shutdown` 或会话替换则清理状态并中止流程。

#### 已确认：内部命令执行机制

- 仅注册用户可见的 `/handoff` 命令，不注册额外内部命令。
- `HandoffController` 维护 `pendingInternalAction`（`"start-idle-summary" | "finalize-success" | "finalize-failure" | null`）。
- 需要命令上下文时，设置 `pendingInternalAction` 后调用 `pi.sendUserMessage("/handoff", { expandPromptTemplates: true })`：在 `agent_settled` 期间由 Pi 延迟至所有 settled 处理器完成后执行；在用户输入触发空闲总结时由插件延迟至当前输入处理返回后执行。
- 命令处理函数优先检查并消费 `pendingInternalAction`：
  - 有内部动作时执行对应总结启动 / 新会话创建 / 失败回退逻辑；
  - 无内部动作时按用户手动 `/handoff` 处理；非 `idle` 状态忽略。
- `/handoff` 不接受参数；命令经 `expandPromptTemplates: true` 分发时不触发模型请求、不产生用户消息，也不进入用户消息缓存。

#### 已确认：新会话消息注入与状态继承

- 切换前捕获旧会话状态：当前模型 provider/id、当前思考级别、当前激活的非 MCP 工具列表（排除 `mcp__*`、MCP 资源工具，以及插件常驻的 `handoff_summary`）、旧会话文件路径（作为 `parentSession`）。
- 调用 `ctx.newSession({ parentSession: oldSessionFile, setup, withSession })`。
- 在 `setup(sessionManager)` 中：
  - 追加一条 custom entry（例如 `pi-handoff-transfer`），携带需要继承的模型、思考级别和非 MCP 工具列表；
  - 若缓存用户消息数 N > 0：追加 `summary_result` 为第一条用户消息，再按顺序追加前 N-1 条缓存消息（保留文本与图片）；最后一条缓存消息留给 `withSession` 发送；
  - 若 N = 0：不追加用户消息，由 `withSession` 发送 `summary_result`。
- 新扩展实例在 `session_start` 中检测到该 custom entry 且 `reason === "new"` 时，恢复状态：
  - 通过模型 registry 查找模型并调用 `await pi.setModel(model)`；
  - 调用 `pi.setThinkingLevel(level)` 恢复旧思考级别；
  - 调用 `pi.setActiveTools([...nonMcpTools, "handoff_summary"])` 恢复非 MCP 用户工具选择，同时保持 `handoff_summary` 常驻激活。
  - 只在新建会话的首次 `session_start` 恢复，避免之后 `/reload` 或恢复会话时覆盖用户新设置。
- MCP 工具不记录：排除 `mcp__*` 工具及 MCP 资源工具（`list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource`）；新会话中由 MCP 扩展按配置自动连接服务器并恢复对应的工具暴露。若旧会话手动停用了某个 MCP 工具，新会话不会继承该停用状态；`tool_search` 加载过的声明也不会带到新会话。
- `withSession(replacedCtx)` 中：
  - N = 0：调用 `replacedCtx.sendUserMessage(summary_result)`，使 `summary_result` 成为新会话第一条用户消息并触发模型运行；
  - N > 0：调用 `replacedCtx.sendUserMessage(最后一条缓存消息)` 触发初始请求；此前 `setup` 追加的 `summary_result` 和前 N-1 条缓存消息与最后一条消息在同一次初始请求中发送。

#### 已确认：配置、提示词与 `/handoff-settings` 设置界面

- 路径统一使用 Pi 导出的 `getAgentDir()` 与 `CONFIG_DIR_NAME` 构造：配置文件 `<agentDir>/pi-handoff/handoff.json`，全局提示词 `<agentDir>/pi-handoff/handoff.md`，项目提示词 `<cwd>/<CONFIG_DIR_NAME>/pi-handoff/handoff.md`。
- 在 `session_start` 时读取配置与提示词（extension factory 阶段没有 `ctx`，无法获取 cwd 与项目信任状态）：
  - `handoff.json` 不存在时静默使用默认值；JSON 解析失败、字段缺失或类型错误时按字段回退默认值，未知字段忽略；`threshold` 超出 `0.7`–`0.95` 时夹紧；异常收集为警告，在 `session_start` 中若 `ctx.hasUI` 为真则通过 `ctx.ui.notify` 提示，非 TUI 静默。
  - 提示词按“项目（仅 `ctx.isProjectTrusted()` 时）→ 全局 → 系统预制”优先级读取；文件不存在、读取失败或 `trim()` 后为空时视为未提供并回退下一优先级；有效内容原样保留，不修改正文。
  - 触发时只使用内存中已加载的配置和提示词，不重新读取文件；外部修改通过 `/reload` 重新触发 `session_start` 后生效。
- 配置写入流程：每次修改时先用内存新值构造完整 JSON，写入同目录临时文件后重命名到 `handoff.json`（目录不存在时自动创建），写入成功后才更新内存配置和界面显示值；写入失败时不更新内存和显示值，并在设置界面内显示错误信息。
- `/handoff-settings` 仅在 `ctx.mode === "tui"` 时打开，非 TUI 直接返回、不输出提示。
- 设置界面使用 `ctx.ui.custom` 绘制，视觉与布局参考 Pi 原生 `/settings`（`SettingsList` 风格）：顶部/底部使用 `theme.fg("border", ...)` 绘制与原生 `DynamicBorder` 一致的通栏横线（与上方消息区域、下方指标信息隔开），内部使用 Pi theme、标题/标签-值列、当前选中指示、随选中项变化的简短描述行与底部按键提示（描述与按键提示之间保留一个空行），窄终端使用 `truncateToWidth` 截断，不修改聊天区。参考图：

  ![Pi native /settings reference](./assets/pi-settings.png)

- 设置项与交互：
  - 标题/分组名：`Auto-Handoff`；
  - `<Up>` / `<Down>` 在 `auto` 和 `threshold` 两行之间切换当前选中项，箭头指向选中行，不直接修改数值；
  - `auto` 行显示 `true` / `false`，选中 `auto` 后按 `<Left>` / `<Right>` 切换；
  - `threshold` 行显示百分比（如 `90%`），选中 `threshold` 后按 `<Left>` / `<Right>` 每次 `±1%`，到达 `70%` / `95%` 边界后停止变化；
  - 按 `<Esc>` 关闭设置界面。
- 组件内部缓存渲染结果，状态变化后 `invalidate()` 并调用 `tui.requestRender()`。

#### 技术选型与工程结构

- 技术选型、工程结构与各模块接口见第 2–4 节。

## 2. 技术选型

- **语言/运行时**：TypeScript，运行于 Pi extension 环境（Pi 源码要求 Node >= 22.19）；Pi 通过 jiti 直接加载 TypeScript 源文件，无需构建/打包步骤。
- **交付形态**：标准 Pi package，根目录 `package.json` 通过 `pi.extensions: ["./src/index.ts"]` 声明扩展入口。
- **运行时依赖**：不引入第三方运行时依赖，仅使用 Node 标准库（`fs`、`path`、`os` 等）；Pi 宿主包放入 `peerDependencies`（范围 `"*"`），不放入 `dependencies`：
  - `@earendil-works/pi-coding-agent`
  - `@earendil-works/pi-ai`
  - `@earendil-works/pi-agent-core`
  - `@earendil-works/pi-tui`
  - `typebox`
- **扩展 API**：`ExtensionAPI` 的 `pi.on`、`pi.registerTool`、`pi.registerCommand`、`pi.sendUserMessage`、`pi.appendEntry`、`ctx.newSession`、`ctx.navigateTree`、`ctx.ui.custom`、`before_provider_request` 等；不修改 Pi 本体。
- **UI**：使用 `ctx.ui.custom` 与 `@earendil-works/pi-tui` 组件、主题与键盘匹配工具绘制设置界面，不引入额外 UI 库。
- **配置与文件**：Node `fs`/`path` 读写；配置为 JSON，提示词为 Markdown/纯文本。
- **类型约束**：`tsconfig.json` 严格模式、`noEmit: true`；相对导入使用 `.ts` 后缀；使用可擦除 TypeScript 语法（不用 `enum`、`namespace`、参数属性等）。
- **开发依赖**：`typescript`、`@types/node`、`vitest`、`prettier`、`eslint`、`@eslint/js`、`typescript-eslint`。
- **工具配置**：
  - `tsconfig.json`：严格类型检查；
  - `vitest.config.ts`：Vitest 测试配置；
  - `eslint.config.js`：ESLint flat config + `typescript-eslint`；
  - `.prettierrc.json` / `.prettierignore`：Prettier 格式化配置；
  - `package.json` scripts：`typecheck`（`tsc --noEmit`）、`test`（`vitest run`）、`lint`（`eslint .`）、`format` / `format:check`（Prettier）、`check`（依次执行 typecheck / lint / format:check / test）。

## 3. 工程结构规划

```text
pi-handoff/
├── .doc/
│   ├── feature.md
│   ├── design.md
│   └── assets/pi-settings.png
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── eslint.config.js
├── .prettierrc.json
├── .prettierignore
├── src/
│   ├── index.ts              # extension factory：加载配置、注册工具/命令/事件、装配模块
│   ├── config.ts             # 路径构造、配置/提示词读取与校验、配置写入
│   ├── summary-tool.ts       # handoff_summary 工具定义与工具调用结果提取
│   ├── providers.ts          # before_provider_request 的各 API tool_choice 映射
│   ├── handoff-controller.ts # 状态机、触发判定、事件处理、总结流程协调
│   ├── session-transfer.ts   # newSession 的 setup/withSession、消息注入与状态继承
│   └── settings-ui.ts        # /handoff-settings 设置界面组件与配置保存调用
└── test/
    ├── config.test.ts
    ├── providers.test.ts
    ├── summary-tool.test.ts
    ├── settings-ui.test.ts
    ├── handoff-controller.test.ts
    ├── session-transfer.test.ts
    ├── index.test.ts
    ├── engineering.test.ts
    ├── docs.test.ts
    └── e2e/                  # 真实 Pi CLI + 本地 mock 模型服务 + tmux TUI 测试
```

模块职责：

- `handoff-controller.ts`：管理 `idle / summaryPending / summarizing / finalizing` 状态机与事件路由；
- `session-transfer.ts`：负责新旧会话切换、消息注入、模型/思考级别/工具继承；
- `providers.ts`：只负责按 API 修改 payload，纯函数便于单元测试；
- `config.ts`：负责文件读写与校验，不依赖 Pi 事件系统；
- `settings-ui.ts`：只负责设置界面与调用配置保存接口；
- `summary-tool.ts`：只负责定义并创建 `handoff_summary` 工具；
- `index.ts`：装配以上模块并注册工具、事件与命令。

## 4. 核心结构设计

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

const DEFAULT_HANDOFF_CONFIG: HandoffConfig; // 供装配层在配置尚未加载时兜底

function loadHandoffSettings(
  ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">
): LoadedHandoffSettings;

function writeHandoffConfig(config: HandoffConfig): void; // 失败抛错

function clampThreshold(value: number): number; // 纯函数
```

- `loadHandoffSettings` 在 `session_start` 调用：读取并校验 `handoff.json`，必要时回退默认值并收集警告；按项目受信任状态与优先级读取 `handoff.md`，返回解析后的提示词；不修改 Pi 状态、不写文件。
- `warnings` 收集非致命异常信息（JSON 解析失败、字段类型错误、读取失败等），由调用方在 `ctx.hasUI` 为真时通过 `ctx.ui.notify(..., "warning")` 展示；非 TUI 不展示。
- `writeHandoffConfig` 只负责将完整配置写入 `handoff.json`（临时文件 + rename，自动创建目录），失败直接抛错；调用方保证写入成功后再更新内存配置与界面。
- `clampThreshold` 将阈值夹紧到 `0.7`–`0.95`，作为纯函数独立测试。
- 路径、默认配置、内置提示词文本、警告文案封装在模块内部。

### 4.2 `summary-tool.ts`

```ts
const HANDOFF_SUMMARY_TOOL_NAME = "handoff_summary";

function createHandoffSummaryTool(
  onSummary: (summary: string) => void
): ToolDefinition;
```

- 工具名 `handoff_summary`，常驻激活（注册时不设置 `defaultActive: false`）。
- 参数 schema：`Type.Object({ summary: Type.String({ description: "The complete handover document." }) })`。
- `description` 正常描述用途；`promptGuidelines` 声明“不要主动调用，仅在 `tool_choice` 明确指定时调用”。
- `constrainedSampling: { type: "json_schema", strict: "prefer" }`；不设置 `promptSnippet`。
- `execute(toolCallId, params)`：Pi 已按 schema 校验参数，调用 `onSummary(params.summary)` 并返回最小确认结果（`content` 为确认文本，`details: {}`，`terminate: true`）。
- 由 `index.ts` 在扩展加载时调用 `pi.registerTool(createHandoffSummaryTool((summary) => controller.onSummaryCaptured(summary)))`。

### 4.3 `providers.ts`

```ts
function forceSummaryToolChoice(
  api: string,
  payload: unknown
): unknown | undefined;
```

- 纯函数，不依赖 Pi 事件或上下文；输入 API 名称与原始 payload，按 1.2.3 的映射修改并返回修改后的 payload。
- 不支持的 API（包括 `pi-virtual` 和未知自定义 API）返回 `undefined`，表示不改动 payload。
- 内部按 API 拆分独立处理函数，便于 Vitest 逐个 API 覆盖测试；Codex Responses 的“缩小 tools + `tool_choice: "required"`”回退也在内部处理。
- 暂不考虑虚拟模型；调用方只传 `ctx.model.api`。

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

  onSummaryCaptured(summary: string): void;
  onHandoffCommand(args: string, ctx: ExtensionCommandContext): Promise<void>;

  getConfig(): HandoffConfig | undefined;
  updateConfig(next: HandoffConfig): void;
}
```

- 持有状态机：`idle` / `summaryPending` / `summarizing` / `finalizing`；提供只读 `getState()` 便于测试与调试。
- 持有状态数据：`preSummaryLeafId`、`summaryToolResult`、`cachedUserMessages`、`pendingInternalAction`、当前 `config` 与 `summaryPrompt`。
- `onSessionStart`：加载配置与提示词、确保 `handoff_summary` 激活、恢复跨会话转移状态。
- `onInput`：忽略 `extension` 来源；总结期间缓存输入并 `handled`；空闲时按 `auto` 与阈值判定是否进入 `summaryPending`。
- `onToolCall`：空闲时按 `auto` 与阈值判定是否进入 `summaryPending` 并通过 steering 发送 `summary_prompt`。
- `onMessageEnd`：在总结期间识别 `summary_prompt` 用户消息，持久化前记录 `preSummaryLeafId`，切换到 `summarizing`。
- `onBeforeProviderRequest`：处于 `summarizing` 时调用 `providers.forceSummaryToolChoice(ctx.model.api, event.payload)`。
- `onSummaryCaptured`：由 `handoff_summary` 工具执行成功后回调，记录 `summaryToolResult`。
- `onAgentSettled`：最终成功/失败判定（无 `summary_result`、`aborted`、或最近 assistant 消息 `stopReason` 为 `error` / `aborted` / `length` 均视为失败），设置 `pendingInternalAction` 并调度内部 `/handoff`。
- `onHandoffCommand`：优先消费 `pendingInternalAction`（启动空闲总结 / 创建新会话 / 失败回退），否则处理用户手动 `/handoff`。
- `onSessionShutdown`：清理内存状态。
- `getConfig` / `updateConfig` 供 `/handoff-settings` 获取与更新内存配置（`updateConfig` 只更新内存，不写文件）。

### 4.5 `session-transfer.ts`

```ts
interface TransferState {
  model?: { provider: string; id: string };
  thinkingLevel?: ThinkingLevel;
  activeTools: string[]; // 非 MCP、非 handoff_summary 的用户工具
}

interface CachedUserMessage {
  content: string | (TextContent | ImageContent)[];
}

interface NewSessionTransferInput {
  parentSession?: string;
  summaryResult: string;
  cachedMessages: CachedUserMessage[];
  transferState: TransferState;
}

function captureTransferState(pi: ExtensionAPI, ctx: ExtensionContext): TransferState;
function restoreTransferState(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  reason?: SessionStartEvent["reason"]
): Promise<void>;
function completeTransferToNewSession(
  ctx: ExtensionCommandContext,
  input: NewSessionTransferInput
): Promise<{ cancelled: boolean }>;
function rollbackFailedSummary(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  input: { preSummaryLeafId: string; cachedMessages: CachedUserMessage[] }
): Promise<void>;
```

- `captureTransferState`：捕获旧会话当前模型 `provider/id`、当前思考级别（`pi.getThinkingLevel()`）、激活工具列表（过滤 `mcp__*`、MCP 资源工具、`handoff_summary`）。
- `restoreTransferState`：新扩展实例 `session_start` 且 `reason === "new"` 时（`reason` 可选参数供调用方守卫，省略时执行恢复）读取 `pi-handoff-transfer` custom entry，查找模型后恢复模型、思考级别与 `[...tools, "handoff_summary"]`；找不到模型或恢复失败时不覆盖默认状态，并继续恢复思考级别与工具。
- `completeTransferToNewSession`：调用 `ctx.newSession({ parentSession, setup, withSession })`；`setup` 追加 `pi-handoff-transfer` custom entry；缓存消息 N > 0 时追加 `summary_result` 与前 N-1 条缓存消息，`withSession` 发送最后一条缓存消息；N = 0 时由 `withSession` 发送 `summary_result`；返回 `{ cancelled }`。
- `rollbackFailedSummary`：等待空闲后 `ctx.navigateTree(preSummaryLeafId, { summarize: false })`；追加 `custom` 标记 entry 持久化 leaf；将缓存文本按 `\n\n` 拼接到现有编辑器文本之前，真正 `ImageContent` 写临时文件并在对应位置插入路径。
- 过滤继承工具、构造新会话消息序列、格式化回退文本等纯逻辑拆分为可独立测试函数：`filterTransferableTools`、`buildNewSessionMessagePlan`、`formatRollbackText`；`restoreCachedMessagesToEditor` 供失败回退与 `preSummaryLeafId` 缺失时恢复编辑器内容。

### 4.6 `settings-ui.ts`

```ts
function registerHandoffSettingsCommand(
  pi: ExtensionAPI,
  options: {
    getConfig(): HandoffConfig;
    saveConfig(next: HandoffConfig): Promise<void> | void;
  }
): void;
```

- 注册 `/handoff-settings` 命令；非 TUI 模式直接返回、不提示。
- 使用 `ctx.ui.custom` 绘制独立设置界面，视觉参考原生 `/settings` 的 `SettingsList` 风格；使用 Pi theme 与 `truncateToWidth`。
- 界面布局：顶部/底部横线（`theme.fg("border", "─".repeat(width))`，与 Pi 原生 `DynamicBorder` 的 `theme.fg("border", ...)` 一致）、标题、标签/值列、空行、随选中项变化的简短描述、空行、底部按键提示；`auto` 选中时描述为 `Enable or disable automatic handoff`，`threshold` 选中时描述为 `Context usage threshold (70%–95%)`。
- 界面状态：从 `getConfig()` 初始化的本地配置副本、当前选中项 `auto` / `threshold`（初始为 `auto`）与错误信息字符串。
- 按键：`<Up>/<Down>` 在 `auto` / `threshold` 之间切换选中项（不保存配置）；选中 `auto` 时 `<Left>/<Right>` 切换 `auto` 的 `true` / `false`；选中 `threshold` 时 `<Left>/<Right>` 调整 `threshold ± 0.01`；阈值夹紧到 `0.7`–`0.95`，到达边界不触发保存；`<Esc>` 关闭。
- 每次修改调用 `saveConfig(next)`；成功更新本地配置并清除错误，失败不更新本地配置与显示值并在界面内显示错误信息。
- 状态变化后 `invalidate()` 并调用 `tui.requestRender()`；阈值格式化、步进夹紧与按键动作拆为纯函数 `formatThresholdPercent`、`adjustThreshold`、`resolveSettingsKeyAction` 便于测试。

### 4.7 `index.ts`

```ts
export default function (pi: ExtensionAPI): void;
```

- 创建 `HandoffController(pi)`。
- 在扩展加载时调用 `pi.registerTool(createHandoffSummaryTool((summary) => controller.onSummaryCaptured(summary)))`。
- 注册事件处理器并全部委托给 controller：`session_start`、`session_shutdown`、`input`、`tool_call`、`message_end`、`before_provider_request`、`agent_settled`。
- 注册 `/handoff` 命令，处理函数调用 `controller.onHandoffCommand(args, ctx)`。
- 注册 `/handoff-settings` 命令：`getConfig: () => controller.getConfig() ?? DEFAULT_HANDOFF_CONFIG`；`saveConfig` 先 `writeHandoffConfig(next)`，成功后调用 `controller.updateConfig(next)`。

## 5. 遗留问题

无。实现与设计保持一致。
