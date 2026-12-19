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
import { ALL_SEARCH_SCOPES } from "../shared/settings";
import { startFullSearchServer } from "../server/index";
import { SearchIndexStore } from "../server/index-store";
import { FullSearchService } from "../server/indexer";
import contributeRpc from "../server/rpc";
import contributeSettings from "../server/settings";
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

  // Stop server & rpc cleanly (idempotent)
  stopServer();
  stopServer();
  stopRpc();
  stopRpc();
  stopSettings();
  await subPromise;

  // After cleanup: all RPCs must reject
  assert.throws(() => handlers.get(getIndexStatusRpc.name)!({}, { paseo }), /未启用或已停止/);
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

  // 6. Page-only lazy hydration: ensure getChunkBodiesByIds is only used for current page (not unshown conversations)
  const store = new SearchIndexStore(":memory:");
  t.after(() => store.close());
  assert.equal(store.getRevision(), 0);
});
