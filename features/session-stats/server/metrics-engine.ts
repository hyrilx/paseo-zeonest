import type { AgentMetric, AgentStreamEvent, AgentTimelineItem, AgentUsage } from "@getpaseo/protocol/agent-types";
import {
  CACHE_DROP_REASON_LABELS,
  CHECK_KIND_LABELS,
  CONTEXT_CATEGORY_META,
  formatCost,
  formatDuration,
  formatPercent,
  formatRatio,
  formatTokens,
  sortByHealthSeverity,
} from "../shared/format";
import type {
  AgentMeta,
  AgentStatsSnapshot,
  BranchSummary,
  CacheDropDiagnostic,
  CacheHealth,
  CheckHistoryEntry,
  CheckKind,
  ContextCategoryId,
  ContextHealth,
  CostBreakdown,
  EnrichmentStatus,
  ErrorCluster,
  ExecutionStats,
  FileChurnEntry,
  HealthAlert,
  HealthTone,
  InsightHighlight,
  LivePhase,
  LiveTpsByWindow,
  NativeMetric,
  PrecisionSource,
  SessionCounts,
  SubagentTree,
  TimelineAxisId,
  ToolStat,
  TurnSummary,
  UsageStats,
} from "../shared/contracts";
import {
  analyzeCheckHistory,
  analyzeErrorClusters,
  analyzeFileChurn,
  normalizeCommandResolutionKey,
  type FileActivitySample,
  type ToolExecutionSample,
} from "./diagnostics";
import type { LocalEnrichmentResult } from "./local-enricher-types";
import {
  classifyTimelineItemAxis,
  classifyToolAxis,
  countToolDiffLines,
  detectCheckKind,
  hashPathIdentity,
  measureItemTokenFootprint,
  parseMetricCostUsd,
  parseMetricDurationMs,
  parseMetricPercent,
  parseMetricSpeedTps,
  parseMetricTokenPair,
  sanitizeModelIdentifier,
  sanitizePersistedSessionMetrics,
} from "./classify";

export {
  parseMetricCostUsd,
  parseMetricDurationMs,
  parseMetricPercent,
  parseMetricSpeedTps,
  parseMetricTokenPair,
  sanitizeModelIdentifier,
  sanitizePersistedSessionMetrics,
};

export const MIN_BURST_MS = 5;
export const MAX_ACTIVE_GAP_MS = 2500;
export const STALL_HOLD_MS = 1500;
export const LIVE_MIN_SPAN_MS = 80;
export const LIVE_EWMA_ALPHA = 0.35;
export const MAX_LIVE_WINDOW_MS = 5000;
export const MAX_IDENTITIES = 4096;
export const MAX_RECENT_TURNS_SNAPSHOT = 128;

export const CALIBRATION_MIN = 0.5;
export const CALIBRATION_MAX = 1.8;
export const CALIBRATION_EWMA_KEEP = 0.75;
export const CALIBRATION_EWMA_NEW = 0.25;
export const CALIBRATION_MIN_TOKENS = 20;

const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const ASCII_LETTER_RE = /^[A-Za-z]$/;
const DIGIT_RE = /^[0-9]$/;
const WHITESPACE_RE = /^\s$/;
const ASCII_PUNCT_RE = /^[\x21-\x2F\x3A-\x40\x5B-\x60\x7B-\x7E]$/;

/**
 * Character-class token estimator tuned against modern BPE/SentencePiece tokenizers
 * (o200k / cl100k / Claude / Gemini). Refined further per session via zero-tool calibration.
 */
export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const point of text) {
    if (CJK_RE.test(point)) tokens += 0.68;
    else if (ASCII_LETTER_RE.test(point)) tokens += 0.25;
    else if (DIGIT_RE.test(point)) tokens += 0.38;
    else if (WHITESPACE_RE.test(point)) tokens += 0.18;
    else if (ASCII_PUNCT_RE.test(point)) tokens += 0.42;
    else tokens += 0.55;
  }
  return tokens;
}

export type ProviderUsageScope = "cumulative" | "per_turn" | "unknown";

const CUMULATIVE_PROVIDERS = new Set(["pi", "omp"]);
const PER_TURN_PROVIDERS = new Set(["claude", "codex", "acp", "antigravity"]);

export function classifyProviderUsageScope(provider: string | null | undefined): ProviderUsageScope {
  if (!provider) return "unknown";
  const normalized = provider.trim().toLowerCase();
  if (CUMULATIVE_PROVIDERS.has(normalized)) return "cumulative";
  if (PER_TURN_PROVIDERS.has(normalized)) return "per_turn";
  return "unknown";
}

export interface ParsedNativeMetrics {
  model: string | null;
  speedTps: number | null;
  elapsedMs: number | null;
  modelMs: number | null;
  toolMs: number | null;
  ttftMs: number | null;
  steps: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheHitPercent: number | null;
  costUsd: number | null;
}

export function parseNativeMetrics(metrics: readonly AgentMetric[] | undefined): ParsedNativeMetrics {
  const result: ParsedNativeMetrics = {
    model: null,
    speedTps: null,
    elapsedMs: null,
    modelMs: null,
    toolMs: null,
    ttftMs: null,
    steps: null,
    inputTokens: null,
    outputTokens: null,
    cacheHitPercent: null,
    costUsd: null,
  };
  if (!metrics || metrics.length === 0) return result;
  for (const metric of metrics) {
    const key = metric.label.trim().toLowerCase();
    const val = metric.value.trim();
    if (!val) continue;
    if (key === "model") result.model = sanitizeModelIdentifier(val);
    else if (key === "speed") result.speedTps = parseMetricSpeedTps(val);
    else if (key === "elapsed") result.elapsedMs = parseMetricDurationMs(val);
    else if (key === "model time") result.modelMs = parseMetricDurationMs(val);
    else if (key === "tool time") result.toolMs = parseMetricDurationMs(val);
    else if (key === "ttft" || key === "average ttft") result.ttftMs = parseMetricDurationMs(val);
    else if (key === "steps") {
      const steps = Number(val);
      if (Number.isInteger(steps) && steps >= 0) result.steps = steps;
    } else if (key === "tokens") {
      const pair = parseMetricTokenPair(val);
      if (pair) {
        result.inputTokens = pair.input;
        result.outputTokens = pair.output;
      }
    } else if (key === "cache" || key === "cache (last reply)") {
      result.cacheHitPercent = parseMetricPercent(val);
    } else if (key === "cost") {
      result.costUsd = parseMetricCostUsd(val);
    }
  }
  return result;
}

export interface TurnToolEntry {
  callId: string;
  name: string;
  axis?: TimelineAxisId;
  status: "running" | "completed" | "failed" | "canceled";
  durationMs: number | null;
  truncated: boolean;
  seqStart?: number | null;
}

export interface PersistedTurnRecord {
  turnKey: string;
  turnIndex: number;
  epoch: string | null;
  seqStart: number | null;
  seqEnd: number | null;
  turnId: string | null;
  userMessageKey: string | null;
  provider?: string | null;
  outcome: "completed" | "failed" | "canceled" | "historical";
  source: "observed" | "native" | "fused";
  model: string | null;
  startedAt: number | null;
  endedAt: number | null;
  /** True only when turn_started was observed on live stream without disconnect gaps. */
  completeObserved: boolean;
  modelMs: number | null;
  toolWallMs: number | null;
  toolCumulativeMs: number | null;
  /** Strictly permission-excluded concurrent tool overlap savings ((activeTools - 1) * dt). */
  parallelSavedMs?: number | null;
  permissionMs: number | null;
  ttftSumMs: number;
  ttftCount: number;
  /** First-chunk-excluded active decode tokens (raw uncalibrated estimate). */
  decodeTokens: number;
  /** Active decode duration in ms (0 < dt <= 2500ms). */
  decodeMs: number;
  /** Full turn raw estimated tokens (including first chunks) for apples-to-apples calibration. */
  fullEstimatedTokens: number;
  steps: number;
  toolCount: number;
  toolFailedCount: number;
  toolCanceledCount: number;
  tools: TurnToolEntry[];
  /** Provider-reported per-turn exact metrics (never mixed with stream decodeMs). */
  nativeSpeedTps: number | null;
  nativeModelMs: number | null;
  nativeToolMs: number | null;
  nativeTtftMs: number | null;
  nativeSteps: number | null;
  nativeInputTokens: number | null;
  nativeCachedInputTokens?: number | null;
  nativeOutputTokens: number | null;
  nativeCacheHitPercent: number | null;
  nativeCostUsd: number | null;
  /** Point-in-time context window occupancy captured at turn end (pure numbers, zero prose). */
  contextWindowUsedTokens?: number | null;
  contextWindowMaxTokens?: number | null;
  /** Timeline sequence number at which `contextWindowUsedTokens` was captured (prevents pre-compaction reuse). */
  contextWindowUsedSeq?: number | null;
  compactionPreTokens?: number | null;
  compactionSeq?: number | null;
}

export interface UsageBaseline {
  provider: string | null;
  usageScopeKey: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  totalCostUsd: number | null;
  lastTurnKey: string | null;
}

export function emptyUsageBaseline(): UsageBaseline {
  return {
    provider: null,
    usageScopeKey: null,
    inputTokens: null,
    outputTokens: null,
    cachedInputTokens: null,
    totalCostUsd: null,
    lastTurnKey: null,
  };
}

export interface ExtractedTurnUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  costUsd: number | null;
  cacheHitPercent: number | null;
  contextWindowUsedTokens?: number | null;
  contextWindowMaxTokens?: number | null;
  nextBaseline: UsageBaseline;
}

/**
 * Extracts per-turn exact token/cost deltas while strictly respecting provider usage scope:
 * - cumulative (pi/omp): diffs only when provider & usageScopeKey match and values are contiguous and non-decreasing;
 *   scope change clears prior fields completely; missing fields reset that field's baseline so deltas never span gaps.
 * - per_turn (claude/codex/acp/antigravity): accepts once per turnKey to avoid double counting.
 * - unknown: returns nulls (native snapshot still displayed read-only in context/native sections).
 */
export function resolveTurnUsageDelta(input: {
  provider: string | null;
  usageScopeKey: string | null;
  turnKey: string;
  usage: AgentUsage | undefined;
  baseline: UsageBaseline;
}): ExtractedTurnUsage {
  const { provider, usageScopeKey, turnKey, usage, baseline } = input;
  const ctxUsed =
    typeof usage?.contextWindowUsedTokens === "number" &&
    Number.isFinite(usage.contextWindowUsedTokens) &&
    usage.contextWindowUsedTokens >= 0
      ? usage.contextWindowUsedTokens
      : null;
  const ctxMax =
    typeof usage?.contextWindowMaxTokens === "number" &&
    Number.isFinite(usage.contextWindowMaxTokens) &&
    usage.contextWindowMaxTokens > 0
      ? usage.contextWindowMaxTokens
      : null;

  const empty: ExtractedTurnUsage = {
    inputTokens: null,
    outputTokens: null,
    cachedInputTokens: null,
    costUsd: null,
    cacheHitPercent: null,
    contextWindowUsedTokens: ctxUsed,
    contextWindowMaxTokens: ctxMax,
    nextBaseline: baseline,
  };
  const scope = classifyProviderUsageScope(provider);
  if (scope === "unknown") return empty;

  if (!usage) {
    if (scope === "cumulative" && baseline.lastTurnKey !== turnKey) {
      return {
        ...empty,
        nextBaseline: {
          provider,
          usageScopeKey,
          inputTokens: null,
          outputTokens: null,
          cachedInputTokens: null,
          totalCostUsd: null,
          lastTurnKey: turnKey,
        },
      };
    }
    return empty;
  }

  const inTok = typeof usage.inputTokens === "number" && Number.isFinite(usage.inputTokens) && usage.inputTokens >= 0 ? usage.inputTokens : null;
  const outTok = typeof usage.outputTokens === "number" && Number.isFinite(usage.outputTokens) && usage.outputTokens >= 0 ? usage.outputTokens : null;
  const cachedTok =
    typeof usage.cachedInputTokens === "number" && Number.isFinite(usage.cachedInputTokens) && usage.cachedInputTokens >= 0
      ? usage.cachedInputTokens
      : null;
  const cost =
    typeof usage.totalCostUsd === "number" && Number.isFinite(usage.totalCostUsd) && usage.totalCostUsd >= 0
      ? usage.totalCostUsd
      : null;

  if (scope === "per_turn") {
    if (baseline.lastTurnKey === turnKey) {
      return empty;
    }
    const cacheHitPercent = computeCacheHitPercent(inTok, cachedTok);
    return {
      inputTokens: inTok,
      outputTokens: outTok,
      cachedInputTokens: cachedTok,
      costUsd: cost,
      cacheHitPercent,
      contextWindowUsedTokens: ctxUsed,
      contextWindowMaxTokens: ctxMax,
      nextBaseline: {
        provider,
        usageScopeKey,
        inputTokens: inTok,
        outputTokens: outTok,
        cachedInputTokens: cachedTok,
        totalCostUsd: cost,
        lastTurnKey: turnKey,
      },
    };
  }

  const sameScope =
    baseline.provider !== null &&
    baseline.provider === provider &&
    baseline.usageScopeKey === usageScopeKey;

  if (sameScope && baseline.lastTurnKey === turnKey) {
    return empty;
  }

  const nextBaseline: UsageBaseline = {
    provider,
    usageScopeKey,
    inputTokens: inTok,
    outputTokens: outTok,
    cachedInputTokens: cachedTok,
    totalCostUsd: cost,
    lastTurnKey: turnKey,
  };

  if (!sameScope) {
    return { ...empty, nextBaseline };
  }

  if (
    (outTok !== null && baseline.outputTokens !== null && outTok < baseline.outputTokens) ||
    (inTok !== null && baseline.inputTokens !== null && inTok < baseline.inputTokens)
  ) {
    return { ...empty, nextBaseline };
  }

  const diffContiguous = (curr: number | null, prev: number | null): number | null => {
    if (curr === null || prev === null) return null;
    if (curr < prev) return null;
    return curr - prev;
  };

  const dIn = diffContiguous(inTok, baseline.inputTokens);
  const dOut = diffContiguous(outTok, baseline.outputTokens);
  const dCached = diffContiguous(cachedTok, baseline.cachedInputTokens);
  const dCost = diffContiguous(cost, baseline.totalCostUsd);

  return {
    inputTokens: dIn,
    outputTokens: dOut,
    cachedInputTokens: dCached,
    costUsd: dCost,
    cacheHitPercent: computeCacheHitPercent(dIn, dCached),
    contextWindowUsedTokens: ctxUsed,
    contextWindowMaxTokens: ctxMax,
    nextBaseline,
  };
}

export function computeCacheHitPercent(
  inputTokens: number | null,
  cachedInputTokens: number | null,
  cacheWriteTokens: number | null = 0,
): number | null {
  if (cachedInputTokens === null || cachedInputTokens < 0) return null;
  const uncached = Math.max(0, inputTokens ?? 0);
  const cacheWrite = Math.max(0, cacheWriteTokens ?? 0);
  const total = uncached + cachedInputTokens + cacheWrite;
  if (total <= 0) return null;
  return Math.max(0, Math.min(100, (cachedInputTokens / total) * 100));
}

export function contextHealthTone(percent: number | null): HealthTone {
  if (percent === null) return "default";
  if (percent >= 90) return "danger";
  if (percent >= 75) return "warning";
  return "ok";
}

export function cacheHealthTone(percent: number | null): HealthTone {
  if (percent === null) return "default";
  if (percent < 40) return "danger";
  if (percent < 70) return "warning";
  return "ok";
}

export function buildStableTurnKey(input: {
  turnId?: string | null;
  userMessageKey?: string | null;
  epoch?: string | null;
  seqStart?: number | null;
  fallbackId?: string;
}): string {
  const turnId = input.turnId?.trim();
  if (turnId) return `turn:${turnId}`;
  const userKey = input.userMessageKey?.trim();
  if (userKey) return `user:${userKey}`;
  if (input.epoch && typeof input.seqStart === "number" && Number.isFinite(input.seqStart)) {
    return `epoch:${input.epoch}:seq:${Math.floor(input.seqStart)}`;
  }
  return `live:${input.fallbackId ?? "unknown"}`;
}

export interface CountSignal {
  type: "user" | "output" | "tool" | "compaction";
  id?: string;
  alias?: string;
  turnId?: string;
  toolName?: string;
  toolAxis?: TimelineAxisId;
  toolStatus?: "running" | "completed" | "failed" | "canceled";
  compactionCompleted?: boolean;
}

export function extractCountSignal(item: AgentTimelineItem, turnId?: string): CountSignal | null {
  if (item.type === "user_message") {
    return { type: "user", id: item.messageId, alias: item.clientMessageId, turnId };
  }
  if ((item.type === "assistant_message" || item.type === "reasoning") && item.text.length > 0) {
    return { type: "output", turnId };
  }
  if (item.type === "tool_call") {
    return {
      type: "tool",
      id: item.callId,
      toolName: item.name,
      toolAxis: classifyToolAxis(item.name, item.detail),
      toolStatus: item.status,
      turnId,
    };
  }
  if (item.type === "compaction" && item.status === "completed") {
    return { type: "compaction", compactionCompleted: true, turnId };
  }
  return null;
}

