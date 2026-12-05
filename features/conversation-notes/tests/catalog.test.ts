import assert from "node:assert/strict";
import test from "node:test";
import { catalogRows, filterCatalogRows, loadCatalog, searchCatalogNotes, type NoteActivity } from "../client/catalog";
import { formatRelativeTime } from "../client/time";
import { MAX_SNIPPET_LENGTH, noteSummaries, PRESENCE_BATCH_SIZE, searchNotes, type NoteSummary } from "../shared/contracts";
import { noteSnippet } from "../shared/snippet";
import { deferred } from "./deferred";

type Client = Parameters<typeof loadCatalog>[0];
const source = (id: string, title: string, archivedAt: string | null = null) => ({
  agent: { id, title, workspaceId: "w1", archivedAt, cwd: "/user/checkout" },
});
const makeSummary = (
  sessionId: string,
  snippet: string,
  createdAt: number,
  updatedAt: number,
  extra: Partial<NoteSummary> = {},
): NoteSummary => ({
  sessionId,
  snippet,
  createdAt,
  updatedAt,
  pinned: false,
  todoTotal: 0,
  todoDone: 0,
  charCount: snippet.length,
  ...extra,
});
const activity: NoteActivity = { version: 0, drafts: new Map(), saved: new Map() };

test("catalog reads every directory page and overlays newer saves and drafts on a stale list", async () => {
  const batches: string[][] = [];
  const pages: (string | undefined)[] = [];
  const entries = Array.from({ length: 200 }, (_, i) => source(`unused-${i}`, `无笔记会话 ${i}`));
  const client = {
    paseo: { agents: { async list(query: { page: { cursor?: string } }) {
      pages.push(query.page.cursor);
      if (!query.page.cursor) return { entries, pageInfo: { hasMore: true, nextCursor: "next" } };
      return { entries: [source("a", "设计"), source("b", "发布", "2026-11-20"), source("c", "问题")], pageInfo: { hasMore: false } };
    } } },
    async rpc({ name }: { name: string }, { sessionIds }: { sessionIds: string[] }) {
      assert.equal(name, noteSummaries.name);
      batches.push(sessionIds);
      return sessionIds.includes("a")
        ? { notes: [makeSummary("a", "旧设计", 5, 10), makeSummary("b", "发布条目", 8, 15)], unreadable: ["c"] }
        : { notes: [], unreadable: [] };
    },
  } as unknown as Client;
  const catalog = await loadCatalog(client, activity.version, new AbortController().signal);
  assert.deepEqual(pages, [undefined, "next"]);
  assert.deepEqual(batches.map((batch) => batch.length), [PRESENCE_BATCH_SIZE, PRESENCE_BATCH_SIZE, PRESENCE_BATCH_SIZE, 11]);
  assert.deepEqual(catalogRows(catalog, activity).map(({ id, archived, unreadable }) => [id, archived, unreadable]),
    [["b", true, false], ["a", false, false], ["c", false, true]]);
  const rows = catalogRows(catalog, {
    version: 1,
    saved: new Map([
      ["a", { version: 1, note: makeSummary("a", "刚保存", 5, 30, { todoTotal: 2, todoDone: 1, pinned: true }) }],
      ["b", { version: 1, note: null }],
    ]),
    drafts: new Map([["unused-0", "# 未保存\n- [ ] 待办"]]),
  });
  assert.deepEqual(rows.find(({ id }) => id === "a"), {
    id: "a",
    workspaceId: "w1",
    title: "设计",
    location: "checkout",
    archived: false,
    sessionCreatedAt: undefined,
    sessionUpdatedAt: undefined,
    snippet: "刚保存",
    noteCreatedAt: 5,
    noteUpdatedAt: 30,
    pinned: true,
    todoTotal: 2,
    todoDone: 1,
    charCount: 3,
    draft: false,
    unreadable: false,
  });
  assert.equal(rows[0]?.id, "a");
  assert.equal(rows.some(({ id }) => id === "b"), false);
  const draftRow = rows.find(({ id }) => id === "unused-0");
  assert.equal(draftRow?.snippet, "未保存 待办");
  assert.equal(draftRow?.todoTotal, 1);
  assert.equal(draftRow?.todoDone, 0);
});

test("all five sort keys support both directions, keep unknown dates last, and float pinned notes first", async () => {
  const sources = [
    { id: "a", title: "会话 2", createdAt: "2026-11-18", updatedAt: "2026-11-20" },
    { id: "b", title: "会话 10", createdAt: "2026-11-19", updatedAt: "2026-11-19" },
    { id: "c", title: "会话 1", createdAt: "2026-11-17", updatedAt: "2026-11-21" },
    { id: "d", title: "会话 20", createdAt: "invalid" },
  ];
  const client = {
    paseo: { agents: { list: async () => ({ entries: sources.map((agent) => ({ agent })), pageInfo: { hasMore: false } }) } },
    rpc: async () => ({ notes: [
      makeSummary("a", "A", 10, 40),
      makeSummary("b", "B", 20, 20),
      makeSummary("c", "C", 30, 30),
    ], unreadable: ["d"] }),
  } as unknown as Client;
  const catalog = await loadCatalog(client, 0, new AbortController().signal);
  const order = (key: NonNullable<Parameters<typeof catalogRows>[2]>["key"], direction: "asc" | "desc") =>
    catalogRows(catalog, activity, { key, direction }).map(({ id }) => id).join("");
  assert.equal(order("name", "asc"), "cabd");
  assert.equal(order("name", "desc"), "dbac");
  assert.equal(order("noteCreatedAt", "asc"), "abcd");
  assert.equal(order("noteCreatedAt", "desc"), "cbad");
  assert.equal(order("noteUpdatedAt", "asc"), "bcad");
  assert.equal(order("noteUpdatedAt", "desc"), "acbd");
  assert.equal(order("sessionCreatedAt", "asc"), "cabd");
  assert.equal(order("sessionCreatedAt", "desc"), "bacd");
  assert.equal(order("sessionUpdatedAt", "asc"), "bacd");
  assert.equal(order("sessionUpdatedAt", "desc"), "cabd");

  // Pinning "b" floats it above "a", "c", "d".
  const pinnedOrder = catalogRows(catalog, {
    version: 1,
    drafts: new Map(),
    saved: new Map([["b", { version: 1, note: makeSummary("b", "B", 20, 20, { pinned: true }) }]]),
  }, { key: "noteUpdatedAt", direction: "desc" }).map(({ id }) => id).join("");
  assert.equal(pinnedOrder, "bacd");
});

