---
feature: agy-steps
status: active
sdkBaseline: 0.22.1
updated: 2026-12-20
---

# Agy 步骤任务列表 规格契约

## 领域术语与边界

### 核心术语

- **步骤工具识别（`isStepToolName`）与五态快照模型**：仅从 `item.type === "tool_call"` 且 `detail.type === "unknown"` 的记录中识别 `update_steps` / `steps` 及其命名空间前缀变体（按 `:`、`/`、`.`、`__` 分段取末段并将 `-` 与空白折为 `_`，如 `default_api:update_steps`、`mcp__agy__update_steps`、`update-steps`）。输入支持常规对象与 `{` 开头的 JSON 字符串，单次上限 `MAX_STEPS = 64` 且采用全有或全无校验（任一步骤标题折叠连续空白后为空或状态未知则整批返回 `null`）；完整支持 `pending`、`in_progress`（允许多步骤并行进行中）、`done`、`skipped`、`failed` 五态，自动将 `completed→done`、`running`/`in-progress`→`in_progress`、`error→failed` 归一化。
- **流式空数组守卫与失败/取消隔离**：仅 `status === "completed"` 的空数组 `steps: []` 视为**显式清空信号**（清空当前清单并移除输入框胶囊）；`status === "running"` 的空数组以及所有 `failed` / `canceled` 或畸形调用一律返回 `null`，绝不覆盖既有有效快照，且在任何时间线模式下均保留宿主原生工具与错误展示。
- **尾部反向命中即停回填（Reverse Tail Backfill）**：连接匹配会话时从 `canonical` 时间线尾部（`tail` → `before`）倒序扫描，一旦命中最近一次有效步骤快照或 `completed` 态 `steps: []` 清空信号立即终止翻页，既避免遍历长会话全量历史，又防止已被显式清空的旧清单从更早历史轮次复活。
- **时间线三模式与原生行距保护（`TimelineMode`）**：提供 `raw`（默认）、`compact`、`hide` 三模式——默认 `raw` **完全不注册 `addTimelineTransformer`**，以保持 Paseo 原生连续 `tool_call` 工具行的紧凑间距；仅在切换为 `compact`（替换为步骤摘要卡 `agy-steps-update`）或 `hide`（隐藏有效调用）时动态注册转换器，切回 `raw` 立即卸载。

### 职责范围（Scope）

- 纯客户端观察匹配会话的 `canonical` 时间线，在输入框上方以原生 `addComposerPill` 呈现任务进度胶囊，点击打开 Paseo 有界 Popover（compact 呈现为底部面板）展示五态分段进度条、状态统计、可滚动步骤清单与一键导出 Markdown 清单，并在浮层打开期间原位刷新。
- 提供关闭态仍可访问的宿主级原生配置页 `agy-steps-settings`（设置文档 `agy-steps-preferences`，`v1`），保存后约 `2s` 内同步至当前宿主所有已连接客户端，无需重载插件。

### 非目标（Non-Goals）

