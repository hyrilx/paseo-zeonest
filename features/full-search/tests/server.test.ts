import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import {
  getConversationMatchesRpc,
  getIndexStatusRpc,
  indexStatusSubscription,
  searchConversationsRpc,
  triggerReindexRpc,
  type IndexStatus,
} from "../shared/contracts";
import { evaluateQueryAst, parseSearchQuery, type SearchableChunk, type SearchableConversation } from "../shared/query-language";
import { ALL_SEARCH_SCOPES } from "../shared/settings";
import { startFullSearchServer } from "../server/index";
import { SearchIndexStore, type ConversationMetadataRow } from "../server/index-store";
import { FullSearchService } from "../server/indexer";
import contributeRpc from "../server/rpc";
import contributeSettings from "../server/settings";
import { buildContextSnippet, executeConversationMatches, executeSearch, SearchQueryCache } from "../server/search-engine";
import { extractTimelineChunks } from "../server/timeline-extract";

interface MockAgentRecord {
  agent: {
    id: string;
    provider: string;
    cwd: string;
    workspaceId?: string;
    model: string | null;
    createdAt: string;
    updatedAt: string;
    lastUserMessageAt: string | null;
    status: "initializing" | "idle" | "running" | "error" | "closed";
    title: string | null;
    labels: Record<string, string>;
    archivedAt?: string | null;
    background?: boolean;
    requiresAttention?: boolean;
    attentionReason?: "finished" | "error" | "permission" | null;
  };
  project: {
    projectKey: string;
    projectName: string;
    workspaceName?: string | null;
    checkout: {
      cwd: string;
      isGit: true;
      currentBranch: string | null;
      remoteUrl: string | null;
      worktreeRoot: string;
      isPaseoOwnedWorktree: boolean;
      mainRepoRoot: string | null;
    };
  } | null;
  timeline: Array<{ seqStart: number; seqEnd: number; timestamp: string; item: AgentTimelineItem }>;
}

function createMockPaseo(initial: MockAgentRecord[]) {
  const records = new Map(initial.map((r) => [r.agent.id, r]));
  const timelineFetchCounts = new Map<string, number>();

  const paseo = {
    workspaces: {
      async list() {
        return {
          requestId: "ws-1",
          entries: [
            {
              id: "ws-active",
              name: "paltry-jellyfish",
              title: "完整搜索工作区",
              projectId: "proj-1",
              projectDisplayName: "paseo-zeonest",
              projectRootPath: "/Users/hyrilx/dev/paseo-zeonest",
              workspaceDirectory: "/Users/hyrilx/dev/paseo-zeonest",
              gitRuntime: { currentBranch: "feature/full-search-panel" },
            },
          ],
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref(id: string) {
        return {
          async refresh() {
            if (id === "ws-active") {
              return {
                id: "ws-active",
                name: "paltry-jellyfish",
                title: "完整搜索工作区",
                projectId: "proj-1",
                projectDisplayName: "paseo-zeonest",
                projectRootPath: "/Users/hyrilx/dev/paseo-zeonest",
                workspaceDirectory: "/Users/hyrilx/dev/paseo-zeonest",
                gitRuntime: { currentBranch: "feature/full-search-panel" },
              };
            }
            return null;
          },
        };
      },
    },
    agents: {
      async list() {
        return {
          requestId: "ag-1",
          entries: [...records.values()].map((r) => ({ agent: r.agent, project: r.project })),
          pageInfo: { hasMore: false, nextCursor: null },
        };
      },
      ref(agentId: string) {
        return {
          async refresh() {
            const rec = records.get(agentId);
            if (!rec) return null;
            return { agent: rec.agent, project: rec.project };
          },
          timeline: {
            async refetch() {
              timelineFetchCounts.set(agentId, (timelineFetchCounts.get(agentId) ?? 0) + 1);
              const rec = records.get(agentId);
              return {
                requestId: "tl-1",
                agentId,
                agent: null,
                epoch: "ep-1",
                direction: "tail",
                projection: "canonical",
                entries: rec?.timeline ?? [],
                hasOlder: false,
                hasNewer: false,
                startCursor: null,
                endCursor: null,
                error: null,
              };
            },
          },
        };
      },
    },
  } as unknown as PaseoApi;

  return { paseo, records, timelineFetchCounts };
}

function makeFixtureRecords(): MockAgentRecord[] {
  return [
    {
      agent: {
        id: "ag-active-1",
        provider: "pi",
        cwd: "/Users/hyrilx/dev/paseo-zeonest",
        workspaceId: "ws-active",
        model: "deepseek/deepseek-flash",
        createdAt: "2026-12-10T08:00:00.000Z",
        updatedAt: "2026-12-11T15:00:00.000Z",
        lastUserMessageAt: "2026-12-11T14:55:00.000Z",
        status: "idle",
        title: "重构完整搜索模块",
        labels: { team: "core" },
        archivedAt: null,
        background: false,
      },
      project: {
        projectKey: "proj-1",
        projectName: "paseo-zeonest",
        workspaceName: "paltry-jellyfish",
        checkout: {
          cwd: "/Users/hyrilx/dev/paseo-zeonest",
          isGit: true,
          currentBranch: "feature/full-search-panel",
          remoteUrl: null,
          worktreeRoot: "/Users/hyrilx/dev/paseo-zeonest",
          isPaseoOwnedWorktree: true,
          mainRepoRoot: "/Users/hyrilx/dev/paseo-zeonest",
        },
      },
      timeline: [
        {
          seqStart: 1,
          seqEnd: 1,
          timestamp: "2026-12-10T08:01:00.000Z",
          item: { type: "user_message", text: "请支持全量范围检索和笔记联动，包含短词搜索。" },
        },
        {
          seqStart: 2,
          seqEnd: 2,
          timestamp: "2026-12-10T08:02:00.000Z",
          item: { type: "reasoning", text: "内部推理：使用 SQLite FTS5 trigram 处理中文与代码标识符。" },
        },
        {
          seqStart: 3,
          seqEnd: 3,
          timestamp: "2026-12-10T08:03:00.000Z",
          item: {
            type: "tool_call",
            callId: "c1",
            name: "bash",
            status: "completed",
            error: null,
            detail: {
              type: "shell",
              command: "npm run check",
              output: "All checks passed with E_CUSTOM_TOKEN_99",
              exitCode: 0,
            },
          },
        },
        {
          seqStart: 4,
          seqEnd: 4,
          timestamp: "2026-12-11T15:00:00.000Z",
          item: { type: "assistant_message", text: "已完成完整搜索服务端索引实现，支持范围加速。" },
        },
      ],
    },
    {
      agent: {
        id: "ag-archived-2",
        provider: "claude",
        cwd: "/Users/hyrilx/dev/archived-repo",
        workspaceId: "ws-archived",
        model: "claude-sonnet-4",
        createdAt: "2026-11-20T09:00:00.000Z",
        updatedAt: "2026-11-22T10:00:00.000Z",
        lastUserMessageAt: "2026-11-22T09:50:00.000Z",
        status: "closed",
        title: "历史归档排查记录",
        labels: {},
        archivedAt: "2026-11-23T00:00:00.000Z",
        background: false,
      },
      project: {
        projectKey: "proj-2",
        projectName: "legacy-app",
        workspaceName: "old-workspace",
        checkout: {
          cwd: "/Users/hyrilx/dev/archived-repo",
          isGit: true,
          currentBranch: "bugfix/memory-leak",
          remoteUrl: null,
          worktreeRoot: "/Users/hyrilx/dev/archived-repo",
          isPaseoOwnedWorktree: false,
          mainRepoRoot: null,
        },
      },
      timeline: [
        {
          seqStart: 1,
          seqEnd: 1,
          timestamp: "2026-11-20T09:05:00.000Z",
          item: { type: "user_message", text: "排查线上 OOM 和归档数据丢失问题。" },
        },
        {
          seqStart: 2,
          seqEnd: 2,
          timestamp: "2026-11-22T10:00:00.000Z",
          item: {
            type: "tool_call",
            callId: "c2",
            name: "edit",
            status: "completed",
            error: null,
            detail: {
              type: "edit",
              filePath: "src/cache.ts",
              unifiedDiff: "- unlimitedMap.set(k, v)\n+ lruCache.set(k, v)",
            },
          },
        },
      ],
    },
    {
      agent: {
        id: "ag-bg-3",
        provider: "pi",
        cwd: "/Users/hyrilx/dev/paseo-zeonest",
        workspaceId: "ws-active",
        model: "deepseek/deepseek-flash",
        createdAt: "2026-12-11T10:00:00.000Z",
        updatedAt: "2026-12-11T10:05:00.000Z",
        lastUserMessageAt: null,
        status: "closed",
        title: "后台摘要任务",
        labels: {},
        archivedAt: null,
        background: true,
      },
      project: null,
      timeline: [
        {
          seqStart: 1,
          seqEnd: 1,
          timestamp: "2026-12-11T10:01:00.000Z",
          item: { type: "assistant_message", text: "background helper output with E_CUSTOM_TOKEN_99" },
        },
      ],
    },
  ];
}

test("timeline extraction truncates oversized tool output to configured limit", () => {
  const huge = "A".repeat(12_000);
  const chunks = extractTimelineChunks(
    [
      {
        seq: 1,
        timestamp: "2026-12-10T00:00:00.000Z",
        item: {
          type: "tool_call",
          callId: "t1",
          name: "bash",
          status: "completed",
          error: null,
          detail: { type: "shell", command: "cat huge.log", output: huge, exitCode: 0 },
        },
      },
    ],
    4096,
  );
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0]!.text.length < 4300);
  assert.match(chunks[0]!.text, /已截断/);
});

