import {
  CONTENT_KINDS,
  type ContentKind,
  type ConversationSearchHit,
  type FacetBucket,
  type IndexStatus,
  type MatchField,
  type MatchRange,
  type SearchConversationsInput,
  type SearchConversationsOutput,
  type SearchFacets,
  type SearchFilters,
  type SearchSnippet,
} from "../shared/contracts";
import {
  evaluateQueryAst,
  extractFtsPrefilterClauses,
  mergeRanges,
  parseSearchQuery,
  type EvaluatedHit,
  type SearchableChunk,
  type SearchableConversation,
} from "../shared/query-language";
import { ALL_SEARCH_SCOPES, type SearchScope, type SortDirection, type SortKey } from "../shared/settings";
import type { SearchIndexStore, StoredConversationRow } from "./index-store";

const SNIPPET_CONTEXT_BEFORE = 72;
const SNIPPET_MAX_LENGTH = 260;

export function buildContextSnippet(
  rawText: string,
  rawRanges: readonly MatchRange[],
  contextBefore = SNIPPET_CONTEXT_BEFORE,
  maxLength = SNIPPET_MAX_LENGTH,
): { text: string; ranges: MatchRange[] } {
  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\t/g, "  ");
  if (normalized.length <= maxLength) {
    const clean = normalized.replace(/\n+/g, " ↵ ");
    // Map indices if newline replacement shifted them
    if (clean === normalized) {
      return { text: normalized, ranges: mergeRanges(rawRanges) };
    }
  }

  const merged = mergeRanges(rawRanges);
  const anchor = merged[0] ?? { start: 0, length: 0 };
  let windowStart = Math.max(0, anchor.start - contextBefore);
  const windowEnd = Math.min(normalized.length, windowStart + maxLength);
  if (windowEnd - windowStart < maxLength && windowStart > 0) {
    windowStart = Math.max(0, windowEnd - maxLength);
  }

  // Snap start forward slightly to avoid splitting mid-word when close to whitespace
  if (windowStart > 0) {
    const spaceIdx = normalized.indexOf(" ", windowStart);
    if (spaceIdx !== -1 && spaceIdx < anchor.start && spaceIdx - windowStart <= 14) {
      windowStart = spaceIdx + 1;
    }
  }

  const hasPrefix = windowStart > 0;
  const hasSuffix = windowEnd < normalized.length;
  const slice = normalized.slice(windowStart, windowEnd);

  // Build compacted display text while tracking exact index mapping for highlight ranges
  let out = hasPrefix ? "…" : "";
  const indexMap: number[] = new Array(slice.length + 1);
  let prevWasSpace = false;

  for (let i = 0; i < slice.length; i++) {
    indexMap[i] = out.length;
    const ch = slice[i]!;
    if (ch === "\n") {
      if (!prevWasSpace) {
        out += " ↵ ";
        prevWasSpace = true;
      }
    } else if (ch === " ") {
      if (!prevWasSpace) {
        out += " ";
        prevWasSpace = true;
      }
    } else {
      out += ch;
      prevWasSpace = false;
    }
  }
  indexMap[slice.length] = out.length;
  if (hasSuffix) out += "…";

  const mappedRanges: MatchRange[] = [];
  for (const r of merged) {
    const relStart = Math.max(0, r.start - windowStart);
    const relEnd = Math.min(slice.length, r.start + r.length - windowStart);
    if (relEnd <= relStart) continue;
    const mappedStart = indexMap[relStart] ?? 0;
    const mappedEnd = indexMap[relEnd] ?? mappedStart;
    const mappedLength = mappedEnd - mappedStart;
    if (mappedLength > 0) {
      mappedRanges.push({ start: mappedStart, length: mappedLength });
    }
  }

  return { text: out.trimEnd(), ranges: mergeRanges(mappedRanges) };
}

