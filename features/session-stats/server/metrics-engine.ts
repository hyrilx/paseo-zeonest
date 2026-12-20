import type { AgentMetric, AgentStreamEvent, AgentTimelineItem, AgentUsage } from "@getpaseo/protocol/agent-types";
import type {
  AgentMeta,
  AgentStatsSnapshot,
  CacheHealth,
  ContextHealth,
  HealthAlert,
  HealthTone,
  LivePhase,
  LiveTpsByWindow,
  NativeMetric,
  PrecisionSource,
  SessionCounts,
  ToolStat,
  TurnSummary,
} from "../shared/contracts";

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

function parseScaledNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, "");
  const match = cleaned.match(/^(\d+(?:\.\d+)?)\s*([kKmMbB])?$/);
  if (!match) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base) || base < 0) return null;
  const suffix = match[2]?.toLowerCase();
  if (suffix === "k") return base * 1000;
  if (suffix === "m") return base * 1_000_000;
  if (suffix === "b") return base * 1_000_000_000;
  return base;
}

export function parseMetricDurationMs(raw: string): number | null {
  const text = raw.trim().toLowerCase();
  if (!text) return null;
  const msOnly = text.match(/^(\d+(?:\.\d+)?)\s*ms$/);
  if (msOnly) {
    const val = Number(msOnly[1]);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  let totalMs = 0;
  let matched = false;
  const tokenPattern = /(\d+(?:\.\d+)?)\s*(h|hr|hrs|m|min|mins|s|sec|secs|ms)\b/g;
  let consumedLength = 0;
  for (const match of text.matchAll(tokenPattern)) {
    const val = Number(match[1]);
    const unit = match[2];
    if (!Number.isFinite(val) || val < 0) return null;
    matched = true;
    consumedLength += match[0].length;
    if (unit === "h" || unit === "hr" || unit === "hrs") totalMs += val * 3_600_000;
    else if (unit === "m" || unit === "min" || unit === "mins") totalMs += val * 60_000;
    else if (unit === "s" || unit === "sec" || unit === "secs") totalMs += val * 1000;
    else if (unit === "ms") totalMs += val;
  }
  const remainder = text.replace(tokenPattern, "").trim();
  if (!matched || consumedLength === 0 || remainder.length > 0) return null;
  return Math.round(totalMs);
}

export function parseMetricSpeedTps(raw: string): number | null {
  const match = raw.trim().match(/^[~≈]?\s*(\d+(?:,\d+)*(?:\.\d+)?\s*[kKmM]?)\s*(?:tok(?:en)?s?\/s|t\/s)$/i);
  if (!match || !match[1]) return null;
  return parseScaledNumber(match[1]);
}

export function parseMetricTokenPair(raw: string): { input: number; output: number } | null {
  const cleaned = raw.trim();
  const explicit = cleaned.match(
    /^(\d+(?:,\d+)*(?:\.\d+)?\s*[kKmMbB]?)\s*(?:in|input|↑)?\s*(?:\/|·|\||,)\s*(\d+(?:,\d+)*(?:\.\d+)?\s*[kKmMbB]?)\s*(?:out|output|↓)?$/i,
  );
  if (!explicit || !explicit[1] || !explicit[2]) return null;
  const input = parseScaledNumber(explicit[1]);
  const output = parseScaledNumber(explicit[2]);
  if (input === null || output === null) return null;
  return { input, output };
}

export function parseMetricPercent(raw: string): number | null {
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*%$/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0 || value > 100) return null;
  return value;
}

