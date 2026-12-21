---
feature: session-stats
status: active
sdkBaseline: 0.22.1
updated: 2026-12-21
---

# 会话洞察 规格契约

## 领域术语与边界

### 核心术语

- **功能标识与展示名**：目录、功能 ID（`session-stats`）、设置文档 ID（`session-stats-preferences`）与设置页 ID（`session-stats-settings`）保持不变以延续既有开关与配置；对外展示名称统一为「会话洞察」。
- **轮次稳定身份（`turnKey`）与合并口径**：
  - 身份优先级：① 非空 `turnId`（`turn:<turnId>`）→ ② canonical 用户消息标识（`user:<messageId|clientMessageId>`）→ ③ 同 `epoch` 内轮次首条记录锚点（`epoch:<epoch>:seq:<turnStartSeq>`，绝不用 footer 末行序号作键）。临时在途键在对账时归并入规范键。
  - `observed` / `native` / `fused` 字段级合并：实时观测保留 `modelMs`、`toolWallMs`、`permissionMs`、`ttftSumMs`/`ttftCount`、`decodeTokens`/`decodeMs` 与工具明细；原生 `turnMetrics` 补充缺失项并独立存储 `nativeSpeedTps`、`nativeModelMs`、`nativeToolMs`、`nativeOutputTokens`、`nativeCachePercent`、`nativeCostUsd`、`nativeSteps`，绝不覆写已观测值；跨 `epoch` 无法可靠映射时保留原实测记录、不重复累加并置 `partial: true`。
- **双源融合与三级精度（`exact` / `calibrated` / `estimated`）**：
  - **分级 Token 估算与同口径在线校准**：CJK（`Han`/`Hiragana`/`Katakana`/`Hangul`）`0.68`、ASCII 字母 `0.25`、数字 `0.38`、代码标点与运算符 `0.42`、空白 `0.18`、其余 Unicode `0.55`。仅在**完整观测、无工具调用（`toolCount === 0`）**且具备精确整轮 `exactOutputTokens`（≥ 20）与整轮估算 `fullEstimatedTokens`（≥ 20）的轮次上，以同口径比值 `exactOutputTokens / fullEstimatedTokens` 驱动有界 EWMA（`clamp([0.5, 1.8])`，`0.75 / 0.25`）更新每会话 `calibrationFactor`；不完整轮次绝不参与校准。
  - **无栅栏误差平均速度（`averageTps`）**：三级优先级且严禁混用口径——① `exact`：仅采用提供方直接上报的 `turnMetrics.speedTps`，或精确 `exactOutputTokens / nativeModelMs`（两者同属整轮口径）；② `calibrated` / ③ `estimated`：流式有效解码速率 `(decodeTokens * calibrationFactor) / decodeMs`，严格剔除首块 token 并仅累加相邻块间隔 `0 < dt <= 2500ms`（超时死区或推理/正文切换另起子段，单块段仅计 `ttftMs` 不计速度）。**严禁将整轮精确产出除以去首块/去死区的流式 `decodeMs`**。
  - **跨 Provider 原生 `usage` 作用域分类**：累计型（`pi`、`omp`）仅在同一 `(agentId, provider, usageScopeKey)` 基线连续且单调不降时差分，首帧/切作用域/回退/下降重设基线；单轮型（`claude`、`codex`、`acp`、`antigravity`）按 `turnKey` 去重防 `turn_completed.usage` 与 `lastUsage` 双算；未知 Provider 仅只读展示原生上下文/指标，不推算轮次差分、校准或缓存率。
  - **平滑实时速度（`liveTps`）与阶段感知**：daemon 本地回环时钟合并 `< 5ms` 同步突发块，按可配置窗口（`1 / 3 / 5s`）有效解码间隔经 EWMA（`α = 0.35`）平滑；`<= 1500ms` 无新块保持读数防锯齿，超 `1500ms` 切换实时阶段（思考/等待/工具/等授权）而**绝不伪造 `0.0 tok/s`**。中途接入（含 `activeTurn`）允许测速但**绝不从接入时刻伪造 TTFT**。
  - **互斥墙钟时间占比（权限 > 工具 > 模型）与悬挂工具截断**：观测轮次内每一时刻按互斥优先级归因——有未决权限计入 `permissionMs`，否则有在途工具计入 `toolWallMs`，否则计入 `modelMs`，恒满足 `modelMs >= 0 && toolWallMs >= 0 && permissionMs >= 0 && modelMs + toolWallMs + permissionMs === observedWallMs`；各工具独立耗时另行累计至 `toolBreakdown`。若在途工具尚未发终态时收到新文本/推理块，在 `now` 截断悬挂工具并标 `truncated`（迟到终态不再重复结算），立即恢复模型段与测速。

