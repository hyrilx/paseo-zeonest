import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { AgentStatus, ConversationSearchHit, SearchSnippet } from "../shared/contracts";
import {
  formatRelativeTime,
  formatShortDate,
  shortenPath,
  splitHighlightedText,
  STATUS_LABELS,
} from "./format";

export interface ConversationResultCardProps {
  hit: ConversationSearchHit;
  theme: PluginHostProps["theme"];
  compact: boolean;
  lastOpened?: boolean;
  canOpenAgent: boolean;
  canOpenWorkspace: boolean;
  onOpenAgent: (agentId: string) => void;
  onOpenWorkspace?: (workspaceId: string) => void;
  onLoadAllMatches?: (agentId: string) => Promise<SearchSnippet[]>;
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 8,
  },
  cardCompact: {
    paddingHorizontal: 11,
    paddingVertical: 10,
    gap: 7,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
  },
  titleWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  title: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
    flexShrink: 1,
  },
  badgeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
  },
  pillText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "500",
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    maxWidth: "100%",
  },
  metaText: {
    fontSize: 12,
    lineHeight: 16,
    flexShrink: 1,
  },
  monoText: {
    fontFamily: "monospace",
    fontSize: 11,
    lineHeight: 15,
  },
  snippetsBox: {
    gap: 6,
    marginTop: 2,
  },
  snippetRow: {
    borderRadius: 7,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 4,
  },
  snippetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  snippetLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "600",
  },
  snippetTime: {
    fontSize: 11,
    lineHeight: 14,
  },
  snippetText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  footerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 4,
  },
  timeMeta: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 10,
    flexShrink: 1,
  },
  actionsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
  },
  actionLabel: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: "500",
  },
});

