import { createHash } from "node:crypto";
import type {
  CacheDropDiagnostic,
  CacheDropReason,
  CheckHistoryEntry,
  CheckKind,
  ErrorCluster,
  FileChurnEntry,
} from "../shared/contracts";

export interface FileActivitySample {
  kind: "read" | "edit" | "write" | "compaction";
  filePath?: string;
  offset?: number;
  limit?: number;
  estimatedTokens?: number;
  linesAdded?: number;
  linesRemoved?: number;
  status?: "running" | "completed" | "failed" | "canceled";
}

interface ActiveInterval {
  start: number;
  end: number;
  tokens: number;
}

interface ActiveReadState {
  /** Sorted, disjoint intervals already read into active context with per-interval estimated tokens. */
  intervals: ActiveInterval[];
}

function normalizeFilePath(raw: string): string {
  const trimmed = raw.trim().replace(/\\/g, "/");
  if (!trimmed) return "";
  return trimmed.replace(/\/+/g, "/");
}

function mergeDisjointIntervals(
  intervals: readonly ActiveInterval[],
  next: ActiveInterval,
): ActiveInterval[] {
  const all = [...intervals, next].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: ActiveInterval[] = [];
  for (const iv of all) {
    const prev = merged.at(-1);
    if (!prev || iv.start > prev.end) {
      merged.push({ start: iv.start, end: iv.end, tokens: iv.tokens });
    } else {
      // Combine overlapping intervals proportionally so merged tokens never double-count the overlap
      if (!Number.isFinite(iv.end) || !Number.isFinite(prev.end)) {
        prev.end = Number.POSITIVE_INFINITY;
        prev.tokens = Math.max(prev.tokens, iv.tokens);
      } else if (iv.end > prev.end) {
        const ivLen = Math.max(1, iv.end - iv.start);
        const nonOverlapFrac = (iv.end - prev.end) / ivLen;
        prev.end = iv.end;
        prev.tokens += Math.round(iv.tokens * nonOverlapFrac);
      }
    }
  }
  return merged;
}

function computeUnionOverlapRatio(
  state: ActiveReadState,
  next: { start: number; end: number; tokens: number },
): number {
  if (state.intervals.length === 0) return 0;

  if (!Number.isFinite(next.end)) {
    // Unbounded (whole-file / tail) read starting at `next.start`:
    // Exclude all prior intervals that end at or before `next.start` (zero intersection -> zero duplicate waste!).
    let overlappingTokens = 0;
    let overlappingCount = 0;
    for (const prev of state.intervals) {
      if (!Number.isFinite(prev.end) && prev.start <= next.start) return 1;
      if (prev.end <= next.start) continue;
      overlappingCount += 1;
      if (!Number.isFinite(prev.end)) {
        // Prior unbounded tail read starts strictly AFTER `next.start`
        overlappingTokens += prev.tokens;
      } else if (prev.start >= next.start) {
        overlappingTokens += prev.tokens;
      } else {
        const prevLen = Math.max(1, prev.end - prev.start);
        overlappingTokens += prev.tokens * ((prev.end - next.start) / prevLen);
      }
    }
    if (overlappingCount === 0) return 0;
    if (next.tokens > 0 && overlappingTokens > 0) {
      return Math.min(1, overlappingTokens / next.tokens);
    }
    return overlappingCount >= 2 ? 0.6 : 0.35;
  }

  // Bounded read: sum exact overlap length against the merged disjoint union of prior intervals
  let overlappedLen = 0;
  for (const prev of state.intervals) {
    if (prev.end <= next.start) continue;
    if (prev.start >= next.end) break;
    const lo = Math.max(prev.start, next.start);
    const hi = Math.min(prev.end, next.end);
    if (hi > lo) overlappedLen += hi - lo;
  }
  const nextLen = Math.max(1, next.end - next.start);
  return Math.min(1, overlappedLen / nextLen);
}

/**
 * Computes per-file churn, edit/write line totals, and interval-union duplicate-read waste.
 * Non-overlapping paginated reads (including bounded prefix followed by unbounded tail starting after it)
 * do NOT count as duplicate waste; overlapping whole-file re-reads DO compute cumulative overlap;
 * intervening edits/writes or compactions reset read-interval state.
 */