export function parseMetricCostUsd(raw: string): number | null {
  const match = raw.trim().match(/^\$\s*(\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 0 ? value : null;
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
    if (key === "model") result.model = val;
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
  status: "running" | "completed" | "failed" | "canceled";
  durationMs: number | null;
  truncated: boolean;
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
  nativeOutputTokens: number | null;
  nativeCacheHitPercent: number | null;
  nativeCostUsd: number | null;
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
  const empty: ExtractedTurnUsage = {
    inputTokens: null,
    outputTokens: null,
    cachedInputTokens: null,
    costUsd: null,
    cacheHitPercent: null,
    nextBaseline: baseline,
  };
  const scope = classifyProviderUsageScope(provider);
  if (scope === "unknown") return empty;

  if (!usage) {
    // Missing usage payload on a cumulative provider breaks contiguity so the next turn cannot diff across a gap.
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

  // Cumulative provider (pi / omp): never carry stale fields across scope changes OR missing-field turns!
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
    // Scope changed or first snapshot: establish fresh baseline with zero carryover from prior scope.
    return { ...empty, nextBaseline };
  }

  // If primary counters dropped, treat entire snapshot as a re-baseline.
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
    nextBaseline,
  };
}

export function computeCacheHitPercent(inputTokens: number | null, cachedInputTokens: number | null): number | null {
  if (cachedInputTokens === null || cachedInputTokens < 0) return null;
  const uncached = inputTokens ?? 0;
  const total = uncached + cachedInputTokens;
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
    return { type: "tool", id: item.callId, toolName: item.name, toolStatus: item.status, turnId };
  }
  if (item.type === "compaction" && item.status === "completed") {
    return { type: "compaction", compactionCompleted: true, turnId };
  }
  return null;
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
  return {
    provider: entry.provider,
    turnId: entry.turnId,
    timestamp: entry.timestamp,
    seqStart: entry.seqStart,
    seqEnd: entry.seqEnd,
    signal: extractCountSignal(entry.item, entry.turnId),
    ...(entry.turnMetrics && entry.turnMetrics.length > 0 ? { turnMetrics: entry.turnMetrics } : {}),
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
  getToolStatuses(): Map<string, { name: string; status: "running" | "completed" | "failed" | "canceled" }>;
}

/**
 * Tracks structural counts cleanly. Separates cumulative totals from the bounded 4096 dedupe cache
 * so sessions exceeding 4096 tool calls never lose earlier totals or failure counts; full history
 * replay can pass `{ unbounded: true }` for exact whole-session identity tracking during projection.
 */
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
  const tools = new Map<string, { name: string; status: "running" | "completed" | "failed" | "canceled" }>();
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
        const status = signal.toolStatus ?? existing?.status ?? "running";
        if (!existing) {
          if (!unbounded && tools.size >= MAX_IDENTITIES) {
            const oldest = tools.keys().next().value;
            if (oldest !== undefined) tools.delete(oldest);
          }
          tools.set(signal.id, { name, status });
          totalTools += 1;
          adjustStatus(status, 1);
          if (phase === "none") steps += 1;
          phase = "tools";
        } else {
          if (existing.status !== status) {
            adjustStatus(existing.status, -1);
            adjustStatus(status, 1);
          }
          tools.set(signal.id, { name, status });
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

export interface CanonicalHistoryProjection {
  counts: SessionCounts;
  turns: PersistedTurnRecord[];
  canonicalToolsByName: Map<string, { count: number; completed: number; failed: number; canceled: number }>;
}

/**
 * Replays sanitized canonical entries oldest-first after applying half-open [retireFromSeq, seq)
 * retirements idempotently. Produces exact structural counts and native-turn descriptors anchored at turn start.
 */
export function projectCanonicalHistory(
  epoch: string,
  entries: readonly (SanitizedCanonicalEntry | CanonicalTimelineEntry)[],
  retirements: readonly TimelineRetirement[] = [],
): CanonicalHistoryProjection {
  const counter = createStructuralCounter({ unbounded: true });
  const activeEntries = entries.filter((entry) => !isSeqRetired(entry.seqStart, retirements));

  interface AccTurn {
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
  }

  const accTurns: AccTurn[] = [];
  let current: AccTurn | null = null;
  const seenUsers = new Set<string>();

  const parseIso = (iso: string): number | null => {
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : null;
  };

  for (const rawEntry of activeEntries) {
    const signal = "signal" in rawEntry ? rawEntry.signal : extractCountSignal(rawEntry.item, rawEntry.turnId);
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
      current.metrics = rawEntry.turnMetrics;
    }

    if (signal?.type === "output") {
      if (current.phase !== "model") current.steps += 1;
      current.phase = "model";
    } else if (signal?.type === "tool" && signal.id) {
      const existing = current.tools.get(signal.id);
      if (!existing && current.phase === "none") current.steps += 1;
      current.phase = "tools";
      current.tools.set(signal.id, {
        callId: signal.id,
        name: signal.toolName || existing?.name || "tool",
        status: signal.toolStatus ?? existing?.status ?? "running",
        durationMs: null,
        truncated: false,
      });
    }
  }

  const turns: PersistedTurnRecord[] = [];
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

    turns.push({
      turnKey,
      turnIndex: idx + 1,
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
    });
  }

  const canonicalToolsByName = new Map<string, { count: number; completed: number; failed: number; canceled: number }>();
  for (const info of counter.getToolStatuses().values()) {
    const entry = canonicalToolsByName.get(info.name) ?? { count: 0, completed: 0, failed: 0, canceled: 0 };
    entry.count += 1;
    if (info.status === "completed") entry.completed += 1;
    else if (info.status === "failed") entry.failed += 1;
    else if (info.status === "canceled") entry.canceled += 1;
    canonicalToolsByName.set(info.name, entry);
  }

  return {
    counts: counter.get(),
    turns,
    canonicalToolsByName,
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
    toolMap.set(t.callId, {
      callId: t.callId,
      name: t.name || prev?.name || "tool",
      status,
      durationMs: t.durationMs ?? prev?.durationMs ?? null,
      truncated: t.truncated || Boolean(prev?.truncated),
    });
  }
  return [...toolMap.values()];
}

