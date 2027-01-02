---
feature: session-stats
status: active
sdkBaseline: 0.22.1
updated: 2026-12-27
---

# 会话洞察 规格契约

## 领域术语与边界

### 核心术语

- **功能标识与展示名**：目录、功能 ID（`session-stats`）、设置文档 ID（`session-stats-preferences`）与设置页 ID（`session-stats-settings`）保持不变以延续既有开关与配置；对外展示名称统一为「会话洞察」。
- **双轨混合架构（SDK 实时底座 + 可降级本地日志增强器）**：
  - **SDK 实时底座**：继续通过 Paseo 生命周期 hooks 与实时流维持零延迟状态胶囊、底部实时状态行、去首块滑动 `liveTps`、`permissionMs` 互斥墙钟拆分，以及所有非本地/远端/未知 Provider 的无损兜底。
  - **可插拔本地日志增强器（`LocalSessionEnricher`）**：按 Provider 适配只读读取 Agent 本地会话文件（本期适配 **Pi** 与 **Antigravity**，预留统一适配器接缝供后续扩展 Codex / Claude Code）。成功挂载时上报来源状态 `local`；未找到文件、格式异常、无法确认活跃叶或关闭开关时静默无损退回 `sdk_only` / `degraded` / `disabled`，并在侧栏头部以轻量徽标透明呈现来源与降级原因。
- **零复制字节偏移索引（Zero-Copy Offset Index）与轻结构化元数据**：
  - 撤除旧版「不读本地日志」与「零明文落盘」两条约束，采用**轻元数据入库 + 原文零复制**分层边界：`stats.sqlite`（`v2`，自 `v1` 无损升级）新增轻结构化元数据表与本地文件偏移索引缓存，持久化文件路径、区间去重后的读写/返工计数、命令摘要、归一化报错指纹与短摘要（≤240 字）、Skill/工具名、步骤级精确 usage、前缀哈希指纹及绑定文件身份 `(dev, ino, sizeBytes, mtimeMs, prefixSha256, committedByteEnd)` 的完整行字节偏移；**严禁将完整聊天正文或大段工具输出复制进 `stats.sqlite`**。
  - 区分「**历史范围零截断**」与「**单条正文有界读取**」：长会话超过 Paseo `32 页 / 12 MiB` 限制时，服务端可由本地偏移索引支撑完整历史投影；单条动作详情默认/展开仍受有界字符上限保护（`24K` / `160K`），并通过 `action-detail` 的受限分块续读参数（`charOffset`）按字节偏移从已复核文件身份的原文件（及 Antigravity 按 `step_index` 关联的 `transcript_full.jsonl`）安全续读超限全文。
- **API Step 一对多映射与替代而非累加口径**：
  - 本地日志中单次 LLM 请求具有独立稳定身份 `apiStepId`（Pi：`entry.id`；Antigravity：`step:<step_index>`），与时间轴逻辑动作呈**一对多映射**（单次请求可对应思考 + 正文 + 多条并行工具调用）。
  - 采用两阶段可验证匹配（强锚点 `toolCallIds` 紧邻前置思考 / 明确 `textAnchor` 优先，纯工具步或文本不符绝不回退时间戳抢占后续回复）；已匹配的本地精确 usage **替代而非累加**同口径 SDK usage，且独立校验 Token 用量覆盖完整性（`usageComplete`）与成本覆盖完整性（`costComplete`），仅在全量覆盖且本地未落后于 canonical 活跃历史、无半行/坏行时替代会话总计；单次请求 usage 仅锚定到该步主思考/输出节点，不向并行兄弟工具重复摊派。