/**
 * Privacy-safe zero-prose telemetry extracted per entry before dropping raw prose/args/paths.
 */
export interface SanitizedEntryTelemetry {
  axis: TimelineAxisId;
  callId?: string;
  filePathHash?: string | null;
  /** Light structured metadata (file path / read interval / command summary / short error excerpt <= 240 chars). */
  filePath?: string | null;
  fileOp?: "read" | "edit" | "write" | null;
  readOffset?: number;
  readLimit?: number;
  readTokens?: number;
  commandSummary?: string | null;
  targetKey?: string | null;
  errorExcerpt?: string | null;
  linesAdded: number;
  linesRemoved: number;
  checkKind?: CheckKind | null;
  checkOk?: boolean | null;
  compactionPreTokens?: number | null;
  visibleTokens: {
    user: number;
    tool_output: number;
    tool_input: number;
    assistant: number;
    reasoning: number;
    injected: number;
  };
}

function extractEntryTelemetry(item: AgentTimelineItem): SanitizedEntryTelemetry {
  const axis = classifyTimelineItemAxis(item);
  const footprint = measureItemTokenFootprint(item, estimateTokens);
  const visibleTokens = {
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };

  if (item.type === "tool_call") {
    if (footprint.isSkillInjection) {
      visibleTokens.injected += footprint.inputTokens + footprint.outputTokens;
    } else {
      visibleTokens.tool_input += footprint.inputTokens;
      visibleTokens.tool_output += footprint.outputTokens;
    }
    const detail = item.detail;
    let filePathHash: string | null = null;
    let filePath: string | null = null;
    let fileOp: "read" | "edit" | "write" | null = null;
    let readOffset: number | undefined;
    let readLimit: number | undefined;
    let readTokens: number | undefined;
    let targetKey: string | null = null;
    let commandSummary: string | null = null;
    if (detail.type === "read" || detail.type === "edit" || detail.type === "write") {
      filePathHash = hashPathIdentity(detail.filePath);
      filePath = detail.filePath.trim() || null;
      fileOp = detail.type;
      targetKey = filePath;
      if (detail.type === "read") {
        readOffset = detail.offset;
        readLimit = detail.limit;
        readTokens = footprint.outputTokens;
      }
    }
    const { added, removed } = countToolDiffLines(detail);
    let checkKind: CheckKind | null = null;
    let checkOk: boolean | null = null;
    if (detail.type === "shell") {
      checkKind = detectCheckKind(detail.command);
      if (checkKind) {
        const firstLine = detail.command.split(/\r?\n/, 1)[0]?.trim() ?? detail.command;
        commandSummary = firstLine.slice(0, 120) || null;
        targetKey = `check:${checkKind}`;
        if (item.status === "failed" || (typeof detail.exitCode === "number" && detail.exitCode !== 0)) {
          checkOk = false;
        } else if (item.status === "completed") {
          checkOk = true;
        }
      } else {
        targetKey = `cmd:${hashPathIdentity(normalizeCommandResolutionKey(detail.command))}`;
      }
    }
    let errorExcerpt: string | null = null;
    if (item.status === "failed" || (detail.type === "shell" && typeof detail.exitCode === "number" && detail.exitCode !== 0)) {
      const rawErr =
        typeof item.error === "string"
          ? item.error
          : item.error
            ? JSON.stringify(item.error)
            : detail.type === "shell"
              ? detail.output ?? `exitCode ${detail.exitCode ?? "non-zero"}`
              : `${item.name} failed`;
      errorExcerpt = rawErr.replace(/\s+/g, " ").trim().slice(0, 240) || null;
    }
    return {
      axis,
      callId: item.callId,
      filePathHash,
      filePath,
      fileOp,
      readOffset,
      readLimit,
      readTokens,
      commandSummary,
      targetKey,
      errorExcerpt,
      linesAdded: added,
      linesRemoved: removed,
      checkKind,
      checkOk,
      visibleTokens,
    };
  }

  visibleTokens[footprint.primaryCategory] += footprint.inputTokens + footprint.outputTokens;
  let compactionPreTokens: number | null = null;
  if (
    item.type === "compaction" &&
    item.status === "completed" &&
    typeof item.preTokens === "number" &&
    Number.isFinite(item.preTokens) &&
    item.preTokens > 0
  ) {
    compactionPreTokens = item.preTokens;
  }
  return {
    axis,
    linesAdded: 0,
    linesRemoved: 0,
    compactionPreTokens,
    visibleTokens,
  };
}

/**
 * Privacy-safe sanitized canonical entry: drops all chat prose and tool arguments/outputs
 * immediately per page so raw timeline content never resides in multi-page buffers.
 */
export interface SanitizedCanonicalEntry {
  provider: string;
  turnId?: string;
  timestamp: string;
  seqStart: number;
  seqEnd: number;
  signal: CountSignal | null;
  turnMetrics?: AgentMetric[];
  telemetry?: SanitizedEntryTelemetry;
}

export function sanitizeCanonicalEntry(entry: {
  provider: string;
  item: AgentTimelineItem;
  turnId?: string;
  timestamp: string;
  seqStart: number;
  seqEnd: number;
  turnMetrics?: AgentMetric[];
}): SanitizedCanonicalEntry {
  const cleanTurnMetrics = sanitizePersistedSessionMetrics(entry.turnMetrics);
  return {
    provider: entry.provider,
    turnId: entry.turnId,
    timestamp: entry.timestamp,
    seqStart: entry.seqStart,
    seqEnd: entry.seqEnd,
    signal: extractCountSignal(entry.item, entry.turnId),
    telemetry: extractEntryTelemetry(entry.item),
    ...(cleanTurnMetrics.length > 0 ? { turnMetrics: cleanTurnMetrics } : {}),
  };
}

function rememberBounded(set: Set<string>, id: string): void {
  set.add(id);
  if (set.size > MAX_IDENTITIES) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
}

export interface StructuralCounter {
  add(signal: CountSignal): void;
  get(): SessionCounts;
  getToolStatuses(): Map<string, { name: string; axis: TimelineAxisId; status: "running" | "completed" | "failed" | "canceled" }>;
}

export function createStructuralCounter(options?: { unbounded?: boolean }): StructuralCounter {
  const unbounded = options?.unbounded === true;
  let rounds = 0;
  let steps = 0;
  let compactions = 0;
  let totalTools = 0;
  let toolsCompleted = 0;
  let toolsFailed = 0;
  let toolsCanceled = 0;
  const users = new Set<string>();
  const tools = new Map<string, { name: string; axis: TimelineAxisId; status: "running" | "completed" | "failed" | "canceled" }>();
  let phase: "none" | "model" | "tools" = "none";
  let currentTurn: string | undefined;

  const adjustStatus = (status: "running" | "completed" | "failed" | "canceled", delta: number) => {
    if (status === "completed") toolsCompleted += delta;
    else if (status === "failed") toolsFailed += delta;
    else if (status === "canceled") toolsCanceled += delta;
  };

  return {
    add(signal) {
      if (signal.turnId && currentTurn !== signal.turnId) {
        phase = "none";
        currentTurn = signal.turnId;
      }
      if (signal.type === "user") {
        const keys = [signal.id, signal.alias].filter((key): key is string => Boolean(key));
        const seen = keys.some((key) => users.has(key));
        for (const key of keys) {
          if (unbounded) users.add(key);
          else rememberBounded(users, key);
        }
        if (seen) return;
        rounds += 1;
        phase = "none";
      } else if (signal.type === "output") {
        if (phase !== "model") steps += 1;
        phase = "model";
      } else if (signal.type === "tool" && signal.id) {
        const existing = tools.get(signal.id);
        const name = signal.toolName || existing?.name || "tool";
        const axis = signal.toolAxis || existing?.axis || classifyToolAxis(name);
        const status = signal.toolStatus ?? existing?.status ?? "running";
        if (!existing) {
          if (!unbounded && tools.size >= MAX_IDENTITIES) {
            const oldest = tools.keys().next().value;
            if (oldest !== undefined) tools.delete(oldest);
          }
          tools.set(signal.id, { name, axis, status });
          totalTools += 1;
          adjustStatus(status, 1);
          if (phase === "none") steps += 1;
          phase = "tools";
        } else {
          if (existing.status !== status) {
            adjustStatus(existing.status, -1);
            adjustStatus(status, 1);
          }
          tools.set(signal.id, { name, axis, status });
        }
      } else if (signal.type === "compaction" && signal.compactionCompleted) {
        compactions += 1;
      }
    },
    get(): SessionCounts {
      return {
        rounds,
        steps,
        tools: totalTools,
        toolsCompleted,
        toolsFailed,
        toolsCanceled,
        compactions,
      };
    },
    getToolStatuses: () => new Map(tools),
  };
}

export interface TimelineRetirement {
  seq: number;
  retireFromSeq: number;
}

export interface CanonicalTimelineEntry {
  provider: string;
  item: AgentTimelineItem;
  turnId?: string;
  timestamp: string;
  seqStart: number;
  seqEnd: number;
  turnMetrics?: AgentMetric[];
}

export function isSeqRetired(seq: number, retirements: readonly TimelineRetirement[]): boolean {
  for (const r of retirements) {
    if (seq >= r.retireFromSeq && seq < r.seq) return true;
  }
  return false;
}

export function isSpanRetired(seqStart: number, seqEnd: number, retirements: readonly TimelineRetirement[]): boolean {
  const hi = Math.max(seqStart, seqEnd);
  for (const r of retirements) {
    if (r.seq > r.retireFromSeq && seqStart < r.seq && hi >= r.retireFromSeq) return true;
  }
  return false;
}

export interface ZeroProseExecutionSummary {
  filesTouched: number;
  linesAdded: number;
  linesRemoved: number;
  checksPassed: number;
  checksFailed: number;
  lastFailedCheck: CheckKind | null;
  lastFailedCheckActionId?: string | null;
  lastFailedCheckSeqStart?: number | null;
  lastFailedCheckTurnKey?: string | null;
  lastFailedCheckTurnIndex?: number | null;
  maxFailStreak: number;
  currentFailStreak: number;
  repeatedFailTool: string | null;
  lastFailedToolActionId?: string | null;
  lastFailedToolSeqStart?: number | null;
  lastFailedToolTurnKey?: string | null;
  lastFailedToolTurnIndex?: number | null;
  fileChurn?: FileChurnEntry[];
  errorClusters?: ErrorCluster[];
  checkHistory?: CheckHistoryEntry[];
}

export interface ZeroProseContextSummary {
  activeVisibleTokens: {
    user: number;
    tool_output: number;
    tool_input: number;
    assistant: number;
    reasoning: number;
    injected: number;
  };
}

export interface CanonicalHistoryProjection {
  counts: SessionCounts;
  turns: PersistedTurnRecord[];
  canonicalToolsByName: Map<string, { count: number; completed: number; failed: number; canceled: number; axis?: TimelineAxisId }>;
  executionSummary: ZeroProseExecutionSummary;
  contextSummary: ZeroProseContextSummary;
}

export function emptyExecutionSummary(): ZeroProseExecutionSummary {
  return {
    filesTouched: 0,
    linesAdded: 0,
    linesRemoved: 0,
    checksPassed: 0,
    checksFailed: 0,
    lastFailedCheck: null,
    lastFailedCheckActionId: null,
    lastFailedCheckSeqStart: null,
    lastFailedCheckTurnKey: null,
    lastFailedCheckTurnIndex: null,
    maxFailStreak: 0,
    currentFailStreak: 0,
    repeatedFailTool: null,
    lastFailedToolActionId: null,
    lastFailedToolSeqStart: null,
    lastFailedToolTurnKey: null,
    lastFailedToolTurnIndex: null,
  };
}

export function emptyContextSummary(): ZeroProseContextSummary {
  return {
    activeVisibleTokens: {
      user: 0,
      tool_output: 0,
      tool_input: 0,
      assistant: 0,
      reasoning: 0,
      injected: 0,
    },
  };
}

/**
 * Replays sanitized canonical entries oldest-first after applying half-open [retireFromSeq, seq)
 * retirements idempotently. Produces exact structural counts, native-turn descriptors, and zero-prose
 * execution/context bucket summaries.
 */
