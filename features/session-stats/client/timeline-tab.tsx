import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  Text,
  View,
  type FlatList as NativeFlatList,
  type ScrollView as NativeScrollView,
} from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { FlatList, Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import {
  TIMELINE_AXES,
  type SessionInspectionFull,
  type TimelineActionNode,
  type TimelineHighlight,
  type TimelineTurnPartition,
} from "../shared/contracts";
import { buildSwimlaneLayout } from "../shared/context-model";
import {
  CHECK_KIND_LABELS,
  formatCost,
  formatDuration,
  formatShortDuration,
  formatTokens,
  TIMELINE_AXIS_META,
} from "../shared/format";
import { ActionDetailInspector } from "./action-inspector";
import { axisColor, SectionHeader, toneColor, type DeepLinkJumpTarget } from "./insights-view";
import type { SessionPanelIntent } from "./panel-intent";
import type { ActionDetailRequest, ActionDetailState } from "./use-session-inspection";

type LedgerRow =
  | { key: string; type: "turn"; turn: TimelineTurnPartition }
  | { key: string; type: "action"; action: TimelineActionNode };

export function TimelineTab({
  inspection,
  loading,
  pendingRefresh = false,
  error,
  detailState,
  activeIntent,
  compact,
  theme,
  pad,
  onReload,
  onLoadActionDetail,
  onClearActionDetail,
  onCrossJump,
}: {
  inspection: SessionInspectionFull | null;
  loading: boolean;
  pendingRefresh?: boolean;
  error: string | null;
  detailState: ActionDetailState;
  activeIntent: SessionPanelIntent | null;
  compact: boolean;
  theme: PluginTheme;
  pad: number;
  onReload: () => void;
  onLoadActionDetail: (req: ActionDetailRequest) => Promise<unknown>;
  onClearActionDetail: () => void;
  onCrossJump: (target: DeepLinkJumpTarget) => void;
}) {
  const colors = theme.colors;
  const [turnFilter, setTurnFilter] = useState<string>("all");
  const [selectedActionId, setSelectedActionId] = useState<string | null>(null);
  const [unavailableWarning, setUnavailableWarning] = useState<string | null>(null);
  const [pendingScrollActionId, setPendingScrollActionId] = useState<string | null>(null);
  const [locateSeq, setLocateSeq] = useState<number>(0);
  const [headerHeight, setHeaderHeight] = useState<number>(0);

  const ledgerListRef = useRef<NativeFlatList<LedgerRow> | null>(null);
  const swimlaneScrollRef = useRef<NativeScrollView | null>(null);
  const headerHeightRef = useRef<number>(0);
  const coldMountTargetIdRef = useRef<string | null>(null);
  const settleScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAgentIdRef = useRef<string | null>(inspection?.agentId ?? null);
  const resolvedIntentSeqRef = useRef<number>(-1);
  const lastAttemptedIntentRevRef = useRef<string | null>(null);

  const cancelPendingScroll = useCallback(() => {
    if (settleScrollTimerRef.current !== null) {
      clearTimeout(settleScrollTimerRef.current);
      settleScrollTimerRef.current = null;
    }
    coldMountTargetIdRef.current = null;
    setPendingScrollActionId(null);
  }, []);

  useEffect(() => {
    return () => {
      if (settleScrollTimerRef.current !== null) {
        clearTimeout(settleScrollTimerRef.current);
        settleScrollTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const nextAgentId = inspection?.agentId ?? null;
    if (lastAgentIdRef.current === null) {
      lastAgentIdRef.current = nextAgentId;
      return;
    }
    if (nextAgentId === null || lastAgentIdRef.current === nextAgentId) {
      return;
    }
    lastAgentIdRef.current = nextAgentId;
    cancelPendingScroll();
    setSelectedActionId(null);
    setTurnFilter("all");
    setUnavailableWarning(null);
  }, [cancelPendingScroll, inspection?.agentId]);

  const timeline = inspection?.timeline ?? null;

  useEffect(() => {
    if (!timeline || turnFilter === "all") return;
    if (!timeline.turns.some((t) => t.turnKey === turnFilter)) {
      setTurnFilter("all");
    }
  }, [timeline, turnFilter]);

  const filteredActions = useMemo(() => {
    if (!timeline) return [];
    if (turnFilter === "all") return timeline.actions;
    return timeline.actions.filter((a) => a.turnKey === turnFilter);
  }, [timeline, turnFilter]);

  const filteredTurns = useMemo(() => {
    if (!timeline) return [];
    if (turnFilter === "all") return timeline.turns;
    return timeline.turns.filter((t) => t.turnKey === turnFilter);
  }, [timeline, turnFilter]);

  const ledgerRows = useMemo<LedgerRow[]>(() => {
    if (!timeline) return [];
    const actionsByTurn = new Map<string, TimelineActionNode[]>();
    for (const action of filteredActions) {
      const list = actionsByTurn.get(action.turnKey);
      if (list) list.push(action);
      else actionsByTurn.set(action.turnKey, [action]);
    }
    const rows: LedgerRow[] = [];
    for (const turn of filteredTurns) {
      rows.push({ key: `turn:${turn.turnKey}`, type: "turn", turn });
      for (const action of actionsByTurn.get(turn.turnKey) ?? []) {
        rows.push({ key: `action:${action.actionId}`, type: "action", action });
      }
    }
    return rows;
  }, [filteredActions, filteredTurns, timeline]);

  const selectedAction = useMemo(
    () => timeline?.actions.find((a) => a.actionId === selectedActionId) ?? null,
    [selectedActionId, timeline],
  );

  const visibleSelectedAction = useMemo(
    () => filteredActions.find((a) => a.actionId === selectedActionId) ?? null,
    [filteredActions, selectedActionId],
  );

  const applyTurnFilter = useCallback(
    (nextTurnKey: string) => {
      cancelPendingScroll();
      setTurnFilter(nextTurnKey);
      if (nextTurnKey !== "all" && selectedAction && selectedAction.turnKey !== nextTurnKey) {
        setSelectedActionId(null);
        onClearActionDetail();
      }
    },
    [cancelPendingScroll, onClearActionDetail, selectedAction],
  );

  const selectAndLocateAction = useCallback(
    (action: TimelineActionNode, shouldScroll = true) => {
      setSelectedActionId(action.actionId);
      if (turnFilter !== "all" && turnFilter !== action.turnKey) {
        setTurnFilter("all");
      }
      if (shouldScroll) {
        if (settleScrollTimerRef.current !== null) {
          clearTimeout(settleScrollTimerRef.current);
          settleScrollTimerRef.current = null;
        }
        coldMountTargetIdRef.current = headerHeightRef.current <= 0 ? action.actionId : null;
        setPendingScrollActionId(action.actionId);
        setLocateSeq((s) => s + 1);
      } else {
        cancelPendingScroll();
      }
      if (action.hasDetail) {
        void onLoadActionDetail({
          actionId: action.actionId,
          seqStart: action.seqStart,
          seqEnd: action.seqEnd,
          callId: action.callId,
          status: action.status,
          expandFull: false,
        });
      } else {
        onClearActionDetail();
      }
    },
    [cancelPendingScroll, onClearActionDetail, onLoadActionDetail, turnFilter],
  );

  const scrollLedgerToActionId = useCallback(
    (targetActionId: string): boolean => {
      const idx = ledgerRows.findIndex(
        (row) => row.type === "action" && row.action.actionId === targetActionId,
      );
      if (idx < 0) return false;
      try {
        ledgerListRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.28 });
      } catch {
        if (headerHeightRef.current > 0) {
          ledgerListRef.current?.scrollToOffset({
            offset: Math.max(0, headerHeightRef.current + idx * 56 - 48),
            animated: true,
          });
        }
      }
      return true;
    },
    [ledgerRows],
  );

  const scrollLedgerToActionIdRef = useRef(scrollLedgerToActionId);
  scrollLedgerToActionIdRef.current = scrollLedgerToActionId;

  useEffect(() => {
    if (!pendingScrollActionId) return;
    const targetActionId = pendingScrollActionId;
    if (!scrollLedgerToActionId(targetActionId)) return;

    setPendingScrollActionId(null);
    if (settleScrollTimerRef.current !== null) {
      clearTimeout(settleScrollTimerRef.current);
    }
    // Re-center after ListHeaderComponent & docked 48% inspector finish layout on cold tab mount
    settleScrollTimerRef.current = setTimeout(() => {
      settleScrollTimerRef.current = null;
      scrollLedgerToActionIdRef.current(targetActionId);
    }, 90);
  }, [locateSeq, pendingScrollActionId, scrollLedgerToActionId]);

  useEffect(() => {
    if (headerHeight <= 0 || !coldMountTargetIdRef.current) return;
    const targetId = coldMountTargetIdRef.current;
    coldMountTargetIdRef.current = null;
    scrollLedgerToActionId(targetId);
  }, [headerHeight, scrollLedgerToActionId]);

  useEffect(() => {
    if (!activeIntent || activeIntent.tab !== "timeline" || !inspection) return;
    if (resolvedIntentSeqRef.current === activeIntent.intentSeq) return;
    // Wait while an authoritative inspection refresh is pending so retained stale snapshots
    // cannot prematurely consume targets that a pending rewind or append just mutated!
    if (pendingRefresh) return;
    const attemptKey = `${activeIntent.intentSeq}:${inspection.revision}:settled`;
    if (lastAttemptedIntentRevRef.current === attemptKey) return;
    lastAttemptedIntentRevRef.current = attemptKey;

    const actions = inspection.timeline.actions;
    const hasActionId = Boolean(activeIntent.actionId);
    const hasSeqStart = activeIntent.seqStart !== null && activeIntent.seqStart !== undefined;
    const hasActionOrder = activeIntent.actionOrder !== null && activeIntent.actionOrder !== undefined;

    if (hasActionId || hasSeqStart || hasActionOrder) {
      let matched: TimelineActionNode | undefined;
      // Resolve strictly by exact stable identity (`actionId` -> exact `seqStart` -> `actionOrder`).
      // Never substitute a different overlapping parallel action when an exact `seqStart` target is missing!
      if (hasActionId) {
        matched = actions.find((a) => a.actionId === activeIntent.actionId);
      } else if (hasSeqStart) {
        matched = actions.find((a) => a.seqStart === activeIntent.seqStart);
      } else if (hasActionOrder) {
        matched = actions.find((a) => a.actionOrder === activeIntent.actionOrder);
      }

      if (matched) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        setUnavailableWarning(null);
        selectAndLocateAction(matched, true);
      } else if (!pendingRefresh) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        setUnavailableWarning("目标动作已被撤回或超出当前加载窗口，已定位到最新可用记录。");
        setTurnFilter("all");
        const fallback =
          (activeIntent.turnKey ? actions.filter((a) => a.turnKey === activeIntent.turnKey).at(-1) : undefined) ??
          actions.at(-1);
        if (fallback) {
          selectAndLocateAction(fallback, false);
        }
      }
      return;
    }

    if (activeIntent.turnKey) {
      const matchedTurn = inspection.timeline.turns.find((t) => t.turnKey === activeIntent.turnKey);
      if (matchedTurn) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        setUnavailableWarning(null);
        applyTurnFilter(matchedTurn.turnKey);
      } else if (!pendingRefresh) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        setUnavailableWarning("目标轮次已被撤回或超出当前加载窗口，已展示全部可用轮次。");
        applyTurnFilter("all");
      }
      return;
    }
    if (activeIntent.turnIndex !== null && activeIntent.turnIndex !== undefined) {
      const matchedTurn = inspection.timeline.turns.find((t) => t.turnIndex === activeIntent.turnIndex);
      if (matchedTurn) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        setUnavailableWarning(null);
        applyTurnFilter(matchedTurn.turnKey);
      } else if (!pendingRefresh) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        setUnavailableWarning("目标轮次已被撤回或超出当前加载窗口，已展示全部可用轮次。");
        applyTurnFilter("all");
      }
      return;
    }
    resolvedIntentSeqRef.current = activeIntent.intentSeq;
    setUnavailableWarning(null);
  }, [activeIntent, applyTurnFilter, inspection, pendingRefresh, selectAndLocateAction]);

  const activeAxes = useMemo(() => {
    if (!timeline) return [];
    if (turnFilter === "all") return timeline.activeAxes;
    const set = new Set(filteredActions.map((a) => a.axis));
    return TIMELINE_AXES.filter((axis) => set.has(axis));
  }, [filteredActions, timeline, turnFilter]);

  const collapsedEmptyAxes = Math.max(0, TIMELINE_AXES.length - activeAxes.length);

  const labelColumnWidth = compact ? 64 : 80;
  const [measuredViewportWidth, setMeasuredViewportWidth] = useState<number>(0);
  const effectiveViewportWidth = measuredViewportWidth > 40 ? measuredViewportWidth : compact ? 250 : 340;

  const swimlaneLayout = useMemo(() => {
    const fallbackNow = inspection?.generatedAt ?? Date.now();
    return buildSwimlaneLayout(filteredTurns, filteredActions, effectiveViewportWidth, {
      minStageWidth: compact ? 16 : 20,
      now: fallbackNow,
    });
  }, [compact, effectiveViewportWidth, filteredActions, filteredTurns, inspection?.generatedAt]);

  // Keep selected block centered horizontally inside wide multi-step swimlanes (including repeated deep links)
  useEffect(() => {
    if (!visibleSelectedAction) return;
    const blk = swimlaneLayout.blocksByActionId[visibleSelectedAction.actionId];
    if (!blk || swimlaneLayout.trackWidth <= effectiveViewportWidth) return;
    const targetX = Math.max(
      0,
      Math.min(
        swimlaneLayout.trackWidth - effectiveViewportWidth,
        Math.round(blk.left + blk.width / 2 - effectiveViewportWidth / 2),
      ),
    );
    swimlaneScrollRef.current?.scrollTo({ x: targetX, animated: true });
  }, [effectiveViewportWidth, locateSeq, swimlaneLayout, visibleSelectedAction]);

  if (loading && !timeline) {
    return (
      <View style={{ flex: 1, padding: pad, justifyContent: "center", alignItems: "center" }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
          正在从时间线构建多轴执行泳道…
        </Text>
      </View>
    );
  }

  if (error && !timeline) {
    return (
      <View style={{ flex: 1, padding: pad, gap: 10 }}>
        <Text style={{ color: colors.statusDanger, fontSize: 13, lineHeight: 19 }}>{error}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="重试读取执行时间轴"
          onPress={onReload}
          style={{
            minHeight: 38,
            paddingHorizontal: 12,
            borderRadius: 6,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.border,
            alignSelf: "flex-start",
            justifyContent: "center",
          }}
        >
          <Text style={{ color: colors.accent, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>重新加载时间轴</Text>
        </Pressable>
      </View>
    );
  }

  if (!timeline || timeline.actions.length === 0) {
    return (
      <View style={{ flex: 1, padding: pad }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
          当前会话暂无可视化执行动作记录。
        </Text>
      </View>
    );
  }

  const failedActionsCount = timeline.actions.filter((a) => a.status === "failed").length;

  const handleHighlightPress = (hl: TimelineHighlight) => {
    const target =
      (hl.actionId ? timeline.actions.find((a) => a.actionId === hl.actionId) : undefined) ??
      (hl.seqStart !== null ? timeline.actions.find((a) => a.seqStart === hl.seqStart) : undefined) ??
      (hl.actionId === null && hl.seqStart === null
        ? timeline.actions.find((a) => a.turnIndex === hl.turnIndex)
        : undefined);
    if (target) {
      setUnavailableWarning(null);
      selectAndLocateAction(target, true);
    } else {
      setUnavailableWarning("目标动作已被撤回或超出当前加载窗口，已定位到最新可用记录。");
    }
  };

  const hasSelection = visibleSelectedAction !== null;
  const selectedAxis = visibleSelectedAction?.axis ?? null;

  const headerElement = (
    <View
      style={{ gap: 14, paddingBottom: 12 }}
      onLayout={(e) => {
        const nextH = Math.round(e.nativeEvent.layout.height);
        if (nextH > 0 && Math.abs(nextH - headerHeightRef.current) >= 4) {
          headerHeightRef.current = nextH;
          setHeaderHeight(nextH);
        }
      }}
    >
      {unavailableWarning ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: 6,
            backgroundColor: colors.surface1,
            borderLeftWidth: 3,
            borderLeftColor: colors.statusWarning,
          }}
        >
          <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 17, flex: 1 }}>
            {unavailableWarning}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭定位提示"
            onPress={() => setUnavailableWarning(null)}
          >
            <Icon name="X" size={13} color={colors.foregroundMuted} />
          </Pressable>
        </View>
      ) : null}

      {inspection?.localBacked ? (
        <Text style={{ color: colors.statusSuccess, fontSize: 11, lineHeight: 16 }}>
          {`完整历史已由本地偏移索引接管（零截断 · 共 ${inspection.loadedEntries} 条事件）。`}
        </Text>
      ) : inspection?.truncated ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
          {`长会话保护：当前仅投影最近 ${inspection.loadedEntries} 条时间线事件。`}
        </Text>
      ) : null}

      {timeline.subagentTree && timeline.subagentTree.totalDescendants > 0 ? (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: 6,
            backgroundColor: colors.surface1,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="Network" size={12} color={axisColor("agent", theme)} />
            <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, fontWeight: "600" }}>
              {`含 ${timeline.subagentTree.totalDescendants} 个子 Agent / Swarm 会话`}
            </Text>
          </View>
          <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
            {`${timeline.subagentTree.aggregateSteps} 步 · ${formatTokens(timeline.subagentTree.aggregateInputTokens + timeline.subagentTree.aggregateCacheReadTokens + timeline.subagentTree.aggregateOutputTokens)} tok`}
          </Text>
        </View>
      ) : null}

      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
          padding: 10,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
        }}
      >
        <KpiPill label="逻辑动作" value={`${timeline.actions.length} 步 / ${timeline.turns.length} 轮`} theme={theme} />
        <KpiPill label="活跃总时长" value={formatDuration(timeline.totalActiveMs)} theme={theme} />
        <KpiPill
          label="并发节省"
          value={
            timeline.parallelSavedMs === null
              ? "未采集"
              : timeline.parallelSavedMs > 0
                ? formatDuration(timeline.parallelSavedMs)
                : "0ms"
          }
          tone={timeline.parallelSavedMs !== null && timeline.parallelSavedMs > 100 ? "ok" : "default"}
          theme={theme}
        />
        <KpiPill
          label="失败动作"
          value={`${failedActionsCount} 步`}
          tone={failedActionsCount > 0 ? "danger" : "default"}
          theme={theme}
        />
      </View>

      {timeline.highlights.length > 0 ? (
        <View style={{ gap: 6 }}>
          {timeline.highlights.map((hl) => {
            const accent = toneColor(theme, hl.tone);
            return (
              <Pressable
                key={hl.id}
                accessibilityRole="button"
                accessibilityLabel={`时间轴重点：${hl.title}`}
                onPress={() => handleHighlightPress(hl)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                  borderRadius: 6,
                  backgroundColor: colors.surface1,
                  borderLeftWidth: 3,
                  borderLeftColor: accent,
                }}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                    <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 17, fontWeight: "600" }}>
                      {hl.title}
                    </Text>
                    {hl.badge ? (
                      <Text style={{ color: accent, fontSize: 10, lineHeight: 14, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                        {hl.badge}
                      </Text>
                    ) : null}
                  </View>
                  <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                    {hl.detail}
                  </Text>
                </View>
                <Icon name="LocateFixed" size={13} color={colors.foregroundMuted} />
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="筛选轮次：全部"
          onPress={() => applyTurnFilter("all")}
          style={{
            minHeight: 28,
            paddingHorizontal: 10,
            borderRadius: 14,
            backgroundColor: turnFilter === "all" ? colors.foreground : colors.surface1,
            borderWidth: 1,
            borderColor: turnFilter === "all" ? colors.foreground : colors.border,
            justifyContent: "center",
          }}
        >
          <Text
            style={{
              color: turnFilter === "all" ? colors.surface0 : colors.foreground,
              fontSize: 11,
              lineHeight: 15,
              fontWeight: "600",
            }}
          >
            {`全部轮次 (${timeline.turns.length})`}
          </Text>
        </Pressable>
        {timeline.turns.map((turn) => {
          const active = turnFilter === turn.turnKey;
          return (
            <Pressable
              key={turn.turnKey}
              accessibilityRole="button"
              accessibilityLabel={`筛选轮次：第 ${turn.turnIndex} 轮`}
              onPress={() => applyTurnFilter(active ? "all" : turn.turnKey)}
              style={{
                minHeight: 28,
                paddingHorizontal: 10,
                borderRadius: 14,
                backgroundColor: active ? colors.foreground : colors.surface1,
                borderWidth: 1,
                borderColor: turn.failedCount > 0 && !active ? colors.statusDanger : active ? colors.foreground : colors.border,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
              }}
            >
              <Text
                style={{
                  color: active ? colors.surface0 : colors.foreground,
                  fontSize: 11,
                  lineHeight: 15,
                  fontWeight: "600",
                  fontVariant: ["tabular-nums"],
                }}
              >
                {`#${turn.turnIndex}`}
              </Text>
              {turn.durationMs !== null ? (
                <Text
                  style={{
                    color: active ? colors.surface0 : colors.foregroundMuted,
                    fontSize: 10,
                    lineHeight: 14,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {formatShortDuration(turn.durationMs)}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>

      <View
        style={{
          padding: 10,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
          gap: 8,
        }}
      >
        <SectionHeader
          title="执行泳道"
          icon="GanttChart"
          trailing={
            collapsedEmptyAxes > 0
              ? `一步一块 · 已自动折叠 ${collapsedEmptyAxes} 条空轴`
              : "一步一块 · 9 轴全活跃"
          }
          theme={theme}
        />

        <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
          <View style={{ width: labelColumnWidth, gap: 6, paddingRight: 8 }}>
            <View style={{ height: 18 }} />
            {activeAxes.map((axis) => {
              const meta = TIMELINE_AXIS_META[axis];
              const count = filteredActions.filter((a) => a.axis === axis).length;
              const rowHeight = (swimlaneLayout.laneHeightByAxis[axis] ?? 24) + 2;
              const isAxisSelected = selectedAxis === axis;
              return (
                <View
                  key={axis}
                  style={{
                    height: rowHeight,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 4,
                    paddingHorizontal: isAxisSelected ? 5 : 0,
                    borderRadius: 4,
                    backgroundColor: isAxisSelected ? colors.surface2 : undefined,
                    borderLeftWidth: isAxisSelected ? 2 : 0,
                    borderLeftColor: isAxisSelected ? colors.accent : undefined,
                    opacity: hasSelection && !isAxisSelected ? 0.55 : 1,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      color: isAxisSelected ? colors.accent : colors.foreground,
                      fontSize: 11,
                      lineHeight: 15,
                      fontWeight: isAxisSelected ? "700" : "500",
                    }}
                  >
                    {meta.shortLabel}
                  </Text>
                  <Text
                    style={{
                      color: isAxisSelected ? colors.accent : colors.foregroundMuted,
                      fontSize: 10,
                      lineHeight: 14,
                      fontWeight: isAxisSelected ? "700" : "400",
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {count}
                  </Text>
                </View>
              );
            })}
          </View>

          <View
            style={{ flex: 1, minWidth: 0 }}
            onLayout={(e) => {
              const nextW = Math.floor(e.nativeEvent.layout.width);
              if (nextW > 0 && Math.abs(nextW - measuredViewportWidth) >= 2) {
                setMeasuredViewportWidth(nextW);
              }
            }}
          >
            <ScrollView ref={swimlaneScrollRef} horizontal showsHorizontalScrollIndicator style={{ width: "100%" }}>
              <View style={{ width: swimlaneLayout.trackWidth, gap: 6 }}>
                <View
                  style={{
                    height: 18,
                    position: "relative",
                    backgroundColor: colors.surface2,
                    borderRadius: 4,
                    overflow: "hidden",
                  }}
                >
                  {swimlaneLayout.turns.map((turnSpan, idx) => (
                    <View
                      key={turnSpan.turnKey}
                      style={{
                        position: "absolute",
                        left: turnSpan.left,
                        top: 0,
                        bottom: 0,
                        width: turnSpan.width,
                        paddingHorizontal: 5,
                        justifyContent: "center",
                        borderLeftWidth: idx > 0 ? 1 : 0,
                        borderLeftColor: colors.border,
                      }}
                    >
                      <Text
                        numberOfLines={1}
                        style={{
                          color: turnSpan.failedCount > 0 ? colors.statusDanger : colors.foregroundMuted,
                          fontSize: 10,
                          lineHeight: 14,
                          fontWeight: "600",
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {`#${turnSpan.turnIndex}`}
                      </Text>
                    </View>
                  ))}
                  {swimlaneLayout.breaks.map((brk, idx) => (
                    <View
                      key={`brk:${idx}`}
                      style={{
                        position: "absolute",
                        left: brk.x,
                        top: 0,
                        bottom: 0,
                        width: brk.width,
                        backgroundColor: colors.surface0,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Text style={{ color: colors.foregroundMuted, fontSize: 9, lineHeight: 12 }}>‖</Text>
                    </View>
                  ))}
                </View>

                {activeAxes.map((axis) => {
                  const laneActions = filteredActions.filter((a) => a.axis === axis);
                  const tint = axisColor(axis, theme);
                  const rowHeight = (swimlaneLayout.laneHeightByAxis[axis] ?? 24) + 2;
                  const isAxisSelected = selectedAxis === axis;
                  return (
                    <View
                      key={axis}
                      style={{
                        height: rowHeight,
                        position: "relative",
                        borderRadius: 4,
                        backgroundColor: isAxisSelected ? colors.surface2 : colors.surface0,
                        borderWidth: isAxisSelected ? 1 : 0,
                        borderColor: isAxisSelected ? colors.accent : undefined,
                        overflow: "hidden",
                      }}
                    >
                      {swimlaneLayout.turns.map((turnSpan, idx) =>
                        idx > 0 ? (
                          <View
                            key={`guide:${turnSpan.turnKey}`}
                            pointerEvents="none"
                            style={{
                              position: "absolute",
                              left: turnSpan.left,
                              top: 0,
                              bottom: 0,
                              width: 1,
                              backgroundColor: colors.border,
                              opacity: 0.65,
                            }}
                          />
                        ) : null,
                      )}
                      {swimlaneLayout.breaks.map((brk, idx) => (
                        <View
                          key={`lanebrk:${idx}`}
                          pointerEvents="none"
                          style={{
                            position: "absolute",
                            left: brk.x,
                            top: 0,
                            bottom: 0,
                            width: brk.width,
                            backgroundColor: colors.surface1,
                            opacity: 0.7,
                          }}
                        />
                      ))}

                      {laneActions.map((action) => {
                        const blk = swimlaneLayout.blocksByActionId[action.actionId];
                        if (!blk) return null;
                        const isSelected = selectedActionId === action.actionId;
                        const blockColor =
                          action.status === "failed"
                            ? colors.statusDanger
                            : action.status === "canceled"
                              ? colors.statusWarning
                              : tint;
                        const baseTop = 4 + blk.subRow * 20;
                        const blockOpacity = isSelected
                          ? 1
                          : hasSelection
                            ? 0.28
                            : action.status === "running"
                              ? 0.82
                              : 1;

                        return (
                          <Pressable
                            key={action.actionId}
                            accessibilityRole="button"
                            accessibilityLabel={`时间轴块 #${action.turnIndex}.${action.turnActionIndex} ${action.name}`}
                            accessibilityState={{ selected: isSelected }}
                            onPress={() => selectAndLocateAction(action, true)}
                            style={
                              isSelected
                                ? {
                                    position: "absolute",
                                    left: blk.left,
                                    top: Math.max(1, baseTop - 3),
                                    height: 24,
                                    width: blk.width,
                                    zIndex: 10,
                                    borderRadius: 5,
                                    borderWidth: 2,
                                    borderColor: colors.foreground,
                                    backgroundColor: colors.surface0,
                                    padding: 1,
                                  }
                                : {
                                    position: "absolute",
                                    left: blk.left,
                                    top: baseTop,
                                    height: 18,
                                    width: blk.width,
                                    borderTopLeftRadius: blk.touchesPrevSameAxis ? 1 : 4,
                                    borderBottomLeftRadius: blk.touchesPrevSameAxis ? 1 : 4,
                                    borderTopRightRadius: blk.touchesNextSameAxis ? 1 : 4,
                                    borderBottomRightRadius: blk.touchesNextSameAxis ? 1 : 4,
                                    backgroundColor: blockColor,
                                    opacity: blockOpacity,
                                    justifyContent: "center",
                                    paddingHorizontal: 4,
                                  }
                            }
                          >
                            {isSelected ? (
                              <View
                                style={{
                                  flex: 1,
                                  borderRadius: 3,
                                  backgroundColor: blockColor,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  paddingHorizontal: 4,
                                  gap: 3,
                                }}
                              >
                                <View
                                  style={{
                                    width: 5,
                                    height: 5,
                                    borderRadius: 2.5,
                                    backgroundColor: colors.surface0,
                                    flexShrink: 0,
                                  }}
                                />
                                {blk.width >= 38 ? (
                                  <Text
                                    numberOfLines={1}
                                    style={{
                                      color: colors.surface0,
                                      fontSize: 9,
                                      lineHeight: 12,
                                      fontWeight: "800",
                                    }}
                                  >
                                    {action.name}
                                  </Text>
                                ) : null}
                              </View>
                            ) : blk.width >= 42 ? (
                              <Text
                                numberOfLines={1}
                                style={{
                                  color: colors.surface0,
                                  fontSize: 9,
                                  lineHeight: 12,
                                  fontWeight: "700",
                                }}
                              >
                                {action.name}
                              </Text>
                            ) : null}
                          </Pressable>
                        );
                      })}
                    </View>
                  );
                })}
              </View>
            </ScrollView>
          </View>
        </View>
      </View>

      <SectionHeader
        title="按轮动作记录"
        icon="ListTree"
        trailing={`点击泳道块或动作行展开 6 维检查器（共 ${filteredActions.length} 步）`}
        theme={theme}
      />
    </View>
  );

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <FlatList
        ref={ledgerListRef}
        style={{ flex: 1, minHeight: 0 }}
        contentContainerStyle={{ padding: pad, gap: 6 }}
        data={ledgerRows}
        keyExtractor={(item) => item.key}
        ListHeaderComponent={headerElement}
        onScrollToIndexFailed={(info) => {
          const rowLen = Math.max(54, info.averageItemLength || 58);
          ledgerListRef.current?.scrollToOffset({
            offset: Math.max(0, headerHeightRef.current + rowLen * info.index - 48),
            animated: true,
          });
        }}
        renderItem={({ item }) => {
          if (item.type === "turn") {
            const turn = item.turn;
            return (
              <View
                style={{
                  paddingTop: 6,
                  paddingBottom: 3,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: colors.foreground,
                      fontSize: 12,
                      lineHeight: 16,
                      fontWeight: "700",
                      fontVariant: ["tabular-nums"],
                      flexShrink: 0,
                    }}
                  >
                    {`第 ${turn.turnIndex} 轮`}
                  </Text>
                  {turn.promptExcerpt ? (
                    <Text
                      numberOfLines={1}
                      style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, flex: 1, minWidth: 0 }}
                    >
                      {turn.promptExcerpt}
                    </Text>
                  ) : null}
                </View>
                <Text
                  numberOfLines={1}
                  style={{
                    color: colors.foregroundMuted,
                    fontSize: 11,
                    lineHeight: 15,
                    fontVariant: ["tabular-nums"],
                    flexShrink: 0,
                  }}
                >
                  {[
                    turn.durationMs !== null ? formatDuration(turn.durationMs) : "运行中",
                    turn.costUsd !== null ? formatCost(turn.costUsd) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </View>
            );
          }

        const action = item.action;
        const selected = selectedActionId === action.actionId;
        const laneTint = axisColor(action.axis, theme);
        const laneMeta = TIMELINE_AXIS_META[action.axis];

        let trailingStatus = action.durationMs !== null ? formatDuration(action.durationMs) : "运行中";
        let trailingColor = action.status === "running" ? colors.accent : colors.foregroundMuted;
        if (action.status === "failed") {
          trailingColor = colors.statusDanger;
          trailingStatus =
            action.exitCode !== null
              ? `exit ${action.exitCode} · ${formatDuration(action.durationMs)}`
              : `失败 · ${formatDuration(action.durationMs)}`;
        }

        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`动作行 #${action.turnIndex}.${action.turnActionIndex} ${action.name}`}
            accessibilityState={{ selected }}
            onPress={() => selectAndLocateAction(action, false)}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: 6,
              backgroundColor: selected ? colors.surface2 : colors.surface1,
              borderTopWidth: selected ? 1.5 : 1,
              borderRightWidth: selected ? 1.5 : 1,
              borderBottomWidth: selected ? 1.5 : 1,
              borderLeftWidth: selected ? 4 : 1,
              borderColor: selected ? colors.accent : action.status === "failed" ? colors.statusDanger : colors.border,
              opacity: hasSelection && !selected ? 0.62 : 1,
              gap: 3,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
                {selected ? (
                  <View
                    style={{
                      paddingHorizontal: 5,
                      paddingVertical: 1,
                      borderRadius: 4,
                      backgroundColor: colors.accent,
                      flexShrink: 0,
                    }}
                  >
                    <Text style={{ color: colors.surface0, fontSize: 9, lineHeight: 13, fontWeight: "700" }}>
                      当前选中
                    </Text>
                  </View>
                ) : (
                  <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: laneTint, flexShrink: 0 }} />
                )}
                <Text
                  style={{
                    color: selected ? colors.accent : colors.foregroundMuted,
                    fontSize: 11,
                    lineHeight: 15,
                    fontWeight: selected ? "700" : "400",
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {`#${action.turnIndex}.${action.turnActionIndex}`}
                </Text>
                <Text
                  numberOfLines={1}
                  style={{
                    color: colors.foreground,
                    fontSize: 12,
                    lineHeight: 16,
                    fontWeight: selected ? "700" : "600",
                    flexShrink: 1,
                  }}
                >
                  {action.name}
                </Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, flexShrink: 0 }}>
                  {laneMeta.shortLabel}
                </Text>
                {action.checkKind ? (
                  <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, flexShrink: 0 }}>
                    {CHECK_KIND_LABELS[action.checkKind]}
                  </Text>
                ) : null}
              </View>
              <Text
                style={{
                  color: selected && action.status !== "failed" ? colors.accent : trailingColor,
                  fontSize: 11,
                  lineHeight: 15,
                  fontWeight: "600",
                  fontVariant: ["tabular-nums"],
                  flexShrink: 0,
                }}
              >
                {trailingStatus}
              </Text>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, flex: 1 }}>
                {action.target ? `${action.target} — ${action.summary}` : action.summary}
              </Text>
              {action.linesAdded > 0 || action.linesRemoved > 0 ? (
                <Text style={{ color: colors.foreground, fontSize: 10, lineHeight: 14, fontVariant: ["tabular-nums"] }}>
                  {`+${action.linesAdded} / -${action.linesRemoved}`}
                </Text>
              ) : (
                <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontVariant: ["tabular-nums"] }}>
                  {`~${formatTokens(action.estimatedTokens)}`}
                </Text>
              )}
            </View>
          </Pressable>
        );
      }}
    />

      {visibleSelectedAction ? (
        <View
          style={{
            maxHeight: "48%",
            borderTopWidth: 1,
            borderTopColor: colors.border,
            backgroundColor: colors.surface0,
          }}
        >
          <ScrollView contentContainerStyle={{ padding: pad }}>
            <ActionDetailInspector
              action={visibleSelectedAction}
              detailState={detailState}
              theme={theme}
              defaultTab="overview"
              crossJumpLabel="在上下文查看此步"
              crossJumpAccessibilityLabel="在上下文查看此步"
              onCrossJump={() =>
                onCrossJump({
                  tab: "context",
                  turnKey: visibleSelectedAction.turnKey,
                  turnIndex: visibleSelectedAction.turnIndex,
                  actionId: visibleSelectedAction.actionId,
                  seqStart: visibleSelectedAction.seqStart,
                })
              }
              onExpandFull={() => {
                void onLoadActionDetail({
                  actionId: visibleSelectedAction.actionId,
                  seqStart: visibleSelectedAction.seqStart,
                  seqEnd: visibleSelectedAction.seqEnd,
                  callId: visibleSelectedAction.callId,
                  status: visibleSelectedAction.status,
                  expandFull: true,
                });
              }}
              onLoadNextChunk={(nextCharOffset) => {
                void onLoadActionDetail({
                  actionId: visibleSelectedAction.actionId,
                  seqStart: visibleSelectedAction.seqStart,
                  seqEnd: visibleSelectedAction.seqEnd,
                  callId: visibleSelectedAction.callId,
                  status: visibleSelectedAction.status,
                  expandFull: true,
                  charOffset: nextCharOffset,
                });
              }}
              onClose={() => {
                cancelPendingScroll();
                setSelectedActionId(null);
                onClearActionDetail();
              }}
            />
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

function KpiPill({
  label,
  value,
  tone = "default",
  theme,
}: {
  label: string;
  value: string;
  tone?: "default" | "ok" | "warning" | "danger";
  theme: PluginTheme;
}) {
  const color = tone === "default" ? theme.colors.foreground : toneColor(theme, tone);
  return (
    <View style={{ flex: 1, minWidth: 96, gap: 2 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 14 }}>{label}</Text>
      <Text style={{ color, fontSize: 13, lineHeight: 18, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
        {value}
      </Text>
    </View>
  );
}
