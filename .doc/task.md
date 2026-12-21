# 问题修复任务说明

- 问题排查与决策：[bugfix.md](./bugfix.md)
- 需求：[feature.md](./feature.md)
- 设计：[design.md](./design.md)
- Pi 源码参考：`~/project/github/pi`

## 状态标记说明

各任务状态、测试结果、验收结果和测试用例结果前均预留图标标记位。执行时按实际状态替换图标即可；未填写时统一使用 `⬜`。

| 图标 | 含义 |
|---|---|
| `⬜` | 未开始 / 待填写 / 未运行 / 待验证 |
| `🔄` | 进行中 / 执行中 |
| `✅` | 已完成 / 已通过 / 已验收 |
| `⚠️` | 部分通过 / 有问题 / 待确认 |
| `❌` | 失败 / 阻塞 |
| `➖` | 不适用 |

## 0. 状态与结果

本文件追踪全部任务的执行状态、测试结果和验收结果，实施和验证完成后回填实际结果。

### 0.1 总体状态

| 项目 | 内容 |
|---|---|
| 总体状态 | `✅ 已完成（T01-T06 全部完成）` |
| 总体测试结果 | `✅ 通过：npm run check 最新通过（20 个测试文件、117 项测试：95 项单元 + 22 项真实环境 e2e）；真实模型手动测试 TC-MAN-01 ~ TC-MAN-07 全部通过（manual/）` |
| 总体验收结果 | `✅ 通过：AC-01 ~ AC-08、AC-MAN-01 ~ AC-MAN-04 全部通过` |
| 备注 | `本任务说明包含 T01-T06；修复决策见 .doc/bugfix.md；手动测试环境见 pi-handoff-test/manual；新增误调用修复见 f05f498` |

## 1. 目标与范围

实现 `.doc/bugfix.md` 中记录的修复和决策：

1. 修复新 handoff 会话在存在缓存用户消息（`N > 0`）时，初始 system 消息未位于 `summary_result` 和缓存用户消息之前的问题，同时保持 `N = 0` 行为不变。
2. 父会话存在手动设置的 `session_info` 名称时，将该名称继承到新的 handoff 会话。
3. 为 `handoff_summary` 增加自定义 TUI renderer，使其展示方式匹配内置 `write` 工具，而不是通用转义参数 fallback。
4. 同步项目文档，并通过单元测试和真实环境端到端测试验证全部已有和新增行为。

约束：

- 不修改 Pi 本身，所有实现都在扩展内完成。
- 不引入第三方运行时依赖；Pi host 包继续放在 `peerDependencies`。
- 使用可擦除 TypeScript 语法和带 `.ts` 后缀的相对导入。
- 源码和其余英文文档保持英文-only；`.doc/task.md` 与 `.doc/bugfix.md` 使用中文。
- 保持现有 handoff 行为：阈值触发、summary 工具强制调用、provider mappings、失败回滚、缓存文本/图片恢复、设置 UI 和状态继承。
- 真实环境测试启动真实 `pi` CLI 并连接本地 mock OpenAI-completions server，不调用真实模型；TUI 测试使用 tmux。
- 不改变 `.doc/bugfix.md` §2 中多条 `[system]` 增量行为；这是 Pi 正常的 prompt/工具更新，无需修复。
- `.doc/bugfix.md` §3 中的重复 `model_change` 观察不属于本次任务范围，除非后续单独决定。

## 2. 任务列表

### T01 修复新会话初始 system 消息顺序

