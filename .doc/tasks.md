# Tasks

## handoff 支持 `file` 参数

状态：✅ 已完成；T01 ~ T14 全部完成，AC-FILE-01 ~ AC-FILE-12 全部通过，全量验证结果见下文“验证与验收结果回填”。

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
| Q8 | 覆盖与特殊目标 | 选择 B（原子替换）：已存在普通文件时，解析真实目标路径（跟随符号链接链），在真实目标同目录写入临时文件后用 `rename` 原子替换真实目标，符号链接本身保留；写入或替换失败时旧文件保持不变并清理临时文件；目标不存在时创建；悬空符号链接按跟随链接处理，解析并创建最终目标文件、保留链接；目标是目录、特殊文件或写入失败时按 Q4 处理。 |
| Q9 | TUI 可观测性 | 选择 A：写入失败时在 TUI 显示错误通知（包含目标路径和原因）；成功不额外提示；非 TUI 模式无额外输出。 |

### 保持不变

- `/handoff-settings` 与 `handoff.json` 配置项不变。
- 新会话创建、消息顺序、工具选择、会话名继承、失败回滚等现有行为不变。
- `/handoff` 重复触发规则不变：handoff 进行中再次执行被忽略。

### 核心设计讨论

| 编号 | 议题 | 结论 |
| --- | --- | --- |
| D1 | 模块边界与接口 | 选择 A：新增独立模块 `src/summary-file.ts`，导出 `parseHandoffFileArg(args)`、`resolveHandoffFilePath(file, cwd, homeDir?)`、`writeHandoffSummaryFile(filePath, summary)`；模块只处理参数与文件写入，不依赖 Pi 事件或控制器。`handoff-controller.ts` 负责保存已解析待写路径、在 `finalizeSuccess` 中调用写入、处理通知/回滚/状态清理；`index.ts` 现有命令转发保持不变。 |
| D2 | 原子写入与符号链接解析 | 选择 A（权限处理）：从已解析绝对路径起用 `lstat` 逐级跟随符号链接（相对链接按所在目录解析，上限 40 跳，超限报循环错误）；最终目标已存在时必须为普通文件，目录/特殊文件拒绝，不存在（含悬空链接终点）按新建处理；递归创建最终目标父目录；在最终目标同目录以独占方式创建随机名临时文件（`.handoff-<pid>-<random>.tmp`），原样 UTF-8 写入后 `rename` 替换最终目标，`finally` 清理残留临时文件；不做 `fsync`。覆盖已有文件时把旧文件权限位（`mode & 0o7777`）应用到临时文件，新建文件使用默认 `0o666 & ~umask`，属主为当前用户，不额外处理 ACL/xattr。 |
| D3 | 控制器状态与接入点 | 选择 A：控制器新增私有 `pendingSummaryFilePath`，`beginCycle()` 与 `resetCycleState()` 均清空；`onHandoffCommand` 先消费内部 `pendingInternalAction`（保证内部空参数 `/handoff` 不丢路径），非空闲状态直接返回且不覆盖路径，空闲时解析参数、`beginCycle()` 后记录解析后的绝对路径；自动触发只 `beginCycle()` 不设路径；`finalizeSuccess` 在确认 `summaryResult !== undefined` 后立即写入，写入失败与 `newSession` 失败分别捕获，写入失败不调用 `newSession` 并复用失败回滚与状态清理流程，通知时机与错误格式见后续条目。 |
| D4 | 写入失败通知时机 | 选择 A：写入失败时先完成回滚（`navigateTree`、追加回滚标记、恢复编辑器内容），回滚完成后再在 `ctx.hasUI` 为真时调用一次 `ctx.ui.notify(message, "error")`；控制器状态在 `finally` 中清理，不依赖 UI 调用结果。原因：Pi TUI 的 `navigateTree()` 会清空聊天区并重新渲染，回滚前通知会被清除。 |
| D5 | 错误信息格式 | 选择 A：`summary-file.ts` 抛出普通 `Error`，消息统一为 `Failed to write handoff summary to "<resolvedPath>": <reason>`；路径经过符号链接且最终目标不同时为 `Failed to write handoff summary to "<resolvedPath>" (target: "<finalTargetPath>"): <reason>`。`resolvedPath` 为 `resolveHandoffFilePath()` 的结果；校验失败使用明确英文原因（`target is a directory`、`target is not a regular file`、`symbolic link cycle detected` 等），系统调用失败保留 Node 错误信息（含错误码与底层原因）；控制器直接把 `error.message` 传给 `ctx.ui.notify(..., "error")`。 |
| D6 | 测试策略 | 选择 A：单元测试优先使用真实临时目录与真实文件系统构造场景（`mkdtempSync`、`symlinkSync`、FIFO、权限等），不 mock `node:fs`；覆盖旧文件保护的失败用例通过把最终目标目录设为不可写（`chmod 0o500`）制造临时文件创建失败，root 用户或平台不支持时跳过；“临时文件写完后 `rename` 失败”这一特定时点不做 mock 注入。控制器测试沿用 fake Pi/ctx 并使用真实临时目录；e2e 复用现有 RPC/TUI 测试设施，`~` 用例设置 `HOME`，TUI 通知用 tmux 检查。 |

