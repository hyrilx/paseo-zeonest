import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { categoryIdSchema, type InsightCategoryId } from "./settings";

export const PANEL_TABS = ["overview", "timeline", "context"] as const;
export const panelTabIdSchema = z.enum(PANEL_TABS);
export type PanelTabId = z.infer<typeof panelTabIdSchema>;

export const TIMELINE_AXES = [
  "thinking",
  "read",
  "write",
  "search",
  "shell",
  "web",
  "agent",
  "system",
  "other",
] as const;
export const timelineAxisIdSchema = z.enum(TIMELINE_AXES);
export type TimelineAxisId = z.infer<typeof timelineAxisIdSchema>;

export const CONTEXT_CATEGORIES = [
  "baseline",
  "user",
  "tool_output",
  "tool_input",
  "assistant",
  "reasoning",
  "injected",
] as const;
export const contextCategoryIdSchema = z.enum(CONTEXT_CATEGORIES);
export type ContextCategoryId = z.infer<typeof contextCategoryIdSchema>;

export const CHECK_KINDS = ["test", "typecheck", "lint", "build"] as const;
export const checkKindSchema = z.enum(CHECK_KINDS);
export type CheckKind = z.infer<typeof checkKindSchema>;

export const precisionSourceSchema = z.enum(["exact", "calibrated", "estimated"]);
export type PrecisionSource = z.infer<typeof precisionSourceSchema>;

export const timingSourceSchema = z.enum(["observed", "local", "timeline", "running"]);
export type TimingSource = z.infer<typeof timingSourceSchema>;

export const enrichmentModeSchema = z.enum(["local", "sdk_only", "degraded", "disabled"]);
export type EnrichmentMode = z.infer<typeof enrichmentModeSchema>;

export const enrichmentProviderSchema = z.enum(["pi", "antigravity"]);
export type EnrichmentProvider = z.infer<typeof enrichmentProviderSchema>;

export const enrichmentStatusSchema = z.object({
  mode: enrichmentModeSchema,
  provider: enrichmentProviderSchema.nullable(),
  label: z.string(),
  detail: z.string().nullable(),
  fileLabel: z.string().nullable(),
  lastSyncedAt: z.number().nonnegative().nullable(),
});
export type EnrichmentStatus = z.infer<typeof enrichmentStatusSchema>;

export const costBreakdownSchema = z.object({
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  cacheRead: z.number().nonnegative(),
  cacheWrite: z.number().nonnegative(),
  total: z.number().nonnegative(),
  totalFromProvider: z.boolean().optional(),
});
export type CostBreakdown = z.infer<typeof costBreakdownSchema>;

export const fileChurnEntrySchema = z.object({
  path: z.string(),
  reads: z.number().int().nonnegative(),
  writes: z.number().int().nonnegative(),
  edits: z.number().int().nonnegative(),
  totalTouches: z.number().int().nonnegative(),
  linesAdded: z.number().int().nonnegative(),
  linesRemoved: z.number().int().nonnegative(),
  repeatReadCount: z.number().int().nonnegative(),
  estimatedWastedReadTokens: z.number().nonnegative(),
});
export type FileChurnEntry = z.infer<typeof fileChurnEntrySchema>;

export const errorClusterSchema = z.object({
  fingerprint: z.string(),
  toolName: z.string(),
  sampleMessage: z.string(),
  count: z.number().int().positive(),
  firstTurnIndex: z.number().int().positive(),
  lastTurnIndex: z.number().int().positive(),
  resolved: z.boolean(),
  isThrashing: z.boolean(),
  lastActionId: z.string().nullable().optional(),
  lastSeqStart: z.number().int().nonnegative().nullable().optional(),
});
export type ErrorCluster = z.infer<typeof errorClusterSchema>;

export const checkHistoryEntrySchema = z.object({
  kind: checkKindSchema,
  commandSummary: z.string(),
  status: z.enum(["passed", "failed", "canceled"]),
  turnIndex: z.number().int().positive(),
  actionId: z.string().nullable().optional(),
  seqStart: z.number().int().nonnegative().nullable().optional(),
});
export type CheckHistoryEntry = z.infer<typeof checkHistoryEntrySchema>;

export const cacheDropReasonSchema = z.enum([
  "compaction",
  "context_edit",
  "model_switch",
  "system_changed",
  "tools_changed",
  "ttl_or_eviction",
  "prefix_mutated",
  "unknown",
]);
export type CacheDropReason = z.infer<typeof cacheDropReasonSchema>;