- **四维正交指标体系（`InsightCategoryId`）**：
  - **`speed`（速度与耗时）**：实时/最近/均速/峰值 `TPS` 及退化比、`TTFT`、互斥墙钟（`权限等待 > 工具执行 > 模型推理`）、去权限污染 `parallelSavedMs`、轮均/最慢耗时；本地日志仅回填无实时观测值的历史工具耗时（统一 `timingSource` 为 `"observed" | "local" | "timeline" | "running"`）。
  - **`context`（上下文与记忆）**：窗口占用、7 类上下文组成、轮均净增与触顶余量、压缩与编辑边界：
    - **Pi 动态白盒基座与 `context_edit` 时点重放**：沿 canonical 确认的活跃路径顺序重放 `message/system`（处理 `sections` 覆盖/`null` 删除、`toolsAdded`/`toolsRemoved` 与 `compaction.systemMessage`）及全部 `context_edit` 生效/失效时点，确保历史快照只应用截至目标时点的有效编辑而不倒灌最终裁剪结果，同时完整统计未调用工具 Schema 隐性 Token 税；
    - **精确压缩边界**：Pi 以 `compaction.firstKeptEntryId` 按每次压缩独立界定真实存活集（分离工具声明 `tool_input` 与返回 `tool_output`，并将助手/推理解耦于 `usage` 字段完成条目身份对齐，无法确认身份时不声称 `exact`）并附摘要与读写文件清单；所有内联与尾部 `context_edit` 统一分配有序独立时点供趋势条与浏览器一致重放；Antigravity 读取 `CHECKPOINT` 摘要与前后 token 锚点及 `SYSTEM_MESSAGE`；
    - **KV Cache 失效根因诊断（`cacheDiagnostics`）**：仅当相邻可比 API 步前步存在有效缓存读量（`prevCacheRead >= 500` 且 `prevHitPercent >= 25`）且出现真实骤降（命中率跌 ≥20 个百分点或 `currCacheRead` 较 `prevCacheRead` 缩水 ≥25%）时触发（持续冷缓存/稳定低命中零误报），按 `compaction > context_edit > model_switch > system_changed > tools_changed > ttl_or_eviction (>5min) > prefix_mutated`（仅在有前缀哈希差异实证时断言）`> unknown` 确定性归因。
  - **`usage`（用量与缓存）**：Prompt 缓存命中率、未缓存输入 / 缓存命中 / 缓存写入（Pi `cacheWrite`） / 输出与推理拆项（Pi `reasoning` 为 `output` 子集绝不双算）、读写放大比、累计/轮均/峰值及分项成本；Pi 在活跃叶经 canonical 历史唯一确认时输出 DAG 废弃分支**沉没成本（`branchSummary`）**；Antigravity 只读关联 `conversation_summaries.db` 与子会话 `transcript.jsonl` 呈现**子 Agent / Swarm 树聚合（`subagentTree`）**。
  - **`tools`（工具与执行）**：轮/步/工具成功率、**文件返工与重复读取浪费（`fileChurn`）**（追踪 `[offset, limit]` 读取区间，非重叠分段读不计浪费，写改或压缩后重置区间）、**报错指纹聚类（`errorClusters`）**（同指纹连续/高频标 `isThrashing`，仅在同目标路径/同 `checkKind`/同命令前缀后续成功时标 `resolved`）与验证检查历史（`checkHistory`）。

### 职责范围（Scope）

- 服务端在 daemon 内经非阻塞 hooks、回环时间线与可插拔只读本地日志增强器采集指标与轻结构化元数据，持久化至 `$PASEO_HOME/zeonest/session-stats/stats.sqlite`（`v2`），通过订阅推送实时四维快照，并通过同步预注册只读 RPC 投影时间轴、白盒上下文、KV Cache 诊断与零复制偏移详情（含分块续读）。
- 客户端提供恒定纯图标胶囊、活跃期底部极简状态行、巡检跳板浮层及带轻量数据源徽标的常驻侧栏三页签工作台（`总览` / `时间轴` / `上下文`）；配置页（`v4`）复用 `kit/client` 且关闭态可用。

### 非目标（Non-Goals）

