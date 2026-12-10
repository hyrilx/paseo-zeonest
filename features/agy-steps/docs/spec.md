---
feature: agy-steps
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# Agy 步骤任务列表 规格契约

## 领域术语与边界

### 核心术语

- **步骤工具识别（`isStepToolName`）与五态模型**：识别 `item.type === "tool_call"` 且 `detail.type === "unknown"` 的 `update_steps` / `steps` 及其命名空间变体（按 `:`、`/`、`.`、`__` 分段取末段并将 `-`/空白折为 `_`）；完整支持 `pending`、`in_progress`（允许多步骤并行）、`done`、`skipped`、`failed` 五态，自动将 `running→in_progress`、`completed→done`、`error→failed` 归一化，单次载荷上限 `MAX_STEPS = 64` 且采用全有或全无严格校验。
- **空数组清空守卫**：仅 `status === "completed"` 时允许 `steps: []` 显式清空清单并移除胶囊；`status === "running"` 的空数组与所有 `failed`/`canceled`/畸形调用均返回 `null`，绝不覆盖已有有效快照。
- **尾部反向命中即停回填**：连接会话时从 canonical 时间线 `tail` 向前最多翻 `10` 页（每页 `100` 条），倒序扫描并在命中首条有效 `update_steps`（含 `completed` 空数组）后立即终止翻页，避免被清空的旧清单从更早历史复活。
- **时间线三模式（`raw` / `compact` / `hide`）**：默认 `raw` **不注册任何时间线转换器**，以维持 Paseo 原生连续工具行的紧凑行距；仅在用户切换为 `compact`（折叠摘要卡）或 `hide`（隐藏有效调用，永不隐藏失败/取消调用）时动态注册转换器。

### 职责范围（Scope）

- 纯客户端观测匹配会话的 canonical 时间线，在输入框上方以原生胶囊展示 `update_steps` 任务进度，点击展开原生 Popover 呈现五态清单、分段进度条与 Markdown 一键复制；可选折叠或隐藏时间线中的 `update_steps` 调用。
- 提供 host 级原生设置页（`agy-steps-preferences`），实时动态控制胶囊样式、完成自动隐藏、时间线模式与 provider 匹配范围。

### 非目标（Non-Goals）

- 无服务端业务运行时、无业务 RPC 或 `defineSubscription`（服务端仅同步注册原生设置文档）。
- 不注入外部进程、不修改 provider/daemon 配置、不读取会话文件或凭据、不写本地磁盘、不连接外部网络。
- 不接管 `todo_write`、`update_task` 等非 `update_steps`/`steps` 工具或原生 `type: "todo"` 时间线项。
- 不在 `timelineMode === "raw"` 时注册空跑转换器，亦不用负垂直边距 hack 对抗宿主给 `type: "plugin"` 外层容器附加的 `16px` 段落底距。

## 运行端与宿主契约

### 分端入口与生命周期

- **`server/settings.ts`（唯一服务端入口，关闭态常驻）**：仅同步调用 `server.registerSettings(preferences)` 注册 `agy-steps-preferences`，无 `server/index.ts` 与 `server/rpc.ts`。
- **`client/settings.tsx`（关闭态常驻）**：导出配置页 `agy-steps-settings`，复用 `kit/client`（`useDraftSettings`、`SettingsStateGate`、`SettingsActionBar`）。
- **`client/index.ts` + `client/runtime.tsx`（启用后运行）**：常驻注册 `stepsTimelineRenderer`（`kind: "agy-steps-update"`, `version: 1`），仅在 `timelineMode !== "raw"` 时动态注册 `agy-steps-update` 转换器（切回 `raw` 立即卸载）；建立活动会话目录订阅、客户端级共享 `2s` 配置轮询与按会话的 `StepsStore` / 命令式 `addComposerPill` 注册表。cleanup 幂等停止全部订阅/定时器/胶囊/转换器/渲染器，标 `removed: true`，并 `await Promise.all([...releases])` 阻断一切迟到回调。

### 同步状态机、回滚与容量边界