/**
 * Field-level idempotent fusion of an existing persisted turn (observed or fused) with incoming
 * native/canonical history turn data. Preserves observed live timings while filling native exact fields.
 */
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

  return {
    turnKey: incoming.turnKey.startsWith("turn:") || !existing.turnKey.startsWith("turn:") ? incoming.turnKey : existing.turnKey,
    turnIndex: incoming.turnIndex > 0 ? incoming.turnIndex : existing.turnIndex,
    epoch: incoming.epoch ?? existing.epoch,
    seqStart: incoming.seqStart ?? existing.seqStart,
    seqEnd: incoming.seqEnd ?? existing.seqEnd,
    turnId: incoming.turnId ?? existing.turnId,
    userMessageKey: incoming.userMessageKey ?? existing.userMessageKey,
    provider: incoming.provider ?? existing.provider ?? null,
    outcome,
    source,
    model: incoming.model ?? existing.model,
    startedAt: base.startedAt ?? overlay.startedAt,
    endedAt: base.endedAt ?? overlay.endedAt,
    completeObserved: base.completeObserved || overlay.completeObserved,
    modelMs: base.modelMs ?? overlay.modelMs,
    toolWallMs: base.toolWallMs ?? overlay.toolWallMs,
    toolCumulativeMs: base.toolCumulativeMs ?? overlay.toolCumulativeMs,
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
    nativeOutputTokens: incoming.nativeOutputTokens ?? existing.nativeOutputTokens,
    nativeCacheHitPercent: incoming.nativeCacheHitPercent ?? existing.nativeCacheHitPercent,
    nativeCostUsd: incoming.nativeCostUsd ?? existing.nativeCostUsd,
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
  permissionMs: number | null;
  ttftSumMs: number;
  ttftCount: number;
  decodeTokens: number;
  decodeMs: number;
  liveTpsByWindow: LiveTpsByWindow;
  steps: number;
  tools: TurnToolEntry[];
}

/**
 * Tracks a single in-flight turn on the daemon clock with:
 * - Mutually exclusive wall-clock attribution (permission > tool > model, non-negative, sums to wall time)
 * - First-chunk-excluded, dead-gap-isolated active decode accumulation
 * - Smooth EWMA rolling liveTps across 1s / 3s / 5s with 1500ms anti-sawtooth hold (never fakes 0.0 tok/s)
 * - Mid-turn & disconnect-gap degradation (never fabricates TTFT, wall time or calibration on incomplete turns)
 * - Unconditional hanging tool truncation when new model output arrives
 */
export class LiveTurnTracker {
  private active = false;
  private turnKey = "";
  private turnId: string | null = null;
  private userMessageKey: string | null = null;
  private provider: string | null = null;
  private epoch: string | null = null;
  private seqStart: number | null = null;
  private seqEnd: number | null = null;
  private model: string | null = null;
  private startedAt: number | null = null;
  private wallAnchorAt: number | null = null;
  private completeObserved = false;

  // Mutually exclusive wall-clock accumulators (only active when completeObserved)
  private modelMs = 0;
  private toolWallMs = 0;
  private permissionMs = 0;
  private toolCumulativeMs = 0;

  // Current live phase start timestamp (wall clock) for UI elapsed indicator
  private currentPhaseKind: LivePhase["kind"] = "idle";
  private currentPhaseStartedAt: number | null = null;

  // Model segment & TTFT state
  private segmentOpen = false;
  private segmentStartedAt: number | null = null;
  private segmentFirstChunkAt: number | null = null;
  private ttftSumMs = 0;
  private ttftCount = 0;

