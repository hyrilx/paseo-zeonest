import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView as NativeScrollView,
  type TextInput as NativeTextInput,
} from "react-native";
import {
  useRpc,
  useSettings,
  useSubscription,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import {
  getConversationMatchesRpc,
  getIndexStatusRpc,
  indexStatusSubscription,
  searchConversationsRpc,
  triggerReindexRpc,
  type AgentStatus,
  type IndexStatus,
  type SearchConversationsOutput,
  type SearchFilters,
} from "../shared/contracts";
import { QUERY_SYNTAX_GUIDE } from "../shared/query-language";
import {
  ALL_SEARCH_SCOPES,
  defaultPreferences,
  preferences,
  type ArchiveScope,
  type GroupByKey,
  type SearchScope,
  type SortDirection,
  type SortKey,
} from "../shared/settings";
import {
  ARCHIVE_OPTIONS,
  formatRelativeTime,
  GROUP_OPTIONS,
  groupSearchHits,
  SCOPE_OPTIONS,
  SORT_OPTIONS,
} from "./format";
import {
  ConversationDetailInspector,
  ConversationListRow,
  ConversationResultCard,
} from "./result-card";
import {
  createSearchSessionStore,
  criteriaMatchesCommitted,
  hasCustomCriteria,
  type CommittedResultCriteria,
  type RecentSearchEntry,
  type SearchSessionStore,
  type SearchViewSnapshot,
} from "./session-store";
import { resolveSearchPalette } from "./theme-tone";

const SEARCH_DEBOUNCE_MS = 160;
const PAGE_SIZE = 50;

const EMPTY_SUB_INPUT = {};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  headerSection: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 9,
    gap: 8,
  },
  headerSectionCompact: {
    paddingHorizontal: 11,
    paddingTop: 9,
    paddingBottom: 7,
    gap: 7,
  },
  searchBarRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    borderRadius: 9,
    borderWidth: 1,
    paddingHorizontal: 11,
    minHeight: 38,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    lineHeight: 20,
    paddingVertical: 7,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    flexShrink: 0,
  },
  ghostBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4.5,
    borderRadius: 6,
  },
  ghostBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
  },
  errorText: {
    fontSize: 12,
    lineHeight: 17,
    flex: 1,
  },
  syntaxPanel: {
    borderRadius: 8,
    padding: 10,
    gap: 8,
    maxHeight: 210,
  },
  syntaxGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  syntaxChip: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    gap: 2,
  },
  syntaxToken: {
    fontFamily: "monospace",
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: "600",
  },
  syntaxDesc: {
    fontSize: 11,
    lineHeight: 14,
  },
  retentionBanner: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 7,
  },
  retentionInfo: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 180,
  },
  retentionText: {
    fontSize: 12,
    lineHeight: 17,
    flex: 1,
  },
  historyPanel: {
    borderRadius: 8,
    padding: 10,
    gap: 6,
    maxHeight: 190,
  },
  historyRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 6,
  },
  historySummary: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
    flex: 1,
  },
  historyMeta: {
    fontSize: 11,
    lineHeight: 15,
    flexShrink: 0,
  },

  // --- Borderless De-noised Control Strips ---
  controlStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  tray: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 7,
    padding: 2,
    gap: 2,
  },
  trayItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 5.5,
  },
  trayText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
  },
  hairlineDivider: {
    width: 1,
    height: 14,
    marginHorizontal: 4,
  },
  toolbarRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  inlineTabRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  inlineTabLabel: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "600",
    marginRight: 3,
  },
  inlineTab: {
    paddingHorizontal: 7,
    paddingVertical: 3.5,
    borderRadius: 5,
  },
  inlineTabText: {
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: "500",
  },
  toolbarRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  summaryText: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  progressStrip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  progressTrack: {
    height: 3,
    borderRadius: 2,
    overflow: "hidden",
    width: 120,
  },
  progressFill: {
    height: "100%",
    borderRadius: 2,
  },
  filterDrawer: {
    borderRadius: 8,
    padding: 10,
    gap: 7,
  },
  filterRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
  },
  filterChip: {
    paddingHorizontal: 8,
    paddingVertical: 3.5,
    borderRadius: 5.5,
  },
  deferredNotice: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },

  // --- Wide Split View Body ---
  splitContainer: {
    flex: 1,
    flexDirection: "row",
    minHeight: 0,
  },
  leftPane: {
    width: "42%",
    minWidth: 320,
    maxWidth: 480,
    borderRightWidth: StyleSheet.hairlineWidth,
    minHeight: 0,
  },
  rightPane: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  resultsScroll: {
    flex: 1,
    minHeight: 0,
  },
  compactResultsContent: {
    paddingHorizontal: 11,
    paddingVertical: 10,
    gap: 8,
  },
  groupHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  groupHeaderCompact: {
    paddingVertical: 5,
    paddingHorizontal: 4,
    borderBottomWidth: 0,
  },
  groupTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 1,
  },
  groupTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "700",
  },
  emptyBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 46,
    paddingHorizontal: 20,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: "600",
    textAlign: "center",
  },
  emptyHint: {
    fontSize: 12.5,
    lineHeight: 18,
    textAlign: "center",
    maxWidth: 400,
  },
  loadMoreBtn: {
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 7,
    marginVertical: 10,
  },
});

export interface FullSearchScreenExtraProps {
  onOpenSettings?: () => void;
  sessionStore?: SearchSessionStore;
}

function toggleArrayItem<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

function ghostSurfaceBg(
  active: boolean,
  pressed: boolean,
  colors: PluginScreenProps["theme"]["colors"],
  activeChipBg: string,
): string {
  if (active) return activeChipBg;
  if (pressed) return colors.surface2;
  return "transparent";
}

function archiveCountFor(
  key: ArchiveScope,
  result: SearchConversationsOutput | null,
): number | undefined {
  if (!result) return undefined;
  if (key === "all") return result.facets.archivedCounts.all;
  if (key === "active") return result.facets.archivedCounts.active;
  return result.facets.archivedCounts.archived;
}

function resolveEmptyHint(shortQueryDeferred: boolean, isMetaOnly: boolean): string {
  if (shortQueryDeferred) {
    return "当前仅匹配了单字符元数据，可继续输入第 2 字或点击「立即全文检索」检索对话正文。";
  }
  if (isMetaOnly) {
    return "当前处于「仅元数据」加速模式，可切换「全量」以检索对话正文、思考过程与工具调用。";
  }
  return "可尝试调整关键字、清空筛选条件，或使用 OR / 归档范围扩大检索。";
}

