import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const precisionSourceSchema = z.enum(["exact", "calibrated", "estimated"]);
export type PrecisionSource = z.infer<typeof precisionSourceSchema>;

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
  percent: z.number().min(0).max(1000).nullable(),
  tone: healthToneSchema,
  compactions: z.number().int().nonnegative(),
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
});
export type SpeedStats = z.infer<typeof speedStatsSchema>;

export const latencyStatsSchema = z.object({
  lastTurnTtftMs: z.number().nonnegative().nullable(),
  averageTtftMs: z.number().nonnegative().nullable(),
  ttftSamples: z.number().int().nonnegative(),
});
export type LatencyStats = z.infer<typeof latencyStatsSchema>;

export const timeSplitSchema = z.object({
  observedWallMs: z.number().nonnegative().nullable(),
  modelMs: z.number().nonnegative().nullable(),
  toolWallMs: z.number().nonnegative().nullable(),
  toolCumulativeMs: z.number().nonnegative().nullable(),
  permissionMs: z.number().nonnegative().nullable(),
  modelShare: z.number().min(0).max(1).nullable(),
  toolShare: z.number().min(0).max(1).nullable(),
  permissionShare: z.number().min(0).max(1).nullable(),
});
export type TimeSplit = z.infer<typeof timeSplitSchema>;

export const toolStatSchema = z.object({
  name: z.string(),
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
});
export type HealthAlert = z.infer<typeof healthAlertSchema>;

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
  speed: speedStatsSchema,
  latency: latencyStatsSchema,
  timeSplit: timeSplitSchema,
  toolBreakdown: z.array(toolStatSchema),
  recentTurns: z.array(turnSummarySchema),
  nativeMetrics: z.array(nativeMetricSchema),
  alerts: z.array(healthAlertSchema),
  calibration: calibrationSchema,
  updatedAt: z.number(),
});
export type AgentStatsSnapshot = z.infer<typeof agentStatsSnapshotSchema>;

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

export function createEmptySnapshot(agentId: string, status: "loading" | "ready" | "error" = "loading", warning = ""): AgentStatsSnapshot {
  return {
    agentId,
    status,
    partial: false,
    warning,
    agentMeta: { provider: null, model: null, thinkingOptionId: null, status: null },
    livePhase: { kind: status === "error" ? "error" : "idle", label: status === "error" ? "读取失败" : "空闲", detail: null, startedAt: null, elapsedMs: 0 },
    counts: { rounds: 0, steps: 0, tools: 0, toolsCompleted: 0, toolsFailed: 0, toolsCanceled: 0, compactions: 0 },
    context: { usedTokens: null, maxTokens: null, percent: null, tone: "default", compactions: 0, inputTokens: null, cachedInputTokens: null, outputTokens: null, totalCostUsd: null },
    cache: { hitPercent: null, tone: "default", scope: "none" },
    speed: {
      liveTps: null,
      liveTpsByWindow: { w1: null, w3: null, w5: null },
      lastTurnTps: null,
      lastTurnSource: null,
      averageTps: null,
      averageSource: null,
    },
    latency: { lastTurnTtftMs: null, averageTtftMs: null, ttftSamples: 0 },
    timeSplit: {
      observedWallMs: null,
      modelMs: null,
      toolWallMs: null,
      toolCumulativeMs: null,
      permissionMs: null,
      modelShare: null,
      toolShare: null,
      permissionShare: null,
    },
    toolBreakdown: [],
    recentTurns: [],
    nativeMetrics: [],
    alerts: [],
    calibration: { factor: 1, samples: 0 },
    updatedAt: 0,
  };
}
