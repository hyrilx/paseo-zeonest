import type { PaseoApi, PaseoAgent, PaseoAgentHandle, PaseoAgentTimelineEvent } from "@getpaseo/client";
import type { AgentMetric, AgentPersistenceHandle, AgentUsage } from "@getpaseo/protocol/agent-types";
import {
  createEmptySnapshot,
  type ActionDetailPayload,
  type AgentMeta,
  type AgentStatsSnapshot,
  type SessionCounts,
  type SessionInspectionFull,
  type SessionInspectionResponse,
} from "../shared/contracts";
import { extractAntigravityConversationId } from "./antigravity-enricher";
import {
  LocalSessionEnricher,
  type CanonicalAlignmentAnchors,
  type LocalEnrichmentConfig,
  type LocalEnrichmentResult,
} from "./local-enricher";
import {
  buildAgentStatsSnapshot,
  classifyProviderUsageScope,
  computeCacheHitPercent,
  createStructuralCounter,
  emptyUsageBaseline,
  extractCountSignal,
  isSeqRetired,
  isSpanRetired,
  LiveTurnTracker,
  parseNativeMetrics,
  projectCanonicalHistory,
  recomputeCalibration,
  resolveTurnUsageDelta,
  sanitizeCanonicalEntry,
  sanitizeModelIdentifier,
  sanitizePersistedSessionMetrics,
  type CanonicalTimelineEntry,
  type CountSignal,
  type PersistedTurnRecord,
  type SanitizedCanonicalEntry,
  type StructuralCounter,
  type TimelineRetirement,
  type UsageBaseline,
  type ZeroProseContextSummary,
  type ZeroProseExecutionSummary,
} from "./metrics-engine";
import { buildActionDetailFromEntries, buildSessionInspection } from "./projection-engine";
import {
  StatsStore,
  type PersistedAgentRecord,
  type PersistedInsightsMeta,
  type PersistedOffsetCacheRecord,
  type PersistedOffsetEntry,
} from "./stats-store";

const PAGE_SIZE = 100;
const INSPECT_PAGE_SIZE = 200;
const MAX_INSPECT_PAGES = 32;
const MAX_INSPECT_BYTES = 12 * 1024 * 1024;
const MAX_INSPECT_CACHE_AGENTS = 2;
const MAX_BUFFER = 4096;
const MAX_CONCURRENT_READS = 4;
const MAX_CLOSED_TURN_IDS = 128;
const DEFAULT_RETRY_MS = 2000;
const DEFAULT_GRACE_MS = 60_000;
const DEFAULT_PUSH_THROTTLE_MS = 200;
const DEFAULT_LIVE_TICK_MS = 500;

type SnapshotListener = (snapshot: AgentStatsSnapshot) => void;
type TimelineSub = ReturnType<PaseoAgentHandle["timeline"]["subscribe"]>;
type TimelinePage = Awaited<ReturnType<PaseoAgentHandle["timeline"]["refetch"]>>;

interface BufferedSignal {
  signal: CountSignal;
  seq?: number;
  epoch?: string;
}

interface BackfillCapture {
  signals: BufferedSignal[];
  overflow: boolean;
}

/**
 * Privacy-safe agent metadata whitelist extracted immediately on page arrival.
 * Explicitly drops `pendingPermissions[].input/detail`, `title`, `metadata`, and `labels`.
 */
export interface SanitizedAgentSnapshot {
  provider: string | null;
  model: string | null;
  thinkingOptionId: string | null;
  status: string | null;
  usageScopeKey: string | null;
  lastUsage: AgentUsage | null;
  sessionMetrics: AgentMetric[];
  activeTurnId: string | null;
  hasActiveTurnField: boolean;
  pendingPermissionIds: string[];
  persistence: AgentPersistenceHandle | null;
}

export function sanitizeAgentSnapshot(agent: PaseoAgent): SanitizedAgentSnapshot {
  const lastUsage: AgentUsage | null = agent.lastUsage
    ? {
        ...(agent.lastUsage.inputTokens === undefined ? {} : { inputTokens: agent.lastUsage.inputTokens }),
        ...(agent.lastUsage.cachedInputTokens === undefined ? {} : { cachedInputTokens: agent.lastUsage.cachedInputTokens }),
        ...(agent.lastUsage.outputTokens === undefined ? {} : { outputTokens: agent.lastUsage.outputTokens }),
        ...(agent.lastUsage.totalCostUsd === undefined ? {} : { totalCostUsd: agent.lastUsage.totalCostUsd }),
        ...(agent.lastUsage.contextWindowMaxTokens === undefined
          ? {}
          : { contextWindowMaxTokens: agent.lastUsage.contextWindowMaxTokens }),
        ...(agent.lastUsage.contextWindowUsedTokens === undefined
          ? {}
          : { contextWindowUsedTokens: agent.lastUsage.contextWindowUsedTokens }),
      }
    : null;

  return {
    provider: sanitizeModelIdentifier(agent.provider),
    model: sanitizeModelIdentifier(agent.model ?? agent.runtimeInfo?.model),
    thinkingOptionId: sanitizeModelIdentifier(agent.effectiveThinkingOptionId ?? agent.thinkingOptionId),
    status: sanitizeModelIdentifier(agent.status),
    usageScopeKey: agent.usageScopeKey ?? null,
    lastUsage,
    sessionMetrics: sanitizePersistedSessionMetrics(agent.sessionMetrics),
    activeTurnId: agent.activeTurn?.turnId ?? null,
    hasActiveTurnField: agent.activeTurn !== undefined,
    pendingPermissionIds: Array.isArray(agent.pendingPermissions)
      ? agent.pendingPermissions.map((p) => p.id).filter((id): id is string => typeof id === "string" && id.length > 0)
      : [],
    persistence: agent.persistence ?? null,
  };
}

interface AgentWatcher {
  agentId: string;
  incarnation: number;
  subscribers: Set<SnapshotListener>;
  subscription?: TimelineSub;
  readyPromise?: Promise<boolean>;
  retryTimer?: ReturnType<typeof setTimeout>;
  idleTimer?: ReturnType<typeof setTimeout>;
  throttleTimer?: ReturnType<typeof setTimeout>;
  lastPushedAt: number;
  lastSnapshotJson: string;

  // Concurrency & generation guards
  observationGen: number;
  backfillGen: number;
  activeBackfillGen: number | null;
  resetGeneration: number;
  projectionVersion: number;
  turnEventVersion: number;
  permissionEventVersion: number;
  usageEventVersion: number;
  commitChain: Promise<void>;

  // Live & timeline sync state
  ready: boolean;
  again: boolean;
  historyLoaded: boolean;
  epoch: string | null;
  /** Live timeline stream dedup cursor ONLY (never advanced by historical backfill or read-only inspection!). */
  lastSeq: number;
  /** Highest canonical seq observed by historical backfill (separate from live stream `lastSeq`). */
  historyHighSeq: number;
  countSeq: number;
  /** Monotonic version incremented ONLY when local enrichment fingerprint materially changes. */
  enrichmentVersion: number;
  /** Monotonic sequence per `refreshWatcherLocalEnrichment` launch to prevent stale concurrent overwrite. */
  enrichmentReqSeq: number;
  lastEnrichmentFingerprint: string;
  enrichmentPromise: Promise<unknown> | null;
  /** Captures live signals arriving from subscription start until a backfill slot is acquired. */
  preBackfillBuffer: BackfillCapture | null;
  backfillBuffers: Map<number, BackfillCapture>;
  completedTurnIds: Set<string>;
  counter: StructuralCounter;
  liveTracker: LiveTurnTracker;

  // Persisted/cached agent state
  agentMeta: AgentMeta;
  usageScopeKey: string | null;
  latestUsage: AgentUsage | null;
  latestUsageSeq: number | null;
  latestUsageTurnKey: string | null;
  latestUsageAligned: boolean;
  usageBaseline: UsageBaseline;
  sessionMetrics: AgentMetric[];
  canonicalToolsByName: Map<string, { count: number; completed: number; failed: number; canceled: number }>;
  executionSummary: ZeroProseExecutionSummary | null;
  contextSummary: ZeroProseContextSummary | null;
  persistence: AgentPersistenceHandle | null;
  persistenceRefreshedOnce: boolean;
  enrichment: LocalEnrichmentResult | null;
  persistedInsightsMeta: PersistedInsightsMeta | null;
  persistedOffsetCache: PersistedOffsetCacheRecord | null;
  lastCanonicalAnchors: CanonicalAlignmentAnchors | null;
  turns: PersistedTurnRecord[];
  counts: SessionCounts;
  partial: boolean;
  warning: string;
  /** Stream/transport failure (blocks broken stream until reconnect). */
  streamError: boolean;
  /** The PaseoApi instance that created the current `subscription` (used to migrate on failover). */
  boundPaseo: PaseoApi | null;
  /** Storage persistence error (surfaces warning/error without dropping healthy live stream). */
  storageError: string;
  loading: boolean;
  pendingBackfillResolvers: Array<() => void>;
}

export interface SessionStatsServiceOptions {
  dbPath?: string;
  paseo?: PaseoApi | null;
  now?: () => number;
  retryMs?: number;
  graceMs?: number;
  pushThrottleMs?: number;
  liveTickMs?: number;
  localEnricher?: LocalSessionEnricher;
  initialEnrichmentConfig?: Partial<LocalEnrichmentConfig>;
  enrichmentConfigConfirmed?: boolean;
}

const ZERO_COUNTS: SessionCounts = {
  rounds: 0,
  steps: 0,
  tools: 0,
  toolsCompleted: 0,
  toolsFailed: 0,
  toolsCanceled: 0,
  compactions: 0,
};

function recordMapToPlain(
  map: ReadonlyMap<string, { count: number; completed: number; failed: number; canceled: number }>,
): Record<string, { count: number; completed: number; failed: number; canceled: number }> {
  const out: Record<string, { count: number; completed: number; failed: number; canceled: number }> = {};
  for (const [k, v] of map.entries()) out[k] = { ...v };
  return out;
}

function plainToRecordMap(
  record: Record<string, { count: number; completed: number; failed: number; canceled: number }>,
): Map<string, { count: number; completed: number; failed: number; canceled: number }> {
  const map = new Map<string, { count: number; completed: number; failed: number; canceled: number }>();
  for (const [k, v] of Object.entries(record)) map.set(k, { ...v });
  return map;
}