export function FullSearchScreen({
  theme,
  host,
  layout,
  navigation,
  params,
  onOpenSettings,
  sessionStore,
}: PluginScreenProps & FullSearchScreenExtraProps) {
  const { colors } = theme;
  const palette = useMemo(() => resolveSearchPalette(colors), [colors]);
  const compact = layout.compact;

  const [fallbackStore] = useState(() => createSearchSessionStore());
  const store = sessionStore ?? fallbackStore;

  const settingsState = useSettings(preferences);
  const effectivePrefs = settingsState.status === "ready" ? settingsState.values : defaultPreferences;
  const effectivePrefsRef = useRef(effectivePrefs);
  effectivePrefsRef.current = effectivePrefs;

  const [entry] = useState(() => store.enter(effectivePrefs, PAGE_SIZE, params.q));
  const initializedFromPrefs = useRef(entry.mode === "restored");

  const runSearchRpc = useRpc(searchConversationsRpc);
  const loadMatchesRpc = useRpc(getConversationMatchesRpc);
  const fetchStatusRpc = useRpc(getIndexStatusRpc);
  const reindexRpc = useRpc(triggerReindexRpc);
  const runSearchRpcRef = useRef(runSearchRpc);
  runSearchRpcRef.current = runSearchRpc;
  const loadMatchesRpcRef = useRef(loadMatchesRpc);
  loadMatchesRpcRef.current = loadMatchesRpc;
  const fetchStatusRpcRef = useRef(fetchStatusRpc);
  fetchStatusRpcRef.current = fetchStatusRpc;

  const inputRef = useRef<NativeTextInput | null>(null);
  const scrollRef = useRef<NativeScrollView | null>(null);
  const scrollYRef = useRef(entry.snapshot.scrollY);

  const [query, setQuery] = useState(entry.snapshot.query);
  const [scopes, setScopes] = useState<SearchScope[]>(() => [...entry.snapshot.scopes]);
  const [archiveScope, setArchiveScope] = useState<ArchiveScope>(entry.snapshot.archiveScope);
  const [sort, setSort] = useState<SortKey>(entry.snapshot.sort);
  const [sortDirection, setSortDirection] = useState<SortDirection>(entry.snapshot.sortDirection);
  const [groupBy, setGroupBy] = useState<GroupByKey>(entry.snapshot.groupBy);
  const groupByRef = useRef(groupBy);
  groupByRef.current = groupBy;

  const [filters, setFilters] = useState<SearchFilters>(() => ({ ...entry.snapshot.filters }));
  const [limit, setLimit] = useState(entry.snapshot.limit);
  const [showFilters, setShowFilters] = useState(entry.snapshot.showFilters);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => ({
    ...entry.snapshot.collapsedGroups,
  }));
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(
    entry.snapshot.selectedAgentId ?? entry.snapshot.lastResult?.hits[0]?.agentId ?? null,
  );
  const [lastOpenedAgentId, setLastOpenedAgentId] = useState<string | null>(
    entry.snapshot.lastOpenedAgentId,
  );
  const [autoResetFrom, setAutoResetFrom] = useState<RecentSearchEntry | null>(entry.autoResetFrom);
  const [autoResetReason, setAutoResetReason] = useState<string | null>(entry.autoResetReason);
  const [recentSearches, setRecentSearches] = useState<RecentSearchEntry[]>(() => entry.recent);
  const [forcedFullTextQuery, setForcedFullTextQuery] = useState<string | null>(
    entry.snapshot.forcedFullTextQuery,
  );

  const [showSyntax, setShowSyntax] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [inputFocused, setInputFocused] = useState(false);

  const [indexStatus, setIndexStatus] = useState<IndexStatus | null>(
    entry.snapshot.lastResult?.indexStatus ?? null,
  );
  const initialDraftAllowSingle =
    entry.snapshot.forcedFullTextQuery !== null &&
    entry.snapshot.forcedFullTextQuery === entry.snapshot.query.trim();
  const restoredMatchesDraft = Boolean(
    entry.mode === "restored" &&
      entry.snapshot.lastResult &&
      criteriaMatchesCommitted(entry.snapshot, initialDraftAllowSingle, entry.snapshot.lastResultCriteria),
  );
  const [result, setResult] = useState<SearchConversationsOutput | null>(
    restoredMatchesDraft ? entry.snapshot.lastResult : null,
  );
  const [committedSearch, setCommittedSearch] = useState<{
    query: string;
    scopes: SearchScope[];
    archiveScope: ArchiveScope;
    filters: SearchFilters;
    sort: SortKey;
    sortDirection: SortDirection;
    shortQueryDeferred: boolean;
    allowSingleChar: boolean;
    generation: number;
  } | null>(() => {
    if (!restoredMatchesDraft || !entry.snapshot.lastResult || !entry.snapshot.lastResultCriteria) {
      return null;
    }
    const c = entry.snapshot.lastResultCriteria;
    return {
      query: c.query,
      scopes: [...c.scopes],
      archiveScope: c.archiveScope,
      filters: { ...c.filters },
      sort: c.sort,
      sortDirection: c.sortDirection,
      shortQueryDeferred: Boolean(entry.snapshot.lastResult.shortQueryDeferred),
      allowSingleChar: c.allowSingleChar,
      generation: 0,
    };
  });
  const committedSearchRef = useRef(committedSearch);
  committedSearchRef.current = committedSearch;

  const loadedCountRef = useRef(
    restoredMatchesDraft
      ? Math.max(PAGE_SIZE, entry.snapshot.loadedCount, entry.snapshot.lastResult?.hits.length ?? 0)
      : PAGE_SIZE,
  );

  const [searching, setSearching] = useState(false);
  const [loadingMoreResults, setLoadingMoreResults] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);

  const requestSeq = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipNextDebounceRef = useRef(restoredMatchesDraft);
  const restoredIndexSnapshotRef = useRef<IndexStatus | null>(
    restoredMatchesDraft ? (entry.snapshot.lastResult?.indexStatus ?? null) : null,
  );
  const prevRefreshNonceRef = useRef(0);
  const prevPhaseRef = useRef<IndexStatus["phase"] | null>(null);
  const prevMigratingRef = useRef<boolean>(
    entry.snapshot.lastResult?.indexStatus?.migrationProgress !== undefined,
  );
  const [refreshNonce, setRefreshNonce] = useState(0);

  const buildCurrentSnapshot = useCallback(
    (
      overrideResult?: SearchConversationsOutput | null,
      overrideOpened?: string | null,
      overrideSelected?: string | null,
    ): SearchViewSnapshot => {
      const effectiveResult = overrideResult === undefined ? result : overrideResult;
      const effectiveCommitted = committedSearchRef.current;
      const lastResultCriteria: CommittedResultCriteria | null =
        effectiveResult && effectiveCommitted
          ? {
              query: effectiveCommitted.query,
              scopes: [...effectiveCommitted.scopes],
              archiveScope: effectiveCommitted.archiveScope,
              sort: effectiveCommitted.sort,
              sortDirection: effectiveCommitted.sortDirection,
              groupBy: groupByRef.current,
              filters: { ...effectiveCommitted.filters },
              allowSingleChar: effectiveCommitted.allowSingleChar,
            }
          : null;
      return {
        query,
        scopes,
        archiveScope,
        sort,
        sortDirection,
        groupBy,
        filters,
        limit,
        loadedCount: Math.max(PAGE_SIZE, effectiveResult?.hits.length ?? 0, loadedCountRef.current),
        showFilters,
        collapsedGroups,
        scrollY: scrollYRef.current,
        selectedAgentId: overrideSelected === undefined ? selectedAgentId : overrideSelected,
        lastOpenedAgentId: overrideOpened === undefined ? lastOpenedAgentId : overrideOpened,
        forcedFullTextQuery,
        lastResult: effectiveResult,
        lastResultCriteria,
      };
    },
    [
      query,
      scopes,
      archiveScope,
      sort,
      sortDirection,
      groupBy,
      filters,
      limit,
      showFilters,
      collapsedGroups,
      selectedAgentId,
      lastOpenedAgentId,
      forcedFullTextQuery,
      result,
    ],
  );

  const latestSnapshotRef = useRef<SearchViewSnapshot>(entry.snapshot);
  latestSnapshotRef.current = buildCurrentSnapshot();

  useEffect(() => {
    store.save(latestSnapshotRef.current);
  }, [
    store,
    query,
    scopes,
    archiveScope,
    sort,
    sortDirection,
    groupBy,
    filters,
    limit,
    showFilters,
    collapsedGroups,
    selectedAgentId,
    lastOpenedAgentId,
    forcedFullTextQuery,
    result,
  ]);

  useEffect(() => {
    return () => {
      store.leave(latestSnapshotRef.current);
    };
  }, [store]);

  useEffect(() => {
    if (entry.mode === "restored" && entry.snapshot.scrollY > 0) {
      const targetY = entry.snapshot.scrollY;
      const timer = setTimeout(() => {
        scrollRef.current?.scrollTo?.({ y: targetY, animated: false });
      }, 30);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [entry]);

  useEffect(() => {
    if (initializedFromPrefs.current || settingsState.status !== "ready") return;
    initializedFromPrefs.current = true;
    const vals = settingsState.values;
    setScopes([...vals.defaultScopes]);
    setArchiveScope(vals.defaultArchiveScope);
    setSort(vals.defaultSort);
    setSortDirection(vals.defaultSort === "title" ? "asc" : "desc");
    setGroupBy(vals.defaultGroupBy);
    setFilters((prev) => ({ ...prev, includeBackground: vals.includeBackground }));
  }, [settingsState]);

  const checkRestoredIndexDrift = useCallback((status: IndexStatus) => {
    const restored = restoredIndexSnapshotRef.current;
    if (!restored) return;
    const restoredWasMigrating = restored.migrationProgress !== undefined;
    const nowMigrating = status.migrationProgress !== undefined;
    if (restoredWasMigrating && !nowMigrating && status.phase !== "error") {
      restoredIndexSnapshotRef.current = null;
      setRefreshNonce((n) => n + 1);
      return;
    }
    if (status.phase === "syncing-meta" || status.phase === "indexing-content") {
      // Wait for the active sync to finish; normal phase transition -> idle will refresh.
      return;
    }
    restoredIndexSnapshotRef.current = null;
    const drifted =
      restoredWasMigrating !== nowMigrating ||
      status.lastSyncedAt !== restored.lastSyncedAt ||
      status.indexedConversations !== restored.indexedConversations ||
      status.totalConversations !== restored.totalConversations ||
      status.totalChunks !== restored.totalChunks;
    if (drifted) {
      setRefreshNonce((n) => n + 1);
    }
  }, []);

  useSubscription(indexStatusSubscription, EMPTY_SUB_INPUT, (status) => {
    setIndexStatus(status);
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = status.phase;
    const prevMigrating = prevMigratingRef.current;
    const nowMigrating = status.migrationProgress !== undefined;
    prevMigratingRef.current = nowMigrating;
    const migrationJustCompleted = prevMigrating && !nowMigrating && status.phase !== "error";
    if (migrationJustCompleted || ((prev === "syncing-meta" || prev === "indexing-content") && status.phase === "idle")) {
      restoredIndexSnapshotRef.current = null;
      setRefreshNonce((n) => n + 1);
      return;
    }
    checkRestoredIndexDrift(status);
  });

  useEffect(() => {
    let active = true;
    void fetchStatusRpcRef
      .current({})
      .then((status) => {
        if (!active) return;
        setIndexStatus((curr) => curr ?? status);
        if (status.migrationProgress !== undefined) {
          prevMigratingRef.current = true;
        }
        checkRestoredIndexDrift(status);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [checkRestoredIndexDrift]);

  const fetchConsistentPrefix = useCallback(
    async (
      paramsForQuery: {
        query: string;
        scopes: SearchScope[];
        archiveScope: ArchiveScope;
        filters: SearchFilters;
        sort: SortKey;
        sortDirection: SortDirection;
        allowSingleCharFullText: boolean;
      },
      targetCount: number,
      isStillCurrent: () => boolean,
    ): Promise<SearchConversationsOutput | null> => {
      const collected: SearchConversationsOutput["hits"] = [];
      const seen = new Set<string>();
      let lastRes: SearchConversationsOutput | null = null;
      let offset = 0;

      while (collected.length < targetCount) {
        const pageSize = Math.min(PAGE_SIZE, Math.max(1, targetCount - collected.length));
        const res = await runSearchRpcRef.current({
          query: paramsForQuery.query,
          scopes: paramsForQuery.scopes,
          archiveScope: paramsForQuery.archiveScope,
          filters: paramsForQuery.filters,
          sort: paramsForQuery.sort,
          sortDirection: paramsForQuery.sortDirection,
          limit: pageSize,
          offset,
          maxSnippets: effectivePrefs.maxSnippetMatches,
          allowSingleCharFullText: paramsForQuery.allowSingleCharFullText,
        });
        if (!isStillCurrent()) return null;
        lastRes = res;
        if (!res.ok) return res;

        let addedInPage = 0;
        for (const hit of res.hits) {
          if (seen.has(hit.agentId)) continue;
          seen.add(hit.agentId);
          collected.push(hit);
          addedInPage++;
        }
        offset += res.hits.length;
        if (!res.truncated || res.hits.length === 0 || addedInPage === 0 || collected.length >= res.totalHits) {
          break;
        }
      }

      if (!lastRes) return null;
      return {
        ...lastRes,
        hits: collected,
        truncated: collected.length < lastRes.totalHits,
      };
    },
    [effectivePrefs.maxSnippetMatches],
  );

  // Notice: groupBy is intentionally read from groupByRef so switching pure client-side grouping
  // NEVER re-triggers a server search RPC!
  const executeQuery = useCallback(
    async (
      currentQuery: string,
      currentScopes: SearchScope[],
      currentArchive: ArchiveScope,
      currentFilters: SearchFilters,
      currentSort: SortKey,
      currentDir: SortDirection,
      currentLimit: number,
      allowSingleCharFullText: boolean,
      presetSeq?: number,
      targetCount?: number,
    ) => {
      const seq = presetSeq ?? ++requestSeq.current;
      const effectiveTarget = Math.max(currentLimit, targetCount ?? currentLimit);
      setSearching(true);
      setLoadingMoreResults(false);
      setRpcError(null);
      try {
        const res =
          effectiveTarget > PAGE_SIZE
            ? await fetchConsistentPrefix(
                {
                  query: currentQuery,
                  scopes: currentScopes,
                  archiveScope: currentArchive,
                  filters: currentFilters,
                  sort: currentSort,
                  sortDirection: currentDir,
                  allowSingleCharFullText,
                },
                effectiveTarget,
                () => seq === requestSeq.current,
              )
            : await runSearchRpcRef.current({
                query: currentQuery,
                scopes: currentScopes,
                archiveScope: currentArchive,
                filters: currentFilters,
                sort: currentSort,
                sortDirection: currentDir,
                limit: effectiveTarget,
                offset: 0,
                maxSnippets: effectivePrefs.maxSnippetMatches,
                allowSingleCharFullText,
              });
        if (!res || seq !== requestSeq.current) return;
        loadedCountRef.current = Math.max(PAGE_SIZE, res.hits.length);
        setResult(res);
        setCommittedSearch({
          query: currentQuery,
          scopes: [...currentScopes],
          archiveScope: currentArchive,
          filters: { ...currentFilters },
          sort: currentSort,
          sortDirection: currentDir,
          shortQueryDeferred: Boolean(res.shortQueryDeferred),
          allowSingleChar: allowSingleCharFullText,
          generation: seq,
        });
        setIndexStatus(res.indexStatus);
        if (res.indexStatus.migrationProgress !== undefined) {
          prevMigratingRef.current = true;
        }
        if (res.ok && currentQuery.trim().length > 0) {
          const updatedRecent = store.recordRecent(
            {
              query: currentQuery,
              scopes: currentScopes,
              archiveScope: currentArchive,
              sort: currentSort,
              sortDirection: currentDir,
              groupBy: groupByRef.current,
              filters: currentFilters,
            },
            effectivePrefsRef.current,
            res.totalHits,
          );
          setRecentSearches(updatedRecent);
        }
      } catch (error) {
        if (seq !== requestSeq.current) return;
        setRpcError(error instanceof Error ? error.message : String(error));
      } finally {
        if (seq === requestSeq.current) setSearching(false);
      }
    },
    [effectivePrefs.maxSnippetMatches, fetchConsistentPrefix, store],
  );

  const allowSingleChar = forcedFullTextQuery !== null && forcedFullTextQuery === query.trim();

  useEffect(() => {
    const isRefreshOnly = refreshNonce !== prevRefreshNonceRef.current;
    prevRefreshNonceRef.current = refreshNonce;
    if (skipNextDebounceRef.current && !isRefreshOnly) {
      skipNextDebounceRef.current = false;
      return;
    }
    skipNextDebounceRef.current = false;
    // Immediately invalidate any in-flight search or load-more from earlier input so stale responses cannot land during debounce.
    const scheduledSeq = ++requestSeq.current;
    setLoadingMoreResults(false);
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    const preserveLoadedDepth = isRefreshOnly ? loadedCountRef.current : PAGE_SIZE;
    if (!isRefreshOnly) loadedCountRef.current = PAGE_SIZE;

    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      if (scheduledSeq !== requestSeq.current) return;
      void executeQuery(
        query,
        scopes,
        archiveScope,
        filters,
        sort,
        sortDirection,
        limit,
        allowSingleChar,
        scheduledSeq,
        preserveLoadedDepth,
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [
    query,
    scopes,
    archiveScope,
    filters,
    sort,
    sortDirection,
    limit,
    allowSingleChar,
    refreshNonce,
    executeQuery,
  ]);

  // Keep selectedAgentId pointing to a valid hit in wide split view
  useEffect(() => {
    const hits = result?.hits ?? [];
    if (hits.length === 0) {
      setSelectedAgentId(null);
      return;
    }
    setSelectedAgentId((prev) =>
      prev && hits.some((h) => h.agentId === prev) ? prev : hits[0]!.agentId,
    );
  }, [result?.hits]);

  const handleForceFullText = useCallback(() => {
    const trimmed = query.trim();
    const shouldForce = trimmed.length > 0;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (shouldForce && forcedFullTextQuery !== trimmed) {
      skipNextDebounceRef.current = true;
      setForcedFullTextQuery(trimmed);
    }
    loadedCountRef.current = PAGE_SIZE;
    void executeQuery(
      query,
      scopes,
      archiveScope,
      filters,
      sort,
      sortDirection,
      limit,
      shouldForce,
    );
  }, [query, forcedFullTextQuery, scopes, archiveScope, filters, sort, sortDirection, limit, executeQuery]);

  const handleLoadMoreResults = useCallback(async () => {
    const active = committedSearchRef.current;
    if (!result?.ok || !result.truncated || !active || loadingMoreResults) return;
    // Bind pagination strictly to the active committed generation; refuse if a newer draft search is pending.
    const expectedGen = active.generation;
    if (expectedGen !== requestSeq.current) return;

    const isStillCurrent = () =>
      expectedGen === requestSeq.current && committedSearchRef.current?.generation === expectedGen;
    const prevCount = result.hits.length;
    const prevStatus = result.indexStatus;

    setLoadingMoreResults(true);
    try {
      const next = await runSearchRpcRef.current({
        query: active.query,
        scopes: active.scopes,
        archiveScope: active.archiveScope,
        filters: active.filters,
        sort: active.sort,
        sortDirection: active.sortDirection,
        limit: PAGE_SIZE,
        offset: prevCount,
        maxSnippets: effectivePrefs.maxSnippetMatches,
        allowSingleCharFullText: active.allowSingleChar,
      });
      if (!isStillCurrent() || !next.ok) return;

      // Handle zero-hit drift (e.g. relative-time window expired all prior results) cleanly without stalling.
      if (next.totalHits === 0) {
        loadedCountRef.current = PAGE_SIZE;
        setResult({ ...next, hits: [], truncated: false });
        setIndexStatus(next.indexStatus);
        return;
      }

      const seen = new Set(result.hits.map((h) => h.agentId));
      const added = next.hits.filter((h) => !seen.has(h.agentId));
      const indexDrifted =
        next.indexStatus.lastSyncedAt !== prevStatus.lastSyncedAt ||
        next.indexStatus.totalChunks !== prevStatus.totalChunks ||
        next.indexStatus.totalConversations !== prevStatus.totalConversations;

      // If index updates shifted sort order so the offset page made zero progress (or overlapped under drift),
      // re-fetch a consistent prefix up to prevCount + PAGE_SIZE so newly moved items appear and pagination never stalls.
      if (added.length === 0 || (indexDrifted && added.length < next.hits.length)) {
        const target = Math.max(1, Math.min(next.totalHits, prevCount + PAGE_SIZE));
        const consistent = await fetchConsistentPrefix(
          {
            query: active.query,
            scopes: active.scopes,
            archiveScope: active.archiveScope,
            filters: active.filters,
            sort: active.sort,
            sortDirection: active.sortDirection,
            allowSingleCharFullText: active.allowSingleChar,
          },
          target,
          isStillCurrent,
        );
        if (!consistent || !isStillCurrent() || !consistent.ok) return;
        loadedCountRef.current = Math.max(PAGE_SIZE, consistent.hits.length);
        setResult(consistent);
        setIndexStatus(consistent.indexStatus);
        return;
      }

      const mergedHits = [...result.hits, ...added];
      loadedCountRef.current = Math.max(PAGE_SIZE, mergedHits.length);
      setResult((prev) => {
        if (!prev || !isStillCurrent()) return prev;
        const prevSeen = new Set(prev.hits.map((h) => h.agentId));
        const safeMerged = [...prev.hits, ...next.hits.filter((h) => !prevSeen.has(h.agentId))];
        return {
          ...next,
          hits: safeMerged,
          truncated: safeMerged.length < next.totalHits && added.length > 0,
        };
      });
      setIndexStatus(next.indexStatus);
    } catch (error) {
      if (isStillCurrent()) {
        setRpcError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (isStillCurrent()) setLoadingMoreResults(false);
    }
  }, [result, loadingMoreResults, effectivePrefs.maxSnippetMatches, fetchConsistentPrefix]);

  const handleToggleScope = (target: SearchScope) => {
    setLimit(PAGE_SIZE);
    setScopes((prev) => {
      if (prev.includes(target)) {
        if (prev.length === 1) return prev;
        return prev.filter((s) => s !== target);
      }
      return ALL_SEARCH_SCOPES.filter((s) => prev.includes(s) || s === target);
    });
  };

  const handleMetaFastPreset = () => {
    setLimit(PAGE_SIZE);
    setScopes(["meta"]);
  };

  const handleAllScopesPreset = () => {
    setLimit(PAGE_SIZE);
    setScopes([...ALL_SEARCH_SCOPES]);
  };

  const handleInsertSyntax = (token: string) => {
    setQuery((prev) => {
      const trimmed = prev.trimEnd();
      return trimmed ? `${trimmed} ${token}` : token;
    });
  };

  const handleTriggerReindex = async (mode: "incremental" | "full") => {
    try {
      const next = await reindexRpc({ mode });
      setIndexStatus(next);
    } catch (error) {
      setRpcError(error instanceof Error ? error.message : String(error));
    }
  };

  const handleLoadCommittedMatches = useCallback(
    async (agentId: string, offset: number, batchLimit: number) => {
      const active = committedSearchRef.current;
      if (!active || active.shortQueryDeferred || !active.query.trim()) {
        return { agentId, totalMatches: 0, snippets: [], hasMore: false };
      }
      return loadMatchesRpcRef.current({
        agentId,
        query: active.query,
        scopes: active.scopes,
        limit: batchLimit,
        offset,
      });
    },
    [],
  );

  const activeFilterCount =
    (filters.statuses?.length ?? 0) +
    (filters.workspaces?.length ?? 0) +
    (filters.branches?.length ?? 0) +
    (filters.providers?.length ?? 0) +
    (filters.matchedScopes?.length ?? 0) +
    (filters.includeBackground ? 1 : 0);

  const resetFilters = () => {
    setLimit(PAGE_SIZE);
    setFilters({ includeBackground: false });
    setArchiveScope("all");
  };

  const groups = useMemo(() => groupSearchHits(result?.hits ?? [], groupBy), [result?.hits, groupBy]);

  const selectedHit = useMemo(() => {
    const hits = result?.hits ?? [];
    if (!hits.length) return null;
    if (selectedAgentId) {
      const exact = hits.find((h) => h.agentId === selectedAgentId);
      if (exact) return exact;
    }
    return hits[0] ?? null;
  }, [result?.hits, selectedAgentId]);

  const applySnapshot = (next: SearchViewSnapshot) => {
    const nextAllowSingle =
      next.forcedFullTextQuery !== null && next.forcedFullTextQuery === next.query.trim();
    const matchesCommitted = Boolean(
      next.lastResult && criteriaMatchesCommitted(next, nextAllowSingle, next.lastResultCriteria),
    );
    loadedCountRef.current = matchesCommitted
      ? Math.max(PAGE_SIZE, next.loadedCount, next.lastResult?.hits.length ?? 0)
      : PAGE_SIZE;
    setQuery(next.query);
    setScopes([...next.scopes]);
    setArchiveScope(next.archiveScope);
    setSort(next.sort);
    setSortDirection(next.sortDirection);
    setGroupBy(next.groupBy);
    setFilters({ ...next.filters });
    setLimit(next.limit);
    setShowFilters(next.showFilters);
    setCollapsedGroups({ ...next.collapsedGroups });
    setSelectedAgentId(next.selectedAgentId);
    setLastOpenedAgentId(next.lastOpenedAgentId);
    setForcedFullTextQuery(next.forcedFullTextQuery);
    setResult(matchesCommitted ? next.lastResult : null);
    setCommittedSearch(
      matchesCommitted && next.lastResult && next.lastResultCriteria
        ? {
            query: next.lastResultCriteria.query,
            scopes: [...next.lastResultCriteria.scopes],
            archiveScope: next.lastResultCriteria.archiveScope,
            filters: { ...next.lastResultCriteria.filters },
            sort: next.lastResultCriteria.sort,
            sortDirection: next.lastResultCriteria.sortDirection,
            shortQueryDeferred: Boolean(next.lastResult.shortQueryDeferred),
            allowSingleChar: next.lastResultCriteria.allowSingleChar,
            generation: requestSeq.current,
          }
        : null,
    );
    scrollYRef.current = next.scrollY;
    scrollRef.current?.scrollTo?.({ y: next.scrollY, animated: false });
  };

  const handleStartNewSearch = () => {
    const res = store.startNewSearch(latestSnapshotRef.current, effectivePrefs, PAGE_SIZE);
    applySnapshot(res.snapshot);
    setRecentSearches(res.recent);
    setAutoResetFrom(res.previousEntry);
    setAutoResetReason(res.previousEntry ? "已开启新搜索" : null);
    setShowHistory(false);
    inputRef.current?.focus?.();
  };

  const handleRestoreRecent = (id: string) => {
    const restored = store.restoreRecent(id, effectivePrefs, PAGE_SIZE);
    if (!restored) return;
    applySnapshot(restored);
    setAutoResetFrom(null);
    setAutoResetReason(null);
    setShowHistory(false);
  };

  const handleOpenAgent = useCallback(
    (agentId: string) => {
      setLastOpenedAgentId(agentId);
      setSelectedAgentId(agentId);
      store.save(buildCurrentSnapshot(undefined, agentId, agentId));
      store.markOpenedAgent(agentId);
      navigation?.openAgent({ agentId, serverId: host.id });
    },
    [buildCurrentSnapshot, host.id, navigation, store],
  );

  const handleOpenWorkspace = useCallback(
    (workspaceId: string) => {
      store.save(latestSnapshotRef.current);
      navigation?.openWorkspace({ workspaceId, serverId: host.id });
    },
    [host.id, navigation, store],
  );

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = event.nativeEvent.contentOffset.y;
    scrollYRef.current = y;
    latestSnapshotRef.current = { ...latestSnapshotRef.current, scrollY: y };
    store.updateScrollY(y);
  };

  const isCustomSearch = hasCustomCriteria(
    { query, scopes, archiveScope, sort, sortDirection, groupBy, filters },
    effectivePrefs,
  );

  const isAllScopes = scopes.length === ALL_SEARCH_SCOPES.length;
  const isMetaOnly = scopes.length === 1 && scopes[0] === "meta";
  const effectiveStatus = indexStatus ?? result?.indexStatus ?? null;
  const isIndexing =
    effectiveStatus?.phase === "syncing-meta" || effectiveStatus?.phase === "indexing-content";
  const progressRatio =
    effectiveStatus?.migrationProgress !== undefined
      ? Math.max(0, Math.min(1, effectiveStatus.migrationProgress))
      : effectiveStatus && effectiveStatus.totalConversations > 0
        ? Math.min(1, effectiveStatus.indexedConversations / effectiveStatus.totalConversations)
        : 0;

  let searchBarBorderColor = palette.subtleDivider;
  if (result?.parseError) {
    searchBarBorderColor = colors.statusDanger;
  } else if (inputFocused) {
    searchBarBorderColor = colors.accent;
  }

  const renderEmptyAndErrors = () => (
    <>
      {rpcError ? (
        <View
          testID="full-search-rpc-error"
          style={[
            styles.errorBanner,
            { backgroundColor: colors.surface1, borderColor: colors.statusDanger, margin: 12 },
          ]}
        >
          <Icon name="AlertTriangle" size={14} color={colors.statusDanger} />
          <Text style={[styles.errorText, { color: colors.statusDanger }]}>{rpcError}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重试搜索"
            onPress={() => {
              void executeQuery(
                query,
                scopes,
                archiveScope,
                filters,
                sort,
                sortDirection,
                limit,
                allowSingleChar,
              );
            }}
            style={[styles.ghostBtn, { backgroundColor: colors.surface0 }]}
          >
            <Text style={[styles.ghostBtnText, { color: colors.foreground }]}>重试</Text>
          </Pressable>
        </View>
      ) : null}

      {effectiveStatus?.phase === "error" && effectiveStatus.error ? (
        <View
          style={[
            styles.errorBanner,
            { backgroundColor: colors.surface1, borderColor: colors.statusWarning, marginHorizontal: 12, marginTop: 8 },
          ]}
        >
          <Icon name="AlertTriangle" size={14} color={colors.statusWarning} />
          <Text style={[styles.errorText, { color: colors.foreground }]}>
            索引同步异常：{effectiveStatus.error}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重新同步索引"
            onPress={() => {
              void handleTriggerReindex("incremental");
            }}
            style={[styles.ghostBtn, { backgroundColor: colors.surface0 }]}
          >
            <Text style={[styles.ghostBtnText, { color: colors.foreground }]}>重试同步</Text>
          </Pressable>
        </View>
      ) : null}

      {result?.ok && result.hits.length === 0 ? (
        <View testID="full-search-empty" style={styles.emptyBox}>
          <Icon name="SearchX" size={26} color={colors.foregroundMuted} />
          <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
            {query.trim() ? "没有找到匹配的对话" : "当前范围内暂无对话"}
          </Text>
          <Text style={[styles.emptyHint, { color: colors.foregroundMuted }]}>
            {resolveEmptyHint(Boolean(result.shortQueryDeferred), isMetaOnly)}
          </Text>
          {result.shortQueryDeferred ? (
            <Pressable
              accessibilityRole="button"
              onPress={handleForceFullText}
              style={[styles.ghostBtn, { backgroundColor: colors.accent }]}
            >
              <Text style={[styles.ghostBtnText, { color: colors.accentForeground }]}>
                立即全文检索
              </Text>
            </Pressable>
          ) : null}
          {!result.shortQueryDeferred && isMetaOnly ? (
            <Pressable
              accessibilityRole="button"
              onPress={handleAllScopesPreset}
              style={[styles.ghostBtn, { backgroundColor: colors.accent }]}
            >
              <Text style={[styles.ghostBtnText, { color: colors.accentForeground }]}>
                切换为全量范围搜索
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </>
  );

  return (
    <View testID="full-search-screen" style={[styles.root, { backgroundColor: colors.surface0 }]}>
      {/* Sticky Top Control Surface (De-noised, Borderless Segmented Trays) */}
      <View
        style={[
          styles.headerSection,
          compact && styles.headerSectionCompact,
          { backgroundColor: colors.surface0, borderBottomColor: palette.subtleDivider },
        ]}
      >
        {/* Row 1: Primary Search Input + Quiet Utility Triggers */}
        <View
          style={[
            styles.searchBarRow,
            { backgroundColor: colors.surface1, borderColor: searchBarBorderColor },
          ]}
        >
          <Icon name="Search" size={15} color={colors.foregroundMuted} />
          <TextInput
            ref={inputRef}
            testID="full-search-input"
            value={query}
            onFocus={() => setInputFocused(true)}
            onBlur={() => setInputFocused(false)}
            onChangeText={(text) => {
              setLimit(PAGE_SIZE);
              setQuery(text);
              setForcedFullTextQuery(null);
              if (autoResetFrom) {
                setAutoResetFrom(null);
                setAutoResetReason(null);
              }
            }}
            onSubmitEditing={handleForceFullText}
            placeholder={
              compact
                ? "搜索全部对话… 支持 title: tool: OR -排除"
                : "搜索全部对话标题、分支、正文、思考与工具调用… 支持 Query Language（单字回车可强制全文）"
            }
            placeholderTextColor={colors.foregroundMuted}
            returnKeyType="search"
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.searchInput, { color: colors.foreground, outlineWidth: 0 }]}
          />
          {query.length > 0 ? (
            <Pressable
              testID="full-search-clear"
              accessibilityRole="button"
              accessibilityLabel="清空搜索框"
              onPress={() => {
                setLimit(PAGE_SIZE);
                setQuery("");
                setForcedFullTextQuery(null);
              }}
              style={{ padding: 4 }}
            >
              <Icon name="X" size={14} color={colors.foregroundMuted} />
            </Pressable>
          ) : null}

          <View style={styles.headerActions}>
            {isCustomSearch ? (
              <Pressable
                testID="full-search-new-search"
                accessibilityRole="button"
                accessibilityLabel="新建搜索并重置全部条件"
                onPress={handleStartNewSearch}
                style={({ pressed }) => [
                  styles.ghostBtn,
                  { backgroundColor: pressed ? colors.surface2 : "transparent" },
                ]}
              >
                <Icon name="RotateCcw" size={12} color={colors.foregroundMuted} />
                <Text style={[styles.ghostBtnText, { color: colors.foreground }]}>
                  {compact ? "新搜索" : "新建搜索"}
                </Text>
              </Pressable>
            ) : null}

            {recentSearches.length > 0 ? (
              <Pressable
                testID="full-search-history-toggle"
                accessibilityRole="button"
                accessibilityLabel="最近搜索记录"
                onPress={() => {
                  setShowHistory((v) => !v);
                  setShowSyntax(false);
                }}
                style={({ pressed }) => [
                  styles.ghostBtn,
                  { backgroundColor: ghostSurfaceBg(showHistory, pressed, colors, palette.activeChipBg) },
                ]}
              >
                <Icon
                  name="History"
                  size={13}
                  color={showHistory ? palette.activeChipFg : colors.foregroundMuted}
                />
                {compact ? null : (
                  <Text
                    style={[
                      styles.ghostBtnText,
                      { color: showHistory ? palette.activeChipFg : colors.foregroundMuted },
                    ]}
                  >
                    最近
                  </Text>
                )}
              </Pressable>
            ) : null}

            <Pressable
              testID="full-search-syntax-toggle"
              accessibilityRole="button"
              accessibilityLabel="高级搜索语法帮助"
              onPress={() => {
                setShowSyntax((v) => !v);
                setShowHistory(false);
              }}
              style={({ pressed }) => [
                styles.ghostBtn,
                { backgroundColor: ghostSurfaceBg(showSyntax, pressed, colors, palette.activeChipBg) },
              ]}
            >
              <Icon
                name="Code2"
                size={13}
                color={showSyntax ? palette.activeChipFg : colors.foregroundMuted}
              />
              {compact ? null : (
                <Text
                  style={[
                    styles.ghostBtnText,
                    { color: showSyntax ? palette.activeChipFg : colors.foregroundMuted },
                  ]}
                >
                  语法
                </Text>
              )}
            </Pressable>

            <Pressable
              testID="full-search-refresh-index"
              accessibilityRole="button"
              accessibilityLabel="增量刷新索引"
              disabled={isIndexing}
              onPress={() => {
                void handleTriggerReindex("incremental");
              }}
              style={({ pressed }) => [
                styles.ghostBtn,
                {
                  backgroundColor: pressed ? colors.surface2 : "transparent",
                  opacity: isIndexing ? 0.45 : 1,
                },
              ]}
            >
              <Icon name="RefreshCw" size={13} color={colors.foregroundMuted} />
            </Pressable>

            {onOpenSettings ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="打开完整搜索设置"
                onPress={onOpenSettings}
                style={({ pressed }) => [
                  styles.ghostBtn,
                  { backgroundColor: pressed ? colors.surface2 : "transparent" },
                ]}
              >
                <Icon name="Settings" size={13} color={colors.foregroundMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Auto-reset / Undo New Search Banner */}
        {autoResetFrom ? (
          <View
            testID="full-search-auto-reset-banner"
            style={[styles.retentionBanner, { backgroundColor: colors.surface1 }]}
          >
            <View style={styles.retentionInfo}>
              <Icon name="History" size={13} color={colors.accent} />
              <Text style={[styles.retentionText, { color: colors.foreground }]} numberOfLines={2}>
                {autoResetReason ?? "已开启新搜索"} · 上次：{autoResetFrom.summary}
              </Text>
            </View>
            <View style={styles.headerActions}>
              <Pressable
                testID="full-search-restore-previous"
                accessibilityRole="button"
                accessibilityLabel="恢复上次搜索"
                onPress={() => handleRestoreRecent(autoResetFrom.id)}
                style={[styles.ghostBtn, { backgroundColor: palette.activeChipBg }]}
              >
                <Text style={[styles.ghostBtnText, { color: palette.activeChipFg, fontWeight: "600" }]}>
                  恢复上次
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭提示"
                onPress={() => {
                  setAutoResetFrom(null);
                  setAutoResetReason(null);
                }}
                style={{ padding: 4 }}
              >
                <Icon name="X" size={13} color={colors.foregroundMuted} />
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* Recent Searches Snapshots Drawer */}
        {showHistory && recentSearches.length > 0 ? (
          <View
            testID="full-search-history-panel"
            style={[styles.historyPanel, { backgroundColor: colors.surface1 }]}
          >
            <Text style={[styles.inlineTabLabel, { color: colors.foregroundMuted }]}>
              最近搜索快照（点击恢复全部条件）
            </Text>
            <ScrollView nestedScrollEnabled>
              <View style={{ gap: 4 }}>
                {recentSearches.map((item) => (
                  <Pressable
                    key={item.id}
                    testID={`full-search-history-item-${item.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`恢复搜索：${item.summary}`}
                    onPress={() => handleRestoreRecent(item.id)}
                    style={({ pressed }) => [
                      styles.historyRow,
                      { backgroundColor: pressed ? colors.surface2 : colors.surface0 },
                    ]}
                  >
                    <Text style={[styles.historySummary, { color: colors.foreground }]} numberOfLines={1}>
                      {item.summary}
                    </Text>
                    <Text style={[styles.historyMeta, { color: colors.foregroundMuted }]}>
                      {item.totalHits === null ? "" : `${item.totalHits} 场 · `}
                      {formatRelativeTime(new Date(item.savedAt).toISOString())}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </ScrollView>
          </View>
        ) : null}

        {/* Inline Query Syntax Error */}
        {result?.parseError ? (
          <View
            testID="full-search-syntax-error"
            style={[
              styles.errorBanner,
              { backgroundColor: colors.surface1, borderColor: colors.statusDanger },
            ]}
          >
            <Icon name="AlertCircle" size={14} color={colors.statusDanger} />
            <Text style={[styles.errorText, { color: colors.statusDanger }]}>
              语法错误（位置 {result.parseError.start + 1}）：{result.parseError.message}
            </Text>
          </View>
        ) : null}

        {/* Interactive Query Language Cheat Sheet */}
        {showSyntax ? (
          <View
            testID="full-search-syntax-panel"
            style={[styles.syntaxPanel, { backgroundColor: colors.surface1 }]}
          >
            <Text style={[styles.inlineTabLabel, { color: colors.foregroundMuted }]}>
              高级查询语法（点击插入搜索框）
            </Text>
            <ScrollView nestedScrollEnabled>
              <View style={styles.syntaxGrid}>
                {QUERY_SYNTAX_GUIDE.map((item) => (
                  <Pressable
                    key={item.token}
                    accessibilityRole="button"
                    accessibilityLabel={`插入语法 ${item.token}`}
                    onPress={() => handleInsertSyntax(item.token)}
                    style={({ pressed }) => [
                      styles.syntaxChip,
                      { backgroundColor: pressed ? colors.surface2 : colors.surface0 },
                    ]}
                  >
                    <Text style={[styles.syntaxToken, { color: colors.accent }]}>{item.token}</Text>
                    <Text style={[styles.syntaxDesc, { color: colors.foregroundMuted }]}>
                      {item.label} · {item.description}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </ScrollView>
          </View>
        ) : null}

        {/* Row 2: Borderless Segmented Scope Tray + Archive Segmented Tray */}
        <View style={styles.controlStrip}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}>
            <View style={[styles.tray, { backgroundColor: colors.surface1 }]}>
              <Pressable
                testID="full-search-scope-all"
                accessibilityRole="button"
                accessibilityLabel="全量范围"
                onPress={handleAllScopesPreset}
                style={[
                  styles.trayItem,
                  isAllScopes ? { backgroundColor: palette.activeChipBg } : null,
                ]}
              >
                <Text
                  style={[
                    styles.trayText,
                    {
                      color: isAllScopes ? palette.activeChipFg : colors.foregroundMuted,
                      fontWeight: isAllScopes ? "600" : "500",
                    },
                  ]}
                >
                  全量
                </Text>
              </Pressable>

              <Pressable
                testID="full-search-scope-meta-fast"
                accessibilityRole="button"
                accessibilityLabel="仅元数据极速模式"
                onPress={handleMetaFastPreset}
                style={[
                  styles.trayItem,
                  isMetaOnly ? { backgroundColor: palette.activeChipBg } : null,
                ]}
              >
                <Icon
                  name="Zap"
                  size={11}
                  color={isMetaOnly ? palette.activeChipFg : colors.statusWarning}
                />
                <Text
                  style={[
                    styles.trayText,
                    {
                      color: isMetaOnly ? palette.activeChipFg : colors.foregroundMuted,
                      fontWeight: isMetaOnly ? "600" : "500",
                    },
                  ]}
                >
                  仅元数据
                </Text>
              </Pressable>

              <View style={[styles.hairlineDivider, { backgroundColor: palette.subtleDivider }]} />

              {SCOPE_OPTIONS.map((opt) => {
                const active = scopes.includes(opt.key);
                return (
                  <Pressable
                    key={opt.key}
                    testID={`full-search-scope-${opt.key}`}
                    accessibilityRole="button"
                    accessibilityLabel={`切换范围 ${opt.label}`}
                    onPress={() => handleToggleScope(opt.key)}
                    style={[
                      styles.trayItem,
                      active && !isAllScopes && !isMetaOnly
                        ? { backgroundColor: colors.surface0 }
                        : null,
                    ]}
                  >
                    <Icon
                      name={opt.icon}
                      size={11}
                      color={active ? colors.foreground : colors.foregroundMuted}
                    />
                    <Text
                      style={[
                        styles.trayText,
                        {
                          color: active ? colors.foreground : colors.foregroundMuted,
                          opacity: active ? 1 : 0.68,
                        },
                      ]}
                    >
                      {compact ? opt.shortLabel : opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>

          <View style={[styles.tray, { backgroundColor: colors.surface1 }]}>
            {ARCHIVE_OPTIONS.map((opt) => {
              const active = archiveScope === opt.key;
              const count = archiveCountFor(opt.key, result);
              return (
                <Pressable
                  key={opt.key}
                  testID={`full-search-archive-${opt.key}`}
                  accessibilityRole="button"
                  accessibilityLabel={`归档范围 ${opt.label}`}
                  onPress={() => {
                    setLimit(PAGE_SIZE);
                    setArchiveScope(opt.key);
                  }}
                  style={[
                    styles.trayItem,
                    active ? { backgroundColor: palette.activeChipBg } : null,
                  ]}
                >
                  <Text
                    style={[
                      styles.trayText,
                      {
                        color: active ? palette.activeChipFg : colors.foregroundMuted,
                        fontWeight: active ? "600" : "500",
                      },
                    ]}
                  >
                    {opt.label}
                    {typeof count === "number" ? ` ${count}` : ""}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Row 3: Quiet Borderless Sort & Group Tabs + Filter Trigger + Concise Status */}
        <View style={styles.toolbarRow}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 1 }}>
            <View style={styles.inlineTabRow}>
              <Text style={[styles.inlineTabLabel, { color: colors.foregroundMuted }]}>排序</Text>
              {SORT_OPTIONS.map((opt) => {
                const active = sort === opt.key;
                return (
                  <Pressable
                    key={opt.key}
                    testID={`full-search-sort-${opt.key}`}
                    accessibilityRole="button"
                    accessibilityLabel={`按${opt.label}排序`}
                    onPress={() => {
                      if (active) {
                        setSortDirection((d) => (d === "desc" ? "asc" : "desc"));
                      } else {
                        setSort(opt.key);
                        setSortDirection(opt.key === "title" ? "asc" : "desc");
                      }
                    }}
                    style={[
                      styles.inlineTab,
                      active ? { backgroundColor: palette.activeChipBg } : null,
                    ]}
                  >
                    <Text
                      style={[
                        styles.inlineTabText,
                        {
                          color: active ? palette.activeChipFg : colors.foregroundMuted,
                          fontWeight: active ? "600" : "500",
                        },
                      ]}
                    >
                      {opt.label}
                      {active && sortDirection === "desc" ? " ↓" : ""}
                      {active && sortDirection === "asc" ? " ↑" : ""}
                    </Text>
                  </Pressable>
                );
              })}

              <View style={[styles.hairlineDivider, { backgroundColor: palette.subtleDivider }]} />

              <Text style={[styles.inlineTabLabel, { color: colors.foregroundMuted }]}>分组</Text>
              {GROUP_OPTIONS.map((opt) => {
                const active = groupBy === opt.key;
                return (
                  <Pressable
                    key={opt.key}
                    testID={`full-search-group-${opt.key}`}
                    accessibilityRole="button"
                    accessibilityLabel={`按${opt.label}分组`}
                    onPress={() => setGroupBy(opt.key)}
                    style={[
                      styles.inlineTab,
                      active ? { backgroundColor: palette.activeChipBg } : null,
                    ]}
                  >
                    <Text
                      style={[
                        styles.inlineTabText,
                        {
                          color: active ? palette.activeChipFg : colors.foregroundMuted,
                          fontWeight: active ? "600" : "500",
                        },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>

          <View style={styles.toolbarRight}>
            {result?.ok ? (
              <Text
                testID="full-search-summary"
                style={[styles.summaryText, { color: colors.foregroundMuted }]}
              >
                {result.totalHits}/{result.totalConversations} ·{" "}
                {result.searchMode === "metadata-fast" ? "元数据" : "全文"} · {result.elapsedMs}ms
              </Text>
            ) : null}
            {!result?.ok && searching ? (
              <Text style={[styles.summaryText, { color: colors.foregroundMuted }]}>检索中…</Text>
            ) : null}

            <Pressable
              testID="full-search-filters-toggle"
              accessibilityRole="button"
              accessibilityLabel="展开筛选条件"
              onPress={() => setShowFilters((v) => !v)}
              style={[
                styles.ghostBtn,
                {
                  backgroundColor:
                    showFilters || activeFilterCount > 0 ? palette.activeChipBg : colors.surface1,
                },
              ]}
            >
              <Icon
                name="SlidersHorizontal"
                size={12}
                color={
                  showFilters || activeFilterCount > 0
                    ? palette.activeChipFg
                    : colors.foregroundMuted
                }
              />
              <Text
                style={[
                  styles.ghostBtnText,
                  {
                    color:
                      showFilters || activeFilterCount > 0
                        ? palette.activeChipFg
                        : colors.foreground,
                    fontWeight: showFilters || activeFilterCount > 0 ? "600" : "500",
                  },
                ]}
              >
                筛选{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
              </Text>
            </Pressable>

            {activeFilterCount > 0 || archiveScope !== "all" ? (
              <Pressable
                testID="full-search-reset-filters"
                accessibilityRole="button"
                accessibilityLabel="清空筛选"
                onPress={resetFilters}
                style={[styles.ghostBtn, { backgroundColor: colors.surface1 }]}
              >
                <Text style={[styles.ghostBtnText, { color: colors.foregroundMuted }]}>清空</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Active Indexing Progress Line (Only shown while syncing) */}
        {isIndexing && effectiveStatus ? (
          <View style={styles.progressStrip}>
            <View style={[styles.progressTrack, { backgroundColor: colors.surface2 }]}>
              <View
                style={[
                  styles.progressFill,
                  { backgroundColor: colors.accent, width: `${Math.round(progressRatio * 100)}%` },
                ]}
              />
            </View>
            <Text style={[styles.summaryText, { color: colors.foregroundMuted }]}>
              {effectiveStatus.migrationProgress !== undefined
                ? `正在升级本地索引 ${Math.round(effectiveStatus.migrationProgress * 100)}%（暂仅检索元数据）`
                : effectiveStatus.phase === "syncing-meta"
                  ? "正在同步会话目录…"
                  : `正在建立正文索引 ${effectiveStatus.indexedConversations}/${effectiveStatus.totalConversations}`}
            </Text>
          </View>
        ) : null}

        {/* Expandable Dynamic Facet Filters */}
        {showFilters && result ? (
          <View
            testID="full-search-filter-drawer"
            style={[styles.filterDrawer, { backgroundColor: colors.surface1 }]}
          >
            {result.facets.statuses.length > 0 ? (
              <View style={styles.filterRow}>
                <Text style={[styles.inlineTabLabel, { color: colors.foregroundMuted }]}>状态</Text>
                {result.facets.statuses.map((b) => {
                  const val = b.value as AgentStatus;
                  const active = filters.statuses?.includes(val) ?? false;
                  return (
                    <Pressable
                      key={b.value}
                      accessibilityRole="button"
                      onPress={() =>
                        setFilters((prev) => ({
                          ...prev,
                          statuses: toggleArrayItem(prev.statuses ?? [], val),
                        }))
                      }
                      style={[
                        styles.filterChip,
                        { backgroundColor: active ? palette.activeChipBg : colors.surface0 },
                      ]}
                    >
                      <Text
                        style={[
                          styles.inlineTabText,
                          {
                            color: active ? palette.activeChipFg : colors.foreground,
                            fontWeight: active ? "600" : "500",
                          },
                        ]}
                      >
                        {b.label} ({b.count})
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            {result.facets.workspaces.length > 0 ? (
              <View style={styles.filterRow}>
                <Text style={[styles.inlineTabLabel, { color: colors.foregroundMuted }]}>
                  Workspace
                </Text>
                {result.facets.workspaces.slice(0, 12).map((b) => {
                  const active = filters.workspaces?.includes(b.value) ?? false;
                  return (
                    <Pressable
                      key={b.value}
                      accessibilityRole="button"
                      onPress={() =>
                        setFilters((prev) => ({
                          ...prev,
                          workspaces: toggleArrayItem(prev.workspaces ?? [], b.value),
                        }))
                      }
                      style={[
                        styles.filterChip,
                        { backgroundColor: active ? palette.activeChipBg : colors.surface0 },
                      ]}
                    >
                      <Text
                        style={[
                          styles.inlineTabText,
                          {
                            color: active ? palette.activeChipFg : colors.foreground,
                            fontWeight: active ? "600" : "500",
                          },
                        ]}
                      >
                        {b.label} ({b.count})
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            {result.facets.branches.length > 0 ? (
              <View style={styles.filterRow}>
                <Text style={[styles.inlineTabLabel, { color: colors.foregroundMuted }]}>分支</Text>
                {result.facets.branches.slice(0, 12).map((b) => {
                  const active = filters.branches?.includes(b.value) ?? false;
                  return (
                    <Pressable
                      key={b.value}
                      accessibilityRole="button"
                      onPress={() =>
                        setFilters((prev) => ({
                          ...prev,
                          branches: toggleArrayItem(prev.branches ?? [], b.value),
                        }))
                      }
                      style={[
                        styles.filterChip,
                        { backgroundColor: active ? palette.activeChipBg : colors.surface0 },
                      ]}
                    >
                      <Text
                        style={[
                          styles.inlineTabText,
                          {
                            color: active ? palette.activeChipFg : colors.foreground,
                            fontWeight: active ? "600" : "500",
                          },
                        ]}
                      >
                        {b.label} ({b.count})
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            {result.facets.providers.length > 0 ? (
              <View style={styles.filterRow}>
                <Text style={[styles.inlineTabLabel, { color: colors.foregroundMuted }]}>
                  Provider
                </Text>
                {result.facets.providers.map((b) => {
                  const active = filters.providers?.includes(b.value) ?? false;
                  return (
                    <Pressable
                      key={b.value}
                      accessibilityRole="button"
                      onPress={() =>
                        setFilters((prev) => ({
                          ...prev,
                          providers: toggleArrayItem(prev.providers ?? [], b.value),
                        }))
                      }
                      style={[
                        styles.filterChip,
                        { backgroundColor: active ? palette.activeChipBg : colors.surface0 },
                      ]}
                    >
                      <Text
                        style={[
                          styles.inlineTabText,
                          {
                            color: active ? palette.activeChipFg : colors.foreground,
                            fontWeight: active ? "600" : "500",
                          },
                        ]}
                      >
                        {b.label} ({b.count})
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            {result.facets.scopes.length > 0 ? (
              <View style={styles.filterRow}>
                <Text style={[styles.inlineTabLabel, { color: colors.foregroundMuted }]}>
                  命中来源
                </Text>
                {result.facets.scopes.map((b) => {
                  const val = b.value as SearchScope;
                  const active = filters.matchedScopes?.includes(val) ?? false;
                  return (
                    <Pressable
                      key={b.value}
                      accessibilityRole="button"
                      onPress={() =>
                        setFilters((prev) => ({
                          ...prev,
                          matchedScopes: toggleArrayItem(prev.matchedScopes ?? [], val),
                        }))
                      }
                      style={[
                        styles.filterChip,
                        { backgroundColor: active ? palette.activeChipBg : colors.surface0 },
                      ]}
                    >
                      <Text
                        style={[
                          styles.inlineTabText,
                          {
                            color: active ? palette.activeChipFg : colors.foreground,
                            fontWeight: active ? "600" : "500",
                          },
                        ]}
                      >
                        {b.label} ({b.count})
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            <View style={styles.filterRow}>
              <Pressable
                testID="full-search-toggle-background"
                accessibilityRole="button"
                onPress={() =>
                  setFilters((prev) => ({
                    ...prev,
                    includeBackground: !prev.includeBackground,
                  }))
                }
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: filters.includeBackground
                      ? palette.activeChipBg
                      : colors.surface0,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.inlineTabText,
                    {
                      color: filters.includeBackground ? palette.activeChipFg : colors.foreground,
                      fontWeight: filters.includeBackground ? "600" : "500",
                    },
                  ]}
                >
                  {filters.includeBackground ? "✓ 包含后台会话" : "包含后台会话"}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>

      {/* Single-Character Live-Typing Metadata-Fast Notice */}
      {result?.ok && result.shortQueryDeferred ? (
        <View
          testID="full-search-single-char-notice"
          style={[
            styles.deferredNotice,
            { backgroundColor: colors.surface1, borderBottomColor: palette.subtleDivider },
          ]}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 180 }}>
            <Icon name="Zap" size={12} color={colors.statusWarning} />
            <Text style={[styles.summaryText, { color: colors.foregroundMuted, flex: 1 }]}>
              单字符输入已优先返回极速元数据结果 · 继续输入第 2 字自动全文检索，或按回车立即全文
            </Text>
          </View>
          <Pressable
            testID="full-search-force-fulltext"
            accessibilityRole="button"
            accessibilityLabel="立即执行单字符全文检索"
            onPress={handleForceFullText}
            style={[styles.ghostBtn, { backgroundColor: palette.activeChipBg }]}
          >
            <Text style={[styles.ghostBtnText, { color: palette.activeChipFg, fontWeight: "600" }]}>
              立即全文检索
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* Main Content Area: Wide Master-Detail Split View vs Compact Single-Column List */}
      {compact ? (
        <ScrollView
          ref={scrollRef}
          onScroll={handleScroll}
          scrollEventThrottle={100}
          style={styles.resultsScroll}
          contentContainerStyle={styles.compactResultsContent}
        >
          {renderEmptyAndErrors()}

          {result?.ok &&
            groups.map((group) => {
              const isGrouped = groupBy !== "none";
              const isCollapsed = Boolean(isGrouped && collapsedGroups[group.key]);
              return (
                <View key={group.key} style={{ gap: 7 }}>
                  {isGrouped ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`切换分组 ${group.label}`}
                      onPress={() =>
                        setCollapsedGroups((prev) => ({
                          ...prev,
                          [group.key]: !prev[group.key],
                        }))
                      }
                      style={[styles.groupHeader, styles.groupHeaderCompact]}
                    >
                      <View style={styles.groupTitleRow}>
                        <Icon
                          name={isCollapsed ? "ChevronRight" : "ChevronDown"}
                          size={13}
                          color={colors.foregroundMuted}
                        />
                        <Text style={[styles.groupTitle, { color: colors.foreground }]}>
                          {group.label}
                        </Text>
                      </View>
                      <Text style={[styles.summaryText, { color: colors.foregroundMuted }]}>
                        {group.hits.length} 场
                      </Text>
                    </Pressable>
                  ) : null}

                  {!isCollapsed &&
                    group.hits.map((hit) => (
                      <ConversationResultCard
                        key={hit.agentId}
                        hit={hit}
                        theme={theme}
                        hostId={host.id}
                        compact={compact}
                        committedGeneration={committedSearch?.generation ?? 0}
                        lastOpened={lastOpenedAgentId === hit.agentId}
                        canOpenAgent={Boolean(navigation?.openAgent)}
                        canOpenWorkspace={Boolean(navigation?.openWorkspace)}
                        onOpenAgent={handleOpenAgent}
                        onOpenWorkspace={navigation?.openWorkspace ? handleOpenWorkspace : undefined}
                        onLoadAllMatches={
                          committedSearch &&
                          !committedSearch.shortQueryDeferred &&
                          committedSearch.query.trim().length > 0
                            ? handleLoadCommittedMatches
                            : undefined
                        }
                      />
                    ))}
                </View>
              );
            })}

          {result?.ok && result.truncated ? (
            <Pressable
              testID="full-search-load-more"
              accessibilityRole="button"
              accessibilityLabel="加载更多搜索结果"
              disabled={
                loadingMoreResults ||
                searching ||
                !committedSearch ||
                committedSearch.generation !== requestSeq.current
              }
              onPress={() => {
                void handleLoadMoreResults();
              }}
              style={({ pressed }) => [
                styles.loadMoreBtn,
                { backgroundColor: pressed ? colors.surface2 : colors.surface1 },
              ]}
            >
              <Icon name="ChevronDown" size={13} color={colors.foregroundMuted} />
              <Text style={[styles.ghostBtnText, { color: colors.foreground }]}>
                {loadingMoreResults
                  ? "加载中…"
                  : `加载更多（已显示 ${result.hits.length} / ${result.totalHits}）`}
              </Text>
            </Pressable>
          ) : null}
        </ScrollView>
      ) : (
        <View testID="full-search-split-layout" style={styles.splitContainer}>
          {/* Left Pane: High-Scan Conversation List */}
          <View
            testID="full-search-list-pane"
            style={[styles.leftPane, { borderRightColor: palette.subtleDivider }]}
          >
            <ScrollView
              ref={scrollRef}
              onScroll={handleScroll}
              scrollEventThrottle={100}
              style={styles.resultsScroll}
            >
              {renderEmptyAndErrors()}

              {result?.ok &&
                groups.map((group) => {
                  const isGrouped = groupBy !== "none";
                  const isCollapsed = Boolean(isGrouped && collapsedGroups[group.key]);
                  return (
                    <View key={group.key}>
                      {isGrouped ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`切换分组 ${group.label}`}
                          onPress={() =>
                            setCollapsedGroups((prev) => ({
                              ...prev,
                              [group.key]: !prev[group.key],
                            }))
                          }
                          style={[
                            styles.groupHeader,
                            {
                              backgroundColor: colors.surface1,
                              borderBottomColor: palette.subtleDivider,
                            },
                          ]}
                        >
                          <View style={styles.groupTitleRow}>
                            <Icon
                              name={isCollapsed ? "ChevronRight" : "ChevronDown"}
                              size={13}
                              color={colors.foregroundMuted}
                            />
                            <Text style={[styles.groupTitle, { color: colors.foreground }]}>
                              {group.label}
                            </Text>
                          </View>
                          <Text style={[styles.summaryText, { color: colors.foregroundMuted }]}>
                            {group.hits.length}
                          </Text>
                        </Pressable>
                      ) : null}

                      {!isCollapsed &&
                        group.hits.map((hit) => (
                          <ConversationListRow
                            key={hit.agentId}
                            hit={hit}
                            theme={theme}
                            selected={selectedHit?.agentId === hit.agentId}
                            lastOpened={lastOpenedAgentId === hit.agentId}
                            canOpenAgent={Boolean(navigation?.openAgent)}
                            onSelect={(id) => setSelectedAgentId(id)}
                            onOpenAgent={handleOpenAgent}
                          />
                        ))}
                    </View>
                  );
                })}

              {result?.ok && result.truncated ? (
                <Pressable
                  testID="full-search-load-more"
                  accessibilityRole="button"
                  accessibilityLabel="加载更多搜索结果"
                  disabled={
                    loadingMoreResults ||
                    searching ||
                    !committedSearch ||
                    committedSearch.generation !== requestSeq.current
                  }
                  onPress={() => {
                    void handleLoadMoreResults();
                  }}
                  style={({ pressed }) => [
                    styles.loadMoreBtn,
                    { backgroundColor: pressed ? colors.surface2 : colors.surface1 },
                  ]}
                >
                  <Icon name="ChevronDown" size={13} color={colors.foregroundMuted} />
                  <Text style={[styles.ghostBtnText, { color: colors.foreground }]}>
                    {loadingMoreResults
                      ? "加载中…"
                      : `加载更多（${result.hits.length} / ${result.totalHits}）`}
                  </Text>
                </Pressable>
              ) : null}
            </ScrollView>
          </View>

          {/* Right Pane: Focused Match Inspector */}
          <View style={styles.rightPane}>
            <ConversationDetailInspector
              hit={selectedHit}
              query={committedSearch?.query ?? ""}
              shortQueryDeferred={Boolean(committedSearch?.shortQueryDeferred)}
              committedGeneration={committedSearch?.generation ?? 0}
              theme={theme}
              hostId={host.id}
              lastOpened={Boolean(selectedHit && lastOpenedAgentId === selectedHit.agentId)}
              canOpenAgent={Boolean(navigation?.openAgent)}
              canOpenWorkspace={Boolean(navigation?.openWorkspace)}
              onOpenAgent={handleOpenAgent}
              onOpenWorkspace={navigation?.openWorkspace ? handleOpenWorkspace : undefined}
              onLoadMatches={handleLoadCommittedMatches}
            />
          </View>
        </View>
      )}
    </View>
  );
}