function statusColor(status: AgentStatus, colors: PluginHostProps["theme"]["colors"]): string {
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

function SnippetLine({
  snippet,
  theme,
}: {
  snippet: SearchSnippet;
  theme: PluginHostProps["theme"];
}) {
  const { colors } = theme;
  const segments = splitHighlightedText(snippet.text, snippet.ranges);

  return (
    <View
      style={[
        styles.snippetRow,
        {
          backgroundColor: colors.surface0,
          borderColor: colors.border,
        },
      ]}
    >
      <View style={styles.snippetHeader}>
        <Text style={[styles.snippetLabel, { color: colors.accent }]}>{snippet.label}</Text>
        {snippet.timestamp ? (
          <Text style={[styles.snippetTime, { color: colors.foregroundMuted }]}>
            {formatShortDate(snippet.timestamp)}
          </Text>
        ) : null}
      </View>
      <Text style={[styles.snippetText, { color: colors.foreground }]} selectable>
        {segments.map((seg, idx) =>
          seg.highlighted ? (
            <Text
              key={idx}
              style={{
                backgroundColor: colors.accent,
                color: colors.accentForeground,
                fontWeight: "700",
              }}
            >
              {seg.text}
            </Text>
          ) : (
            <Text key={idx}>{seg.text}</Text>
          ),
        )}
      </Text>
    </View>
  );
}

export function ConversationResultCard({
  hit,
  theme,
  compact,
  lastOpened = false,
  canOpenAgent,
  canOpenWorkspace,
  onOpenAgent,
  onOpenWorkspace,
  onLoadAllMatches,
}: ConversationResultCardProps) {
  const { colors } = theme;
  const toast = useToast();
  const [expandedSnippets, setExpandedSnippets] = useState<SearchSnippet[] | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    setExpandedSnippets(null);
  }, [hit.snippets]);

  const visibleSnippets = expandedSnippets ?? hit.snippets;
  const remainingCount = Math.max(0, hit.totalMatches - hit.snippets.length);

  async function handleToggleExpand() {
    if (expandedSnippets) {
      setExpandedSnippets(null);
      return;
    }
    if (!onLoadAllMatches) return;
    setLoadingMore(true);
    try {
      const loaded = await onLoadAllMatches(hit.agentId);
      setExpandedSnippets(loaded);
    } catch {
      toast.error("加载更多命中片段失败，请重试。");
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleCopySnippet() {
    const primary = visibleSnippets[0]?.text || hit.title;
    try {
      await copyText(primary);
      toast.show("已复制命中内容", { variant: "success" });
    } catch {
      toast.error("复制失败");
    }
  }

  const providerDisplay = hit.model ? `${hit.provider} / ${hit.model}` : hit.provider;
  let expandLabel = `展开其余 ${remainingCount} 处`;
  if (loadingMore) expandLabel = "加载中…";
  else if (expandedSnippets) expandLabel = "收起命中";

  return (
    <Pressable
      testID={`full-search-result-${hit.agentId}`}
      accessibilityRole="button"
      accessibilityLabel={`打开对话：${hit.title}`}
      disabled={!canOpenAgent}
      onPress={() => onOpenAgent(hit.agentId)}
      style={({ pressed }) => [
        styles.card,
        compact && styles.cardCompact,
        {
          backgroundColor: pressed ? colors.surface2 : colors.surface1,
          borderColor: lastOpened ? colors.accent : colors.border,
        },
      ]}
    >
      {/* Header: Status + Title + Badges */}
      <View style={styles.headerRow}>
        <View style={styles.titleWrap}>
          <View style={[styles.statusDot, { backgroundColor: statusColor(hit.status, colors) }]} />
          <Text style={[styles.title, { color: colors.foreground }]} numberOfLines={2}>
            {hit.title}
          </Text>
        </View>
        <View style={styles.badgeRow}>
          {lastOpened ? (
            <View
              testID={`full-search-last-opened-${hit.agentId}`}
              style={[styles.pill, { backgroundColor: colors.accent, borderColor: colors.accent }]}
            >
              <Icon name="Eye" size={11} color={colors.accentForeground} />
              <Text style={[styles.pillText, { color: colors.accentForeground, fontWeight: "600" }]}>
                上次查看
              </Text>
            </View>
          ) : null}
          {hit.archived ? (
            <View style={[styles.pill, { backgroundColor: colors.surface2, borderColor: colors.border }]}>
              <Icon name="Archive" size={11} color={colors.foregroundMuted} />
              <Text style={[styles.pillText, { color: colors.foregroundMuted }]}>已归档</Text>
            </View>
          ) : null}
          {hit.background ? (
            <View style={[styles.pill, { backgroundColor: colors.surface2, borderColor: colors.border }]}>
              <Text style={[styles.pillText, { color: colors.foregroundMuted }]}>后台</Text>
            </View>
          ) : null}
          {hit.totalMatches > 0 ? (
            <View style={[styles.pill, { backgroundColor: colors.surface0, borderColor: colors.accent }]}>
              <Text style={[styles.pillText, { color: colors.accent }]}>{hit.totalMatches} 处命中</Text>
            </View>
          ) : null}
        </View>
      </View>

      {/* Metadata Row: Workspace / Project / Branch / Path / Status / Provider */}
      <View style={styles.metaRow}>
        {hit.workspaceName ? (
          <View style={styles.metaItem}>
            <Icon name="Layers" size={12} color={colors.foregroundMuted} />
            <Text style={[styles.metaText, { color: colors.foreground }]} numberOfLines={1}>
              {hit.workspaceName}
            </Text>
          </View>
        ) : null}
        {hit.projectName && hit.projectName !== hit.workspaceName ? (
          <View style={styles.metaItem}>
            <Icon name="FolderKanban" size={12} color={colors.foregroundMuted} />
            <Text style={[styles.metaText, { color: colors.foregroundMuted }]} numberOfLines={1}>
              {hit.projectName}
            </Text>
          </View>
        ) : null}
        {hit.branch ? (
          <View style={[styles.pill, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
            <Icon name="GitBranch" size={11} color={colors.foregroundMuted} />
            <Text style={[styles.monoText, { color: colors.foreground }]} numberOfLines={1}>
              {hit.branch}
            </Text>
          </View>
        ) : null}
        <View style={styles.metaItem}>
          <Icon name="Folder" size={12} color={colors.foregroundMuted} />
          <Text style={[styles.metaText, { color: colors.foregroundMuted }]} numberOfLines={1}>
            {shortenPath(hit.cwd)}
          </Text>
        </View>
        <View style={styles.metaItem}>
          <Text style={[styles.metaText, { color: colors.foregroundMuted }]}>
            状态：{STATUS_LABELS[hit.status]}
          </Text>
        </View>
        <View style={styles.metaItem}>
          <Text style={[styles.metaText, { color: colors.foregroundMuted }]} numberOfLines={1}>
            {providerDisplay}
          </Text>
        </View>
      </View>

      {/* Matched Snippets */}
      {visibleSnippets.length > 0 ? (
        <View style={styles.snippetsBox}>
          {visibleSnippets.map((snippet) => (
            <SnippetLine key={snippet.id} snippet={snippet} theme={theme} />
          ))}
        </View>
      ) : null}

      {/* Footer: Timestamps + Secondary Actions */}
      <View style={styles.footerRow}>
        <View style={styles.timeMeta}>
          <Text style={[styles.snippetTime, { color: colors.foregroundMuted }]}>
            活跃 {formatRelativeTime(hit.lastActivityAt)} ({formatShortDate(hit.lastActivityAt)})
          </Text>
          <Text style={[styles.snippetTime, { color: colors.foregroundMuted }]}>
            创建 {formatShortDate(hit.createdAt)}
          </Text>
          {hit.contentIndexed ? null : (
            <Text style={[styles.snippetTime, { color: colors.statusWarning }]}>正文索引中…</Text>
          )}
        </View>

        <View style={styles.actionsRow}>
          {hit.hasMoreSnippets && onLoadAllMatches ? (
            <Pressable
              testID={`full-search-expand-${hit.agentId}`}
              accessibilityRole="button"
              accessibilityLabel={expandedSnippets ? "收起更多命中" : `展开其余 ${remainingCount} 处命中`}
              disabled={loadingMore}
              onPress={() => {
                void handleToggleExpand();
              }}
              style={({ pressed }) => [
                styles.actionBtn,
                {
                  borderColor: colors.border,
                  backgroundColor: pressed ? colors.surface2 : colors.surface0,
                },
              ]}
            >
              <Icon
                name={expandedSnippets ? "ChevronUp" : "ChevronDown"}
                size={12}
                color={colors.foregroundMuted}
              />
              <Text style={[styles.actionLabel, { color: colors.foreground }]}>
                {expandLabel}
              </Text>
            </Pressable>
          ) : null}

          {visibleSnippets.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="复制命中片段"
              onPress={() => {
                void handleCopySnippet();
              }}
              style={({ pressed }) => [
                styles.actionBtn,
                {
                  borderColor: colors.border,
                  backgroundColor: pressed ? colors.surface2 : colors.surface0,
                },
              ]}
            >
              <Icon name="Copy" size={12} color={colors.foregroundMuted} />
              <Text style={[styles.actionLabel, { color: colors.foreground }]}>复制</Text>
            </Pressable>
          ) : null}

          {canOpenWorkspace && hit.workspaceId && !hit.archived && onOpenWorkspace ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`打开工作区：${hit.workspaceName ?? hit.workspaceId}`}
              onPress={() => onOpenWorkspace(hit.workspaceId!)}
              style={({ pressed }) => [
                styles.actionBtn,
                {
                  borderColor: colors.border,
                  backgroundColor: pressed ? colors.surface2 : colors.surface0,
                },
              ]}
            >
              <Icon name="ExternalLink" size={12} color={colors.foregroundMuted} />
              <Text style={[styles.actionLabel, { color: colors.foreground }]}>工作区</Text>
            </Pressable>
          ) : null}

          {canOpenAgent ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`跳转对话：${hit.title}`}
              onPress={() => onOpenAgent(hit.agentId)}
              style={({ pressed }) => [
                styles.actionBtn,
                {
                  borderColor: colors.accent,
                  backgroundColor: colors.accent,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Icon name="ArrowUpRight" size={12} color={colors.accentForeground} />
              <Text style={[styles.actionLabel, { color: colors.accentForeground, fontWeight: "600" }]}>
                打开对话
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}