function toSnippet(hit: EvaluatedHit): SearchSnippet {
  const { text, ranges } = buildContextSnippet(hit.text, hit.ranges);
  return {
    id: hit.id,
    seq: hit.seq,
    scope: hit.scope,
    field: hit.field,
    label: hit.label,
    text,
    timestamp: hit.timestamp,
    ranges,
  };
}

function matchesMetaSubstring(row: StoredConversationRow, term: string): boolean {
  const needle = term.toLowerCase();
  const labels = Object.entries(row.labels)
    .map(([k, v]) => (v ? `${k}=${v}` : k))
    .join(" ");
  const hay = [
    row.title,
    row.workspaceName ?? "",
    row.projectName ?? "",
    row.branch ?? "",
    row.cwd,
    row.provider,
    row.model ?? "",
    row.status,
    row.shortId,
    row.agentId,
    labels,
    row.createdAt,
    row.lastActivityAt,
  ]
    .join("\n")
    .toLowerCase();
  return hay.includes(needle);
}

function toSearchable(row: StoredConversationRow, chunks: readonly SearchableChunk[]): SearchableConversation {
  return {
    agentId: row.agentId,
    shortId: row.shortId,
    workspaceId: row.workspaceId,
    workspaceName: row.workspaceName,
    projectName: row.projectName,
    title: row.title,
    branch: row.branch,
    cwd: row.cwd,
    provider: row.provider,
    model: row.model,
    status: row.status,
    archived: row.archived,
    archivedAt: row.archivedAt,
    background: row.background,
    requiresAttention: row.requiresAttention,
    attentionReason: row.attentionReason,
    labels: row.labels,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastActivityAt: row.lastActivityAt,
    lastUserMessageAt: row.lastUserMessageAt,
    chunks,
  };
}

function emptyFacets(): SearchFacets {
  return {
    workspaces: [],
    branches: [],
    providers: [],
    statuses: [],
    scopes: [],
    archivedCounts: { all: 0, active: 0, archived: 0 },
  };
}

const SCOPE_LABELS: Record<SearchScope, string> = {
  meta: "元数据",
  user: "用户输入",
  assistant: "Agent 输出",
  thinking: "思考过程",
  tool: "工具调用",
};

const STATUS_LABELS: Record<string, string> = {
  running: "运行中",
  idle: "空闲",
  error: "错误",
  closed: "已关闭",
  initializing: "初始化中",
};

interface ScoredRecord {
  row: StoredConversationRow;
  score: number;
  hits: EvaluatedHit[];
  matchedScopes: SearchScope[];
  matchedFields: MatchField[];
}

function buildFacets(records: readonly ScoredRecord[]): SearchFacets {
  const wsCounts = new Map<string, number>();
  const branchCounts = new Map<string, number>();
  const providerCounts = new Map<string, number>();
  const statusCounts = new Map<string, number>();
  const scopeCounts = new Map<SearchScope, number>();
  let activeCount = 0;
  let archivedCount = 0;

  for (const rec of records) {
    if (rec.row.archived) archivedCount++;
    else activeCount++;

    const ws = rec.row.workspaceName?.trim();
    if (ws) wsCounts.set(ws, (wsCounts.get(ws) ?? 0) + 1);

    const br = rec.row.branch?.trim();
    if (br) branchCounts.set(br, (branchCounts.get(br) ?? 0) + 1);

    if (rec.row.provider) providerCounts.set(rec.row.provider, (providerCounts.get(rec.row.provider) ?? 0) + 1);

    statusCounts.set(rec.row.status, (statusCounts.get(rec.row.status) ?? 0) + 1);

    for (const s of rec.matchedScopes) {
      scopeCounts.set(s, (scopeCounts.get(s) ?? 0) + 1);
    }
  }

  const toBuckets = (map: Map<string, number>, labelFor?: (k: string) => string): FacetBucket[] =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 40)
      .map(([value, count]) => ({ value, label: labelFor ? labelFor(value) : value, count }));

  return {
    workspaces: toBuckets(wsCounts),
    branches: toBuckets(branchCounts),
    providers: toBuckets(providerCounts),
    statuses: toBuckets(statusCounts, (k) => STATUS_LABELS[k] ?? k),
    scopes: ALL_SEARCH_SCOPES.filter((s) => (scopeCounts.get(s) ?? 0) > 0).map((s) => ({
      value: s,
      label: SCOPE_LABELS[s],
      count: scopeCounts.get(s) ?? 0,
    })),
    archivedCounts: {
      all: records.length,
      active: activeCount,
      archived: archivedCount,
    },
  };
}

