# pi-handoff

自动 Handoff 插件：在上下文使用率达到阈值时，让模型总结当前会话并开启新会话继续执行任务。

## 使用前提

安装插件时需关闭 Pi 的自动 compact（`compaction.enabled: false`）。编辑 `~/.pi/agent/settings.json`：

```json
{
  "compaction": {
    "enabled": false
  }
}
```

插件不检测、不修改、不干预该设置；如果之后重新开启自动 compact，需要自行承担与 handoff 同时触发的后果。

## 安装

支持本地目录、Git 仓库和 npm 三种 Pi package 安装方式（将示例中的路径/地址替换为实际值）：

```bash
# 本地目录
pi install ./pi-handoff

# Git 仓库（可固定分支、标签或提交）
pi install git:github.com/CQ-Developer/pi-handoff@v0.1.0

# npm 包
pi install npm:@chen_hu_hu/pi-handoff@0.1.0
```

临时试用不必安装：

```bash
pi -e ./pi-handoff/src/index.ts
```

## 命令

- `/handoff`：手动触发 handoff，不接受参数。
  - 空闲时直接发送总结提示词并开始总结。
  - 模型正在流式输出时通过 steering 排队，当前 turn 的工具调用与结果完成后发送。
  - 已在 handoff 流程中时忽略。
  - `auto: false` 时仍可使用。
- `/handoff-settings`：仅在 TUI 交互模式打开 `Auto-Handoff` 设置界面；非 TUI 模式静默返回。
  - `<Up>` / `<Down>`：在 `auto` 和 `threshold` 两行之间移动当前选中项（箭头指向选中行），不修改数值。
  - `<Left>` / `<Right>`：选中 `auto` 时切换 `true` / `false`；选中 `threshold` 时每次调整 `±1%`。
  - `<Esc>`：关闭界面。
  - 每次修改立即写入配置文件；写入失败时保持旧值并显示错误。

## 自动触发

默认配置为 `{"auto":true,"threshold":0.9}`，即在上下文使用率达到 90% 时触发。插件只在两种时机判定：

- 收到工具调用请求时：达到阈值则正常执行工具，并把 `summary_prompt` 作为最后一条用户消息通过 steering 发送。
- 收到用户输入时：达到阈值则缓存该输入，先完成总结再在新会话中连同 `summary_result` 一起发送。

总结期间到达的用户输入按顺序缓存（文本与图片均保留），不会进入旧会话。总结成功时创建新会话，新会话第一条消息为 `summary_result`，随后发送缓存的用户消息；新会话继承旧会话的模型、思考级别和非 MCP 工具选择。总结失败或新会话创建被取消时，会话树回退到总结前分支并追加回滚标记，缓存的用户消息恢复到编辑器。

## 配置与提示词

- 配置文件：`~/.pi/agent/pi-handoff/handoff.json`
  - `auto`：布尔值，默认 `true`，控制自动触发；不影响手动 `/handoff`。
  - `threshold`：`0.7`–`0.95`，默认 `0.9`，超出范围自动夹紧。
  - 文件不存在时使用默认值；解析失败、字段缺失或类型错误时按字段回退默认值并在有 UI 时提示警告。
- 总结提示词优先级：
  1. 项目 `.pi/pi-handoff/handoff.md`（仅项目受信任时生效）
  2. 全局 `~/.pi/agent/pi-handoff/handoff.md`
  3. 内置系统预制提示词
  - 文件不存在、读取失败或去除空白后为空时回退下一优先级；有效内容原样使用。

配置与提示词在扩展加载 / 会话初始化时读取。外部修改文件后通过 `/reload` 重新生效；通过 `/handoff-settings` 修改设置时无需 `/reload`。

## 工作方式与限制

- `handoff_summary` 工具常驻激活，通过 `before_provider_request` 强制总结请求调用该工具；仅支持 Pi 内置聊天 API，`pi-virtual` 与未知自定义 API 不改写请求 payload。
- 总结成功条件为总结请求正常完成且成功调用 `handoff_summary`；未调用工具、报错、中止或截断均按失败回退处理。
- 不修改 Pi 本体，不引入运行时第三方依赖；Pi 宿主包声明在 `peerDependencies`。

## 开发

```bash
npm install
npm run check
npm run test:unit
npm run test:e2e
```

- `npm run check` 依次执行 `typecheck`、`lint`、`format:check`、`test`（单元测试 + 端到端测试）。
- 端到端测试启动真实 `pi` CLI，使用本地 mock OpenAI-completions 服务，不访问真实模型；TUI 测试需要 `tmux`。