export function projectCanonicalHistory(
  epoch: string,
  entries: readonly (SanitizedCanonicalEntry | CanonicalTimelineEntry)[],
  retirements: readonly TimelineRetirement[] = [],
): CanonicalHistoryProjection {
  const counter = createStructuralCounter({ unbounded: true });
  const activeEntries = entries.filter((entry) => !isSpanRetired(entry.seqStart, entry.seqEnd, retirements));

  interface AccTurn {
    turnOrd: number;
    provider: string;
    turnId: string | null;
    userMessageKey: string | null;
    seqStart: number;
    seqEnd: number;
    startedAt: number | null;
    endedAt: number | null;
    steps: number;
    phase: "none" | "model" | "tools";
    tools: Map<string, TurnToolEntry>;
    metrics: AgentMetric[] | undefined;
    compactionPreTokens: number | null;
    compactionSeq: number | null;
  }

  const accTurns: AccTurn[] = [];
  let current: AccTurn | null = null;
  const seenUsers = new Set<string>();

  const touchedFileHashes = new Set<string>();
  const completedCompactionSeqs: number[] = [];
  const toolTelemetryByCallId = new Map<
    string,
    {
      name: string;
      status: "running" | "completed" | "failed" | "canceled";
      seqStart: number;
      seqEnd: number;
      turnOrd: number;
      telemetry: SanitizedEntryTelemetry;
      compacted: boolean;
    }
  >();
  let activeNonToolTokens = {
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };

  const parseIso = (iso: string): number | null => {
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : null;
  };

  for (const rawEntry of activeEntries) {
    const signal = "signal" in rawEntry ? rawEntry.signal : extractCountSignal(rawEntry.item, rawEntry.turnId);
    const telemetry = "signal" in rawEntry ? (rawEntry.telemetry ?? null) : extractEntryTelemetry(rawEntry.item);
    if (signal) counter.add(signal);

    const ts = parseIso(rawEntry.timestamp);
    const entryTurnId = rawEntry.turnId?.trim() || null;

    let startsNewTurn = false;
    let userMessageKey: string | null = null;
    if (signal?.type === "user") {
      const keys = [signal.id, signal.alias].filter((k): k is string => Boolean(k));
      const seen = keys.some((k) => seenUsers.has(k));
      for (const k of keys) seenUsers.add(k);
      userMessageKey = keys[0] ?? null;
      if (!seen) {
        if (!current) startsNewTurn = true;
        else if (entryTurnId && current.turnId && entryTurnId === current.turnId) startsNewTurn = false;
        else startsNewTurn = true;
      }
    } else if (entryTurnId && (!current || (current.turnId && current.turnId !== entryTurnId))) {
      startsNewTurn = true;
    } else if (!current) {
      startsNewTurn = true;
    }

    if (startsNewTurn || !current) {
      current = {
        turnOrd: accTurns.length + 1,
        provider: rawEntry.provider,
        turnId: entryTurnId,
        userMessageKey,
        seqStart: rawEntry.seqStart,
        seqEnd: rawEntry.seqEnd,
        startedAt: ts,
        endedAt: ts,
        steps: 0,
        phase: "none",
        tools: new Map(),
        metrics: undefined,
        compactionPreTokens: null,
        compactionSeq: null,
      };
      accTurns.push(current);
    } else {
      if (!current.turnId && entryTurnId) current.turnId = entryTurnId;
      if (!current.userMessageKey && userMessageKey) current.userMessageKey = userMessageKey;
      current.seqStart = Math.min(current.seqStart, rawEntry.seqStart);
      current.seqEnd = Math.max(current.seqEnd, rawEntry.seqEnd);
      if (ts !== null) {
        current.startedAt = current.startedAt === null ? ts : Math.min(current.startedAt, ts);
        current.endedAt = current.endedAt === null ? ts : Math.max(current.endedAt, ts);
      }
    }

    if (rawEntry.turnMetrics && rawEntry.turnMetrics.length > 0) {
      const cleanMetrics = sanitizePersistedSessionMetrics(rawEntry.turnMetrics);
      if (cleanMetrics.length > 0) current.metrics = cleanMetrics;
    }

    if (telemetry) {
      if (telemetry.filePathHash) touchedFileHashes.add(telemetry.filePathHash);
      if (telemetry.compactionPreTokens) {
        current.compactionPreTokens = telemetry.compactionPreTokens;
      }
      if (signal?.type === "compaction" && signal.compactionCompleted) {
        current.compactionSeq = rawEntry.seqEnd;
        completedCompactionSeqs.push(rawEntry.seqEnd);
        activeNonToolTokens = { user: 0, tool_output: 0, tool_input: 0, assistant: 0, reasoning: 0, injected: 0 };
        for (const t of toolTelemetryByCallId.values()) t.compacted = true;
      } else if (telemetry.callId) {
        const prev = toolTelemetryByCallId.get(telemetry.callId);
        const crossedRetiredGap = prev
          ? isSpanRetired(prev.seqStart, Math.max(prev.seqEnd, rawEntry.seqEnd), retirements)
          : false;
        const name = signal?.toolName || prev?.name || "tool";
        const status = signal?.toolStatus ?? prev?.status ?? "running";
        toolTelemetryByCallId.set(telemetry.callId, {
          name,
          status,
          seqStart: !prev || crossedRetiredGap ? rawEntry.seqStart : prev.seqStart,
          seqEnd: !prev || crossedRetiredGap ? rawEntry.seqEnd : Math.max(prev.seqEnd, rawEntry.seqEnd),
          turnOrd: !prev || crossedRetiredGap ? current.turnOrd : prev.turnOrd,
          telemetry: {
            ...telemetry,
            linesAdded: Math.max(prev?.telemetry.linesAdded ?? 0, telemetry.linesAdded),
            linesRemoved: Math.max(prev?.telemetry.linesRemoved ?? 0, telemetry.linesRemoved),
            checkKind: telemetry.checkKind ?? prev?.telemetry.checkKind ?? null,
            checkOk: telemetry.checkOk ?? prev?.telemetry.checkOk ?? null,
            visibleTokens: {
              user: Math.max(prev?.telemetry.visibleTokens.user ?? 0, telemetry.visibleTokens.user),
              tool_output: Math.max(prev?.telemetry.visibleTokens.tool_output ?? 0, telemetry.visibleTokens.tool_output),
              tool_input: Math.max(prev?.telemetry.visibleTokens.tool_input ?? 0, telemetry.visibleTokens.tool_input),
              assistant: Math.max(prev?.telemetry.visibleTokens.assistant ?? 0, telemetry.visibleTokens.assistant),
              reasoning: Math.max(prev?.telemetry.visibleTokens.reasoning ?? 0, telemetry.visibleTokens.reasoning),
              injected: Math.max(prev?.telemetry.visibleTokens.injected ?? 0, telemetry.visibleTokens.injected),
            },
          },
          compacted: prev?.compacted ?? false,
        });
      } else {
        activeNonToolTokens.user += telemetry.visibleTokens.user;
        activeNonToolTokens.tool_output += telemetry.visibleTokens.tool_output;
        activeNonToolTokens.tool_input += telemetry.visibleTokens.tool_input;
        activeNonToolTokens.assistant += telemetry.visibleTokens.assistant;
        activeNonToolTokens.reasoning += telemetry.visibleTokens.reasoning;
        activeNonToolTokens.injected += telemetry.visibleTokens.injected;
      }
    }

    if (signal?.type === "output") {
      if (current.phase !== "model") current.steps += 1;
      current.phase = "model";
    } else if (signal?.type === "tool" && signal.id) {
      const existing = current.tools.get(signal.id);
      const crossedRetiredGap =
        existing && existing.seqStart !== null && existing.seqStart !== undefined
          ? isSpanRetired(existing.seqStart, rawEntry.seqEnd, retirements)
          : false;
      if (!existing && current.phase === "none") current.steps += 1;
      current.phase = "tools";
      const name = signal.toolName || existing?.name || "tool";
      current.tools.set(signal.id, {
        callId: signal.id,
        name,
        axis: signal.toolAxis || existing?.axis || classifyToolAxis(name),
        status: signal.toolStatus ?? existing?.status ?? "running",
        durationMs: null,
        truncated: false,
        seqStart: !existing || crossedRetiredGap ? rawEntry.seqStart : (existing.seqStart ?? rawEntry.seqStart),
      });
    }
  }

  const turns: PersistedTurnRecord[] = [];
  const turnKeyByOrd = new Map<number, { turnKey: string; turnIndex: number }>();
  for (let idx = 0; idx < accTurns.length; idx += 1) {
    const acc = accTurns[idx];
    if (!acc) continue;
    const parsed = parseNativeMetrics(acc.metrics);
    const hasNative = acc.metrics !== undefined && acc.metrics.length > 0;
    const toolsList = [...acc.tools.values()];
    const toolFailedCount = toolsList.filter((t) => t.status === "failed").length;
    const toolCanceledCount = toolsList.filter((t) => t.status === "canceled").length;

    const turnKey = buildStableTurnKey({
      turnId: acc.turnId,
      userMessageKey: acc.userMessageKey,
      epoch,
      seqStart: acc.seqStart,
    });
    const turnIndex = idx + 1;
    turnKeyByOrd.set(acc.turnOrd, { turnKey, turnIndex });

    turns.push({
      turnKey,
      turnIndex,
      epoch,
      seqStart: acc.seqStart,
      seqEnd: acc.seqEnd,
      turnId: acc.turnId,
      userMessageKey: acc.userMessageKey,
      provider: acc.provider,
      outcome: hasNative ? "completed" : "historical",
      source: "native",
      model: parsed.model,
      startedAt: acc.startedAt,
      endedAt: acc.endedAt,
      completeObserved: false,
      modelMs: null,
      toolWallMs: null,
      toolCumulativeMs: null,
      parallelSavedMs: null,
      permissionMs: null,
      ttftSumMs: 0,
      ttftCount: 0,
      decodeTokens: 0,
      decodeMs: 0,
      fullEstimatedTokens: 0,
      steps: parsed.steps ?? acc.steps,
      toolCount: toolsList.length,
      toolFailedCount,
      toolCanceledCount,
      tools: toolsList,
      nativeSpeedTps: parsed.speedTps,
      nativeModelMs: parsed.modelMs,
      nativeToolMs: parsed.toolMs,
      nativeTtftMs: parsed.ttftMs,
      nativeSteps: parsed.steps,
      nativeInputTokens: parsed.inputTokens,
      nativeOutputTokens: parsed.outputTokens,
      nativeCacheHitPercent: parsed.cacheHitPercent,
      nativeCostUsd: parsed.costUsd,
      compactionPreTokens: acc.compactionPreTokens,
      compactionSeq: acc.compactionSeq,
    });
  }

  let linesAdded = 0;
  let linesRemoved = 0;
  let checksPassed = 0;
  let checksFailed = 0;
  let lastFailedCheck: CheckKind | null = null;
  let lastFailedCheckActionId: string | null = null;
  let lastFailedCheckSeqStart: number | null = null;
  let lastFailedCheckTurnKey: string | null = null;
  let lastFailedCheckTurnIndex: number | null = null;
  let maxFailStreak = 0;
  let currentFailStreak = 0;
  let repeatedFailTool: string | null = null;
  let lastFailedToolActionId: string | null = null;
  let lastFailedToolSeqStart: number | null = null;
  let lastFailedToolTurnKey: string | null = null;
  let lastFailedToolTurnIndex: number | null = null;
  const failCountByTool = new Map<string, number>();
  const sequencedFileSamples: Array<{ seq: number; sample: FileActivitySample }> = completedCompactionSeqs.map((seq) => ({
    seq,
    sample: { kind: "compaction" },
  }));
  const toolExecSamples: ToolExecutionSample[] = [];

  const activeVisibleTokens = { ...activeNonToolTokens };
  const orderedTools = [...toolTelemetryByCallId.values()].sort((a, b) => a.seqStart - b.seqStart);
  for (const item of orderedTools) {
    const ownerTurn = turnKeyByOrd.get(item.turnOrd);
    const effectiveStatus = item.telemetry.checkOk === false ? "failed" : item.status;
    if (item.telemetry.fileOp && item.telemetry.filePath) {
      sequencedFileSamples.push({
        seq: item.seqEnd,
        sample: {
          kind: item.telemetry.fileOp,
          filePath: item.telemetry.filePath,
          offset: item.telemetry.readOffset,
          limit: item.telemetry.readLimit,
          estimatedTokens: item.telemetry.readTokens,
          linesAdded: item.telemetry.linesAdded,
          linesRemoved: item.telemetry.linesRemoved,
          status: effectiveStatus,
        },
      });
    }
    toolExecSamples.push({
      toolName: item.name,
      status: effectiveStatus,
      turnIndex: ownerTurn?.turnIndex ?? 1,
      actionId: `${epoch}:${item.seqStart}`,
      seqStart: item.seqStart,
      targetKey: item.telemetry.targetKey,
      checkKind: item.telemetry.checkKind,
      commandSummary: item.telemetry.commandSummary,
      errorText: item.telemetry.errorExcerpt,
    });
    if (item.status === "completed") {
      linesAdded += item.telemetry.linesAdded;
      linesRemoved += item.telemetry.linesRemoved;
    }
    if (item.telemetry.checkKind) {
      if (item.telemetry.checkOk === true) {
        checksPassed += 1;
        if (lastFailedCheck === item.telemetry.checkKind) {
          lastFailedCheck = null;
          lastFailedCheckActionId = null;
          lastFailedCheckSeqStart = null;
          lastFailedCheckTurnKey = null;
          lastFailedCheckTurnIndex = null;
        }
      } else if (item.telemetry.checkOk === false) {
        checksFailed += 1;
        lastFailedCheck = item.telemetry.checkKind;
        lastFailedCheckActionId = `${epoch}:${item.seqStart}`;
        lastFailedCheckSeqStart = item.seqStart;
        lastFailedCheckTurnKey = ownerTurn?.turnKey ?? null;
        lastFailedCheckTurnIndex = ownerTurn?.turnIndex ?? null;
      }
    }
    if (item.status === "failed") {
      currentFailStreak += 1;
      maxFailStreak = Math.max(maxFailStreak, currentFailStreak);
      const count = (failCountByTool.get(item.name) ?? 0) + 1;
      failCountByTool.set(item.name, count);
      if (count >= 2) repeatedFailTool = item.name;
      lastFailedToolActionId = `${epoch}:${item.seqStart}`;
      lastFailedToolSeqStart = item.seqStart;
      lastFailedToolTurnKey = ownerTurn?.turnKey ?? null;
      lastFailedToolTurnIndex = ownerTurn?.turnIndex ?? null;
    } else if (item.status === "completed") {
      currentFailStreak = 0;
    }
    if (!item.compacted) {
      activeVisibleTokens.user += item.telemetry.visibleTokens.user;
      activeVisibleTokens.tool_output += item.telemetry.visibleTokens.tool_output;
      activeVisibleTokens.tool_input += item.telemetry.visibleTokens.tool_input;
      activeVisibleTokens.assistant += item.telemetry.visibleTokens.assistant;
      activeVisibleTokens.reasoning += item.telemetry.visibleTokens.reasoning;
      activeVisibleTokens.injected += item.telemetry.visibleTokens.injected;
    }
  }

  const canonicalToolsByName = new Map<
    string,
    { count: number; completed: number; failed: number; canceled: number; axis?: TimelineAxisId }
  >();
  for (const info of counter.getToolStatuses().values()) {
    const entry = canonicalToolsByName.get(info.name) ?? {
      count: 0,
      completed: 0,
      failed: 0,
      canceled: 0,
      axis: info.axis,
    };
    entry.count += 1;
    if (info.status === "completed") entry.completed += 1;
    else if (info.status === "failed") entry.failed += 1;
    else if (info.status === "canceled") entry.canceled += 1;
    canonicalToolsByName.set(info.name, entry);
  }

  sequencedFileSamples.sort((a, b) => a.seq - b.seq);
  const fileActivitySamples = sequencedFileSamples.map((entry) => entry.sample);

  return {
    counts: counter.get(),
    turns,
    canonicalToolsByName,
    executionSummary: {
      filesTouched: touchedFileHashes.size,
      linesAdded,
      linesRemoved,
      checksPassed,
      checksFailed,
      lastFailedCheck,
      lastFailedCheckActionId,
      lastFailedCheckSeqStart,
      lastFailedCheckTurnKey,
      lastFailedCheckTurnIndex,
      maxFailStreak,
      currentFailStreak,
      repeatedFailTool,
      lastFailedToolActionId,
      lastFailedToolSeqStart,
      lastFailedToolTurnKey,
      lastFailedToolTurnIndex,
      fileChurn: analyzeFileChurn(fileActivitySamples),
      errorClusters: analyzeErrorClusters(toolExecSamples),
      checkHistory: analyzeCheckHistory(toolExecSamples),
    },
    contextSummary: { activeVisibleTokens },
  };
}

function mergeToolLists(baseTools: readonly TurnToolEntry[], overlayTools: readonly TurnToolEntry[]): TurnToolEntry[] {
  const toolMap = new Map<string, TurnToolEntry>();
  for (const t of overlayTools) toolMap.set(t.callId, { ...t });
  for (const t of baseTools) {
    const prev = toolMap.get(t.callId);
    let status = t.status;
    if (status === "running" && prev && prev.status !== "running") {
      status = prev.status;
    }
    const name = t.name || prev?.name || "tool";
    toolMap.set(t.callId, {
      callId: t.callId,
      name,
      axis: t.axis ?? prev?.axis ?? classifyToolAxis(name),
      status,
      durationMs: t.durationMs ?? prev?.durationMs ?? null,
      truncated: t.truncated || Boolean(prev?.truncated),
      seqStart: t.seqStart ?? prev?.seqStart ?? null,
    });
  }
  return [...toolMap.values()];
}

export function mergeTurnRecords(existing: PersistedTurnRecord, incoming: PersistedTurnRecord): PersistedTurnRecord {
  const existingObserved = existing.source === "observed" || existing.source === "fused";
  const incomingObserved = incoming.source === "observed" || incoming.source === "fused";

  let base = existing;
  if (incomingObserved && !existingObserved) base = incoming;
  const overlay = base === existing ? incoming : existing;

  const hasObserved = existingObserved || incomingObserved;
  const hasNative =
    existing.nativeSpeedTps !== null ||
    existing.nativeModelMs !== null ||
    existing.nativeOutputTokens !== null ||
    existing.nativeCacheHitPercent !== null ||
    existing.nativeCostUsd !== null ||
    incoming.nativeSpeedTps !== null ||
    incoming.nativeModelMs !== null ||
    incoming.nativeOutputTokens !== null ||
    incoming.nativeCacheHitPercent !== null ||
    incoming.nativeCostUsd !== null;

  let source: PersistedTurnRecord["source"] = "native";
  if (hasObserved && hasNative) source = "fused";
  else if (hasObserved) source = "observed";

  const mergedTools = mergeToolLists(base.tools, overlay.tools);
  const toolFailedCount = Math.max(
    base.toolFailedCount,
    overlay.toolFailedCount,
    mergedTools.filter((t) => t.status === "failed").length,
  );
  const toolCanceledCount = Math.max(
    base.toolCanceledCount,
    overlay.toolCanceledCount,
    mergedTools.filter((t) => t.status === "canceled").length,
  );

  const nativeSteps = incoming.nativeSteps ?? existing.nativeSteps;
  const mergedSteps = nativeSteps ?? Math.max(existing.steps, incoming.steps);

  let outcome = base.outcome;
  if (outcome !== "failed" && outcome !== "canceled") {
    if (incoming.outcome === "completed" || base.outcome === "completed") {
      outcome = "completed";
    }
  }

  const resolvedEpoch = incoming.epoch ?? existing.epoch;
  const existingMatchesEpoch = !resolvedEpoch || !existing.epoch || existing.epoch === resolvedEpoch;
  const incomingMatchesEpoch = !resolvedEpoch || !incoming.epoch || incoming.epoch === resolvedEpoch;
  const existingUsedSeq = existingMatchesEpoch
    ? (existing.contextWindowUsedSeq ?? null)
    : existing.contextWindowUsedTokens !== null && existing.contextWindowUsedTokens !== undefined
      ? -1
      : null;
  const incomingUsedSeq = incomingMatchesEpoch
    ? (incoming.contextWindowUsedSeq ?? null)
    : incoming.contextWindowUsedTokens !== null && incoming.contextWindowUsedTokens !== undefined
      ? -1
      : null;
  const existingCompSeq = existingMatchesEpoch
    ? (existing.compactionSeq ?? null)
    : existing.compactionPreTokens !== null && existing.compactionPreTokens !== undefined
      ? -1
      : null;
  const incomingCompSeq = incomingMatchesEpoch
    ? (incoming.compactionSeq ?? null)
    : incoming.compactionPreTokens !== null && incoming.compactionPreTokens !== undefined
      ? -1
      : null;

  return {
    turnKey: incoming.turnKey.startsWith("turn:") || !existing.turnKey.startsWith("turn:") ? incoming.turnKey : existing.turnKey,
    turnIndex: incoming.turnIndex > 0 ? incoming.turnIndex : existing.turnIndex,
    epoch: resolvedEpoch,
    seqStart: incoming.seqStart ?? (existingMatchesEpoch ? existing.seqStart : null),
    seqEnd: incoming.seqEnd ?? (existingMatchesEpoch ? existing.seqEnd : null),
    turnId: incoming.turnId ?? existing.turnId,
    userMessageKey: incoming.userMessageKey ?? existing.userMessageKey,
    provider: incoming.provider ?? existing.provider ?? null,
    outcome,
    source,
    model: sanitizeModelIdentifier(incoming.model) ?? sanitizeModelIdentifier(existing.model),
    startedAt: base.startedAt ?? overlay.startedAt,
    endedAt: base.endedAt ?? overlay.endedAt,
    completeObserved: base.completeObserved || overlay.completeObserved,
    modelMs: base.modelMs ?? overlay.modelMs,
    toolWallMs: base.toolWallMs ?? overlay.toolWallMs,
    toolCumulativeMs: base.toolCumulativeMs ?? overlay.toolCumulativeMs,
    parallelSavedMs: base.parallelSavedMs ?? overlay.parallelSavedMs ?? null,
    permissionMs: base.permissionMs ?? overlay.permissionMs,
    ttftSumMs: base.ttftCount > 0 ? base.ttftSumMs : overlay.ttftSumMs,
    ttftCount: base.ttftCount > 0 ? base.ttftCount : overlay.ttftCount,
    decodeTokens: base.decodeMs > 0 ? base.decodeTokens : overlay.decodeTokens,
    decodeMs: base.decodeMs > 0 ? base.decodeMs : overlay.decodeMs,
    fullEstimatedTokens: base.fullEstimatedTokens > 0 ? base.fullEstimatedTokens : overlay.fullEstimatedTokens,
    steps: mergedSteps,
    toolCount: Math.max(base.toolCount, overlay.toolCount, mergedTools.length),
    toolFailedCount,
    toolCanceledCount,
    tools: mergedTools,
    nativeSpeedTps: incoming.nativeSpeedTps ?? existing.nativeSpeedTps,
    nativeModelMs: incoming.nativeModelMs ?? existing.nativeModelMs,
    nativeToolMs: incoming.nativeToolMs ?? existing.nativeToolMs,
    nativeTtftMs: incoming.nativeTtftMs ?? existing.nativeTtftMs,
    nativeSteps,
    nativeInputTokens: incoming.nativeInputTokens ?? existing.nativeInputTokens,
    nativeCachedInputTokens: incoming.nativeCachedInputTokens ?? existing.nativeCachedInputTokens ?? null,
    nativeOutputTokens: incoming.nativeOutputTokens ?? existing.nativeOutputTokens,
    nativeCacheHitPercent: incoming.nativeCacheHitPercent ?? existing.nativeCacheHitPercent,
    nativeCostUsd: incoming.nativeCostUsd ?? existing.nativeCostUsd,
    contextWindowUsedTokens: incoming.contextWindowUsedTokens ?? existing.contextWindowUsedTokens ?? null,
    contextWindowMaxTokens: incoming.contextWindowMaxTokens ?? existing.contextWindowMaxTokens ?? null,
    contextWindowUsedSeq:
      incoming.contextWindowUsedTokens !== null && incoming.contextWindowUsedTokens !== undefined
        ? incomingUsedSeq
        : existingUsedSeq,
    compactionPreTokens: incoming.compactionPreTokens ?? existing.compactionPreTokens ?? null,
    compactionSeq: incomingCompSeq ?? existingCompSeq,
  };
}