function matchesSecondaryFilters(rec: ScoredRecord, filters: SearchFilters | undefined): boolean {
  if (!filters) return true;
  if (filters.statuses?.length && !filters.statuses.includes(rec.row.status)) return false;
  if (filters.workspaces?.length) {
    const wsName = rec.row.workspaceName ?? "";
    const wsId = rec.row.workspaceId ?? "";
    if (!filters.workspaces.some((w) => w === wsName || w === wsId)) return false;
  }
  if (filters.branches?.length && (!rec.row.branch || !filters.branches.includes(rec.row.branch))) return false;
  if (filters.providers?.length && !filters.providers.includes(rec.row.provider)) return false;
  if (
    filters.matchedScopes?.length &&
    !filters.matchedScopes.some((scope) => rec.matchedScopes.includes(scope))
  ) {
    return false;
  }
  return true;
}

function parseTs(iso: string): number {
  const v = Date.parse(iso);
  return Number.isFinite(v) ? v : 0;
}

function compareRecords(a: ScoredRecord, b: ScoredRecord, sort: SortKey, direction: SortDirection): number {
  const sign = direction === "asc" ? 1 : -1;
  let cmp = 0;
  switch (sort) {
    case "relevance":
      cmp = a.score - b.score;
      if (cmp === 0) cmp = parseTs(a.row.lastActivityAt) - parseTs(b.row.lastActivityAt);
      break;
    case "lastActivity":
      cmp = parseTs(a.row.lastActivityAt) - parseTs(b.row.lastActivityAt);
      break;
    case "createdAt":
      cmp = parseTs(a.row.createdAt) - parseTs(b.row.createdAt);
      break;
    case "title":
      cmp = a.row.title.localeCompare(b.row.title, "zh-CN", { sensitivity: "base" });
      // For title, "asc" is A→Z, "desc" is Z→A
      break;
    case "matchCount":
      cmp = a.hits.length - b.hits.length;
      if (cmp === 0) cmp = a.score - b.score;
      break;
  }
  if (cmp !== 0) return cmp * sign;
  const actCmp = parseTs(b.row.lastActivityAt) - parseTs(a.row.lastActivityAt);
  if (actCmp !== 0) return actCmp;
  return a.row.agentId.localeCompare(b.row.agentId);
}

function sortHitsByPriority(hits: readonly EvaluatedHit[]): EvaluatedHit[] {
  return [...hits].sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    const seqA = a.seq ?? -1;
    const seqB = b.seq ?? -1;
    if (seqA !== seqB) return seqA - seqB;
    return a.id.localeCompare(b.id);
  });
}