  // Active decode & live TPS state
  private activeKind: "assistant_message" | "reasoning" | null = null;
  private lastChunkAt: number | null = null;
  private pendingBurstTokens = 0;
  private decodeTokens = 0;
  private decodeMs = 0;
  private fullEstimatedTokens = 0;
  private liveIntervals: LiveInterval[] = [];
  private ewmaTps: { w1: number | null; w3: number | null; w5: number | null } = { w1: null, w3: null, w5: null };

  // Tools & permissions
  private activeTools = new Map<string, { name: string; startedAt: number }>();
  private settledTools = new Map<string, TurnToolEntry>();
  private truncatedToolIds = new Set<string>();
  private activePermissions = new Set<string>();
  private stepPhase: "none" | "model" | "tools" = "none";
  private steps = 0;
  private tempSeq = 0;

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
    if (this.activePermissions.size > 0) this.permissionMs += dt;
    else if (this.activeTools.size > 0) this.toolWallMs += dt;
    else this.modelMs += dt;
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
  }

  reset(): void {
    this.resetState();
  }

  /**
   * Degrades an in-flight turn when a disconnect/restore creates an observation gap:
   * cuts the wall-clock anchor, active decode sub-run, unclosed tool timing continuity,
   * and unverified pre-disconnect permissions so offline time is never fabricated.
   */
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
        status: "running",
        durationMs: null,
        truncated: true,
      });
    }
    this.activeTools.clear();
    this.activePermissions.clear();
  }

  /**
   * Reconciles live permission state against an authoritative post-reconnect agent snapshot.
   */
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

  /**
   * Starts a fresh turn when `turn_started` or `agent.turn.before` is observed.
   * Coalesces dual start signals (hook + stream) when no independent turn evidence exists yet
   * instead of closing a phantom empty turn.
   */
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

  /**
   * Ensures a mid-turn tracker exists when attaching mid-stream (`activeTurn` or direct live chunks).
   * Marks `completeObserved = false` so TTFT and full wall clock are never fabricated.
   */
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
        status: "running",
        durationMs,
        truncated: true,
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

      if (item.status === "running") {
        if (!this.activeTools.has(item.callId) && !this.settledTools.has(item.callId) && !this.truncatedToolIds.has(item.callId)) {
          this.closeModelSegment();
          this.activeTools.set(item.callId, { name: item.name, startedAt: now });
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
            status: item.status,
            durationMs,
            truncated: false,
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
            status: item.status,
            durationMs: null,
            truncated: false,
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

      // Unconditional hanging tool truncation on new model output (even while permissions are pending!).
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
        status: terminalStatus,
        durationMs,
        truncated: false,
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
      model: parsed.model ?? this.model,
      startedAt: this.startedAt,
      endedAt: now,
      completeObserved: this.completeObserved,
      modelMs: this.completeObserved ? this.modelMs : null,
      toolWallMs: this.completeObserved ? this.toolWallMs : null,
      toolCumulativeMs: this.completeObserved || this.toolCumulativeMs > 0 ? this.toolCumulativeMs : null,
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
      nativeOutputTokens,
      nativeCacheHitPercent,
      nativeCostUsd,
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
    if (this.completeObserved && this.wallAnchorAt !== null) {
      const dt = Math.max(0, now - this.wallAnchorAt);
      if (this.activePermissions.size > 0) currentPermissionMs += dt;
      else if (this.activeTools.size > 0) currentToolWallMs += dt;
      else currentModelMs += dt;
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
        status: "running",
        durationMs: dur,
        truncated: false,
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

/**
 * Deterministically recomputes session tokenizer calibration factor from all surviving turns in order.
 * Only complete, zero-tool turns from known-scope providers with >= 20 exact & estimated tokens participate.
 */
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
  // Tier 1a: Direct provider-reported speed -> derive consistent weight from speed * duration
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
  // Tier 1b: Whole-turn exact output / exact native model time (same whole-turn basis)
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
  // Tier 2 / 3: Stream-observed active decode rate (first-chunk & dead-gap excluded)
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
  sessionMetrics: readonly AgentMetric[];
  canonicalToolsByName: ReadonlyMap<string, { count: number; completed: number; failed: number; canceled: number }>;
  updatedAt: number;
}

export function buildAgentStatsSnapshot(input: SnapshotBuildInput): AgentStatsSnapshot {
  const orderedTurns = [...input.turns].sort((a, b) => a.turnIndex - b.turnIndex);
  const live = input.liveTurn;

  // Deduplicate an in-flight turn that already exists as a partial canonical row in orderedTurns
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
  let permissionMsTotal = 0;
  let anyTimeObserved = false;
  let anyToolCumulativeObserved = false;

  let ttftSum = 0;
  let ttftSamples = 0;
  let lastTurnTtftMs: number | null = null;

  let speedWeightTokens = 0;
  let speedWeightMs = 0;
  let exactSpeedTurns = 0;
  let streamSpeedTurns = 0;
  let lastTurnTps: number | null = null;
  let lastTurnSource: PrecisionSource | null = null;

  let latestTurnCachePercent: number | null = null;

  const toolAgg = new Map<
    string,
    {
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

  const addToolEntry = (entry: TurnToolEntry) => {
    const agg = toolAgg.get(entry.name) ?? {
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
    if (entry.status === "completed") agg.completed += 1;
    else if (entry.status === "failed") agg.failed += 1;
    else if (entry.status === "canceled") agg.canceled += 1;
    if (entry.truncated) agg.truncated += 1;
    if (entry.durationMs !== null) {
      agg.totalMs += entry.durationMs;
      agg.timedCount += 1;
      agg.maxMs = agg.maxMs === null ? entry.durationMs : Math.max(agg.maxMs, entry.durationMs);
    }
    toolAgg.set(entry.name, agg);
  };

  const turnSummaries: TurnSummary[] = [];

  for (const turn of completedTurns) {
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

    const resolvedTps = resolveTurnTps(turn, calibration);
    if (resolvedTps.tps !== null) {
      lastTurnTps = resolvedTps.tps;
      lastTurnSource = resolvedTps.source;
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
    }

    for (const tool of turn.tools) addToolEntry(tool);

    const wallMs =
      tModel !== null || tToolWall !== null || tPerm !== null
        ? Math.max(0, (tModel ?? 0) + (tToolWall ?? 0) + (tPerm ?? 0))
        : null;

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
      source: turn.source,
    });
  }

  // Merge active in-flight turn (deduplicated against any partial canonical row of the same turn!)
  if (live) {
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
    if (live.ttftCount > 0) {
      const liveTtft = live.ttftSumMs / live.ttftCount;
      ttftSum += live.ttftSumMs;
      ttftSamples += live.ttftCount;
      lastTurnTtftMs = liveTtft;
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
    }

    const mergedLiveTools = matchedLiveTurn ? mergeToolLists(live.tools, matchedLiveTurn.tools) : live.tools;
    for (const tool of mergedLiveTools) addToolEntry(tool);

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
      model: input.agentMeta.model ?? matchedLiveTurn?.model ?? null,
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
      source: "observed",
    });
  }

  // Ensure canonical historical tool counts appear when no turn tool lists existed
  if (toolAgg.size === 0 && input.canonicalToolsByName.size > 0) {
    for (const [name, stat] of input.canonicalToolsByName.entries()) {
      toolAgg.set(name, {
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

  // Context & usage health from agent.lastUsage + sessionMetrics
  const parsedSessionNative = parseNativeMetrics(input.sessionMetrics);
  const usage = input.latestUsage;
  const usedTokens =
    typeof usage?.contextWindowUsedTokens === "number" && Number.isFinite(usage.contextWindowUsedTokens) && usage.contextWindowUsedTokens >= 0
      ? usage.contextWindowUsedTokens
      : null;
  const maxTokens =
    typeof usage?.contextWindowMaxTokens === "number" && Number.isFinite(usage.contextWindowMaxTokens) && usage.contextWindowMaxTokens > 0
      ? usage.contextWindowMaxTokens
      : null;
  const contextPercent = usedTokens !== null && maxTokens !== null ? (usedTokens / maxTokens) * 100 : null;
  const ctxTone = contextHealthTone(contextPercent);

  const inputTokens =
    typeof usage?.inputTokens === "number" && Number.isFinite(usage.inputTokens)
      ? usage.inputTokens
      : parsedSessionNative.inputTokens;
  const cachedInputTokens =
    typeof usage?.cachedInputTokens === "number" && Number.isFinite(usage.cachedInputTokens)
      ? usage.cachedInputTokens
      : null;
  const outputTokens =
    typeof usage?.outputTokens === "number" && Number.isFinite(usage.outputTokens)
      ? usage.outputTokens
      : parsedSessionNative.outputTokens;
  const totalCostUsd =
    typeof usage?.totalCostUsd === "number" && Number.isFinite(usage.totalCostUsd)
      ? usage.totalCostUsd
      : parsedSessionNative.costUsd;

  const context: ContextHealth = {
    usedTokens,
    maxTokens,
    percent: contextPercent,
    tone: ctxTone,
    compactions: input.counts.compactions,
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
    const computed = computeCacheHitPercent(inputTokens, cachedInputTokens);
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

  const averageTps = speedWeightMs > 0 ? (speedWeightTokens * 1000) / speedWeightMs : null;
  let averageSource: PrecisionSource | null = null;
  if (averageTps !== null) {
    if (exactSpeedTurns > 0 && streamSpeedTurns === 0) averageSource = "exact";
    else if (calibration.samples > 0 || exactSpeedTurns > 0) averageSource = "calibrated";
    else averageSource = "estimated";
  }

  const averageTtftMs = ttftSamples > 0 ? ttftSum / ttftSamples : null;

  const observedWallMs = anyTimeObserved ? modelMsTotal + toolWallMsTotal + permissionMsTotal : null;
  const timeSplit = {
    observedWallMs,
    modelMs: anyTimeObserved ? modelMsTotal : null,
    toolWallMs: anyTimeObserved ? toolWallMsTotal : null,
    toolCumulativeMs: anyToolCumulativeObserved ? toolCumulativeMsTotal : null,
    permissionMs: anyTimeObserved ? permissionMsTotal : null,
    modelShare: observedWallMs && observedWallMs > 0 ? modelMsTotal / observedWallMs : null,
    toolShare: observedWallMs && observedWallMs > 0 ? toolWallMsTotal / observedWallMs : null,
    permissionShare: observedWallMs && observedWallMs > 0 ? permissionMsTotal / observedWallMs : null,
  };

  const alerts: HealthAlert[] = [];
  if (contextPercent !== null && contextPercent >= 90) {
    alerts.push({ id: "context-critical", tone: "danger", message: `上下文占用已达 ${Math.round(contextPercent)}%，建议尽快压缩或新开会话` });
  } else if (contextPercent !== null && contextPercent >= 75) {
    alerts.push({ id: "context-high", tone: "warning", message: `上下文占用 ${Math.round(contextPercent)}%，接近高水位` });
  }
  if (cacheHitPercent !== null && cacheHitPercent < 40) {
    alerts.push({ id: "cache-low", tone: "danger", message: `Prompt 缓存命中率仅 ${Math.round(cacheHitPercent)}%，延迟与费用偏高` });
  } else if (cacheHitPercent !== null && cacheHitPercent < 70) {
    alerts.push({ id: "cache-warn", tone: "warning", message: `Prompt 缓存命中率偏低（${Math.round(cacheHitPercent)}%）` });
  }
  const latestSummary = turnSummaries.at(-1);
  if (latestSummary && latestSummary.toolFailedCount >= 2) {
    alerts.push({
      id: "tool-failures-turn",
      tone: "danger",
      message: `最近一轮出现 ${latestSummary.toolFailedCount} 次工具失败，请留意是否陷入重试循环`,
    });
  } else if (input.counts.toolsFailed >= 3) {
    alerts.push({
      id: "tool-failures-session",
      tone: "warning",
      message: `本会话累计 ${input.counts.toolsFailed} 次工具调用失败`,
    });
  }
  if (ttftSamples >= 3 && lastTurnTtftMs !== null && averageTtftMs !== null && lastTurnTtftMs >= 3000 && lastTurnTtftMs >= averageTtftMs * 2) {
    alerts.push({
      id: "ttft-degraded",
      tone: "warning",
      message: "最近一轮首字延迟显著高于会话均值",
    });
  }

  let livePhase: LivePhase = { kind: "idle", label: "空闲", detail: null, startedAt: null, elapsedMs: 0 };
  if (input.status === "error") {
    livePhase = { kind: "error", label: "读取失败", detail: null, startedAt: null, elapsedMs: 0 };
  } else if (live) {
    livePhase = live.phase;
  }

  const liveTpsByWindow: LiveTpsByWindow = live ? live.liveTpsByWindow : { w1: null, w3: null, w5: null };

  const nativeMetrics: NativeMetric[] = input.sessionMetrics.map((m) => ({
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
    speed: {
      liveTps: liveTpsByWindow.w3,
      liveTpsByWindow,
      lastTurnTps,
      lastTurnSource,
      averageTps,
      averageSource,
    },
    latency: {
      lastTurnTtftMs,
      averageTtftMs,
      ttftSamples,
    },
    timeSplit,
    toolBreakdown,
    recentTurns,
    nativeMetrics,
    alerts,
    calibration,
    updatedAt: input.updatedAt,
  };
}