export const cacheDropDiagnosticSchema = z.object({
  id: z.string(),
  apiStepId: z.string(),
  stepOrder: z.number().int().positive(),
  turnIndex: z.number().int().positive(),
  timestamp: z.number().nonnegative(),
  prevHitPercent: z.number().min(0).max(100),
  currHitPercent: z.number().min(0).max(100),
  dropPercent: z.number().min(0).max(100),
  prevCacheReadTokens: z.number().nonnegative(),
  currCacheReadTokens: z.number().nonnegative(),
  reason: cacheDropReasonSchema,
  detail: z.string(),
  estimatedExtraInputTokens: z.number().nonnegative(),
  estimatedExtraCostUsd: z.number().nonnegative().nullable(),
  actionId: z.string().nullable().optional(),
  seqStart: z.number().int().nonnegative().nullable().optional(),
});
export type CacheDropDiagnostic = z.infer<typeof cacheDropDiagnosticSchema>;

export const branchSummarySchema = z.object({
  activeLeafConfirmed: z.boolean(),
  totalEntries: z.number().int().nonnegative(),
  activeBranchEntries: z.number().int().nonnegative(),
  abandonedBranchCount: z.number().int().nonnegative(),
  abandonedEntries: z.number().int().nonnegative(),
  sunkInputTokens: z.number().nonnegative(),
  sunkOutputTokens: z.number().nonnegative(),
  sunkCostUsd: z.number().nonnegative().nullable(),
});
export type BranchSummary = z.infer<typeof branchSummarySchema>;

export const subagentNodeSchema = z.object({
  conversationId: z.string(),
  parentConversationId: z.string().nullable(),
  title: z.string(),
  agentName: z.string(),
  status: z.string(),
  depth: z.number().int().nonnegative(),
  coordinator: z.boolean(),
  stepCount: z.number().int().nonnegative(),
  inputTokens: z.number().nonnegative(),
  cacheReadTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  lastModifiedAt: z.number().nonnegative().nullable(),
});
export type SubagentNode = z.infer<typeof subagentNodeSchema>;

export const subagentTreeSchema = z.object({
  rootConversationId: z.string(),
  parentConversationId: z.string().nullable(),
  totalDescendants: z.number().int().nonnegative(),
  maxDepth: z.number().int().nonnegative(),
  degradedReason: z.string().nullable(),
  aggregateInputTokens: z.number().nonnegative(),
  aggregateCacheReadTokens: z.number().nonnegative(),
  aggregateOutputTokens: z.number().nonnegative(),
  aggregateSteps: z.number().int().nonnegative(),
  nodes: z.array(subagentNodeSchema),
});
export type SubagentTree = z.infer<typeof subagentTreeSchema>;

export const baselineSectionSchema = z.object({
  id: z.string(),
  label: z.string(),
  tokens: z.number().nonnegative(),
  chars: z.number().int().nonnegative(),
});
export type BaselineSection = z.infer<typeof baselineSectionSchema>;

export const toolSchemaEntrySchema = z.object({
  name: z.string(),
  sourceKind: z.enum(["builtin", "mcp", "custom"]),
  sourceLabel: z.string(),
  schemaTokens: z.number().nonnegative(),
  calledCount: z.number().int().nonnegative(),
  unused: z.boolean(),
  description: z.string().optional(),
});
export type ToolSchemaEntry = z.infer<typeof toolSchemaEntrySchema>;

export const contextItemEditSchema = z.object({
  editActionOrder: z.number().int().positive(),
  tokensAfter: z.number().nonnegative(),
  removed: z.boolean(),
});
export type ContextItemEdit = z.infer<typeof contextItemEditSchema>;

export const compactionSummaryRecordSchema = z.object({
  actionOrder: z.number().int().positive(),
  /** Verified unified projected actionOrder aligned with `stepPoints`; null when unmatched. */
  projectedActionOrder: z.number().int().positive().nullable().optional(),
  summary: z.string(),
  tokensBefore: z.number().nonnegative().nullable(),
  tokensAfter: z.number().nonnegative().nullable(),
  readFiles: z.array(z.string()),
  modifiedFiles: z.array(z.string()),
});
export type CompactionSummaryRecord = z.infer<typeof compactionSummaryRecordSchema>;

export const healthToneSchema = z.enum(["default", "ok", "warning", "danger"]);
export type HealthTone = z.infer<typeof healthToneSchema>;

export const livePhaseKindSchema = z.enum([
  "idle",
  "prefill",
  "reasoning",
  "streaming",
  "tool",
  "permission",
  "thinking",
  "error",
]);
export type LivePhaseKind = z.infer<typeof livePhaseKindSchema>;

export const livePhaseSchema = z.object({
  kind: livePhaseKindSchema,
  label: z.string(),
  detail: z.string().nullable(),
  startedAt: z.number().nullable(),
  elapsedMs: z.number().nonnegative(),
});
export type LivePhase = z.infer<typeof livePhaseSchema>;

export const countsSchema = z.object({
  rounds: z.number().int().nonnegative(),
  steps: z.number().int().nonnegative(),
  tools: z.number().int().nonnegative(),
  toolsCompleted: z.number().int().nonnegative(),
  toolsFailed: z.number().int().nonnegative(),
  toolsCanceled: z.number().int().nonnegative(),
  compactions: z.number().int().nonnegative(),
});
export type SessionCounts = z.infer<typeof countsSchema>;