| 机制 / 常量 | 精确约束与运行语义 |
| --- | --- |
| 会话范围与上限 | `providerScope: "antigravity"` 仅匹配 `antigravity` / `agy` 及其 `-`/`_`/`/` 前缀派生命名（不匹配 `my-antigravity` 等子串），`"all"` 放行全部；订阅最近更新的 `MAX_AGENTS = 32` 个未归档含工作区匹配会话（LRU 维护，跨工作区/provider 变更先 `forget` 再重建） |
| 反向回填与实时合并 | 先等 `subscription.ready` 再入队，`MAX_READS = 4` 并发，最多反向翻 `MAX_HISTORY_PAGES = 10` 页 × `PAGE_SIZE = 100` 条，命中首条有效快照即停；加载期实时有效步骤推入 `watch.buffer`（上限 `MAX_BUFFER = 256`）并乐观展示，回填完成后重放 `seq > highSeq` 的缓冲项防旧分页覆盖新实时步骤 |
| 回滚与断线恢复 | 监听 `rewind`（当正在加载、`stepsSeq === null` 或 `stepsSeq` 落在 `[retireFromSeq, seq)` 撤回区间时重拉）、`replacement`、`subscription_restored` 与跨 `epoch` 消息，均以 `keepSteps = true` 失效重拉防闪空与防残留已撤销步骤；异常触发 `fail` 保留旧清单并显示异常胶囊，`RETRY_MS = 2,000ms` 自动重试且弹窗支持手动「重新同步」 |
| 配置与原位更新 | `agy-steps-preferences`（`scope: "host"`, `version: 1`），`{}` 解析为 `{ pillStyle: "compact", hideWhenAllDone: false, timelineMode: "raw", providerScope: "antigravity" }`；`client/preferences.ts` 采用单客户端 `2,000ms` 串行轮询（带 `reading` 锁），失败保留旧值并上报重试入口；胶囊以 `icon\|label\|title` 判等，仅变化时调用 `registration.update()`，绝不销毁重建打断已开浮层；`hideWhenAllDone` 在存在同步异常时仍保留告警胶囊 |

### 界面与交互约束

- **胶囊文案、图标优先级与进度口径**：
  - 优先级：`同步异常`（`TriangleAlert`，`任务 ${done}/${total} · 异常`）> `存在失败`（`TriangleAlert`，`任务 ${done}/${total} · ${failed} 失败`）> `全部完成`（`SquareCheck`）> `progress-and-current` 首个进行中步骤（按码点截断 `22` 字符，多进行中 `18` 字符 + ` 等 N 项`，`ListTodo`）> 默认 `任务 ${done}/${total}`。
  - 进度条百分比分子计 `done + skipped`（四舍五入），顶栏与胶囊分式计数 `${done}/${total}` 分子仅计 `done`。
- **Popover 画布适配（Paseo `0.20.0`）**：
  - `client/task-list-popover.tsx` 采用 `flex: 1, minHeight: 0`（桌面宽 `380px`、compact 自适应），不自绘背景色以继承宿主画布，由**固定进度顶栏**（标题、状态、分式计数、4px 五色分段进度条、非零状态统计）+ **内部 `<ScrollView>` 清单区**（五态 `<StepList />`、异常/配置重试入口 `minHeight: 44`）+ **固定底部操作栏**（一键复制 Markdown 清单，1.8s 成功 / 2.4s 失败提示且卸载清 timer）构成。
- **可选折叠时间线卡**：
  - `StepsTimelineCard` 盒模型对齐原生工具行（`marginHorizontal: -13`、圆角 `8px`、22×22 槽位 12px 图标、web `minHeight: 30` / 非 web `44`），点击原地展开 `<StepList dense />`。

### 公开测试接缝（Test Seams）

- **纯解析、汇总与格式化接缝**：经 `shared/{steps,settings}` 验证命名空间工具名、五态与别名归一化、严格载荷校验、`running` 空数组守卫、并行统计、胶囊优先级与 Markdown 导出。
- **运行时回填、回滚与模式切换接缝**：经 `startAgySteps`（注入可控 `fakeHost`）验证无步骤不占位、尾部命中即停、实时缓冲合并、`rewind`/`replacement` 恢复、原位刷新、`timelineMode` / `hideWhenAllDone` / `providerScope` 动态切换与停机拦截迟到 Promise。
- **浮层、时间线卡片与配置页接缝**：经 `TaskListPopover`、`StepsTimelineCard`、`AgyStepsSettings` 与 `server/settings.ts` 验证 0.20.0 `<ScrollView>` 布局、外部 store 实时刷新、复制反馈、折叠卡片展开及 `kit/client` 保存（真实宿主 440px 滚动、紧凑工具行距与端到端流式更新由独立预览宿主验收）。

## 核心不变量