export function analyzeFileChurn(samples: readonly FileActivitySample[], maxEntries = 20): FileChurnEntry[] {
  const stats = new Map<
    string,
    {
      reads: number;
      writes: number;
      edits: number;
      linesAdded: number;
      linesRemoved: number;
      repeatReadCount: number;
      estimatedWastedReadTokens: number;
    }
  >();
  const activeReads = new Map<string, ActiveReadState>();

  for (const sample of samples) {
    if (sample.kind === "compaction") {
      // Compaction discards prior file contents from model context, so re-reading afterwards is legitimate
      activeReads.clear();
      continue;
    }
    if (sample.status === "failed" || sample.status === "canceled" || sample.status === "running") {
      continue;
    }
    const filePath = sample.filePath ? normalizeFilePath(sample.filePath) : "";
    if (!filePath) continue;

    const entry = stats.get(filePath) ?? {
      reads: 0,
      writes: 0,
      edits: 0,
      linesAdded: 0,
      linesRemoved: 0,
      repeatReadCount: 0,
      estimatedWastedReadTokens: 0,
    };

    if (sample.kind === "read") {
      entry.reads += 1;
      const start =
        typeof sample.offset === "number" && Number.isFinite(sample.offset) && sample.offset >= 0
          ? Math.floor(sample.offset)
          : 0;
      const end =
        typeof sample.limit === "number" && Number.isFinite(sample.limit) && sample.limit > 0
          ? start + Math.floor(sample.limit)
          : Number.POSITIVE_INFINITY;
      const tokens = Math.max(0, sample.estimatedTokens ?? 0);

      const prevState = activeReads.get(filePath) ?? { intervals: [] };
      const overlap = computeUnionOverlapRatio(prevState, { start, end, tokens });
      if (overlap >= 0.5) {
        entry.repeatReadCount += 1;
        entry.estimatedWastedReadTokens += Math.round(tokens * overlap);
      }
      const nextIntervals = mergeDisjointIntervals(prevState.intervals, { start, end, tokens });
      activeReads.set(filePath, {
        intervals: nextIntervals.slice(-64),
      });
    } else if (sample.kind === "edit") {
      entry.edits += 1;
      entry.linesAdded += Math.max(0, sample.linesAdded ?? 0);
      entry.linesRemoved += Math.max(0, sample.linesRemoved ?? 0);
      // File modified -> subsequent read sees new content and is not duplicate waste
      activeReads.delete(filePath);
    } else if (sample.kind === "write") {
      entry.writes += 1;
      entry.linesAdded += Math.max(0, sample.linesAdded ?? 0);
      entry.linesRemoved += Math.max(0, sample.linesRemoved ?? 0);
      activeReads.delete(filePath);
    }

    stats.set(filePath, entry);
  }

  return [...stats.entries()]
    .map(([path, agg]) => ({
      path,
      reads: agg.reads,
      writes: agg.writes,
      edits: agg.edits,
      totalTouches: agg.reads + agg.writes + agg.edits,
      linesAdded: agg.linesAdded,
      linesRemoved: agg.linesRemoved,
      repeatReadCount: agg.repeatReadCount,
      estimatedWastedReadTokens: Math.round(agg.estimatedWastedReadTokens),
    }))
    .sort(
      (a, b) =>
        b.edits + b.writes - (a.edits + a.writes) ||
        b.estimatedWastedReadTokens - a.estimatedWastedReadTokens ||
        b.totalTouches - a.totalTouches ||
        a.path.localeCompare(b.path),
    )
    .slice(0, maxEntries);
}

export interface ToolExecutionSample {
  toolName: string;
  status: "running" | "completed" | "failed" | "canceled";
  turnIndex: number;
  actionId?: string | null;
  seqStart?: number | null;
  /** Semantic target used to verify resolution (e.g. filePath, checkKind, normalized shell command prefix). */
  targetKey?: string | null;
  checkKind?: CheckKind | null;
  commandSummary?: string | null;
  errorText?: string | null;
}

export function normalizeCommandResolutionKey(command: string): string {
  const firstLine = command.trim().split(/\r?\n/, 1)[0] ?? "";
  const cleaned = firstLine
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/, "")
    .replace(/^cd\s+[^;&|]+\s*(?:&&|;)\s*/, "")
    .trim();
  if (!cleaned) return "";
  const tokens = cleaned.split(/\s+/).slice(0, 3);
  return tokens.join(" ").toLowerCase();
}

export function normalizeErrorFingerprint(toolName: string, rawError: string): { fingerprint: string; sampleMessage: string } {
  const collapsed = rawError.replace(/\s+/g, " ").trim();
  const sampleMessage = collapsed.length > 240 ? `${collapsed.slice(0, 239)}…` : collapsed;
  const normalized = collapsed
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
    .replace(/\b0x[0-9a-f]+\b/g, "<hex>")
    .replace(/\b\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(?:\.\d+)?z?\b/g, "<ts>")
    .replace(/(?:\/[a-z0-9._-]+){3,}/g, "<path>")
    .replace(/:\d+(?::\d+)?/g, ":<loc>")
    .replace(/\b\d+\b/g, "<n>")
    .slice(0, 200);
  const hash = createHash("sha256").update(`${toolName.toLowerCase()}|${normalized}`).digest("hex").slice(0, 12);
  return {
    fingerprint: `${toolName.toLowerCase()}:${hash}`,
    sampleMessage: sampleMessage || `${toolName} 执行失败`,
  };
}