export const contextHealthSchema = z.object({
  usedTokens: z.number().nonnegative().nullable(),
  maxTokens: z.number().positive().nullable(),
  remainingTokens: z.number().nonnegative().nullable(),
  percent: z.number().min(0).max(1000).nullable(),
  tone: healthToneSchema,
  compactions: z.number().int().nonnegative(),
  reclaimedTokens: z.number().nonnegative().nullable(),
  avgTurnGrowthTokens: z.number().nullable(),
  estimatedTurnsRemaining: z.number().int().nonnegative().nullable(),
  topCategory: contextCategoryIdSchema.nullable(),
  topCategoryPercent: z.number().min(0).max(100).nullable(),
  inputTokens: z.number().nonnegative().nullable(),
  cachedInputTokens: z.number().nonnegative().nullable(),
  outputTokens: z.number().nonnegative().nullable(),
  totalCostUsd: z.number().nonnegative().nullable(),
});
export type ContextHealth = z.infer<typeof contextHealthSchema>;

export const cacheHealthSchema = z.object({
  hitPercent: z.number().min(0).max(100).nullable(),
  tone: healthToneSchema,
  scope: z.enum(["last_turn", "session", "none"]),
});
export type CacheHealth = z.infer<typeof cacheHealthSchema>;

export const usageStatsSchema = z.object({
  inputTokens: z.number().nonnegative().nullable(),
  cachedInputTokens: z.number().nonnegative().nullable(),
  cacheWriteTokens: z.number().nonnegative().nullable().optional(),
  outputTokens: z.number().nonnegative().nullable(),
  reasoningTokens: z.number().nonnegative().nullable().optional(),
  totalBillableTokens: z.number().nonnegative().nullable(),
  ioRatio: z.number().nonnegative().nullable(),
  totalCostUsd: z.number().nonnegative().nullable(),
  costBreakdown: costBreakdownSchema.nullable().optional(),
  avgTurnCostUsd: z.number().nonnegative().nullable(),
  maxCostTurnIndex: z.number().int().positive().nullable(),
  maxCostTurnUsd: z.number().nonnegative().nullable(),
  cacheDropPercent: z.number().min(0).max(100).nullable(),
  modelSwitches: z.number().int().nonnegative(),
});
export type UsageStats = z.infer<typeof usageStatsSchema>;

export const executionStatsSchema = z.object({
  avgStepsPerTurn: z.number().nonnegative().nullable(),
  toolSuccessPercent: z.number().min(0).max(100).nullable(),
  toolsTruncated: z.number().int().nonnegative(),
  maxFailStreak: z.number().int().nonnegative(),
  currentFailStreak: z.number().int().nonnegative(),
  repeatedFailTool: z.string().nullable(),
  filesTouched: z.number().int().nonnegative(),
  linesAdded: z.number().int().nonnegative(),
  linesRemoved: z.number().int().nonnegative(),
  checksPassed: z.number().int().nonnegative(),
  checksFailed: z.number().int().nonnegative(),
  lastFailedCheck: checkKindSchema.nullable(),
  fileChurn: z.array(fileChurnEntrySchema).optional(),
  errorClusters: z.array(errorClusterSchema).optional(),
  checkHistory: z.array(checkHistoryEntrySchema).optional(),
});
export type ExecutionStats = z.infer<typeof executionStatsSchema>;

export const liveTpsByWindowSchema = z.object({
  w1: z.number().nonnegative().nullable(),
  w3: z.number().nonnegative().nullable(),
  w5: z.number().nonnegative().nullable(),
});
export type LiveTpsByWindow = z.infer<typeof liveTpsByWindowSchema>;

export const speedStatsSchema = z.object({
  liveTps: z.number().nonnegative().nullable(),
  liveTpsByWindow: liveTpsByWindowSchema,
  lastTurnTps: z.number().nonnegative().nullable(),
  lastTurnSource: precisionSourceSchema.nullable(),
  averageTps: z.number().nonnegative().nullable(),
  averageSource: precisionSourceSchema.nullable(),
  peakTps: z.number().nonnegative().nullable(),
  tpsChangeRatio: z.number().nullable(),
});
export type SpeedStats = z.infer<typeof speedStatsSchema>;

export const latencyStatsSchema = z.object({
  lastTurnTtftMs: z.number().nonnegative().nullable(),
  averageTtftMs: z.number().nonnegative().nullable(),
  maxTtftMs: z.number().nonnegative().nullable(),
  ttftSamples: z.number().int().nonnegative(),
});
export type LatencyStats = z.infer<typeof latencyStatsSchema>;