function rememberCompletedTurnId(set: Set<string>, turnId: string | null | undefined): void {
  const normalized = turnId?.trim();
  if (!normalized) return;
  set.add(normalized);
  if (set.size > MAX_CLOSED_TURN_IDS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
}

function pushCaptureSignal(capture: BackfillCapture, rec: BufferedSignal): void {
  capture.signals.push(rec);
  if (capture.signals.length > MAX_BUFFER) {
    capture.signals.shift();
    capture.overflow = true;
  }
}

function computeEnrichmentFingerprint(result: LocalEnrichmentResult | null): string {
  if (!result) return "";
  const fi = result.fileIdentity;
  const ffi = result.fullFileIdentity;
  const su = result.sessionUsage;
  const bs = result.branchSummary;
  const st = result.subagentTree;
  const bl = result.baseline;
  return JSON.stringify([
    result.status.mode,
    result.status.provider,
    result.status.label,
    result.status.detail,
    result.status.fileLabel,
    result.usageComplete,
    fi ? [fi.filePath, fi.dev, fi.ino, fi.sizeBytes, fi.mtimeMs, fi.committedByteEnd, fi.prefixSha256, fi.tailSha256] : null,
    ffi ? [ffi.filePath, ffi.dev, ffi.ino, ffi.sizeBytes, ffi.mtimeMs, ffi.committedByteEnd, ffi.prefixSha256, ffi.tailSha256] : null,
    result.apiSteps.length,
    result.localEntries.length,
    result.compactions.length,
    result.compactionExact,
    result.contextEditTransitions?.length ?? 0,
    result.cacheDiagnostics.length,
    result.fileChurn.length,
    result.errorClusters.length,
    result.checkHistory.length,
    result.offsetByLocalSeq.size,
    result.offsetByCallId.size,
    result.offsetByApiStepId?.size ?? 0,
    bl ? [bl.reason, bl.totalTokens, bl.sections.length, bl.toolSchemas.length, bl.unusedToolSchemaTokens] : null,
    su ? [su.inputTokens, su.cachedInputTokens, su.cacheWriteTokens, su.outputTokens, su.reasoningTokens, su.totalCostUsd, su.latestContextWindowUsedTokens] : null,
    bs ? [bs.abandonedBranchCount, bs.abandonedEntries, bs.sunkInputTokens, bs.sunkOutputTokens, bs.sunkCostUsd] : null,
    st ? [st.totalDescendants, st.aggregateSteps, st.aggregateInputTokens, st.aggregateOutputTokens, st.degradedReason] : null,
  ]);
}

export class SessionStatsService {
  readonly store: StatsStore;
  private paseo: PaseoApi | null;
  private readonly constructorPaseo: PaseoApi | null;
  private persistentPaseo: PaseoApi | null = null;
  private paseoIsEphemeral = false;
  private readonly persistentPaseoEntries: Array<{
    paseo: PaseoApi;
    signal?: AbortSignal;
    cleanup: () => void;
  }> = [];
  private readonly rawNow: () => number;
  private lastMonotonicNow = 0;
  private readonly retryMs: number;
  private readonly graceMs: number;
  private readonly pushThrottleMs: number;
  private readonly liveTickTimer: ReturnType<typeof setInterval>;

  private readonly watchers = new Map<string, AgentWatcher>();
  private readonly localEnricher: LocalSessionEnricher;
  private enrichmentConfig: LocalEnrichmentConfig;
  private enrichmentConfigConfirmed: boolean;
  private enrichmentConfigGen = 1;
  private readonly archiveGenByAgent = new Map<string, number>();
  private readonly inspectionCache = new Map<
    string,
    {
      resetGeneration: number;
      enrichmentConfigGen: number;
      projectionVersion: number;
      enrichmentVersion: number;
      epoch: string | null;
      highSeq: number;
      truncated: boolean;
      localBacked: boolean;
      entries: CanonicalTimelineEntry[];
      retirements: TimelineRetirement[];
      enrichment: LocalEnrichmentResult | null;
      full: SessionInspectionFull;
    }
  >();
  private readonly pendingReads = new Set<AgentWatcher>();
  private readonly releases = new Set<Promise<void>>();
  private nextWatcherIncarnation = 1;
  private activeReads = 0;
  private disposed = false;

  constructor(options: SessionStatsServiceOptions = {}) {
    this.store = new StatsStore(options.dbPath);
    this.constructorPaseo = options.paseo ?? null;
    this.paseo = options.paseo ?? null;
    this.rawNow = options.now ?? (() => Date.now());
    this.retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
    this.graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
    this.pushThrottleMs = options.pushThrottleMs ?? DEFAULT_PUSH_THROTTLE_MS;
    this.localEnricher = options.localEnricher ?? new LocalSessionEnricher({ now: () => this.now() });
    this.enrichmentConfig = {
      enableLocalEnrichment: options.initialEnrichmentConfig?.enableLocalEnrichment ?? true,
      antigravityDataDir: options.initialEnrichmentConfig?.antigravityDataDir ?? "",
    };
    this.enrichmentConfigConfirmed = options.enrichmentConfigConfirmed ?? true;
    const tickMs = options.liveTickMs ?? DEFAULT_LIVE_TICK_MS;
    this.liveTickTimer = setInterval(() => {
      this.tickActiveWatchers();
    }, tickMs);
    this.liveTickTimer.unref?.();
  }

  getEnrichmentConfigGeneration(): number {
    return this.enrichmentConfigGen;
  }

  /**
   * Live-updates local log enrichment config with a synchronous generation barrier:
   * increments `enrichmentConfigGen` & every watcher's `projectionVersion`, invalidates cached inspections,
   * drops stale local enrichment if disabled/unconfirmed, and triggers immediate refresh + snapshot push.
   */
  updateEnrichmentConfig(config: LocalEnrichmentConfig, confirmed = true): void {
    if (this.disposed) return;
    const normalized: LocalEnrichmentConfig = {
      enableLocalEnrichment: Boolean(config.enableLocalEnrichment),
      antigravityDataDir: (config.antigravityDataDir ?? "").trim(),
    };
    const changed =
      this.enrichmentConfigConfirmed !== confirmed ||
      this.enrichmentConfig.enableLocalEnrichment !== normalized.enableLocalEnrichment ||
      this.enrichmentConfig.antigravityDataDir !== normalized.antigravityDataDir;
    if (!changed) return;

    const dirChanged = this.enrichmentConfig.antigravityDataDir !== normalized.antigravityDataDir;
    this.enrichmentConfig = normalized;
    this.enrichmentConfigConfirmed = confirmed;
    this.enrichmentConfigGen += 1;
    if (dirChanged || !normalized.enableLocalEnrichment || !confirmed) {
      this.localEnricher.clearCache();
    }
    this.inspectionCache.clear();

    for (const watcher of this.watchers.values()) {
      watcher.projectionVersion += 1;
      if (!normalized.enableLocalEnrichment || !confirmed) {
        watcher.enrichment = null;
        watcher.enrichmentReqSeq += 1;
        watcher.lastEnrichmentFingerprint = "";
        watcher.enrichmentVersion += 1;
        if (watcher.persistedInsightsMeta) {
          const keepSdkDiag = watcher.persistedInsightsMeta.diagnosticsOrigin === "sdk";
          watcher.persistedInsightsMeta = {
            ...watcher.persistedInsightsMeta,
            diagnosticsOrigin: "sdk",
            enrichmentStatus: {
              mode: !confirmed ? "sdk_only" : "disabled",
              provider: null,
              label: !confirmed ? "SDK 模式" : "SDK 模式（已关闭本地增强）",
              detail: !confirmed ? "配置尚未就绪或无效，已退回 SDK 模式" : "已在会话洞察配置页关闭本地日志增强",
              fileLabel: null,
              lastSyncedAt: null,
            },
            fileChurn: keepSdkDiag ? watcher.persistedInsightsMeta.fileChurn : (watcher.executionSummary?.fileChurn ?? []),
            errorClusters: keepSdkDiag
              ? watcher.persistedInsightsMeta.errorClusters
              : (watcher.executionSummary?.errorClusters ?? []),
            checkHistory: keepSdkDiag
              ? watcher.persistedInsightsMeta.checkHistory
              : (watcher.executionSummary?.checkHistory ?? []),
            sessionUsageOverride: null,
            branchSummary: null,
            subagentTree: null,
            cacheDiagnostics: [],
          };
        }
        this.pushNow(watcher, false);
      } else if (watcher.historyLoaded && watcher.lastCanonicalAnchors !== null) {
        void this.refreshWatcherLocalEnrichment(watcher, watcher.lastCanonicalAnchors, {
          capturedProjectionVersion: watcher.projectionVersion,
          capturedArchiveGen: this.archiveGenByAgent.get(watcher.agentId) ?? 0,
        });
      }
    }
  }

  private now(): number {
    const sample = Math.floor(this.rawNow());
    if (sample >= this.lastMonotonicNow) {
      this.lastMonotonicNow = sample;
      return sample;
    }
    return this.lastMonotonicNow;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  private detachWatchersBoundTo(closedPaseo: PaseoApi, replacement: PaseoApi | null): void {
    for (const watcher of this.watchers.values()) {
      const boundToClosed = watcher.boundPaseo === closedPaseo;
      const activeDemand = watcher.subscribers.size > 0 || watcher.liveTracker.isActive();
      if (boundToClosed) {
        watcher.observationGen += 1;
        this.supersedeBackfill(watcher);
        this.trackRelease(watcher.subscription);
        watcher.subscription = undefined;
        watcher.boundPaseo = null;
        watcher.readyPromise = undefined;
        watcher.ready = false;
      }
      if (
        replacement &&
        activeDemand &&
        (!watcher.subscription || watcher.streamError || watcher.boundPaseo !== replacement)
      ) {
        void this.attachWatcher(watcher);
      }
    }
  }

  private registerPersistentPaseo(paseo: PaseoApi, signal?: AbortSignal): () => void {
    if (this.disposed || signal?.aborted) return () => {};
    let released = false;
    const entry = {
      paseo,
      signal,
      cleanup: () => {
        if (released) return;
        released = true;
        if (signal) signal.removeEventListener("abort", entry.cleanup);
        const idx = this.persistentPaseoEntries.indexOf(entry);
        if (idx >= 0) this.persistentPaseoEntries.splice(idx, 1);
        if (!this.disposed && this.persistentPaseo === paseo) {
          const next =
            this.persistentPaseoEntries.find((item) => !item.signal?.aborted)?.paseo ?? null;
          this.persistentPaseo = next;
          this.paseo = next ?? this.constructorPaseo ?? null;
          this.paseoIsEphemeral = false;
          this.detachWatchersBoundTo(paseo, this.paseo);
        }
      },
    };
    this.persistentPaseoEntries.push(entry);
    if (signal) signal.addEventListener("abort", entry.cleanup, { once: true });

    const shouldPromote = !this.persistentPaseo || this.paseoIsEphemeral;
    if (shouldPromote) {
      const prevPaseo = this.paseo;
      this.persistentPaseo = paseo;
      this.paseo = paseo;
      this.paseoIsEphemeral = false;
      for (const watcher of this.watchers.values()) {
        const activeDemand = watcher.subscribers.size > 0 || watcher.liveTracker.isActive();
        if (
          activeDemand &&
          (!watcher.subscription ||
            watcher.streamError ||
            watcher.boundPaseo !== paseo ||
            (prevPaseo && watcher.boundPaseo === prevPaseo))
        ) {
          void this.attachWatcher(watcher);
        }
      }
    }
    return entry.cleanup;
  }

  attachPaseo(paseo: PaseoApi, options?: { ephemeral?: boolean }): void {
    if (this.disposed) return;
    if (options?.ephemeral) {
      // Never let short-lived hook/RPC scopes clobber an active long-lived watch subscription connection!
      if (this.persistentPaseo) return;
      if (this.constructorPaseo && this.paseo === this.constructorPaseo && paseo !== this.constructorPaseo) {
        return;
      }
      const prev = this.paseo;
      this.paseo = paseo;
      this.paseoIsEphemeral = true;
      if (prev !== paseo) {
        for (const watcher of this.watchers.values()) {
          if (!watcher.subscription && (watcher.subscribers.size > 0 || watcher.liveTracker.isActive())) {
            void this.attachWatcher(watcher);
          }
        }
      }
      return;
    }
    const prev = this.paseo;
    this.paseo = paseo;
    this.paseoIsEphemeral = false;
    if (prev !== paseo) {
      for (const watcher of this.watchers.values()) {
        if (!watcher.subscription && (watcher.subscribers.size > 0 || watcher.liveTracker.isActive())) {
          void this.attachWatcher(watcher);
        }
      }
    }
  }

  private trackRelease(sub: TimelineSub | undefined): void {
    if (!sub) return;
    const task = Promise.resolve()
      .then(() => sub.release())
      .catch(() => {
        // Ignore timeline release failure on teardown/error
      });
    this.releases.add(task);
    void task.finally(() => {
      this.releases.delete(task);
    });
  }

  private ensureWatcher(agentId: string): AgentWatcher {
    const existing = this.watchers.get(agentId);
    if (existing) return existing;

    const loaded = this.store.loadAgent(agentId);
    const completedTurnIds = new Set<string>();
    if (loaded) {
      for (const turn of loaded.turns) {
        if (turn.outcome !== "historical" && turn.turnId) {
          rememberCompletedTurnId(completedTurnIds, turn.turnId);
        }
      }
    }
    const loadedTurns = loaded?.turns ?? [];
    const lastLoadedTurn = loadedTurns.at(-1) ?? null;
    const loadedUsageAligned = Boolean(
      loaded?.record.latestUsage &&
        (!lastLoadedTurn ||
          lastLoadedTurn.contextWindowUsedTokens !== null ||
          (!lastLoadedTurn.compactionPreTokens &&
            !loadedTurns.slice(0, -1).some((t) => t.contextWindowUsedTokens !== null))),
    );
    const watcher: AgentWatcher = {
      agentId,
      incarnation: this.nextWatcherIncarnation++,
      subscribers: new Set(),
      lastPushedAt: 0,
      lastSnapshotJson: "",
      observationGen: 0,
      backfillGen: 0,
      activeBackfillGen: null,
      resetGeneration: 0,
      projectionVersion: 0,
      turnEventVersion: 0,
      permissionEventVersion: 0,
      usageEventVersion: 0,
      commitChain: Promise.resolve(),
      ready: false,
      again: false,
      historyLoaded: false,
      epoch: loaded?.record.lastEpoch ?? null,
      lastSeq: -1,
      historyHighSeq: -1,
      countSeq: -1,
      enrichmentVersion: 0,
      enrichmentReqSeq: 0,
      lastEnrichmentFingerprint: "",
      enrichmentPromise: null,
      preBackfillBuffer: null,
      backfillBuffers: new Map(),
      completedTurnIds,
      counter: createStructuralCounter(),
      liveTracker: new LiveTurnTracker(),
      agentMeta: loaded?.record.agentMeta ?? { provider: null, model: null, thinkingOptionId: null, status: null },
      usageScopeKey: loaded?.record.usageBaseline.usageScopeKey ?? null,
      latestUsage: loaded?.record.latestUsage ?? null,
      latestUsageSeq: lastLoadedTurn?.contextWindowUsedSeq ?? null,
      latestUsageTurnKey: loaded?.record.usageBaseline.lastTurnKey ?? null,
      latestUsageAligned: loadedUsageAligned,
      usageBaseline: loaded?.record.usageBaseline ?? emptyUsageBaseline(),
      sessionMetrics: loaded?.record.sessionMetrics ?? [],
      canonicalToolsByName: loaded ? plainToRecordMap(loaded.record.canonicalToolsByName) : new Map(),
      executionSummary: null,
      contextSummary: null,
      persistence: null,
      persistenceRefreshedOnce: false,
      enrichment: null,
      persistedInsightsMeta: loaded?.insightsMeta ?? null,
      persistedOffsetCache: loaded ? this.store.loadOffsetCache(agentId) : null,
      lastCanonicalAnchors: null,
      turns: loaded?.turns ?? [],
      counts: loaded?.record.counts ?? { ...ZERO_COUNTS },
      partial: loaded?.record.partial ?? false,
      warning: "",
      streamError: false,
      boundPaseo: null,
      storageError: "",
      loading: !loaded,
      pendingBackfillResolvers: [],
    };
    this.watchers.set(agentId, watcher);
    return watcher;
  }

  private resolveWatcherStatus(watcher: AgentWatcher): "loading" | "ready" | "error" {
    if (watcher.streamError || watcher.storageError) return "error";
    if (watcher.loading && watcher.turns.length === 0) return "loading";
    return "ready";
  }

  private isWatcherUsageAligned(watcher: AgentWatcher): boolean {
    if (!watcher.latestUsage) return false;
    if (!watcher.latestUsageAligned) return false;
    if (watcher.liveTracker.isActive()) return false;
    const tailTurn = watcher.turns.at(-1);
    if (tailTurn) {
      if (watcher.latestUsageTurnKey !== null && tailTurn.turnKey !== watcher.latestUsageTurnKey) {
        return false;
      }
      if (
        tailTurn.compactionSeq !== null &&
        tailTurn.compactionSeq !== undefined &&
        (watcher.latestUsageSeq === null || watcher.latestUsageSeq <= tailTurn.compactionSeq) &&
        (tailTurn.contextWindowUsedSeq === null ||
          tailTurn.contextWindowUsedSeq === undefined ||
          tailTurn.contextWindowUsedSeq <= tailTurn.compactionSeq)
      ) {
        return false;
      }
      if (
        (tailTurn.contextWindowUsedTokens === null || tailTurn.contextWindowUsedTokens === undefined) &&
        tailTurn.compactionPreTokens !== null &&
        tailTurn.compactionPreTokens !== undefined &&
        watcher.turns.slice(0, -1).some((t) => t.contextWindowUsedTokens !== null)
      ) {
        return false;
      }
      if (
        watcher.turns.length >= 2 &&
        (tailTurn.contextWindowUsedTokens === null || tailTurn.contextWindowUsedTokens === undefined) &&
        watcher.turns
          .slice(0, -1)
          .some(
            (t) =>
              t.contextWindowUsedTokens !== null &&
              t.contextWindowUsedTokens === watcher.latestUsage?.contextWindowUsedTokens,
          )
      ) {
        return false;
      }
    }
    return true;
  }

  private buildSnapshot(watcher: AgentWatcher): AgentStatsSnapshot {
    const now = this.now();
    const calibration = recomputeCalibration(watcher.turns, watcher.agentMeta.provider);
    const liveTurn = watcher.liveTracker.getSnapshot(now, calibration.factor);
    const localEnabled = this.enrichmentConfigConfirmed && this.enrichmentConfig.enableLocalEnrichment;
    const effectiveEnrichment = localEnabled ? watcher.enrichment : null;
    const persistedIsSdk = watcher.persistedInsightsMeta?.diagnosticsOrigin === "sdk";
    const effectivePersistedMeta: PersistedInsightsMeta | null = localEnabled
      ? watcher.persistedInsightsMeta
      : {
          agentId: watcher.agentId,
          diagnosticsOrigin: "sdk",
          enrichmentStatus: {
            mode: !this.enrichmentConfigConfirmed ? "sdk_only" : "disabled",
            provider: null,
            label: !this.enrichmentConfigConfirmed ? "SDK 模式" : "SDK 模式（已关闭本地增强）",
            detail: !this.enrichmentConfigConfirmed
              ? "本地日志增强配置尚未就绪，暂按官方 SDK 统计"
              : "已在会话洞察配置页关闭本地日志增强",
            fileLabel: null,
            lastSyncedAt: null,
          },
          fileChurn: persistedIsSdk ? (watcher.persistedInsightsMeta?.fileChurn ?? []) : [],
          errorClusters: persistedIsSdk ? (watcher.persistedInsightsMeta?.errorClusters ?? []) : [],
          checkHistory: persistedIsSdk ? (watcher.persistedInsightsMeta?.checkHistory ?? []) : [],
          cacheDiagnostics: [],
          branchSummary: null,
          subagentTree: null,
          sessionUsageOverride: null,
          updatedAt: watcher.persistedInsightsMeta?.updatedAt ?? now,
        };
    return buildAgentStatsSnapshot({
      agentId: watcher.agentId,
      status: this.resolveWatcherStatus(watcher),
      partial: watcher.partial || Boolean(watcher.storageError),
      warning: watcher.storageError || watcher.warning,
      agentMeta: watcher.agentMeta,
      counts: watcher.counts,
      turns: watcher.turns,
      liveTurn,
      latestUsage: watcher.latestUsage,
      latestUsageAligned: this.isWatcherUsageAligned(watcher),
      sessionMetrics: watcher.sessionMetrics,
      canonicalToolsByName: watcher.canonicalToolsByName,
      executionSummary: watcher.executionSummary,
      contextSummary: watcher.contextSummary,
      enrichment: effectiveEnrichment,
      persistedInsightsMeta: effectivePersistedMeta,
      updatedAt: now,
    });
  }

  private buildCanonicalAnchorsFromSanitized(
    entries: readonly SanitizedCanonicalEntry[],
    retirements: readonly TimelineRetirement[],
    truncated = false,
  ): CanonicalAlignmentAnchors {
    const activeToolCallIds = new Set<string>();
    const retiredToolCallIds = new Set<string>();
    let activeRounds = 0;
    let activeMessageCount = 0;
    let activeAssistantMessageCount = 0;
    let lastActiveEntryKind: "user" | "assistant" | "tool" | null = null;
    let lastActiveToolCallId: string | null = null;
    let lastActiveTimestampMs: number | null = null;
    let prevWasOutput = false;
    for (const entry of entries) {
      const retired = isSpanRetired(entry.seqStart, entry.seqEnd, retirements);
      const ts = Date.parse(entry.timestamp);
      if (entry.signal?.type === "tool" && entry.signal.id) {
        if (retired) {
          retiredToolCallIds.add(entry.signal.id);
        } else {
          activeToolCallIds.add(entry.signal.id);
          activeMessageCount += 1;
          lastActiveEntryKind = "tool";
          lastActiveToolCallId = entry.signal.id;
          if (Number.isFinite(ts)) lastActiveTimestampMs = ts;
          prevWasOutput = false;
        }
      } else if (entry.signal?.type === "user" && !retired) {
        activeRounds += 1;
        activeMessageCount += 1;
        lastActiveEntryKind = "user";
        if (Number.isFinite(ts)) lastActiveTimestampMs = ts;
        prevWasOutput = false;
      } else if (entry.signal?.type === "output" && !retired) {
        activeMessageCount += 1;
        if (!prevWasOutput) activeAssistantMessageCount += 1;
        prevWasOutput = true;
        lastActiveEntryKind = "assistant";
        if (Number.isFinite(ts)) lastActiveTimestampMs = ts;
      }
    }
    return {
      hasCanonicalHistory: entries.length > 0 || retirements.length > 0,
      canonicalFetched: true,
      canonicalTruncated: truncated,
      activeToolCallIds,
      retiredToolCallIds,
      activeMessageCount,
      activeAssistantMessageCount,
      lastActiveEntryKind,
      lastActiveToolCallId,
      lastActiveTimestampMs,
      lastUserText: null,
      lastAssistantText: null,
      activeRounds,
    };
  }

  private buildCanonicalAnchorsFromFull(
    entries: readonly CanonicalTimelineEntry[],
    retirements: readonly TimelineRetirement[],
    truncated = false,
  ): CanonicalAlignmentAnchors {
    const activeToolCallIds = new Set<string>();
    const retiredToolCallIds = new Set<string>();
    let lastUserText: string | null = null;
    let lastAssistantText: string | null = null;
    let activeRounds = 0;
    let activeMessageCount = 0;
    let activeAssistantMessageCount = 0;
    let lastActiveEntryKind: "user" | "assistant" | "tool" | null = null;
    let lastActiveToolCallId: string | null = null;
    let lastActiveTimestampMs: number | null = null;
    const seenUsers = new Set<string>();
    let prevWasOutput = false;
    for (const entry of entries) {
      const retired = isSpanRetired(entry.seqStart, entry.seqEnd, retirements);
      const item = entry.item;
      const ts = Date.parse(entry.timestamp);
      if (item.type === "tool_call") {
        if (retired) {
          retiredToolCallIds.add(item.callId);
        } else {
          activeToolCallIds.add(item.callId);
          activeMessageCount += 1;
          lastActiveEntryKind = "tool";
          lastActiveToolCallId = item.callId;
          if (Number.isFinite(ts)) lastActiveTimestampMs = ts;
          prevWasOutput = false;
        }
      } else if (!retired && item.type === "user_message") {
        const key = item.messageId || item.clientMessageId || `seq:${entry.seqStart}`;
        if (!seenUsers.has(key)) {
          seenUsers.add(key);
          activeRounds += 1;
        }
        activeMessageCount += 1;
        lastActiveEntryKind = "user";
        if (Number.isFinite(ts)) lastActiveTimestampMs = ts;
        prevWasOutput = false;
        if (item.text.trim()) lastUserText = item.text.trim().slice(0, 120);
      } else if (!retired && (item.type === "assistant_message" || item.type === "reasoning")) {
        activeMessageCount += 1;
        if (!prevWasOutput) activeAssistantMessageCount += 1;
        prevWasOutput = true;
        lastActiveEntryKind = "assistant";
        if (Number.isFinite(ts)) lastActiveTimestampMs = ts;
        if (item.type === "assistant_message" && item.text.trim()) {
          lastAssistantText = item.text.trim().slice(0, 120);
        }
      }
    }
    return {
      hasCanonicalHistory: entries.length > 0 || retirements.length > 0,
      canonicalFetched: true,
      canonicalTruncated: truncated,
      activeToolCallIds,
      retiredToolCallIds,
      activeMessageCount,
      activeAssistantMessageCount,
      lastActiveEntryKind,
      lastActiveToolCallId,
      lastActiveTimestampMs,
      lastUserText,
      lastAssistantText,
      activeRounds,
    };
  }

  private hasRequiredLocalPersistence(
    provider: string | null,
    persistence: AgentPersistenceHandle | null,
  ): boolean {
    if (!persistence) return false;
    const prov = (provider ?? persistence.provider ?? "").toLowerCase();
    if (prov === "pi" || prov.startsWith("pi/") || prov.startsWith("pi-") || prov.startsWith("pi_")) {
      return Boolean(persistence.nativeHandle?.trim());
    }
    if (
      prov === "antigravity" ||
      prov === "agy" ||
      prov.startsWith("antigravity/") ||
      prov.startsWith("antigravity-") ||
      prov.startsWith("agy/") ||
      prov.startsWith("agy-")
    ) {
      return Boolean(extractAntigravityConversationId(persistence));
    }
    return true;
  }

  private mergeWatcherPersistence(watcher: AgentWatcher, next: AgentPersistenceHandle): void {
    const prev = watcher.persistence;
    const sameSession = Boolean(prev?.sessionId && next.sessionId && prev.sessionId === next.sessionId);
    const sameNativeHandle = Boolean(prev?.nativeHandle && next.nativeHandle && prev.nativeHandle === next.nativeHandle);
    const switchedSession = Boolean(
      prev &&
        ((prev.sessionId && next.sessionId && prev.sessionId !== next.sessionId) ||
          (prev.nativeHandle && next.nativeHandle && prev.nativeHandle !== next.nativeHandle) ||
          (!sameSession && !sameNativeHandle && (prev.provider ?? null) !== (next.provider ?? null))),
    );
    if (switchedSession) {
      watcher.persistenceRefreshedOnce = false;
      watcher.enrichment = null;
      watcher.enrichmentReqSeq += 1;
      watcher.lastEnrichmentFingerprint = "";
      watcher.enrichmentVersion += 1;
      watcher.persistence = next;
    } else if (sameSession && prev) {
      // Sparse canonical snapshot for the SAME sessionId: preserve previously refreshed nativeHandle!
      watcher.persistence = {
        ...prev,
        ...next,
        nativeHandle: next.nativeHandle ?? prev.nativeHandle,
      };
    } else if (sameNativeHandle && prev) {
      watcher.persistence = {
        ...prev,
        ...next,
        sessionId: next.sessionId ?? prev.sessionId,
      };
    } else {
      watcher.persistence = next;
    }
  }

  private async ensureWatcherPersistence(
    watcher: AgentWatcher,
    paseo: PaseoApi | null,
    capturedConfigGen: number,
    capturedResetGen: number,
    capturedProjectionVersion: number,
    capturedArchiveGen: number,
  ): Promise<AgentPersistenceHandle | null> {
    if (this.hasRequiredLocalPersistence(watcher.agentMeta.provider, watcher.persistence)) {
      return watcher.persistence;
    }
    if (watcher.persistenceRefreshedOnce || !paseo) return watcher.persistence;
    const prov = watcher.agentMeta.provider?.toLowerCase() ?? "";
    const mayHaveLocalLog =
      prov === "pi" ||
      prov.startsWith("pi/") ||
      prov.startsWith("pi-") ||
      prov === "antigravity" ||
      prov === "agy" ||
      prov.startsWith("antigravity/") ||
      prov.startsWith("agy/");
    if (!mayHaveLocalLog) return watcher.persistence;

    watcher.persistenceRefreshedOnce = true;
    try {
      const refreshed = await paseo.agents.ref(watcher.agentId).refresh();
      if (
        this.disposed ||
        this.watchers.get(watcher.agentId) !== watcher ||
        this.enrichmentConfigGen !== capturedConfigGen ||
        watcher.resetGeneration !== capturedResetGen ||
        watcher.projectionVersion !== capturedProjectionVersion ||
        (this.archiveGenByAgent.get(watcher.agentId) ?? 0) !== capturedArchiveGen
      ) {
        return null;
      }
      if (refreshed?.agent) {
        const snap = sanitizeAgentSnapshot(refreshed.agent);
        if (snap.persistence) this.mergeWatcherPersistence(watcher, snap.persistence);
      }
    } catch {
      // Ignore refresh failure; enricher degrades gracefully to SDK mode
    }
    return watcher.persistence;
  }

  private persistEnrichmentArtifacts(
    watcher: AgentWatcher,
    result: LocalEnrichmentResult,
    capturedResetGen: number,
    capturedConfigGen: number,
    capturedProjectionVersion: number,
    capturedArchiveGen: number,
    capturedEnrichReqSeq: number,
  ): void {
    const now = this.now();
    const isLocal = result.status.mode === "local";
    const localHasDiag =
      isLocal && (result.fileChurn.length > 0 || result.errorClusters.length > 0 || result.checkHistory.length > 0);
    const meta: PersistedInsightsMeta = {
      agentId: watcher.agentId,
      enrichmentStatus: result.status,
      diagnosticsOrigin: localHasDiag ? "local" : "sdk",
      fileChurn:
        isLocal && result.fileChurn.length > 0
          ? result.fileChurn
          : watcher.executionSummary?.fileChurn && watcher.executionSummary.fileChurn.length > 0
            ? watcher.executionSummary.fileChurn
            : [],
      errorClusters:
        isLocal && result.errorClusters.length > 0
          ? result.errorClusters
          : watcher.executionSummary?.errorClusters && watcher.executionSummary.errorClusters.length > 0
            ? watcher.executionSummary.errorClusters
            : [],
      checkHistory:
        isLocal && result.checkHistory.length > 0
          ? result.checkHistory
          : watcher.executionSummary?.checkHistory && watcher.executionSummary.checkHistory.length > 0
            ? watcher.executionSummary.checkHistory
            : [],
      cacheDiagnostics: isLocal ? result.cacheDiagnostics : [],
      branchSummary: isLocal ? result.branchSummary : null,
      subagentTree: isLocal ? result.subagentTree : null,
      apiStepUsageSummary: isLocal
        ? result.apiSteps.slice(-200).map((s) => ({
            apiStepId: s.apiStepId,
            stepOrder: s.stepOrder,
            turnIndexHint: s.turnIndexHint,
            inputTokens: s.inputTokens,
            cacheReadTokens: s.cacheReadTokens,
            cacheWriteTokens: s.cacheWriteTokens,
            outputTokens: s.outputTokens,
            costUsd: s.costUsd,
          }))
        : [],
      prefixHashes: isLocal ? (result.prefixHashes ?? null) : null,
      sessionUsageOverride: isLocal && result.usageComplete ? result.sessionUsage : null,
      updatedAt: now,
    };

    const offsets: PersistedOffsetEntry[] = [];
    if (result.fileIdentity && result.status.provider && isLocal) {
      for (const [localSeq, binding] of result.offsetByLocalSeq.entries()) {
        offsets.push({
          localSeq,
          localId: binding.localId,
          byteStart: binding.primaryRef.byteStart,
          byteLength: binding.primaryRef.byteLength,
          ...(binding.primaryRef.lineSha256 ? { lineSha256: binding.primaryRef.lineSha256 } : {}),
          ...(binding.fullRef
            ? {
                fullByteStart: binding.fullRef.byteStart,
                fullByteLength: binding.fullRef.byteLength,
                ...(binding.fullRef.lineSha256 ? { fullLineSha256: binding.fullRef.lineSha256 } : {}),
              }
            : {}),
          ...(binding.callId ? { callId: binding.callId } : {}),
        });
      }
    }

    this.commitBackground(watcher, () => {
      if (
        this.disposed ||
        this.watchers.get(watcher.agentId) !== watcher ||
        watcher.resetGeneration !== capturedResetGen ||
        this.enrichmentConfigGen !== capturedConfigGen ||
        watcher.projectionVersion !== capturedProjectionVersion ||
        (this.archiveGenByAgent.get(watcher.agentId) ?? 0) !== capturedArchiveGen ||
        watcher.enrichmentReqSeq !== capturedEnrichReqSeq
      ) {
        return;
      }
      watcher.persistedInsightsMeta = meta;
      this.store.saveInsightsMeta(meta);
      if (result.fileIdentity && result.status.provider && isLocal) {
        const nextCache: PersistedOffsetCacheRecord = {
          agentId: watcher.agentId,
          provider: result.status.provider,
          sourcePath: result.fileIdentity.filePath,
          fileIdentity: result.fileIdentity,
          fullIdentity: result.fullFileIdentity ?? null,
          offsets,
          updatedAt: now,
        };
        watcher.persistedOffsetCache = nextCache;
        this.store.saveOffsetCache(nextCache);
      }
    });
  }

  private async refreshWatcherLocalEnrichment(
    watcher: AgentWatcher,
    canonicalAnchors?: CanonicalAlignmentAnchors | null,
    guards?: {
      capturedProjectionVersion?: number;
      capturedArchiveGen?: number;
      capturedResetGen?: number;
      capturedConfigGen?: number;
      readOnlyInspection?: boolean;
    },
  ): Promise<LocalEnrichmentResult | null> {
    const capturedConfigGen = guards?.capturedConfigGen ?? this.enrichmentConfigGen;
    const capturedResetGen = guards?.capturedResetGen ?? watcher.resetGeneration;
    const capturedProjectionVersion = guards?.capturedProjectionVersion ?? watcher.projectionVersion;
    const capturedArchiveGen = guards?.capturedArchiveGen ?? (this.archiveGenByAgent.get(watcher.agentId) ?? 0);
    const capturedConfig = { ...this.enrichmentConfig };
    const capturedConfirmed = this.enrichmentConfigConfirmed;
    const effectiveAnchors = canonicalAnchors !== undefined ? canonicalAnchors : watcher.lastCanonicalAnchors;
    const reqSeq = ++watcher.enrichmentReqSeq;

    const isStillCurrent = () =>
      !this.disposed &&
      this.watchers.get(watcher.agentId) === watcher &&
      this.enrichmentConfigGen === capturedConfigGen &&
      watcher.resetGeneration === capturedResetGen &&
      watcher.projectionVersion === capturedProjectionVersion &&
      (this.archiveGenByAgent.get(watcher.agentId) ?? 0) === capturedArchiveGen &&
      watcher.enrichmentReqSeq === reqSeq;

    if (!isStillCurrent()) return null;

    const task = (async (): Promise<LocalEnrichmentResult | null> => {
      const persistence =
        capturedConfirmed && capturedConfig.enableLocalEnrichment
          ? await this.ensureWatcherPersistence(
              watcher,
              this.paseo,
              capturedConfigGen,
              capturedResetGen,
              capturedProjectionVersion,
              capturedArchiveGen,
            )
          : watcher.persistence;

      if (!isStillCurrent()) return null;

      const result = await this.localEnricher.enrich({
        provider: watcher.agentMeta.provider,
        persistence,
        config: capturedConfig,
        configConfirmed: capturedConfirmed,
        canonicalAnchors: effectiveAnchors,
        persistedOffsetCache: watcher.persistedOffsetCache,
      });

      if (!isStillCurrent()) {
        return null;
      }

      const nextFingerprint = computeEnrichmentFingerprint(result);
      const enrichmentChanged = nextFingerprint !== watcher.lastEnrichmentFingerprint;
      watcher.enrichment = result;
      if (enrichmentChanged) {
        watcher.lastEnrichmentFingerprint = nextFingerprint;
        watcher.enrichmentVersion += 1;
        if (!guards?.readOnlyInspection) {
          this.invalidateInspectionCache(watcher.agentId);
        }
      }
      this.persistEnrichmentArtifacts(
        watcher,
        result,
        capturedResetGen,
        capturedConfigGen,
        capturedProjectionVersion,
        capturedArchiveGen,
        reqSeq,
      );
      // NEVER force-push an unchanged snapshot (prevents idle inspect -> push -> updatedAt -> inspect infinite loop!)
      if (!guards?.readOnlyInspection) {
        this.pushNow(watcher, false);
      }
      return result;
    })();
    watcher.enrichmentPromise = task;
    try {
      return await task;
    } finally {
      if (watcher.enrichmentPromise === task) {
        watcher.enrichmentPromise = null;
      }
    }
  }

  private persistAgentMeta(watcher: AgentWatcher): void {
    if (this.disposed) return;
    const record: PersistedAgentRecord = {
      agentId: watcher.agentId,
      agentMeta: watcher.agentMeta,
      lastEpoch: watcher.epoch,
      counts: watcher.counts,
      latestUsage: watcher.latestUsage,
      usageBaseline: watcher.usageBaseline,
      sessionMetrics: watcher.sessionMetrics,
      canonicalToolsByName: recordMapToPlain(watcher.canonicalToolsByName),
      partial: watcher.partial,
      updatedAt: this.now(),
    };
    this.store.saveAgentRecord(record);
    watcher.storageError = "";
  }

  private markStorageError(watcher: AgentWatcher, error: unknown): void {
    if (this.disposed || this.watchers.get(watcher.agentId) !== watcher) return;
    const msg = error instanceof Error && error.message ? error.message : "本地持久化写入失败。";
    // Surface storage error WITHOUT setting streamError so healthy live ingestion stays unblocked!
    watcher.storageError = msg;
    watcher.partial = true;
    this.pushNow(watcher, true);
  }

  private pushNow(watcher: AgentWatcher, force = false): void {
    if (this.disposed || watcher.subscribers.size === 0) return;
    clearTimeout(watcher.throttleTimer);
    watcher.throttleTimer = undefined;
    const snapshot = this.buildSnapshot(watcher);
    const comparable = JSON.stringify({ ...snapshot, updatedAt: 0 });
    if (!force && comparable === watcher.lastSnapshotJson) return;
    watcher.lastSnapshotJson = comparable;
    watcher.lastPushedAt = this.now();
    for (const listener of [...watcher.subscribers]) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  private schedulePush(watcher: AgentWatcher, immediate = false): void {
    if (this.disposed || watcher.subscribers.size === 0) return;
    if (immediate || this.pushThrottleMs <= 0) {
      this.pushNow(watcher);
      return;
    }
    const elapsed = this.now() - watcher.lastPushedAt;
    if (elapsed >= this.pushThrottleMs) {
      this.pushNow(watcher);
      return;
    }
    if (watcher.throttleTimer !== undefined) return;
    watcher.throttleTimer = setTimeout(() => {
      watcher.throttleTimer = undefined;
      this.pushNow(watcher);
    }, Math.max(10, this.pushThrottleMs - elapsed));
  }

  private tickActiveWatchers(): void {
    if (this.disposed) return;
    for (const watcher of this.watchers.values()) {
      if (watcher.subscribers.size > 0 && watcher.liveTracker.isActive()) {
        this.pushNow(watcher);
      }
    }
  }

  private enqueueCommit<T>(watcher: AgentWatcher, task: () => T): Promise<T> {
    const result = watcher.commitChain.then(() => {
      if (this.disposed || this.watchers.get(watcher.agentId) !== watcher) {
        throw new Error("会话洞察 观察已停止。");
      }
      return task();
    });
    watcher.commitChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private commitBackground(watcher: AgentWatcher, task: () => void): void {
    void this.enqueueCommit(watcher, task).catch((error) => {
      if (!this.disposed && this.watchers.get(watcher.agentId) === watcher) {
        this.markStorageError(watcher, error);
      }
    });
  }

  private cancelIdleRelease(watcher: AgentWatcher): void {
    if (watcher.idleTimer !== undefined) {
      clearTimeout(watcher.idleTimer);
      watcher.idleTimer = undefined;
    }
  }

  private maybeScheduleIdleRelease(watcher: AgentWatcher): void {
    if (this.disposed) return;
    if (watcher.subscribers.size > 0 || watcher.liveTracker.isActive()) {
      this.cancelIdleRelease(watcher);
      return;
    }
    if (watcher.idleTimer !== undefined) return;
    watcher.idleTimer = setTimeout(() => {
      watcher.idleTimer = undefined;
      if (this.disposed) return;
      if (watcher.subscribers.size === 0 && !watcher.liveTracker.isActive()) {
        this.releaseWatcher(watcher);
      }
    }, this.graceMs);
    watcher.idleTimer.unref?.();
  }

  private invalidateInspectionCache(agentId: string): void {
    this.inspectionCache.delete(agentId);
  }

  private putInspectionCache(
    agentId: string,
    value: {
      resetGeneration: number;
      enrichmentConfigGen: number;
      projectionVersion: number;
      enrichmentVersion: number;
      epoch: string | null;
      highSeq: number;
      truncated: boolean;
      localBacked: boolean;
      entries: CanonicalTimelineEntry[];
      retirements: TimelineRetirement[];
      enrichment: LocalEnrichmentResult | null;
      full: SessionInspectionFull;
    },
  ): void {
    this.inspectionCache.delete(agentId);
    this.inspectionCache.set(agentId, value);
    while (this.inspectionCache.size > MAX_INSPECT_CACHE_AGENTS) {
      const oldestKey = this.inspectionCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.inspectionCache.delete(oldestKey);
    }
  }

  private releaseWatcher(watcher: AgentWatcher): void {
    if (this.watchers.get(watcher.agentId) !== watcher) return;
    this.watchers.delete(watcher.agentId);
    this.invalidateInspectionCache(watcher.agentId);
    this.pendingReads.delete(watcher);
    clearTimeout(watcher.retryTimer);
    clearTimeout(watcher.idleTimer);
    clearTimeout(watcher.throttleTimer);
    watcher.observationGen += 1;
    watcher.backfillGen += 1;
    watcher.activeBackfillGen = null;
    watcher.preBackfillBuffer = null;
    watcher.backfillBuffers.clear();
    this.trackRelease(watcher.subscription);
    watcher.subscription = undefined;
    watcher.boundPaseo = null;
    watcher.readyPromise = undefined;
    this.resolveBackfillWaiters(watcher);
  }

  private resolveBackfillWaiters(watcher: AgentWatcher): void {
    const waiters = watcher.pendingBackfillResolvers.splice(0);
    for (const resolve of waiters) resolve();
  }

  /**
   * Unified epoch transition across explicit replacement, implicit epoch shift, and
   * subscription_restored backfill epoch discovery. Preserves all SQLite persisted turn_records.
   */
  private applyEpochTransition(
    watcher: AgentWatcher,
    nextEpoch: string,
    preserveSameEpochTracker = false,
    bumpTurnVersion = true,
    insideCommit = false,
  ): void {
    const epochChanged = watcher.epoch !== null && watcher.epoch !== nextEpoch;
    watcher.epoch = nextEpoch;
    if (!epochChanged) return;

    const transitionProjVer = ++watcher.projectionVersion;
    this.invalidateInspectionCache(watcher.agentId);
    watcher.executionSummary = null;
    watcher.contextSummary = null;
    watcher.enrichment = null;
    watcher.enrichmentReqSeq += 1;
    watcher.lastEnrichmentFingerprint = "";
    watcher.enrichmentVersion += 1;
    watcher.persistedInsightsMeta = null;
    watcher.persistedOffsetCache = null;
    watcher.lastCanonicalAnchors = null;
    watcher.persistence = null;
    watcher.persistenceRefreshedOnce = false;
    watcher.lastSeq = -1;
    watcher.historyHighSeq = -1;
    watcher.countSeq = -1;
    if (insideCommit) {
      this.store.clearOffsetCache(watcher.agentId);
      this.store.clearInsightsMeta(watcher.agentId);
    } else {
      const resetGen = watcher.resetGeneration;
      this.commitBackground(watcher, () => {
        if (this.disposed || watcher.resetGeneration !== resetGen || watcher.projectionVersion !== transitionProjVer) {
          return;
        }
        this.store.clearOffsetCache(watcher.agentId);
        this.store.clearInsightsMeta(watcher.agentId);
      });
    }
    // Isolate pre-backfill queue from old-epoch signals so queued watchers never leak stale seqs into new epoch!
    watcher.preBackfillBuffer = { signals: [], overflow: false };
    if (!preserveSameEpochTracker || watcher.liveTracker.getEpoch() !== nextEpoch) {
      watcher.liveTracker.reset();
      if (bumpTurnVersion) {
        watcher.turnEventVersion += 1;
        watcher.permissionEventVersion += 1;
      }
    }
    watcher.usageBaseline = emptyUsageBaseline();
    watcher.latestUsage = null;
    watcher.latestUsageSeq = null;
    watcher.latestUsageTurnKey = null;
    watcher.latestUsageAligned = false;
  }

  private applySanitizedAgentMeta(
    watcher: AgentWatcher,
    agent: SanitizedAgentSnapshot | null,
    snapshotFresh: boolean,
    permissionsFresh: boolean,
  ): void {
    if (!agent) return;
    watcher.agentMeta = {
      provider: agent.provider ?? watcher.agentMeta.provider,
      model: agent.model ?? watcher.agentMeta.model,
      thinkingOptionId: agent.thinkingOptionId ?? watcher.agentMeta.thinkingOptionId,
      status: agent.status ?? watcher.agentMeta.status,
    };
    if (agent.usageScopeKey !== null) {
      watcher.usageScopeKey = agent.usageScopeKey;
    }
    if (agent.persistence) {
      this.mergeWatcherPersistence(watcher, agent.persistence);
    }
    // Never blindly promote cold `agent.lastUsage` to `latestUsageAligned = true` before backfill has reconciled turns!
    if (agent.lastUsage && snapshotFresh) {
      watcher.latestUsage = agent.lastUsage;
      if (agent.activeTurnId) {
        watcher.latestUsageAligned = false;
      }
      watcher.usageEventVersion += 1;
    } else if (agent.lastUsage && !watcher.latestUsage) {
      watcher.latestUsage = agent.lastUsage;
      watcher.usageEventVersion += 1;
    }
    if (agent.sessionMetrics.length > 0) {
      watcher.sessionMetrics = [...agent.sessionMetrics];
    }

    if (!snapshotFresh) return;

    const now = this.now();
    if (agent.activeTurnId) {
      const turnId = agent.activeTurnId;
      if (!watcher.liveTracker.isActive() && !watcher.completedTurnIds.has(turnId)) {
        watcher.liveTracker.attachMidTurn({
          turnId,
          provider: watcher.agentMeta.provider,
          epoch: watcher.epoch,
          model: watcher.agentMeta.model,
          now,
        });
      }
      if (watcher.liveTracker.isActive() && permissionsFresh) {
        watcher.liveTracker.reconcilePermissions(agent.pendingPermissionIds, now);
      }
    } else if (
      (agent.hasActiveTurnField || agent.status === "idle" || agent.status === "closed" || agent.status === "error") &&
      watcher.liveTracker.isActive() &&
      !watcher.liveTracker.isCompleteObserved()
    ) {
      watcher.liveTracker.reset();
      this.maybeScheduleIdleRelease(watcher);
    } else if (watcher.liveTracker.isActive() && permissionsFresh) {
      watcher.liveTracker.reconcilePermissions(agent.pendingPermissionIds, now);
    }
  }

  private supersedeBackfill(watcher: AgentWatcher): void {
    watcher.backfillGen += 1;
    watcher.activeBackfillGen = null;
    watcher.again = false;
    watcher.backfillBuffers.clear();
    this.pendingReads.delete(watcher);
    this.resolveBackfillWaiters(watcher);
  }

  private failWatcher(watcher: AgentWatcher, reason = "连接或历史读取失败，部分计数可能不完整。"): void {
    if (this.disposed || this.watchers.get(watcher.agentId) !== watcher) return;
    watcher.observationGen += 1;
    this.supersedeBackfill(watcher);
    watcher.preBackfillBuffer = null;
    watcher.ready = false;
    watcher.streamError = true;
    watcher.partial = true;
    watcher.warning = reason;
    watcher.liveTracker.markObservationGap();
    this.trackRelease(watcher.subscription);
    watcher.subscription = undefined;
    watcher.boundPaseo = null;
    watcher.readyPromise = undefined;
    this.pushNow(watcher, true);
    clearTimeout(watcher.retryTimer);
    if (watcher.subscribers.size > 0 || watcher.liveTracker.isActive()) {
      watcher.retryTimer = setTimeout(() => {
        watcher.retryTimer = undefined;
        if (!this.disposed && this.watchers.get(watcher.agentId) === watcher) {
          this.attachWatcher(watcher);
        }
      }, this.retryMs);
    }
  }

  private ensurePreBackfillBuffer(watcher: AgentWatcher): void {
    if (!watcher.preBackfillBuffer) {
      watcher.preBackfillBuffer = { signals: [], overflow: false };
    }
  }

  private requestBackfill(watcher: AgentWatcher): boolean {
    if (this.disposed || this.watchers.get(watcher.agentId) !== watcher) return false;
    if (!this.paseo || !watcher.ready || watcher.streamError) return false;
    this.ensurePreBackfillBuffer(watcher);
    if (watcher.activeBackfillGen !== null) {
      watcher.again = true;
      return true;
    }
    this.pendingReads.add(watcher);
    this.pumpReads();
    return true;
  }

  private pumpReads(): void {
    if (this.disposed) return;
    while (this.activeReads < MAX_CONCURRENT_READS && this.pendingReads.size > 0) {
      const watcher = this.pendingReads.values().next().value;
      if (!watcher) break;
      this.pendingReads.delete(watcher);
      if (this.watchers.get(watcher.agentId) !== watcher || !watcher.ready || watcher.streamError || !this.paseo) {
        this.resolveBackfillWaiters(watcher);
        continue;
      }
      const backfillGen = ++watcher.backfillGen;
      watcher.activeBackfillGen = backfillGen;
      watcher.again = false;
      // Hand off any signals buffered while awaiting `ready` or waiting in the 4-way concurrency queue!
      const seed = watcher.preBackfillBuffer ?? { signals: [], overflow: false };
      watcher.preBackfillBuffer = null;
      watcher.backfillBuffers.set(backfillGen, seed);
      this.activeReads += 1;
      const resetGen = watcher.resetGeneration;
      const paseo = this.paseo;
      void this.runBackfill(watcher, paseo, backfillGen, resetGen)
        .catch(() => {
          if (
            !this.disposed &&
            this.watchers.get(watcher.agentId) === watcher &&
            watcher.backfillGen === backfillGen &&
            watcher.resetGeneration === resetGen
          ) {
            this.failWatcher(watcher);
          }
        })
        .finally(() => {
          this.activeReads -= 1;
          watcher.backfillBuffers.delete(backfillGen);
          if (watcher.activeBackfillGen === backfillGen) {
            watcher.activeBackfillGen = null;
            if (watcher.again && !this.disposed && this.watchers.get(watcher.agentId) === watcher) {
              watcher.again = false;
              this.requestBackfill(watcher);
            } else {
              this.resolveBackfillWaiters(watcher);
            }
          }
          this.pumpReads();
        });
    }
  }

  private async runBackfill(
    watcher: AgentWatcher,
    paseo: PaseoApi,
    backfillGen: number,
    resetGen: number,
  ): Promise<void> {
    const startArchiveGen = this.archiveGenByAgent.get(watcher.agentId) ?? 0;
    const isCurrent = () =>
      !this.disposed &&
      this.watchers.get(watcher.agentId) === watcher &&
      watcher.backfillGen === backfillGen &&
      watcher.resetGeneration === resetGen &&
      (this.archiveGenByAgent.get(watcher.agentId) ?? 0) === startArchiveGen;

    const startTurnVersion = watcher.turnEventVersion;
    const startPermVersion = watcher.permissionEventVersion;
    const handle = paseo.agents.ref(watcher.agentId);
    let cursor: TimelinePage["startCursor"] = null;
    const pages: SanitizedCanonicalEntry[][] = [];
    const allRetirements: TimelineRetirement[] = [];
    // Privacy invariant: sanitize response.agent immediately into metadata whitelist (no pendingPermissions input/detail!)
    let latestSanitizedAgent: SanitizedAgentSnapshot | null = null;
    let resolvedEpoch: string | null = null;
    let highSeq = -1;
    let partial = false;

    while (true) {
      const response = await handle.timeline.refetch({
        direction: cursor ? "before" : "tail",
        ...(cursor ? { cursor } : {}),
        limit: PAGE_SIZE,
        projection: "canonical",
      });
      if (!isCurrent()) return;
      if (response.error || response.agentId !== watcher.agentId) {
        throw new Error(response.error || "Invalid timeline history response");
      }
      if (resolvedEpoch !== null && response.epoch !== resolvedEpoch) {
        this.applyEpochTransition(watcher, response.epoch, true, false);
        watcher.again = true;
        return;
      }
      resolvedEpoch = response.epoch;
      if (response.staleCursor || response.gap) {
        throw new Error("Timeline history gap or stale cursor");
      }
      if (!latestSanitizedAgent && response.agent) {
        latestSanitizedAgent = sanitizeAgentSnapshot(response.agent);
      }
      if (response.retirements) {
        for (const r of response.retirements) allRetirements.push({ seq: r.seq, retireFromSeq: r.retireFromSeq });
      }

      const sanitizedPage: SanitizedCanonicalEntry[] = response.entries.map((entry) => {
        highSeq = Math.max(highSeq, entry.seqEnd);
        return sanitizeCanonicalEntry(entry);
      });
      pages.push(sanitizedPage);
      partial = response.hasOlder;
      if (!response.hasOlder) break;
      if (
        !response.startCursor ||
        response.startCursor.epoch !== response.epoch ||
        (cursor && response.startCursor.seq >= cursor.seq)
      ) {
        break;
      }
      cursor = response.startCursor;
    }

    if (!isCurrent()) return;

    const orderedEntries: SanitizedCanonicalEntry[] = [];
    for (const p of pages.toReversed()) {
      for (const entry of p) orderedEntries.push(entry);
    }

    // Separate SQLite persistence commit failures from transport/fetch errors so healthy subscriptions stay alive!
    try {
      await this.enqueueCommit(watcher, () => {
        if (!isCurrent()) return;
        const snapshotFresh = watcher.turnEventVersion === startTurnVersion;
        const permissionsFresh = watcher.permissionEventVersion === startPermVersion;
        const epoch = resolvedEpoch ?? watcher.epoch ?? "default";
        if (watcher.epoch !== null && watcher.epoch !== epoch) {
          this.applyEpochTransition(watcher, epoch, true, false, true);
        } else {
          watcher.epoch = epoch;
        }

        this.applySanitizedAgentMeta(watcher, latestSanitizedAgent, snapshotFresh, permissionsFresh);

        const projection = projectCanonicalHistory(epoch, orderedEntries, allRetirements);
        const reconciled = this.store.reconcileCanonicalTurns(watcher.agentId, epoch, projection.turns, allRetirements);

        const counter = createStructuralCounter();
        for (const entry of orderedEntries) {
          if (isSpanRetired(entry.seqStart, entry.seqEnd, allRetirements)) continue;
          if (entry.signal) counter.add(entry.signal);
        }

        const capture = watcher.backfillBuffers.get(backfillGen);
        let bufferPartial = partial || reconciled.unmatchedCrossEpoch || Boolean(capture?.overflow);
        let mergedCountSeq = highSeq;
        if (capture) {
          for (const rec of capture.signals) {
            if (rec.epoch && rec.epoch !== epoch) continue;
            if (rec.seq === undefined) {
              bufferPartial = true;
              continue;
            }
            if (isSeqRetired(rec.seq, allRetirements)) continue;
            if (rec.seq <= mergedCountSeq) continue;
            counter.add(rec.signal);
            mergedCountSeq = rec.seq;
          }
        }

        watcher.countSeq = mergedCountSeq;
        if (mergedCountSeq >= 0 && mergedCountSeq > watcher.historyHighSeq) {
          watcher.historyHighSeq = mergedCountSeq;
        }
        watcher.counter = counter;
        watcher.counts = counter.get();
        watcher.turns = reconciled.turns;
        if (latestSanitizedAgent?.lastUsage && snapshotFresh && !latestSanitizedAgent.activeTurnId) {
          const tail = reconciled.turns.at(-1);
          const tailHasTrailingUnanchoredComp =
            tail !== undefined &&
            tail.compactionSeq !== null &&
            tail.compactionSeq !== undefined &&
            (tail.contextWindowUsedSeq === null ||
              tail.contextWindowUsedSeq === undefined ||
              tail.contextWindowUsedSeq <= tail.compactionSeq) &&
            !orderedEntries.some(
              (e) =>
                e.seqStart > tail.compactionSeq! &&
                !isSpanRetired(e.seqStart, e.seqEnd, allRetirements) &&
                e.signal?.type === "output",
            );
          const staleFromOlderTurn =
            tailHasTrailingUnanchoredComp ||
            (tail !== undefined &&
              ((tail.compactionPreTokens !== null &&
                tail.compactionPreTokens !== undefined &&
                (tail.contextWindowUsedTokens === null || tail.contextWindowUsedTokens === undefined) &&
                reconciled.turns.slice(0, -1).some((t) => t.contextWindowUsedTokens !== null)) ||
                (reconciled.turns.length >= 2 &&
                  (tail.contextWindowUsedTokens === null || tail.contextWindowUsedTokens === undefined) &&
                  reconciled.turns
                    .slice(0, -1)
                    .some(
                      (t) =>
                        t.contextWindowUsedTokens !== null &&
                        t.contextWindowUsedTokens === latestSanitizedAgent?.lastUsage?.contextWindowUsedTokens,
                    ))));
          watcher.latestUsageAligned = !staleFromOlderTurn;
        }
        watcher.canonicalToolsByName = projection.canonicalToolsByName;
        watcher.executionSummary = projection.executionSummary;
        watcher.contextSummary = projection.contextSummary;
        watcher.lastCanonicalAnchors = this.buildCanonicalAnchorsFromSanitized(
          orderedEntries,
          allRetirements,
          bufferPartial,
        );
        watcher.historyLoaded = true;
        watcher.loading = false;
        watcher.streamError = false;
        watcher.partial = bufferPartial;
        watcher.warning = bufferPartial ? "部分历史或跨代际记录未能完全对账，已保留既有实测数据。" : "";
        this.persistAgentMeta(watcher);
        if (
          projection.executionSummary.fileChurn?.length ||
          projection.executionSummary.errorClusters?.length ||
          projection.executionSummary.checkHistory?.length
        ) {
          const sdkMeta: PersistedInsightsMeta = {
            agentId: watcher.agentId,
            diagnosticsOrigin: "sdk",
            enrichmentStatus: watcher.enrichment?.status ?? watcher.persistedInsightsMeta?.enrichmentStatus ?? null,
            fileChurn: projection.executionSummary.fileChurn ?? [],
            errorClusters: projection.executionSummary.errorClusters ?? [],
            checkHistory: projection.executionSummary.checkHistory ?? [],
            cacheDiagnostics: watcher.enrichment?.cacheDiagnostics ?? watcher.persistedInsightsMeta?.cacheDiagnostics ?? [],
            branchSummary: watcher.enrichment?.branchSummary ?? watcher.persistedInsightsMeta?.branchSummary ?? null,
            subagentTree: watcher.enrichment?.subagentTree ?? watcher.persistedInsightsMeta?.subagentTree ?? null,
            apiStepUsageSummary: watcher.persistedInsightsMeta?.apiStepUsageSummary ?? [],
            prefixHashes: watcher.persistedInsightsMeta?.prefixHashes ?? null,
            sessionUsageOverride:
              watcher.enrichment?.status.mode === "local" && watcher.enrichment.usageComplete
                ? watcher.enrichment.sessionUsage
                : (watcher.persistedInsightsMeta?.sessionUsageOverride ?? null),
            updatedAt: this.now(),
          };
          watcher.persistedInsightsMeta = sdkMeta;
          this.store.saveInsightsMeta(sdkMeta);
        }
        this.pushNow(watcher, false);
        const capturedProjVer = watcher.projectionVersion;
        void this.refreshWatcherLocalEnrichment(watcher, watcher.lastCanonicalAnchors, {
          capturedProjectionVersion: capturedProjVer,
          capturedArchiveGen: startArchiveGen,
          capturedResetGen: resetGen,
        });
      });
    } catch (commitError) {
      if (isCurrent()) {
        this.markStorageError(watcher, commitError);
      }
    }
  }

  /**
   * Enriches an already-closed turn inside the serialized commit queue.
   * Guarded by `usageEventVersion` so late per-turn usage never overwrites a newer turn's `latestUsage`,
   * and cumulative baselines are never rewound by out-of-order closed turns.
   */
  private enrichClosedTurnWithLateTerminal(
    watcher: AgentWatcher,
    eventTurnId: string,
    provider: string | null,
    usage: AgentUsage | undefined,
    metrics: AgentMetric[] | undefined,
    resetGen: number,
  ): void {
    const capturedUsageVersion = watcher.usageEventVersion;
    this.commitBackground(watcher, () => {
      if (watcher.resetGeneration !== resetGen) return;
      const existing = watcher.turns.find((t) => t.turnId === eventTurnId || t.turnKey === `turn:${eventTurnId}`);
      if (!existing) return;

      const parsed = parseNativeMetrics(metrics);
      const effectiveProvider = provider ?? existing.provider ?? watcher.agentMeta.provider;
      const usageScope = classifyProviderUsageScope(effectiveProvider);
      const maxTurnIndex = watcher.turns.reduce((m, t) => Math.max(m, t.turnIndex), 0);
      const isNewestTurn = existing.turnIndex >= maxTurnIndex;

      let lateIn: number | null = null;
      let lateCached: number | null = null;
      let lateOut: number | null = null;
      let lateCache: number | null = null;
      let lateCost: number | null = null;

      if (usage && usageScope === "per_turn") {
        const inTok = typeof usage.inputTokens === "number" && Number.isFinite(usage.inputTokens) && usage.inputTokens >= 0 ? usage.inputTokens : null;
        const outTok = typeof usage.outputTokens === "number" && Number.isFinite(usage.outputTokens) && usage.outputTokens >= 0 ? usage.outputTokens : null;
        const cachedTok = typeof usage.cachedInputTokens === "number" && Number.isFinite(usage.cachedInputTokens) && usage.cachedInputTokens >= 0 ? usage.cachedInputTokens : null;
        const cost = typeof usage.totalCostUsd === "number" && Number.isFinite(usage.totalCostUsd) && usage.totalCostUsd >= 0 ? usage.totalCostUsd : null;
        lateIn = inTok;
        lateCached = cachedTok;
        lateOut = outTok;
        lateCache = computeCacheHitPercent(inTok, cachedTok);
        lateCost = cost;
        if (isNewestTurn && watcher.usageEventVersion === capturedUsageVersion) {
          const hasSubsequentComp =
            existing.compactionSeq !== null &&
            existing.compactionSeq !== undefined &&
            (existing.seqEnd === null || existing.compactionSeq >= existing.seqEnd);
          watcher.latestUsage = usage;
          watcher.latestUsageSeq = hasSubsequentComp ? null : existing.seqEnd;
          watcher.latestUsageTurnKey = existing.turnKey;
          watcher.latestUsageAligned = !hasSubsequentComp;
          watcher.usageEventVersion += 1;
        }
      }
      // For cumulative providers (pi / omp): out-of-order late terminal events NEVER overwrite or rewind
      // watcher.usageBaseline or watcher.latestUsage; only explicit per-turn `metrics` enrich the original record.

      const lateCtxUsed =
        usage &&
        typeof usage.contextWindowUsedTokens === "number" &&
        Number.isFinite(usage.contextWindowUsedTokens) &&
        usage.contextWindowUsedTokens >= 0
          ? usage.contextWindowUsedTokens
          : null;
      const lateCtxMax =
        usage &&
        typeof usage.contextWindowMaxTokens === "number" &&
        Number.isFinite(usage.contextWindowMaxTokens) &&
        usage.contextWindowMaxTokens > 0
          ? usage.contextWindowMaxTokens
          : null;

      const existingHasTrailingComp =
        existing.compactionSeq !== null &&
        existing.compactionSeq !== undefined &&
        (existing.seqEnd === null || existing.compactionSeq >= existing.seqEnd);

      const enriched: PersistedTurnRecord = {
        ...existing,
        model: parsed.model ?? existing.model,
        nativeSpeedTps: parsed.speedTps ?? existing.nativeSpeedTps,
        nativeModelMs: parsed.modelMs ?? existing.nativeModelMs,
        nativeToolMs: parsed.toolMs ?? existing.nativeToolMs,
        nativeTtftMs: parsed.ttftMs ?? existing.nativeTtftMs,
        nativeSteps: parsed.steps ?? existing.nativeSteps,
        nativeInputTokens: parsed.inputTokens ?? existing.nativeInputTokens ?? lateIn,
        nativeCachedInputTokens: existing.nativeCachedInputTokens ?? lateCached,
        nativeOutputTokens: parsed.outputTokens ?? existing.nativeOutputTokens ?? lateOut,
        nativeCacheHitPercent: parsed.cacheHitPercent ?? existing.nativeCacheHitPercent ?? lateCache,
        nativeCostUsd: parsed.costUsd ?? existing.nativeCostUsd ?? lateCost,
        contextWindowUsedTokens: existing.contextWindowUsedTokens ?? lateCtxUsed,
        contextWindowMaxTokens: existing.contextWindowMaxTokens ?? lateCtxMax,
        contextWindowUsedSeq:
          existing.contextWindowUsedSeq ??
          (lateCtxUsed !== null && !existingHasTrailingComp ? existing.seqEnd : null),
      };

      watcher.turns = this.store.upsertTurn(watcher.agentId, enriched);
      this.persistAgentMeta(watcher);
      this.pushNow(watcher, true);
    });
  }

  private receiveTimelineMessage(watcher: AgentWatcher, observationGen: number, message: PaseoAgentTimelineEvent): void {
    if (this.disposed || this.watchers.get(watcher.agentId) !== watcher) return;
    if (watcher.observationGen !== observationGen || message.agentId !== watcher.agentId || watcher.streamError) return;

    const { event } = message;
    if (event.type === "error") {
      this.failWatcher(watcher);
      return;
    }

    if (event.type === "replacement") {
      this.applyEpochTransition(watcher, event.epoch, false, true);
      watcher.historyLoaded = false;
      watcher.streamError = false;
      this.supersedeBackfill(watcher);
      this.ensurePreBackfillBuffer(watcher);
      this.requestBackfill(watcher);
      this.schedulePush(watcher, true);
      return;
    }

    if (event.type === "rewind") {
      const rewindEpoch = event.epoch;
      const retireFromSeq = event.retireFromSeq;
      const seq = event.seq;
      const resetGen = watcher.resetGeneration;
      watcher.projectionVersion += 1;
      this.invalidateInspectionCache(watcher.agentId);
      const liveSnap = watcher.liveTracker.getSnapshot(this.now(), 1);
      if (
        liveSnap &&
        liveSnap.epoch === rewindEpoch &&
        liveSnap.seqStart !== null &&
        liveSnap.seqStart >= retireFromSeq &&
        liveSnap.seqStart < seq
      ) {
        watcher.liveTracker.reset();
        watcher.turnEventVersion += 1;
        watcher.permissionEventVersion += 1;
      }
      // Filter retired [retireFromSeq, seq) signals from queued pre-backfill buffer!
      if (watcher.preBackfillBuffer) {
        watcher.preBackfillBuffer.signals = watcher.preBackfillBuffer.signals.filter(
          (rec) => !(rec.epoch === rewindEpoch && rec.seq !== undefined && rec.seq >= retireFromSeq && rec.seq < seq),
        );
      }
      watcher.historyLoaded = false;
      watcher.historyHighSeq = -1;
      watcher.enrichment = null;
      watcher.enrichmentReqSeq += 1;
      watcher.lastEnrichmentFingerprint = "";
      watcher.enrichmentVersion += 1;
      watcher.persistedInsightsMeta = null;
      watcher.persistedOffsetCache = null;
      watcher.lastCanonicalAnchors = null;
      watcher.latestUsage = null;
      watcher.latestUsageSeq = null;
      watcher.latestUsageTurnKey = null;
      watcher.latestUsageAligned = false;
      this.supersedeBackfill(watcher);
      this.ensurePreBackfillBuffer(watcher);
      this.commitBackground(watcher, () => {
        if (watcher.resetGeneration !== resetGen) return;
        watcher.turns = this.store.applyRetirements(watcher.agentId, rewindEpoch, [{ retireFromSeq, seq }]);
        this.store.clearOffsetCache(watcher.agentId);
        this.store.clearInsightsMeta(watcher.agentId);
        watcher.usageBaseline = emptyUsageBaseline();
        watcher.latestUsage = null;
        watcher.latestUsageSeq = null;
        watcher.latestUsageTurnKey = null;
        watcher.latestUsageAligned = false;
        this.persistAgentMeta(watcher);
        this.pushNow(watcher, true);
      });
      this.requestBackfill(watcher);
      return;
    }

    if (event.type === "subscription_restored") {
      watcher.projectionVersion += 1;
      this.invalidateInspectionCache(watcher.agentId);
      watcher.liveTracker.markObservationGap();
      watcher.historyLoaded = false;
      this.supersedeBackfill(watcher);
      this.ensurePreBackfillBuffer(watcher);
      this.requestBackfill(watcher);
      return;
    }

    const msgEpoch = "epoch" in message ? message.epoch : undefined;
    const msgSeq = "seq" in message ? message.seq : undefined;

    if (msgEpoch && watcher.epoch !== null && msgEpoch !== watcher.epoch) {
      this.applyEpochTransition(watcher, msgEpoch, false, true);
      watcher.historyLoaded = false;
      this.supersedeBackfill(watcher);
      this.ensurePreBackfillBuffer(watcher);
      this.requestBackfill(watcher);
    } else if (msgEpoch && watcher.epoch === null) {
      watcher.epoch = msgEpoch;
    }

    if (event.type === "timeline" && msgSeq !== undefined) {
      if (msgSeq <= watcher.lastSeq) return;
      watcher.lastSeq = msgSeq;
    }

    const now = this.now();
    const resetGen = watcher.resetGeneration;

    if (event.type === "turn_started") {
      watcher.turnEventVersion += 1;
      watcher.latestUsageAligned = false;
    }
    if (event.type === "timeline" && event.item.type === "compaction" && event.item.status === "completed") {
      watcher.latestUsageAligned = false;
    }
    if (event.type === "permission_requested" || event.type === "permission_resolved") {
      watcher.permissionEventVersion += 1;
    }

    if (event.type === "turn_completed" || event.type === "turn_failed" || event.type === "turn_canceled") {
      const eventTurnId = event.turnId?.trim() || null;
      const activeTurnId = watcher.liveTracker.getTurnId();
      const effectiveProvider = event.provider ?? watcher.agentMeta.provider;

      // Always record terminal turnId & bump version FIRST (prevents stale activeTurn resurrection during initial backfill!)
      watcher.turnEventVersion += 1;
      const alreadyCompleted = Boolean(eventTurnId && watcher.completedTurnIds.has(eventTurnId));
      if (eventTurnId) rememberCompletedTurnId(watcher.completedTurnIds, eventTurnId);

      // Known already-closed old turn -> NEVER touch current tracker or rewind cumulative baseline!
      if (alreadyCompleted) {
        if (event.type === "turn_completed" && eventTurnId) {
          this.enrichClosedTurnWithLateTerminal(
            watcher,
            eventTurnId,
            effectiveProvider,
            event.usage,
            event.metrics,
            resetGen,
          );
        }
        return;
      }

      // Confirmed NEW terminal turn (not previously closed): update/break cumulative usage continuity even if tracker isn't active or turn failed/canceled!
      const turnMatchesTracker =
        watcher.liveTracker.isActive() && (!eventTurnId || !activeTurnId || activeTurnId === eventTurnId);
      let turnKey = `live:${now}`;
      if (turnMatchesTracker) {
        turnKey = watcher.liveTracker.getTurnKey() ?? (eventTurnId ? `turn:${eventTurnId}` : `live:${now}`);
      } else if (eventTurnId) {
        turnKey = `turn:${eventTurnId}`;
      }

      let usageDelta = undefined;
      if (event.type === "turn_completed") {
        if (event.usage) {
          const observedSeq = Math.max(watcher.lastSeq, watcher.historyHighSeq);
          watcher.latestUsage = event.usage;
          watcher.latestUsageSeq = msgSeq ?? (observedSeq >= 0 ? observedSeq : null);
          watcher.latestUsageTurnKey = turnKey;
          watcher.latestUsageAligned = true;
          watcher.usageEventVersion += 1;
        } else {
          watcher.latestUsageAligned = false;
        }
        usageDelta = resolveTurnUsageDelta({
          provider: effectiveProvider,
          usageScopeKey: watcher.usageScopeKey,
          turnKey,
          usage: event.usage,
          baseline: watcher.usageBaseline,
        });
        watcher.usageBaseline = usageDelta.nextBaseline;
      } else {
        watcher.latestUsageAligned = false;
        if (classifyProviderUsageScope(effectiveProvider) === "cumulative") {
          // Failed or canceled turn on a cumulative provider also breaks usage continuity across the gap
          const broken = resolveTurnUsageDelta({
            provider: effectiveProvider,
            usageScopeKey: watcher.usageScopeKey,
            turnKey,
            usage: undefined,
            baseline: watcher.usageBaseline,
          });
          watcher.usageBaseline = broken.nextBaseline;
        }
      }

      if (!turnMatchesTracker) {
        if (event.type === "turn_completed" && eventTurnId) {
          this.enrichClosedTurnWithLateTerminal(
            watcher,
            eventTurnId,
            effectiveProvider,
            event.usage,
            event.metrics,
            resetGen,
          );
        }
        return;
      }

      rememberCompletedTurnId(watcher.completedTurnIds, activeTurnId);

      let outcome: "completed" | "failed" | "canceled" = "canceled";
      if (event.type === "turn_completed") outcome = "completed";
      else if (event.type === "turn_failed") outcome = "failed";

      const finished = watcher.liveTracker.finishTurn({
        outcome,
        now,
        metrics: event.type === "turn_completed" ? event.metrics : undefined,
        usageDelta,
        provider: effectiveProvider,
      });
      if (finished) {
        this.commitBackground(watcher, () => {
          if (watcher.resetGeneration !== resetGen) return;
          watcher.turns = this.store.upsertTurn(watcher.agentId, finished);
          this.persistAgentMeta(watcher);
          this.pushNow(watcher, true);
        });
      } else {
        this.schedulePush(watcher, true);
      }
      this.maybeScheduleIdleRelease(watcher);
      return;
    }

    // Guard liveTracker against late events belonging to already-closed turns (prevents hijacking an un-ID'd T2!)
    const incomingTurnId = "turnId" in event && typeof event.turnId === "string" && event.turnId.trim() ? event.turnId.trim() : null;
    const isClosedTurnEvent = Boolean(incomingTurnId && watcher.completedTurnIds.has(incomingTurnId));
    if (!isClosedTurnEvent) {
      const prevClosed = watcher.liveTracker.observeEvent(event, now, {
        seq: msgSeq,
        epoch: msgEpoch ?? watcher.epoch ?? undefined,
        model: watcher.agentMeta.model,
      });
      if (prevClosed) {
        rememberCompletedTurnId(watcher.completedTurnIds, prevClosed.turnId);
        this.commitBackground(watcher, () => {
          if (watcher.resetGeneration !== resetGen) return;
          watcher.turns = this.store.upsertTurn(watcher.agentId, prevClosed);
          this.persistAgentMeta(watcher);
        });
      }
    }

    if (event.type === "timeline") {
      const sig = extractCountSignal(event.item, event.turnId);
      if (sig) {
        const rec: BufferedSignal = { signal: sig, seq: msgSeq, epoch: msgEpoch ?? watcher.epoch ?? undefined };
        if (watcher.preBackfillBuffer) {
          pushCaptureSignal(watcher.preBackfillBuffer, rec);
        }
        for (const capture of watcher.backfillBuffers.values()) {
          pushCaptureSignal(capture, rec);
        }
        if (watcher.historyLoaded) {
          if (msgSeq === undefined) {
            watcher.counter.add(sig);
            watcher.counts = watcher.counter.get();
            watcher.partial = true;
            watcher.warning = "部分实时事件缺少序号，无法保证计数完整去重。";
          } else if (msgSeq > watcher.countSeq) {
            watcher.counter.add(sig);
            watcher.counts = watcher.counter.get();
            watcher.countSeq = msgSeq;
          }
        }
      }
    }

    const immediatePhaseChange =
      event.type === "turn_started" ||
      event.type === "permission_requested" ||
      event.type === "permission_resolved" ||
      (event.type === "timeline" && event.item.type === "tool_call");
    this.schedulePush(watcher, immediatePhaseChange);
  }

  private attachWatcher(watcher: AgentWatcher): Promise<boolean> {
    if (this.disposed || this.watchers.get(watcher.agentId) !== watcher) return Promise.resolve(false);
    if (!this.paseo) return Promise.resolve(false);

    clearTimeout(watcher.retryTimer);
    watcher.retryTimer = undefined;
    if (watcher.boundPaseo && watcher.boundPaseo !== this.paseo) {
      this.supersedeBackfill(watcher);
    }
    this.trackRelease(watcher.subscription);
    watcher.subscription = undefined;
    watcher.boundPaseo = null;
    watcher.readyPromise = undefined;
    watcher.ready = false;
    watcher.streamError = false;
    watcher.historyLoaded = false;
    watcher.backfillBuffers.clear();
    // Begin buffering live signals IMMEDIATELY before subscription.ready resolves or 4-way read slot opens!
    watcher.preBackfillBuffer = { signals: [], overflow: false };

    const observationGen = ++watcher.observationGen;
    const activePaseo = this.paseo;
    try {
      const handle = activePaseo.agents.ref(watcher.agentId);
      const sub = handle.timeline.subscribe((message) => {
        this.receiveTimelineMessage(watcher, observationGen, message);
      });
      if (this.disposed || this.watchers.get(watcher.agentId) !== watcher || watcher.observationGen !== observationGen) {
        this.trackRelease(sub);
        return Promise.resolve(false);
      }
      watcher.subscription = sub;
      watcher.boundPaseo = activePaseo;
      // Unified readyPromise guarantees failWatcher() runs BEFORE awaiting RPC callers inspect status!
      const readyPromise = sub.ready
        .then(() => {
          if (this.disposed || this.watchers.get(watcher.agentId) !== watcher || watcher.observationGen !== observationGen) {
            return false;
          }
          watcher.ready = true;
          this.requestBackfill(watcher);
          return true;
        })
        .catch(() => {
          if (!this.disposed && this.watchers.get(watcher.agentId) === watcher && watcher.observationGen === observationGen) {
            this.failWatcher(watcher);
          }
          return false;
        });
      watcher.readyPromise = readyPromise;
      return readyPromise;
    } catch {
      this.failWatcher(watcher);
      return Promise.resolve(false);
    }
  }

  subscribeAgent(
    agentId: string,
    listener: SnapshotListener,
    paseo?: PaseoApi,
    signal?: AbortSignal,
  ): () => void {
    if (this.disposed) throw new Error("会话洞察 未启用或已停止。");
    const releasePaseo = paseo ? this.registerPersistentPaseo(paseo, signal) : null;
    const watcher = this.ensureWatcher(agentId);
    this.cancelIdleRelease(watcher);
    watcher.subscribers.add(listener);

    try {
      listener(this.buildSnapshot(watcher));
    } catch {
      // Isolate listener errors
    }

    if (
      (!watcher.subscription || (this.paseo && watcher.boundPaseo !== this.paseo)) &&
      watcher.retryTimer === undefined &&
      this.paseo
    ) {
      void this.attachWatcher(watcher);
    }

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      watcher.subscribers.delete(listener);
      releasePaseo?.();
      this.maybeScheduleIdleRelease(watcher);
    };
  }

  async refreshAgent(agentId: string, paseo?: PaseoApi): Promise<AgentStatsSnapshot> {
    if (this.disposed) throw new Error("会话洞察 未启用或已停止。");
    if (paseo) this.attachPaseo(paseo, { ephemeral: true });
    const watcher = this.ensureWatcher(agentId);
    this.cancelIdleRelease(watcher);
    const capturedResetGen = watcher.resetGeneration;
    const capturedArchiveGen = this.archiveGenByAgent.get(agentId) ?? 0;
    const assertCurrent = () => {
      if (this.disposed || this.watchers.get(agentId) !== watcher) {
        throw new Error("会话洞察 未启用或已停止。");
      }
      if (watcher.resetGeneration !== capturedResetGen) {
        throw new Error("会话实测记录已重置，请重新刷新。");
      }
      if ((this.archiveGenByAgent.get(agentId) ?? 0) !== capturedArchiveGen) {
        throw new Error("会话已归档，请重新选择活跃会话。");
      }
    };

    try {
      if (!this.paseo) {
        assertCurrent();
        return this.buildSnapshot(watcher);
      }

      if (!watcher.subscription || watcher.streamError) {
        const ok = await this.attachWatcher(watcher);
        assertCurrent();
        if (!ok) {
          return this.buildSnapshot(watcher);
        }
      } else if (!watcher.ready && watcher.readyPromise) {
        const ok = await watcher.readyPromise;
        assertCurrent();
        if (!ok) {
          return this.buildSnapshot(watcher);
        }
      }

      if (!watcher.ready || watcher.streamError) {
        assertCurrent();
        return this.buildSnapshot(watcher);
      }

      for (let round = 0; round < 3; round += 1) {
        const startProjVer = watcher.projectionVersion;
        const queued =
          round === 0
            ? this.requestBackfill(watcher)
            : watcher.activeBackfillGen !== null || this.pendingReads.has(watcher) || this.requestBackfill(watcher);
        if (queued) {
          const done = new Promise<void>((resolve) => {
            watcher.pendingBackfillResolvers.push(resolve);
          });
          await done;
          assertCurrent();
          await watcher.commitChain;
          assertCurrent();
        }
        if (watcher.projectionVersion === startProjVer) break;
        if (!watcher.ready || watcher.streamError) break;
        if (round === 2) {
          throw new Error("会话时间线持续回退或重载变更中，请稍后刷新重试。");
        }
      }
      assertCurrent();
      const pendingEnrich = watcher.enrichmentPromise;
      if (pendingEnrich) {
        await pendingEnrich.catch(() => undefined);
        assertCurrent();
        await watcher.commitChain;
        assertCurrent();
      }
      return this.buildSnapshot(watcher);
    } finally {
      if (!this.disposed && this.watchers.get(agentId) === watcher) {
        this.maybeScheduleIdleRelease(watcher);
      }
    }
  }

  async resetAgent(agentId: string, paseo?: PaseoApi): Promise<AgentStatsSnapshot> {
    if (this.disposed) throw new Error("会话洞察 未启用或已停止。");
    if (paseo) this.attachPaseo(paseo, { ephemeral: true });
    const watcher = this.ensureWatcher(agentId);
    this.cancelIdleRelease(watcher);
    const capturedArchiveGen = this.archiveGenByAgent.get(agentId) ?? 0;

    // Transactional consistency: perform SQLite reset FIRST; if it fails, in-memory state stays untouched & live stream stays active!
    let nextResetGen = 0;
    try {
      nextResetGen = await this.enqueueCommit(watcher, () => {
        if ((this.archiveGenByAgent.get(agentId) ?? 0) !== capturedArchiveGen) {
          throw new Error("会话已归档，请重新选择活跃会话。");
        }
        this.store.resetAgent(agentId, this.now());
        // Preserve bounded completedTurnIds tombstones + add cleared active turnId so pre-reset hooks/events never hijack post-reset turns!
        rememberCompletedTurnId(watcher.completedTurnIds, watcher.liveTracker.getTurnId());
        const gen = ++watcher.resetGeneration;
        watcher.projectionVersion += 1;
        this.invalidateInspectionCache(agentId);
        watcher.turnEventVersion += 1;
        watcher.permissionEventVersion += 1;
        this.supersedeBackfill(watcher);
        watcher.liveTracker.reset();
        watcher.historyLoaded = false;
        watcher.historyHighSeq = -1;
        watcher.turns = [];
        watcher.counter = createStructuralCounter();
        watcher.counts = { ...ZERO_COUNTS };
        watcher.canonicalToolsByName = new Map();
        watcher.executionSummary = null;
        watcher.contextSummary = null;
        watcher.enrichment = null;
        watcher.enrichmentReqSeq += 1;
        watcher.lastEnrichmentFingerprint = "";
        watcher.enrichmentVersion += 1;
        watcher.persistedInsightsMeta = null;
        watcher.persistedOffsetCache = null;
        watcher.lastCanonicalAnchors = null;
        watcher.usageBaseline = emptyUsageBaseline();
        watcher.latestUsageAligned = false;
        watcher.latestUsageSeq = null;
        watcher.latestUsageTurnKey = null;
        watcher.partial = false;
        watcher.warning = "";
        watcher.storageError = "";
        watcher.loading = Boolean(this.paseo);
        this.pushNow(watcher, true);
        return gen;
      });
    } catch (error) {
      this.markStorageError(watcher, error);
      throw error;
    }

    const assertResetCurrent = () => {
      if (this.disposed || this.watchers.get(agentId) !== watcher) {
        throw new Error("会话洞察 未启用或已停止。");
      }
      if (watcher.resetGeneration !== nextResetGen) {
        throw new Error("会话实测重置已被后续操作取代。");
      }
      if ((this.archiveGenByAgent.get(agentId) ?? 0) !== capturedArchiveGen) {
        throw new Error("会话已归档，请重新选择活跃会话。");
      }
    };

    try {
      assertResetCurrent();
      if (this.paseo) {
        if (!watcher.subscription || watcher.streamError) {
          const ok = await this.attachWatcher(watcher);
          assertResetCurrent();
          if (!ok) {
            return this.buildSnapshot(watcher);
          }
        } else if (!watcher.ready && watcher.readyPromise) {
          const ok = await watcher.readyPromise;
          assertResetCurrent();
          if (!ok) {
            return this.buildSnapshot(watcher);
          }
        }
        if (watcher.ready && !watcher.streamError) {
          for (let round = 0; round < 3; round += 1) {
            const startProjVer = watcher.projectionVersion;
            const queued =
              round === 0
                ? this.requestBackfill(watcher)
                : watcher.activeBackfillGen !== null || this.pendingReads.has(watcher) || this.requestBackfill(watcher);
            if (queued) {
              const done = new Promise<void>((resolve) => {
                watcher.pendingBackfillResolvers.push(resolve);
              });
              await done;
              assertResetCurrent();
              await watcher.commitChain;
              assertResetCurrent();
            }
            if (watcher.projectionVersion === startProjVer) break;
            if (!watcher.ready || watcher.streamError) break;
            if (round === 2) {
              throw new Error("会话时间线持续回退或重载变更中，请稍后重试。");
            }
          }
        }
      }
      assertResetCurrent();
      return this.buildSnapshot(watcher);
    } finally {
      if (!this.disposed && this.watchers.get(agentId) === watcher) {
        this.maybeScheduleIdleRelease(watcher);
      }
    }
  }

  onHookAgentCreated(agent: { id: string; provider: string }, paseo: PaseoApi): void {
    if (this.disposed) return;
    this.attachPaseo(paseo, { ephemeral: true });
    const watcher = this.ensureWatcher(agent.id);
    watcher.agentMeta = { ...watcher.agentMeta, provider: agent.provider };
    this.commitBackground(watcher, () => {
      this.persistAgentMeta(watcher);
    });
  }

  onHookTurnBefore(agent: { id: string; provider: string }, turnId: string | null, paseo: PaseoApi): void {
    if (this.disposed) return;
    this.attachPaseo(paseo, { ephemeral: true });
    const watcher = this.ensureWatcher(agent.id);
    this.cancelIdleRelease(watcher);
    watcher.turnEventVersion += 1;
    watcher.latestUsageAligned = false;
    watcher.agentMeta = { ...watcher.agentMeta, provider: sanitizeModelIdentifier(agent.provider), status: "running" };
    if (!watcher.subscription) {
      void this.attachWatcher(watcher);
    }
    const prevClosed = watcher.liveTracker.beginTurn({
      turnId,
      provider: agent.provider,
      epoch: watcher.epoch,
      model: watcher.agentMeta.model,
      now: this.now(),
      completeObserved: true,
    });
    const resetGen = watcher.resetGeneration;
    if (prevClosed) {
      rememberCompletedTurnId(watcher.completedTurnIds, prevClosed.turnId);
      this.commitBackground(watcher, () => {
        if (watcher.resetGeneration !== resetGen) return;
        watcher.turns = this.store.upsertTurn(watcher.agentId, prevClosed);
        this.persistAgentMeta(watcher);
      });
    }
    this.schedulePush(watcher, true);
  }

  onHookTurnAfter(
    agent: { id: string; provider: string },
    turnId: string | null,
    outcome: "completed" | "failed" | "canceled",
    paseo: PaseoApi,
  ): void {
    if (this.disposed) return;
    this.attachPaseo(paseo, { ephemeral: true });
    const watcher = this.ensureWatcher(agent.id);
    const resetGen = watcher.resetGeneration;
    watcher.turnEventVersion += 1;
    watcher.agentMeta = { ...watcher.agentMeta, provider: agent.provider, status: outcome === "failed" ? "error" : "idle" };

    const normalizedTurnId = turnId?.trim() || null;
    const alreadyCompleted = Boolean(normalizedTurnId && watcher.completedTurnIds.has(normalizedTurnId));
    if (normalizedTurnId) rememberCompletedTurnId(watcher.completedTurnIds, normalizedTurnId);

    const activeTurnId = watcher.liveTracker.getTurnId();
    // Never let a late turn.after(T1) close a newer un-ID'd turn T2!
    if (
      !alreadyCompleted &&
      watcher.liveTracker.isActive() &&
      (!normalizedTurnId || !activeTurnId || activeTurnId === normalizedTurnId)
    ) {
      const turnKey = watcher.liveTracker.getTurnKey() ?? (normalizedTurnId ? `turn:${normalizedTurnId}` : `live:${this.now()}`);
      // Hook turn.after carries no usage -> break cumulative continuity across completed/failed/canceled gap
      if (classifyProviderUsageScope(agent.provider) === "cumulative") {
        const delta = resolveTurnUsageDelta({
          provider: agent.provider,
          usageScopeKey: watcher.usageScopeKey,
          turnKey,
          usage: undefined,
          baseline: watcher.usageBaseline,
        });
        watcher.usageBaseline = delta.nextBaseline;
      }
      const finished = watcher.liveTracker.finishTurn({
        outcome,
        now: this.now(),
        provider: agent.provider,
      });
      if (finished) {
        rememberCompletedTurnId(watcher.completedTurnIds, finished.turnId);
        this.commitBackground(watcher, () => {
          if (watcher.resetGeneration !== resetGen) return;
          watcher.turns = this.store.upsertTurn(watcher.agentId, finished);
          this.persistAgentMeta(watcher);
          this.pushNow(watcher, true);
        });
      }
    }

    if (watcher.ready && !watcher.streamError) {
      this.requestBackfill(watcher);
    } else if (!watcher.subscription) {
      void this.attachWatcher(watcher);
    }
    this.maybeScheduleIdleRelease(watcher);
  }

  onHookPermissionBefore(agent: { id: string; provider: string }, requestId: string, paseo: PaseoApi): void {
    if (this.disposed) return;
    this.attachPaseo(paseo, { ephemeral: true });
    const watcher = this.ensureWatcher(agent.id);
    watcher.permissionEventVersion += 1;
    watcher.liveTracker.observeEvent(
      {
        type: "permission_requested",
        provider: agent.provider,
        request: { id: requestId, provider: agent.provider, name: "permission", kind: "other" },
      },
      this.now(),
    );
    this.schedulePush(watcher, true);
  }

  onHookPermissionAfter(agent: { id: string; provider: string }, requestId: string, paseo: PaseoApi): void {
    if (this.disposed) return;
    this.attachPaseo(paseo, { ephemeral: true });
    const watcher = this.ensureWatcher(agent.id);
    watcher.permissionEventVersion += 1;
    watcher.liveTracker.observeEvent(
      {
        type: "permission_resolved",
        provider: agent.provider,
        requestId,
        resolution: { behavior: "allow" },
      },
      this.now(),
    );
    this.schedulePush(watcher, true);
  }

  onHookAgentClosed(agent: { id: string; provider?: string }, paseo: PaseoApi): void {
    if (this.disposed) return;
    this.attachPaseo(paseo, { ephemeral: true });
    const watcher = this.watchers.get(agent.id);
    if (!watcher) return;
    const resetGen = watcher.resetGeneration;
    if (watcher.liveTracker.isActive()) {
      watcher.turnEventVersion += 1;
      const finished = watcher.liveTracker.finishTurn({
        outcome: "canceled",
        now: this.now(),
        provider: agent.provider ?? watcher.agentMeta.provider,
      });
      if (finished) {
        rememberCompletedTurnId(watcher.completedTurnIds, finished.turnId);
        this.commitBackground(watcher, () => {
          if (watcher.resetGeneration !== resetGen) return;
          watcher.turns = this.store.upsertTurn(watcher.agentId, finished);
          this.persistAgentMeta(watcher);
          this.pushNow(watcher, true);
        });
      }
    }
    this.maybeScheduleIdleRelease(watcher);
  }

  /**
   * Independent archive handler: clears persisted `local_offset_cache` by `agentId` even when
   * no active watcher exists in memory, and bumps archive generation to block pre-archive write-backs.
   */
  onHookAgentArchived(agent: { id: string; provider?: string }, paseo: PaseoApi): void {
    if (this.disposed) return;
    this.attachPaseo(paseo, { ephemeral: true });
    const nextArchiveGen = (this.archiveGenByAgent.get(agent.id) ?? 0) + 1;
    this.archiveGenByAgent.set(agent.id, nextArchiveGen);
    this.invalidateInspectionCache(agent.id);

    const watcher = this.watchers.get(agent.id);
    if (watcher) {
      watcher.projectionVersion += 1;
      watcher.enrichment = null;
      watcher.enrichmentReqSeq += 1;
      watcher.lastEnrichmentFingerprint = "";
      watcher.enrichmentVersion += 1;
      watcher.persistedOffsetCache = null;
      this.supersedeBackfill(watcher);
      this.commitBackground(watcher, () => {
        if (this.disposed) return;
        this.store.clearOffsetCache(agent.id);
      });
      this.onHookAgentClosed(agent, paseo);
      return;
    }

    try {
      this.store.clearOffsetCache(agent.id);
    } catch {
      // Ignore offset cache cleanup failure on archived agent without watcher
    }
  }

  onHookAgentEnded(agent: { id: string; provider?: string }, paseo: PaseoApi): void {
    this.onHookAgentClosed(agent, paseo);
  }

  getSnapshot(agentId: string): AgentStatsSnapshot {
    if (this.disposed) return createEmptySnapshot(agentId, "error", "会话洞察 未启用或已停止。");
    const watcher = this.ensureWatcher(agentId);
    return this.buildSnapshot(watcher);
  }

  private projectRetainedTimelineItem(item: CanonicalTimelineEntry["item"]): CanonicalTimelineEntry["item"] {
    // Strip unused SDK fields (`tool_call.metadata`, `tool_call.agentMessage`) so arbitrary metadata blobs never consume cache memory!
    if (item.type === "tool_call") {
      if (item.status === "failed") {
        return {
          type: "tool_call",
          callId: item.callId,
          name: item.name,
          status: "failed",
          detail: item.detail,
          error: item.error,
        };
      }
      return {
        type: "tool_call",
        callId: item.callId,
        name: item.name,
        status: item.status,
        detail: item.detail,
        error: null,
      };
    }
    return item;
  }

  private estimateEntryBytes(entry: CanonicalTimelineEntry): number {
    const serialized = JSON.stringify(entry);
    return 128 + (serialized ? Buffer.byteLength(serialized, "utf8") * 2 : 0);
  }

  private async loadOrFetchInspectionCache(
    watcher: AgentWatcher,
    capturedResetGen: number,
    capturedConfigGen: number,
    capturedArchiveGen: number,
  ) {
    const assertActive = () => {
      if (this.disposed || this.watchers.get(watcher.agentId) !== watcher) {
        throw new Error("会话洞察 未启用或已停止。");
      }
      if (watcher.resetGeneration !== capturedResetGen) {
        throw new Error("会话实测记录已重置，请重新刷新视图。");
      }
      if (this.enrichmentConfigGen !== capturedConfigGen) {
        throw new Error("本地日志增强配置已变更，请重新刷新视图。");
      }
      if ((this.archiveGenByAgent.get(watcher.agentId) ?? 0) !== capturedArchiveGen) {
        throw new Error("会话已归档，请重新选择活跃会话。");
      }
    };

    assertActive();

    if (!this.paseo) {
      const calibration = recomputeCalibration(watcher.turns, watcher.agentMeta.provider);
      const liveTurn = watcher.liveTracker.getSnapshot(this.now(), calibration.factor);
      const emptyFull = buildSessionInspection({
        agentId: watcher.agentId,
        provider: watcher.agentMeta.provider,
        epoch: watcher.epoch,
        incarnation: watcher.incarnation,
        projectionVersion: watcher.projectionVersion,
        enrichmentVersion: watcher.enrichmentVersion,
        entries: [],
        retirements: [],
        persistedTurns: watcher.turns,
        liveTurn,
        latestUsage: watcher.latestUsage,
        latestUsageSeq: watcher.latestUsageSeq,
        latestUsageAligned: watcher.historyLoaded ? this.isWatcherUsageAligned(watcher) : undefined,
        calibrationFactor: calibration.factor,
        truncated: false,
        enrichment: watcher.enrichment,
        now: this.now(),
      });
      return {
        resetGeneration: capturedResetGen,
        enrichmentConfigGen: capturedConfigGen,
        projectionVersion: watcher.projectionVersion,
        enrichmentVersion: watcher.enrichmentVersion,
        epoch: watcher.epoch,
        highSeq: -1,
        truncated: false,
        localBacked: false,
        entries: [],
        retirements: [],
        enrichment: watcher.enrichment,
        full: emptyFull,
      };
    }

    if (!watcher.subscription && watcher.retryTimer === undefined) {
      void this.attachWatcher(watcher);
    }

    const existing = this.inspectionCache.get(watcher.agentId);
    const requiredSeq = Math.max(watcher.lastSeq, watcher.historyHighSeq);
    if (
      existing &&
      existing.resetGeneration === capturedResetGen &&
      existing.enrichmentConfigGen === capturedConfigGen &&
      existing.projectionVersion === watcher.projectionVersion &&
      existing.enrichmentVersion === watcher.enrichmentVersion &&
      existing.highSeq >= requiredSeq &&
      (requiredSeq >= 0 || watcher.epoch === null || existing.epoch === watcher.epoch)
    ) {
      const calibration = recomputeCalibration(watcher.turns, watcher.agentMeta.provider);
      const liveTurn = watcher.liveTracker.getSnapshot(this.now(), calibration.factor);
      const refreshedFull = buildSessionInspection({
        agentId: watcher.agentId,
        provider: watcher.agentMeta.provider,
        epoch: existing.epoch,
        incarnation: watcher.incarnation,
        projectionVersion: existing.projectionVersion,
        enrichmentVersion: existing.enrichmentVersion,
        entries: existing.entries,
        retirements: existing.retirements,
        persistedTurns: watcher.turns,
        liveTurn,
        latestUsage: watcher.latestUsage,
        latestUsageSeq: watcher.latestUsageSeq,
        latestUsageAligned: watcher.historyLoaded ? this.isWatcherUsageAligned(watcher) : undefined,
        calibrationFactor: calibration.factor,
        truncated: existing.truncated,
        localBacked: existing.localBacked,
        enrichment: existing.enrichment,
        now: this.now(),
      });
      const updated = { ...existing, full: refreshedFull };
      this.putInspectionCache(watcher.agentId, updated);
      return updated;
    }

    const handle = this.paseo.agents.ref(watcher.agentId);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      assertActive();
      const startProjVer = watcher.projectionVersion;
      const startTurnVer = watcher.turnEventVersion;
      const startPermVer = watcher.permissionEventVersion;
      let cursor: TimelinePage["startCursor"] = null;
      const pages: CanonicalTimelineEntry[][] = [];
      const allRetirements: TimelineRetirement[] = [];
      let latestSanitizedAgent: SanitizedAgentSnapshot | null = null;
      let resolvedEpoch: string | null = null;
      let highSeq = -1;
      let totalBytes = 0;
      let truncated = false;
      let raced = false;

      for (let pageCount = 0; pageCount < MAX_INSPECT_PAGES; pageCount += 1) {
        if (pageCount > 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          assertActive();
          if (watcher.projectionVersion !== startProjVer) {
            raced = true;
            break;
          }
        }
        const response = await handle.timeline.refetch({
          direction: cursor ? "before" : "tail",
          ...(cursor ? { cursor } : {}),
          limit: INSPECT_PAGE_SIZE,
          projection: "canonical",
        });
        assertActive();
        if (watcher.projectionVersion !== startProjVer) {
          raced = true;
          break;
        }
        if (response.error || response.agentId !== watcher.agentId) {
          throw new Error(response.error || "读取会话时间线失败");
        }
        if (resolvedEpoch !== null && response.epoch !== resolvedEpoch) {
          raced = true;
          break;
        }
        resolvedEpoch = response.epoch;
        if (!latestSanitizedAgent && response.agent) {
          latestSanitizedAgent = sanitizeAgentSnapshot(response.agent);
        }
        if (response.staleCursor || response.gap) {
          truncated = true;
          break;
        }
        if (response.retirements) {
          for (const r of response.retirements) {
            allRetirements.push({ seq: r.seq, retireFromSeq: r.retireFromSeq });
          }
        }

        // Enforce 12 MiB retention budget on complete projected canonical entries BEFORE accepting (newest-to-oldest within each page)
        const acceptedNewestFirst: CanonicalTimelineEntry[] = [];
        let budgetExceeded = false;
        for (let i = response.entries.length - 1; i >= 0; i -= 1) {
          const entry = response.entries[i]!;
          highSeq = Math.max(highSeq, entry.seqEnd);
          const projectedItem = this.projectRetainedTimelineItem(entry.item);
          const cleanMetrics = sanitizePersistedSessionMetrics(entry.turnMetrics);
          const projectedEntry: CanonicalTimelineEntry = {
            provider: entry.provider,
            item: projectedItem,
            turnId: entry.turnId,
            timestamp: entry.timestamp,
            seqStart: entry.seqStart,
            seqEnd: entry.seqEnd,
            ...(cleanMetrics.length > 0 ? { turnMetrics: cleanMetrics } : {}),
          };
          const entryBytes = this.estimateEntryBytes(projectedEntry);
          if (totalBytes + entryBytes > MAX_INSPECT_BYTES) {
            budgetExceeded = true;
            truncated = true;
            break;
          }
          totalBytes += entryBytes;
          acceptedNewestFirst.push(projectedEntry);
        }
        if (acceptedNewestFirst.length > 0) {
          pages.push(acceptedNewestFirst.toReversed());
        }
        if (budgetExceeded) break;

        if (!response.hasOlder) break;
        if (
          pageCount + 1 >= MAX_INSPECT_PAGES ||
          totalBytes >= MAX_INSPECT_BYTES ||
          !response.startCursor ||
          response.startCursor.epoch !== response.epoch ||
          (cursor && response.startCursor.seq >= cursor.seq)
        ) {
          truncated = true;
          break;
        }
        cursor = response.startCursor;
      }

      if (raced) continue;

      assertActive();
      if (watcher.projectionVersion !== startProjVer) continue;

      if (latestSanitizedAgent) {
        this.applySanitizedAgentMeta(
          watcher,
          latestSanitizedAgent,
          watcher.turnEventVersion === startTurnVer,
          watcher.permissionEventVersion === startPermVer,
        );
      }

      const orderedEntries: CanonicalTimelineEntry[] = [];
      for (const p of pages.toReversed()) {
        for (const entry of p) orderedEntries.push(entry);
      }

      const fullAnchors = this.buildCanonicalAnchorsFromFull(orderedEntries, allRetirements, truncated);
      watcher.lastCanonicalAnchors = fullAnchors;
      const enrichment = await this.refreshWatcherLocalEnrichment(watcher, fullAnchors, {
        capturedProjectionVersion: startProjVer,
        capturedArchiveGen: capturedArchiveGen,
        capturedResetGen: capturedResetGen,
        capturedConfigGen: capturedConfigGen,
        readOnlyInspection: true,
      });
      assertActive();
      if (watcher.projectionVersion !== startProjVer || !enrichment) continue;
      const capturedEnrichVer = watcher.enrichmentVersion;

      // Zero-truncation local recovery: when Paseo paged refetch hit 32 pages / 12 MiB truncation
      // AND local log enrichment succeeded on a confirmed active path, project full history from local offset index!
      const useLocalFullHistory = Boolean(
        truncated &&
          enrichment &&
          enrichment.status.mode === "local" &&
          enrichment.localEntries.length > orderedEntries.length,
      );
      const effectiveEntries = useLocalFullHistory && enrichment ? enrichment.localEntries : orderedEntries;
      const effectiveRetirements = useLocalFullHistory ? [] : allRetirements;
      const effectiveTruncated = useLocalFullHistory ? false : truncated;

      const calibration = recomputeCalibration(watcher.turns, watcher.agentMeta.provider);
      const liveTurn = watcher.liveTracker.getSnapshot(this.now(), calibration.factor);
      const epoch = resolvedEpoch ?? watcher.epoch;
      const full = buildSessionInspection({
        agentId: watcher.agentId,
        provider: watcher.agentMeta.provider,
        epoch,
        incarnation: watcher.incarnation,
        projectionVersion: startProjVer,
        enrichmentVersion: capturedEnrichVer,
        entries: effectiveEntries,
        retirements: effectiveRetirements,
        persistedTurns: watcher.turns,
        liveTurn,
        latestUsage: watcher.latestUsage,
        latestUsageSeq: watcher.latestUsageSeq,
        latestUsageAligned: watcher.historyLoaded ? this.isWatcherUsageAligned(watcher) : undefined,
        calibrationFactor: calibration.factor,
        truncated: effectiveTruncated,
        localBacked: useLocalFullHistory,
        enrichment,
        now: this.now(),
      });

      assertActive();
      if (watcher.projectionVersion !== startProjVer || watcher.enrichmentVersion !== capturedEnrichVer) continue;

      const cacheEntry = {
        resetGeneration: capturedResetGen,
        enrichmentConfigGen: capturedConfigGen,
        projectionVersion: startProjVer,
        enrichmentVersion: capturedEnrichVer,
        epoch,
        highSeq,
        truncated: effectiveTruncated,
        localBacked: useLocalFullHistory,
        entries: effectiveEntries,
        retirements: effectiveRetirements,
        enrichment,
        full,
      };
      this.putInspectionCache(watcher.agentId, cacheEntry);
      return cacheEntry;
    }

    throw new Error("会话时间线正在回退或重载变更中，请稍后刷新重试。");
  }

  async inspectSession(agentId: string, revision?: string, paseo?: PaseoApi): Promise<SessionInspectionResponse> {
    if (this.disposed) throw new Error("会话洞察 未启用或已停止。");
    if (paseo) this.attachPaseo(paseo, { ephemeral: true });
    const watcher = this.ensureWatcher(agentId);
    this.cancelIdleRelease(watcher);
    const capturedResetGen = watcher.resetGeneration;
    const capturedConfigGen = this.enrichmentConfigGen;
    const capturedArchiveGen = this.archiveGenByAgent.get(agentId) ?? 0;
    try {
      const cached = await this.loadOrFetchInspectionCache(
        watcher,
        capturedResetGen,
        capturedConfigGen,
        capturedArchiveGen,
      );
      if (this.disposed || this.watchers.get(agentId) !== watcher) {
        throw new Error("会话洞察 未启用或已停止。");
      }
      if (
        watcher.resetGeneration !== capturedResetGen ||
        this.enrichmentConfigGen !== capturedConfigGen ||
        watcher.projectionVersion !== cached.projectionVersion ||
        (this.archiveGenByAgent.get(agentId) ?? 0) !== capturedArchiveGen
      ) {
        throw new Error("会话视图在读取期间已变更、重置或归档，请重新刷新。");
      }
      if (revision && cached.full.revision === revision) {
        return { mode: "unchanged", revision: cached.full.revision };
      }
      return cached.full;
    } finally {
      if (!this.disposed && this.watchers.get(agentId) === watcher) {
        this.maybeScheduleIdleRelease(watcher);
      }
    }
  }

  async getActionDetail(
    input: {
      agentId: string;
      snapshotToken: string;
      actionId: string;
      seqStart: number;
      seqEnd: number;
      callId?: string | null;
      expandFull?: boolean;
      charOffset?: number;
    },
    paseo?: PaseoApi,
  ): Promise<ActionDetailPayload> {
    if (this.disposed) throw new Error("会话洞察 未启用或已停止。");
    if (paseo) this.attachPaseo(paseo, { ephemeral: true });
    const watcher = this.ensureWatcher(input.agentId);
    this.cancelIdleRelease(watcher);
    const capturedResetGen = watcher.resetGeneration;
    const capturedConfigGen = this.enrichmentConfigGen;
    const capturedArchiveGen = this.archiveGenByAgent.get(input.agentId) ?? 0;
    try {
      const cached = await this.loadOrFetchInspectionCache(
        watcher,
        capturedResetGen,
        capturedConfigGen,
        capturedArchiveGen,
      );
      if (this.disposed || this.watchers.get(input.agentId) !== watcher) {
        throw new Error("会话洞察 未启用或已停止。");
      }
      if (
        watcher.resetGeneration !== capturedResetGen ||
        this.enrichmentConfigGen !== capturedConfigGen ||
        watcher.projectionVersion !== cached.projectionVersion ||
        watcher.enrichmentVersion !== cached.enrichmentVersion ||
        (this.archiveGenByAgent.get(input.agentId) ?? 0) !== capturedArchiveGen
      ) {
        throw new Error("会话实测记录、配置、快照已变更或会话已归档，请刷新后重试。");
      }
      if (cached.full.snapshotToken !== input.snapshotToken) {
        throw new Error("视图快照已过期或会话已回退，请刷新后重新选择动作。");
      }
      if (input.seqEnd < input.seqStart || isSpanRetired(input.seqStart, input.seqEnd, cached.retirements)) {
        throw new Error("目标动作已在会话回退中撤回，请刷新时间轴。");
      }
      const node = cached.full.timeline.actions.find((a) => a.actionId === input.actionId);
      if (!node) {
        throw new Error("未找到对应动作节点，可能已撤回或超出保留历史范围。");
      }
      if (input.seqStart !== node.seqStart || input.seqEnd !== node.seqEnd) {
        throw new Error("目标动作序号区间与当前快照不一致，请刷新时间轴。");
      }
      if (input.callId !== undefined && input.callId !== null && node.callId !== input.callId) {
        throw new Error("目标动作调用标识与当前快照不一致，请刷新时间轴。");
      }

      // Zero-copy validated slice read from local log (supports callId, apiStepId for assistant/reasoning, AND localSeq!)
      let overrideFullRecord: Record<string, unknown> | null = null;
      const enrichment = cached.enrichment;
      if (enrichment && enrichment.status.mode === "local") {
        const binding =
          (node.callId ? enrichment.offsetByCallId.get(node.callId) : undefined) ??
          (node.apiStepId ? enrichment.offsetByApiStepId?.get(node.apiStepId) : undefined) ??
          (cached.localBacked ? enrichment.offsetByLocalSeq.get(node.seqStart) : undefined);
        const preferredRef =
          binding && (input.expandFull || (input.charOffset ?? 0) > 0 || cached.localBacked)
            ? (binding.fullRef ?? binding.primaryRef)
            : (binding?.fullRef ?? null);
        if (preferredRef) {
          const slice = await this.localEnricher.readValidatedRecord(preferredRef);
          if (
            this.disposed ||
            this.watchers.get(input.agentId) !== watcher ||
            watcher.resetGeneration !== capturedResetGen ||
            this.enrichmentConfigGen !== capturedConfigGen ||
            watcher.projectionVersion !== cached.projectionVersion ||
            watcher.enrichmentVersion !== cached.enrichmentVersion ||
            (this.archiveGenByAgent.get(input.agentId) ?? 0) !== capturedArchiveGen
          ) {
            throw new Error("会话实测记录、配置、快照已变更或会话已归档，请刷新后重试。");
          }
          if (!slice.ok) {
            if (slice.stale) {
              this.invalidateInspectionCache(input.agentId);
              watcher.projectionVersion += 1;
              throw new Error(slice.reason);
            }
          } else {
            overrideFullRecord = slice.record;
          }
        }
      }

      return buildActionDetailFromEntries({
        agentId: input.agentId,
        snapshotToken: cached.full.snapshotToken,
        node,
        entries: cached.entries,
        retirements: cached.retirements,
        expandFull: input.expandFull,
        charOffset: input.charOffset,
        overrideFullRecord,
      });
    } finally {
      if (!this.disposed && this.watchers.get(input.agentId) === watcher) {
        this.maybeScheduleIdleRelease(watcher);
      }
    }
  }

  async stop(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.liveTickTimer);
    this.inspectionCache.clear();
    for (const entry of [...this.persistentPaseoEntries]) {
      entry.cleanup();
    }
    this.persistentPaseoEntries.length = 0;
    this.persistentPaseo = null;
    for (const watcher of [...this.watchers.values()]) {
      this.releaseWatcher(watcher);
    }
    this.watchers.clear();
    this.pendingReads.clear();
    await Promise.allSettled([...this.releases]);
    this.store.close();
  }
}
