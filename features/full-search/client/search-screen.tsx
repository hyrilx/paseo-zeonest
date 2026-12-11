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
  formatShortDate,
  GROUP_OPTIONS,
  groupSearchHits,
  SCOPE_OPTIONS,
  SORT_OPTIONS,
} from "./format";
import { ConversationResultCard } from "./result-card";
import {
  createSearchSessionStore,
  hasCustomCriteria,
  type RecentSearchEntry,
  type SearchSessionStore,
  type SearchViewSnapshot,
} from "./session-store";

const SEARCH_DEBOUNCE_MS = 180;
const PAGE_SIZE = 50;

const EMPTY_SUB_INPUT = {};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  headerSection: {
    borderBottomWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 10,
    gap: 10,
  },
  headerSectionCompact: {
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 8,
    gap: 8,
  },
  searchBarRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 11,
    minHeight: 40,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    lineHeight: 20,
    paddingVertical: 8,
  },
  iconBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
  },
  iconBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 7,
    borderWidth: 1,
  },
  errorText: {
    fontSize: 12,
    lineHeight: 17,
    flex: 1,
  },
  syntaxPanel: {
    borderRadius: 8,
    borderWidth: 1,
    padding: 10,
    gap: 8,
    maxHeight: 220,
  },
  syntaxGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  syntaxChip: {
    borderRadius: 6,
    borderWidth: 1,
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
    paddingVertical: 7,
    borderRadius: 7,
    borderWidth: 1,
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
    borderWidth: 1,
    padding: 10,
    gap: 6,
    maxHeight: 200,
  },
  historyRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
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
  controlsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  pillGroup: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
  },
  pillRowHorizontal: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
  },
  chipText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
  },
  toolbarRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  toolbarLabel: {
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: "600",
  },
  filterDrawer: {
    borderRadius: 8,
    borderWidth: 1,
    padding: 10,
    gap: 8,
  },
  filterRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
  },
  statusStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 2,
  },
  statusMeta: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    flexShrink: 1,
  },
  statusText: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    overflow: "hidden",
    width: 110,
  },
  progressFill: {
    height: "100%",
    borderRadius: 2,
  },
  resultsScroll: {
    flex: 1,
    minHeight: 0,
  },
  resultsContent: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    gap: 10,
  },
  resultsContentCompact: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  groupHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 6,
    paddingHorizontal: 4,
    marginTop: 4,
  },
  groupTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
  },
  groupTitle: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: "700",
  },
  emptyBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 42,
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
    maxWidth: 420,
  },
  loadMoreBtn: {
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    marginTop: 6,
  },
});

export interface FullSearchScreenExtraProps {
  onOpenSettings?: () => void;
  sessionStore?: SearchSessionStore;
}