### 任务列表

按 T01 → T14 顺序执行；每个任务完成后运行对应测试，并回填该任务的状态、提交、测试结果与验收结果。总体验收汇总（`AC-FILE-01` ~ `AC-FILE-12` 及“验证与验收结果回填”汇总表）须在 T14 全量验证通过后统一回填为通过。

| ID | 原子任务与工作项 | 交付物 | 状态 | 提交 | 测试结果 | 验收结果 |
| --- | --- | --- | --- | --- | --- | --- |
| T01 | 参数解析：实现 `parseHandoffFileArg(args)`——trim 首尾空白；空字符串/纯空白返回无文件；整段参数作为单个路径（保留内部空格）；不解析引号（引号按字面字符保留）。 | `src/summary-file.ts`、`test/summary-file.test.ts` | ✅ 已完成 | 5b211ec | ✅ 通过（TC-FILE-ARG-01 ~ 05；5/5，单元全量 100/100；日志 `.verify/records/handoff-file/T01/unit.log`） | ✅ 通过 |
| T02 | 路径解析：实现 `resolveHandoffFilePath(file, cwd, homeDir?)`——绝对路径原样使用；相对路径基于调用时 `<cwd>` 解析；`~` / `~/...` 展开到当前用户主目录。 | `src/summary-file.ts`、`test/summary-file.test.ts` | ✅ 已完成 | 720e75e | ✅ 通过（TC-FILE-PATH-01 ~ 04；9/9，单元全量 104/104；日志 `.verify/records/handoff-file/T02/unit.log`） | ✅ 通过 |
| T03 | 写入基础：实现 `writeHandoffSummaryFile(filePath, summary)`——`mkdirSync(..., { recursive: true })` 创建最终目标缺失父目录；以 UTF-8 将 `summary` 原样写入最终目标同目录临时文件（独占模式创建）后 `rename` 原子落位（文件不存在则创建、存在则原子替换，不残留旧内容；失败时清理临时文件并保持已有目标文件不变）；覆盖已有文件时保留旧文件权限位（`mode & 0o7777`），新建使用默认 `0o666 & ~umask`；不做 `fsync`；不裁剪、不追加末尾换行、不加标题/时间戳。 | `src/summary-file.ts`、`test/summary-file.test.ts` | ✅ 已完成 | 193df14 | ✅ 通过（TC-FILE-WRITE-01 ~ 05、11、14；16/16，单元全量 111/111；日志 `.verify/records/handoff-file/T03/unit.log`） | ✅ 通过 |
| T04 | 目标校验与错误：写入前解析并校验目标——用 `lstat` 循环跟随符号链接（含多级链路、相对链接及悬空链接，最多 40 跳，超限报循环错误）定位最终目标，符号链接本身保留；悬空链接的最终目标按“不存在则创建”处理；最终目标是目录或非普通文件时报错；解析/校验/写入/替换失败时清理临时文件且不破坏已有目标文件；错误信息按 D5 格式包含解析后的目标路径（符号链接场景另含最终目标路径）与失败原因，并向上抛出供控制器处理。 | `src/summary-file.ts`、`test/summary-file.test.ts` | ✅ 已完成 | 600cd81 | ✅ 通过（TC-FILE-WRITE-06 ~ 10、12、13；23/23，单元全量 118/118；日志 `.verify/records/handoff-file/T04/unit.log`） | ✅ 通过 |
| T05 | 控制器参数接入与周期状态：移除“任何非空参数直接忽略”的旧行为；手动 `/handoff <file>` 按调用时 `ctx.cwd` 解析并记录路径；空闲与 streaming 均可用；`/handoff` 无参数与自动触发不记录路径；handoff 进行中重复命令被忽略且不覆盖当前路径；周期结束/重置时清空路径；内部空参数 `/handoff` 不丢失已记录路径。 | `src/handoff-controller.ts`、`test/handoff-controller.test.ts` | ✅ 已完成 | 16bf9d5 | ✅ 通过（TC-FILE-CTL-01、06 及 03~05、08、18 路径状态断言；29/29，单元全量 126/126；原 TC-CTL-18 参数断言已同步更新；日志 `.verify/records/handoff-file/T05/unit.log`） | ✅ 通过 |
| T06 | 成功路径写入时机：在 `finalizeSuccess` 确认 summary 成功后、调用 `newSession` 前写入文件；写入成功后继续现有 transfer 与新会话创建；后续 `newSession` 取消或抛错时已写入文件保留；新会话仍收到原始 `summary_result` 并保持既有状态继承。 | `src/handoff-controller.ts`、`test/handoff-controller.test.ts` | ✅ 已完成 | eb91165 | ✅ 通过（TC-FILE-CTL-02 ~ 05、07 ~ 10、18；32/32，单元全量 129/129；日志 `.verify/records/handoff-file/T06/unit.log`） | ✅ 通过 |
| T07 | 摘要失败不写文件：摘要未调用工具、被中止或 `stopReason: "length"` 时保持现有失败回滚流程，且不创建/不修改目标文件。 | `src/handoff-controller.ts`、`test/handoff-controller.test.ts` | ✅ 已完成 | ead9389 | ✅ 通过（TC-FILE-CTL-11 ~ 13；35/35，单元全量 132/132；日志 `.verify/records/handoff-file/T07/unit.log`） | ✅ 通过 |
| T08 | 写入失败回滚：写入抛错时不调用 `newSession`，既有目标文件保持不变，按现有流程回滚旧会话摘要分支、追加 `pi-handoff-rollback`、恢复缓存输入到编辑器，并清理控制器状态。 | `src/handoff-controller.ts`、`test/handoff-controller.test.ts` | ✅ 已完成 | 1714e9c | ✅ 通过（TC-FILE-CTL-14；36/36，单元全量 133/133；日志 `.verify/records/handoff-file/T08/unit.log`） | ✅ 通过 |
| T09 | 通知策略：仅当 `ctx.hasUI` 为真且写入失败时，在回滚完成后调用一次 `ctx.ui.notify` 显示错误通知，消息直接使用写入错误文本（包含解析后的目标路径与失败原因，符号链接场景另含最终目标路径）；handoff 成功不发送额外通知；非 TUI 模式不调用通知、无额外输出。 | `src/handoff-controller.ts`、`test/handoff-controller.test.ts` | ✅ 已完成 | f8e6740 | ✅ 通过（TC-FILE-CTL-15 ~ 17；39/39，单元全量 136/136；日志 `.verify/records/handoff-file/T09/unit.log`） | ✅ 通过 |
| T10 | 既有测试更新与回归：更新原 `TC-CTL-18` 参数语义断言及受影响的既有测试（非空参数现在表示目标路径），确认既有单元/e2e 行为用例无回归。 | `test/handoff-controller.test.ts` 及受影响的既有测试 | ✅ 已完成 | f9317d3 | ✅ 通过（TC-FILE-REG-01 ~ 03；单元 136/136，既有 e2e 12 文件 22/22；日志 `.verify/records/handoff-file/T10/unit.log`、`.verify/records/handoff-file/T10/e2e.log`） | ✅ 通过 |
| T11 | 真实 Pi RPC e2e：新增 `test/e2e/t11-file-output.e2e.test.ts`，覆盖 `TC-FILE-E2E-01` ~ `TC-FILE-E2E-11`（相对/绝对/含空格/`~` 路径、嵌套目录、覆盖、无参数与自动触发不写、streaming、写入失败回滚、摘要失败不写）。 | `test/e2e/t11-file-output.e2e.test.ts` | ✅ 已完成 | 6763800 | ✅ 通过（TC-FILE-E2E-01 ~ 11；e2e 11/11，单元全量 136/136；日志 `.verify/records/handoff-file/T11/e2e.log`、`.verify/records/handoff-file/T11/unit.log`） | ✅ 通过 |
| T12 | 真实 Pi TUI e2e：在 `test/e2e/t11-file-output.e2e.test.ts` 补充 tmux 用例，覆盖 `TC-FILE-E2E-12` 写入失败时 TUI 错误通知（含路径与原因），并检查目标目录不变、不创建新会话。 | `test/e2e/t11-file-output.e2e.test.ts` | ✅ 已完成 | f51870c | ✅ 通过（TC-FILE-E2E-12；t11 e2e 12/12、定向 1/1，单元全量 136/136；日志 `.verify/records/handoff-file/T12/e2e-targeted.log`、`.verify/records/handoff-file/T12/e2e.log`、`.verify/records/handoff-file/T12/unit.log`） | ✅ 通过 |
| T13 | 文档同步：更新 `.doc/feature.md`（命令语法与行为要求）、`.doc/design.md`（模块职责、接口、原子写入流程与通知）、`README.md`（`/handoff <file>` 用法、路径解析、失败行为）。 | `.doc/feature.md`、`.doc/design.md`、`README.md` | ✅ 已完成 | 6ef14c2 | ✅ 通过（文档同步完成；Prettier 检查通过；单元全量 136/136；日志 `.verify/records/handoff-file/T13/docs.log`、`.verify/records/handoff-file/T13/unit.log`） | ✅ 通过 |
| T14 | 全量验证与结果回填：运行 `npm run check`（typecheck、lint、format:check、unit + e2e），确认全部通过；回填本文件所有任务/测试/验收结果与“验证与验收结果回填”汇总；确认无遗留问题。 | 测试日志、`.doc/tasks.md` | ✅ 已完成 | 883282f | ✅ 通过（`npm run check`：22 文件 170/170；单元 136/136，e2e 34/34；日志 `.verify/records/handoff-file/T14/check.log`、`.verify/records/handoff-file/T14/unit.log`、`.verify/records/handoff-file/T14/e2e.log`） | ✅ 通过 |

