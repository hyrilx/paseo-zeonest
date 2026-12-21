import type { PaseoApi, PaseoAgent, PaseoWorkspace } from "@getpaseo/client";
import type { ProjectPlacementPayload } from "@getpaseo/protocol/messages";
import type {
  AgentStatus,
  IndexStatus,
  SearchConversationsInput,
  SearchConversationsOutput,
  SearchSnippet,
} from "../shared/contracts";
import { DEFAULT_MAX_TOOL_OUTPUT_CHARS, type SearchScope } from "../shared/settings";
import { SearchIndexStore, type ConversationMetadataRow } from "./index-store";
import { executeConversationMatches, executeSearch, SearchQueryCache } from "./search-engine";
import { extractTimelineChunks, type TimelineEntryInput } from "./timeline-extract";

const AGENT_PAGE_LIMIT = 200;
const TIMELINE_PAGE_LIMIT = 100;
const MAX_TIMELINE_PAGES_PER_AGENT = 50;
const INDEX_CONCURRENCY = 3;
const HOOK_DEBOUNCE_MS = 600;
const PROGRESS_EMIT_INTERVAL_MS = 250;
const DEFAULT_MIGRATION_BATCH_BUDGET_MS = 25;
const DEFAULT_MIGRATION_MAX_ROWS = 500;
const DEFAULT_MIGRATION_YIELD_MS = 5;
const DEFAULT_MIGRATION_INITIAL_DELAY_MS = 250;

export interface FullSearchServiceOptions {
  paseo?: PaseoApi | null;
  dbPath?: string;
  maxToolOutputChars?: number;
  hookDebounceMs?: number;
  initialMigrationBudgetMs?: number;
  migrationBatchBudgetMs?: number;
  migrationMaxRows?: number;
  migrationYieldMs?: number;
  migrationInitialDelayMs?: number;
  autoStartMigration?: boolean;
}

function waitForNextTick(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, delayMs));
    timer.unref?.();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

type StatusListener = (status: IndexStatus) => void;

function fallbackTitle(agent: PaseoAgent): string {
  const trimmed = agent.title?.trim();
  if (trimmed) return trimmed;
  return `未命名会话 · ${agent.id.slice(0, 8)}`;
}

function toMetadataRow(
  agent: PaseoAgent,
  project: ProjectPlacementPayload | null | undefined,
  workspace: PaseoWorkspace | undefined,
): ConversationMetadataRow {
  const workspaceName =
    workspace?.title?.trim() ||
    workspace?.name?.trim() ||
    project?.workspaceName?.trim() ||
    null;
  const projectName =
    workspace?.projectDisplayName?.trim() ||
    project?.projectName?.trim() ||
    null;
  const branch =
    workspace?.gitRuntime?.currentBranch?.trim() ||
    (project?.checkout?.isGit ? project.checkout.currentBranch?.trim() : null) ||
    null;
  const lastActivityAt =
    agent.updatedAt ||
    agent.lastUserMessageAt ||
    agent.createdAt;

  return {
    agentId: agent.id,
    shortId: agent.id.slice(0, 7),
    workspaceId: agent.workspaceId ?? workspace?.id ?? null,
    workspaceName,
    projectKey: project?.projectKey ?? workspace?.projectId ?? null,
    projectName,
    title: fallbackTitle(agent),
    branch,
    cwd: agent.cwd || workspace?.workspaceDirectory || workspace?.projectRootPath || "",
    provider: agent.provider,
    model: agent.model ?? agent.runtimeInfo?.model ?? null,
    status: agent.status as AgentStatus,
    archived: Boolean(agent.archivedAt),
    archivedAt: agent.archivedAt ?? null,
    background: Boolean(agent.background),
    requiresAttention: Boolean(agent.requiresAttention),
    attentionReason: agent.attentionReason ?? null,
    labels: agent.labels ?? {},
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    lastActivityAt,
    lastUserMessageAt: agent.lastUserMessageAt ?? null,
  };
}

