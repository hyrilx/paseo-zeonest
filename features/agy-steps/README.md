# Agy 步骤任务列表

功能 ID：`agy-steps`，默认关闭。为 Antigravity（`antigravity` / `agy`）会话中模型调用 `update_steps` 更新步骤时，在输入框上方提供独立任务列表胶囊与进度浮层，并可选将聊天时间线中的 `update_steps` 工具调用折叠或隐藏。

## 行为

- **输入框上方独立任务胶囊**：当匹配会话出现有效的 `update_steps` 步骤快照时，通过 Paseo 原生胶囊在输入框上方显示进度（默认紧凑格式如 `任务 2/5`，也可切换为附带当前进行中步骤标题的 `任务 2/5 · 正在执行`）。未调用过 `update_steps` 或以已完成调用显式清空（`steps: []`）时不占位。
- **实时原位更新与有界滚动**：点击胶囊打开原生浮层（固定进度顶栏、内部可滚动步骤清单与固定底部复制栏；compact 布局自动呈现为底部面板），展示总体状态、分段进度条、各状态统计与完整步骤清单。保持浮层打开期间，新的 `update_steps` 调用会原位刷新胶囊与清单，不关闭浮层或重建胶囊。
- **完整支持五种步骤状态**：支持 `pending`（待处理）、`in_progress`（进行中，支持多步骤并行）、`done`（已完成）、`skipped`（已跳过）与 `failed`（失败），兼容将 `completed` 规范化为 `done`。失败、取消或畸形工具调用不会覆盖已有有效清单。
- **一键复制 Markdown**：浮层底部提供「复制清单」，按当前状态导出 Markdown 任务清单到剪贴板。
- **时间线步骤摘要整理（默认保留原生）**：默认不注册时间线转换器，保持 Paseo 原生 `update_steps` 连续工具行的紧凑行距；也可在配置中按需切换为折叠摘要行或在时间线中隐藏有效调用（失败或取消的调用始终保留原生错误展示）。
- **历史回填与回退同步**：连接会话时从 canonical 时间线尾部向前查找最近一次有效 `update_steps` 快照并合并实时缓冲事件；处理 `rewind`、`replacement` 与 `subscription_restored`，避免对话回退后残留已撤销步骤。

## 开关与配置

在 Zeonest「功能集」切换开关后，按提示整体重载插件生效。配置使用宿主级原生设置文档 `agy-steps-preferences`（版本 1），功能关闭时仍可访问，保存后约 2 秒内同步到当前宿主所有已连接客户端，无需重载插件：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `pillStyle` | `compact` | 胶囊显示格式：`compact`（仅显示进度，如 `任务 2/5`）或 `progress-and-current`（进度 + 当前步骤） |
| `hideWhenAllDone` | `false` | 所有步骤均为已完成/已跳过且无失败时自动隐藏胶囊；默认保留便于随时回顾 |
| `timelineMode` | `raw` | 时间线展示模式：`raw`（保留原生工具调用，默认）、`compact`（折叠摘要行）或 `hide`（隐藏） |
| `providerScope` | `antigravity` | 会话匹配范围：`antigravity`（匹配 `antigravity`、`agy` 及其派生命名）或 `all`（所有调用 `update_steps` 的会话） |

配置页支持草稿校验、放弃修改、草稿恢复默认（确认保存后生效）、重新读取、远端版本冲突保护及损坏文档重置。

## 数据访问与资源清理

- 业务运行时纯客户端执行，仅使用 Paseo 原生客户端 API 观察活动会话目录与时间线；服务端仅同步注册原生设置文档 `agy-steps-preferences`，不注册业务 RPC。
- 最多同时观察最近更新的 32 个匹配活动会话，历史回填并发上限 4，单次从尾部最多回溯 10 页（每页 100 条），命中最近一次有效快照即提前终止翻页。
- 不注入外部进程、不修改 provider 或 daemon 配置、不读取本地会话文件或凭据、不写磁盘、不连接外部网络。
- 会话归档、移除、切换工作区、移出匹配范围或关闭功能时，释放目录与时间线订阅、移除胶囊与时间线注册并清理全部定时器，忽略迟到回调。

## 验证

功能测试位于 `tests/`，覆盖 `update_steps` 五态与命名空间解析、空数组清空与失败调用隔离、Provider 作用域匹配、尾部反向回填与提前终止、`rewind` / `replacement` / `subscription_restored` 回滚、时间线三模式转换器动态注册、有界浮层滚动与原位刷新、Markdown 复制及配置冲突保护。

```bash
node --import tsx --test features/agy-steps/tests/*.test.*
npm run check
npm pack --dry-run --ignore-scripts
```
