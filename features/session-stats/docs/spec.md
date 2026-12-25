---
feature: session-stats
status: active
sdkBaseline: 0.22.1
updated: 2026-12-25
---

# 会话洞察 规格契约

## 领域术语与边界

### 核心术语

- **功能标识与展示名**：目录、功能 ID（`session-stats`）、设置文档 ID（`session-stats-preferences`）与设置页 ID（`session-stats-settings`）保持不变以延续既有开关与配置；对外展示名称统一为「会话洞察」。
- **四维正交指标体系（`InsightCategoryId`）**：全量会话指标按物理正交维度划分为四类，消除模型/缓存/时间交叉重叠：
  - **`speed`（速度与耗时）**：实时/最近/均速/峰值 `TPS` 及相对均速退化比、首字延迟 `TTFT`（最近/均值/峰值）、活跃墙钟总耗时、互斥时间占比（`权限等待 > 工具执行 > 模型推理`）、纯工具并发重叠节省时长 `parallelSavedMs`（仅在无未决权限且在途工具数 `k >= 2` 时按 `(k - 1) * dt` 累加，剔除授权等待污染；旧聚合缺失时为 `null`）、轮均与最慢单轮耗时。
  - **`context`（上下文与记忆）**：当前窗口占用（`used / max`、百分比与余量）、7 类上下文组成估算占比与头号膨胀源、轮均净增与预计触顶剩余轮数（Runway）、压缩次数与有据回收 Token（仅在具备可比压缩前后窗口用量锚点时计算回收差值，无后置锚点时标 `null`）。
  - **`usage`（用量与缓存）**：Prompt 缓存命中率（最近轮/会话级）与失温跌落幅度、已缓存/未缓存输入与输出 Token、读写放大比（总输入 : 总输出）、累计与轮均 API 等价成本（`$`）及最高消耗单轮、模型/思考档位（含切换次数）与经白名单校验的提供方原生补充指标。
  - **`tools`（工具与执行）**：轮数、阶段步数（`counts.steps`，保持模型/工具阶段切换口径）与轮均步深、工具调用总数与成功率/失败/取消/悬挂截断计数、连续失败或重复报错打转簇（Fail Streak）、去重触达文件数（内存哈希去重）与代码增删行数（`+added / -removed`）、验证检查命令（测试/类型检查/Lint/构建）通过状态、慢工具与高频失败排行。
- **轮次稳定身份（`turnKey`）与双源三级精度（`exact` / `calibrated` / `estimated`）**：
  - 身份优先级：`turn:<turnId>` → `user:<messageId|clientMessageId>` → `epoch:<epoch>:seq:<turnStartSeq>`；实时 `observed` 与原生 `turnMetrics` 字段级幂等融合，跨 `epoch` 未匹配实测行保留不双算并标 `partial: true`。
  - 分级字符估算（CJK `0.68`、ASCII 字母 `0.25`、数字 `0.38`、代码符号 `0.42`、空白 `0.18`、其余 `0.55`）仅在完整观测无工具轮次以整轮精确产出更新有界 EWMA `calibrationFactor`（`[0.5, 1.8]`）。
  - `averageTps` 严禁将整轮精确产出除以去首块流式 `decodeMs`；`liveTps` 在 `1500ms` 内抗锯齿保持、超期切阶段绝不伪造 `0.0 tok/s`；中途接入不伪造 TTFT；悬挂工具遇新输出立即截断。
  - 跨 Provider `usage` 严格区分累计型（`pi`/`omp` 同作用域单调差分）、单轮型（`claude`/`codex`/`acp`/`antigravity` 按 `turnKey` 去重）与未知型（只读展示不推算差分）。