- 不注册 `agent.open.before`，不注入外部扩展，不访问外网，不修改任何 Agent 本地会话文件/数据库或宿主 `paseo.db`，不对 Pi 执行无句柄泛目录扫描。
- 本期仅适配 **Pi** 与 **Antigravity** 本地日志，暂不实现 Codex / Claude Code；不解析 Antigravity 私有二进制 protobuf 数据库（`conversations/*.db`）。
- 严禁将完整聊天正文或大段工具输出复制落盘至 `stats.sqlite`；不新增跨会话全局大盘页；不控制宿主左侧原生聊天流滚动到指定 `seq`。

## 运行端与宿主契约

### 分端入口与生命周期

- **`server/settings.ts`（关闭态常驻）**：同步调用一次 `server.registerSettings(preferences)` 并将返回的 `PluginSettings` 句柄经 `server/runtime.ts` 共享给业务运行时。
- **`server/rpc.ts`（同步预注册，遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)）**：同步声明 `watch`、`refresh`、`reset`、`inspect` 与 `action-detail`（支持有界 `charOffset` 分块续读，且 action 与 detail 共享统一 `timingSource` 四值枚举）；`watch` 绑定随订阅长驻的 `context.paseo`（支持多订阅故障转移），一次性 RPC 与 hooks 的短命 `context.paseo` 不得覆盖已活跃的长驻订阅连接；异步入口、重试循环及每次 `await` 后均贯穿复验 `(service, watcher, resetGeneration, enrichmentConfigGen, projectionVersion, enrichmentVersion, archiveGen)`，`snapshotToken` 绑定 `enrichmentVersion` 以在全文文件变更时同步失效客户端详情缓存。
- **`server/index.ts` → `service.ts` + `stats-store.ts` + `projection-engine.ts` + `diagnostics.ts` + `local-enricher.ts` + `pi-enricher.ts` + `antigravity-enricher.ts`**：
  - `server/index.ts` 先订阅共享 `PluginSettings` 再发起初始 `read()`，以单调事件序号防旧 `read()` 倒灌覆盖较新订阅变更；配置确认 `ready` 前或处于 `invalid` 时不启动本地文件读取；配置热切换与同代际并发增强通过 `enrichmentConfigGen`、`projectionVersion` 及 `enrichmentReqSeq` 阻断旧在途任务覆盖新结果；实时流消费水位 `lastSeq` 与 backfill 历史水位 `historyHighSeq` 严格解耦，只读 `inspect` 绝不触发无条件订阅重推。
  - `stats.sqlite`（`v2`）保持 `0o700` 与防软链校验，事务内自 `v1` **无损原地升级**（保留 `agent_records` / `turn_records`），新增 `agent_insights_meta`（标记 `diagnosticsOrigin: "sdk" | "local"`，关闭增强时自动过滤本地来源持久化诊断）与 `local_offset_cache`；`reset` 清空三类数据；`agent.archive.after` 独立按 `agentId` 清理 `local_offset_cache`（不依赖 watcher 存活）并阻断归档前在途写回。
  - 本地增强器严格只读安全边界：在受信任根目录内逐组件核验非软链常规文件，以字节 `Buffer` 仅提交完整行、绑定文件身份 `(dev, ino, sizeBytes, mtimeMs, prefixSha256, tailSha256, committedByteEnd)` 与单行内容哈希；详情读回须检验非软链、`fstat` 文件身份一致、行内容哈希及目标记录身份一致（不一致则失效重建/降级）；Antigravity `conversation_summaries.db` 固定 `{ readOnly: true }` + `PRAGMA query_only = ON` + `PRAGMA busy_timeout = 0`（主线程零阻塞立即失败，遇锁冲突仅降级子树摘要并立刻关闭连接，再读后代日志）。
