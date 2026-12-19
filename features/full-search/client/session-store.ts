import type { SearchConversationsOutput, SearchFilters } from "../shared/contracts";
import {
  ALL_SEARCH_SCOPES,
  type ArchiveScope,
  type GroupByKey,
  type Preferences,
  type SearchScope,
  type SortDirection,
  type SortKey,
  type StateRetention,
} from "../shared/settings";

export const MAX_RECENT_SEARCHES = 8;

const RETENTION_TTL_MS: Record<Exclude<StateRetention, "always" | "reset">, number> = {
  "5m": 5 * 60_000,
  "10m": 10 * 60_000,
  "30m": 30 * 60_000,
};

export const RETENTION_LABELS: Record<StateRetention, string> = {
  "5m": "5 分钟",
  "10m": "10 分钟",
  "30m": "30 分钟",
  always: "始终保持",
  reset: "每次重置",
};

export interface SearchCriteria {
  query: string;
  scopes: SearchScope[];
  archiveScope: ArchiveScope;
  sort: SortKey;
  sortDirection: SortDirection;
  groupBy: GroupByKey;
  filters: SearchFilters;
}

export interface CommittedResultCriteria extends SearchCriteria {
  allowSingleChar: boolean;
}

export interface SearchViewSnapshot extends SearchCriteria {
  limit: number;
  loadedCount: number;
  showFilters: boolean;
  collapsedGroups: Record<string, boolean>;
  scrollY: number;
  selectedAgentId: string | null;
  lastOpenedAgentId: string | null;
  forcedFullTextQuery: string | null;
  lastResult: SearchConversationsOutput | null;
  lastResultCriteria: CommittedResultCriteria | null;
}

export interface RecentSearchEntry extends SearchCriteria {
  id: string;
  summary: string;
  savedAt: number;
  totalHits: number | null;
}

export interface SessionEntryResolution {
  mode: "fresh" | "restored" | "auto-reset";
  snapshot: SearchViewSnapshot;
  autoResetFrom: RecentSearchEntry | null;
  autoResetReason: string | null;
  recent: RecentSearchEntry[];
}

function cloneFilters(filters: SearchFilters): SearchFilters {
  return {
    ...(filters.statuses?.length ? { statuses: [...filters.statuses] } : {}),
    ...(filters.workspaces?.length ? { workspaces: [...filters.workspaces] } : {}),
    ...(filters.branches?.length ? { branches: [...filters.branches] } : {}),
    ...(filters.providers?.length ? { providers: [...filters.providers] } : {}),
    ...(filters.matchedScopes?.length ? { matchedScopes: [...filters.matchedScopes] } : {}),
    includeBackground: Boolean(filters.includeBackground),
  };
}

function sameStringSet(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const sa = new Set(a ?? []);
  const sb = new Set(b ?? []);
  if (sa.size !== sb.size) return false;
  for (const item of sa) {
    if (!sb.has(item)) return false;
  }
  return true;
}

export function createDefaultSnapshot(prefs: Preferences, pageSize: number, query = ""): SearchViewSnapshot {
  return {
    query,
    scopes: [...prefs.defaultScopes],
    archiveScope: prefs.defaultArchiveScope,
    sort: prefs.defaultSort,
    sortDirection: prefs.defaultSort === "title" ? "asc" : "desc",
    groupBy: prefs.defaultGroupBy,
    filters: { includeBackground: prefs.includeBackground },
    limit: pageSize,
    loadedCount: pageSize,
    showFilters: false,
    collapsedGroups: {},
    scrollY: 0,
    selectedAgentId: null,
    lastOpenedAgentId: null,
    forcedFullTextQuery: null,
    lastResult: null,
    lastResultCriteria: null,
  };
}

export function criteriaMatchesCommitted(
  draft: SearchCriteria,
  draftAllowSingleChar: boolean,
  committed: CommittedResultCriteria | null | undefined,
): boolean {
  if (!committed) return false;
  if (draft.query !== committed.query) return false;
  if (draftAllowSingleChar !== committed.allowSingleChar) return false;
  if (!sameStringSet(draft.scopes, committed.scopes)) return false;
  if (draft.archiveScope !== committed.archiveScope) return false;
  if (draft.sort !== committed.sort) return false;
  if (draft.sortDirection !== committed.sortDirection) return false;
  if (Boolean(draft.filters.includeBackground) !== Boolean(committed.filters.includeBackground)) return false;
  if (!sameStringSet(draft.filters.statuses, committed.filters.statuses)) return false;
  if (!sameStringSet(draft.filters.workspaces, committed.filters.workspaces)) return false;
  if (!sameStringSet(draft.filters.branches, committed.filters.branches)) return false;
  if (!sameStringSet(draft.filters.providers, committed.filters.providers)) return false;
  if (!sameStringSet(draft.filters.matchedScopes, committed.filters.matchedScopes)) return false;
  return true;
}

