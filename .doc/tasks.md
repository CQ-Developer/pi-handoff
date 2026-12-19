# 自动 Handoff 插件任务说明文档

- 需求文档：[feature.md](./feature.md)
- 设计文档：[design.md](./design.md)
- Pi 源码参考：`~/project/github/pi`

## 0. 状态与结果记录

所有任务的执行状态、测试结果与验收结果已回填至本文档；各任务验证日志保存在 `.verify/records/T01` ~ `.verify/records/T10`，全量验证日志见 `.verify/records/T10`。

### 0.1 总体状态

| 项目 | 内容 |
|---|---|
| 总体状态 | `已完成` |
| 总体测试结果 | `通过：npm run check（18 个测试文件、99 项测试全部通过；typecheck / lint / format:check 通过）` |
| 总体验收结果 | `通过：AC-01 ~ AC-19、AC-MAN-01 ~ AC-MAN-04 全部通过` |
| 备注 | `完成 T01–T10 全部任务并逐项本地提交；全量验证记录见 .verify/records/T10` |

## 1. 目标与范围

按需求和设计文档实现独立 Pi extension 插件 `pi-handoff`，包含：

- 标准 Pi package 工程骨架及 TypeScript / Vitest / ESLint / Prettier 配置；
- 配置与 `summary_prompt` 读取、校验、回退、原子写入；
- 常驻激活的结构化总结工具 `handoff_summary`；
- 各内置聊天 API 强制调用 `handoff_summary` 的 `before_provider_request` 映射；
- 新会话消息注入、模型/思考级别/非 MCP 工具继承；
- 会话树回退清理与缓存消息回退；
- `/handoff`、`/handoff-settings` 命令及 `/handoff-settings` TUI 设置界面；
- 状态机、事件处理、内部命令执行机制与模块装配；
- 单元测试与验收。

约束：

- 不修改 Pi 本体；
- 不引入第三方运行时依赖，Pi 宿主包仅放入 `peerDependencies`；
- 使用 TypeScript 可擦除语法、相对导入带 `.ts` 后缀；
- 暂不支持虚拟模型（`pi-virtual`）与未知自定义 API。

## 2. 任务列表

### T01 工程骨架与开发工具配置

