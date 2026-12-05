# Pi 设置

在 Paseo 侧边栏或 Command Center 打开「Pi 设置」，管理选定宿主上的 Pi 原生配置。Zeonest 的子功能配置入口使用 Paseo 原生宿主设置（`zeonest-pi-settings`），保存本插件偏好（agent 目录、Pi 可执行文件、写入前 diff 确认），各 Paseo 宿主彼此独立、不污染 Pi 配置目录。子功能默认关闭；关闭时仍可编辑这些偏好。启停侧边栏与 Command Center 入口需要重载 Zeonest。

原生 MCP 配置和托管 npm/git 包面向 **Pi 1.2.0+**。模型测试和 MCP 连接检查使用宿主的 Pi CLI；内置供应商目录、OAuth 订阅与 API Key 凭据管理支持 **Pi 1.5.0+**（含 Pi 1.7.0 `dist/bundle/cli.js` 布局）。Paseo SDK 使用 **0.19.0**。页面中的目录覆盖不改变 Paseo 启动 Pi 时使用的环境变量。

## 页面能力

对标 [agegr/pi-web](https://github.com/agegr/pi-web) 设置面板交互与能力，采用单行紧凑顶栏、分组侧边栏、自动选中首项、底部固定操作栏与 Paseo 原生主题。宽屏为左列表右详情，compact 下为两级导航（带详情返回头）。跨页签切换保留未保存草稿，底部统一审阅 diff 后保存。

| 分区 | 能力 |
| --- | --- |
| 配置范围 | 顶栏右侧快速切换全局或项目工作区，写入 worktree 时仅修改该目录 `.pi/`，不影响主仓库 |
| 常规 | 配置默认模型与思考等级、`defaultTools` 内置工具预设与单选开关、`steeringMode` / `followUpMode` 消息队列模式、`compaction` 上下文压缩参数，以及原始 JSON/JSONC 快捷入口 |
| 模型 | 打开即自动加载 Pi 运行时供应商目录（OAuth 订阅、内置 API Key 供应商及 `models.json` 自定义供应商），并通过 Paseo 原生 `ProviderIcon`（含未知/自定义端点的统一图标回退）在侧边栏、供应商与模型详情标题、模型分组及「添加供应商」弹窗中展示供应商图标。支持 `enabledModels` 顶部状态条与失效规则清理；通过「添加供应商」弹窗统一接入自定义端点、OAuth 订阅与内置 API Key（含 `llama.cpp` 路由 URL）；自定义供应商支持重命名、从上游 `/models` 端点发现并批量导入模型；自定义模型作为侧边栏子节点独立编辑费率、能力与高级选项，支持排序、设为默认与连通测试 |
| 技能 | 侧边栏按项目/全局/包内分组，带整组启停开关与启用优先排序；选中技能自动渲染 `SKILL.md` Markdown 说明并支持切换原文与编辑源文件；支持配置自动调用（`disable-model-invocation`）、检查更新，以及从 `skills.sh`、npm/Git Pi 包或本地路径添加技能 |
| 插件 | 侧边栏清晰区分「Pi 内置扩展」、「独立扩展」与「托管包」（包内扩展归属包详情，不再重复刷屏）。包详情展示状态、版本、描述、资源计数（扩展/技能/提示词/主题）、分组资源列表与筛选规则；支持自动剥离 `pi install` 前缀粘贴安装、npm 搜索、检查与更新、启停与卸载 |
| MCP | 侧边栏置顶「代码模式（Code Mode）」状态入口，下方展示分组服务器与整组开关；「添加 MCP 服务器」默认提供智能粘贴导入（支持 HTTP URL、stdio 命令、`pi/claude/codex/gemini mcp add` 及 Claude/Cursor/VS Code/Zed/Pi JSON 与 Markdown 代码块，自动转义非 Pi 字面量并提示明文凭据），同时保留手动表单与工具探测、单工具暴露规则配置 |

## 文件与安全边界

- 全局目录默认自动发现 `PI_CODING_AGENT_DIR` 或 `~/.pi/agent`，可在 Zeonest「Pi 设置插件」偏好中按宿主独立覆盖。
- 配置文件读写保持 `prepare → preview → commit` 预检、版本 revision 校验、同目录原子写入、符号链接边界校验、多文件回滚与包暂存隔离（禁用 npm 生命周期脚本）。
- 插件偏好由 Paseo 原生 `defineSettings("zeonest-pi-settings")` 托管；停用包时的筛选规则备份仅在需要时写入当前有效 `<agentDir>/zeonest-pi-settings.json`。
- OAuth 订阅与内置 API Key 凭据由隔离 worker 通过宿主 Pi SDK `ModelRuntime` 写入 `auth.json`，不向客户端回传敏感 token。
- 保存配置不会重启 Paseo daemon 或中断当前会话；请在 Pi 会话中执行 `/reload` 或开启新会话生效。

## 验证

```bash
npm run check
npm pack --dry-run --ignore-scripts

# 可选：真实 Pi CLI / SDK 契约测试（使用隔离临时目录与本地 mock 服务）
ZEONEST_PI_CLI=/path/to/@earendil-works/pi-coding-agent/dist/bundle/cli.js \
  node --import tsx --test features/pi-settings/tests/{inspect-cli,package-cli,subscriptions}.test.ts
```