export const timeSplitSchema = z.object({
  observedWallMs: z.number().nonnegative().nullable(),
  modelMs: z.number().nonnegative().nullable(),
  toolWallMs: z.number().nonnegative().nullable(),
  toolCumulativeMs: z.number().nonnegative().nullable(),
  parallelSavedMs: z.number().nonnegative().nullable(),
  permissionMs: z.number().nonnegative().nullable(),
  modelShare: z.number().min(0).max(1).nullable(),
  toolShare: z.number().min(0).max(1).nullable(),
  permissionShare: z.number().min(0).max(1).nullable(),
  avgTurnWallMs: z.number().nonnegative().nullable(),
  maxTurnWallMs: z.number().nonnegative().nullable(),
  maxTurnIndex: z.number().int().positive().nullable(),
});
export type TimeSplit = z.infer<typeof timeSplitSchema>;

export const toolStatSchema = z.object({
  name: z.string(),
  axis: timelineAxisIdSchema.default("other"),
  count: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  canceled: z.number().int().nonnegative(),
  truncated: z.number().int().nonnegative(),
  totalMs: z.number().nonnegative(),
  avgMs: z.number().nonnegative().nullable(),
  maxMs: z.number().nonnegative().nullable(),
});
export type ToolStat = z.infer<typeof toolStatSchema>;

export const turnSummarySchema = z.object({
  turnKey: z.string(),
  turnIndex: z.number().int().nonnegative(),
  outcome: z.enum(["running", "completed", "failed", "canceled", "historical"]),
  model: z.string().nullable(),
  startedAt: z.number().nullable(),
  endedAt: z.number().nullable(),
  wallMs: z.number().nonnegative().nullable(),
  modelMs: z.number().nonnegative().nullable(),
  toolWallMs: z.number().nonnegative().nullable(),
  permissionMs: z.number().nonnegative().nullable(),
  ttftMs: z.number().nonnegative().nullable(),
  tps: z.number().nonnegative().nullable(),
  tpsSource: precisionSourceSchema.nullable(),
  steps: z.number().int().nonnegative(),
  toolCount: z.number().int().nonnegative(),
  toolFailedCount: z.number().int().nonnegative(),
  outputTokens: z.number().nonnegative().nullable(),
  cacheHitPercent: z.number().min(0).max(100).nullable(),
  costUsd: z.number().nonnegative().nullable(),
  contextUsedTokens: z.number().nonnegative().nullable().optional(),
  source: z.enum(["observed", "native", "fused"]),
});
export type TurnSummary = z.infer<typeof turnSummarySchema>;

export const nativeMetricSchema = z.object({
  label: z.string(),
  value: z.string(),
  tone: healthToneSchema.optional(),
});
export type NativeMetric = z.infer<typeof nativeMetricSchema>;

export const healthAlertSchema = z.object({
  id: z.string(),
  tone: z.enum(["warning", "danger"]),
  message: z.string(),
  category: categoryIdSchema.optional(),
  targetTab: panelTabIdSchema.optional(),
  turnKey: z.string().nullable().optional(),
  turnIndex: z.number().int().positive().nullable().optional(),
  actionId: z.string().nullable().optional(),
  seqStart: z.number().int().nonnegative().nullable().optional(),
});
export type HealthAlert = z.infer<typeof healthAlertSchema>;

export const insightHighlightSchema = z.object({
  id: z.string(),
  category: categoryIdSchema,
  tone: healthToneSchema,
  title: z.string(),
  detail: z.string(),
  badge: z.string().nullable(),
  targetTab: panelTabIdSchema,
  turnKey: z.string().nullable(),
  turnIndex: z.number().int().positive().nullable(),
  actionId: z.string().nullable().optional(),
  seqStart: z.number().int().nonnegative().nullable(),
});
export type InsightHighlight = z.infer<typeof insightHighlightSchema>;

export const agentMetaSchema = z.object({
  provider: z.string().nullable(),
  model: z.string().nullable(),
  thinkingOptionId: z.string().nullable(),
  status: z.string().nullable(),
});
export type AgentMeta = z.infer<typeof agentMetaSchema>;

export const calibrationSchema = z.object({
  factor: z.number().positive(),
  samples: z.number().int().nonnegative(),
});
export type CalibrationInfo = z.infer<typeof calibrationSchema>;

export const agentStatsSnapshotSchema = z.object({
  agentId: z.string(),
  status: z.enum(["loading", "ready", "error"]),
  partial: z.boolean(),
  warning: z.string(),
  agentMeta: agentMetaSchema,
  livePhase: livePhaseSchema,
  counts: countsSchema,
  context: contextHealthSchema,
  cache: cacheHealthSchema,
  usage: usageStatsSchema,
  execution: executionStatsSchema,
  speed: speedStatsSchema,
  latency: latencyStatsSchema,
  timeSplit: timeSplitSchema,
  toolBreakdown: z.array(toolStatSchema),
  recentTurns: z.array(turnSummarySchema),
  nativeMetrics: z.array(nativeMetricSchema),
  alerts: z.array(healthAlertSchema),
  highlights: z.array(insightHighlightSchema),
  calibration: calibrationSchema,
  enrichment: enrichmentStatusSchema.optional(),
  branchSummary: branchSummarySchema.nullable().optional(),
  subagentTree: subagentTreeSchema.nullable().optional(),
  cacheDiagnostics: z.array(cacheDropDiagnosticSchema).optional(),
  updatedAt: z.number(),
});
export type AgentStatsSnapshot = z.infer<typeof agentStatsSnapshotSchema>;