/**
 * Groups failed tool executions by normalized error fingerprint.
 * - Marks `isThrashing = true` when the same error repeats >= 2 times consecutively or >= 3 times unresolved.
 * - Marks `resolved = true` ONLY when a subsequent completed tool call matches the same targetKey/checkKind
 *   (never when an unrelated command like `pwd` succeeds after a failed `npm test`).
 */
export function analyzeErrorClusters(samples: readonly ToolExecutionSample[], maxClusters = 12): ErrorCluster[] {
  const clusters = new Map<
    string,
    {
      fingerprint: string;
      toolName: string;
      sampleMessage: string;
      count: number;
      firstTurnIndex: number;
      lastTurnIndex: number;
      resolved: boolean;
      consecutiveHits: number;
      maxConsecutiveHits: number;
      unresolvedTargets: Set<string>;
      unresolvedChecks: Set<CheckKind>;
      hasUntargetedFailure: boolean;
      lastActionId: string | null;
      lastSeqStart: number | null;
    }
  >();

  let lastFailureFingerprint: string | null = null;

  for (const sample of samples) {
    if (sample.status === "running" || sample.status === "canceled") continue;

    if (sample.status === "failed") {
      const { fingerprint, sampleMessage } = normalizeErrorFingerprint(
        sample.toolName,
        sample.errorText || `${sample.toolName} failed`,
      );
      const existing = clusters.get(fingerprint);
      const sameAsPrev = lastFailureFingerprint === fingerprint;
      if (existing) {
        existing.count += 1;
        existing.lastTurnIndex = Math.max(existing.lastTurnIndex, sample.turnIndex);
        existing.resolved = false;
        existing.consecutiveHits = sameAsPrev ? existing.consecutiveHits + 1 : 1;
        existing.maxConsecutiveHits = Math.max(existing.maxConsecutiveHits, existing.consecutiveHits);
        if (sample.targetKey) existing.unresolvedTargets.add(sample.targetKey);
        if (sample.checkKind) existing.unresolvedChecks.add(sample.checkKind);
        if (!sample.targetKey && !sample.checkKind) existing.hasUntargetedFailure = true;
        if (sample.actionId !== undefined) existing.lastActionId = sample.actionId ?? existing.lastActionId;
        if (sample.seqStart !== undefined) existing.lastSeqStart = sample.seqStart ?? existing.lastSeqStart;
      } else {
        const unresolvedTargets = new Set<string>();
        if (sample.targetKey) unresolvedTargets.add(sample.targetKey);
        const unresolvedChecks = new Set<CheckKind>();
        if (sample.checkKind) unresolvedChecks.add(sample.checkKind);
        clusters.set(fingerprint, {
          fingerprint,
          toolName: sample.toolName,
          sampleMessage,
          count: 1,
          firstTurnIndex: sample.turnIndex,
          lastTurnIndex: sample.turnIndex,
          resolved: false,
          consecutiveHits: 1,
          maxConsecutiveHits: 1,
          unresolvedTargets,
          unresolvedChecks,
          hasUntargetedFailure: !sample.targetKey && !sample.checkKind,
          lastActionId: sample.actionId ?? null,
          lastSeqStart: sample.seqStart ?? null,
        });
      }
      lastFailureFingerprint = fingerprint;
      continue;
    }

    // status === "completed": resolve ONLY matching unresolved target/check identities!
    // If both A and B failed with the same fingerprint, succeeding on A clears A while keeping cluster unresolved until B succeeds!
    lastFailureFingerprint = null;
    for (const cluster of clusters.values()) {
      if (cluster.resolved) continue;
      if (cluster.toolName.toLowerCase() !== sample.toolName.toLowerCase()) continue;
      let matched = false;
      if (sample.checkKind && cluster.unresolvedChecks.has(sample.checkKind)) {
        cluster.unresolvedChecks.delete(sample.checkKind);
        matched = true;
      }
      if (sample.targetKey && cluster.unresolvedTargets.has(sample.targetKey)) {
        cluster.unresolvedTargets.delete(sample.targetKey);
        matched = true;
      }
      if (
        matched &&
        !cluster.hasUntargetedFailure &&
        cluster.unresolvedTargets.size === 0 &&
        cluster.unresolvedChecks.size === 0
      ) {
        cluster.resolved = true;
      }
    }
  }

  return [...clusters.values()]
    .map((c) => ({
      fingerprint: c.fingerprint,
      toolName: c.toolName,
      sampleMessage: c.sampleMessage,
      count: c.count,
      firstTurnIndex: c.firstTurnIndex,
      lastTurnIndex: c.lastTurnIndex,
      resolved: c.resolved,
      isThrashing: c.maxConsecutiveHits >= 2 || (c.count >= 3 && !c.resolved),
      lastActionId: c.lastActionId,
      lastSeqStart: c.lastSeqStart,
    }))
    .sort(
      (a, b) =>
        Number(b.isThrashing) - Number(a.isThrashing) ||
        Number(!b.resolved) - Number(!a.resolved) ||
        b.count - a.count ||
        b.lastTurnIndex - a.lastTurnIndex,
    )
    .slice(0, maxClusters);
}

