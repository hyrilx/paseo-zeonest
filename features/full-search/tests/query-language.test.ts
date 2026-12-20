import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateQueryAst,
  extractFtsPrefilterClauses,
  extractSafeRegexLiteral,
  isBareSingleCharQuery,
  parseDateExpression,
  parseSearchQuery,
  type SearchableConversation,
} from "../shared/query-language";
import { ALL_SEARCH_SCOPES, preferences } from "../shared/settings";

const NOW = Date.parse("2026-12-12T12:00:00.000Z");

function sampleDoc(overrides: Partial<SearchableConversation> = {}): SearchableConversation {
  return {
    agentId: "agent-1111-2222-3333",
    shortId: "agent-1",
    workspaceId: "ws-1",
    workspaceName: "paltry-jellyfish",
    projectName: "paseo-zeonest",
    title: "完整搜索面板设计与实现",
    branch: "feature/full-search-panel",
    cwd: "/Users/hyrilx/dev/paseo-zeonest",
    provider: "pi",
    model: "deepseek/deepseek-flash",
    status: "idle",
    archived: false,
    archivedAt: null,
    background: false,
    requiresAttention: false,
    attentionReason: null,
    labels: { env: "dev", priority: "high" },
    createdAt: "2026-12-10T08:00:00.000Z",
    updatedAt: "2026-12-11T15:30:00.000Z",
    lastActivityAt: "2026-12-11T15:30:00.000Z",
    lastUserMessageAt: "2026-12-11T15:25:00.000Z",
    chunks: [
      {
        seq: 1,
        kind: "user",
        label: "用户输入",
        text: "请帮我新增一个完整搜索子功能，支持 query language 和归档对话。",
        timestamp: "2026-12-10T08:01:00.000Z",
      },
      {
        seq: 2,
        kind: "thinking",
        label: "思考过程",
        text: "需要使用 SQLite FTS5 trigram 分词来处理中文与代码标识符。",
        timestamp: "2026-12-10T08:02:00.000Z",
      },
      {
        seq: 3,
        kind: "tool",
        label: "工具调用 · shell",
        text: "npm run typecheck\nError code ECONNREFUSED 127.0.0.1:6799",
        timestamp: "2026-12-10T08:03:00.000Z",
      },
      {
        seq: 4,
        kind: "assistant",
        label: "Agent 输出",
        text: "已完成 query-language.ts 解析器，并通过全部单元测试。",
        timestamp: "2026-12-11T15:30:00.000Z",
      },
    ],
    ...overrides,
  };
}

test("preferences schema parses empty object with full defaults", () => {
  const parsed = preferences.schema.parse({});
  assert.deepEqual(parsed.defaultScopes, [...ALL_SEARCH_SCOPES]);
  assert.equal(parsed.defaultArchiveScope, "all");
  assert.equal(parsed.includeBackground, false);
  assert.equal(parsed.defaultSort, "relevance");
  assert.equal(parsed.defaultGroupBy, "none");
  assert.equal(parsed.maxToolOutputChars, 65_536);
  assert.equal(parsed.maxSnippetMatches, 2);
});

test("query language parses implicit AND, exact phrases, OR, parentheses and negation", () => {
  const all = new Set(ALL_SEARCH_SCOPES);
  const doc = sampleDoc();

  const q1 = parseSearchQuery('"query language" (trigram OR nonexistent) -deprecated', NOW);
  assert.equal(q1.ok, true);
  if (!q1.ok) return;
  const r1 = evaluateQueryAst(doc, q1.ast, all);
  assert.equal(r1.matched, true);
  assert.ok(r1.hits.some((h) => h.scope === "user"));
  assert.ok(r1.hits.some((h) => h.scope === "thinking"));

  // Negation rejects matching doc
  const q2 = parseSearchQuery("SQLite -trigram", NOW);
  assert.equal(q2.ok, true);
  if (!q2.ok) return;
  assert.equal(evaluateQueryAst(doc, q2.ast, all).matched, false);

  // Negated parenthesized group
  const q3 = parseSearchQuery("SQLite -(foo OR ECONNREFUSED)", NOW);
  assert.equal(q3.ok, true);
  if (!q3.ok) return;
  assert.equal(evaluateQueryAst(doc, q3.ast, all).matched, false);

  // Lowercase "or" / "and" treated as literal search words, not boolean operators
  const q4 = parseSearchQuery("and or", NOW);
  assert.equal(q4.ok, true);
  if (!q4.ok) return;
  assert.equal(q4.ast?.type, "and");
});