- 状态：`已完成`
- 依赖：无
- 工作项：
  - 创建 `package.json`：
    - `type: "module"`、包名/版本等基础字段；
    - `pi.extensions: ["./src/index.ts"]`；
    - `keywords` 包含 `pi-package`；
    - Pi 宿主包放入 `peerDependencies`（范围 `"*"`）：`@earendil-works/pi-coding-agent`、`@earendil-works/pi-ai`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-tui`、`typebox`；
    - `devDependencies`：`typescript`、`@types/node`、`vitest`、`prettier`、`eslint`、`@eslint/js`、`typescript-eslint`；
    - scripts：`typecheck`、`test`、`lint`、`format`、`format:check`、`check`。
  - 创建 `tsconfig.json`：严格模式、`noEmit`、允许 `.ts` 后缀导入等。
  - 创建 `vitest.config.ts`、`eslint.config.js`、`.prettierrc.json`、`.prettierignore`。
  - 创建 `src/` 与 `test/` 目录及各模块空骨架。
- 交付物：可执行 `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run test` 的基础工程。
- 测试用例：见 TC-ENG-01 ~ TC-ENG-03。
- 测试结果：通过。`TC-ENG-01` 由 `test/engineering.test.ts`（2 项）验证；`TC-ENG-02` `npm run typecheck` 通过；`TC-ENG-03` `npm run lint`、`npm run format:check` 通过；端到端 `test/e2e/t01-skeleton.e2e.test.ts` 通过（真实 Pi 加载 `src/index.ts` 并完成 mock 模型对话）。原始记录见 `.verify/records/T01/unit.log`、`.verify/records/T01/e2e.log`。
- 验收结果：通过。`package.json` 字段、宿主包 `peerDependencies`、开发依赖与 scripts 完整；`tsconfig.json`、`vitest.config.ts`、`eslint.config.js`、`.prettierrc.json`、`.prettierignore` 齐全；`src/` 与 `test/` 骨架可被 Pi 加载并执行全部基础检查。

### T02 `config.ts` 配置与提示词管理

- 状态：`已完成`
- 依赖：T01
- 工作项：
  - 定义并导出：
    - `HandoffConfig { auto: boolean; threshold: number }`
    - `LoadedHandoffSettings { config: HandoffConfig; summaryPrompt: string; warnings: string[] }`
    - `DEFAULT_HANDOFF_CONFIG`
    - `loadHandoffSettings(ctx)`
    - `writeHandoffConfig(config)`
    - `clampThreshold(value)`
  - 使用 Pi 导出的 `getAgentDir()`、`CONFIG_DIR_NAME` 构造路径，不硬编码绝对路径。
  - 配置读取：文件不存在使用默认值；JSON 解析失败/字段缺失/类型错误按字段回退默认值并收集警告；未知字段忽略；`threshold` 夹紧到 `0.7`–`0.95`。
  - 提示词读取：按“项目（仅 `ctx.isProjectTrusted()` 时）→ 全局 → 系统预制”顺序；文件不存在、读取失败或 `trim()` 后为空时回退下一优先级；有效内容原样保留。
  - 配置写入：目录不存在自动创建，临时文件写入后 rename，失败抛错。
- 交付物：`src/config.ts` 与 `test/config.test.ts`。
- 测试用例：见 TC-CFG-01 ~ TC-CFG-12。
- 测试结果：通过。单元测试 `test/config.test.ts`（13 项）覆盖 `TC-CFG-01` ~ `TC-CFG-12` 全部通过；全量单元测试 15 项通过；端到端 `test/e2e/t02-config.e2e.test.ts` 通过（真实 Pi 运行时中加载项目提示词与非法配置警告，并原子写入配置）。记录见 `.verify/records/T02/unit.log`、`.verify/records/T02/e2e.log`。
- 验收结果：通过。使用 `getAgentDir()`/`CONFIG_DIR_NAME` 构造路径；默认配置、逐字段回退与警告、未知字段忽略、阈值夹紧正确；提示词按项目（受信任）→全局→系统预制回退且有效正文原样保留；写入自动建目录、临时文件 rename、失败抛错且无残留。

### T03 `summary-tool.ts` 总结工具

- 状态：`已完成`
- 依赖：T01
- 工作项：
  - 导出 `HANDOFF_SUMMARY_TOOL_NAME = "handoff_summary"` 与 `createHandoffSummaryTool(onSummary)`。
  - 参数 schema：`Type.Object({ summary: Type.String({ description: "The complete handover document." }) })`。
  - `description` 正常描述用途；`promptGuidelines` 明确“不要主动调用，仅在 `tool_choice` 明确指定时调用”。
  - `constrainedSampling: { type: "json_schema", strict: "prefer" }`；不设置 `promptSnippet`。
  - `execute`：调用 `onSummary(params.summary)`，返回最小确认结果并设置 `terminate: true`。
- 交付物：`src/summary-tool.ts` 与 `test/summary-tool.test.ts`。
- 测试用例：见 TC-TOOL-01 ~ TC-TOOL-05。
- 测试结果：通过。单元测试 `test/summary-tool.test.ts`（5 项）覆盖 `TC-TOOL-01` ~ `TC-TOOL-05` 全部通过；全量单元测试 20 项通过；端到端 `test/e2e/t03-summary-tool.e2e.test.ts` 通过（真实 Pi 中注册并执行 `handoff_summary`，原样捕获 `summary`，`terminate: true` 后不再发起下一次模型请求）。记录见 `.verify/records/T03/unit.log`、`.verify/records/T03/e2e.log`。
- 验收结果：通过。工具名/schema/元数据符合设计；无 `promptSnippet`、未设置 `defaultActive: false`；`constrainedSampling` 为 `json_schema` + `prefer`；`execute` 原样回调 `summary` 并返回最小确认结果与 `terminate: true`。

### T04 `providers.ts` 请求参数映射

- 状态：`已完成`
- 依赖：T01
- 工作项：
  - 导出纯函数 `forceSummaryToolChoice(api, payload): unknown | undefined`。
  - 按设计文档 1.2.3 实现所有内置聊天 API 的强制调用 `handoff_summary` 映射。
  - 实现 `openai-codex-responses` 回退：将 `payload.tools` 缩小为只保留 `handoff_summary` 声明，并设置 `tool_choice: "required"`。
  - `pi-virtual` 与未知 API 返回 `undefined`，不修改 payload。
  - 内部按 API 拆分处理函数，便于逐项测试。
- 交付物：`src/providers.ts` 与 `test/providers.test.ts`。
- 测试用例：见 TC-PRV-01 ~ TC-PRV-12。
- 测试结果：通过。单元测试 `test/providers.test.ts`（12 项）覆盖 `TC-PRV-01` ~ `TC-PRV-12` 全部通过；全量单元测试 32 项通过；端到端 `test/e2e/t04-providers.e2e.test.ts` 通过（真实 Pi 的 OpenAI-completions 请求 payload 中观察到 `tool_choice` 已改写为 `handoff_summary`）。记录见 `.verify/records/T04/unit.log`、`.verify/records/T04/e2e.log`。
- 验收结果：通过。11 个内置聊天 API 映射均按设计实现，Codex 回退为仅保留声明并 `tool_choice: "required"`；`pi-virtual`/未知 API 返回 `undefined`；异常或缺少嵌套容器时返回 `undefined` 且不崩溃；不修改输入 payload，只替换目标字段。

### T05 `session-transfer.ts` 会话转移与回退

- 状态：`已完成`
- 依赖：T01、T02（常量/工具名可引用）
- 工作项：
  - 定义 `TransferState`、`CachedUserMessage`、`NewSessionTransferInput` 与接口函数：
    - `captureTransferState(pi, ctx)`
    - `restoreTransferState(pi, ctx)`
    - `completeTransferToNewSession(ctx, input)`
    - `rollbackFailedSummary(pi, ctx, input)`
  - 捕获状态：模型 provider/id、思考级别、激活工具列表；过滤 `mcp__*`、MCP 资源工具（`list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource`）、`handoff_summary`。
  - 恢复状态：仅在新会话首次 `session_start`（`reason === "new"`）读取 `pi-handoff-transfer` custom entry；查找模型并 `setModel`、`setThinkingLevel`、`setActiveTools([...tools, "handoff_summary"])`；模型不存在/恢复失败不覆盖默认状态。
  - 新会话：`ctx.newSession({ parentSession, setup, withSession })`；`setup` 追加 `pi-handoff-transfer` entry；N > 0 时追加 `summary_result` 与前 N-1 条缓存消息（保留文本与图片），`withSession` 发送最后一条缓存消息；N = 0 时 `withSession` 发送 `summary_result`；返回 `{ cancelled }`。
  - 失败回退：等待空闲；`ctx.navigateTree(preSummaryLeafId, { summarize: false })`；追加 `pi-handoff-rollback` custom entry；缓存文本按 `\n\n` 拼接到编辑已有文本前；将 `ImageContent` 写入临时文件并按顺序插入路径。
  - 拆分纯函数：工具列表过滤、新会话消息序列构造、回退文本格式化。
- 交付物：`src/session-transfer.ts` 与 `test/session-transfer.test.ts`。
- 测试用例：见 TC-XFR-01 ~ TC-XFR-12。
- 测试结果：通过。单元测试 `test/session-transfer.test.ts`（14 项）覆盖 `TC-XFR-01` ~ `TC-XFR-12` 全部通过；全量单元测试 46 项通过；端到端 `test/e2e/t05-session-transfer.e2e.test.ts`（2 项）通过（真实 Pi 中完成新会话转移/状态与消息继承，以及会话树回退持久化与编辑器恢复）。记录见 `.verify/records/T05/unit.log`、`.verify/records/T05/e2e.log`。
- 验收结果：通过。工具过滤、状态捕获/恢复、N=0 与 N>0 消息顺序、图片内容保留、`newSession` 取消返回、回退等待空闲/`navigateTree`/追加 `pi-handoff-rollback`、文本 `\n\n` 拼接保留草稿、图片写入临时文件并按位置插入路径均符合设计；不修改源缓存数据。

### T06 `settings-ui.ts` 设置界面

- 状态：`已完成`
- 依赖：T01、T02
- 工作项：
  - 实现 `registerHandoffSettingsCommand(pi, { getConfig, saveConfig })`。
  - 仅 `ctx.mode === "tui"` 打开界面；非 TUI 直接返回、不提示。
  - 使用 `ctx.ui.custom` 绘制独立界面，视觉参考原生 `/settings`（标题、标签/值列、说明行、底部提示、Pi theme、`truncateToWidth`）。
  - 交互：`<Up>/<Down>` 在 `auto` / `threshold` 两行间移动当前选中项（箭头指向选中行，不修改数值）；选中 `auto` 时 `<Left>/<Right>` 切换 `true`/`false`；选中 `threshold` 时 `<Left>/<Right>` 调整阈值 `±0.01`；范围 `0.7`–`0.95`，边界不保存；`<Esc>` 关闭。
  - 每次修改调用 `saveConfig(next)`；成功更新本地显示，失败保持旧值并在界面内显示错误信息。
  - 状态变化后 `invalidate()` + `tui.requestRender()`；阈值百分比格式化、按键动作计算、边界夹紧拆为纯函数。
- 交付物：`src/settings-ui.ts` 与 `test/settings-ui.test.ts`。
- 测试用例：见 TC-UI-01 ~ TC-UI-11。
- 测试结果：通过。单元测试 `test/settings-ui.test.ts`（11 项）覆盖 `TC-UI-01` ~ `TC-UI-11` 全部通过；全量单元测试 83 项通过；端到端 `test/e2e/t06-settings-ui.e2e.test.ts`（2 项）通过（真实 Pi TUI 中打开 `/handoff-settings`，Up/Down/Left/Right/Esc 交互与配置文件落盘正确；非 TUI 模式下静默返回）。记录见 `.verify/records/T06/unit.log`、`.verify/records/T06/e2e.log`。
- 验收结果：通过。非 TUI 静默；界面使用 Pi theme 与 `truncateToWidth`，布局与提示符合参考风格；`Up/Down` 仅在 `auto` / `threshold` 间移动箭头且不保存，选中 `auto` 时 `Left/Right` 切换 `true`/`false`，选中 `threshold` 时 `Left/Right` 每次 `±1%`，`Esc` 关闭；百分比显示、边界夹紧与无变化不保存均正确；保存成功更新显示并清除错误，保存失败保留旧值并显示错误；状态变化调用 `invalidate` + `requestRender` 且有渲染缓存。

### T07 `handoff-controller.ts` 状态机与事件处理

- 状态：`已完成`
- 依赖：T02、T03、T04、T05、T06
- 工作项：
  - 实现 `HandoffController` 及接口方法（`onSessionStart`、`onSessionShutdown`、`onInput`、`onToolCall`、`onMessageEnd`、`onBeforeProviderRequest`、`onAgentSettled`、`onSummaryCaptured`、`onHandoffCommand`、`getConfig`、`updateConfig`）。
  - 状态机：`idle` / `summaryPending` / `summarizing` / `finalizing`，含防重入守卫。
  - `onSessionStart`：加载配置/提示词；`ctx.hasUI` 时展示 `warnings`；确保 `handoff_summary` 激活；`reason === "new"` 时恢复跨会话状态。
  - 阈值判定：使用 `ctx.getContextUsage()`，`percent / 100 >= threshold`；`undefined` 或 `tokens/percent` 为 `null` 不触发；只用于工具调用和用户输入两个时机。
  - 触发处理：
    - 工具调用触发：`auto` 开启且 `idle` 时进入 `summaryPending`，通过 steering 发送 `summary_prompt`；
    - 用户输入触发：忽略 `source === "extension"`；`idle` 且 `auto` 开启并达到阈值时缓存触发消息、进入 `summaryPending`、安排内部命令启动总结并返回 `handled`；
    - 总结期间（`summaryPending`/`summarizing`）缓存所有用户输入（保留文本/图片）并返回 `handled`；
    - 手动 `/handoff`：空闲时直接发送 `summary_prompt`，流式输出时通过 steering 排队；非 `idle` 忽略；不接受参数。
  - `onMessageEnd`：识别 `summary_prompt` 用户消息（持久化前记录 `preSummaryLeafId`，切到 `summarizing`）。
  - `onBeforeProviderRequest`：仅在 `summarizing` 状态调用 `forceSummaryToolChoice(ctx.model.api, event.payload)`。
  - `onSummaryCaptured`：记录 `summaryToolResult`。
  - `onAgentSettled`：最终成功/失败判定；成功 → `pendingInternalAction = "finalize-success"`；失败/中止/无有效工具调用 → `pendingInternalAction = "finalize-failure"`；通过 `pi.sendUserMessage("/handoff", { expandPromptTemplates: true })` 调度内部命令，状态为 `finalizing`。
  - `onHandoffCommand`：优先消费 `pendingInternalAction`（`start-idle-summary` / `finalize-success` / `finalize-failure`）；否则处理用户手动触发。
  - 处理 `newSession` 取消（按失败回退）与异常状态清理。
- 交付物：`src/handoff-controller.ts` 与 `test/handoff-controller.test.ts`。
- 测试用例：见 TC-CTL-01 ~ TC-CTL-20。
- 测试结果：通过。单元测试 `test/handoff-controller.test.ts`（19 项）覆盖 `TC-CTL-01` ~ `TC-CTL-20` 全部通过；全量单元测试 76 项通过；端到端 `test/e2e/t07-handoff-controller.e2e.test.ts`（2 项）通过（真实 Pi 中工具调用触发总结、强制 `handoff_summary`、创建新会话；RPC 模式下用户输入触发失败并回退会话树、追加 `pi-handoff-rollback` 标记、经 `set_editor_text` 恢复缓存输入）。记录见 `.verify/records/T07/unit.log`、`.verify/records/T07/e2e.log`。
- 验收结果：通过。四态状态机与防重入守卫、阈值判定（含 null/undefined 不触发）、工具/用户输入/手动触发、总结期间缓存（文本与图片顺序）、`message_end` 记录 `preSummaryLeafId`、仅 `summarizing` 强制工具调用、成功/失败/中止判定、内部命令消费、`newSession` 取消与异常回退、`session_shutdown` 清理均符合设计。

### T08 `index.ts` 扩展装配与命令注册

- 状态：`已完成`
- 依赖：T02 ~ T07
- 工作项：
  - 导出默认 extension factory `(pi: ExtensionAPI) => void`。
  - 创建 `HandoffController(pi)`；注册 `handoff_summary` 工具并绑定 `onSummaryCaptured`。
  - 注册事件处理器委托给 controller：`session_start`、`session_shutdown`、`input`、`tool_call`、`message_end`、`before_provider_request`、`agent_settled`。
  - 注册 `/handoff` 命令调用 `controller.onHandoffCommand`。
  - 注册 `/handoff-settings` 命令：`getConfig` 使用 `controller.getConfig() ?? DEFAULT_HANDOFF_CONFIG`；`saveConfig` 先 `writeHandoffConfig(next)`，成功后再 `controller.updateConfig(next)`。
- 交付物：`src/index.ts` 与集成测试（可并入 `test/handoff-controller.test.ts` 或单独 `test/index.test.ts`）。
- 测试用例：见 TC-IDX-01 ~ TC-IDX-04。
- 测试结果：通过。单元测试 `test/index.test.ts`（4 项）覆盖 `TC-IDX-01` ~ `TC-IDX-04` 全部通过；全量单元测试 80 项通过；端到端 `test/e2e/t08-index.e2e.test.ts`（2 项）通过（以 `src/index.ts` 作为实际扩展入口在真实 Pi 中完成工具调用触发自动 handoff，并在真实 TUI 中通过 `/handoff-settings` 修改阈值落盘）。记录见 `.verify/records/T08/unit.log`、`.verify/records/T08/e2e.log`。
- 验收结果：通过。默认导出扩展工厂；注册 `handoff_summary` 工具并绑定 `onSummaryCaptured`；7 个事件处理器与 controller 对应；仅注册 `/handoff` 与 `/handoff-settings` 两个命令；设置保存回调先写文件成功再 `controller.updateConfig`，写文件失败时抛出并保持内存配置不变。

### T09 文档与安装说明

- 状态：`已完成`
- 依赖：T08
- 工作项：
  - 编写 `README.md`：安装方式（本地/git/npm Pi package）、使用前需关闭 Pi 自动 compact（`compaction.enabled: false`）、`/handoff` 与 `/handoff-settings` 用法、配置与提示词路径、`/reload` 生效说明。
  - 核对 `feature.md` / `design.md` 与实际实现保持一致；如有偏差更新文档。
- 交付物：`README.md` 与同步后的设计文档。
- 测试用例：文档核对（见验收标准 4.2 的第 14 项）。
- 测试结果：通过。文档一致性单元测试 `test/docs.test.ts`（3 项）通过；全量单元测试 83 项通过；端到端 12 项通过。记录见 `.verify/records/T09/unit.log`、`.verify/records/T09/e2e.log`。
- 验收结果：通过。`README.md` 覆盖本地/Git/npm 安装方式、使用前关闭自动 compact（`compaction.enabled: false`）、`/handoff` 与 `/handoff-settings` 用法、配置/提示词路径与 `/reload` 生效说明；`.doc/design.md` 已同步实际实现（总体架构、模块职责、纯函数与测试结构、无“待讨论”占位）；`.doc/feature.md` 与实际默认值/路径一致。

### T10 全量验证与验收

- 状态：`已完成`
- 依赖：T01 ~ T09
- 工作项：
  - 执行 `npm install`（或项目约定安装方式）；
  - 执行 `npm run check`，确保 typecheck / lint / format:check / test 全部通过；
  - 按第 3、4 节逐项回填测试结果与验收结果；
  - 汇总未解决问题与风险。
- 交付物：完整测试结果与验收记录（回填于本文档）。
- 测试用例：全部测试用例。
- 测试结果：通过。
  - `npm install` 成功（`.verify/records/T10/npm-install.log`）。
  - `npm run check` 全部通过（`.verify/records/T10/check.log`）：`typecheck`、`lint`、`format:check` 无错误；Vitest 18 个测试文件、99 项测试全部通过（单元测试 9 文件 83 项 + 端到端测试 9 文件 16 项；逐项明细见 `.verify/records/T10/vitest-verbose.log`）。
  - 全量真实环境验证：端到端测试启动真实 `pi` CLI 与本地 mock OpenAI-completions 服务，覆盖 `json` / `rpc` / `tmux` TUI 三种运行方式，验证工具调用触发成功、用户输入触发成功与失败回退、手动 `/handoff` 空闲/流式、`/handoff-settings` TUI 窄终端与配置落盘、会话树回退与 `set_editor_text` 恢复等场景。
- 验收结果：通过。T01–T10 全部完成；AC-01 ~ AC-19 与 AC-MAN-01 ~ AC-MAN-04 全部通过；无遗留问题或未解决风险。

## 3. 测试用例

> 以下用例均应通过 Vitest 编写/执行（除标注为手工的用例外）。测试结果为每项预留回填位。

### 3.1 工程骨架（TC-ENG）

| 用例 ID | 场景与步骤 | 预期结果 | 测试方式 | 测试结果 |
|---|---|---|---|---|
| TC-ENG-01 | 检查 `package.json` 字段与依赖配置 | 含 `pi.extensions`、宿主包在 `peerDependencies`、开发依赖与 scripts 完整 | 静态检查/评审 | 通过（`test/engineering.test.ts`） |
| TC-ENG-02 | 运行 `npm run typecheck` | 无类型错误 | 命令 | 通过 |
| TC-ENG-03 | 运行 `npm run lint` 与 `npm run format:check` | 无 ESLint 错误、无格式检查失败 | 命令 | 通过 |

### 3.2 `config.ts`（TC-CFG）

| 用例 ID | 场景与步骤 | 预期结果 | 测试方式 | 测试结果 |
|---|---|---|---|---|
| TC-CFG-01 | `handoff.json` 不存在时加载 | 返回默认配置 `{auto:true, threshold:0.9}`，无警告 | `test/config.test.ts` | 通过 |
| TC-CFG-02 | 合法 `handoff.json`（如 `{auto:false, threshold:0.8}`） | 正确读取字段值，无警告 | `test/config.test.ts` | 通过 |
| TC-CFG-03 | `handoff.json` 为非法 JSON | 回退默认配置，`warnings` 非空 | `test/config.test.ts` | 通过 |
| TC-CFG-04 | `auto` 非布尔值、`threshold` 非数字 | 对应字段回退默认值，收集字段警告 | `test/config.test.ts` | 通过 |
| TC-CFG-05 | 配置含未知字段 | 忽略未知字段，不报错 | `test/config.test.ts` | 通过 |
| TC-CFG-06 | `threshold` 为 `0.5` / `0.99` 等越界值 | 分别夹紧到 `0.7` / `0.95`；`clampThreshold` 纯函数边界正确 | `test/config.test.ts` | 通过 |
| TC-CFG-07 | 项目受信任、项目/全局/内置提示词均存在 | 使用项目 `handoff.md` 内容 | `test/config.test.ts` | 通过 |
| TC-CFG-08 | 项目不受信任、项目/全局提示词存在 | 忽略项目提示词，使用全局提示词 | `test/config.test.ts` | 通过 |
| TC-CFG-09 | 项目提示词不存在或为空白，全局存在 | 回退到全局提示词 | `test/config.test.ts` | 通过 |
| TC-CFG-10 | 项目/全局提示词均不存在、读取失败或仅空白 | 回退到系统预制提示词，正文原样保留 | `test/config.test.ts` | 通过 |
| TC-CFG-11 | 提示词文件带首尾空白/格式化 | 只有 `trim()` 判空，返回内容不改写原正文 | `test/config.test.ts` | 通过 |
| TC-CFG-12 | 目录不存在时 `writeHandoffConfig`；写入失败场景 | 自动创建目录并原子写入完整 JSON；失败抛错；写入成功后可重新读取 | `test/config.test.ts` | 通过 |

### 3.3 `summary-tool.ts`（TC-TOOL）

| 用例 ID | 场景与步骤 | 预期结果 | 测试方式 | 测试结果 |
|---|---|---|---|---|
| TC-TOOL-01 | 检查工具名与参数 schema | 名称为 `handoff_summary`，参数要求 `summary: string` | `test/summary-tool.test.ts` | 通过 |
| TC-TOOL-02 | 检查工具元数据 | 有正常 `description`；`promptGuidelines` 说明不要主动调用、仅在 `tool_choice` 指定时调用；`constrainedSampling` 为 `json_schema` + `prefer`；无 `promptSnippet` | `test/summary-tool.test.ts` | 通过 |
| TC-TOOL-03 | 调用 `execute` 传入 `{summary:"doc"}` | `onSummary` 被调用一次且收到 `"doc"`；返回 `terminate: true` 与最小内容 | `test/summary-tool.test.ts` | 通过 |
| TC-TOOL-04 | 工具注册默认激活 | `createHandoffSummaryTool` 未设置 `defaultActive: false`，工具可常驻激活 | `test/summary-tool.test.ts` | 通过 |
| TC-TOOL-05 | `onSummary` 回调在多次调用/空字符串时的行为 | 每次执行正常回调，参数不被裁剪/修改；结果符合 schema 校验（由 Pi 层保证） | `test/summary-tool.test.ts` | 通过 |

### 3.4 `providers.ts`（TC-PRV）

| 用例 ID | 场景与步骤 | 预期结果 | 测试方式 | 测试结果 |
|---|---|---|---|---|
| TC-PRV-01 | `openai-completions` payload | `tool_choice = {type:"function", function:{name:"handoff_summary"}}` | `test/providers.test.ts` | 通过 |
| TC-PRV-02 | `openai-responses` / `azure-openai-responses` | `tool_choice = {type:"function", name:"handoff_summary"}` | `test/providers.test.ts` | 通过 |
| TC-PRV-03 | `anthropic-messages` | `tool_choice = {type:"tool", name:"handoff_summary"}` | `test/providers.test.ts` | 通过 |
| TC-PRV-04 | `google-generative-ai` / `google-vertex` | `config.toolConfig.functionCallingConfig = {mode:"ANY", allowedFunctionNames:["handoff_summary"]}` | `test/providers.test.ts` | 通过 |
| TC-PRV-05 | `google-interactions` | `generation_config.tool_choice = {allowed_tools:{mode:"any", tools:["handoff_summary"]}}` | `test/providers.test.ts` | 通过 |
| TC-PRV-06 | `mistral-conversations` | `toolChoice = {type:"function", function:{name:"handoff_summary"}}` | `test/providers.test.ts` | 通过 |
| TC-PRV-07 | `bedrock-converse-stream` | 保留 `toolConfig.tools`，`toolConfig.toolChoice = {tool:{name:"handoff_summary"}}` | `test/providers.test.ts` | 通过 |
| TC-PRV-08 | `pi-messages` | `options.toolChoice = {type:"function", function:{name:"handoff_summary"}}` | `test/providers.test.ts` | 通过 |
| TC-PRV-09 | `openai-codex-responses` | `payload.tools` 仅保留 `handoff_summary`，`tool_choice = "required"` | `test/providers.test.ts` | 通过 |
| TC-PRV-10 | `pi-virtual` 与未知自定义 API | 返回 `undefined`，不修改 payload | `test/providers.test.ts` | 通过 |
| TC-PRV-11 | payload 缺少目标字段/结构异常时 | 不崩溃并按约定返回未修改或 `undefined` | `test/providers.test.ts` | 通过 |
| TC-PRV-12 | 调用前后 payload 不变性 | 只修改目标字段，其他现有字段保持完整 | `test/providers.test.ts` | 通过 |

### 3.5 `session-transfer.ts`（TC-XFR）

| 用例 ID | 场景与步骤 | 预期结果 | 测试方式 | 测试结果 |
|---|---|---|---|---|
| TC-XFR-01 | `captureTransferState` 捕获模型/思考级别/工具 | 返回当前 provider/id、thinkingLevel、过滤后的工具列表 | `test/session-transfer.test.ts` | 通过 |
| TC-XFR-02 | 工具列表包含 MCP 工具（`mcp__*`）、MCP 资源工具、`handoff_summary` 与普通工具 | 仅保留普通工具，排除 MCP 相关与 `handoff_summary` | `test/session-transfer.test.ts` | 通过 |
| TC-XFR-03 | 新会话 `session_start` (`reason: "new"`) 存在 `pi-handoff-transfer` entry | 调用 `setModel`、`setThinkingLevel`、`setActiveTools([...tools, "handoff_summary"])` | `test/session-transfer.test.ts` | 通过 |
| TC-XFR-04 | `session_start` 非 `new` 原因或无转移 entry | 不覆盖当前模型/工具设置 | `test/session-transfer.test.ts` | 通过 |
| TC-XFR-05 | 转移 entry 中的模型已不可用或 `setModel` 返回 false | 不崩溃，保留默认状态（按设计约定处理） | `test/session-transfer.test.ts` | 通过 |
| TC-XFR-06 | N = 0 时 `completeTransferToNewSession` | `setup` 追加转移 entry、不追加用户消息；`withSession` 发送 `summary_result` | `test/session-transfer.test.ts` | 通过 |
| TC-XFR-07 | N = 2 时 `completeTransferToNewSession` | `setup` 按顺序追加转移 entry、`summary_result` + 第 1 条缓存消息；`withSession` 发送第 2 条缓存消息 | `test/session-transfer.test.ts` | 通过 |
| TC-XFR-08 | 缓存消息含图片内容 | 图片内容在会话消息中保留，顺序正确 | `test/session-transfer.test.ts` | 通过 |
| TC-XFR-09 | `newSession` 返回 `{cancelled:true}` | 返回取消结果，由 controller 按失败处理 | `test/session-transfer.test.ts` | 通过 |
| TC-XFR-10 | `rollbackFailedSummary` 正常回退 | 等待空闲；调用 `navigateTree(preSummaryLeafId, {summarize:false})`；追加 `pi-handoff-rollback` entry | `test/session-transfer.test.ts` | 通过 |
| TC-XFR-11 | 回退时缓存多条文本及已有草稿 | 文本按 `\n\n` 顺序拼接到已有草稿之前；空草稿/已有草稿均保留 | `test/session-transfer.test.ts` | 通过 |
| TC-XFR-12 | 回退时缓存包含 `ImageContent` | 图片写入临时文件并在恢复文本对应位置插入路径；不修改源数据 | `test/session-transfer.test.ts` | 通过 |

### 3.6 `settings-ui.ts`（TC-UI）

| 用例 ID | 场景与步骤 | 预期结果 | 测试方式 | 测试结果 |
|---|---|---|---|---|
| TC-UI-01 | 非 TUI 模式执行 `/handoff-settings` | 直接返回，不调用 `ctx.ui.custom`，无提示输出 | `test/settings-ui.test.ts` | 通过 |
| TC-UI-02 | 阈值格式化纯函数 | `0.9` → `90%`、`0.7` → `70%`、`0.95` → `95%` | `test/settings-ui.test.ts` | 通过 |
| TC-UI-03 | 选中项切换与按键动作纯函数 | Up/Down 在 auto/threshold 间切换；选中 auto 时 Left/Right 切换 auto；选中 threshold 时 Left/Right 每次 `±0.01`；越界夹紧到 `0.7`/`0.95`；边界无变化；Tab/Ctrl-Up/Ctrl-Down 不处理 | `test/settings-ui.test.ts` | 通过 |
| TC-UI-04 | 选中 `auto` 时按 `<Left>/<Right>` | 切换 `auto` 并调用 `saveConfig` | `test/settings-ui.test.ts` | 通过 |
| TC-UI-05 | 按 `<Up>/<Down>` | 在 `auto`/`threshold` 间移动箭头，不修改数值、不调用 `saveConfig`，触发重渲染 | `test/settings-ui.test.ts` | 通过 |
| TC-UI-06 | 选中 `threshold` 后按 `<Left>/<Right>` | 阈值变化 1% 并调用 `saveConfig`；`Tab` 与 `<Ctrl-Up>/<Ctrl-Down>` 不处理 | `test/settings-ui.test.ts` | 通过 |
| TC-UI-07 | 选中 `threshold` 后已达边界继续按 Left/Right | 不变化、不调用 `saveConfig` | `test/settings-ui.test.ts` | 通过 |
| TC-UI-08 | 按 `<Esc>` | 调用完成回调关闭界面 | `test/settings-ui.test.ts` | 通过 |
| TC-UI-09 | `saveConfig` 成功 | 更新界面本地值，清除错误信息 | `test/settings-ui.test.ts` | 通过 |
| TC-UI-10 | `saveConfig` 抛错 | 保留旧值，显示错误信息，不更新内存显示 | `test/settings-ui.test.ts` | 通过 |
| TC-UI-11 | 渲染与状态变化 | 使用 Pi theme、`truncateToWidth`；状态变化后 `invalidate` + `requestRender` | `test/settings-ui.test.ts` | 通过 |

### 3.7 `handoff-controller.ts`（TC-CTL）

| 用例 ID | 场景与步骤 | 预期结果 | 测试方式 | 测试结果 |
|---|---|---|---|---|
| TC-CTL-01 | `onSessionStart` 加载配置与提示词，`ctx.hasUI` 为真且有警告 | 保存配置/提示词；调用 `ctx.ui.notify` 展示警告 | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-02 | `onSessionStart` 非 UI 或有警告但无 UI | 不调用 `ctx.ui.notify` | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-03 | `onSessionStart` 确保 `handoff_summary` 激活；`reason: "new"` 时恢复转移状态 | 工具在激活列表；调用 restore 流程 | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-04 | 阈值判定：`percent` 达到/未达、`undefined`、`tokens/percent` 为 `null` | 仅达到且可用时触发；其他不触发 | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-05 | `onToolCall` 空闲、`auto:true`、达到阈值 | 进入 `summaryPending`，通过 steering 发送 `summary_prompt`；随后同 turn 其他 `tool_call` 不重复触发 | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-06 | `onToolCall` `auto:false`、未达阈值或非空闲 | 不启动 handoff | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-07 | `onInput` 收到 `source:"extension"` | 不缓存、不触发，按原流程放行 | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-08 | `onInput` 空闲、`auto:true`、达到阈值 | 缓存触发消息，进入 `summaryPending`，调度内部 `start-idle-summary`，返回 `handled` | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-09 | `onInput` 总结期间连续多条消息（含图片） | 按顺序完整缓存并全部返回 `handled` | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-10 | `onMessageEnd` 收到 `summary_prompt` 用户消息 | 持久化前记录当前 leafId 为 `preSummaryLeafId`，状态切换到 `summarizing` | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-11 | `onBeforeProviderRequest` 处于 `summarizing` | 调用 `forceSummaryToolChoice(ctx.model.api, payload)` 并返回替换 payload（若有） | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-12 | 非总结状态 `onBeforeProviderRequest` | 不修改 payload | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-13 | `onSummaryCaptured("doc")` | 记录 `summaryToolResult = "doc"` | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-14 | `onAgentSettled` 成功（有 summary 且未中止） | 进入 `finalizing`，设置 `pendingInternalAction = "finalize-success"`，调用 `pi.sendUserMessage("/handoff", {expandPromptTemplates:true})` | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-15 | `onAgentSettled` 失败（无 summary / 报错 / 中止） | 设置 `pendingInternalAction = "finalize-failure"`，调度内部命令 | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-16 | `onHandoffCommand` 消费 `start-idle-summary` | 发送 `summary_prompt` 启动总结，不触发手动逻辑 | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-17 | `onHandoffCommand` 消费 `finalize-success` / `finalize-failure` | 分别调用新会话转移 / 失败回退流程，清理内部动作 | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-18 | 用户手动 `/handoff`：空闲/流式/非空闲/带参数 | 空闲发送总结；流式 steering；非空闲忽略；带参数不支持/不启动 | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-19 | `newSession` 返回取消 | 按失败处理：回退分支、恢复缓存到输入框 | `test/handoff-controller.test.ts` | 通过 |
| TC-CTL-20 | `onSessionShutdown` 清理 | 进行中状态、缓存、`pendingInternalAction` 全部清空 | `test/handoff-controller.test.ts` | 通过 |

### 3.8 `index.ts` 与集成（TC-IDX）

| 用例 ID | 场景与步骤 | 预期结果 | 测试方式 | 测试结果 |
|---|---|---|---|---|
| TC-IDX-01 | 调用 extension factory | 注册 `handoff_summary` 工具、`/handoff`、`/handoff-settings` 及全部事件处理器 | `test/index.test.ts` | 通过 |
| TC-IDX-02 | `handoff_summary` 捕获回调 | controller 收到捕获的 `summary` | `test/index.test.ts` | 通过 |
| TC-IDX-03 | `/handoff-settings` 保存回调 | 先调用 `writeHandoffConfig`，成功后才调用 `controller.updateConfig` | `test/index.test.ts` | 通过 |
| TC-IDX-04 | `/handoff-settings` 写文件失败 | 抛出/显示错误，`controller.updateConfig` 不被调用 | `test/index.test.ts` | 通过 |

## 4. 验收标准

### 4.1 自动化检查标准

- 状态：`已通过`
- `npm run typecheck` 通过；
- `npm run lint` 通过；
- `npm run format:check` 通过；
- `npm run test`（Vitest）全部通过；
- 无未处理的编译错误、测试失败或格式问题。
- 测试结果：通过。`npm run check` 依次通过 typecheck、lint、format:check 与 test；Vitest 18 个测试文件、99 项测试全部通过（单元 83 项、端到端 16 项）；记录见 `.verify/records/T10/check.log`、`.verify/records/T10/vitest-verbose.log`。
- 验收结果：通过。无编译错误、测试失败或格式问题。

### 4.2 功能验收清单

| 编号 | 验收项 | 验收方法 | 预期结果 | 验收结果 |
|---|---|---|---|---|
| AC-01 | 独立 Pi extension，无 Pi 本体修改 | 检查仓库变更与 `package.json` | 仅插件仓库/文档变更，无 Pi 源码修改 | 通过（仅插件仓库/文档变更，未修改 Pi 本体） |
| AC-02 | Pi package 与依赖声明 | 检查 `package.json` | 有 `pi.extensions`，宿主包仅位于 `peerDependencies`，运行时不引入第三方依赖 | 通过（TC-ENG-01；宿主包仅在 peerDependencies，无运行时第三方依赖） |
| AC-03 | 配置路径、默认值与范围夹紧 | 用例 TC-CFG-01 ~ TC-CFG-06 | 路径使用 Pi 目录约定；默认 `{auto:true,threshold:0.9}`；范围 `0.7`–`0.95` | 通过（TC-CFG-01 ~ TC-CFG-06） |
| AC-04 | 提示词优先级、信任回退与正文保持 | 用例 TC-CFG-07 ~ TC-CFG-11 | 项目（信任时）> 全局 > 内置；空/失败回退；有效正文原样返回 | 通过（TC-CFG-07 ~ TC-CFG-11） |
| AC-05 | 配置写入顺序 | 用例 TC-CFG-12、TC-IDX-03、TC-UI-09/10 | 先写文件成功再更新内存；写入失败保持旧值并显示错误 | 通过（TC-CFG-12、TC-IDX-03/04、TC-UI-09/10） |
| AC-06 | `handoff_summary` 常驻激活与元数据 | 用例 TC-TOOL-01 ~ TC-TOOL-04、TC-CTL-03 | 工具常驻激活；schema 正确；`description` 正常；`promptGuidelines` 声明调用规则；无 `promptSnippet`；strict 约束；`terminate: true` | 通过（TC-TOOL-01 ~ TC-TOOL-04、TC-CTL-03；T07/T08/T10 请求声明含常驻 handoff_summary） |
| AC-07 | 内置聊天 API 强制调用映射 | 用例 TC-PRV-01 ~ TC-PRV-12 | 所有内置聊天 API 映射正确；Codex 回退正确；`pi-virtual`/未知 API 不改 payload | 通过（TC-PRV-01 ~ TC-PRV-12；T04 真实请求 payload 验证） |
| AC-08 | 阈值判定规则 | 用例 TC-CTL-04 | 使用当前上下文使用率 `>= threshold`；未知/空用量不触发；只在工具调用/用户输入时机判定 | 通过（TC-CTL-04；T07/T10 真实上下文使用率触发） |
| AC-09 | 工具调用触发 | 用例 TC-CTL-05/06/10/11 | 触发后工具正常执行，工具结果与最后一条 `summary_prompt` 进入模型请求；强制调用 `handoff_summary` | 通过（TC-CTL-05/06/10/11；T07/T08 e2e 验证工具结果与最后一条 summary_prompt 进入请求并强制工具调用） |
| AC-10 | 用户输入触发与缓存 | 用例 TC-CTL-08/09 | 触发消息及总结期间输入按顺序完整缓存（文本+图片），不到新会话不丢；同一初始请求发送 | 通过（TC-CTL-08/09；T10 用户输入触发成功 e2e 验证同一初始请求顺序） |
| AC-11 | 手动 `/handoff` 行为 | 用例 TC-CTL-18 | 空闲启动总结；流式通过 steering 排队；非空闲忽略；不接受参数；再次触发忽略 | 通过（TC-CTL-18；T10 空闲/流式手动 /handoff e2e） |
| AC-12 | `summary_result` 提取与成功条件 | 用例 TC-TOOL-03、TC-CTL-13/14 | `summary_result` 取工具参数 `summary` 原值；正常完成且调用工具才成功；不额外裁剪 | 通过（TC-TOOL-03、TC-CTL-13/14/15；e2e 原样传入 summary，无工具调用/中止/截断按失败） |
| AC-13 | 失败/中止回退 | 用例 TC-XFR-10 ~ TC-XFR-12、TC-CTL-15/17/19 | 未创建新会话；通过会话树回退到总结前；追加自定义标记持久化；分支保留但不进当前上下文；缓存消息回退输入框 | 通过（TC-XFR-10~12、TC-CTL-15/17/19；T05/T07 e2e 会话树回退、标记持久化与 RPC 编辑器恢复） |
| AC-14 | 新会话消息注入与状态继承 | 用例 TC-XFR-01 ~ TC-XFR-09、TC-CTL-03 | 继承模型、思考级别、非 MCP 非 `handoff_summary` 工具；N=0/N>0 消息顺序正确；初始请求一次性发送；MCP 自动恢复不记录 | 通过（TC-XFR-01~09、TC-CTL-03；T05 e2e 模型/思考级别/工具与图片消息继承） |
| AC-15 | `/handoff-settings` 界面与交互 | 用例 TC-UI-01 ~ TC-UI-11 | 仅 TUI 显示；参考原生 `/settings` 风格；Up/Down 切换选中项、Left/Right 切换 auto 或调整阈值、Esc 关闭行为正确；百分比显示与边界夹紧正确 | 通过（TC-UI-01~11；T06/T08/T10 tmux 真实 TUI 交互与窄终端） |
| AC-16 | 非 TUI 模式静默与配置警告 | 用例 TC-CTL-02、TC-UI-01 | 非 TUI 不输出额外提示；配置警告仅在 `ctx.hasUI` 时提示 | 通过（TC-CTL-02、TC-UI-01；T06 非 TUI e2e 静默） |
| AC-17 | 状态机与内部命令 | 用例 TC-CTL-05 ~ TC-CTL-20、TC-IDX-01 ~ TC-IDX-04 | 状态流转正确、防重入、内部命令消费、`/handoff` 与自动流程互不混淆、shutdown 清理 | 通过（TC-CTL-05~20、TC-IDX-01~04；T07/T10 RPC/JSON e2e） |
| AC-18 | 文档与安装说明 | 检查 `README.md`、`feature.md`、`design.md` | 说明关闭 Pi 自动 compact 的前提、配置/提示词路径、命令与 reload 行为；文档与实现一致 | 通过（test/docs.test.ts） |
| AC-19 | 自动化检查全部通过 | 执行 `npm run check` | typecheck/lint/format:check/test 全部通过 | 通过（npm run check：18 个测试文件、99 项测试全部通过） |

### 4.3 手工验收场景（TUI/集成）

| 编号 | 场景 | 步骤 | 预期结果 | 验收结果 |
|---|---|---|---|---|
| AC-MAN-01 | `/handoff-settings` 界面外观 | 在 TUI 执行 `/handoff-settings`，调整窗口宽度，按 Up/Down/Left/Right/Esc | 外观接近 Pi 原生 `/settings`；按键与显示符合需求；窄终端正常截断；Esc 正常关闭；聊天区未被修改 | 通过（真实 TUI tmux 自动化：标题/标签值列/说明/提示、Up/Down/Left/Right/Esc、46 列窄终端正常显示与关闭） |
| AC-MAN-02 | 配置写入 | 在设置界面修改设置，然后检查 `~/.pi/agent/pi-handoff/handoff.json` | 文件内容与界面一致；写入后无需 `/reload` 生效 | 通过（T06/T08/T10：界面修改后 handoff.json 内容与界面一致，无需 /reload 立即生效） |
| AC-MAN-03 | 手动 `/handoff` | 空闲时执行 `/handoff`；流式输出时执行 `/handoff` | 旧会话按预期产生 `summary_prompt`/工具调用/工具结果；新会话第一条用户消息为 `summary_result` 并触发响应 | 通过（T10 RPC 真实环境：空闲/流式 /handoff；旧会话含 summary_prompt/工具调用/工具结果，新会话首条为 summary_result 并触发响应） |
| AC-MAN-04 | 实际自动 handoff | 关闭 Pi 自动 compact 后，在工具循环或用户输入场景触发阈值 | 自动触发总结、创建新会话并继续工作；旧会话/新会话消息顺序符合设计 | 通过（T07/T08 工具循环触发自动 handoff；T10 用户输入触发自动 handoff 成功；T07 失败回退路径） |

### 4.4 总体验收结果

- 总体状态：`已完成`
- 总体测试结果：`通过（18 个测试文件、99 项测试；含 83 项单元测试与 16 项真实环境端到端测试；npm run check 全部通过）`
- 总体验收结果：`通过（AC-01 ~ AC-19、AC-MAN-01 ~ AC-MAN-04 全部通过）`
- 遗留问题：`无`
- 验收人/日期：`Pi Coding Agent / 2026-12-19`