interface LiveInterval {
  time: number;
  tokens: number;
  dt: number;
}

export interface LiveTurnSnapshot {
  turnKey: string;
  turnId: string | null;
  userMessageKey: string | null;
  epoch: string | null;
  seqStart: number | null;
  seqEnd: number | null;
  startedAt: number | null;
  completeObserved: boolean;
  phase: LivePhase;
  modelMs: number | null;
  toolWallMs: number | null;
  toolCumulativeMs: number | null;
  parallelSavedMs: number | null;
  permissionMs: number | null;
  ttftSumMs: number;
  ttftCount: number;
  decodeTokens: number;
  decodeMs: number;
  liveTpsByWindow: LiveTpsByWindow;
  steps: number;
  tools: TurnToolEntry[];
}

export class LiveTurnTracker {
  private active = false;
  private turnKey = "";
  private turnId: string | null = null;
  private userMessageKey: string | null = null;
  private provider: string | null = null;
  private epoch: string | null;
  private seqStart: number | null = null;
  private seqEnd: number | null = null;
  private model: string | null = null;
  private startedAt: number | null = null;
  private wallAnchorAt: number | null = null;
  private completeObserved = false;

  private modelMs = 0;
  private toolWallMs = 0;
  private permissionMs = 0;
  private toolCumulativeMs = 0;
  private parallelSavedMs = 0;

  private currentPhaseKind: LivePhase["kind"] = "idle";
  private currentPhaseStartedAt: number | null = null;

  private segmentOpen = false;
  private segmentStartedAt: number | null = null;
  private segmentFirstChunkAt: number | null = null;
  private ttftSumMs = 0;
  private ttftCount = 0;

  private activeKind: "assistant_message" | "reasoning" | null = null;
  private lastChunkAt: number | null = null;
  private pendingBurstTokens = 0;
  private decodeTokens = 0;
  private decodeMs = 0;
  private fullEstimatedTokens = 0;
  private liveIntervals: LiveInterval[] = [];
  private ewmaTps: { w1: number | null; w3: number | null; w5: number | null } = { w1: null, w3: null, w5: null };

  private activeTools = new Map<string, { name: string; axis: TimelineAxisId; startedAt: number; seqStart: number | null }>();
  private settledTools = new Map<string, TurnToolEntry>();
  private truncatedToolIds = new Set<string>();
  private activePermissions = new Set<string>();
  private stepPhase: "none" | "model" | "tools" = "none";
  private steps = 0;
  private compactionPreTokens: number | null = null;
  private tempSeq = 0;

  constructor() {
    this.epoch = null;
  }

  isActive(): boolean {
    return this.active;
  }

  isCompleteObserved(): boolean {
    return this.active && this.completeObserved;
  }

  getTurnId(): string | null {
    return this.turnId;
  }

  getTurnKey(): string | null {
    return this.active ? this.turnKey : null;
  }

  getEpoch(): string | null {
    return this.active ? this.epoch : null;
  }

  private hasIndependentTurnEvidence(): boolean {
    return (
      this.steps > 0 ||
      this.decodeMs > 0 ||
      this.fullEstimatedTokens > 0 ||
      this.activeTools.size > 0 ||
      this.settledTools.size > 0
    );
  }

  private advanceWallClock(now: number): void {
    if (!this.active || !this.completeObserved || this.wallAnchorAt === null) return;
    const dt = Math.max(0, now - this.wallAnchorAt);
    this.wallAnchorAt = now;
    if (dt === 0) return;
    if (this.activePermissions.size > 0) {
      this.permissionMs += dt;
    } else if (this.activeTools.size > 0) {
      this.toolWallMs += dt;
      if (this.activeTools.size >= 2) {
        this.parallelSavedMs += (this.activeTools.size - 1) * dt;
      }
    } else {
      this.modelMs += dt;
    }
  }

  private setPhase(kind: LivePhase["kind"], now: number): void {
    if (this.currentPhaseKind !== kind) {
      this.currentPhaseKind = kind;
      this.currentPhaseStartedAt = now;
    }
  }

  private resetState(): void {
    this.active = false;
    this.turnKey = "";
    this.turnId = null;
    this.userMessageKey = null;
    this.provider = null;
    this.epoch = null;
    this.seqStart = null;
    this.seqEnd = null;
    this.model = null;
    this.startedAt = null;
    this.wallAnchorAt = null;
    this.completeObserved = false;
    this.modelMs = 0;
    this.toolWallMs = 0;
    this.permissionMs = 0;
    this.toolCumulativeMs = 0;
    this.parallelSavedMs = 0;
    this.currentPhaseKind = "idle";
    this.currentPhaseStartedAt = null;
    this.segmentOpen = false;
    this.segmentStartedAt = null;
    this.segmentFirstChunkAt = null;
    this.ttftSumMs = 0;
    this.ttftCount = 0;
    this.activeKind = null;
    this.lastChunkAt = null;
    this.pendingBurstTokens = 0;
    this.decodeTokens = 0;
    this.decodeMs = 0;
    this.fullEstimatedTokens = 0;
    this.liveIntervals = [];
    this.ewmaTps = { w1: null, w3: null, w5: null };
    this.activeTools.clear();
    this.settledTools.clear();
    this.truncatedToolIds.clear();
    this.activePermissions.clear();
    this.stepPhase = "none";
    this.steps = 0;
    this.compactionPreTokens = null;
  }

  reset(): void {
    this.resetState();
  }

  markObservationGap(): void {
    if (!this.active) return;
    this.completeObserved = false;
    this.wallAnchorAt = null;
    this.closeModelSegment();
    for (const [callId, tool] of this.activeTools.entries()) {
      this.truncatedToolIds.add(callId);
      this.settledTools.set(callId, {
        callId,
        name: tool.name,
        axis: tool.axis,
        status: "running",
        durationMs: null,
        truncated: true,
      });
    }
    this.activeTools.clear();
    this.activePermissions.clear();
  }

  reconcilePermissions(pendingPermissionIds: readonly string[], nowMs: number): void {
    if (!this.active) return;
    const now = Math.floor(nowMs);
    this.advanceWallClock(now);
    this.activePermissions = new Set(pendingPermissionIds);
    if (this.activePermissions.size > 0) {
      this.closeModelSegment();
      this.setPhase("permission", now);
    } else if (this.currentPhaseKind === "permission") {
      if (this.activeTools.size > 0) this.setPhase("tool", now);
      else this.setPhase("prefill", now);
    }
  }

  beginTurn(input: {
    turnId?: string | null;
    provider?: string | null;
    epoch?: string | null;
    model?: string | null;
    now: number;
    completeObserved?: boolean;
  }): PersistedTurnRecord | null {
    const now = Math.floor(input.now);
    const incomingId = input.turnId?.trim() || null;

    if (this.active) {
      const sameTurnId = Boolean(incomingId && this.turnId && incomingId === this.turnId);
      const compatibleDualStart =
        !this.hasIndependentTurnEvidence() &&
        (!this.turnId || !incomingId || this.turnId === incomingId);
      if (sameTurnId || compatibleDualStart) {
        if (incomingId && !this.turnId) {
          this.turnId = incomingId;
          this.turnKey = buildStableTurnKey({ turnId: incomingId });
        }
        if (input.epoch && !this.epoch) this.epoch = input.epoch;
        if (input.model && !this.model) this.model = input.model;
        if (input.provider && !this.provider) this.provider = input.provider;
        return null;
      }
    }

    const previous = this.active ? this.finishTurn({ outcome: "completed", now }) : null;

    this.resetState();
    this.active = true;
    this.turnId = incomingId;
    this.provider = input.provider ?? null;
    this.epoch = input.epoch ?? null;
    this.model = input.model ?? null;
    this.completeObserved = input.completeObserved !== false;
    this.turnKey = buildStableTurnKey({
      turnId: incomingId,
      epoch: this.epoch,
      fallbackId: `t-${now}-${++this.tempSeq}`,
    });
    this.startedAt = now;
    this.wallAnchorAt = this.completeObserved ? now : null;
    this.segmentOpen = true;
    this.segmentStartedAt = this.completeObserved ? now : null;
    this.segmentFirstChunkAt = null;
    this.currentPhaseKind = "prefill";
    this.currentPhaseStartedAt = now;
    return previous;
  }

  attachMidTurn(input: {
    turnId?: string | null;
    provider?: string | null;
    epoch?: string | null;
    model?: string | null;
    now: number;
  }): void {
    if (this.active) return;
    this.beginTurn({ ...input, completeObserved: false });
  }

  private closeModelSegment(): void {
    this.segmentOpen = false;
    this.segmentStartedAt = null;
    this.segmentFirstChunkAt = null;
    this.activeKind = null;
    this.lastChunkAt = null;
    this.pendingBurstTokens = 0;
    this.liveIntervals = [];
    this.ewmaTps = { w1: null, w3: null, w5: null };
  }

  private openModelSegment(now: number, startMeasured: boolean): void {
    if (this.segmentOpen) return;
    this.segmentOpen = true;
    this.segmentStartedAt = startMeasured ? now : null;
    this.segmentFirstChunkAt = null;
    this.activeKind = null;
    this.lastChunkAt = null;
    this.pendingBurstTokens = 0;
    this.liveIntervals = [];
    this.ewmaTps = { w1: null, w3: null, w5: null };
  }

  private recordSeq(seq: number | undefined, epoch: string | undefined): void {
    if (epoch && !this.epoch) this.epoch = epoch;
    if (typeof seq === "number" && Number.isFinite(seq)) {
      this.seqStart = this.seqStart === null ? seq : Math.min(this.seqStart, seq);
      this.seqEnd = this.seqEnd === null ? seq : Math.max(this.seqEnd, seq);
      if (this.turnKey.startsWith("live:") && this.epoch) {
        this.turnKey = buildStableTurnKey({
          turnId: this.turnId,
          userMessageKey: this.userMessageKey,
          epoch: this.epoch,
          seqStart: this.seqStart,
          fallbackId: this.turnKey.slice(5),
        });
      }
    }
  }

  private truncateHangingTools(now: number): void {
    if (this.activeTools.size === 0) return;
    for (const [callId, tool] of this.activeTools.entries()) {
      const durationMs = Math.max(0, now - tool.startedAt);
      this.toolCumulativeMs += durationMs;
      this.truncatedToolIds.add(callId);
      this.settledTools.set(callId, {
        callId,
        name: tool.name,
        axis: tool.axis,
        status: "running",
        durationMs,
        truncated: true,
        seqStart: tool.seqStart,
      });
    }
    this.activeTools.clear();
  }

  private updateLiveWindows(now: number): void {
    const cutoff = now - MAX_LIVE_WINDOW_MS;
    while (this.liveIntervals.length > 0 && (this.liveIntervals[0]?.time ?? Number.POSITIVE_INFINITY) < cutoff) {
      this.liveIntervals.shift();
    }
    const computeWindow = (windowMs: number, prev: number | null): number | null => {
      const floor = now - windowMs;
      let tok = 0;
      let span = 0;
      for (const item of this.liveIntervals) {
        if (item.time >= floor) {
          tok += item.tokens;
          span += item.dt;
        }
      }
      if (span < LIVE_MIN_SPAN_MS || tok <= 0) return prev;
      const raw = (tok * 1000) / span;
      if (prev === null) return raw;
      return LIVE_EWMA_ALPHA * raw + (1 - LIVE_EWMA_ALPHA) * prev;
    };
    this.ewmaTps = {
      w1: computeWindow(1000, this.ewmaTps.w1),
      w3: computeWindow(3000, this.ewmaTps.w3),
      w5: computeWindow(5000, this.ewmaTps.w5),
    };
  }

