import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { AgentStatus, ConversationSearchHit, MatchRange, SearchSnippet } from "../shared/contracts";
import { ALL_SEARCH_SCOPES, type SearchScope } from "../shared/settings";
import {
  formatRelativeTime,
  formatShortDate,
  shortenPath,
  splitHighlightedText,
  STATUS_LABELS,
} from "./format";
import { resolveScopeVisual, resolveSearchPalette, type SearchVisualPalette } from "./theme-tone";

type Theme = PluginHostProps["theme"];
type ThemeColors = Theme["colors"];

function statusColor(status: AgentStatus, colors: ThemeColors): string {
  switch (status) {
    case "running":
      return colors.statusSuccess;
    case "error":
      return colors.statusDanger;
    case "initializing":
      return colors.statusWarning;
    case "idle":
      return colors.accent;
    case "closed":
      return colors.foregroundMuted;
  }
}

export function HighlightedText({
  text,
  ranges,
  palette,
  style,
  numberOfLines,
  selectable = false,
}: {
  text: string;
  ranges?: readonly MatchRange[];
  palette: SearchVisualPalette;
  style?: object | object[];
  numberOfLines?: number;
  selectable?: boolean;
}) {
  const segments = useMemo(() => splitHighlightedText(text, ranges ?? []), [text, ranges]);
  return (
    <Text style={style} numberOfLines={numberOfLines} selectable={selectable}>
      {segments.map((seg, idx) =>
        seg.highlighted ? (
          <Text
            key={idx}
            style={{
              backgroundColor: palette.highlightBg,
              color: palette.highlightFg,
              fontWeight: "700",
              borderRadius: 2,
            }}
          >
            {seg.text}
          </Text>
        ) : (
          <Text key={idx}>{seg.text}</Text>
        ),
      )}
    </Text>
  );
}

const styles = StyleSheet.create({
  // --- Wide-screen Left List Row ---
  listRowOuter: {
    flexDirection: "row",
    alignItems: "stretch",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  listRowAccentBar: {
    width: 3,
    flexShrink: 0,
  },
  listRowBody: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 13,
    paddingVertical: 10,
    gap: 4,
  },
  listHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  listTitleWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    flexShrink: 0,
  },
  listTitle: {
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: "600",
    flexShrink: 1,
  },
  listHeaderRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  quietTime: {
    fontSize: 11,
    lineHeight: 15,
  },
  countChip: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 999,
  },
  countChipText: {
    fontSize: 10.5,
    lineHeight: 14,
    fontWeight: "600",
  },
  quickOpenBtn: {
    padding: 4,
    borderRadius: 5,
  },
  listContextRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "nowrap",
    gap: 6,
    paddingLeft: 14,
    minWidth: 0,
  },
  contextText: {
    fontSize: 11.5,
    lineHeight: 16,
    flexShrink: 1,
  },
  contextMono: {
    fontFamily: "monospace",
    fontSize: 11,
    lineHeight: 15,
    flexShrink: 1,
  },
  microBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    flexShrink: 0,
  },
  microBadgeText: {
    fontSize: 10.5,
    lineHeight: 14,
    fontWeight: "600",
  },
  listSnippetRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    paddingLeft: 14,
    marginTop: 1,
  },
  listSnippetText: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    lineHeight: 17,
  },
  monoSnippet: {
    fontFamily: "monospace",
    fontSize: 11.5,
    lineHeight: 17,
  },

  // --- Wide-screen Right Detail Inspector ---
  inspectorRoot: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  inspectorHeader: {
    paddingHorizontal: 20,
    paddingTop: 15,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  inspectorTitleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  inspectorTitleBlock: {
    flex: 1,
    minWidth: 0,
    gap: 5,
  },
  inspectorTitleLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  inspectorTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "700",
    flexShrink: 1,
  },
  inspectorActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    flexShrink: 0,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 7,
  },
  primaryBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
  },
  ghostBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 7,
  },
  ghostBtnText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
  },
  inspectorMetaStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12,
  },
  inspectorMetaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    maxWidth: "100%",
  },
  inspectorMetaText: {
    fontSize: 12,
    lineHeight: 16,
    flexShrink: 1,
  },
  scopeTabBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingTop: 2,
  },
  scopeTab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
  },
  scopeTabText: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: "600",
  },
  inspectorScroll: {
    flex: 1,
    minHeight: 0,
  },
  inspectorBody: {
    paddingHorizontal: 20,
    paddingVertical: 14,
    gap: 11,
  },
  snippetBlock: {
    borderRadius: 8,
    borderLeftWidth: 3,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 5,
  },
  snippetBlockHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  snippetBlockMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
  },
  snippetBlockLabel: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: "600",
  },
  snippetBlockText: {
    fontSize: 13,
    lineHeight: 20,
  },
  snippetBlockMono: {
    fontFamily: "monospace",
    fontSize: 12,
    lineHeight: 18,
  },
  snippetCopyBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  inspectorEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
    paddingVertical: 40,
    gap: 8,
  },
  overviewCard: {
    borderRadius: 9,
    padding: 14,
    gap: 8,
  },
  overviewRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },

  // --- Compact Single-Column Card ---
  compactCard: {
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  compactSnippets: {
    gap: 6,
    marginTop: 2,
  },
  compactSnippetItem: {
    borderLeftWidth: 2.5,
    paddingLeft: 9,
    paddingVertical: 2,
    gap: 2,
  },
  compactFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 2,
  },
  compactActionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  compactActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3.5,
    borderRadius: 6,
  },
});

