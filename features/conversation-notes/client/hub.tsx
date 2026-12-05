import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { BackHandler, Keyboard, Pressable, StyleSheet, Text, View, type FlatList as NativeFlatList } from "react-native";
import type { PluginClientContext, PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { FlatList, Icon, Modal, ScrollView, SidebarRow, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { noteSnippet } from "../shared/snippet";
import {
  catalogRows,
  defaultSort,
  filterCatalogRows,
  sortOptions,
  type CatalogRow,
  type NoteFilter,
  type NoteSort,
  type NoteSource,
} from "./catalog";
import type { NoteLibrary } from "./library";
import { NotesPanel } from "./panel";
import { formatExactTime, formatRelativeTime } from "./time";

export const hubScreenId = "conversation-notes-hub";

type Colors = PluginScreenProps["theme"]["colors"];
type SelectionTarget = { kind: "global" } | { kind: "session"; row: CatalogRow };
type SortMenuPosition = { left: number; top: number; width: number; height: number };

const sortRowHeight = 36;
const sortMenuInset = 4;
const sortMenuHeight = sortRowHeight * sortOptions.length + sortMenuInset * 2 + 2;

const filterDefs: readonly { key: NoteFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "active", label: "活跃" },
  { key: "todo", label: "有待办" },
  { key: "archived", label: "已归档" },
];

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  page: { flex: 1, minHeight: 0 },
  wideRoot: { flexDirection: "row" },
  rail: { width: 344, minHeight: 0, borderRightWidth: StyleSheet.hairlineWidth },
  railHeader: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 8 },
  railSection: { paddingHorizontal: 12, paddingBottom: 8, gap: 8 },
  canvas: { flex: 1, minWidth: 0, minHeight: 0, paddingHorizontal: 22, paddingVertical: 14, gap: 10 },
  canvasHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  canvasHeaderMain: { flex: 1, minWidth: 0, gap: 3 },
  canvasTitleRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  canvasActions: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
  compactHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  compactBody: { flex: 1, minHeight: 0, paddingHorizontal: 12, paddingVertical: 10 },
  segmentTrack: { flexDirection: "row", alignItems: "center", padding: 2, borderRadius: 8, gap: 2, flex: 1 },
  segmentTab: { flex: 1, alignItems: "center", justifyContent: "center", minHeight: 32, borderRadius: 6, paddingHorizontal: 8 },
  globalCard: {
    marginHorizontal: 12,
    marginBottom: 10,
    paddingHorizontal: 11,
    paddingVertical: 10,
    borderRadius: 9,
    borderWidth: 1,
    gap: 4,
  },
  globalCardTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  sectionBar: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 30 },
  title: { fontSize: 14, lineHeight: 20, fontWeight: "600", flexShrink: 1 },
  canvasTitle: { fontSize: 16, lineHeight: 22, fontWeight: "600", flexShrink: 1 },
  bodyText: { fontSize: 13, lineHeight: 18 },
  caption: { fontSize: 12, lineHeight: 16 },
  tiny: { fontSize: 11, lineHeight: 15 },
  badge: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4 },
  search: { flexDirection: "row", alignItems: "center", gap: 7, paddingLeft: 10, paddingRight: 4, borderWidth: 1, borderRadius: 8, minHeight: 34 },
  input: { flex: 1, minWidth: 0, paddingVertical: 5, fontSize: 13, lineHeight: 18 },
  filterRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 },
  filterChip: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, borderWidth: 1 },
  action: { alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 5, minWidth: 32, minHeight: 32, borderRadius: 7 },
  outlineAction: {
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 5,
    minHeight: 30,
    paddingHorizontal: 10,
    borderRadius: 7,
    borderWidth: 1,
  },
  rowWrap: { paddingHorizontal: 10, paddingVertical: 2 },
  row: {
    flexDirection: "row",
    alignItems: "stretch",
    borderRadius: 8,
    overflow: "hidden",
    borderWidth: 1,
  },
  rowAccent: { width: 3 },
  rowInner: { flex: 1, minWidth: 0, paddingHorizontal: 10, paddingVertical: 9, gap: 3 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowMeta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  emptyBox: { paddingHorizontal: 16, paddingVertical: 28, alignItems: "center", gap: 10 },
  sortTrigger: { paddingHorizontal: 7 },
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 20 },
  sortMenu: {
    position: "absolute",
    borderWidth: 1,
    borderRadius: 9,
    elevation: 5,
    shadowColor: "#000",
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  sortItems: { padding: sortMenuInset },
  sortPick: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    height: sortRowHeight,
    borderRadius: 6,
    paddingHorizontal: 9,
  },
  pickerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});

function Action({ label, icon, press, colors, text, disabled = false, active = false }: {
  label: string;
  icon: string;
  press(): void;
  colors: Colors;
  text?: string;
  disabled?: boolean;
  active?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={press}
      style={({ pressed }) => [
        styles.action,
        {
          paddingHorizontal: text ? 8 : 0,
          opacity: disabled ? 0.5 : 1,
          backgroundColor: pressed || active ? colors.surface2 : undefined,
        },
      ]}
    >
      <Icon name={icon} size={15} color={active ? colors.accent : colors.foregroundMuted} />
      {text && <Text style={[styles.caption, { color: active ? colors.accent : colors.foreground }]}>{text}</Text>}
    </Pressable>
  );
}