test("incremental sync indexes active & archived conversations, skips unchanged archived on resync, and prunes deleted", async (t) => {
  const { paseo, records, timelineFetchCounts } = createMockPaseo(makeFixtureRecords());
  const service = new FullSearchService({ paseo, dbPath: ":memory:" });
  t.after(() => service.dispose());

  const status1 = await service.startSync("incremental");
  assert.equal(status1.phase, "idle");
  assert.equal(status1.totalConversations, 3);
  assert.equal(status1.indexedConversations, 3);
  assert.equal(status1.archivedConversations, 1);
  assert.equal(timelineFetchCounts.get("ag-archived-2"), 1);

  // Second incremental sync MUST NOT refetch unchanged archived conversation
  await service.startSync("incremental");
  assert.equal(timelineFetchCounts.get("ag-archived-2"), 1);
  assert.equal(timelineFetchCounts.get("ag-active-1"), 1);

  // Deleting a conversation from host prunes it from index
  records.delete("ag-bg-3");
  const status3 = await service.startSync("incremental");
  assert.equal(status3.totalConversations, 2);
});

test("metadata-fast scope skips chunks, while full-text handles trigram FTS5, 2-char CJK short terms, filters and sorting", async (t) => {
  const { paseo } = createMockPaseo(makeFixtureRecords());
  const service = new FullSearchService({ paseo, dbPath: ":memory:" });
  t.after(() => service.dispose());
  await service.startSync("incremental");

  // 1. Metadata-fast mode MUST NOT match content-only token (E_CUSTOM_TOKEN_99 is only in tool_call)
  const metaOnly = service.search({
    query: "E_CUSTOM_TOKEN_99",
    scopes: ["meta"],
    archiveScope: "all",
    sort: "relevance",
    sortDirection: "desc",
    limit: 50,
    offset: 0,
    maxSnippets: 5,
  });
  assert.equal(metaOnly.ok, true);
  assert.equal(metaOnly.searchMode, "metadata-fast");
  assert.equal(metaOnly.totalHits, 0);

  // 2. Enabling tool scope finds E_CUSTOM_TOKEN_99 via FTS5 trigram and hides background by default
  const toolHit = service.search({
    query: "E_CUSTOM_TOKEN_99",
    scopes: ["tool"],
    archiveScope: "all",
    sort: "relevance",
    sortDirection: "desc",
    limit: 50,
    offset: 0,
    maxSnippets: 5,
  });
  assert.equal(toolHit.ok, true);
  assert.equal(toolHit.searchMode, "full-text");
  assert.equal(toolHit.totalHits, 1);
  assert.equal(toolHit.hits[0]!.agentId, "ag-active-1");
  assert.equal(toolHit.hits[0]!.workspaceName, "完整搜索工作区");
  assert.equal(toolHit.hits[0]!.branch, "feature/full-search-panel");
  assert.ok(toolHit.hits[0]!.snippets[0]!.ranges.length >= 1);

  // 3. 2-char CJK short term ("笔记") MUST recall cleanly via short-term fallback!
  const shortCjk = service.search({
    query: "笔记",
    scopes: [...ALL_SEARCH_SCOPES],
    archiveScope: "all",
    sort: "relevance",
    sortDirection: "desc",
    limit: 50,
    offset: 0,
    maxSnippets: 5,
  });
  assert.equal(shortCjk.ok, true);
  assert.equal(shortCjk.totalHits, 1);
  assert.equal(shortCjk.hits[0]!.agentId, "ag-active-1");
  assert.ok(shortCjk.hits[0]!.matchedScopes.includes("user"));

  // 4. Archived conversation content search (tool diff + archiveScope filter)
  const archivedHit = service.search({
    query: "lruCache",
    scopes: [...ALL_SEARCH_SCOPES],
    archiveScope: "archived",
    sort: "createdAt",
    sortDirection: "asc",
    limit: 50,
    offset: 0,
    maxSnippets: 5,
  });
  assert.equal(archivedHit.ok, true);
  assert.equal(archivedHit.totalHits, 1);
  assert.equal(archivedHit.hits[0]!.agentId, "ag-archived-2");
  assert.equal(archivedHit.hits[0]!.archived, true);
  assert.equal(archivedHit.facets.archivedCounts.archived, 1);

  // 5. Per-conversation full matches endpoint returns all hits inside a conversation
  const allMatches = service.getConversationMatches({
    agentId: "ag-active-1",
    query: "搜索",
    scopes: [...ALL_SEARCH_SCOPES],
    limit: 20,
    offset: 0,
  });
  assert.ok(allMatches.totalMatches >= 2);
  assert.equal(allMatches.snippets.length, allMatches.totalMatches);
});

