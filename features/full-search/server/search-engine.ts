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
  type SearchableConversation,
  type TextFieldKey,
  type TextMatcher,
} from "../shared/query-language";
import { ALL_SEARCH_SCOPES, type SearchScope, type SortDirection, type SortKey } from "../shared/settings";
import {
  canUseBigramIndex,
  type AgentChunkKindMap,
  type HydratedChunk,
  type SearchIndexStore,
  type StoredConversationRow,
} from "./index-store";

const LIST_SNIPPET_CONTEXT_BEFORE = 42;
const LIST_SNIPPET_MAX_LENGTH = 148;
const DETAIL_SNIPPET_CONTEXT_BEFORE = 96;
const DETAIL_SNIPPET_MAX_LENGTH = 340;
const QUERY_CACHE_MAX_ENTRIES = 24;
const FALLBACK_BATCH_SIZE = 50;

const CONTENT_FIELD_SET = new Set<TextFieldKey>(CONTENT_KINDS);
const INLINE_META_FIELDS = new Set<MatchField>(["title", "branch", "workspace"]);

const KIND_PRIORITY: Record<ContentKind, number> = {
  user: 0,
  assistant: 1,
  tool: 2,
  thinking: 3,
};

export interface SnippetFormatOptions {
  contextBefore?: number;
  maxLength?: number;
  preserveLineBreaks?: boolean;
}

/**
 * Slices around the first match range directly in rawText (preserving exact original coordinates
 * before normalizing CRLF and tabs inside the single-pass indexMap) so highlight ranges never drift.
 */
export function buildContextSnippet(
  rawText: string,
  rawRanges: readonly MatchRange[],
  contextBefore = LIST_SNIPPET_CONTEXT_BEFORE,
  maxLength = LIST_SNIPPET_MAX_LENGTH,
  preserveLineBreaks = false,
): { text: string; ranges: MatchRange[] } {
  const merged = mergeRanges(rawRanges);
  const anchor = merged[0] ?? { start: 0, length: 0 };

  let windowStart = Math.max(0, anchor.start - contextBefore);
  const windowEnd = Math.min(rawText.length, windowStart + maxLength);
  if (windowEnd - windowStart < maxLength && windowStart > 0) {
    windowStart = Math.max(0, windowEnd - maxLength);
  }

  if (windowStart > 0) {
    const spaceIdx = rawText.indexOf(" ", windowStart);
    if (spaceIdx !== -1 && spaceIdx < anchor.start && spaceIdx - windowStart <= 14) {
      windowStart = spaceIdx + 1;
    }
  }

  const hasPrefix = windowStart > 0;
  const hasSuffix = windowEnd < rawText.length;
  const slice = rawText.slice(windowStart, windowEnd);

  let out = hasPrefix ? "…" : "";
  const indexMap: number[] = [];
  let prevWasSpace = false;
  let consecutiveNewlines = 0;

  for (let i = 0; i < slice.length; i++) {
    indexMap[i] = out.length;
    const ch = slice[i]!;
    if (ch === "\r") {
      // Skip '\r' in CRLF pairs; treat standalone '\r' like '\n'
      if (slice[i + 1] === "\n") continue;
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
      continue;
    }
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
      continue;
    }
    if (ch === "\t") {
      if (preserveLineBreaks) {
        out += "  ";
        prevWasSpace = true;
      } else if (!prevWasSpace) {
        out += " ";
        prevWasSpace = true;
      }
      consecutiveNewlines = 0;
      continue;
    }
    if (ch === " ") {
      if (!prevWasSpace) {
        out += " ";
        prevWasSpace = true;
      }
      consecutiveNewlines = 0;
      continue;
    }
    out += ch;
    prevWasSpace = false;
    consecutiveNewlines = 0;
  }
  indexMap[slice.length] = out.length;
  if (hasSuffix) out += "…";

  const trimmed = out.trimEnd();
  const mappedRanges: MatchRange[] = [];
  for (const r of merged) {
    const relStart = Math.max(0, r.start - windowStart);
    const relEnd = Math.min(slice.length, r.start + r.length - windowStart);
    if (relEnd <= relStart) continue;
    const mappedStart = Math.min(trimmed.length, indexMap[relStart] ?? 0);
    const mappedEnd = Math.min(trimmed.length, indexMap[relEnd] ?? mappedStart);
    const mappedLength = mappedEnd - mappedStart;
    if (mappedLength > 0) {
      mappedRanges.push({ start: mappedStart, length: mappedLength });
    }
  }

  return { text: trimmed, ranges: mergeRanges(mappedRanges) };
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