/* ============================================================================
 * On-Demand Read-Only Timeline & Context Projection Contracts
 * ========================================================================== */

export const timelineHighlightSchema = z.object({
  id: z.string(),
  tone: healthToneSchema,
  title: z.string(),
  detail: z.string(),
  badge: z.string().nullable(),
  turnKey: z.string().nullable(),
  turnIndex: z.number().int().positive(),
  actionId: z.string().nullable(),
  seqStart: z.number().int().nonnegative().nullable(),
});
export type TimelineHighlight = z.infer<typeof timelineHighlightSchema>;

export const timelineTurnPartitionSchema = z.object({
  turnKey: z.string(),
  turnIndex: z.number().int().positive(),
  outcome: z.enum(["running", "completed", "failed", "canceled", "historical"]),
  promptExcerpt: z.string(),
  replyExcerpt: z.string(),
  startedAt: z.number().nonnegative(),
  endedAt: z.number().nonnegative().nullable(),
  durationMs: z.number().nonnegative().nullable(),
  actionCount: z.number().int().nonnegative(),
  toolCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  outputTokens: z.number().nonnegative().nullable(),
  costUsd: z.number().nonnegative().nullable(),
});
export type TimelineTurnPartition = z.infer<typeof timelineTurnPartitionSchema>;

export const timelineActionStatusSchema = z.enum(["running", "completed", "failed", "canceled"]);
export type TimelineActionStatus = z.infer<typeof timelineActionStatusSchema>;

export const timelineActionNodeSchema = z.object({
  actionId: z.string(),
  actionOrder: z.number().int().positive(),
  turnKey: z.string(),
  turnIndex: z.number().int().positive(),
  turnActionIndex: z.number().int().positive(),
  axis: timelineAxisIdSchema,
  itemType: z.string(),
  name: z.string(),
  target: z.string(),
  summary: z.string(),
  previewExcerpt: z.string(),
  status: timelineActionStatusSchema,
  startedAt: z.number().nonnegative(),
  endedAt: z.number().nonnegative().nullable(),
  /** Null while running so ongoing blocks never fabricate completion duration. */
  durationMs: z.number().nonnegative().nullable(),
  ttftMs: z.number().nonnegative().nullable(),
  tps: z.number().nonnegative().nullable(),
  tpsSource: precisionSourceSchema.nullable(),
  timingSource: timingSourceSchema,
  seqStart: z.number().int().nonnegative(),
  seqEnd: z.number().int().nonnegative(),
  callId: z.string().nullable(),
  linesAdded: z.number().int().nonnegative(),
  linesRemoved: z.number().int().nonnegative(),
  exitCode: z.number().int().nullable(),
  checkKind: checkKindSchema.nullable(),
  estimatedTokens: z.number().nonnegative(),
  exactTokens: z.number().nonnegative().nullable().optional(),
  stopReason: z.string().nullable().optional(),
  apiStepId: z.string().nullable().optional(),
  attachmentCount: z.number().int().nonnegative(),
  hasDetail: z.boolean(),
});
export type TimelineActionNode = z.infer<typeof timelineActionNodeSchema>;

export const timelineProjectionSchema = z.object({
  activeAxes: z.array(timelineAxisIdSchema),
  totalActiveMs: z.number().nonnegative(),
  parallelSavedMs: z.number().nonnegative().nullable(),
  turns: z.array(timelineTurnPartitionSchema),
  actions: z.array(timelineActionNodeSchema),
  highlights: z.array(timelineHighlightSchema),
  subagentTree: subagentTreeSchema.nullable().optional(),
});
export type TimelineProjection = z.infer<typeof timelineProjectionSchema>;

export const contextHighlightSchema = z.object({
  id: z.string(),
  tone: healthToneSchema,
  title: z.string(),
  detail: z.string(),
  badge: z.string().nullable(),
  targetCategory: contextCategoryIdSchema.nullable(),
  targetActionOrder: z.number().int().positive().nullable(),
  targetItemId: z.string().nullable(),
});
export type ContextHighlight = z.infer<typeof contextHighlightSchema>;

export const contextCompositionRowSchema = z.object({
  category: contextCategoryIdSchema,
  tokens: z.number().nonnegative(),
  sharePercent: z.number().min(0).max(100),
  windowPercent: z.number().min(0).max(1000).nullable(),
  itemCount: z.number().int().nonnegative(),
  deltaTokens: z.number(),
  deltaItems: z.number().int(),
  estimated: z.boolean(),
});
export type ContextCompositionRow = z.infer<typeof contextCompositionRowSchema>;