export function analyzeCheckHistory(samples: readonly ToolExecutionSample[], maxEntries = 20): CheckHistoryEntry[] {
  const out: CheckHistoryEntry[] = [];
  for (const sample of samples) {
    if (!sample.checkKind || sample.status === "running") continue;
    const status = sample.status === "completed" ? "passed" : sample.status === "failed" ? "failed" : "canceled";
    const summary = (sample.commandSummary ?? sample.toolName).replace(/\s+/g, " ").trim();
    out.push({
      kind: sample.checkKind,
      commandSummary: summary.length > 140 ? `${summary.slice(0, 139)}…` : summary,
      status,
      turnIndex: Math.max(1, sample.turnIndex),
      actionId: sample.actionId ?? null,
      seqStart: sample.seqStart ?? null,
    });
  }
  return out.slice(-maxEntries);
}

export interface CacheStepObservation {
  apiStepId: string;
  stepOrder: number;
  turnIndex: number;
  timestamp: number;
  model: string | null;
  provider: string | null;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalPromptTokens: number;
  inputCostUsd?: number | null;
  cacheReadCostUsd?: number | null;
  /** Structural evidence between the previous API step and this API step. */
  compactionBetween?: boolean;
  contextEditBetween?: boolean;
  systemHash?: string | null;
  changedSystemSections?: readonly string[];
  toolsHash?: string | null;
  addedTools?: readonly string[];
  removedTools?: readonly string[];
  /** Explicit verified evidence that earlier prefix messages mutated (e.g. rewritten/injected before prior tail). */
  verifiedPrefixMutated?: boolean;
  prefixMutationDetail?: string | null;
  actionId?: string | null;
  seqStart?: number | null;
}

const CACHE_MIN_PREV_PROMPT = 2_000;
const CACHE_MIN_PREV_READ = 500;
const CACHE_MIN_PREV_HIT_PCT = 25;
const CACHE_DROP_PCT_THRESHOLD = 20;
const CACHE_READ_SHRINK_RATIO = 0.75;
const CACHE_TTL_GAP_MS = 5 * 60 * 1000;

/**
 * Deterministic KV Cache drop root-cause analyzer:
 * - Requires meaningful prior cache warmth (`prevCacheRead >= 500`, `prevHitPercent >= 25`, `prevPrompt >= 2000`)
 *   so persistent cold caches or stable low-hit streams NEVER produce false positives.
 * - Compares `currCacheRead` against `prevCacheRead` (NOT `prevTotalPrompt`).
 * - Never asserts `prefix_mutated` without verified prefix mutation evidence.
 */