- 状态：`✅ 已完成`
- 依赖：无
- 参考：`.doc/bugfix.md` §1
- 工作项：
  - 停止在 `ctx.newSession({ setup })` 的 `setup` 回调中通过 `sessionManager.appendMessage()` 直接追加 `summary_result` 和缓存用户消息。`setup` 不得在新的会话第一次 agent 运行之前持久化用户消息。
  - `setup` 只负责非消息的 transfer 状态（`pi-handoff-transfer`，加上 T02 的可选 `session_info`，以及所选实现需要的内部待处理消息中转数据）。
  - 确保第一次 agent 运行按以下精确顺序持久化消息：
    - `N = 0`：`system` -> `summary_result`（user）。
    - `N > 0`：`system` -> `summary_result`（user）-> 按提交顺序的全部缓存用户消息。
  - 确保 `summary_result` 和全部缓存用户消息都包含在 `system` 之后的第一次模型请求中，中间没有 assistant 回复，也不产生单独的首次运行。
  - 保留缓存消息的文本和图片内容、原始顺序和消息数量；不得重复或丢失消息。
  - 保持排除扩展来源输入的缓存规则，并保留摘要失败或 `newSession` 取消时的现有回滚/编辑器恢复行为。
  - 已确认的暂存机制（公开扩展 API）：
    - `setup` 只写入非消息条目（`pi-handoff-transfer`，以及 T02 的 `session_info`），不写用户消息。
    - `withSession` 中先对每条缓存消息调用 `replacedCtx.sendMessage({ customType: "pi-handoff-cached-user", content, display: true }, { deliverAs: "nextTurn" })` 入队（不触发运行），再调用一次 `replacedCtx.sendUserMessage(summary_result)` 启动唯一一次首次运行。
    - 模型请求顺序为 `system -> summary_result(user) -> 各缓存消息(user 角色)`，全部位于同一次首次请求；JSONL 中缓存消息保存为 `custom_message`（`customType: pi-handoff-cached-user`），`summary_result` 仍为真实 `user` 消息。
  - 按新的暂存行为替换或修订旧的 `buildNewSessionMessagePlan()` 契约及其单元测试，保留纯函数用于构造暂存计划。
  - 不改变 controller 的事件/状态流程；保留 `parentSession`、transfer 状态、回滚与 `newSession` 取消处理。
- 交付物：更新后的 `src/session-transfer.ts`、更新/新增单元测试，以及断言原始 JSONL 顺序与首次模型请求的真实环境 e2e 回归测试。
- 测试用例：见 `TC-ORD-01` ~ `TC-ORD-08`。
- 测试结果：`✅ 通过：单元测试 8 个文件 89 项通过（含 TC-ORD-01/02/04、TC-XFR-09）；e2e test/e2e/f01-system-order.e2e.test.ts、t05-session-transfer、t07-handoff-controller、t10-full-verification 共 4 个文件 10 项通过（含 N=1/多消息+图片/N=0 原始 JSONL 顺序与首次请求检查）；日志见 .verify/records/T01/unit.log、e2e.log`
- 验收结果：`✅ 通过：新会话 setup 不再写用户消息；system 位于第一条；N>0 时 summary_result 与全部缓存消息按顺序进入同一次首次模型请求，N=0 保持 system -> summary_result；缓存文本/图片与顺序完整；未重复、未误缓存扩展输入；失败回滚/编辑器恢复回归通过`

### T02 将父会话名称继承到新的 handoff 会话

- 状态：`✅ 已完成`
- 依赖：T01（同属新会话 transfer 流程）
- 参考：`.doc/bugfix.md` §4
- 工作项：
  - 在 `ctx.newSession()` 之前通过 `pi.getSessionName()`（或 `ctx.sessionManager.getSessionName()`）捕获父会话名称，优先使用 `pi.getSessionName()`。
  - 为 `NewSessionTransferInput` 增加可选的父会话/会话名称字段（例如 `parentSessionName?: string`）。
  - 在 `completeTransferToNewSession()` 的 `setup(sessionManager)` 中，父会话名称存在且非空时调用 `sessionManager.appendSessionInfo(name)`。
  - 父会话没有名称或名称 trim 后为空时，不追加 `session_info` 条目；子会话保留默认的 `firstMessage` 显示。
  - 不要只在 `pi-handoff-transfer` 自定义条目的 data 中保存继承名称；持久化的 `session_info` 条目才是唯一数据来源。
  - 验证多代 handoff 会持续继承名称，并验证后续手动重命名子会话会覆盖继承名称（最新的 `session_info` 条目生效）。
  - 更新单元测试 fake 对 `pi.getSessionName()` 和 `SessionManager.appendSessionInfo()` 的支持，并增加父会话已命名场景的 e2e 覆盖。
- 交付物：更新后的 `src/handoff-controller.ts`、`src/session-transfer.ts`、单元测试和 e2e 覆盖。
- 测试用例：见 `TC-NAME-01` ~ `TC-NAME-06`。
- 测试结果：`✅ 通过：单元测试 8 个文件 93 项通过（含 TC-NAME-01/02/03/06）；e2e test/e2e/f02-session-name.e2e.test.ts 与 t05-session-transfer 共 2 个文件 4 项通过（覆盖已命名继承、多代 handoff、子会话重命名覆盖、未命名回退与清理）；日志见 .verify/records/T02/unit.log、e2e.log`
- 验收结果：`✅ 通过：切换前通过 pi.getSessionName() 捕获名称；setup 在名称非空时 appendSessionInfo；未命名/空白不写 session_info；名称不再存入 transfer 条目；多代继承和最新手动重命名生效均验证通过`

### T03 为 `handoff_summary` 增加 `write` 风格渲染

