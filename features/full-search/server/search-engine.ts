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
  ALL_META_FIELDS,
  CONTENT_KIND_WEIGHTS,
  checkDateBounds,
  evaluateQueryAst,
  extractSafeRegexLiteral,
  findTextMatches,
  isBareSingleCharQuery,
  matchMetaField,
  matchMetaTimes,
  mergeHits,
  mergeRanges,
  parseSearchQuery,
  type EvaluatedHit,
  type ParsedSearchQuery,
  type QueryNode,
  type SearchableChunk,
  type SearchableConversation,
  type TextFieldKey,
  type TextMatcher,
} from "../shared/query-language";
import { ALL_SEARCH_SCOPES, type SearchScope, type SortDirection, type SortKey } from "../shared/settings";
import {
  canUseBigramIndex,
  type AgentKindCountMap,
  type SearchIndexStore,
  type StoredConversationRow,
} from "./index-store";

const LIST_SNIPPET_CONTEXT_BEFORE = 42;
const LIST_SNIPPET_MAX_LENGTH = 148;
const DETAIL_SNIPPET_CONTEXT_BEFORE = 96;
const DETAIL_SNIPPET_MAX_LENGTH = 340;
const QUERY_CACHE_MAX_ENTRIES = 24;
const REGEX_FALLBACK_BATCH_SIZE = 50;

const CONTENT_FIELD_SET = new Set<TextFieldKey>(CONTENT_KINDS);
const INLINE_META_FIELDS = new Set<MatchField>(["title", "branch", "workspace"]);

export interface SnippetFormatOptions {
  contextBefore?: number;
  maxLength?: number;
  preserveLineBreaks?: boolean;
}