export const contextMilestoneFlagSchema = z.enum([
  "compaction",
  "context_edit",
  "cache_drop",
  "skill_injection",
  "heavy_output",
  "model_switch",
  "sub_agent",
]);
export type ContextMilestoneFlag = z.infer<typeof contextMilestoneFlagSchema>;

export const contextStepBriefSchema = z.object({
  user: z.string(),
  incoming: z.string(),
  response: z.string(),
  userItemId: z.string().nullable(),
  incomingItemId: z.string().nullable(),
  responseItemId: z.string().nullable(),
});
export type ContextStepBrief = z.infer<typeof contextStepBriefSchema>;

export const contextCategoryTotalsSchema = z.object({
  baseline: z.number().nonnegative(),
  user: z.number().nonnegative(),
  tool_output: z.number().nonnegative(),
  tool_input: z.number().nonnegative(),
  assistant: z.number().nonnegative(),
  reasoning: z.number().nonnegative(),
  injected: z.number().nonnegative(),
});
export type ContextCategoryTotals = z.infer<typeof contextCategoryTotalsSchema>;

export const contextCategoryDeltasSchema = z.object({
  baseline: z.number(),
  user: z.number(),
  tool_output: z.number(),
  tool_input: z.number(),
  assistant: z.number(),
  reasoning: z.number(),
  injected: z.number(),
});
export type ContextCategoryDeltas = z.infer<typeof contextCategoryDeltasSchema>;

export const contextTimelinePointSchema = z.object({
  pointId: z.string(),
  granularity: z.enum(["turn", "step"]),
  order: z.number().int().positive(),
  turnKey: z.string(),
  turnIndex: z.number().int().positive(),
  actionOrder: z.number().int().positive(),
  label: z.string(),
  timestamp: z.number().nonnegative(),
  totalVisibleTokens: z.number().nonnegative(),
  /** Non-null only at temporally aligned points with valid baseline evidence. */
  totalEstimatedWindowTokens: z.number().nonnegative().nullable(),
  netDeltaTokens: z.number(),
  compactedDropTokens: z.number().nonnegative(),
  categories: contextCategoryTotalsSchema,
  deltas: contextCategoryDeltasSchema,
  flags: z.array(contextMilestoneFlagSchema),
  brief: contextStepBriefSchema,
  reportedWindowUsedTokens: z.number().nonnegative().nullable(),
  reportedOutputTokens: z.number().nonnegative().nullable(),
  reportedCacheHitPercent: z.number().min(0).max(100).nullable(),
  reportedCacheWriteTokens: z.number().nonnegative().nullable().optional(),
  reportedReasoningTokens: z.number().nonnegative().nullable().optional(),
  reportedCostUsd: z.number().nonnegative().nullable().optional(),
  stopReason: z.string().nullable().optional(),
});
export type ContextTimelinePoint = z.infer<typeof contextTimelinePointSchema>;

export const contextEventKindSchema = z.enum([
  "heavy_output",
  "skill_injection",
  "compaction",
  "context_edit",
  "cache_drop",
  "model_switch",
]);
export type ContextEventKind = z.infer<typeof contextEventKindSchema>;

export const contextChangeEventSchema = z.object({
  eventId: z.string(),
  kind: contextEventKindSchema,
  turnKey: z.string(),
  turnIndex: z.number().int().positive(),
  actionOrder: z.number().int().positive(),
  actionId: z.string().nullable(),
  itemId: z.string().nullable(),
  timestamp: z.number().nonnegative(),
  title: z.string(),
  source: z.string(),
  /** Null when SDK evidence cannot bound exact reclaimed/injected delta (e.g. compaction without post-occupancy anchor). */
  deltaTokens: z.number().nullable(),
  estimated: z.boolean(),
});
export type ContextChangeEvent = z.infer<typeof contextChangeEventSchema>;

export const contextBrowserItemSchema = z.object({
  itemId: z.string(),
  actionId: z.string(),
  actionOrder: z.number().int().positive(),
  turnKey: z.string(),
  turnIndex: z.number().int().positive(),
  seqStart: z.number().int().nonnegative(),
  seqEnd: z.number().int().nonnegative(),
  category: contextCategoryIdSchema,
  assistantKind: z.enum(["thinking", "tool", "answer"]).nullable(),
  title: z.string(),
  subtitle: z.string(),
  excerpt: z.string(),
  tokens: z.number().nonnegative(),
  exactTokens: z.number().nonnegative().nullable().optional(),
  attachmentCount: z.number().int().nonnegative(),
  /** Action order of the earliest subsequent completed compaction (exact when backed by Pi firstKeptEntryId). */
  estimatedCompactedAtOrder: z.number().int().positive().nullable(),
  compactionPrecision: z.enum(["exact", "estimated"]).optional(),
  /** Ordered Pi context_edit transitions so historical snapshots replay only edits <= targetOrder. */
  contextEdits: z.array(contextItemEditSchema).optional(),
});
export type ContextBrowserItem = z.infer<typeof contextBrowserItemSchema>;