test("RPC & subscription reject calls before enable and after cleanup, and late sync callbacks cannot touch closed DB", async () => {
  const { paseo } = createMockPaseo(makeFixtureRecords());
  const handlers = new Map<string, (input: unknown, ctx: unknown) => unknown>();
  const hooks = new Map<string, (payload: unknown, ctx: unknown) => Promise<void>>();

  const server = {
    registerSettings() {
      return {
        async read() {
          return { status: "ready", revision: "1", values: { maxToolOutputChars: 65_536 } };
        },
        subscribe() {
          return () => {};
        },
      };
    },
    handle(contract: { name: string }, handler: (input: unknown, ctx: unknown) => unknown) {
      handlers.set(contract.name, handler);
    },
    addHook(name: string, handler: (payload: unknown, ctx: unknown) => Promise<void>) {
      hooks.set(name, handler);
      return () => {
        hooks.delete(name);
      };
    },
  } as unknown as PluginServerContext;

  const stopSettings = contributeSettings(server);
  const stopRpc = contributeRpc(server);

  // Before server/index starts: every RPC and subscription MUST reject immediately
  assert.throws(
    () =>
      handlers.get(searchConversationsRpc.name)!({
        query: "test",
        scopes: [...ALL_SEARCH_SCOPES],
        archiveScope: "all",
        sort: "relevance",
        sortDirection: "desc",
        limit: 10,
        offset: 0,
        maxSnippets: 5,
      }, { paseo }),
    /未启用或已停止/,
  );
  assert.throws(() => handlers.get(getIndexStatusRpc.name)!({}, { paseo }), /未启用或已停止/);
  assert.throws(() => handlers.get(triggerReindexRpc.name)!({ mode: "incremental" }, { paseo }), /未启用或已停止/);
  assert.throws(
    () =>
      handlers.get(getConversationMatchesRpc.name)!(
        { agentId: "ag-active-1", query: "x", scopes: ["meta"], limit: 10, offset: 0 },
        { paseo },
      ),
    /未启用或已停止/,
  );
  assert.throws(
    () =>
      handlers.get(indexStatusSubscription.name)!(
        {},
        { paseo, signal: new AbortController().signal, push: async () => {} },
      ),
    /未启用或已停止/,
  );

  // Activate server runtime
  const stopServer = startFullSearchServer(server, { dbPath: ":memory:", hookDebounceMs: 10 });
  const pushed: IndexStatus[] = [];
  const subAbort = new AbortController();
  const subPromise = handlers.get(indexStatusSubscription.name)!(
    {},
    {
      paseo,
      signal: subAbort.signal,
      push: async (event: IndexStatus) => {
        pushed.push(event);
      },
    },
  ) as Promise<void>;

  // Give lazy attachPaseo initial sync a moment to finish
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(pushed.length >= 1);

  const searchRes = handlers.get(searchConversationsRpc.name)!(
    {
      query: "完整搜索",
      scopes: [...ALL_SEARCH_SCOPES],
      archiveScope: "all",
      sort: "relevance",
      sortDirection: "desc",
      limit: 20,
      offset: 0,
      maxSnippets: 5,
    },
    { paseo },
  ) as { ok: boolean; totalHits: number };
  assert.equal(searchRes.ok, true);
  assert.equal(searchRes.totalHits, 1);

  // Stop server & rpc cleanly (idempotent) while a suspended timeline refetch is still in flight!
  let releaseLateTimeline!: () => void;
  const lateTimelineGate = new Promise<void>((resolve) => {
    releaseLateTimeline = resolve;
  });
  const suspendedPaseo = {
    ...paseo,
    agents: {
      ...paseo.agents,
      ref(agentId: string) {
        const inner = paseo.agents.ref(agentId);
        return {
          ...inner,
          timeline: {
            async refetch(opts: unknown) {
              await lateTimelineGate;
              return inner.timeline.refetch(opts as never);
            },
          },
        };
      },
    },
  } as unknown as PaseoApi;

  // Trigger a full reindex that suspends on timeline.refetch, then immediately run cleanup BEFORE releasing!
  handlers.get(triggerReindexRpc.name)!({ mode: "full" }, { paseo: suspendedPaseo });
  await new Promise((r) => setTimeout(r, 15));

  stopServer();
  stopServer();
  stopRpc();
  stopRpc();
  stopSettings();
  await subPromise;

  // Release the late timeline callback AFTER cleanup — must not throw or reopen/write closed SQLite DB
  releaseLateTimeline();
  await new Promise((r) => setTimeout(r, 25));

  // After cleanup: ALL business RPCs and subscription must reject
  assert.throws(() => handlers.get(getIndexStatusRpc.name)!({}, { paseo }), /未启用或已停止/);
  assert.throws(
    () =>
      handlers.get(searchConversationsRpc.name)!(
        {
          query: "test",
          scopes: [...ALL_SEARCH_SCOPES],
          archiveScope: "all",
          sort: "relevance",
          sortDirection: "desc",
          limit: 10,
          offset: 0,
          maxSnippets: 2,
        },
        { paseo },
      ),
    /未启用或已停止/,
  );
  assert.throws(
    () =>
      handlers.get(getConversationMatchesRpc.name)!(
        { agentId: "ag-active-1", query: "x", scopes: ["meta"], limit: 10, offset: 0 },
        { paseo },
      ),
    /未启用或已停止/,
  );
  assert.throws(() => handlers.get(triggerReindexRpc.name)!({ mode: "incremental" }, { paseo }), /未启用或已停止/);
  assert.throws(
    () =>
      handlers.get(indexStatusSubscription.name)!(
        {},
        { paseo, signal: new AbortController().signal, push: async () => {} },
      ),
    /未启用或已停止/,
  );
  assert.equal(hooks.size, 0);
});

