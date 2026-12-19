# 自动 Handoff 插件需求文档

## 1. 项目背景

Pi Coding Agent 在执行长程任务时，模型会不断思考并调用工具，上下文持续增长。当上下文使用率达到阈值时，插件需要自动执行 handoff：让模型总结当前会话，并以总结内容开启新会话，使任务能够在新会话中继续执行。默认阈值为 90%（配置值 `0.9`）。

Pi 源码位置：`~/project/github/pi`。

术语约定：

- `summary_prompt`：请求模型总结当前会话的提示词模板。
- `summary_result`：模型调用 `handoff_summary` 工具时参数中的 `summary` 字符串，即交接文档文本。

## 2. 范围与前提

- 插件以独立 extension 实现，不修改 Pi 本体。
- 安装插件时需关闭 Pi 的自动 compact（`compaction.enabled: false`）。插件不检测、不修改、不干预用户之后是否手动重新开启自动 compact。
- 新会话继承旧会话当前的模型、思考级别和工具选择。
- 新会话不追加额外的继续执行指令；继续执行未完成任务的要求体现在 `summary_prompt` 中，由模型写入 `summary_result`。
- `auto` 配置只控制是否自动触发 handoff；`auto: false` 时手动 `/handoff` 仍然可用。
- 核心 handoff 逻辑不限制运行模式，在 Pi 支持的 TUI、RPC、print、json 模式下均按相同事件触发；非 TUI 模式不做额外提示。
- `/handoff-settings` 仅在 TUI 交互模式可用；非 TUI 模式下不提供设置界面，也不做额外提示。

## 3. Handoff 机制

1. 上下文达到阈值并触发 handoff 时，将 `summary_prompt` 作为用户消息发送给模型，请求模型总结当前会话的完整内容。
2. 获得 `summary_result` 后，开启新会话。
3. 在新会话中，将 `summary_result` 作为第一条用户消息发送给模型。
   - 工具调用触发时：新会话的消息为系统提示和 `summary_result`。
   - 用户输入触发时：新会话的消息为系统提示、`summary_result`，以及按顺序缓存的用户消息；这些消息在同一次初始模型请求中一起发送。

## 4. 触发机制

### 4.1 阈值判定规则

- 上下文使用率定义为当前上下文 token 数与模型上下文窗口的比值。
- 当上下文使用率不可用或无法确定时，不触发 handoff。
- 上下文使用率达到阈值（`>= threshold`）时满足触发条件。
- 只在以下两个时机判定：收到工具调用请求时、收到用户输入时；不在工具结果返回后或用户消息写入上下文后额外判定。
- 工具调用触发时，阈值判定发生在收到工具调用请求时，工具结果尚未产生，因此工具结果不参与“是否达到阈值”的判定；但判定达到阈值后，插件会正常执行工具，并将工具结果与 `summary_prompt` 一起发送给模型，因此工具结果会包含在用于总结的上下文中，并体现在 `summary_result` 中。
- 用户输入触发时，判定不包含刚收到、尚未发送的新用户消息；该消息会被缓存，稍后在新会话中发送。
- 如果工具结果返回后才使上下文达到阈值，此时不立即触发；等待下一次工具调用请求或下一次用户输入时再判定。

### 4.2 工具调用触发

模型在长程任务中会不断思考并调用工具，上下文随之增长。当上下文达到阈值时，在下一次发送工具调用结果的过程中触发 handoff。

流程：

1. 收到工具调用请求。
2. 判断上下文是否达到阈值。
3. 达到阈值时：
   1. 正常执行工具调用，获取工具结果。
   2. 将工具结果和 `summary_prompt` 一起发给模型。
   3. 获取 `summary_result`，并将其作为新会话的第一条用户消息直接发送。
4. 未达到阈值时，正常执行工具调用并返回结果。

消息顺序要求：

- 无论模型是否批量调用工具，`summary_prompt` 永远作为最后一条用户消息发送，即追加在所有工具结果的末尾。
- 在当前 assistant turn 的工具调用及结果完成后、下一次模型请求之前发送。

旧会话触发时的消息顺序示例：

```text
{tool_result}
{tool_result}
{summary_prompt}
```

新会话中的消息顺序示例：

```text
{system}
{summary_result}
```

### 4.3 用户输入触发

当模型正常输出且不再调用工具时，如果此时上下文已达到阈值，不立即触发 handoff，而是等待用户下一次输入。

流程：