- 状态：`✅ 已完成`
- 依赖：无
- 参考：`.doc/bugfix.md` §5
- 工作项：
  - 在 `src/summary-tool.ts` 的 `createHandoffSummaryTool()` 中增加 `renderCall` 和 `renderResult`；保持现有工具名称、schema、`description`、`promptGuidelines`、`constrainedSampling`、回调和 `terminate: true` 行为不变。
  - 保留默认带背景的 boxed shell（`renderShell` 不设置或为 `"default"`），与内置 `write` 工具一致。
  - `renderCall` 布局：
    - 加粗 `toolTitle` 标题行 `handoff_summary`（不伪造文件路径），后接空行和 summary 正文。
    - 规范化显示文本：去除 `\r`、tab 替换为空格、裁剪末尾空行，并使用导出的 `highlightCode(..., "markdown")` 按 Markdown/高亮行渲染正文，而不是显示 JSON 转义的 `\n` 文本。
    - 折叠状态（`!context.expanded`）显示前 10 行，与 `write` 的 `maxLines = 10` 一致。若还有剩余行，追加与 `write` 一致的 muted footer：
      ```text
      ... (N more lines, T total, <expand key hint>)
      ```
      使用 `context.keyHint("app.tools.expand", "to expand")`。
    - 展开状态（`context.expanded`）显示全部 summary 行，不显示 footer。
  - 安全处理流式/不完整参数（`args.summary` 可能缺失或不完整）：不抛错，随内容到达更新可读文本，并尽可能复用 `context.lastComponent`。非字符串的非法 `summary` 值不得导致 renderer 崩溃。
  - `renderResult`：
    - 成功时返回空组件（例如空的 `Container`），使通用文本 `Handoff summary recorded.` 不显示。
    - 出错时使用 `theme.fg("error", ...)` 显示结果 content 中的错误文本，匹配 `write` 的错误结果渲染。
  - 使用 `@earendil-works/pi-tui` 的 `Text`/`Container` 和 `@earendil-works/pi-coding-agent` 导出的 `highlightCode`；不要直接从包导入 `keyHint`，使用 render context helper。
  - 如果有助于单元测试，可将格式化逻辑拆分为可测试的辅助函数。
- 交付物：更新后的 `src/summary-tool.ts`、更新后的 `test/summary-tool.test.ts`，以及在可行时增加真实 TUI/e2e 渲染检查。
- 测试用例：见 `TC-RENDER-01` ~ `TC-RENDER-09`。
- 测试结果：`✅ 通过：单元测试 8 个文件 89 项通过（含新增 renderer 用例 TC-RENDER-01 ~ TC-RENDER-09）；e2e test/e2e/t03-summary-tool.e2e.test.ts 2 项通过（含真实 TUI 折叠/展开渲染捕获）；日志见 .verify/records/T03/unit.log、e2e.log`
- 验收结果：`✅ 通过：保留默认 boxed shell；折叠显示前 10 行和 write 风格 footer；展开显示全部 171 行；Markdown 高亮、文本规范化、异常参数安全、成功结果隐藏、错误结果红色显示均符合要求`

### T04 文档同步

- 状态：`✅ 已完成`
- 依赖：T01、T02、T03
- 工作项：
  - 更新 `.doc/design.md`：
    - 将旧的基于 `setup` 的用户消息注入描述替换为新的首次运行排序机制，覆盖 `N = 0` 和 `N > 0`；保持 `system -> summary_result -> 缓存用户消息` 顺序明确。
    - 更新 `NewSessionTransferInput` 和 `completeTransferToNewSession` 文档，记录新的暂存流程和可选父会话名称。
    - 记录 `session_info` 继承和 `write` 风格的 `handoff_summary` renderer。
    - 保持文档中引用的实现符号与实际代码一致。
  - 在 `.doc/feature.md` 中补充新会话行为或 TUI 渲染需要明确需求覆盖的部分（消息顺序保持不变；如合适，增加会话名称继承和可读 summary 工具展示）。
  - 更新 `README.md`，在适用时说明继承会话名称行为和可见展示变化。
  - 完成后按需更新 `.doc/bugfix.md` 状态措辞，使其不再声称修复尚未实施（保留排查历史）。
  - 保持源码和其余英文文档英文-only，`.doc/task.md` 与 `.doc/bugfix.md` 为中文。