### 职责范围（Scope）

- 服务端在 daemon 进程内经原生生命周期 hooks 与本地回环时间线持续采集并持久化至 `$PASEO_HOME/zeonest/session-stats/stats.sqlite`（`node:sqlite` WAL），通过 `defineSubscription` / `defineRpc` 向所有客户端推送融合快照。
- 客户端以声明式恒定纯图标胶囊（`addComposerPillItem`，全程 `label === ""` 零宽度抖动）为常驻入口，运行期在对话底部以原生 `addChatFooterItem` 渲染紧凑单行实时速度与阶段条（空闲隐藏、可配置关闭），点击胶囊展开紧凑结构化洞察 Popover（compact 为底部面板），并支持一键打开常驻侧栏深度面板（`addAgentPanel`）及命令中心直达；配置页复用 `kit/client` 且关闭态仍可用。

### 非目标（Non-Goals）

- 不注册 `agent.open.before`（避免插件重载重启活跃 Agent），不注入 Pi 扩展/包装器，不读取供应商会话文件、`paseo.db` 或凭据，不访问外网；SQLite 与缓冲零聊天正文、零工具参数。
- 不注册工作区顶栏（`addHeaderButton`）或输入框底部控件（`addComposerItem`）；不伪造未观测历史轮次的本地耗时。

## 运行端与宿主契约

### 分端入口与生命周期

- **`server/settings.ts`（关闭态常驻）**：同步调用 `server.registerSettings(preferences)`。
- **`server/rpc.ts`（同步预注册，遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)）**：同步声明 `zeonest.session-stats.watch`（`defineSubscription`，输入 `{ agentId, nonce? }`）、`zeonest.session-stats.refresh` 与 `zeonest.session-stats.reset`。所有处理器经启停守卫校验，关闭/失败/cleanup 后立即拒绝并主动闭合全部活跃订阅；每个新订阅注册后**立即推送首帧当前快照**，同 `agentId` 共享单条 daemon 观察并按订阅者计数管理生命周期；客户端重试递增 `nonce` 触发 `useSubscription` 重建失效连接。
- **`server/index.ts` → `server/service.ts` + `server/stats-store.ts`（受壳开关控制）**：
  - 打开 `$PASEO_HOME/zeonest/session-stats/stats.sqlite`（`0o700` 目录、拒绝软链、`schema_meta` 版本化）；注册非阻塞 hooks：`agent.create.after`、`agent.turn.before`、`agent.turn.after`、`agent.permission.before`、`agent.permission.after`、`agent.archive.after`、`agent.close.after`。
  - 每次 hook / RPC / 订阅传入有效 `context.paseo` 均刷新可用句柄（修复失效 API）；对被观察 `agentId` 严格执行「先 `timeline.subscribe` → 等 `subscription.ready`（期间缓冲实时信号）→ 按 `epoch`/`seq` 反向分页回填 canonical 历史（限 `4` 路并发）→ 去重合并」，无 `32` 会话上限；客户端退订且空闲 `60s` 后释放时间线订阅。
  - **抗重载、精确 `rewind` 与 `reset` 代际隔离**：每个 `agentId` 维护单调 `resetGeneration` 与串行提交队列 `commitChain`。`replacement` / 插件重启保留 SQLite 全量 `turn_records` 仅重对账结构计数与原生 `turnMetrics`；`rewind` 严格按同 `epoch` 半开区间 **`[retireFromSeq, seq)`**（历史页 `retirements` 先于 `entries` 幂等应用，跨 `epoch` 不沿用旧序号）移除撤回轮次并按存活轮次顺序重算汇总与校准；`reset` 原子递增代际、清空实测与在途态并拦截一切旧异步回填与迟到 `turn.after`。
  - `stop()` 幂等停机：清定时器、释放全部时间线订阅、主动闭合活跃客户端订阅并关闭 SQLite。