### 测试场景

#### 参数解析（`TC-FILE-ARG`）

| ID | 层级 | 原子场景 | 预期结果 | 结果回填 |
| --- | --- | --- | --- | --- |
| TC-FILE-ARG-01 | 单元 | `args` 为空字符串 `""` | 视为无文件参数，返回 `undefined` | ✅ 通过 |
| TC-FILE-ARG-02 | 单元 | `args` 仅包含空白字符（空格、tab、换行） | 视为无文件参数，返回 `undefined` | ✅ 通过 |
| TC-FILE-ARG-03 | 单元 | `args` 首尾带空白（如 `"  notes/a.md  "`） | 去除首尾空白，得到 `"notes/a.md"` | ✅ 通过 |
| TC-FILE-ARG-04 | 单元 | `args` 内部含空格（如 `"notes dir/my hand.md"`） | 整段作为单个路径保留，不按空格拆分 | ✅ 通过 |
| TC-FILE-ARG-05 | 单元 | `args` 含单引号或双引号（如 `"\"notes/a.md\""`） | 引号按字面字符保留，不解析/不去除 | ✅ 通过 |

#### 路径解析（`TC-FILE-PATH`）

| ID | 层级 | 原子场景 | 预期结果 | 结果回填 |
| --- | --- | --- | --- | --- |
| TC-FILE-PATH-01 | 单元 | 绝对路径（如 `/tmp/.../out.md`） | 原样作为目标路径，不拼接 `<cwd>` | ✅ 通过 |
| TC-FILE-PATH-02 | 单元 | 相对路径（如 `notes/sub/out.md`） | 解析为 `<cwd>/notes/sub/out.md` | ✅ 通过 |
| TC-FILE-PATH-03 | 单元 | `~/handoffs/out.md` | 展开并解析为 `<homeDir>/handoffs/out.md` | ✅ 通过 |
| TC-FILE-PATH-04 | 单元 | 单独的 `~` | 解析为 `<homeDir>` 目录路径 | ✅ 通过 |

