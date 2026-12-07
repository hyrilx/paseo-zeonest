import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon, Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import type { CommitItem, CommitRef } from "../shared/contracts";
import { computeCommitGraph, type GraphRowLayout } from "../shared/graph-layout";
import { Badge, Button, Caption, Chip, Heading, PaneHead, SearchInput, formatRelativeTime, uiStyles, type Colors } from "./ui.tsx";

const LANE_WIDTH = 14;
const ROW_HEIGHT = 30;
const NODE_RADIUS = 4;

// Curated high-contrast branch lane palette (no violet/lavender)
function laneColor(colors: Colors, index: number): string {
  const palette = [
    colors.accent,
    "#0EA5E9",
    "#10B981",
    "#F59E0B",
    "#F43F5E",
    "#14B8A6",
    "#F97316",
  ];
  return palette[index % palette.length] ?? colors.accent;
}

function GraphCell({
  colors,
  layout,
  width,
}: {
  colors: Colors;
  layout: GraphRowLayout;
  width: number;
}) {
  const cx = (lane: number) => lane * LANE_WIDTH + LANE_WIDTH / 2;
  const midY = ROW_HEIGHT / 2;
  const nodeColor = laneColor(colors, layout.colorIndex);

  return (
    <View style={[local.graphCell, { width, height: ROW_HEIGHT }]} pointerEvents="none">
      {/* Upper vertical rails (incoming lanes from top to midpoint) */}
      {layout.incomingLanes.map((l) => (
        <View
          key={`in-${l.lane}`}
          style={{
            position: "absolute",
            left: cx(l.lane) - 1,
            top: 0,
            width: 2,
            height: midY,
            backgroundColor: laneColor(colors, l.colorIndex),
            opacity: 0.85,
          }}
        />
      ))}

      {/* Lower vertical rails (outgoing lanes from midpoint to bottom) */}
      {layout.outgoingLanes.map((l) => (
        <View
          key={`out-${l.lane}`}
          style={{
            position: "absolute",
            left: cx(l.lane) - 1,
            top: midY,
            width: 2,
            height: midY,
            backgroundColor: laneColor(colors, l.colorIndex),
            opacity: 0.85,
          }}
        />
      ))}

      {/* Branch / Merge horizontal elbow connectors */}
      {layout.edges.map((edge, idx) => {
        if (edge.fromLane === edge.toLane) return null;
        const leftX = Math.min(cx(edge.fromLane), cx(edge.toLane));
        const rightX = Math.max(cx(edge.fromLane), cx(edge.toLane));
        const edgeColor = laneColor(colors, edge.colorIndex);
        const y = edge.kind === "branch-in" ? midY - 1 : midY;
        return (
          <View
            key={`edge-${idx}`}
            style={{
              position: "absolute",
              left: leftX,
              top: y,
              width: Math.max(2, rightX - leftX),
              height: 2,
              backgroundColor: edgeColor,
              opacity: 0.8,
            }}
          />
        );
      })}

      {/* Commit Node */}
      <View
        style={{
          position: "absolute",
          left: cx(layout.lane) - (layout.isHead ? NODE_RADIUS + 2 : NODE_RADIUS),
          top: midY - (layout.isHead ? NODE_RADIUS + 2 : NODE_RADIUS),
          width: (layout.isHead ? NODE_RADIUS + 2 : NODE_RADIUS) * 2,
          height: (layout.isHead ? NODE_RADIUS + 2 : NODE_RADIUS) * 2,
          borderRadius: NODE_RADIUS + 3,
          backgroundColor: layout.isMerge ? colors.surface0 : nodeColor,
          borderWidth: layout.isHead || layout.isMerge ? 2 : 0,
          borderColor: layout.isHead ? colors.foreground : nodeColor,
        }}
      />
    </View>
  );
}