  observeEvent(
    event: AgentStreamEvent,
    nowMs: number,
    meta?: { seq?: number; epoch?: string; model?: string | null },
  ): PersistedTurnRecord | null {
    const now = Math.floor(nowMs);
    if (meta?.model) this.model = meta.model;

    if (event.type === "turn_started") {
      return this.beginTurn({
        turnId: event.turnId,
        provider: event.provider,
        epoch: meta?.epoch,
        model: meta?.model,
        now,
        completeObserved: true,
      });
    }

    const eventTurnId = "turnId" in event && typeof event.turnId === "string" && event.turnId.trim() ? event.turnId.trim() : null;

    if (event.type === "turn_completed" || event.type === "turn_failed" || event.type === "turn_canceled") {
      if (!this.active) return null;
      if (eventTurnId && this.turnId && eventTurnId !== this.turnId) return null;
      let outcome: "completed" | "failed" | "canceled" = "canceled";
      if (event.type === "turn_completed") outcome = "completed";
      else if (event.type === "turn_failed") outcome = "failed";
      return this.finishTurn({
        outcome,
        now,
        metrics: event.type === "turn_completed" ? event.metrics : undefined,
      });
    }

    if (event.type === "permission_requested") {
      if (!this.active) {
        this.attachMidTurn({ turnId: eventTurnId, provider: event.provider, epoch: meta?.epoch, model: meta?.model, now });
      }
      if (eventTurnId && this.turnId && eventTurnId !== this.turnId) return null;
      if (!this.provider && event.provider) this.provider = event.provider;
      this.advanceWallClock(now);
      this.closeModelSegment();
      this.activePermissions.add(event.request.id);
      this.setPhase("permission", now);
      return null;
    }

    if (event.type === "permission_resolved") {
      if (!this.active) return null;
      if (eventTurnId && this.turnId && eventTurnId !== this.turnId) return null;
      this.advanceWallClock(now);
      this.activePermissions.delete(event.requestId);
      if (this.activePermissions.size === 0) {
        if (this.activeTools.size > 0) {
          this.setPhase("tool", now);
        } else {
          this.openModelSegment(now, this.completeObserved);
          this.setPhase("prefill", now);
        }
      }
      return null;
    }

    if (event.type !== "timeline") return null;

    const item = event.item;
    if (item.type === "compaction" && item.status === "completed") {
      if (typeof item.preTokens === "number" && Number.isFinite(item.preTokens) && item.preTokens > 0) {
        this.compactionPreTokens = item.preTokens;
      }
      return null;
    }

    if (item.type === "user_message") {
      if (this.active) {
        this.recordSeq(meta?.seq, meta?.epoch);
        const key = item.messageId || item.clientMessageId || null;
        if (key && !this.userMessageKey) {
          this.userMessageKey = key;
          if (!this.turnId) {
            this.turnKey = buildStableTurnKey({ userMessageKey: key, epoch: this.epoch, seqStart: this.seqStart });
          }
        }
      }
      return null;
    }

    if (item.type === "tool_call") {
      if (!this.active) {
        this.attachMidTurn({ turnId: eventTurnId, provider: event.provider, epoch: meta?.epoch, model: meta?.model, now });
      }
      if (eventTurnId && this.turnId && eventTurnId !== this.turnId) return null;
      if (!this.provider && event.provider) this.provider = event.provider;
      this.recordSeq(meta?.seq, meta?.epoch);
      if (!this.turnId && eventTurnId) {
        this.turnId = eventTurnId;
        this.turnKey = buildStableTurnKey({ turnId: eventTurnId });
      }
      this.advanceWallClock(now);
      const axis = classifyToolAxis(item.name, item.detail);

      if (item.status === "running") {
        if (!this.activeTools.has(item.callId) && !this.settledTools.has(item.callId) && !this.truncatedToolIds.has(item.callId)) {
          this.closeModelSegment();
          this.activeTools.set(item.callId, { name: item.name, axis, startedAt: now, seqStart: meta?.seq ?? null });
          if (this.stepPhase === "none") this.steps += 1;
          this.stepPhase = "tools";
          if (this.activePermissions.size === 0) this.setPhase("tool", now);
        }
      } else {
        const running = this.activeTools.get(item.callId);
        if (running) {
          const durationMs = Math.max(0, now - running.startedAt);
          this.toolCumulativeMs += durationMs;
          this.activeTools.delete(item.callId);
          this.settledTools.set(item.callId, {
            callId: item.callId,
            name: running.name,
            axis: running.axis,
            status: item.status,
            durationMs,
            truncated: false,
            seqStart: running.seqStart ?? meta?.seq ?? null,
          });
          if (this.activeTools.size === 0 && this.activePermissions.size === 0) {
            this.openModelSegment(now, this.completeObserved);
            this.setPhase("prefill", now);
          }
        } else if (this.truncatedToolIds.has(item.callId)) {
          const prev = this.settledTools.get(item.callId);
          if (prev) {
            this.settledTools.set(item.callId, { ...prev, status: item.status });
          }
        } else if (!this.settledTools.has(item.callId)) {
          this.settledTools.set(item.callId, {
            callId: item.callId,
            name: item.name,
            axis,
            status: item.status,
            durationMs: null,
            truncated: false,
            seqStart: meta?.seq ?? null,
          });
          if (this.stepPhase === "none") this.steps += 1;
          this.stepPhase = "tools";
        }
      }
      return null;
    }

    if ((item.type === "assistant_message" || item.type === "reasoning") && item.text.length > 0) {
      if (!this.active) {
        this.attachMidTurn({ turnId: eventTurnId, provider: event.provider, epoch: meta?.epoch, model: meta?.model, now });
      }
      if (eventTurnId && this.turnId && eventTurnId !== this.turnId) return null;
      if (!this.provider && event.provider) this.provider = event.provider;
      this.recordSeq(meta?.seq, meta?.epoch);
      if (!this.turnId && eventTurnId) {
        this.turnId = eventTurnId;
        this.turnKey = buildStableTurnKey({ turnId: eventTurnId });
      }

      this.advanceWallClock(now);

      if (this.activeTools.size > 0) {
        this.truncateHangingTools(now);
      }
      if (!this.segmentOpen) {
        this.openModelSegment(now, false);
      }

      if (this.stepPhase !== "model") this.steps += 1;
      this.stepPhase = "model";

      const chunkEstimated = estimateTokens(item.text);
      this.fullEstimatedTokens += chunkEstimated;

      if (this.segmentFirstChunkAt === null) {
        this.segmentFirstChunkAt = now;
        if (this.completeObserved && this.segmentStartedAt !== null) {
          this.ttftSumMs += Math.max(0, now - this.segmentStartedAt);
          this.ttftCount += 1;
        }
        this.activeKind = item.type;
        this.lastChunkAt = now;
        this.pendingBurstTokens = 0;
      } else {
        const dt = this.lastChunkAt === null ? 0 : now - this.lastChunkAt;
        if (this.activeKind !== item.type || dt > MAX_ACTIVE_GAP_MS) {
          this.activeKind = item.type;
          this.lastChunkAt = now;
          this.pendingBurstTokens = 0;
          this.liveIntervals = [];
          this.ewmaTps = { w1: null, w3: null, w5: null };
        } else if (dt < MIN_BURST_MS) {
          this.pendingBurstTokens += chunkEstimated;
        } else {
          const tokens = this.pendingBurstTokens + chunkEstimated;
          this.pendingBurstTokens = 0;
          this.decodeTokens += tokens;
          this.decodeMs += dt;
          this.liveIntervals.push({ time: now, tokens, dt });
          this.lastChunkAt = now;
          this.updateLiveWindows(now);
        }
      }

      if (this.activePermissions.size === 0) {
        this.setPhase(item.type === "reasoning" ? "reasoning" : "streaming", now);
      }
    }

    return null;
  }

  finishTurn(input: {
    outcome: "completed" | "failed" | "canceled";
    now: number;
    metrics?: AgentMetric[];
    usageDelta?: ExtractedTurnUsage;
    provider?: string | null;
  }): PersistedTurnRecord | null {
    if (!this.active) return null;
    const now = Math.floor(input.now);
    this.advanceWallClock(now);

    for (const [callId, tool] of this.activeTools.entries()) {
      const durationMs = Math.max(0, now - tool.startedAt);
      this.toolCumulativeMs += durationMs;
      let terminalStatus: TurnToolEntry["status"] = "completed";
      if (input.outcome === "canceled") terminalStatus = "canceled";
      else if (input.outcome === "failed") terminalStatus = "failed";
      this.settledTools.set(callId, {
        callId,
        name: tool.name,
        axis: tool.axis,
        status: terminalStatus,
        durationMs,
        truncated: false,
        seqStart: tool.seqStart,
      });
    }
    this.activeTools.clear();

    const parsed = parseNativeMetrics(input.metrics);
    const usage = input.usageDelta;
    const tools = [...this.settledTools.values()];
    const toolFailedCount = tools.filter((t) => t.status === "failed").length;
    const toolCanceledCount = tools.filter((t) => t.status === "canceled").length;

    const nativeOutputTokens = parsed.outputTokens ?? usage?.outputTokens ?? null;
    const nativeInputTokens = parsed.inputTokens ?? usage?.inputTokens ?? null;
    const nativeCachedInputTokens = usage?.cachedInputTokens ?? null;
    const nativeCacheHitPercent = parsed.cacheHitPercent ?? usage?.cacheHitPercent ?? null;
    const nativeCostUsd = parsed.costUsd ?? usage?.costUsd ?? null;
    const hasNative =
      parsed.speedTps !== null ||
      parsed.modelMs !== null ||
      nativeOutputTokens !== null ||
      nativeCacheHitPercent !== null ||
      nativeCostUsd !== null;

    const record: PersistedTurnRecord = {
      turnKey: this.turnKey,
      turnIndex: 0,
      epoch: this.epoch,
      seqStart: this.seqStart,
      seqEnd: this.seqEnd,
      turnId: this.turnId,
      userMessageKey: this.userMessageKey,
      provider: input.provider ?? this.provider,
      outcome: input.outcome,
      source: hasNative ? "fused" : "observed",
      model: parsed.model ?? sanitizeModelIdentifier(this.model),
      startedAt: this.startedAt,
      endedAt: now,
      completeObserved: this.completeObserved,
      modelMs: this.completeObserved ? this.modelMs : null,
      toolWallMs: this.completeObserved ? this.toolWallMs : null,
      toolCumulativeMs: this.completeObserved || this.toolCumulativeMs > 0 ? this.toolCumulativeMs : null,
      parallelSavedMs: this.completeObserved ? this.parallelSavedMs : null,
      permissionMs: this.completeObserved ? this.permissionMs : null,
      ttftSumMs: this.ttftSumMs,
      ttftCount: this.ttftCount,
      decodeTokens: this.decodeTokens,
      decodeMs: this.decodeMs,
      fullEstimatedTokens: this.fullEstimatedTokens,
      steps: parsed.steps ?? this.steps,
      toolCount: tools.length,
      toolFailedCount,
      toolCanceledCount,
      tools,
      nativeSpeedTps: parsed.speedTps,
      nativeModelMs: parsed.modelMs,
      nativeToolMs: parsed.toolMs,
      nativeTtftMs: parsed.ttftMs,
      nativeSteps: parsed.steps,
      nativeInputTokens,
      nativeCachedInputTokens,
      nativeOutputTokens,
      nativeCacheHitPercent,
      nativeCostUsd,
      contextWindowUsedTokens: usage?.contextWindowUsedTokens ?? null,
      contextWindowMaxTokens: usage?.contextWindowMaxTokens ?? null,
      contextWindowUsedSeq:
        usage?.contextWindowUsedTokens !== null && usage?.contextWindowUsedTokens !== undefined ? this.seqEnd : null,
      compactionPreTokens: this.compactionPreTokens,
    };

    this.resetState();
    return record;
  }

  getSnapshot(nowMs: number, calibrationFactor: number): LiveTurnSnapshot | null {
    if (!this.active) return null;
    const now = Math.floor(nowMs);
    let currentModelMs = this.modelMs;
    let currentToolWallMs = this.toolWallMs;
    let currentPermissionMs = this.permissionMs;
    let currentParallelSavedMs = this.parallelSavedMs;
    if (this.completeObserved && this.wallAnchorAt !== null) {
      const dt = Math.max(0, now - this.wallAnchorAt);
      if (this.activePermissions.size > 0) currentPermissionMs += dt;
      else if (this.activeTools.size > 0) {
        currentToolWallMs += dt;
        if (this.activeTools.size >= 2) {
          currentParallelSavedMs += (this.activeTools.size - 1) * dt;
        }
      } else currentModelMs += dt;
    }

    let currentToolCumulative = this.toolCumulativeMs;
    const tools: TurnToolEntry[] = [...this.settledTools.values()];
    const activeNames: string[] = [];
    for (const [callId, tool] of this.activeTools.entries()) {
      const dur = Math.max(0, now - tool.startedAt);
      currentToolCumulative += dur;
      activeNames.push(tool.name);
      tools.push({
        callId,
        name: tool.name,
        axis: tool.axis,
        status: "running",
        durationMs: dur,
        truncated: false,
        seqStart: tool.seqStart,
      });
    }

    let phaseKind: LivePhase["kind"] = this.currentPhaseKind;
    let phaseLabel = "处理中";
    let phaseDetail: string | null = null;
    let liveTpsByWindow: LiveTpsByWindow = { w1: null, w3: null, w5: null };

    if (this.activePermissions.size > 0) {
      phaseKind = "permission";
      phaseLabel = "等待授权";
      phaseDetail = this.activePermissions.size > 1 ? `${this.activePermissions.size} 项待确认` : null;
    } else if (this.activeTools.size > 0) {
      phaseKind = "tool";
      phaseLabel = "执行工具";
      const firstTool = activeNames[0] ?? "tool";
      phaseDetail = activeNames.length === 1 ? firstTool : `${firstTool} 等 ${activeNames.length} 项`;
    } else if (this.segmentOpen && this.lastChunkAt !== null) {
      const idleAge = Math.max(0, now - this.lastChunkAt);
      if (idleAge <= STALL_HOLD_MS) {
        phaseKind = this.activeKind === "reasoning" ? "reasoning" : "streaming";
        phaseLabel = phaseKind === "reasoning" ? "思考中" : "输出中";
        liveTpsByWindow = {
          w1: this.ewmaTps.w1 === null ? null : this.ewmaTps.w1 * calibrationFactor,
          w3: this.ewmaTps.w3 === null ? null : this.ewmaTps.w3 * calibrationFactor,
          w5: this.ewmaTps.w5 === null ? null : this.ewmaTps.w5 * calibrationFactor,
        };
      } else {
        phaseKind = "thinking";
        phaseLabel = "处理中";
      }
    } else {
      phaseKind = "prefill";
      phaseLabel = "等待首字";
    }

    const phaseStartedAt = this.currentPhaseStartedAt ?? this.startedAt;
    const elapsedMs = phaseStartedAt === null ? 0 : Math.max(0, now - phaseStartedAt);

    return {
      turnKey: this.turnKey,
      turnId: this.turnId,
      userMessageKey: this.userMessageKey,
      epoch: this.epoch,
      seqStart: this.seqStart,
      seqEnd: this.seqEnd,
      startedAt: this.startedAt,
      completeObserved: this.completeObserved,
      phase: {
        kind: phaseKind,
        label: phaseLabel,
        detail: phaseDetail,
        startedAt: phaseStartedAt,
        elapsedMs,
      },
      modelMs: this.completeObserved ? currentModelMs : null,
      toolWallMs: this.completeObserved ? currentToolWallMs : null,
      toolCumulativeMs: this.completeObserved || currentToolCumulative > 0 ? currentToolCumulative : null,
      parallelSavedMs: this.completeObserved ? currentParallelSavedMs : null,
      permissionMs: this.completeObserved ? currentPermissionMs : null,
      ttftSumMs: this.ttftSumMs,
      ttftCount: this.ttftCount,
      decodeTokens: this.decodeTokens,
      decodeMs: this.decodeMs,
      liveTpsByWindow,
      steps: this.steps,
      tools,
    };
  }
}

export interface CalibrationState {
  factor: number;
  samples: number;
}

export function recomputeCalibration(
  turns: readonly PersistedTurnRecord[],
  fallbackProvider?: string | null,
): CalibrationState {
  let factor = 1.0;
  let samples = 0;
  for (const turn of turns) {
    if (!turn.completeObserved) continue;
    if (turn.toolCount > 0) continue;
    const provider = turn.provider ?? fallbackProvider ?? null;
    if (classifyProviderUsageScope(provider) === "unknown") continue;
    if (turn.nativeOutputTokens === null || turn.nativeOutputTokens < CALIBRATION_MIN_TOKENS) continue;
    if (turn.fullEstimatedTokens < CALIBRATION_MIN_TOKENS) continue;
    const rawRatio = turn.nativeOutputTokens / turn.fullEstimatedTokens;
    const clamped = Math.max(CALIBRATION_MIN, Math.min(CALIBRATION_MAX, rawRatio));
    factor = CALIBRATION_EWMA_KEEP * factor + CALIBRATION_EWMA_NEW * clamped;
    samples += 1;
  }
  return { factor, samples };
}

function resolveTurnTps(
  turn: PersistedTurnRecord,
  calibration: CalibrationState,
): { tps: number | null; source: PrecisionSource | null; exactTokens: number; exactMs: number; decodeTokens: number; decodeMs: number } {
  if (turn.nativeSpeedTps !== null && turn.nativeSpeedTps > 0) {
    const exactMs = turn.nativeModelMs !== null && turn.nativeModelMs >= 100 ? turn.nativeModelMs : 1000;
    const exactTokens = (turn.nativeSpeedTps * exactMs) / 1000;
    return {
      tps: turn.nativeSpeedTps,
      source: "exact",
      exactTokens,
      exactMs,
      decodeTokens: 0,
      decodeMs: 0,
    };
  }
  if (turn.nativeOutputTokens !== null && turn.nativeOutputTokens > 0 && turn.nativeModelMs !== null && turn.nativeModelMs >= 100) {
    return {
      tps: (turn.nativeOutputTokens * 1000) / turn.nativeModelMs,
      source: "exact",
      exactTokens: turn.nativeOutputTokens,
      exactMs: turn.nativeModelMs,
      decodeTokens: 0,
      decodeMs: 0,
    };
  }
  if (turn.decodeMs > 0 && turn.decodeTokens > 0) {
    const calibratedTokens = turn.decodeTokens * calibration.factor;
    return {
      tps: (calibratedTokens * 1000) / turn.decodeMs,
      source: calibration.samples > 0 ? "calibrated" : "estimated",
      exactTokens: 0,
      exactMs: 0,
      decodeTokens: calibratedTokens,
      decodeMs: turn.decodeMs,
    };
  }
  return { tps: null, source: null, exactTokens: 0, exactMs: 0, decodeTokens: 0, decodeMs: 0 };
}

function matchesLiveTurn(turn: PersistedTurnRecord, live: LiveTurnSnapshot): boolean {
  if (turn.turnKey === live.turnKey) return true;
  if (live.turnId && turn.turnId && live.turnId === turn.turnId) return true;
  if (live.userMessageKey && turn.userMessageKey && live.userMessageKey === turn.userMessageKey) return true;
  if (live.tools.length > 0 && turn.tools.length > 0) {
    const liveCallIds = new Set(live.tools.map((t) => t.callId));
    if (turn.tools.some((t) => liveCallIds.has(t.callId))) return true;
  }
  if (
    live.epoch &&
    turn.epoch === live.epoch &&
    live.seqStart !== null &&
    live.seqEnd !== null &&
    turn.seqStart !== null &&
    turn.seqEnd !== null &&
    turn.seqStart <= live.seqEnd &&
    turn.seqEnd >= live.seqStart
  ) {
    return true;
  }
  return false;
}