test("schema v1 -> v2 migrates existing chunks in-place without dropping archived content", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-full-search-mig-"));
  const dbPath = join(dir, "index.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // Build a real v1 database on disk
  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO schema_meta (key, value) VALUES ('version', '1');
    CREATE TABLE conversations (
      agent_id TEXT PRIMARY KEY, short_id TEXT NOT NULL, workspace_id TEXT, workspace_name TEXT,
      project_key TEXT, project_name TEXT, title TEXT NOT NULL, branch TEXT, cwd TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT, status TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT, background INTEGER NOT NULL DEFAULT 0, requires_attention INTEGER NOT NULL DEFAULT 0,
      attention_reason TEXT, labels_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, last_activity_at TEXT NOT NULL, last_user_message_at TEXT,
      timeline_epoch TEXT, timeline_indexed_updated_at TEXT, content_indexed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agent_id TEXT NOT NULL REFERENCES conversations(agent_id) ON DELETE CASCADE,
      seq INTEGER NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, text TEXT NOT NULL, timestamp TEXT
    );
    CREATE VIRTUAL TABLE chunks_fts USING fts5(agent_id UNINDEXED, kind UNINDEXED, label, text, content='chunks', content_rowid='id', tokenize='trigram');
    INSERT INTO conversations (
      agent_id, short_id, workspace_id, workspace_name, project_key, project_name,
      title, branch, cwd, provider, model, status, archived, archived_at,
      background, requires_attention, attention_reason, labels_json,
      created_at, updated_at, last_activity_at, last_user_message_at,
      timeline_epoch, timeline_indexed_updated_at, content_indexed
    ) VALUES (
      'ag-v1', 'ag-v1', 'ws-1', 'old-ws', 'p1', 'zeonest',
      '旧版归档对话', 'main', '/tmp/repo', 'pi', 'gemini', 'closed', 1, '2026-11-01T00:00:00.000Z',
      0, 0, NULL, '{}',
      '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z', '2026-11-02T00:00:00.000Z', NULL,
      'ep-v1', '2026-11-02T00:00:00.000Z', 1
    );
    INSERT INTO chunks (agent_id, seq, kind, label, text, timestamp)
    VALUES ('ag-v1', 1, 'tool', '工具调用 · bash', '迁移保留验证：笔记与 UI_MIGRATED_OK -> done', '2026-11-02T00:00:00.000Z');
  `);
  legacyDb.close();

  // Open with v2 FullSearchService (no paseo needed: migrated data is already indexed!)
  const service = new FullSearchService({ dbPath });
  t.after(() => service.dispose());

  assert.equal(service.store.getConfigMarker("version"), "2");
  const stats = service.store.getStats();
  assert.equal(stats.totalConversations, 1);
  assert.equal(stats.indexedConversations, 1);
  assert.equal(stats.totalChunks, 1);

  // Both 2-char CJK bigram, 2-char ASCII bigram, 3+ char trigram and quoted 2-char punctuation must match immediately
  for (const query of ["笔记", "UI", "UI_MIGRATED_OK", '"->"']) {
    const res = service.search({
      query,
      scopes: [...ALL_SEARCH_SCOPES],
      archiveScope: "all",
      sort: "relevance",
      sortDirection: "desc",
      limit: 10,
      offset: 0,
      maxSnippets: 2,
      allowSingleCharFullText: true,
    });
    assert.equal(res.ok, true, `query=${query}`);
    assert.equal(res.totalHits, 1, `expected hit for migrated query=${query}`);
    assert.equal(res.hits[0]!.agentId, "ag-v1");
  }
});

test("boolean pushdown (OR/NOT/regex), inline title/branch ranges, single-char fast path, and cache invalidation", async (t) => {
  const { paseo } = createMockPaseo(makeFixtureRecords());
  const service = new FullSearchService({ paseo, dbPath: ":memory:" });
  t.after(() => service.dispose());
  await service.startSync("incremental");

  // 1. OR query combining two distinct conversations
  const orRes = service.search({
    query: "E_CUSTOM_TOKEN_99 OR lruCache",
    scopes: [...ALL_SEARCH_SCOPES],
    archiveScope: "all",
    sort: "relevance",
    sortDirection: "desc",
    limit: 20,
    offset: 0,
    maxSnippets: 2,
    allowSingleCharFullText: true,
  });
  assert.equal(orRes.ok, true);
  assert.equal(orRes.totalHits, 2);

  // 2. NOT exclusion removes excluded conversation cleanly
  const notRes = service.search({
    query: "(E_CUSTOM_TOKEN_99 OR lruCache) -lruCache",
    scopes: [...ALL_SEARCH_SCOPES],
    archiveScope: "all",
    sort: "relevance",
    sortDirection: "desc",
    limit: 20,
    offset: 0,
    maxSnippets: 2,
    allowSingleCharFullText: true,
  });
  assert.equal(notRes.totalHits, 1);
  assert.equal(notRes.hits[0]!.agentId, "ag-active-1");

  // 3. Inline titleRanges & branchRanges populated accurately
  const titleMatch = service.search({
    query: "完整搜索",
    scopes: [...ALL_SEARCH_SCOPES],
    archiveScope: "all",
    sort: "relevance",
    sortDirection: "desc",
    limit: 20,
    offset: 0,
    maxSnippets: 2,
    allowSingleCharFullText: true,
  });
  assert.equal(titleMatch.totalHits, 1);
  assert.ok(titleMatch.hits[0]!.titleRanges.length >= 1);
  assert.ok(titleMatch.hits[0]!.workspaceRanges.length >= 1);

  // 4. Single-char live-typing protection: allowSingleCharFullText=false -> metadata-fast + shortQueryDeferred
  const deferredSingle = service.search({
    query: "笔", // Only appears in content chunk ("笔记"), NOT in metadata
    scopes: [...ALL_SEARCH_SCOPES],
    archiveScope: "all",
    sort: "relevance",
    sortDirection: "desc",
    limit: 20,
    offset: 0,
    maxSnippets: 2,
    allowSingleCharFullText: false,
  });
  assert.equal(deferredSingle.ok, true);
  assert.equal(deferredSingle.searchMode, "metadata-fast");
  assert.equal(deferredSingle.shortQueryDeferred, true);
  assert.equal(deferredSingle.totalHits, 0);

  // Explicit Enter / force full-text recalls the 1-char content match via SQLite C-side scan
  const forcedSingle = service.search({
    query: "笔",
    scopes: [...ALL_SEARCH_SCOPES],
    archiveScope: "all",
    sort: "relevance",
    sortDirection: "desc",
    limit: 20,
    offset: 0,
    maxSnippets: 2,
    allowSingleCharFullText: true,
  });
  assert.equal(forcedSingle.ok, true);
  assert.equal(forcedSingle.searchMode, "full-text");
  assert.equal(forcedSingle.shortQueryDeferred, false);
  assert.equal(forcedSingle.totalHits, 1);

  // Explicit content field qualifier with 1-char value MUST NOT defer
  const explicitFieldSingle = service.search({
    query: "user:笔",
    scopes: [...ALL_SEARCH_SCOPES],
    archiveScope: "all",
    sort: "relevance",
    sortDirection: "desc",
    limit: 20,
    offset: 0,
    maxSnippets: 2,
    allowSingleCharFullText: false,
  });
  assert.equal(explicitFieldSingle.searchMode, "full-text");
  assert.equal(explicitFieldSingle.shortQueryDeferred, false);
  assert.equal(explicitFieldSingle.totalHits, 1);

  // 5. Server query cache hits on sort/archive/filter/pagination change and invalidates on index write
  const firstSearch = service.search({
    query: "搜索",
    scopes: [...ALL_SEARCH_SCOPES],
    archiveScope: "all",
    sort: "relevance",
    sortDirection: "desc",
    limit: 10,
    offset: 0,
    maxSnippets: 2,
    allowSingleCharFullText: true,
  });
  assert.equal(firstSearch.cached, false);

  const cachedSortSwitch = service.search({
    query: "搜索",
    scopes: [...ALL_SEARCH_SCOPES],
    archiveScope: "active",
    sort: "lastActivity",
    sortDirection: "asc",
    limit: 10,
    offset: 0,
    maxSnippets: 2,
    allowSingleCharFullText: true,
  });
  assert.equal(cachedSortSwitch.cached, true);
  assert.equal(cachedSortSwitch.totalHits, firstSearch.totalHits);

  // Mutating chunks invalidates cache immediately
  service.store.replaceConversationChunks("ag-archived-2", "ep-2", "2026-12-12T00:00:00.000Z", [
    { seq: 1, kind: "user", label: "用户输入", text: "新增搜索命中内容", timestamp: "2026-12-12T00:00:00.000Z" },
  ]);
  const afterMutation = service.search({
    query: "搜索",
    scopes: [...ALL_SEARCH_SCOPES],
    archiveScope: "all",
    sort: "relevance",
    sortDirection: "desc",
    limit: 10,
    offset: 0,
    maxSnippets: 2,
    allowSingleCharFullText: true,
  });
  assert.equal(afterMutation.cached, false);
  assert.equal(afterMutation.totalHits, 2);

  // 6. Real page-only lazy hydration verification: body reads occur ONLY for the 2 conversations on page 1
  const lazyStore = new SearchIndexStore(":memory:");
  t.after(() => lazyStore.close());
  const lazyMetas: ConversationMetadataRow[] = [];
  for (let i = 0; i < 30; i++) {
    const ts = new Date(Date.parse("2026-12-12T10:00:00.000Z") - i * 60_000).toISOString();
    lazyMetas.push({
      agentId: `lazy-${i}`,
      shortId: `lazy-${i}`,
      workspaceId: "ws-lazy",
      workspaceName: "lazy-ws",
      projectKey: "p1",
      projectName: "proj",
      title: `会话 ${i}`,
      branch: "main",
      cwd: "/tmp/lazy",
      provider: "pi",
      model: "gemini",
      status: "idle",
      archived: i >= 15,
      archivedAt: i >= 15 ? ts : null,
      background: false,
      requiresAttention: false,
      attentionReason: null,
      labels: {},
      createdAt: ts,
      updatedAt: ts,
      lastActivityAt: ts,
      lastUserMessageAt: ts,
    });
  }
  lazyStore.upsertConversationsMetadata(lazyMetas, { fullSnapshot: true });
  for (let i = 0; i < 30; i++) {
    const chunks: SearchableChunk[] = Array.from({ length: 10 }, (_, c) => ({
      seq: c + 1,
      kind: c % 2 === 0 ? "user" : "assistant",
      label: c % 2 === 0 ? "用户输入" : "Agent 输出",
      text: `第 ${c} 段包含搜索与分页测试内容`,
      timestamp: lazyMetas[i]!.createdAt,
    }));
    lazyStore.replaceConversationChunks(`lazy-${i}`, "ep", lazyMetas[i]!.updatedAt, chunks);
  }

  let getChunksForAgentsCalls = 0;
  const hydratedChunkIds: number[] = [];
  const origGetForAgents = lazyStore.getChunksForAgents.bind(lazyStore);
  const origGetByIds = lazyStore.getChunkBodiesByIds.bind(lazyStore);
  lazyStore.getChunksForAgents = (...args) => {
    getChunksForAgentsCalls++;
    return origGetForAgents(...args);
  };
  lazyStore.getChunkBodiesByIds = (ids) => {
    hydratedChunkIds.push(...ids);
    return origGetByIds(ids);
  };

  const lazyStats = lazyStore.getStats();
  const lazyRes = executeSearch(
    lazyStore,
    {
      query: "搜索",
      scopes: [...ALL_SEARCH_SCOPES],
      archiveScope: "all",
      sort: "lastActivity",
      sortDirection: "desc",
      limit: 2,
      offset: 0,
      maxSnippets: 2,
      allowSingleCharFullText: true,
    },
    { phase: "idle", metadataReady: true, ...lazyStats, lastSyncedAt: null, error: null },
  );
  assert.equal(lazyRes.ok, true);
  assert.equal(lazyRes.totalHits, 30);
  assert.equal(lazyRes.facets.archivedCounts.all, 30);
  assert.equal(lazyRes.hits.length, 2);
  assert.equal(getChunksForAgentsCalls, 0);
  // 2 conversations on page 1 * maxSnippets(2) = at most 4 chunk bodies hydrated out of 300!
  assert.ok(hydratedChunkIds.length > 0 && hydratedChunkIds.length <= 4, `hydrated ${hydratedChunkIds.length} chunks`);
});

test("differential parity against reference evaluateQueryAst across boolean identity, regex, Unicode, pagination and tab/CRLF highlights", (t) => {
  const store = new SearchIndexStore(":memory:");
  t.after(() => store.close());
  const cache = new SearchQueryCache();

  const baseNow = Date.parse("2026-12-12T12:00:05.000Z");
  const docs: Array<{ meta: ConversationMetadataRow; chunks: SearchableChunk[] }> = [
    {
      meta: {
        agentId: "d-overlap",
        shortId: "d-over",
        workspaceId: "ws-1",
        workspaceName: "alpha-ws",
        projectKey: "p1",
        projectName: "proj",
        title: "alpha 标题",
        branch: "main",
        cwd: "/tmp/a",
        provider: "pi",
        model: "gemini",
        status: "idle",
        archived: false,
        archivedAt: null,
        background: false,
        requiresAttention: false,
        attentionReason: null,
        labels: {},
        createdAt: "2026-12-12T10:00:00.000Z",
        updatedAt: "2026-12-12T11:30:20.000Z",
        lastActivityAt: "2026-12-12T11:30:20.000Z",
        lastUserMessageAt: "2026-12-12T11:30:20.000Z",
      },
      chunks: [
        { seq: 1, kind: "user", label: "用户输入", text: "alpha beta 同一分片命中 42 abc", timestamp: "2026-12-12T10:01:00.000Z" },
        { seq: 2, kind: "tool", label: "工具调用 · bash", text: "\t\r\n\tport 8080 ready", timestamp: "2026-12-12T10:02:00.000Z" },
      ],
    },
    {
      meta: {
        agentId: "d-or-branch",
        shortId: "d-orb",
        workspaceId: "ws-2",
        workspaceName: "beta-ws",
        projectKey: "p1",
        projectName: "proj",
        title: "无absent词的标题",
        branch: "dev",
        cwd: "/tmp/b",
        provider: "claude",
        model: "sonnet",
        status: "idle",
        archived: false,
        archivedAt: null,
        background: false,
        requiresAttention: false,
        attentionReason: null,
        labels: {},
        createdAt: "2026-12-12T09:00:00.000Z",
        updatedAt: "2026-12-12T09:00:00.000Z",
        lastActivityAt: "2026-12-12T09:00:00.000Z",
        lastUserMessageAt: "2026-12-12T09:00:00.000Z",
      },
      chunks: [
        ...Array.from({ length: 6 }, (_, i) => ({
          seq: i + 1,
          kind: "user" as const,
          label: "用户输入",
          text: `foo_item_${i} 独立命中`,
          timestamp: "2026-12-12T09:01:00.000Z",
        })),
        ...Array.from({ length: 6 }, (_, i) => ({
          seq: i + 10,
          kind: "user" as const,
          label: "用户输入",
          text: `bar_item_${i} 另一组独立命中`,
          timestamp: "2026-12-12T09:02:00.000Z",
        })),
        { seq: 30, kind: "assistant", label: "Agent 输出", text: "assistant_only_hit 命中", timestamp: "2026-12-12T09:03:00.000Z" },
        { seq: 31, kind: "tool", label: "工具调用 · check", text: "forbidden_err 1000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000", timestamp: "2026-12-12T09:04:00.000Z" },
      ],
    },
    {
      meta: {
        agentId: "d-unicode-regex",
        shortId: "d-uni",
        workspaceId: "ws-3",
        workspaceName: "uni-ws",
        projectKey: "p1",
        projectName: "proj",
        title: "Unicode与正则边界测试",
        branch: "unicode",
        cwd: "/tmp/u",
        provider: "pi",
        model: "gemini",
        status: "idle",
        archived: true,
        archivedAt: "2026-12-12T08:30:00.000Z",
        background: false,
        requiresAttention: false,
        attentionReason: null,
        labels: {},
        createdAt: "2026-12-12T08:00:00.000Z",
        updatedAt: "2026-12-12T08:00:00.000Z",
        lastActivityAt: "2026-12-12T08:00:00.000Z",
        lastUserMessageAt: "2026-12-12T08:00:00.000Z",
      },
      chunks: [
        { seq: 1, kind: "user", label: "用户输入", text: "Kelvin K · ・・ · ア・ · アー · Σigma · İstanbul · 🔥🚀✨ · 𐐀bc", timestamp: "2026-12-12T08:01:00.000Z" },
        // 30 plain "foo" chunks followed by ONE true regex match "foo7" (verifies no 24-candidate cap drop)
        ...Array.from({ length: 30 }, (_, i) => ({
          seq: i + 2,
          kind: "assistant" as const,
          label: "Agent 输出",
          text: `plain foo text without digit #${i}`,
          timestamp: "2026-12-12T08:02:00.000Z",
        })),
        { seq: 40, kind: "assistant", label: "Agent 输出", text: "finally foo7 matched here", timestamp: "2026-12-12T08:03:00.000Z" },
      ],
    },
    {
      // Isolated Turkish dotted-I conversation with NO other ASCII 'i' in text or label
      meta: {
        agentId: "d-istanbul",
        shortId: "d-ist",
        workspaceId: "ws-4",
        workspaceName: "ist-ws",
        projectKey: "p1",
        projectName: "proj",
        title: "土耳其大写I独立验证",
        branch: "main",
        cwd: "/tmp/ist",
        provider: "pi",
        model: "gemini",
        status: "idle",
        archived: false,
        archivedAt: null,
        background: false,
        requiresAttention: false,
        attentionReason: null,
        labels: {},
        createdAt: "2026-12-12T07:00:00.000Z",
        updatedAt: "2026-12-12T07:00:00.000Z",
        lastActivityAt: "2026-12-12T07:00:00.000Z",
        lastUserMessageAt: "2026-12-12T07:00:00.000Z",
      },
      chunks: [
        { seq: 1, kind: "user", label: "用户输入", text: "İstanbul", timestamp: "2026-12-12T07:01:00.000Z" },
        { seq: 2, kind: "user", label: "用户输入", text: "APİ k<a ſome", timestamp: "2026-12-12T07:02:00.000Z" },
      ],
    },
  ];

  store.upsertConversationsMetadata(
    docs.map((d) => d.meta),
    { fullSnapshot: true },
  );
  for (const d of docs) {
    store.replaceConversationChunks(d.meta.agentId, "ep", d.meta.updatedAt, d.chunks);
  }

  const refDocs: SearchableConversation[] = docs.map((d) => ({ ...d.meta, chunks: d.chunks }));
  const stats = store.getStats();
  const status: IndexStatus = { phase: "idle", metadataReady: true, ...stats, lastSyncedAt: null, error: null };

  const diffQueries = [
    "user:alpha user:beta",
    "user:foo_item OR user:bar_item",
    "(title:absent user:foo_item) OR assistant:assistant_only_hit",
    "user:alpha tool:/[0-9]{2,4}/",
    "user:/\\d{1,3}/",
    "tool:/\\d{100}/",
    "user:/\\u0061bc/",
    "user:/\\x61bc/",
    "user:/\\141bc/",
    "user:/\\x|abc/",
    "user:/\\k<a|b>xyz/",
    "user:/some/iu",
    "in:user title:alpha",
    "user:foo_item -tool:forbidden_err",
    "assistant:/foo\\d/",
    "user:k",
    "user:i",
    "user:tan",
    "user:api",
    "user:用户输入 user:alpha",
    "user:alpha user:用户输入",
    "user:・・",
    "user:ア・",
    "user:・ア",
    "user:アー",
    "user:σigma",
    "user:i\u0307stanbul",
    "user:🔥🚀✨",
    "user:𐐨bc",
  ];

  const allScopes = new Set(ALL_SEARCH_SCOPES);
  for (const query of diffQueries) {
    const parsed = parseSearchQuery(query, baseNow);
    assert.equal(parsed.ok, true, `parse failed: ${query}`);
    if (!parsed.ok) continue;
    const effScopes = parsed.inScopes.length ? new Set(parsed.inScopes) : allScopes;

    const expectedByAgent = new Map<string, { total: number; scopes: string[] }>();
    for (const doc of refDocs) {
      const ev = evaluateQueryAst(doc, parsed.ast, effScopes);
      if (ev.matched) {
        const scopes = ALL_SEARCH_SCOPES.filter((s) => ev.hits.some((h) => h.scope === s));
        expectedByAgent.set(doc.agentId, { total: ev.hits.length, scopes });
      }
    }

    const actual = executeSearch(
      store,
      {
        query,
        scopes: [...ALL_SEARCH_SCOPES],
        archiveScope: "all",
        sort: "relevance",
        sortDirection: "desc",
        limit: 50,
        offset: 0,
        maxSnippets: 2,
        allowSingleCharFullText: true,
      },
      status,
      baseNow,
      cache,
    );
    assert.equal(actual.ok, true, `search failed: ${query}`);
    assert.deepEqual(
      new Set(actual.hits.map((h) => h.agentId)),
      new Set(expectedByAgent.keys()),
      `membership mismatch for query: ${query}`,
    );

    for (const hit of actual.hits) {
      const exp = expectedByAgent.get(hit.agentId)!;
      assert.equal(hit.totalMatches, exp.total, `totalMatches mismatch for ${query} on ${hit.agentId}`);
      assert.deepEqual(hit.matchedScopes, exp.scopes, `matchedScopes mismatch for ${query} on ${hit.agentId}`);

      // Verify detail endpoint agrees with list & reference evaluator
      const detail = executeConversationMatches(
        store,
        { agentId: hit.agentId, query, scopes: [...ALL_SEARCH_SCOPES], limit: 100, offset: 0 },
        baseNow,
      );
      assert.equal(detail.totalMatches, exp.total, `detail totalMatches mismatch for ${query} on ${hit.agentId}`);
      assert.equal(detail.snippets.length, exp.total, `detail snippet count mismatch for ${query} on ${hit.agentId}`);
    }
  }

  // Verify AND same-chunk overlap sets hasMoreSnippets=false and merges both highlights
  const overlap = executeSearch(
    store,
    {
      query: "user:alpha user:beta",
      scopes: [...ALL_SEARCH_SCOPES],
      archiveScope: "all",
      sort: "relevance",
      sortDirection: "desc",
      limit: 10,
      offset: 0,
      maxSnippets: 2,
      allowSingleCharFullText: true,
    },
    status,
    baseNow,
    cache,
  );
  assert.equal(overlap.hits[0]!.totalMatches, 1);
  assert.equal(overlap.hits[0]!.hasMoreSnippets, false);
  assert.equal(overlap.hits[0]!.snippets[0]!.ranges.length, 2);

  // Verify Turkish dotted-I coordinate mapping: "tan" in "İstanbul" highlights "tan" (NOT "anb"!)
  const istTan = executeSearch(
    store,
    {
      query: "user:tan",
      scopes: [...ALL_SEARCH_SCOPES],
      archiveScope: "all",
      sort: "relevance",
      sortDirection: "desc",
      limit: 10,
      offset: 0,
      maxSnippets: 2,
      allowSingleCharFullText: true,
    },
    status,
    baseNow,
    cache,
  );
  const istHit = istTan.hits.find((h) => h.agentId === "d-istanbul");
  assert.ok(istHit);
  const istSnip = istHit!.snippets[0]!;
  assert.equal(istSnip.text.slice(istSnip.ranges[0]!.start, istSnip.ranges[0]!.start + istSnip.ranges[0]!.length), "tan");

  // Verify same-chunk label + text merge highlights BOTH label and body accurately in both orders
  for (const orderQuery of ["user:用户输入 user:alpha", "user:alpha user:用户输入"]) {
    const mergedRes = executeSearch(
      store,
      {
        query: orderQuery,
        scopes: [...ALL_SEARCH_SCOPES],
        archiveScope: "all",
        sort: "relevance",
        sortDirection: "desc",
        limit: 10,
        offset: 0,
        maxSnippets: 2,
        allowSingleCharFullText: true,
      },
      status,
      baseNow,
      cache,
    );
    const snip = mergedRes.hits[0]!.snippets[0]!;
    const highlightedTexts = snip.ranges.map((r) => snip.text.slice(r.start, r.start + r.length));
    assert.ok(highlightedTexts.includes("用户输入"), `missing label highlight for ${orderQuery}: ${JSON.stringify(highlightedTexts)}`);
    assert.ok(highlightedTexts.includes("alpha"), `missing body highlight for ${orderQuery}: ${JSON.stringify(highlightedTexts)}`);
  }

  // Verify OR totalMatches is independent of maxSnippets (2 vs 10 both yield 12!)
  const orMax2 = executeSearch(
    store,
    {
      query: "user:foo_item OR user:bar_item",
      scopes: [...ALL_SEARCH_SCOPES],
      archiveScope: "all",
      sort: "relevance",
      sortDirection: "desc",
      limit: 10,
      offset: 0,
      maxSnippets: 2,
      allowSingleCharFullText: true,
    },
    status,
    baseNow,
    cache,
  );
  const orMax10 = executeSearch(
    store,
    {
      query: "user:foo_item OR user:bar_item",
      scopes: [...ALL_SEARCH_SCOPES],
      archiveScope: "all",
      sort: "relevance",
      sortDirection: "desc",
      limit: 10,
      offset: 0,
      maxSnippets: 10,
      allowSingleCharFullText: true,
    },
    status,
    baseNow,
    cache,
  );
  assert.equal(orMax2.hits[0]!.totalMatches, 12);
  assert.equal(orMax10.hits[0]!.totalMatches, 12);

  // Verify Tab + CRLF before match does NOT shift highlight range
  const rawWithTabs = "\t\r\n\tport 8080 ready";
  const matchIdx = rawWithTabs.indexOf("8080");
  const compactSnip = buildContextSnippet(rawWithTabs, [{ start: matchIdx, length: 4 }], 40, 120, false);
  const detailSnip = buildContextSnippet(rawWithTabs, [{ start: matchIdx, length: 4 }], 40, 120, true);
  assert.equal(
    compactSnip.text.slice(compactSnip.ranges[0]!.start, compactSnip.ranges[0]!.start + compactSnip.ranges[0]!.length),
    "8080",
  );
  assert.equal(
    detailSnip.text.slice(detailSnip.ranges[0]!.start, detailSnip.ranges[0]!.start + detailSnip.ranges[0]!.length),
    "8080",
  );

  // Verify relative-date query is never served stale within the same minute
  const t1 = Date.parse("2026-12-12T12:00:05.000Z"); // d-overlap (11:30:20) is 29m45s ago -> IN
  const t2 = Date.parse("2026-12-12T12:00:45.000Z"); // d-overlap (11:30:20) is 30m25s ago -> OUT
  const rel1 = executeSearch(
    store,
    {
      query: "active:30m",
      scopes: [...ALL_SEARCH_SCOPES],
      archiveScope: "all",
      sort: "relevance",
      sortDirection: "desc",
      limit: 10,
      offset: 0,
      maxSnippets: 2,
      allowSingleCharFullText: true,
    },
    status,
    t1,
    cache,
  );
  const rel2 = executeSearch(
    store,
    {
      query: "active:30m",
      scopes: [...ALL_SEARCH_SCOPES],
      archiveScope: "all",
      sort: "relevance",
      sortDirection: "desc",
      limit: 10,
      offset: 0,
      maxSnippets: 2,
      allowSingleCharFullText: true,
    },
    status,
    t2,
    cache,
  );
  assert.equal(rel1.totalHits, 1);
  assert.equal(rel2.totalHits, 0);

  // Verify >200 matching chunks detail pagination has exact stable total & zero duplicate/omitted IDs
  const bigChunks: SearchableChunk[] = Array.from({ length: 260 }, (_, idx) => ({
    seq: idx + 1,
    kind: "assistant",
    label: "Agent 输出",
    text: `chunk_bulk_needle_${idx}`,
    timestamp: "2026-12-12T10:00:00.000Z",
  }));
  store.replaceConversationChunks("d-overlap", "ep-big", "2026-12-12T11:30:20.000Z", bigChunks);
  const seenIds = new Set<string>();
  let offset = 0;
  let pages = 0;
  while (true) {
    const p = executeConversationMatches(
      store,
      { agentId: "d-overlap", query: "chunk_bulk_needle", scopes: [...ALL_SEARCH_SCOPES], limit: 60, offset },
      baseNow,
    );
    assert.equal(p.totalMatches, 260);
    for (const s of p.snippets) {
      assert.equal(seenIds.has(s.id), false, `duplicate snippet ${s.id}`);
      seenIds.add(s.id);
    }
    pages++;
    if (!p.hasMore) break;
    offset += p.snippets.length;
  }
  assert.equal(seenIds.size, 260);
  assert.equal(pages, 5);
});