export const observedToolCatalogRowSchema = z.object({
  name: z.string(),
  sourceKind: z.enum(["builtin", "mcp", "custom"]),
  sourceLabel: z.string(),
  calls: z.number().int().nonnegative(),
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  totalTokens: z.number().nonnegative(),
});
export type ObservedToolCatalogRow = z.infer<typeof observedToolCatalogRowSchema>;

export const contextProjectionSchema = z.object({
  windowMaxTokens: z.number().positive().nullable(),
  windowUsedTokens: z.number().nonnegative().nullable(),
  remainingTokens: z.number().nonnegative().nullable(),
  windowPercent: z.number().min(0).max(1000).nullable(),
  baselineTokens: z.number().nonnegative().nullable(),
  baselineReason: z.enum([
    "whitebox_sections",
    "api_anchor",
    "window_anchor",
    "first_turn_prompt",
    "unreported",
    "truncated_history",
  ]),
  baselineSections: z.array(baselineSectionSchema).optional(),
  toolSchemas: z.array(toolSchemaEntrySchema).optional(),
  unusedToolSchemaTokens: z.number().nonnegative().optional(),
  compactionExact: z.boolean().optional(),
  compactionSummaries: z.array(compactionSummaryRecordSchema).optional(),
  cacheDiagnostics: z.array(cacheDropDiagnosticSchema).optional(),
  currentComposition: z.array(contextCompositionRowSchema),
  turnPoints: z.array(contextTimelinePointSchema),
  stepPoints: z.array(contextTimelinePointSchema),
  events: z.array(contextChangeEventSchema),
  items: z.array(contextBrowserItemSchema),
  observedTools: z.array(observedToolCatalogRowSchema),
  highlights: z.array(contextHighlightSchema),
});
export type ContextProjection = z.infer<typeof contextProjectionSchema>;

export const sessionInspectionResponseSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("unchanged"),
    revision: z.string(),
  }),
  z.object({
    mode: z.literal("full"),
    revision: z.string(),
    snapshotToken: z.string(),
    agentId: z.string(),
    epoch: z.string().nullable(),
    truncated: z.boolean(),
    localBacked: z.boolean().optional(),
    enrichment: enrichmentStatusSchema.optional(),
    loadedEntries: z.number().int().nonnegative(),
    generatedAt: z.number().nonnegative(),
    timeline: timelineProjectionSchema,
    context: contextProjectionSchema,
  }),
]);
export type SessionInspectionResponse = z.infer<typeof sessionInspectionResponseSchema>;
export type SessionInspectionFull = Extract<SessionInspectionResponse, { mode: "full" }>;

export const actionAttachmentSummarySchema = z.object({
  name: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().nonnegative(),
  estimatedTokens: z.number().nonnegative(),
});
export type ActionAttachmentSummary = z.infer<typeof actionAttachmentSummarySchema>;

export const truncatedTextBlockSchema = z.object({
  text: z.string(),
  truncated: z.boolean(),
  totalChars: z.number().int().nonnegative(),
  charOffset: z.number().int().nonnegative().optional(),
  nextCharOffset: z.number().int().nonnegative().nullable().optional(),
});
export type TruncatedTextBlock = z.infer<typeof truncatedTextBlockSchema>;

export const actionDetailPayloadSchema = z.object({
  agentId: z.string(),
  snapshotToken: z.string(),
  actionId: z.string(),
  expanded: z.boolean().optional(),
  overview: z.object({
    axis: timelineAxisIdSchema,
    itemType: z.string(),
    name: z.string(),
    status: timelineActionStatusSchema,
    turnIndex: z.number().int().positive(),
    turnActionIndex: z.number().int().positive(),
    target: z.string(),
    summary: z.string(),
    linesAdded: z.number().int().nonnegative(),
    linesRemoved: z.number().int().nonnegative(),
    exitCode: z.number().int().nullable(),
    errorMessage: z.string().nullable(),
    estimatedTokens: z.number().nonnegative(),
    attachments: z.array(actionAttachmentSummarySchema),
  }),
  preview: z.object({
    kind: z.enum(["markdown", "diff", "shell", "search", "fetch", "todo", "sub_agent", "compaction", "text"]),
    title: z.string(),
    body: truncatedTextBlockSchema,
    metaLines: z.array(z.string()),
    todoItems: z.array(
      z.object({
        text: z.string(),
        status: z.enum(["pending", "in_progress", "completed"]),
      }),
    ),
  }),
  params: z.object({
    entries: z.array(z.object({ key: z.string(), value: z.string() })),
    raw: truncatedTextBlockSchema,
  }),
  result: z.object({
    hasResult: z.boolean(),
    isError: z.boolean(),
    body: truncatedTextBlockSchema,
  }),
  raw: truncatedTextBlockSchema,
  timing: z.object({
    startedAt: z.number().nonnegative(),
    endedAt: z.number().nonnegative().nullable(),
    durationMs: z.number().nonnegative().nullable(),
    ttftMs: z.number().nonnegative().nullable(),
    decodeMs: z.number().nonnegative().nullable(),
    tps: z.number().nonnegative().nullable(),
    tpsSource: precisionSourceSchema.nullable(),
    timingSource: timingSourceSchema,
    seqStart: z.number().int().nonnegative(),
    seqEnd: z.number().int().nonnegative(),
  }),
});
export type ActionDetailPayload = z.infer<typeof actionDetailPayloadSchema>;