#### 文件写入（`TC-FILE-WRITE`）

| ID | 层级 | 原子场景 | 预期结果 | 结果回填 |
| --- | --- | --- | --- | --- |
| TC-FILE-WRITE-01 | 单元 | 目标父目录多级不存在 | 递归创建全部缺失父目录后写入文件 | ✅ 通过 |
| TC-FILE-WRITE-02 | 单元 | 目标文件不存在 | 创建文件并写入内容 | ✅ 通过 |
| TC-FILE-WRITE-03 | 单元 | `summary` 含首尾空白、多行、空行、Unicode 字符 | 文件内容与 `summary` 字节级一致，不做裁剪或规范化 | ✅ 通过 |
| TC-FILE-WRITE-04 | 单元 | `summary` 末尾无换行 / 末尾已有换行 | 不额外追加换行；已有换行原样保留 | ✅ 通过 |
| TC-FILE-WRITE-05 | 单元 | 目标文件已存在且新内容更短 | 通过同目录临时文件 + `rename` 原子替换；旧内容完全被覆盖，新内容原样写入，无残留旧内容或临时文件 | ✅ 通过 |
| TC-FILE-WRITE-06 | 单元 | 目标是符号链接（含多级链路，指向普通文件） | 跟随符号链接写入真实目标，符号链接本身及指向保留且通过链接读取内容正确 | ✅ 通过 |
| TC-FILE-WRITE-07 | 单元 | 目标是目录 | 写入失败并抛出错误；目录及其内容保持不变 | ✅ 通过 |
| TC-FILE-WRITE-08 | 单元 | 目标是非普通文件（如 FIFO；平台支持时） | 写入失败并抛出错误，不阻塞、不破坏目标 | ✅ 通过 |
| TC-FILE-WRITE-09 | 单元 | 父路径组件被普通文件占用（如 `blocker/out.md` 且 `blocker` 是文件） | 写入失败并抛出错误 | ✅ 通过 |
| TC-FILE-WRITE-10 | 单元 | 目录/非普通文件/父路径错误场景 | 错误信息符合 D5 格式，包含解析后的目标路径与底层失败原因；符号链接场景另含最终目标路径 | ✅ 通过 |
| TC-FILE-WRITE-11 | 单元 | 目标已存在且写入失败（如临时文件无法创建/写入或替换失败） | 抛出错误；旧文件内容保持不变；无残留临时文件 | ✅ 通过 |
| TC-FILE-WRITE-12 | 单元 | 目标是悬空符号链接（含多级或相对链接，最终目标文件不存在） | 解析并创建最终目标文件，内容正确；符号链接本身及指向保留；缺失的最终目标父目录被递归创建 | ✅ 通过 |
| TC-FILE-WRITE-13 | 单元 | 目标是符号链接循环（如 `a -> b -> a`） | 抛出错误；错误信息包含解析后的目标路径与循环原因；不创建/修改任何文件，无临时文件残留 | ✅ 通过 |
| TC-FILE-WRITE-14 | 单元 | 覆盖已存在的普通文件，旧文件权限位非默认（如 `0o640`） | 替换后内容更新且权限位保持 `0o640`；无临时文件残留（平台不支持 POSIX 权限位时跳过） | ✅ 通过 |