function RefPill({ colors, item }: { colors: Colors; item: CommitRef }) {
  const tone =
    item.kind === "head"
      ? "accent"
      : item.kind === "local"
        ? "success"
        : item.kind === "tag"
          ? "warning"
          : undefined;
  const icon =
    item.kind === "tag"
      ? "Tag"
      : item.kind === "remote"
        ? "Cloud"
        : "GitBranch";

  const color =
    tone === "accent"
      ? colors.accent
      : tone === "success"
        ? colors.statusSuccess
        : tone === "warning"
          ? colors.statusWarning
          : colors.foregroundMuted;

  return (
    <View style={[local.refPill, { borderColor: tone ? color : colors.border }]}>
      <View pointerEvents="none" style={[uiStyles.tint, { backgroundColor: color, opacity: tone ? 0.14 : 0.08 }]} />
      <Icon name={icon} size={10} color={color} />
      <Text numberOfLines={1} style={[uiStyles.mono, local.refText, { color }]}>
        {item.kind === "head" ? `HEAD → ${item.name}` : item.name}
      </Text>
    </View>
  );
}

export function CommitGraphDock({
  colors,
  height,
  collapsed,
  onToggleCollapse,
  compact,
  commits,
  hasMore,
  loading,
  error,
  selectedHash,
  onSelectCommit,
  allBranches,
  onToggleAllBranches,
  firstParent,
  onToggleFirstParent,
  search,
  onChangeSearch,
  onLoadMore,
  onRefresh,
  activeBranch,
}: {
  colors: Colors;
  height?: number;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  compact: boolean;
  commits: CommitItem[];
  hasMore: boolean;
  loading: boolean;
  error?: string;
  selectedHash?: string;
  onSelectCommit(commit: CommitItem): void;
  allBranches: boolean;
  onToggleAllBranches(): void;
  firstParent: boolean;
  onToggleFirstParent(): void;
  search: string;
  onChangeSearch(value: string): void;
  onLoadMore(): void;
  onRefresh(): void;
  activeBranch?: string;
}) {
  const graphLayouts = useMemo(() => computeCommitGraph(commits), [commits]);
  const graphWidth = useMemo(() => {
    const lanes = graphLayouts[0]?.laneCount ?? 1;
    return Math.max(24, lanes * LANE_WIDTH + 6);
  }, [graphLayouts]);

  return (
    <View style={[local.dock, !compact && height !== undefined ? { height: collapsed ? 36 : height } : local.fill, { backgroundColor: colors.surface0 }]}>
      <PaneHead colors={colors} bar>
        <View style={uiStyles.inline}>
          {onToggleCollapse && !compact ? (
            <Button
              colors={colors}
              small
              iconOnly
              icon={collapsed ? "ChevronUp" : "ChevronDown"}
              label={collapsed ? "展开提交图" : "折叠提交图"}
              onPress={onToggleCollapse}
            />
          ) : null}
          <Icon name="GitCommitHorizontal" size={14} color={colors.accent} />
          <Heading colors={colors}>提交图</Heading>
          <Badge colors={colors}>{commits.length}{hasMore ? "+" : ""}</Badge>
        </View>

        {!collapsed ? (
          <View style={[uiStyles.inline, local.filters]}>
            <Chip
              colors={colors}
              label={allBranches ? "全部分支" : activeBranch ? `当前 (${activeBranch})` : "当前分支"}
              icon="GitFork"
              active={allBranches}
              onPress={onToggleAllBranches}
            />
            {!compact ? (
              <Chip
                colors={colors}
                label="仅主线"
                active={firstParent}
                onPress={onToggleFirstParent}
              />
            ) : null}
            <View style={local.searchWrap}>
              <SearchInput
                colors={colors}
                value={search}
                onChange={onChangeSearch}
                placeholder="筛选提交说明…"
                label="筛选提交记录"
              />
            </View>
            <Button colors={colors} small iconOnly icon="RefreshCw" label="刷新提交图" onPress={onRefresh} />
          </View>
        ) : null}
      </PaneHead>

      {!collapsed ? (
        <ScrollView style={uiStyles.region} contentContainerStyle={local.list} nestedScrollEnabled>
          {loading && commits.length === 0 ? (
            <View style={local.empty}><Loading /></View>
          ) : error ? (
            <View style={local.empty}><Caption colors={colors} tone="danger">{error}</Caption></View>
          ) : commits.length === 0 ? (
            <View style={local.empty}>
              <Caption colors={colors}>
                {search ? "没有匹配的提交记录。" : "当前仓库还没有提交记录。"}
              </Caption>
            </View>
          ) : (
            <>
              {commits.map((commit, idx) => {
                const rowLayout = graphLayouts[idx]!;
                const selected = selectedHash === commit.hash;
                return (
                  <Pressable
                    key={commit.hash}
                    accessibilityRole="button"
                    accessibilityLabel={`提交 ${commit.shortHash}: ${commit.subject}`}
                    accessibilityState={{ selected }}
                    onPress={() => onSelectCommit(commit)}
                    style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                      local.row,
                      {
                        borderBottomColor: colors.border,
                        backgroundColor: selected
                          ? colors.surface2
                          : pressed || hovered
                            ? colors.surface1
                            : "transparent",
                      },
                    ]}
                  >
                    {selected ? (
                      <View pointerEvents="none" style={[local.selectedBar, { backgroundColor: colors.accent }]} />
                    ) : null}

                    <GraphCell colors={colors} layout={rowLayout} width={graphWidth} />

                    <View style={local.subjectCol}>
                      {commit.refs.slice(0, 3).map((ref) => (
                        <RefPill key={`${ref.kind}:${ref.name}`} colors={colors} item={ref} />
                      ))}
                      {commit.refs.length > 3 ? (
                        <Badge colors={colors}>+{commit.refs.length - 3}</Badge>
                      ) : null}
                      <Text
                        numberOfLines={1}
                        style={[
                          uiStyles.label,
                          local.subject,
                          {
                            color: colors.foreground,
                            fontWeight: rowLayout.isHead || selected ? "700" : "400",
                          },
                        ]}
                      >
                        {commit.subject || "(无提交说明)"}
                      </Text>
                    </View>

                    {!compact ? (
                      <Text numberOfLines={1} style={[local.author, { color: colors.foregroundMuted }]}>
                        {commit.authorName}
                      </Text>
                    ) : null}

                    <Text numberOfLines={1} style={[local.time, uiStyles.tabular, { color: colors.foregroundMuted }]}>
                      {formatRelativeTime(commit.authorDate)}
                    </Text>

                    <Text numberOfLines={1} style={[uiStyles.mono, uiStyles.tabular, local.hash, { color: colors.foregroundMuted }]}>
                      {commit.shortHash}
                    </Text>
                  </Pressable>
                );
              })}

              {hasMore ? (
                <View style={local.moreWrap}>
                  <Button colors={colors} small label={loading ? "加载中…" : "加载更多提交"} disabled={loading} onPress={onLoadMore} />
                </View>
              ) : null}
            </>
          )}
        </ScrollView>
      ) : null}
    </View>
  );
}

