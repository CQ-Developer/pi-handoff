# Tasks

## handoff 支持 `file` 参数

状态：需求讨论完成，任务列表、测试场景与验收标准已按原子化拆分并登记，尚未开始编码。

### 标记说明

- 任务状态：`⬜ 待开始` / `🔄 进行中` / `✅ 已完成` / `⛔ 阻塞`
- 测试结果：`⬜ 待运行` / `✅ 通过` / `❌ 失败`
- 验收结果：`⬜ 待验收` / `✅ 通过` / `❌ 不通过`
- `待回填` 在对应工作完成后替换为实际记录（提交哈希、测试数、日志路径、结论等）。

### 原始需求

> handoff 加入 file 参数，将结果同时写入指定文件：
>
> - file 参数可以时绝对路径或相对路径，相对于 `<cwd>`
> - 文件不存则创建
> - 文件存在则覆盖

### 讨论结论

| 编号 | 议题 | 结论 |
| --- | --- | --- |
| Q1 | `file` 参数位置 | 选择 B：作为 `/handoff` 命令参数（`/handoff <file>`），仅手动触发时可指定；自动触发不走命令参数。 |
| Q2 | 无参数与自动触发 | 选择 A：`/handoff` 不带参数及自动触发（工具调用/用户输入阈值触发）保持原行为，不写文件。 |
| Q3 | 写入时机 | 选择 A：判定 `summary_result` 成功后、创建新会话前写入；若后续新会话创建被取消或失败，已写入的文件保留；摘要失败、中止或截断时不写文件。 |
| Q4 | 写入失败语义 | 选择 A：视为 handoff 失败，不创建新会话，按现有失败流程回滚旧会话摘要分支并恢复缓存输入。 |
| Q5 | 目录处理 | 选择 B：父目录不存在时递归创建（`mkdir -p`）。 |
| Q6 | 参数解析与路径解析 | 选择 A 并支持 `~` 展开：去掉参数首尾空白后，整段参数作为单个路径（允许路径含空格）；不解析引号；空字符串或纯空白等同无参数；支持 `~` / `~/...` 展开到当前用户主目录；绝对路径直接使用，相对路径相对会话 `<cwd>` 解析。 |
| Q7 | 文件内容格式 | 选择 A：原样写入 `summary` 字符串（不裁剪、不追加末尾换行、不加标题/时间戳），与新会话收到的 `summary_result` 完全一致。 |
| Q8 | 覆盖与特殊目标 | 选择 A：按普通文件写入，已存在文件直接覆盖并跟随符号链接写入目标；目标是目录、特殊文件或写入失败时按 Q4 处理。 |
| Q9 | TUI 可观测性 | 选择 A：写入失败时在 TUI 显示错误通知（包含目标路径和原因）；成功不额外提示；非 TUI 模式无额外输出。 |

### 保持不变

- `/handoff-settings` 与 `handoff.json` 配置项不变。
- 新会话创建、消息顺序、工具选择、会话名继承、失败回滚等现有行为不变。
- `/handoff` 重复触发规则不变：handoff 进行中再次执行被忽略。

### 任务列表

按 `T01` → `T14` 顺序执行；每个任务完成后运行对应测试，并回填状态、提交、测试结果与验收结果。任务未全部完成前，测试与验收结果不得提前标记为通过。