#### 控制器流程（`TC-FILE-CTL`）

| ID | 层级 | 原子场景 | 预期结果 | 结果回填 |
| --- | --- | --- | --- | --- |
| TC-FILE-CTL-01 | 单元 | 空闲时执行 `/handoff notes/a.md` | 进入 `summaryPending` 并发送 summary prompt；路径按调用时 `<cwd>` 解析并记录 | ✅ 通过 |
| TC-FILE-CTL-02 | 单元 | streaming 时执行 `/handoff notes/a.md` | 以 `deliverAs: "steer"` 发送 summary prompt；成功后写入该目标文件 | ✅ 通过 |
| TC-FILE-CTL-03 | 单元 | 无参数 `/handoff` 成功完成 | 不设置输出路径、不写任何文件；原手动 handoff 流程不变 | ✅ 通过 |
| TC-FILE-CTL-04 | 单元 | 工具调用触发（自动）成功完成 | 不写任何文件；原自动 handoff 流程不变 | ✅ 通过 |
| TC-FILE-CTL-05 | 单元 | 用户输入触发（自动）成功完成 | 不写任何文件；缓存输入与新会话消息顺序保持原行为 | ✅ 通过 |
| TC-FILE-CTL-06 | 单元 | handoff 进行中（`summaryPending` / `summarizing` / `finalizing`）再次执行 `/handoff other.md` | 重复命令被忽略；当前周期的待写路径不被覆盖 | ✅ 通过 |
| TC-FILE-CTL-07 | 单元 | 手动 `/handoff <file>` 成功完成 | 文件在 `newSession` 调用前写入且内容为原始 `summary`；新会话仍收到原始 `summary_result` 与既有 transfer 状态 | ✅ 通过 |
| TC-FILE-CTL-08 | 单元 | `/handoff <file>` 后总结期间用户输入被缓存 | 内部空参数 `/handoff` 完成收尾时保留待写路径；文件写入；新会话收到 `summary_result` + 缓存消息 | ✅ 通过 |
| TC-FILE-CTL-09 | 单元 | 写入成功后 `newSession` 取消 | 已写入文件保留；回滚旧会话并恢复缓存输入；状态回到 `idle` | ✅ 通过 |
| TC-FILE-CTL-10 | 单元 | 写入成功后 `newSession` 抛错 | 已写入文件保留；回滚旧会话；状态回到 `idle` 且配置保持不变 | ✅ 通过 |
| TC-FILE-CTL-11 | 单元 | 摘要失败（模型未调用 `handoff_summary`） | 不创建/不修改目标文件；不调用 `newSession`；按现有流程回滚；状态回到 `idle` | ✅ 通过 |
| TC-FILE-CTL-12 | 单元 | 摘要请求被中止（aborted） | 不写文件；不调用 `newSession`；按现有流程回滚；状态回到 `idle` | ✅ 通过 |
| TC-FILE-CTL-13 | 单元 | 摘要响应 `stopReason: "length"` 且已有部分 summary | 不写文件；不调用 `newSession`；按现有流程回滚；状态回到 `idle` | ✅ 通过 |
| TC-FILE-CTL-14 | 单元 | 写入失败（目标为目录） | 不调用 `newSession`；调用 `navigateTree(preSummaryLeafId)`、追加回滚标记、恢复缓存输入；状态回到 `idle` | ✅ 通过 |
| TC-FILE-CTL-15 | 单元 | 写入失败且 `ctx.hasUI` 为真 | 回滚完成后 `ctx.ui.notify` 被调用一次，级别为 `error`，消息包含解析后的目标路径与失败原因（符合 D5 格式） | ✅ 通过 |
| TC-FILE-CTL-16 | 单元 | 写入失败且 `ctx.hasUI` 为假 | 不调用 `notify`；仍执行回滚与状态清理 | ✅ 通过 |
| TC-FILE-CTL-17 | 单元 | handoff 成功且 `ctx.hasUI` 为真 | 不调用 `notify`，不显示额外成功通知 | ✅ 通过 |
| TC-FILE-CTL-18 | 单元 | 前一轮带文件 handoff 成功/失败后，再次执行无参数 `/handoff` | 上一轮路径已清空；本轮不写任何文件；后续自动触发同样不写文件 | ✅ 通过 |