function Sidebar({ openScreen, currentScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      label="笔记"
      icon="NotebookPen"
      active={currentScreen?.screenId === hubScreenId}
      onPress={() => openScreen({ screenId: hubScreenId })}
    />
  );
}

function SortMenu({ position, close, selectedKey, select, colors }: {
  position: SortMenuPosition;
  close(): void;
  selectedKey: NoteSort["key"];
  select(key: NoteSort["key"]): void;
  colors: Colors;
}) {
  const selectedOption = useRef<View>(null);
  useEffect(() => { selectedOption.current?.focus(); }, []);
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => { close(); return true; });
    return () => back.remove();
  }, [close]);
  return (
    <View style={styles.overlay} accessibilityViewIsModal onAccessibilityEscape={close}>
      <Pressable accessibilityRole="button" accessibilityLabel="关闭排序选项" onPress={close} style={StyleSheet.absoluteFillObject} />
      <View
        testID="conversation-notes-sort-menu"
        style={[styles.sortMenu, position, { backgroundColor: colors.surface1, borderColor: colors.border }]}
      >
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sortItems}>
          <View accessibilityRole="radiogroup" accessibilityLabel="排序字段">
            {sortOptions.map(({ key, label }) => {
              const selected = key === selectedKey;
              return (
                <Pressable
                  key={key}
                  ref={selected ? selectedOption : undefined}
                  accessibilityRole="radio"
                  accessibilityLabel={label}
                  accessibilityState={{ checked: selected }}
                  aria-checked={selected}
                  onPress={() => select(key)}
                  style={({ pressed }) => [styles.sortPick, { backgroundColor: pressed || selected ? colors.surface2 : undefined }]}
                >
                  <Text style={[styles.bodyText, { color: colors.foreground }]}>{label}</Text>
                  {selected && <Icon name="Check" size={15} color={colors.accent} />}
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

function rowFromSource(source: NoteSource): CatalogRow {
  return {
    ...source,
    snippet: "",
    noteCreatedAt: undefined,
    noteUpdatedAt: undefined,
    pinned: false,
    todoTotal: 0,
    todoDone: 0,
    charCount: 0,
    draft: false,
    unreadable: false,
  };
}

interface HubExtraProps {
  library: NoteLibrary;
  onOpenSettings?: () => void;
  onOpenSidePanel?: (workspaceId: string, agentId: string) => void;
}

function Hub({ library, onOpenSettings, onOpenSidePanel, ...props }: PluginScreenProps & HubExtraProps) {
  const { theme, layout, host, navigation, params } = props;
  const { colors } = theme;
  const toast = useToast();
  const activity = useSyncExternalStore(library.subscribe, library.getActivity, library.getActivity);
  const globalState = useSyncExternalStore(library.globalNote.subscribe, library.globalNote.get, library.globalNote.get);

  const [catalog, setCatalog] = useState<Awaited<ReturnType<NoteLibrary["loadCatalog"]>>>();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<NoteFilter>("all");
  const [sort, setSort] = useState(defaultSort);
  const [sortMenu, setSortMenu] = useState<SortMenuPosition>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [fullTextMatches, setFullTextMatches] = useState<Map<string, string>>(new Map());
  const [selection, setSelection] = useState<SelectionTarget>({ kind: "global" });
  const [compactTab, setCompactTab] = useState<"global" | "sessions">(params?.sessionId ? "sessions" : "global");
  const [compactDetail, setCompactDetail] = useState<CatalogRow>();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pinBusyId, setPinBusyId] = useState<string | null>(null);

  const pageRef = useRef<View>(null);
  const sortTriggerRef = useRef<View>(null);
  const listRef = useRef<NativeFlatList<CatalogRow>>(null);
  const appliedParamRef = useRef<string>("");

  // Mount global note once while hub is open so its summary/snippet is always fresh even when viewing session notes.
  useEffect(() => library.globalNote.mount(), [library]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    void library.loadCatalog(controller.signal).then((result) => {
      if (!controller.signal.aborted) {
        setCatalog(result);
        setLoading(false);
      }
    }, () => {
      if (!controller.signal.aborted) {
        setFailed(true);
        setLoading(false);
      }
    });
    return () => controller.abort();
  }, [library, refresh]);

  const anchorRow = layout.compact
    ? compactDetail
    : selection.kind === "session"
      ? selection.row
      : undefined;

  const allRows = useMemo(
    () => (catalog ? catalogRows(catalog, activity, sort, anchorRow) : []),
    [catalog, activity, sort, anchorRow],
  );

  // Apply deep-link params (e.g. from Command Center or Agent Side Panel).
  useEffect(() => {
    const paramKey = `${params?.target ?? ""}:${params?.sessionId ?? ""}`;
    if (paramKey === ":" || paramKey === appliedParamRef.current) return;
    if (params?.target === "global") {
      appliedParamRef.current = paramKey;
      setSelection({ kind: "global" });
      setCompactTab("global");
      setCompactDetail(undefined);
      return;
    }
    if (params?.sessionId && catalog) {
      const existing = allRows.find((row) => row.id === params.sessionId);
      const source = catalog.sources.get(params.sessionId);
      const target = existing ?? (source ? rowFromSource(source) : undefined);
      if (target) {
        appliedParamRef.current = paramKey;
        setSelection({ kind: "session", row: target });
        setCompactTab("sessions");
        setCompactDetail(target);
      }
    }
  }, [params?.target, params?.sessionId, catalog, allRows]);

  // Debounced server-side full-text search across all non-empty session notes.
  const trimmedQuery = query.trim();
  const searchableIds = useMemo(() => allRows.map((row) => row.id), [allRows]);
  useEffect(() => {
    if (!trimmedQuery || !searchableIds.length) {
      setFullTextMatches(new Map());
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      void library.searchNotes(searchableIds, trimmedQuery, controller.signal).then((matches) => {
        if (!controller.signal.aborted) {
          setFullTextMatches(matches);
          setSearching(false);
        }
      }, () => {
        if (!controller.signal.aborted) {
          setFullTextMatches(new Map());
          setSearching(false);
        }
      });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [library, searchableIds, trimmedQuery]);

  const filterCounts = useMemo(() => {
    let active = 0;
    let todo = 0;
    let archived = 0;
    for (const row of allRows) {
      if (row.archived) archived++;
      else active++;
      if (row.todoTotal > 0 && row.todoDone < row.todoTotal) todo++;
    }
    return { all: allRows.length, active, todo, archived };
  }, [allRows]);

  const visibleRows = useMemo(
    () => filterCatalogRows(allRows, filter, query, fullTextMatches),
    [allRows, filter, query, fullTextMatches],
  );

  // Keep selected session row synced with latest metadata (pinned, timestamps, snippet, tasks).
  const activeSessionRow = useMemo(() => {
    const targetId = layout.compact
      ? compactDetail?.id
      : selection.kind === "session"
        ? selection.row.id
        : undefined;
    if (!targetId) return undefined;
    return allRows.find((row) => row.id === targetId) ?? (layout.compact ? compactDetail : selection.kind === "session" ? selection.row : undefined);
  }, [allRows, layout.compact, compactDetail, selection]);

  const activeSessionNote = useMemo(
    () => (activeSessionRow ? library.get(activeSessionRow.id) : undefined),
    [library, activeSessionRow?.id],
  );

  const pickerCandidates = useMemo(() => {
    if (!catalog) return [];
    const existingIds = new Set(allRows.filter((row) => row.charCount > 0 || row.draft).map((row) => row.id));
    const needle = pickerQuery.trim().toLowerCase();
    return [...catalog.sources.values()]
      .filter((source) => !needle || `${source.title}\n${source.location}`.toLowerCase().includes(needle))
      .sort((a, b) => {
        // Prioritize active sessions without notes yet, then by recent session activity.
        const aHas = existingIds.has(a.id) ? 1 : 0;
        const bHas = existingIds.has(b.id) ? 1 : 0;
        if (aHas !== bHas) return aHas - bHas;
        if (a.archived !== b.archived) return a.archived ? 1 : -1;
        return (b.sessionUpdatedAt ?? 0) - (a.sessionUpdatedAt ?? 0);
      })
      .map((source) => ({ source, hasNote: existingIds.has(source.id) }));
  }, [catalog, allRows, pickerQuery]);

  function selectSession(row: CatalogRow) {
    Keyboard.dismiss();
    setSelection({ kind: "session", row });
    if (layout.compact) {
      setCompactTab("sessions");
      setCompactDetail(row);
    }
  }

  function selectGlobal() {
    Keyboard.dismiss();
    setSelection({ kind: "global" });
    if (layout.compact) {
      setCompactTab("global");
      setCompactDetail(undefined);
    }
  }

  function pickSessionForNote(source: NoteSource) {
    const existing = allRows.find((row) => row.id === source.id);
    const row = existing ?? rowFromSource(source);
    setPickerOpen(false);
    setPickerQuery("");
    selectSession(row);
  }

  async function togglePin(row: CatalogRow) {
    if (pinBusyId === row.id) return;
    setPinBusyId(row.id);
    try {
      const result = await library.pin(row.id, !row.pinned);
      toast?.show?.(result.pinned ? "已置顶该会话笔记" : "已取消置顶", { variant: "info" });
    } catch {
      toast?.error?.("更新置顶状态失败");
    } finally {
      setPinBusyId(null);
    }
  }

  function changeSort(next: NoteSort) {
    if (next.key === sort.key && next.direction === sort.direction) return;
    setSort(next);
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }

  function openSortMenu() {
    const page = pageRef.current;
    const trigger = sortTriggerRef.current;
    if (!page || !trigger) return;
    page.measureInWindow((pageX, pageY, pageWidth, pageHeight) => {
      trigger.measureInWindow((x, y, triggerWidth, triggerHeight) => {
        if (page !== pageRef.current || trigger !== sortTriggerRef.current) return;
        const inset = 8;
        const gap = 4;
        const width = Math.min(176, pageWidth - inset * 2);
        const below = y - pageY + triggerHeight + gap;
        const above = y - pageY - gap;
        const spaceBelow = pageHeight - below - inset;
        const openDown = spaceBelow >= sortMenuHeight || spaceBelow >= above - inset;
        const height = Math.min(sortMenuHeight, openDown ? spaceBelow : above - inset);
        if (width <= 0 || height <= 0) return;
        const left = Math.max(inset, Math.min(x - pageX + triggerWidth - width, pageWidth - width - inset));
        setSortMenu({ left, top: openDown ? below : above - height, width, height });
      });
    });
  }

  function closeSortMenu() {
    setSortMenu(undefined);
    sortTriggerRef.current?.focus();
  }

  const reload = () => setRefresh((value) => value + 1);
  const sortLabel = sortOptions.find(({ key }) => key === sort.key)?.label;
  const ascending = sort.direction === "asc";
  const globalSnippet = useMemo(() => noteSnippet(globalState.markdown), [globalState.markdown]);
  const globalUpdated = formatRelativeTime(globalState.timestamps?.updatedAt);
  const globalSelected = selection.kind === "global";

  const globalCard = (
    <Pressable
      testID="conversation-notes-global-card"
      accessibilityRole="button"
      accessibilityLabel="全局笔记"
      accessibilityState={{ selected: globalSelected }}
      onPress={selectGlobal}
      style={({ pressed }) => [
        styles.globalCard,
        {
          backgroundColor: globalSelected ? colors.surface2 : pressed ? colors.surface1 : colors.surface1,
          borderColor: globalSelected ? colors.accent : colors.border,
        },
      ]}
    >
      <View style={styles.globalCardTop}>
        <Icon name="NotebookPen" size={15} color={globalSelected ? colors.accent : colors.foregroundMuted} />
        <Text numberOfLines={1} style={[styles.title, { color: colors.foreground }]}>全局笔记</Text>
        {globalState.hasDraft && (
          <View style={[styles.badge, { backgroundColor: colors.surface0 }]}>
            <Text style={[styles.tiny, { color: colors.statusWarning, fontWeight: "600" }]}>草稿</Text>
          </View>
        )}
        <View style={styles.fill} />
        {globalUpdated ? (
          <Text style={[styles.tiny, { color: colors.foregroundMuted }]}>{globalUpdated}</Text>
        ) : null}
      </View>
      <Text numberOfLines={2} style={[styles.caption, { color: colors.foregroundMuted }]}>
        {globalSnippet || "跨会话随手记录备忘、待办与思路…"}
      </Text>
      {globalState.todoTotal > 0 && (
        <View style={styles.rowMeta}>
          <Text
            style={[
              styles.tiny,
              {
                color: globalState.todoDone === globalState.todoTotal ? colors.statusSuccess : colors.foregroundMuted,
              },
            ]}
          >
            待办 {globalState.todoDone}/{globalState.todoTotal}
          </Text>
        </View>
      )}
    </Pressable>
  );

  const sessionControls = (
    <View testID="conversation-notes-controls" style={styles.railSection}>
      <View style={styles.sectionBar}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>会话笔记</Text>
        {!!catalog && (
          <Text style={[styles.caption, { color: colors.foregroundMuted }]}>
            {visibleRows.length === allRows.length ? `${allRows.length}` : `${visibleRows.length}/${allRows.length}`}
          </Text>
        )}
        <View style={styles.fill} />
        <Pressable
          ref={sortTriggerRef}
          testID="conversation-notes-sort-trigger"
          accessibilityRole="button"
          accessibilityLabel={`排序字段：${sortLabel}`}
          accessibilityState={{ expanded: !!sortMenu }}
          aria-expanded={!!sortMenu}
          onPress={openSortMenu}
          style={({ pressed }) => [styles.action, styles.sortTrigger, { backgroundColor: pressed || sortMenu ? colors.surface2 : undefined }]}
        >
          <Text style={[styles.caption, { color: colors.foreground }]}>{sortLabel}</Text>
          <Icon name="ChevronDown" size={13} color={colors.foregroundMuted} />
        </Pressable>
        <Action
          label={ascending ? "当前升序，切换为降序" : "当前降序，切换为升序"}
          icon={ascending ? "ArrowUp" : "ArrowDown"}
          colors={colors}
          press={() => changeSort({ key: sort.key, direction: ascending ? "desc" : "asc" })}
        />
      </View>

      <View style={[styles.search, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        <Icon name={searching ? "LoaderCircle" : "Search"} size={14} color={colors.foregroundMuted} />
        <TextInput
          accessibilityLabel="搜索会话笔记"
          placeholder="搜索会话、工作区或笔记全文"
          placeholderTextColor={colors.foregroundMuted}
          autoCapitalize="none"
          autoCorrect={false}
          value={query}
          onChangeText={setQuery}
          style={[styles.input, { color: colors.foreground }]}
        />
        {!!query && <Action label="清除搜索" icon="X" colors={colors} press={() => setQuery("")} />}
      </View>

      <View style={styles.filterRow}>
        {filterDefs.map(({ key, label }) => {
          const active = filter === key;
          const count = filterCounts[key];
          return (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={`筛选：${label}`}
              accessibilityState={{ selected: active }}
              onPress={() => setFilter(key)}
              style={[
                styles.filterChip,
                {
                  borderColor: active ? colors.accent : colors.border,
                  backgroundColor: active ? colors.surface2 : colors.surface0,
                },
              ]}
            >
              <Text style={[styles.tiny, { color: active ? colors.foreground : colors.foregroundMuted, fontWeight: active ? "600" : "400" }]}>
                {label}
              </Text>
              {count > 0 && (
                <Text style={[styles.tiny, { color: active ? colors.foreground : colors.foregroundMuted, fontWeight: active ? "600" : "400" }]}>{count}</Text>
              )}
            </Pressable>
          );
        })}
      </View>

      {failed && (
        <View style={styles.sectionBar}>
          <Text accessibilityLiveRegion="polite" style={[styles.caption, { color: colors.statusDanger }]}>
            会话笔记读取失败
          </Text>
          <Action label="重试" icon="RefreshCw" text="重试" colors={colors} press={reload} />
        </View>
      )}
    </View>
  );

  function renderSessionRow({ item: note }: { item: CatalogRow }) {
    const selected = !layout.compact && selection.kind === "session" && selection.row.id === note.id;
    const relativeTime = formatRelativeTime(
      sort.key === "noteCreatedAt"
        ? note.noteCreatedAt
        : sort.key === "sessionCreatedAt"
          ? note.sessionCreatedAt
          : sort.key === "sessionUpdatedAt"
            ? note.sessionUpdatedAt
            : note.noteUpdatedAt,
    );
    const fullTextExcerpt = trimmedQuery ? fullTextMatches.get(note.id) : undefined;
    const localMatched = trimmedQuery
      ? `${note.title}\n${note.location}\n${note.snippet}`.toLowerCase().includes(trimmedQuery.toLowerCase())
      : false;
    const displaySnippet = note.unreadable
      ? "笔记文件不可读取"
      : fullTextExcerpt && !localMatched
        ? `正文匹配 · ${fullTextExcerpt}`
        : note.snippet || "（空白笔记）";

    return (
      <View style={styles.rowWrap}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`笔记：${note.title}`}
          accessibilityState={{ selected }}
          onPress={() => selectSession(note)}
          style={({ pressed }) => [
            styles.row,
            {
              backgroundColor: selected ? colors.surface2 : pressed ? colors.surface1 : colors.surface0,
              borderColor: selected ? colors.border : "transparent",
            },
          ]}
        >
          <View style={[styles.rowAccent, { backgroundColor: selected ? colors.accent : "transparent" }]} />
          <View style={styles.rowInner}>
            <View style={styles.rowTop}>
              {note.pinned && <Icon name="Pin" size={12} color={colors.accent} />}
              <Text numberOfLines={1} style={[styles.title, { color: colors.foreground }]}>
                {note.title}
              </Text>
              {note.draft && (
                <Text style={[styles.tiny, { color: colors.statusWarning, fontWeight: "600" }]}>草稿</Text>
              )}
              <View style={styles.fill} />
              {relativeTime ? (
                <Text style={[styles.tiny, { color: colors.foregroundMuted }]}>{relativeTime}</Text>
              ) : null}
            </View>

            {(note.location || note.archived || note.todoTotal > 0) && (
              <View style={styles.rowMeta}>
                {!!note.location && (
                  <Text numberOfLines={1} style={[styles.tiny, { color: colors.foregroundMuted, flexShrink: 1 }]}>
                    {note.location}
                  </Text>
                )}
                {note.archived && (
                  <View style={[styles.badge, { backgroundColor: colors.surface1 }]}>
                    <Text style={[styles.tiny, { color: colors.foregroundMuted }]}>已归档</Text>
                  </View>
                )}
                {note.todoTotal > 0 && (
                  <View style={[styles.badge, { backgroundColor: colors.surface1 }]}>
                    <Text
                      style={[
                        styles.tiny,
                        {
                          color: note.todoDone === note.todoTotal ? colors.statusSuccess : colors.foreground,
                          fontWeight: "600",
                        },
                      ]}
                    >
                      待办 {note.todoDone}/{note.todoTotal}
                    </Text>
                  </View>
                )}
              </View>
            )}

            <Text
              numberOfLines={2}
              style={[
                styles.caption,
                { color: note.unreadable ? colors.statusDanger : colors.foregroundMuted },
              ]}
            >
              {displaySnippet}
            </Text>
          </View>
        </Pressable>
      </View>
    );
  }

  const emptyList = !failed ? (
    <View style={styles.emptyBox}>
      <Icon name={loading ? "LoaderCircle" : "FileText"} size={20} color={colors.foregroundMuted} />
      <Text accessibilityLiveRegion="polite" style={[styles.caption, { color: colors.foregroundMuted, textAlign: "center" }]}>
        {loading
          ? "正在读取会话笔记…"
          : trimmedQuery || filter !== "all"
            ? "没有匹配的会话笔记"
            : "还没有会话笔记"}
      </Text>
      {!loading && (trimmedQuery || filter !== "all") ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="清除筛选"
          onPress={() => { setQuery(""); setFilter("all"); }}
          style={[styles.outlineAction, { borderColor: colors.border, backgroundColor: colors.surface1 }]}
        >
          <Text style={[styles.caption, { color: colors.foreground }]}>清除筛选</Text>
        </Pressable>
      ) : !loading && catalog && catalog.sources.size > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="选择会话开始记录"
          onPress={() => setPickerOpen(true)}
          style={[styles.outlineAction, { borderColor: colors.accent, backgroundColor: colors.surface1 }]}
        >
          <Icon name="Plus" size={14} color={colors.accent} />
          <Text style={[styles.caption, { color: colors.accent, fontWeight: "600" }]}>为会话记笔记</Text>
        </Pressable>
      ) : null}
    </View>
  ) : null;

  const sessionPickerModal = (
    <Modal title="为会话记笔记" open={pickerOpen} onOpenChange={setPickerOpen}>
      <Modal.Content scrollable={false} style={{ height: 420 }}>
        <View style={{ gap: 10, flex: 1, minHeight: 0 }}>
          <View style={[styles.search, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
            <Icon name="Search" size={14} color={colors.foregroundMuted} />
            <TextInput
              accessibilityLabel="搜索要记笔记的会话"
              placeholder="搜索会话名或工作区…"
              placeholderTextColor={colors.foregroundMuted}
              autoCapitalize="none"
              autoCorrect={false}
              value={pickerQuery}
              onChangeText={setPickerQuery}
              style={[styles.input, { color: colors.foreground }]}
            />
            {!!pickerQuery && <Action label="清除" icon="X" colors={colors} press={() => setPickerQuery("")} />}
          </View>
          <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ paddingBottom: 8 }} keyboardShouldPersistTaps="handled">
            {pickerCandidates.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={[styles.caption, { color: colors.foregroundMuted }]}>没有找到匹配的会话</Text>
              </View>
            ) : (
              pickerCandidates.map(({ source, hasNote }) => (
                <Pressable
                  key={source.id}
                  accessibilityRole="button"
                  accessibilityLabel={`选择会话：${source.title}`}
                  onPress={() => pickSessionForNote(source)}
                  style={({ pressed }) => [
                    styles.pickerRow,
                    {
                      borderBottomColor: colors.border,
                      backgroundColor: pressed ? colors.surface2 : undefined,
                    },
                  ]}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text numberOfLines={1} style={[styles.bodyText, { color: colors.foreground, fontWeight: "500" }]}>
                      {source.title}
                    </Text>
                    <Text numberOfLines={1} style={[styles.tiny, { color: colors.foregroundMuted }]}>
                      {[source.location, source.archived ? "已归档" : ""].filter(Boolean).join(" · ") || source.id.slice(0, 12)}
                    </Text>
                  </View>
                  {hasNote && (
                    <View style={[styles.badge, { backgroundColor: colors.surface1 }]}>
                      <Text style={[styles.tiny, { color: colors.accent }]}>已有笔记</Text>
                    </View>
                  )}
                </Pressable>
              ))
            )}
          </ScrollView>
        </View>
      </Modal.Content>
    </Modal>
  );

  // Compact layout: clean segmented view (Global Note | Session Notes List -> Full-height Detail).
  if (layout.compact) {
    if (compactDetail && activeSessionRow && activeSessionNote) {
      return (
        <View ref={pageRef} collapsable={false} testID="conversation-notes-hub" style={styles.page}>
          <View style={[styles.compactHeader, { borderBottomColor: colors.border, backgroundColor: colors.surface0 }]}>
            <Action label="返回列表" icon="ArrowLeft" text="返回" colors={colors} press={() => setCompactDetail(undefined)} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={[styles.title, { color: colors.foreground }]}>
                {activeSessionRow.title}
              </Text>
              {!!activeSessionRow.location && (
                <Text numberOfLines={1} style={[styles.tiny, { color: colors.foregroundMuted }]}>
                  {activeSessionRow.location}
                </Text>
              )}
            </View>
            {activeSessionRow.charCount > 0 && (
              <Action
                label={activeSessionRow.pinned ? "取消置顶" : "置顶笔记"}
                icon={activeSessionRow.pinned ? "PinOff" : "Pin"}
                active={activeSessionRow.pinned}
                disabled={pinBusyId === activeSessionRow.id}
                colors={colors}
                press={() => { void togglePin(activeSessionRow); }}
              />
            )}
            {navigation && (
              <Action
                label="打开会话"
                icon="ArrowUpRight"
                colors={colors}
                press={() => navigation.openAgent({ agentId: activeSessionRow.id, serverId: host.id })}
              />
            )}
          </View>
          <View style={styles.compactBody}>
            <NotesPanel
              key={activeSessionRow.id}
              theme={theme}
              layout={layout}
              agentId={activeSessionRow.id}
              note={activeSessionNote}
              loadPreferences={library.loadPreferences}
            />
          </View>
          {sessionPickerModal}
        </View>
      );
    }

    return (
      <View ref={pageRef} collapsable={false} testID="conversation-notes-hub" onLayout={() => setSortMenu(undefined)} style={styles.page}>
        <View style={[styles.compactHeader, { borderBottomColor: colors.border, backgroundColor: colors.surface0 }]}>
          <View accessibilityRole="tablist" style={[styles.segmentTrack, { backgroundColor: colors.surface1 }]}>
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: compactTab === "global" }}
              accessibilityLabel="全局笔记"
              onPress={() => setCompactTab("global")}
              style={[styles.segmentTab, { backgroundColor: compactTab === "global" ? colors.surface2 : undefined }]}
            >
              <Text style={[styles.caption, { fontWeight: compactTab === "global" ? "600" : "400", color: compactTab === "global" ? colors.foreground : colors.foregroundMuted }]}>
                全局笔记
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: compactTab === "sessions" }}
              accessibilityLabel="会话笔记"
              onPress={() => setCompactTab("sessions")}
              style={[styles.segmentTab, { backgroundColor: compactTab === "sessions" ? colors.surface2 : undefined }]}
            >
              <Text style={[styles.caption, { fontWeight: compactTab === "sessions" ? "600" : "400", color: compactTab === "sessions" ? colors.foreground : colors.foregroundMuted }]}>
                会话笔记{catalog ? ` (${allRows.length})` : ""}
              </Text>
            </Pressable>
          </View>
          <Action label="为会话记笔记" icon="Plus" colors={colors} press={() => setPickerOpen(true)} disabled={!catalog} />
          <Action label="刷新会话笔记" icon={loading ? "LoaderCircle" : "RefreshCw"} colors={colors} press={reload} disabled={loading} />
          {onOpenSettings && <Action label="笔记偏好设置" icon="Settings" colors={colors} press={onOpenSettings} />}
        </View>

        {compactTab === "global" ? (
          <View style={styles.compactBody}>
            <NotesPanel
              theme={theme}
              layout={layout}
              title="全局笔记"
              placeholder="写全局笔记… 跨会话随手记录备忘与待办"
              note={library.globalNote}
              loadPreferences={library.loadPreferences}
            />
          </View>
        ) : (
          <View style={styles.fill}>
            <View style={{ paddingTop: 10 }}>{sessionControls}</View>
            <FlatList<CatalogRow>
              ref={listRef}
              testID="conversation-notes-list"
              style={styles.fill}
              keyboardShouldPersistTaps="handled"
              data={visibleRows}
              keyExtractor={(row) => `note:${row.id}`}
              renderItem={renderSessionRow}
              ListEmptyComponent={emptyList}
            />
          </View>
        )}

        {sortMenu && (
          <SortMenu
            position={sortMenu}
            selectedKey={sort.key}
            colors={colors}
            close={closeSortMenu}
            select={(key) => { closeSortMenu(); changeSort({ ...sort, key }); }}
          />
        )}
        {sessionPickerModal}
      </View>
    );
  }

  // Wide layout: Master-Detail Workspace (Left Rail + Right Full-Height Editor Canvas).
  return (
    <View
      ref={pageRef}
      collapsable={false}
      testID="conversation-notes-hub"
      onLayout={() => setSortMenu(undefined)}
      style={[styles.page, styles.wideRoot]}
    >
      <View testID="conversation-notes-rail" style={[styles.rail, { borderRightColor: colors.border, backgroundColor: colors.surface0 }]}>
        <View style={styles.railHeader}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>笔记</Text>
          <View style={styles.fill} />
          <Action label="为会话记笔记" icon="Plus" colors={colors} press={() => setPickerOpen(true)} disabled={!catalog} />
          <Action label="刷新会话笔记" icon={loading ? "LoaderCircle" : "RefreshCw"} colors={colors} press={reload} disabled={loading} />
          {onOpenSettings && <Action label="笔记偏好设置" icon="Settings" colors={colors} press={onOpenSettings} />}
        </View>

        {globalCard}
        {sessionControls}

        <FlatList<CatalogRow>
          ref={listRef}
          testID="conversation-notes-list"
          style={styles.fill}
          keyboardShouldPersistTaps="handled"
          data={visibleRows}
          keyExtractor={(row) => `note:${row.id}`}
          renderItem={renderSessionRow}
          ListEmptyComponent={emptyList}
        />
      </View>

      <View testID="conversation-notes-canvas" style={[styles.canvas, { backgroundColor: colors.surface0 }]}>
        {selection.kind === "global" || !activeSessionRow || !activeSessionNote ? (
          <>
            <View style={[styles.canvasHeader, { borderBottomColor: colors.border }]}>
              <View style={styles.canvasHeaderMain}>
                <View style={styles.canvasTitleRow}>
                  <Icon name="NotebookPen" size={17} color={colors.accent} />
                  <Text accessibilityRole="header" numberOfLines={1} style={[styles.canvasTitle, { color: colors.foreground }]}>
                    全局笔记
                  </Text>
                </View>
                <Text numberOfLines={1} style={[styles.caption, { color: colors.foregroundMuted }]}>
                  {[
                    `宿主：${host.label}`,
                    globalState.timestamps?.updatedAt ? `更新于 ${formatExactTime(globalState.timestamps.updatedAt)}` : "跨会话常驻草稿本",
                  ].join(" · ")}
                </Text>
              </View>
            </View>
            <NotesPanel
              key="global"
              theme={theme}
              layout={layout}
              allowSplit
              placeholder="写全局笔记… 跨会话随手记录备忘、待办与思路"
              note={library.globalNote}
              loadPreferences={library.loadPreferences}
            />
          </>
        ) : (
          <>
            <View style={[styles.canvasHeader, { borderBottomColor: colors.border }]}>
              <View style={styles.canvasHeaderMain}>
                <View style={styles.canvasTitleRow}>
                  <Icon name="FileText" size={16} color={colors.foregroundMuted} />
                  <Text accessibilityRole="header" numberOfLines={1} style={[styles.canvasTitle, { color: colors.foreground }]}>
                    {activeSessionRow.title}
                  </Text>
                  {activeSessionRow.archived && (
                    <View style={[styles.badge, { backgroundColor: colors.surface1 }]}>
                      <Text style={[styles.tiny, { color: colors.foregroundMuted }]}>已归档</Text>
                    </View>
                  )}
                </View>
                <Text numberOfLines={1} style={[styles.caption, { color: colors.foregroundMuted }]}>
                  {[
                    activeSessionRow.location,
                    activeSessionRow.noteUpdatedAt ? `笔记更新于 ${formatExactTime(activeSessionRow.noteUpdatedAt)}` : "新建会话笔记",
                  ].filter(Boolean).join(" · ")}
                </Text>
              </View>

              <View style={styles.canvasActions}>
                {activeSessionRow.charCount > 0 && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={activeSessionRow.pinned ? "取消置顶" : "置顶笔记"}
                    disabled={pinBusyId === activeSessionRow.id}
                    onPress={() => { void togglePin(activeSessionRow); }}
                    style={({ pressed }) => [
                      styles.outlineAction,
                      {
                        borderColor: activeSessionRow.pinned ? colors.accent : colors.border,
                        backgroundColor: pressed ? colors.surface2 : colors.surface1,
                        opacity: pinBusyId === activeSessionRow.id ? 0.55 : 1,
                      },
                    ]}
                  >
                    <Icon name={activeSessionRow.pinned ? "PinOff" : "Pin"} size={14} color={activeSessionRow.pinned ? colors.accent : colors.foregroundMuted} />
                    <Text style={[styles.caption, { color: activeSessionRow.pinned ? colors.accent : colors.foreground }]}>
                      {activeSessionRow.pinned ? "已置顶" : "置顶"}
                    </Text>
                  </Pressable>
                )}
                {!activeSessionRow.archived && activeSessionRow.workspaceId && onOpenSidePanel && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="在会话侧栏打开"
                    onPress={() => onOpenSidePanel(activeSessionRow.workspaceId!, activeSessionRow.id)}
                    style={({ pressed }) => [
                      styles.outlineAction,
                      { borderColor: colors.border, backgroundColor: pressed ? colors.surface2 : colors.surface1 },
                    ]}
                  >
                    <Icon name="PanelRightOpen" size={14} color={colors.foregroundMuted} />
                    <Text style={[styles.caption, { color: colors.foreground }]}>侧栏打开</Text>
                  </Pressable>
                )}
                {navigation && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="打开会话"
                    onPress={() => navigation.openAgent({ agentId: activeSessionRow.id, serverId: host.id })}
                    style={({ pressed }) => [
                      styles.outlineAction,
                      {
                        borderColor: colors.accent,
                        backgroundColor: colors.accent,
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <Icon name="ArrowUpRight" size={14} color={colors.accentForeground} />
                    <Text style={[styles.caption, { color: colors.accentForeground, fontWeight: "600" }]}>打开会话</Text>
                  </Pressable>
                )}
              </View>
            </View>

            <NotesPanel
              key={activeSessionRow.id}
              theme={theme}
              layout={layout}
              allowSplit
              agentId={activeSessionRow.id}
              note={activeSessionNote}
              loadPreferences={library.loadPreferences}
            />
          </>
        )}
      </View>

      {sortMenu && (
        <SortMenu
          position={sortMenu}
          selectedKey={sort.key}
          colors={colors}
          close={closeSortMenu}
          select={(key) => { closeSortMenu(); changeSort({ ...sort, key }); }}
        />
      )}
      {sessionPickerModal}
    </View>
  );
}

export function registerHub(
  client: Pick<PluginClientContext, "addScreen" | "addSidebarHeaderItem"> &
    Partial<Pick<PluginClientContext, "openSettings">>,
  library: NoteLibrary,
  options?: { onOpenSidePanel?: (workspaceId: string, agentId: string) => void },
) {
  const onOpenSettings = client.openSettings
    ? () => client.openSettings!("conversation-notes-settings")
    : undefined;
  const removeScreen = client.addScreen({
    id: hubScreenId,
    title: "笔记",
    Component: (props) => (
      <Hub
        key={props.host.id}
        {...props}
        library={library}
        onOpenSettings={onOpenSettings}
        onOpenSidePanel={options?.onOpenSidePanel}
      />
    ),
  });
  try {
    const removeSidebar = client.addSidebarHeaderItem({ id: hubScreenId, title: "笔记", Component: Sidebar });
    return () => { removeSidebar(); removeScreen(); };
  } catch (error) {
    removeScreen();
    throw error;
  }
}