/* ============================================================================
 * RPC & Subscription Definitions
 * ========================================================================== */

export const watchAgentStatsSubscription = defineSubscription({
  name: "zeonest.session-stats.watch",
  input: z.object({
    agentId: z.string().min(1),
    nonce: z.number().int().nonnegative().optional(),
  }),
  event: agentStatsSnapshotSchema,
});

export const refreshAgentStatsRpc = defineRpc({
  name: "zeonest.session-stats.refresh",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: agentStatsSnapshotSchema,
});

export const resetAgentStatsRpc = defineRpc({
  name: "zeonest.session-stats.reset",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: agentStatsSnapshotSchema,
});

export const inspectAgentSessionRpc = defineRpc({
  name: "zeonest.session-stats.inspect",
  input: z.object({
    agentId: z.string().min(1),
    revision: z.string().optional(),
  }),
  output: sessionInspectionResponseSchema,
});

export const getAgentActionDetailRpc = defineRpc({
  name: "zeonest.session-stats.action-detail",
  input: z.object({
    agentId: z.string().min(1),
    snapshotToken: z.string().min(1),
    actionId: z.string().min(1),
    seqStart: z.number().int().nonnegative(),
    seqEnd: z.number().int().nonnegative(),
    callId: z.string().nullable().optional(),
    expandFull: z.boolean().optional(),
    charOffset: z.number().int().nonnegative().optional(),
  }),
  output: actionDetailPayloadSchema,
});

export function createEmptySnapshot(
  agentId: string,
  status: "loading" | "ready" | "error" = "loading",
  warning = "",
): AgentStatsSnapshot {
  return {
    agentId,
    status,
    partial: false,
    warning,
    agentMeta: { provider: null, model: null, thinkingOptionId: null, status: null },
    livePhase: {
      kind: status === "error" ? "error" : "idle",
      label: status === "error" ? "读取失败" : "空闲",
      detail: null,
      startedAt: null,
      elapsedMs: 0,
    },
    counts: { rounds: 0, steps: 0, tools: 0, toolsCompleted: 0, toolsFailed: 0, toolsCanceled: 0, compactions: 0 },
    context: {
      usedTokens: null,
      maxTokens: null,
      remainingTokens: null,
      percent: null,
      tone: "default",
      compactions: 0,
      reclaimedTokens: null,
      avgTurnGrowthTokens: null,
      estimatedTurnsRemaining: null,
      topCategory: null,
      topCategoryPercent: null,
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      totalCostUsd: null,
    },
    cache: { hitPercent: null, tone: "default", scope: "none" },
    usage: {
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      totalBillableTokens: null,
      ioRatio: null,
      totalCostUsd: null,
      avgTurnCostUsd: null,
      maxCostTurnIndex: null,
      maxCostTurnUsd: null,
      cacheDropPercent: null,
      modelSwitches: 0,
    },
    execution: {
      avgStepsPerTurn: null,
      toolSuccessPercent: null,
      toolsTruncated: 0,
      maxFailStreak: 0,
      currentFailStreak: 0,
      repeatedFailTool: null,
      filesTouched: 0,
      linesAdded: 0,
      linesRemoved: 0,
      checksPassed: 0,
      checksFailed: 0,
      lastFailedCheck: null,
    },
    speed: {
      liveTps: null,
      liveTpsByWindow: { w1: null, w3: null, w5: null },
      lastTurnTps: null,
      lastTurnSource: null,
      averageTps: null,
      averageSource: null,
      peakTps: null,
      tpsChangeRatio: null,
    },
    latency: { lastTurnTtftMs: null, averageTtftMs: null, maxTtftMs: null, ttftSamples: 0 },
    timeSplit: {
      observedWallMs: null,
      modelMs: null,
      toolWallMs: null,
      toolCumulativeMs: null,
      parallelSavedMs: null,
      permissionMs: null,
      modelShare: null,
      toolShare: null,
      permissionShare: null,
      avgTurnWallMs: null,
      maxTurnWallMs: null,
      maxTurnIndex: null,
    },
    toolBreakdown: [],
    recentTurns: [],
    nativeMetrics: [],
    alerts: [],
    highlights: [],
    calibration: { factor: 1, samples: 0 },
    updatedAt: 0,
  };
}
export type { InsightCategoryId };