test("v1 migration handles triggers, orphan rows, reopen, empty DB and repeated FTS delete/replace mutations", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-full-search-mig-full-"));
  const dbPath = join(dir, "index.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    PRAGMA foreign_keys = OFF;
    CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO schema_meta (key, value) VALUES ('version', '1');
    CREATE TABLE conversations (
      agent_id TEXT PRIMARY KEY, short_id TEXT NOT NULL, workspace_id TEXT, workspace_name TEXT,
      project_key TEXT, project_name TEXT, title TEXT NOT NULL, branch TEXT, cwd TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT, status TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT, background INTEGER NOT NULL DEFAULT 0, requires_attention INTEGER NOT NULL DEFAULT 0,
      attention_reason TEXT, labels_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, last_activity_at TEXT NOT NULL, last_user_message_at TEXT,
      timeline_epoch TEXT, timeline_indexed_updated_at TEXT, content_indexed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agent_id TEXT NOT NULL,
      seq INTEGER NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, text TEXT NOT NULL, timestamp TEXT
    );
    CREATE INDEX idx_chunks_agent_kind ON chunks(agent_id, kind, seq);
    CREATE VIRTUAL TABLE chunks_fts USING fts5(agent_id UNINDEXED, kind UNINDEXED, label, text, content='chunks', content_rowid='id', tokenize='trigram');
    CREATE TRIGGER chunks_ai AFTER INSERT ON chunks BEGIN
      INSERT INTO chunks_fts(rowid, agent_id, kind, label, text) VALUES (new.id, new.agent_id, new.kind, new.label, new.text);
    END;
    CREATE TRIGGER chunks_ad AFTER DELETE ON chunks BEGIN
      INSERT INTO chunks_fts(chunks_fts, rowid, agent_id, kind, label, text) VALUES ('delete', old.id, old.agent_id, old.kind, old.label, old.text);
    END;
    CREATE TRIGGER chunks_au AFTER UPDATE ON chunks BEGIN
      INSERT INTO chunks_fts(chunks_fts, rowid, agent_id, kind, label, text) VALUES ('delete', old.id, old.agent_id, old.kind, old.label, old.text);
      INSERT INTO chunks_fts(rowid, agent_id, kind, label, text) VALUES (new.id, new.agent_id, new.kind, new.label, new.text);
    END;
    INSERT INTO conversations (
      agent_id, short_id, workspace_id, workspace_name, project_key, project_name,
      title, branch, cwd, provider, model, status, archived, archived_at,
      background, requires_attention, attention_reason, labels_json,
      created_at, updated_at, last_activity_at, last_user_message_at,
      timeline_epoch, timeline_indexed_updated_at, content_indexed
    ) VALUES (
      'ag-keep', 'ag-keep', 'ws-1', 'ws', 'p1', 'proj', '保留会话', 'main', '/tmp', 'pi', 'gemini', 'closed', 1, '2026-11-01T00:00:00.000Z',
      0, 0, NULL, '{}', '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z', '2026-11-02T00:00:00.000Z', NULL,
      'ep-1', '2026-11-02T00:00:00.000Z', 1
    );
    INSERT INTO chunks (agent_id, seq, kind, label, text, timestamp) VALUES ('ag-keep', 1, 'user', '用户输入', '旧版触发器与孤儿分片迁移测试', '2026-11-02T00:00:00.000Z');
    INSERT INTO chunks (agent_id, seq, kind, label, text, timestamp) VALUES ('ag-orphan', 1, 'user', '用户输入', 'ORPHAN_SHOULD_BE_DROPPED', '2026-11-02T00:00:00.000Z');
  `);
  legacy.close();

  // First open migrates cleanly without choking on triggers or orphan row
  const s1 = new SearchIndexStore(dbPath);
  assert.equal(s1.getConfigMarker("version"), "2");
  assert.equal(s1.getStats().totalChunks, 1);
  assert.equal(s1.findChunkRefsByTrigram("ORPHAN_SHOULD_BE_DROPPED", ["user"]).size, 0);
  assert.equal(s1.findChunkRefsByBigram("迁移", ["user"]).size, 1);
  s1.close();

  // Second open reuses migrated v2 schema cleanly and survives repeated FTS tombstone/delete/replace cycles
  const s2 = new SearchIndexStore(dbPath);
  t.after(() => s2.close());
  for (let round = 0; round < 12; round++) {
    s2.replaceConversationChunks("ag-keep", `ep-${round}`, `2026-11-0${(round % 9) + 1}T00:00:00.000Z`, [
      { seq: 1, kind: "user", label: "用户输入", text: `轮次${round} TOKEN_ROUND_${round} 短词${round}`, timestamp: null },
      // Truly zero eligible bigrams in BOTH label AND text (only punctuation), still indexed in trigram!
      { seq: 2, kind: "tool", label: "---", text: "...", timestamp: null },
    ]);
  }
  assert.equal(s2.findChunkRefsByTrigram("TOKEN_ROUND_11", ["user"]).size, 1);
  assert.equal(s2.findChunkRefsByTrigram("...", ["tool"]).size, 1);
  assert.equal(s2.findChunkRefsByTrigram("TOKEN_ROUND_0", ["user"]).size, 0);
  assert.equal(s2.findChunkRefsByBigram("迁移", ["user"]).size, 0);

  s2.clearAllContentIndex();
  assert.equal(s2.getStats().totalChunks, 0);
  assert.equal(s2.findChunkRefsByTrigram("TOKEN_ROUND_11", ["user"]).size, 0);
  assert.equal(s2.findChunkRefsByTrigram("...", ["tool"]).size, 0);
});
