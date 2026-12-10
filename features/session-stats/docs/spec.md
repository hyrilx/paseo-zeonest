---
feature: session-stats
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# 会话统计 规格契约

## 领域术语与边界

### 核心术语

- **双轨统计模型（历史计数 + 在线观测性能）**：
  - **历史计数（`Counts`）**：分页回填宿主可访问的全部 canonical 历史并合并实时事件，按身份去重累计**轮数**（`user_message` 按 `messageId`/`clientMessageId`）、**步数**（`phase: "none"|"model"|"tools"` 状态机推导的模型段或无前置文本的纯工具批次，**非供应商 API 请求数**）与**工具调用次数**（`tool_call` 按 `callId` 去重，含失败/取消）。
  - **在线性能观测（`Measurements`）**：仅基于本客户端单调时钟（`performance.now()`）对**已观察到起点**的活跃轮次与调用实时采样，输出**模型用时**（轮次墙钟扣除并行工具区间与权限等待区间的并集）、**工具调用用时**（各已见 `running` 起点调用分别累加，并行可超墙钟）、**首 token 平均用时（TTFT）**（每可观测模型段起止算术平均）、**输出平均速度（时间加权 TPS）**（可测段总估算输出 token ÷ 总解码时长）及胶囊外显的**即时输出速度**。
- **启发式 Token 估算与 `≈` 标记**：按 Unicode 码点将中日韩字符（Han/Hiragana/Katakana/Hangul）计为 `1` token、其余码点（含代理对）计为 `0.25` token，仅计 `assistant_message` 与 `reasoning` 正文、不计工具参数；所有用时与速度均保留 `≈` 标记以明示客户端观测与估算属性。
- **「（部分）」完整性标记（`partial: true`）**：当历史分页游标缺失/停滞/跨 epoch 中止、回填期实时缓冲超过 `4,096` 条发生淘汰、实时事件缺少去重 `seq`，或发生订阅/读取/目录失败保留既有计数时，显式标注「（部分）」，绝不把不完整计数伪装成准确总数。

### 职责范围（Scope）

- 面向全生态会话在聊天输入框上方提供单一常驻统计胶囊（输出期显示近 `1`/`3`/`5` 秒动态即时速度，空闲或执行工具时显示「会话统计」，读取异常显示「统计不可用」），点击展开紧凑原生 Popover 呈现所选指标。
- 提供 host 级显示配置页（`session-stats-preferences`），控制各指标显示、缺失样本展示策略（默认隐藏或显示「未采集」）及即时速度采样窗口，配置关闭态仍可访问。

### 非目标（Non-Goals）

- 不注入 Pi 扩展或供应商专属钩子，不读取本地供应商会话文件或凭据，不请求外部第三方服务。
- 不持久化统计结果或聊天正文/工具参数（实时缓冲仅存轻量 `CountInput` 结构化标识）。
- 不从历史消息时间戳反推耗时或速度，不为中途接入轮次或单块输出段编造解码时长，不对各段 TPS 取算术平均。
- 不在 Popover 内塞入内层卡片、口径长文或 `—` 占位符（口径与估算范围固定收口于配置页）。

## 运行端与宿主契约

### 分端入口与生命周期

- **`server/settings.ts`（唯一服务端入口，关闭态常驻）**：同步调用 `server.registerSettings(preferences)` 注册 `session-stats-preferences`，无 `server/index.ts` 与 `server/rpc.ts`。
- **`client/settings.tsx`（关闭态常驻）**：导出配置页 `session-stats-settings`，复用 `kit/client`（`useDraftSettings`、`SettingsStateGate`、`SettingsActionBar`），下方保留口径与估算范围说明卡。
- **`client/index.ts` + `client/runtime.tsx`（启用后运行）**：建立活动会话目录订阅、客户端级单实例共享配置轮询器与单一全局 `250ms` 即时速度刷新定时器，按会话管理命令式 `addComposerPill` 注册与外部 `StatsStore`。cleanup 幂等清理全部定时器、订阅与胶囊，向已开弹窗写入移除提示，并 `await Promise.all([...releases])` 等待异步句柄释放且阻断一切迟到回调。

### 并发、缓存、配置同步与协议边界