function toggleArrayItem<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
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
  const [filters, setFilters] = useState<SearchFilters>(() => ({ ...entry.snapshot.filters }));
  const [limit, setLimit] = useState(entry.snapshot.limit);
  const [showFilters, setShowFilters] = useState(entry.snapshot.showFilters);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => ({
    ...entry.snapshot.collapsedGroups,
  }));
  const [lastOpenedAgentId, setLastOpenedAgentId] = useState<string | null>(
    entry.snapshot.lastOpenedAgentId,
  );
  const [autoResetFrom, setAutoResetFrom] = useState<RecentSearchEntry | null>(entry.autoResetFrom);
  const [autoResetReason, setAutoResetReason] = useState<string | null>(entry.autoResetReason);
  const [recentSearches, setRecentSearches] = useState<RecentSearchEntry[]>(() => entry.recent);

  const [showSyntax, setShowSyntax] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [inputFocused, setInputFocused] = useState(false);

  const [indexStatus, setIndexStatus] = useState<IndexStatus | null>(
    entry.snapshot.lastResult?.indexStatus ?? null,
  );
  const [result, setResult] = useState<SearchConversationsOutput | null>(entry.snapshot.lastResult);
  const [searching, setSearching] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);

  const requestSeq = useRef(0);
  const prevPhaseRef = useRef<IndexStatus["phase"] | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const buildCurrentSnapshot = useCallback(
    (overrideResult?: SearchConversationsOutput | null, overrideOpened?: string | null): SearchViewSnapshot => ({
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
      scrollY: scrollYRef.current,
      lastOpenedAgentId: overrideOpened !== undefined ? overrideOpened : lastOpenedAgentId,
      lastResult: overrideResult !== undefined ? overrideResult : result,
    }),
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
      lastOpenedAgentId,
      result,
    ],
  );

  const latestSnapshotRef = useRef<SearchViewSnapshot>(entry.snapshot);
  latestSnapshotRef.current = buildCurrentSnapshot();

  // Persist live view state & record leave timestamp on unmount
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
    lastOpenedAgentId,
    result,
  ]);

  useEffect(() => {
    return () => {
      store.leave(latestSnapshotRef.current);
    };
  }, [store]);

  // Restore scroll offset when returning to a preserved search session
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

  // Sync defaults once when settings finish loading (only if not restored from active session)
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

  // Live index status subscription
  useSubscription(indexStatusSubscription, EMPTY_SUB_INPUT, (status) => {
    setIndexStatus(status);
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = status.phase;
    if (
      (prev === "syncing-meta" || prev === "indexing-content") &&
      status.phase === "idle"
    ) {
      setRefreshNonce((n) => n + 1);
    }
  });

  // Fallback initial status read in case subscription connects slowly
  useEffect(() => {
    let active = true;
    void fetchStatusRpcRef
      .current({})
      .then((status) => {
        if (active) setIndexStatus((curr) => curr ?? status);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const executeQuery = useCallback(
    async (
      currentQuery: string,
      currentScopes: SearchScope[],
      currentArchive: ArchiveScope,
      currentFilters: SearchFilters,
      currentSort: SortKey,
      currentDir: SortDirection,
      currentLimit: number,
    ) => {
      const seq = ++requestSeq.current;
      setSearching(true);
      setRpcError(null);
      try {
        const res = await runSearchRpcRef.current({
          query: currentQuery,
          scopes: currentScopes,
          archiveScope: currentArchive,
          filters: currentFilters,
          sort: currentSort,
          sortDirection: currentDir,
          limit: currentLimit,
          offset: 0,
          maxSnippets: effectivePrefs.maxSnippetMatches,
        });
        if (seq !== requestSeq.current) return;
        setResult(res);
        setIndexStatus(res.indexStatus);
        if (res.ok && currentQuery.trim().length > 0) {
          const updatedRecent = store.recordRecent(
            {
              query: currentQuery,
              scopes: currentScopes,
              archiveScope: currentArchive,
              sort: currentSort,
              sortDirection: currentDir,
              groupBy,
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
    [effectivePrefs.maxSnippetMatches, groupBy, store],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void executeQuery(query, scopes, archiveScope, filters, sort, sortDirection, limit);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, scopes, archiveScope, filters, sort, sortDirection, limit, refreshNonce, executeQuery]);

  const handleToggleScope = (target: SearchScope) => {
    setLimit(PAGE_SIZE);
    setScopes((prev) => {
      if (prev.includes(target)) {
        if (prev.length === 1) return prev; // Keep at least one scope enabled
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

  const handleLoadAllMatches = useCallback(
    async (agentId: string) => {
      const res = await loadMatchesRpc({
        agentId,
        query,
        scopes,
        limit: 60,
        offset: 0,
      });
      return res.snippets;
    },
    [loadMatchesRpc, query, scopes],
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

  const groups = useMemo(
    () => groupSearchHits(result?.hits ?? [], groupBy),
    [result?.hits, groupBy],
  );

  const applySnapshot = (next: SearchViewSnapshot) => {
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
    setLastOpenedAgentId(next.lastOpenedAgentId);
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

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollYRef.current = event.nativeEvent.contentOffset.y;
  };

  const isCustomSearch = hasCustomCriteria(
    { query, scopes, archiveScope, sort, sortDirection, groupBy, filters },
    effectivePrefs,
  );

  const isMetaOnly = scopes.length === 1 && scopes[0] === "meta";
  const effectiveStatus = indexStatus ?? result?.indexStatus ?? null;
  const isIndexing =
    effectiveStatus?.phase === "syncing-meta" || effectiveStatus?.phase === "indexing-content";
  const progressRatio =
    effectiveStatus && effectiveStatus.totalConversations > 0
      ? Math.min(1, effectiveStatus.indexedConversations / effectiveStatus.totalConversations)
      : 0;

  let searchBarBorderColor = colors.border;
  if (result?.parseError) {
    searchBarBorderColor = colors.statusDanger;
  } else if (inputFocused) {
    searchBarBorderColor = colors.accent;
  }

  return (
    <View testID="full-search-screen" style={[styles.root, { backgroundColor: colors.surface0 }]}>
      {/* Sticky Top Control Surface */}
      <View
        style={[
          styles.headerSection,
          compact && styles.headerSectionCompact,
          { backgroundColor: colors.surface0, borderBottomColor: colors.border },
        ]}
      >
        {/* Search Input Bar */}
        <View
          style={[
            styles.searchBarRow,
            {
              backgroundColor: colors.surface1,
              borderColor: searchBarBorderColor,
            },
          ]}
        >
          <Icon name="Search" size={16} color={colors.foregroundMuted} />
          <TextInput
            ref={inputRef}
            testID="full-search-input"
            value={query}
            onFocus={() => setInputFocused(true)}
            onBlur={() => setInputFocused(false)}
            onChangeText={(text) => {
              setLimit(PAGE_SIZE);
              setQuery(text);
              if (autoResetFrom) {
                setAutoResetFrom(null);
                setAutoResetReason(null);
              }
            }}
            onSubmitEditing={() => {
              void executeQuery(query, scopes, archiveScope, filters, sort, sortDirection, limit);
            }}
            placeholder={
              compact
                ? "搜索全部对话… 支持 title: tool: OR -排除"
                : "搜索标题、分支、Workspace、目录、用户输入、Agent 输出、思考、工具调用… 支持 Query Language"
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
              }}
              style={{ padding: 4 }}
            >
              <Icon name="X" size={15} color={colors.foregroundMuted} />
            </Pressable>
          ) : null}
          {isCustomSearch ? (
            <Pressable
              testID="full-search-new-search"
              accessibilityRole="button"
              accessibilityLabel="新建搜索并重置全部条件"
              onPress={handleStartNewSearch}
              style={[
                styles.iconBtn,
                {
                  borderColor: colors.border,
                  backgroundColor: colors.surface0,
                },
              ]}
            >
              <Icon name="RotateCcw" size={12} color={colors.foregroundMuted} />
              <Text style={[styles.iconBtnText, { color: colors.foreground }]}>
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
              style={[
                styles.iconBtn,
                {
                  borderColor: showHistory ? colors.accent : colors.border,
                  backgroundColor: showHistory ? colors.accent : colors.surface0,
                },
              ]}
            >
              <Icon
                name="History"
                size={13}
                color={showHistory ? colors.accentForeground : colors.foregroundMuted}
              />
              {compact ? null : (
                <Text
                  style={[
                    styles.iconBtnText,
                    { color: showHistory ? colors.accentForeground : colors.foreground },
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
            style={[
              styles.iconBtn,
              {
                borderColor: showSyntax ? colors.accent : colors.border,
                backgroundColor: showSyntax ? colors.accent : colors.surface0,
              },
            ]}
          >
            <Icon
              name="Code2"
              size={13}
              color={showSyntax ? colors.accentForeground : colors.foregroundMuted}
            />
            <Text
              style={[
                styles.iconBtnText,
                { color: showSyntax ? colors.accentForeground : colors.foreground },
              ]}
            >
              语法
            </Text>
          </Pressable>
        </View>

        {/* Auto-reset / Undo New Search Banner */}
        {autoResetFrom ? (
          <View
            testID="full-search-auto-reset-banner"
            style={[
              styles.retentionBanner,
              { backgroundColor: colors.surface1, borderColor: colors.border },
            ]}
          >
            <View style={styles.retentionInfo}>
              <Icon name="History" size={14} color={colors.accent} />
              <Text style={[styles.retentionText, { color: colors.foreground }]} numberOfLines={2}>
                {autoResetReason ?? "已开启新搜索"} · 上次：{autoResetFrom.summary}
              </Text>
            </View>
            <View style={styles.pillGroup}>
              <Pressable
                testID="full-search-restore-previous"
                accessibilityRole="button"
                accessibilityLabel="恢复上次搜索"
                onPress={() => handleRestoreRecent(autoResetFrom.id)}
                style={[
                  styles.iconBtn,
                  { borderColor: colors.accent, backgroundColor: colors.accent },
                ]}
              >
                <Text style={[styles.iconBtnText, { color: colors.accentForeground }]}>恢复上次</Text>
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
                <Icon name="X" size={14} color={colors.foregroundMuted} />
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* Recent Searches Snapshots Drawer */}
        {showHistory && recentSearches.length > 0 ? (
          <View
            testID="full-search-history-panel"
            style={[
              styles.historyPanel,
              { backgroundColor: colors.surface1, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.toolbarLabel, { color: colors.foregroundMuted }]}>
              最近搜索快照（点击恢复全部查询、范围与筛选）
            </Text>
            <ScrollView nestedScrollEnabled>
              <View style={{ gap: 5 }}>
                {recentSearches.map((item) => (
                  <Pressable
                    key={item.id}
                    testID={`full-search-history-item-${item.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`恢复搜索：${item.summary}`}
                    onPress={() => handleRestoreRecent(item.id)}
                    style={({ pressed }) => [
                      styles.historyRow,
                      {
                        borderColor: colors.border,
                        backgroundColor: pressed ? colors.surface2 : colors.surface0,
                      },
                    ]}
                  >
                    <Text style={[styles.historySummary, { color: colors.foreground }]} numberOfLines={1}>
                      {item.summary}
                    </Text>
                    <Text style={[styles.historyMeta, { color: colors.foregroundMuted }]}>
                      {item.totalHits !== null ? `${item.totalHits} 场 · ` : ""}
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
            style={[
              styles.syntaxPanel,
              { backgroundColor: colors.surface1, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.toolbarLabel, { color: colors.foregroundMuted }]}>
              高级查询语法（点击词条插入搜索框）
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
                      {
                        borderColor: colors.border,
                        backgroundColor: pressed ? colors.surface2 : colors.surface0,
                      },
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

        {/* Scope Acceleration & Archive Scope Row */}
        <View style={styles.controlsRow}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.pillRowHorizontal}>
              <Text style={[styles.toolbarLabel, { color: colors.foregroundMuted }]}>范围:</Text>
              <Pressable
                testID="full-search-scope-all"
                accessibilityRole="button"
                accessibilityLabel="全量范围"
                onPress={handleAllScopesPreset}
                style={[
                  styles.chip,
                  {
                    borderColor: scopes.length === ALL_SEARCH_SCOPES.length ? colors.accent : colors.border,
                    backgroundColor:
                      scopes.length === ALL_SEARCH_SCOPES.length ? colors.accent : colors.surface1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    {
                      color:
                        scopes.length === ALL_SEARCH_SCOPES.length
                          ? colors.accentForeground
                          : colors.foreground,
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
                  styles.chip,
                  {
                    borderColor: isMetaOnly ? colors.accent : colors.border,
                    backgroundColor: isMetaOnly ? colors.accent : colors.surface1,
                  },
                ]}
              >
                <Icon
                  name="Zap"
                  size={12}
                  color={isMetaOnly ? colors.accentForeground : colors.statusWarning}
                />
                <Text
                  style={[
                    styles.chipText,
                    { color: isMetaOnly ? colors.accentForeground : colors.foreground },
                  ]}
                >
                  仅元数据
                </Text>
              </Pressable>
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
                      styles.chip,
                      {
                        borderColor: active ? colors.accent : colors.border,
                        backgroundColor: active ? colors.surface2 : colors.surface1,
                      },
                    ]}
                  >
                    <Icon
                      name={opt.icon}
                      size={12}
                      color={active ? colors.accent : colors.foregroundMuted}
                    />
                    <Text
                      style={[
                        styles.chipText,
                        { color: active ? colors.foreground : colors.foregroundMuted },
                      ]}
                    >
                      {compact ? opt.shortLabel : opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>

          {/* Archive Scope Switcher */}
          <View style={styles.pillGroup}>
            {ARCHIVE_OPTIONS.map((opt) => {
              const active = archiveScope === opt.key;
              const count =
                opt.key === "all"
                  ? result?.facets.archivedCounts.all
                  : opt.key === "active"
                    ? result?.facets.archivedCounts.active
                    : result?.facets.archivedCounts.archived;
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
                    styles.chip,
                    {
                      borderColor: active ? colors.accent : colors.border,
                      backgroundColor: active ? colors.accent : colors.surface1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      { color: active ? colors.accentForeground : colors.foreground },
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

        {/* Sort + Group + Filter Toggle Toolbar */}
        <View style={styles.toolbarRow}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.pillRowHorizontal}>
              <Text style={[styles.toolbarLabel, { color: colors.foregroundMuted }]}>排序:</Text>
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
                      styles.chip,
                      {
                        borderColor: active ? colors.accent : colors.border,
                        backgroundColor: active ? colors.surface2 : colors.surface1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        { color: active ? colors.accent : colors.foregroundMuted },
                      ]}
                    >
                      {opt.label}
                      {active ? (sortDirection === "desc" ? " ↓" : " ↑") : ""}
                    </Text>
                  </Pressable>
                );
              })}

              <Text style={[styles.toolbarLabel, { color: colors.foregroundMuted, marginLeft: 8 }]}>
                分组:
              </Text>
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
                      styles.chip,
                      {
                        borderColor: active ? colors.accent : colors.border,
                        backgroundColor: active ? colors.surface2 : colors.surface1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        { color: active ? colors.accent : colors.foregroundMuted },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>

          <View style={styles.pillGroup}>
            <Pressable
              testID="full-search-filters-toggle"
              accessibilityRole="button"
              accessibilityLabel="展开筛选条件"
              onPress={() => setShowFilters((v) => !v)}
              style={[
                styles.iconBtn,
                {
                  borderColor: showFilters || activeFilterCount > 0 ? colors.accent : colors.border,
                  backgroundColor: showFilters ? colors.accent : colors.surface1,
                },
              ]}
            >
              <Icon
                name="SlidersHorizontal"
                size={12}
                color={showFilters ? colors.accentForeground : colors.foregroundMuted}
              />
              <Text
                style={[
                  styles.iconBtnText,
                  { color: showFilters ? colors.accentForeground : colors.foreground },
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
                style={[styles.iconBtn, { borderColor: colors.border, backgroundColor: colors.surface1 }]}
              >
                <Text style={[styles.iconBtnText, { color: colors.foregroundMuted }]}>清空</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Expandable Dynamic Facet Filters */}
        {showFilters && result ? (
          <View
            testID="full-search-filter-drawer"
            style={[
              styles.filterDrawer,
              { backgroundColor: colors.surface1, borderColor: colors.border },
            ]}
          >
            {result.facets.statuses.length > 0 ? (
              <View style={styles.filterRow}>
                <Text style={[styles.toolbarLabel, { color: colors.foregroundMuted }]}>状态:</Text>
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
                        styles.chip,
                        {
                          borderColor: active ? colors.accent : colors.border,
                          backgroundColor: active ? colors.accent : colors.surface0,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          { color: active ? colors.accentForeground : colors.foreground },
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
                <Text style={[styles.toolbarLabel, { color: colors.foregroundMuted }]}>
                  Workspace:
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
                        styles.chip,
                        {
                          borderColor: active ? colors.accent : colors.border,
                          backgroundColor: active ? colors.accent : colors.surface0,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          { color: active ? colors.accentForeground : colors.foreground },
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
                <Text style={[styles.toolbarLabel, { color: colors.foregroundMuted }]}>分支:</Text>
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
                        styles.chip,
                        {
                          borderColor: active ? colors.accent : colors.border,
                          backgroundColor: active ? colors.accent : colors.surface0,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          { color: active ? colors.accentForeground : colors.foreground },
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
                <Text style={[styles.toolbarLabel, { color: colors.foregroundMuted }]}>
                  Provider:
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
                        styles.chip,
                        {
                          borderColor: active ? colors.accent : colors.border,
                          backgroundColor: active ? colors.accent : colors.surface0,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          { color: active ? colors.accentForeground : colors.foreground },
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
                <Text style={[styles.toolbarLabel, { color: colors.foregroundMuted }]}>
                  命中来源:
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
                        styles.chip,
                        {
                          borderColor: active ? colors.accent : colors.border,
                          backgroundColor: active ? colors.accent : colors.surface0,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          { color: active ? colors.accentForeground : colors.foreground },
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
                  styles.chip,
                  {
                    borderColor: filters.includeBackground ? colors.accent : colors.border,
                    backgroundColor: filters.includeBackground ? colors.accent : colors.surface0,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    {
                      color: filters.includeBackground
                        ? colors.accentForeground
                        : colors.foreground,
                    },
                  ]}
                >
                  {filters.includeBackground ? "✓ 包含后台会话" : "包含后台会话"}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* Index Status & Summary Strip */}
        <View style={styles.statusStrip}>
          <View style={styles.statusMeta}>
            {result?.ok ? (
              <Text testID="full-search-summary" style={[styles.statusText, { color: colors.foreground }]}>
                命中 {result.totalHits} / {result.totalConversations} 场对话 ·{" "}
                {result.searchMode === "metadata-fast" ? "仅元数据极速" : "全文检索"} ·{" "}
                {result.elapsedMs}ms
              </Text>
            ) : searching ? (
              <Text style={[styles.statusText, { color: colors.foregroundMuted }]}>正在检索…</Text>
            ) : null}

            {isIndexing && effectiveStatus ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <View style={[styles.progressTrack, { backgroundColor: colors.surface2 }]}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        backgroundColor: colors.accent,
                        width: `${Math.round(progressRatio * 100)}%`,
                      },
                    ]}
                  />
                </View>
                <Text style={[styles.statusText, { color: colors.foregroundMuted }]}>
                  {effectiveStatus.phase === "syncing-meta"
                    ? "正在同步会话列表…"
                    : `正文索引 ${effectiveStatus.indexedConversations}/${effectiveStatus.totalConversations}`}
                </Text>
              </View>
            ) : effectiveStatus?.lastSyncedAt ? (
              <Text style={[styles.statusText, { color: colors.foregroundMuted }]}>
                已索引 {effectiveStatus.indexedConversations}/{effectiveStatus.totalConversations}（归档{" "}
                {effectiveStatus.archivedConversations}）· 同步于{" "}
                {formatShortDate(effectiveStatus.lastSyncedAt)}
              </Text>
            ) : null}
          </View>

          <View style={styles.pillGroup}>
            <Pressable
              testID="full-search-refresh-index"
              accessibilityRole="button"
              accessibilityLabel="增量刷新索引"
              disabled={isIndexing}
              onPress={() => {
                void handleTriggerReindex("incremental");
              }}
              style={[
                styles.iconBtn,
                {
                  borderColor: colors.border,
                  backgroundColor: colors.surface1,
                  opacity: isIndexing ? 0.55 : 1,
                },
              ]}
            >
              <Icon name="RefreshCw" size={12} color={colors.foregroundMuted} />
              <Text style={[styles.iconBtnText, { color: colors.foreground }]}>刷新索引</Text>
            </Pressable>
            {onOpenSettings ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="打开完整搜索设置"
                onPress={onOpenSettings}
                style={[styles.iconBtn, { borderColor: colors.border, backgroundColor: colors.surface1 }]}
              >
                <Icon name="Settings" size={12} color={colors.foregroundMuted} />
                {!compact ? (
                  <Text style={[styles.iconBtnText, { color: colors.foreground }]}>设置</Text>
                ) : null}
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>

      {/* Main Scrollable Results Canvas */}
      <ScrollView
        ref={scrollRef}
        onScroll={handleScroll}
        scrollEventThrottle={100}
        style={styles.resultsScroll}
        contentContainerStyle={[
          styles.resultsContent,
          compact && styles.resultsContentCompact,
        ]}
      >
        {rpcError ? (
          <View
            testID="full-search-rpc-error"
            style={[
              styles.errorBanner,
              { backgroundColor: colors.surface1, borderColor: colors.statusDanger },
            ]}
          >
            <Icon name="AlertTriangle" size={15} color={colors.statusDanger} />
            <Text style={[styles.errorText, { color: colors.statusDanger }]}>{rpcError}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="重试搜索"
              onPress={() => {
                void executeQuery(query, scopes, archiveScope, filters, sort, sortDirection, limit);
              }}
              style={[styles.iconBtn, { borderColor: colors.border, backgroundColor: colors.surface0 }]}
            >
              <Text style={[styles.iconBtnText, { color: colors.foreground }]}>重试</Text>
            </Pressable>
          </View>
        ) : null}

        {effectiveStatus?.phase === "error" && effectiveStatus.error ? (
          <View
            style={[
              styles.errorBanner,
              { backgroundColor: colors.surface1, borderColor: colors.statusWarning },
            ]}
          >
            <Icon name="AlertTriangle" size={15} color={colors.statusWarning} />
            <Text style={[styles.errorText, { color: colors.foreground }]}>
              索引同步异常：{effectiveStatus.error}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="重新同步索引"
              onPress={() => {
                void handleTriggerReindex("incremental");
              }}
              style={[styles.iconBtn, { borderColor: colors.border, backgroundColor: colors.surface0 }]}
            >
              <Text style={[styles.iconBtnText, { color: colors.foreground }]}>重试同步</Text>
            </Pressable>
          </View>
        ) : null}

        {result?.ok && result.hits.length === 0 ? (
          <View testID="full-search-empty" style={styles.emptyBox}>
            <Icon name="SearchX" size={28} color={colors.foregroundMuted} />
            <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
              {query.trim() ? "没有找到匹配的对话" : "当前范围内暂无对话"}
            </Text>
            <Text style={[styles.emptyHint, { color: colors.foregroundMuted }]}>
              {isMetaOnly
                ? "当前处于「仅元数据」加速模式，可切换「全量」以检索对话正文、思考过程与工具调用。"
                : "可尝试缩短关键字、清空次级筛选条件，或使用 OR / 归档范围扩大检索。"}
            </Text>
            {isMetaOnly ? (
              <Pressable
                accessibilityRole="button"
                onPress={handleAllScopesPreset}
                style={[styles.iconBtn, { borderColor: colors.accent, backgroundColor: colors.accent }]}
              >
                <Text style={[styles.iconBtnText, { color: colors.accentForeground }]}>
                  切换为全量范围搜索
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {result?.ok &&
          groups.map((group) => {
            const isCollapsed = Boolean(groupBy !== "none" && collapsedGroups[group.key]);
            return (
              <View key={group.key} style={{ gap: 8 }}>
                {groupBy !== "none" ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`切换分组 ${group.label}`}
                    onPress={() =>
                      setCollapsedGroups((prev) => ({
                        ...prev,
                        [group.key]: !prev[group.key],
                      }))
                    }
                    style={styles.groupHeader}
                  >
                    <View style={styles.groupTitleRow}>
                      <Icon
                        name={isCollapsed ? "ChevronRight" : "ChevronDown"}
                        size={14}
                        color={colors.foregroundMuted}
                      />
                      <Text style={[styles.groupTitle, { color: colors.foreground }]}>
                        {group.label}
                      </Text>
                    </View>
                    <Text style={[styles.statusText, { color: colors.foregroundMuted }]}>
                      {group.hits.length} 场对话
                    </Text>
                  </Pressable>
                ) : null}

                {!isCollapsed &&
                  group.hits.map((hit) => (
                    <ConversationResultCard
                      key={hit.agentId}
                      hit={hit}
                      theme={theme}
                      compact={compact}
                      lastOpened={lastOpenedAgentId === hit.agentId}
                      canOpenAgent={Boolean(navigation?.openAgent)}
                      canOpenWorkspace={Boolean(navigation?.openWorkspace)}
                      onOpenAgent={(agentId) => {
                        setLastOpenedAgentId(agentId);
                        store.save(buildCurrentSnapshot(undefined, agentId));
                        store.markOpenedAgent(agentId);
                        navigation?.openAgent({ agentId, serverId: host.id });
                      }}
                      onOpenWorkspace={
                        navigation?.openWorkspace
                          ? (workspaceId) => {
                              store.save(latestSnapshotRef.current);
                              navigation.openWorkspace({ workspaceId, serverId: host.id });
                            }
                          : undefined
                      }
                      onLoadAllMatches={query.trim() ? handleLoadAllMatches : undefined}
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
            onPress={() => setLimit((prev) => Math.min(200, prev + PAGE_SIZE))}
            style={({ pressed }) => [
              styles.loadMoreBtn,
              {
                borderColor: colors.border,
                backgroundColor: pressed ? colors.surface2 : colors.surface1,
              },
            ]}
          >
            <Icon name="ChevronDown" size={14} color={colors.foregroundMuted} />
            <Text style={[styles.iconBtnText, { color: colors.foreground }]}>
              加载更多（已显示 {result.hits.length} / {result.totalHits}）
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}