- **`client/`**：
  - **胶囊弹窗（`360×440`）**：提醒严格按 `danger > warning > default > ok` 排序；首屏最多展示 **2 条单行紧凑提醒**（去除多行详述，其余折叠在「还有 N 条洞察提醒」并支持弹窗内展开或直达总览），下方以 **2×2 紧凑指标栅格**呈现四大正交类别（点击直达对应页签），确保长对话下首屏同时可见核心预警与四维核心读数。
  - **侧栏 `总览`**：头部展示轻量数据源徽标；顶部以 **2×2 大号数字 Hero KPI 条**锚定四维核心读数，紧随默认展开前 **3 条**的严重度排序提醒（其余一键展开）；四维详情卡采用大数字锚点与轻分割行排版，工具明细/文件返工/报错聚类/验证轨迹/子 Agent 列表与最近轮次明细默认收紧为 Top 3～5 项并支持一键展开全部。
  - **侧栏 `时间轴`**：采用**顶部固定恒高驾驶舱（单行 KPI + 横向芯片重点 + 状态/轴筛选 + 可折叠 9 轴自适应弹性泳道，顶部 `#1/#2/...` 轮次标尺与左轴名均可直点筛选且泳道自身无内层纵向滚动）+ 独立滚动动作列表 + 底部悬浮覆盖详情抽屉（选中并行块时附同组并行切换条）**；泳道通过 `buildSwimlaneLayout` 统一输出每轴自适应高度与每块精确 `(top, height)`（1 路 `18px/12px`、2 路 `24px/9px`、3～7 路 `32px～59px` 保持 `8px～7px` 易读条厚、8～11 路柔和封顶 `60px` 且 ≥12 路保底 `4px` 防裁切，同轴内非并发单步居中保持 `12px`），收起泳道时自动保留轮次筛选条；点击已选中的泳道块或动作行再次点击即取消选中并收起悬浮抽屉，泳道/列表/重点定位仅在目标行处于未遮挡视口之外时温和滚入可见区域（并自动清除冲突筛选）。
  - **侧栏 `上下文`**：采用**顶部固定恒高驾驶舱（窗口水位条 + 横向芯片重点 + 可折叠趋势条与当前节点单行摘要）+ 三二级子视图分段切换**（`浏览与组成` / `变化与压缩` / `缓存与基座`）+**底部悬浮覆盖详情抽屉**；时间线累计总量模式提供 `仅看对话 / 含基座` 切换（默认 `仅看对话` 按可见对话上下文堆叠着色并在柱顶同步标注该节点实测窗口总值，切换 `含基座` 则按含基座全量堆叠），同时下方「组成类别及比例」对具备独立实测窗口锚点的历史轮同步展示当轮实测基座（无独立锚点的历史步绝不倒推最新基座），确保柱状图与组成占比 100% 口径统一；时间线与上下文浏览器共享 `累计总量 / 净变化` 口径并在浏览器头部同步提供切换，`净变化` 模式按当前选中（或最新）轮/步区间 `(prevOrder, targetOrder]` 精确展示 `新增(+)`、`裁剪(±)` 与 `压缩/移除(-)` 条目及同步的类别净增减；时间线节点、浏览器条目、DNA 片段与变化原因行均支持再次点击取消选中；点击重点或跨页签深链自动切换至对应子视图并按需温和滚入可见区域；宽屏与 `compact`（`390px`）自适应。

### 状态、持久化与配置契约

- **设置文档 `session-stats-preferences`（`scope: "host"`, `v4`）**：`{}` 解析为既有 5 项默认值 + `enableLocalEnrichment: true` + `antigravityDataDir: ""`；无损直迁 `v1` / `v2` / `v3` 至 `v4`，保存立即生效。
- **Pi / Antigravity 精确句柄与数值口径**：
  - **Pi**：从完整 `PaseoAgent` 快照（必要时通过单次 `handle.refresh()` 补取）读取 `persistence.nativeHandle` 精确 `.jsonl` 路径，无句柄则降级不做目录扫描；canonical 活跃历史及 `retirements` 优先于文件末节点以确定活跃叶（`branch()`/`resetLeaf()` 后未追加新消息时绝不复活已撤回节点）；`totalPrompt = input + cacheRead + cacheWrite`，`reasoning` 属 `output` 子集。
  - **Antigravity**：提取并校验安全 `conversationId`（仅 `[A-Za-z0-9_-]{8,128}`），按「配置覆写 → `AGY_APP_DATA_DIR` → `~/.gemini/antigravity-cli` → `~/.gemini/antigravity`」定位 `transcript.jsonl` 与 `transcript_full.jsonl`（双文件严格按 `step_index` 关联，绝不按行序号配对）；`totalPrompt = input_tokens + cache_read_tokens`。