export function executeSearch(
  store: SearchIndexStore,
  input: SearchConversationsInput,
  indexStatus: IndexStatus,
  now = Date.now(),
): SearchConversationsOutput {
  const startedAt = Date.now();
  const parsed = parseSearchQuery(input.query, now);
  if (!parsed.ok) {
    return {
      ok: false,
      parseError: parsed.error,
      elapsedMs: Math.max(0, Date.now() - startedAt),
      searchMode: "metadata-fast",
      totalHits: 0,
      totalConversations: indexStatus.totalConversations,
      truncated: false,
      hits: [],
      facets: emptyFacets(),
      indexStatus,
    };
  }

  const requestedScopes = new Set<SearchScope>(input.scopes);
  const effectiveScopes = new Set<SearchScope>(
    parsed.inScopes.length ? parsed.inScopes.filter((s) => requestedScopes.has(s)) : requestedScopes,
  );
  // If user specified in:tool while tool scope was unchecked, honor explicit query qualifier
  if (parsed.inScopes.length && effectiveScopes.size === 0) {
    for (const s of parsed.inScopes) effectiveScopes.add(s);
  }

  const activeContentKinds: ContentKind[] = CONTENT_KINDS.filter(
    (k) => effectiveScopes.has(k) || parsed.referencesContent,
  );
  // When only meta scope is active and query has no explicit content field qualifier, run metadata-fast path
  const isMetadataFast =
    !parsed.referencesContent &&
    effectiveScopes.size === 1 &&
    effectiveScopes.has("meta");
  const searchMode = isMetadataFast ? "metadata-fast" : "full-text";

  const allConversations = store.getAllConversations();
  const includeBackground = Boolean(input.filters?.includeBackground || parsed.referencesBackground);
  const visibleConversations = includeBackground
    ? allConversations
    : allConversations.filter((c) => !c.background);

  let candidates: StoredConversationRow[] = visibleConversations;

  // Use SQLite FTS5 trigram prefilter when full-text mode has conjunctive >=3 char terms
  if (!isMetadataFast && parsed.ast) {
    const ftsClauses = extractFtsPrefilterClauses(parsed.ast, effectiveScopes);
    if (ftsClauses.length > 0) {
      let allowedIds: Set<string> | null = null;
      for (const clause of ftsClauses) {
        const clauseIds = new Set<string>();
        const allowMeta = clause.scopes.includes("meta");
        const clauseContentKinds = CONTENT_KINDS.filter((k) => clause.scopes.includes(k));
        if (allowMeta) {
          for (const row of candidates) {
            if (matchesMetaSubstring(row, clause.term)) clauseIds.add(row.agentId);
          }
        }
        if (clauseContentKinds.length > 0) {
          const ftsHits = store.findAgentIdsByTrigram(clause.term, clauseContentKinds);
          for (const id of ftsHits) clauseIds.add(id);
        }
        if (allowedIds === null) {
          allowedIds = clauseIds;
        } else {
          for (const id of [...allowedIds]) {
            if (!clauseIds.has(id)) allowedIds.delete(id);
          }
        }
        if (allowedIds.size === 0) break;
      }
      if (allowedIds !== null) {
        candidates = candidates.filter((c) => allowedIds!.has(c.agentId));
      }
    }
  }

  // Strictly skip reading chunks table in metadata-fast mode!
  const chunksByAgent =
    isMetadataFast || !parsed.ast || candidates.length === 0 || activeContentKinds.length === 0
      ? new Map<string, SearchableChunk[]>()
      : store.getChunksForAgents(
          candidates.map((c) => c.agentId),
          CONTENT_KINDS.filter((k) => effectiveScopes.has(k) || parsed.referencesContent),
        );

  const matchedPool: ScoredRecord[] = [];
  for (const row of candidates) {
    const doc = toSearchable(row, chunksByAgent.get(row.agentId) ?? []);
    const evaluated = evaluateQueryAst(doc, parsed.ast, effectiveScopes);
    if (!evaluated.matched) continue;
    const sortedHits = sortHitsByPriority(evaluated.hits);
    const matchedScopes = ALL_SEARCH_SCOPES.filter((s) => sortedHits.some((h) => h.scope === s));
    const fieldSet = new Set<MatchField>();
    for (const h of sortedHits) fieldSet.add(h.field);
    // Boost recency subtly on equal relevance
    const recencyBonus = parseTs(row.lastActivityAt) / 1e15;
    matchedPool.push({
      row,
      score: evaluated.score + recencyBonus,
      hits: sortedHits,
      matchedScopes,
      matchedFields: [...fieldSet],
    });
  }

  // Compute facets before archiveScope + secondary facet filtering so counts stay accurate
  const facets = buildFacets(matchedPool);

  const filtered = matchedPool.filter((rec) => {
    if (input.archiveScope === "active" && rec.row.archived) return false;
    if (input.archiveScope === "archived" && !rec.row.archived) return false;
    return matchesSecondaryFilters(rec, input.filters);
  });

  // Default to lastActivity when query is empty and sort is "relevance"
  const effectiveSort: SortKey = !parsed.ast && input.sort === "relevance" ? "lastActivity" : input.sort;
  filtered.sort((a, b) => compareRecords(a, b, effectiveSort, input.sortDirection));

  const totalHits = filtered.length;
  const page = filtered.slice(input.offset, input.offset + input.limit);
  const hits: ConversationSearchHit[] = page.map((rec) => {
    const visibleHits = rec.hits.slice(0, input.maxSnippets);
    return {
      agentId: rec.row.agentId,
      shortId: rec.row.shortId,
      workspaceId: rec.row.workspaceId,
      workspaceName: rec.row.workspaceName,
      projectName: rec.row.projectName,
      title: rec.row.title,
      branch: rec.row.branch,
      cwd: rec.row.cwd,
      provider: rec.row.provider,
      model: rec.row.model,
      status: rec.row.status,
      archived: rec.row.archived,
      archivedAt: rec.row.archivedAt,
      background: rec.row.background,
      requiresAttention: rec.row.requiresAttention,
      attentionReason: rec.row.attentionReason,
      labels: rec.row.labels,
      createdAt: rec.row.createdAt,
      updatedAt: rec.row.updatedAt,
      lastActivityAt: rec.row.lastActivityAt,
      lastUserMessageAt: rec.row.lastUserMessageAt,
      score: Math.round(rec.score * 100) / 100,
      totalMatches: rec.hits.length,
      matchedScopes: rec.matchedScopes,
      matchedFields: rec.matchedFields,
      snippets: visibleHits.map(toSnippet),
      hasMoreSnippets: rec.hits.length > input.maxSnippets,
      contentIndexed: rec.row.contentIndexed,
    };
  });

  return {
    ok: true,
    parseError: null,
    elapsedMs: Math.max(0, Date.now() - startedAt),
    searchMode,
    totalHits,
    totalConversations: visibleConversations.length,
    truncated: input.offset + page.length < totalHits,
    hits,
    facets,
    indexStatus,
  };
}

