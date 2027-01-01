import crypto from "node:crypto";
import type { PaseoApi } from "@getpaseo/client";
import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentUsage,
} from "@getpaseo/protocol/agent-types";
import type {
  PluginHookAgent,
  PluginNotifications,
  PluginTurnOutcome,
} from "@getpaseo/plugin/server";
import {
  DEFAULT_RECEIPT,
  type ActiveTurnState,
  type AgentBrief,
  type AiTurnSummary,
  type BackgroundWorkBrief,
  type BroadcastMode,
  type BroadcastTargetResult,
  type CockpitAgentLedger,
  type CockpitPersistedAgentRecord,
  type CockpitPersistedState,
  type CockpitReceipt,
  type CockpitTurnBehavior,
  type CockpitWatchEvent,
  type DeterministicTurnSummary,
  type FlowTag,
  type PendingPermissionItem,
  type QueueItemBrief,
  type SoundCueEvent,
} from "../shared/contracts";
import type { CockpitPreferences } from "../shared/settings";
import {
  createEmptyPersistedState,
  extractDeterministicTurnSummary,
  truncateChars,
  type TimelineEntryLike,
} from "../shared/summary";
import { createCliAgentControl, type CliAgentControl } from "./cli-control";
import { CockpitSecretStore } from "./secret-store";
import { CockpitStateStore } from "./state-store";
import {
  createHelperArchiveTracker,
  generateAiTurnSummary,
  type HelperArchiveTracker,
} from "./summary-engine";

const MAX_ACTIVE_TIMELINE_SUBS = 16;
const STUCK_SCAN_INTERVAL_MS = 30_000;
const BROADCAST_CONCURRENCY = 4;

interface RuntimeAgentRecord {
  updatedAt: string;
  receipt: CockpitReceipt;
  pendingPermissions: PendingPermissionItem[];
  activeTurn: ActiveTurnState | null;
  latestTurnId: string | null;
  latestTurnEndedAt: string | null;
  lastError: string | null;
  deterministicSummary: DeterministicTurnSummary | null;
  aiSummary: AiTurnSummary | null;
  // Runtime-only tracking (never persisted)
  snapshotVersion: number;
  authorityRefreshSeq: number;
  lastCommittedAuthoritySeq: number;
  liveProgressSeq: number;
  runtimeTurnConfirmed: boolean;
  timelineDegradedTurnId: string | null;
  submittedPermissionSignatures: Map<string, string>;
  aiTaskVersion: number;
  aiInFlight: boolean;
  lastMetaTitle: string | null;
  lastMetaProvider: string | null;
  lastMetaModel: string | null;
  lastMetaCwd: string | null;
  lastMetaParentAgentId: string | null;
  lastMetaBackground: boolean;
  seenToolTerminal: Map<string, string>;
  notifiedStuckKey: string | null;
}

interface WatchSubscriber {
  push: (event: CockpitWatchEvent) => Promise<void>;
  signal: AbortSignal;
  pumping: boolean;
  pendingEvent: CockpitWatchEvent | null;
  closed: boolean;
}

export interface CockpitServiceOptions {
  dataDir: string;
  getPreferences: () => CockpitPreferences;
  notify?: PluginNotifications["send"];
  cliControl?: CliAgentControl;
  stateStore?: CockpitStateStore;
  aiDelayOverrideMs?: number;
  stuckScanIntervalMs?: number;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
}

const MAX_COMMAND_DISPLAY_CHARS = 1600;
const MAX_PLAN_DISPLAY_CHARS = 1600;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function stableCanonicalJson(value: unknown, depth = 0): string | null {
  if (depth > 16) return null;
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const item of value) {
      const encoded = stableCanonicalJson(item, depth + 1);
      if (encoded === null) return null;
      items.push(encoded);
    }
    return `[${items.join(",")}]`;
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    const pairs: string[] = [];
    for (const k of keys) {
      const v = rec[k];
      if (v === undefined) continue;
      const encoded = stableCanonicalJson(v, depth + 1);
      if (encoded === null) return null;
      pairs.push(`${JSON.stringify(k)}:${encoded}`);
    }
    return `{${pairs.join(",")}}`;
  }
  return null;
}

function computePermissionSignature(input: {
  behavior: "allow" | "deny";
  selectedActionId?: string;
  message?: string;
  interrupt?: boolean;
  updatedInput?: Record<string, unknown>;
}): string | null {
  const inputEncoded =
    input.updatedInput !== undefined ? stableCanonicalJson(input.updatedInput) : "";
  if (inputEncoded === null) return null;
  return `${input.behavior}:${input.selectedActionId ?? ""}:${input.message ?? ""}:${input.interrupt ? "1" : "0"}:${inputEncoded}`;
}

function mapPermissionRequest(
  req: AgentPermissionRequest,
  submittedAt: string | null = null,
): PendingPermissionItem {
  let commandOrTarget: string | undefined;
  let commandTruncated = false;
  let planText: string | undefined;
  let planTruncated = false;

  if (req.detail) {
    if (req.detail.type === "shell" && req.detail.command) {
      commandTruncated = req.detail.command.length > MAX_COMMAND_DISPLAY_CHARS;
      commandOrTarget = commandTruncated
        ? `${req.detail.command.slice(0, MAX_COMMAND_DISPLAY_CHARS)}…`
        : req.detail.command;
    } else if (
      (req.detail.type === "edit" || req.detail.type === "write" || req.detail.type === "read") &&
      req.detail.filePath
    ) {
      commandOrTarget = req.detail.filePath;
    } else if (req.detail.type === "fetch" && req.detail.url) {
      commandTruncated = req.detail.url.length > MAX_COMMAND_DISPLAY_CHARS;
      commandOrTarget = commandTruncated
        ? `${req.detail.url.slice(0, MAX_COMMAND_DISPLAY_CHARS)}…`
        : req.detail.url;
    } else if (req.detail.type === "plan" && req.detail.text) {
      planTruncated = req.detail.text.length > MAX_PLAN_DISPLAY_CHARS;
      planText = planTruncated
        ? `${req.detail.text.slice(0, MAX_PLAN_DISPLAY_CHARS)}…`
        : req.detail.text;
    }
  }

  const hasNativeActions = Boolean(req.actions && req.actions.length > 0);
  const requiresNativeUi =
    (req.kind === "question" && !hasNativeActions) || commandTruncated || planTruncated;

  return {
    id: req.id,
    provider: req.provider,
    name: req.name,
    kind: req.kind,
    title: req.title ? truncateChars(req.title, 160) : undefined,
    description: req.description ? truncateChars(req.description, 400) : undefined,
    commandOrTarget,
    ...(commandTruncated ? { commandTruncated: true } : {}),
    ...(planText ? { planText } : {}),
    ...(requiresNativeUi ? { requiresNativeUi: true } : {}),
    actions: req.actions?.map((a) => ({
      id: a.id,
      label: a.label,
      behavior: a.behavior,
      variant: a.variant,
      intent: a.intent,
    })),
    submittedAt,
  };
}

export class CockpitService {
  private readonly stateStore: CockpitStateStore;
  private readonly secretStore: CockpitSecretStore;
  private readonly getPreferences: () => CockpitPreferences;
  private readonly notifyFn: PluginNotifications["send"] | null;
  private readonly cliControl: CliAgentControl;
  private readonly aiDelayOverrideMs: number | undefined;
  private readonly stuckScanIntervalMs: number;
  private readonly fetchFn: typeof fetch | undefined;
  private readonly nowFn: () => number;

  private readonly agents = new Map<string, RuntimeAgentRecord>();
  private readonly timelineSubs = new Map<string, () => void>();
  private readonly aiTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly aiControllers = new Map<string, AbortController>();
  private readonly activeBroadcasts = new Map<string, AbortController>();
  private readonly inFlightPermissions = new Map<
    string,
    {
      signature: string | null;
      promise: Promise<{ status: "submitted" | "already_resolved"; requestId: string }>;
    }
  >();
  private readonly stuckProbeInFlight = new Set<string>();
  private readonly subscribers = new Set<WatchSubscriber>();
  private readonly helperTracker: HelperArchiveTracker = createHelperArchiveTracker();
  private readonly instanceId = crypto.randomUUID();

  private paseo: PaseoApi | null = null;
  private hostId: string | null = null;
  private coldStartCompensated = false;
  private startPromise: Promise<void> | null = null;
  private started = false;
  private dirtyState = false;
  private stuckScanTimer: ReturnType<typeof setInterval> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private revision = 0;
  private soundSeq = 0;
  private lastSoundCue: SoundCueEvent | null = null;
  private disposed = false;