| ID | 原子任务与工作项 | 交付物 | 状态 | 提交 | 测试结果 | 验收结果 |
| --- | --- | --- | --- | --- | --- | --- |
| T01 | 参数解析：实现 `parseHandoffFileArg(args)`——trim 首尾空白；空字符串/纯空白返回无文件；整段参数作为单个路径（保留内部空格）；不解析引号（引号按字面字符保留）。 | `src/summary-file.ts`、`test/summary-file.test.ts` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T02 | 路径解析：实现 `resolveHandoffFilePath(file, cwd, homeDir?)`——绝对路径原样使用；相对路径基于调用时 `<cwd>` 解析；`~` / `~/...` 展开到当前用户主目录。 | `src/summary-file.ts`、`test/summary-file.test.ts` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T03 | 写入基础：实现 `writeHandoffSummaryFile(filePath, summary)`——`mkdirSync(..., { recursive: true })` 创建缺失父目录；文件不存在则创建、存在则覆盖；以 UTF-8 原样写入 `summary`（不裁剪、不追加末尾换行、不加标题/时间戳）。 | `src/summary-file.ts`、`test/summary-file.test.ts` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T04 | 目标校验与错误：写入前校验目标，跟随符号链接写入目标文件，目标是目录或非普通文件时报错；统一错误信息包含解析后的目标路径与失败原因，并向上抛出供控制器处理。 | `src/summary-file.ts`、`test/summary-file.test.ts` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T05 | 控制器参数接入与周期状态：移除“任何非空参数直接忽略”的旧行为；手动 `/handoff <file>` 按调用时 `ctx.cwd` 解析并记录路径；空闲与 streaming 均可用；`/handoff` 无参数与自动触发不记录路径；handoff 进行中重复命令被忽略且不覆盖当前路径；周期结束/重置时清空路径；内部空参数 `/handoff` 不丢失已记录路径。 | `src/handoff-controller.ts`、`test/handoff-controller.test.ts` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T06 | 成功路径写入时机：在 `finalizeSuccess` 确认 summary 成功后、调用 `newSession` 前写入文件；写入成功后继续现有 transfer 与新会话创建；后续 `newSession` 取消或抛错时已写入文件保留；新会话仍收到原始 `summary_result` 并保持既有状态继承。 | `src/handoff-controller.ts`、`test/handoff-controller.test.ts` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T07 | 摘要失败不写文件：摘要未调用工具、被中止或 `stopReason: "length"` 时保持现有失败回滚流程，且不创建/不修改目标文件。 | `src/handoff-controller.ts`、`test/handoff-controller.test.ts` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T08 | 写入失败回滚：写入抛错时不调用 `newSession`，按现有流程回滚旧会话摘要分支、追加 `pi-handoff-rollback`、恢复缓存输入到编辑器，并清理控制器状态。 | `src/handoff-controller.ts`、`test/handoff-controller.test.ts` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T09 | 通知策略：仅当 `ctx.hasUI` 为真且写入失败时调用 `ctx.ui.notify` 显示错误通知，内容包含解析后的目标路径与失败原因；handoff 成功不发送额外通知；非 TUI 模式不调用通知、无额外输出。 | `src/handoff-controller.ts`、`test/handoff-controller.test.ts` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T10 | 既有测试更新与回归：更新原 `TC-CTL-18` 参数语义断言及受影响的既有测试（非空参数现在表示目标路径），确认既有单元/e2e 行为用例无回归。 | `test/handoff-controller.test.ts` 及受影响的既有测试 | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T11 | 真实 Pi RPC e2e：新增 `test/e2e/t11-file-output.e2e.test.ts`，覆盖 `TC-FILE-E2E-01` ~ `TC-FILE-E2E-11`（相对/绝对/含空格/`~` 路径、嵌套目录、覆盖、无参数与自动触发不写、streaming、写入失败回滚、摘要失败不写）。 | `test/e2e/t11-file-output.e2e.test.ts` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T12 | 真实 Pi TUI e2e：在 `test/e2e/t11-file-output.e2e.test.ts` 补充 tmux 用例，覆盖 `TC-FILE-E2E-12` 写入失败时 TUI 错误通知（含路径与原因），并检查目标目录不变、不创建新会话。 | `test/e2e/t11-file-output.e2e.test.ts` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T13 | 文档同步：更新 `.doc/feature.md`（命令语法与行为要求）、`.doc/design.md`（模块职责、接口、写入流程与通知）、`README.md`（`/handoff <file>` 用法、路径解析、失败行为）。 | `.doc/feature.md`、`.doc/design.md`、`README.md` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |
| T14 | 全量验证与结果回填：运行 `npm run check`（typecheck、lint、format:check、unit + e2e），确认全部通过；回填本文件所有任务/测试/验收结果与“验证与验收结果回填”汇总；确认无遗留问题。 | 测试日志、`.doc/tasks.md` | ⬜ 待开始 | 待回填 | ⬜ 待运行 | ⬜ 待验收 |

### 测试场景

#### 参数解析（`TC-FILE-ARG`）

