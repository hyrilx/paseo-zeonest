import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  useAgent,
  useComposers,
  usePaseo,
  useSettings,
  useTabState,
  useWorkspace,
  useWorkspaceLayout,
  type PluginAgentPanelProps,
} from "@getpaseo/plugin/client";
import { FlatList, Icon, SettingsAction, useToast } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import { preferences, preferencesSchema, type Preferences } from "../shared/settings";
import {
  findLatestActiveTurn,
  formatTurnSummarySuffix,
  groupActivitiesByFile,
  kinds,
  mutationKinds,
  projectActivity,
  selectActivities,
  summarizeTurns,
} from "./activity";
import { ActivityRow, FileGroupCard, type ItemActionHandlers } from "./activity-row";
import { Action, Choices, KindChip, Picker, SearchField, type PickerItem } from "./controls";
import { createTimelineStore, observeTimeline, type TimelineStore } from "./timeline";
import type { Activity, Agent, DisplayPath, FileGroup, Kind, SortKey, Turn } from "./types";

export const viewSchema = z.object({
  mode: z.enum(["latest", "manual", "all"]),
  layout: z.enum(["timeline", "files"]).optional(),
  turnId: z.string(),
  sort: z.enum(["time", "kind", "path"]),
  descending: z.boolean(),
  includeUnsuccessful: z.boolean(),
  kinds: z.array(z.enum(["create", "delete", "edit", "read"])).max(4),
});

export type ViewState = z.infer<typeof viewSchema>;
export type Observe = (
  agent: Agent,
  limit: number,
  source: TimelineStore,
) => ReturnType<typeof observeTimeline> | null;

type ListEntry =
  | { entryType: "activity"; id: string; item: Activity }
  | { entryType: "group"; id: string; group: FileGroup };

const scopeOptions = [
  { label: "最新轮", value: "latest" },
  { label: "手动选轮", shortLabel: "手动", value: "manual" },
  { label: "全会话", value: "all" },
] as const;

const layoutOptions = [
  { label: "时间线视图", icon: "List", value: "timeline" },
  { label: "按文件汇总", icon: "Files", value: "files" },
] as const;

const sortOptions: readonly PickerItem<SortKey>[] = [
  { label: "时间", value: "time" },
  { label: "类别", value: "kind" },
  { label: "路径", value: "path" },
];