const local = StyleSheet.create({
  dock: { minHeight: 36, minWidth: 0, flexShrink: 0 },
  fill: { flex: 1, minHeight: 0 },
  filters: { flex: 1, justifyContent: "flex-end" },
  searchWrap: { width: 170, maxWidth: "40%", minWidth: 100 },
  list: { paddingBottom: 12 },
  empty: { padding: 18, alignItems: "center", justifyContent: "center" },
  row: {
    height: ROW_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    position: "relative",
  },
  selectedBar: { position: "absolute", left: 0, top: 0, bottom: 0, width: 3 },
  graphCell: { position: "relative", flexShrink: 0 },
  subjectCol: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 5, overflow: "hidden" },
  subject: { flex: 1, minWidth: 0, fontSize: 12.5 },
  refPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 5,
    height: 18,
    flexShrink: 0,
    maxWidth: 150,
    overflow: "hidden",
  },
  refText: { fontSize: 10.5, fontWeight: "700", lineHeight: 13 },
  author: { width: 100, fontSize: 11.5, textAlign: "right", flexShrink: 0 },
  time: { width: 64, fontSize: 11.5, textAlign: "right", flexShrink: 0 },
  hash: { width: 60, fontSize: 11.5, textAlign: "right", flexShrink: 0 },
  moreWrap: { padding: 8, alignItems: "center" },
});