| ID | 层级 | 原子场景 | 预期结果 | 结果回填 |
| --- | --- | --- | --- | --- |
| TC-FILE-ARG-01 | 单元 | `args` 为空字符串 `""` | 视为无文件参数，返回 `undefined` | ⬜ 待运行 |
| TC-FILE-ARG-02 | 单元 | `args` 仅包含空白字符（空格、tab、换行） | 视为无文件参数，返回 `undefined` | ⬜ 待运行 |
| TC-FILE-ARG-03 | 单元 | `args` 首尾带空白（如 `"  notes/a.md  "`） | 去除首尾空白，得到 `"notes/a.md"` | ⬜ 待运行 |
| TC-FILE-ARG-04 | 单元 | `args` 内部含空格（如 `"notes dir/my hand.md"`） | 整段作为单个路径保留，不按空格拆分 | ⬜ 待运行 |
| TC-FILE-ARG-05 | 单元 | `args` 含单引号或双引号（如 `"\"notes/a.md\""`） | 引号按字面字符保留，不解析/不去除 | ⬜ 待运行 |

#### 路径解析（`TC-FILE-PATH`）

| ID | 层级 | 原子场景 | 预期结果 | 结果回填 |
| --- | --- | --- | --- | --- |
| TC-FILE-PATH-01 | 单元 | 绝对路径（如 `/tmp/.../out.md`） | 原样作为目标路径，不拼接 `<cwd>` | ⬜ 待运行 |
| TC-FILE-PATH-02 | 单元 | 相对路径（如 `notes/sub/out.md`） | 解析为 `<cwd>/notes/sub/out.md` | ⬜ 待运行 |
| TC-FILE-PATH-03 | 单元 | `~/handoffs/out.md` | 展开并解析为 `<homeDir>/handoffs/out.md` | ⬜ 待运行 |
| TC-FILE-PATH-04 | 单元 | 单独的 `~` | 解析为 `<homeDir>` 目录路径 | ⬜ 待运行 |

#### 文件写入（`TC-FILE-WRITE`）

| ID | 层级 | 原子场景 | 预期结果 | 结果回填 |
| --- | --- | --- | --- | --- |
| TC-FILE-WRITE-01 | 单元 | 目标父目录多级不存在 | 递归创建全部缺失父目录后写入文件 | ⬜ 待运行 |
| TC-FILE-WRITE-02 | 单元 | 目标文件不存在 | 创建文件并写入内容 | ⬜ 待运行 |
| TC-FILE-WRITE-03 | 单元 | `summary` 含首尾空白、多行、空行、Unicode 字符 | 文件内容与 `summary` 字节级一致，不做裁剪或规范化 | ⬜ 待运行 |
| TC-FILE-WRITE-04 | 单元 | `summary` 末尾无换行 / 末尾已有换行 | 不额外追加换行；已有换行原样保留 | ⬜ 待运行 |
| TC-FILE-WRITE-05 | 单元 | 目标文件已存在且新内容更短 | 旧内容完全被覆盖，新内容原样写入，无残留旧内容 | ⬜ 待运行 |
| TC-FILE-WRITE-06 | 单元 | 目标是符号链接（指向普通文件） | 跟随符号链接写入目标文件，符号链接本身保留且内容正确 | ⬜ 待运行 |
| TC-FILE-WRITE-07 | 单元 | 目标是目录 | 写入失败并抛出错误；目录及其内容保持不变 | ⬜ 待运行 |
| TC-FILE-WRITE-08 | 单元 | 目标是非普通文件（如 FIFO；平台支持时） | 写入失败并抛出错误，不阻塞、不破坏目标 | ⬜ 待运行 |
| TC-FILE-WRITE-09 | 单元 | 父路径组件被普通文件占用（如 `blocker/out.md` 且 `blocker` 是文件） | 写入失败并抛出错误 | ⬜ 待运行 |
| TC-FILE-WRITE-10 | 单元 | 目录/非普通文件/父路径错误场景 | 错误信息包含解析后的目标路径与底层失败原因 | ⬜ 待运行 |

#### 控制器流程（`TC-FILE-CTL`）