#### 真实 Pi 环境 e2e（`TC-FILE-E2E`）

| ID | 层级 | 原子场景 | 预期结果 | 结果回填 |
| --- | --- | --- | --- | --- |
| TC-FILE-E2E-01 | 真实 Pi RPC | `/handoff notes/nested/handoff.md` | 嵌套父目录与文件被创建；内容与 `summary_result` 完全一致；新会话正常创建并收到原始 summary | ✅ 通过 |
| TC-FILE-E2E-02 | 真实 Pi RPC | 目标文件已存在，执行 `/handoff notes/handoff.md` | 旧文件被完整覆盖为新的 `summary` 内容 | ✅ 通过 |
| TC-FILE-E2E-03 | 真实 Pi RPC | `/handoff <cwd 外绝对路径>` | 文件写入指定绝对路径，内容原样 | ✅ 通过 |
| TC-FILE-E2E-04 | 真实 Pi RPC | `/handoff notes dir/my hand.md` | 含空格路径被完整作为单个路径，文件写入指定位置 | ✅ 通过 |
| TC-FILE-E2E-05 | 真实 Pi RPC | 自定义 `HOME` 后执行 `/handoff ~/handoffs/out.md` | 文件写入 `<HOME>/handoffs/out.md`，缺失目录自动创建 | ✅ 通过 |
| TC-FILE-E2E-06 | 真实 Pi RPC | 无参数 `/handoff` | 不创建/不修改 `<cwd>` 下任何输出文件；原手动 handoff 成功完成 | ✅ 通过 |
| TC-FILE-E2E-07 | 真实 Pi RPC | 阈值自动触发（工具调用或用户输入） | 不创建/不修改 `<cwd>` 下任何输出文件；原自动 handoff 成功完成 | ✅ 通过 |
| TC-FILE-E2E-08 | 真实 Pi RPC | streaming 时执行 `/handoff out.md` | 当前流式回合结束后完成 summary；`out.md` 写入原始 summary；新会话正常继续 | ✅ 通过 |
| TC-FILE-E2E-09 | 真实 Pi RPC | `/handoff <已存在目录>` 导致写入失败 | summary 完成后写入失败；不创建新会话；活跃分支回滚并存在 `pi-handoff-rollback`；目标目录保持原样 | ✅ 通过 |
| TC-FILE-E2E-10 | 真实 Pi RPC | `/handoff absent.md` 且摘要失败（无有效 `handoff_summary`） | `absent.md` 不创建；不创建新会话；旧会话按现有失败流程回滚 | ✅ 通过 |
| TC-FILE-E2E-11 | 真实 Pi RPC | 目标 `existing.md` 已有内容，执行 `/handoff existing.md` 且摘要失败 | `existing.md` 内容保持不变；不创建新会话；旧会话按现有失败流程回滚 | ✅ 通过 |
| TC-FILE-E2E-12 | 真实 Pi TUI（tmux） | `/handoff <已存在目录>` 导致写入失败 | TUI 显示错误通知，文本包含目标路径与失败原因；目标目录不变；不创建新会话 | ✅ 通过 |

