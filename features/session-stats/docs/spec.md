---
feature: session-stats
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# 会话统计 规格契约

## 领域术语与边界

### 核心术语

- **七项会话统计指标（全历史计数 vs 在线性能观测）**：

| 指标（字段） | 聚合维度 | 精确计算口径与去重/计时边界 |
| --- | --- | --- |
| 轮数（`rounds`） | 全历史累计 | `user_message` 总数，按 `messageId` 与 `clientMessageId` 跨标识联合去重（有界 `4,096` 标识集） |
| 步数（`steps`） | 全历史累计 | 按 `turnId` 与新用户消息重置相位的事件推导步数（非供应商 API 请求数）：工具批次前后的连续非空 `assistant_message` / `reasoning` 段计一步，无前置文本的工具批次亦计一步；已见 `callId` 的后续终态更新不切分模型段 |
| 工具调用次数（`tools`） | 全历史累计 | `tool_call` 按 `callId` 去重总数（有界 `4,096` 标识集），含 `running`、`completed`、`failed` 与 `canceled` |
| 模型用时（`modelMs`） | 在线观测累计 | 仅统计本客户端在线观察到 `turn_started` 起点的轮次单调时钟（`Math.floor(performance.now())`）墙钟耗时，扣除并行工具执行区间的**并集**与 `permission_requested` → `permission_resolved` 权限等待时间 |
| 工具调用用时（`toolMs`） | 在线观测累计 | 仅对观察到 `status === "running"` 起点的调用逐个独立累加至非 `running` 终态（并行工具分别计时，合计可超会话墙钟时间）；轮次结束（`turn_completed` / `turn_failed` / `turn_canceled` 或新 `turn_started`）时兜底结算在途调用 |
| 首 token 平均（`ttftMs`） | 在线样本算术平均 | 各可观测模型段从段起点（`turn_started`，或全部在途工具与权限等待清空后的 `resume`）到首个非空文本或推理块耗时的**算术平均**（单块输出段亦计入 TTFT） |
| 输出平均速度（`averageTps`） | 在线时间加权平均 | 全部可测多块输出段（`last > first`，含段首块估算 token）的「总估算输出 token ÷ 各段首末块总解码时长」；单块或同毫秒段无解码时长整段不计入速度样本，绝不对各段 TPS 取算术平均 |

- **字符类启发式 Token 估算（`estimateTokens`）**：按 Unicode 码点遍历非空 `assistant_message` 与 `reasoning` 文本（不含工具参数与用户消息）：中日韩脚本（`Han` / `Hiragana` / `Katakana` / `Hangul`）按 `1 token/字符`、其余码点按 `0.25`（`1/4`）`token/字符` 保留小数累加；耗时与速度展示均保留 `≈` 前缀（`< 100 tok/s` 保留 1 位小数，`>= 100` 取整；秒保留 1 位小数）。
- **首块基线滚动即时速度（`instantTps`）**：仅在活跃模型段且 `last > first`、`elapsed >= 100ms` 时计算；以段首块为时间基线（首块 token 不计入增量样本，同毫秒突发合批，最多保留 `5,000ms` 窗口样本），按 `start = Math.max(segment.first, now - windowMs)`（`1 / 3 / 5s` 可选，默认 `3s`）与客户端单一 `250ms` 定时器动态刷新，停顿时平滑衰减至 `0`（`≈ 0.0 tok/s`），工具执行、权限等待或轮次空闲时置 `null`（胶囊回退显示「会话统计」）。
- **结构化计数信号（`CountInput`）与部分计数标记（`partial`）**：历史分页与加载期实时缓冲（上限 `4,096` 条）仅保留消息/工具标识与结构类型，零聊天正文与工具参数；当历史尚有更早页但游标无法前进（缺失/跨 `epoch`/`seq` 停滞）、实时事件缺去重序号 `seq` 或超出 `4,096` 缓冲上限时置 `partial: true`，在轮步数与工具次数后标注 `（部分）`。

### 职责范围（Scope）

- 纯客户端跨所有 Provider 订阅最近更新的活跃会话目录与时间线，在聊天输入框上方注册单会话单胶囊（`addComposerPill`），实时外显即时输出速度并在紧凑 Popover / compact 底部面板展示轮步数与五项可选指标。
- 提供宿主级显示与采样窗口配置 `session-stats-preferences`，支持功能关闭态预先配置及同一宿主所有已连接客户端约 `2s` 内免重载同步生效。

### 非目标（Non-Goals）

