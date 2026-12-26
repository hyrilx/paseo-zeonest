# 会话洞察本地日志增强与轻元数据持久化实施计划（临时过程稿，合入 main 前删除）

> 已完成卡点 A 方案前审（`Astra Review` / `pi/openai/gpt-6.3-astra`，1 轮，`P0=0 / P1=8 / P2=3`，11/11 全部采纳并吸收进 `spec.md` 与下方实施细则）。

## 卡点 A 审查吸收清单（全部落实到代码与接缝测试）
1. **Pi 活跃叶裁定（P1 #1）**：canonical 活跃历史 + `retirements` 优先于文件末节点；按 canonical 尾部锚点（`toolCallId`、用户/助手消息时间戳与正文前缀）在 DAG 中匹配唯一活跃叶；`branch()`/`resetLeaf()` 后未追加新消息致无法唯一确认活跃叶时，降级分支沉没成本结论，绝不复活已撤回节点。
2. **API Step 一对多映射与替代而非累加（P1 #2）**：每个本地 LLM 请求拥有独立 `apiStepId`（Pi `entry.id`，Agy `step:<step_index>`），一对多映射到 canonical turn/action；已匹配本地 usage **替代而非累加**同口径 SDK usage，仅挂载到该步主思考/回复节点不向并行兄弟工具重复摊派；未匹配记录绝不按数组下标强配或伪造 canonical `seq`。
3. **配置热切换代际屏障（P1 #3）**：新增单调 `enrichmentConfigGen`，配置变化同步递增 `enrichmentConfigGen` 与所有 watcher 的 `projectionVersion` 并清缓存；`server/index.ts` 先 `subscribe()` 再 `read()` 并以事件序号防旧 `read()` 倒灌覆盖较新订阅；配置未确认或 `invalid` 时不启动本地文件读取；在途 backfill/inspect/detail/持久化写入前均复验 `enrichmentConfigGen`。
4. **文件身份 + 完整行偏移 + 读回复核 + `step_index` 关联（P1 #4）**：偏移缓存绑定 `(dev, ino, sizeBytes, mtimeMs, prefixSha256, committedByteEnd)`；基于原始 `Buffer` 仅提交完整行（防 UTF-8 半字符与未写完行漏读）；`readSliceByOffset` 检查路径组件无软链、`open()` + `fstat(fd)` 复核 `(dev, ino)` 与常规文件，再复核目标记录 ID（`entry.id` / `step_index`）；Antigravity `transcript.jsonl` 与 `transcript_full.jsonl` 严格按 `step_index` 关联。
5. **超 160K 正文分块续读 + 统一 `timingSource` 四值枚举（P1 #5）**：`action-detail` 新增可选 `charOffset`（及 `body` 返回 `nextCharOffset`），允许安全分块续读超过 `160_000` 字符的单条超大正文；`timelineActionNodeSchema.timingSource` 与 `actionDetailPayloadSchema.timing.timingSource` 统一为 `"observed" | "local" | "timeline" | "running"`。
6. **Pi 动态白盒基座 & `context_edit` 时点重放（P1 #6）**：沿活跃路径顺序重放 `message/system`（合并 `sections`、`null` 键删除、`toolsAdded` 与 `toolsRemoved` 及 `compaction.systemMessage`）；为每个上下文条目记录有序 `contextEdits: Array<{ editOrder, actionOrder, tokensAfter, removed }>`，使 `reconstructContextAtOrder(projection, targetOrder)` 精确应用 `<= targetOrder` 的最后一次编辑而不倒灌历史快照。
7. **Antigravity SQLite 主线程零阻塞（P1 #7）**：`conversation_summaries.db` 固定 `{ readOnly: true }` + `PRAGMA query_only = ON; PRAGMA busy_timeout = 0;`；遇 `SQLITE_BUSY`/`SQLITE_LOCKED` 立即返回并仅降级 `subagentTree`，在 `finally` 立即关闭连接后再读后代 `transcript.jsonl`。
8. **KV Cache 失效反假阳性判定（P1 #8）**：仅当 `prevCacheRead >= 500` 且 `prevHitPercent >= 25`（且 `prevTotalPrompt >= 2000`）时，检测 `prevHitPercent - currHitPercent >= 20` 或 `currCacheRead <= prevCacheRead * 0.75`；仅在具备前缀哈希变更证据时断言 `prefix_mutated`，无结构变更证据时标 `unknown`。
9. **无 watcher 归档独立清理偏移缓存（P2 #9）**：拆离 `onHookAgentClosed` 与 `onHookAgentArchived`，归档直接按 `agentId` 清理 `local_offset_cache` 并记归档代际阻断在途写回。
10. **区间去重重复读 & 同目标报错解决（P2 #10）**：按文件路径维护已读 `[offset, end)` 区间集合，仅重叠区间算重复读浪费，文件写改或压缩后重置；报错聚类仅在后续同类工具针对同一 `filePath` / `checkKind` / 归一化命令前缀成功时标 `resolved = true`。
11. **Pi 精确路径定位边界（P2 #11）**：从 `PaseoAgent.persistence.nativeHandle` 直接读取（缺失时允许单次 `handle.refresh()` 补取），仍缺失则优雅降级，不做无句柄泛目录扫描。

## 实施切片顺序
1. **切片 1**：`shared/settings.ts`（`v4` + `v1/v2/v3 → v4` 迁移）、`shared/contracts.ts`（统一 `timingSource`、新洞察结构、`charOffset` 续读）、`shared/context-model.ts`（精确 `contextEdits` 时点重放 + `compactionPrecision`）、`shared/format.ts`。
2. **切片 2**：`server/diagnostics.ts`（纯函数：区间感知 `analyzeFileChurn`、同目标感知 `analyzeErrorClusters`、反冷缓存误报 `analyzeCacheDiagnostics`）、`server/pi-enricher.ts`、`server/antigravity-enricher.ts`、`server/local-enricher.ts` + 全面 `tests/local-enricher.test.ts`。
3. **切片 3**：`server/stats-store.ts`（`v1 → v2` 事务无损升级 + `agent_insights_meta` + `local_offset_cache`）、`server/runtime.ts` / `server/settings.ts` / `server/index.ts`（单次设置共享句柄 + 防倒灌热切换 + 独立 `archive` 钩子）、`server/metrics-engine.ts` / `server/projection-engine.ts` / `server/service.ts`（一对多替代融合 + 偏移零截断 + 分块续读）。
4. **切片 4**：加载 `design-taste-frontend`，升级 `client/panel.tsx`、`client/insights-view.tsx`、`client/context-tab.tsx`、`client/timeline-tab.tsx`、`client/action-inspector.tsx`、`client/use-session-inspection.ts`、`client/settings.tsx`。
5. **切片 5**：更新 `README.md` / `feature.json`（`0.6.0`） / `docs/spec.md`（追加 `local-enricher.test.ts` 链接）→ `npm run docs:features` → `npm run check` & `npm pack --dry-run --ignore-scripts` → 卡点 B `/skill:paseo-advisor` 代码审查闭环 → `git commit` → `npm run preview` 端到端与视觉验收。