export class FullSearchService {
  readonly store: SearchIndexStore;
  private readonly queryCache = new SearchQueryCache();
  private paseo: PaseoApi | null;
  private readonly listeners = new Set<StatusListener>();
  private readonly agentRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly hookDebounceMs: number;
  private readonly migrationBatchBudgetMs: number;
  private readonly migrationMaxRows: number;
  private readonly migrationYieldMs: number;
  private readonly migrationInitialDelayMs: number;
  private maxToolOutputChars: number;
  private disposed = false;
  private initialSyncTriggered = false;
  private syncGeneration = 0;
  private activeAbort: AbortController | null = null;
  private activeSyncPromise: Promise<IndexStatus> | null = null;
  private migrationGeneration = 0;
  private migrationAbort: AbortController | null = null;
  private migrationPromise: Promise<void> | null = null;
  private metadataReady = false;
  private phase: IndexStatus["phase"] = "idle";
  private lastSyncedAt: string | null = null;
  private lastError: string | null = null;
  private lastProgressEmitAt = 0;

  constructor(options: FullSearchServiceOptions = {}) {
    this.paseo = options.paseo ?? null;
    this.store = new SearchIndexStore(options.dbPath, {
      initialMigrationBudgetMs: options.initialMigrationBudgetMs,
    });
    this.maxToolOutputChars = options.maxToolOutputChars ?? DEFAULT_MAX_TOOL_OUTPUT_CHARS;
    this.hookDebounceMs = options.hookDebounceMs ?? HOOK_DEBOUNCE_MS;
    this.migrationBatchBudgetMs = Math.max(1, options.migrationBatchBudgetMs ?? DEFAULT_MIGRATION_BATCH_BUDGET_MS);
    this.migrationMaxRows = Math.max(1, Math.floor(options.migrationMaxRows ?? DEFAULT_MIGRATION_MAX_ROWS));
    this.migrationYieldMs = Math.max(0, options.migrationYieldMs ?? DEFAULT_MIGRATION_YIELD_MS);
    this.migrationInitialDelayMs = Math.max(
      0,
      options.migrationInitialDelayMs ??
        (options.migrationYieldMs !== undefined ? options.migrationYieldMs : DEFAULT_MIGRATION_INITIAL_DELAY_MS),
    );

    // If persisted DB already has conversations, metadata is immediately searchable!
    const existingStats = this.store.getStats();
    if (existingStats.totalConversations > 0) {
      this.metadataReady = true;
    }

    if (this.store.hasPendingMigration()) {
      this.phase = "indexing-content";
      if (options.autoStartMigration !== false) {
        this.startBackgroundMigration();
      }
    }
  }

  startBackgroundMigration(): void {
    if (this.disposed || !this.store.hasPendingMigration()) return;
    void this.ensureBackgroundMigration();
  }

  waitForMigration(): Promise<void> {
    return this.migrationPromise ?? Promise.resolve();
  }

  private cancelBackgroundMigration(): void {
    this.migrationGeneration++;
    if (this.migrationAbort) {
      this.migrationAbort.abort();
      this.migrationAbort = null;
    }
    this.migrationPromise = null;
  }

  private ensureBackgroundMigration(): Promise<void> {
    if (this.disposed || !this.store.hasPendingMigration()) {
      return Promise.resolve();
    }
    if (this.migrationPromise) {
      return this.migrationPromise;
    }

    const generation = ++this.migrationGeneration;
    const abort = new AbortController();
    this.migrationAbort = abort;
    this.phase = "indexing-content";
    this.lastError = null;
    this.emitStatus(true);

    const promise = (async () => {
      try {
        let firstTick = true;
        while (!this.disposed && !abort.signal.aborted && this.migrationGeneration === generation) {
          if (!this.store.hasPendingMigration()) break;
          await waitForNextTick(firstTick ? this.migrationInitialDelayMs : this.migrationYieldMs, abort.signal);
          firstTick = false;
          if (this.disposed || abort.signal.aborted || this.migrationGeneration !== generation) return;
          if (!this.store.hasPendingMigration()) break;

          const step = this.store.stepMigration({
            budgetMs: this.migrationBatchBudgetMs,
            maxRows: this.migrationMaxRows,
          });
          if (step.done) break;
          if (step.processedRows > 0) {
            this.emitStatus(false);
          }
        }
      } catch (error) {
        if (this.disposed || abort.signal.aborted || this.migrationGeneration !== generation) return;
        this.phase = "error";
        this.lastError = error instanceof Error ? error.message : String(error);
        this.emitStatus(true);
        return;
      }

      if (this.disposed || abort.signal.aborted || this.migrationGeneration !== generation) return;

      // Release migration ownership BEFORE deciding whether to hand off to incremental sync.
      if (this.migrationGeneration === generation) {
        this.migrationPromise = null;
        this.migrationAbort = null;
      }

      if (!this.store.hasPendingMigration() && !this.activeSyncPromise) {
        if (this.paseo && !this.initialSyncTriggered) {
          this.initialSyncTriggered = true;
          void this.startSync("incremental").catch(() => {});
        } else {
          this.phase = "idle";
          this.emitStatus(true);
        }
      }
    })().finally(() => {
      if (this.migrationGeneration === generation) {
        this.migrationPromise = null;
        this.migrationAbort = null;
      }
    });

    this.migrationPromise = promise;
    return promise;
  }