test("query language supports metadata, content, flag, scope and date qualifiers", () => {
  const all = new Set(ALL_SEARCH_SCOPES);
  const doc = sampleDoc();

  const okCases = [
    "title:完整搜索 ws:paltry branch:full-search path:/Users/hyrilx/dev",
    "provider:pi model:deepseek status:idle label:priority=high id:agent-1",
    "user:归档 thinking:FTS5 tool:ECONNREFUSED assistant:单元测试",
    "is:active -is:archived archived:false",
    "active:7d created:2026-12-09..2026-12-11",
    "active:<=48h created:>=2026-12-10",
    "tool:/ECONN\\w+\\s+127\\.0\\.0\\.1/i",
    "(/ECONNREFUSED|trigram/i) status:idle",
    "in:tool typecheck",
  ];

  for (const query of okCases) {
    const parsed = parseSearchQuery(query, NOW);
    assert.equal(parsed.ok, true, `Expected query to parse: ${query}`);
    if (!parsed.ok) continue;
    const effective = parsed.inScopes.length ? new Set(parsed.inScopes) : all;
    const res = evaluateQueryAst(doc, parsed.ast, effective);
    assert.equal(res.matched, true, `Expected doc to match: ${query}`);
  }

  const missCases = [
    "is:archived",
    "archived:true",
    "active:>7d",
    "created:<2026-12-09",
    "user:FTS5", // FTS5 is in thinking, not user
    "in:user FTS5",
  ];

  for (const query of missCases) {
    const parsed = parseSearchQuery(query, NOW);
    assert.equal(parsed.ok, true, `Expected query to parse: ${query}`);
    if (!parsed.ok) continue;
    const effective = parsed.inScopes.length ? new Set(parsed.inScopes) : all;
    const res = evaluateQueryAst(doc, parsed.ast, effective);
    assert.equal(res.matched, false, `Expected doc NOT to match: ${query}`);
  }
});

test("date expression resolver handles relative durations, keywords and open ranges", () => {
  const bToday = parseDateExpression("today", NOW);
  assert.ok(bToday && bToday.min !== null && bToday.max === null);

  const bYesterday = parseDateExpression("yesterday", NOW);
  assert.ok(bYesterday && bYesterday.min !== null && bYesterday.max !== null && bYesterday.min < bYesterday.max);

  const bOlder = parseDateExpression(">7d", NOW);
  assert.ok(bOlder && bOlder.min === null && bOlder.max === NOW - 7 * 86_400_000 && bOlder.maxInclusive === false);

  const bWithin = parseDateExpression("<=24h", NOW);
  assert.ok(bWithin && bWithin.min === NOW - 24 * 3_600_000 && bWithin.max === null && bWithin.minInclusive === true);

  const bOpen = parseDateExpression("*..2026-12-10", NOW);
  assert.ok(bOpen && bOpen.min === null && bOpen.max !== null);

  assert.equal(parseDateExpression("2026-12-12..2026-12-01", NOW), null);
  assert.equal(parseDateExpression("not-a-date", NOW), null);
});

test("query language reports structured errors on malformed input instead of throwing", () => {
  const invalidCases = [
    '"unclosed quote',
    "(a OR b",
    "a OR b)",
    "()",
    "OR foo",
    "foo OR",
    "foo AND",
    "-",
    "title:",
    "is:unknown",
    "archived:maybe",
    "in:invalid",
    "created:bogus",
    "//",
    "/[unclosed/i",
    "/(unclosed/i",
    "/(a+)+/i",
    "/valid/ii",
  ];

  for (const raw of invalidCases) {
    const res = parseSearchQuery(raw, NOW);
    assert.equal(res.ok, false, `Expected failure for: ${raw}`);
    if (!res.ok) {
      assert.ok(res.error.message.length > 0);
      assert.ok(res.error.start >= 0 && res.error.end >= res.error.start);
    }
  }

  // Unix paths must parse as literal terms, not invalid regexes
  for (const pathQuery of ["/tmp/x", "/Users/hyrilx/dev", "path:/tmp/app"]) {
    const res = parseSearchQuery(pathQuery, NOW);
    assert.equal(res.ok, true, `Expected path to parse cleanly: ${pathQuery}`);
  }
});