- 交付物：同步后的 `.doc/design.md`、`.doc/feature.md`、`README.md`、`.doc/bugfix.md`。
- 测试用例：见 `TC-DOC-01` ~ `TC-DOC-03`。
- 测试结果：`✅ 通过：单元测试 8 个文件 93 项通过；文档格式/语言/一致性检查通过，日志见 .verify/records/T04/unit.log、docs.log`
- 验收结果：`✅ 通过：design/feature/README 已同步新的 nextTurn 暂存、system 顺序、父会话名称继承和 write 风格 renderer；bugfix 状态已更新为已实施；除 task.md/bugfix.md 外无中文字符，Prettier 检查通过`

### T05 全量验证与验收

- 状态：`✅ 已完成`
- 依赖：T01、T02、T03、T04
- 工作项：
  - 运行 `npm run check`，确保 `typecheck`、`lint`、`format:check` 以及全部 Vitest 单元/e2e 测试通过。
  - 执行真实环境验证：
    - 携带缓存消息的用户输入触发 handoff，以及新会话原始 JSONL 消息顺序；
    - 工具调用触发和手动 `/handoff` 的 `N = 0` 回归；
    - 父会话已命名时的名称继承和未命名回退；
    - `handoff_summary` 的 TUI 折叠/展开和成功/错误渲染；
    - 现有失败回滚、编辑器恢复、provider 请求和设置 UI 回归。
  - 回填本文档中的全部任务状态、测试结果、验收结果、测试用例结果和总体验收结果。
  - 汇总任何遗留问题或风险；任何必需验证缺失时不得标记完成。
- 交付物：回填完整的本文档记录和通过的检查结果。
- 测试用例：第 3 节全部测试用例。
- 测试结果：`✅ 通过：npm run check 全部通过（typecheck / lint / format:check 无错误；Vitest 19 个文件、114 项测试全部通过：8 个单元文件 93 项 + 11 个真实环境 e2e 文件 21 项）；真实环境覆盖 JSON/RPC/tmux TUI、系统消息顺序与图片缓存、父会话名称多代继承与重命名、Resume Session Threaded 显示、write 风格渲染折叠/展开、失败回滚与设置界面；日志见 .verify/records/T05/check.log、vitest-verbose.log`
- 验收结果：`✅ 通过：AC-01 ~ AC-08、AC-MAN-01 ~ AC-MAN-03 全部满足；无遗留问题`

### T06 真实模型手动测试与误调用修复

- 状态：`✅ 已完成`
- 依赖：T01 ~ T05
- 工作项：
  - 在 `pi-handoff-test/manual/` 搭建隔离真实环境：复制真实模型配置，`contextWindow: 10000`、`maxTokens: 2048`、`--thinking off`、`threshold: 0.7`、`compaction.enabled: false`；扩展通过 `src/index.ts` 加载，不加载其他扩展/MCP。
  - 已完成的手动场景：
    - 启动环境与真实模型连通性；
    - 手动 `/handoff`（N=0）与 `handoff_summary` 的 write 风格折叠/展开渲染；
    - 父会话命名、多代继承、子会话重命名覆盖与 Resume Session Threaded 显示；
    - 上下文达到 70% 后发送用户输入触发自动 handoff（N=1），确认 system 第一位、summary_result 为 user 消息、缓存输入为 `custom_message` 且首次请求顺序正确；
    - 子会话正常对话，不再自行调用 `handoff_summary`。
  - 手动测试期间发现并修复：
    - 子会话可能因交接文档包含总结/工具调用规则而误调用 `handoff_summary`，且旧实现会接受并 `terminate: true`；已修复为仅在 `summarizing` 状态接受，否则返回 `isError` 且不终止正常 run（提交 `f05f498`）；新增单元测试与 `test/e2e/f03-unsolicited-summary.e2e.test.ts`；
    - 手动环境 `maxTokens: 1024` + `thinking: low` 导致两次 `stopReason: "length"`，已调整为 `maxTokens: 2048`、`contextWindow: 10000`、`--thinking off`，并强化 `handoff.md` 禁止写入总结/工具调用规则。
  - 后续完成的手动场景：
    - 多个缓存输入（N=2）：`/handoff` 期间连续发送两条缓存消息，新会话 `2026-12-21T17-40-15-680Z_01a299b0-92c0-7241-8cab-86c07550c67d.jsonl` 顺序为 system -> summary_result(user) -> `pi-handoff-cached-user` x2 -> assistant，模型回复“缓存消息一已收到。缓存消息二已收到。”；图片缓存另由真实 Pi e2e f01 验证；
    - 中止回滚：同一会话中发送 `/handoff` 后缓存一条输入并立即 Esc 中止，总结 prompt/assistant(aborted) 留在废弃分支，活跃分支回滚到 `preSummaryLeafId` 并追加 `pi-handoff-rollback`，未创建新会话，缓存文本未写入 JSONL 而是恢复到编辑器（用户确认）。