- **执行时间轴（Timeline）、逻辑动作节点（`ActionNode`）与 9 条语义轴（`TimelineAxisId`）**：
  - 区别于阶段步数 `counts.steps`，投影视图以稳定的 epoch 级锚点 `actionId`（`${epoch}:${seqStart}`）与 `turnKey` 标识每个逻辑动作节点（「一步一块」：归并连续同类型流式分片与同 `callId` 工具起止事件）；分页截断或 `rewind` 淘汰目标在深链定位时显示明确不可用提示而不越界重编号。
  - 语义轴固定顺序为 `thinking`（思考与回复）、`read`（读文件）、`write`（写改文件）、`search`（本地搜索检索）、`shell`（命令执行）、`web`（联网请求与网页搜索）、`agent`（子 Agent 与规划）、`system`（授权等待/压缩/模型切换/报错）、`other`（其他工具与插件记录），自动折叠当前范围无记录的空轴。
  - 按轮分区并折叠轮间长空闲断口；轮内顺序动作首尾相接、并发工具同列对齐（同轴并发自动分行防重叠），进行中动作仅展示运行态与起点、不虚构完成耗时。点击块或顶部时间轴重点指标，联动滚动定位至同页按轮动作记录表并在底部固定停靠区展开 **6 维检查器（`概述` / `预览` / `参数` / `结果` / `原始内容` / `计时`）**。
- **上下文生命周期投影（Context）与 7 类组成（`ContextCategoryId`）**：
  - 基于官方 SDK 可见时间线与上报 `usage`，将上下文归入 7 类：`baseline`（系统与工具基座：仅在非截断窗口具备时点对齐的 `contextWindowUsedTokens`、或未截断首轮单请求 `per_turn` 输入锚点时取 `max(0, anchor - activeVisible)` 差值估算；严禁用累计 `inputTokens` 或截断残缺历史减出伪基座，亦不将最新窗口占用倒推回填至历史步；未锚定时标未上报、不伪造系统提示词原文，并附本会话已观测工具目录）、`user`、`tool_output`、`tool_input`、`assistant`、`reasoning`、`injected`（识别 `SKILL.md`/`AGENTS.md`/`CLAUDE.md` 读取、`/skill` 触发、`todo`、`provider_switch`、`plugin` 与通知）。
  - 每个上下文条目记录引入动作序号与**估算压缩归档边界**（以最近已完成 `compaction` 为界标注压缩前历史为估算归档，不冒称精确存活成员集合），驱动按轮/按步 × 累计总量（Total）/净变化（Delta）上下文时间线、变化原因事件流及可回溯历史节点的上下文浏览器（分组与 DNA 倒序平铺双视图）。

### 职责范围（Scope）

- 服务端在 daemon 内经非阻塞生命周期 hooks 与回环时间线持续采集纯数值/结构化指标并持久化至 `$PASEO_HOME/zeonest/session-stats/stats.sqlite`，通过订阅推送实时四维快照，并通过按需只读 RPC 从宿主 `timeline.refetch` 实时投影时间轴、上下文演变与单步 6 维原文详情。
- 客户端提供恒定纯图标胶囊（`addComposerPillItem`）、运行期聊天底部极简内联状态行（`addChatFooterItem`）、高密度巡检跳板浮层（Popover）以及含 **`总览` / `时间轴` / `上下文`** 三页签的常驻侧栏工作台（`addAgentPanel`）与命令中心入口；配置页复用 `kit/client` 且关闭态可用。

### 非目标（Non-Goals）

- 不注册 `agent.open.before`（避免重载重启活跃 Agent），不注入外部扩展，不读取 `~/.claude`/`~/.codex`/`~/.pi` 等供应商私有日志文件、`paseo.db` 或凭据，不访问外网。
- `stats.sqlite` 与常驻后台观察缓冲**严格保持零聊天正文、零工具参数、零文件路径/命令原文落盘**（`sessionMetrics` 经受控标签与纯标量白名单过滤后方可落盘）；不控制宿主左侧原生聊天流滚动到指定 `seq`（受限于 Paseo `0.22.1` 未开放该客户端接口）。
- 不注册工作区顶栏（`addHeaderButton`）、输入框底部控件（`addComposerItem`）或抢占全局 `/context` 斜杠命令。

