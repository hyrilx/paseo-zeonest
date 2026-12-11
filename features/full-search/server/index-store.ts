import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import type { AgentStatus, ContentKind } from "../shared/contracts";
import type { SearchableChunk } from "../shared/query-language";

const INDEX_SCHEMA_VERSION = "1";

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

export function resolveIndexDbPath(): string {
  let home = process.env.PASEO_HOME ?? "~/.paseo";
  if (home === "~") home = homedir();
  else if (home.startsWith("~/")) home = join(homedir(), home.slice(2));
  return join(resolve(home), "zeonest", "full-search", "index.sqlite");
}

function escapeFtsTrigramTerm(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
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

export class SearchIndexStore {
  private db: DatabaseSync;
  private closed = false;

  constructor(readonly dbPath: string = resolveIndexDbPath()) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("搜索索引库已关闭。");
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

    const currentVersion = this.db
      .prepare("SELECT value FROM schema_meta WHERE key = 'version'")
      .get() as { value?: string } | undefined;

    if (currentVersion?.value !== INDEX_SCHEMA_VERSION) {
      this.db.exec(`
        DROP TRIGGER IF EXISTS chunks_ai;
        DROP TRIGGER IF EXISTS chunks_ad;
        DROP TRIGGER IF EXISTS chunks_au;
        DROP TABLE IF EXISTS chunks_fts;
        DROP TABLE IF EXISTS chunks;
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

        CREATE TABLE chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          agent_id TEXT NOT NULL REFERENCES conversations(agent_id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          kind TEXT NOT NULL,
          label TEXT NOT NULL,
          text TEXT NOT NULL,
          timestamp TEXT
        );

        CREATE INDEX idx_chunks_agent_kind ON chunks(agent_id, kind, seq);

        CREATE VIRTUAL TABLE chunks_fts USING fts5(
          agent_id UNINDEXED,
          kind UNINDEXED,
          label,
          text,
          content='chunks',
          content_rowid='id',
          tokenize='trigram'
        );

        CREATE TRIGGER chunks_ai AFTER INSERT ON chunks BEGIN
          INSERT INTO chunks_fts(rowid, agent_id, kind, label, text)
          VALUES (new.id, new.agent_id, new.kind, new.label, new.text);
        END;

        CREATE TRIGGER chunks_ad AFTER DELETE ON chunks BEGIN
          INSERT INTO chunks_fts(chunks_fts, rowid, agent_id, kind, label, text)
          VALUES ('delete', old.id, old.agent_id, old.kind, old.label, old.text);
        END;

        CREATE TRIGGER chunks_au AFTER UPDATE ON chunks BEGIN
          INSERT INTO chunks_fts(chunks_fts, rowid, agent_id, kind, label, text)
          VALUES ('delete', old.id, old.agent_id, old.kind, old.label, old.text);
          INSERT INTO chunks_fts(rowid, agent_id, kind, label, text)
          VALUES (new.id, new.agent_id, new.kind, new.label, new.text);
        END;
      `);

      this.db
        .prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', ?)")
        .run(INDEX_SCHEMA_VERSION);
    }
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
    this.db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)").run(key, value);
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

    const upsert = this.db.prepare(`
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
        const del = this.db.prepare("DELETE FROM conversations WHERE agent_id = ?");
        for (const oldId of existingMap.keys()) {
          if (!incomingIds.has(oldId)) {
            del.run(oldId);
            removedCount++;
          }
        }
      }

      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    return { staleAgentIds, removedCount };
  }

  replaceConversationChunks(
    agentId: string,
    epoch: string | null,
    indexedUpdatedAt: string,
    chunks: readonly SearchableChunk[],
  ): void {
    this.assertOpen();
    const deleteChunks = this.db.prepare("DELETE FROM chunks WHERE agent_id = ?");
    const insertChunk = this.db.prepare(
      "INSERT INTO chunks (agent_id, seq, kind, label, text, timestamp) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const markIndexed = this.db.prepare(`
      UPDATE conversations
      SET timeline_epoch = ?, timeline_indexed_updated_at = ?, content_indexed = 1
      WHERE agent_id = ?
    `);

    this.db.exec("BEGIN");
    try {
      deleteChunks.run(agentId);
      for (const chunk of chunks) {
        insertChunk.run(agentId, chunk.seq, chunk.kind, chunk.label, chunk.text, chunk.timestamp);
      }
      markIndexed.run(epoch, indexedUpdatedAt, agentId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  clearAllContentIndex(): void {
    this.assertOpen();
    this.db.exec("BEGIN");
    try {
      this.db.exec("DELETE FROM chunks;");
      this.db.exec("UPDATE conversations SET timeline_epoch = NULL, timeline_indexed_updated_at = NULL, content_indexed = 0;");
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getAllConversations(): StoredConversationRow[] {
    this.assertOpen();
    const rows = this.db
      .prepare("SELECT * FROM conversations ORDER BY last_activity_at DESC, agent_id ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapDbConversation);
  }

  getConversation(agentId: string): StoredConversationRow | null {
    this.assertOpen();
    const row = this.db.prepare("SELECT * FROM conversations WHERE agent_id = ?").get(agentId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapDbConversation(row) : null;
  }

  findAgentIdsByTrigram(term: string, kinds: readonly ContentKind[]): Set<string> {
    this.assertOpen();
    const result = new Set<string>();
    if (!kinds.length || [...term].length < 3) return result;
    const stmt = this.db.prepare(
      "SELECT DISTINCT agent_id FROM chunks_fts WHERE chunks_fts MATCH ? AND kind IN (SELECT value FROM json_each(?))",
    );
    const rows = stmt.all(escapeFtsTrigramTerm(term), JSON.stringify(kinds)) as Array<{ agent_id?: string }>;
    for (const row of rows) {
      if (typeof row.agent_id === "string") result.add(row.agent_id);
    }
    return result;
  }

  getChunksForAgents(agentIds: readonly string[], kinds: readonly ContentKind[]): Map<string, SearchableChunk[]> {
    this.assertOpen();
    const map = new Map<string, SearchableChunk[]>();
    if (!agentIds.length || !kinds.length) return map;

    const kindsJson = JSON.stringify(kinds);
    const stmt = this.db.prepare(
      "SELECT agent_id, seq, kind, label, text, timestamp FROM chunks WHERE agent_id IN (SELECT value FROM json_each(?)) AND kind IN (SELECT value FROM json_each(?)) ORDER BY agent_id ASC, seq ASC, id ASC",
    );
    const batchSize = 500;
    for (let i = 0; i < agentIds.length; i += batchSize) {
      const batch = agentIds.slice(i, i + batchSize);
      const rows = stmt.all(JSON.stringify(batch), kindsJson) as Array<Record<string, unknown>>;
      for (const row of rows) {
        const id = String(row.agent_id);
        let list = map.get(id);
        if (!list) {
          list = [];
          map.set(id, list);
        }
        list.push({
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
    return {
      totalConversations,
      indexedConversations,
      pendingConversations: Math.max(0, totalConversations - indexedConversations),
      archivedConversations,
      totalChunks: Number(chunkRow?.total ?? 0),
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