| ID | 层级 | 原子场景 | 预期结果 | 结果回填 |
| --- | --- | --- | --- | --- |
| TC-FILE-CTL-01 | 单元 | 空闲时执行 `/handoff notes/a.md` | 进入 `summaryPending` 并发送 summary prompt；路径按调用时 `<cwd>` 解析并记录 | ⬜ 待运行 |
| TC-FILE-CTL-02 | 单元 | streaming 时执行 `/handoff notes/a.md` | 以 `deliverAs: "steer"` 发送 summary prompt；成功后写入该目标文件 | ⬜ 待运行 |
| TC-FILE-CTL-03 | 单元 | 无参数 `/handoff` 成功完成 | 不设置输出路径、不写任何文件；原手动 handoff 流程不变 | ⬜ 待运行 |
| TC-FILE-CTL-04 | 单元 | 工具调用触发（自动）成功完成 | 不写任何文件；原自动 handoff 流程不变 | ⬜ 待运行 |
| TC-FILE-CTL-05 | 单元 | 用户输入触发（自动）成功完成 | 不写任何文件；缓存输入与新会话消息顺序保持原行为 | ⬜ 待运行 |
| TC-FILE-CTL-06 | 单元 | handoff 进行中（`summarizing` / `finalizing`）再次执行 `/handoff other.md` | 重复命令被忽略；当前周期的待写路径不被覆盖 | ⬜ 待运行 |
| TC-FILE-CTL-07 | 单元 | 手动 `/handoff <file>` 成功完成 | 文件在 `newSession` 调用前写入且内容为原始 `summary`；新会话仍收到原始 `summary_result` 与既有 transfer 状态 | ⬜ 待运行 |
| TC-FILE-CTL-08 | 单元 | `/handoff <file>` 后总结期间用户输入被缓存 | 内部空参数 `/handoff` 完成收尾时保留待写路径；文件写入；新会话收到 `summary_result` + 缓存消息 | ⬜ 待运行 |
| TC-FILE-CTL-09 | 单元 | 写入成功后 `newSession` 取消 | 已写入文件保留；回滚旧会话并恢复缓存输入；状态回到 `idle` | ⬜ 待运行 |
| TC-FILE-CTL-10 | 单元 | 写入成功后 `newSession` 抛错 | 已写入文件保留；回滚旧会话；状态回到 `idle` 且配置保持不变 | ⬜ 待运行 |
| TC-FILE-CTL-11 | 单元 | 摘要失败（模型未调用 `handoff_summary`） | 不创建/不修改目标文件；不调用 `newSession`；按现有流程回滚；状态回到 `idle` | ⬜ 待运行 |
| TC-FILE-CTL-12 | 单元 | 摘要请求被中止（aborted） | 不写文件；不调用 `newSession`；按现有流程回滚；状态回到 `idle` | ⬜ 待运行 |
| TC-FILE-CTL-13 | 单元 | 摘要响应 `stopReason: "length"` 且已有部分 summary | 不写文件；不调用 `newSession`；按现有流程回滚；状态回到 `idle` | ⬜ 待运行 |
| TC-FILE-CTL-14 | 单元 | 写入失败（目标为目录） | 不调用 `newSession`；调用 `navigateTree(preSummaryLeafId)`、追加回滚标记、恢复缓存输入；状态回到 `idle` | ⬜ 待运行 |
| TC-FILE-CTL-15 | 单元 | 写入失败且 `ctx.hasUI` 为真 | `ctx.ui.notify` 被调用一次，级别为 `error`，消息包含解析后的目标路径与失败原因 | ⬜ 待运行 |
| TC-FILE-CTL-16 | 单元 | 写入失败且 `ctx.hasUI` 为假 | 不调用 `notify`；仍执行回滚与状态清理 | ⬜ 待运行 |
| TC-FILE-CTL-17 | 单元 | handoff 成功且 `ctx.hasUI` 为真 | 不调用 `notify`，不显示额外成功通知 | ⬜ 待运行 |
| TC-FILE-CTL-18 | 单元 | 前一轮带文件 handoff 成功/失败后，再次执行无参数 `/handoff` | 上一轮路径已清空；本轮不写任何文件；后续自动触发同样不写文件 | ⬜ 待运行 |

#### 真实 Pi 环境 e2e（`TC-FILE-E2E`）