function hasPreservableViewState(snapshot: SearchViewSnapshot, prefs: Preferences): boolean {
  return (
    hasCustomCriteria(snapshot, prefs) ||
    snapshot.scrollY > 0 ||
    snapshot.selectedAgentId !== null ||
    snapshot.lastOpenedAgentId !== null ||
    snapshot.forcedFullTextQuery !== null
  );
}

export function hasCustomCriteria(criteria: SearchCriteria, prefs: Preferences): boolean {
  if (criteria.query.trim().length > 0) return true;
  if (!sameStringSet(criteria.scopes, prefs.defaultScopes)) return true;
  if (criteria.archiveScope !== prefs.defaultArchiveScope) return true;
  if (criteria.sort !== prefs.defaultSort) return true;
  const expectedDir: SortDirection = prefs.defaultSort === "title" ? "asc" : "desc";
  if (criteria.sortDirection !== expectedDir) return true;
  if (criteria.groupBy !== prefs.defaultGroupBy) return true;
  if (Boolean(criteria.filters.includeBackground) !== prefs.includeBackground) return true;
  if ((criteria.filters.statuses?.length ?? 0) > 0) return true;
  if ((criteria.filters.workspaces?.length ?? 0) > 0) return true;
  if ((criteria.filters.branches?.length ?? 0) > 0) return true;
  if ((criteria.filters.providers?.length ?? 0) > 0) return true;
  if ((criteria.filters.matchedScopes?.length ?? 0) > 0) return true;
  return false;
}

function summarizeCriteria(criteria: SearchCriteria): string {
  const parts: string[] = [];
  const q = criteria.query.trim();
  if (q) parts.push(q.length > 40 ? `${q.slice(0, 40)}…` : q);
  if (criteria.archiveScope === "archived") parts.push("仅已归档");
  else if (criteria.archiveScope === "active") parts.push("仅活跃");
  if (criteria.scopes.length === 1 && criteria.scopes[0] === "meta") {
    parts.push("仅元数据");
  } else if (criteria.scopes.length < ALL_SEARCH_SCOPES.length) {
    parts.push(`${criteria.scopes.length} 项范围`);
  }
  if (criteria.groupBy !== "none") parts.push(`按 ${criteria.groupBy} 分组`);
  const filterCount =
    (criteria.filters.statuses?.length ?? 0) +
    (criteria.filters.workspaces?.length ?? 0) +
    (criteria.filters.branches?.length ?? 0) +
    (criteria.filters.providers?.length ?? 0) +
    (criteria.filters.matchedScopes?.length ?? 0);
  if (filterCount > 0) parts.push(`${filterCount} 项筛选`);
  return parts.join(" · ") || "自定义筛选";
}

function criteriaSignature(criteria: SearchCriteria): string {
  return JSON.stringify({
    q: criteria.query.trim(),
    sc: [...criteria.scopes].sort(),
    ar: criteria.archiveScope,
    so: criteria.sort,
    sd: criteria.sortDirection,
    gr: criteria.groupBy,
    fi: {
      st: [...(criteria.filters.statuses ?? [])].sort(),
      ws: [...(criteria.filters.workspaces ?? [])].sort(),
      br: [...(criteria.filters.branches ?? [])].sort(),
      pr: [...(criteria.filters.providers ?? [])].sort(),
      ms: [...(criteria.filters.matchedScopes ?? [])].sort(),
      bg: Boolean(criteria.filters.includeBackground),
    },
  });
}

function cloneCommittedCriteria(
  committed: CommittedResultCriteria | null | undefined,
): CommittedResultCriteria | null {
  if (!committed) return null;
  return {
    ...committed,
    scopes: [...committed.scopes],
    filters: cloneFilters(committed.filters),
  };
}

function cloneSnapshot(snapshot: SearchViewSnapshot): SearchViewSnapshot {
  return {
    ...snapshot,
    scopes: [...snapshot.scopes],
    filters: cloneFilters(snapshot.filters),
    collapsedGroups: { ...snapshot.collapsedGroups },
    lastResultCriteria: cloneCommittedCriteria(snapshot.lastResultCriteria),
  };
}

export interface SearchSessionStore {
  enter(prefs: Preferences, pageSize: number, routeQuery?: string): SessionEntryResolution;
  save(snapshot: SearchViewSnapshot): void;
  leave(snapshot: SearchViewSnapshot): void;
  updateScrollY(scrollY: number): void;
  markOpenedAgent(agentId: string): void;
  recordRecent(criteria: SearchCriteria, prefs: Preferences, totalHits: number | null): RecentSearchEntry[];
  startNewSearch(
    current: SearchViewSnapshot,
    prefs: Preferences,
    pageSize: number,
  ): { snapshot: SearchViewSnapshot; previousEntry: RecentSearchEntry | null; recent: RecentSearchEntry[] };
  restoreRecent(id: string, prefs: Preferences, pageSize: number): SearchViewSnapshot | null;
  getRecent(): RecentSearchEntry[];
  clear(): void;
}