- 交付物：手动测试日志与结论回填、手动环境与提示词配置、误调用修复代码与测试。
- 测试用例：见 `TC-MAN-01` ~ `TC-MAN-07`。
- 测试结果：`✅ 通过：真实模型手动 TC-MAN-01 ~ TC-MAN-07 全部通过；误调用修复后 npm run check 20 个文件、117 项测试全部通过（95 单元 + 22 e2e，日志 .verify/records/unsolicited-summary/check.log）；真实手动会话日志见 pi-handoff-test/manual/agent/sessions/`
- 验收结果：`✅ 通过：启动连通、handoff_summary 渲染、名称继承/Threaded、阈值触发 N=1、多缓存 N=2、误调用拒绝与中止回滚/编辑器恢复均符合预期`

## 3. 测试用例

> 以下所有用例默认使用 Vitest 编写/执行，标注为命令或人工的除外。每行记录测试结果。

### 3.1 新会话 system 消息顺序（TC-ORD）

| ID | 场景与步骤 | 预期结果 | 测试方式 | 结果 |
|---|---|---|---|---|
| TC-ORD-01 | 单元：`completeTransferToNewSession` 且 `N = 0` | `setup` 只追加非消息 transfer 条目（不写用户消息）；不调用 `sendMessage`；`withSession` 以 `summary_result` 触发首次运行；持久化顺序为 `system` 后接 `summary_result` | `test/session-transfer.test.ts` | `✅ 通过` |
| TC-ORD-02 | 单元：`completeTransferToNewSession` 且 `N = 2` 条缓存消息 | `setup` 不追加用户消息；`withSession` 先以 `deliverAs: "nextTurn"` 的 `pi-handoff-cached-user` `custom_message` 按顺序暂存缓存消息，再发送 `summary_result`；缓存内容被复制且不修改源数据 | `test/session-transfer.test.ts` | `✅ 通过` |
| TC-ORD-03 | 真实 e2e：用户输入触发 handoff，缓存 `N = 1` 条输入 | 新会话 JSONL transcript 顺序为 `system(message)` -> `summary_result(user message)` -> 缓存输入(`custom_message`) -> assistant；没有任何用户消息位于第一条 `system` 之前；第一次模型请求以 system 开头，随后按顺序包含 `summary_result` 和缓存输入 | 真实 `pi` JSON/RPC e2e | `✅ 通过` |
| TC-ORD-04 | 真实 e2e：用户输入触发 handoff，缓存多条消息且包含图片 | 所有缓存消息按提交顺序出现在 `summary_result` 之后，且位于同一个首次模型请求中；文本和图片内容保持完整，JSONL 中缓存消息以 `custom_message` 持久化 | 真实 `pi` RPC e2e | `✅ 通过` |
| TC-ORD-05 | 回归：工具调用触发或手动 `/handoff`，`N = 0` | 新会话 transcript 顺序仍为 `system` -> `summary_result`；首次模型请求同时包含两者；没有额外用户消息或缓存 custom_message 注入 | 单元 + 真实 e2e | `✅ 通过` |
| TC-ORD-06 | 原始 JSONL 完整性检查 | 新会话没有重复、缺失或占位用户消息；summary_result 作为 user 条目恰好出现一次；缓存消息以 `custom_message` 条目恰好各出现一次，并以 user 角色进入模型请求；transfer/name 自定义条目留在模型消息之外 | 真实 e2e JSONL 检查 | `✅ 通过` |
| TC-ORD-07 | 失败/中止回归 | 摘要失败或 `newSession` 被取消仍会回滚旧会话树、追加 `pi-handoff-rollback`，并将缓存消息恢复到编辑器 | 现有及更新的单元/e2e 测试 | `✅ 通过` |
| TC-ORD-08 | 扩展来源输入与单次首次运行 | 为暂存首次运行内部发送的消息不会再次进入用户缓存（忽略 `source: "extension"`）；新会话执行一次包含完整有序批次的初始模型请求，没有额外中间 assistant 回复 | 单元 + 真实 e2e | `✅ 通过` |

### 3.2 父会话名称继承（TC-NAME）