// ============================================================================
// 1. Wide-screen Left Pane Row
// ============================================================================

export interface ConversationListRowProps {
  hit: ConversationSearchHit;
  theme: Theme;
  selected: boolean;
  lastOpened: boolean;
  canOpenAgent: boolean;
  onSelect: (agentId: string) => void;
  onOpenAgent: (agentId: string) => void;
}

function rowBackground(selected: boolean, pressed: boolean, palette: SearchVisualPalette, colors: ThemeColors): string {
  if (selected) return palette.selectedRowBg;
  if (pressed) return colors.surface2;
  return "transparent";
}

function orderSnippetsContentFirst(raw: readonly SearchSnippet[]): SearchSnippet[] {
  const contentOnly: SearchSnippet[] = [];
  const metaOnly: SearchSnippet[] = [];
  for (const item of raw) {
    if (item.scope === "meta") metaOnly.push(item);
    else contentOnly.push(item);
  }
  return [...contentOnly, ...metaOnly];
}

export function ConversationListRow({
  hit,
  theme,
  selected,
  lastOpened,
  canOpenAgent,
  onSelect,
  onOpenAgent,
}: ConversationListRowProps) {
  const { colors } = theme;
  const palette = useMemo(() => resolveSearchPalette(colors), [colors]);
  // Skip snippets whose field is already highlighted inline on Title / Workspace / Branch
  const primarySnippet =
    hit.snippets.find(
      (s) => s.field !== "title" && s.field !== "branch" && s.field !== "workspace",
    ) ?? null;
  const primaryTone = primarySnippet ? resolveScopeVisual(primarySnippet.scope, colors) : null;

  const handleQuickOpen = (event?: GestureResponderEvent) => {
    event?.stopPropagation?.();
    onOpenAgent(hit.agentId);
  };

  return (
    <Pressable
      testID={`full-search-result-${hit.agentId}`}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`预览对话：${hit.title}`}
      onPress={() => onSelect(hit.agentId)}
      style={({ pressed }) => [
        styles.listRowOuter,
        {
          borderBottomColor: palette.subtleDivider,
          backgroundColor: rowBackground(selected, pressed, palette, colors),
        },
      ]}
    >
      <View
        style={[
          styles.listRowAccentBar,
          { backgroundColor: selected ? colors.accent : "transparent" },
        ]}
      />
      <View style={styles.listRowBody}>
        {/* Tier 1: Status dot + Title (inline highlighted) + Time + Match count + Direct-open arrow */}
        <View style={styles.listHeaderRow}>
          <View style={styles.listTitleWrap}>
            <View style={[styles.statusDot, { backgroundColor: statusColor(hit.status, colors) }]} />
            <HighlightedText
              text={hit.title}
              ranges={hit.titleRanges}
              palette={palette}
              numberOfLines={1}
              style={[styles.listTitle, { color: colors.foreground }]}
            />
          </View>

          <View style={styles.listHeaderRight}>
            {hit.totalMatches > 0 ? (
              <View
                style={[
                  styles.countChip,
                  { backgroundColor: selected ? palette.activeChipBg : colors.surface2 },
                ]}
              >
                <Text
                  style={[
                    styles.countChipText,
                    { color: selected ? palette.activeChipFg : colors.foregroundMuted },
                  ]}
                >
                  {hit.totalMatches} 处
                </Text>
              </View>
            ) : null}
            <Text style={[styles.quietTime, { color: colors.foregroundMuted }]}>
              {formatRelativeTime(hit.lastActivityAt)}
            </Text>
            {canOpenAgent ? (
              <Pressable
                testID={`full-search-open-${hit.agentId}`}
                accessibilityRole="button"
                accessibilityLabel={`打开对话：${hit.title}`}
                onPress={handleQuickOpen}
                style={({ pressed }) => [
                  styles.quickOpenBtn,
                  { backgroundColor: pressed ? colors.surface2 : "transparent" },
                ]}
              >
                <Icon name="ArrowUpRight" size={13} color={colors.foregroundMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Tier 2: Quiet Context Line (Workspace · branch · subtle tags) */}
        <View style={styles.listContextRow}>
          {hit.workspaceName ? (
            <HighlightedText
              text={hit.workspaceName}
              ranges={hit.workspaceRanges}
              palette={palette}
              numberOfLines={1}
              style={[styles.contextText, { color: colors.foregroundMuted }]}
            />
          ) : null}
          {hit.workspaceName && hit.branch ? (
            <Text style={[styles.contextText, { color: colors.foregroundMuted }]}>·</Text>
          ) : null}
          {hit.branch ? (
            <HighlightedText
              text={hit.branch}
              ranges={hit.branchRanges}
              palette={palette}
              numberOfLines={1}
              style={[styles.contextMono, { color: colors.foregroundMuted }]}
            />
          ) : null}
          {lastOpened ? (
            <View
              testID={`full-search-last-opened-${hit.agentId}`}
              style={[styles.microBadge, { backgroundColor: palette.activeChipBg }]}
            >
              <Text style={[styles.microBadgeText, { color: palette.activeChipFg }]}>上次查看</Text>
            </View>
          ) : null}
          {hit.archived ? (
            <View style={[styles.microBadge, { backgroundColor: colors.surface2 }]}>
              <Text style={[styles.microBadgeText, { color: colors.foregroundMuted }]}>已归档</Text>
            </View>
          ) : null}
          {hit.background ? (
            <View style={[styles.microBadge, { backgroundColor: colors.surface2 }]}>
              <Text style={[styles.microBadgeText, { color: colors.foregroundMuted }]}>后台</Text>
            </View>
          ) : null}
        </View>

        {/* Tier 3: Best single snippet preview */}
        {primarySnippet && primaryTone ? (
          <View style={styles.listSnippetRow}>
            <View style={[styles.microBadge, { backgroundColor: primaryTone.badgeBg, marginTop: 1 }]}>
              <Text style={[styles.microBadgeText, { color: primaryTone.badgeFg }]}>
                {primaryTone.shortLabel}
              </Text>
            </View>
            <HighlightedText
              text={primarySnippet.text}
              ranges={primarySnippet.ranges}
              palette={palette}
              numberOfLines={2}
              style={[
                styles.listSnippetText,
                primaryTone.monospace ? styles.monoSnippet : {},
                { color: colors.foregroundMuted },
              ]}
            />
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

// ============================================================================
// 2. Wide-screen Right Detail Inspector
// ============================================================================

export interface ConversationDetailInspectorProps {
  hit: ConversationSearchHit | null;
  query: string;
  shortQueryDeferred: boolean;
  committedGeneration: number;
  theme: Theme;
  hostId: string;
  lastOpened: boolean;
  canOpenAgent: boolean;
  canOpenWorkspace: boolean;
  onOpenAgent: (agentId: string) => void;
  onOpenWorkspace?: (workspaceId: string) => void;
  onLoadMatches?: (agentId: string, offset: number, limit: number) => Promise<{
    totalMatches: number;
    snippets: SearchSnippet[];
    hasMore: boolean;
  }>;
}

export function ConversationDetailInspector({
  hit,
  query,
  shortQueryDeferred,
  committedGeneration,
  theme,
  hostId,
  lastOpened,
  canOpenAgent,
  canOpenWorkspace,
  onOpenAgent,
  onOpenWorkspace,
  onLoadMatches,
}: ConversationDetailInspectorProps) {
  const { colors } = theme;
  const palette = useMemo(() => resolveSearchPalette(colors), [colors]);
  const toast = useToast();

  const [loadedSnippets, setLoadedSnippets] = useState<SearchSnippet[] | null>(null);
  const [loadedTotal, setLoadedTotal] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [scopeTab, setScopeTab] = useState<"all" | SearchScope>("all");

  const hasQuery = query.trim().length > 0;
  const agentId = hit?.agentId ?? null;
  const contextKey = `${agentId ?? ""}\0${query}\0${committedGeneration}\0${shortQueryDeferred ? "1" : "0"}`;
  const inspectorSeqRef = useRef(0);
  const activeKeyRef = useRef(contextKey);
  activeKeyRef.current = contextKey;
  const onLoadMatchesRef = useRef(onLoadMatches);
  onLoadMatchesRef.current = onLoadMatches;
  const hasLoadMatches = Boolean(onLoadMatches);

  useEffect(() => {
    const seq = ++inspectorSeqRef.current;
    setScopeTab("all");
    setLoadedSnippets(null);
    setLoadedTotal(null);
    setHasMore(false);
    setLoadingMore(false);
    setLoadError(null);

    const loader = onLoadMatchesRef.current;
    if (!agentId || !hasQuery || shortQueryDeferred || !loader) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    void loader(agentId, 0, 60)
      .then((res) => {
        if (cancelled || seq !== inspectorSeqRef.current || activeKeyRef.current !== contextKey) return;
        setLoadedSnippets(res.snippets);
        setLoadedTotal(res.totalMatches);
        setHasMore(res.hasMore);
        setLoadError(null);
      })
      .catch((error) => {
        if (cancelled || seq !== inspectorSeqRef.current || activeKeyRef.current !== contextKey) return;
        setLoadedSnippets(null);
        setLoadError(error instanceof Error ? error.message : "加载全部命中片段失败");
      })
      .finally(() => {
        if (!cancelled && seq === inspectorSeqRef.current && activeKeyRef.current === contextKey) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [agentId, query, hasQuery, shortQueryDeferred, committedGeneration, reloadNonce, contextKey, hasLoadMatches]);

  async function handleLoadMore() {
    if (!agentId || !onLoadMatches || loadingMore || loading) return;
    const expectedKey = activeKeyRef.current;
    const seq = ++inspectorSeqRef.current;
    const current = loadedSnippets ?? [];
    setLoadingMore(true);
    try {
      const next = await onLoadMatches(agentId, current.length, 60);
      if (seq !== inspectorSeqRef.current || activeKeyRef.current !== expectedKey) return;
      const seenIds = new Set(current.map((item) => item.id));
      const merged = [...current, ...next.snippets.filter((item) => !seenIds.has(item.id))];
      setLoadedSnippets(merged);
      setLoadedTotal(next.totalMatches);
      setHasMore(next.hasMore);
    } catch {
      if (seq === inspectorSeqRef.current && activeKeyRef.current === expectedKey) {
        toast.error("加载更多命中失败，请重试。");
      }
    } finally {
      if (seq === inspectorSeqRef.current && activeKeyRef.current === expectedKey) {
        setLoadingMore(false);
      }
    }
  }

  async function handleCopyText(text: string) {
    try {
      await copyText(text);
      toast.show("已复制命中内容", { variant: "success" });
    } catch {
      toast.error("复制失败");
    }
  }

  if (!hit) {
    return (
      <View
        testID="full-search-inspector-empty"
        style={[styles.inspectorEmpty, { backgroundColor: colors.surface0 }]}
      >
        <Icon name="PanelRight" size={26} color={colors.foregroundMuted} />
        <Text style={[styles.inspectorTitle, { color: colors.foreground, fontSize: 14 }]}>
          选择左侧对话查看命中详情
        </Text>
        <Text style={[styles.inspectorMetaText, { color: colors.foregroundMuted, textAlign: "center" }]}>
          左侧专注快速扫视对话列表，右侧集中展示完整元信息与按来源分类的全部命中片段。
        </Text>
      </View>
    );
  }

  const allSnippets = orderSnippetsContentFirst(loadedSnippets ?? hit.snippets);
  const displayTotal = loadedTotal ?? hit.totalMatches;

  const scopeCounts = new Map<SearchScope, number>();
  for (const s of allSnippets) {
    scopeCounts.set(s.scope, (scopeCounts.get(s.scope) ?? 0) + 1);
  }
  const visibleScopes = ALL_SEARCH_SCOPES.filter((sc) => (scopeCounts.get(sc) ?? 0) > 0);
  const filteredSnippets =
    scopeTab === "all" ? allSnippets : allSnippets.filter((s) => s.scope === scopeTab);

  const providerLabel = hit.model ? `${hit.provider} · ${hit.model}` : hit.provider;

  return (
    <View
      testID="full-search-inspector"
      style={[styles.inspectorRoot, { backgroundColor: colors.surface0 }]}
    >
      {/* Inspector Sticky Header */}
      <View style={[styles.inspectorHeader, { borderBottomColor: palette.subtleDivider }]}>
        <View style={styles.inspectorTitleRow}>
          <View style={styles.inspectorTitleBlock}>
            <View style={styles.inspectorTitleLine}>
              <View style={[styles.statusDot, { backgroundColor: statusColor(hit.status, colors) }]} />
              <HighlightedText
                text={hit.title}
                ranges={hit.titleRanges}
                palette={palette}
                selectable
                style={[styles.inspectorTitle, { color: colors.foreground }]}
              />
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <View style={[styles.microBadge, { backgroundColor: colors.surface2 }]}>
                <Text style={[styles.microBadgeText, { color: colors.foregroundMuted }]}>
                  {STATUS_LABELS[hit.status]}
                </Text>
              </View>
              {lastOpened ? (
                <View style={[styles.microBadge, { backgroundColor: palette.activeChipBg }]}>
                  <Icon name="Eye" size={10} color={palette.activeChipFg} />
                  <Text style={[styles.microBadgeText, { color: palette.activeChipFg }]}>上次查看</Text>
                </View>
              ) : null}
              {hit.archived ? (
                <View style={[styles.microBadge, { backgroundColor: colors.surface2 }]}>
                  <Icon name="Archive" size={10} color={colors.foregroundMuted} />
                  <Text style={[styles.microBadgeText, { color: colors.foregroundMuted }]}>已归档</Text>
                </View>
              ) : null}
              {hit.background ? (
                <View style={[styles.microBadge, { backgroundColor: colors.surface2 }]}>
                  <Text style={[styles.microBadgeText, { color: colors.foregroundMuted }]}>后台</Text>
                </View>
              ) : null}
              {hit.contentIndexed ? null : (
                <View style={[styles.microBadge, { backgroundColor: colors.surface2 }]}>
                  <Text style={[styles.microBadgeText, { color: colors.statusWarning }]}>正文索引中…</Text>
                </View>
              )}
            </View>
          </View>

          <View style={styles.inspectorActions}>
            {canOpenWorkspace && hit.workspaceId && !hit.archived && onOpenWorkspace ? (
              <Pressable
                testID="full-search-inspector-open-workspace"
                accessibilityRole="button"
                accessibilityLabel={`打开工作区：${hit.workspaceName ?? hit.workspaceId}`}
                onPress={() => onOpenWorkspace(hit.workspaceId!)}
                style={({ pressed }) => [
                  styles.ghostBtn,
                  { backgroundColor: pressed ? colors.surface2 : colors.surface1 },
                ]}
              >
                <Icon name="ExternalLink" size={12} color={colors.foregroundMuted} />
                <Text style={[styles.ghostBtnText, { color: colors.foreground }]}>工作区</Text>
              </Pressable>
            ) : null}
            {canOpenAgent ? (
              <Pressable
                testID="full-search-inspector-open-agent"
                accessibilityRole="button"
                accessibilityLabel={`跳转对话：${hit.title}`}
                onPress={() => onOpenAgent(hit.agentId)}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  { backgroundColor: colors.accent, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                <Icon name="ArrowUpRight" size={13} color={colors.accentForeground} />
                <Text style={[styles.primaryBtnText, { color: colors.accentForeground }]}>打开对话</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Quiet Structured Metadata Strip */}
        <View style={styles.inspectorMetaStrip}>
          {hit.workspaceName ? (
            <View style={styles.inspectorMetaItem}>
              <Icon name="Layers" size={12} color={colors.foregroundMuted} />
              <HighlightedText
                text={
                  hit.projectName && hit.projectName !== hit.workspaceName
                    ? `${hit.workspaceName} (${hit.projectName})`
                    : hit.workspaceName
                }
                ranges={hit.workspaceRanges}
                palette={palette}
                numberOfLines={1}
                style={[styles.inspectorMetaText, { color: colors.foreground }]}
              />
            </View>
          ) : null}
          {hit.branch ? (
            <View style={styles.inspectorMetaItem}>
              <Icon name="GitBranch" size={12} color={colors.foregroundMuted} />
              <HighlightedText
                text={hit.branch}
                ranges={hit.branchRanges}
                palette={palette}
                numberOfLines={1}
                style={[styles.contextMono, { color: colors.foreground }]}
              />
            </View>
          ) : null}
          <View style={styles.inspectorMetaItem}>
            <ProviderIcon
              provider={hit.provider}
              hostId={hostId}
              size={13}
              color={colors.foregroundMuted}
            />
            <Text style={[styles.inspectorMetaText, { color: colors.foregroundMuted }]} numberOfLines={1}>
              {providerLabel}
            </Text>
          </View>
          <View style={styles.inspectorMetaItem}>
            <Icon name="Folder" size={12} color={colors.foregroundMuted} />
            <Text style={[styles.inspectorMetaText, { color: colors.foregroundMuted }]} numberOfLines={1}>
              {shortenPath(hit.cwd)}
            </Text>
          </View>
          <View style={styles.inspectorMetaItem}>
            <Icon name="Clock" size={12} color={colors.foregroundMuted} />
            <Text style={[styles.inspectorMetaText, { color: colors.foregroundMuted }]}>
              活跃 {formatRelativeTime(hit.lastActivityAt)} · 创建 {formatShortDate(hit.createdAt)}
            </Text>
          </View>
        </View>

        {/* Per-conversation Match Source Tabs */}
        {hasQuery && allSnippets.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.scopeTabBar}>
              <Pressable
                testID="full-search-inspector-tab-all"
                accessibilityRole="button"
                onPress={() => setScopeTab("all")}
                style={[
                  styles.scopeTab,
                  { backgroundColor: scopeTab === "all" ? palette.activeChipBg : colors.surface1 },
                ]}
              >
                <Text
                  style={[
                    styles.scopeTabText,
                    { color: scopeTab === "all" ? palette.activeChipFg : colors.foregroundMuted },
                  ]}
                >
                  全部命中 ({displayTotal})
                </Text>
              </Pressable>
              {visibleScopes.map((sc) => {
                const tone = resolveScopeVisual(sc, colors);
                const active = scopeTab === sc;
                const count = scopeCounts.get(sc) ?? 0;
                return (
                  <Pressable
                    key={sc}
                    testID={`full-search-inspector-tab-${sc}`}
                    accessibilityRole="button"
                    onPress={() => setScopeTab(sc)}
                    style={[
                      styles.scopeTab,
                      { backgroundColor: active ? tone.badgeBg : colors.surface1 },
                    ]}
                  >
                    <Icon
                      name={tone.icon}
                      size={11}
                      color={active ? tone.badgeFg : colors.foregroundMuted}
                    />
                    <Text
                      style={[
                        styles.scopeTabText,
                        { color: active ? tone.badgeFg : colors.foregroundMuted },
                      ]}
                    >
                      {tone.fullLabel} ({count})
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>
        ) : null}
      </View>

      {/* Inspector Scrollable Match Stream */}
      <ScrollView style={styles.inspectorScroll} contentContainerStyle={styles.inspectorBody}>
        {hasQuery ? null : (
          <View style={[styles.overviewCard, { backgroundColor: colors.surface1 }]}>
            <Text style={[styles.snippetBlockLabel, { color: colors.foreground }]}>对话概览</Text>
            <View style={styles.overviewRow}>
              <Text style={[styles.inspectorMetaText, { color: colors.foregroundMuted }]}>会话 ID</Text>
              <Text style={[styles.contextMono, { color: colors.foreground }]} selectable>
                {hit.agentId}
              </Text>
            </View>
            <View style={styles.overviewRow}>
              <Text style={[styles.inspectorMetaText, { color: colors.foregroundMuted }]}>目录路径</Text>
              <Text style={[styles.contextMono, { color: colors.foreground }]} selectable>
                {hit.cwd}
              </Text>
            </View>
            <View style={styles.overviewRow}>
              <Text style={[styles.inspectorMetaText, { color: colors.foregroundMuted }]}>最近活跃</Text>
              <Text style={[styles.inspectorMetaText, { color: colors.foreground }]}>
                {formatShortDate(hit.lastActivityAt)}
              </Text>
            </View>
            <Text style={[styles.inspectorMetaText, { color: colors.foregroundMuted, marginTop: 4 }]}>
              在顶部输入关键词或语法条件后，这里会按来源展示该对话中的全部上下文命中片段。
            </Text>
          </View>
        )}

        {hasQuery && loadError ? (
          <View
            testID="full-search-inspector-error"
            style={[
              styles.overviewCard,
              {
                backgroundColor: colors.surface1,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              },
            ]}
          >
            <Text style={[styles.inspectorMetaText, { color: colors.statusDanger, flex: 1 }]}>
              完整命中加载失败（当前仅显示预览片段）：{loadError}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="重试加载命中详情"
              onPress={() => setReloadNonce((n) => n + 1)}
              style={[styles.ghostBtn, { backgroundColor: colors.surface0 }]}
            >
              <Text style={[styles.ghostBtnText, { color: colors.foreground }]}>重试</Text>
            </Pressable>
          </View>
        ) : null}

        {hasQuery && loading && allSnippets.length === 0 ? (
          <Text style={[styles.inspectorMetaText, { color: colors.foregroundMuted }]}>
            正在加载全部命中片段…
          </Text>
        ) : null}

        {hasQuery && !loading && filteredSnippets.length === 0 ? (
          <Text style={[styles.inspectorMetaText, { color: colors.foregroundMuted }]}>
            当前来源下没有额外片段（标题、分支或工作区已内联高亮）。
          </Text>
        ) : null}

        {hasQuery && filteredSnippets.length > 0
          ? filteredSnippets.map((snippet) => {
              const tone = resolveScopeVisual(snippet.scope, colors);
              return (
                <View
                  key={snippet.id}
                  style={[
                    styles.snippetBlock,
                    {
                      backgroundColor: colors.surface1,
                      borderLeftColor: tone.railColor,
                    },
                  ]}
                >
                  <View style={styles.snippetBlockHeader}>
                    <View style={styles.snippetBlockMeta}>
                      <Icon name={tone.icon} size={12} color={tone.badgeFg} />
                      <Text style={[styles.snippetBlockLabel, { color: tone.badgeFg }]}>
                        {snippet.label}
                      </Text>
                      {snippet.seq === null ? null : (
                        <Text style={[styles.quietTime, { color: colors.foregroundMuted }]}>
                          #{snippet.seq}
                        </Text>
                      )}
                      {snippet.timestamp ? (
                        <Text style={[styles.quietTime, { color: colors.foregroundMuted }]}>
                          · {formatShortDate(snippet.timestamp)}
                        </Text>
                      ) : null}
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`复制片段：${snippet.label}`}
                      onPress={() => {
                        void handleCopyText(snippet.text);
                      }}
                      style={({ pressed }) => [
                        styles.snippetCopyBtn,
                        { backgroundColor: pressed ? colors.surface2 : "transparent" },
                      ]}
                    >
                      <Icon name="Copy" size={11} color={colors.foregroundMuted} />
                      <Text style={[styles.quietTime, { color: colors.foregroundMuted }]}>复制</Text>
                    </Pressable>
                  </View>

                  <HighlightedText
                    text={snippet.text}
                    ranges={snippet.ranges}
                    palette={palette}
                    selectable
                    style={[
                      styles.snippetBlockText,
                      tone.monospace ? styles.snippetBlockMono : {},
                      { color: colors.foreground },
                    ]}
                  />
                </View>
              );
            })
          : null}

        {hasMore ? (
          <Pressable
            testID="full-search-inspector-load-more"
            accessibilityRole="button"
            disabled={loadingMore}
            onPress={() => {
              void handleLoadMore();
            }}
            style={({ pressed }) => [
              styles.ghostBtn,
              {
                alignSelf: "center",
                backgroundColor: pressed ? colors.surface2 : colors.surface1,
              },
            ]}
          >
            <Icon name="ChevronDown" size={13} color={colors.foregroundMuted} />
            <Text style={[styles.ghostBtnText, { color: colors.foreground }]}>
              {loadingMore ? "加载中…" : `加载更多命中（已显示 ${allSnippets.length} / ${displayTotal}）`}
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}

// ============================================================================
// 3. Compact Single-Column Layered Card
// ============================================================================

export interface ConversationResultCardProps {
  hit: ConversationSearchHit;
  theme: Theme;
  hostId?: string;
  compact: boolean;
  committedGeneration?: number;
  lastOpened?: boolean;
  canOpenAgent: boolean;
  canOpenWorkspace: boolean;
  onOpenAgent: (agentId: string) => void;
  onOpenWorkspace?: (workspaceId: string) => void;
  onLoadAllMatches?: (agentId: string, offset: number, limit: number) => Promise<{
    totalMatches: number;
    snippets: SearchSnippet[];
    hasMore: boolean;
  }>;
}

export function ConversationResultCard({
  hit,
  theme,
  hostId,
  committedGeneration = 0,
  lastOpened = false,
  canOpenAgent,
  canOpenWorkspace,
  onOpenAgent,
  onOpenWorkspace,
  onLoadAllMatches,
}: ConversationResultCardProps) {
  const { colors } = theme;
  const palette = useMemo(() => resolveSearchPalette(colors), [colors]);
  const toast = useToast();
  const [expandedSnippets, setExpandedSnippets] = useState<SearchSnippet[] | null>(null);
  const [expandedHasMore, setExpandedHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const cardContextKey = `${hit.agentId}\0${committedGeneration}`;
  const expandSeqRef = useRef(0);
  const activeCardKeyRef = useRef(cardContextKey);
  activeCardKeyRef.current = cardContextKey;

  useEffect(() => {
    expandSeqRef.current++;
    setExpandedSnippets(null);
    setExpandedHasMore(false);
    setLoadingMore(false);
  }, [hit.agentId, hit.snippets, committedGeneration]);

  const visibleSnippets = expandedSnippets ?? hit.snippets;
  const remainingCount = Math.max(0, hit.totalMatches - hit.snippets.length);

  async function handleToggleExpand(event?: GestureResponderEvent) {
    event?.stopPropagation?.();
    if (expandedSnippets) {
      expandSeqRef.current++;
      setExpandedSnippets(null);
      setExpandedHasMore(false);
      return;
    }
    if (!onLoadAllMatches) return;
    const expectedKey = activeCardKeyRef.current;
    const seq = ++expandSeqRef.current;
    setLoadingMore(true);
    try {
      const loaded = await onLoadAllMatches(hit.agentId, 0, 60);
      if (seq !== expandSeqRef.current || activeCardKeyRef.current !== expectedKey) return;
      setExpandedSnippets(loaded.snippets);
      setExpandedHasMore(loaded.hasMore);
    } catch {
      if (seq === expandSeqRef.current && activeCardKeyRef.current === expectedKey) {
        toast.error("加载更多命中片段失败，请重试。");
      }
    } finally {
      if (seq === expandSeqRef.current && activeCardKeyRef.current === expectedKey) {
        setLoadingMore(false);
      }
    }
  }

  async function handleLoadMoreCompact(event?: GestureResponderEvent) {
    event?.stopPropagation?.();
    if (!onLoadAllMatches || !expandedSnippets || !expandedHasMore || loadingMore) return;
    const expectedKey = activeCardKeyRef.current;
    const seq = ++expandSeqRef.current;
    const current = expandedSnippets;
    setLoadingMore(true);
    try {
      const next = await onLoadAllMatches(hit.agentId, current.length, 60);
      if (seq !== expandSeqRef.current || activeCardKeyRef.current !== expectedKey) return;
      const seen = new Set(current.map((s) => s.id));
      setExpandedSnippets([...current, ...next.snippets.filter((s) => !seen.has(s.id))]);
      setExpandedHasMore(next.hasMore);
    } catch {
      if (seq === expandSeqRef.current && activeCardKeyRef.current === expectedKey) {
        toast.error("加载更多命中片段失败，请重试。");
      }
    } finally {
      if (seq === expandSeqRef.current && activeCardKeyRef.current === expectedKey) {
        setLoadingMore(false);
      }
    }
  }

  async function handleCopySnippet(event?: GestureResponderEvent) {
    event?.stopPropagation?.();
    const primary = visibleSnippets[0]?.text || hit.title;
    try {
      await copyText(primary);
      toast.show("已复制命中内容", { variant: "success" });
    } catch {
      toast.error("复制失败");
    }
  }

  let expandLabel = `展开其余 ${remainingCount} 处`;
  if (loadingMore) expandLabel = "加载中…";
  else if (expandedSnippets) expandLabel = "收起";

  return (
    <Pressable
      testID={`full-search-result-${hit.agentId}`}
      accessibilityRole="button"
      accessibilityLabel={`打开对话：${hit.title}`}
      disabled={!canOpenAgent}
      onPress={() => onOpenAgent(hit.agentId)}
      style={({ pressed }) => [
        styles.compactCard,
        {
          backgroundColor: pressed ? colors.surface2 : colors.surface1,
          borderColor: lastOpened ? colors.accent : palette.subtleDivider,
        },
      ]}
    >
      {/* Tier 1: Status + Title (inline highlighted) + Time + Count */}
      <View style={styles.listHeaderRow}>
        <View style={styles.listTitleWrap}>
          <View style={[styles.statusDot, { backgroundColor: statusColor(hit.status, colors) }]} />
          <HighlightedText
            text={hit.title}
            ranges={hit.titleRanges}
            palette={palette}
            numberOfLines={2}
            style={[styles.listTitle, { color: colors.foreground, fontSize: 14 }]}
          />
        </View>
        <View style={styles.listHeaderRight}>
          {hit.totalMatches > 0 ? (
            <View style={[styles.countChip, { backgroundColor: palette.activeChipBg }]}>
              <Text style={[styles.countChipText, { color: palette.activeChipFg }]}>
                {hit.totalMatches} 处
              </Text>
            </View>
          ) : null}
          <Text style={[styles.quietTime, { color: colors.foregroundMuted }]}>
            {formatRelativeTime(hit.lastActivityAt)}
          </Text>
        </View>
      </View>

      {/* Tier 2: Quiet 1-line context */}
      <View style={styles.listContextRow}>
        <ProviderIcon provider={hit.provider} hostId={hostId} size={12} color={colors.foregroundMuted} />
        {hit.workspaceName ? (
          <HighlightedText
            text={hit.workspaceName}
            ranges={hit.workspaceRanges}
            palette={palette}
            numberOfLines={1}
            style={[styles.contextText, { color: colors.foregroundMuted }]}
          />
        ) : null}
        {hit.branch ? (
          <>
            <Text style={[styles.contextText, { color: colors.foregroundMuted }]}>·</Text>
            <HighlightedText
              text={hit.branch}
              ranges={hit.branchRanges}
              palette={palette}
              numberOfLines={1}
              style={[styles.contextMono, { color: colors.foregroundMuted }]}
            />
          </>
        ) : null}
        {lastOpened ? (
          <View
            testID={`full-search-last-opened-${hit.agentId}`}
            style={[styles.microBadge, { backgroundColor: palette.activeChipBg }]}
          >
            <Text style={[styles.microBadgeText, { color: palette.activeChipFg }]}>上次查看</Text>
          </View>
        ) : null}
        {hit.archived ? (
          <View style={[styles.microBadge, { backgroundColor: colors.surface2 }]}>
            <Text style={[styles.microBadgeText, { color: colors.foregroundMuted }]}>已归档</Text>
          </View>
        ) : null}
      </View>

      {/* Tier 3: Clean Left-Rail Snippets (No nested heavy borders!) */}
      {visibleSnippets.length > 0 ? (
        <View style={styles.compactSnippets}>
          {visibleSnippets.map((snippet) => {
            const tone = resolveScopeVisual(snippet.scope, colors);
            return (
              <View
                key={snippet.id}
                style={[styles.compactSnippetItem, { borderLeftColor: tone.railColor }]}
              >
                <View style={styles.snippetBlockHeader}>
                  <Text style={[styles.microBadgeText, { color: tone.badgeFg }]}>
                    {snippet.label}
                  </Text>
                  {snippet.timestamp ? (
                    <Text style={[styles.quietTime, { color: colors.foregroundMuted }]}>
                      {formatShortDate(snippet.timestamp)}
                    </Text>
                  ) : null}
                </View>
                <HighlightedText
                  text={snippet.text}
                  ranges={snippet.ranges}
                  palette={palette}
                  numberOfLines={expandedSnippets ? undefined : 3}
                  style={[
                    styles.listSnippetText,
                    tone.monospace ? styles.monoSnippet : {},
                    { color: colors.foreground },
                  ]}
                />
              </View>
            );
          })}
        </View>
      ) : null}

      {/* Quiet Secondary Footer */}
      <View style={styles.compactFooter}>
        <View style={styles.compactActionRow}>
          {hit.hasMoreSnippets && onLoadAllMatches ? (
            <Pressable
              testID={`full-search-expand-${hit.agentId}`}
              accessibilityRole="button"
              accessibilityLabel={expandedSnippets ? "收起更多命中" : `展开其余 ${remainingCount} 处命中`}
              disabled={loadingMore}
              onPress={(e) => {
                void handleToggleExpand(e);
              }}
              style={({ pressed }) => [
                styles.compactActionBtn,
                { backgroundColor: pressed ? colors.surface2 : colors.surface0 },
              ]}
            >
              <Icon
                name={expandedSnippets ? "ChevronUp" : "ChevronDown"}
                size={12}
                color={colors.foregroundMuted}
              />
              <Text style={[styles.quietTime, { color: colors.foreground, fontWeight: "500" }]}>
                {expandLabel}
              </Text>
            </Pressable>
          ) : null}
          {expandedSnippets && expandedHasMore && onLoadAllMatches ? (
            <Pressable
              testID={`full-search-expand-more-${hit.agentId}`}
              accessibilityRole="button"
              accessibilityLabel="继续加载更多命中片段"
              disabled={loadingMore}
              onPress={(e) => {
                void handleLoadMoreCompact(e);
              }}
              style={({ pressed }) => [
                styles.compactActionBtn,
                { backgroundColor: pressed ? colors.surface2 : colors.surface0 },
              ]}
            >
              <Text style={[styles.quietTime, { color: palette.activeChipFg, fontWeight: "500" }]}>
                继续加载
              </Text>
            </Pressable>
          ) : null}
          {hit.contentIndexed ? null : (
            <Text style={[styles.quietTime, { color: colors.statusWarning }]}>正文索引中…</Text>
          )}
        </View>

        <View style={styles.compactActionRow}>
          {visibleSnippets.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="复制命中片段"
              onPress={(e) => {
                void handleCopySnippet(e);
              }}
              style={({ pressed }) => [
                styles.compactActionBtn,
                { backgroundColor: pressed ? colors.surface2 : "transparent" },
              ]}
            >
              <Icon name="Copy" size={12} color={colors.foregroundMuted} />
              <Text style={[styles.quietTime, { color: colors.foregroundMuted }]}>复制</Text>
            </Pressable>
          ) : null}
          {canOpenWorkspace && hit.workspaceId && !hit.archived && onOpenWorkspace ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`打开工作区：${hit.workspaceName ?? hit.workspaceId}`}
              onPress={(e) => {
                e?.stopPropagation?.();
                onOpenWorkspace(hit.workspaceId!);
              }}
              style={({ pressed }) => [
                styles.compactActionBtn,
                { backgroundColor: pressed ? colors.surface2 : "transparent" },
              ]}
            >
              <Icon name="ExternalLink" size={12} color={colors.foregroundMuted} />
              <Text style={[styles.quietTime, { color: colors.foregroundMuted }]}>工作区</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}