| 机制 / 常量 | 精确约束与运行语义 |
| --- | --- |
| 活动会话与历史并发 | 订阅最近更新的 `MAX_AGENTS = 32` 个未归档含工作区活跃会话（LRU 维护，超限淘汰最早项，跨工作区迁移先移除再重建）；历史回填严格先等 `subscription.ready` 再入队，`MAX_READS = 4` 并发，按 `PAGE_SIZE = 100`、`projection: "canonical"` 从 `tail` 向前翻完**全部可访问历史（无页数截断）**，最后逆序按旧到新回放计数 |
| 去重与缓冲上限 | 身份 Set（`users` / `tools`）各上限 `MAX_IDENTITIES = 4,096` FIFO；回填期实时计数缓冲上限 `MAX_BUFFER = 4,096`（溢出淘汰最老项并标 `partial = true`）；回填后按 `seq <= countSeq` 去重合并，实时流按 `lastSeq` 去重 |
| 性能采样边界 | 单块段（`last === first`）计入 TTFT 但整段不计入 `averageTps` / `instantTps`；即时速度首块仅作时间基线（`tokens: 0`），同毫秒突发块合并，保留近 `5,000ms` 样本支持 `1`/`3`/`5` 秒无损切窗且不影响 `averageTps`，须满足 `elapsed >= 100ms` 才输出，停顿按 `250ms` 节拍衰减至 `0` |
| 重连、替换与失败重试 | `replacement`、`subscription_restored`、跨 `epoch` 消息或目录重放 `snapshot` 触发 `invalidate`（清空性能样本、重置计数并重拉），**保持原胶囊注册不重建**；失败保留已有计数、清空性能样本、标记 `partial = true` 并于 `2,000ms` 后自动重试（目录错误统一 `2,000ms` 重连）；**`0.20.0` 新增的不变 `epoch` `rewind` 事件目前尚未监听**（待后续按需补齐） |
| 客户端共享设置轮询 | `client/preferences.ts` 以 `2,000ms` 串行轮询（`reading` 防重叠锁 + `finally` 调度下一轮）调用 `settingsRpc("session-stats-preferences").read`，全客户端所有胶囊共享单一结果，**绝不按会话轮询**；读取失败保留上次有效值（首次失败回退默认）并展示简短重试入口 |
| 宿主设置与 `0.20.0` SDK 核验 | `session-stats-preferences`（`scope: "host"`, `version: 1`），`{}` 解析为全部指标开启、`missingBehavior: "hide"`、`instantWindowSeconds: 3`；经核查 `@getpaseo/protocol@0.20.0`，时间线流仍无逐模型请求精确解码时长与逐块 token 数（`turn_completed.usage` 仅轮次级可选汇总），客户端启发式估算与 `≈` 标记仍为必需 |

### 界面与交互约束

- **胶囊状态展示规则**：
  - 模型活跃输出且满足 `elapsed >= 100ms` 时展示 `≈ X.X tok/s`（`>= 100` 取整）；停顿按 `250ms` 节拍衰减至 `≈ 0.0 tok/s`。
  - 进入工具执行、权限等待或空闲无样本时回退显示「会话统计」；订阅或读取异常时显示「统计不可用」。
- **Popover 画布适配（Paseo `0.20.0`）**：
  - `client/details.tsx` 外层 `flex: 1, minHeight: 0`（桌面宽 `320px`、compact 自适应），顶部标题栏与 `1px` 分隔线固定不滚，主体置于 `@getpaseo/plugin/client/ui` `<ScrollView>` 内自管内边距，不叠内层卡片、不塞口径说明、不泄漏内部传输错误文本。
  - 重试按钮满足 `minHeight: 44`；全指标关闭提示「未选择统计指标」，已启指标均无样本提示「等待采集」，`missingBehavior: "show"` 时缺失项显示「未采集」（不附单位），已知零值（如 `0 次`、`≈ 0.0 秒`）始终正常显示。

### 公开测试接缝（Test Seams）

- **纯统计与时钟状态机接缝**：经 `createCounter`、`estimateTokens`、`createMeasurements`、`createStatsStore` 验证 7 项指标口径、并行工具与权限等待并集扣减、单块段、动态窗口衰减与跨轮隔离。
- **运行时目录、分页、重连与共享设置接缝**：经 `startSessionStats`（注入 `tests/fixtures/host.ts` 可控时钟/目录/时间线桩）与 `observePreferences` 验证 25 页全历史回填、先订阅后读取、32 会话/4 并发上限、代际防污染、2s 共享轮询防重叠与停机异步释放。
- **Popover 与配置页接缝**：经 `SessionStatsDetails`、`SessionStatsSettings` 与 `server/settings.ts` 验证双端双主题、`<ScrollView>`、实时偏好同步与 `kit/client` 冲突保护（真实宿主排版、触摸与滚动由独立预览宿主验收）。

## 核心不变量