function toSearchable(row: StoredConversationRow): SearchableConversation {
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
    chunks: [],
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

interface PositiveContentClause {
  matcher: TextMatcher;
  kinds: readonly ContentKind[];
}

interface ResolvedAgentMatch {
  metaHits: EvaluatedHit[];
  matchedChunks: Map<number, ContentKind>;
  activeClauses: Set<PositiveContentClause>;
}

interface IndexedScoredRecord {
  row: StoredConversationRow;
  score: number;
  metaHits: EvaluatedHit[];
  matchedChunks: Map<number, ContentKind>;
  activeClauses: PositiveContentClause[];
  totalMatches: number;
  matchedScopes: SearchScope[];
  matchedFields: MatchField[];
}

interface CachedSearchPool {
  revision: number;
  searchMode: "metadata-fast" | "full-text";
  shortQueryDeferred: boolean;
  totalConversations: number;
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

/**
 * Checks Unicode code points (including supplementary plane) for non-ASCII cased letters
 * or combining marks whose JS toLowerCase() / decomposed semantics may differ from SQLite/FTS5.
 */
function needsJsCaseFold(term: string): boolean {
  if (/\p{M}/u.test(term)) return true;
  for (const ch of term) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp > 0x7f && ch.toLowerCase() !== ch.toUpperCase()) {
      return true;
    }
  }
  return false;
}

function computeMatchScore(metaHits: readonly EvaluatedHit[], matchedChunks: ReadonlyMap<number, ContentKind>): number {
  let score = 0;
  for (const hit of metaHits) score += hit.weight;
  for (const kind of matchedChunks.values()) score += CONTENT_KIND_WEIGHTS[kind];
  return score;
}

function unionChunkMap(target: Map<number, ContentKind>, incoming: ReadonlyMap<number, ContentKind>): void {
  for (const [chunkId, kind] of incoming) {
    target.set(chunkId, kind);
  }
}

function unionClauseSet(target: Set<PositiveContentClause>, incoming: ReadonlySet<PositiveContentClause>): void {
  for (const clause of incoming) target.add(clause);
}

function filterChunkMapToPool(
  raw: AgentChunkKindMap,
  pool: ReadonlyMap<string, StoredConversationRow>,
): AgentChunkKindMap {
  const filtered: AgentChunkKindMap = new Map();
  for (const [agentId, chunks] of raw) {
    if (pool.has(agentId)) filtered.set(agentId, chunks);
  }
  return filtered;
}

function scanBatchedChunksInJs(
  store: SearchIndexStore,
  agentIds: readonly string[],
  kinds: readonly ContentKind[],
  matcher: TextMatcher,
): AgentChunkKindMap {
  const map: AgentChunkKindMap = new Map();
  for (let i = 0; i < agentIds.length; i += FALLBACK_BATCH_SIZE) {
    const batch = agentIds.slice(i, i + FALLBACK_BATCH_SIZE);
    const chunksByAgent = store.getChunksForAgents(batch, kinds);
    for (const [agentId, chunks] of chunksByAgent) {
      for (const chunk of chunks) {
        if (
          findTextMatches(chunk.text, matcher, 1).length > 0 ||
          findTextMatches(chunk.label, matcher, 1).length > 0
        ) {
          let byChunk = map.get(agentId);
          if (!byChunk) {
            byChunk = new Map();
            map.set(agentId, byChunk);
          }
          byChunk.set(chunk.id, chunk.kind);
        }
      }
    }
  }
  return map;
}

function isUnicodeIgnoreCaseRegex(matcher: TextMatcher): boolean {
  const flags = matcher.flags ?? "";
  return matcher.kind === "regex" && flags.includes("i") && flags.includes("u");
}