export interface SnapshotBuildInput {
  agentId: string;
  status: "loading" | "ready" | "error";
  partial: boolean;
  warning: string;
  agentMeta: AgentMeta;
  counts: SessionCounts;
  turns: readonly PersistedTurnRecord[];
  liveTurn: LiveTurnSnapshot | null;
  latestUsage: AgentUsage | null;
  /** False when `latestUsage` came from an older turn superseded by a newer turn or unanchored compaction. */
  latestUsageAligned?: boolean;
  sessionMetrics: readonly AgentMetric[];
  canonicalToolsByName: ReadonlyMap<
    string,
    { count: number; completed: number; failed: number; canceled: number; axis?: TimelineAxisId }
  >;
  executionSummary?: ZeroProseExecutionSummary | null;
  contextSummary?: ZeroProseContextSummary | null;
  enrichment?: LocalEnrichmentResult | null;
  persistedInsightsMeta?: {
    enrichmentStatus: EnrichmentStatus | null;
    fileChurn: FileChurnEntry[];
    errorClusters: ErrorCluster[];
    checkHistory: CheckHistoryEntry[];
    cacheDiagnostics: CacheDropDiagnostic[];
    branchSummary: BranchSummary | null;
    subagentTree: SubagentTree | null;
    sessionUsageOverride: {
      inputTokens: number;
      cachedInputTokens: number;
      cacheWriteTokens: number | null;
      outputTokens: number;
      reasoningTokens: number | null;
      totalCostUsd: number | null;
      costBreakdown: CostBreakdown | null;
      latestContextWindowUsedTokens: number | null;
    } | null;
  } | null;
  updatedAt: number;
}