| ID | 场景与步骤 | 预期结果 | 测试方式 | 结果 |
|---|---|---|---|---|
| TC-NAME-01 | 单元：父会话有手动名称时执行新会话 transfer | `setup` 以父会话名称调用一次 `sessionManager.appendSessionInfo(name)`；transfer 自定义条目不需要携带该名称 | `test/session-transfer.test.ts` / `test/handoff-controller.test.ts` | `✅ 通过` |
| TC-NAME-02 | 单元：父会话没有名称 | 不调用 `appendSessionInfo`；子会话没有 `session_info` 条目，回退显示 `firstMessage` | 单元测试 | `✅ 通过` |
| TC-NAME-03 | 单元：controller 在 `newSession` 前捕获父会话名称 | `HandoffController` 在切换前读取 `pi.getSessionName()`（或对应的 session manager getter），并通过 `NewSessionTransferInput` 传递 | `test/handoff-controller.test.ts` | `✅ 通过` |
| TC-NAME-04 | 真实 e2e：父会话已命名时 handoff | 新会话 JSONL 包含父会话名称的 `session_info` 条目；header 的 `parentSession` 仍指向旧会话；子会话显示继承名称，而不是 summary 第一行 | 真实 `pi` RPC/JSON e2e | `✅ 通过` |
| TC-NAME-05 | 多次 handoff 与手动重命名覆盖 | 多次 handoff 持续继承名称；手动重命名子会话会添加更新的 `session_info`，在 Resume Session 中生效并被下一次 handoff 继承 | 单元 + e2e/TUI 检查 | `✅ 通过` |
| TC-NAME-06 | 名称清理与空白处理 | 含换行/首尾空白的名称经 `appendSessionInfo` 清理；空白/未定义名称不会产生空 `session_info` 条目 | 单元测试 | `✅ 通过` |

### 3.3 `handoff_summary` 的 `write` 风格渲染（TC-RENDER）

| ID | 场景与步骤 | 预期结果 | 测试方式 | 结果 |
|---|---|---|---|---|
| TC-RENDER-01 | 折叠渲染 171 行 Markdown summary | `renderCall` 显示加粗 `handoff_summary` 标题、空行、前 10 行，以及 footer `... (161 more lines, 171 total, <expand key hint>)`；不出现字面量 `\n` 转义文本 | `test/summary-tool.test.ts` | `✅ 通过` |
| TC-RENDER-02 | 展开渲染同一 summary | 显示全部 171 行且不出现截断 footer | 单元 renderer 测试 | `✅ 通过` |
| TC-RENDER-03 | 不超过 10 行的 summary | 折叠状态显示全部行且不出现 footer | 单元 renderer 测试 | `✅ 通过` |
| TC-RENDER-04 | 文本规范化 | 去除 `\r`、tab 转为空格、裁剪末尾空行，内部 Markdown 换行渲染为真实换行 | 单元 renderer 测试 | `✅ 通过` |
| TC-RENDER-05 | Markdown 内容/高亮 | summary 正文通过 Markdown 高亮（`highlightCode(..., "markdown")`）渲染，保持可读的标题/段落结构 | 单元 renderer 测试 | `✅ 通过` |
| TC-RENDER-06 | 不完整或非法参数 | 缺失/不完整的 `args.summary` 不抛错，并在内容到达时更新；非字符串 summary 显示安全的错误/空渲染 | 单元 renderer 测试 | `✅ 通过` |
| TC-RENDER-07 | 成功结果渲染 | `renderResult` 返回空组件；不显示通用文本 `Handoff summary recorded.` | 单元 renderer 测试 + TUI 检查 | `✅ 通过` |
| TC-RENDER-08 | 错误结果渲染 | 结果 content 中的错误文本以错误主题色显示；空 content 不会导致 renderer 崩溃 | 单元 renderer 测试 | `✅ 通过` |
| TC-RENDER-09 | 组件生命周期与外壳 | 保留默认 boxed shell（`renderShell` 不为 `"self"`），安全复用 `context.lastComponent`，自定义 renderer 不改变 schema/执行行为 | 单元 renderer 测试 + 真实 TUI 捕获 | `✅ 通过` |

### 3.4 真实模型手动测试（TC-MAN）