- **`client/index.ts` → `pill.tsx` / `footer.tsx` / `popover.tsx` / `panel.tsx` / `settings.tsx`**：注册 `addComposerPillItem`、`addChatFooterItem`（`session-stats-live-footer`）、`addAgentPanel`（`locations: ["workspace", "explorer"]`, `minWidth: 340`）与会话级命令中心项（倒序幂等 cleanup）；组件直接使用原生 `useSubscription`、`useSettings` 与 `useAgent`，零 `2s` 设置轮询。

### 状态、持久化与界面契约

- **RPC 与订阅契约（`shared/contracts.ts`）**：
  - `zeonest.session-stats.watch`（`defineSubscription`）：输入 `{ agentId, nonce? }`，注册后立即推送首帧 `AgentStatsSnapshot`（含 `status`、`partial`、`warning`、`agentMeta`、`livePhase`、`counts`、`context`、`cache`、`speed`、`latency`、`timeSplit`、`tools`、`recentTurns`、`nativeMetrics`、`calibration`、`updatedAt`），含 `liveTpsByWindow: { 1, 3, 5 }` 供客户端切换采样窗口零延迟即时重算；流式期间约 `200ms` 节流推送、阶段/轮次变更立即推送。
  - `zeonest.session-stats.refresh`（`defineRpc`）：输入 `{ agentId }`，立即执行 canonical 历史与快照对账并返回最新 `AgentStatsSnapshot`。
  - `zeonest.session-stats.reset`（`defineRpc`）：输入 `{ agentId }`，原子递增代际、清空该会话 SQLite 实测记录与在途态并重新回填结构计数与原生 `turnMetrics`。
- **设置文档 `session-stats-preferences`（`scope: "host"`, `v2`）**：`{}` 解析为 `showLiveFooter: true`、`instantWindowSeconds: 3`（`1 | 3 | 5`）、`showCounts: true`、`visibleSections: ["context", "speed", "time", "tools", "native"]`、`missingValues: "hide"`。`v1 → v2` 迁移（`migrate`）与 schema 预处理对旧版 `v0.2.x` `visibleMetrics`（缺少 `visibleSections` 时）执行**显式无损映射**（`[] → []`、子集映射对应分区、全 5 项映射全 5 分区），校验并移除导致胶囊变宽的旧版 `idleDisplay` / `showPhaseInPill`，保留其余偏好并默认开启 `showLiveFooter`。
- **SQLite 全轮次轻量化账本**：`agent_records` 存会话元数据、结构计数、校准结果、基线与原生 `lastUsage`/`sessionMetrics`；`turn_records` 按 `(agent_id, turn_key)` **全量保留每轮最小结构化贡献**（含 `epoch`、`seq_start`、`seq_end`、`turn_index`、计时、有效解码分子分母、工具聚合与原生字段），确保任意深度 `rewind` 可顺序精确重算汇总与 EWMA 校准；快照推送与 UI 展示层限最近 `128` 轮明细。
- **界面与交互**：
  - **恒定纯图标胶囊**：原生 `<ComposerPill>` 全生命周期严格保持 `label === ""`（宽窄锁死、绝不推挤右侧胶囊），仅通过图标形状（`Gauge` / `Zap` / `Brain` / `Wrench` / `ShieldAlert` / `AlertTriangle`）与主题语义色（默认 / `accent` 运行态 / `statusSuccess` 实时测速 / `statusWarning` 等授权或预警 / `statusDanger` 异常或危险）指示状态，悬停 `title` 显示完整实时摘要与速度。
  - **聊天底部实时状态行（`addChatFooterItem`）**：仅在设置解析就绪且开启 `showLiveFooter`、订阅为 `live` 且快照处于 `ready` 活跃阶段（`prefill` / `thinking` / `reasoning` / `streaming` / `tool` / `permission`）时，以左对齐无边框紧凑内联轻行（`alignSelf: "flex-start"`、`maxWidth: "100%"`，仅包住内容而不撑满整列，格式如 `思考中 · 147 t/s` 或 `bash · 1.4s`）渲染；空闲、加载、重连或异常态返回 `null` 零占位；关闭或未就绪时不建立额外订阅；若 `useAgent` 可解析 `workspaceId`，点击轻行直接打开侧栏深度面板（`beside` 回退 `explorer`）。
  - **Popover 与侧栏面板**：Popover 遵循 `0.20.0+` 有界画布（宽屏 `width: 340`、固定顶栏 + 自管边距 `<ScrollView>`、无多余内层边框），含「在侧栏打开」与 `minHeight: 44` 重建订阅重试按钮；侧栏面板动态更新 `tab.setTitle`，展示工具耗时/失败榜、逐轮明细与带确认的清空实测按钮。

