import crypto from "node:crypto";
import type { PaseoApi } from "@getpaseo/client";
type AgentQueueItem = Awaited<
  ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["queue"]["list"]>
>["items"][number];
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
  type AiSummaryError,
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
  type ProviderSubagentItem,
  type QueueItemBrief,
  type QueueRecoveryItem,
  type SoundCueEvent,
} from "../shared/contracts";
import { parseQuestionFormQuestions } from "../shared/questions";
import type { CockpitPreferences } from "../shared/settings";
import {
  createEmptyPersistedState,
  extractDeterministicTurnSummary,
  extractTimelineProviderSubagents,
  isDeterministicSummaryContentEqual,
  mergeProviderSubagents,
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
  aiSummaryError: AiSummaryError | null;
  // Runtime-only tracking (never persisted)
  snapshotVersion: number;
  errorDismissSeq: number;
  authorityRefreshSeq: number;
  lastCommittedAuthoritySeq: number;
  liveProgressSeq: number;
  daemonBgSeq: number;
  lastBgEventGlobalSeq: number;
  subagentLiveSeq: number;
  runtimeTurnConfirmed: boolean;
  timelineProbedPages: number;
  timelineDegradedTurnId: string | null;
  submittedPermissionSignatures: Map<string, string>;
  rawPermissionInputs: Map<string, Record<string, unknown>>;
  queueRecoveryItems: QueueRecoveryItem[];
  liveProviderSubagents: Map<string, ProviderSubagentItem>;
  timelineProviderSubagents: ProviderSubagentItem[];
  liveSubagentsReconcilePending: Set<string>;
  removedSubagentIds: Set<string>;
  removedSubagentToolCallIds: Set<string>;
  authoritativeWaitingOn: number | null;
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
  notifiedSnoozeUntil: string | null;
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
const MAX_QUEUE_EDIT_CHARS = 32_000;

function getQueueItemEditBlockedReason(item: AgentQueueItem): string | null {
  if (item.state === "dispatching") {
    return "消息已开始分发，不可修改";
  }
  if (item.held) {
    return "消息处于暂挂状态，不可就地编辑";
  }
  if (item.sender.kind !== "user") {
    return "非用户来源的队列项，不可就地编辑";
  }
  if (item.attachments && item.attachments.length > 0) {
    return "包含附件的排队消息不可就地编辑";
  }
  if (item.providerSwitch) {
    return "包含模型/提供商切换的排队消息不可就地编辑";
  }
  if (item.text.length > MAX_QUEUE_EDIT_CHARS) {
    return "超过 32,000 字符的排队消息不可就地编辑";
  }
  return null;
}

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

  const questions = req.kind === "question" ? parseQuestionFormQuestions(req.input) : null;
  const hasNativeActions = Boolean(req.actions && req.actions.length > 0);
  const requiresNativeUi =
    (req.kind === "question" && !hasNativeActions && !questions) || commandTruncated || planTruncated;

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
    ...(questions ? { questions } : {}),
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
  private readonly agentQueueChains = new Map<string, Promise<void>>();
  private readonly inFlightQueueEdits = new Set<Promise<unknown>>();
  private readonly stuckProbeInFlight = new Set<string>();
  private readonly subscribers = new Set<WatchSubscriber>();
  private readonly helperTracker: HelperArchiveTracker = createHelperArchiveTracker();
  private readonly instanceId = crypto.randomUUID();

  private paseo: PaseoApi | null = null;
  private manualPaseo: PaseoApi | null = null;
  private readonly persistentPaseoEntries: Array<{
    paseo: PaseoApi;
    signal: AbortSignal;
    cleanup: () => void;
  }> = [];
  private hostId: string | null = null;
  private eventObservationRelease: (() => void) | null = null;
  private eventObservationGen = 0;
  private eventObservationNeedsReconcile = false;
  private daemonBgGlobalSeq = 0;
  private pendingDaemonEvents: Record<string, unknown>[] = [];
  private coldStartState: "idle" | "running" | "done" = "idle";
  private coldStartGen = 0;
  private coldStartOwnerPaseo: PaseoApi | null = null;
  private coldStartTried = new Set<PaseoApi>();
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

  private runSerializedQueueOp<T>(agentId: string, op: () => Promise<T>): Promise<T> {
    const prev = this.agentQueueChains.get(agentId) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(op);
    const tail = run.then(
      () => {},
      () => {},
    );
    this.agentQueueChains.set(agentId, tail);
    void tail.finally(() => {
      if (this.agentQueueChains.get(agentId) === tail) {
        this.agentQueueChains.delete(agentId);
      }
    });
    return run;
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
        aiSummaryError: null,
        snapshotVersion: 0,
        errorDismissSeq: 0,
        authorityRefreshSeq: 0,
        lastCommittedAuthoritySeq: 0,
        liveProgressSeq: 0,
        daemonBgSeq: 0,
        lastBgEventGlobalSeq: 0,
        subagentLiveSeq: 0,
        runtimeTurnConfirmed: false,
        timelineProbedPages: 0,
        timelineDegradedTurnId: null,
        submittedPermissionSignatures: new Map(),
        rawPermissionInputs: new Map(),
        queueRecoveryItems: [],
        liveProviderSubagents: new Map(),
        timelineProviderSubagents: [],
        liveSubagentsReconcilePending: new Set(),
        removedSubagentIds: new Set(),
        removedSubagentToolCallIds: new Set(),
        authoritativeWaitingOn: null,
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
        notifiedSnoozeUntil: null,
      };
      this.agents.set(agentId, rec);
    }
    return rec;
  }

  private syncPendingPermissions(
    rec: RuntimeAgentRecord,
    rawRequests: readonly AgentPermissionRequest[],
  ): void {
    const submittedMap = new Map(
      rec.pendingPermissions
        .filter((p) => p.submittedAt !== null)
        .map((p) => [p.id, p.submittedAt]),
    );
    rec.pendingPermissions = rawRequests.map((req) =>
      mapPermissionRequest(req, submittedMap.get(req.id) ?? null),
    );
    const livePermIds = new Set(rec.pendingPermissions.map((p) => p.id));
    for (const req of rawRequests) {
      if (req.input && typeof req.input === "object" && !Array.isArray(req.input)) {
        rec.rawPermissionInputs.set(req.id, { ...req.input });
      }
    }
    for (const key of Array.from(rec.submittedPermissionSignatures.keys())) {
      if (!livePermIds.has(key)) rec.submittedPermissionSignatures.delete(key);
    }
    for (const key of Array.from(rec.rawPermissionInputs.keys())) {
      if (!livePermIds.has(key)) rec.rawPermissionInputs.delete(key);
    }
  }

  private getMergedProviderSubagents(rec: RuntimeAgentRecord): ProviderSubagentItem[] {
    return mergeProviderSubagents(
      Array.from(rec.liveProviderSubagents.values()),
      rec.timelineProviderSubagents,
    );
  }

  private hasRunningSubtasks(
    agentId: string,
    rec: RuntimeAgentRecord,
    visited: Set<string> = new Set(),
  ): boolean {
    if (visited.has(agentId)) return false;
    visited.add(agentId);
    if (
      this.getMergedProviderSubagents(rec).some(
        (sub) => !sub.archived && sub.status === "running",
      )
    ) {
      return true;
    }
    // Graph-based native child/descendant check (covers cold-start, multi-level A->B->C, child waitingOn, and detach, R2/R3-P1-5)!
    for (const [childId, childRec] of this.agents.entries()) {
      if (childRec.lastMetaParentAgentId !== agentId || childRec.lastMetaBackground) continue;
      if (
        childRec.activeTurn !== null ||
        (childRec.authoritativeWaitingOn ?? 0) > 0 ||
        this.hasRunningSubtasks(childId, childRec, visited)
      ) {
        return true;
      }
    }
    return false;
  }

  private setAuthoritativeWaitingOn(
    rec: RuntimeAgentRecord,
    nextValue: number,
    options?: { bumpGlobalSeq?: boolean },
  ): boolean {
    const prevAncestors = this.collectAncestorRunningSnapshot(rec.lastMetaParentAgentId);
    if (options?.bumpGlobalSeq !== false) {
      rec.lastBgEventGlobalSeq = ++this.daemonBgGlobalSeq;
    }
    const changed = rec.authoritativeWaitingOn !== nextValue;
    if (changed) {
      rec.authoritativeWaitingOn = nextValue;
      this.resetAncestorsAfterTransition(prevAncestors);
    }
    return changed;
  }

  private collectAncestorRunningSnapshot(startParentId: string | null): Map<string, boolean> {
    const map = new Map<string, boolean>();
    let cur = startParentId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const rec = this.agents.get(cur);
      if (!rec) break;
      map.set(cur, this.hasRunningSubtasks(cur, rec));
      cur = rec.lastMetaParentAgentId;
    }
    return map;
  }

  private resetSilenceIfSubtasksCleared(
    agentId: string,
    rec: RuntimeAgentRecord,
    hadRunningSubtasks: boolean,
  ): void {
    if (!hadRunningSubtasks || this.hasRunningSubtasks(agentId, rec)) return;
    if (rec.activeTurn) {
      rec.activeTurn.lastProgressAt = this.nowIso();
      rec.notifiedStuckKey = null;
    }
  }

  private resetAncestorsAfterTransition(priorSnapshots: ReadonlyMap<string, boolean>): void {
    for (const [ancestorId, hadRunning] of priorSnapshots.entries()) {
      const rec = this.agents.get(ancestorId);
      if (rec) {
        this.resetSilenceIfSubtasksCleared(ancestorId, rec, hadRunning);
      }
    }
  }

  private touchAncestorsProgress(startParentId: string | null, now: string): void {
    let cur = startParentId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const rec = this.agents.get(cur);
      if (!rec) break;
      if (rec.activeTurn) {
        rec.activeTurn.lastProgressAt = now;
      }
      cur = rec.lastMetaParentAgentId;
    }
  }

  private extractParentAgentIdFromSnap(snap: unknown): string | null | undefined {
    const obj = asRecord(snap);
    if (typeof obj.parentAgentId === "string" && obj.parentAgentId.trim()) {
      return obj.parentAgentId.trim();
    }
    const labels = asRecord(obj.labels);
    const labelParent = labels["paseo.parent-agent-id"];
    if (typeof labelParent === "string" && labelParent.trim()) {
      return labelParent.trim();
    }
    // If `labels` or `parentAgentId` was explicitly supplied without a parent, record explicit detach (`null`)
    if ("parentAgentId" in obj || "labels" in obj) {
      return null;
    }
    return undefined;
  }

  private updateParentLink(rec: RuntimeAgentRecord, nextParentId: string | null): void {
    const prevParentId = rec.lastMetaParentAgentId;
    if (prevParentId === nextParentId) return;
    const prevAncestors = this.collectAncestorRunningSnapshot(prevParentId);
    rec.lastMetaParentAgentId = nextParentId;
    this.resetAncestorsAfterTransition(prevAncestors);
  }

  private markAsyncSubagentCompletionUnread(rec: RuntimeAgentRecord): boolean {
    if (rec.activeTurn !== null) return false;
    const prevReadMs = Date.parse(rec.receipt.readAt ?? "") || 0;
    const endedMs = Math.max(this.nowFn(), prevReadMs + 1);
    rec.latestTurnEndedAt = new Date(endedMs).toISOString();
    rec.receipt.unreadVersion += 1;
    rec.timelineProbedPages = 0;
    this.schedulePersist();
    return true;
  }

  private async fetchBoundedTimeline(
    handle: ReturnType<PaseoApi["agents"]["ref"]>,
    options: { maxPages: number; pageLimit: number },
  ): Promise<{
    entries: TimelineEntryLike[];
    isComplete: boolean;
    pagesFetched: number;
    protocolIncomplete: boolean;
  } | null> {
    const first = await handle.timeline
      .refetch({ direction: "tail", limit: options.pageLimit, wholeTurns: true })
      .catch(() => null);
    if (!first || this.disposed) return null;

    type TimelinePage = {
      entries?: TimelineEntryLike[];
      hasOlder?: boolean;
      epoch?: string;
      staleCursor?: boolean;
      startCursor?: { epoch: string; seq: number } | null;
    };
    const firstPage = first as TimelinePage;
    const tailEntries = Array.isArray(firstPage.entries) ? firstPage.entries : [];
    const maxEntries = options.maxPages * options.pageLimit;
    let hasOlder = Boolean(firstPage.hasOlder);
    let cursor = firstPage.startCursor ?? null;
    const initialEpoch = typeof firstPage.epoch === "string" ? firstPage.epoch : null;
    let protocolIncomplete = false;

    if (!hasOlder || options.maxPages <= 1) {
      const trimmed = tailEntries.length > maxEntries;
      return {
        entries: trimmed ? tailEntries.slice(-maxEntries) : tailEntries,
        isComplete: !hasOlder && !trimmed,
        pagesFetched: 1,
        protocolIncomplete: false,
      };
    }

    if (!cursor) {
      // hasOlder is true but no startCursor supplied: treat as incomplete history (P2-2)
      return {
        entries: tailEntries.length > maxEntries ? tailEntries.slice(-maxEntries) : tailEntries,
        isComplete: false,
        pagesFetched: 1,
        protocolIncomplete: true,
      };
    }

    const olderChunks: TimelineEntryLike[][] = [];
    let pagesFetched = 1;
    let collectedCount = tailEntries.length;
    let prevSeq = cursor.seq;

    while (
      hasOlder &&
      cursor &&
      pagesFetched < options.maxPages &&
      collectedCount < maxEntries &&
      !this.disposed
    ) {
      const next = await handle.timeline
        .refetch({ direction: "before", cursor, limit: options.pageLimit })
        .catch(() => null);
      if (!next || this.disposed) {
        protocolIncomplete = true;
        break;
      }
      const page = next as TimelinePage;
      if (page.staleCursor) {
        protocolIncomplete = true;
        break;
      }
      if (initialEpoch && typeof page.epoch === "string" && page.epoch !== initialEpoch) {
        protocolIncomplete = true;
        break;
      }
      const chunk = Array.isArray(page.entries) ? page.entries : [];
      if (chunk.length === 0) {
        // Empty chunk while hasOlder was true is anomalous — do NOT falsely mark complete (P2-2)!
        protocolIncomplete = true;
        break;
      }
      const nextHasOlder = Boolean(page.hasOlder);
      const nextCursor = page.startCursor ?? null;
      // Validate strictly decreasing cursor on ALL pages, including final page when startCursor is present (R2-P2)!
      if ((nextHasOlder && !nextCursor) || (nextCursor && nextCursor.seq >= prevSeq)) {
        protocolIncomplete = true;
        break;
      }
      olderChunks.push(chunk);
      collectedCount += chunk.length;
      pagesFetched += 1;
      hasOlder = nextHasOlder;
      if (nextCursor) {
        prevSeq = nextCursor.seq;
      }
      cursor = nextCursor;
    }

    const combined: TimelineEntryLike[] = [];
    for (let i = olderChunks.length - 1; i >= 0; i -= 1) {
      const chunk = olderChunks[i];
      if (chunk) combined.push(...chunk);
    }
    combined.push(...tailEntries);

    const trimmed = combined.length > maxEntries;
    const boundedEntries = trimmed ? combined.slice(-maxEntries) : combined;
    return {
      entries: boundedEntries,
      isComplete: !hasOlder && !protocolIncomplete && !trimmed,
      pagesFetched,
      protocolIncomplete,
    };
  }

  private hasEffectiveRunningToTerminalTransition(
    prevMerged: readonly ProviderSubagentItem[],
    nextMerged: readonly ProviderSubagentItem[],
  ): boolean {
    const prevRunningIds = new Set<string>();
    const prevRunningCallIds = new Set<string>();
    for (const s of prevMerged) {
      if (!s.archived && s.status === "running") {
        prevRunningIds.add(s.id);
        if (s.toolCallId) prevRunningCallIds.add(s.toolCallId);
      }
    }
    if (prevRunningIds.size === 0 && prevRunningCallIds.size === 0) return false;
    return nextMerged.some(
      (s) =>
        !s.archived &&
        (s.status === "completed" || s.status === "failed") &&
        (prevRunningIds.has(s.id) || (s.toolCallId !== null && prevRunningCallIds.has(s.toolCallId))),
    );
  }

  private mergeTimelineSubagentsIntoRecord(
    agentId: string,
    rec: RuntimeAgentRecord,
    entries: readonly TimelineEntryLike[],
    mode: "incremental" | "authoritative",
    isCompleteHistory = true,
  ): boolean {
    // Extract ALL scanned subagents WITHOUT pre-truncation so terminal states ALWAYS resolve
    // stale running records before the 40-item display cap is applied (P1-4)!
    const rawExtracted = extractTimelineProviderSubagents(entries, this.nowIso(), {
      maxItems: Number.POSITIVE_INFINITY,
    });
    const extracted = rawExtracted.filter(
      (sub) =>
        !rec.removedSubagentIds.has(sub.id) &&
        (!sub.toolCallId || !rec.removedSubagentToolCallIds.has(sub.toolCallId)),
    );
    const prevMerged = this.getMergedProviderSubagents(rec);
    const hadRunning = this.hasRunningSubtasks(agentId, rec);
    const prevAncestors = this.collectAncestorRunningSnapshot(rec.lastMetaParentAgentId);
    const prevTlStatusByCallId = new Map<string, ProviderSubagentItem["status"]>();
    for (const prevItem of rec.timelineProviderSubagents) {
      if (prevItem.toolCallId) prevTlStatusByCallId.set(prevItem.toolCallId, prevItem.status);
    }
    const prevSig = prevMerged
      .map((s) => `${s.id}:${s.status}:${s.lastAction ?? ""}:${s.archived ? "1" : "0"}`)
      .join("|");

    if (mode === "authoritative") {
      if (isCompleteHistory) {
        rec.timelineProviderSubagents = mergeProviderSubagents(extracted, []);
      } else {
        // Partial tail fetch (hasOlder === true): resolve ALL scanned statuses against retained prev
        // BEFORE bounding to 40 items (P1-4)!
        const retainedPrev = rec.timelineProviderSubagents.filter(
          (sub) =>
            !rec.removedSubagentIds.has(sub.id) &&
            (!sub.toolCallId || !rec.removedSubagentToolCallIds.has(sub.toolCallId)),
        );
        rec.timelineProviderSubagents = mergeProviderSubagents(extracted, retainedPrev);
      }
      // After a daemon event reconnect, reconcile ONLY if the parent toolCall actually transitioned
      // running -> terminal OR has a terminal timestamp strictly newer than the live update (R2/R3-P1-1)!
      // Under partial history (!isCompleteHistory), retain uncovered pending IDs for subsequent deeper probes (R2-P1-3)!
      if (rec.liveSubagentsReconcilePending.size > 0) {
        const tlByToolCallId = new Map<string, ProviderSubagentItem>();
        for (const item of extracted) {
          if (item.toolCallId) tlByToolCallId.set(item.toolCallId, item);
        }
        for (const subId of Array.from(rec.liveSubagentsReconcilePending)) {
          const liveItem = rec.liveProviderSubagents.get(subId);
          if (!liveItem || liveItem.status !== "running" || !liveItem.toolCallId) {
            rec.liveSubagentsReconcilePending.delete(subId);
            continue;
          }
          const tlItem = tlByToolCallId.get(liveItem.toolCallId);
          if (!tlItem) {
            if (isCompleteHistory) {
              rec.liveSubagentsReconcilePending.delete(subId);
            }
            continue;
          }
          rec.liveSubagentsReconcilePending.delete(subId);
          if (tlItem.status === "running") continue;
          const prevTlStatus = prevTlStatusByCallId.get(liveItem.toolCallId);
          const tlMs = Date.parse(tlItem.updatedAt) || 0;
          const liveMs = Date.parse(liveItem.updatedAt) || 0;
          const bothTimed = tlMs > 0 && liveMs > 0;
          const timelineOlderOrEqual = bothTimed && tlMs <= liveMs;
          const transitionedDuringDisconnect = prevTlStatus === "running" && !timelineOlderOrEqual;
          const newerTerminalEvidence = bothTimed && tlMs > liveMs;
          if (transitionedDuringDisconnect || newerTerminalEvidence) {
            rec.liveProviderSubagents.set(subId, {
              ...liveItem,
              status: tlItem.status,
              updatedAt: tlItem.updatedAt,
            });
          }
        }
      }
    } else if (extracted.length > 0) {
      rec.timelineProviderSubagents = mergeProviderSubagents(
        extracted,
        rec.timelineProviderSubagents,
      );
    } else {
      return false;
    }

    const nextMerged = this.getMergedProviderSubagents(rec);
    // Idempotent unread advancement based strictly on effective merged state transition (R2-P1-1)!
    let unreadMarked = false;
    if (
      rec.activeTurn === null &&
      this.hasEffectiveRunningToTerminalTransition(prevMerged, nextMerged)
    ) {
      unreadMarked = this.markAsyncSubagentCompletionUnread(rec);
    }

    this.resetSilenceIfSubtasksCleared(agentId, rec, hadRunning);
    this.resetAncestorsAfterTransition(prevAncestors);

    const nextSig = nextMerged
      .map((s) => `${s.id}:${s.status}:${s.lastAction ?? ""}:${s.archived ? "1" : "0"}`)
      .join("|");
    return nextSig !== prevSig || unreadMarked;
  }

  private extractWaitingOnFromAgentSnap(snap: unknown): number | null {
    const obj = asRecord(snap);
    // Strict Paseo SDK `getAgentWaitingOn` precedence:
    // explicit `waitingOn` (including 0!) > `backgroundWork.runningCount` > `backgroundWork.count` (P1-3)
    if (typeof obj.waitingOn === "number" && Number.isFinite(obj.waitingOn)) {
      return Math.max(0, Math.floor(obj.waitingOn));
    }
    const bgObj = asRecord(obj.backgroundWork);
    if (typeof bgObj.runningCount === "number" && Number.isFinite(bgObj.runningCount)) {
      return Math.max(0, Math.floor(bgObj.runningCount));
    }
    if (typeof bgObj.count === "number" && Number.isFinite(bgObj.count)) {
      return Math.max(0, Math.floor(bgObj.count));
    }
    return null;
  }

  private toLedger(rec: RuntimeAgentRecord): CockpitAgentLedger {
    const providerSubagents = this.getMergedProviderSubagents(rec);
    return {
      receipt: { ...rec.receipt },
      pendingPermissions: rec.pendingPermissions.map((p) => ({
        ...p,
        actions: p.actions ? p.actions.map((a) => ({ ...a })) : undefined,
        questions: p.questions
          ? p.questions.map((q) => ({
              ...q,
              options: q.options.map((opt) => ({ ...opt })),
            }))
          : undefined,
      })),
      activeTurn: rec.activeTurn ? { ...rec.activeTurn } : null,
      latestTurnId: rec.latestTurnId,
      latestTurnEndedAt: rec.latestTurnEndedAt,
      lastError: rec.lastError,
      deterministicSummary: rec.deterministicSummary,
      aiSummary: rec.aiSummary,
      aiSummaryError: rec.aiSummaryError ? { ...rec.aiSummaryError } : null,
      providerSubagents,
      ...(rec.authoritativeWaitingOn !== null ? { waitingOn: rec.authoritativeWaitingOn } : {}),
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
        ...(rec.notifiedSnoozeUntil ? { notifiedSnoozeUntil: rec.notifiedSnoozeUntil } : {}),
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
    kind: "permission" | "alert" | "finished" | "snooze";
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
        target.notifiedSnoozeUntil = rec.notifiedSnoozeUntil ?? null;
      }
      this.started = true;
      // Replay any daemon events buffered while state.json was hydrating (P0-2)!
      if (this.pendingDaemonEvents.length > 0) {
        const queued = this.pendingDaemonEvents.splice(0, this.pendingDaemonEvents.length);
        for (const msg of queued) {
          if (this.disposed) break;
          this.handleDaemonEvent(msg);
        }
      }
      this.stuckScanTimer = setInterval(() => {
        this.scanStuckTurns();
        this.scanExpiredSnoozes();
      }, this.stuckScanIntervalMs);
      this.stuckScanTimer.unref?.();
      // Check immediately for snoozes that expired while daemon/plugin was down
      this.scanExpiredSnoozes();
      // Broadcast authoritative hydrated ledger to any early subscribers!
      this.emitWatch();
    })();
    return this.startPromise;
  }

  discoverHostId(paseo: PaseoApi | null | undefined): void {
    if (this.disposed || this.hostId || !paseo?.hosts || typeof paseo.hosts.list !== "function") {
      return;
    }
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

  private activateLongLivedPaseo(paseo: PaseoApi | null): void {
    if (this.disposed) return;
    if (this.paseo === paseo) {
      if (paseo) {
        this.discoverHostId(paseo);
        if (!this.eventObservationRelease) {
          this.attachLiveDaemonEvents(paseo);
        }
      }
      return;
    }

    if (this.eventObservationRelease) {
      try {
        this.eventObservationRelease();
      } catch {
        // ignore prior observation release errors
      }
      this.eventObservationRelease = null;
    }
    for (const unsub of this.timelineSubs.values()) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    this.timelineSubs.clear();

    this.paseo = paseo;
    if (this.coldStartState === "running" && this.coldStartOwnerPaseo && this.coldStartOwnerPaseo !== paseo) {
      this.coldStartGen += 1;
      this.coldStartOwnerPaseo = null;
      this.coldStartState = "idle";
    }
    if (!paseo) return;

    this.discoverHostId(paseo);
    this.attachLiveDaemonEvents(paseo);
    if (this.coldStartState === "idle") {
      this.startColdStartCompensation(paseo);
    }
    for (const [agentId, rec] of this.agents.entries()) {
      if (rec.activeTurn !== null) {
        this.ensureActiveTimelineWatch(agentId);
      }
    }
  }

  private isPersistentPaseoAlive(paseo: PaseoApi): boolean {
    if (this.paseo === paseo) return true;
    return this.persistentPaseoEntries.some(
      (entry) => entry.paseo === paseo && !entry.signal.aborted,
    );
  }

  private startColdStartCompensation(paseo: PaseoApi, tried?: Set<PaseoApi>): void {
    if (this.disposed || this.coldStartState !== "idle") return;
    this.coldStartState = "running";
    const gen = ++this.coldStartGen;
    const seen = tried ?? new Set<PaseoApi>();
    seen.add(paseo);
    this.coldStartOwnerPaseo = paseo;
    this.coldStartTried = seen;
    void this.compensateColdStart(paseo, gen, seen);
  }

  /**
   * Bind a long-lived subscription PaseoApi (watchCockpitSub) with automatic failover
   * when multiple clients subscribe and one disconnects.
   */
  bindPersistentPaseo(paseo: PaseoApi, signal: AbortSignal): () => void {
    if (this.disposed || signal.aborted) {
      return () => {};
    }
    let released = false;
    const entry = {
      paseo,
      signal,
      cleanup: () => {
        if (released) return;
        released = true;
        signal.removeEventListener("abort", entry.cleanup);
        const idx = this.persistentPaseoEntries.indexOf(entry);
        if (idx >= 0) {
          this.persistentPaseoEntries.splice(idx, 1);
        }
        if (!this.disposed && this.coldStartState === "running" && this.coldStartOwnerPaseo === paseo) {
          this.coldStartGen += 1;
          this.coldStartOwnerPaseo = null;
          this.coldStartState = "idle";
          const alt = this.persistentPaseoEntries.find(
            (item) => !item.signal.aborted && !this.coldStartTried.has(item.paseo),
          )?.paseo;
          if (alt) {
            this.startColdStartCompensation(alt, this.coldStartTried);
          }
        }
        if (!this.disposed && this.paseo === paseo) {
          const next =
            this.persistentPaseoEntries.find((item) => !item.signal.aborted)?.paseo ??
            this.manualPaseo ??
            null;
          this.activateLongLivedPaseo(next);
        }
      },
    };
    this.persistentPaseoEntries.push(entry);
    signal.addEventListener("abort", entry.cleanup, { once: true });

    if (!this.paseo || this.paseo === this.manualPaseo) {
      this.activateLongLivedPaseo(paseo);
    } else {
      this.discoverHostId(paseo);
      // If earlier primary's cold-start compensation failed while staying connected, retry on this newly registered live connection!
      if (this.coldStartState === "idle") {
        this.startColdStartCompensation(paseo);
      }
    }
    return entry.cleanup;
  }

  /**
   * Backward-compatible manual binding (primarily for unit tests).
   * Production hooks & one-shot RPCs MUST NOT call this; pass ephemeral PaseoApi per call instead.
   */
  bindPaseo(paseo: PaseoApi): void {
    if (this.disposed) return;
    this.manualPaseo = paseo;
    if (this.persistentPaseoEntries.length === 0) {
      this.activateLongLivedPaseo(paseo);
    } else {
      this.discoverHostId(paseo);
    }
  }

  private attachLiveDaemonEvents(paseo: PaseoApi): void {
    if (this.eventObservationRelease) {
      try {
        this.eventObservationRelease();
      } catch {
        // ignore prior observation release errors
      }
      this.eventObservationRelease = null;
    }
    if (typeof paseo.observeEvents !== "function") return;
    const obsGen = ++this.eventObservationGen;
    try {
      const observation = paseo.observeEvents([
        "agent.provider_subagents.update",
        "agent.background_work.update",
      ]);
      let established = false;
      const clearIfCurrent = () => {
        if (this.eventObservationGen === obsGen) {
          this.eventObservationRelease = null;
          // Mark service-level reconcile flag so re-mounting after async failure reconciles missed events (R2-P1-4)!
          this.eventObservationNeedsReconcile = true;
        }
      };
      observation.subscribe({
        snapshot: () => {
          if (this.disposed || this.eventObservationGen !== obsGen) return;
          if (established || this.eventObservationNeedsReconcile) {
            this.eventObservationNeedsReconcile = false;
            established = true;
            // Reconnected after disconnect or re-mounted after error: reconcile active/subagent-bearing records (P1-4)!
            void this.reconcileActiveAfterReconnect(paseo);
          } else {
            established = true;
          }
        },
        update: (message) => {
          if (this.disposed || this.eventObservationGen !== obsGen) return;
          this.enqueueOrHandleDaemonEvent(message as Record<string, unknown>);
        },
        error: () => {
          clearIfCurrent();
        },
      });
      const maybeReady =
        observation && typeof observation === "object" && "ready" in observation
          ? (observation as { ready?: Promise<unknown> }).ready
          : undefined;
      if (maybeReady && typeof maybeReady.catch === "function") {
        void maybeReady.catch(() => {
          clearIfCurrent();
        });
      }
      this.eventObservationRelease = () => {
        if (this.eventObservationGen === obsGen) {
          this.eventObservationGen += 1;
        }
        void observation.release().catch(() => {});
      };
    } catch {
      // Older daemon or minimal test stub without observeEvents support
    }
  }

  private enqueueOrHandleDaemonEvent(message: Record<string, unknown>): void {
    if (this.disposed) return;
    if (!this.started) {
      // Buffer until state.json hydration completes so persisted receipts are NEVER clobbered (P0-2)!
      if (this.pendingDaemonEvents.length >= 256) {
        this.pendingDaemonEvents.shift();
      }
      this.pendingDaemonEvents.push(message);
      return;
    }
    this.handleDaemonEvent(message);
  }

  private async reconcileActiveAfterReconnect(paseo: PaseoApi): Promise<void> {
    await this.ensureReady();
    if (this.disposed || this.paseo !== paseo) return;
    const candidateIds: string[] = [];
    for (const [id, rec] of this.agents.entries()) {
      if (
        rec.activeTurn !== null ||
        this.hasRunningSubtasks(id, rec) ||
        (rec.authoritativeWaitingOn ?? 0) > 0
      ) {
        rec.timelineProbedPages = 0;
        for (const [subId, sub] of rec.liveProviderSubagents.entries()) {
          if (sub.status === "running") rec.liveSubagentsReconcilePending.add(subId);
        }
        candidateIds.push(id);
      }
    }
    if (candidateIds.length > 0) {
      await this.enrichAgents(candidateIds.slice(0, 20), paseo);
    }
  }

  private handleDaemonEvent(message: Record<string, unknown>): void {
    const type = message.type;
    const payload = asRecord(message.payload);

    if (type === "agent.provider_subagents.update") {
      const kind = payload.kind;
      if (kind === "upsert") {
        const sub = asRecord(payload.subagent);
        const parentAgentId = typeof sub.parentAgentId === "string" ? sub.parentAgentId.trim() : "";
        const subId = typeof sub.id === "string" ? sub.id.trim() : "";
        if (!parentAgentId || !subId) return;
        const rec = this.ensureRecord(parentAgentId);
        const hadRunning = this.hasRunningSubtasks(parentAgentId, rec);
        const prevAncestors = this.collectAncestorRunningSnapshot(rec.lastMetaParentAgentId);
        const prev = rec.liveProviderSubagents.get(subId);
        const statusRaw = typeof sub.status === "string" ? sub.status : "running";
        const status: ProviderSubagentItem["status"] =
          statusRaw === "completed" || statusRaw === "failed" || statusRaw === "canceled"
            ? statusRaw
            : "running";
        const titleRaw =
          (typeof sub.title === "string" && sub.title.trim()) ||
          (typeof sub.subtitle === "string" && sub.subtitle.trim()) ||
          (typeof sub.description === "string" && sub.description.trim()) ||
          prev?.title ||
          "子智能体";
        const toolCallId =
          typeof sub.toolCallId === "string" && sub.toolCallId.trim()
            ? sub.toolCallId.trim()
            : (prev?.toolCallId ?? null);
        // Clear any prior tombstone if daemon re-upserts this subagent id
        rec.removedSubagentIds.delete(subId);
        if (toolCallId) rec.removedSubagentToolCallIds.delete(toolCallId);

        const item: ProviderSubagentItem = {
          id: subId,
          parentSubagentId:
            typeof sub.parentSubagentId === "string" && sub.parentSubagentId.trim()
              ? sub.parentSubagentId.trim()
              : null,
          provider: typeof sub.provider === "string" ? sub.provider : prev?.provider,
          title: truncateChars(titleRaw, 80),
          description:
            typeof sub.description === "string" && sub.description.trim()
              ? truncateChars(sub.description, 160)
              : (prev?.description ?? null),
          subtitle:
            typeof sub.subtitle === "string" && sub.subtitle.trim()
              ? truncateChars(sub.subtitle, 80)
              : (prev?.subtitle ?? null),
          status,
          toolCallId,
          updatedAt:
            typeof sub.updatedAt === "string" && sub.updatedAt.trim()
              ? sub.updatedAt.trim()
              : this.nowIso(),
          lastAction: prev?.lastAction ?? null,
          archived: typeof sub.archivedAt === "string" && sub.archivedAt.trim().length > 0,
        };
        // Compute effective merged state BEFORE and AFTER upsert so duplicate live completed events
        // or stale timeline running records NEVER double-advance unreadVersion (R2-P1-1)!
        const prevMerged = this.getMergedProviderSubagents(rec);
        rec.liveProviderSubagents.set(subId, item);
        rec.liveSubagentsReconcilePending.delete(subId);
        rec.subagentLiveSeq += 1;
        const nextMerged = this.getMergedProviderSubagents(rec);
        const nowIso = this.nowIso();
        if (status === "running" && !item.archived && rec.activeTurn) {
          rec.activeTurn.lastProgressAt = nowIso;
        }
        // When an async running provider subagent finishes while parent turn is already idle,
        // mark a new unseen completion so the conversation enters `review` (待审阅) instead of dropping straight to `idle`!
        let asyncSubagentFinishedUnread = false;
        if (
          rec.activeTurn === null &&
          this.hasEffectiveRunningToTerminalTransition(prevMerged, nextMerged)
        ) {
          asyncSubagentFinishedUnread = this.markAsyncSubagentCompletionUnread(rec);
        }
        // Reset silence baseline when the LAST running subagent finishes/cancels/archives (P1-5)!
        this.resetSilenceIfSubtasksCleared(parentAgentId, rec, hadRunning);
        this.resetAncestorsAfterTransition(prevAncestors);
        rec.updatedAt = nowIso;
        if (asyncSubagentFinishedUnread && this.paseo && rec.latestTurnId) {
          void this.extractAndStoreDeterministicSummary(
            parentAgentId,
            rec.latestTurnId,
            status === "failed" ? "failed" : "completed",
          );
        }
        this.emitWatch();
      } else if (kind === "timeline") {
        const parentAgentId =
          typeof payload.parentAgentId === "string" ? payload.parentAgentId.trim() : "";
        const subId = typeof payload.subagentId === "string" ? payload.subagentId.trim() : "";
        if (!parentAgentId || !subId) return;
        const rec = this.agents.get(parentAgentId);
        if (!rec) return;
        const now = this.nowIso();
        if (rec.activeTurn) {
          rec.activeTurn.lastProgressAt = now;
        }
        const existing = rec.liveProviderSubagents.get(subId);
        if (!existing) return;
        const tlItem = asRecord(payload.item);
        if (tlItem.type === "tool_call") {
          const toolName = typeof tlItem.name === "string" && tlItem.name.trim() ? tlItem.name.trim() : "tool";
          const detail = asRecord(tlItem.detail);
          const rawSummary =
            (typeof detail.command === "string" && detail.command) ||
            (typeof detail.filePath === "string" && detail.filePath) ||
            (typeof detail.query === "string" && detail.query) ||
            "";
          const nextAction = rawSummary ? `${toolName}: ${truncateChars(rawSummary, 60)}` : toolName;
          if (existing.lastAction !== nextAction) {
            rec.liveProviderSubagents.set(subId, {
              ...existing,
              lastAction: nextAction,
              updatedAt: now,
            });
            rec.subagentLiveSeq += 1;
            this.emitWatch();
          }
        }
      } else if (kind === "remove") {
        const parentAgentId =
          typeof payload.parentAgentId === "string" ? payload.parentAgentId.trim() : "";
        const subId = typeof payload.subagentId === "string" ? payload.subagentId.trim() : "";
        if (!parentAgentId || !subId) return;
        const rec = this.agents.get(parentAgentId);
        if (!rec) return;
        const hadRunning = this.hasRunningSubtasks(parentAgentId, rec);
        const prevAncestors = this.collectAncestorRunningSnapshot(rec.lastMetaParentAgentId);
        const liveMatch = rec.liveProviderSubagents.get(subId);
        const tlMatch = rec.timelineProviderSubagents.find((s) => s.id === subId);
        const linkedToolCallId = liveMatch?.toolCallId ?? tlMatch?.toolCallId ?? null;

        rec.removedSubagentIds.add(subId);
        if (linkedToolCallId) rec.removedSubagentToolCallIds.add(linkedToolCallId);

        const removedLive = rec.liveProviderSubagents.delete(subId);
        rec.liveSubagentsReconcilePending.delete(subId);
        const prevTlLen = rec.timelineProviderSubagents.length;
        rec.timelineProviderSubagents = rec.timelineProviderSubagents.filter(
          (s) => s.id !== subId && (!linkedToolCallId || s.toolCallId !== linkedToolCallId),
        );
        const removedTimeline = rec.timelineProviderSubagents.length !== prevTlLen;

        if (removedLive || removedTimeline) {
          rec.subagentLiveSeq += 1;
          this.resetSilenceIfSubtasksCleared(parentAgentId, rec, hadRunning);
          this.resetAncestorsAfterTransition(prevAncestors);
          rec.updatedAt = this.nowIso();
          this.emitWatch();
        }
      }
    } else if (type === "agent.background_work.update") {
      const agentId = typeof payload.agentId === "string" ? payload.agentId.trim() : "";
      if (!agentId) return;
      const items = Array.isArray(payload.items) ? payload.items : [];
      const activeCount = items.filter((item) => asRecord(item).kind !== "heartbeat").length;
      const rec = this.ensureRecord(agentId);
      rec.daemonBgSeq += 1;
      if (this.setAuthoritativeWaitingOn(rec, activeCount)) {
        rec.updatedAt = this.nowIso();
        this.emitWatch();
      }
    }
  }

  private async compensateColdStart(
    paseo: PaseoApi,
    gen: number,
    tried: Set<PaseoApi>,
  ): Promise<void> {
    const isStillCurrent = () =>
      !this.disposed && this.coldStartGen === gen && this.isPersistentPaseoAlive(paseo);
    const retryFallbackIfAvailable = () => {
      this.coldStartOwnerPaseo = null;
      this.coldStartState = "idle";
      if (this.disposed) return;
      const alt = this.persistentPaseoEntries.find(
        (entry) => !entry.signal.aborted && !tried.has(entry.paseo),
      )?.paseo;
      if (alt) {
        this.startColdStartCompensation(alt, tried);
      }
    };
    try {
      // Wait for state.json hydration BEFORE calling ensureRecord() so persisted receipts are NEVER overwritten (P0-2)!
      await this.ensureReady();
      if (!isStillCurrent()) return;
      const bgGlobalSeqBeforeList = this.daemonBgGlobalSeq;
      const listed = await paseo.agents.list({ scope: "active" }).catch(() => null);
      if (!isStillCurrent()) return;
      if (!listed?.entries) {
        retryFallbackIfAvailable();
        return;
      }
      const toRefresh: string[] = [];
      let waitingChanged = false;
      for (const entry of listed.entries) {
        const snap = (entry as { agent?: Record<string, unknown> }).agent;
        if (!snap || typeof snap.id !== "string") continue;
        if (snap.background === true) continue;
        const waitingOn = this.extractWaitingOnFromAgentSnap(snap);
        const parentId = this.extractParentAgentIdFromSnap(snap);
        const status = snap.status;
        const isLive = status === "running" || status === "initializing";
        if (parentId || isLive || (waitingOn !== null && waitingOn > 0)) {
          const rec = this.ensureRecord(snap.id);
          if (parentId !== undefined) {
            this.updateParentLink(rec, parentId);
          }
          // Guard cold-start waitingOn against ANY newer authoritative waitingOn write (live event, brief, refresh, close, R3-P1-3)!
          if (waitingOn !== null && rec.lastBgEventGlobalSeq <= bgGlobalSeqBeforeList) {
            if (this.setAuthoritativeWaitingOn(rec, waitingOn, { bumpGlobalSeq: false })) {
              waitingChanged = true;
            }
          }
        } else if (waitingOn !== null) {
          const existing = this.agents.get(snap.id);
          if (existing && existing.lastBgEventGlobalSeq <= bgGlobalSeqBeforeList) {
            if (this.setAuthoritativeWaitingOn(existing, waitingOn, { bumpGlobalSeq: false })) {
              waitingChanged = true;
            }
          }
        }
        const needsRefresh =
          isLive ||
          (waitingOn !== null && waitingOn > 0) ||
          snap.requiresAttention === true ||
          snap.attentionReason === "permission" ||
          (Array.isArray(snap.pendingPermissions) && snap.pendingPermissions.length > 0);
        if (needsRefresh) {
          toRefresh.push(snap.id);
        }
      }
      if (waitingChanged && toRefresh.length === 0 && isStillCurrent()) {
        this.emitWatch();
      }
      if (toRefresh.length > 0) {
        await this.enrichAgents(toRefresh.slice(0, 30), paseo, {
          shouldContinue: isStillCurrent,
        });
      }
      if (isStillCurrent()) {
        this.coldStartOwnerPaseo = null;
        this.coldStartState = "done";
      }
    } catch {
      if (isStillCurrent()) {
        retryFallbackIfAvailable();
      }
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
      let clearedError = false;
      for (const rec of this.agents.values()) {
        if (rec.aiSummaryError !== null) {
          rec.aiSummaryError = null;
          clearedError = true;
        }
      }
      if (clearedError) {
        this.emitWatch();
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

  async getSnapshotReady(paseoOverride?: PaseoApi): Promise<CockpitWatchEvent> {
    this.discoverHostId(paseoOverride);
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

        if (eventObj.type === "subscription_restored" || eventObj.type === "replacement" || eventObj.type === "rewind") {
          if (eventObj.type === "replacement" || eventObj.type === "rewind") {
            const hadRunning = this.hasRunningSubtasks(agentId, rec);
            const prevAncestors = this.collectAncestorRunningSnapshot(rec.lastMetaParentAgentId);
            rec.timelineProviderSubagents = [];
            rec.timelineProbedPages = 0;
            rec.subagentLiveSeq += 1;
            this.resetSilenceIfSubtasksCleared(agentId, rec, hadRunning);
            this.resetAncestorsAfterTransition(prevAncestors);
          }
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
            if (item.detail?.type === "sub_agent") {
              rec.subagentLiveSeq += 1;
              const subChanged = this.mergeTimelineSubagentsIntoRecord(
                agentId,
                rec,
                [
                  {
                    turnId: typeof eventObj.turnId === "string" ? eventObj.turnId : rec.activeTurn.turnId,
                    timestamp: rec.activeTurn.lastProgressAt,
                    item,
                  },
                ],
                "incremental",
              );
              if (subChanged) {
                this.emitWatch();
              }
            }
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
    const subagentSeqBefore = rec.subagentLiveSeq;
    const prevSignature = `${rec.deterministicSummary?.toolStats.total ?? 0}:${rec.deterministicSummary?.latestReplyExcerpt ?? ""}:${rec.deterministicSummary?.lastToolSummary ?? ""}`;
    try {
      const tl = await this.paseo.agents
        .ref(agentId)
        .timeline.refetch({ direction: "tail", limit: 100, wholeTurns: true });
      if (this.disposed) return;
      const current = this.agents.get(agentId);
      // Do NOT overwrite newer live timeline events that arrived while recovery refetch was in flight (R2-P1-6 & P1-2)!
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
      const tlPage = tl as { entries?: TimelineEntryLike[]; hasOlder?: boolean };
      const entries = tlPage?.entries ?? [];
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
      let subChanged = false;
      if (current.subagentLiveSeq === subagentSeqBefore) {
        const isComplete = !tlPage?.hasOlder;
        current.timelineProbedPages = isComplete
          ? Number.POSITIVE_INFINITY
          : Math.max(current.timelineProbedPages, 1);
        subChanged = this.mergeTimelineSubagentsIntoRecord(
          agentId,
          current,
          entries,
          "authoritative",
          isComplete,
        );
      }
      const summaryChanged =
        extracted !== null && !isDeterministicSummaryContentEqual(current.deterministicSummary, extracted);
      if (summaryChanged || subChanged) {
        if (extracted && summaryChanged) {
          const nextSignature = `${extracted.toolStats.total}:${extracted.latestReplyExcerpt}:${extracted.lastToolSummary ?? ""}`;
          if (nextSignature !== prevSignature) {
            current.activeTurn.lastProgressAt = this.nowIso();
          }
          current.activeTurn.consecutiveErrorTool = extracted.toolStats.consecutiveErrorTool;
          current.activeTurn.consecutiveErrorCount = extracted.toolStats.consecutiveErrorCount;
          current.deterministicSummary = extracted;
        }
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
    // Pause silent-timeout stuck alert while any provider subagent OR Paseo child branch is running (P1-5)!
    const isSilentStuck =
      !this.hasRunningSubtasks(agentId, rec) &&
      lastProgressMs > 0 &&
      now - lastProgressMs >= thresholdMs;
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

  scanExpiredSnoozes(): void {
    if (this.disposed) return;
    const nowMs = this.nowFn();
    let changed = false;
    let lastSoundCue: SoundCueEvent | null = null;

    for (const [agentId, rec] of this.agents.entries()) {
      if (rec.lastMetaBackground) continue;
      const snoozedUntil = rec.receipt.snoozedUntil;
      if (!snoozedUntil) continue;
      const untilMs = Date.parse(snoozedUntil);
      if (!Number.isFinite(untilMs) || untilMs > nowMs) continue;
      if (rec.notifiedSnoozeUntil === snoozedUntil) continue;

      rec.notifiedSnoozeUntil = snoozedUntil;
      rec.receipt.unreadVersion += 1;
      rec.updatedAt = this.nowIso();
      changed = true;

      const title = rec.lastMetaTitle || agentId;
      const cue = this.nextSoundCue("finished", agentId);
      if (cue) lastSoundCue = cue;
      void this.sendNotification({
        kind: "snooze",
        agentId,
        title: `驾驶舱 · 稍后提醒到期：${title}`,
        body: "已到达设定的稍后提醒时间，请审阅处理",
        key: `cockpit:snooze:${agentId}:${snoozedUntil}`,
      });
    }

    if (changed) {
      this.schedulePersist();
      this.emitWatch(lastSoundCue);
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
    rec.lastMetaBackground = agent.background;
    this.updateParentLink(rec, agent.parentAgentId);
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

  async handleTurnBefore(
    payload: { agent: PluginHookAgent; turnId: string | null },
    paseoOverride?: PaseoApi,
  ): Promise<void> {
    this.discoverHostId(paseoOverride);
    if (this.disposed || payload.agent.background) return;
    await this.ensureReady();
    if (this.disposed) return;
    const agentId = payload.agent.id;
    const rec = this.ensureRecord(agentId);
    this.updateAgentMeta(rec, payload.agent);
    // Cancel any scheduled/in-flight AI summary and clear previous turn's stale summaries (P0-3)!
    this.cancelAgentAiTask(agentId);

    const now = this.nowIso();
    const hadErrorDismissal =
      rec.receipt.errorDismissedAt !== null || rec.receipt.errorDismissedTurnId !== null;
    rec.snapshotVersion += 1;
    rec.liveProgressSeq += 1;
    rec.runtimeTurnConfirmed = true;
    rec.timelineDegradedTurnId = null;
    rec.deterministicSummary = null;
    rec.aiSummary = null;
    rec.aiSummaryError = null;
    rec.receipt.errorDismissedAt = null;
    rec.receipt.errorDismissedTurnId = null;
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
    this.touchAncestorsProgress(rec.lastMetaParentAgentId, now);

    this.ensureActiveTimelineWatch(agentId);
    if (hadErrorDismissal) {
      this.schedulePersist();
    }
    this.emitWatch();
  }

  async handleTurnAfter(
    payload: {
      agent: PluginHookAgent;
      turnId: string | null;
      outcome: PluginTurnOutcome;
    },
    paseoOverride?: PaseoApi,
  ): Promise<void> {
    this.discoverHostId(paseoOverride);
    if (this.disposed || payload.agent.background) return;
    await this.ensureReady();
    if (this.disposed) return;
    const agentId = payload.agent.id;
    const rec = this.ensureRecord(agentId);
    const prevAncestorsBeforeMeta = this.collectAncestorRunningSnapshot(rec.lastMetaParentAgentId);
    this.updateAgentMeta(rec, payload.agent);
    const nextAncestors = this.collectAncestorRunningSnapshot(rec.lastMetaParentAgentId);
    const now = this.nowIso();
    rec.snapshotVersion += 1;
    rec.liveProgressSeq += 1;
    rec.runtimeTurnConfirmed = true;
    rec.timelineProbedPages = Math.min(rec.timelineProbedPages, 1);
    rec.timelineDegradedTurnId = null;
    rec.activeTurn = null;
    rec.seenToolTerminal.clear();
    rec.notifiedStuckKey = null;
    this.resetAncestorsAfterTransition(prevAncestorsBeforeMeta);
    this.resetAncestorsAfterTransition(nextAncestors);
    // Clear activeTurn BEFORE stopping timeline watch so backfillActiveTimelineWatch() never re-subscribes this finished turn!
    this.stopActiveTimelineWatch(agentId);
    // Guarantee latestTurnEndedAt > prior readAt on non-canceled turn ends (handles same-turnId async subagent follow-ups & same-ms clocks)!
    const prevReadMs = Date.parse(rec.receipt.readAt ?? "") || 0;
    const endedIso =
      payload.outcome.kind !== "canceled" && prevReadMs > 0
        ? new Date(Math.max(this.nowFn(), prevReadMs + 1)).toISOString()
        : now;
    rec.latestTurnEndedAt = endedIso;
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
    rec.aiSummaryError = null;

    // Increment unreadVersion so stale auto-read timers from older turns cannot clear this turn!
    rec.receipt.unreadVersion += 1;
    if (payload.outcome.kind === "failed") {
      rec.lastError = truncateChars(payload.outcome.error.message || "执行失败", 220);
      rec.receipt.errorDismissedAt = null;
      rec.receipt.errorDismissedTurnId = null;
    } else if (payload.outcome.kind === "completed") {
      rec.lastError = null;
    }

    // Mark turn completion state dirty BEFORE awaiting bounded summary extraction so
    // dispose() or handleAgentClosed() mid-wait NEVER loses the persisted turn end/unreadVersion/lastError!
    this.schedulePersist();

    // Extract deterministic turn summary using the live hook connection (bounded wait so we
    // finish BEFORE the ephemeral hook PaseoApi scope closes, without blocking indefinitely!).
    const versionAtTurnAfter = rec.snapshotVersion;
    const aiVersionAtTurnAfter = rec.aiTaskVersion;
    const summaryApi = paseoOverride ?? this.paseo;
    if (summaryApi && payload.turnId !== null) {
      let extractTimedOut = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const extractPromise = this.extractAndStoreDeterministicSummary(
        agentId,
        payload.turnId,
        payload.outcome.kind,
        summaryApi,
        { shouldEmit: () => extractTimedOut },
      );
      const timeoutPromise = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          extractTimedOut = true;
          resolve(null);
        }, 1_500);
        timer.unref?.();
      });
      try {
        await Promise.race([extractPromise, timeoutPromise]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      // Re-verify record identity & snapshotVersion after await so a superseded turn or archive
      // NEVER gets clobbered, resurrected, or has its newer AI summary canceled!
      if (
        this.disposed ||
        this.agents.get(agentId) !== rec ||
        rec.snapshotVersion !== versionAtTurnAfter
      ) {
        return;
      }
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

    // Optional delayed AI summary (top-level non-background agent, non-canceled, non-null turnId);
    // verify aiTaskVersion was not invalidated (e.g. clearAllAiSummaries / newer task) while awaiting!
    const prefs = this.getPreferences();
    if (
      prefs.aiSummaryEnabled &&
      !payload.agent.background &&
      !payload.agent.parentAgentId &&
      payload.outcome.kind !== "canceled" &&
      payload.turnId !== null &&
      this.agents.get(agentId) === rec &&
      rec.snapshotVersion === versionAtTurnAfter &&
      rec.aiTaskVersion === aiVersionAtTurnAfter &&
      rec.activeTurn === null &&
      rec.latestTurnId === payload.turnId
    ) {
      this.scheduleDelayedAiSummary(agentId, payload.turnId, payload.outcome.kind);
    }
  }

  private async extractAndStoreDeterministicSummary(
    agentId: string,
    turnId: string,
    outcome: PluginTurnOutcome["kind"],
    paseoOverride?: PaseoApi,
    options?: { shouldEmit?: () => boolean },
  ): Promise<DeterministicTurnSummary | null> {
    const api = paseoOverride ?? this.paseo;
    if (this.disposed || !api) return null;
    const recBefore = this.agents.get(agentId);
    if (!recBefore) return null;
    const versionBefore = recBefore.snapshotVersion;
    const subagentSeqBefore = recBefore.subagentLiveSeq;
    const shouldEmit = () => (options?.shouldEmit ? options.shouldEmit() : true);
    try {
      const tl = await api.agents
        .ref(agentId)
        .timeline.refetch({ direction: "tail", limit: 100, wholeTurns: true });
      if (this.disposed) return null;
      const rec = this.agents.get(agentId);
      // Guard against close/archive/newer turn while turn-after refetch was in flight (R2-P1-2)!
      if (
        !rec ||
        rec !== recBefore ||
        rec.snapshotVersion !== versionBefore ||
        rec.latestTurnId !== turnId
      ) {
        return null;
      }
      const tlPage = tl as { entries?: TimelineEntryLike[]; hasOlder?: boolean };
      const entries = tlPage?.entries ?? [];
      let subChanged = false;
      if (rec.subagentLiveSeq === subagentSeqBefore) {
        const isComplete = !tlPage?.hasOlder;
        // Single-page tail refresh only marks complete when !hasOlder; partial tail preserves deep probe eligibility (P1-3)!
        rec.timelineProbedPages = isComplete
          ? Number.POSITIVE_INFINITY
          : Math.max(rec.timelineProbedPages, 1);
        subChanged = this.mergeTimelineSubagentsIntoRecord(
          agentId,
          rec,
          entries,
          "authoritative",
          isComplete,
        );
      }
      const extracted = extractDeterministicTurnSummary(entries, turnId, { outcome });
      if (!extracted) {
        if (subChanged && shouldEmit()) {
          this.emitWatch();
        }
        return null;
      }
      const summaryChanged = !isDeterministicSummaryContentEqual(rec.deterministicSummary, extracted);
      rec.deterministicSummary = extracted;
      if (summaryChanged || subChanged) {
        rec.updatedAt = this.nowIso();
        if (summaryChanged) this.schedulePersist();
        if (shouldEmit()) {
          this.emitWatch();
        }
      }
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
    if (this.disposed) return;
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
      const existingSameTurnSummary =
        rec.deterministicSummary && rec.deterministicSummary.turnId === turnId
          ? rec.deterministicSummary
          : null;

      let extracted: DeterministicTurnSummary | null = null;
      if (prefs.aiSummaryEngine === "http" && existingSameTurnSummary) {
        // HTTP engine already has the exact turn-bound deterministic summary extracted in handleTurnAfter!
        extracted = existingSameTurnSummary;
      } else if (this.paseo) {
        // Fetch & strictly filter timeline by target turnId using limit 100 (survives trailing turnId:null items!)
        const tl = await this.paseo.agents
          .ref(agentId)
          .timeline.refetch({ direction: "tail", limit: 100, wholeTurns: true });
        if (this.disposed || ctrl.signal.aborted) return;
        const current = this.agents.get(agentId);
        if (
          !current ||
          current.aiTaskVersion !== expectedTaskVersion ||
          current.activeTurn !== null ||
          current.latestTurnId !== turnId
        ) {
          return;
        }
        const entries = ((tl as { entries?: TimelineEntryLike[] })?.entries ?? []);
        extracted =
          extractDeterministicTurnSummary(entries, turnId, { outcome }) ??
          existingSameTurnSummary;
        if (!extracted) {
          // Turn was already superseded or genuinely empty — skip strictly!
          return;
        }
        current.deterministicSummary = extracted;
      } else {
        throw new Error(
          prefs.aiSummaryEngine === "paseo"
            ? "当前宿主连接不可用，无法使用 Paseo 模型自动复盘，请点击重试。"
            : "未能读取本轮对话摘录，请点击重试。",
        );
      }

      const current = this.agents.get(agentId);
      if (
        !current ||
        current.aiTaskVersion !== expectedTaskVersion ||
        current.activeTurn !== null ||
        current.latestTurnId !== turnId
      ) {
        return;
      }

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
      if (
        !after ||
        after.aiTaskVersion !== expectedTaskVersion ||
        after.latestTurnId !== turnId ||
        !this.getPreferences().aiSummaryEnabled
      ) {
        return;
      }
      after.aiSummary = aiSummary;
      after.aiSummaryError = null;
      after.updatedAt = this.nowIso();
      this.schedulePersist();
      this.emitWatch();
    } catch (error) {
      // Surface automatic AI summary failures as turn-bound runtime hint instead of swallowing silently!
      if (!this.disposed && !ctrl.signal.aborted) {
        const target = this.agents.get(agentId);
        if (
          target &&
          target.aiTaskVersion === expectedTaskVersion &&
          target.activeTurn === null &&
          target.latestTurnId === turnId &&
          this.getPreferences().aiSummaryEnabled
        ) {
          const msg = error instanceof Error ? error.message : String(error);
          target.aiSummaryError = {
            turnId,
            message: truncateChars(msg || "自动复盘失败，请点击重试", 200),
            at: this.nowIso(),
          };
          this.emitWatch();
        }
      }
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
    if (
      payload.request.input &&
      typeof payload.request.input === "object" &&
      !Array.isArray(payload.request.input)
    ) {
      rec.rawPermissionInputs.set(mapped.id, { ...payload.request.input });
    }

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
    rec.rawPermissionInputs.delete(payload.requestId);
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
    const now = this.nowIso();
    const prevAncestors = this.collectAncestorRunningSnapshot(
      rec?.lastMetaParentAgentId ?? payload.agent.parentAgentId,
    );
    if (rec) {
      // Bump all writeback generations so in-flight refresh/refetch started before close cannot resurrect state (R2-P1-2)!
      rec.snapshotVersion += 1;
      rec.liveProgressSeq += 1;
      rec.daemonBgSeq += 1;
      rec.subagentLiveSeq += 1;
      rec.activeTurn = null;
      this.setAuthoritativeWaitingOn(rec, 0);
      rec.liveSubagentsReconcilePending.clear();
      for (const [subId, sub] of rec.liveProviderSubagents.entries()) {
        if (sub.status === "running") {
          rec.liveProviderSubagents.set(subId, { ...sub, status: "canceled", updatedAt: now });
        }
      }
      rec.timelineProviderSubagents = rec.timelineProviderSubagents.map((sub) =>
        sub.status === "running" ? { ...sub, status: "canceled", updatedAt: now } : sub,
      );
      rec.updatedAt = now;
    }
    this.resetAncestorsAfterTransition(prevAncestors);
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
    const rec = this.agents.get(agentId);
    const prevAncestors = this.collectAncestorRunningSnapshot(
      rec?.lastMetaParentAgentId ?? payload.agent.parentAgentId,
    );
    const deleted = this.agents.delete(agentId);
    this.resetAncestorsAfterTransition(prevAncestors);
    this.stopActiveTimelineWatch(agentId);
    this.cancelAgentAiTask(agentId);
    if (deleted) {
      this.schedulePersist();
      this.emitWatch();
    }
  }

  // === Business RPC Implementations ===

  private beginAuthorityRead(rec: RuntimeAgentRecord): {
    readSeq: number;
    hookVersion: number;
    errorDismissSeq: number;
    liveProgressSeq: number;
    daemonBgSeq: number;
    subagentLiveSeq: number;
  } {
    rec.authorityRefreshSeq += 1;
    return {
      readSeq: rec.authorityRefreshSeq,
      hookVersion: rec.snapshotVersion,
      errorDismissSeq: rec.errorDismissSeq,
      liveProgressSeq: rec.liveProgressSeq,
      daemonBgSeq: rec.daemonBgSeq,
      subagentLiveSeq: rec.subagentLiveSeq,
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
    // correct a stale persisted latestTurnId from turns completed while disabled (R2-P0 & P1-1)!
    const prevTurnId = rec.latestTurnId;
    const hadPriorState =
      prevTurnId !== null || rec.latestTurnEndedAt !== null || rec.receipt.readAt !== null;
    const strictTarget =
      rec.runtimeTurnConfirmed && rec.activeTurn !== null
        ? rec.activeTurn.turnId
        : rec.runtimeTurnConfirmed
          ? rec.latestTurnId
          : null;
    const extracted = extractDeterministicTurnSummary(entries, strictTarget);
    if (!extracted) return false;
    const turnChanged = extracted.turnId !== null && extracted.turnId !== rec.latestTurnId;
    const contentChanged =
      turnChanged || !isDeterministicSummaryContentEqual(rec.deterministicSummary, extracted);
    rec.runtimeTurnConfirmed = true;
    if (!contentChanged) {
      if (!rec.latestTurnId && extracted.turnId) {
        rec.latestTurnId = extracted.turnId;
        return true;
      }
      return false;
    }
    rec.deterministicSummary = extracted;
    if (turnChanged) {
      rec.latestTurnId = extracted.turnId;
      if (rec.aiSummary && rec.aiSummary.turnId !== extracted.turnId) {
        rec.aiSummary = null;
      }
      // If a brand-new turn completed while the plugin was disabled/stopped on a previously tracked agent,
      // advance latestTurnEndedAt & unreadVersion so real unread turns are NEVER swallowed (P1-1)!
      if (hadPriorState && rec.activeTurn === null && extracted.outcome !== "running") {
        let latestEntryMs = 0;
        for (const entry of entries) {
          if (entry.turnId !== extracted.turnId) continue;
          const tsMs = entry.timestamp ? Date.parse(entry.timestamp) : 0;
          if (Number.isFinite(tsMs) && tsMs > latestEntryMs) {
            latestEntryMs = tsMs;
          }
        }
        const prevReadMs = Date.parse(rec.receipt.readAt ?? "") || 0;
        const prevEndMs = Date.parse(rec.latestTurnEndedAt ?? "") || 0;
        const nextEndMs =
          latestEntryMs > 0
            ? Math.max(latestEntryMs, prevEndMs)
            : Math.max(this.nowFn(), prevReadMs + 1);
        if (nextEndMs > prevEndMs) {
          rec.latestTurnEndedAt = new Date(nextEndMs).toISOString();
        }
        if (rec.receipt.readTurnId !== extracted.turnId) {
          rec.receipt.unreadVersion += 1;
        }
      }
    } else if (!rec.latestTurnId && extracted.turnId) {
      rec.latestTurnId = extracted.turnId;
    }
    return true;
  }

  async enrichAgents(
    agentIds: readonly string[],
    paseoOverride?: PaseoApi,
    options?: { shouldContinue?: () => boolean },
  ): Promise<{ enriched: number; revision: number }> {
    await this.ensureReady();
    const api = paseoOverride ?? this.paseo;
    const canContinue = () => !this.disposed && (options?.shouldContinue ? options.shouldContinue() : true);
    if (!canContinue() || !api) {
      return { enriched: 0, revision: this.revision };
    }
    const unique = Array.from(new Set(agentIds)).slice(0, 60);
    let enriched = 0;

    // Bounded concurrency of 4
    let cursor = 0;
    const worker = async () => {
      while (canContinue() && cursor < unique.length) {
        const idx = cursor;
        cursor += 1;
        const agentId = unique[idx]!;
        const rec = this.ensureRecord(agentId);
        const token = this.beginAuthorityRead(rec);
        try {
          const refreshed = await api.agents.ref(agentId).refresh();
          if (!canContinue() || !refreshed?.agent) continue;
          const snap = refreshed.agent;
          // Unified hook + authority refresh generation barrier (R2-P1-4)!
          if (!this.canCommitAuthorityRead(agentId, rec, token)) continue;

          rec.lastMetaTitle = snap.title ?? rec.lastMetaTitle;
          rec.lastMetaProvider = snap.provider ?? rec.lastMetaProvider;
          rec.lastMetaModel = snap.runtimeInfo?.model ?? rec.lastMetaModel;
          rec.lastMetaCwd = snap.cwd ?? rec.lastMetaCwd;
          rec.lastMetaBackground = Boolean(snap.background);
          const snapParentId = this.extractParentAgentIdFromSnap(snap);
          if (snapParentId !== undefined) {
            this.updateParentLink(rec, snapParentId);
          }
          const nextWaitingOn = this.extractWaitingOnFromAgentSnap(snap);
          if (nextWaitingOn !== null && rec.daemonBgSeq === token.daemonBgSeq) {
            this.setAuthoritativeWaitingOn(rec, nextWaitingOn);
          }

          this.syncPendingPermissions(rec, snap.pendingPermissions ?? []);

          if (
            snap.lastError &&
            rec.errorDismissSeq === token.errorDismissSeq &&
            this.shouldApplyRefreshedLastError(rec, asRecord(snap))
          ) {
            rec.lastError = truncateChars(snap.lastError, 220);
          }

          const prevAncestorsForTurn = this.collectAncestorRunningSnapshot(rec.lastMetaParentAgentId);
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
            this.resetAncestorsAfterTransition(prevAncestorsForTurn);
          }

          this.commitAuthorityRead(rec, token);

          // Also refresh tail timeline on cold-loaded/running/waiting records so stale persisted turn A is corrected
          // AND active/recent provider subagents (`detail.type === "sub_agent"`) are discovered immediately!
          const shouldFetchTimeline =
            !rec.deterministicSummary ||
            !rec.runtimeTurnConfirmed ||
            rec.timelineProbedPages < 4 ||
            snap.status === "running" ||
            (rec.authoritativeWaitingOn ?? 0) > 0;
          if (shouldFetchTimeline && snap.status !== "initializing" && canContinue()) {
            const tlResult = await this.fetchBoundedTimeline(api.agents.ref(agentId), {
              maxPages: 4,
              pageLimit: 100,
            });
            if (
              canContinue() &&
              tlResult &&
              this.agents.get(agentId) === rec &&
              rec.snapshotVersion === token.hookVersion &&
              rec.liveProgressSeq === token.liveProgressSeq &&
              token.readSeq >= rec.lastCommittedAuthoritySeq
            ) {
              this.applyTailTimelineSummary(rec, tlResult.entries);
              if (rec.subagentLiveSeq === token.subagentLiveSeq) {
                // Only advance probed page coverage when pagination did not abort on network/protocol error (R2-P1-2)!
                if (!tlResult.protocolIncomplete) {
                  rec.timelineProbedPages = tlResult.isComplete
                    ? Number.POSITIVE_INFINITY
                    : Math.max(rec.timelineProbedPages, tlResult.pagesFetched);
                }
                this.mergeTimelineSubagentsIntoRecord(
                  agentId,
                  rec,
                  tlResult.entries,
                  "authoritative",
                  tlResult.isComplete,
                );
              }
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

  private shouldApplyRefreshedLastError(
    rec: RuntimeAgentRecord,
    snap: Record<string, unknown>,
  ): boolean {
    if (rec.activeTurn !== null) return false;
    const errorDismissedMs = Date.parse(rec.receipt.errorDismissedAt ?? "") || 0;
    if (errorDismissedMs <= 0) return true;

    // Only compare actual activity / turn-end timestamps — NEVER generic `snap.updatedAt`,
    // which advances on metadata-only renames (e.g. tab-auto-naming) without any new error!
    const snapLastActivityMs =
      typeof snap.lastActivityAt === "string" ? Date.parse(snap.lastActivityAt) || 0 : 0;
    const latestEndedMs = Date.parse(rec.latestTurnEndedAt ?? "") || 0;
    const evidenceMs = Math.max(snapLastActivityMs, latestEndedMs);
    if (evidenceMs > errorDismissedMs) return true;

    const snapTurnObj = asRecord(snap.activeTurn);
    const snapTurnId =
      typeof snapTurnObj.turnId === "string" && snapTurnObj.turnId
        ? snapTurnObj.turnId
        : rec.latestTurnId;
    if (
      snapTurnId !== null &&
      rec.receipt.errorDismissedTurnId !== null &&
      snapTurnId !== rec.receipt.errorDismissedTurnId &&
      evidenceMs >= errorDismissedMs
    ) {
      return true;
    }
    return false;
  }

  async updateReceipt(input: {
    agentId: string;
    markRead?: boolean;
    keepUnread?: boolean;
    snoozedUntil?: string | null;
    pinned?: boolean;
    flowTag?: FlowTag;
    dismissStuckTurnId?: string | null;
    dismissError?: boolean;
    dismissErrorAt?: string;
    expectedUnreadVersion?: number;
    expectedTurnId?: string | null;
  }): Promise<{ applied: boolean; receipt: CockpitReceipt }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const rec = this.ensureRecord(input.agentId);
    const now = this.nowIso();

    if (input.dismissError === true) {
      if (
        (input.expectedUnreadVersion !== undefined &&
          rec.receipt.unreadVersion !== input.expectedUnreadVersion) ||
        (input.expectedTurnId !== undefined && rec.latestTurnId !== input.expectedTurnId)
      ) {
        return { applied: false, receipt: { ...rec.receipt } };
      }
    }

    if (input.pinned !== undefined) rec.receipt.pinned = input.pinned;
    if (input.flowTag !== undefined) rec.receipt.flowTag = input.flowTag;
    if (input.snoozedUntil !== undefined) {
      if (input.snoozedUntil !== rec.notifiedSnoozeUntil) {
        rec.notifiedSnoozeUntil = null;
      }
      rec.receipt.snoozedUntil = input.snoozedUntil;
    }
    if (input.dismissStuckTurnId !== undefined) {
      rec.receipt.stuckDismissedTurnId = input.dismissStuckTurnId;
    }
    if (input.dismissError === true) {
      const latestEndedMs = Date.parse(rec.latestTurnEndedAt ?? "") || 0;
      const clientDismissMs = Date.parse(input.dismissErrorAt ?? "") || 0;
      const dismissedMs = Math.max(this.nowFn(), latestEndedMs, clientDismissMs);
      const dismissedIso = new Date(dismissedMs).toISOString();
      // Bump dedicated errorDismissSeq (NOT snapshotVersion!) so in-flight refresh reads cannot
      // write back stale lastError while preserving in-flight same-turn AI summary generation!
      rec.errorDismissSeq += 1;
      rec.receipt.errorDismissedAt = dismissedIso;
      rec.receipt.errorDismissedTurnId = rec.latestTurnId;
      rec.lastError = null;
      if (rec.activeTurn === null) {
        rec.receipt.keepUnread = false;
        const prevReadMs = Date.parse(rec.receipt.readAt ?? "") || 0;
        rec.receipt.readAt = new Date(Math.max(dismissedMs, prevReadMs)).toISOString();
        rec.receipt.readTurnId = rec.latestTurnId;
        const snoozeMs = Date.parse(rec.receipt.snoozedUntil ?? "") || 0;
        if (snoozeMs > 0 && snoozeMs <= this.nowFn()) {
          rec.receipt.snoozedUntil = null;
          rec.notifiedSnoozeUntil = null;
        }
      }
    }
    if (input.keepUnread === true) {
      rec.receipt.keepUnread = true;
      rec.receipt.unreadVersion += 1;
    } else if (input.keepUnread === false) {
      rec.receipt.keepUnread = false;
    }
    if (input.markRead === true) {
      rec.receipt.keepUnread = false;
      const latestEndedMs = Date.parse(rec.latestTurnEndedAt ?? "") || 0;
      rec.receipt.readAt = new Date(Math.max(this.nowFn(), latestEndedMs)).toISOString();
      rec.receipt.readTurnId = rec.latestTurnId;
      rec.receipt.snoozedUntil = null;
      rec.notifiedSnoozeUntil = null;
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

    const snoozeMs = Date.parse(rec.receipt.snoozedUntil ?? "") || 0;
    const isSnoozeExpired = snoozeMs > 0 && snoozeMs <= this.nowFn();

    // Conditional update: refuse if manual keepUnread, expired snooze, turn running, waiting on running subtasks,
    // unreadVersion moved, or turnId changed (incl. null -> turnId!) (P1-3)
    if (
      rec.receipt.keepUnread ||
      isSnoozeExpired ||
      rec.activeTurn !== null ||
      this.hasRunningSubtasks(input.agentId, rec)
    ) {
      return { applied: false, receipt: { ...rec.receipt } };
    }
    if (rec.receipt.unreadVersion !== input.expectedUnreadVersion) {
      return { applied: false, receipt: { ...rec.receipt } };
    }
    if (input.expectedTurnId !== undefined && rec.latestTurnId !== input.expectedTurnId) {
      return { applied: false, receipt: { ...rec.receipt } };
    }

    const now = this.nowIso();
    const latestEndedMs = Date.parse(rec.latestTurnEndedAt ?? "") || 0;
    rec.receipt.readAt = new Date(Math.max(this.nowFn(), latestEndedMs)).toISOString();
    rec.receipt.readTurnId = rec.latestTurnId;
    rec.updatedAt = now;
    this.schedulePersist();
    this.emitWatch();
    return { applied: true, receipt: { ...rec.receipt } };
  }

  async markAllRead(agentIds: readonly string[]): Promise<{ updated: number }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const nowMs = this.nowFn();
    const now = new Date(nowMs).toISOString();
    let updated = 0;
    for (const agentId of new Set(agentIds)) {
      const rec = this.ensureRecord(agentId);
      rec.receipt.keepUnread = false;
      const latestEndedMs = Date.parse(rec.latestTurnEndedAt ?? "") || 0;
      rec.receipt.readAt = new Date(Math.max(nowMs, latestEndedMs)).toISOString();
      rec.receipt.readTurnId = rec.latestTurnId;
      // Clear expired snoozes while preserving future unexpired snoozes!
      const snoozeMs = Date.parse(rec.receipt.snoozedUntil ?? "") || 0;
      if (snoozeMs > 0 && snoozeMs <= nowMs) {
        rec.receipt.snoozedUntil = null;
        rec.notifiedSnoozeUntil = null;
      }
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
        forceRefresh ||
        !rec.deterministicSummary ||
        !rec.runtimeTurnConfirmed ||
        rec.timelineProbedPages < 8;
      const [refreshed, qList, bgList, tlResult] = await Promise.all([
        handle.refresh().catch(() => null),
        handle.queue.list().catch(() => null),
        handle.backgroundWork.list().catch(() => null),
        shouldFetchTimeline
          ? this.fetchBoundedTimeline(handle, { maxPages: 8, pageLimit: 100 })
          : Promise.resolve(null),
      ]);

      let authorityChanged = false;
      const canCommit = this.canCommitAuthorityRead(agentId, rec, token);
      let snapWaiting: number | null = null;
      if (canCommit && refreshed?.agent) {
        const snap = refreshed.agent;
        lastUsage = snap.lastUsage ?? null;
        rec.lastMetaTitle = snap.title ?? rec.lastMetaTitle;
        rec.lastMetaProvider = snap.provider ?? rec.lastMetaProvider;
        rec.lastMetaModel = snap.runtimeInfo?.model ?? rec.lastMetaModel;
        rec.lastMetaCwd = snap.cwd ?? rec.lastMetaCwd;
        const snapParentId = this.extractParentAgentIdFromSnap(snap);
        if (snapParentId !== undefined) {
          this.updateParentLink(rec, snapParentId);
        }
        snapWaiting = this.extractWaitingOnFromAgentSnap(snap);
        const prevPermIds = rec.pendingPermissions.map((p) => p.id).join(",");
        this.syncPendingPermissions(rec, snap.pendingPermissions ?? []);
        const nextPermIds = rec.pendingPermissions.map((p) => p.id).join(",");
        if (prevPermIds !== nextPermIds) {
          authorityChanged = true;
        }
        if (
          snap.lastError &&
          rec.errorDismissSeq === token.errorDismissSeq &&
          this.shouldApplyRefreshedLastError(rec, asRecord(snap))
        ) {
          rec.lastError = truncateChars(snap.lastError, 220);
        }
        this.commitAuthorityRead(rec, token);
      } else if (refreshed?.agent) {
        lastUsage = refreshed.agent.lastUsage ?? null;
      }

      // Guard waitingOn / bgList writeback under BOTH authority read barrier AND daemonBgSeq (P1-2 & P1-3 & R2/R3-P1-3)!
      if (canCommit && rec.daemonBgSeq === token.daemonBgSeq) {
        if (snapWaiting !== null) {
          if (this.setAuthoritativeWaitingOn(rec, snapWaiting)) {
            authorityChanged = true;
          }
        } else if (Array.isArray(bgList)) {
          // Commit authority read generation & global bg seq when adopting fallback bgList so older cold-start/briefs cannot overwrite!
          this.commitAuthorityRead(rec, token);
          const activeBgCount = bgList.filter((item) => asRecord(item).kind !== "heartbeat").length;
          if (this.setAuthoritativeWaitingOn(rec, activeBgCount)) {
            authorityChanged = true;
          }
        }
      }

      // Guard timeline writeback with record identity, snapshotVersion, liveProgressSeq & authority generation (P0-1 & P1-2)!
      if (
        !this.disposed &&
        tlResult &&
        this.agents.get(agentId) === rec &&
        rec.snapshotVersion === token.hookVersion &&
        rec.liveProgressSeq === token.liveProgressSeq &&
        token.readSeq >= rec.lastCommittedAuthoritySeq
      ) {
        // On explicit forceRefresh when idle, allow discovering a newer completed turn as well
        if (forceRefresh && rec.activeTurn === null) {
          rec.runtimeTurnConfirmed = false;
        }
        if (this.applyTailTimelineSummary(rec, tlResult.entries)) {
          this.commitAuthorityRead(rec, token);
          this.schedulePersist();
          authorityChanged = true;
        }
        if (rec.subagentLiveSeq === token.subagentLiveSeq) {
          // Only advance probed page coverage when pagination did not abort on network/protocol error (R2-P1-2)!
          if (!tlResult.protocolIncomplete) {
            rec.timelineProbedPages = tlResult.isComplete
              ? Number.POSITIVE_INFINITY
              : Math.max(rec.timelineProbedPages, tlResult.pagesFetched);
          }
          if (
            this.mergeTimelineSubagentsIntoRecord(
              agentId,
              rec,
              tlResult.entries,
              "authoritative",
              tlResult.isComplete,
            )
          ) {
            authorityChanged = true;
          }
        }
      }

      if (authorityChanged && !this.disposed) {
        this.emitWatch();
      }

      if (qList && Array.isArray(qList.items)) {
        const items = qList.items;
        const ownReasons = items.map((item) =>
          qList.held ? "队列当前处于暂挂状态，不可就地编辑" : getQueueItemEditBlockedReason(item),
        );
        queueItems = items.map((item, idx) => {
          const ownReason = ownReasons[idx] ?? null;
          let trailingReason: string | null = null;
          if (!ownReason) {
            for (let j = idx + 1; j < items.length; j += 1) {
              if (ownReasons[j] !== null) {
                trailingReason = "后续排队消息含附件、切模型、非用户来源或分发中项，为保序不可就地编辑";
                break;
              }
            }
          }
          const blockedReason = ownReason ?? trailingReason;
          const editable = blockedReason === null;
          return {
            messageId: item.id,
            text: truncateChars(item.text, 240),
            rawText: editable ? item.text : null,
            editable,
            editBlockedReason: blockedReason,
            createdAt: item.enqueuedAt,
            source: item.sender.kind,
          };
        });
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
      queueRecoveryItems: rec.queueRecoveryItems.map((item) => ({ ...item })),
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
          this.syncPendingPermissions(rec, refreshed.agent.pendingPermissions ?? []);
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

      const origRawInput = rec.rawPermissionInputs.get(input.requestId);
      const effectiveUpdatedInput =
        input.behavior === "allow" && input.updatedInput
          ? { ...(origRawInput ?? {}), ...input.updatedInput }
          : undefined;

      const response: AgentPermissionResponse =
        input.behavior === "allow"
          ? {
              behavior: "allow",
              ...(input.selectedActionId ? { selectedActionId: input.selectedActionId } : {}),
              ...(effectiveUpdatedInput ? { updatedInput: effectiveUpdatedInput } : {}),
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

    return await this.runSerializedQueueOp(input.agentId, async () => {
      if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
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
      if (current && current === rec) {
        let changed = false;
        const now = this.nowIso();
        if (
          current.receipt.unreadVersion === versionBefore &&
          current.latestTurnId === turnBefore &&
          !current.receipt.keepUnread
        ) {
          current.receipt.readAt = now;
          current.receipt.readTurnId = turnBefore;
          changed = true;
        }
        if (snoozedBefore !== null && current.receipt.snoozedUntil === snoozedBefore) {
          current.receipt.snoozedUntil = null;
          current.notifiedSnoozeUntil = null;
          changed = true;
        }
        if (changed) {
          current.updatedAt = now;
          this.schedulePersist();
          this.emitWatch();
        }
      }
      return { status: "submitted" };
    });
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

            const sendResult = await this.runSerializedQueueOp<
              "submitted" | "canceled" | { status: "skipped" | "error"; reason: string }
            >(agentId, async () => {
              if (this.disposed || controller.signal.aborted) {
                return "canceled";
              }
              if (input.mode === "skip_running") {
                // Strict authoritative verification — NEVER send when refresh fails or returns null (P1-9)!
                let refreshed: Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>>;
                try {
                  refreshed = await api.agents.ref(agentId).refresh();
                } catch (err) {
                  return {
                    status: "error",
                    reason: `状态核验失败，已按 skip_running 中止：${err instanceof Error ? err.message : String(err)}`,
                  };
                }
                if (this.disposed || controller.signal.aborted) {
                  return "canceled";
                }
                if (!refreshed?.agent) {
                  return {
                    status: "error",
                    reason: "无法核验会话实时状态，已按 skip_running 中止",
                  };
                }
                const status = refreshed.agent.status;
                const hasPerms = (refreshed.agent.pendingPermissions?.length ?? 0) > 0;
                if (status === "running" || status === "initializing" || hasPerms) {
                  return {
                    status: "skipped",
                    reason: hasPerms ? "存在待决策权限" : "正在执行中，已按策略跳过",
                  };
                }
                await api.agents.ref(agentId).send(input.text, { activeTurnBehavior: "queue" });
              } else {
                await api.agents.ref(agentId).send(input.text, {
                  activeTurnBehavior: input.mode,
                });
              }
              return "submitted";
            });

            if (sendResult === "canceled") {
              results[index] = { agentId, status: "canceled", reason: "广播已取消" };
              continue;
            }
            if (typeof sendResult === "object") {
              results[index] = { agentId, status: sendResult.status, reason: sendResult.reason };
              continue;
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

  private recordQueueRecoveryItems(agentId: string, items: readonly QueueRecoveryItem[]): void {
    if (items.length === 0) return;
    const rec = this.ensureRecord(agentId);
    for (const item of items) {
      rec.queueRecoveryItems.push({ ...item });
    }
    // Cap retained recovery items per agent to stay memory-bounded
    if (rec.queueRecoveryItems.length > 50) {
      rec.queueRecoveryItems.splice(0, rec.queueRecoveryItems.length - 50);
    }
    if (!this.disposed) {
      this.emitWatch();
    }
  }

  async manageQueue(
    input:
      | { action: "withdraw"; agentId: string; messageId: string }
      | { action: "promote"; agentId: string; messageId: string; behavior: "steer" | "interrupt" }
      | { action: "edit"; agentId: string; messageId: string; text: string }
      | { action: "resend_recovery"; agentId: string; recoveryId: string }
      | { action: "dismiss_recovery"; agentId: string; recoveryId: string },
    paseoOverride?: PaseoApi,
  ): Promise<{
    ok: boolean;
    reason?:
      | "not_found"
      | "already_dispatching"
      | "not_editable"
      | "partial_requeue_failed"
      | "uncertain_state"
      | "unknown";
    orderPreserved?: boolean;
    requeuedCount?: number;
    recoveryItems?: QueueRecoveryItem[];
    detail?: string;
  }> {
    await this.ensureReady();
    if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
    const api = paseoOverride ?? this.paseo;
    if (!api) throw new Error("宿主连接不可用，无法管理排队消息。");

    return this.runSerializedQueueOp(input.agentId, async () => {
      if (this.disposed) throw new Error("工作台：驾驶舱 已停止。");
      const handle = api.agents.ref(input.agentId);
      const q = handle.queue;

      if (input.action === "dismiss_recovery") {
        const rec = this.agents.get(input.agentId);
        if (!rec) return { ok: false, reason: "not_found" };
        const before = rec.queueRecoveryItems.length;
        rec.queueRecoveryItems = rec.queueRecoveryItems.filter((item) => item.id !== input.recoveryId);
        if (rec.queueRecoveryItems.length === before) {
          return { ok: false, reason: "not_found" };
        }
        this.emitWatch();
        return { ok: true, recoveryItems: rec.queueRecoveryItems.map((i) => ({ ...i })) };
      }

      if (input.action === "resend_recovery") {
        const rec = this.agents.get(input.agentId);
        const target = rec?.queueRecoveryItems.find((item) => item.id === input.recoveryId);
        if (!rec || !target) {
          return { ok: false, reason: "not_found" };
        }
        // Send the server-held VERBATIM un-trimmed text with a unique messageId (P1-1 & P1-2)!
        const sendId = crypto.randomUUID();
        let confirmed = false;
        let lastErr: unknown = null;
        try {
          await handle.send(target.text, { activeTurnBehavior: "queue", messageId: sendId });
          confirmed = true;
        } catch (err) {
          lastErr = err;
          try {
            const checkList = await q.list();
            if (checkList.items.some((i) => i.id === sendId)) {
              confirmed = true;
            }
          } catch {
            confirmed = false;
          }
        }
        if (confirmed) {
          rec.queueRecoveryItems = rec.queueRecoveryItems.filter((item) => item.id !== input.recoveryId);
          if (!this.disposed) this.emitWatch();
          return { ok: true, recoveryItems: rec.queueRecoveryItems.map((i) => ({ ...i })) };
        }
        // Flip status to "uncertain" so user is NEVER told it's still safe to resend without verifying (P1-2)!
        target.status = "uncertain";
        target.reason = `手动重发响应异常（可能已送达或分发），请先核对队列或对话再决定是否重发：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`;
        if (!this.disposed) this.emitWatch();
        return {
          ok: false,
          reason: "uncertain_state",
          recoveryItems: rec.queueRecoveryItems.map((i) => ({ ...i })),
          detail: target.reason,
        };
      }

      if (input.action === "withdraw") {
        const res = await q.withdraw(input.messageId);
        if (!res.withdrawn) {
          return { ok: false, reason: res.reason };
        }
        return { ok: true };
      }

      if (input.action === "promote") {
        const res = await q.promote(input.messageId, input.behavior);
        if (!res.promoted) {
          return { ok: false, reason: res.reason };
        }
        return { ok: true };
      }

      const executeEdit = async (): Promise<{
        ok: boolean;
        reason?:
          | "not_found"
          | "already_dispatching"
          | "not_editable"
          | "partial_requeue_failed"
          | "uncertain_state"
          | "unknown";
        orderPreserved?: boolean;
        requeuedCount?: number;
        recoveryItems?: QueueRecoveryItem[];
        detail?: string;
      }> => {
        const qList = await q.list();
        if (this.disposed) {
          return { ok: false, reason: "unknown", detail: "插件已停止，未执行修改。" };
        }
        if (qList.held) {
          return {
            ok: false,
            reason: "not_editable",
            detail: "队列当前处于暂挂状态，不可就地编辑。",
          };
        }

        const rawItems = qList.items;
        const targetIdx = rawItems.findIndex((item) => item.id === input.messageId);
        if (targetIdx < 0) {
          return { ok: false, reason: "not_found" };
        }
        const targetItem = rawItems[targetIdx];
        if (!targetItem) {
          return { ok: false, reason: "not_found" };
        }
        if (targetItem.state === "dispatching") {
          return { ok: false, reason: "already_dispatching" };
        }
        const targetBlocked = getQueueItemEditBlockedReason(targetItem);
        if (targetBlocked) {
          return { ok: false, reason: "not_editable", detail: targetBlocked };
        }

        // Strict pre-flight of EVERY trailing item BEFORE withdrawing anything (P0-1 & P1-1)!
        const trailingItems = rawItems.slice(targetIdx + 1);
        for (const trailing of trailingItems) {
          const trailingBlocked = getQueueItemEditBlockedReason(trailing);
          if (trailingBlocked) {
            return {
              ok: false,
              reason: "not_editable",
              detail: `后续队列存在不可无损重建的消息（${trailingBlocked}），已取消本次编辑以防丢数据或乱序。`,
            };
          }
        }

        const maxSeqBefore = rawItems.reduce((acc, item) => Math.max(acc, item.seq), 0);

        // Phase A: Withdraw target FIRST; distinguish uncertain transport errors from confirmed failure (P0-R2-2)!
        if (this.disposed) {
          return { ok: false, reason: "unknown", detail: "插件已停止，未执行修改。" };
        }
        let targetWithdraw: Awaited<ReturnType<typeof q.withdraw>>;
        try {
          targetWithdraw = await q.withdraw(input.messageId);
        } catch (err) {
          try {
            const checkList = await q.list();
            if (checkList.items.some((i) => i.id === input.messageId)) {
              return {
                ok: false,
                reason: "unknown",
                detail: `撤回原消息通信异常，但原消息仍在队列中：${err instanceof Error ? err.message : String(err)}`,
              };
            }
          } catch {
            // Unable to confirm — fall through to explicit uncertain recovery
          }
          const targetUncertain: QueueRecoveryItem[] = [
            {
              id: crypto.randomUUID(),
              text: input.text,
              status: "uncertain",
              reason: "撤回原消息响应超时且无法确认是否已撤回或已分发，请先核对队列/对话再决定是否重发",
            },
          ];
          this.recordQueueRecoveryItems(input.agentId, targetUncertain);
          return {
            ok: false,
            reason: "uncertain_state",
            orderPreserved: false,
            requeuedCount: 0,
            recoveryItems: targetUncertain,
            detail: `撤回原消息通信异常，已保留编辑后内容供人工核对恢复：${err instanceof Error ? err.message : String(err)}`,
          };
        }

        if (!targetWithdraw.withdrawn) {
          return { ok: false, reason: targetWithdraw.reason };
        }

        const authTargetBlocked = getQueueItemEditBlockedReason(targetWithdraw.item);
        if (authTargetBlocked) {
          const rollbackId = crypto.randomUUID();
          try {
            await handle.send(targetWithdraw.item.text, {
              activeTurnBehavior: "queue",
              messageId: rollbackId,
            });
          } catch {
            const rollbackItems: QueueRecoveryItem[] = [
              {
                id: crypto.randomUUID(),
                text: targetWithdraw.item.text,
                status: "uncertain",
                reason: "原消息不可编辑且回填通信异常，请先核对队列再决定是否重发",
              },
            ];
            this.recordQueueRecoveryItems(input.agentId, rollbackItems);
            return {
              ok: false,
              reason: "partial_requeue_failed",
              orderPreserved: false,
              requeuedCount: 0,
              recoveryItems: rollbackItems,
              detail: `${authTargetBlocked}，且原消息回填状态未知，请核对下方待恢复内容。`,
            };
          }
          return { ok: false, reason: "not_editable", detail: authTargetBlocked };
        }

        const pendingRequeue: Array<{ messageId: string; text: string }> = [
          { messageId: crypto.randomUUID(), text: input.text },
        ];
        const uncertainWithdrawItems: QueueRecoveryItem[] = [];
        let orderDrift = false;

        // Phase B: Withdraw trailing items ONLY while not disposed; detect uncertain withdraw exceptions (P0-R2-2)!
        for (const trailing of trailingItems) {
          if (this.disposed) {
            orderDrift = true;
            break;
          }
          let tw: Awaited<ReturnType<typeof q.withdraw>>;
          try {
            tw = await q.withdraw(trailing.id);
          } catch {
            orderDrift = true;
            let stillInQueue = false;
            try {
              const checkList = await q.list();
              stillInQueue = checkList.items.some((i) => i.id === trailing.id);
            } catch {
              stillInQueue = false;
            }
            if (!stillInQueue) {
              uncertainWithdrawItems.push({
                id: crypto.randomUUID(),
                text: trailing.text,
                status: "uncertain",
                reason: "后续排队消息撤回响应异常，无法确认是否已撤回或已分发，请先核对队列/对话再决定是否重发",
              });
            }
            break;
          }
          if (!tw.withdrawn) {
            orderDrift = true;
            break;
          }
          pendingRequeue.push({ messageId: crypto.randomUUID(), text: tw.item.text });
        }

        // Check for concurrent external queue changes before Phase C
        try {
          const postWithdrawList = await q.list();
          const postMaxSeq = postWithdrawList.items.reduce((acc, item) => Math.max(acc, item.seq), 0);
          if (
            postMaxSeq > maxSeqBefore ||
            postWithdrawList.items.some((item) => item.seq > targetWithdraw.item.seq)
          ) {
            orderDrift = true;
          }
        } catch {
          orderDrift = true;
        }

        // Phase C: Re-enqueue with stable unique messageId per item; NEVER blind-retry with a new ID (P0-R2-3)!
        let requeuedCount = 0;
        const requeuedIds: string[] = [];
        for (let idx = 0; idx < pendingRequeue.length; idx += 1) {
          const entry = pendingRequeue[idx];
          if (!entry) continue;
          let confirmed = false;
          let lastErr: unknown = null;

          try {
            await handle.send(entry.text, {
              activeTurnBehavior: "queue",
              messageId: entry.messageId,
            });
            confirmed = true;
          } catch (err) {
            lastErr = err;
            // Verify by EXACT messageId in authoritative queue (ZERO text-matching false positives!)
            try {
              const checkList = await q.list();
              if (checkList.items.some((item) => item.id === entry.messageId)) {
                confirmed = true;
              }
            } catch {
              confirmed = false;
            }
          }

          if (!confirmed) {
            const recoveryItems: QueueRecoveryItem[] = [
              ...uncertainWithdrawItems,
              {
                id: crypto.randomUUID(),
                text: entry.text,
                status: "uncertain",
                reason: "重入队响应异常（可能已分发或未送达），请先核对队列或对话再决定是否重发",
              },
              ...pendingRequeue.slice(idx + 1).map((rest) => ({
                id: crypto.randomUUID(),
                text: rest.text,
                status: "unrecovered" as const,
                reason: "前序条目重入队异常，本条尚未重新发送（可安全重发）",
              })),
            ];
            // Persist in server agent record + emitWatch so items survive even 30s outer RPC timeout (P0-R2-1)!
            this.recordQueueRecoveryItems(input.agentId, recoveryItems);
            return {
              ok: false,
              reason: "partial_requeue_failed",
              orderPreserved: false,
              requeuedCount,
              recoveryItems,
              detail: `已确认回填 ${requeuedCount}/${pendingRequeue.length} 条，其余条目已保存在待恢复区供核对处理：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
            };
          }

          requeuedIds.push(entry.messageId);
          requeuedCount += 1;
        }

        // If any trailing withdraw had uncertain outcome, NEVER report ok:true (P0-R2-2)!
        if (uncertainWithdrawItems.length > 0) {
          this.recordQueueRecoveryItems(input.agentId, uncertainWithdrawItems);
          return {
            ok: false,
            reason: "uncertain_state",
            orderPreserved: false,
            requeuedCount,
            recoveryItems: uncertainWithdrawItems,
            detail: `已回填 ${requeuedCount} 条，但有 ${uncertainWithdrawItems.length} 条后续消息撤回状态未知，请核对队列后再决定是否重发。`,
          };
        }

        // Verify ALL requeuedIds are present, strictly increasing & contiguous in authoritative queue (P1-R2-2 & P1-3)!
        if (!orderDrift && requeuedIds.length > 0) {
          try {
            const finalList = await q.list();
            const requeuedSet = new Set(requeuedIds);
            const positions: number[] = [];
            for (const id of requeuedIds) {
              const pos = finalList.items.findIndex((item) => item.id === id);
              if (pos >= 0) positions.push(pos);
            }
            if (positions.length !== requeuedIds.length) {
              // At least one requeued item is no longer in the queue — cannot verify strict order!
              orderDrift = true;
            } else {
              const firstPos = positions[0]!;
              const lastPos = positions[positions.length - 1]!;
              for (let k = 1; k < positions.length; k += 1) {
                if (positions[k]! <= positions[k - 1]!) {
                  orderDrift = true;
                  break;
                }
              }
              if (!orderDrift) {
                for (let pIdx = firstPos; pIdx <= lastPos; pIdx += 1) {
                  const item = finalList.items[pIdx];
                  if (item && !requeuedSet.has(item.id)) {
                    orderDrift = true;
                    break;
                  }
                }
              }
              if (!orderDrift) {
                for (let pIdx = 0; pIdx < firstPos; pIdx += 1) {
                  const item = finalList.items[pIdx];
                  if (item && !requeuedSet.has(item.id) && item.seq > targetWithdraw.item.seq) {
                    orderDrift = true;
                    break;
                  }
                }
              }
            }
          } catch {
            orderDrift = true;
          }
        }

        return {
          ok: true,
          orderPreserved: !orderDrift,
          requeuedCount,
          ...(orderDrift
            ? { detail: "消息已保存并全部重入队，但编辑期间队列发生并发变动或无法核验顺序，无法保证严格原序。" }
            : {}),
        };
      };

      const editPromise = executeEdit();
      this.inFlightQueueEdits.add(editPromise);
      try {
        return await editPromise;
      } finally {
        this.inFlightQueueEdits.delete(editPromise);
      }
    });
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
    const prefs = this.getPreferences();
    const api = paseoOverride ?? this.paseo;

    this.cancelAgentAiTask(agentId);
    const rec = this.ensureRecord(agentId);
    const expectedVersion = rec.aiTaskVersion;
    const versionBefore = rec.snapshotVersion;
    const targetTurnId = rec.latestTurnId;
    const existingSameTurnSummary =
      rec.deterministicSummary &&
      (targetTurnId === null || rec.deterministicSummary.turnId === targetTurnId)
        ? rec.deterministicSummary
        : null;

    if (!api && !(prefs.aiSummaryEngine === "http" && existingSameTurnSummary)) {
      throw new Error("宿主连接不可用。");
    }

    const ctrl = new AbortController();
    this.aiControllers.set(agentId, ctrl);
    rec.aiInFlight = true;

    try {
      let refreshed: { agent?: { title?: string | null; provider?: string | null; cwd?: string | null; runtimeInfo?: { model?: string | null } } } | null = null;
      let extracted: DeterministicTurnSummary | null = null;

      if (prefs.aiSummaryEngine === "http" && existingSameTurnSummary) {
        // HTTP engine reuses already-extracted same-turn deterministic summary without failing on timeline.refetch!
        extracted = existingSameTurnSummary;
        if (api) {
          refreshed = await api.agents.ref(agentId).refresh().catch(() => null);
        }
      } else {
        if (!api) throw new Error("宿主连接不可用。");
        const [refSnap, tl] = await Promise.all([
          api.agents.ref(agentId).refresh().catch(() => null),
          api.agents
            .ref(agentId)
            .timeline.refetch({ direction: "tail", limit: 100, wholeTurns: true })
            .catch((err) => {
              if (existingSameTurnSummary) return null;
              throw err;
            }),
        ]);
        refreshed = refSnap;
        if (this.disposed || ctrl.signal.aborted) {
          throw new Error("小结生成已取消。");
        }
        const entries = ((tl as { entries?: TimelineEntryLike[] } | null)?.entries ?? []);
        extracted =
          extractDeterministicTurnSummary(entries, targetTurnId) ?? existingSameTurnSummary;
      }

      if (this.disposed || ctrl.signal.aborted) {
        throw new Error("小结生成已取消。");
      }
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
      rec.aiSummaryError = null;
      rec.updatedAt = this.nowIso();
      this.schedulePersist();
      this.emitWatch();
      return { summary };
    } catch (error) {
      if (
        !this.disposed &&
        !ctrl.signal.aborted &&
        this.agents.get(agentId) === rec &&
        rec.aiTaskVersion === expectedVersion &&
        rec.snapshotVersion === versionBefore
      ) {
        const msg = error instanceof Error ? error.message : String(error);
        rec.aiSummaryError = {
          turnId: targetTurnId,
          message: truncateChars(msg || "复盘失败，请点击重试", 200),
          at: this.nowIso(),
        };
        this.emitWatch();
      }
      throw error;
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
    let clearedErrors = false;
    for (const [agentId, rec] of this.agents.entries()) {
      this.cancelAgentAiTask(agentId);
      if (rec.aiSummary !== null) {
        rec.aiSummary = null;
        cleared += 1;
      }
      if (rec.aiSummaryError !== null) {
        rec.aiSummaryError = null;
        clearedErrors = true;
      }
    }
    if (cleared > 0) {
      this.schedulePersist();
    }
    if (cleared > 0 || clearedErrors) {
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
    this.eventObservationGen += 1;
    this.pendingDaemonEvents.length = 0;
    if (this.eventObservationRelease) {
      try {
        this.eventObservationRelease();
      } catch {
        // ignore
      }
      this.eventObservationRelease = null;
    }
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

    // Phase 3: Genuinely await all accepted in-flight queue edit recoveries (P1-R2-1),
    // flush ledger writes & reclaim Paseo helpers!
    if (this.inFlightQueueEdits.size > 0) {
      await Promise.allSettled(Array.from(this.inFlightQueueEdits));
    }
    if (this.dirtyState) {
      this.dirtyState = false;
      await this.stateStore.save(this.toPersistedState()).catch(() => {});
    }
    await this.helperTracker.reclaimAll(5_000);
    await this.stateStore.drain();

    // Phase 4: Close all watch subscribers & release persistent PaseoApi registrations
    for (const sub of Array.from(this.subscribers)) {
      sub.closed = true;
      sub.pendingEvent = null;
      this.subscribers.delete(sub);
    }
    for (const entry of Array.from(this.persistentPaseoEntries)) {
      entry.cleanup();
    }
    this.persistentPaseoEntries.length = 0;
    this.manualPaseo = null;
    this.paseo = null;
  }
}