### 公开测试接缝（Test Seams）

- **本地增强、偏移读回与诊断算法接缝**：注入临时 fixture 目录与模拟 `persistence`，验证 Pi 动态 `sections`/`toolsAdded`/`toolsRemoved`、回退未追加时的活跃叶裁定、`firstKeptEntryId` 与 `context_edit` 历史时点重放、废弃分支沉没成本，Antigravity 双文件 `step_index` 偏移切片与超 160K 分块续读、`CHECKPOINT`、`conversation_summaries.db` 锁冲突非阻塞降级，以及软链/轮转/半行/路径穿越保护与持续冷缓存零误报。
- **持久化账本与服务并发接缝**：通过 `StatsStore` + `SessionStatsService` + `contributeRpc` 验证 `v1 → v2` 无损升级、轻元数据零正文复制、配置热切换与启动 `read()/subscribe()` 乱序世代隔离、无 watcher 归档清理偏移缓存、一对多步映射替代防双算与长会话打破 32 页截断。
- **客户端 UI 与配置迁移接缝**：覆盖宽屏/compact × 明暗主题下的数据源徽标、白盒基座与未调用工具税、KV Cache 诊断、文件返工与报错聚类、Pi 分支与 Agy 子树、超限分块续读，以及 `v1/v2/v3 → v4` 无损迁移与 `kit/client` 冲突保护。

## 核心不变量