## 运行端与宿主契约

### 分端入口与生命周期

- **`server/settings.ts`（关闭态常驻）**：同步调用 `server.registerSettings(preferences)`。
- **`server/rpc.ts`（同步预注册，遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)）**：同步声明 `zeonest.session-stats.watch`（`defineSubscription`）、`zeonest.session-stats.refresh`、`zeonest.session-stats.reset`、`zeonest.session-stats.inspect`（按需投影时间轴与上下文模型，支持 `revision` 增量免传）与 `zeonest.session-stats.action-detail`（按需读取单步 6 维原文详情，带安全字符截断与按需展开）。所有单次异步 RPC 在入口捕获 `(service, watcher, resetGeneration, projectionVersion)` 并在每次 `await` 恢复后及写缓存/返回前复验，未启用、停机或代际失效时立即拒绝且不污染缓存。
- **`server/index.ts` → `server/service.ts` + `server/stats-store.ts` + `server/projection-engine.ts`**：
  - `stats.sqlite` 保持 `0o700` 目录与防软链校验，兼容既有 `v1` `turn_records`/`agent_records` 无损读取（升级绝不 `DROP` 历史表，加载/写入时重清洗白名单 `sessionMetrics`）；`replacement` 保留已落盘 `observed`/`fused` 实测与校准并替换无冲突的旧 `epoch` 纯 `native` 行；`rewind` 按同 `epoch` 半开区间 `[retireFromSeq, seq)` 精确剔除并递增 `projectionVersion`；`reset` 递增 `resetGeneration` 与 `projectionVersion`，清空实测与按需投影缓存。
  - `inspect` 与 `action-detail` 跨分页全量收集同 `epoch` `retirements` 后再过滤聚合（防分页途中 `rewind` 复活已撤回动作），`action-detail` 校验目标 `epoch`、区间未被撤回且 `projectionVersion` 一致；页间让出事件循环并受最大页数/字节上限保护（超限标 `truncated: true`），短暂投影缓存随空闲/`rewind`/`replacement`/`reset`/`stop()` 立即释放。
- **`client/index.ts` → `pill.tsx` / `footer.tsx` / `popover.tsx` / `panel.tsx` / `timeline-tab.tsx` / `context-tab.tsx` / `settings.tsx`**：注册胶囊、底部实时状态条、Agent 侧栏面板与命令中心项；面板深链意图按 `(agentId, intentSeq)` 单调递增投递（支持已挂载面板重复点击同一焦点重定位），cleanup 倒序幂等执行并清空内存态。

### 状态、持久化与界面契约

- **设置文档 `session-stats-preferences`（`scope: "host"`, `v3`）**：`{}` 解析为 `showLiveFooter: true`、`instantWindowSeconds: 3`（`1 | 3 | 5`）、`showCounts: true`、`visibleCategories: ["speed", "context", "usage", "tools"]`、`missingValues: "hide"`。`migrate` 同时支持 `v1 → v3`（先兼容归约 `v0.2` `visibleMetrics` 与 `v0.3` `visibleSections` 并校验剥离 `idleDisplay`/`showPhaseInPill`）与 `v2 → v3` 直迁：空集保空、全集映全集、子集按语义映射（`speed|time → speed`、`context → context+usage`、`native → usage`、`tools → tools`）。
- **胶囊、底部行、Popover 与侧栏三页签分工**：
  - **胶囊与底部行**：`<ComposerPill>` 全程锁死 `label === ""`（仅靠图标、语义色与 `title` 表达运行态及 `warning`/`danger` 预警）；`addChatFooterItem` 仅在活跃运行态以左对齐极简轻行渲染，点击打开侧栏。
  - **胶囊 Popover（简略巡检 + 直达跳板）**：宽屏 `360px` 有界画布（固定顶栏 + 自管边距 `<ScrollView>` + 固定底栏），仅呈现实时阶段条、**置顶需关注重点（最多 3 条，点击直达侧栏对应页签与动作锚点）**、四大正交类别紧凑核心读数卡，以及底栏「刷新」与 **`总览` / `时间轴` / `上下文` 三个直达侧栏按钮**。
  - **侧栏深度面板（`总览` / `时间轴` / `上下文` 三页签）**：`时间轴` 与 `上下文` 仅在激活对应页签时按需请求 `inspect` RPC，展开具体动作或上下文条目时按需请求 `action-detail` RPC；适配宽侧栏主从/双列排布与 `compact`（`390px`）单列流式及横向可滚图表。