| ID | 层级 | 原子场景 | 预期结果 | 结果回填 |
| --- | --- | --- | --- | --- |
| TC-FILE-E2E-01 | 真实 Pi RPC | `/handoff notes/nested/handoff.md` | 嵌套父目录与文件被创建；内容与 `summary_result` 完全一致；新会话正常创建并收到原始 summary | ⬜ 待运行 |
| TC-FILE-E2E-02 | 真实 Pi RPC | 目标文件已存在，执行 `/handoff notes/handoff.md` | 旧文件被完整覆盖为新的 `summary` 内容 | ⬜ 待运行 |
| TC-FILE-E2E-03 | 真实 Pi RPC | `/handoff <cwd 外绝对路径>` | 文件写入指定绝对路径，内容原样 | ⬜ 待运行 |
| TC-FILE-E2E-04 | 真实 Pi RPC | `/handoff notes dir/my hand.md` | 含空格路径被完整作为单个路径，文件写入指定位置 | ⬜ 待运行 |
| TC-FILE-E2E-05 | 真实 Pi RPC | 自定义 `HOME` 后执行 `/handoff ~/handoffs/out.md` | 文件写入 `<HOME>/handoffs/out.md`，缺失目录自动创建 | ⬜ 待运行 |
| TC-FILE-E2E-06 | 真实 Pi RPC | 无参数 `/handoff` | 不创建/不修改 `<cwd>` 下任何输出文件；原手动 handoff 成功完成 | ⬜ 待运行 |
| TC-FILE-E2E-07 | 真实 Pi RPC | 阈值自动触发（工具调用或用户输入） | 不创建/不修改 `<cwd>` 下任何输出文件；原自动 handoff 成功完成 | ⬜ 待运行 |
| TC-FILE-E2E-08 | 真实 Pi RPC | streaming 时执行 `/handoff out.md` | 当前流式回合结束后完成 summary；`out.md` 写入原始 summary；新会话正常继续 | ⬜ 待运行 |
| TC-FILE-E2E-09 | 真实 Pi RPC | `/handoff <已存在目录>` 导致写入失败 | summary 完成后写入失败；不创建新会话；活跃分支回滚并存在 `pi-handoff-rollback`；目标目录保持原样 | ⬜ 待运行 |
| TC-FILE-E2E-10 | 真实 Pi RPC | `/handoff absent.md` 且摘要失败（无有效 `handoff_summary`） | `absent.md` 不创建；不创建新会话；旧会话按现有失败流程回滚 | ⬜ 待运行 |
| TC-FILE-E2E-11 | 真实 Pi RPC | 目标 `existing.md` 已有内容，执行 `/handoff existing.md` 且摘要失败 | `existing.md` 内容保持不变；不创建新会话；旧会话按现有失败流程回滚 | ⬜ 待运行 |
| TC-FILE-E2E-12 | 真实 Pi TUI（tmux） | `/handoff <已存在目录>` 导致写入失败 | TUI 显示错误通知，文本包含目标路径与失败原因；目标目录不变；不创建新会话 | ⬜ 待运行 |

#### 回归与既有测试（`TC-FILE-REG`）

| ID | 层级 | 原子场景 | 预期结果 | 结果回填 |
| --- | --- | --- | --- | --- |
| TC-FILE-REG-01 | 单元 | 更新原 `TC-CTL-18` 参数语义用例 | 非空参数不再被忽略，按目标路径触发 handoff；空参数行为保持原样 | ⬜ 待运行 |
| TC-FILE-REG-02 | 单元 | 运行全部既有单元测试（config、providers、summary-tool、settings-ui、session-transfer、handoff-controller、index、engineering） | 既有功能断言全部通过（仅参数语义相关断言按新需求更新） | ⬜ 待运行 |
| TC-FILE-REG-03 | 真实 Pi e2e | 运行全部既有真实环境 e2e（`t01` ~ `t10`、`f01` ~ `f03`） | 既有自动/手动 handoff、渲染、设置 UI、会话转移与回滚行为全部通过 | ⬜ 待运行 |

### 验收标准