- **未启用拒绝、长驻订阅连接隔离、在途代际屏障（含配置热切换）与零 `agent.open.before`**：`server/rpc.ts` 同步预注册全部订阅与 RPC，未启用/停机/`reset`/配置热切换后在每个异步边界拦截旧任务写库与旧详情返回；一次性 RPC 与 hooks 的短命 `context.paseo` 不得覆盖已活跃 `watch` 订阅的长驻连接；`server/settings.ts` 仅注册一次设置并经 `runtime.ts` 共享，启动 `read()` 不得倒灌覆盖较新 `subscribe()` 通知；严禁注册 `agent.open.before`（验证：[runtime.test.ts](../tests/runtime.test.ts)、[local-enricher.test.ts](../tests/local-enricher.test.ts)）。
- **本地增强只读安全边界、文件身份复核、零阻塞 SQLite 与无损降级**：拒绝软链、非法 `conversationId` 路径穿越与目录扫描；偏移索引绑定文件身份与完整行结束字节，详情读回复核 `fstat` 身份与目标记录身份（不符即失效降级）；Antigravity `conversation_summaries.db` 以 `{ readOnly: true }` + `busy_timeout = 0` 立即失败防阻塞主事件循环；任何坏行、缺失句柄或锁冲突均无损降级为 SDK 模式（验证：[local-enricher.test.ts](../tests/local-enricher.test.ts)、[runtime.test.ts](../tests/runtime.test.ts)）。
- **`stats.sqlite` `v1 → v2` 无损升级、原文零复制与独立归档清理**：升级绝不 `DROP` 既有 `agent_records`/`turn_records`；仅持久化轻结构化元数据与偏移缓存，严禁复制完整聊天正文或大段工具输出；`rewind`/`replacement`/`reset` 同步清理失效缓存，`agent.archive.after` 即使在 watcher 已释放时仍独立清理 `local_offset_cache` 并阻断归档前写回（验证：[local-enricher.test.ts](../tests/local-enricher.test.ts)、[runtime.test.ts](../tests/runtime.test.ts)）。
- **Pi / Antigravity 精确数值替代、动态基座与 `context_edit` 历史重放、以及反假阳性诊断**：API step 一对多映射并替代同口径 SDK usage 防双算；Pi canonical 历史优先确定活跃叶、`sections`/`toolsAdded`/`toolsRemoved` 与 `context_edit` 严格按时点重放且 `reasoning` 不与 `output` 双算；Antigravity 双文件严格按 `step_index` 关联并支持超 160K 分块续读与统一 `timingSource`；KV Cache 诊断仅在前步存在有效缓存读量时触发，重复读按区间去重、报错解决按同类目标/检查身份判定（验证：[local-enricher.test.ts](../tests/local-enricher.test.ts)、[statistics.test.ts](../tests/statistics.test.ts)、[projection.test.ts](../tests/projection.test.ts)）。
- **稳定 `turnKey` 幂等融合与无权限污染并发耗时**：保留既有双源三级精度、`averageTps` 去首块去死区、互斥墙钟守恒与去授权等待 `parallelSavedMs` 全部红线；本地历史工具耗时仅回填无实时观测值的工具，绝不覆盖实时权限互斥拆分（验证：[statistics.test.ts](../tests/statistics.test.ts)、[runtime.test.ts](../tests/runtime.test.ts)）。
- **设置 `v1 / v2 / v3 → v4` 无损直迁与 `kit/client` 冲突保护**：`{}` 与历史 `v1`/`v2`/`v3` 配置无损迁移至 `v4` 并即时生效，配置页锁定 `revision` 保护未保存草稿（验证：[settings.test.tsx](../tests/settings.test.tsx)）。
- **恒定纯图标胶囊、提醒分级平衡、上下文净变化与基座口径统一、弹性无纵滚泳道、零跳跃悬浮详情抽屉与三页签响应式交互**：胶囊全程保持 `label === ""`；洞察提醒严格按 `danger > warning > default > ok` 排序，胶囊弹窗默认最多展示 2 条单行紧凑提醒且 2×2 四维卡首屏可见，总览默认展示前 3 条并折叠长明细；时间轴泳道取消内层纵向滚动并将轮次筛选并入泳道顶部可点击轮次标尺（收起泳道时保留独立轮次筛选条），由 `buildSwimlaneLayout` 统一输出自适应弹性轴高（1 路 `18px`、2～7 路 `24px～59px` 保持 `9px～7px` 舒适条厚、8～11 路封顶 `60px` 且任意并发均满足 `barHeight >= 4px` 零垂向裁切/重叠）及同轴单步居中几何；时间轴与上下文顶部驾驶舱高度及底部留白与详情抽屉开关解耦（悬浮覆盖抽屉绝不压缩列表视口或触发关闭回弹），泳道/条目/重点定位仅在目标位于未遮挡视口之外时温和滚动；时间轴泳道块/动作行与上下文节点/条目/DNA/变化事件均支持再次点击取消选中（深链跳转不误取消）；上下文累计柱图默认 `仅看对话`（保留柱顶实测窗口总值标注）并可切 `含基座`，历史回溯组成仅在节点具备独立实测锚点时计入当轮基座（绝不倒推最新基座）；上下文 `净变化` 浏览器精确还原选中轮/步区间 `(prevOrder, targetOrder]` 的新增、裁剪与压缩/移除条目且 `sum(deltaTokens)` 与可见上下文净变化守恒；三页签与上下文三子视图在宽屏与 `compact` 下无溢出且可重入深链定位（验证：[ui.test.tsx](../tests/ui.test.tsx)、[projection.test.ts](../tests/projection.test.ts)、[statistics.test.ts](../tests/statistics.test.ts)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-12-20 | 服务端 daemon 采集 + `node:sqlite` WAL 全轮次持久化，声明式胶囊 + 侧栏面板，去首块 `averageTps` 与互斥墙钟归因 | 否决纯客户端易失内存、`agent.open.before`、命令式宽胶囊与含首块栅栏误差测速 | Paseo 原生提供全量细粒度性能账本时重评 |
| 2026-12-21 | 胶囊锁死恒定纯图标（`label === ""`）+ 聊天底部极简内联实时状态行（`addChatFooterItem`） | 否决在原生 `<ComposerPill>` 输出动态阶段文本与重边框底部卡片 | Paseo SDK 为胶囊开放定宽样式约束时重评 |
| 2026-12-25 | 四维正交分类（速度/上下文/用量/工具）与 `总览 / 时间轴 / 上下文` 三页签工作台 | 否决非正交分类及将甘特图塞入 `360×440` Popover | 宿主提供原生单会话多标签观测容器时重评 |
| 2026-12-26 | 撤除旧「不读本地日志」与「零明文落盘」约束，采用「SDK 实时底座 + 可插拔可降级本地日志增强（首期 Pi & Antigravity）+ 轻元数据落盘与零复制偏移读取」，并采纳方案前审全部 11 项加固（canonical 优先活跃叶、一对多替代映射、配置热切换代际屏障、文件身份+完整行偏移、超 160K 分块续读、`busy_timeout=0`、动态 `system`/`context_edit` 重放、反冷缓存误报与无 watcher 归档清理） | 否决本地文件替代 SDK 实时流、全量正文镜像进 `stats.sqlite`、Pi 缺失句柄泛目录扫描、按行序号配对 Antigravity 双文件、主线程 `busy_timeout=1000` 阻塞与静态布尔 `contextEdited` 倒灌历史 | 后续迭代扩展 Codex / Claude Code 或规划独立跨会话大盘时重评 |
| 2026-12-27 | 重构三页签与胶囊弹窗信息架构：统一提醒按严重度排序与弹窗 2 条单行+2×2 栅格平衡、总览 Hero KPI+次级明细默认折叠、时间轴固定驾驶舱同屏联动+取消选中+轴/状态筛选、上下文固定驾驶舱+三二级子视图（`浏览与组成`/`变化与压缩`/`缓存与基座`）及时间线与浏览器共享 `累计总量/净变化` 区间增量还原 | 否决保持上下文 8 区块单页纵向平铺或仅做手风琴折叠、否决浏览器独立开关割裂时间线口径、否决净变化遗漏压缩/裁剪条目导致压缩轮看似空白、否决时间轴拆成泳道/列表互斥子视图割裂同屏对照 | 宿主支持原生多列分屏面板或提供自定义弹窗高度约束时重评 |
| 2026-12-27 | 上下文历史轮实测基座上下口径统一 + 累计柱图默认「仅看对话」（柱顶标注窗口实测总值）且可切「含基座」；时间轴与上下文详情检查器改为底部悬浮覆盖抽屉 + 锁定驾驶舱高度 + 恒定底部留白 + 视口外按需温和滚入 | 否决流式停靠底栏随选中开关压缩驾驶舱与列表视口（导致关闭时 `maxScroll` 夹紧下坠）、否决泳道定位在条目已可见时强行重居中、否决未选中时常驻空白详情占位栏浪费垂直空间、否决历史回溯一刀切屏蔽自带实测窗口锚点的当轮基座 | 宿主提供原生侧滑详情抽屉或双列主从容器时重评 |
| 2026-12-27 | 执行泳道采用弹性堆叠压缩（方案 B2 放宽版：1 路 `18px/12px`、2～7 路 `24px～59px` 保留 `9px～7px` 条厚、8～11 路封顶 `60px` 且 ≥12 路保底 `4px`）+ 取消泳道内层纵滚 + 轮次筛选并入泳道顶部标尺（折叠泳道时保留轮次行）+ 悬浮抽屉顶部追加同组并行切换条 | 否决 `×k` 聚合簇隐藏并发错峰起止形状（方案 A）、否决 `36px` 过紧封顶导致 5～7 路并发条厚过细难读、否决保留 `156px` 泳道内层纵滚制造双层嵌套滚动条与独立轮次胶囊行浪费顶部高度 | 宿主支持独立宽画布性能火焰图窗口时重评 |