  constructor(options: CockpitServiceOptions) {
    this.stateStore = options.stateStore ?? new CockpitStateStore(options.dataDir);
    this.secretStore = new CockpitSecretStore(options.dataDir);
    this.getPreferences = options.getPreferences;
    this.notifyFn = options.notify ?? null;
    this.cliControl = options.cliControl ?? createCliAgentControl();
    this.aiDelayOverrideMs = options.aiDelayOverrideMs;
    this.stuckScanIntervalMs = options.stuckScanIntervalMs ?? STUCK_SCAN_INTERVAL_MS;
    this.fetchFn = options.fetchFn;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  private async ensureReady(): Promise<void> {
    if (this.started) return;
    if (!this.startPromise) {
      await this.start();
      return;
    }
    await this.startPromise;
  }

  private nowIso(): string {
    return new Date(this.nowFn()).toISOString();
  }

  private ensureRecord(agentId: string): RuntimeAgentRecord {
    let rec = this.agents.get(agentId);
    if (!rec) {
      rec = {
        updatedAt: this.nowIso(),
        receipt: { ...DEFAULT_RECEIPT },
        pendingPermissions: [],
        activeTurn: null,
        latestTurnId: null,
        latestTurnEndedAt: null,
        lastError: null,
        deterministicSummary: null,
        aiSummary: null,
        snapshotVersion: 0,
        authorityRefreshSeq: 0,
        lastCommittedAuthoritySeq: 0,
        liveProgressSeq: 0,
        runtimeTurnConfirmed: false,
        timelineDegradedTurnId: null,
        submittedPermissionSignatures: new Map(),
        aiTaskVersion: 0,
        aiInFlight: false,
        lastMetaTitle: null,
        lastMetaProvider: null,
        lastMetaModel: null,
        lastMetaCwd: null,
        lastMetaParentAgentId: null,
        lastMetaBackground: false,
        seenToolTerminal: new Map(),
        notifiedStuckKey: null,
      };
      this.agents.set(agentId, rec);
    }
    return rec;
  }

  private toLedger(rec: RuntimeAgentRecord): CockpitAgentLedger {
    return {
      receipt: { ...rec.receipt },
      pendingPermissions: rec.pendingPermissions.map((p) => ({
        ...p,
        actions: p.actions ? p.actions.map((a) => ({ ...a })) : undefined,
      })),
      activeTurn: rec.activeTurn ? { ...rec.activeTurn } : null,
      latestTurnId: rec.latestTurnId,
      latestTurnEndedAt: rec.latestTurnEndedAt,
      lastError: rec.lastError,
      deterministicSummary: rec.deterministicSummary,
      aiSummary: rec.aiSummary,
    };
  }

  private toPersistedState(): CockpitPersistedState {
    const persisted: CockpitPersistedState = createEmptyPersistedState();
    for (const [id, rec] of this.agents.entries()) {
      const record: CockpitPersistedAgentRecord = {
        updatedAt: rec.updatedAt,
        receipt: { ...rec.receipt },
        latestTurnId: rec.latestTurnId,
        latestTurnEndedAt: rec.latestTurnEndedAt,
        lastError: rec.lastError,
        deterministicSummary: rec.deterministicSummary,
        aiSummary: rec.aiSummary,
      };
      persisted.agents[id] = record;
    }
    return persisted;
  }

  private schedulePersist(): void {
    if (this.disposed) return;
    this.dirtyState = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (this.disposed || !this.dirtyState) return;
      this.dirtyState = false;
      void this.stateStore.save(this.toPersistedState()).catch(() => {});
    }, 150);
  }

  private emitWatch(soundCue: SoundCueEvent | null = null): void {
    if (this.disposed) return;
    this.revision += 1;
    if (soundCue) this.lastSoundCue = soundCue;
    const event = this.getSnapshot(soundCue);
    for (const sub of Array.from(this.subscribers)) {
      if (sub.closed || sub.signal.aborted) {
        this.subscribers.delete(sub);
        continue;
      }
      sub.pendingEvent = event;
      if (!sub.pumping) {
        void this.pumpSubscriber(sub);
      }
    }
  }

  private async pumpSubscriber(sub: WatchSubscriber): Promise<void> {
    sub.pumping = true;
    try {
      while (!sub.closed && !sub.signal.aborted && !this.disposed && sub.pendingEvent) {
        const next = sub.pendingEvent;
        sub.pendingEvent = null;
        await sub.push(next);
      }
    } catch {
      sub.closed = true;
      this.subscribers.delete(sub);
    } finally {
      sub.pumping = false;
    }
  }

  private nextSoundCue(kind: SoundCueEvent["kind"], agentId: string): SoundCueEvent | null {
    const prefs = this.getPreferences();
    if (!prefs.soundEnabled) return null;
    this.soundSeq += 1;
    return { seq: this.soundSeq, kind, agentId, at: this.nowIso() };
  }

  private async sendNotification(input: {
    kind: "permission" | "alert" | "finished";
    agentId: string;
    title: string;
    body: string;
    key: string;
  }): Promise<void> {
    if (this.disposed || !this.notifyFn) return;
    const prefs = this.getPreferences();
    if (input.kind === "permission" && !prefs.notifyOnPermission) return;
    if (input.kind === "alert" && !prefs.notifyOnErrorOrStuck) return;
    if (input.kind === "finished" && !prefs.notifyOnFinish) return;
    try {
      await this.notifyFn({
        title: input.title,
        body: input.body,
        key: input.key,
        open: {
          type: "agent",
          agentId: input.agentId,
        },
        data: {
          feature: "cockpit-workbench",
          agentId: input.agentId,
          kind: input.kind,
        },
      });
    } catch {
      // Notification failures must never disrupt cockpit runtime
    }
  }

  start(): Promise<void> {
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      const persisted = await this.stateStore.load();
      if (this.disposed) return;
      for (const [id, rec] of Object.entries(persisted.agents)) {
        // Never overwrite an agent record if live hooks/RPC already mutated it (defensive)
        if (this.agents.has(id)) continue;
        const target = this.ensureRecord(id);
        target.updatedAt = rec.updatedAt;
        target.receipt = { ...DEFAULT_RECEIPT, ...rec.receipt };
        target.latestTurnId = rec.latestTurnId;
        target.latestTurnEndedAt = rec.latestTurnEndedAt;
        target.lastError = rec.lastError;
        target.deterministicSummary = rec.deterministicSummary;
        target.aiSummary = rec.aiSummary;
      }
      this.started = true;
      this.stuckScanTimer = setInterval(() => {
        this.scanStuckTurns();
      }, this.stuckScanIntervalMs);
      this.stuckScanTimer.unref?.();
      // Broadcast authoritative hydrated ledger to any early subscribers!
      this.emitWatch();
    })();
    return this.startPromise;
  }

  bindPaseo(paseo: PaseoApi): void {
    if (this.disposed) return;
    this.paseo = paseo;
    if (!this.hostId && paseo.hosts && typeof paseo.hosts.list === "function") {
      void paseo.hosts
        .list()
        .then((dir) => {
          if (this.disposed) return;
          const id = dir?.self?.serverId;
          if (typeof id === "string" && id && this.hostId !== id) {
            this.hostId = id;
            this.emitWatch();
          }
        })
        .catch(() => {});
    }
    if (!this.coldStartCompensated) {
      this.coldStartCompensated = true;
      void this.compensateColdStart(paseo);
    }
  }

  private async compensateColdStart(paseo: PaseoApi): Promise<void> {
    try {
      const listed = await paseo.agents.list({ scope: "active" }).catch(() => null);
      if (this.disposed || !listed?.entries) return;
      const toRefresh: string[] = [];
      for (const entry of listed.entries) {
        const snap = (entry as { agent?: Record<string, unknown> }).agent;
        if (!snap || typeof snap.id !== "string") continue;
        if (snap.background === true) continue;
        const status = snap.status;
        const needsRefresh =
          status === "running" ||
          status === "initializing" ||
          snap.requiresAttention === true ||
          snap.attentionReason === "permission" ||
          (Array.isArray(snap.pendingPermissions) && snap.pendingPermissions.length > 0);
        if (needsRefresh) {
          toRefresh.push(snap.id);
        }
      }
      if (toRefresh.length > 0) {
        await this.enrichAgents(toRefresh.slice(0, 30), paseo);
      }
    } catch {
      // Cold start compensation is best-effort
    }
  }

  onPreferencesUpdated(next: CockpitPreferences): void {
    if (this.disposed) return;
    if (!next.aiSummaryEnabled) {
      // Cancel all scheduled/in-flight automatic AI summary tasks immediately
      for (const [agentId, timer] of this.aiTimers.entries()) {
        clearTimeout(timer);
        this.aiTimers.delete(agentId);
      }
      for (const [agentId, ctrl] of this.aiControllers.entries()) {
        ctrl.abort();
        this.aiControllers.delete(agentId);
        const rec = this.agents.get(agentId);
        if (rec) {
          rec.aiTaskVersion += 1;
          rec.aiInFlight = false;
        }
      }
    }
  }

  getSnapshot(soundCue: SoundCueEvent | null = this.lastSoundCue): CockpitWatchEvent {
    const ledgers: Record<string, CockpitAgentLedger> = {};
    for (const [id, rec] of this.agents.entries()) {
      ledgers[id] = this.toLedger(rec);
    }
    return {
      instanceId: this.instanceId,
      hostId: this.hostId,
      revision: this.revision,
      ledgers,
      soundCue,
    };
  }

  async getSnapshotReady(): Promise<CockpitWatchEvent> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    return this.getSnapshot();
  }

  subscribeWatch(
    push: (event: CockpitWatchEvent) => Promise<void>,
    signal: AbortSignal,
  ): () => void {
    if (this.disposed || signal.aborted) {
      throw new Error("工作台：驾驶舱 未启用或已停止。");
    }
    const sub: WatchSubscriber = {
      push,
      signal,
      pumping: false,
      pendingEvent: this.started ? this.getSnapshot(null) : null,
      closed: false,
    };
    this.subscribers.add(sub);
    if (this.started) {
      void this.pumpSubscriber(sub);
    } else {
      // Wait for initial state load before emitting the authoritative first frame
      void this.ensureReady()
        .then(() => {
          if (!sub.closed && !sub.signal.aborted && !this.disposed) {
            sub.pendingEvent = this.getSnapshot(null);
            if (!sub.pumping) void this.pumpSubscriber(sub);
          }
        })
        .catch(() => {});
    }

    const cleanup = () => {
      sub.closed = true;
      sub.pendingEvent = null;
      this.subscribers.delete(sub);
    };
    signal.addEventListener("abort", cleanup, { once: true });
    return cleanup;
  }

  private ensureActiveTimelineWatch(agentId: string): void {
    if (this.disposed || !this.paseo) return;
    if (this.timelineSubs.has(agentId)) return;
    if (this.timelineSubs.size >= MAX_ACTIVE_TIMELINE_SUBS) return;
    const initialRec = this.agents.get(agentId);
    if (initialRec?.timelineDegradedTurnId !== null && initialRec?.timelineDegradedTurnId !== undefined) {
      return;
    }

    try {
      const unsub = this.paseo.agents.ref(agentId).timeline.subscribe((ev) => {
        if (this.disposed) return;
        const rec = this.agents.get(agentId);
        if (!rec || !rec.activeTurn) return;

        const payload = ev as {
          event?: {
            type?: string;
            turnId?: string;
            item?: TimelineEntryLike["item"];
          };
        };
        const eventObj = payload?.event;
        if (!eventObj) return;

        if (eventObj.type === "error") {
          // Mark this agent/turn degraded BEFORE freeing slot so multi-agent backfill cannot ping-pong reconnect (R3-P1-1)!
          rec.timelineDegradedTurnId = rec.activeTurn.turnId ?? "__active__";
          this.stopActiveTimelineWatch(agentId);
          return;
        }

        if (eventObj.type === "subscription_restored") {
          void this.refreshActiveTurnProgress(agentId);
          return;
        }

        if (eventObj.type === "timeline" || eventObj.type === "usage_updated") {
          // Filter out cross-turn late events when turnIds are known and differ (P1-6)
          if (
            typeof eventObj.turnId === "string" &&
            eventObj.turnId.length > 0 &&
            rec.activeTurn.turnId &&
            eventObj.turnId !== rec.activeTurn.turnId
          ) {
            return;
          }

          rec.liveProgressSeq += 1;
          rec.activeTurn.lastProgressAt = this.nowIso();
          rec.updatedAt = rec.activeTurn.lastProgressAt;

          const item = eventObj.item;
          if (item && item.type === "tool_call") {
            const status = item.status;
            const callId = (item.callId ?? "").trim();
            const toolName = (item.name ?? "tool").trim() || "tool";
            if ((status === "failed" || status === "completed") && callId) {
              const prevStatus = rec.seenToolTerminal.get(callId);
              if (prevStatus !== status) {
                rec.seenToolTerminal.set(callId, status);
                const threshold = this.getPreferences().toolErrorLoopThreshold;
                const wasLoopStuck = rec.activeTurn.consecutiveErrorCount >= threshold;
                if (status === "failed") {
                  if (rec.activeTurn.consecutiveErrorTool === toolName) {
                    rec.activeTurn.consecutiveErrorCount += 1;
                  } else {
                    rec.activeTurn.consecutiveErrorTool = toolName;
                    rec.activeTurn.consecutiveErrorCount = 1;
                  }
                  if (rec.activeTurn.consecutiveErrorCount >= threshold) {
                    this.emitWatch(this.nextSoundCue("alert", agentId));
                  }
                } else if (status === "completed") {
                  rec.activeTurn.consecutiveErrorTool = null;
                  rec.activeTurn.consecutiveErrorCount = 0;
                  if (wasLoopStuck) {
                    rec.notifiedStuckKey = null;
                    this.emitWatch();
                  }
                }
              }
            }
          }
        }
      });
      const cleanupFn = () => {
        try {
          unsub();
        } catch {
          // ignore unsubscribe failure
        }
      };
      this.timelineSubs.set(agentId, cleanupFn);

      // If async subscription establishment rejects, mark degraded & free slot (R3-P1-1)!
      const maybeReady = typeof unsub === "function" && "ready" in unsub ? unsub.ready : undefined;
      if (maybeReady && typeof maybeReady.catch === "function") {
        void maybeReady.catch(() => {
          if (this.timelineSubs.get(agentId) === cleanupFn) {
            const target = this.agents.get(agentId);
            if (target?.activeTurn) {
              target.timelineDegradedTurnId = target.activeTurn.turnId ?? "__active__";
            }
            this.stopActiveTimelineWatch(agentId);
          }
        });
      }
    } catch {
      const target = this.agents.get(agentId);
      if (target?.activeTurn) {
        target.timelineDegradedTurnId = target.activeTurn.turnId ?? "__active__";
      }
    }
  }

  private stopActiveTimelineWatch(agentId: string): void {
    const unsub = this.timelineSubs.get(agentId);
    if (unsub) {
      this.timelineSubs.delete(agentId);
      unsub();
      this.backfillActiveTimelineWatch();
    }
  }

  private backfillActiveTimelineWatch(): void {
    if (this.disposed || !this.paseo) return;
    if (this.timelineSubs.size >= MAX_ACTIVE_TIMELINE_SUBS) return;
    for (const [candidateId, rec] of this.agents.entries()) {
      if (this.timelineSubs.size >= MAX_ACTIVE_TIMELINE_SUBS) break;
      if (rec.timelineDegradedTurnId !== null) continue;
      if (rec.activeTurn && !rec.lastMetaBackground && !this.timelineSubs.has(candidateId)) {
        this.ensureActiveTimelineWatch(candidateId);
      }
    }
  }

  private async refreshActiveTurnProgress(agentId: string): Promise<void> {
    if (this.disposed || !this.paseo) return;
    const rec = this.agents.get(agentId);
    if (!rec?.activeTurn) return;
    const turnId = rec.activeTurn.turnId;
    const versionBefore = rec.snapshotVersion;
    const progressSeqBefore = rec.liveProgressSeq;
    const prevSignature = `${rec.deterministicSummary?.toolStats.total ?? 0}:${rec.deterministicSummary?.latestReplyExcerpt ?? ""}:${rec.deterministicSummary?.lastToolSummary ?? ""}`;
    try {
      const tl = await this.paseo.agents
        .ref(agentId)
        .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
      if (this.disposed) return;
      const current = this.agents.get(agentId);
      // Do NOT overwrite newer live timeline events that arrived while recovery refetch was in flight (R2-P1-6)!
      if (
        !current ||
        current !== rec ||
        !current.activeTurn ||
        current.activeTurn.turnId !== turnId ||
        current.snapshotVersion !== versionBefore ||
        current.liveProgressSeq !== progressSeqBefore
      ) {
        return;
      }
      const entries = ((tl as { entries?: TimelineEntryLike[] })?.entries ?? []);
      const filteredEntries =
        turnId !== null ? entries.filter((e) => e.turnId === turnId) : entries;
      // Rebuild seenToolTerminal dedup set from recovered entries so replayed events don't double-count (P1-6)
      for (const entry of filteredEntries) {
        const it = entry.item;
        if (
          it.type === "tool_call" &&
          it.callId &&
          (it.status === "failed" || it.status === "completed")
        ) {
          current.seenToolTerminal.set(it.callId.trim(), it.status);
        }
      }
      const extracted = extractDeterministicTurnSummary(entries, turnId, { outcome: "running" });
      if (extracted) {
        const nextSignature = `${extracted.toolStats.total}:${extracted.latestReplyExcerpt}:${extracted.lastToolSummary ?? ""}`;
        if (nextSignature !== prevSignature) {
          current.activeTurn.lastProgressAt = this.nowIso();
        }
        current.activeTurn.consecutiveErrorTool = extracted.toolStats.consecutiveErrorTool;
        current.activeTurn.consecutiveErrorCount = extracted.toolStats.consecutiveErrorCount;
        current.deterministicSummary = extracted;
        this.emitWatch();
      }
    } catch {
      // Best-effort recovery
    }
  }

  private evaluateStuckForRecord(agentId: string, rec: RuntimeAgentRecord): boolean {
    if (this.disposed || !rec.activeTurn || rec.lastMetaBackground) return false;
    if (rec.pendingPermissions.length > 0) return false;

    const prefs = this.getPreferences();
    const turnId = rec.activeTurn.turnId;
    if (turnId && rec.receipt.stuckDismissedTurnId === turnId) return false;

    const now = this.nowFn();
    const thresholdMs = prefs.stuckMinutes * 60_000;
    const lastProgressMs =
      Date.parse(rec.activeTurn.lastProgressAt) || Date.parse(rec.activeTurn.startedAt) || 0;
    const isSilentStuck = lastProgressMs > 0 && now - lastProgressMs >= thresholdMs;
    const isLoopStuck = rec.activeTurn.consecutiveErrorCount >= prefs.toolErrorLoopThreshold;

    if (!isSilentStuck && !isLoopStuck) return false;

    const reasonKey = `${turnId ?? "active"}:${isLoopStuck ? "loop" : "silent"}`;
    if (rec.notifiedStuckKey === reasonKey) return false;

    rec.notifiedStuckKey = reasonKey;
    const title = rec.lastMetaTitle || agentId;
    const body = isLoopStuck
      ? `${rec.activeTurn.consecutiveErrorTool ?? "工具"} 连续失败 ${rec.activeTurn.consecutiveErrorCount} 次`
      : `已连续 ${Math.floor((now - lastProgressMs) / 60_000)} 分钟无新输出`;
    void this.sendNotification({
      kind: "alert",
      agentId,
      title: `驾驶舱 · 疑似卡滞：${title}`,
      body,
      key: `cockpit:stuck:${agentId}:${reasonKey}`,
    });
    this.emitWatch(this.nextSoundCue("alert", agentId));
    return true;
  }

  private async probeAndEvaluateStuck(agentId: string): Promise<void> {
    if (this.disposed || this.stuckProbeInFlight.has(agentId)) return;
    const recBefore = this.agents.get(agentId);
    if (!recBefore?.activeTurn) return;
    const turnIdBefore = recBefore.activeTurn.turnId;
    this.stuckProbeInFlight.add(agentId);
    try {
      // Await authoritative progress probe FIRST before ever emitting a silent-stuck alert (R2-P1-6)!
      await this.refreshActiveTurnProgress(agentId);
      if (this.disposed) return;
      const current = this.agents.get(agentId);
      if (!current || current !== recBefore || !current.activeTurn || current.activeTurn.turnId !== turnIdBefore) {
        return;
      }
      if (this.evaluateStuckForRecord(agentId, current)) {
        this.schedulePersist();
      }
    } finally {
      this.stuckProbeInFlight.delete(agentId);
    }
  }

  scanStuckTurns(): void {
    if (this.disposed) return;
    let changed = false;

    for (const [agentId, rec] of this.agents.entries()) {
      if (!rec.activeTurn) continue;
      if (rec.lastMetaBackground) continue;
      if (rec.pendingPermissions.length > 0) continue;

      // For overflow active turns (>16) or failed timeline subscriptions, probe & await progress BEFORE alarming!
      if (!this.timelineSubs.has(agentId) && this.paseo) {
        void this.probeAndEvaluateStuck(agentId);
        continue;
      }

      if (this.evaluateStuckForRecord(agentId, rec)) {
        changed = true;
      }
    }

    if (changed) {
      this.schedulePersist();
    }
  }

  private cancelAgentAiTask(agentId: string): void {
    const timer = this.aiTimers.get(agentId);
    if (timer) {
      clearTimeout(timer);
      this.aiTimers.delete(agentId);
    }
    const ctrl = this.aiControllers.get(agentId);
    if (ctrl) {
      ctrl.abort();
      this.aiControllers.delete(agentId);
    }
    const rec = this.agents.get(agentId);
    if (rec) {
      rec.aiTaskVersion += 1;
      rec.aiInFlight = false;
    }
  }

  private updateAgentMeta(rec: RuntimeAgentRecord, agent: PluginHookAgent): void {
    rec.lastMetaTitle = agent.title;
    rec.lastMetaProvider = agent.provider;
    rec.lastMetaCwd = agent.cwd;
    rec.lastMetaParentAgentId = agent.parentAgentId;
    rec.lastMetaBackground = agent.background;
  }

  // === Lifecycle Hook Handlers ===

  async handleAgentCreated(payload: { agent: PluginHookAgent }): Promise<void> {
    if (this.disposed || payload.agent.background) return;
    await this.ensureReady();
    if (this.disposed) return;
    const rec = this.ensureRecord(payload.agent.id);
    this.updateAgentMeta(rec, payload.agent);
    rec.updatedAt = this.nowIso();
    this.emitWatch();
  }

  async handleTurnBefore(payload: { agent: PluginHookAgent; turnId: string | null }): Promise<void> {
    if (this.disposed || payload.agent.background) return;
    await this.ensureReady();
    if (this.disposed) return;
    const agentId = payload.agent.id;
    const rec = this.ensureRecord(agentId);
    this.updateAgentMeta(rec, payload.agent);
    // Cancel any scheduled/in-flight AI summary and clear previous turn's stale summaries (P0-3)!
    this.cancelAgentAiTask(agentId);

    const now = this.nowIso();
    rec.snapshotVersion += 1;
    rec.liveProgressSeq += 1;
    rec.runtimeTurnConfirmed = true;
    rec.timelineDegradedTurnId = null;
    rec.deterministicSummary = null;
    rec.aiSummary = null;
    rec.activeTurn = {
      turnId: payload.turnId,
      startedAt: now,
      lastProgressAt: now,
      consecutiveErrorTool: null,
      consecutiveErrorCount: 0,
    };
    rec.seenToolTerminal.clear();
    rec.notifiedStuckKey = null;
    rec.lastError = null;
    rec.updatedAt = now;
    if (payload.turnId) {
      rec.latestTurnId = payload.turnId;
    }

    this.ensureActiveTimelineWatch(agentId);
    this.emitWatch();
  }

  async handleTurnAfter(payload: {
    agent: PluginHookAgent;
    turnId: string | null;
    outcome: PluginTurnOutcome;
  }): Promise<void> {
    if (this.disposed || payload.agent.background) return;
    await this.ensureReady();
    if (this.disposed) return;
    const agentId = payload.agent.id;
    const rec = this.ensureRecord(agentId);
    this.updateAgentMeta(rec, payload.agent);
    const now = this.nowIso();
    rec.snapshotVersion += 1;
    rec.liveProgressSeq += 1;
    rec.runtimeTurnConfirmed = true;
    rec.timelineDegradedTurnId = null;
    rec.activeTurn = null;
    rec.seenToolTerminal.clear();
    rec.notifiedStuckKey = null;
    // Clear activeTurn BEFORE stopping timeline watch so backfillActiveTimelineWatch() never re-subscribes this finished turn!
    this.stopActiveTimelineWatch(agentId);
    rec.latestTurnEndedAt = now;
    rec.updatedAt = now;
    if (payload.turnId) {
      rec.latestTurnId = payload.turnId;
    }

    // Clear summaries that belong to an older turn (P0-3)
    if (rec.deterministicSummary && rec.deterministicSummary.turnId !== payload.turnId) {
      rec.deterministicSummary = null;
    }
    if (rec.aiSummary && rec.aiSummary.turnId !== payload.turnId) {
      rec.aiSummary = null;
    }

    // Increment unreadVersion so stale auto-read timers from older turns cannot clear this turn!
    rec.receipt.unreadVersion += 1;
    if (payload.outcome.kind === "failed") {
      rec.lastError = truncateChars(payload.outcome.error.message || "执行失败", 220);
    } else if (payload.outcome.kind === "completed") {
      rec.lastError = null;
    }

    // Extract deterministic turn summary bounded strictly to payload.turnId (if non-null)
    if (this.paseo && payload.turnId !== null) {
      void this.extractAndStoreDeterministicSummary(agentId, payload.turnId, payload.outcome.kind);
    }

    const title = payload.agent.title || agentId;
    const cueKind = payload.outcome.kind === "failed" ? "alert" : "finished";
    const soundCue =
      payload.outcome.kind === "canceled" ? null : this.nextSoundCue(cueKind, agentId);

    if (payload.outcome.kind === "failed") {
      void this.sendNotification({
        kind: "alert",
        agentId,
        title: `驾驶舱 · 执行失败：${title}`,
        body: rec.lastError || "本轮执行出错",
        key: `cockpit:error:${agentId}:${payload.turnId ?? now}`,
      });
    } else if (payload.outcome.kind === "completed" && !payload.agent.parentAgentId) {
      // Only include summary excerpt if it actually matches THIS turnId — never leak previous turn (P0-3)!
      const sameTurnExcerpt =
        payload.turnId !== null && rec.deterministicSummary?.turnId === payload.turnId
          ? rec.deterministicSummary.latestReplyExcerpt
          : "";
      void this.sendNotification({
        kind: "finished",
        agentId,
        title: `驾驶舱 · 轮次完成：${title}`,
        body: sameTurnExcerpt || "已完成本轮输出，等待审阅",
        key: `cockpit:finish:${agentId}:${payload.turnId ?? now}`,
      });
    }

    this.schedulePersist();
    this.emitWatch(soundCue);

    // Optional delayed AI summary (top-level non-background agent, non-canceled, non-null turnId)
    const prefs = this.getPreferences();
    if (
      prefs.aiSummaryEnabled &&
      !payload.agent.background &&
      !payload.agent.parentAgentId &&
      payload.outcome.kind !== "canceled" &&
      payload.turnId !== null
    ) {
      this.scheduleDelayedAiSummary(agentId, payload.turnId, payload.outcome.kind);
    }
  }

  private async extractAndStoreDeterministicSummary(
    agentId: string,
    turnId: string,
    outcome: PluginTurnOutcome["kind"],
  ): Promise<DeterministicTurnSummary | null> {
    if (this.disposed || !this.paseo) return null;
    try {
      const tl = await this.paseo.agents
        .ref(agentId)
        .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
      if (this.disposed) return null;
      const rec = this.agents.get(agentId);
      if (!rec || rec.latestTurnId !== turnId) return null;
      const entries = ((tl as { entries?: TimelineEntryLike[] })?.entries ?? []);
      const extracted = extractDeterministicTurnSummary(entries, turnId, { outcome });
      if (!extracted) return null;
      rec.deterministicSummary = extracted;
      rec.updatedAt = this.nowIso();
      this.schedulePersist();
      this.emitWatch();
      return extracted;
    } catch {
      return null;
    }
  }

  private scheduleDelayedAiSummary(
    agentId: string,
    turnId: string,
    outcome: PluginTurnOutcome["kind"],
  ): void {
    this.cancelAgentAiTask(agentId);
    const rec = this.ensureRecord(agentId);
    const taskVersion = rec.aiTaskVersion;
    const delayMs = this.aiDelayOverrideMs ?? this.getPreferences().aiDelaySeconds * 1000;

    const timer = setTimeout(() => {
      this.aiTimers.delete(agentId);
      void this.runTurnBoundAiSummary(agentId, turnId, taskVersion, outcome);
    }, delayMs);
    this.aiTimers.set(agentId, timer);
  }

  private async runTurnBoundAiSummary(
    agentId: string,
    turnId: string,
    expectedTaskVersion: number,
    outcome: PluginTurnOutcome["kind"],
  ): Promise<void> {
    if (this.disposed || !this.paseo) return;
    const prefs = this.getPreferences();
    if (!prefs.aiSummaryEnabled) return;

    const rec = this.agents.get(agentId);
    if (!rec || rec.aiTaskVersion !== expectedTaskVersion || rec.lastMetaBackground) return;
    // If a newer turn started or finished, abort immediately!
    if (rec.activeTurn !== null || rec.latestTurnId !== turnId) return;

    const ctrl = new AbortController();
    this.aiControllers.set(agentId, ctrl);
    rec.aiInFlight = true;

    try {
      // Always fetch & strictly filter timeline by target turnId — NEVER fall back to another turn!
      const tl = await this.paseo.agents
        .ref(agentId)
        .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
      if (this.disposed || ctrl.signal.aborted) return;
      const current = this.agents.get(agentId);
      if (!current || current.aiTaskVersion !== expectedTaskVersion || current.activeTurn !== null || current.latestTurnId !== turnId) {
        return;
      }

      const entries = ((tl as { entries?: TimelineEntryLike[] })?.entries ?? []);
      const extracted = extractDeterministicTurnSummary(entries, turnId, { outcome });
      if (!extracted) {
        // Turn was already superseded or empty — skip strictly!
        return;
      }
      current.deterministicSummary = extracted;

      const aiSummary = await generateAiTurnSummary({
        paseo: this.paseo,
        secretStore: this.secretStore,
        preferences: this.getPreferences(),
        agentTitle: current.lastMetaTitle,
        workspaceName: null,
        agentProvider: current.lastMetaProvider,
        agentModel: current.lastMetaModel,
        agentCwd: current.lastMetaCwd || process.cwd(),
        summary: extracted,
        signal: ctrl.signal,
        helperTracker: this.helperTracker,
        fetchFn: this.fetchFn,
      });

      if (this.disposed || ctrl.signal.aborted) return;
      const after = this.agents.get(agentId);
      if (!after || after.aiTaskVersion !== expectedTaskVersion || after.latestTurnId !== turnId || !this.getPreferences().aiSummaryEnabled) {
        return;
      }
      after.aiSummary = aiSummary;
      after.updatedAt = this.nowIso();
      this.schedulePersist();
      this.emitWatch();
    } catch {
      // Automatic AI summary failures are non-fatal
    } finally {
      if (this.aiControllers.get(agentId) === ctrl) {
        this.aiControllers.delete(agentId);
      }
      const target = this.agents.get(agentId);
      if (target && target.aiTaskVersion === expectedTaskVersion) {
        target.aiInFlight = false;
      }
    }
  }

  async handlePermissionBefore(payload: {
    agent: PluginHookAgent;
    request: AgentPermissionRequest;
  }): Promise<void> {
    if (this.disposed || payload.agent.background) return;
    await this.ensureReady();
    if (this.disposed) return;
    const agentId = payload.agent.id;
    const rec = this.ensureRecord(agentId);
    this.updateAgentMeta(rec, payload.agent);
    rec.snapshotVersion += 1;
    rec.receipt.unreadVersion += 1;
    rec.updatedAt = this.nowIso();

    const mapped = mapPermissionRequest(payload.request, null);
    const idx = rec.pendingPermissions.findIndex((p) => p.id === mapped.id);
    if (idx >= 0) rec.pendingPermissions[idx] = mapped;
    else rec.pendingPermissions.push(mapped);

    const title = payload.agent.title || agentId;
    void this.sendNotification({
      kind: "permission",
      agentId,
      title: `驾驶舱 · 待决策：${title}`,
      body: mapped.title || mapped.commandOrTarget || mapped.description || mapped.name,
      key: `cockpit:perm:${agentId}:${mapped.id}`,
    });

    this.schedulePersist();
    this.emitWatch(this.nextSoundCue("permission", agentId));
  }

  async handlePermissionAfter(payload: {
    agent: PluginHookAgent;
    requestId: string;
    resolution: AgentPermissionResponse;
  }): Promise<void> {
    if (this.disposed) return;
    await this.ensureReady();
    if (this.disposed) return;
    const agentId = payload.agent.id;
    const rec = this.agents.get(agentId);
    if (!rec) return;
    rec.snapshotVersion += 1;
    rec.pendingPermissions = rec.pendingPermissions.filter((p) => p.id !== payload.requestId);
    rec.submittedPermissionSignatures.delete(payload.requestId);
    // When all permissions clear while a turn is running, reset silence baseline so permission wait never triggers stuck!
    if (rec.pendingPermissions.length === 0 && rec.activeTurn) {
      rec.activeTurn.lastProgressAt = this.nowIso();
      rec.notifiedStuckKey = null;
    }
    rec.updatedAt = this.nowIso();
    this.emitWatch();
  }

  async handleAgentClosed(payload: { agent: PluginHookAgent }): Promise<void> {
    if (this.disposed) return;
    await this.ensureReady();
    if (this.disposed) return;
    const agentId = payload.agent.id;
    const rec = this.agents.get(agentId);
    if (rec) {
      rec.activeTurn = null;
      rec.updatedAt = this.nowIso();
    }
    this.stopActiveTimelineWatch(agentId);
    if (rec) {
      this.emitWatch();
    }
  }

  async handleAgentArchived(payload: { agent: PluginHookAgent; archivedAt: string }): Promise<void> {
    if (this.disposed) return;
    await this.ensureReady();
    if (this.disposed) return;
    const agentId = payload.agent.id;
    const deleted = this.agents.delete(agentId);
    this.stopActiveTimelineWatch(agentId);
    this.cancelAgentAiTask(agentId);
    if (deleted) {
      this.schedulePersist();
      this.emitWatch();
    }
  }

  // === Business RPC Implementations ===

  private beginAuthorityRead(rec: RuntimeAgentRecord): { readSeq: number; hookVersion: number } {
    rec.authorityRefreshSeq += 1;
    return {
      readSeq: rec.authorityRefreshSeq,
      hookVersion: rec.snapshotVersion,
    };
  }

  private canCommitAuthorityRead(
    agentId: string,
    rec: RuntimeAgentRecord,
    token: { readSeq: number; hookVersion: number },
  ): boolean {
    return (
      !this.disposed &&
      this.agents.get(agentId) === rec &&
      rec.snapshotVersion === token.hookVersion &&
      token.readSeq > rec.lastCommittedAuthoritySeq
    );
  }

  private commitAuthorityRead(
    rec: RuntimeAgentRecord,
    token: { readSeq: number; hookVersion: number },
  ): void {
    rec.lastCommittedAuthoritySeq = token.readSeq;
  }

  private applyTailTimelineSummary(
    rec: RuntimeAgentRecord,
    entries: readonly TimelineEntryLike[],
  ): boolean {
    // On cold-loaded records (!runtimeTurnConfirmed), allow authoritative tail timeline to
    // correct a stale persisted latestTurnId from turns completed while disabled (R2-P0)!
    const strictTarget =
      rec.runtimeTurnConfirmed && rec.activeTurn !== null
        ? rec.activeTurn.turnId
        : rec.runtimeTurnConfirmed
          ? rec.latestTurnId
          : null;
    const extracted = extractDeterministicTurnSummary(entries, strictTarget);
    if (!extracted) return false;
    const turnChanged = extracted.turnId !== null && extracted.turnId !== rec.latestTurnId;
    rec.deterministicSummary = extracted;
    if (turnChanged) {
      rec.latestTurnId = extracted.turnId;
      if (rec.aiSummary && rec.aiSummary.turnId !== extracted.turnId) {
        rec.aiSummary = null;
      }
    } else if (!rec.latestTurnId && extracted.turnId) {
      rec.latestTurnId = extracted.turnId;
    }
    rec.runtimeTurnConfirmed = true;
    return true;
  }

  async enrichAgents(agentIds: readonly string[], paseoOverride?: PaseoApi): Promise<{ enriched: number; revision: number }> {
    await this.ensureReady();
    const api = paseoOverride ?? this.paseo;
    if (this.disposed || !api) {
      return { enriched: 0, revision: this.revision };
    }
    const unique = Array.from(new Set(agentIds)).slice(0, 60);
    let enriched = 0;

    // Bounded concurrency of 4
    let cursor = 0;
    const worker = async () => {
      while (!this.disposed && cursor < unique.length) {
        const idx = cursor;
        cursor += 1;
        const agentId = unique[idx]!;
        const rec = this.ensureRecord(agentId);
        const token = this.beginAuthorityRead(rec);
        try {
          const refreshed = await api.agents.ref(agentId).refresh();
          if (this.disposed || !refreshed?.agent) continue;
          const snap = refreshed.agent;
          // Unified hook + authority refresh generation barrier (R2-P1-4)!
          if (!this.canCommitAuthorityRead(agentId, rec, token)) continue;

          rec.lastMetaTitle = snap.title ?? rec.lastMetaTitle;
          rec.lastMetaProvider = snap.provider ?? rec.lastMetaProvider;
          rec.lastMetaModel = snap.runtimeInfo?.model ?? rec.lastMetaModel;
          rec.lastMetaCwd = snap.cwd ?? rec.lastMetaCwd;
          rec.lastMetaBackground = Boolean(snap.background);

          const submittedMap = new Map(
            rec.pendingPermissions
              .filter((p) => p.submittedAt !== null)
              .map((p) => [p.id, p.submittedAt]),
          );
          rec.pendingPermissions = (snap.pendingPermissions ?? []).map((req) =>
            mapPermissionRequest(req, submittedMap.get(req.id) ?? null),
          );
          const livePermIds = new Set(rec.pendingPermissions.map((p) => p.id));
          for (const key of Array.from(rec.submittedPermissionSignatures.keys())) {
            if (!livePermIds.has(key)) rec.submittedPermissionSignatures.delete(key);
          }

          if (snap.lastError) {
            rec.lastError = truncateChars(snap.lastError, 220);
          }

          if (snap.status === "running" || snap.status === "initializing") {
            const startedAt = snap.activeTurn?.startedAt ?? snap.updatedAt ?? this.nowIso();
            if (!rec.activeTurn) {
              rec.activeTurn = {
                turnId: snap.activeTurn?.turnId ?? null,
                startedAt,
                lastProgressAt: snap.updatedAt ?? startedAt,
                consecutiveErrorTool: null,
                consecutiveErrorCount: 0,
              };
            }
            this.ensureActiveTimelineWatch(agentId);
          } else if (rec.activeTurn) {
            rec.activeTurn = null;
            this.stopActiveTimelineWatch(agentId);
          }

          this.commitAuthorityRead(rec, token);

          // Also refresh tail timeline on cold-loaded records (!runtimeTurnConfirmed) so stale persisted turn A is corrected (R2-P0)!
          if ((!rec.deterministicSummary || !rec.runtimeTurnConfirmed) && snap.status !== "initializing") {
            const tl = await api.agents
              .ref(agentId)
              .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true })
              .catch(() => null);
            if (
              !this.disposed &&
              tl &&
              this.agents.get(agentId) === rec &&
              rec.snapshotVersion === token.hookVersion &&
              token.readSeq >= rec.lastCommittedAuthoritySeq
            ) {
              const entries = ((tl as { entries?: TimelineEntryLike[] })?.entries ?? []);
              this.applyTailTimelineSummary(rec, entries);
            }
          }

          enriched += 1;
        } catch {
          // Single agent enrichment failure does not block others
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(4, unique.length) }, () => worker()));
    if (enriched > 0 && !this.disposed) {
      this.schedulePersist();
      this.emitWatch();
    }
    return { enriched, revision: this.revision };
  }

  async updateReceipt(input: {
    agentId: string;
    markRead?: boolean;
    keepUnread?: boolean;
    snoozedUntil?: string | null;
    pinned?: boolean;
    flowTag?: FlowTag;
    dismissStuckTurnId?: string | null;
  }): Promise<{ applied: boolean; receipt: CockpitReceipt }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const rec = this.ensureRecord(input.agentId);
    const now = this.nowIso();

    if (input.pinned !== undefined) rec.receipt.pinned = input.pinned;
    if (input.flowTag !== undefined) rec.receipt.flowTag = input.flowTag;
    if (input.snoozedUntil !== undefined) rec.receipt.snoozedUntil = input.snoozedUntil;
    if (input.dismissStuckTurnId !== undefined) {
      rec.receipt.stuckDismissedTurnId = input.dismissStuckTurnId;
    }
    if (input.keepUnread === true) {
      rec.receipt.keepUnread = true;
      rec.receipt.unreadVersion += 1;
    } else if (input.keepUnread === false) {
      rec.receipt.keepUnread = false;
    }
    if (input.markRead === true) {
      rec.receipt.keepUnread = false;
      rec.receipt.readAt = now;
      rec.receipt.readTurnId = rec.latestTurnId;
      rec.receipt.snoozedUntil = null;
    }

    rec.updatedAt = now;
    this.schedulePersist();
    this.emitWatch();
    return { applied: true, receipt: { ...rec.receipt } };
  }

  async autoReadReceipt(input: {
    agentId: string;
    expectedUnreadVersion: number;
    expectedTurnId?: string | null;
  }): Promise<{ applied: boolean; receipt: CockpitReceipt }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const rec = this.ensureRecord(input.agentId);

    // Conditional update: refuse if manual keepUnread, turn running, unreadVersion moved, or turnId changed (incl. null -> turnId!) (P1-3)
    if (rec.receipt.keepUnread || rec.activeTurn !== null) {
      return { applied: false, receipt: { ...rec.receipt } };
    }
    if (rec.receipt.unreadVersion !== input.expectedUnreadVersion) {
      return { applied: false, receipt: { ...rec.receipt } };
    }
    if (input.expectedTurnId !== undefined && rec.latestTurnId !== input.expectedTurnId) {
      return { applied: false, receipt: { ...rec.receipt } };
    }

    const now = this.nowIso();
    rec.receipt.readAt = now;
    rec.receipt.readTurnId = rec.latestTurnId;
    rec.updatedAt = now;
    this.schedulePersist();
    this.emitWatch();
    return { applied: true, receipt: { ...rec.receipt } };
  }

  async markAllRead(agentIds: readonly string[]): Promise<{ updated: number }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const now = this.nowIso();
    let updated = 0;
    for (const agentId of new Set(agentIds)) {
      const rec = this.ensureRecord(agentId);
      rec.receipt.keepUnread = false;
      rec.receipt.readAt = now;
      rec.receipt.readTurnId = rec.latestTurnId;
      rec.updatedAt = now;
      updated += 1;
    }
    if (updated > 0) {
      this.schedulePersist();
      this.emitWatch();
    }
    return { updated };
  }

  async getAgentBrief(
    agentId: string,
    forceRefresh = false,
    paseoOverride?: PaseoApi,
  ): Promise<AgentBrief> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const api = paseoOverride ?? this.paseo;
    const rec = this.ensureRecord(agentId);
    let lastUsage: AgentUsage | null = null;
    let queueItems: QueueItemBrief[] = [];
    let backgroundWorkItems: BackgroundWorkBrief[] = [];

    if (api) {
      const handle = api.agents.ref(agentId);
      const token = this.beginAuthorityRead(rec);
      const shouldFetchTimeline =
        forceRefresh || !rec.deterministicSummary || !rec.runtimeTurnConfirmed;
      const [refreshed, qList, bgList, tl] = await Promise.all([
        handle.refresh().catch(() => null),
        handle.queue.list().catch(() => null),
        handle.backgroundWork.list().catch(() => null),
        shouldFetchTimeline
          ? handle.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true }).catch(() => null)
          : Promise.resolve(null),
      ]);

      let authorityChanged = false;
      const canCommit = this.canCommitAuthorityRead(agentId, rec, token);
      if (canCommit && refreshed?.agent) {
        const snap = refreshed.agent;
        lastUsage = snap.lastUsage ?? null;
        rec.lastMetaTitle = snap.title ?? rec.lastMetaTitle;
        rec.lastMetaProvider = snap.provider ?? rec.lastMetaProvider;
        rec.lastMetaModel = snap.runtimeInfo?.model ?? rec.lastMetaModel;
        rec.lastMetaCwd = snap.cwd ?? rec.lastMetaCwd;
        const prevPermIds = rec.pendingPermissions.map((p) => p.id).join(",");
        const submittedMap = new Map(
          rec.pendingPermissions
            .filter((p) => p.submittedAt !== null)
            .map((p) => [p.id, p.submittedAt]),
        );
        rec.pendingPermissions = (snap.pendingPermissions ?? []).map((req) =>
          mapPermissionRequest(req, submittedMap.get(req.id) ?? null),
        );
        const livePermIds = new Set(rec.pendingPermissions.map((p) => p.id));
        for (const key of Array.from(rec.submittedPermissionSignatures.keys())) {
          if (!livePermIds.has(key)) rec.submittedPermissionSignatures.delete(key);
        }
        const nextPermIds = rec.pendingPermissions.map((p) => p.id).join(",");
        if (prevPermIds !== nextPermIds) {
          authorityChanged = true;
        }
        if (snap.lastError) rec.lastError = truncateChars(snap.lastError, 220);
        this.commitAuthorityRead(rec, token);
      } else if (refreshed?.agent) {
        lastUsage = refreshed.agent.lastUsage ?? null;
      }

      // Guard timeline writeback with record identity, snapshotVersion & authority refresh generation (R2-P0 & R2-P1-4)!
      if (
        !this.disposed &&
        tl &&
        this.agents.get(agentId) === rec &&
        rec.snapshotVersion === token.hookVersion &&
        token.readSeq >= rec.lastCommittedAuthoritySeq
      ) {
        const entries = ((tl as { entries?: TimelineEntryLike[] })?.entries ?? []);
        // On explicit forceRefresh when idle, allow discovering a newer completed turn as well
        if (forceRefresh && rec.activeTurn === null) {
          rec.runtimeTurnConfirmed = false;
        }
        if (this.applyTailTimelineSummary(rec, entries)) {
          this.commitAuthorityRead(rec, token);
          this.schedulePersist();
          authorityChanged = true;
        }
      }

      if (authorityChanged && !this.disposed) {
        this.emitWatch();
      }

      if (qList && Array.isArray((qList as { items?: unknown[] }).items)) {
        queueItems = ((qList as { items: Array<Record<string, unknown>> }).items).map((item, idx) => ({
          messageId: String(item.messageId ?? item.id ?? `q-${idx}`),
          text: truncateChars(String(item.text ?? item.prompt ?? ""), 200),
          createdAt: typeof item.createdAt === "string" ? item.createdAt : undefined,
          source: typeof item.source === "string" ? item.source : undefined,
        }));
      }

      if (Array.isArray(bgList)) {
        backgroundWorkItems = bgList.map((item, idx) => {
          const obj = asRecord(item);
          return {
            id: String(obj.id ?? obj.terminalId ?? obj.name ?? `bg-${idx}`),
            kind: String(obj.kind ?? obj.type ?? "task"),
            label: truncateChars(String(obj.title ?? obj.label ?? obj.command ?? obj.id ?? "后台任务"), 120),
            status: typeof obj.status === "string" ? obj.status : undefined,
            raw: item,
          };
        });
      }
    }

    return {
      agentId,
      ledger: this.toLedger(rec),
      queueItems,
      backgroundWorkItems,
      lastUsage: lastUsage
        ? {
            inputTokens: lastUsage.inputTokens,
            cachedInputTokens: lastUsage.cachedInputTokens,
            outputTokens: lastUsage.outputTokens,
            totalCostUsd: lastUsage.totalCostUsd,
            contextWindowMaxTokens: lastUsage.contextWindowMaxTokens,
            contextWindowUsedTokens: lastUsage.contextWindowUsedTokens,
          }
        : null,
      aiSummaryInFlight: rec.aiInFlight,
    };
  }

  async respondPermission(
    input: {
      agentId: string;
      requestId: string;
      behavior: "allow" | "deny";
      selectedActionId?: string;
      message?: string;
      interrupt?: boolean;
      updatedInput?: Record<string, unknown>;
    },
    paseoOverride?: PaseoApi,
  ): Promise<{ status: "submitted" | "already_resolved"; requestId: string }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const api = paseoOverride ?? this.paseo;
    if (!api) throw new Error("宿主连接不可用，无法提交权限响应。");

    const lockKey = `${input.agentId}:${input.requestId}`;
    const signature = computePermissionSignature(input);
    const inFlight = this.inFlightPermissions.get(lockKey);
    if (inFlight) {
      // Identical verifiable decision shares the real submission promise; conflicting OR incomparable
      // decision (including distinct updatedInput!) explicitly rejects instead of claiming submitted (R3-P1-3)!
      if (signature === null || inFlight.signature === null || inFlight.signature !== signature) {
        throw new Error("该权限请求正在由另一端提交冲突决策，请稍候确认最新状态。");
      }
      return await inFlight.promise;
    }

    const executeSubmission = async (): Promise<{
      status: "submitted" | "already_resolved";
      requestId: string;
    }> => {
      const rec = this.ensureRecord(input.agentId);
      const existing = rec.pendingPermissions.find((p) => p.id === input.requestId);
      if (existing?.submittedAt !== null && existing?.submittedAt !== undefined) {
        const prevSig = rec.submittedPermissionSignatures.get(input.requestId);
        if (signature === null || !prevSig || prevSig !== signature) {
          throw new Error("该权限请求已提交过不同决策，正在等待宿主确认。");
        }
        return { status: "submitted", requestId: input.requestId };
      }

      let target = existing;
      if (!target) {
        const token = this.beginAuthorityRead(rec);
        // Propagate real refresh errors — never misreport refresh failure as already_resolved (P1-4)!
        const refreshed = await api.agents.ref(input.agentId).refresh();
        if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
        if (!refreshed?.agent) {
          throw new Error("无法获取目标会话的权威权限快照。");
        }
        // Check unified hook + authority generation barrier (R2-P1-4)!
        if (!this.canCommitAuthorityRead(input.agentId, rec, token)) {
          const liveNow = this.agents.get(input.agentId)?.pendingPermissions.find(
            (p) => p.id === input.requestId,
          );
          if (!liveNow) {
            return { status: "already_resolved", requestId: input.requestId };
          }
          if (liveNow.submittedAt !== null) {
            const prevSig = this.agents.get(input.agentId)?.submittedPermissionSignatures.get(input.requestId);
            if (signature === null || !prevSig || prevSig !== signature) {
              throw new Error("该权限请求已提交过不同决策，正在等待宿主确认。");
            }
            return { status: "submitted", requestId: input.requestId };
          }
          target = liveNow;
        } else {
          // Apply the COMPLETE authoritative pendingPermissions list BEFORE committing agent-level
          // authority generation so concurrent responses to sibling requests P & Q never drop P (R3-P1-2)!
          const submittedMap = new Map(
            rec.pendingPermissions
              .filter((p) => p.submittedAt !== null)
              .map((p) => [p.id, p.submittedAt]),
          );
          rec.pendingPermissions = (refreshed.agent.pendingPermissions ?? []).map((req) =>
            mapPermissionRequest(req, submittedMap.get(req.id) ?? null),
          );
          const livePermIds = new Set(rec.pendingPermissions.map((p) => p.id));
          for (const key of Array.from(rec.submittedPermissionSignatures.keys())) {
            if (!livePermIds.has(key)) rec.submittedPermissionSignatures.delete(key);
          }
          this.commitAuthorityRead(rec, token);

          const found = rec.pendingPermissions.find((p) => p.id === input.requestId);
          if (!found) {
            this.emitWatch();
            return { status: "already_resolved", requestId: input.requestId };
          }
          if (found.submittedAt !== null) {
            const prevSig = rec.submittedPermissionSignatures.get(input.requestId);
            if (signature === null || !prevSig || prevSig !== signature) {
              throw new Error("该权限请求已提交过不同决策，正在等待宿主确认。");
            }
            return { status: "submitted", requestId: input.requestId };
          }
          target = found;
        }
      }

      const response: AgentPermissionResponse =
        input.behavior === "allow"
          ? {
              behavior: "allow",
              ...(input.selectedActionId ? { selectedActionId: input.selectedActionId } : {}),
              ...(input.updatedInput ? { updatedInput: input.updatedInput } : {}),
            }
          : {
              behavior: "deny",
              ...(input.selectedActionId ? { selectedActionId: input.selectedActionId } : {}),
              ...(input.message ? { message: input.message } : {}),
              ...(input.interrupt !== undefined ? { interrupt: input.interrupt } : {}),
            };

      await api.agents.ref(input.agentId).respondToPermission({
        requestId: input.requestId,
        response,
      });

      // Mark as submitted (awaiting authoritative permission.after or refresh confirmation!)
      const latestRec = this.agents.get(input.agentId);
      const current = latestRec?.pendingPermissions.find((p) => p.id === input.requestId);
      if (current && latestRec) {
        current.submittedAt = this.nowIso();
        if (signature !== null) {
          latestRec.submittedPermissionSignatures.set(input.requestId, signature);
        }
      }
      this.emitWatch();
      return { status: "submitted", requestId: input.requestId };
    };

    const submissionPromise = executeSubmission();
    this.inFlightPermissions.set(lockKey, { signature, promise: submissionPromise });
    try {
      return await submissionPromise;
    } finally {
      if (this.inFlightPermissions.get(lockKey)?.promise === submissionPromise) {
        this.inFlightPermissions.delete(lockKey);
      }
    }
  }

  async sendMessage(
    input: {
      agentId: string;
      text: string;
      activeTurnBehavior: CockpitTurnBehavior;
    },
    paseoOverride?: PaseoApi,
  ): Promise<{ status: "submitted" }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const api = paseoOverride ?? this.paseo;
    if (!api) throw new Error("宿主连接不可用，无法发送消息。");

    const rec = this.ensureRecord(input.agentId);
    const versionBefore = rec.receipt.unreadVersion;
    const turnBefore = rec.latestTurnId;
    const snoozedBefore = rec.receipt.snoozedUntil;

    await api.agents.ref(input.agentId).send(input.text, {
      activeTurnBehavior: input.activeTurnBehavior,
    });
    if (this.disposed) return { status: "submitted" };

    // Conditionally clear unread/snooze ONLY if another client didn't concurrently set keepUnread or new turn arrived (P1-3)
    const current = this.agents.get(input.agentId);
    if (
      current &&
      current === rec &&
      current.receipt.unreadVersion === versionBefore &&
      current.latestTurnId === turnBefore &&
      !current.receipt.keepUnread
    ) {
      const now = this.nowIso();
      current.receipt.readAt = now;
      current.receipt.readTurnId = turnBefore;
      if (current.receipt.snoozedUntil === snoozedBefore) {
        current.receipt.snoozedUntil = null;
      }
      current.updatedAt = now;
      this.schedulePersist();
      this.emitWatch();
    }
    return { status: "submitted" };
  }

  async broadcastMessage(
    input: {
      broadcastId: string;
      agentIds: readonly string[];
      text: string;
      mode: BroadcastMode;
    },
    paseoOverride?: PaseoApi,
  ): Promise<{ broadcastId: string; results: BroadcastTargetResult[] }> {
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    // Register AbortController synchronously before any await so immediate cancelBroadcast() always finds it!
    const controller = new AbortController();
    this.activeBroadcasts.set(input.broadcastId, controller);

    try {
      await this.ensureReady();
      if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
      const api = paseoOverride ?? this.paseo;
      if (!api) throw new Error("宿主连接不可用，无法执行批量广播。");

      const targets = Array.from(new Set(input.agentIds)).slice(0, 20);
      const results: BroadcastTargetResult[] = new Array(targets.length);
      let cursor = 0;

      const worker = async () => {
        while (cursor < targets.length) {
          const index = cursor;
          cursor += 1;
          const agentId = targets[index]!;

          if (this.disposed || controller.signal.aborted) {
            results[index] = { agentId, status: "canceled", reason: "广播已取消" };
            continue;
          }

          try {
            const rec = this.ensureRecord(agentId);
            const versionBefore = rec.receipt.unreadVersion;
            const turnBefore = rec.latestTurnId;

            if (input.mode === "skip_running") {
              // Strict authoritative verification — NEVER send when refresh fails or returns null (P1-9)!
              let refreshed: Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>>;
              try {
                refreshed = await api.agents.ref(agentId).refresh();
              } catch (err) {
                results[index] = {
                  agentId,
                  status: "error",
                  reason: `状态核验失败，已按 skip_running 中止：${err instanceof Error ? err.message : String(err)}`,
                };
                continue;
              }
              if (this.disposed || controller.signal.aborted) {
                results[index] = { agentId, status: "canceled", reason: "广播已取消" };
                continue;
              }
              if (!refreshed?.agent) {
                results[index] = {
                  agentId,
                  status: "error",
                  reason: "无法核验会话实时状态，已按 skip_running 中止",
                };
                continue;
              }
              const status = refreshed.agent.status;
              const hasPerms = (refreshed.agent.pendingPermissions?.length ?? 0) > 0;
              if (status === "running" || status === "initializing" || hasPerms) {
                results[index] = {
                  agentId,
                  status: "skipped",
                  reason: hasPerms ? "存在待决策权限" : "正在执行中，已按策略跳过",
                };
                continue;
              }
              // Still explicitly pass "queue" so a turn starting right after refresh is never accidentally interrupted!
              await api.agents.ref(agentId).send(input.text, { activeTurnBehavior: "queue" });
            } else {
              // Always explicitly pass activeTurnBehavior (default "queue") — never rely on stale idle snapshot!
              await api.agents.ref(agentId).send(input.text, {
                activeTurnBehavior: input.mode,
              });
            }

            if (
              !this.disposed &&
              this.agents.get(agentId) === rec &&
              rec.receipt.unreadVersion === versionBefore &&
              rec.latestTurnId === turnBefore &&
              !rec.receipt.keepUnread
            ) {
              const now = this.nowIso();
              rec.receipt.readAt = now;
              rec.receipt.readTurnId = turnBefore;
              rec.updatedAt = now;
            }
            results[index] = { agentId, status: "submitted" };
          } catch (error) {
            results[index] = {
              agentId,
              status: "error",
              reason: error instanceof Error ? error.message : String(error),
            };
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(BROADCAST_CONCURRENCY, targets.length) }, () => worker()),
      );
      if (!this.disposed) {
        this.schedulePersist();
        this.emitWatch();
      }
      return { broadcastId: input.broadcastId, results };
    } finally {
      if (this.activeBroadcasts.get(input.broadcastId) === controller) {
        this.activeBroadcasts.delete(input.broadcastId);
      }
    }
  }

  cancelBroadcast(broadcastId: string): boolean {
    const ctrl = this.activeBroadcasts.get(broadcastId);
    if (!ctrl) return false;
    ctrl.abort();
    this.activeBroadcasts.delete(broadcastId);
    return true;
  }

  async stopAgent(agentId: string): Promise<{ ok: true }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    await this.cliControl.stopAgent(agentId, () => !this.disposed);
    return { ok: true };
  }

  async renameAgent(agentId: string, title: string): Promise<{ ok: true; title: string }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const applied = await this.cliControl.renameAgent(agentId, title, () => !this.disposed);
    const rec = this.agents.get(agentId);
    if (rec && !this.disposed) {
      rec.lastMetaTitle = applied;
    }
    return { ok: true, title: applied };
  }

  async archiveAgent(agentId: string, paseoOverride?: PaseoApi): Promise<{ archivedAt: string }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const api = paseoOverride ?? this.paseo;
    if (!api) throw new Error("宿主连接不可用，无法归档 Agent。");
    const res = await api.agents.ref(agentId).archive();
    this.stopActiveTimelineWatch(agentId);
    this.cancelAgentAiTask(agentId);
    this.agents.delete(agentId);
    this.schedulePersist();
    this.emitWatch();
    return { archivedAt: res.archivedAt };
  }

  async archiveWorkspace(
    input: { workspaceId: string; force?: boolean },
    paseoOverride?: PaseoApi,
  ): Promise<{
    archivedAt: string | null;
    error: string | null;
    warnings: Array<{ message: string; code?: string; plugin?: string }>;
  }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const api = paseoOverride ?? this.paseo;
    if (!api) throw new Error("宿主连接不可用，无法归档工作区。");
    const res = await api.workspaces.ref(input.workspaceId).archive({ force: Boolean(input.force) });
    return {
      archivedAt: res.archivedAt ?? null,
      error: res.error ?? null,
      warnings: (res.warnings ?? []).map((w) => ({
        message: w.message,
        code: w.code,
        plugin:
          typeof w.plugin === "string"
            ? w.plugin
            : w.plugin
              ? w.plugin.name || w.plugin.id
              : undefined,
      })),
    };
  }

  async manageQueue(
    input:
      | { action: "withdraw"; agentId: string; messageId: string }
      | { action: "promote"; agentId: string; messageId: string; behavior: "steer" | "interrupt" },
    paseoOverride?: PaseoApi,
  ): Promise<{ ok: boolean; reason?: "not_found" | "already_dispatching" | "unknown" }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const api = paseoOverride ?? this.paseo;
    if (!api) throw new Error("宿主连接不可用，无法管理排队消息。");
    const q = api.agents.ref(input.agentId).queue;
    if (input.action === "withdraw") {
      const res = await q.withdraw(input.messageId);
      if (res && typeof res === "object" && "withdrawn" in res && res.withdrawn === false) {
        return { ok: false, reason: res.reason ?? "unknown" };
      }
      return { ok: true };
    }
    const res = await q.promote(input.messageId, input.behavior);
    if (res && typeof res === "object" && "promoted" in res && res.promoted === false) {
      return { ok: false, reason: res.reason ?? "unknown" };
    }
    return { ok: true };
  }

  async stopBackgroundWork(
    input: { agentId: string; itemId: string },
    paseoOverride?: PaseoApi,
  ): Promise<{ ok: true }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const api = paseoOverride ?? this.paseo;
    if (!api) throw new Error("宿主连接不可用，无法停止后台任务。");
    const handle = api.agents.ref(input.agentId).backgroundWork;
    const list = await handle.list();
    // Re-check disposed right before invoking side-effect stop() (P1-8)!
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const target = list.find((item) => {
      const obj = asRecord(item);
      return String(obj.id ?? obj.terminalId ?? obj.name ?? "") === input.itemId;
    });
    if (!target) {
      throw new Error("未找到对应的运行中后台任务（可能已结束）。");
    }
    await handle.stop(target);
    return { ok: true };
  }

  async generateSummaryManual(
    agentId: string,
    paseoOverride?: PaseoApi,
  ): Promise<{ summary: AiTurnSummary }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const api = paseoOverride ?? this.paseo;
    if (!api) throw new Error("宿主连接不可用。");

    this.cancelAgentAiTask(agentId);
    const rec = this.ensureRecord(agentId);
    const expectedVersion = rec.aiTaskVersion;
    const versionBefore = rec.snapshotVersion;
    const ctrl = new AbortController();
    this.aiControllers.set(agentId, ctrl);
    rec.aiInFlight = true;

    try {
      const [refreshed, tl] = await Promise.all([
        api.agents.ref(agentId).refresh().catch(() => null),
        api.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true }),
      ]);
      if (this.disposed || ctrl.signal.aborted) {
        throw new Error("小结生成已取消。");
      }
      const entries = ((tl as { entries?: TimelineEntryLike[] })?.entries ?? []);
      const extracted = extractDeterministicTurnSummary(entries, rec.latestTurnId);
      if (!extracted) {
        throw new Error("当前会话暂无可供复盘的对话轮次。");
      }
      if (this.agents.get(agentId) === rec && rec.snapshotVersion === versionBefore) {
        rec.deterministicSummary = extracted;
      }

      const snap = refreshed?.agent;
      const summary = await generateAiTurnSummary({
        paseo: api,
        secretStore: this.secretStore,
        preferences: this.getPreferences(),
        agentTitle: snap?.title ?? rec.lastMetaTitle,
        workspaceName: null,
        agentProvider: snap?.provider ?? rec.lastMetaProvider,
        agentModel: snap?.runtimeInfo?.model ?? rec.lastMetaModel,
        agentCwd: snap?.cwd ?? rec.lastMetaCwd ?? process.cwd(),
        summary: extracted,
        signal: ctrl.signal,
        helperTracker: this.helperTracker,
        fetchFn: this.fetchFn,
      });

      if (
        this.disposed ||
        this.agents.get(agentId) !== rec ||
        rec.aiTaskVersion !== expectedVersion ||
        rec.snapshotVersion !== versionBefore
      ) {
        throw new Error("小结结果已过期。");
      }
      rec.aiSummary = summary;
      rec.updatedAt = this.nowIso();
      this.schedulePersist();
      this.emitWatch();
      return { summary };
    } finally {
      if (this.aiControllers.get(agentId) === ctrl) {
        this.aiControllers.delete(agentId);
      }
      if (rec.aiTaskVersion === expectedVersion) {
        rec.aiInFlight = false;
      }
    }
  }

  async clearAllAiSummaries(): Promise<{ cleared: number }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    let cleared = 0;
    for (const [agentId, rec] of this.agents.entries()) {
      this.cancelAgentAiTask(agentId);
      if (rec.aiSummary !== null) {
        rec.aiSummary = null;
        cleared += 1;
      }
    }
    if (cleared > 0) {
      this.schedulePersist();
      this.emitWatch();
    }
    return { cleared };
  }

  /**
   * Four-phase ordered teardown:
   * 1. Stop accepting new work, cancel timers & active broadcasts.
   * 2. Cancel scheduled/in-flight AI tasks, unsubscribe timelines, invalidate versions.
   * 3. Flush already-accepted pending ledger writes, reclaim all active/in-flight helpers via archive(), and drain disk queue.
   * 4. Close all active watch subscribers.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    // Phase 1
    this.disposed = true;
    if (this.stuckScanTimer) {
      clearInterval(this.stuckScanTimer);
      this.stuckScanTimer = null;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    for (const ctrl of this.activeBroadcasts.values()) {
      ctrl.abort();
    }
    this.activeBroadcasts.clear();

    // Phase 2
    for (const timer of this.aiTimers.values()) {
      clearTimeout(timer);
    }
    this.aiTimers.clear();
    for (const ctrl of this.aiControllers.values()) {
      ctrl.abort();
    }
    this.aiControllers.clear();
    for (const unsub of this.timelineSubs.values()) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    this.timelineSubs.clear();
    for (const rec of this.agents.values()) {
      rec.aiTaskVersion += 1;
      rec.aiInFlight = false;
    }

    // Phase 3: Flush already-accepted debounced ledger writes (P1-7) & reclaim all Paseo helpers (P0-1)
    if (this.dirtyState) {
      this.dirtyState = false;
      await this.stateStore.save(this.toPersistedState()).catch(() => {});
    }
    await this.helperTracker.reclaimAll(5_000);
    await this.stateStore.drain();

    // Phase 4: Close all watch subscribers
    for (const sub of Array.from(this.subscribers)) {
      sub.closed = true;
      sub.pendingEvent = null;
      this.subscribers.delete(sub);
    }
    this.paseo = null;
  }
}