  attachPaseo(paseo: PaseoApi): void {
    if (this.disposed) return;
    const firstBind = !this.paseo;
    this.paseo = paseo;
    if (firstBind && !this.initialSyncTriggered) {
      this.initialSyncTriggered = true;
      void this.startSync("incremental").catch(() => {});
    }
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  setMaxToolOutputChars(next: number): void {
    if (this.disposed) return;
    const bounded = Math.max(4096, Math.min(524_288, Math.floor(next)));
    this.maxToolOutputChars = bounded;
  }

  getStatus(): IndexStatus {
    if (this.disposed) {
      return {
        phase: "idle",
        metadataReady: false,
        totalConversations: 0,
        indexedConversations: 0,
        pendingConversations: 0,
        archivedConversations: 0,
        totalChunks: 0,
        lastSyncedAt: this.lastSyncedAt,
        error: "完整搜索 未启用或已停止。",
      };
    }
    const stats = this.store.getStats();
    const migrating = this.store.hasPendingMigration();
    return {
      phase: migrating && this.phase !== "error" ? "indexing-content" : this.phase,
      metadataReady: this.metadataReady,
      totalConversations: stats.totalConversations,
      indexedConversations: stats.indexedConversations,
      pendingConversations: stats.pendingConversations,
      archivedConversations: stats.archivedConversations,
      totalChunks: stats.totalChunks,
      lastSyncedAt: this.lastSyncedAt,
      error: this.lastError,
      ...(migrating ? { migrationProgress: this.store.getMigrationProgress() } : {}),
    };
  }

  subscribeStatus(listener: StatusListener): () => void {
    if (this.disposed) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitStatus(force = false): void {
    if (this.disposed || this.listeners.size === 0) return;
    const now = Date.now();
    if (!force && now - this.lastProgressEmitAt < PROGRESS_EMIT_INTERVAL_MS) return;
    this.lastProgressEmitAt = now;
    const snapshot = this.getStatus();
    for (const listener of [...this.listeners]) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  search(input: SearchConversationsInput, now = Date.now()): SearchConversationsOutput {
    if (this.disposed) throw new Error("完整搜索 未启用或已停止。");
    return executeSearch(this.store, input, this.getStatus(), now, this.queryCache);
  }

  getConversationMatches(
    input: { agentId: string; query: string; scopes: SearchScope[]; limit: number; offset: number },
    now = Date.now(),
  ): { agentId: string; totalMatches: number; snippets: SearchSnippet[]; hasMore: boolean } {
    if (this.disposed) throw new Error("完整搜索 未启用或已停止。");
    return executeConversationMatches(this.store, input, now);
  }

  startSync(mode: "incremental" | "full" = "incremental"): Promise<IndexStatus> {
    if (this.disposed) return Promise.reject(new Error("完整搜索 未启用或已停止。"));
    if (!this.paseo) return Promise.resolve(this.getStatus());
    this.initialSyncTriggered = true;
    if (mode === "incremental" && this.activeSyncPromise) {
      return this.activeSyncPromise;
    }

    // For full reindex, cancel any prior in-flight sync and any pending legacy migration
    if (mode === "full") {
      this.cancelBackgroundMigration();
    }
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }

    const generation = ++this.syncGeneration;
    const abort = new AbortController();
    this.activeAbort = abort;

    const promise = this.runSync(mode, generation, abort.signal).finally(() => {
      if (this.syncGeneration === generation) {
        this.activeSyncPromise = null;
        if (this.activeAbort === abort) this.activeAbort = null;
      }
    });
    this.activeSyncPromise = promise;
    return promise;
  }

  scheduleAgentRefresh(agentId: string): void {
    if (this.disposed || !agentId) return;
    const existing = this.agentRefreshTimers.get(agentId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.agentRefreshTimers.delete(agentId);
      if (this.disposed) return;
      void this.refreshSingleAgent(agentId);
    }, this.hookDebounceMs);
    this.agentRefreshTimers.set(agentId, timer);
  }

  scheduleMetadataRefresh(): void {
    if (this.disposed) return;
    void this.startSync("incremental").catch(() => {});
  }

  private async fetchAllWorkspaces(signal: AbortSignal): Promise<Map<string, PaseoWorkspace>> {
    const map = new Map<string, PaseoWorkspace>();
    const paseo = this.paseo;
    if (!paseo) return map;
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    try {
      do {
        if (signal.aborted || this.disposed) return map;
        const result = await paseo.workspaces.list({
          includeBackground: true,
          page: { limit: 200, cursor },
        });
        for (const ws of result.entries) {
          map.set(ws.id, ws);
        }
        if (!result.pageInfo.hasMore) break;
        const next = result.pageInfo.nextCursor;
        if (!next || seenCursors.has(next)) break;
        seenCursors.add(next);
        cursor = next;
      } while (cursor);
    } catch {
      // Workspaces list is supplementary; fall back gracefully to agent.project metadata
    }
    return map;
  }

  private async fetchAllAgents(
    signal: AbortSignal,
    workspaces: Map<string, PaseoWorkspace>,
  ): Promise<ConversationMetadataRow[]> {
    const rows: ConversationMetadataRow[] = [];
    const paseo = this.paseo;
    if (!paseo) return rows;
    const seenIds = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;

    do {
      if (signal.aborted || this.disposed) return rows;
      const result = await paseo.agents.list({
        filter: { includeArchived: true, includeBackground: true },
        sort: [{ key: "updated_at", direction: "desc" }],
        page: { limit: AGENT_PAGE_LIMIT, cursor },
        signal,
      });
      for (const entry of result.entries) {
        if (!entry.agent?.id || seenIds.has(entry.agent.id)) continue;
        seenIds.add(entry.agent.id);
        const ws = entry.agent.workspaceId ? workspaces.get(entry.agent.workspaceId) : undefined;
        rows.push(toMetadataRow(entry.agent, entry.project, ws));
      }
      if (!result.pageInfo.hasMore) break;
      const next = result.pageInfo.nextCursor;
      if (!next || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    } while (cursor);

    return rows;
  }

  private async fetchAgentTimelineEntries(
    agentId: string,
    signal: AbortSignal,
  ): Promise<{ epoch: string | null; entries: TimelineEntryInput[] }> {
    const paseo = this.paseo;
    if (!paseo) return { epoch: null, entries: [] };
    const handle = paseo.agents.ref(agentId);
    const collected: TimelineEntryInput[] = [];
    let cursor: { epoch: string; seq: number } | undefined;
    let epoch: string | null = null;
    const seenCursors = new Set<string>();

    for (let pageIndex = 0; pageIndex < MAX_TIMELINE_PAGES_PER_AGENT; pageIndex++) {
      if (signal.aborted || this.disposed) break;
      const page = await handle.timeline.refetch({
        direction: cursor ? "before" : "tail",
        ...(cursor ? { cursor } : {}),
        limit: TIMELINE_PAGE_LIMIT,
        projection: "canonical",
      });
      if (signal.aborted || this.disposed) break;
      if (page.error || page.agentId !== agentId) break;
      if (epoch === null) epoch = page.epoch ?? null;

      if (page.entries?.length) {
        for (const entry of page.entries) {
          collected.push({
            seq: entry.seqStart,
            timestamp: entry.timestamp ?? null,
            item: entry.item,
          });
        }
      }

      if (!page.hasOlder || !page.startCursor) break;
      if (cursor && page.startCursor.seq >= cursor.seq) break;
      if (epoch !== null && page.startCursor.epoch !== epoch) break;
      const key = `${page.startCursor.epoch}:${page.startCursor.seq}`;
      if (seenCursors.has(key)) break;
      seenCursors.add(key);
      cursor = page.startCursor;
    }

    // Sort ascending by seq and deduplicate overlapping page boundaries
    collected.sort((a, b) => a.seq - b.seq);
    const deduped: TimelineEntryInput[] = [];
    let lastSeq = -1;
    for (const item of collected) {
      if (item.seq === lastSeq) continue;
      lastSeq = item.seq;
      deduped.push(item);
    }

    return { epoch, entries: deduped };
  }

  private isRunAlive(generation: number, signal: AbortSignal): boolean {
    return !this.disposed && !signal.aborted && this.syncGeneration === generation;
  }

  private async runSync(
    mode: "incremental" | "full",
    generation: number,
    signal: AbortSignal,
  ): Promise<IndexStatus> {
    if (mode === "incremental" && this.store.hasPendingMigration()) {
      this.phase = "indexing-content";
      this.lastError = null;
      this.emitStatus(true);
      await this.ensureBackgroundMigration();
      if (!this.isRunAlive(generation, signal) || this.store.hasPendingMigration()) {
        return this.getStatus();
      }
    }

    this.phase = "syncing-meta";
    this.lastError = null;
    this.emitStatus(true);

    try {
      if (mode === "full" && this.isRunAlive(generation, signal)) {
        this.store.clearAllContentIndex();
      }

      const workspaces = await this.fetchAllWorkspaces(signal);
      if (!this.isRunAlive(generation, signal)) return this.getStatus();

      const rows = await this.fetchAllAgents(signal, workspaces);
      if (!this.isRunAlive(generation, signal)) return this.getStatus();

      const { staleAgentIds } = this.store.upsertConversationsMetadata(rows, { fullSnapshot: true });
      this.metadataReady = true;

      if (staleAgentIds.length === 0) {
        this.phase = "idle";
        this.lastSyncedAt = new Date().toISOString();
        this.emitStatus(true);
        return this.getStatus();
      }

      // Prioritize newest updated conversations first so recent discussions become searchable immediately
      const updatedById = new Map(rows.map((r) => [r.agentId, r.updatedAt]));
      staleAgentIds.sort((a, b) => {
        const ua = updatedById.get(a) ?? "";
        const ub = updatedById.get(b) ?? "";
        return ub.localeCompare(ua);
      });

      this.phase = "indexing-content";
      this.emitStatus(true);

      let cursorIndex = 0;
      const worker = async () => {
        while (this.isRunAlive(generation, signal)) {
          const idx = cursorIndex++;
          if (idx >= staleAgentIds.length) break;
          const agentId = staleAgentIds[idx]!;
          const targetUpdatedAt = updatedById.get(agentId) ?? new Date().toISOString();
          try {
            const { epoch, entries } = await this.fetchAgentTimelineEntries(agentId, signal);
            if (!this.isRunAlive(generation, signal)) return;
            const chunks = extractTimelineChunks(entries, this.maxToolOutputChars);
            this.store.replaceConversationChunks(agentId, epoch, targetUpdatedAt, chunks);
            this.emitStatus(false);
          } catch {
            // Skip transient single-agent timeline failures without aborting the entire batch
          }
        }
      };

      const workerCount = Math.min(INDEX_CONCURRENCY, staleAgentIds.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      if (!this.isRunAlive(generation, signal)) return this.getStatus();

      this.phase = "idle";
      this.lastSyncedAt = new Date().toISOString();
      this.emitStatus(true);
      return this.getStatus();
    } catch (error) {
      if (!this.isRunAlive(generation, signal)) return this.getStatus();
      this.phase = "error";
      this.lastError = error instanceof Error ? error.message : String(error);
      this.emitStatus(true);
      return this.getStatus();
    }
  }

  async refreshSingleAgent(agentId: string): Promise<void> {
    const paseo = this.paseo;
    if (this.disposed || !paseo) return;
    const abort = new AbortController();
    try {
      const refreshed = await paseo.agents.ref(agentId).refresh();
      if (this.disposed || !refreshed?.agent) return;
      let workspace: PaseoWorkspace | undefined;
      if (refreshed.agent.workspaceId) {
        try {
          const ws = await paseo.workspaces.ref(refreshed.agent.workspaceId).refresh();
          if (ws) workspace = ws;
        } catch {
          // Ignore workspace lookup error for archived workspaces
        }
      }
      if (this.disposed) return;
      const metaRow = toMetadataRow(refreshed.agent, refreshed.project, workspace);
      this.store.upsertConversationsMetadata([metaRow], { fullSnapshot: false });
      this.metadataReady = true;

      const { epoch, entries } = await this.fetchAgentTimelineEntries(agentId, abort.signal);
      if (this.disposed) return;
      const chunks = extractTimelineChunks(entries, this.maxToolOutputChars);
      this.store.replaceConversationChunks(agentId, epoch, metaRow.updatedAt, chunks);
      this.lastSyncedAt = new Date().toISOString();
      this.emitStatus(true);
    } catch {
      // Best-effort incremental hook update
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.syncGeneration++;
    this.cancelBackgroundMigration();
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    for (const timer of this.agentRefreshTimers.values()) {
      clearTimeout(timer);
    }
    this.agentRefreshTimers.clear();
    this.listeners.clear();
    this.queryCache.clear();
    this.store.close();
  }
}
