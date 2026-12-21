import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import type { AgentStatus, ContentKind } from "../shared/contracts";
import type { SearchableChunk } from "../shared/query-language";

const INDEX_SCHEMA_VERSION = "2";
const FTS_NORM_MARKER = "js-lower-cs1";
const DEFAULT_INITIAL_MIGRATION_BUDGET_MS = 40;
const DEFAULT_STEP_MIGRATION_BUDGET_MS = 25;
const DEFAULT_STEP_MIGRATION_MAX_ROWS = 500;
const MIGRATION_FETCH_CHUNK_SIZE = 64;
// Only allow synchronous constructor migration/finalization on small DBs (<= ~16 MiB at 4 KiB pages)
// so large or resumed DBs never execute bulk page reclamation synchronously on startup.
const SMALL_DB_PAGE_COUNT_THRESHOLD = 4096;
const MIGRATION_META_KEYS = [
  "migration_kind",
  "migration_cursor",
  "migration_min_id",
  "migration_max_id",
] as const;

export type MigrationKind = "v1_to_v2" | "rebuild_trigram_fts";

export interface SearchIndexStoreOptions {
  /**
   * Maximum synchronous time budget (ms) spent migrating legacy data inside the constructor.
   * Small databases finish immediately on open; multi-GB databases commit their first slice
   * and hand off remaining batches to `stepMigration()`. Pass `0` to defer all row migration.
   */
  initialMigrationBudgetMs?: number;
  /** Maximum raw source rows processed during the constructor's initial slice. */
  initialMigrationMaxRows?: number;
}

export interface StepMigrationOptions {
  budgetMs?: number;
  maxRows?: number;
}

export interface MigrationStepResult {
  done: boolean;
  processedRows: number;
  migratedRows: number;
  progress: number;
}

interface PendingMigrationState {
  kind: MigrationKind;
  cursor: number;
  minId: number;
  maxId: number;
}

export interface ConversationMetadataRow {
  agentId: string;
  shortId: string;
  workspaceId: string | null;
  workspaceName: string | null;
  projectKey: string | null;
  projectName: string | null;
  title: string;
  branch: string | null;
  cwd: string;
  provider: string;
  model: string | null;
  status: AgentStatus;
  archived: boolean;
  archivedAt: string | null;
  background: boolean;
  requiresAttention: boolean;
  attentionReason: string | null;
  labels: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  lastUserMessageAt: string | null;
}

export interface StoredConversationRow extends ConversationMetadataRow {
  timelineEpoch: string | null;
  timelineIndexedUpdatedAt: string | null;
  contentIndexed: boolean;
}

export interface IndexStoreStats {
  totalConversations: number;
  indexedConversations: number;
  pendingConversations: number;
  archivedConversations: number;
  totalChunks: number;
}

export interface HydratedChunk extends SearchableChunk {
  id: number;
}

export type AgentChunkKindMap = Map<string, Map<number, ContentKind>>;

export function resolveIndexDbPath(): string {
  let home = process.env.PASEO_HOME ?? "~/.paseo";
  if (home === "~") home = homedir();
  else if (home.startsWith("~/")) home = join(homedir(), home.slice(2));
  return join(resolve(home), "zeonest", "full-search", "index.sqlite");
}

function escapeFtsTerm(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

/**
 * Characters proven to be indivisible non-separator tokens in SQLite FTS5
 * `unicode61 remove_diacritics 0 tokenchars _`:
 * ASCII [0-9a-z_], CJK Unified Ideographs / Ext A, Hiragana letters (0x3041-0x3096),
 * Katakana letters & prolonged sound mark (0x30a1-0x30fa, 0x30fc; explicitly excluding
 * separators like 0x3099-0x309c, 0x30a0, and Katakana Middle Dot U+30FB), and Hangul.
 */
function isBigramWordCode(code: number): boolean {
  if (code >= 0x30 && code <= 0x39) return true; // 0-9
  if (code >= 0x61 && code <= 0x7a) return true; // a-z
  if (code === 0x5f) return true; // _
  if (code >= 0x4e00 && code <= 0x9fff) return true; // CJK Unified Ideographs
  if (code >= 0x3400 && code <= 0x4dbf) return true; // CJK Extension A
  if (code >= 0x3041 && code <= 0x3096) return true; // Hiragana letters
  if ((code >= 0x30a1 && code <= 0x30fa) || code === 0x30fc) return true; // Katakana letters + ー
  if (code >= 0xac00 && code <= 0xd7af) return true; // Hangul Syllables
  return false;
}

export function canUseBigramIndex(term: string): boolean {
  const lower = term.toLowerCase();
  if (lower.length !== 2) return false;
  return isBigramWordCode(lower.charCodeAt(0)) && isBigramWordCode(lower.charCodeAt(1));
}

export function extractUniqueBigrams(text: string): string {
  if (text.length < 2) return "";
  const lower = text.toLowerCase();
  const seen = new Set<string>();
  for (let i = 0; i < lower.length - 1; i++) {
    if (isBigramWordCode(lower.charCodeAt(i)) && isBigramWordCode(lower.charCodeAt(i + 1))) {
      seen.add(lower.slice(i, i + 2));
    }
  }
  return seen.size > 0 ? [...seen].join(" ") : "";
}

function buildChunkBigrams(label: string, text: string): string {
  const labelBi = extractUniqueBigrams(label);
  const textBi = extractUniqueBigrams(text);
  if (!labelBi) return textBi;
  if (!textBi) return labelBi;
  return `${labelBi} ${textBi}`;
}

function parseLabels(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const result: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string") result[k] = v;
      }
      return result;
    }
  } catch {
    // Ignore malformed JSON
  }
  return {};
}