### 公开测试接缝（Test Seams）

- **纯算法、四维统计与投影引擎接缝**：通过 `metrics-engine` 与 `projection-engine` 公开函数验证四维指标（含剔除权限等待的 `parallelSavedMs`）、重点高亮判定、9 轴 `ActionNode` 聚合与空闲断口压缩、时点对齐 `baseline` 差值估算（拒绝累计 `inputTokens` 与截断历史伪基座）、估算压缩归档回溯、Delta 变化与 6 维检查器截断语义。
- **持久化账本与服务端 RPC 接缝**：通过 `SessionStatsService` + `contributeRpc` 注入真实 SQLite 与模拟 `PaseoApi`，验证旧库无损保留、白名单 `sessionMetrics` 零路径/命令落盘、`replacement` 纯原生替换与实测保留、分页跨 `rewind` 一致性、`reset`/`stop` 在途单次 RPC 世代拦截与 `inspect`/`action-detail` 一致性。
- **客户端 UI 与配置迁移接缝**：覆盖宽屏/compact × 明/暗主题的胶囊、底部条、精简跳板 Popover、侧栏三页签切换、已挂载面板重复深链重定位、点击块定位 6 维检查器、上下文浏览器切换，以及 `v1（两类历史形状）/ v2 → v3` 设置无损直迁与 `kit/client` 冲突保护。

## 核心不变量

