import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import type { AgentMetric, AgentUsage } from "@getpaseo/protocol/agent-types";
import type {
  AgentMeta,
  BranchSummary,
  CacheDropDiagnostic,
  CheckHistoryEntry,
  CostBreakdown,
  EnrichmentStatus,
  ErrorCluster,
  FileChurnEntry,
  SessionCounts,
  SubagentTree,
} from "../shared/contracts";
import type { FileIdentity } from "./local-enricher-types";
import {
  emptyUsageBaseline,
  mergeTurnRecords,
  sanitizeModelIdentifier,
  sanitizePersistedSessionMetrics,
  type PersistedTurnRecord,
  type TimelineRetirement,
  type UsageBaseline,
} from "./metrics-engine";

const SCHEMA_VERSION = "2";

export function resolveStatsDbPath(env: NodeJS.ProcessEnv = process.env): string {
  let home = env.PASEO_HOME?.trim() || "~/.paseo";
  if (home === "~") home = homedir();
  else if (home.startsWith("~/")) home = join(homedir(), home.slice(2));
  return join(resolve(home), "zeonest", "session-stats", "stats.sqlite");
}

/**
 * Direct lstat check that catches BOTH live and dangling symlinks (unlike existsSync, which follows links).
 */
function assertNotSymlink(targetPath: string): void {
  try {
    const info = lstatSync(targetPath);
    if (info.isSymbolicLink()) {
      throw new Error(`Refusing to access symbolic link path: ${targetPath}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
    throw error;
  }
}

function parseJsonOr<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface PersistedAgentRecord {
  agentId: string;
  agentMeta: AgentMeta;
  lastEpoch: string | null;
  counts: SessionCounts;
  latestUsage: AgentUsage | null;
  usageBaseline: UsageBaseline;
  sessionMetrics: AgentMetric[];
  canonicalToolsByName: Record<string, { count: number; completed: number; failed: number; canceled: number }>;
  partial: boolean;
  updatedAt: number;
}

export interface PersistedApiStepUsage {
  apiStepId: string;
  stepOrder: number;
  turnIndexHint: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number | null;
}

export interface PersistedInsightsMeta {
  agentId: string;
  enrichmentStatus: EnrichmentStatus | null;
  diagnosticsOrigin?: "sdk" | "local";
  fileChurn: FileChurnEntry[];
  errorClusters: ErrorCluster[];
  checkHistory: CheckHistoryEntry[];
  cacheDiagnostics: CacheDropDiagnostic[];
  branchSummary: BranchSummary | null;
  subagentTree: SubagentTree | null;
  apiStepUsageSummary?: PersistedApiStepUsage[];
  prefixHashes?: { systemHash: string | null; toolsHash: string | null } | null;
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
  updatedAt: number;
}

export interface PersistedOffsetEntry {
  localSeq: number;
  localId: string;
  byteStart: number;
  byteLength: number;
  lineSha256?: string | null;
  fullByteStart?: number | null;
  fullByteLength?: number | null;
  fullLineSha256?: string | null;
  callId?: string | null;
}

export interface PersistedOffsetCacheRecord {
  agentId: string;
  provider: string;
  sourcePath: string;
  fileIdentity: FileIdentity;
  fullIdentity: FileIdentity | null;
  offsets: PersistedOffsetEntry[];
  updatedAt: number;
}

export interface LoadedAgentState {
  record: PersistedAgentRecord;
  turns: PersistedTurnRecord[];
  insightsMeta?: PersistedInsightsMeta | null;
}

export interface ReconcileResult {
  turns: PersistedTurnRecord[];
  unmatchedCrossEpoch: boolean;
}

const DEFAULT_COUNTS: SessionCounts = {
  rounds: 0,
  steps: 0,
  tools: 0,
  toolsCompleted: 0,
  toolsFailed: 0,
  toolsCanceled: 0,
  compactions: 0,
};

export class StatsStore {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(readonly dbPath: string = resolveStatsDbPath()) {
    if (dbPath !== ":memory:") {
      const dir = dirname(dbPath);
      const parent = dirname(dir);
      assertNotSymlink(parent);
      assertNotSymlink(dir);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      assertNotSymlink(dir);
      if (process.platform !== "win32") {
        // Tighten pre-existing wider permissions (e.g. 0755) on the feature directory
        chmodSync(dir, 0o700);
      }
      assertNotSymlink(dbPath);
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("会话洞察持久化账本已关闭。");
  }

  private initSchema(): void {
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    const versionRow = this.db.prepare("SELECT value FROM schema_meta WHERE key = 'version'").get() as
      | { value?: unknown }
      | undefined;
    const prevVersion = versionRow ? String(versionRow.value) : null;
    // Lossless v1 -> v2 upgrade: NEVER drop `agent_records` or `turn_records` when migrating from v1!
    if (prevVersion !== null && prevVersion !== "1" && prevVersion !== SCHEMA_VERSION) {
      this.db.exec(`
        DROP TABLE IF EXISTS local_offset_cache;
        DROP TABLE IF EXISTS agent_insights_meta;
        DROP TABLE IF EXISTS turn_records;
        DROP TABLE IF EXISTS agent_records;
      `);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS agent_records (
          agent_id TEXT PRIMARY KEY,
          provider TEXT,
          model TEXT,
          thinking_option_id TEXT,
          status TEXT,
          last_epoch TEXT,
          counts_json TEXT NOT NULL,
          latest_usage_json TEXT,
          usage_baseline_json TEXT NOT NULL,
          session_metrics_json TEXT NOT NULL,
          canonical_tools_json TEXT NOT NULL,
          partial INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS turn_records (
          agent_id TEXT NOT NULL,
          turn_key TEXT NOT NULL,
          turn_index INTEGER NOT NULL,
          epoch TEXT,
          seq_start INTEGER,
          seq_end INTEGER,
          turn_id TEXT,
          user_message_key TEXT,
          payload_json TEXT NOT NULL,
          PRIMARY KEY (agent_id, turn_key)
        );

        CREATE INDEX IF NOT EXISTS idx_turn_records_order
          ON turn_records (agent_id, turn_index);

        CREATE INDEX IF NOT EXISTS idx_turn_records_epoch_seq
          ON turn_records (agent_id, epoch, seq_start);

        CREATE TABLE IF NOT EXISTS agent_insights_meta (
          agent_id TEXT PRIMARY KEY,
          enrichment_status_json TEXT,
          light_meta_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS local_offset_cache (
          agent_id TEXT PRIMARY KEY,
          provider TEXT NOT NULL,
          source_path TEXT NOT NULL,
          file_identity_json TEXT NOT NULL,
          full_identity_json TEXT,
          offsets_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
      this.db
        .prepare("INSERT INTO schema_meta (key, value) VALUES ('version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(SCHEMA_VERSION);
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure
      }
      throw error;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {
      // Ignore close errors during teardown
    }
  }

  private runInTransaction<T>(fn: () => T): T {
    this.assertOpen();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure
      }
      throw error;
    }
  }

  loadAgent(agentId: string): LoadedAgentState | null {
    this.assertOpen();
    const row = this.db.prepare("SELECT * FROM agent_records WHERE agent_id = ?").get(agentId) as
      | Record<string, unknown>
      | undefined;
    const turns = this.listTurns(agentId);
    if (!row && turns.length === 0) return null;
    const record: PersistedAgentRecord = row
      ? {
          agentId: String(row.agent_id),
          agentMeta: {
            provider: typeof row.provider === "string" ? sanitizeModelIdentifier(row.provider) : null,
            model: typeof row.model === "string" ? sanitizeModelIdentifier(row.model) : null,
            thinkingOptionId:
              typeof row.thinking_option_id === "string" ? sanitizeModelIdentifier(row.thinking_option_id) : null,
            status: typeof row.status === "string" ? sanitizeModelIdentifier(row.status) : null,
          },
          lastEpoch: typeof row.last_epoch === "string" ? row.last_epoch : null,
          counts: parseJsonOr<SessionCounts>(row.counts_json, { ...DEFAULT_COUNTS }),
          latestUsage: parseJsonOr<AgentUsage | null>(row.latest_usage_json, null),
          usageBaseline: parseJsonOr<UsageBaseline>(row.usage_baseline_json, emptyUsageBaseline()),
          sessionMetrics: sanitizePersistedSessionMetrics(parseJsonOr<AgentMetric[]>(row.session_metrics_json, [])),
          canonicalToolsByName: parseJsonOr<Record<string, { count: number; completed: number; failed: number; canceled: number }>>(
            row.canonical_tools_json,
            {},
          ),
          partial: Number(row.partial) === 1,
          updatedAt: Number(row.updated_at) || 0,
        }
      : {
          agentId,
          agentMeta: { provider: null, model: null, thinkingOptionId: null, status: null },
          lastEpoch: null,
          counts: { ...DEFAULT_COUNTS },
          latestUsage: null,
          usageBaseline: emptyUsageBaseline(),
          sessionMetrics: [],
          canonicalToolsByName: {},
          partial: false,
          updatedAt: 0,
        };
    const insightsMeta = this.loadInsightsMeta(agentId);
    return { record, turns, insightsMeta };
  }

  loadInsightsMeta(agentId: string): PersistedInsightsMeta | null {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT enrichment_status_json, light_meta_json, updated_at FROM agent_insights_meta WHERE agent_id = ?")
      .get(agentId) as { enrichment_status_json?: unknown; light_meta_json?: unknown; updated_at?: unknown } | undefined;
    if (!row) return null;
    const enrichmentStatus = parseJsonOr<EnrichmentStatus | null>(row.enrichment_status_json, null);
    const meta = parseJsonOr<Partial<PersistedInsightsMeta>>(row.light_meta_json, {});
    const resolvedOrigin: "sdk" | "local" | undefined =
      meta.diagnosticsOrigin === "sdk"
        ? "sdk"
        : meta.diagnosticsOrigin === "local"
          ? "local"
          : enrichmentStatus?.mode === "local"
            ? "local"
            : undefined;
    return {
      agentId,
      enrichmentStatus,
      ...(resolvedOrigin ? { diagnosticsOrigin: resolvedOrigin } : {}),
      fileChurn: Array.isArray(meta.fileChurn) ? meta.fileChurn : [],
      errorClusters: Array.isArray(meta.errorClusters) ? meta.errorClusters : [],
      checkHistory: Array.isArray(meta.checkHistory) ? meta.checkHistory : [],
      cacheDiagnostics: Array.isArray(meta.cacheDiagnostics) ? meta.cacheDiagnostics : [],
      branchSummary: meta.branchSummary ?? null,
      subagentTree: meta.subagentTree ?? null,
      apiStepUsageSummary: Array.isArray(meta.apiStepUsageSummary) ? meta.apiStepUsageSummary : [],
      prefixHashes: meta.prefixHashes ?? null,
      sessionUsageOverride: meta.sessionUsageOverride ?? null,
      updatedAt: Number(row.updated_at) || 0,
    };
  }

  saveInsightsMeta(meta: PersistedInsightsMeta): void {
    this.assertOpen();
    const boundedErrorClusters = meta.errorClusters.slice(0, 12).map((c) => ({
      ...c,
      sampleMessage: c.sampleMessage.slice(0, 240),
    }));
    const boundedChecks = meta.checkHistory.slice(-20).map((c) => ({
      ...c,
      commandSummary: c.commandSummary.slice(0, 140),
    }));
    const lightPayload = {
      ...(meta.diagnosticsOrigin ? { diagnosticsOrigin: meta.diagnosticsOrigin } : {}),
      fileChurn: meta.fileChurn.slice(0, 20),
      errorClusters: boundedErrorClusters,
      checkHistory: boundedChecks,
      cacheDiagnostics: meta.cacheDiagnostics.slice(-24),
      branchSummary: meta.branchSummary,
      subagentTree: meta.subagentTree,
      apiStepUsageSummary: (meta.apiStepUsageSummary ?? []).slice(-200),
      prefixHashes: meta.prefixHashes ?? null,
      sessionUsageOverride: meta.sessionUsageOverride,
    };
    this.db
      .prepare(
        `INSERT INTO agent_insights_meta (agent_id, enrichment_status_json, light_meta_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(agent_id) DO UPDATE SET
           enrichment_status_json = excluded.enrichment_status_json,
           light_meta_json = excluded.light_meta_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        meta.agentId,
        meta.enrichmentStatus ? JSON.stringify(meta.enrichmentStatus) : null,
        JSON.stringify(lightPayload),
        meta.updatedAt,
      );
  }

  loadOffsetCache(agentId: string): PersistedOffsetCacheRecord | null {
    this.assertOpen();
    const row = this.db
      .prepare(
        `SELECT provider, source_path, file_identity_json, full_identity_json, offsets_json, updated_at
         FROM local_offset_cache WHERE agent_id = ?`,
      )
      .get(agentId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const fileIdentity = parseJsonOr<FileIdentity | null>(row.file_identity_json, null);
    if (!fileIdentity) return null;
    return {
      agentId,
      provider: String(row.provider ?? ""),
      sourcePath: String(row.source_path ?? ""),
      fileIdentity,
      fullIdentity: parseJsonOr<FileIdentity | null>(row.full_identity_json, null),
      offsets: parseJsonOr<PersistedOffsetEntry[]>(row.offsets_json, []),
      updatedAt: Number(row.updated_at) || 0,
    };
  }

  saveOffsetCache(record: PersistedOffsetCacheRecord): void {
    this.assertOpen();
    this.db
      .prepare(
        `INSERT INTO local_offset_cache (
          agent_id, provider, source_path, file_identity_json, full_identity_json, offsets_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(agent_id) DO UPDATE SET
          provider = excluded.provider,
          source_path = excluded.source_path,
          file_identity_json = excluded.file_identity_json,
          full_identity_json = excluded.full_identity_json,
          offsets_json = excluded.offsets_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.agentId,
        record.provider,
        record.sourcePath,
        JSON.stringify(record.fileIdentity),
        record.fullIdentity ? JSON.stringify(record.fullIdentity) : null,
        JSON.stringify(record.offsets),
        record.updatedAt,
      );
  }

  clearOffsetCache(agentId: string): void {
    this.assertOpen();
    this.db.prepare("DELETE FROM local_offset_cache WHERE agent_id = ?").run(agentId);
  }

  clearInsightsMeta(agentId: string): void {
    this.assertOpen();
    this.db.prepare("DELETE FROM agent_insights_meta WHERE agent_id = ?").run(agentId);
  }

  listTurns(agentId: string): PersistedTurnRecord[] {
    this.assertOpen();
    const rows = this.db
      .prepare("SELECT payload_json FROM turn_records WHERE agent_id = ? ORDER BY turn_index ASC, rowid ASC")
      .all(agentId) as Array<{ payload_json?: unknown }>;
    const turns: PersistedTurnRecord[] = [];
    for (const row of rows) {
      const parsed = parseJsonOr<PersistedTurnRecord | null>(row.payload_json, null);
      if (parsed && typeof parsed.turnKey === "string") {
        turns.push({
          ...parsed,
          model: sanitizeModelIdentifier(parsed.model),
          provider: parsed.provider ? sanitizeModelIdentifier(parsed.provider) : null,
        });
      }
    }
    return turns;
  }

  saveAgentRecord(record: PersistedAgentRecord): void {
    this.assertOpen();
    this.db
      .prepare(
        `INSERT INTO agent_records (
          agent_id, provider, model, thinking_option_id, status, last_epoch,
          counts_json, latest_usage_json, usage_baseline_json, session_metrics_json,
          canonical_tools_json, partial, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(agent_id) DO UPDATE SET
          provider = excluded.provider,
          model = excluded.model,
          thinking_option_id = excluded.thinking_option_id,
          status = excluded.status,
          last_epoch = excluded.last_epoch,
          counts_json = excluded.counts_json,
          latest_usage_json = excluded.latest_usage_json,
          usage_baseline_json = excluded.usage_baseline_json,
          session_metrics_json = excluded.session_metrics_json,
          canonical_tools_json = excluded.canonical_tools_json,
          partial = excluded.partial,
          updated_at = excluded.updated_at`,
      )
      .run(
        record.agentId,
        sanitizeModelIdentifier(record.agentMeta.provider),
        sanitizeModelIdentifier(record.agentMeta.model),
        sanitizeModelIdentifier(record.agentMeta.thinkingOptionId),
        sanitizeModelIdentifier(record.agentMeta.status),
        record.lastEpoch,
        JSON.stringify(record.counts),
        record.latestUsage ? JSON.stringify(record.latestUsage) : null,
        JSON.stringify(record.usageBaseline),
        JSON.stringify(sanitizePersistedSessionMetrics(record.sessionMetrics)),
        JSON.stringify(record.canonicalToolsByName),
        record.partial ? 1 : 0,
        record.updatedAt,
      );
  }

  private writeTurnRow(agentId: string, turn: PersistedTurnRecord): void {
    const cleanTurn: PersistedTurnRecord = {
      ...turn,
      model: sanitizeModelIdentifier(turn.model),
      provider: turn.provider ? sanitizeModelIdentifier(turn.provider) : null,
    };
    this.db
      .prepare(
        `INSERT INTO turn_records (
          agent_id, turn_key, turn_index, epoch, seq_start, seq_end, turn_id, user_message_key, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(agent_id, turn_key) DO UPDATE SET
          turn_index = excluded.turn_index,
          epoch = excluded.epoch,
          seq_start = excluded.seq_start,
          seq_end = excluded.seq_end,
          turn_id = excluded.turn_id,
          user_message_key = excluded.user_message_key,
          payload_json = excluded.payload_json`,
      )
      .run(
        agentId,
        cleanTurn.turnKey,
        cleanTurn.turnIndex,
        cleanTurn.epoch,
        cleanTurn.seqStart,
        cleanTurn.seqEnd,
        cleanTurn.turnId,
        cleanTurn.userMessageKey,
        JSON.stringify(cleanTurn),
      );
  }

  private findMatchingTurnIndex(existing: readonly PersistedTurnRecord[], incoming: PersistedTurnRecord, matched: ReadonlySet<number>): number {
    for (let i = 0; i < existing.length; i += 1) {
      if (!matched.has(i) && existing[i]?.turnKey === incoming.turnKey) return i;
    }
    if (incoming.turnId) {
      for (let i = 0; i < existing.length; i += 1) {
        if (!matched.has(i) && existing[i]?.turnId === incoming.turnId) return i;
      }
    }
    if (incoming.userMessageKey) {
      for (let i = 0; i < existing.length; i += 1) {
        if (!matched.has(i) && existing[i]?.userMessageKey === incoming.userMessageKey) return i;
      }
    }
    if (incoming.tools.length > 0) {
      const incomingIds = new Set(incoming.tools.map((t) => t.callId));
      for (let i = 0; i < existing.length; i += 1) {
        if (!matched.has(i) && existing[i]?.tools.some((t) => incomingIds.has(t.callId))) return i;
      }
    }
    if (incoming.epoch && incoming.seqStart !== null && incoming.seqEnd !== null) {
      for (let i = 0; i < existing.length; i += 1) {
        const candidate = existing[i];
        if (
          candidate &&
          !matched.has(i) &&
          candidate.epoch === incoming.epoch &&
          candidate.seqStart !== null &&
          candidate.seqEnd !== null &&
          candidate.seqStart <= incoming.seqEnd &&
          candidate.seqEnd >= incoming.seqStart
        ) {
          return i;
        }
      }
    }
    return -1;
  }

  upsertTurn(agentId: string, incoming: PersistedTurnRecord): PersistedTurnRecord[] {
    return this.runInTransaction(() => {
      const existing = this.listTurns(agentId);
      const matchIdx = this.findMatchingTurnIndex(existing, incoming, new Set());
      const prev = matchIdx >= 0 ? existing[matchIdx] : undefined;
      if (prev) {
        const merged = mergeTurnRecords(prev, {
          ...incoming,
          turnIndex: incoming.turnIndex > 0 ? incoming.turnIndex : prev.turnIndex,
        });
        if (merged.turnKey !== prev.turnKey) {
          this.db.prepare("DELETE FROM turn_records WHERE agent_id = ? AND turn_key = ?").run(agentId, prev.turnKey);
        }
        this.writeTurnRow(agentId, merged);
      } else {
        const maxIndex = existing.reduce((max, item) => Math.max(max, item.turnIndex), 0);
        const withIndex: PersistedTurnRecord = {
          ...incoming,
          turnIndex: incoming.turnIndex > 0 ? incoming.turnIndex : maxIndex + 1,
        };
        this.writeTurnRow(agentId, withIndex);
      }
      return this.listTurns(agentId);
    });
  }

  /**
   * Applies same-epoch half-open [retireFromSeq, seq) retirements idempotently.
   * Rows from other epochs or newer branches (seqStart >= seq) are never touched.
   */
  applyRetirements(agentId: string, epoch: string, retirements: readonly TimelineRetirement[]): PersistedTurnRecord[] {
    return this.runInTransaction(() => {
      for (const r of retirements) {
        if (!Number.isFinite(r.retireFromSeq) || !Number.isFinite(r.seq) || r.seq <= r.retireFromSeq) continue;
        this.db
          .prepare(
            `DELETE FROM turn_records
             WHERE agent_id = ? AND epoch = ? AND seq_start IS NOT NULL AND seq_start < ? AND COALESCE(seq_end, seq_start) >= ?`,
          )
          .run(agentId, epoch, r.seq, r.retireFromSeq);
      }
      return this.listTurns(agentId);
    });
  }

  /**
   * Reconciles a canonical history page projection with persisted turns:
   * 1. Applies same-epoch [retireFromSeq, seq) retirements BEFORE entry merge.
   * 2. Matches & fuses turns using 5-tier stable identity without ever dropping prior observed timings.
   * 3. Replaces unmatched prior-epoch pure-native rows (preventing duplication across repeated replacements).
   * 4. Preserves unmatched prior-epoch observed/fused rows untouched, avoids double-counting, and marks partial.
   */
  reconcileCanonicalTurns(
    agentId: string,
    epoch: string,
    canonicalTurns: readonly PersistedTurnRecord[],
    retirements: readonly TimelineRetirement[],
  ): ReconcileResult {
    return this.runInTransaction(() => {
      for (const r of retirements) {
        if (!Number.isFinite(r.retireFromSeq) || !Number.isFinite(r.seq) || r.seq <= r.retireFromSeq) continue;
        this.db
          .prepare(
            `DELETE FROM turn_records
             WHERE agent_id = ? AND epoch = ? AND seq_start IS NOT NULL AND seq_start < ? AND COALESCE(seq_end, seq_start) >= ?`,
          )
          .run(agentId, epoch, r.seq, r.retireFromSeq);
      }

      const existing = this.listTurns(agentId);
      const matchedExisting = new Set<number>();
      let unmatchedCrossEpoch = false;

      const priorObservedIndices = new Set<number>();
      const priorPureNativeIndices = new Set<number>();
      for (let i = 0; i < existing.length; i += 1) {
        const row = existing[i];
        if (!row || row.epoch === null || row.epoch === epoch) continue;
        if (row.source === "observed" || row.source === "fused") {
          priorObservedIndices.add(i);
        } else if (row.source === "native") {
          priorPureNativeIndices.add(i);
        }
      }

      const unmatchedCanonical: PersistedTurnRecord[] = [];
      for (const incoming of canonicalTurns) {
        const idx = this.findMatchingTurnIndex(existing, incoming, matchedExisting);
        const prev = idx >= 0 ? existing[idx] : undefined;
        if (prev) {
          matchedExisting.add(idx);
          const merged = mergeTurnRecords(prev, incoming);
          if (merged.turnKey !== prev.turnKey) {
            this.db.prepare("DELETE FROM turn_records WHERE agent_id = ? AND turn_key = ?").run(agentId, prev.turnKey);
          }
          this.writeTurnRow(agentId, merged);
        } else {
          unmatchedCanonical.push(incoming);
        }
      }

      const remainingPriorObserved: PersistedTurnRecord[] = [];
      for (const idx of priorObservedIndices) {
        const row = existing[idx];
        if (row && !matchedExisting.has(idx)) remainingPriorObserved.push(row);
      }

      if (remainingPriorObserved.length > 0) {
        unmatchedCrossEpoch = true;
      }

      const occupiedObservedIndices = new Set(remainingPriorObserved.map((row) => row.turnIndex));
      const canonicalToWrite = unmatchedCanonical.filter(
        (incoming) => !occupiedObservedIndices.has(incoming.turnIndex),
      );
      const writtenIndices = new Set(canonicalToWrite.map((row) => row.turnIndex));

      // Remove prior-epoch pure-native rows only when rebuilt/replaced by the new epoch (or no conflicting observed shadow)
      for (const idx of priorPureNativeIndices) {
        const row = existing[idx];
        if (!row || matchedExisting.has(idx)) continue;
        if (writtenIndices.has(row.turnIndex) || remainingPriorObserved.length === 0 || !occupiedObservedIndices.has(row.turnIndex)) {
          this.db.prepare("DELETE FROM turn_records WHERE agent_id = ? AND turn_key = ?").run(agentId, row.turnKey);
        }
      }

      for (const incoming of canonicalToWrite) {
        this.writeTurnRow(agentId, incoming);
      }

      return {
        turns: this.listTurns(agentId),
        unmatchedCrossEpoch,
      };
    });
  }

  resetAgent(agentId: string, now: number): void {
    this.runInTransaction(() => {
      this.db.prepare("DELETE FROM turn_records WHERE agent_id = ?").run(agentId);
      this.db.prepare("DELETE FROM agent_insights_meta WHERE agent_id = ?").run(agentId);
      this.db.prepare("DELETE FROM local_offset_cache WHERE agent_id = ?").run(agentId);
      this.db
        .prepare(
          `UPDATE agent_records
           SET counts_json = ?, usage_baseline_json = ?, canonical_tools_json = ?, partial = 0, updated_at = ?
           WHERE agent_id = ?`,
        )
        .run(JSON.stringify(DEFAULT_COUNTS), JSON.stringify(emptyUsageBaseline()), "{}", now, agentId);
    });
  }
}