#### 回归与既有测试（`TC-FILE-REG`）

| ID | 层级 | 原子场景 | 预期结果 | 结果回填 |
| --- | --- | --- | --- | --- |
| TC-FILE-REG-01 | 单元 | 更新原 `TC-CTL-18` 参数语义用例 | 非空参数不再被忽略，按目标路径触发 handoff；空参数行为保持原样 | ✅ 通过 |
| TC-FILE-REG-02 | 单元 | 运行全部既有单元测试（config、providers、summary-tool、settings-ui、session-transfer、handoff-controller、index、engineering） | 既有功能断言全部通过（仅参数语义相关断言按新需求更新） | ✅ 通过 |
| TC-FILE-REG-03 | 真实 Pi e2e | 运行全部既有真实环境 e2e（`t01` ~ `t10`、`f01` ~ `f03`） | 既有自动/手动 handoff、渲染、设置 UI、会话转移与回滚行为全部通过 | ✅ 通过 |

### 验收标准

| ID | 原子验收标准 | 对应验证 | 状态 | 验收结果回填 |
| --- | --- | --- | --- | --- |
| AC-FILE-01 | `/handoff` 参数解析符合约定：去除首尾空白；空/纯空白等同无参数；整段参数作为单个路径（保留内部空格与引号字面量）。 | TC-FILE-ARG-01 ~ 05、TC-FILE-REG-01 | ✅ 通过 | ✅ 通过（TC-FILE-ARG-01 ~ 05、TC-FILE-REG-01） |
| AC-FILE-02 | 路径解析支持绝对路径、相对调用时 `<cwd>` 的路径、`~` / `~/...` 展开到当前用户主目录。 | TC-FILE-PATH-01 ~ 04、TC-FILE-CTL-01 ~ 02、TC-FILE-E2E-01、03、04、05 | ✅ 通过 | ✅ 通过（TC-FILE-PATH-01 ~ 04、CTL-01 ~ 02、E2E-01/03/04/05） |
| AC-FILE-03 | 无参数 `/handoff` 与自动触发（工具调用/用户输入）不设置、不写入任何文件，原有流程保持正常。 | TC-FILE-CTL-03 ~ 05、TC-FILE-E2E-06 ~ 07 | ✅ 通过 | ✅ 通过（TC-FILE-CTL-03 ~ 05、E2E-06 ~ 07） |
| AC-FILE-04 | 目标不存在时创建且父目录递归创建；目标已存在时通过同目录临时文件 + `rename` 原子替换，无旧内容或临时文件残留，并保留旧文件权限位；写入内容为原始 `summary` 字符串（不裁剪、不追加/不删除末尾换行）；写入失败时旧文件保持不变。 | TC-FILE-WRITE-01 ~ 05、11、14、TC-FILE-E2E-01 ~ 05 | ✅ 通过 | ✅ 通过（TC-FILE-WRITE-01 ~ 05/11/14、E2E-01 ~ 05） |
| AC-FILE-05 | 符号链接（含多级、悬空链接）按真实目标原子写入并保留链接及指向；目录或非普通文件目标被拒绝；符号链接循环被拒绝；写入/目录/路径错误信息符合 D5 格式并包含解析后的目标路径、原因及符号链接的真实目标路径。 | TC-FILE-WRITE-06 ~ 10、12、13、TC-FILE-CTL-15 | ✅ 通过 | ✅ 通过（TC-FILE-WRITE-06 ~ 10/12/13、CTL-15） |
| AC-FILE-06 | 控制器仅在手动 `/handoff <file>` 时记录路径并正确解析；空闲与 streaming 均有效；handoff 进行中重复命令被忽略且不覆盖路径；周期结束/内部收尾不错误清除或复用路径。 | TC-FILE-CTL-01 ~ 06、08、18、TC-FILE-REG-01 | ✅ 通过 | ✅ 通过（TC-FILE-CTL-01 ~ 06/08/18、REG-01） |
| AC-FILE-07 | 文件写入发生在 summary 成功判定后、`newSession` 调用前；成功后新会话保持原有 `summary_result` 与状态转移；写入后 `newSession` 取消或抛错时文件保留。 | TC-FILE-CTL-07、09、10、TC-FILE-E2E-01、08 | ✅ 通过 | ✅ 通过（TC-FILE-CTL-07/09/10、E2E-01/08） |
| AC-FILE-08 | 摘要未调用工具、被中止或因 `stopReason: "length"` 截断时不写文件（不创建、不覆盖），并按现有失败流程回滚旧会话。 | TC-FILE-CTL-11 ~ 13、TC-FILE-E2E-10 ~ 11 | ✅ 通过 | ✅ 通过（TC-FILE-CTL-11 ~ 13、E2E-10 ~ 11） |
| AC-FILE-09 | 写入失败时不创建新会话，旧会话摘要分支回滚、追加回滚标记、缓存输入恢复、控制器状态清理。 | TC-FILE-CTL-14、TC-FILE-E2E-09 | ✅ 通过 | ✅ 通过（TC-FILE-CTL-14、E2E-09） |
| AC-FILE-10 | 写入失败且 TUI 可用时，在回滚完成后显示包含目标路径与原因的错误通知（符合 D5 格式）；成功无额外通知；非 TUI 模式不输出额外通知。 | TC-FILE-CTL-15 ~ 17、TC-FILE-E2E-12 | ✅ 通过 | ✅ 通过（TC-FILE-CTL-15 ~ 17、E2E-12） |
| AC-FILE-11 | 既有功能无回归；新增单元/真实 Pi e2e 测试全部通过；`npm run check`（typecheck、lint、format:check、unit + e2e）通过。 | TC-FILE-REG-01 ~ 03、T14 全量验证 | ✅ 通过 | ✅ 通过（TC-FILE-REG-01 ~ 03；`npm run check` 22 文件 170/170） |
| AC-FILE-12 | 文档同步完成（`feature.md`、`design.md`、`README.md`）；`/handoff-settings` 与 `handoff.json` 配置不变；无新增第三方运行时依赖。 | T13 文档检查、T14 全量验证 | ✅ 通过 | ✅ 通过（T13 文档同步；配置未变、无新增依赖） |