export function executeConversationMatches(
  store: SearchIndexStore,
  input: { agentId: string; query: string; scopes: SearchScope[]; limit: number; offset: number },
  now = Date.now(),
): { agentId: string; totalMatches: number; snippets: SearchSnippet[]; hasMore: boolean } {
  const row = store.getConversation(input.agentId);
  if (!row) {
    return { agentId: input.agentId, totalMatches: 0, snippets: [], hasMore: false };
  }
  const parsed = parseSearchQuery(input.query, now);
  if (!parsed.ok || !parsed.ast) {
    return { agentId: input.agentId, totalMatches: 0, snippets: [], hasMore: false };
  }
  const requestedScopes = new Set<SearchScope>(input.scopes);
  const effectiveScopes = new Set<SearchScope>(
    parsed.inScopes.length ? parsed.inScopes.filter((s) => requestedScopes.has(s)) : requestedScopes,
  );
  if (parsed.inScopes.length && effectiveScopes.size === 0) {
    for (const s of parsed.inScopes) effectiveScopes.add(s);
  }
  const kinds = CONTENT_KINDS.filter((k) => effectiveScopes.has(k) || parsed.referencesContent);
  const chunks = kinds.length ? (store.getChunksForAgents([row.agentId], kinds).get(row.agentId) ?? []) : [];
  const evaluated = evaluateQueryAst(toSearchable(row, chunks), parsed.ast, effectiveScopes);
  if (!evaluated.matched) {
    return { agentId: input.agentId, totalMatches: 0, snippets: [], hasMore: false };
  }
  const sorted = sortHitsByPriority(evaluated.hits);
  const page = sorted.slice(input.offset, input.offset + input.limit);
  return {
    agentId: input.agentId,
    totalMatches: sorted.length,
    snippets: page.map(toSnippet),
    hasMore: input.offset + page.length < sorted.length,
  };
}