function queryContentChunkRefs(
  store: SearchIndexStore,
  matcher: TextMatcher,
  kinds: readonly ContentKind[],
  pool: ReadonlyMap<string, StoredConversationRow>,
): AgentChunkKindMap {
  if (!kinds.length || pool.size === 0) return new Map();

  const agentIds = [...pool.keys()];
  const restrictIds = agentIds.length <= 64 ? agentIds : undefined;

  if (matcher.kind !== "regex") {
    // Check non-ASCII Unicode case folding BEFORE dispatching to FTS5 / SQLite lower()
    if (!needsJsCaseFold(matcher.value)) {
      const cpLen = [...matcher.value].length;
      if (cpLen >= 3) {
        return filterChunkMapToPool(store.findChunkRefsByTrigram(matcher.value, kinds, restrictIds), pool);
      }
      if (canUseBigramIndex(matcher.value)) {
        return filterChunkMapToPool(store.findChunkRefsByBigram(matcher.value, kinds, restrictIds), pool);
      }
      return store.findChunkRefsByInstr(matcher.value, kinds, agentIds);
    }
    return scanBatchedChunksInJs(store, agentIds, kinds, matcher);
  }

  // Regex path: use provably mandatory >=3-char literal for FTS5 trigram prefiltering when safe,
  // then verify every candidate chunk body with exact JS RegExp.
  // Skip prefiltering for /iu regexes because Unicode Simple_Case_Folding (e.g. U+017F 'ſ' -> 's')
  // differs from JS toLowerCase() used to build chunks_fts.
  const literal = isUnicodeIgnoreCaseRegex(matcher) ? null : extractSafeRegexLiteral(matcher.value);
  if (literal && !needsJsCaseFold(literal)) {
    const candidateMap = filterChunkMapToPool(store.findChunkRefsByTrigram(literal, kinds, restrictIds), pool);
    const candidateIds: number[] = [];
    for (const byChunk of candidateMap.values()) {
      for (const chunkId of byChunk.keys()) candidateIds.push(chunkId);
    }
    if (!candidateIds.length) return new Map();

    const verified: AgentChunkKindMap = new Map();
    const bodiesByAgent = store.getChunkBodiesByIds(candidateIds);
    for (const [agentId, chunks] of bodiesByAgent) {
      for (const chunk of chunks) {
        if (
          findTextMatches(chunk.text, matcher, 1).length > 0 ||
          findTextMatches(chunk.label, matcher, 1).length > 0
        ) {
          let byChunk = verified.get(agentId);
          if (!byChunk) {
            byChunk = new Map();
            verified.set(agentId, byChunk);
          }
          byChunk.set(chunk.id, chunk.kind);
        }
      }
    }
    return verified;
  }

  return scanBatchedChunksInJs(store, agentIds, kinds, matcher);
}

function matcherCostPriority(matcher: TextMatcher): number {
  if (matcher.kind === "regex") {
    const lit = isUnicodeIgnoreCaseRegex(matcher) ? null : extractSafeRegexLiteral(matcher.value);
    return lit && !needsJsCaseFold(lit) ? 2 : 5;
  }
  if (needsJsCaseFold(matcher.value)) return 5;
  if ([...matcher.value].length >= 3 || canUseBigramIndex(matcher.value)) return 1;
  return 4;
}

function nodeCostPriority(node: QueryNode): number {
  switch (node.type) {
    case "flag":
    case "date":
      return 0;
    case "field":
      return CONTENT_FIELD_SET.has(node.field) ? matcherCostPriority(node.matcher) : 0;
    case "free":
      return matcherCostPriority(node.matcher);
    case "scope":
      return 2;
    case "and":
      return 2;
    case "or":
      return 3;
    case "not":
      return 4;
  }
}

function matchAllMetaFields(row: StoredConversationRow, matcher: TextMatcher): EvaluatedHit[] {
  const doc = toSearchable(row);
  const hits: EvaluatedHit[] = [];
  for (const field of ALL_META_FIELDS) {
    hits.push(...matchMetaField(doc, field, matcher));
  }
  hits.push(...matchMetaTimes(doc, matcher));
  return hits;
}