export function buildAgentStatsSnapshot(input: SnapshotBuildInput): AgentStatsSnapshot {
  const orderedTurns = [...input.turns].sort((a, b) => a.turnIndex - b.turnIndex);
  const live = input.liveTurn;

  let matchedLiveTurn: PersistedTurnRecord | null = null;
  const completedTurns: PersistedTurnRecord[] = [];
  for (const turn of orderedTurns) {
    if (live && !matchedLiveTurn && matchesLiveTurn(turn, live)) {
      matchedLiveTurn = turn;
    } else {
      completedTurns.push(turn);
    }
  }

  const calibration = recomputeCalibration(completedTurns, input.agentMeta.provider);

  let modelMsTotal = 0;
  let toolWallMsTotal = 0;
  let toolCumulativeMsTotal = 0;
  let parallelSavedMsTotal = 0;
  let permissionMsTotal = 0;
  let anyTimeObserved = false;
  let anyToolCumulativeObserved = false;
  let anyParallelSavedObserved = false;

  let ttftSum = 0;
  let ttftSamples = 0;
  let lastTurnTtftMs: number | null = null;
  let maxTtftMs: number | null = null;

  let speedWeightTokens = 0;
  let speedWeightMs = 0;
  let exactSpeedTurns = 0;
  let streamSpeedTurns = 0;
  let lastTurnTps: number | null = null;
  let lastTurnSource: PrecisionSource | null = null;
  let peakTps: number | null = null;

  let wallTurnSumMs = 0;
  let wallTurnCount = 0;
  let maxTurnWallMs: number | null = null;
  let maxTurnIndex: number | null = null;

  const cacheHistory: number[] = [];
  let latestTurnCachePercent: number | null = null;

  let maxCostTurnIndex: number | null = null;
  let maxCostTurnUsd: number | null = null;
  let costTurnSum = 0;
  let costTurnCount = 0;

  let perTurnInputSum = 0;
  let perTurnInputCount = 0;
  let perTurnCachedSum = 0;
  let perTurnCachedCount = 0;
  let perTurnOutputSum = 0;
  let perTurnOutputCount = 0;
  let fallbackLastFailedToolActionId: string | null = null;
  let fallbackLastFailedToolSeq: number | null = null;
  let fallbackLastFailedToolTurnKey: string | null = null;
  let fallbackLastFailedToolTurnIndex: number | null = null;

  let prevDistinctModel: string | null = null;
  let modelSwitches = 0;

  const windowObservations: Array<{ turnIndex: number; used: number; hadCompaction: boolean; preTokens: number | null }> = [];

  const toolAgg = new Map<
    string,
    {
      axis: TimelineAxisId;
      count: number;
      completed: number;
      failed: number;
      canceled: number;
      truncated: number;
      totalMs: number;
      timedCount: number;
      maxMs: number | null;
    }
  >();

  let fallbackMaxFailStreak = 0;
  let fallbackCurrFailStreak = 0;
  let fallbackRepeatedFailTool: string | null = null;
  const fallbackFailByTool = new Map<string, number>();

  const localToolTimings = input.enrichment?.toolTimingsByCallId;
  const addToolEntry = (entry: TurnToolEntry) => {
    const axis = entry.axis ?? classifyToolAxis(entry.name);
    const effectiveDurationMs =
      entry.durationMs !== null
        ? entry.durationMs
        : (localToolTimings?.get(entry.callId)?.durationMs ?? null);
    const agg = toolAgg.get(entry.name) ?? {
      axis,
      count: 0,
      completed: 0,
      failed: 0,
      canceled: 0,
      truncated: 0,
      totalMs: 0,
      timedCount: 0,
      maxMs: null,
    };
    agg.count += 1;
    if (entry.status === "completed") {
      agg.completed += 1;
      fallbackCurrFailStreak = 0;
    } else if (entry.status === "failed") {
      agg.failed += 1;
      fallbackCurrFailStreak += 1;
      fallbackMaxFailStreak = Math.max(fallbackMaxFailStreak, fallbackCurrFailStreak);
      const n = (fallbackFailByTool.get(entry.name) ?? 0) + 1;
      fallbackFailByTool.set(entry.name, n);
      if (n >= 2) fallbackRepeatedFailTool = entry.name;
    } else if (entry.status === "canceled") {
      agg.canceled += 1;
    }
    if (entry.truncated) agg.truncated += 1;
    if (effectiveDurationMs !== null) {
      agg.totalMs += effectiveDurationMs;
      agg.timedCount += 1;
      agg.maxMs = agg.maxMs === null ? effectiveDurationMs : Math.max(agg.maxMs, effectiveDurationMs);
    }
    toolAgg.set(entry.name, agg);
  };

  const turnSummaries: TurnSummary[] = [];

  for (const turn of completedTurns) {
    if (turn.model) {
      if (prevDistinctModel !== null && prevDistinctModel !== turn.model) {
        modelSwitches += 1;
      }
      prevDistinctModel = turn.model;
    }

    const tModel = turn.modelMs ?? turn.nativeModelMs;
    const tToolWall = turn.toolWallMs ?? turn.nativeToolMs;
    const tPerm = turn.permissionMs;
    if (tModel !== null || tToolWall !== null || tPerm !== null) {
      anyTimeObserved = true;
      modelMsTotal += Math.max(0, tModel ?? 0);
      toolWallMsTotal += Math.max(0, tToolWall ?? 0);
      permissionMsTotal += Math.max(0, tPerm ?? 0);
    }
    if (turn.toolCumulativeMs !== null) {
      anyToolCumulativeObserved = true;
      toolCumulativeMsTotal += Math.max(0, turn.toolCumulativeMs);
    } else if (turn.nativeToolMs !== null) {
      anyToolCumulativeObserved = true;
      toolCumulativeMsTotal += Math.max(0, turn.nativeToolMs);
    }
    if (turn.parallelSavedMs !== null && turn.parallelSavedMs !== undefined) {
      anyParallelSavedObserved = true;
      parallelSavedMsTotal += Math.max(0, turn.parallelSavedMs);
    }

    let turnTtft: number | null = null;
    if (turn.ttftCount > 0) {
      turnTtft = turn.ttftSumMs / turn.ttftCount;
      ttftSum += turn.ttftSumMs;
      ttftSamples += turn.ttftCount;
      lastTurnTtftMs = turnTtft;
    } else if (turn.nativeTtftMs !== null) {
      turnTtft = turn.nativeTtftMs;
      ttftSum += turn.nativeTtftMs;
      ttftSamples += 1;
      lastTurnTtftMs = turnTtft;
    }
    if (turnTtft !== null) {
      maxTtftMs = maxTtftMs === null ? turnTtft : Math.max(maxTtftMs, turnTtft);
    }

    const resolvedTps = resolveTurnTps(turn, calibration);
    if (resolvedTps.tps !== null) {
      lastTurnTps = resolvedTps.tps;
      lastTurnSource = resolvedTps.source;
      peakTps = peakTps === null ? resolvedTps.tps : Math.max(peakTps, resolvedTps.tps);
      if (resolvedTps.exactMs > 0) {
        speedWeightTokens += resolvedTps.exactTokens;
        speedWeightMs += resolvedTps.exactMs;
        exactSpeedTurns += 1;
      } else if (resolvedTps.decodeMs > 0) {
        speedWeightTokens += resolvedTps.decodeTokens;
        speedWeightMs += resolvedTps.decodeMs;
        streamSpeedTurns += 1;
      }
    }

    if (turn.nativeCacheHitPercent !== null) {
      latestTurnCachePercent = turn.nativeCacheHitPercent;
      cacheHistory.push(turn.nativeCacheHitPercent);
    }

    if (turn.nativeCostUsd !== null) {
      costTurnSum += turn.nativeCostUsd;
      costTurnCount += 1;
      if (maxCostTurnUsd === null || turn.nativeCostUsd > maxCostTurnUsd) {
        maxCostTurnUsd = turn.nativeCostUsd;
        maxCostTurnIndex = turn.turnIndex;
      }
    }
    if (turn.nativeInputTokens !== null) {
      perTurnInputSum += turn.nativeInputTokens;
      perTurnInputCount += 1;
    }
    if (turn.nativeCachedInputTokens !== null && turn.nativeCachedInputTokens !== undefined) {
      perTurnCachedSum += turn.nativeCachedInputTokens;
      perTurnCachedCount += 1;
    }
    if (turn.nativeOutputTokens !== null) {
      perTurnOutputSum += turn.nativeOutputTokens;
      perTurnOutputCount += 1;
    }
    for (const t of turn.tools) {
      if (t.status === "failed") {
        const resolvedSeq = t.seqStart ?? turn.seqStart ?? null;
        if (resolvedSeq !== null) {
          fallbackLastFailedToolSeq = resolvedSeq;
          fallbackLastFailedToolActionId = turn.epoch ? `${turn.epoch}:${resolvedSeq}` : null;
        }
        fallbackLastFailedToolTurnKey = turn.turnKey;
        fallbackLastFailedToolTurnIndex = turn.turnIndex;
      }
    }

    if (
      typeof turn.contextWindowUsedTokens === "number" &&
      Number.isFinite(turn.contextWindowUsedTokens) &&
      turn.contextWindowUsedTokens >= 0
    ) {
      const compOccurredAfterTurnUsage =
        turn.compactionSeq !== null &&
        turn.compactionSeq !== undefined &&
        (turn.contextWindowUsedSeq === null ||
          turn.contextWindowUsedSeq === undefined ||
          turn.compactionSeq >= turn.contextWindowUsedSeq);
      if (compOccurredAfterTurnUsage) {
        // Turn recorded occupancy BEFORE a subsequent same-turn manual compaction: emit occupancy FIRST, then unanchored compaction!
        windowObservations.push({
          turnIndex: turn.turnIndex,
          used: turn.contextWindowUsedTokens,
          hadCompaction: false,
          preTokens: null,
        });
        windowObservations.push({
          turnIndex: turn.turnIndex,
          used: -1,
          hadCompaction: true,
          preTokens: turn.compactionPreTokens ?? null,
        });
      } else {
        windowObservations.push({
          turnIndex: turn.turnIndex,
          used: turn.contextWindowUsedTokens,
          hadCompaction: Boolean(turn.compactionPreTokens),
          preTokens: turn.compactionPreTokens ?? null,
        });
      }
    } else if (turn.compactionPreTokens) {
      windowObservations.push({
        turnIndex: turn.turnIndex,
        used: -1,
        hadCompaction: true,
        preTokens: turn.compactionPreTokens,
      });
    }

    for (const tool of turn.tools) addToolEntry(tool);

    const wallMs =
      tModel !== null || tToolWall !== null || tPerm !== null
        ? Math.max(0, (tModel ?? 0) + (tToolWall ?? 0) + (tPerm ?? 0))
        : null;

    if (wallMs !== null && turn.turnIndex > 0) {
      wallTurnSumMs += wallMs;
      wallTurnCount += 1;
      if (maxTurnWallMs === null || wallMs > maxTurnWallMs) {
        maxTurnWallMs = wallMs;
        maxTurnIndex = turn.turnIndex;
      }
    }

    turnSummaries.push({
      turnKey: turn.turnKey,
      turnIndex: turn.turnIndex,
      outcome: turn.outcome,
      model: turn.model,
      startedAt: turn.startedAt,
      endedAt: turn.endedAt,
      wallMs,
      modelMs: tModel,
      toolWallMs: tToolWall,
      permissionMs: tPerm,
      ttftMs: turnTtft,
      tps: resolvedTps.tps,
      tpsSource: resolvedTps.source,
      steps: turn.steps,
      toolCount: turn.toolCount,
      toolFailedCount: turn.toolFailedCount,
      outputTokens: turn.nativeOutputTokens,
      cacheHitPercent: turn.nativeCacheHitPercent,
      costUsd: turn.nativeCostUsd,
      contextUsedTokens: turn.contextWindowUsedTokens ?? null,
      source: turn.source,
    });
  }

  if (live) {
    const liveModel = input.agentMeta.model ?? matchedLiveTurn?.model ?? null;
    if (liveModel && prevDistinctModel !== null && prevDistinctModel !== liveModel) {
      modelSwitches += 1;
    }
    if (live.completeObserved) {
      anyTimeObserved = true;
      modelMsTotal += Math.max(0, live.modelMs ?? 0);
      toolWallMsTotal += Math.max(0, live.toolWallMs ?? 0);
      permissionMsTotal += Math.max(0, live.permissionMs ?? 0);
    }
    if (live.toolCumulativeMs !== null) {
      anyToolCumulativeObserved = true;
      toolCumulativeMsTotal += Math.max(0, live.toolCumulativeMs);
    }
    if (live.parallelSavedMs !== null && live.parallelSavedMs !== undefined) {
      anyParallelSavedObserved = true;
      parallelSavedMsTotal += Math.max(0, live.parallelSavedMs);
    }
    if (live.ttftCount > 0) {
      const liveTtft = live.ttftSumMs / live.ttftCount;
      ttftSum += live.ttftSumMs;
      ttftSamples += live.ttftCount;
      lastTurnTtftMs = liveTtft;
      maxTtftMs = maxTtftMs === null ? liveTtft : Math.max(maxTtftMs, liveTtft);
    }
    let liveSummaryTps: number | null = null;
    let liveSummarySource: PrecisionSource | null = null;
    if (live.decodeMs > 0 && live.decodeTokens > 0) {
      const liveCalTokens = live.decodeTokens * calibration.factor;
      speedWeightTokens += liveCalTokens;
      speedWeightMs += live.decodeMs;
      streamSpeedTurns += 1;
      liveSummaryTps = (liveCalTokens * 1000) / live.decodeMs;
      liveSummarySource = calibration.samples > 0 ? "calibrated" : "estimated";
      lastTurnTps = liveSummaryTps;
      lastTurnSource = liveSummarySource;
      peakTps = peakTps === null ? liveSummaryTps : Math.max(peakTps, liveSummaryTps);
    }

    const mergedLiveTools = matchedLiveTurn ? mergeToolLists(live.tools, matchedLiveTurn.tools) : live.tools;
    for (const tool of mergedLiveTools) {
      addToolEntry(tool);
      if (tool.status === "failed") {
        const resolvedSeq = tool.seqStart ?? live.seqStart ?? null;
        if (resolvedSeq !== null) {
          fallbackLastFailedToolSeq = resolvedSeq;
          const ep = live.epoch ?? matchedLiveTurn?.epoch ?? null;
          fallbackLastFailedToolActionId = ep ? `${ep}:${resolvedSeq}` : null;
        }
        fallbackLastFailedToolTurnKey = matchedLiveTurn ? matchedLiveTurn.turnKey : live.turnKey;
        fallbackLastFailedToolTurnIndex = matchedLiveTurn
          ? matchedLiveTurn.turnIndex
          : (completedTurns.at(-1)?.turnIndex ?? 0) + 1;
      }
    }

    const liveWallMs = live.completeObserved
      ? Math.max(0, (live.modelMs ?? 0) + (live.toolWallMs ?? 0) + (live.permissionMs ?? 0))
      : null;

    const liveTurnIndex = matchedLiveTurn
      ? matchedLiveTurn.turnIndex
      : (completedTurns.at(-1)?.turnIndex ?? 0) + 1;

    turnSummaries.push({
      turnKey: matchedLiveTurn ? matchedLiveTurn.turnKey : live.turnKey,
      turnIndex: liveTurnIndex,
      outcome: "running",
      model: liveModel,
      startedAt: live.startedAt ?? matchedLiveTurn?.startedAt ?? null,
      endedAt: null,
      wallMs: liveWallMs,
      modelMs: live.modelMs,
      toolWallMs: live.toolWallMs,
      permissionMs: live.permissionMs,
      ttftMs: live.ttftCount > 0 ? live.ttftSumMs / live.ttftCount : null,
      tps: liveSummaryTps,
      tpsSource: liveSummarySource,
      steps: Math.max(live.steps, matchedLiveTurn?.steps ?? 0),
      toolCount: mergedLiveTools.length,
      toolFailedCount: mergedLiveTools.filter((t) => t.status === "failed").length,
      outputTokens: null,
      cacheHitPercent: null,
      costUsd: null,
      contextUsedTokens: null,
      source: "observed",
    });
  }

  if (toolAgg.size === 0 && input.canonicalToolsByName.size > 0) {
    for (const [name, stat] of input.canonicalToolsByName.entries()) {
      toolAgg.set(name, {
        axis: stat.axis ?? classifyToolAxis(name),
        count: stat.count,
        completed: stat.completed,
        failed: stat.failed,
        canceled: stat.canceled,
        truncated: 0,
        totalMs: 0,
        timedCount: 0,
        maxMs: null,
      });
    }
  }

  const toolBreakdown: ToolStat[] = [...toolAgg.entries()]
    .map(([name, agg]) => ({
      name,
      axis: agg.axis,
      count: agg.count,
      completed: agg.completed,
      failed: agg.failed,
      canceled: agg.canceled,
      truncated: agg.truncated,
      totalMs: agg.totalMs,
      avgMs: agg.timedCount > 0 ? agg.totalMs / agg.timedCount : null,
      maxMs: agg.maxMs,
    }))
    .sort((a, b) => b.totalMs - a.totalMs || b.count - a.count || a.name.localeCompare(b.name));

  const parsedSessionNative = parseNativeMetrics(input.sessionMetrics);
  const usage = input.latestUsage;
  const usageAligned = input.latestUsageAligned !== false;
  const usageScope = classifyProviderUsageScope(input.agentMeta.provider);

  const rawLatestUsed =
    usageAligned &&
    typeof usage?.contextWindowUsedTokens === "number" &&
    Number.isFinite(usage.contextWindowUsedTokens) &&
    usage.contextWindowUsedTokens >= 0
      ? usage.contextWindowUsedTokens
      : null;
  const lastCompletedTurn = completedTurns.at(-1);
  const lastTurnHadTrailingCompaction = Boolean(
    lastCompletedTurn &&
      lastCompletedTurn.compactionSeq !== null &&
      lastCompletedTurn.compactionSeq !== undefined &&
      (lastCompletedTurn.contextWindowUsedSeq === null ||
        lastCompletedTurn.contextWindowUsedSeq === undefined ||
        lastCompletedTurn.compactionSeq >= lastCompletedTurn.contextWindowUsedSeq),
  );
  const localSessionUsage =
    input.enrichment?.status.mode === "local" && input.enrichment.usageComplete
      ? (input.enrichment.sessionUsage ?? null)
      : input.enrichment
        ? null
        : (input.persistedInsightsMeta?.sessionUsageOverride ?? null);

  const usedTokens =
    rawLatestUsed ??
    (!live &&
    !lastTurnHadTrailingCompaction &&
    lastCompletedTurn &&
    typeof lastCompletedTurn.contextWindowUsedTokens === "number" &&
    Number.isFinite(lastCompletedTurn.contextWindowUsedTokens) &&
    lastCompletedTurn.contextWindowUsedTokens >= 0
      ? lastCompletedTurn.contextWindowUsedTokens
      : null) ??
    (!live ? (localSessionUsage?.latestContextWindowUsedTokens ?? null) : null);
  const maxTokens =
    typeof usage?.contextWindowMaxTokens === "number" && Number.isFinite(usage.contextWindowMaxTokens) && usage.contextWindowMaxTokens > 0
      ? usage.contextWindowMaxTokens
      : lastCompletedTurn?.contextWindowMaxTokens ?? null;
  const remainingTokens = usedTokens !== null && maxTokens !== null ? Math.max(0, maxTokens - usedTokens) : null;
  const contextPercent = usedTokens !== null && maxTokens !== null ? (usedTokens / maxTokens) * 100 : null;
  const ctxTone = contextHealthTone(contextPercent);

  // Compute average positive turn-to-turn window growth & comparable compaction reclaimed tokens
  let growthSum = 0;
  let growthCount = 0;
  let reclaimedSum = 0;
  let reclaimedObserved = false;
  let prevValidUsed: number | null = null;
  let pendingCompactionAnchor: number | null = null;

  for (const obs of windowObservations) {
    if (obs.hadCompaction) {
      pendingCompactionAnchor = obs.preTokens ?? prevValidUsed;
    }
    if (obs.used >= 0) {
      if (pendingCompactionAnchor !== null) {
        if (pendingCompactionAnchor > obs.used) {
          reclaimedSum += pendingCompactionAnchor - obs.used;
          reclaimedObserved = true;
        }
        pendingCompactionAnchor = null;
      } else if (prevValidUsed !== null && obs.used >= prevValidUsed) {
        growthSum += obs.used - prevValidUsed;
        growthCount += 1;
      }
      prevValidUsed = obs.used;
    }
  }
  if (pendingCompactionAnchor !== null && rawLatestUsed !== null && pendingCompactionAnchor > rawLatestUsed) {
    reclaimedSum += pendingCompactionAnchor - rawLatestUsed;
    reclaimedObserved = true;
  }

  const avgTurnGrowthTokens = growthCount > 0 ? Math.round(growthSum / growthCount) : null;
  const estimatedTurnsRemaining =
    remainingTokens !== null && avgTurnGrowthTokens !== null && avgTurnGrowthTokens >= 200
      ? Math.max(0, Math.floor(remainingTokens / avgTurnGrowthTokens))
      : null;

  let topCategory: ContextCategoryId | null = null;
  let topCategoryPercent: number | null = null;
  if (input.contextSummary) {
    const rawBuckets = input.contextSummary.activeVisibleTokens;
    const entries: Array<[Exclude<ContextCategoryId, "baseline">, number]> = [
      ["tool_output", rawBuckets.tool_output * calibration.factor],
      ["tool_input", rawBuckets.tool_input * calibration.factor],
      ["user", rawBuckets.user * calibration.factor],
      ["assistant", rawBuckets.assistant * calibration.factor],
      ["reasoning", rawBuckets.reasoning * calibration.factor],
      ["injected", rawBuckets.injected * calibration.factor],
    ];
    const visibleSum = entries.reduce((acc, [, v]) => acc + v, 0);
    if (visibleSum >= 10) {
      entries.sort((a, b) => b[1] - a[1]);
      const best = entries[0];
      if (best && best[1] > 0) {
        topCategory = best[0];
        const denom = usedTokens !== null && usedTokens >= visibleSum ? usedTokens : visibleSum;
        topCategoryPercent = denom > 0 ? Math.min(100, (best[1] / denom) * 100) : null;
      }
    }
  }

  const rawLatestIn =
    typeof usage?.inputTokens === "number" && Number.isFinite(usage.inputTokens)
      ? usage.inputTokens
      : parsedSessionNative.inputTokens;
  const rawLatestCached =
    typeof usage?.cachedInputTokens === "number" && Number.isFinite(usage.cachedInputTokens)
      ? usage.cachedInputTokens
      : null;
  const rawLatestOut =
    typeof usage?.outputTokens === "number" && Number.isFinite(usage.outputTokens)
      ? usage.outputTokens
      : parsedSessionNative.outputTokens;
  const rawLatestCost =
    typeof usage?.totalCostUsd === "number" && Number.isFinite(usage.totalCostUsd)
      ? usage.totalCostUsd
      : parsedSessionNative.costUsd;

  // Replace-not-accumulate: when confirmed local active-path usage exists, it replaces SDK same-scope totals cleanly!
  const sdkInputTokens =
    usageScope === "per_turn" && perTurnInputCount > 0 ? perTurnInputSum : rawLatestIn;
  const sdkCachedInputTokens =
    usageScope === "per_turn" && (perTurnCachedCount > 0 || perTurnInputCount > 0)
      ? perTurnCachedCount > 0
        ? perTurnCachedSum
        : null
      : rawLatestCached;
  const sdkOutputTokens =
    usageScope === "per_turn" && perTurnOutputCount > 0 ? perTurnOutputSum : rawLatestOut;
  const sdkTotalCostUsd =
    usageScope === "per_turn" && costTurnCount > 0 ? costTurnSum : rawLatestCost;

  const inputTokens = localSessionUsage ? localSessionUsage.inputTokens : sdkInputTokens;
  const cachedInputTokens = localSessionUsage ? localSessionUsage.cachedInputTokens : sdkCachedInputTokens;
  const cacheWriteTokens = localSessionUsage ? localSessionUsage.cacheWriteTokens : null;
  const outputTokens = localSessionUsage ? localSessionUsage.outputTokens : sdkOutputTokens;
  const reasoningTokens = localSessionUsage ? localSessionUsage.reasoningTokens : null;
  const totalCostUsd = localSessionUsage?.totalCostUsd !== null && localSessionUsage?.totalCostUsd !== undefined
    ? localSessionUsage.totalCostUsd
    : sdkTotalCostUsd;
  const costBreakdown = localSessionUsage?.costBreakdown ?? null;

  const context: ContextHealth = {
    usedTokens,
    maxTokens,
    remainingTokens,
    percent: contextPercent,
    tone: ctxTone,
    compactions: input.counts.compactions,
    reclaimedTokens: reclaimedObserved ? Math.round(reclaimedSum) : null,
    avgTurnGrowthTokens,
    estimatedTurnsRemaining,
    topCategory,
    topCategoryPercent,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    totalCostUsd,
  };

  let cacheHitPercent: number | null = null;
  let cacheScope: CacheHealth["scope"] = "none";
  if (parsedSessionNative.cacheHitPercent !== null) {
    cacheHitPercent = parsedSessionNative.cacheHitPercent;
    cacheScope = "last_turn";
  } else if (latestTurnCachePercent !== null) {
    cacheHitPercent = latestTurnCachePercent;
    cacheScope = "last_turn";
  } else if (classifyProviderUsageScope(input.agentMeta.provider) !== "unknown") {
    const computed = computeCacheHitPercent(inputTokens, cachedInputTokens, cacheWriteTokens);
    if (computed !== null) {
      cacheHitPercent = computed;
      cacheScope = "session";
    }
  }
  const cache: CacheHealth = {
    hitPercent: cacheHitPercent,
    tone: cacheHealthTone(cacheHitPercent),
    scope: cacheScope,
  };

  let cacheDropPercent: number | null = null;
  if (cacheHistory.length >= 2) {
    const prev = cacheHistory[cacheHistory.length - 2]!;
    const curr = cacheHistory[cacheHistory.length - 1]!;
    if (prev - curr > 0) {
      cacheDropPercent = Math.round((prev - curr) * 10) / 10;
    }
  }

  const hasAnyToken =
    inputTokens !== null || cachedInputTokens !== null || cacheWriteTokens !== null || outputTokens !== null;
  const totalPromptSide = (inputTokens ?? 0) + (cachedInputTokens ?? 0) + (cacheWriteTokens ?? 0);
  const totalBillableTokens = hasAnyToken ? totalPromptSide + (outputTokens ?? 0) : null;
  const ioRatio =
    outputTokens !== null && outputTokens > 0 && (inputTokens !== null || cachedInputTokens !== null || cacheWriteTokens !== null)
      ? totalPromptSide / outputTokens
      : null;

  const activeCacheDiagnostics: CacheDropDiagnostic[] =
    input.enrichment && input.enrichment.cacheDiagnostics.length > 0
      ? input.enrichment.cacheDiagnostics
      : input.enrichment
        ? []
        : (input.persistedInsightsMeta?.cacheDiagnostics ?? []);
  const latestLocalCacheDiag = activeCacheDiagnostics.at(-1) ?? null;
  if (cacheDropPercent === null && latestLocalCacheDiag) {
    cacheDropPercent = latestLocalCacheDiag.dropPercent;
  }

  let avgTurnCostUsd: number | null = null;
  if (usageScope === "per_turn" && costTurnCount > 0) {
    avgTurnCostUsd = costTurnSum / costTurnCount;
  } else if (totalCostUsd !== null && input.counts.rounds > 0) {
    avgTurnCostUsd = totalCostUsd / input.counts.rounds;
  } else if (costTurnCount > 0) {
    avgTurnCostUsd = costTurnSum / costTurnCount;
  }

  const usageStats: UsageStats = {
    inputTokens,
    cachedInputTokens,
    ...(cacheWriteTokens !== null ? { cacheWriteTokens } : {}),
    outputTokens,
    ...(reasoningTokens !== null ? { reasoningTokens } : {}),
    totalBillableTokens,
    ioRatio,
    totalCostUsd,
    ...(costBreakdown ? { costBreakdown } : {}),
    avgTurnCostUsd,
    maxCostTurnIndex,
    maxCostTurnUsd,
    cacheDropPercent,
    modelSwitches,
  };

  const settledToolTotal = input.counts.toolsCompleted + input.counts.toolsFailed + input.counts.toolsCanceled;
  const toolSuccessPercent = settledToolTotal > 0 ? (input.counts.toolsCompleted / settledToolTotal) * 100 : null;
  const toolsTruncated = toolBreakdown.reduce((sum, t) => sum + t.truncated, 0);
  const execSummary = input.executionSummary ?? null;
  const localEnrichmentActive = input.enrichment?.status.mode === "local";
  const fileChurn: FileChurnEntry[] =
    (localEnrichmentActive && input.enrichment!.fileChurn.length > 0
      ? input.enrichment!.fileChurn
      : execSummary?.fileChurn && execSummary.fileChurn.length > 0
        ? execSummary.fileChurn
        : input.persistedInsightsMeta?.fileChurn) ?? [];
  const errorClusters: ErrorCluster[] =
    (localEnrichmentActive && input.enrichment!.errorClusters.length > 0
      ? input.enrichment!.errorClusters
      : execSummary?.errorClusters && execSummary.errorClusters.length > 0
        ? execSummary.errorClusters
        : input.persistedInsightsMeta?.errorClusters) ?? [];
  const checkHistory: CheckHistoryEntry[] =
    (localEnrichmentActive && input.enrichment!.checkHistory.length > 0
      ? input.enrichment!.checkHistory
      : execSummary?.checkHistory && execSummary.checkHistory.length > 0
        ? execSummary.checkHistory
        : input.persistedInsightsMeta?.checkHistory) ?? [];

  const execution: ExecutionStats = {
    avgStepsPerTurn: input.counts.rounds > 0 ? Math.round((input.counts.steps / input.counts.rounds) * 10) / 10 : null,
    toolSuccessPercent,
    toolsTruncated,
    maxFailStreak: execSummary ? Math.max(execSummary.maxFailStreak, fallbackMaxFailStreak) : fallbackMaxFailStreak,
    currentFailStreak: execSummary ? execSummary.currentFailStreak : fallbackCurrFailStreak,
    repeatedFailTool: execSummary?.repeatedFailTool ?? fallbackRepeatedFailTool,
    filesTouched: execSummary?.filesTouched ?? fileChurn.length,
    linesAdded: execSummary?.linesAdded ?? 0,
    linesRemoved: execSummary?.linesRemoved ?? 0,
    checksPassed: execSummary?.checksPassed ?? 0,
    checksFailed: execSummary?.checksFailed ?? 0,
    lastFailedCheck: execSummary?.lastFailedCheck ?? null,
    ...(fileChurn.length > 0 ? { fileChurn } : {}),
    ...(errorClusters.length > 0 ? { errorClusters } : {}),
    ...(checkHistory.length > 0 ? { checkHistory } : {}),
  };

  const averageTps = speedWeightMs > 0 ? (speedWeightTokens * 1000) / speedWeightMs : null;
  let averageSource: PrecisionSource | null = null;
  if (averageTps !== null) {
    if (exactSpeedTurns > 0 && streamSpeedTurns === 0) averageSource = "exact";
    else if (calibration.samples > 0 || exactSpeedTurns > 0) averageSource = "calibrated";
    else averageSource = "estimated";
  }

  const speedTurnCount = exactSpeedTurns + streamSpeedTurns;
  const tpsChangeRatio =
    speedTurnCount >= 2 && lastTurnTps !== null && averageTps !== null && averageTps > 0
      ? (lastTurnTps - averageTps) / averageTps
      : null;

  const averageTtftMs = ttftSamples > 0 ? ttftSum / ttftSamples : null;

  const observedWallMs = anyTimeObserved ? modelMsTotal + toolWallMsTotal + permissionMsTotal : null;
  const parallelSavedMs = anyParallelSavedObserved ? parallelSavedMsTotal : null;
  const timeSplit = {
    observedWallMs,
    modelMs: anyTimeObserved ? modelMsTotal : null,
    toolWallMs: anyTimeObserved ? toolWallMsTotal : null,
    toolCumulativeMs: anyToolCumulativeObserved ? toolCumulativeMsTotal : null,
    parallelSavedMs,
    permissionMs: anyTimeObserved ? permissionMsTotal : null,
    modelShare: observedWallMs && observedWallMs > 0 ? modelMsTotal / observedWallMs : null,
    toolShare: observedWallMs && observedWallMs > 0 ? toolWallMsTotal / observedWallMs : null,
    permissionShare: observedWallMs && observedWallMs > 0 ? permissionMsTotal / observedWallMs : null,
    avgTurnWallMs: wallTurnCount > 0 ? wallTurnSumMs / wallTurnCount : null,
    maxTurnWallMs,
    maxTurnIndex,
  };

  const alerts: HealthAlert[] = [];
  const highlights: InsightHighlight[] = [];

  const pushAlertAndHighlight = (item: {
    id: string;
    tone: "warning" | "danger";
    category: InsightHighlight["category"];
    title: string;
    message: string;
    badge: string | null;
    targetTab: InsightHighlight["targetTab"];
    turnKey?: string | null;
    turnIndex?: number | null;
    actionId?: string | null;
    seqStart?: number | null;
  }) => {
    alerts.push({
      id: item.id,
      tone: item.tone,
      message: item.message,
      category: item.category,
      targetTab: item.targetTab,
      turnKey: item.turnKey ?? null,
      turnIndex: item.turnIndex ?? null,
      actionId: item.actionId ?? null,
      seqStart: item.seqStart ?? null,
    });
    highlights.push({
      id: item.id,
      category: item.category,
      tone: item.tone,
      title: item.title,
      detail: item.message,
      badge: item.badge,
      targetTab: item.targetTab,
      turnKey: item.turnKey ?? null,
      turnIndex: item.turnIndex ?? null,
      actionId: item.actionId ?? null,
      seqStart: item.seqStart ?? null,
    });
  };

  if (contextPercent !== null && contextPercent >= 90) {
    pushAlertAndHighlight({
      id: "context-critical",
      tone: "danger",
      category: "context",
      title: "上下文濒临满载",
      message: `上下文占用已达 ${Math.round(contextPercent)}%，建议尽快压缩或新开会话`,
      badge: `${Math.round(contextPercent)}%`,
      targetTab: "context",
    });
  } else if (contextPercent !== null && contextPercent >= 75) {
    pushAlertAndHighlight({
      id: "context-high",
      tone: "warning",
      category: "context",
      title: "上下文接近高水位",
      message: `上下文占用 ${Math.round(contextPercent)}%，接近高水位`,
      badge: `${Math.round(contextPercent)}%`,
      targetTab: "context",
    });
  } else if (estimatedTurnsRemaining !== null && estimatedTurnsRemaining <= 2 && (contextPercent ?? 0) >= 60) {
    pushAlertAndHighlight({
      id: "context-runway-low",
      tone: "warning",
      category: "context",
      title: "上下文余量告急",
      message: `按近期每轮净增 ${formatTokens(avgTurnGrowthTokens)} 推算，预计仅剩约 ${estimatedTurnsRemaining} 轮触顶`,
      badge: `剩 ~${estimatedTurnsRemaining} 轮`,
      targetTab: "context",
    });
  }

  if (cacheHitPercent !== null && cacheHitPercent < 40) {
    pushAlertAndHighlight({
      id: "cache-low",
      tone: "danger",
      category: "usage",
      title: "缓存命中率极低",
      message: `Prompt 缓存命中率仅 ${Math.round(cacheHitPercent)}%，延迟与费用偏高`,
      badge: `${Math.round(cacheHitPercent)}%`,
      targetTab: "overview",
    });
  } else if (cacheHitPercent !== null && cacheHitPercent < 70) {
    pushAlertAndHighlight({
      id: "cache-warn",
      tone: "warning",
      category: "usage",
      title: "缓存命中率偏低",
      message: `Prompt 缓存命中率偏低（${Math.round(cacheHitPercent)}%）`,
      badge: `${Math.round(cacheHitPercent)}%`,
      targetTab: "overview",
    });
  } else if (cacheDropPercent !== null && cacheDropPercent >= 35) {
    pushAlertAndHighlight({
      id: "cache-drop",
      tone: "warning",
      category: "usage",
      title: "Prompt 缓存大幅失温",
      message: `最近一轮缓存命中率较前轮骤降 ${Math.round(cacheDropPercent)} 个百分点`,
      badge: `-${Math.round(cacheDropPercent)}%`,
      targetTab: "overview",
    });
  }

  const latestFailedToolActionId = execSummary?.lastFailedToolActionId ?? fallbackLastFailedToolActionId;
  const latestFailedToolSeq = execSummary?.lastFailedToolSeqStart ?? fallbackLastFailedToolSeq;
  const latestFailedToolTurnKey = execSummary?.lastFailedToolTurnKey ?? fallbackLastFailedToolTurnKey;
  const latestFailedToolTurnIndex = execSummary?.lastFailedToolTurnIndex ?? fallbackLastFailedToolTurnIndex;

  const latestSummary = turnSummaries.at(-1);
  if (latestSummary && latestSummary.toolFailedCount >= 2) {
    const matchesLatestTurn =
      latestFailedToolTurnKey === latestSummary.turnKey || latestFailedToolTurnIndex === latestSummary.turnIndex;
    pushAlertAndHighlight({
      id: "tool-failures-turn",
      tone: "danger",
      category: "tools",
      title: "单轮连续工具失败",
      message: `最近一轮出现 ${latestSummary.toolFailedCount} 次工具失败，请留意是否陷入重试循环`,
      badge: `${latestSummary.toolFailedCount} 次失败`,
      targetTab: "timeline",
      turnKey: latestSummary.turnKey,
      turnIndex: latestSummary.turnIndex,
      actionId: matchesLatestTurn ? latestFailedToolActionId : null,
      seqStart: matchesLatestTurn ? latestFailedToolSeq : null,
    });
  } else if (execution.lastFailedCheck !== null) {
    const checkName = CHECK_KIND_LABELS[execution.lastFailedCheck];
    pushAlertAndHighlight({
      id: "check-unrepaired",
      tone: "warning",
      category: "tools",
      title: `${checkName}命令尚未通过`,
      message: `最近一次${checkName}执行失败且尚未出现通过记录`,
      badge: `${checkName}失败`,
      targetTab: "timeline",
      turnKey: execSummary?.lastFailedCheckTurnKey ?? null,
      turnIndex: execSummary?.lastFailedCheckTurnIndex ?? null,
      actionId: execSummary?.lastFailedCheckActionId ?? null,
      seqStart: execSummary?.lastFailedCheckSeqStart ?? null,
    });
  } else if (input.counts.toolsFailed >= 3) {
    pushAlertAndHighlight({
      id: "tool-failures-session",
      tone: "warning",
      category: "tools",
      title: "累计多次工具失败",
      message: `本会话累计 ${input.counts.toolsFailed} 次工具调用失败`,
      badge: `${input.counts.toolsFailed} 失败`,
      targetTab: "timeline",
      turnKey: latestFailedToolTurnKey,
      turnIndex: latestFailedToolTurnIndex,
      actionId: latestFailedToolActionId,
      seqStart: latestFailedToolSeq,
    });
  }

  if (
    ttftSamples >= 2 &&
    lastTurnTtftMs !== null &&
    averageTtftMs !== null &&
    lastTurnTtftMs >= 3000 &&
    lastTurnTtftMs >= averageTtftMs * 2
  ) {
    pushAlertAndHighlight({
      id: "ttft-degraded",
      tone: "warning",
      category: "speed",
      title: "首字延迟明显攀升",
      message: `最近一轮首字延迟（${formatDuration(lastTurnTtftMs)}）显著高于会话均值`,
      badge: formatDuration(lastTurnTtftMs),
      targetTab: "timeline",
      turnKey: latestSummary?.turnKey ?? null,
      turnIndex: latestSummary?.turnIndex ?? null,
    });
  } else if (tpsChangeRatio !== null && tpsChangeRatio <= -0.4) {
    pushAlertAndHighlight({
      id: "tps-degraded",
      tone: "warning",
      category: "speed",
      title: "输出速度明显退化",
      message: `最近一轮输出速率较会话均速下降 ${Math.round(Math.abs(tpsChangeRatio) * 100)}%`,
      badge: `${Math.round(tpsChangeRatio * 100)}%`,
      targetTab: "timeline",
      turnKey: latestSummary?.turnKey ?? null,
      turnIndex: latestSummary?.turnIndex ?? null,
    });
  }

  // Non-alert informational highlights (never taint snapshot.alerts or idle pill warning colors!)
  if (parallelSavedMs !== null && parallelSavedMs >= 1000) {
    highlights.push({
      id: "parallel-saved",
      category: "speed",
      tone: "ok",
      title: "并发工具重叠提速",
      detail: `多工具并行执行累计节省活跃等待 ${formatDuration(parallelSavedMs)}`,
      badge: `省 ${formatDuration(parallelSavedMs)}`,
      targetTab: "timeline",
      turnKey: null,
      turnIndex: null,
      seqStart: null,
    });
  }
  if (topCategory !== null && topCategoryPercent !== null && topCategoryPercent >= 25) {
    const meta = CONTEXT_CATEGORY_META[topCategory];
    highlights.push({
      id: "context-top-hog",
      category: "context",
      tone: "default",
      title: `头号上下文载荷：${meta.shortLabel}`,
      detail: `${meta.label}约占当前估算上下文的 ${formatPercent(topCategoryPercent, 0)}`,
      badge: formatPercent(topCategoryPercent, 0),
      targetTab: "context",
      turnKey: null,
      turnIndex: null,
      seqStart: null,
    });
  }
  if (ioRatio !== null && ioRatio >= 50) {
    highlights.push({
      id: "high-io-ratio",
      category: "usage",
      tone: "default",
      title: "高读写放大比",
      detail: `累计输入与输出比达 ${formatRatio(ioRatio)}，历史上下文重放占比较重`,
      badge: formatRatio(ioRatio),
      targetTab: "context",
      turnKey: null,
      turnIndex: null,
      seqStart: null,
    });
  }
  if (maxCostTurnUsd !== null && totalCostUsd !== null && totalCostUsd > 0 && completedTurns.length >= 2) {
    const share = maxCostTurnUsd / totalCostUsd;
    if (share >= 0.45 && maxCostTurnIndex !== null) {
      highlights.push({
        id: "cost-heavy-turn",
        category: "usage",
        tone: "default",
        title: `第 #${maxCostTurnIndex} 轮消耗集中`,
        detail: `单轮花费 ${formatCost(maxCostTurnUsd)}（占总费用 ${Math.round(share * 100)}%）`,
        badge: formatCost(maxCostTurnUsd),
        targetTab: "timeline",
        turnKey: null,
        turnIndex: maxCostTurnIndex,
        seqStart: null,
      });
    }
  }
  if (execution.checksPassed > 0 && execution.checksFailed === 0) {
    highlights.push({
      id: "checks-clean",
      category: "tools",
      tone: "ok",
      title: "验证检查全部通过",
      detail: `共执行 ${execution.checksPassed} 次测试/类型检查/构建命令且全部通过`,
      badge: `${execution.checksPassed}/${execution.checksPassed}`,
      targetTab: "timeline",
      turnKey: null,
      turnIndex: null,
      seqStart: null,
    });
  }

  // Enriched diagnostic highlights (cache bust root-cause, thrashing error cluster, repeat-read waste, branch sunk cost, subagent tree)
  if (latestLocalCacheDiag) {
    highlights.push({
      id: "local-cache-drop-cause",
      category: "usage",
      tone: latestLocalCacheDiag.dropPercent >= 35 ? "warning" : "default",
      title: `缓存失温归因：${CACHE_DROP_REASON_LABELS[latestLocalCacheDiag.reason]}`,
      detail: `${latestLocalCacheDiag.detail}（命中率 ${latestLocalCacheDiag.prevHitPercent.toFixed(0)}% → ${latestLocalCacheDiag.currHitPercent.toFixed(0)}%，多消耗约 ${formatTokens(latestLocalCacheDiag.estimatedExtraInputTokens)} tok）`,
      badge: `-${Math.round(latestLocalCacheDiag.dropPercent)}%`,
      targetTab: "context",
      turnKey: null,
      turnIndex: latestLocalCacheDiag.turnIndex,
      actionId: latestLocalCacheDiag.actionId ?? null,
      seqStart: latestLocalCacheDiag.seqStart ?? null,
    });
  }
  const thrashingCluster = errorClusters.find((c) => c.isThrashing && !c.resolved);
  if (thrashingCluster) {
    highlights.push({
      id: "error-cluster-thrashing",
      category: "tools",
      tone: "warning",
      title: `同错打转：${thrashingCluster.toolName}`,
      detail: `${thrashingCluster.sampleMessage}（同类报错重复 ${thrashingCluster.count} 次）`,
      badge: `×${thrashingCluster.count}`,
      targetTab: "timeline",
      turnKey: null,
      turnIndex: thrashingCluster.lastTurnIndex,
      actionId: thrashingCluster.lastActionId ?? null,
      seqStart: thrashingCluster.lastSeqStart ?? null,
    });
  }
  const totalWastedReadTokens = fileChurn.reduce((sum, f) => sum + f.estimatedWastedReadTokens, 0);
  if (totalWastedReadTokens >= 2000) {
    const topWaste = [...fileChurn].sort((a, b) => b.estimatedWastedReadTokens - a.estimatedWastedReadTokens)[0];
    highlights.push({
      id: "repeat-read-waste",
      category: "tools",
      tone: "default",
      title: "存在重复读取浪费",
      detail: topWaste
        ? `累计重复读约 ${formatTokens(totalWastedReadTokens)} tok，最高为 ${topWaste.path}（重复 ${topWaste.repeatReadCount} 次）`
        : `未修改文件重复读取约浪费 ${formatTokens(totalWastedReadTokens)} tok`,
      badge: formatTokens(totalWastedReadTokens),
      targetTab: "overview",
      turnKey: null,
      turnIndex: null,
      seqStart: null,
    });
  }
  const activeBranchSummary =
    input.enrichment ? input.enrichment.branchSummary : (input.persistedInsightsMeta?.branchSummary ?? null);
  if (activeBranchSummary && activeBranchSummary.abandonedBranchCount > 0 && activeBranchSummary.sunkInputTokens >= 2000) {
    highlights.push({
      id: "branch-sunk-cost",
      category: "usage",
      tone: "default",
      title: `废弃分支沉没消耗（${activeBranchSummary.abandonedBranchCount} 支）`,
      detail: `已切离分支累计消耗输入 ${formatTokens(activeBranchSummary.sunkInputTokens)} / 输出 ${formatTokens(activeBranchSummary.sunkOutputTokens)}${activeBranchSummary.sunkCostUsd !== null ? `（${formatCost(activeBranchSummary.sunkCostUsd)}）` : ""}`,
      badge: formatTokens(activeBranchSummary.sunkInputTokens + activeBranchSummary.sunkOutputTokens),
      targetTab: "overview",
      turnKey: null,
      turnIndex: null,
      seqStart: null,
    });
  }
  const activeSubagentTree =
    input.enrichment ? input.enrichment.subagentTree : (input.persistedInsightsMeta?.subagentTree ?? null);
  if (activeSubagentTree && activeSubagentTree.totalDescendants > 0) {
    highlights.push({
      id: "subagent-tree-aggregate",
      category: "usage",
      tone: "default",
      title: `含 ${activeSubagentTree.totalDescendants} 个子 Agent / Swarm 会话`,
      detail: `聚合总步数 ${activeSubagentTree.aggregateSteps}，总输入 ${formatTokens(activeSubagentTree.aggregateInputTokens + activeSubagentTree.aggregateCacheReadTokens)} / 输出 ${formatTokens(activeSubagentTree.aggregateOutputTokens)}`,
      badge: `${activeSubagentTree.totalDescendants} 子任务`,
      targetTab: "overview",
      turnKey: null,
      turnIndex: null,
      seqStart: null,
    });
  }

  const effectiveEnrichmentStatus =
    input.enrichment?.status ?? input.persistedInsightsMeta?.enrichmentStatus ?? undefined;

  let livePhase: LivePhase = { kind: "idle", label: "空闲", detail: null, startedAt: null, elapsedMs: 0 };
  if (input.status === "error") {
    livePhase = { kind: "error", label: "读取失败", detail: null, startedAt: null, elapsedMs: 0 };
  } else if (live) {
    livePhase = live.phase;
  }

  const liveTpsByWindow: LiveTpsByWindow = live ? live.liveTpsByWindow : { w1: null, w3: null, w5: null };

  const nativeMetrics: NativeMetric[] = sanitizePersistedSessionMetrics(input.sessionMetrics).map((m) => ({
    label: m.label,
    value: m.value,
    ...(m.tone ? { tone: m.tone } : {}),
  }));

  const recentTurns = turnSummaries.slice(-MAX_RECENT_TURNS_SNAPSHOT).toReversed();

  return {
    agentId: input.agentId,
    status: input.status,
    partial: input.partial,
    warning: input.warning,
    agentMeta: input.agentMeta,
    livePhase,
    counts: input.counts,
    context,
    cache,
    usage: usageStats,
    execution,
    speed: {
      liveTps: liveTpsByWindow.w3,
      liveTpsByWindow,
      lastTurnTps,
      lastTurnSource,
      averageTps,
      averageSource,
      peakTps,
      tpsChangeRatio,
    },
    latency: {
      lastTurnTtftMs,
      averageTtftMs,
      maxTtftMs,
      ttftSamples,
    },
    timeSplit,
    toolBreakdown,
    recentTurns,
    nativeMetrics,
    alerts,
    highlights: sortByHealthSeverity(highlights),
    calibration,
    ...(effectiveEnrichmentStatus ? { enrichment: effectiveEnrichmentStatus } : {}),
    ...(activeBranchSummary ? { branchSummary: activeBranchSummary } : {}),
    ...(activeSubagentTree ? { subagentTree: activeSubagentTree } : {}),
    ...(activeCacheDiagnostics.length > 0 ? { cacheDiagnostics: activeCacheDiagnostics } : {}),
    updatedAt: input.updatedAt,
  };
}