- 不设服务端业务运行时、不注册业务 RPC 或 `defineSubscription`、不注入 Pi 扩展或会话预加载脚本、不读取供应商本地会话文件或凭据、不持久化任何统计结果或对话内容。
- 绝不从历史消息时间戳反推或臆测模型/工具耗时、TTFT 与 TPS；中途接入正在执行的轮次时不捏造半程计时，等待下一轮 `turn_started` 开始采集。
- 不向输入框胶囊拼接轮次、耗时等多项长文本（避免挤压宿主单行不可换行的胶囊栏），亦不在 Popover 内堆叠统计口径说明、嵌套卡片边框或 `—` 占位符。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts` → `client/runtime.tsx`（受壳开关控制）**：
  - 订阅 `client.paseo.agents.list({ scope: "active", sort: [{ key: "updated_at", direction: "desc" }], page: { limit: 32 }, subscribe: {}, signal })`，以 `Map` 按活跃更新维护最多 `32` 个未归档且含 `workspaceId` 会话的 LRU 观察池（工作区迁移时销毁旧胶囊并在新工作区重绑，归档/删除或滑出 `32` 上限时调用 `forget` 释放订阅并移除胶囊；目录快照重放时对存量会话重挂刷新）。
  - 对每个观察会话先建立 `agent.timeline.subscribe`，待 `subscription.ready` 后经 `pump()`（全局最多 `4` 路并发，每页 `100` 条，`projection: "canonical"`，在途重入置 `again = true` 串行续拉）从 `tail` 向 `before` 完整回溯可用历史，按最旧页优先重放后按 `seq > highSeq` 合并加载期 `buffer`。
  - 实时流对带 `seq` 的 `timeline` 事件按 `seq <= lastSeq` 拦截重放块；遇 `replacement`、`subscription_restored` 或流/分页 `epoch` 变化时调用 `invalidate` 清空计数与性能样本并递增 `generation` 重拉；遇流 `error`、分页缺口（`gap` / `staleCursor`）、响应异常或目录断线时调用 `fail`（保留既有计数、置 `status: "error"` 与 `partial: true`、胶囊显示「统计不可用」、清空性能样本，`2,000ms` 后自动重试）。
  - `stop()` 幂等置 `stopped = true`，清理 `250ms` 统计刷新定时器、`2s` 配置轮询、目录与各会话重试定时器，移除全部胶囊并 `await Promise.all([...releases])` 等待所有订阅释放落定。
- **`client/settings.tsx` + `server/settings.ts`（关闭态仍始终可用）**：
  - 遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md) 与 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md)，服务端仅 `server/settings.ts` 同步调用 `server.registerSettings(preferences)`，无 `server/rpc.ts` 与 `server/index.ts`。
  - 配置页 `session-stats-settings` 复用 `kit/client`（`useDraftSettings` + `SettingsStateGate` + `SettingsActionBar`），不重复渲染顶层同名 `SettingsSection`，承载全部统计口径与数据范围说明。

### 状态与配置同步契约

| 状态载体 | 作用域与 Schema | 同步机制与容错边界 |
| --- | --- | --- |
| `session-stats-preferences`（`defineSettings`） | 宿主级（`scope: "host"`, `v1`）；`{}` 解析为：`showCounts: true`、`visibleMetrics` 五项全开（无重复，`<= 5`）、`missingValues: "hide"`、`instantWindowSeconds: 3`（`1 \| 3 \| 5`） | `observePreferences` 以**每客户端单通道 `2,000ms` 串行轮询** `settingsRpc("session-stats-preferences").read`（在途不重叠，所有胶囊与已开弹窗共享同一 `PreferencesStore`）；切换 `1/3/5s` 窗口即时重算 `instantTps` 且不重置累计值或加权平均 TPS；读取/校验失败保留上次有效值（首次失败保默认值）并置错误供弹窗一键重试 |
| 会话统计内存态（`StatsStore`） | 每观察会话独立内存快照（`Counts + Measurements + status/partial/warning`） | 仅驻留客户端内存（`JSON.stringify` 相等时跳过通知防无效重绘）；去重标识集与加载缓冲均严控 `4,096` 上限，绝不落盘或保留聊天文本 |

### 界面与交互约束

- **Popover 原始有界画布紧凑排版（`0.20.0`）**：根容器在宽屏固定 `width: 320`（compact 自适应底部面板）、`flex: 1, minHeight: 0`，**不设内层卡片背景、圆角或外框**；采用固定发丝线底边顶栏（左侧 `Gauge` 图标 +「会话统计」，右侧可选 `X 轮 Y 步` 等宽数字）+ 自管边距（`padX = compact ? 16 : 14`）内部 `<ScrollView>` 指标行结构。
- **缺失样本、已知零值与错误恢复**：`loading` 期间 `tools` 视同未就绪而不误显 `0 次`；无样本指标在 `"hide"` 下隐藏、在 `"label"` 下显示灰字「未采集」（严禁附加伪单位 `秒` 或 `tok/s`），而已知零值（`0 次`、`≈ 0.0 秒`、`≈ 0.0 tok/s`）正常展示；指标全关显示「未选择统计指标」，已开指标均无样本显示「等待采集」；统计或配置失败渲染 `minHeight: 44` 短重试按钮，不透出底层传输栈细节。

### 公开测试接缝（Test Seams）

- **纯统计算法与采样窗口接缝**：通过 `createCounter`、`estimateTokens`、`createMeasurements` 与 `createStatsStore` 验证跨标识去重、步数相位推导、Unicode 码点分数 token、时间加权平均 TPS、并行工具区间并集扣除与独立累加、权限等待扣除、单块与中途接入防伪造及 `1/3/5s` 窗口动态切换与停顿衰减。
- **客户端运行时与共享偏好状态机接缝**：通过 esbuild 内存编译客户端模块配合 `fakeHost` 受控 Promise 与虚拟定时器，驱动目录订阅、`32` 会话上限、`4` 并发全量历史反向回填、序号去重、`replacement` / `subscription_restored`、自动/手动重试、单通道设置共享读取与停机迟到回调隔离。
- **UI 矩阵与配置草稿接缝**：通过 `react-test-renderer` 遍历宽屏/compact × 明/暗主题四象限 Popover 结构及 `kit/client` 表单修订冲突恢复（真实有界 Popover 像素边距与底部面板定位在独立预览宿主 `~/.paseo-zeonest-preview` 验收）。

## 核心不变量

- **零业务 RPC、零会话正文驻留与配置关闭态自治**：服务端仅同步注册 `session-stats-preferences`，不开启业务 RPC、订阅或文件读取；客户端历史回填与实时缓冲仅提取结构化标识信号（`CountInput`），严禁保留聊天文本或工具参数；配置页通过 `kit/client` 锁定原始 `revision`、阻止重复提交并在远端变更或保存冲突时保留草稿（验证：[settings.test.tsx](../tests/settings.test.tsx)、[runtime.test.ts](../tests/runtime.test.ts)）。
- **事件推导步数相位稳定与跨标识幂等去重**：轮数按 `messageId` / `clientMessageId` 联合去重，工具次数按 `callId` 去重（含失败与取消）；步数严格按「工具批次前后的连续非空文本/推理段 + 无前置文本的工具批次」计数，流式分块或已见 `callId` 的后续终态更新严禁虚增步数或工具次数（验证：[statistics.test.ts](../tests/statistics.test.ts)）。
- **在线起点单调计时、模型用时并集扣除与并行工具独立结算**：所有耗时与速度仅采集本客户端在线观察到 `turn_started` 起点的轮次（中途接入轮次、非当前 `turnId` 事件及未观察到 `running` 起点的工具终态严禁捏造耗时）；`modelMs` 必须扣除并行工具执行区间并集与权限等待区间，`toolMs` 按各并行调用独立累加并在轮次完成/失败/取消时一次性结算在途调用（验证：[statistics.test.ts](../tests/statistics.test.ts)）。
- **时间加权平均 TPS 与单块无时长样本剔除**：`averageTps` 必须按全部可测多块输出段（`last > first`，包含段首块估算 token）的「总估算输出 token ÷ 首末块总解码时长」计算，严禁对各段速率取算术平均；单块输出段仅计入 `ttftMs` 算术平均，整段不计入速度样本（验证：[statistics.test.ts](../tests/statistics.test.ts)）。
- **首块基线即时速度多窗口无损切换与停顿衰减归零**：`instantTps` 以段首块为时间基线（预热 `>= 100ms`），动态切换 `1 / 3 / 5s` 采样窗口必须复用近期样本且绝不重置累计值或 `averageTps`；输出停顿时随 `250ms` 刷新平滑衰减至 `0`，进入工具执行、权限等待或轮次结束时清空为 `null` 并回退胶囊文案为「会话统计」（验证：[statistics.test.ts](../tests/statistics.test.ts)、[preferences.test.ts](../tests/preferences.test.ts)、[runtime.test.ts](../tests/runtime.test.ts)）。
- **订阅先行全量反向回填、序号去重与不完整计数显式标注**：必须先建立时间线订阅暂存实时信号（有界 `4,096` 条），待 `subscription.ready` 后按 `100` 条/页完整反向拉取 `canonical` 历史（不截断 `2,000` 条）并按最旧页优先重放；按 `seq` 过滤与历史重叠的缓冲信号及重放流分块，遇游标停滞、事件缺失 `seq` 或缓冲溢出时必须标记 `partial: true`（「（部分）」），绝不伪装完整总数（验证：[runtime.test.ts](../tests/runtime.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **断线/替换零臆测清空与自动/手动恢复闭环**：遇 `replacement`、`subscription_restored` 或 `epoch` 变化时立即清空计数与性能样本重新回填；遇历史读取失败、`gap` / `staleCursor`、时间线 `error` 或目录断线时保留既有计数、置 `status: "error"` 与 `partial: true`（胶囊显示「统计不可用」）、立即清空性能样本并在 `2,000ms` 后自动重试（弹窗同时提供手动重试）（验证：[runtime.test.ts](../tests/runtime.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **有界会话池、客户端单通道配置共享与停机迟到隔离**：观察池严控最近活跃 `32` 个未归档会话（LRU 淘汰，工作区迁移仅重绑该胶囊，归档/删除立即释放）与 `4` 路历史读取并发；显示偏好按每客户端 `2,000ms` 单通道串行读取并跨全部胶囊共享；旧订阅/旧请求与 `stop()` 后的迟到异步结果必须被双世代守卫拦截并等待 `release()` 全部完成（验证：[runtime.test.ts](../tests/runtime.test.ts)、[preferences.test.ts](../tests/preferences.test.ts)）。
- **无内层卡片有界 Popover、零值保真与无伪单位缺失态**：Popover 适配 `0.20.0` 有界画布（宽屏 `width: 320`、固定顶栏 + 自管边距 `<ScrollView>`），严禁渲染内嵌卡片边框/底色、口径说明或底层错误详情；未知指标默认隐藏、`"label"` 模式仅显示无单位「未采集」，而已知零值（`0 次`、`≈ 0.0 秒`、`≈ 0.0 tok/s`）必须正常展示，偏好更新须原位刷新已开弹窗（验证：[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-16 | 采用跨 Provider 通用客户端时间线事件观测、Unicode 字符类启发式 token 估算（标注 `≈`）与时间加权平均 TPS，性能指标仅采集当前连接可观测轮次 | 经交互问答否决「仅限 Pi 注入会话内观察器」（重且既有进程需重开，丧失多 Provider 通用性）与「仅展示原生精确字段」（`@getpaseo/protocol` `0.15.4` → `0.20.0` 流式 `timeline` 事件始终无逐块 token 数与底层解码计时，会导致 TPS/TTFT 常年缺失）；否决从历史消息时间戳反推耗时或对各段 TPS 取算术平均（含空闲/传输噪声且短段极值严重扭曲均值） | 待 Paseo 协议在流式输出事件公开逐块精确 token 计数与服务端模型解码计时后重评精确数据源 |
| 2026-11-16 | 每会话固定单枚短胶囊（仅即时速度或「会话统计」），Popover 去除内层卡片与口径说明、未知项默认隐藏（可选无单位「未采集」），口径外置至宿主级配置页并按每客户端 `2s` 单通道共享轮询同步 | 否决向胶囊追加多项指标（宿主胶囊栏单行不换行不横滑，多文本会挤压相邻胶囊）；否决首版弹窗内嵌卡片、大留白、口径说明小字与 `—` 横杠占位（用户实测反馈臃肿丑陋）；否决按会话各自轮询设置 RPC（32 会话会放大 32 倍无效请求） | 无 |
| 2026-12-04 | 配置页迁移至 `kit/client`（`useDraftSettings` + `SettingsStateGate` + `SettingsActionBar`）并移除与壳重复的顶层标题 | 否决继续维护手写设置草稿状态机：统一常态非破坏性恢复默认（仅改草稿）、放弃修改、远端 revision 冲突保护及 `save(): Promise<boolean>` 返回值校验 | 无 |
| 2026-12-08 | Popover 适配 Paseo `0.20.0` 原始有界画布（固定顶栏 + 自管边距 + 内部 `<ScrollView>`，宽屏 `320px`），暂保留命令式 `addComposerPill` 后台目录观测架构 | 否决继续依赖 `0.19.0` 宿主 Popover 默认外层 padding 与滚动（`0.20.0` PR #12088 移除后会导致贴边与 `440px` 高度溢出裁切）；暂缓在 SDK 升级中重写为仅挂载当前可见标签页的声明式 `addComposerPillItem`（切走标签页即卸载断开时间线会丢失后台在途轮次起点与近期流式块时间戳，切回时本轮计时与即时速度失真） | 后续若配合外部 store 切走宽限期保活策略迁移至 `addComposerPillItem`，可消除 `32` 会话目录上限与 `2s` 设置轮询（改为组件内 `useSettings`） |