export function buildContextSnippet(
  rawText: string,
  rawRanges: readonly MatchRange[],
  contextBefore = LIST_SNIPPET_CONTEXT_BEFORE,
  maxLength = LIST_SNIPPET_MAX_LENGTH,
  preserveLineBreaks = false,
): { text: string; ranges: MatchRange[] } {
  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\t/g, "  ");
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

  let out = hasPrefix ? "…" : "";
  const indexMap: number[] = new Array(slice.length + 1);
  let prevWasSpace = false;
  let consecutiveNewlines = 0;

  for (let i = 0; i < slice.length; i++) {
    indexMap[i] = out.length;
    const ch = slice[i]!;
    if (ch === "\n") {
      if (preserveLineBreaks) {
        if (consecutiveNewlines < 2) {
          out += "\n";
          consecutiveNewlines++;
        }
        prevWasSpace = true;
      } else if (!prevWasSpace) {
        out += " ";
        prevWasSpace = true;
      }
    } else if (ch === " ") {
      if (!prevWasSpace) {
        out += " ";
        prevWasSpace = true;
      }
      consecutiveNewlines = 0;
    } else {
      out += ch;
      prevWasSpace = false;
      consecutiveNewlines = 0;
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

function toSnippet(hit: EvaluatedHit, options?: SnippetFormatOptions): SearchSnippet {
  const { text, ranges } = buildContextSnippet(
    hit.text,
    hit.ranges,
    options?.contextBefore ?? LIST_SNIPPET_CONTEXT_BEFORE,
    options?.maxLength ?? LIST_SNIPPET_MAX_LENGTH,
    options?.preserveLineBreaks ?? false,
  );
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

interface ResolvedAgentMatch {
  score: number;
  metaHits: EvaluatedHit[];
  contentCounts: Map<ContentKind, number>;
}

interface IndexedScoredRecord {
  row: StoredConversationRow;
  score: number;
  metaHits: EvaluatedHit[];
  contentCounts: Map<ContentKind, number>;
  totalMatches: number;
  matchedScopes: SearchScope[];
  matchedFields: MatchField[];
}

interface CachedSearchPool {
  revision: number;
  searchMode: "metadata-fast" | "full-text";
  shortQueryDeferred: boolean;
  totalConversations: number;
  effectiveScopes: SearchScope[];
  activeContentKinds: ContentKind[];
  parsed: ParsedSearchQuery;
  matchedPool: IndexedScoredRecord[];
  facets: SearchFacets;
  hydratedHits: Map<string, ConversationSearchHit>;
}

export class SearchQueryCache {
  private readonly entries = new Map<string, CachedSearchPool>();

  get(key: string, revision: number): CachedSearchPool | null {
    const existing = this.entries.get(key);
    if (!existing) return null;
    if (existing.revision !== revision) {
      this.entries.delete(key);
      return null;
    }
    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, existing);
    return existing;
  }

  set(key: string, value: CachedSearchPool): void {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > QUERY_CACHE_MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

function needsJsCaseFold(term: string): boolean {
  for (let i = 0; i < term.length; i++) {
    const code = term.charCodeAt(i);
    if (code > 0x7f) {
      const ch = term[i]!;
      if (ch.toLowerCase() !== ch.toUpperCase()) return true;
    }
  }
  return false;
}

function contentCountsToScore(counts: ReadonlyMap<ContentKind, number>): number {
  let total = 0;
  for (const [kind, cnt] of counts) {
    total += cnt * CONTENT_KIND_WEIGHTS[kind];
  }
  return total;
}

function mergeContentCounts(
  target: Map<ContentKind, number>,
  incoming: ReadonlyMap<ContentKind, number>,
  mode: "sum" | "max",
): void {
  for (const [kind, cnt] of incoming) {
    const prev = target.get(kind) ?? 0;
    target.set(kind, mode === "sum" ? prev + cnt : Math.max(prev, cnt));
  }
}

function filterCountMapToPool(
  raw: AgentKindCountMap,
  pool: ReadonlyMap<string, StoredConversationRow>,
): AgentKindCountMap {
  const filtered: AgentKindCountMap = new Map();
  for (const [agentId, counts] of raw) {
    if (pool.has(agentId)) filtered.set(agentId, counts);
  }
  return filtered;
}

function queryContentCounts(
  store: SearchIndexStore,
  matcher: TextMatcher,
  kinds: readonly ContentKind[],
  pool: ReadonlyMap<string, StoredConversationRow>,
): AgentKindCountMap {
  if (!kinds.length || pool.size === 0) return new Map();

  if (matcher.kind !== "regex") {
    const cpLen = [...matcher.value].length;
    if (cpLen >= 3) {
      return filterCountMapToPool(store.findChunkCountsByTrigram(matcher.value, kinds), pool);
    }
    if (canUseBigramIndex(matcher.value)) {
      return filterCountMapToPool(store.findChunkCountsByBigram(matcher.value, kinds), pool);
    }
    if (!needsJsCaseFold(matcher.value)) {
      return store.findChunkCountsByInstr(matcher.value, kinds, [...pool.keys()]);
    }
  }

  // Regex (with optional safe literal trigram prefilter) or rare non-ASCII case-folding fallback
  const agentIds = [...pool.keys()];
  const map: AgentKindCountMap = new Map();

  if (matcher.kind === "regex") {
    const literal = extractSafeRegexLiteral(matcher.value);
    if (literal) {
      const candidateChunkIds = store.findChunkIdsByTrigramForAgents(literal, kinds, agentIds, 10_000);
      const bodiesByAgent = store.getChunkBodiesByIds(candidateChunkIds);
      for (const [agentId, chunks] of bodiesByAgent) {
        for (const chunk of chunks) {
          if (
            findTextMatches(chunk.text, matcher, 1).length > 0 ||
            findTextMatches(chunk.label, matcher, 1).length > 0
          ) {
            let byKind = map.get(agentId);
            if (!byKind) {
              byKind = new Map();
              map.set(agentId, byKind);
            }
            byKind.set(chunk.kind, (byKind.get(chunk.kind) ?? 0) + 1);
          }
        }
      }
      return map;
    }
  }

  for (let i = 0; i < agentIds.length; i += REGEX_FALLBACK_BATCH_SIZE) {
    const batch = agentIds.slice(i, i + REGEX_FALLBACK_BATCH_SIZE);
    const chunksByAgent = store.getChunksForAgents(batch, kinds);
    for (const [agentId, chunks] of chunksByAgent) {
      for (const chunk of chunks) {
        if (
          findTextMatches(chunk.text, matcher, 1).length > 0 ||
          findTextMatches(chunk.label, matcher, 1).length > 0
        ) {
          let byKind = map.get(agentId);
          if (!byKind) {
            byKind = new Map();
            map.set(agentId, byKind);
          }
          byKind.set(chunk.kind, (byKind.get(chunk.kind) ?? 0) + 1);
        }
      }
    }
  }
  return map;
}

function nodeCostPriority(node: QueryNode): number {
  switch (node.type) {
    case "flag":
    case "date":
      return 0;
    case "field":
      if (!CONTENT_FIELD_SET.has(node.field)) return 0;
      if (node.matcher.kind !== "regex" && ([...node.matcher.value].length >= 3 || canUseBigramIndex(node.matcher.value))) {
        return 1;
      }
      if (node.matcher.kind === "regex" && extractSafeRegexLiteral(node.matcher.value)) return 2;
      return 5;
    case "free":
      if (node.matcher.kind !== "regex" && ([...node.matcher.value].length >= 3 || canUseBigramIndex(node.matcher.value))) {
        return 1;
      }
      if (node.matcher.kind === "regex" && extractSafeRegexLiteral(node.matcher.value)) return 2;
      return 5;
    case "scope":
      return 2;
    case "or":
      return 3;
    case "and":
      return 2;
    case "not":
      return 4;
  }
}

function matchAllMetaFields(row: StoredConversationRow, matcher: TextMatcher): EvaluatedHit[] {
  const doc = toSearchable(row, []);
  const hits: EvaluatedHit[] = [];
  for (const field of ALL_META_FIELDS) {
    hits.push(...matchMetaField(doc, field, matcher));
  }
  hits.push(...matchMetaTimes(doc, matcher));
  return hits;
}

function resolveAstOverStore(
  store: SearchIndexStore,
  node: QueryNode,
  pool: ReadonlyMap<string, StoredConversationRow>,
  activeScopes: ReadonlySet<SearchScope>,
  isMetadataFast: boolean,
): Map<string, ResolvedAgentMatch> {
  const result = new Map<string, ResolvedAgentMatch>();
  if (pool.size === 0) return result;

  switch (node.type) {
    case "flag": {
      for (const [id, row] of pool) {
        let actual: boolean;
        if (node.flag === "archived") actual = row.archived;
        else if (node.flag === "active") actual = !row.archived;
        else if (node.flag === "background") actual = row.background;
        else actual = row.requiresAttention;
        if (actual === node.expected) {
          result.set(id, { score: 1, metaHits: [], contentCounts: new Map() });
        }
      }
      return result;
    }
    case "date": {
      for (const [id, row] of pool) {
        const iso = node.field === "created" ? row.createdAt : row.lastActivityAt;
        if (checkDateBounds(iso, node.bounds)) {
          result.set(id, { score: 1, metaHits: [], contentCounts: new Map() });
        }
      }
      return result;
    }
    case "scope": {
      if (node.scope === "meta") {
        for (const id of pool.keys()) {
          result.set(id, { score: 0.5, metaHits: [], contentCounts: new Map() });
        }
        return result;
      }
      if (isMetadataFast) return result;
      const withKind = store.findAgentIdsWithKind(node.scope);
      for (const id of pool.keys()) {
        if (withKind.has(id)) {
          result.set(id, { score: 0.5, metaHits: [], contentCounts: new Map() });
        }
      }
      return result;
    }
    case "field": {
      if (CONTENT_FIELD_SET.has(node.field)) {
        const kind = node.field as ContentKind;
        if (isMetadataFast || !activeScopes.has(kind)) return result;
        const countsMap = queryContentCounts(store, node.matcher, [kind], pool);
        for (const [id, counts] of countsMap) {
          result.set(id, {
            score: contentCountsToScore(counts),
            metaHits: [],
            contentCounts: counts,
          });
        }
        return result;
      }
      const metaField = node.field as Exclude<TextFieldKey, ContentKind>;
      for (const [id, row] of pool) {
        const hits = matchMetaField(toSearchable(row, []), metaField, node.matcher);
        if (hits.length > 0) {
          result.set(id, {
            score: hits.reduce((sum, h) => sum + h.weight, 0),
            metaHits: hits,
            contentCounts: new Map(),
          });
        }
      }
      return result;
    }
    case "free": {
      if (activeScopes.has("meta")) {
        for (const [id, row] of pool) {
          const hits = matchAllMetaFields(row, node.matcher);
          if (hits.length > 0) {
            result.set(id, {
              score: hits.reduce((sum, h) => sum + h.weight, 0),
              metaHits: hits,
              contentCounts: new Map(),
            });
          }
        }
      }
      if (!isMetadataFast) {
        const activeKinds = CONTENT_KINDS.filter((k) => activeScopes.has(k));
        if (activeKinds.length > 0) {
          const countsMap = queryContentCounts(store, node.matcher, activeKinds, pool);
          for (const [id, counts] of countsMap) {
            const cScore = contentCountsToScore(counts);
            const existing = result.get(id);
            if (existing) {
              existing.score += cScore;
              mergeContentCounts(existing.contentCounts, counts, "sum");
            } else {
              result.set(id, { score: cScore, metaHits: [], contentCounts: counts });
            }
          }
        }
      }
      return result;
    }
    case "not": {
      const excluded = resolveAstOverStore(store, node.child, pool, activeScopes, isMetadataFast);
      for (const id of pool.keys()) {
        if (!excluded.has(id)) {
          result.set(id, { score: 0, metaHits: [], contentCounts: new Map() });
        }
      }
      return result;
    }
    case "or": {
      for (const child of node.children) {
        const sub = resolveAstOverStore(store, child, pool, activeScopes, isMetadataFast);
        for (const [id, item] of sub) {
          const existing = result.get(id);
          if (existing) {
            existing.score = Math.max(existing.score, item.score);
            if (item.metaHits.length) {
              existing.metaHits = mergeHits([existing.metaHits, item.metaHits]);
            }
            mergeContentCounts(existing.contentCounts, item.contentCounts, "max");
          } else {
            result.set(id, {
              score: item.score,
              metaHits: [...item.metaHits],
              contentCounts: new Map(item.contentCounts),
            });
          }
        }
      }
      return result;
    }
    case "and": {
      const ordered = [...node.children].sort((a, b) => nodeCostPriority(a) - nodeCostPriority(b));
      let currentPool = new Map<string, StoredConversationRow>(pool);
      let acc: Map<string, ResolvedAgentMatch> | null = null;

      for (const child of ordered) {
        if (currentPool.size === 0) return new Map();
        const sub = resolveAstOverStore(store, child, currentPool, activeScopes, isMetadataFast);
        if (sub.size === 0) return new Map();

        const nextPool = new Map<string, StoredConversationRow>();
        const nextAcc = new Map<string, ResolvedAgentMatch>();
        for (const [id, subItem] of sub) {
          const row = currentPool.get(id);
          if (!row) continue;
          nextPool.set(id, row);
          const prev = acc?.get(id);
          if (prev) {
            const combinedCounts = new Map(prev.contentCounts);
            mergeContentCounts(combinedCounts, subItem.contentCounts, "sum");
            let combinedMetaHits = subItem.metaHits;
            if (prev.metaHits.length && subItem.metaHits.length) {
              combinedMetaHits = mergeHits([prev.metaHits, subItem.metaHits]);
            } else if (prev.metaHits.length) {
              combinedMetaHits = prev.metaHits;
            }
            nextAcc.set(id, {
              score: prev.score + subItem.score,
              metaHits: combinedMetaHits,
              contentCounts: combinedCounts,
            });
          } else {
            nextAcc.set(id, {
              score: subItem.score,
              metaHits: [...subItem.metaHits],
              contentCounts: new Map(subItem.contentCounts),
            });
          }
        }
        currentPool = nextPool;
        acc = nextAcc;
      }
      return acc ?? new Map();
    }
  }
}

interface PositiveContentClause {
  matcher: TextMatcher;
  kinds: ContentKind[];
}

function collectPositiveContentClauses(
  ast: QueryNode | null,
  activeScopes: ReadonlySet<SearchScope>,
): PositiveContentClause[] {
  if (!ast) return [];
  const clauses: PositiveContentClause[] = [];

  function walk(node: QueryNode, negated: boolean) {
    if (negated) return;
    switch (node.type) {
      case "and":
      case "or":
        for (const child of node.children) walk(child, false);
        return;
      case "not":
        return;
      case "field":
        if (CONTENT_FIELD_SET.has(node.field)) {
          const kind = node.field as ContentKind;
          if (activeScopes.has(kind)) {
            clauses.push({ matcher: node.matcher, kinds: [kind] });
          }
        }
        return;
      case "free": {
        const kinds = CONTENT_KINDS.filter((k) => activeScopes.has(k));
        if (kinds.length > 0) {
          clauses.push({ matcher: node.matcher, kinds });
        }
        return;
      }
      case "flag":
      case "date":
      case "scope":
        return;
    }
  }

  walk(ast, false);
  return clauses;
}

function hydrateChunksForClauses(
  store: SearchIndexStore,
  clauses: readonly PositiveContentClause[],
  agentIds: readonly string[],
  perAgentLimitPerClause: number,
): Map<string, SearchableChunk[]> {
  if (!clauses.length || !agentIds.length) return new Map();

  const neededChunkIds = new Set<number>();
  let needsFullFallbackKinds: Set<ContentKind> | null = null;

  for (const clause of clauses) {
    if (clause.matcher.kind === "regex") {
      const literal = extractSafeRegexLiteral(clause.matcher.value);
      if (literal) {
        for (const id of store.findChunkIdsByTrigramForAgents(
          literal,
          clause.kinds,
          agentIds,
          Math.max(perAgentLimitPerClause * 3, 24),
        )) {
          neededChunkIds.add(id);
        }
        continue;
      }
    } else {
      const cpLen = [...clause.matcher.value].length;
      if (cpLen >= 3) {
        for (const id of store.findChunkIdsByTrigramForAgents(
          clause.matcher.value,
          clause.kinds,
          agentIds,
          perAgentLimitPerClause,
        )) {
          neededChunkIds.add(id);
        }
        continue;
      }
      if (canUseBigramIndex(clause.matcher.value)) {
        for (const id of store.findChunkIdsByBigramForAgents(
          clause.matcher.value,
          clause.kinds,
          agentIds,
          perAgentLimitPerClause,
        )) {
          neededChunkIds.add(id);
        }
        continue;
      }
      if (!needsJsCaseFold(clause.matcher.value)) {
        for (const id of store.findChunkIdsByInstrForAgents(
          clause.matcher.value,
          clause.kinds,
          agentIds,
          perAgentLimitPerClause,
        )) {
          neededChunkIds.add(id);
        }
        continue;
      }
    }

    if (!needsFullFallbackKinds) needsFullFallbackKinds = new Set();
    for (const k of clause.kinds) needsFullFallbackKinds.add(k);
  }

  if (needsFullFallbackKinds && needsFullFallbackKinds.size > 0) {
    return store.getChunksForAgents(agentIds, [...needsFullFallbackKinds]);
  }
  return store.getChunkBodiesByIds([...neededChunkIds]);
}

function evaluatePositiveContentHits(
  chunks: readonly SearchableChunk[],
  clauses: readonly PositiveContentClause[],
): EvaluatedHit[] {
  if (!chunks.length || !clauses.length) return [];
  const perClauseLists: EvaluatedHit[][] = [];

  for (const clause of clauses) {
    const kindSet = new Set<ContentKind>(clause.kinds);
    const hits: EvaluatedHit[] = [];
    for (const chunk of chunks) {
      if (!kindSet.has(chunk.kind)) continue;
      const textRanges = findTextMatches(chunk.text, clause.matcher, 6);
      const labelRanges = textRanges.length ? [] : findTextMatches(chunk.label, clause.matcher, 3);
      if (!textRanges.length && !labelRanges.length) continue;
      const matchedText = textRanges.length ? chunk.text : `${chunk.label}: ${chunk.text}`;
      const ranges = textRanges.length ? textRanges : labelRanges;
      hits.push({
        id: `chunk:${chunk.seq}:${chunk.kind}`,
        seq: chunk.seq,
        scope: chunk.kind,
        field: chunk.kind,
        label: chunk.label,
        text: matchedText,
        timestamp: chunk.timestamp,
        ranges,
        weight: CONTENT_KIND_WEIGHTS[chunk.kind] + Math.min(2, ranges.length * 0.4),
      });
    }
    if (hits.length > 0) perClauseLists.push(hits);
  }

  return mergeHits(perClauseLists);
}

function extractInlineMetaRanges(metaHits: readonly EvaluatedHit[]): {
  titleRanges: MatchRange[];
  branchRanges: MatchRange[];
  workspaceRanges: MatchRange[];
} {
  let titleRanges: MatchRange[] = [];
  let branchRanges: MatchRange[] = [];
  let workspaceRanges: MatchRange[] = [];
  for (const hit of metaHits) {
    if (hit.scope !== "meta") continue;
    if (hit.field === "title") titleRanges = mergeRanges([...titleRanges, ...hit.ranges]);
    else if (hit.field === "branch") branchRanges = mergeRanges([...branchRanges, ...hit.ranges]);
    else if (hit.field === "workspace") workspaceRanges = mergeRanges([...workspaceRanges, ...hit.ranges]);
  }
  return { titleRanges, branchRanges, workspaceRanges };
}

function buildFacets(records: readonly IndexedScoredRecord[]): SearchFacets {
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

function matchesSecondaryFilters(rec: IndexedScoredRecord, filters: SearchFilters | undefined): boolean {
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

function compareRecords(
  a: IndexedScoredRecord,
  b: IndexedScoredRecord,
  sort: SortKey,
  direction: SortDirection,
): number {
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
      break;
    case "matchCount":
      cmp = a.totalMatches - b.totalMatches;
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

function selectCardSnippets(
  metaHits: readonly EvaluatedHit[],
  contentHits: readonly EvaluatedHit[],
  maxSnippets: number,
): EvaluatedHit[] {
  const sortedContent = sortHitsByPriority(contentHits);
  const nonInlineMeta = sortHitsByPriority(metaHits.filter((h) => !INLINE_META_FIELDS.has(h.field)));
  const inlineMeta = sortHitsByPriority(metaHits.filter((h) => INLINE_META_FIELDS.has(h.field)));

  // Prioritize actual conversation content snippets over title/branch/workspace (already highlighted inline)
  const preferred = [...sortedContent, ...nonInlineMeta];
  if (preferred.length > 0) {
    return preferred.slice(0, maxSnippets);
  }
  return inlineMeta.slice(0, maxSnippets);
}

function computePoolForQuery(
  store: SearchIndexStore,
  parsed: ParsedSearchQuery,
  input: SearchConversationsInput,
): CachedSearchPool {
  const requestedScopes = new Set<SearchScope>(input.scopes);
  const effectiveScopeSet = new Set<SearchScope>(
    parsed.inScopes.length ? parsed.inScopes.filter((s) => requestedScopes.has(s)) : requestedScopes,
  );
  if (parsed.inScopes.length && effectiveScopeSet.size === 0) {
    for (const s of parsed.inScopes) effectiveScopeSet.add(s);
  }

  const wantsContent =
    parsed.referencesContent ||
    CONTENT_KINDS.some((k) => effectiveScopeSet.has(k));
  const allowSingleChar = input.allowSingleCharFullText ?? true;
  const shortQueryDeferred = Boolean(!allowSingleChar && wantsContent && isBareSingleCharQuery(parsed));

  const isMetadataFast = shortQueryDeferred || !wantsContent;
  const searchMode = isMetadataFast ? "metadata-fast" : "full-text";

  // Ensure metadata scope is evaluated when deferring a single-char query so results still appear
  const evalScopes = new Set<SearchScope>(effectiveScopeSet);
  if (shortQueryDeferred) evalScopes.add("meta");

  const activeContentKinds: ContentKind[] = isMetadataFast
    ? []
    : CONTENT_KINDS.filter((k) => evalScopes.has(k) || parsed.referencesContent);

  const allConversations = store.getAllConversations();
  const includeBackground = Boolean(input.filters?.includeBackground || parsed.referencesBackground);
  const visibleConversations = includeBackground
    ? allConversations
    : allConversations.filter((c) => !c.background);

  const matchedPool: IndexedScoredRecord[] = [];
  if (parsed.ast) {
    const poolMap = new Map<string, StoredConversationRow>();
    for (const row of visibleConversations) poolMap.set(row.agentId, row);

    const resolved = resolveAstOverStore(store, parsed.ast, poolMap, evalScopes, isMetadataFast);
    for (const [agentId, match] of resolved) {
      const row = poolMap.get(agentId);
      if (!row) continue;

      const sortedMeta = sortHitsByPriority(match.metaHits);
      const matchedScopeSet = new Set<SearchScope>();
      const fieldSet = new Set<MatchField>();
      for (const h of sortedMeta) {
        matchedScopeSet.add(h.scope);
        fieldSet.add(h.field);
      }
      let contentTotal = 0;
      for (const [kind, cnt] of match.contentCounts) {
        if (cnt > 0) {
          contentTotal += cnt;
          matchedScopeSet.add(kind);
          fieldSet.add(kind);
        }
      }

      const recencyBonus = parseTs(row.lastActivityAt) / 1e15;
      matchedPool.push({
        row,
        score: match.score + recencyBonus,
        metaHits: sortedMeta,
        contentCounts: match.contentCounts,
        totalMatches: sortedMeta.length + contentTotal,
        matchedScopes: ALL_SEARCH_SCOPES.filter((s) => matchedScopeSet.has(s)),
        matchedFields: [...fieldSet],
      });
    }
  } else {
    for (const row of visibleConversations) {
      matchedPool.push({
        row,
        score: parseTs(row.lastActivityAt) / 1e15,
        metaHits: [],
        contentCounts: new Map(),
        totalMatches: 0,
        matchedScopes: [],
        matchedFields: [],
      });
    }
  }

  return {
    revision: store.getRevision(),
    searchMode,
    shortQueryDeferred,
    totalConversations: visibleConversations.length,
    effectiveScopes: [...evalScopes],
    activeContentKinds,
    parsed,
    matchedPool,
    facets: buildFacets(matchedPool),
    hydratedHits: new Map(),
  };
}

export function executeSearch(
  store: SearchIndexStore,
  input: SearchConversationsInput,
  indexStatus: IndexStatus,
  now = Date.now(),
  cache?: SearchQueryCache,
): SearchConversationsOutput {
  const startedAt = Date.now();
  const parsed = parseSearchQuery(input.query, now);
  if (!parsed.ok) {
    return {
      ok: false,
      parseError: parsed.error,
      elapsedMs: Math.max(0, Date.now() - startedAt),
      searchMode: "metadata-fast",
      shortQueryDeferred: false,
      cached: false,
      totalHits: 0,
      totalConversations: indexStatus.totalConversations,
      truncated: false,
      hits: [],
      facets: emptyFacets(),
      indexStatus,
    };
  }

  const includeBackground = Boolean(input.filters?.includeBackground || parsed.referencesBackground);
  const allowSingleChar = input.allowSingleCharFullText ?? true;
  const revision = store.getRevision();
  const cacheKey = JSON.stringify([
    input.query.trim(),
    [...input.scopes].sort(),
    includeBackground,
    allowSingleChar,
    // Include date bucket when relative date qualifiers are present
    parsed.raw.includes(":") ? Math.floor(now / 60_000) : 0,
  ]);

  let poolEntry = cache?.get(cacheKey, revision) ?? null;
  let fromCache = true;
  if (!poolEntry) {
    fromCache = false;
    poolEntry = computePoolForQuery(store, parsed, input);
    cache?.set(cacheKey, poolEntry);
  }

  const filtered = poolEntry.matchedPool.filter((rec) => {
    if (input.archiveScope === "active" && rec.row.archived) return false;
    if (input.archiveScope === "archived" && !rec.row.archived) return false;
    return matchesSecondaryFilters(rec, input.filters);
  });

  const effectiveSort: SortKey = !poolEntry.parsed.ast && input.sort === "relevance" ? "lastActivity" : input.sort;
  filtered.sort((a, b) => compareRecords(a, b, effectiveSort, input.sortDirection));

  const totalHits = filtered.length;
  const page = filtered.slice(input.offset, input.offset + input.limit);

  // Lazy page-only body hydration with per-pool hit cache:
  // read ONLY top matching chunk bodies for conversations on this page not yet hydrated!
  const effectiveScopeSet = new Set<SearchScope>(poolEntry.effectiveScopes);
  const positiveClauses =
    poolEntry.searchMode === "metadata-fast"
      ? []
      : collectPositiveContentClauses(poolEntry.parsed.ast, effectiveScopeSet);
  const hitCacheKey = (agentId: string) => `${agentId}:${input.maxSnippets}`;
  const uncachedPage = page.filter((rec) => !poolEntry.hydratedHits.has(hitCacheKey(rec.row.agentId)));
  const pageAgentsNeedingContent = positiveClauses.length
    ? uncachedPage.filter((rec) => rec.contentCounts.size > 0).map((rec) => rec.row.agentId)
    : [];

  const hydratedChunksByAgent = pageAgentsNeedingContent.length
    ? hydrateChunksForClauses(
        store,
        positiveClauses,
        pageAgentsNeedingContent,
        Math.max(input.maxSnippets + 2, 4),
      )
    : new Map<string, SearchableChunk[]>();

  for (const rec of uncachedPage) {
    const chunks = hydratedChunksByAgent.get(rec.row.agentId) ?? [];
    const contentHits = evaluatePositiveContentHits(chunks, positiveClauses);
    const { titleRanges, branchRanges, workspaceRanges } = extractInlineMetaRanges(rec.metaHits);
    const visibleHits = selectCardSnippets(rec.metaHits, contentHits, input.maxSnippets);
    const exactTotal = Math.max(rec.totalMatches, rec.metaHits.length + contentHits.length);

    poolEntry.hydratedHits.set(hitCacheKey(rec.row.agentId), {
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
      totalMatches: exactTotal,
      matchedScopes: rec.matchedScopes,
      matchedFields: rec.matchedFields,
      titleRanges,
      branchRanges,
      workspaceRanges,
      snippets: visibleHits.map((h) => toSnippet(h)),
      hasMoreSnippets: exactTotal > visibleHits.length,
      contentIndexed: rec.row.contentIndexed,
    });
  }

  const hits: ConversationSearchHit[] = page.map((rec) => poolEntry.hydratedHits.get(hitCacheKey(rec.row.agentId))!);

  return {
    ok: true,
    parseError: null,
    elapsedMs: Math.max(0, Date.now() - startedAt),
    searchMode: poolEntry.searchMode,
    shortQueryDeferred: poolEntry.shortQueryDeferred,
    cached: fromCache,
    totalHits,
    totalConversations: poolEntry.totalConversations,
    truncated: input.offset + page.length < totalHits,
    hits,
    facets: poolEntry.facets,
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

  const positiveClauses = collectPositiveContentClauses(parsed.ast, effectiveScopes);
  const chunks = positiveClauses.length
    ? (hydrateChunksForClauses(
        store,
        positiveClauses,
        [row.agentId],
        Math.max(input.offset + input.limit + 40, 200),
      ).get(row.agentId) ?? [])
    : [];

  const evaluated = evaluateQueryAst(toSearchable(row, chunks), parsed.ast, effectiveScopes);
  if (!evaluated.matched) {
    return { agentId: input.agentId, totalMatches: 0, snippets: [], hasMore: false };
  }
  const sorted = sortHitsByPriority(evaluated.hits);
  const page = sorted.slice(input.offset, input.offset + input.limit);
  return {
    agentId: input.agentId,
    totalMatches: sorted.length,
    snippets: page.map((h) =>
      toSnippet(h, {
        contextBefore: DETAIL_SNIPPET_CONTEXT_BEFORE,
        maxLength: DETAIL_SNIPPET_MAX_LENGTH,
        preserveLineBreaks: true,
      }),
    ),
    hasMore: input.offset + page.length < sorted.length,
  };
}