| ID | 场景与步骤 | 预期结果 | 测试方式 | 结果 |
|---|---|---|---|---|
| TC-MAN-01 | 启动隔离真实环境并发送普通消息 | 模型正常回复，无配置错误，compaction 关闭，扩展从本地源码加载 | 真实 Pi TUI（manual/start.sh） | `✅ 通过` |
| TC-MAN-02 | 手动 `/handoff`（N=0）并检查 `handoff_summary` 展示与 `/tree` | `handoff_summary` 折叠显示前 10 行 + footer，Ctrl+O 展开/折叠，无转义参数与成功结果文本；新会话 `[system]` 第一位，随后 summary_result | 真实 Pi TUI + 日志 | `✅ 通过` |
| TC-MAN-03 | 命名父会话、多代 `/handoff`、重命名子会话、`/resume` Threaded 检查 | 子会话继承名称；重命名后下一次继承新名称；Threaded 显示 `└─` 层级和对应名称 | 真实 Pi TUI + 日志 | `✅ 通过` |
| TC-MAN-04 | 上下文达到 70% 后发送触发输入（N=1） | 自动 handoff；新会话 transcript 为 system -> summary_result(user) -> 缓存输入(custom_message) -> assistant，首次请求顺序一致，模型正确响应缓存输入 | 真实 Pi TUI + 日志 | `✅ 通过` |
| TC-MAN-05 | 子会话普通对话与误调用防护 | 子会话不再自行调用 `handoff_summary`；若模型误调用则被拒绝且不终止正常 run；手动日志与 f03 e2e 均通过 | 真实 Pi TUI + f03 e2e | `✅ 通过` |
| TC-MAN-06 | 多个缓存输入（N>=2，含图片优先） | 总结期间连续发送多条输入（至少一条带图片），新会话按顺序保存全部 `custom_message`，首次请求全部作为 user 角色消息且内容/图片完整 | 真实 Pi TUI + 日志 | `✅ 通过（真实模型手动 N=2 文本顺序正确；图片缓存由 f01 真实 Pi e2e 验证）` |
| TC-MAN-07 | 真实模型下中止总结导致失败回滚 | 中止后不创建新会话，旧会话树回滚并追加 `pi-handoff-rollback`，缓存输入恢复到编辑器，后续可继续正常对话 | 真实 Pi TUI + 日志 | `✅ 通过（日志确认活跃分支回滚/标记/废弃分支与缓存文本未持久化，用户确认编辑器恢复）` |

### 3.5 文档与验证（TC-DOC）

| ID | 场景与步骤 | 预期结果 | 测试方式 | 结果 |
|---|---|---|---|---|
| TC-DOC-01 | 检查 `.doc/design.md` | 设计文档包含更新后的符号/机制，没有过时的 `setup` 用户注入描述 | 人工审查 | `✅ 通过` |
| TC-DOC-02 | 检查 `feature.md`、`design.md`、`README.md`、`bugfix.md` | 新排序、会话名称继承和 `write` 风格渲染在文档中保持一致；如更新了 bugfix 状态则准确反映实现情况 | 人工审查 | `✅ 通过` |
| TC-DOC-03 | 语言与格式检查 | 除中文的 `.doc/task.md` 和 `.doc/bugfix.md` 外，其余 `.md`/`.ts`/配置文件不含中文字符，并通过 Prettier 检查 | 人工/rg 检查 + `npm run format:check` | `✅ 通过` |

## 4. 验收标准

### 4.1 自动化检查标准

- 状态：`✅ 已通过`
- `npm run typecheck` 通过；
- `npm run lint` 通过；
- `npm run format:check` 通过；
- `npm run test` 全部单元测试和真实环境 e2e 测试通过；
- 没有未处理的编译错误、测试失败或格式问题。
- 测试结果：`✅ 通过：npm run check（19 个测试文件、114 项测试全部通过；日志 .verify/records/T05/check.log、vitest-verbose.log）`
- 验收结果：`✅ 通过：typecheck / lint / format:check / test 全链路无错误`

### 4.2 功能验收清单