### 公开测试接缝（Test Seams）

- **纯算法、原生指标解析与格式化接缝**：验证分级估算、无工具同口径校准、去首块与死区 `averageTps`（禁止整轮产出除流式去首块时长）、抗锯齿无假归零 `liveTps`、互斥墙钟时间占比与悬挂工具截断、累计/单轮/未知三类 Provider `usage` 去重及原生 `turnMetrics` 解析。
- **持久化账本与服务端采集/RPC 接缝**：验证真实 SQLite（含 >128 轮重启跨界 `rewind`）、`[retireFromSeq, seq)` 半开区间与新分支保护、`replacement` 零丢失、`reset` 并发代际隔离、冷启动/断连/恢复时序、多入口共享观察首帧推送与未启用拒绝。
- **客户端 UI 与设置迁移接缝**：覆盖宽屏/compact × 明/暗主题的 `pill`、`footer`、`popover`、`panel` 及 `v1 → v2`（旧版 `visibleMetrics` / `idleDisplay` / `showPhaseInPill`）无损迁移、保存再读与 `kit/client` 冲突保护（真机像素与真实重载留存将在独立预览宿主验收）。

## 核心不变量

- **未启用拒绝、零 `agent.open.before`、共享观察首帧必推与零正文落盘**：`server/rpc.ts` 同步预注册并在未启用/停机后拒绝调用且闭合订阅；新订阅必推首帧、同 `agentId` 共享观察并按引用计数释放；严禁注册 `agent.open.before`；SQLite 与缓冲零正文与工具参数（验证：[runtime.test.ts](../tests/runtime.test.ts)）。
- **全轮次持久化抗重载、半开区间精确 `rewind` 与 `reset` 代际隔离**：`replacement` 与插件重启保留全部已落盘实测与校准；`rewind` 严格按同 `epoch` 半开区间 `[retireFromSeq, seq)` 剔除（不误删新分支，支持 >128 轮任意深度回退顺序重算）；`reset` 递增代际拦截迟到回填与 `turn.after`（验证：[runtime.test.ts](../tests/runtime.test.ts)）。
- **稳定 `turnKey` 幂等融合与跨 Provider `usage` 防双算**：按 `turnId` → 用户消息标识 → 同 `epoch` 首行锚点合并 `observed`/`native`/`fused`，不重复入库；按累计型/单轮型/未知型严格区分 `usage` 口径与基线重设（验证：[statistics.test.ts](../tests/statistics.test.ts)、[runtime.test.ts](../tests/runtime.test.ts)）。
- **无栅栏误差 `averageTps`、同口径在线校准与死区隔离**：流式 `averageTps` 剔除首块且仅累加 `0 < dt <= 2500ms` 有效间隔；严禁整轮 `exactOutputTokens` 除以去首块流式 `decodeMs`；校准仅在完整无工具轮次以整轮比值更新有界 EWMA（验证：[statistics.test.ts](../tests/statistics.test.ts)）。
- **互斥墙钟占比非负守恒、平滑 `liveTps` 无假归零与悬挂工具截断**：`permissionMs` / `toolWallMs` / `modelMs` 按互斥优先级归因且非负求和等于观测墙钟；`liveTps` 在 `1500ms` 内抗锯齿保持、超期切阶段绝不伪造 `0.0 tok/s`；中途接入不伪造 TTFT，悬挂工具遇新输出立即截断且迟到终态不双算（验证：[statistics.test.ts](../tests/statistics.test.ts)）。
- **设置 `v1 → v2` 无损迁移与 `kit/client` 冲突保护**：`{}`、含旧版 `visibleMetrics`（含 `[]` 与子集）及含旧版 `idleDisplay` / `showPhaseInPill` 的 `v1` 文档均按语义无损迁移至 `v2`（移除胶囊变宽字段并校验非法旧值）且支持完整保存再读；配置页锁定 `revision` 保护未保存草稿（验证：[settings.test.tsx](../tests/settings.test.tsx)）。
- **恒定纯图标胶囊、按需聊天底部极简内联状态行、有界 Popover 与侧栏深度面板**：原生胶囊全状态严格保持 `label === ""`（绝不因阶段/速度变更推挤右侧胶囊），仅通过图标、语义色与悬停 `title` 表达状态；`addChatFooterItem` 仅在设置就绪开启 `showLiveFooter`、订阅 `live` 且处于 `ready` 活跃阶段时以左对齐无边框紧凑内联轻行渲染（不撑满聊天列宽，未就绪/关闭不建订阅，空闲/加载/重连/异常返回 `null`，有 `workspaceId` 时点击打开侧栏）；Popover 适配 `0.20.0+` 有界画布（宽屏 `340px`、固定顶栏 + 自管边距 `<ScrollView>`），重试递增 `nonce` 真正重建订阅并可一键展开 `addAgentPanel`（验证：[ui.test.tsx](../tests/ui.test.tsx)、[statistics.test.ts](../tests/statistics.test.ts)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-12-20 | 升级为服务端 daemon 采集 + `node:sqlite` WAL 全轮次轻量化持久化（展示限 128 轮）并融合原生 `turnMetrics`/`lastUsage`/`sessionMetrics` | 否决纯客户端易失内存（Agent 重载、插件重载、刷新、多端切换与后台运行均丢失数据）；否决 128 轮归并底账（破坏任意深度 `rewind` 与顺序 EWMA 重算）；否决 `agent.open.before`（触发活跃 Agent 重启） | 待 Paseo 原生持久化全量细粒度性能账本与工具榜后重评 |
| 2026-12-20 | 声明式极简胶囊（`addComposerPillItem`，空闲默认纯图标）为主入口，叠加侧栏深度面板（`addAgentPanel`） | 否决命令式 `addComposerPill`（强制显示「会话统计」与上箭头占空 ~105px 且限 32 会话）；否决 `addComposerItem`（无 `openPopover`、无 `agentId`、窄屏隐藏）；否决 `addHeaderButton` 主入口（跨会话单槽、窄屏收进 `···` 菜单） | 待 Paseo SDK 新增单会话 Tab 顶栏或原生状态栏槽位后重评 |
| 2026-12-20 | 互斥墙钟时间归因、去首块与死区 `averageTps`、同口径无工具轮次校准、跨 Provider `usage` 口径分类与保持期平滑 `liveTps` | 否决含首块 `averageTps` 或整轮产出除流式去首块时长（栅栏误差 2x–10x）；否决工具与权限重叠双扣致负 `modelMs`；否决工具准备期衰减为 `0.0 tok/s` | 待 Paseo 流式事件公开服务端逐块精确 token 后重评流式估算层 |
| 2026-12-20 | 更名为「会话洞察」，保留功能 ID `session-stats` 与设置 ID 并对旧版 `visibleMetrics` 做显式迁移映射 | 否决变更目录/功能 ID（破坏既有壳开关与设置）；否决直接剥离 `visibleMetrics`（会重新打开用户显式关闭的指标） | 无 |
| 2026-12-21 | 胶囊锁死恒定纯图标（全阶段 `label === ""`）+ Paseo `0.22.1` 原生聊天底部实时状态条（`addChatFooterItem`），配置升级至 `v2` 移除胶囊变宽选项 | 否决在原生 `<ComposerPill>` 输出动态阶段/速度文本（`0.22.1` 无 `width`/`style`，单轮频繁变宽推挤右侧胶囊影响视觉与点击）；否决自绘定宽 `<Pressable>` 替代 `<ComposerPill>`（空闲常驻占宽且偏离原生胶囊契约）；否决彻底移除实时外显（配置页可关闭底部条以回退纯图标极简态） | 待 Paseo SDK 原生为胶囊提供定宽槽位或独立会话状态栏时重评 |
