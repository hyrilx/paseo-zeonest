import type { PaseoApi, PaseoAgent, PaseoAgentHandle, PaseoAgentTimelineEvent } from "@getpaseo/client";
import type { AgentMetric, AgentUsage } from "@getpaseo/protocol/agent-types";
import {
  createEmptySnapshot,
  type ActionDetailPayload,
  type AgentMeta,
  type AgentStatsSnapshot,
  type SessionCounts,
  type SessionInspectionFull,
  type SessionInspectionResponse,
} from "../shared/contracts";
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
import { StatsStore, type PersistedAgentRecord } from "./stats-store";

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
  lastSeq: number;
  countSeq: number;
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
  turns: PersistedTurnRecord[];
  counts: SessionCounts;
  partial: boolean;
  warning: string;
  /** Stream/transport failure (blocks broken stream until reconnect). */
  streamError: boolean;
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

export class SessionStatsService {
  readonly store: StatsStore;
  private paseo: PaseoApi | null;
  private readonly rawNow: () => number;
  private lastMonotonicNow = 0;
  private readonly retryMs: number;
  private readonly graceMs: number;
  private readonly pushThrottleMs: number;
  private readonly liveTickTimer: ReturnType<typeof setInterval>;

  private readonly watchers = new Map<string, AgentWatcher>();
  private readonly inspectionCache = new Map<
    string,
    {
      resetGeneration: number;
      projectionVersion: number;
      epoch: string | null;
      highSeq: number;
      truncated: boolean;
      entries: CanonicalTimelineEntry[];
      retirements: TimelineRetirement[];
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
    this.paseo = options.paseo ?? null;
    this.rawNow = options.now ?? (() => Date.now());
    this.retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
    this.graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
    this.pushThrottleMs = options.pushThrottleMs ?? DEFAULT_PUSH_THROTTLE_MS;
    const tickMs = options.liveTickMs ?? DEFAULT_LIVE_TICK_MS;
    this.liveTickTimer = setInterval(() => {
      this.tickActiveWatchers();
    }, tickMs);
    this.liveTickTimer.unref?.();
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

  attachPaseo(paseo: PaseoApi): void {
    if (this.disposed) return;
    const prev = this.paseo;
    this.paseo = paseo;
    if (prev !== paseo) {
      for (const watcher of this.watchers.values()) {
        if (!watcher.subscription && (watcher.subscribers.size > 0 || watcher.liveTracker.isActive())) {
          this.attachWatcher(watcher);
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
      countSeq: -1,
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
      turns: loaded?.turns ?? [],
      counts: loaded?.record.counts ?? { ...ZERO_COUNTS },
      partial: loaded?.record.partial ?? false,
      warning: "",
      streamError: false,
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
      updatedAt: now,
    });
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
      projectionVersion: number;
      epoch: string | null;
      highSeq: number;
      truncated: boolean;
      entries: CanonicalTimelineEntry[];
      retirements: TimelineRetirement[];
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
  ): void {
    const epochChanged = watcher.epoch !== null && watcher.epoch !== nextEpoch;
    watcher.epoch = nextEpoch;
    if (!epochChanged) return;

    watcher.projectionVersion += 1;
    this.invalidateInspectionCache(watcher.agentId);
    watcher.executionSummary = null;
    watcher.contextSummary = null;
    watcher.lastSeq = -1;
    watcher.countSeq = -1;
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
    const isCurrent = () =>
      !this.disposed &&
      this.watchers.get(watcher.agentId) === watcher &&
      watcher.backfillGen === backfillGen &&
      watcher.resetGeneration === resetGen;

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
          this.applyEpochTransition(watcher, epoch, true, false);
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
        watcher.historyLoaded = true;
        watcher.loading = false;
        watcher.streamError = false;
        watcher.partial = bufferPartial;
        watcher.warning = bufferPartial ? "部分历史或跨代际记录未能完全对账，已保留既有实测数据。" : "";
        this.persistAgentMeta(watcher);
        this.pushNow(watcher, true);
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
      watcher.latestUsage = null;
      watcher.latestUsageSeq = null;
      watcher.latestUsageTurnKey = null;
      watcher.latestUsageAligned = false;
      this.supersedeBackfill(watcher);
      this.ensurePreBackfillBuffer(watcher);
      this.commitBackground(watcher, () => {
        if (watcher.resetGeneration !== resetGen) return;
        watcher.turns = this.store.applyRetirements(watcher.agentId, rewindEpoch, [{ retireFromSeq, seq }]);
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
          watcher.latestUsage = event.usage;
          watcher.latestUsageSeq = msgSeq ?? (watcher.lastSeq >= 0 ? watcher.lastSeq : null);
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
    this.trackRelease(watcher.subscription);
    watcher.subscription = undefined;
    watcher.readyPromise = undefined;
    watcher.ready = false;
    watcher.streamError = false;
    watcher.historyLoaded = false;
    watcher.backfillBuffers.clear();
    // Begin buffering live signals IMMEDIATELY before subscription.ready resolves or 4-way read slot opens!
    watcher.preBackfillBuffer = { signals: [], overflow: false };

    const observationGen = ++watcher.observationGen;
    try {
      const handle = this.paseo.agents.ref(watcher.agentId);
      const sub = handle.timeline.subscribe((message) => {
        this.receiveTimelineMessage(watcher, observationGen, message);
      });
      if (this.disposed || this.watchers.get(watcher.agentId) !== watcher || watcher.observationGen !== observationGen) {
        this.trackRelease(sub);
        return Promise.resolve(false);
      }
      watcher.subscription = sub;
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

  subscribeAgent(agentId: string, listener: SnapshotListener, paseo?: PaseoApi): () => void {
    if (this.disposed) throw new Error("会话洞察 未启用或已停止。");
    if (paseo) this.attachPaseo(paseo);
    const watcher = this.ensureWatcher(agentId);
    this.cancelIdleRelease(watcher);
    watcher.subscribers.add(listener);

    try {
      listener(this.buildSnapshot(watcher));
    } catch {
      // Isolate listener errors
    }

    if (!watcher.subscription && watcher.retryTimer === undefined && this.paseo) {
      void this.attachWatcher(watcher);
    }

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      watcher.subscribers.delete(listener);
      this.maybeScheduleIdleRelease(watcher);
    };
  }

  async refreshAgent(agentId: string, paseo?: PaseoApi): Promise<AgentStatsSnapshot> {
    if (this.disposed) throw new Error("会话洞察 未启用或已停止。");
    if (paseo) this.attachPaseo(paseo);
    const watcher = this.ensureWatcher(agentId);
    this.cancelIdleRelease(watcher);
    const capturedResetGen = watcher.resetGeneration;
    const assertCurrent = () => {
      if (this.disposed || this.watchers.get(agentId) !== watcher) {
        throw new Error("会话洞察 未启用或已停止。");
      }
      if (watcher.resetGeneration !== capturedResetGen) {
        throw new Error("会话实测记录已重置，请重新刷新。");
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
      return this.buildSnapshot(watcher);
    } finally {
      if (!this.disposed && this.watchers.get(agentId) === watcher) {
        this.maybeScheduleIdleRelease(watcher);
      }
    }
  }

  async resetAgent(agentId: string, paseo?: PaseoApi): Promise<AgentStatsSnapshot> {
    if (this.disposed) throw new Error("会话洞察 未启用或已停止。");
    if (paseo) this.attachPaseo(paseo);
    const watcher = this.ensureWatcher(agentId);
    this.cancelIdleRelease(watcher);

    // Transactional consistency: perform SQLite reset FIRST; if it fails, in-memory state stays untouched & live stream stays active!
    let nextResetGen = 0;
    try {
      nextResetGen = await this.enqueueCommit(watcher, () => {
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
        watcher.turns = [];
        watcher.counter = createStructuralCounter();
        watcher.counts = { ...ZERO_COUNTS };
        watcher.canonicalToolsByName = new Map();
        watcher.executionSummary = null;
        watcher.contextSummary = null;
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
    this.attachPaseo(paseo);
    const watcher = this.ensureWatcher(agent.id);
    watcher.agentMeta = { ...watcher.agentMeta, provider: agent.provider };
    this.commitBackground(watcher, () => {
      this.persistAgentMeta(watcher);
    });
  }

  onHookTurnBefore(agent: { id: string; provider: string }, turnId: string | null, paseo: PaseoApi): void {
    if (this.disposed) return;
    this.attachPaseo(paseo);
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
    this.attachPaseo(paseo);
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
    this.attachPaseo(paseo);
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
    this.attachPaseo(paseo);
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

  onHookAgentEnded(agent: { id: string; provider?: string }, paseo: PaseoApi): void {
    if (this.disposed) return;
    this.attachPaseo(paseo);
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
  ) {
    const assertActive = () => {
      if (this.disposed || this.watchers.get(watcher.agentId) !== watcher) {
        throw new Error("会话洞察 未启用或已停止。");
      }
      if (watcher.resetGeneration !== capturedResetGen) {
        throw new Error("会话实测记录已重置，请重新刷新视图。");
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
        entries: [],
        retirements: [],
        persistedTurns: watcher.turns,
        liveTurn,
        latestUsage: watcher.latestUsage,
        latestUsageSeq: watcher.latestUsageSeq,
        latestUsageAligned: watcher.historyLoaded ? this.isWatcherUsageAligned(watcher) : undefined,
        calibrationFactor: calibration.factor,
        truncated: false,
        now: this.now(),
      });
      return {
        resetGeneration: capturedResetGen,
        projectionVersion: watcher.projectionVersion,
        epoch: watcher.epoch,
        highSeq: -1,
        truncated: false,
        entries: [],
        retirements: [],
        full: emptyFull,
      };
    }

    if (!watcher.subscription && watcher.retryTimer === undefined) {
      void this.attachWatcher(watcher);
    }

    const existing = this.inspectionCache.get(watcher.agentId);
    if (
      existing &&
      existing.resetGeneration === capturedResetGen &&
      existing.projectionVersion === watcher.projectionVersion &&
      watcher.lastSeq >= 0 &&
      existing.highSeq >= watcher.lastSeq
    ) {
      const calibration = recomputeCalibration(watcher.turns, watcher.agentMeta.provider);
      const liveTurn = watcher.liveTracker.getSnapshot(this.now(), calibration.factor);
      const refreshedFull = buildSessionInspection({
        agentId: watcher.agentId,
        provider: watcher.agentMeta.provider,
        epoch: existing.epoch,
        incarnation: watcher.incarnation,
        projectionVersion: existing.projectionVersion,
        entries: existing.entries,
        retirements: existing.retirements,
        persistedTurns: watcher.turns,
        liveTurn,
        latestUsage: watcher.latestUsage,
        latestUsageSeq: watcher.latestUsageSeq,
        latestUsageAligned: watcher.historyLoaded ? this.isWatcherUsageAligned(watcher) : undefined,
        calibrationFactor: calibration.factor,
        truncated: existing.truncated,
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
        if (response.staleCursor || response.gap) {
          truncated = true;
          break;
        }
        if (!latestSanitizedAgent && response.agent) {
          latestSanitizedAgent = sanitizeAgentSnapshot(response.agent);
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

      const calibration = recomputeCalibration(watcher.turns, watcher.agentMeta.provider);
      const liveTurn = watcher.liveTracker.getSnapshot(this.now(), calibration.factor);
      const epoch = resolvedEpoch ?? watcher.epoch;
      const full = buildSessionInspection({
        agentId: watcher.agentId,
        provider: watcher.agentMeta.provider,
        epoch,
        incarnation: watcher.incarnation,
        projectionVersion: startProjVer,
        entries: orderedEntries,
        retirements: allRetirements,
        persistedTurns: watcher.turns,
        liveTurn,
        latestUsage: watcher.latestUsage,
        latestUsageSeq: watcher.latestUsageSeq,
        latestUsageAligned: watcher.historyLoaded ? this.isWatcherUsageAligned(watcher) : undefined,
        calibrationFactor: calibration.factor,
        truncated,
        now: this.now(),
      });

      assertActive();
      if (watcher.projectionVersion !== startProjVer) continue;

      const cacheEntry = {
        resetGeneration: capturedResetGen,
        projectionVersion: startProjVer,
        epoch,
        highSeq,
        truncated,
        entries: orderedEntries,
        retirements: allRetirements,
        full,
      };
      this.putInspectionCache(watcher.agentId, cacheEntry);
      return cacheEntry;
    }

    throw new Error("会话时间线正在回退或重载变更中，请稍后刷新重试。");
  }

  async inspectSession(agentId: string, revision?: string, paseo?: PaseoApi): Promise<SessionInspectionResponse> {
    if (this.disposed) throw new Error("会话洞察 未启用或已停止。");
    if (paseo) this.attachPaseo(paseo);
    const watcher = this.ensureWatcher(agentId);
    this.cancelIdleRelease(watcher);
    const capturedResetGen = watcher.resetGeneration;
    try {
      const cached = await this.loadOrFetchInspectionCache(watcher, capturedResetGen);
      if (this.disposed || this.watchers.get(agentId) !== watcher) {
        throw new Error("会话洞察 未启用或已停止。");
      }
      if (watcher.resetGeneration !== capturedResetGen || watcher.projectionVersion !== cached.projectionVersion) {
        throw new Error("会话视图在读取期间已变更或重置，请重新刷新。");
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
    },
    paseo?: PaseoApi,
  ): Promise<ActionDetailPayload> {
    if (this.disposed) throw new Error("会话洞察 未启用或已停止。");
    if (paseo) this.attachPaseo(paseo);
    const watcher = this.ensureWatcher(input.agentId);
    this.cancelIdleRelease(watcher);
    const capturedResetGen = watcher.resetGeneration;
    try {
      const cached = await this.loadOrFetchInspectionCache(watcher, capturedResetGen);
      if (this.disposed || this.watchers.get(input.agentId) !== watcher) {
        throw new Error("会话洞察 未启用或已停止。");
      }
      if (watcher.resetGeneration !== capturedResetGen || watcher.projectionVersion !== cached.projectionVersion) {
        throw new Error("会话实测记录或快照已重置，请刷新后重试。");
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
      return buildActionDetailFromEntries({
        agentId: input.agentId,
        snapshotToken: cached.full.snapshotToken,
        node,
        entries: cached.entries,
        retirements: cached.retirements,
        expandFull: input.expandFull,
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
    for (const watcher of [...this.watchers.values()]) {
      this.releaseWatcher(watcher);
    }
    this.watchers.clear();
    this.pendingReads.clear();
    await Promise.allSettled([...this.releases]);
    this.store.close();
  }
}