export function analyzeCacheDiagnostics(steps: readonly CacheStepObservation[]): CacheDropDiagnostic[] {
  const diagnostics: CacheDropDiagnostic[] = [];
  let prev: CacheStepObservation | null = null;

  for (const curr of steps) {
    if (curr.totalPromptTokens <= 0) continue;
    const currHitPercent = Math.max(0, Math.min(100, (curr.cacheReadTokens / curr.totalPromptTokens) * 100));

    if (prev && prev.totalPromptTokens >= CACHE_MIN_PREV_PROMPT) {
      const prevHitPercent = Math.max(0, Math.min(100, (prev.cacheReadTokens / prev.totalPromptTokens) * 100));
      const hadWarmCache = prev.cacheReadTokens >= CACHE_MIN_PREV_READ && prevHitPercent >= CACHE_MIN_PREV_HIT_PCT;

      if (hadWarmCache) {
        const dropPercent = Math.max(0, prevHitPercent - currHitPercent);
        const cacheReadShrank = curr.cacheReadTokens <= prev.cacheReadTokens * CACHE_READ_SHRINK_RATIO;
        if (dropPercent >= CACHE_DROP_PCT_THRESHOLD || cacheReadShrank) {
          let reason: CacheDropReason = "unknown";
          let detail = "服务端缓存可能已淘汰或发生未记录前缀变化";

          const elapsedMs = prev.timestamp > 0 && curr.timestamp > prev.timestamp ? curr.timestamp - prev.timestamp : 0;

          if (curr.compactionBetween) {
            reason = "compaction";
            detail = "相邻两步间触发上下文压缩，历史前缀被摘要替换";
          } else if (curr.contextEditBetween) {
            reason = "context_edit";
            detail = "相邻两步间执行了局部上下文编辑/裁剪，打断既有前缀";
          } else if (
            (prev.model && curr.model && prev.model !== curr.model) ||
            (prev.provider && curr.provider && prev.provider !== curr.provider)
          ) {
            reason = "model_switch";
            detail = `模型/供应方由 ${prev.model ?? prev.provider} 切换为 ${curr.model ?? curr.provider}`;
          } else if (prev.systemHash && curr.systemHash && prev.systemHash !== curr.systemHash) {
            reason = "system_changed";
            const secs = curr.changedSystemSections?.filter(Boolean) ?? [];
            detail =
              secs.length > 0
                ? `系统提示词分段变更（${secs.slice(0, 4).join("、")}${secs.length > 4 ? " 等" : ""}）`
                : "系统提示词内容发生变化，导致前缀自头部失效";
          } else if (prev.toolsHash && curr.toolsHash && prev.toolsHash !== curr.toolsHash) {
            reason = "tools_changed";
            const parts: string[] = [];
            if (curr.addedTools && curr.addedTools.length > 0) {
              parts.push(`新增 ${curr.addedTools.slice(0, 3).join("、")}`);
            }
            if (curr.removedTools && curr.removedTools.length > 0) {
              parts.push(`移除 ${curr.removedTools.slice(0, 3).join("、")}`);
            }
            detail = parts.length > 0 ? `工具声明变更（${parts.join("；")}）` : "已注册工具 Schema 变更导致缓存失效";
          } else if (elapsedMs >= CACHE_TTL_GAP_MS) {
            reason = "ttl_or_eviction";
            const mins = Math.round(elapsedMs / 60_000);
            detail = `距上一次模型请求间隔约 ${mins} 分钟，超出常见 5 分钟缓存 TTL`;
          } else if (curr.verifiedPrefixMutated) {
            reason = "prefix_mutated";
            detail = curr.prefixMutationDetail || "历史消息前缀被修改或插入系统消息，导致缓存断裂";
          }

          const estimatedExtraInputTokens = Math.max(0, Math.round(prev.cacheReadTokens - curr.cacheReadTokens));
          let estimatedExtraCostUsd: number | null = null;
          if (
            typeof curr.inputCostUsd === "number" &&
            curr.inputCostUsd > 0 &&
            curr.inputTokens > 0 &&
            estimatedExtraInputTokens > 0
          ) {
            const perUncachedTok = curr.inputCostUsd / curr.inputTokens;
            const perCachedTok =
              typeof curr.cacheReadCostUsd === "number" && curr.cacheReadCostUsd >= 0 && curr.cacheReadTokens > 0
                ? curr.cacheReadCostUsd / curr.cacheReadTokens
                : perUncachedTok * 0.1;
            const deltaRate = Math.max(0, perUncachedTok - perCachedTok);
            estimatedExtraCostUsd = Math.round(estimatedExtraInputTokens * deltaRate * 1_000_000) / 1_000_000;
          }

          diagnostics.push({
            id: `cache-drop:${curr.apiStepId}`,
            apiStepId: curr.apiStepId,
            stepOrder: curr.stepOrder,
            turnIndex: Math.max(1, curr.turnIndex),
            timestamp: curr.timestamp,
            prevHitPercent: Math.round(prevHitPercent * 10) / 10,
            currHitPercent: Math.round(currHitPercent * 10) / 10,
            dropPercent: Math.round(dropPercent * 10) / 10,
            prevCacheReadTokens: Math.round(prev.cacheReadTokens),
            currCacheReadTokens: Math.round(curr.cacheReadTokens),
            reason,
            detail,
            estimatedExtraInputTokens,
            estimatedExtraCostUsd,
            actionId: curr.actionId ?? null,
            seqStart: curr.seqStart ?? null,
          });
        }
      }
    }

    prev = curr;
  }

  return diagnostics;
}