test("FTS5 prefilter extraction stays sound across AND, OR, negation and short terms", () => {
  const all = new Set(ALL_SEARCH_SCOPES);
  const p1 = parseSearchQuery("完整搜索 tool:ECONNREFUSED -ignored 笔记", NOW);
  assert.equal(p1.ok, true);
  if (!p1.ok) return;
  const clauses = extractFtsPrefilterClauses(p1.ast, all);
  assert.deepEqual(clauses, [
    { term: "完整搜索", scopes: [...ALL_SEARCH_SCOPES] },
    { term: "ECONNREFUSED", scopes: ["tool"] },
  ]);

  // OR at top level produces no mandatory single-term prefilter clause
  const p2 = parseSearchQuery("完整搜索 OR ECONNREFUSED", NOW);
  assert.equal(p2.ok, true);
  if (!p2.ok) return;
  assert.deepEqual(extractFtsPrefilterClauses(p2.ast, all), []);
});

test("isBareSingleCharQuery identifies only live-typing single-char free terms", () => {
  const check = (raw: string) => {
    const parsed = parseSearchQuery(raw, NOW);
    assert.equal(parsed.ok, true);
    return parsed.ok ? isBareSingleCharQuery(parsed) : false;
  };
  assert.equal(check("s"), true);
  assert.equal(check("搜"), true);
  assert.equal(check("  搜  "), true);
  assert.equal(check(""), false);
  assert.equal(check("搜索"), false);
  assert.equal(check("ui"), false);
  assert.equal(check('"s"'), false);
  assert.equal(check("/s/"), false);
  assert.equal(check("tool:s"), false);
  assert.equal(check("title:s"), false);
  assert.equal(check("-s"), false);
});

test("extractSafeRegexLiteral conservatively extracts mandatory literal runs for index prefiltering", () => {
  assert.equal(extractSafeRegexLiteral("ECONN\\w+"), "ECONN");
  assert.equal(extractSafeRegexLiteral("完整搜索.*优化"), "完整搜索");
  assert.equal(extractSafeRegexLiteral("foo_bar\\d{2,4}"), "foo_bar");
  assert.equal(extractSafeRegexLiteral("foo|bar"), null);
  assert.equal(extractSafeRegexLiteral("(foo)?bar"), "bar");
  assert.equal(extractSafeRegexLiteral("ab?cd"), null);
  assert.equal(extractSafeRegexLiteral("\\d+"), null);
  // Quantifier contents and multi-char escape sequences must NEVER leak as mandatory literals
  assert.equal(extractSafeRegexLiteral("\\d{1,3}"), null);
  assert.equal(extractSafeRegexLiteral("\\d{100}"), null);
  assert.equal(extractSafeRegexLiteral("\\u0061bc"), null);
  assert.equal(extractSafeRegexLiteral("\\x61bc"), null);
  assert.equal(extractSafeRegexLiteral("\\u{1F600}abc"), "abc");
  assert.equal(extractSafeRegexLiteral("\\p{Script=Han}abc"), null);
  assert.equal(extractSafeRegexLiteral("\\P{N}abc"), null);
  assert.equal(extractSafeRegexLiteral("\\k<a|b>xyz"), null);
  assert.equal(extractSafeRegexLiteral("abc{0,2}"), null);
  assert.equal(extractSafeRegexLiteral("abc{1,3}"), "abc");
  assert.equal(extractSafeRegexLiteral("\\.ts"), ".ts");
  // Octal/digit escapes and incomplete multi-char escapes must disable prefiltering conservatively
  assert.equal(extractSafeRegexLiteral("\\141bc"), null);
  assert.equal(extractSafeRegexLiteral("\\x|abc"), null);
  assert.equal(extractSafeRegexLiteral("\\u12|abc"), null);
  assert.equal(extractSafeRegexLiteral("\\pfooabc"), null);

  const withDate = parseSearchQuery("active:30m foo", NOW);
  assert.equal(withDate.ok && withDate.hasDateFilter, true);
  const withoutDate = parseSearchQuery("title:foo", NOW);
  assert.equal(withoutDate.ok && withoutDate.hasDateFilter, false);
});
