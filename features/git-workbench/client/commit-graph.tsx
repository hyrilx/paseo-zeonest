import { memo, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon, Loading, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { BranchList, CommitItem, CommitRef, GitConsoleEntry } from "../shared/contracts";
import { computeCommitGraph, type GraphRowLayout } from "../shared/graph-layout";
import { GitConsolePane } from "./console-pane.tsx";
import { Badge, Button, Caption, Chip, PaneHead, SearchInput, Tab, Tabs, formatRelativeTime, uiStyles, type Colors } from "./ui.tsx";

export type DockTab = "graph" | "console";

export interface LogFilters {
  /** "" = all branches, "HEAD" = current branch, or specific branch/ref name */
  branch: string;
  search: string;
  author: string;
  path: string;
  commit: string;
  firstParent: boolean;
}

const ROW_HEIGHT = 30;
const NODE_RADIUS = 4;
const MAX_VISIBLE_LANES_WIDE = 10;
const MAX_VISIBLE_LANES_COMPACT = 5;

function computeGraphMetrics(rawLaneCount: number, compact: boolean) {
  const maxVisibleLanes = compact ? MAX_VISIBLE_LANES_COMPACT : MAX_VISIBLE_LANES_WIDE;
  const visibleLanes = Math.max(1, Math.min(rawLaneCount, maxVisibleLanes));
  const laneWidth = visibleLanes <= 6 ? 14 : visibleLanes <= 8 ? 12 : 10;
  const overflowed = rawLaneCount > maxVisibleLanes;
  const width = Math.max(24, visibleLanes * laneWidth + (overflowed ? 10 : 6));
  return { maxVisibleLanes, laneWidth, width, overflowed };
}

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

const GraphCell = memo(function GraphCell({
  colors,
  layout,
  width,
  laneWidth,
  maxVisibleLanes,
  overflowed,
}: {
  colors: Colors;
  layout: GraphRowLayout;
  width: number;
  laneWidth: number;
  maxVisibleLanes: number;
  overflowed: boolean;
}) {
  const clampLane = (lane: number) => Math.min(lane, maxVisibleLanes - 1);
  const cx = (lane: number) => clampLane(lane) * laneWidth + laneWidth / 2;
  const midY = ROW_HEIGHT / 2;
  const nodeColor = laneColor(colors, layout.colorIndex);
  const clampedNodeLane = clampLane(layout.lane);
  const nodeOverflowed = layout.lane >= maxVisibleLanes;
  const hasContinuingOwnRail = layout.outgoingLanes.some((l) => l.lane === layout.lane);

  // Deduplicate rails that collapse onto the rightmost overflow rail
  const seenIn = new Set<number>();
  const visibleIn: Array<{ lane: number; colorIndex: number }> = [];
  for (const l of layout.incomingLanes) {
    const mapped = clampLane(l.lane);
    if (seenIn.has(mapped)) continue;
    seenIn.add(mapped);
    visibleIn.push({ lane: mapped, colorIndex: l.colorIndex });
  }

  const seenOut = new Set<number>();
  const visibleOut: Array<{ lane: number; colorIndex: number }> = [];
  for (const l of layout.outgoingLanes) {
    const mapped = clampLane(l.lane);
    if (seenOut.has(mapped)) continue;
    seenOut.add(mapped);
    visibleOut.push({ lane: mapped, colorIndex: l.colorIndex });
  }

  return (
    <View
      style={[
        local.graphCell,
        { width, height: ROW_HEIGHT },
        overflowed && { borderRightWidth: 1, borderRightColor: colors.border },
      ]}
      pointerEvents="none"
    >
      {visibleIn.map((l) => (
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

      {visibleOut.map((l) => (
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

      {layout.hasExternalParent && !hasContinuingOwnRail ? (
        <View
          style={{
            position: "absolute",
            left: cx(clampedNodeLane) - 1,
            top: midY + NODE_RADIUS,
            width: 2,
            height: 7,
            backgroundColor: nodeColor,
            opacity: 0.35,
          }}
        />
      ) : null}

      {layout.edges.map((edge, idx) => {
        const from = clampLane(edge.fromLane);
        const to = clampLane(edge.toLane);
        if (from === to) return null;
        const leftX = Math.min(cx(from), cx(to));
        const rightX = Math.max(cx(from), cx(to));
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

      <View
        style={{
          position: "absolute",
          left: cx(clampedNodeLane) - (layout.isHead ? NODE_RADIUS + 2 : NODE_RADIUS),
          top: midY - (layout.isHead ? NODE_RADIUS + 2 : NODE_RADIUS),
          width: (layout.isHead ? NODE_RADIUS + 2 : NODE_RADIUS) * 2,
          height: (layout.isHead ? NODE_RADIUS + 2 : NODE_RADIUS) * 2,
          borderRadius: NODE_RADIUS + 3,
          backgroundColor: layout.isMerge || nodeOverflowed ? colors.surface0 : nodeColor,
          borderWidth: layout.isHead || layout.isMerge || nodeOverflowed ? 2 : 0,
          borderColor: layout.isHead ? colors.foreground : nodeColor,
        }}
      />
    </View>
  );
});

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

function FilterField({
  colors,
  icon,
  label,
  value,
  placeholder,
  onChange,
}: {
  colors: Colors;
  icon: string;
  label: string;
  value: string;
  placeholder: string;
  onChange(v: string): void;
}) {
  return (
    <View style={[local.filterBox, { borderColor: value.trim() ? colors.accent : colors.border, backgroundColor: colors.surface0 }]}>
      <Icon name={icon} size={12} color={value.trim() ? colors.accent : colors.foregroundMuted} />
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        autoCapitalize="none"
        autoCorrect={false}
        style={[local.filterInput, uiStyles.mono, { color: colors.foreground }]}
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`清空${label}`} onPress={() => onChange("")}>
          <Icon name="X" size={11} color={colors.foregroundMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

export const CommitGraphDock = memo(function CommitGraphDock({
  colors,
  height,
  collapsed,
  onToggleCollapse,
  compact,
  dockTab,
  onChangeDockTab,
  commits,
  hasMore,
  loading,
  error,
  selectedHash,
  onSelectCommit,
  filters,
  onChangeFilters,
  onResetFilters,
  branches,
  activeBranch,
  onLoadMore,
  onRefresh,
  consoleEntries,
  consoleBusy,
  onClearConsole,
  onRefreshConsole,
}: {
  colors: Colors;
  height?: number;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  compact: boolean;
  dockTab: DockTab;
  onChangeDockTab(tab: DockTab): void;
  commits: CommitItem[];
  hasMore: boolean;
  loading: boolean;
  error?: string;
  selectedHash?: string;
  onSelectCommit(commit: CommitItem): void;
  filters: LogFilters;
  onChangeFilters(patch: Partial<LogFilters>): void;
  onResetFilters(): void;
  branches?: BranchList;
  activeBranch?: string;
  onLoadMore(): void;
  onRefresh(): void;
  consoleEntries: GitConsoleEntry[];
  consoleBusy: boolean;
  onClearConsole(): void;
  onRefreshConsole(): void;
}) {
  const [filtersOpen, setFiltersOpen] = useState(false);

  const graphLayouts = useMemo(() => computeCommitGraph(commits), [commits]);
  const graphMetrics = useMemo(
    () => computeGraphMetrics(graphLayouts[0]?.laneCount ?? 1, compact),
    [graphLayouts, compact],
  );

  const activeAdvancedCount =
    (filters.branch ? 1 : 0) +
    (filters.author.trim() ? 1 : 0) +
    (filters.path.trim() ? 1 : 0) +
    (filters.commit.trim() ? 1 : 0) +
    (filters.firstParent ? 1 : 0);

  const showFilterStrip = filtersOpen || activeAdvancedCount > 0;
  const lastConsoleFailed = consoleEntries.length > 0 && !consoleEntries[consoleEntries.length - 1]!.ok;

  const branchLabel =
    filters.branch === ""
      ? "全部分支"
      : filters.branch === "HEAD"
        ? `当前 (${activeBranch ?? "HEAD"})`
        : filters.branch;

  const quickBranchOptions = useMemo(() => {
    const list: Array<{ label: string; value: string }> = [
      { label: "全部分支", value: "" },
      { label: activeBranch ? `当前 (${activeBranch})` : "当前分支", value: "HEAD" },
    ];
    for (const b of (branches?.local ?? []).slice(0, 6)) {
      if (b.name !== activeBranch) list.push({ label: b.name, value: b.name });
    }
    return list;
  }, [branches?.local, activeBranch]);

  return (
    <View
      style={[
        local.dock,
        !compact && height !== undefined ? { height: collapsed ? 36 : height } : local.fill,
        { backgroundColor: colors.surface0 },
      ]}
    >
      <PaneHead colors={colors} bar>
        <View style={uiStyles.inline}>
          {onToggleCollapse && !compact ? (
            <Button
              colors={colors}
              small
              iconOnly
              icon={collapsed ? "ChevronUp" : "ChevronDown"}
              label={collapsed ? "展开底部面板" : "折叠底部面板"}
              onPress={onToggleCollapse}
            />
          ) : null}
          <Tabs label="底部 Git 面板">
            <Tab
              colors={colors}
              icon="GitCommitHorizontal"
              label="提交图"
              count={commits.length || undefined}
              active={dockTab === "graph"}
              onPress={() => {
                onChangeDockTab("graph");
                if (collapsed && onToggleCollapse) onToggleCollapse();
              }}
            />
            <Tab
              colors={colors}
              icon="SquareTerminal"
              label="控制台"
              count={consoleEntries.length || undefined}
              active={dockTab === "console"}
              onPress={() => {
                onChangeDockTab("console");
                if (collapsed && onToggleCollapse) onToggleCollapse();
              }}
            />
          </Tabs>
          {lastConsoleFailed && dockTab !== "console" ? (
            <Badge colors={colors} tone="danger">错误</Badge>
          ) : null}
        </View>

        {!collapsed && dockTab === "graph" ? (
          <View style={[uiStyles.inline, local.filters]}>
            {!compact ? (
              <Chip
                colors={colors}
                label={branchLabel}
                icon="GitFork"
                active={filters.branch !== ""}
                onPress={() =>
                  onChangeFilters({
                    branch: filters.branch === "" ? "HEAD" : "",
                  })
                }
              />
            ) : null}
            <Button
              colors={colors}
              small
              icon="SlidersHorizontal"
              label={compact ? "" : "筛选"}
              iconOnly={compact}
              active={showFilterStrip}
              badge={activeAdvancedCount > 0 ? String(activeAdvancedCount) : undefined}
              onPress={() => setFiltersOpen((v) => !v)}
            />
            <View style={local.searchWrap}>
              <SearchInput
                colors={colors}
                value={filters.search}
                onChange={(search) => onChangeFilters({ search })}
                placeholder="筛选提交说明…"
                label="筛选提交说明"
              />
            </View>
            <Button colors={colors} small iconOnly icon="RefreshCw" label="刷新提交图" onPress={onRefresh} />
          </View>
        ) : null}
      </PaneHead>

      {!collapsed && dockTab === "console" ? (
        <GitConsolePane
          colors={colors}
          entries={consoleEntries}
          busy={consoleBusy}
          onClear={onClearConsole}
          onRefresh={onRefreshConsole}
        />
      ) : null}

      {!collapsed && dockTab === "graph" ? (
        <>
          {/* Multi-Dimensional Filter Bar: Branch / File or Dir / Author / Commit Hash / First-parent */}
          {showFilterStrip ? (
            <View style={[local.filterStrip, { borderBottomColor: colors.border, backgroundColor: colors.surface1 }]}>
              <View style={local.filterRow}>
                <FilterField
                  colors={colors}
                  icon="FileCode"
                  label="文件或目录路径"
                  value={filters.path}
                  placeholder="文件/目录，如 src/services"
                  onChange={(path) => onChangeFilters({ path })}
                />
                <FilterField
                  colors={colors}
                  icon="User"
                  label="作者"
                  value={filters.author}
                  placeholder="作者名或邮箱"
                  onChange={(author) => onChangeFilters({ author })}
                />
                <FilterField
                  colors={colors}
                  icon="Hash"
                  label="提交哈希"
                  value={filters.commit}
                  placeholder="提交 Hash"
                  onChange={(commit) => onChangeFilters({ commit })}
                />
                <FilterField
                  colors={colors}
                  icon="GitBranch"
                  label="指定分支或引用"
                  value={filters.branch === "HEAD" ? "" : filters.branch}
                  placeholder="分支 / Tag"
                  onChange={(branch) => onChangeFilters({ branch })}
                />
                <Chip
                  colors={colors}
                  label="仅主线"
                  active={filters.firstParent}
                  onPress={() => onChangeFilters({ firstParent: !filters.firstParent })}
                />
                {(activeAdvancedCount > 0 || filters.search) ? (
                  <Button colors={colors} small icon="RotateCcw" label="重置" onPress={onResetFilters} />
                ) : null}
              </View>
              {quickBranchOptions.length > 2 ? (
                <View style={local.quickBranches}>
                  <Caption colors={colors}>分支：</Caption>
                  {quickBranchOptions.map((opt) => (
                    <Chip
                      key={opt.value || "__all__"}
                      colors={colors}
                      label={opt.label}
                      active={filters.branch === opt.value}
                      onPress={() => onChangeFilters({ branch: opt.value })}
                    />
                  ))}
                </View>
              ) : null}
            </View>
          ) : null}

          <ScrollView style={uiStyles.region} contentContainerStyle={local.list} nestedScrollEnabled>
            {loading && commits.length === 0 ? (
              <View style={local.empty}><Loading /></View>
            ) : error ? (
              <View style={local.empty}><Caption colors={colors} tone="danger">{error}</Caption></View>
            ) : commits.length === 0 ? (
              <View style={local.empty}>
                <Caption colors={colors}>
                  {activeAdvancedCount > 0 || filters.search
                    ? "当前筛选条件下没有匹配的提交记录。"
                    : "当前仓库还没有提交记录。"}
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

                      <GraphCell
                        colors={colors}
                        layout={rowLayout}
                        width={graphMetrics.width}
                        laneWidth={graphMetrics.laneWidth}
                        maxVisibleLanes={graphMetrics.maxVisibleLanes}
                        overflowed={graphMetrics.overflowed}
                      />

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
        </>
      ) : null}
    </View>
  );
});

const local = StyleSheet.create({
  dock: { minHeight: 36, minWidth: 0, flexShrink: 0 },
  fill: { flex: 1, minHeight: 0 },
  filters: { flex: 1, justifyContent: "flex-end" },
  searchWrap: { width: 160, maxWidth: "38%", minWidth: 96 },
  filterStrip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 6,
    borderBottomWidth: 1,
    flexShrink: 0,
  },
  filterRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  filterBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    borderRadius: 5,
    paddingHorizontal: 7,
    height: 26,
    minWidth: 120,
    flexGrow: 1,
    maxWidth: 210,
  },
  filterInput: { flex: 1, minWidth: 0, padding: 0, fontSize: 11.5 },
  quickBranches: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 },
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
  graphCell: { position: "relative", flexShrink: 0, overflow: "hidden" },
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