export function createSearchSessionStore(clock: () => number = () => Date.now()): SearchSessionStore {
  let savedSnapshot: SearchViewSnapshot | null = null;
  let leftAt: number | null = null;
  let recent: RecentSearchEntry[] = [];
  let seq = 0;

  function pushRecent(criteria: SearchCriteria, prefs: Preferences, totalHits: number | null): RecentSearchEntry | null {
    if (!hasCustomCriteria(criteria, prefs)) return null;
    const sig = criteriaSignature(criteria);
    const entry: RecentSearchEntry = {
      id: `recent-${++seq}`,
      query: criteria.query,
      scopes: [...criteria.scopes],
      archiveScope: criteria.archiveScope,
      sort: criteria.sort,
      sortDirection: criteria.sortDirection,
      groupBy: criteria.groupBy,
      filters: cloneFilters(criteria.filters),
      summary: summarizeCriteria(criteria),
      savedAt: clock(),
      totalHits,
    };
    recent = [entry, ...recent.filter((item) => criteriaSignature(item) !== sig)].slice(0, MAX_RECENT_SEARCHES);
    return entry;
  }

  return {
    enter(prefs, pageSize, routeQuery) {
      if (routeQuery && routeQuery.trim().length > 0) {
        const fresh = createDefaultSnapshot(prefs, pageSize, routeQuery);
        savedSnapshot = cloneSnapshot(fresh);
        leftAt = null;
        return {
          mode: "fresh",
          snapshot: fresh,
          autoResetFrom: null,
          autoResetReason: null,
          recent: [...recent],
        };
      }

      if (!savedSnapshot || !hasPreservableViewState(savedSnapshot, prefs)) {
        const fresh = createDefaultSnapshot(prefs, pageSize);
        savedSnapshot = cloneSnapshot(fresh);
        leftAt = null;
        return {
          mode: "fresh",
          snapshot: fresh,
          autoResetFrom: null,
          autoResetReason: null,
          recent: [...recent],
        };
      }

      const retention = prefs.stateRetention;
      let shouldAutoReset = false;
      let autoResetReason: string | null = null;

      if (retention === "reset") {
        shouldAutoReset = true;
        autoResetReason = "已按偏好自动开启新搜索";
      } else if (retention !== "always" && leftAt !== null) {
        const ttl = RETENTION_TTL_MS[retention];
        if (clock() - leftAt > ttl) {
          shouldAutoReset = true;
          autoResetReason = `离开超过 ${RETENTION_LABELS[retention]}，已自动开启新搜索`;
        }
      }

      leftAt = null;

      if (shouldAutoReset) {
        const archived = pushRecent(savedSnapshot, prefs, savedSnapshot.lastResult?.totalHits ?? null);
        const fresh = createDefaultSnapshot(prefs, pageSize);
        savedSnapshot = cloneSnapshot(fresh);
        return {
          mode: archived ? "auto-reset" : "fresh",
          snapshot: fresh,
          autoResetFrom: archived,
          autoResetReason: archived ? autoResetReason : null,
          recent: [...recent],
        };
      }

      return {
        mode: "restored",
        snapshot: cloneSnapshot(savedSnapshot),
        autoResetFrom: null,
        autoResetReason: null,
        recent: [...recent],
      };
    },

    save(snapshot) {
      savedSnapshot = cloneSnapshot(snapshot);
    },

    leave(snapshot) {
      savedSnapshot = cloneSnapshot(snapshot);
      leftAt = clock();
    },

    updateScrollY(scrollY) {
      if (!savedSnapshot) return;
      savedSnapshot = { ...savedSnapshot, scrollY };
    },

    markOpenedAgent(agentId) {
      if (!savedSnapshot) return;
      savedSnapshot = { ...savedSnapshot, lastOpenedAgentId: agentId };
    },

    recordRecent(criteria, prefs, totalHits) {
      pushRecent(criteria, prefs, totalHits);
      return [...recent];
    },

    startNewSearch(current, prefs, pageSize) {
      const previousEntry = pushRecent(current, prefs, current.lastResult?.totalHits ?? null);
      const fresh = createDefaultSnapshot(prefs, pageSize);
      savedSnapshot = cloneSnapshot(fresh);
      leftAt = null;
      return {
        snapshot: fresh,
        previousEntry,
        recent: [...recent],
      };
    },

    restoreRecent(id, prefs, pageSize) {
      const target = recent.find((item) => item.id === id);
      if (!target) return null;
      const restored: SearchViewSnapshot = {
        ...createDefaultSnapshot(prefs, pageSize),
        query: target.query,
        scopes: [...target.scopes],
        archiveScope: target.archiveScope,
        sort: target.sort,
        sortDirection: target.sortDirection,
        groupBy: target.groupBy,
        filters: cloneFilters(target.filters),
      };
      savedSnapshot = cloneSnapshot(restored);
      leftAt = null;
      return restored;
    },

    getRecent() {
      return [...recent];
    },

    clear() {
      savedSnapshot = null;
      leftAt = null;
      recent = [];
    },
  };
}