1. 用户输入消息。
2. 判断上下文是否达到阈值。
3. 达到阈值时：
   1. 缓存该用户消息。
   2. 将 `summary_prompt` 作为用户消息发送，获取 `summary_result`。
   3. 开启新会话。
   4. 在新会话中，将 `summary_result` 和缓存的用户消息按顺序一起发送。
   5. 清理用户消息缓存。
4. 未达到阈值时，正常对话。

用户消息缓存规则：

- 触发本次 handoff 的用户消息，以及总结期间用户继续发送的消息，全部按提交顺序缓存。
- 如果共缓存 N 条消息，新会话中按顺序发送 `summary_result` 和这 N 条用户消息，并在同一次初始模型请求中一起发送。
- 如果总结期间用户连续发送多条消息，必须保持原有先后顺序。
- 缓存范围为触发本次 handoff 的用户消息，以及总结期间到达的所有用户输入；排除插件或其他扩展注入的消息。
- 缓存保留完整消息内容，包括文本、图片等附件。输入来源不限于 TUI，RPC 等模式下的用户输入也按相同规则缓存。

旧会话触发时的消息顺序示例：

```text
{summary_prompt}
```

新会话中的消息顺序示例：

```text
{system}
{summary_result}
{user_message}
{user_message}
```

### 4.4 手动触发

插件在 TUI 中注册 `/handoff` 命令，用户可以通过该命令主动触发 handoff 机制。

- 空闲时调用 `/handoff`：按第 3 节的 handoff 机制执行：发送 `summary_prompt`、等待 `summary_result`、创建新会话，再将 `summary_result` 作为第一条用户消息发送并触发模型响应；不接受命令参数。
- 模型正在输出时调用 `/handoff`：不等待、不拒绝、不中止当前运行；`summary_prompt` 在当前 assistant turn 的工具调用及结果完成后、下一次模型请求之前发送，后续流程与工具调用触发一致。

### 4.5 总结请求执行规则

- 定义总结工具 `handoff_summary`，参数 JSON 结构为 `{ "summary": string }`，其中 `summary` 为交接文档内容。
- `handoff_summary` 为常驻激活工具：在会话中始终处于激活工具列表并被声明给模型；工具 `description` 正常描述用途，并通过 `promptGuidelines` 明确调用规则：模型不要主动调用，除非通过 `tool_choice` 机制明确指定。该工具由插件常驻维护，不计入用户工具选择及新会话工具继承列表。
- 总结成功时，旧会话保留 `summary_prompt` 用户消息、assistant 调用 `handoff_summary` 的工具调用消息，以及对应的工具结果消息。
- 总结失败时的消息清理规则见第 5 节。
- 总结请求沿用当前会话的模型和当前思考级别，不额外设置输出长度上限，由 Pi 与模型自身的最大输出和上下文限制决定。
- `summary_prompt` 要求模型只调用 `handoff_summary` 工具一次，并将完整交接文档放入 `summary` 参数；不调用其他工具、不写入文件；`summary` 中只包含文档本身，不带额外前后缀。
- 总结请求通过请求参数强制模型调用 `handoff_summary`；仅支持 Pi 内置聊天 API，不处理无法识别的自定义 API。
- `handoff_summary` 调用成功后以终止行为结束，不再发起额外的后续模型请求；`summary_result` 直接取工具参数中的 `summary` 字段内容，不裁剪、不修改。
- 成功条件：总结请求正常完成，且模型调用了 `handoff_summary` 工具；工具参数由 Pi 按 schema 校验。若模型未调用该工具、运行报错、被中止或因输出长度截断，按失败处理。

### 4.6 总结期间与流式期间的用户输入和命令

- 模型仍在流式输出、尚未进入总结时：不拦截、不缓存用户输入，按 Pi 原生输入处理机制处理；不会仅因流式期间的用户输入启动 handoff，仍在收到工具调用请求或满足用户输入触发条件时处理。
- 已进入总结期间：用户消息按缓存规则按顺序缓存并拦截，不进入旧会话。
- 总结期间再次输入 `/handoff`：忽略，不重复启动 handoff。
- 总结期间的其他扩展命令和内置命令（如 `/new`、`/compact`、`/quit`）不由插件拦截，按 Pi 原生行为执行；若这些命令导致当前会话切换、被替换或退出，插件清理本次 handoff 状态并中止流程。

## 5. 失败处理