function combineMetaHits(a: EvaluatedHit[], b: EvaluatedHit[]): EvaluatedHit[] {
  if (a.length && b.length) return mergeHits([a, b]);
  return a.length ? [...a] : [...b];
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
          result.set(id, { metaHits: [], matchedChunks: new Map(), activeClauses: new Set() });
        }
      }
      return result;
    }
    case "date": {
      for (const [id, row] of pool) {
        const iso = node.field === "created" ? row.createdAt : row.lastActivityAt;
        if (checkDateBounds(iso, node.bounds)) {
          result.set(id, { metaHits: [], matchedChunks: new Map(), activeClauses: new Set() });
        }
      }
      return result;
    }
    case "scope": {
      if (node.scope === "meta") {
        for (const id of pool.keys()) {
          result.set(id, { metaHits: [], matchedChunks: new Map(), activeClauses: new Set() });
        }
        return result;
      }
      if (isMetadataFast) return result;
      const withKind = store.findAgentIdsWithKind(node.scope);
      for (const id of pool.keys()) {
        if (withKind.has(id)) {
          result.set(id, { metaHits: [], matchedChunks: new Map(), activeClauses: new Set() });
        }
      }
      return result;
    }
    case "field": {
      if (CONTENT_FIELD_SET.has(node.field)) {
        const kind = node.field as ContentKind;
        if (isMetadataFast || !activeScopes.has(kind)) return result;
        const clause: PositiveContentClause = { matcher: node.matcher, kinds: [kind] };
        const chunkMap = queryContentChunkRefs(store, node.matcher, clause.kinds, pool);
        for (const [id, chunks] of chunkMap) {
          if (chunks.size > 0) {
            result.set(id, {
              metaHits: [],
              matchedChunks: new Map(chunks),
              activeClauses: new Set([clause]),
            });
          }
        }
        return result;
      }
      const metaField = node.field as Exclude<TextFieldKey, ContentKind>;
      for (const [id, row] of pool) {
        const hits = matchMetaField(toSearchable(row), metaField, node.matcher);
        if (hits.length > 0) {
          result.set(id, { metaHits: hits, matchedChunks: new Map(), activeClauses: new Set() });
        }
      }
      return result;
    }
    case "free": {
      if (activeScopes.has("meta")) {
        for (const [id, row] of pool) {
          const hits = matchAllMetaFields(row, node.matcher);
          if (hits.length > 0) {
            result.set(id, { metaHits: hits, matchedChunks: new Map(), activeClauses: new Set() });
          }
        }
      }
      if (!isMetadataFast) {
        const activeKinds = CONTENT_KINDS.filter((k) => activeScopes.has(k));
        if (activeKinds.length > 0) {
          const clause: PositiveContentClause = { matcher: node.matcher, kinds: activeKinds };
          const chunkMap = queryContentChunkRefs(store, node.matcher, activeKinds, pool);
          for (const [id, chunks] of chunkMap) {
            if (chunks.size === 0) continue;
            const existing = result.get(id);
            if (existing) {
              unionChunkMap(existing.matchedChunks, chunks);
              existing.activeClauses.add(clause);
            } else {
              result.set(id, {
                metaHits: [],
                matchedChunks: new Map(chunks),
                activeClauses: new Set([clause]),
              });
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
          result.set(id, { metaHits: [], matchedChunks: new Map(), activeClauses: new Set() });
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
            existing.metaHits = combineMetaHits(existing.metaHits, item.metaHits);
            unionChunkMap(existing.matchedChunks, item.matchedChunks);
            unionClauseSet(existing.activeClauses, item.activeClauses);
          } else {
            result.set(id, {
              metaHits: [...item.metaHits],
              matchedChunks: new Map(item.matchedChunks),
              activeClauses: new Set(item.activeClauses),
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
            const combinedChunks = new Map(prev.matchedChunks);
            unionChunkMap(combinedChunks, subItem.matchedChunks);
            const combinedClauses = new Set(prev.activeClauses);
            unionClauseSet(combinedClauses, subItem.activeClauses);
            nextAcc.set(id, {
              metaHits: combineMetaHits(prev.metaHits, subItem.metaHits),
              matchedChunks: combinedChunks,
              activeClauses: combinedClauses,
            });
          } else {
            nextAcc.set(id, {
              metaHits: [...subItem.metaHits],
              matchedChunks: new Map(subItem.matchedChunks),
              activeClauses: new Set(subItem.activeClauses),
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

function orderMatchedChunkIds(matchedChunks: ReadonlyMap<number, ContentKind>): number[] {
  return [...matchedChunks.entries()]
    .sort((a, b) => {
      const prioDiff = KIND_PRIORITY[a[1]] - KIND_PRIORITY[b[1]];
      if (prioDiff !== 0) return prioDiff;
      return a[0] - b[0];
    })
    .map(([id]) => id);
}

function evaluateHydratedChunksWithClauses(
  chunks: readonly HydratedChunk[],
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
        weight: CONTENT_KIND_WEIGHTS[chunk.kind],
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

function astHasFreeText(node: QueryNode | null): boolean {
  if (!node) return false;
  switch (node.type) {
    case "free":
      return true;
    case "not":
      return astHasFreeText(node.child);
    case "and":
    case "or":
      return node.children.some((child) => astHasFreeText(child));
    default:
      return false;
  }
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

  const migrationPending = store.hasPendingMigration();
  const wantsContent = parsed.referencesContent || CONTENT_KINDS.some((k) => effectiveScopeSet.has(k));
  const allowSingleChar = input.allowSingleCharFullText ?? true;
  const shortQueryDeferred = Boolean(!migrationPending && !allowSingleChar && wantsContent && isBareSingleCharQuery(parsed));

  const isMetadataFast = migrationPending || shortQueryDeferred || !wantsContent;
  const searchMode = isMetadataFast ? "metadata-fast" : "full-text";

  const evalScopes = new Set<SearchScope>(effectiveScopeSet);
  if (shortQueryDeferred) evalScopes.add("meta");

  const allConversations = store.getAllConversations();
  const includeBackground = Boolean(input.filters?.includeBackground || parsed.referencesBackground);
  const visibleConversations = includeBackground
    ? allConversations
    : allConversations.filter((c) => !c.background);

  // While background migration/rebuild is incomplete, defer explicit content-field queries
  // (e.g. `tool:...` or `-tool:...`) AND free-text queries whose effective scopes exclude `meta`
  // (e.g. `scopes: ["tool"]` with `-FORBIDDEN`) rather than evaluating them against partial FTS indexes.
  const defersContentDuringMigration =
    migrationPending && (parsed.referencesContent || (!effectiveScopeSet.has("meta") && astHasFreeText(parsed.ast)));
  if (defersContentDuringMigration) {
    return {
      revision: store.getRevision(),
      searchMode: "metadata-fast",
      shortQueryDeferred: false,
      totalConversations: visibleConversations.length,
      parsed,
      matchedPool: [],
      facets: emptyFacets(),
      hydratedHits: new Map(),
    };
  }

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
      for (const kind of match.matchedChunks.values()) {
        matchedScopeSet.add(kind);
        fieldSet.add(kind);
      }

      const recencyBonus = parseTs(row.lastActivityAt) / 1e15;
      const baseScore = computeMatchScore(sortedMeta, match.matchedChunks);
      matchedPool.push({
        row,
        score: baseScore + recencyBonus,
        metaHits: sortedMeta,
        matchedChunks: match.matchedChunks,
        activeClauses: [...match.activeClauses],
        totalMatches: sortedMeta.length + match.matchedChunks.size,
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
        matchedChunks: new Map(),
        activeClauses: [],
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
  const canUsePoolCache = Boolean(cache && !parsed.hasDateFilter);
  const cacheKey = JSON.stringify([
    input.query,
    [...input.scopes].sort(),
    includeBackground,
    allowSingleChar,
    store.hasPendingMigration(),
  ]);

  let poolEntry = canUsePoolCache ? (cache?.get(cacheKey, revision) ?? null) : null;
  let fromCache = true;
  if (!poolEntry) {
    fromCache = false;
    poolEntry = computePoolForQuery(store, parsed, input);
    if (canUsePoolCache) cache?.set(cacheKey, poolEntry);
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

  // Lazy page-only body hydration: read ONLY the exact top verified chunk IDs for uncached conversations on this page.
  const hitCacheKey = (agentId: string) => `${agentId}:${input.maxSnippets}`;
  const uncachedPage = page.filter((rec) => !poolEntry.hydratedHits.has(hitCacheKey(rec.row.agentId)));

  const neededChunkIds: number[] = [];
  for (const rec of uncachedPage) {
    if (rec.matchedChunks.size === 0 || rec.activeClauses.length === 0) continue;
    const orderedIds = orderMatchedChunkIds(rec.matchedChunks).slice(0, input.maxSnippets);
    for (const id of orderedIds) neededChunkIds.push(id);
  }

  const hydratedBodiesByAgent = neededChunkIds.length
    ? store.getChunkBodiesByIds(neededChunkIds)
    : new Map<string, HydratedChunk[]>();

  for (const rec of uncachedPage) {
    const chunks = hydratedBodiesByAgent.get(rec.row.agentId) ?? [];
    const contentHits = evaluateHydratedChunksWithClauses(chunks, rec.activeClauses);
    const { titleRanges, branchRanges, workspaceRanges } = extractInlineMetaRanges(rec.metaHits);
    const visibleHits = selectCardSnippets(rec.metaHits, contentHits, input.maxSnippets);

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
      totalMatches: rec.totalMatches,
      matchedScopes: rec.matchedScopes,
      matchedFields: rec.matchedFields,
      titleRanges,
      branchRanges,
      workspaceRanges,
      snippets: visibleHits.map((h) => toSnippet(h)),
      hasMoreSnippets: rec.totalMatches > visibleHits.length,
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

type DetailItemDescriptor =
  | { kind: "content"; chunkId: number }
  | { kind: "meta"; hit: EvaluatedHit };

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

  const migrationPending = store.hasPendingMigration();
  const defersContentDuringMigration =
    migrationPending && (parsed.referencesContent || (!effectiveScopes.has("meta") && astHasFreeText(parsed.ast)));
  if (defersContentDuringMigration) {
    return { agentId: input.agentId, totalMatches: 0, snippets: [], hasMore: false };
  }

  const wantsContent = parsed.referencesContent || CONTENT_KINDS.some((k) => effectiveScopes.has(k));
  const singlePool = new Map<string, StoredConversationRow>([[row.agentId, row]]);
  const resolved = resolveAstOverStore(store, parsed.ast, singlePool, effectiveScopes, migrationPending || !wantsContent);
  const match = resolved.get(row.agentId);
  if (!match) {
    return { agentId: input.agentId, totalMatches: 0, snippets: [], hasMore: false };
  }

  // Build deterministic, complete ordering across ALL verified matches (content first, then metadata)
  // so totals are exact and offset pagination is 100% stable across arbitrarily many chunks.
  const orderedChunkIds = orderMatchedChunkIds(match.matchedChunks);
  const sortedMeta = sortHitsByPriority(match.metaHits);
  const allDescriptors: DetailItemDescriptor[] = [
    ...orderedChunkIds.map((chunkId): DetailItemDescriptor => ({ kind: "content", chunkId })),
    ...sortedMeta.map((hit): DetailItemDescriptor => ({ kind: "meta", hit })),
  ];

  const totalMatches = allDescriptors.length;
  const pageDescriptors = allDescriptors.slice(input.offset, input.offset + input.limit);
  const sliceChunkIds = pageDescriptors
    .filter((d): d is Extract<DetailItemDescriptor, { kind: "content" }> => d.kind === "content")
    .map((d) => d.chunkId);

  const hydratedChunks = sliceChunkIds.length
    ? (store.getChunkBodiesByIds(sliceChunkIds).get(row.agentId) ?? [])
    : [];
  const hydratedById = new Map<number, HydratedChunk>(hydratedChunks.map((c) => [c.id, c]));
  const activeClauses = [...match.activeClauses];

  const detailOpts: SnippetFormatOptions = {
    contextBefore: DETAIL_SNIPPET_CONTEXT_BEFORE,
    maxLength: DETAIL_SNIPPET_MAX_LENGTH,
    preserveLineBreaks: true,
  };

  const snippets: SearchSnippet[] = [];
  for (const desc of pageDescriptors) {
    if (desc.kind === "meta") {
      snippets.push(toSnippet(desc.hit, detailOpts));
      continue;
    }
    const chunk = hydratedById.get(desc.chunkId);
    if (!chunk) continue;
    const hits = evaluateHydratedChunksWithClauses([chunk], activeClauses);
    if (hits[0]) {
      snippets.push(toSnippet(hits[0], detailOpts));
    }
  }

  return {
    agentId: input.agentId,
    totalMatches,
    snippets,
    hasMore: input.offset + pageDescriptors.length < totalMatches,
  };
}