function mapDbConversation(row: Record<string, unknown>): StoredConversationRow {
  return {
    agentId: String(row.agent_id),
    shortId: String(row.short_id),
    workspaceId: typeof row.workspace_id === "string" ? row.workspace_id : null,
    workspaceName: typeof row.workspace_name === "string" ? row.workspace_name : null,
    projectKey: typeof row.project_key === "string" ? row.project_key : null,
    projectName: typeof row.project_name === "string" ? row.project_name : null,
    title: String(row.title),
    branch: typeof row.branch === "string" ? row.branch : null,
    cwd: String(row.cwd),
    provider: String(row.provider),
    model: typeof row.model === "string" ? row.model : null,
    status: String(row.status) as AgentStatus,
    archived: Number(row.archived) === 1,
    archivedAt: typeof row.archived_at === "string" ? row.archived_at : null,
    background: Number(row.background) === 1,
    requiresAttention: Number(row.requires_attention) === 1,
    attentionReason: typeof row.attention_reason === "string" ? row.attention_reason : null,
    labels: parseLabels(String(row.labels_json ?? "{}")),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    lastActivityAt: String(row.last_activity_at),
    lastUserMessageAt: typeof row.last_user_message_at === "string" ? row.last_user_message_at : null,
    timelineEpoch: typeof row.timeline_epoch === "string" ? row.timeline_epoch : null,
    timelineIndexedUpdatedAt:
      typeof row.timeline_indexed_updated_at === "string" ? row.timeline_indexed_updated_at : null,
    contentIndexed: Number(row.content_indexed) === 1,
  };
}

function addChunkRefRow(map: AgentChunkKindMap, agentId: string, chunkId: number, kind: ContentKind): void {
  let byChunk = map.get(agentId);
  if (!byChunk) {
    byChunk = new Map<number, ContentKind>();
    map.set(agentId, byChunk);
  }
  byChunk.set(chunkId, kind);
}

const REQUIRED_V1_CHUNK_COLS = ["id", "agent_id", "seq", "kind", "label", "text", "timestamp"] as const;
const REQUIRED_V2_TABLES = ["conversations", "chunks", "chunk_bodies", "chunks_fts", "chunks_bigram_fts"] as const;

export class SearchIndexStore {
  private db: DatabaseSync;
  private closed = false;
  private revision = 0;
  private conversationsCache: StoredConversationRow[] | null = null;
  private conversationsByIdCache: Map<string, StoredConversationRow> | null = null;
  private statsCache: IndexStoreStats | null = null;
  private pendingMigration: PendingMigrationState | null = null;