| ID | 验收项 | 验证方式 | 预期结果 | 验收结果 |
|---|---|---|---|---|
| AC-01 | `N > 0` 时新会话 system 消息位于第一条 | 用例 TC-ORD-02 ~ TC-ORD-04、TC-ORD-06 | 原始新会话 JSONL 和首次 provider 请求顺序为 `system -> summary_result -> 缓存用户消息`（缓存消息持久化为 `custom_message`，模型请求中为 user 角色） | `✅ 通过（TC-ORD-02 ~ TC-ORD-04、TC-ORD-06；f01 e2e 验证原始 JSONL 与首次请求）` |
| AC-02 | `N = 0` 新会话回归 | 用例 TC-ORD-01、TC-ORD-05 | 顺序保持 `system -> summary_result`，无额外用户消息或缓存 custom_message | `✅ 通过（TC-ORD-01、TC-ORD-05；f01/manual idle e2e）` |
| AC-03 | 缓存内容与同一次首次请求 | 用例 TC-ORD-02 ~ TC-ORD-04、TC-ORD-08 | 文本/图片顺序保留，全部消息位于同一次首次请求，无重复/丢失/误缓存扩展消息 | `✅ 通过（TC-ORD-02 ~ TC-ORD-04、TC-ORD-08；N=2 文本+图片首次请求一次通过）` |
| AC-04 | 失败回滚/编辑器恢复回归 | 用例 TC-ORD-07 | 现有回滚、marker 持久化和编辑器恢复保持不变 | `✅ 通过（TC-ORD-07；t07 失败回滚 e2e）` |
| AC-05 | 父会话名称继承 | 用例 TC-NAME-01 ~ TC-NAME-06 | 已命名父会话创建子 `session_info`；未命名不创建；名称清理与手动重命名覆盖正确 | `✅ 通过（TC-NAME-01 ~ TC-NAME-06；f02 e2e 多代与重命名覆盖）` |
| AC-06 | `handoff_summary` 渲染匹配 `write` | 用例 TC-RENDER-01 ~ TC-RENDER-09 | 折叠显示 10 行预览 + footer、展开显示全部、Markdown 规范化高亮、无转义 `\n`、成功结果隐藏、错误结果显示、不完整参数安全 | `✅ 通过（TC-RENDER-01 ~ TC-RENDER-09；真实 TUI 折叠/展开通过）` |
| AC-07 | 现有行为无回归 | 全部单元和 e2e 测试套件 | provider mappings、阈值、触发、回滚、设置 UI、配置/prompt 加载和状态继承仍通过 | `✅ 通过（npm run check：19 文件 114 项均通过）` |
| AC-08 | 文档同步 | 用例 TC-DOC-01 ~ TC-DOC-03 | 文档与实现一致，无过时占位符，语言与格式检查通过 | `✅ 通过（TC-DOC-01 ~ TC-DOC-03；docs.log 与 format:check）` |

### 4.3 人工验收场景

| ID | 场景 | 步骤 | 预期结果 | 验收结果 |
|---|---|---|---|---|
| AC-MAN-01 | 真实 TUI `handoff_summary` 渲染 | 在真实 Pi TUI 中触发 handoff，观察 summary 工具行在展开前后的显示 | 行样式类似 `write` 工具：标题、空行、可读 Markdown 预览、行数 footer，展开显示完整文档；不出现转义参数字符串和 `Handoff summary recorded.` | `✅ 通过（真实 TUI tmux 折叠/展开捕获）` |
| AC-MAN-02 | 真实 TUI 会话谱系与名称 | 在 Resume Session（Threaded）中检查已命名父会话 handoff 出的子会话；然后重命名子会话并再次触发 handoff | 子会话嵌套在父会话下；子会话显示继承名称；重命名后下一次 handoff 继承新名称；未命名父会话回退到 summary 第一行 | `✅ 通过（f02 真实 tmux TUI：Resume Session Threaded 显示 Parent Named/Child Renamed 与 └─ 层级；多代/重命名/未命名回退 e2e 通过）` |
| AC-MAN-03 | 携带缓存用户输入的真实 handoff | 触发带文本/图片缓存输入的用户输入 handoff；检查 Session Tree 和会话 JSONL | 初始 system 消息位于第一条；summary 和缓存输入按顺序紧随其后；首次模型请求按顺序包含全部内容 | `✅ 通过（f01 真实 RPC/JSONL 验证 N=2 文本+图片缓存输入顺序与首次请求；真实模型手动 N=1 通过 TC-MAN-04）` |
| AC-MAN-04 | 真实模型隔离环境手动验收 | 按 `pi-handoff-test/manual/` 流程启动真实模型，完成手动 `/handoff`、渲染、名称继承、阈值触发与缓存输入、误调用防护、多缓存输入和中止回滚 | 启动/连通、渲染、名称继承、自动触发、缓存输入顺序、多缓存、子会话正常对话、误调用拒绝与失败回滚均符合预期 | `✅ 通过（TC-MAN-01 ~ TC-MAN-07 全部通过）` |

### 4.4 总体验收结果

- 总体状态：`✅ 已完成`
- 总体测试结果：`✅ 通过（npm run check 最新：20 个文件、117 项测试全部通过；95 单元 + 22 e2e，日志 .verify/records/unsolicited-summary/check.log；真实模型手动 TC-MAN-01 ~ TC-MAN-07 全部通过）`
- 总体验收结果：`✅ 通过（AC-01 ~ AC-08、AC-MAN-01 ~ AC-MAN-04 全部通过）`
- 遗留问题：`无（缓存消息以 custom_message 持久化是已确认的 nextTurn 方案；图片手动附件由真实 Pi e2e 覆盖）`
- 验收人/日期：`Pi Coding Agent / 2026-12-22`