- 不额外实现重试机制，依赖 Pi 自带的重试机制。
- 总结请求重试耗尽后失败、被中止、未正常完成，或未获得有效的 `handoff_summary` 工具调用结果时：
  - 不创建新会话；
  - 将旧会话当前分支回退到本次总结请求产生之前的位置；本次总结的 `summary_prompt` 以及 assistant 工具调用/响应（包括错误或部分响应）不再属于当前分支，不进入后续上下文，也不显示在当前聊天界面；
  - 回退后记录一条扩展状态条目，使回退后的分支位置被持久化；之后立即退出或重新打开会话时仍停留在回退后的分支；
  - 被放弃的总结分支仍保留在会话树中，不物理删除。
  - 将缓存的用户消息回退到输入框：文本按原顺序用空行 `\n\n` 拼接，放在编辑器现有文本之前（两者之间也加空行），保留已有草稿；TUI 粘贴图片产生的路径文本原样保留；真正的图片附件写入临时图片文件，并在恢复文本对应位置插入临时文件路径。
- 创建新会话被取消时按失败处理：不重试，留在旧会话；如有缓存的用户消息，回退到输入框。
- 用户之后再次提交输入时，如果上下文仍达到阈值，会重新执行用户输入触发流程。

## 6. `summary_prompt` 配置

### 6.1 系统预制提示词

系统预制的 `summary_prompt` 如下：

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

### 6.2 自定义提示词

用户可在以下两个位置自定义 `summary_prompt`：

- 全局：`~/.pi/agent/pi-handoff/handoff.md`
- 项目：`.pi/pi-handoff/handoff.md`

优先级由高到低：

1. `.pi/pi-handoff/handoff.md`（仅在项目受信任时生效）
2. `~/.pi/agent/pi-handoff/handoff.md`
3. 系统预制提示词

若项目不受信任，则忽略项目级 `handoff.md`，回退到全局文件或系统预制提示词。

## 7. 配置文件与 TUI 设置

### 7.1 配置文件

配置文件路径为 `~/.pi/agent/pi-handoff/handoff.json`。

默认配置：

```json
{"auto":true,"threshold":0.9}
```

- `threshold` 取值范围为 `0.7`–`0.95`。
- 配置值超出范围时，夹紧到边界值。

### 7.2 TUI 设置

插件注册独立的 `/handoff-settings` 命令，在 TUI 交互中设置 `Auto-Handoff`。该命令打开一个独立设置界面，效果类似输入 `/settings`；所有设置项仅在该界面中展示和操作，不对 TUI 聊天界面做任何改动。Pi 内置的 `/settings` 不提供扩展设置入口，因此不改动 Pi 本体。

可设置项与按键：

- 通过 `<Up>` / `<Down>` 在 `auto` 和 `threshold` 两行之间切换当前选中项，箭头 `→` 指向选中行，不直接修改数值。
- `auto`：选中 `auto` 后，通过 `<Left>` / `<Right>` 切换 `true` / `false`。
- `threshold`：
  - 界面显示为百分比（如 `90%`），内部配置值仍保存为小数（如 `0.9`）；
  - 取值范围为 `0.7`–`0.95`；
  - 选中 `threshold` 后，通过 `<Left>` / `<Right>` 调整，每次变化 1%（内部步进 `0.01`）；
  - 到达边界时不再变化。
- 按 `<Esc>` 关闭设置界面。

每次修改设置项时：先将配置写回 `~/.pi/agent/pi-handoff/handoff.json`（文件不存在时自动创建），写入成功后再更新内存中的配置。

### 7.3 配置与提示词的读取及生效

- 插件在启动和会话初始化时加载配置与提示词，运行中不因每次触发重新读取文件。
- 外部修改 `handoff.json` 或 `handoff.md` 后，通过 Pi 的 `/reload` 生效。
- 通过 `/handoff-settings` 修改设置时，每次修改先将配置写回 `handoff.json`，写入成功后再更新内存中的配置，无需 `/reload`。
- `handoff.json` 不存在或无法读取时使用默认值；JSON 解析失败、字段缺失或字段类型错误时，按字段回退默认值或忽略非法值；`threshold` 超出范围时夹紧到 `0.7`–`0.95`。异常时若当前界面支持 UI，则给出警告；非 TUI 模式下不额外提示。
- `handoff.md` 不存在、读取失败或内容去除空白后为空时，视为该优先级未提供提示词，回退到下一优先级（项目 → 全局 → 系统预制）。