- 无服务端业务运行时、不注册任何业务 RPC 或 `defineSubscription`（服务端仅同步注册原生设置文档）。
- 不注入外部进程、不修改 provider 或 daemon 配置、不读取本地会话文件或凭据、不写本地磁盘、不连接外部网络。
- 不接管 `todo_write`、`update_task` 等非 `update_steps`/`steps` 工具调用或 Paseo 原生 `type: "todo"` 时间线项。
- 不在 `timelineMode === "raw"` 时挂载空跑时间线转换器，亦不用负垂直外边距 hack 对抗宿主给 `type: "plugin"` 外层容器固定施加的 `16px` 底部段落间距。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts` → `client/runtime.tsx`（受壳开关控制）**：
  - 启动时常驻注册 `stepsTimelineRenderer`（`kind: "agy-steps-update"`, `version: 1`），仅当 `timelineMode !== "raw"` 时注册 `agy-steps-update` 转换器（切换模式时先卸载旧转换器再按需重挂）。
  - 启动单客户端共享的 `2,000ms` 设置轮询（`observePreferences`）、活动会话目录订阅（`paseo.agents.list`）及按会话隔离的 `StepsStore` 与命令式胶囊注册表。
  - 卸载 `stop()` 幂等置 `stopped = true`，停止设置轮询与重连定时器、中止目录 `AbortController`、对全部活跃观察执行 `forget`（释放时间线订阅、移除胶囊并置 store `removed: true`）、注销转换器与渲染器，最后 `await Promise.all([...releases])` 等待在途异步 `release()` 落定并丢弃迟到回调。
- **`client/settings.tsx` + `server/settings.ts`（关闭态常驻可用）**：
  - 遵循 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md)，服务端唯一入口 `server/settings.ts` 仅同步调用 `server.registerSettings(preferences)`，无 `server/index.ts` 与 `server/rpc.ts`。
  - 客户端 `agy-steps-settings` 复用 `kit/client`（`useDraftSettings` + `SettingsStateGate` + `SettingsActionBar`），不包裹嵌套 `ScrollView` 或重复顶层大标题。

### 状态、同步状态机与容量契约

| 契约 / 状态机维度 | 容量与常量参数 | 一致性、回滚与异常恢复语义 |
| --- | --- | --- |
| `agy-steps-preferences` | `scope: "host"`, `version: 1`；轮询间隔 `2,000ms` | `{}` 解析为 `{ pillStyle: "compact", hideWhenAllDone: false, timelineMode: "raw", providerScope: "antigravity" }`；`observePreferences` 以 `reading` 互斥锁串行读取 `settingsRpc.read`，失败时保留上次有效配置并在浮层提供手动重试入口 |
| 会话目录与作用域匹配 | `MAX_AGENTS = 32`，断线重试 `RETRY_MS = 2,000ms` | `providerScope: "antigravity"` 仅匹配 `antigravity` / `agy` 及 `-`、`_`、`/` 前缀派生名（排除 `my-antigravity` 等子串），`"all"` 放行全部；按 `updated_at desc` 跟踪未归档含 `workspaceId` 会话（Map LRU 保活淘汰；跨工作区或 provider 变更先 `forget` 再重建；`knownAgents` 支持切 `providerScope` 即时生效；目录异常统一置会话 `fail` 并延时重连） |
| 尾部回填与实时缓冲合并 | `MAX_READS = 4`，最多 `10` 页 × `100` 条，`MAX_BUFFER = 256` | 订阅时间线并等 `subscription.ready` 后入队（在途重复请求置 `again = true` 串联重拉）；以 `projection: "canonical"` 从 `tail` 向 `before` 反向翻页，命中最新有效快照/清空信号或游标停滞即停；加载期实时有效步骤乐观上屏并入 `buffer`，回填完成后按序仅重放 `seq > highSeq` 的缓冲项防旧分页覆盖新实时步骤（实时流按 `seq > lastSeq` 单调去重） |
| `rewind` / `replacement` 回滚与重试 | 撤回区间 `[retireFromSeq, seq)`，重试 `2,000ms` | `rewind` 在 `loading`、`stepsSeq === null` 或 `stepsSeq` 落入 `[retireFromSeq, seq)` 时以 `keepSteps = true` 失效重拉 canonical 历史，彻底清除已撤销步骤或回退至前序快照（区间外快照免重拉）；`replacement`、`subscription_restored` 与跨 `epoch` 消息同样无闪烁重拉；分页 `error`/`gap`/`staleCursor` 或流错误转入 `fail`，保留旧清单、显示异常胶囊并定时/手动重连 |

### 界面与交互约束

- **胶囊原位更新、五级展示优先级与进度口径**：
  - 仅在 `steps.length > 0` 且非 `hideWhenAllDone && isAllFinished && !error` 时挂载胶囊（同步异常态即使全部完成仍保留告警胶囊）；已挂载胶囊以 `icon|label|title` 组合 `pillKey` 判等，仅在变化时调用 `registration.update()` 原位更新，**严禁销毁重建胶囊或关闭已打开的 Popover**。
  - 胶囊优先级：`同步异常`（`TriangleAlert`，`任务 ${done}/${total} · 异常`）> `存在失败`（`TriangleAlert`，`任务 ${done}/${total} · ${failed} 失败`）> `全部完成`（`SquareCheck`，`compact` 为 `任务 ${done}/${total}`，`progress-and-current` 附 `· 已完成`）> `progress-and-current` 进行中（`ListTodo`，单条按码点截断 `22` 字符，多条并行截断首条 `18` 字符 + ` 等 N 项`）> 默认 `任务 ${done}/${total}`（`ListTodo`）。
  - 胶囊与浮层顶栏分式计数分子仅计 `done`（`${done}/${total}`），底栏百分比与 `isAllFinished` 分子计 `done + skipped`（四舍五入）。
- **Paseo `0.20.0` 有界 Popover 画布、五态视觉与 Markdown 导出**：
  - `TaskListPopover` 根容器采用 `flex: 1, minHeight: 0`、无自绘 `backgroundColor`（继承宿主画布），桌面定宽 `380px`、compact 自适应，自管水平内边距（宽屏 `14px` / compact `16px`）。
  - 纵向固定为三段式：**固定进度顶栏**（状态标题、等宽分式计数、`4px` 五色分段进度条与非零状态计数）+ **内部 `<ScrollView>` 步骤清单**（经 `useSyncExternalStore` 原位刷新 `<StepList />` 及 `minHeight: 44` 的同步/配置重试按钮）+ **固定底栏**（「复制清单」调用 `copyText` 导出 `- [x]` / `- [-] …（进行中）` / `- [ ]` / `- [~] …（已跳过）` / `- [!] …（失败）`，反馈 `1.8s` 成功 / `2.4s` 失败并于卸载清定时器）。
  - `<StepList />` 严格取自 `theme.colors`：`done`（`SquareCheck` 绿标 + 删除线）、`in_progress`（`LoaderCircle` 强调色加粗 + `surface1` 描边底卡 + `进行中`）、`pending`（`Square`）、`skipped`（`ArrowRight` + 删除线 + `已跳过`）、`failed`（`OctagonX` 危险色加粗 + `失败`）。
- **可选时间线折叠摘要卡盒模型**：
  - `StepsTimelineCard` 对齐 Paseo 原生 `tool-call-badge` 水平盒模型（`marginHorizontal: -13`、`8px` 圆角外框、`22×22` 槽位内嵌 `12px` 图标、Web `minHeight: 30` / 非 Web `44`），点击原地展开 `<StepList dense />`（空数组调用显示清空提示）。

### 公开测试接缝（Test Seams）

- **纯协议解析与展示汇总接缝**：通过 `shared/{steps,settings}` 验证 `providerScope` 前缀边界、命名空间工具名、对象/JSON 字符串解析、五态与别名归一化、`running` 空数组守卫、`failed`/`canceled` 过滤、多步骤并行截断、胶囊优先级与五态 Markdown 导出。
- **客户端运行时状态机接缝**：通过 esbuild 内存打包的 `startAgySteps` + 可控 `fakeHost` 验证默认作用域过滤、无步骤零占位、尾部命中即停、加载期实时缓冲合并、胶囊原位刷新、`rewind` 撤回重拉、`replacement` 异常与手动重试、四项偏好动态切换（含转换器动态挂载/卸载）及 `stop()` 迟到回调阻断。
- **有界浮层、时间线折叠卡与配置页接缝**：通过 `TaskListPopover`、`StepsTimelineCard`、`AgyStepsSettings` 与 `contributeSettings` 验证宽屏/compact × 明暗主题渲染、`0.20.0` `flex: 1` + `<ScrollView>` 约束、打开态外部 store 原位刷新、复制与重试交互、折叠卡展开及 `kit/client` 携 `revision` 保存（桌面 `440px` 真实长列表滚动与原生连续工具行紧凑间距在独立预览宿主实测）。

## 核心不变量

- **宿主偏好 `{}` 默认值契约与纯设置服务端边界**：`agy-steps-preferences`（`scope: "host"`, `v1`）对空对象 `{}` 必须解析出 `pillStyle: "compact"`、`hideWhenAllDone: false`、`timelineMode: "raw"`、`providerScope: "antigravity"`；服务端仅同步注册该设置文档，不暴露任何业务 RPC（验证：[steps.test.ts](../tests/steps.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **Provider 前缀作用域隔离与命名空间工具全有或全无解析**：`providerScope: "antigravity"` 仅匹配 `antigravity` / `agy` 及 `-`、`_`、`/` 前缀派生名（拒绝非匹配会话与子串误判），`"all"` 放行全部；仅识别 `update_steps` / `steps` 及其命名空间变体，兼容对象与 JSON 字符串输入及 `completed→done`、`running`/`in-progress`→`in_progress`、`error→failed` 归一化，任一条目空标题、未知状态或 JSON 损坏必须整批返回 `null`（验证：[steps.test.ts](../tests/steps.test.ts)、[runtime.test.ts](../tests/runtime.test.ts)）。
- **失败/取消工具隔离与 `completed` 空数组单向清空守卫**：`failed` / `canceled` 工具调用与 `status === "running"` 的空数组 `steps: []` 必须返回 `null`，严禁覆盖既有有效步骤快照；仅 `status === "completed"` 的 `steps: []` 显式清空清单并移除胶囊，且尾部反向回填命中该清空记录时必须立即终止，绝不回退复活更早轮次的旧步骤（验证：[steps.test.ts](../tests/steps.test.ts)、[runtime.test.ts](../tests/runtime.test.ts)）。
- **多步骤并行统计、胶囊五级优先级与五态 Markdown 导出**：多步骤并行 `in_progress` 须全部纳入统计并在 `progress-and-current` 胶囊中按码点截断首条标题附 `等 N 项`；胶囊严格遵循 `同步异常 > 存在失败 > 全部完成 > 进行中 > 默认进度` 优先级，Markdown 导出固定映射五态复选语法（验证：[steps.test.ts](../tests/steps.test.ts)）。
- **无步骤零占位、尾部命中即停、加载期实时缓冲胜出与原位刷新**：无有效步骤的会话不得创建占位胶囊；尾部回填命中最近一次有效快照即提前停止翻页，加载期间到达的较新实时步骤（`seq > highSeq`）在回填完成后必须保留不被旧分页覆盖；已挂载胶囊在步骤或样式变化时仅经 `registration.update` 原位更新（等值不重复调用），绝不销毁重建打断已打开浮层（验证：[runtime.test.ts](../tests/runtime.test.ts)）。
- **`rewind` / `replacement` 回滚防残留、异常保旧重试与停机迟到回调阻断**：当 `rewind` 撤回区间 `[retireFromSeq, seq)` 覆盖当前步骤序号或发生 `replacement` 时，必须失效重拉 canonical 历史以彻底消除已撤销步骤残留；重拉失败保留旧清单、切换告警胶囊并支持手动重试恢复；插件 `stop()` 释放订阅、胶囊与渲染器后，迟到落定的异步分页结果严禁重新创建胶囊（验证：[runtime.test.ts](../tests/runtime.test.ts)）。
- **默认 `raw` 零时间线转换器、失败调用永不隐藏与动态模式卸载**：默认 `timelineMode: "raw"` 严禁注册 `addTimelineTransformer`；切换至 `compact` / `hide` 时动态注册转换器并在切回 `raw` 时干净卸载，且即使在 `hide` 模式下也严禁隐藏 `failed` / `canceled` 工具调用（验证：[runtime.test.ts](../tests/runtime.test.ts)）。
- **Paseo `0.20.0` 有界 Popover 滚动布局、打开态实时同步与 `kit/client` 乐观锁保存**：`TaskListPopover` 根视图必须采用 `flex: 1`、无自绘背景底色、桌面定宽 `380px` / compact 自适应并内嵌 `<ScrollView>`，打开期间随外部 `StepsStore` 原位刷新且支持复制 Markdown、同步/配置错误重试与会话移除提示；`StepsTimelineCard` 默认折叠可展开；配置页经 `kit/client` 携带 `revision` 保存（验证：[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-12-07 | 采用纯客户端订阅活跃会话目录与 `canonical` 时间线（尾部命中即停 + 实时缓冲合并），服务端仅同步注册原生设置（零业务 RPC、零磁盘 IO） | 否决服务端拦截缓存或读取宿主机本地会话日志：`update_steps` 已随 `canonical` 时间线完整实时下发，纯客户端零侵入、无双端状态漂移且天然支持多客户端连接 | 若上游不再经 `canonical` 时间线暴露 `update_steps` 参数或需跨归档会话持久化索引时重评 |
| 2026-12-07 | 默认 `timelineMode: "raw"` **不注册时间线转换器**，仅在用户切至 `compact`（对齐原生 `marginHorizontal: -13`、`8px` 圆角与 `22×22` 槽位 `12px` 图标）或 `hide` 时动态注册 | 否决默认开启 `compact` 折叠摘要行：预览宿主两轮视觉实测证实，即使卡片水平盒模型已对齐原生 `tool-call-badge`，Paseo `0.19.0`/`0.20.0`（`0.22.1` 复核仍未开放）仍对所有 `type: "plugin"` 外层容器及紧邻前一条 `Thinking` 容器强加 `padding-bottom: 16px` 且不纳入原生轮次连续工具折叠组，破坏连续工具行紧凑间距 | 待 Paseo SDK 允许 `PluginTimelineItem` 声明紧凑工具行间距或参与原生连续工具分组后重评 |
| 2026-12-07 | 默认胶囊设为 `pillStyle: "compact"`（`任务 2/5`）与 `hideWhenAllDone: false`；仅 `completed` 态 `steps: []` 清空清单；单客户端共享 `2s` 轮询同步设置 | 否决默认在胶囊拼接步骤标题（390px 窄屏多胶囊易挤压截断）、否决完成后默认自动隐藏（不利于事后回顾与导出 Markdown）、否决 `running` 空数组清空（防流式半包误清）；命令式客户端无原生 `settings.subscribe` | 迁至声明式 `addComposerPillItem`（组件内直调 `useSettings`）或 SDK 公开命令式 `settings.subscribe` 后移除 `2s` 轮询 |
| 2026-12-07 | `feature.json` 采用三维度受控标签 `["对话展示", "Antigravity", "输入框胶囊"]` 与单行用户视角句号结尾简介 | 否决早期自由拆词孤儿标签与裸露内部协议名的简介：碎片化标签结合旧版全文子串筛选易误命中，三维度受控词表支持壳层按生态/领域/入口精确筛选 | 默认 `providerScope` 未来若扩为全生态通用时，同步评估将生态标签调整为 `通用` |
| 2026-12-08 | 适配 Paseo `0.20.0` 原始有界 Popover 画布（固定进度顶栏 + 内部 `<ScrollView>` + 固定复制底栏 + 自管 `14px`/`16px` 水平内边距），暂保留命令式 `addComposerPill` | 否决沿用 `0.19.0` 无 `<ScrollView>` 布局（`0.20.0` PR #12088 移除宿主外层 `12px` padding 与默认滚动后，11 步长清单会在桌面 `440px` 边界截断底栏）；否决在 SDK 升级 PR 中捆绑重写为 `addComposerPillItem`（`addComposerPill` 未弃用，独立分批迁移更稳妥） | 启动声明式胶囊减负批次（建议按 `conversation-notes` → `agy-steps` → `session-stats` 顺序）时迁至 `addComposerPillItem` + 短时切页缓存，消除后台 `32` 会话目录订阅与上限 |