| ID | 原子验收标准 | 对应验证 | 状态 | 验收结果回填 |
| --- | --- | --- | --- | --- |
| AC-FILE-01 | `/handoff` 参数解析符合约定：去除首尾空白；空/纯空白等同无参数；整段参数作为单个路径（保留内部空格与引号字面量）。 | TC-FILE-ARG-01 ~ 05、TC-FILE-REG-01 | ⬜ 待验收 | 待回填 |
| AC-FILE-02 | 路径解析支持绝对路径、相对调用时 `<cwd>` 的路径、`~` / `~/...` 展开到当前用户主目录。 | TC-FILE-PATH-01 ~ 04、TC-FILE-CTL-01 ~ 02、TC-FILE-E2E-01、03、04、05 | ⬜ 待验收 | 待回填 |
| AC-FILE-03 | 无参数 `/handoff` 与自动触发（工具调用/用户输入）不设置、不写入任何文件，原有流程保持正常。 | TC-FILE-CTL-03 ~ 05、TC-FILE-E2E-06 ~ 07 | ⬜ 待验收 | 待回填 |
| AC-FILE-04 | 目标不存在时创建且父目录递归创建；目标已存在时完整覆盖；写入内容为原始 `summary` 字符串（不裁剪、不追加/不删除末尾换行）。 | TC-FILE-WRITE-01 ~ 05、TC-FILE-E2E-01 ~ 05 | ⬜ 待验收 | 待回填 |
| AC-FILE-05 | 符号链接按目标文件写入并保留链接；目录或非普通文件目标被拒绝；写入/目录/路径错误信息包含解析后的目标路径与原因。 | TC-FILE-WRITE-06 ~ 10、TC-FILE-CTL-15 | ⬜ 待验收 | 待回填 |
| AC-FILE-06 | 控制器仅在手动 `/handoff <file>` 时记录路径并正确解析；空闲与 streaming 均有效；handoff 进行中重复命令被忽略且不覆盖路径；周期结束/内部收尾不错误清除或复用路径。 | TC-FILE-CTL-01 ~ 06、08、18、TC-FILE-REG-01 | ⬜ 待验收 | 待回填 |
| AC-FILE-07 | 文件写入发生在 summary 成功判定后、`newSession` 调用前；成功后新会话保持原有 `summary_result` 与状态转移；写入后 `newSession` 取消或抛错时文件保留。 | TC-FILE-CTL-07、09、10、TC-FILE-E2E-01、08 | ⬜ 待验收 | 待回填 |
| AC-FILE-08 | 摘要未调用工具、被中止或因 `stopReason: "length"` 截断时不写文件（不创建、不覆盖），并按现有失败流程回滚旧会话。 | TC-FILE-CTL-11 ~ 13、TC-FILE-E2E-10 ~ 11 | ⬜ 待验收 | 待回填 |
| AC-FILE-09 | 写入失败时不创建新会话，旧会话摘要分支回滚、追加回滚标记、缓存输入恢复、控制器状态清理。 | TC-FILE-CTL-14、TC-FILE-E2E-09 | ⬜ 待验收 | 待回填 |
| AC-FILE-10 | 写入失败且 TUI 可用时显示包含目标路径与原因的错误通知；成功无额外通知；非 TUI 模式不输出额外通知。 | TC-FILE-CTL-15 ~ 17、TC-FILE-E2E-12 | ⬜ 待验收 | 待回填 |
| AC-FILE-11 | 既有功能无回归；新增单元/真实 Pi e2e 测试全部通过；`npm run check`（typecheck、lint、format:check、unit + e2e）通过。 | TC-FILE-REG-01 ~ 03、T14 全量验证 | ⬜ 待验收 | 待回填 |
| AC-FILE-12 | 文档同步完成（`feature.md`、`design.md`、`README.md`）；`/handoff-settings` 与 `handoff.json` 配置不变；无新增第三方运行时依赖。 | T13 文档检查、T14 全量验证 | ⬜ 待验收 | 待回填 |

### 验证与验收结果回填

| 项目 | 状态 | 结果回填 |
| --- | --- | --- |
| 总体状态 | ⬜ 待验证 | 待回填 |
| 最新提交 | 待回填 | 待回填 |
| 全量检查（`npm run check`） | ⬜ 待运行 | 待回填：测试文件数、用例数（单元 + e2e）、日志路径 |
| 单元测试（`test/summary-file.test.ts`、`test/handoff-controller.test.ts` 及既有单元） | ⬜ 待运行 | 待回填：通过数/总数、日志路径 |
| 真实 Pi e2e（`test/e2e/t11-file-output.e2e.test.ts` 及既有 e2e） | ⬜ 待运行 | 待回填：通过数/总数、日志路径 |
| 验收汇总（`AC-FILE-01` ~ `AC-FILE-12`） | ⬜ 待验收 | 待回填：逐项结果见验收标准表 |
| 遗留问题/备注 | 待回填 | 待回填 |
