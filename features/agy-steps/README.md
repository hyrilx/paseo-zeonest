# Agy 步骤任务列表

功能 ID：`agy-steps`，默认关闭。为 Antigravity（`antigravity` / `agy`）会话中模型调用 `update_steps` 更新步骤时，在输入框上方提供类似 Pi 的独立任务列表胶囊与进度浮层，并可选将聊天时间线中的 `update_steps` 工具调用折叠或隐藏。

## 行为

- **输入框上方独立任务胶囊**：当匹配的会话中出现有效的 `update_steps` 步骤快照时，通过 Paseo 原生 `addComposerPill` 在该会话输入框上方显示任务胶囊（默认简洁格式如 `任务 2/5`，也可切换为附带当前进行中步骤标题的 `任务 2/5 · 正在执行`）。未调用过 `update_steps` 或步骤被显式清空（`steps: []`）时不占位。
- **实时原位更新**：点击胶囊打开 Paseo 原生浮层（compact 布局自动呈现为底部面板），展示总体状态、分段进度条、各状态统计与完整步骤清单。保持浮层打开期间，新的 `update_steps` 调用会原位刷新胶囊与清单，不会关闭浮层或重建胶囊。
- **完整支持五种步骤状态**：支持 Antigravity `update_steps` 的 `pending`（待处理）、`in_progress`（进行中，支持多步骤并行进行中）、`done`（已完成）、`skipped`（已跳过）和 `failed`（失败）；也兼容将 `completed` 规范化为 `done`。失败或取消的工具调用不会覆盖已有有效清单。
- **一键复制 Markdown**：浮层底部提供「复制清单」，按当前状态导出 Markdown 任务清单到剪贴板。
- **时间线步骤摘要整理**：默认通过 Paseo 原生 `addTimelineTransformer` / `addTimelineRenderer` 将聊天时间线中原始的 `update_steps` 工具调用折叠为与原生 `tool-call-badge` 左边缘、字号、图标尺寸和展开卡片一致的单行「步骤清单」摘要；可在配置中切换为「在时间线中隐藏」或「保留原生工具调用」。失败/取消的工具调用始终保留原生错误展示。
- **历史回填与回退同步**：连接会话时从 canonical 时间线尾部向前查找最近一次有效 `update_steps` 快照并合并缓冲的实时事件；处理重连（`subscription_restored`）、历史替换（`replacement`）与对话回退（`rewind`），确保回退后不会残留已撤销步骤。

## 开关与配置

功能默认关闭；在 Zeonest「功能集」切换开关后，按宿主流程重新加载整个插件生效。

本功能使用 Paseo 原生 host 级设置文档 `agy-steps-preferences`（版本 1），功能关闭时仍可进入「Agy 步骤任务列表」配置页调整，保存后约 2 秒内同步到当前宿主所有已连接客户端，无需重载插件：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `pillStyle` | `compact` | 胶囊显示格式：`compact`（仅显示进度，如 `任务 2/5`）或 `progress-and-current`（进度 + 当前步骤） |
| `hideWhenAllDone` | `false` | 所有步骤均为已完成/已跳过且无失败时自动隐藏胶囊；默认保留便于随时回顾 |
| `timelineMode` | `compact` | 时间线展示模式：`compact`（折叠摘要行，默认）、`hide`（隐藏）或 `raw`（保留原生工具调用） |
| `providerScope` | `antigravity` | 会话匹配范围：`antigravity`（匹配 `antigravity`、`agy` 及其派生命名）或 `all`（所有调用 `update_steps` 的会话） |

配置页复用 `kit/client` 的草稿与冲突保护能力，支持保存、放弃修改、草稿恢复默认、重新读取及损坏文档重置；并发修改冲突时保留本地草稿，不静默覆盖远端较新版本。

## 数据访问与资源清理

- 纯客户端观测：仅使用 Paseo 原生客户端 API（`paseo.agents.list` 活动目录订阅、`agent.timeline.subscribe`、`agent.timeline.refetch`、`addComposerPill`、`addTimelineTransformer`、`addTimelineRenderer` 及原生 settings RPC）。
- 最多同时观察最近更新的 32 个匹配活动会话，历史回填并发上限 4，单次从尾部最多回溯 10 页（每页 100 条），命中最近一次有效快照即提前终止翻页。
- 不注入外部进程、不修改 provider 或 daemon 配置、不读取会话文件或凭据、不写入本地磁盘、不连接外部网络；仅显示配置由 Paseo 原生设置持久化。
- 会话归档、移除、切换工作区、移出匹配范围或功能卸载时，及时释放目录与时间线订阅、移除所有胶囊、注销时间线转换器与渲染器并清理全部定时器，忽略迟到异步回调。

## 验证

```bash
node --import tsx --test features/agy-steps/tests/*.test.ts features/agy-steps/tests/*.test.tsx
npm run docs:features
npm run check
npm pack --dry-run --ignore-scripts
```

行为与 UI 测试覆盖 `update_steps` 解析（常规对象、JSON 字符串、命名空间前缀、五种状态与并行进行中、空数组清空、失败/取消/畸形载荷忽略）、provider 范围匹配、胶囊文案与图标策略、历史尾部回填与提前终止、实时更新、原位刷新、对话 `rewind` / `replacement` / `subscription_restored`、断线重试、`hideWhenAllDone`、`providerScope` 与 `timelineMode` 动态切换、完整清理，以及浮层、时间线折叠卡和配置页在宽屏/compact、明暗主题、复制反馈和错误重试下的渲染。