- **未启用拒绝、在途 RPC 世代拦截、零 `agent.open.before` 与 SQLite 零正文/路径/命令落盘**：`server/rpc.ts` 同步预注册全部订阅与业务 RPC（含 `inspect` 与 `action-detail`），未启用/停机/`reset` 代际变更后在每个异步边界拒绝迟到完成且不写入缓存；严禁注册 `agent.open.before`；`stats.sqlite`（含受控白名单过滤后的 `sessionMetrics`）严禁落盘任何聊天正文、工具参数、文件路径或命令原文（验证：[runtime.test.ts](../tests/runtime.test.ts)）。
- **旧库无损升级、`replacement` 实测保留与半开区间精确 `rewind`**：既有 `v1` `stats.sqlite` 升级绝不丢表并重清洗遗留原生指标；`replacement` 完整保留已落盘 `observed`/`fused` 记录与校准且不双算旧 `epoch` 纯 `native` 行；`rewind` 严格按同 `epoch` 半开区间 `[retireFromSeq, seq)` 剔除并跨分页全量生效、同步递增 `projectionVersion` 使旧投影与已撤回详情请求失效（验证：[runtime.test.ts](../tests/runtime.test.ts)、[projection.test.ts](../tests/projection.test.ts)）。
- **稳定 `turnKey` 幂等融合、跨 Provider `usage` 防双算与无权限污染的并发耗时口径**：按三级优先级合并 `observed`/`native`/`fused`；严格区分累计/单轮/未知 Provider `usage`；`averageTps` 去首块去死区且禁混整轮产出，互斥墙钟 `permissionMs + toolWallMs + modelMs === observedWallMs` 非负守恒，`parallelSavedMs` 严格剔除授权等待重叠，仅 `warning`/`danger` 级重点触发空闲胶囊告警染色（验证：[statistics.test.ts](../tests/statistics.test.ts)、[runtime.test.ts](../tests/runtime.test.ts)）。
- **时间轴 `ActionNode` 聚合、时点对齐 `baseline` 估算与估算压缩边界**：时间轴以 epoch 级稳定锚点聚合逻辑单步并映射至 9 条语义轴（进行中不虚构耗时，分页截断或撤回目标安全提示）；上下文仅用非截断时点 `contextWindowUsedTokens`（或首轮单请求 `per_turn` 输入）估算 `baseline`（绝不混用累计 `inputTokens` 或倒推历史步），压缩前条目明确按估算归档边界标注且仅在前后锚点可比时报告回收量，`action-detail` 有界截断并标注原始长度（验证：[projection.test.ts](../tests/projection.test.ts)、[runtime.test.ts](../tests/runtime.test.ts)）。
- **设置 `v1（双历史形状）/ v2 → v3` 无损直迁与 `kit/client` 冲突保护**：`{}`、含 `visibleMetrics` 或 `visibleSections`（及旧胶囊字段）的 `v1` 文档与 `v2` 文档均直接无损迁移至 `v3` `visibleCategories` 并支持保存再读；配置页锁定 `revision` 保护未保存草稿（验证：[settings.test.tsx](../tests/settings.test.tsx)）。
- **恒定纯图标胶囊、精简跳板 Popover 与侧栏三页签可重入深链定位**：原生胶囊全程保持 `label === ""`；底部状态条仅活跃期极简内联展示；Popover 展示置顶重点、四维核心读数与三页签直达入口；侧栏支持 `总览 / 时间轴 / 上下文` 切换、已挂载面板重复点击同一焦点重定位、泳道顺序块首尾相接无重叠/不越界，以及时间轴与上下文浏览器统一在底部固定停靠区展开 6 维检查器（验证：[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-12-20 | 服务端 daemon 采集 + `node:sqlite` WAL 全轮次轻量化持久化，声明式胶囊 + 侧栏面板，去首块 `averageTps` 与互斥墙钟归因 | 否决纯客户端易失内存、128 轮截断底账、`agent.open.before`、命令式宽胶囊与含首块栅栏误差测速 | Paseo 原生提供全量细粒度性能账本与独立状态栏槽位时重评 |
| 2026-12-21 | 胶囊锁死恒定纯图标（`label === ""`）+ 聊天底部极简内联实时状态行（`addChatFooterItem`） | 否决在原生 `<ComposerPill>` 输出动态阶段文本（单轮频繁变宽推挤右侧胶囊）与撑满整列的重边框底部卡片 | Paseo SDK 为胶囊开放定宽样式约束时重评 |
| 2026-12-25 | 重构为「速度与耗时 / 上下文与记忆 / 用量与缓存 / 工具与执行」四维正交分类，配置升级至 `v3` 并无损直迁 `v1`/`v2` | 否决按「模型/缓存/上下文/工具」非正交切分（缓存与 Token/成本强耦合，耗时与速度横跨模型和工具导致指标归属歧义） | 无 |
| 2026-12-25 | 侧栏升级为 `总览 / 时间轴 / 上下文` 三页签工作台，Popover 收敛为「置顶重点 + 四维核心摘要 + 三页签直达按钮」 | 否决将甘特泳道或上下文浏览器塞入 `360×440` 有界 Popover（严重拥挤不可读）；否决额外占用顶栏独立全屏页主导航 | 宿主提供单会话原生多标签观测容器时重评 |
| 2026-12-25 | `stats.sqlite` 继续零正文/路径/命令落盘（含 `sessionMetrics` 白名单清洗）；时间轴 9 轴/6 维检查器与上下文 7 类组成/浏览器经按需只读 RPC 实时投影，`baseline` 仅取时点窗口占用差值估算 | 否决将正文/参数写入 `stats.sqlite`；否决读取供应商私有日志文件；否决用累计 `inputTokens` 减可见消息推算基座（会把多步重放误算为基座暴增）；否决伪造宿主 `0.22.1` 未开放的聊天流 `seq` 跳转 | Paseo SDK 原生公开请求级 `systemPrompt`/工具 Schema 统计、压缩存活集合及聊天流 `seq` 定位接口时重评 |