export function ActivityView({
  source,
  retry,
  defaults,
  ...props
}: PluginAgentPanelProps & {
  source: TimelineStore;
  retry(): void;
  defaults: Preferences;
}) {
  const colors = props.theme.colors;
  const compact = props.layout.compact;
  const appearance = { colors, compact };

  const workspaceDir = useWorkspace(props.workspaceId, (workspace) => workspace.directory);
  const agentCwd = useAgent(props.params.agentId, (agent) => agent.cwd);
  const effectiveDir = workspaceDir ?? agentCwd ?? null;

  const workspaceLayout = useWorkspaceLayout(props.workspaceId);
  const composers = useComposers({ agentId: props.params.agentId });
  const toast = useToast();

  const snapshot = useSyncExternalStore(source.subscribe, source.get, source.get);
  const projection = useMemo(() => projectActivity(snapshot.records), [snapshot.records]);

  const [view, setView] = useTabState(props.tab, viewSchema, {
    mode: defaults.defaultMode,
    layout: defaults.defaultView,
    turnId: "",
    sort: defaults.defaultSort,
    descending: defaults.descending,
    includeUnsuccessful: defaults.includeUnsuccessful,
    kinds: kinds.map((kind) => kind.value),
  });

  const activeLayout = view.layout ?? defaults.defaultView;
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedIds, setExpandedIds] = useState<string[]>([]);

  const selectedTurn =
    view.mode === "all"
      ? null
      : view.mode === "latest"
        ? (projection.turns.at(-1)?.id ?? "")
        : view.turnId || projection.turns.at(-1)?.id || "";

  useEffect(() => {
    if (view.mode === "manual" && !view.turnId && snapshot.status === "ready" && selectedTurn) {
      setView({ ...view, turnId: selectedTurn });
    }
  }, [view, snapshot.status, selectedTurn, setView]);

  const turnsById = useMemo(
    () => new Map<string, Turn>(projection.turns.map((turn) => [turn.id, turn])),
    [projection.turns],
  );

  const turnSummaries = useMemo(
    () => summarizeTurns(projection, view.includeUnsuccessful),
    [projection, view.includeUnsuccessful],
  );

  const activities = useMemo(
    () =>
      selectActivities(
        projection,
        selectedTurn,
        view.kinds,
        view.sort,
        view.descending,
        view.includeUnsuccessful,
        searchQuery,
        effectiveDir,
      ),
    [
      projection,
      selectedTurn,
      view.kinds,
      view.sort,
      view.descending,
      view.includeUnsuccessful,
      searchQuery,
      effectiveDir,
    ],
  );

  const fileGroups = useMemo(
    () =>
      activeLayout === "files"
        ? groupActivitiesByFile(activities, effectiveDir, view.sort, view.descending)
        : [],
    [activeLayout, activities, effectiveDir, view.sort, view.descending],
  );

  const listData = useMemo<ListEntry[]>(() => {
    if (activeLayout === "files") {
      return fileGroups.map((group) => ({ entryType: "group", id: "file:" + group.key, group }));
    }
    return activities.map((item) => ({ entryType: "activity", id: item.id, item }));
  }, [activeLayout, fileGroups, activities]);

  const counts = useMemo(() => {
    const values = { create: 0, delete: 0, edit: 0, read: 0 };
    for (const item of projection.activities) {
      if (
        (selectedTurn === null || item.turnId === selectedTurn) &&
        (view.includeUnsuccessful || item.status === "completed")
      ) {
        values[item.kind]++;
      }
    }
    return values;
  }, [projection, selectedTurn, view.includeUnsuccessful]);

  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    const files = new Set<string>();
    for (const item of activities) {
      additions += item.additions ?? 0;
      deletions += item.deletions ?? 0;
      files.add(item.path);
    }
    return { additions, deletions, fileCount: files.size };
  }, [activities]);

  const { setTitle } = props.tab;
  useEffect(() => {
    setTitle(totals.fileCount > 0 ? `文件活动 (${totals.fileCount})` : null);
  }, [setTitle, totals.fileCount]);

  const scopeActivityCount = counts.create + counts.delete + counts.edit + counts.read;
  const selected = selectedTurn ? turnsById.get(selectedTurn) : undefined;
  const selectedIndex = projection.turns.findIndex((turn) => turn.id === selectedTurn);

  const latestActiveTurn = useMemo(
    () => findLatestActiveTurn(projection, view.includeUnsuccessful, selectedTurn ?? undefined),
    [projection, view.includeUnsuccessful, selectedTurn],
  );

  const mutationsOnly =
    view.kinds.length === mutationKinds.length &&
    mutationKinds.every((k) => view.kinds.includes(k)) &&
    !view.kinds.includes("read");

  const chooseTurn = useCallback(
    (turnId: string) => {
      setView({ ...view, mode: "manual", turnId });
      setExpandedIds([]);
    },
    [view, setView],
  );

  const toggleExpand = useCallback((id: string) => {
    setExpandedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }, []);

  const flipKind = (kind: Kind) =>
    setView({
      ...view,
      kinds: view.kinds.includes(kind)
        ? view.kinds.filter((value) => value !== kind)
        : [...view.kinds, kind],
    });

  const toggleMutationsOnly = () => {
    setView({
      ...view,
      kinds: mutationsOnly ? kinds.map((item) => item.value) : [...mutationKinds],
    });
  };

  const resetFilters = () => {
    setSearchQuery("");
    setView({
      ...view,
      kinds: kinds.map((item) => item.value),
      includeUnsuccessful: true,
    });
  };

  const handleOpenFile = useCallback(
    (displayPath: DisplayPath, lineStart?: number, lineEnd?: number) => {
      if (!displayPath.relativePath) return;
      try {
        const params: Record<string, string | number> = { path: displayPath.relativePath };
        if (lineStart !== undefined && lineStart > 0) {
          params.lineStart = lineStart;
          if (lineEnd !== undefined && lineEnd > lineStart) params.lineEnd = lineEnd;
        }
        workspaceLayout.open(
          { panelId: "paseo/file", params },
          { placement: { type: "focused" } },
        );
      } catch {
        toast.error("无法打开文件，请确认文件仍在当前工作区中。");
      }
    },
    [workspaceLayout, toast],
  );

  const handleInsertReference = useCallback(
    (displayPath: DisplayPath, lineStart?: number, lineEnd?: number) => {
      const composer = composers[0];
      if (!composer) return;
      const target = displayPath.relativePath ?? displayPath.full;
      const lineSuffix =
        lineStart !== undefined && lineStart > 0
          ? lineEnd !== undefined && lineEnd > lineStart
            ? `:${lineStart}-${lineEnd}`
            : `:${lineStart}`
          : "";
      composer.insertText(`${target}${lineSuffix} `);
      void composer.focus().catch(() => {});
      toast.show("已插入文件路径到输入框", { variant: "success" });
    },
    [composers, toast],
  );

  const itemHandlers: ItemActionHandlers = useMemo(
    () => ({
      onOpenFile: handleOpenFile,
      onInsertReference: handleInsertReference,
      canInsertReference: composers.length > 0,
    }),
    [handleOpenFile, handleInsertReference, composers.length],
  );

  const turnPickerOptions: PickerItem<string>[] = useMemo(() => {
    const options: PickerItem<string>[] = [];
    if (!selected && selectedTurn) {
      options.push({
        label: "所选轮次（未加载）",
        value: selectedTurn,
        description: "超出当前已加载历史上限",
      });
    }
    for (const turn of projection.turns) {
      const summary = turnSummaries.get(turn.id);
      options.push({
        label: `第 ${turn.number} 轮 · ${turn.title}`,
        value: turn.id,
        description: formatTurnSummarySuffix(summary),
        badge: summary && summary.total > 0 ? `${summary.total}` : undefined,
      });
    }
    return options;
  }, [projection.turns, selected, selectedTurn, turnSummaries]);

  const renderEmptyState = () => {
    if (snapshot.status !== "ready") return null;

    if (!view.kinds.length) {
      return (
        <View style={styles.emptyBox}>
          <Icon name="Filter" size={20} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
            请选择要显示的活动类别
          </Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, textAlign: "center" }}>
            当前已取消勾选全部类别筛选。
          </Text>
          <Action
            {...appearance}
            label="恢复全部类别"
            text="恢复全部类别"
            icon="RotateCcw"
            onPress={() => setView({ ...view, kinds: kinds.map((k) => k.value) })}
          />
        </View>
      );
    }

    if (searchQuery.trim()) {
      return (
        <View style={styles.emptyBox}>
          <Icon name="SearchX" size={20} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
            未找到匹配的活动
          </Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, textAlign: "center" }}>
            没有符合“{searchQuery.trim()}”的路径或工具记录。
          </Text>
          <Action
            {...appearance}
            label="清除搜索"
            text="清除搜索"
            icon="X"
            onPress={() => setSearchQuery("")}
          />
        </View>
      );
    }

    if (scopeActivityCount > 0) {
      return (
        <View style={styles.emptyBox}>
          <Icon name="Filter" size={20} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
            当前筛选条件下无活动
          </Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, textAlign: "center" }}>
            本范围内共有 {scopeActivityCount} 项活动被类别筛选隐藏。
          </Text>
          <Action
            {...appearance}
            label="重置筛选"
            text="显示全部类别"
            icon="RotateCcw"
            onPress={resetFilters}
          />
        </View>
      );
    }

    if (view.mode !== "all" && (latestActiveTurn || projection.activities.length > 0)) {
      return (
        <View style={styles.emptyBox}>
          <Icon name="FileSearch" size={20} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
            {selected ? `第 ${selected.number} 轮暂无文件活动` : "当前范围没有可识别的文件活动"}
          </Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, textAlign: "center" }}>
            本会话其他轮次共有 {projection.activities.length} 项文件活动。
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 6 }}>
            {latestActiveTurn ? (
              <Action
                {...appearance}
                label={`查看第 ${latestActiveTurn.number} 轮`}
                text={`跳到第 ${latestActiveTurn.number} 轮`}
                icon="CornerUpLeft"
                onPress={() => chooseTurn(latestActiveTurn.id)}
              />
            ) : null}
            <Action
              {...appearance}
              label="切换到全会话"
              text="查看全会话"
              icon="Layers"
              onPress={() => setView({ ...view, mode: "all" })}
            />
          </View>
        </View>
      );
    }

    return (
      <View style={styles.emptyBox}>
        <Icon name="Files" size={20} color={colors.foregroundMuted} />
        <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
          当前范围没有可识别的文件活动。
        </Text>
        <Text
          style={{
            color: colors.foregroundMuted,
            fontSize: 12,
            textAlign: "center",
            lineHeight: 18,
          }}
        >
          Agent 读取、搜索、新增、修改或删除工作区文件后，记录与差异会实时显示在此处。
        </Text>
      </View>
    );
  };

  const summaryTitle =
    view.mode === "all"
      ? `全会话 · ${projection.turns.length} 轮`
      : selected
        ? `第 ${selected.number} 轮${view.mode === "latest" ? " · " + selected.title : ""}`
        : "文件活动";

  return (
    <View
      style={{
        flex: 1,
        minHeight: 0,
        backgroundColor: colors.surface0,
        paddingHorizontal: compact ? 8 : 10,
      }}
    >
      <View
        testID="activity-toolbar"
        style={{
          gap: 6,
          paddingVertical: 7,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.border,
        }}
      >
        {/* Row 1: Scope segmented + View layout toggle + Refresh */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Choices
            {...appearance}
            label="查看范围"
            value={view.mode}
            options={scopeOptions}
            onChange={(mode) => {
              setExpandedIds([]);
              setView({
                ...view,
                mode,
                turnId: selectedTurn ?? projection.turns.at(-1)?.id ?? "",
              });
            }}
          />
          <View style={{ flex: 1 }} />
          <Choices
            {...appearance}
            iconOnly
            label="视图模式"
            value={activeLayout}
            options={layoutOptions}
            onChange={(layout) => {
              setExpandedIds([]);
              setView({ ...view, layout });
            }}
          />
          <Action
            {...appearance}
            label="重新读取会话历史"
            text=""
            icon="RefreshCw"
            subtle
            disabled={snapshot.status === "loading"}
            onPress={retry}
          />
        </View>

        {/* Row 2: Search input + Sort & Order & Unsuccessful */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <SearchField
            {...appearance}
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="筛选路径、文件名或工具…"
          />
          <Picker
            {...appearance}
            label="排序"
            value={view.sort}
            options={sortOptions}
            onChange={(sort) => setView({ ...view, sort })}
          />
          <Action
            {...appearance}
            label="降序"
            text=""
            icon={view.descending ? "ArrowDownWideNarrow" : "ArrowUpWideNarrow"}
            role="checkbox"
            selected={view.descending}
            subtle={!view.descending}
            onPress={() => setView({ ...view, descending: !view.descending })}
          />
          <Action
            {...appearance}
            label="显示未完成请求"
            text="未完成"
            role="checkbox"
            selected={view.includeUnsuccessful}
            subtle={!view.includeUnsuccessful}
            onPress={() =>
              setView({ ...view, includeUnsuccessful: !view.includeUnsuccessful })
            }
          />
        </View>

        {/* Row 3: Semantic kind chips + quick mutations-only toggle */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 2,
          }}
        >
          {kinds.map((kind) => (
            <KindChip
              key={kind.value}
              {...appearance}
              kind={kind.value}
              label={kind.label}
              count={counts[kind.value]}
              selected={view.kinds.includes(kind.value)}
              onPress={() => flipKind(kind.value)}
            />
          ))}
          <View style={{ flex: 1, minWidth: 2 }} />
          <Action
            {...appearance}
            label="仅看变更文件"
            text="仅变更"
            role="checkbox"
            selected={mutationsOnly}
            subtle={!mutationsOnly}
            onPress={toggleMutationsOnly}
          />
        </View>

        {/* Row 4 (conditional): Manual turn picker */}
        {view.mode === "manual" && projection.turns.length ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Picker
                {...appearance}
                label="轮次"
                value={selectedTurn ?? ""}
                options={turnPickerOptions}
                onChange={chooseTurn}
              />
            </View>
            <Action
              {...appearance}
              label="上一轮"
              text=""
              icon="ChevronLeft"
              disabled={selectedIndex <= 0}
              onPress={() => chooseTurn(projection.turns[selectedIndex - 1]!.id)}
            />
            <Action
              {...appearance}
              label="下一轮"
              text=""
              icon="ChevronRight"
              disabled={selectedIndex < 0 || selectedIndex >= projection.turns.length - 1}
              onPress={() => chooseTurn(projection.turns[selectedIndex + 1]!.id)}
            />
          </View>
        ) : null}
      </View>

      <FlatList
        data={listData}
        keyExtractor={(entry) => entry.id}
        extraData={{ expandedIds, activeLayout, defaults }}
        ListHeaderComponent={
          <View style={{ gap: 6, paddingTop: 8, paddingBottom: 6 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text
                style={{ color: colors.foregroundMuted, fontSize: 11, flex: 1, minWidth: 0 }}
                numberOfLines={1}
              >
                {summaryTitle}
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                {totals.additions > 0 || totals.deletions > 0 ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    {totals.additions > 0 ? (
                      <Text
                        style={{
                          color: colors.statusSuccess,
                          fontSize: 11,
                          fontWeight: "600",
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        +{totals.additions}
                      </Text>
                    ) : null}
                    {totals.deletions > 0 ? (
                      <Text
                        style={{
                          color: colors.statusDanger,
                          fontSize: 11,
                          fontWeight: "600",
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        −{totals.deletions}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
                <Text
                  style={{
                    color: colors.foregroundMuted,
                    fontSize: 11,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {activeLayout === "files"
                    ? `${fileGroups.length} 文件 · ${activities.length} 项`
                    : `${totals.fileCount} 文件 · ${activities.length} 项活动`}
                </Text>
                {expandedIds.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="全部收起"
                    onPress={() => setExpandedIds([])}
                    hitSlop={4}
                  >
                    <Text style={{ color: colors.accent, fontSize: 11, fontWeight: "600" }}>
                      收起
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </View>

            {view.mode === "manual" && view.turnId && !selected && snapshot.status !== "loading" ? (
              <Text style={{ color: colors.statusWarning, fontSize: 12 }}>
                所选轮次不在已加载历史中，请重新选择轮次或提高历史记录上限。
              </Text>
            ) : null}

            {snapshot.status === "loading" ? (
              <Text
                accessibilityLiveRegion="polite"
                style={{ color: colors.foregroundMuted, fontSize: 12 }}
              >
                正在读取文件活动…
              </Text>
            ) : null}

            {snapshot.warning ? (
              <View
                style={{
                  borderWidth: 1,
                  borderColor:
                    snapshot.status === "error" ? colors.statusDanger : colors.statusWarning,
                  borderRadius: 6,
                  paddingHorizontal: 8,
                  paddingVertical: 6,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <Icon
                  name="TriangleAlert"
                  size={13}
                  color={snapshot.status === "error" ? colors.statusDanger : colors.statusWarning}
                />
                <Text
                  accessibilityLiveRegion="polite"
                  style={{
                    flex: 1,
                    color:
                      snapshot.status === "error" ? colors.statusDanger : colors.statusWarning,
                    fontSize: 12,
                  }}
                >
                  {snapshot.warning}
                </Text>
                {snapshot.status === "error" ? (
                  <Action
                    {...appearance}
                    label="重试读取"
                    text="重试"
                    icon="RefreshCw"
                    onPress={retry}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={renderEmptyState()}
        renderItem={({ item: entry }) => {
          if (entry.entryType === "group") {
            return (
              <FileGroupCard
                group={entry.group}
                turnsById={turnsById}
                colors={colors}
                previewLines={defaults.previewLines}
                defaultWordWrap={defaults.wordWrap}
                compact={compact}
                open={expandedIds.includes(entry.id)}
                toggle={() => toggleExpand(entry.id)}
                chooseTurn={chooseTurn}
                handlers={itemHandlers}
              />
            );
          }
          const activity = entry.item;
          return (
            <ActivityRow
              item={activity}
              turn={turnsById.get(activity.turnId)}
              workspaceDir={effectiveDir}
              colors={colors}
              previewLines={defaults.previewLines}
              defaultWordWrap={defaults.wordWrap}
              compact={compact}
              open={expandedIds.includes(entry.id)}
              showTurnBadge={view.mode === "all"}
              toggle={() => toggleExpand(entry.id)}
              chooseTurn={() => chooseTurn(activity.turnId)}
              handlers={itemHandlers}
            />
          );
        }}
      />
    </View>
  );
}

function ConnectedPanel(
  props: PluginAgentPanelProps & { defaults: Preferences; observe: Observe },
) {
  const paseo = usePaseo();
  const source = useMemo(createTimelineStore, [paseo, props.params.agentId]);
  const [observer, setObserver] = useState<ReturnType<typeof observeTimeline> | null>(null);

  useEffect(() => {
    const value = props.observe(
      paseo.agents.ref(props.params.agentId),
      props.defaults.maxEntries,
      source,
    );
    setObserver(value);
    return () => {
      void value?.stop();
    };
  }, [paseo, props.params.agentId, props.defaults.maxEntries, source, props.observe]);

  return (
    <ActivityView
      {...props}
      defaults={props.defaults}
      source={source}
      retry={() => observer?.retry()}
    />
  );
}

export function FileActivityPanel(props: PluginAgentPanelProps & { observe: Observe }) {
  const settings = useSettings(preferences);
  if (settings.status === "loading") {
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: props.theme.colors.surface0,
          padding: 16,
        }}
      >
        <Text style={{ color: props.theme.colors.foregroundMuted, fontSize: 12 }}>
          正在读取文件活动配置…
        </Text>
      </View>
    );
  }
  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: props.theme.colors.surface0 }}>
      {settings.status !== "ready" ? (
        <SettingsAction
          label="配置读取失败，暂用默认值"
          actionLabel="重新读取配置"
          onPress={() => {
            void settings.reload();
          }}
        />
      ) : null}
      <ConnectedPanel
        key={props.host.id + ":" + props.params.agentId}
        {...props}
        defaults={settings.status === "ready" ? settings.values : preferencesSchema.parse({})}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  emptyBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 32,
    paddingHorizontal: 16,
    gap: 8,
  },
});