### 验证与验收结果回填

| 项目 | 状态 | 结果回填 |
| --- | --- | --- |
| 总体状态 | ✅ 已验证 | 通过：T01 ~ T14 全部完成，AC-FILE-01 ~ 12 全部通过 |
| 最新提交 | 883282f | `883282f`（lint 修正提交；本次文档回填提交随其后） |
| 全量检查（`npm run check`） | ✅ 通过 | 22 个测试文件、170 个用例（单元 9 文件 136 用例 + 真实 Pi e2e 13 文件 34 用例）全部通过；typecheck、lint、format:check 全部通过；日志 `.verify/records/handoff-file/T14/check.log` |
| 单元测试（`test/summary-file.test.ts`、`test/handoff-controller.test.ts` 及既有单元） | ✅ 通过 | `test:unit`：9 文件 136/136 通过；日志 `.verify/records/handoff-file/T14/unit.log`（各任务过程日志见对应任务行） |
| 真实 Pi e2e（`test/e2e/t11-file-output.e2e.test.ts` 及既有 e2e） | ✅ 通过 | `test:e2e`：13 文件 34/34 通过（t11 新增 12 用例 + 既有 22 用例）；日志 `.verify/records/handoff-file/T14/e2e.log` |
| 验收汇总（`AC-FILE-01` ~ `AC-FILE-12`） | ✅ 通过 | 12/12 逐项通过，结果见验收标准表 |
| 遗留问题/备注 | 无 | 无遗留问题。全量检查首次发现 2 个 lint 错误（抛错未带 `cause`、测试未使用 `pi`），已在 `883282f` 修复并复检通过；原 `TC-CTL-18` 参数断言随 T05 同步更新以保持中间提交测试全绿，T10 完成工程清单更新与既有单元/e2e 全量回归。测试与验收日志归档于 `.verify/records/handoff-file/T01` ~ `T14`（T01 ~ T09 为最终代码定向复核日志，T10 ~ T14 为对应阶段日志）。 |