- **计数去重、阶段步数与 Unicode 码点估算**：用户轮数按 `messageId`/`clientMessageId` 去重，工具次数按 `callId` 去重含失败/取消，连续模型文本与推理合为 1 步且纯工具批次计 1 步；token 估算按 Unicode 码点将 CJK 计 `1`、其余（含 emoji 代理对）计 `0.25`（验证：[statistics.test.ts](../tests/statistics.test.ts)）。
- **并集扣减、时间加权 TPS 与不伪造缺失样本**：模型用时必须从轮次墙钟中扣除并行工具与权限等待的区间并集，工具用时对已观测 `running` 起点的调用独立累加；`averageTps` 恒为总估算 token ÷ 总解码时长（绝非各段算术平均）；中途接入与单块段不编造样本；失败/取消仅结算一次且屏蔽异轮与迟到终态（验证：[statistics.test.ts](../tests/statistics.test.ts)）。
- **动态即时窗口与零值/缺失区分**：即时速度按 `1`/`3`/`5` 秒滑动衰减至 `0`，工具执行或空闲清零回退胶囊标题，动态切窗保留 5s 样本且不改变 `averageTps`；格式化严格区分已知 `0` 值与无样本 `null`（验证：[statistics.test.ts](../tests/statistics.test.ts)）。
- **完整 canonical 回填、先订阅去重与「部分」显式标注**：回填全量可访问历史（覆盖超 `2,000` 条多页场景不截断），先订阅后拉取并按 `seq` 去重合并；游标停滞或事件缺 `seq` 必须显式标记 `partial = true`（验证：[runtime.test.ts](../tests/runtime.test.ts)）。
- **重连清空样本保活胶囊、有界并发与彻底释放**：`replacement` / 重连 / 失败清空性能样本且不重建胶囊，经 `generation`/`observation` 阻断迟到响应并 `2s` 自动/手动重试；严格约束 `32` 活跃会话上限、`4` 路并发读与跨工作区仅重建目标胶囊；cleanup 释放全部资源并丢弃停机后迟到目录结果（验证：[runtime.test.ts](../tests/runtime.test.ts)）。
- **单客户端 2 秒共享配置轮询与串行防重叠**：多胶囊共享同一 `2s` 设置读取器，读取请求绝不并发重叠，失败保留旧值或默认值，卸载后阻断迟到配置结果（验证：[preferences.test.ts](../tests/preferences.test.ts)）。
- **原生 host 配置自治、`kit/client` 冲突保护与 0.20.0 紧凑 Popover**：关闭态配置仍可注册读写，配置页复用 `kit/client` 保障原 revision 保存、远端冲突保留草稿与非破坏性恢复默认；Popover 适配双端明暗主题与 `<ScrollView>`，无内层卡片/口径文案/内部错误泄漏，实时响应配置变更（验证：[settings.test.tsx](../tests/settings.test.tsx)、[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-16 | 纯客户端事件单调时钟观测 + 启发式码点估算（标注 `≈`）+ 时间加权平均 TPS + 完整 canonical 历史回填 | 否决注入 Pi 扩展或读取供应商会话文件（破坏通用性与零文件访问）；否决用历史时间戳反推用时（含休眠/工具等待严重失真）；否决各段 TPS 算术平均（短段极端值扭曲均值）；否决硬截断前 `2,000` 条冒充完整总数 | 待 Paseo SDK 在跨供应商时间线流提供逐模型请求精确解码耗时与逐块 token 数，或提供服务端聚合计数接口后重评 |
| 2026-11-16 | Popover 收口为纯紧凑数据视图（默认隐藏缺失项，口径说明放配置页），并以客户端级 `2s` 串行轮询共享 host 设置 | 否决初版宽弹窗塞口径说明与 `—` 占位（视觉臃肿）；否决按会话独立轮询设置（放大 RPC 负载）；命令式客户端运行时无原生 `settings.subscribe` 接口 | 待迁至声明式 `addComposerPillItem`（可在组件内用 `useSettings`）或 SDK 开放命令式 `settings.subscribe` 后重评 |
| 2026-12-04 | 配置页迁移复用 `kit/client` 并移除重复顶层标题 | 否决维护子功能独有草稿/冲突手写状态机 | 无（遵循 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md)） |
| 2026-12-08 | 适配 `0.20.0` 原始有界 Popover 画布（宽 `320px`、固定顶栏、内部 `<ScrollView>`），暂维持命令式 `addComposerPill` | 否决在 `0.20.0` 升级中直接迁为 `addComposerPillItem`：按可见 tab 挂载/卸载会在切换会话时立即断开 timeline 订阅，导致活跃轮次丢失观测起点与即时速度归零，需独立设计外部 store 的退订宽限期（grace period） | 启动声明式胶囊重构并配套 15–30s 退订宽限期设计时重评（同时可消除 32 会话上限与 2s 设置轮询，并顺手补齐 `rewind` 事件监听） |