test("filterCatalogRows supports active, todo, archived, and full-text match map", async () => {
  const client = {
    paseo: { agents: { list: async () => ({
      entries: [source("a", "活跃有待办"), source("b", "已完成待办"), source("c", "归档会话", "2026-11-20")],
      pageInfo: { hasMore: false },
    }) } },
    rpc: async () => ({
      notes: [
        makeSummary("a", "摘要A", 1, 30, { todoTotal: 2, todoDone: 1 }),
        makeSummary("b", "摘要B", 1, 20, { todoTotal: 2, todoDone: 2 }),
        makeSummary("c", "摘要C", 1, 10, { todoTotal: 1, todoDone: 0 }),
      ],
      unreadable: [],
    }),
  } as unknown as Client;
  const catalog = await loadCatalog(client, 0, new AbortController().signal);
  const rows = catalogRows(catalog, activity);
  assert.deepEqual(filterCatalogRows(rows, "active", "").map((r) => r.id), ["a", "b"]);
  assert.deepEqual(filterCatalogRows(rows, "archived", "").map((r) => r.id), ["c"]);
  assert.deepEqual(filterCatalogRows(rows, "todo", "").map((r) => r.id), ["a", "c"]);
  assert.deepEqual(
    filterCatalogRows(rows, "all", "deepkeyword", new Map([["b", "…deepkeyword…"]])).map((r) => r.id),
    ["b"],
  );
});

test("searchCatalogNotes batches requests and respects abort signal", async () => {
  const seenBatches: number[] = [];
  const client = {
    rpc: async ({ name }: { name: string }, input: { sessionIds: string[]; query: string }) => {
      assert.equal(name, searchNotes.name);
      seenBatches.push(input.sessionIds.length);
      return { matches: input.sessionIds.includes("s-70") ? [{ sessionId: "s-70", excerpt: "匹配内容" }] : [] };
    },
  } as unknown as Client;
  const ids = Array.from({ length: 75 }, (_, i) => `s-${i}`);
  const result = await searchCatalogNotes(client, ids, "匹配", new AbortController().signal);
  assert.deepEqual(seenBatches, [PRESENCE_BATCH_SIZE, 11]);
  assert.equal(result.get("s-70"), "匹配内容");
});

test("an abandoned catalog ignores a late summary and an invalid cursor is rejected", async () => {
  const summary = deferred<{ notes: []; unreadable: [] }>();
  let started = false;
  const client = {
    paseo: { agents: { list: async () => ({ entries: [source("id", "会话")], pageInfo: { hasMore: false } }) } },
    rpc: () => { started = true; return summary.promise; },
  } as unknown as Client;
  const abort = new AbortController();
  const pending = loadCatalog(client, 0, abort.signal);
  await Promise.resolve();
  assert.equal(started, true);
  abort.abort();
  summary.resolve({ notes: [], unreadable: [] });
  await assert.rejects(pending, /已取消/);
  const looping = { ...client, paseo: { agents: { list: async () => ({ entries: [], pageInfo: { hasMore: true, nextCursor: "repeat" } }) } } } as unknown as Client;
  await assert.rejects(loadCatalog(looping, 0, new AbortController().signal), /分页无效/);
});

test("snippets stay bounded, strip list syntax, do not split an emoji, and formatRelativeTime handles ranges", () => {
  assert.equal(noteSnippet("# 标题\n> - [X] 第一项\n\n  2. 第二项"), "标题 第一项 第二项");
  assert.equal(noteSnippet("a".repeat(MAX_SNIPPET_LENGTH - 2) + "🙂后文"), "a".repeat(MAX_SNIPPET_LENGTH - 2) + "…");
  assert.equal(noteSnippet("> ".repeat(8000) + "正文"), "正文");
  const now = new Date(2026, 11, 5, 20, 30, 0).getTime();
  assert.equal(formatRelativeTime(now - 10_000, now), "刚刚");
  assert.equal(formatRelativeTime(now - 5 * 60_000, now), "5 分钟前");
  assert.equal(formatRelativeTime(new Date(2026, 11, 5, 9, 5, 0).getTime(), now), "今天 09:05");
  assert.equal(formatRelativeTime(new Date(2026, 11, 4, 18, 20, 0).getTime(), now), "昨天 18:20");
  assert.equal(formatRelativeTime(new Date(2026, 10, 21, 12, 0, 0).getTime(), now), "11月21日");
  assert.equal(formatRelativeTime(new Date(2025, 4, 3, 12, 0, 0).getTime(), now), "2025/5/3");
});