  constructor(
    readonly dbPath: string = resolveIndexDbPath(),
    options: SearchIndexStoreOptions = {},
  ) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    const initialBudgetMs = Math.max(0, options.initialMigrationBudgetMs ?? DEFAULT_INITIAL_MIGRATION_BUDGET_MS);
    const initialMaxRows = Math.max(
      0,
      Math.floor(options.initialMigrationMaxRows ?? DEFAULT_STEP_MIGRATION_MAX_ROWS),
    );
    this.initSchema(initialBudgetMs, initialMaxRows);
  }

  hasPendingMigration(): boolean {
    return this.pendingMigration !== null;
  }

  getMigrationProgress(): number {
    if (!this.pendingMigration) return 1;
    const { cursor, minId, maxId } = this.pendingMigration;
    if (maxId <= minId) return cursor >= maxId ? 0.99 : 0;
    if (cursor < minId) return 0;
    return Math.max(0, Math.min(0.99, (cursor - minId) / (maxId - minId)));
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("搜索索引库已关闭。");
  }

  private invalidateCaches(): void {
    this.revision++;
    this.conversationsCache = null;
    this.conversationsByIdCache = null;
    this.statsCache = null;
  }

  getRevision(): number {
    return this.revision;
  }

  private prepareMutation(sql: string) {
    // FTS5 shadow-table tombstones/merges can leave SQLite's connection-wide last_insert_rowid
    // at a 64-bit internal key > Number.MAX_SAFE_INTEGER, which makes node:sqlite .run() throw
    // ERR_OUT_OF_RANGE unless readBigInts is enabled on mutations.
    const stmt = this.db.prepare(sql);
    stmt.setReadBigInts(true);
    return stmt;
  }

  private createV2ContentTables(): void {
    this.db.exec(`
      CREATE TABLE chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL REFERENCES conversations(agent_id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        timestamp TEXT
      );

      CREATE INDEX idx_chunks_agent_kind ON chunks(agent_id, kind, seq);
      CREATE INDEX idx_chunks_kind_agent ON chunks(kind, agent_id);

      CREATE TABLE chunk_bodies (
        chunk_id INTEGER PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
        text TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE chunks_fts USING fts5(
        label,
        text,
        content='',
        contentless_delete=1,
        tokenize='trigram case_sensitive 1'
      );

      CREATE VIRTUAL TABLE chunks_bigram_fts USING fts5(
        bigrams,
        content='',
        contentless_delete=1,
        detail=none,
        tokenize='unicode61 remove_diacritics 0 tokenchars _'
      );
    `);
  }

  private hasValidV2Schema(): boolean {
    const rows = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name?: string }>;
    const existing = new Set(rows.map((r) => String(r.name ?? "")));
    return REQUIRED_V2_TABLES.every((t) => existing.has(t));
  }

  private hasMigratableLegacyV1Schema(): boolean {
    const convCols = this.db.prepare("PRAGMA table_info(conversations)").all() as Array<{ name?: string }>;
    if (!convCols.some((c) => c.name === "agent_id")) return false;
    const chunkCols = new Set(
      (this.db.prepare("PRAGMA table_info(chunks)").all() as Array<{ name?: string }>).map((c) =>
        String(c.name ?? ""),
      ),
    );
    return REQUIRED_V1_CHUNK_COLS.every((col) => chunkCols.has(col));
  }

  private hasTable(tableName: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName) as { ok?: number } | undefined;
    return row?.ok === 1;
  }

  private getPageCount(): number {
    const row = this.db.prepare("PRAGMA page_count").get() as { page_count?: number } | undefined;
    return Number(row?.page_count ?? 0);
  }

  /**
   * Separate single-endpoint PK lookups so SQLite always uses O(log N) B-tree seek
   * (combined SELECT MIN(id), MAX(id) disables SQLite's MIN/MAX index optimization).
   */
  private readTableIdBounds(tableName: "chunks_v1_legacy" | "chunks"): { minId: number; maxId: number } | null {
    const minRow = this.db
      .prepare(`SELECT id FROM ${tableName} ORDER BY id ASC LIMIT 1`)
      .get() as { id?: number } | undefined;
    if (typeof minRow?.id !== "number") return null;
    const maxRow = this.db
      .prepare(`SELECT id FROM ${tableName} ORDER BY id DESC LIMIT 1`)
      .get() as { id?: number } | undefined;
    if (typeof maxRow?.id !== "number") return null;
    return { minId: minRow.id, maxId: maxRow.id };
  }

  private clearMigrationMetaInTx(): void {
    this.prepareMutation(
      `DELETE FROM schema_meta WHERE key IN (${MIGRATION_META_KEYS.map(() => "?").join(", ")})`,
    ).run(...MIGRATION_META_KEYS);
  }

  private writeMigrationMetaInTx(state: PendingMigrationState): void {
    const upsert = this.prepareMutation("INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)");
    upsert.run("migration_kind", state.kind);
    upsert.run("migration_cursor", String(state.cursor));
    upsert.run("migration_min_id", String(state.minId));
    upsert.run("migration_max_id", String(state.maxId));
  }

  private readPersistedMigrationState(): PendingMigrationState | null {
    const rows = this.db
      .prepare(
        `SELECT key, value FROM schema_meta WHERE key IN (${MIGRATION_META_KEYS.map(() => "?").join(", ")})`,
      )
      .all(...MIGRATION_META_KEYS) as Array<{ key?: string; value?: string }>;
    if (!rows.length) return null;
    const map = new Map<string, string>();
    for (const row of rows) {
      if (typeof row.key === "string" && typeof row.value === "string") map.set(row.key, row.value);
    }
    const kind = map.get("migration_kind");
    if (kind !== "v1_to_v2" && kind !== "rebuild_trigram_fts") return null;
    const cursor = Number(map.get("migration_cursor"));
    const minId = Number(map.get("migration_min_id"));
    const maxId = Number(map.get("migration_max_id"));
    if (!Number.isSafeInteger(cursor) || !Number.isSafeInteger(minId) || !Number.isSafeInteger(maxId)) {
      return null;
    }
    if (!this.hasValidV2Schema()) return null;
    if (kind === "v1_to_v2") {
      if (!this.hasTable("chunks_v1_legacy")) return null;
      this.db.exec("CREATE TABLE IF NOT EXISTS migration_superseded_agents (agent_id TEXT PRIMARY KEY);");
    }
    return { kind, cursor, minId, maxId };
  }

  private prepareV1ToV2Migration(): void {
    const hasLegacyFts = this.hasTable("chunks_fts");
    this.db.exec("BEGIN");
    try {
      this.db.exec(`
        DROP TRIGGER IF EXISTS chunks_ai;
        DROP TRIGGER IF EXISTS chunks_ad;
        DROP TRIGGER IF EXISTS chunks_au;
        DROP TABLE IF EXISTS chunks_fts_legacy;
        DROP TABLE IF EXISTS chunks_bigram_fts;
        DROP TABLE IF EXISTS chunk_bodies;
        DROP TABLE IF EXISTS migration_superseded_agents;
        DROP INDEX IF EXISTS idx_chunks_agent_kind;
        DROP INDEX IF EXISTS idx_chunks_kind_agent;
      `);
      // Rename old FTS5 table in O(1) metadata time; defer bulk page reclamation to background stepMigration().
      if (hasLegacyFts) {
        this.db.exec("ALTER TABLE chunks_fts RENAME TO chunks_fts_legacy;");
      }
      this.db.exec("ALTER TABLE chunks RENAME TO chunks_v1_legacy;");

      this.createV2ContentTables();
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_conversations_activity ON conversations(last_activity_at DESC);");
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_conversations_archived ON conversations(archived);");
      this.db.exec("CREATE TABLE migration_superseded_agents (agent_id TEXT PRIMARY KEY);");

      const bounds = this.readTableIdBounds("chunks_v1_legacy");

      this.prepareMutation("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', ?)").run(
        INDEX_SCHEMA_VERSION,
      );
      this.prepareMutation("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('fts_norm', ?)").run(
        FTS_NORM_MARKER,
      );

      if (bounds) {
        const state: PendingMigrationState = {
          kind: "v1_to_v2",
          cursor: 0,
          minId: bounds.minId,
          maxId: bounds.maxId,
        };
        this.writeMigrationMetaInTx(state);
        this.db.exec("COMMIT");
        this.pendingMigration = state;
      } else {
        this.db.exec("DROP TABLE chunks_v1_legacy;");
        this.db.exec("DROP TABLE IF EXISTS chunks_fts_legacy;");
        this.db.exec("DROP TABLE migration_superseded_agents;");
        this.clearMigrationMetaInTx();
        this.db.exec("COMMIT");
        this.pendingMigration = null;
      }
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private prepareTrigramRebuild(): void {
    const hasLegacyFts = this.hasTable("chunks_fts");
    this.db.exec("BEGIN");
    try {
      this.db.exec("DROP TABLE IF EXISTS chunks_fts_legacy;");
      if (hasLegacyFts) {
        this.db.exec("ALTER TABLE chunks_fts RENAME TO chunks_fts_legacy;");
      }
      this.db.exec(`
        CREATE VIRTUAL TABLE chunks_fts USING fts5(
          label,
          text,
          content='',
          contentless_delete=1,
          tokenize='trigram case_sensitive 1'
        );
      `);
      const bounds = this.readTableIdBounds("chunks");

      if (bounds) {
        const state: PendingMigrationState = {
          kind: "rebuild_trigram_fts",
          cursor: 0,
          minId: bounds.minId,
          maxId: bounds.maxId,
        };
        this.writeMigrationMetaInTx(state);
        this.db.exec("COMMIT");
        this.pendingMigration = state;
      } else {
        this.db.exec("DROP TABLE IF EXISTS chunks_fts_legacy;");
        this.prepareMutation("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('fts_norm', ?)").run(
          FTS_NORM_MARKER,
        );
        this.clearMigrationMetaInTx();
        this.db.exec("COMMIT");
        this.pendingMigration = null;
      }
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  stepMigration(options: StepMigrationOptions = {}): MigrationStepResult {
    this.assertOpen();
    if (!this.pendingMigration) {
      return { done: true, processedRows: 0, migratedRows: 0, progress: 1 };
    }

    const budgetMs = Math.max(0, options.budgetMs ?? DEFAULT_STEP_MIGRATION_BUDGET_MS);
    const maxRows = Math.max(1, Math.floor(options.maxRows ?? DEFAULT_STEP_MIGRATION_MAX_ROWS));
    const startedAt = performance.now();

    // Reclaim deferred legacy FTS5 pages early in the background so freed pages can be reused by new indexes.
    if (this.hasTable("chunks_fts_legacy")) {
      this.db.exec("BEGIN");
      try {
        this.db.exec("DROP TABLE IF EXISTS chunks_fts_legacy;");
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
      if (performance.now() - startedAt >= budgetMs && budgetMs > 0) {
        return {
          done: false,
          processedRows: 0,
          migratedRows: 0,
          progress: this.getMigrationProgress(),
        };
      }
    }

    const state = this.pendingMigration;
    const startCursor = state.cursor;
    let cursor = state.cursor;
    let processedRows = 0;
    let migratedRows = 0;
    let exhausted = false;

    this.db.exec("BEGIN");
    try {
      if (state.kind === "v1_to_v2") {
        const selectBatch = this.db.prepare(
          `SELECT id, agent_id, seq, kind, label, text, timestamp
           FROM chunks_v1_legacy
           WHERE id > ?
           ORDER BY id ASC
           LIMIT ?`,
        );
        const checkAgentValid = this.db.prepare(
          `SELECT 1 AS ok
           FROM conversations c
           WHERE c.agent_id = ?
             AND NOT EXISTS (SELECT 1 FROM migration_superseded_agents s WHERE s.agent_id = c.agent_id)`,
        );
        const insertMeta = this.prepareMutation(
          "INSERT INTO chunks (agent_id, seq, kind, label, timestamp) VALUES (?, ?, ?, ?, ?)",
        );
        const insertBody = this.prepareMutation("INSERT INTO chunk_bodies (chunk_id, text) VALUES (?, ?)");
        const insertFts = this.prepareMutation("INSERT INTO chunks_fts (rowid, label, text) VALUES (?, ?, ?)");
        const insertBigram = this.prepareMutation("INSERT INTO chunks_bigram_fts (rowid, bigrams) VALUES (?, ?)");
        const agentValidityCache = new Map<string, boolean>();

        while (processedRows < maxRows) {
          const remaining = maxRows - processedRows;
          const batchCap = Math.min(MIGRATION_FETCH_CHUNK_SIZE, remaining);
          // Peek +1 raw row on the primary key B-tree so source exhaustion is detected without an extra round-trip.
          const fetched = selectBatch.all(cursor, batchCap + 1) as Array<Record<string, unknown>>;
          if (fetched.length === 0) {
            exhausted = true;
            break;
          }
          const hasMoreAfterFetched = fetched.length > batchCap;
          const rows = hasMoreAfterFetched ? fetched.slice(0, batchCap) : fetched;
          let stoppedEarly = false;

          for (let i = 0; i < rows.length; i++) {
            const row = rows[i]!;
            const rowId = Number(row.id);
            cursor = rowId;
            processedRows++;

            const agentId = String(row.agent_id);
            let isValid = agentValidityCache.get(agentId);
            if (isValid === undefined) {
              const found = checkAgentValid.get(agentId) as { ok?: number } | undefined;
              isValid = found?.ok === 1;
              agentValidityCache.set(agentId, isValid);
            }

            if (isValid) {
              const seq = Number(row.seq);
              const kind = String(row.kind);
              const label = String(row.label);
              const text = String(row.text ?? "");
              const timestamp = typeof row.timestamp === "string" ? row.timestamp : null;

              const res = insertMeta.run(agentId, seq, kind, label, timestamp);
              const newId = Number(res.lastInsertRowid);
              insertBody.run(newId, text);
              insertFts.run(newId, label.toLowerCase(), text.toLowerCase());
              const bigrams = buildChunkBigrams(label, text);
              if (bigrams) insertBigram.run(newId, bigrams);
              migratedRows++;
            }

            const isLastInBatch = i === rows.length - 1;
            if (processedRows >= maxRows || performance.now() - startedAt >= budgetMs) {
              if (!isLastInBatch) stoppedEarly = true;
              break;
            }
          }

          if (!stoppedEarly && !hasMoreAfterFetched) {
            exhausted = true;
            break;
          }
          if (stoppedEarly || performance.now() - startedAt >= budgetMs) {
            break;
          }
        }

        // Incrementally prune migrated/skipped legacy rows in the same atomic transaction
        // so pages are reused continuously and final DROP TABLE chunks_v1_legacy is O(1).
        if (cursor > startCursor) {
          this.prepareMutation("DELETE FROM chunks_v1_legacy WHERE id > ? AND id <= ?").run(startCursor, cursor);
        }

        if (exhausted) {
          this.db.exec("DROP TABLE IF EXISTS chunks_v1_legacy;");
          this.db.exec("DROP TABLE IF EXISTS migration_superseded_agents;");
          this.clearMigrationMetaInTx();
        } else {
          this.prepareMutation("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('migration_cursor', ?)").run(
            String(cursor),
          );
        }
      } else {
        const selectBatch = this.db.prepare(
          `SELECT c.id, c.label, b.text
           FROM chunks c
           JOIN chunk_bodies b ON b.chunk_id = c.id
           WHERE c.id > ? AND c.id <= ?
           ORDER BY c.id ASC
           LIMIT ?`,
        );
        const insertFts = this.prepareMutation("INSERT INTO chunks_fts (rowid, label, text) VALUES (?, ?, ?)");

        while (processedRows < maxRows) {
          const remaining = maxRows - processedRows;
          const batchCap = Math.min(MIGRATION_FETCH_CHUNK_SIZE, remaining);
          const fetched = selectBatch.all(cursor, state.maxId, batchCap + 1) as Array<Record<string, unknown>>;
          if (fetched.length === 0) {
            exhausted = true;
            break;
          }
          const hasMoreAfterFetched = fetched.length > batchCap;
          const rows = hasMoreAfterFetched ? fetched.slice(0, batchCap) : fetched;
          let stoppedEarly = false;

          for (let i = 0; i < rows.length; i++) {
            const row = rows[i]!;
            const rowId = Number(row.id);
            cursor = rowId;
            processedRows++;
            insertFts.run(rowId, String(row.label ?? "").toLowerCase(), String(row.text ?? "").toLowerCase());
            migratedRows++;

            const isLastInBatch = i === rows.length - 1;
            if (processedRows >= maxRows || performance.now() - startedAt >= budgetMs) {
              if (!isLastInBatch) stoppedEarly = true;
              break;
            }
          }

          if (!stoppedEarly && !hasMoreAfterFetched) {
            exhausted = true;
            break;
          }
          if (stoppedEarly || performance.now() - startedAt >= budgetMs) {
            break;
          }
        }

        if (exhausted) {
          this.prepareMutation("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('fts_norm', ?)").run(
            FTS_NORM_MARKER,
          );
          this.clearMigrationMetaInTx();
        } else {
          this.prepareMutation("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('migration_cursor', ?)").run(
            String(cursor),
          );
        }
      }

      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    if (exhausted) {
      this.pendingMigration = null;
      this.invalidateCaches();
      return { done: true, processedRows, migratedRows, progress: 1 };
    }

    state.cursor = cursor;
    // Update cached chunk count in O(1) without forcing repeated full-table recounts during background progress ticks.
    if (migratedRows > 0 && state.kind === "v1_to_v2" && this.statsCache) {
      this.statsCache = {
        ...this.statsCache,
        totalChunks: this.statsCache.totalChunks + migratedRows,
      };
    }
    return {
      done: false,
      processedRows,
      migratedRows,
      progress: this.getMigrationProgress(),
    };
  }

  private createFreshV2Schema(): void {
    this.db.exec("BEGIN");
    try {
      this.db.exec(`
        DROP TRIGGER IF EXISTS chunks_ai;
        DROP TRIGGER IF EXISTS chunks_ad;
        DROP TRIGGER IF EXISTS chunks_au;
        DROP TABLE IF EXISTS chunks_fts;
        DROP TABLE IF EXISTS chunks_fts_legacy;
        DROP TABLE IF EXISTS chunks_bigram_fts;
        DROP TABLE IF EXISTS chunk_bodies;
        DROP TABLE IF EXISTS chunks;
        DROP TABLE IF EXISTS chunks_v1_legacy;
        DROP TABLE IF EXISTS migration_superseded_agents;
        DROP TABLE IF EXISTS conversations;

        CREATE TABLE conversations (
          agent_id TEXT PRIMARY KEY,
          short_id TEXT NOT NULL,
          workspace_id TEXT,
          workspace_name TEXT,
          project_key TEXT,
          project_name TEXT,
          title TEXT NOT NULL,
          branch TEXT,
          cwd TEXT NOT NULL,
          provider TEXT NOT NULL,
          model TEXT,
          status TEXT NOT NULL,
          archived INTEGER NOT NULL DEFAULT 0,
          archived_at TEXT,
          background INTEGER NOT NULL DEFAULT 0,
          requires_attention INTEGER NOT NULL DEFAULT 0,
          attention_reason TEXT,
          labels_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_activity_at TEXT NOT NULL,
          last_user_message_at TEXT,
          timeline_epoch TEXT,
          timeline_indexed_updated_at TEXT,
          content_indexed INTEGER NOT NULL DEFAULT 0
        );

        CREATE INDEX idx_conversations_activity ON conversations(last_activity_at DESC);
        CREATE INDEX idx_conversations_archived ON conversations(archived);
      `);

      this.createV2ContentTables();
      this.prepareMutation("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', ?)").run(
        INDEX_SCHEMA_VERSION,
      );
      this.prepareMutation("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('fts_norm', ?)").run(
        FTS_NORM_MARKER,
      );
      this.clearMigrationMetaInTx();
      this.db.exec("COMMIT");
      this.pendingMigration = null;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private initSchema(initialBudgetMs: number, initialMaxRows: number): void {
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
      this.db.exec("PRAGMA busy_timeout = 5000;");
      this.db.exec("PRAGMA cache_size = -32768;");
      this.db.exec("PRAGMA mmap_size = 268435456;");
    }
    this.db.exec("PRAGMA temp_store = MEMORY;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // 1. Prioritize persisted pending migration state before ordinary version / fts_norm checks.
    // Never run synchronous migration or legacy-table reclamation in the constructor when resuming
    // an interrupted migration (even near the tail of a large DB); let the background pump finish it.
    const resumed = this.readPersistedMigrationState();
    if (resumed) {
      this.pendingMigration = resumed;
      return;
    }

    const canRunInitialSyncSlice =
      initialBudgetMs > 0 && initialMaxRows > 0 && this.getPageCount() <= SMALL_DB_PAGE_COUNT_THRESHOLD;

    const currentVersion = this.db
      .prepare("SELECT value FROM schema_meta WHERE key = 'version'")
      .get() as { value?: string } | undefined;

    // 2. Valid v2 schema: either ready or requires resumable trigram FTS rebuild.
    if (currentVersion?.value === INDEX_SCHEMA_VERSION && this.hasValidV2Schema()) {
      const ftsNorm = this.db
        .prepare("SELECT value FROM schema_meta WHERE key = 'fts_norm'")
        .get() as { value?: string } | undefined;
      if (ftsNorm?.value !== FTS_NORM_MARKER) {
        this.prepareTrigramRebuild();
        if (this.pendingMigration && canRunInitialSyncSlice) {
          this.stepMigration({ budgetMs: initialBudgetMs, maxRows: initialMaxRows });
        }
      }
      return;
    }

    // 3. Migratable legacy v1 schema: O(1) atomic prepare + optional small-DB initial slice.
    if (currentVersion?.value === "1" && this.hasMigratableLegacyV1Schema()) {
      this.prepareV1ToV2Migration();
      if (this.pendingMigration && canRunInitialSyncSlice) {
        this.stepMigration({ budgetMs: initialBudgetMs, maxRows: initialMaxRows });
      }
      return;
    }

    // 4. Fresh or incompatible schema.
    this.createFreshV2Schema();
  }

  private deleteChunksForAgentInTx(agentId: string): void {
    if (this.pendingMigration?.kind === "v1_to_v2") {
      this.prepareMutation("INSERT OR IGNORE INTO migration_superseded_agents (agent_id) VALUES (?)").run(agentId);
    }
    this.prepareMutation("DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE agent_id = ?)").run(
      agentId,
    );
    this.prepareMutation(
      "DELETE FROM chunks_bigram_fts WHERE rowid IN (SELECT id FROM chunks WHERE agent_id = ?)",
    ).run(agentId);
    this.prepareMutation("DELETE FROM chunk_bodies WHERE chunk_id IN (SELECT id FROM chunks WHERE agent_id = ?)").run(
      agentId,
    );
    this.prepareMutation("DELETE FROM chunks WHERE agent_id = ?").run(agentId);
  }

  getConfigMarker(key: string): string | null {
    this.assertOpen();
    const row = this.db.prepare("SELECT value FROM schema_meta WHERE key = ?").get(key) as
      | { value?: string }
      | undefined;
    return typeof row?.value === "string" ? row.value : null;
  }

  setConfigMarker(key: string, value: string): void {
    this.assertOpen();
    this.prepareMutation("INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)").run(key, value);
  }

  upsertConversationsMetadata(
    rows: readonly ConversationMetadataRow[],
    options: { fullSnapshot: boolean },
  ): { staleAgentIds: string[]; removedCount: number } {
    this.assertOpen();
    const staleAgentIds: string[] = [];
    let removedCount = 0;

    const existingStmt = this.db.prepare(
      "SELECT agent_id, content_indexed, timeline_indexed_updated_at FROM conversations",
    );
    const existingMap = new Map<string, { contentIndexed: boolean; indexedUpdatedAt: string | null }>();
    for (const row of existingStmt.all() as Array<Record<string, unknown>>) {
      existingMap.set(String(row.agent_id), {
        contentIndexed: Number(row.content_indexed) === 1,
        indexedUpdatedAt:
          typeof row.timeline_indexed_updated_at === "string" ? row.timeline_indexed_updated_at : null,
      });
    }

    const upsert = this.prepareMutation(`
      INSERT INTO conversations (
        agent_id, short_id, workspace_id, workspace_name, project_key, project_name,
        title, branch, cwd, provider, model, status, archived, archived_at,
        background, requires_attention, attention_reason, labels_json,
        created_at, updated_at, last_activity_at, last_user_message_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?
      )
      ON CONFLICT(agent_id) DO UPDATE SET
        short_id = excluded.short_id,
        workspace_id = excluded.workspace_id,
        workspace_name = excluded.workspace_name,
        project_key = excluded.project_key,
        project_name = excluded.project_name,
        title = excluded.title,
        branch = excluded.branch,
        cwd = excluded.cwd,
        provider = excluded.provider,
        model = excluded.model,
        status = excluded.status,
        archived = excluded.archived,
        archived_at = excluded.archived_at,
        background = excluded.background,
        requires_attention = excluded.requires_attention,
        attention_reason = excluded.attention_reason,
        labels_json = excluded.labels_json,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        last_activity_at = excluded.last_activity_at,
        last_user_message_at = excluded.last_user_message_at
    `);

    const incomingIds = new Set<string>();
    this.db.exec("BEGIN");
    try {
      for (const row of rows) {
        incomingIds.add(row.agentId);
        upsert.run(
          row.agentId,
          row.shortId,
          row.workspaceId,
          row.workspaceName,
          row.projectKey,
          row.projectName,
          row.title,
          row.branch,
          row.cwd,
          row.provider,
          row.model,
          row.status,
          row.archived ? 1 : 0,
          row.archivedAt,
          row.background ? 1 : 0,
          row.requiresAttention ? 1 : 0,
          row.attentionReason,
          JSON.stringify(row.labels),
          row.createdAt,
          row.updatedAt,
          row.lastActivityAt,
          row.lastUserMessageAt,
        );

        const prev = existingMap.get(row.agentId);
        const isFresh = prev?.contentIndexed && prev.indexedUpdatedAt === row.updatedAt;
        if (!isFresh) {
          staleAgentIds.push(row.agentId);
        }
      }

      if (options.fullSnapshot) {
        const delConv = this.prepareMutation("DELETE FROM conversations WHERE agent_id = ?");
        for (const oldId of existingMap.keys()) {
          if (!incomingIds.has(oldId)) {
            this.deleteChunksForAgentInTx(oldId);
            delConv.run(oldId);
            removedCount++;
          }
        }
      }

      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    this.invalidateCaches();
    return { staleAgentIds, removedCount };
  }

  replaceConversationChunks(
    agentId: string,
    epoch: string | null,
    indexedUpdatedAt: string,
    chunks: readonly SearchableChunk[],
  ): void {
    this.assertOpen();
    const insertChunk = this.prepareMutation(
      "INSERT INTO chunks (agent_id, seq, kind, label, timestamp) VALUES (?, ?, ?, ?, ?)",
    );
    const insertBody = this.prepareMutation("INSERT INTO chunk_bodies (chunk_id, text) VALUES (?, ?)");
    const insertFts = this.prepareMutation("INSERT INTO chunks_fts (rowid, label, text) VALUES (?, ?, ?)");
    const insertBigram = this.prepareMutation("INSERT INTO chunks_bigram_fts (rowid, bigrams) VALUES (?, ?)");
    const markIndexed = this.prepareMutation(`
      UPDATE conversations
      SET timeline_epoch = ?, timeline_indexed_updated_at = ?, content_indexed = 1
      WHERE agent_id = ?
    `);

    this.db.exec("BEGIN");
    try {
      this.deleteChunksForAgentInTx(agentId);
      for (const chunk of chunks) {
        const res = insertChunk.run(agentId, chunk.seq, chunk.kind, chunk.label, chunk.timestamp);
        const chunkId = Number(res.lastInsertRowid);
        insertBody.run(chunkId, chunk.text);
        insertFts.run(chunkId, chunk.label.toLowerCase(), chunk.text.toLowerCase());
        const bigrams = buildChunkBigrams(chunk.label, chunk.text);
        if (bigrams) insertBigram.run(chunkId, bigrams);
      }
      markIndexed.run(epoch, indexedUpdatedAt, agentId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    this.invalidateCaches();
  }

  clearAllContentIndex(): void {
    this.assertOpen();
    this.db.exec("BEGIN");
    try {
      this.db.exec("DELETE FROM chunks_fts;");
      this.db.exec("DELETE FROM chunks_bigram_fts;");
      this.db.exec("DELETE FROM chunk_bodies;");
      this.db.exec("DELETE FROM chunks;");
      this.db.exec("DROP TABLE IF EXISTS chunks_v1_legacy;");
      this.db.exec("DROP TABLE IF EXISTS chunks_fts_legacy;");
      this.db.exec("DROP TABLE IF EXISTS migration_superseded_agents;");
      this.clearMigrationMetaInTx();
      this.prepareMutation("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('fts_norm', ?)").run(
        FTS_NORM_MARKER,
      );
      this.db.exec(
        "UPDATE conversations SET timeline_epoch = NULL, timeline_indexed_updated_at = NULL, content_indexed = 0;",
      );
      this.db.exec("COMMIT");
      this.pendingMigration = null;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.invalidateCaches();
  }

  private ensureConversationsLoaded(): StoredConversationRow[] {
    this.assertOpen();
    if (this.conversationsCache) return this.conversationsCache;
    const rows = this.db
      .prepare("SELECT * FROM conversations ORDER BY last_activity_at DESC, agent_id ASC")
      .all() as Array<Record<string, unknown>>;
    const mapped = rows.map(mapDbConversation);
    const byId = new Map<string, StoredConversationRow>();
    for (const item of mapped) byId.set(item.agentId, item);
    this.conversationsCache = mapped;
    this.conversationsByIdCache = byId;
    return mapped;
  }

  getAllConversations(): StoredConversationRow[] {
    return this.ensureConversationsLoaded();
  }

  getConversation(agentId: string): StoredConversationRow | null {
    this.ensureConversationsLoaded();
    return this.conversationsByIdCache?.get(agentId) ?? null;
  }

  findAgentIdsWithKind(kind: ContentKind): Set<string> {
    this.assertOpen();
    const result = new Set<string>();
    const rows = this.db
      .prepare("SELECT DISTINCT agent_id FROM chunks WHERE kind = ?")
      .all(kind) as Array<{ agent_id?: string }>;
    for (const row of rows) {
      if (typeof row.agent_id === "string") result.add(row.agent_id);
    }
    return result;
  }

  findChunkRefsByTrigram(
    term: string,
    kinds: readonly ContentKind[],
    restrictAgentIds?: readonly string[],
  ): AgentChunkKindMap {
    this.assertOpen();
    const map: AgentChunkKindMap = new Map();
    const lowered = term.toLowerCase();
    if (!kinds.length || [...lowered].length < 3) return map;

    const rows =
      restrictAgentIds && restrictAgentIds.length > 0 && restrictAgentIds.length <= 64
        ? (this.db
            .prepare(
              `SELECT c.id, c.agent_id, c.kind
               FROM chunks_fts f
               JOIN chunks c ON c.id = f.rowid
               WHERE chunks_fts MATCH ?
                 AND c.agent_id IN (SELECT value FROM json_each(?))
                 AND c.kind IN (SELECT value FROM json_each(?))`,
            )
            .all(escapeFtsTerm(lowered), JSON.stringify(restrictAgentIds), JSON.stringify(kinds)) as Array<{
            id?: number;
            agent_id?: string;
            kind?: string;
          }>)
        : (this.db
            .prepare(
              `SELECT c.id, c.agent_id, c.kind
               FROM chunks_fts f
               JOIN chunks c ON c.id = f.rowid
               WHERE chunks_fts MATCH ?
                 AND c.kind IN (SELECT value FROM json_each(?))`,
            )
            .all(escapeFtsTerm(lowered), JSON.stringify(kinds)) as Array<{
            id?: number;
            agent_id?: string;
            kind?: string;
          }>);

    for (const row of rows) {
      if (typeof row.id === "number" && typeof row.agent_id === "string" && typeof row.kind === "string") {
        addChunkRefRow(map, row.agent_id, row.id, row.kind as ContentKind);
      }
    }
    return map;
  }

  findChunkRefsByBigram(
    term: string,
    kinds: readonly ContentKind[],
    restrictAgentIds?: readonly string[],
  ): AgentChunkKindMap {
    this.assertOpen();
    const map: AgentChunkKindMap = new Map();
    if (!kinds.length || !canUseBigramIndex(term)) return map;

    const rows =
      restrictAgentIds && restrictAgentIds.length > 0 && restrictAgentIds.length <= 64
        ? (this.db
            .prepare(
              `SELECT c.id, c.agent_id, c.kind
               FROM chunks_bigram_fts f
               JOIN chunks c ON c.id = f.rowid
               WHERE chunks_bigram_fts MATCH ?
                 AND c.agent_id IN (SELECT value FROM json_each(?))
                 AND c.kind IN (SELECT value FROM json_each(?))`,
            )
            .all(
              escapeFtsTerm(term.toLowerCase()),
              JSON.stringify(restrictAgentIds),
              JSON.stringify(kinds),
            ) as Array<{ id?: number; agent_id?: string; kind?: string }>)
        : (this.db
            .prepare(
              `SELECT c.id, c.agent_id, c.kind
               FROM chunks_bigram_fts f
               JOIN chunks c ON c.id = f.rowid
               WHERE chunks_bigram_fts MATCH ?
                 AND c.kind IN (SELECT value FROM json_each(?))`,
            )
            .all(escapeFtsTerm(term.toLowerCase()), JSON.stringify(kinds)) as Array<{
            id?: number;
            agent_id?: string;
            kind?: string;
          }>);

    for (const row of rows) {
      if (typeof row.id === "number" && typeof row.agent_id === "string" && typeof row.kind === "string") {
        addChunkRefRow(map, row.agent_id, row.id, row.kind as ContentKind);
      }
    }
    return map;
  }

  findChunkRefsByInstr(
    term: string,
    kinds: readonly ContentKind[],
    agentIds: readonly string[],
  ): AgentChunkKindMap {
    this.assertOpen();
    const map: AgentChunkKindMap = new Map();
    const needle = term.toLowerCase();
    if (!needle || !kinds.length || !agentIds.length) return map;

    const kindsJson = JSON.stringify(kinds);
    // Across all 1,114,112 Unicode code points, only U+212A ('K' -> 'k') and U+0130 ('İ' -> 'i\u0307')
    // produce ASCII letters under JS toLowerCase() that SQLite's ASCII-only lower() leaves untouched.
    const hasK = needle.includes("k");
    const hasI = needle.includes("i");
    let sql = `SELECT c.id, c.agent_id, c.kind
       FROM chunks c
       JOIN chunk_bodies b ON b.chunk_id = c.id
       WHERE c.agent_id IN (SELECT value FROM json_each(?))
         AND c.kind IN (SELECT value FROM json_each(?))
         AND (INSTR(lower(b.text), ?) > 0 OR INSTR(lower(c.label), ?) > 0)`;
    if (hasK && hasI) {
      sql = `SELECT c.id, c.agent_id, c.kind
         FROM chunks c
         JOIN chunk_bodies b ON b.chunk_id = c.id
         WHERE c.agent_id IN (SELECT value FROM json_each(?))
           AND c.kind IN (SELECT value FROM json_each(?))
           AND (
             INSTR(REPLACE(REPLACE(lower(b.text), 'K', 'k'), 'İ', 'i' || char(775)), ?) > 0
             OR INSTR(REPLACE(REPLACE(lower(c.label), 'K', 'k'), 'İ', 'i' || char(775)), ?) > 0
           )`;
    } else if (hasK) {
      sql = `SELECT c.id, c.agent_id, c.kind
         FROM chunks c
         JOIN chunk_bodies b ON b.chunk_id = c.id
         WHERE c.agent_id IN (SELECT value FROM json_each(?))
           AND c.kind IN (SELECT value FROM json_each(?))
           AND (INSTR(REPLACE(lower(b.text), 'K', 'k'), ?) > 0 OR INSTR(REPLACE(lower(c.label), 'K', 'k'), ?) > 0)`;
    } else if (hasI) {
      sql = `SELECT c.id, c.agent_id, c.kind
         FROM chunks c
         JOIN chunk_bodies b ON b.chunk_id = c.id
         WHERE c.agent_id IN (SELECT value FROM json_each(?))
           AND c.kind IN (SELECT value FROM json_each(?))
           AND (
             INSTR(REPLACE(lower(b.text), 'İ', 'i' || char(775)), ?) > 0
             OR INSTR(REPLACE(lower(c.label), 'İ', 'i' || char(775)), ?) > 0
           )`;
    }
    const stmt = this.db.prepare(sql);
    const batchSize = 500;
    for (let i = 0; i < agentIds.length; i += batchSize) {
      const batch = agentIds.slice(i, i + batchSize);
      const rows = stmt.all(JSON.stringify(batch), kindsJson, needle, needle) as Array<{
        id?: number;
        agent_id?: string;
        kind?: string;
      }>;
      for (const row of rows) {
        if (typeof row.id === "number" && typeof row.agent_id === "string" && typeof row.kind === "string") {
          addChunkRefRow(map, row.agent_id, row.id, row.kind as ContentKind);
        }
      }
    }
    return map;
  }

  findAgentIdsByTrigram(term: string, kinds: readonly ContentKind[]): Set<string> {
    return new Set(this.findChunkRefsByTrigram(term, kinds).keys());
  }

  getChunkBodiesByIds(chunkIds: readonly number[]): Map<string, HydratedChunk[]> {
    this.assertOpen();
    const map = new Map<string, HydratedChunk[]>();
    if (!chunkIds.length) return map;
    const unique = [...new Set(chunkIds)];
    const stmt = this.db.prepare(
      `SELECT c.id, c.agent_id, c.seq, c.kind, c.label, c.timestamp, b.text
       FROM chunks c
       JOIN chunk_bodies b ON b.chunk_id = c.id
       WHERE c.id IN (SELECT value FROM json_each(?))
       ORDER BY c.agent_id ASC, c.seq ASC, c.id ASC`,
    );
    const batchSize = 500;
    for (let i = 0; i < unique.length; i += batchSize) {
      const batch = unique.slice(i, i + batchSize);
      const rows = stmt.all(JSON.stringify(batch)) as Array<Record<string, unknown>>;
      for (const row of rows) {
        const agentId = String(row.agent_id);
        let list = map.get(agentId);
        if (!list) {
          list = [];
          map.set(agentId, list);
        }
        list.push({
          id: Number(row.id),
          seq: Number(row.seq),
          kind: String(row.kind) as ContentKind,
          label: String(row.label),
          text: String(row.text),
          timestamp: typeof row.timestamp === "string" ? row.timestamp : null,
        });
      }
    }
    return map;
  }

  getChunksForAgents(agentIds: readonly string[], kinds: readonly ContentKind[]): Map<string, HydratedChunk[]> {
    this.assertOpen();
    const map = new Map<string, HydratedChunk[]>();
    if (!agentIds.length || !kinds.length) return map;

    const kindsJson = JSON.stringify(kinds);
    const stmt = this.db.prepare(
      `SELECT c.id, c.agent_id, c.seq, c.kind, c.label, c.timestamp, b.text
       FROM chunks c
       JOIN chunk_bodies b ON b.chunk_id = c.id
       WHERE c.agent_id IN (SELECT value FROM json_each(?))
         AND c.kind IN (SELECT value FROM json_each(?))
       ORDER BY c.agent_id ASC, c.seq ASC, c.id ASC`,
    );
    const batchSize = 500;
    for (let i = 0; i < agentIds.length; i += batchSize) {
      const batch = agentIds.slice(i, i + batchSize);
      const rows = stmt.all(JSON.stringify(batch), kindsJson) as Array<Record<string, unknown>>;
      for (const row of rows) {
        const agentId = String(row.agent_id);
        let list = map.get(agentId);
        if (!list) {
          list = [];
          map.set(agentId, list);
        }
        list.push({
          id: Number(row.id),
          seq: Number(row.seq),
          kind: String(row.kind) as ContentKind,
          label: String(row.label),
          text: String(row.text),
          timestamp: typeof row.timestamp === "string" ? row.timestamp : null,
        });
      }
    }
    return map;
  }

  getStats(): IndexStoreStats {
    this.assertOpen();
    if (this.statsCache) return this.statsCache;
    const conv = this.db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN content_indexed = 1 THEN 1 ELSE 0 END) AS indexed,
          SUM(CASE WHEN archived = 1 THEN 1 ELSE 0 END) AS archived
        FROM conversations`,
      )
      .get() as { total?: number; indexed?: number; archived?: number } | undefined;
    const chunkRow = this.db.prepare("SELECT COUNT(*) AS total FROM chunks").get() as
      | { total?: number }
      | undefined;

    const totalConversations = Number(conv?.total ?? 0);
    const indexedConversations = Number(conv?.indexed ?? 0);
    const archivedConversations = Number(conv?.archived ?? 0);
    this.statsCache = {
      totalConversations,
      indexedConversations,
      pendingConversations: Math.max(0, totalConversations - indexedConversations),
      archivedConversations,
      totalChunks: Number(chunkRow?.total ?? 0),
    };
    return this.statsCache;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.conversationsCache = null;
    this.conversationsByIdCache = null;
    this.statsCache = null;
    this.db.close();
  }
}