- **设置默认契约与纯服务端设置注册**：`agy-steps-preferences`（v1）对 `{}` 必须解析为 `pillStyle: "compact"`、`hideWhenAllDone: false`、`timelineMode: "raw"`、`providerScope: "antigravity"`；服务端仅同步注册该设置文档，零业务 RPC（验证：[steps.test.ts](../tests/steps.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **Provider 作用域边界与工具名/载荷严格解析**：默认 `antigravity` 作用域仅匹配 `antigravity`/`agy` 及 `-`/`_`/`/` 前缀派生名；仅识别 `update_steps`/`steps` 及其命名空间变体，兼容对象/JSON 字符串与 `completed→done`/`running→in_progress`/`error→failed` 归一化，畸形或未知状态整批返回 `null`（验证：[steps.test.ts](../tests/steps.test.ts)、[runtime.test.ts](../tests/runtime.test.ts)）。
- **失败/取消隔离与空数组清空守卫**：`failed`/`canceled` 调用及 `running` 空数组绝不覆盖有效快照；仅 `completed` 的 `steps: []` 清空清单并移除胶囊；历史尾部回填命中 `completed` 空数组即终止，绝不回退复活旧步骤（验证：[steps.test.ts](../tests/steps.test.ts)、[runtime.test.ts](../tests/runtime.test.ts)）。
- **并行状态统计、胶囊优先级与 Markdown 导出**：多步骤并行 `in_progress` 正确汇总并在 `progress-and-current` 展示截断首项与 `等 N 项`；胶囊遵循 `异常 > 失败 > 全完成 > 进行中/默认` 优先级；五态固定导出对应 Markdown 清单格式（验证：[steps.test.ts](../tests/steps.test.ts)）。
- **尾部回填合并、原位更新与回滚防残留**：无有效步骤不占位；加载期较新实时步骤经缓冲合并后不被旧分页覆盖；后续更新仅经 `registration.update` 原位刷新且等值不冗余调用；`rewind` 命中撤回区间与 `replacement` 必须重拉防残留已撤销步骤，失败保留旧清单并支持手动重试（验证：[runtime.test.ts](../tests/runtime.test.ts)）。
- **`timelineMode` 默认零转换器、失败调用永不隐藏与停机防迟到**：默认 `raw` 不注册转换器，切 `compact`/`hide` 动态注册并在切回 `raw` 时干净卸载，`hide` 模式永不隐藏失败/取消调用；`stop()` 清理全部注册且拦截停机后落定的异步分页结果（验证：[runtime.test.ts](../tests/runtime.test.ts)）。
- **0.20.0 有界 Popover 布局、折叠时间线与配置页集成**：`TaskListPopover` 使用 `flex: 1` 自管边距、无背景底板与内部 `<ScrollView>`，实时响应外部 store 更新并支持复制与重试；`StepsTimelineCard` 默认折叠可展开；配置页通过 `kit/client` 携 `revision` 保存（验证：[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-12-07 | 纯客户端观测 canonical 时间线 + 仅服务端注册设置（零业务 RPC / 零本地文件 IO） | 否决服务端拦截缓存或读取本地会话文件：`update_steps` 已随 canonical 时间线实时下发，纯客户端零侵入且无双端状态漂移 | 若 Antigravity 不再经 canonical 时间线暴露步骤或需跨客户端持久化非历史步骤时重评 |
| 2026-12-07 | 默认 `timelineMode: "raw"`（不注册转换器），仅在用户切至 `compact`/`hide` 时动态注册 | 否决默认启用 `compact` 折叠卡片（即使盒模型已对齐原生 `marginHorizontal: -13`）：实机验收证实 Paseo 宿主会对所有 `type: "plugin"` 外层容器及相邻前一条 `Thinking` 容器强加 `padding-bottom: 16px`，破坏连续工具行紧凑行距且插件无法安全消除 | 待 Paseo 允许插件时间线项声明紧凑工具行间距或移除 `type: "plugin"` 固定 16px 外层底距后重评 |
| 2026-12-07 | 默认 `pillStyle: "compact"`、`hideWhenAllDone: false`；仅 `completed` 态 `steps: []` 清空清单；客户端用单一 `2s` 共享轮询同步设置 | 否决默认在胶囊拼标题或完成后自动隐藏（窄屏易裁切且不利回顾）；否决 `running` 空数组清空（防流式半成品闪烁误清）；命令式客户端无原生 `settings.subscribe` | 迁至声明式 `addComposerPillItem`（可在组件内用 `useSettings`）或 SDK 提供命令式 `settings.subscribe` 后重评 |
| 2026-12-08 | 适配 `0.20.0` 原始有界 Popover 画布（固定顶/底栏 + 内部 `<ScrollView>` + 自管边距），暂维持命令式 `addComposerPill` | 否决依赖 `0.19.0` 宿主自动外包滚动与 padding（`0.20.0` 已移除会导致贴边与 440px 截断）；否决在 SDK 升级 PR 中捆绑重写为 `addComposerPillItem`（`addComposerPill` 未弃用，重写需配套短缓存防切 tab 重复翻页） | 启动独立声明式胶囊重构批次（建议 `conversation-notes` → `agy-steps` → `session-stats`）时重评 |
