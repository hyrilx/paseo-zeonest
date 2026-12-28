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
  type TimelineAxisId,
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
  sortByHealthSeverity,
  TIMELINE_AXIS_META,
} from "../shared/format";
import { ActionDetailInspector } from "./action-inspector";
import { axisColor, computeDockedPaneBudget, toneColor, type DeepLinkJumpTarget } from "./insights-view";
import type { SessionPanelIntent } from "./panel-intent";
import type { ActionDetailRequest, ActionDetailState } from "./use-session-inspection";

type LedgerRow =
  | { key: string; type: "turn"; turn: TimelineTurnPartition }
  | { key: string; type: "action"; action: TimelineActionNode };

// Exact single-line fixed row geometry for O(1) virtualized FlatList layout & zero cumulative scroll drift
const TURN_ROW_HEIGHT = 28;
const TURN_ROW_MARGIN_TOP = 4;
const ACTION_ROW_HEIGHT = 52;
const LEDGER_ROW_MARGIN_BOTTOM = 5;
const TURN_ROW_SLOT = TURN_ROW_MARGIN_TOP + TURN_ROW_HEIGHT + LEDGER_ROW_MARGIN_BOTTOM; // 37
const ACTION_ROW_SLOT = ACTION_ROW_HEIGHT + LEDGER_ROW_MARGIN_BOTTOM; // 57

type TimelineStatusFilter = "all" | "failed" | "tools" | "thinking";

function matchesStatusFilter(action: TimelineActionNode, filter: TimelineStatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "failed") return action.status === "failed" || action.status === "canceled";
  if (filter === "tools") return action.itemType === "tool_call";
  return action.axis === "thinking";
}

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
  const [statusFilter, setStatusFilter] = useState<TimelineStatusFilter>("all");
  const [axisFilter, setAxisFilter] = useState<"all" | TimelineAxisId>("all");
  const [swimlaneCollapsed, setSwimlaneCollapsed] = useState(false);
  const [selectedActionId, setSelectedActionId] = useState<string | null>(null);
  const [unavailableWarning, setUnavailableWarning] = useState<string | null>(null);
  const [pendingScrollActionId, setPendingScrollActionId] = useState<string | null>(null);
  const [locateSeq, setLocateSeq] = useState<number>(0);
  const [tabHeight, setTabHeight] = useState<number>(0);
  const [swimlaneCardLayout, setSwimlaneCardLayout] = useState<{ y: number; height: number }>({ y: 0, height: 0 });

  const ledgerListRef = useRef<NativeFlatList<LedgerRow> | null>(null);
  const cockpitScrollRef = useRef<NativeScrollView | null>(null);
  const swimlaneScrollRef = useRef<NativeScrollView | null>(null);
  const cockpitScrollYRef = useRef<number>(0);
  const cockpitViewportHeightRef = useRef<number>(0);
  const swimlaneGridTopInCardRef = useRef<number>(0);
  const ledgerScrollYRef = useRef<number>(0);
  const ledgerViewportHeightRef = useRef<number>(0);
  const inspectorHeightRef = useRef<number>(0);
  const programmaticScrollRef = useRef<{ minY: number; maxY: number; targetY: number; until: number } | null>(null);
  const activeRevealTargetRef = useRef<{ actionId: string; mode: "locate" | "reveal" } | null>(null);
  const pendingScrollModeRef = useRef<"locate" | "reveal">("locate");
  const settleScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAgentIdRef = useRef<string | null>(inspection?.agentId ?? null);
  const resolvedIntentSeqRef = useRef<number>(-1);
  const lastAttemptedIntentRevRef = useRef<string | null>(null);

  const cancelPendingScroll = useCallback(() => {
    if (settleScrollTimerRef.current !== null) {
      clearTimeout(settleScrollTimerRef.current);
      settleScrollTimerRef.current = null;
    }
    activeRevealTargetRef.current = null;
    programmaticScrollRef.current = null;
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
    setStatusFilter("all");
    setAxisFilter("all");
    setSwimlaneCollapsed(false);
    setSwimlaneCardLayout({ y: 0, height: 0 });
    ledgerScrollYRef.current = 0;
    inspectorHeightRef.current = 0;
    programmaticScrollRef.current = null;
    activeRevealTargetRef.current = null;
    setUnavailableWarning(null);
  }, [cancelPendingScroll, inspection?.agentId]);

  const timeline = inspection?.timeline ?? null;

  useEffect(() => {
    if (!timeline) return;
    if (turnFilter !== "all" && !timeline.turns.some((t) => t.turnKey === turnFilter)) {
      setTurnFilter("all");
    }
    if (axisFilter !== "all" && !timeline.actions.some((a) => a.axis === axisFilter)) {
      setAxisFilter("all");
    }
  }, [axisFilter, timeline, turnFilter]);

  const turnScopedActions = useMemo(() => {
    if (!timeline) return [];
    if (turnFilter === "all") return timeline.actions;
    return timeline.actions.filter((a) => a.turnKey === turnFilter);
  }, [timeline, turnFilter]);

  const turnScopedTurns = useMemo(() => {
    if (!timeline) return [];
    if (turnFilter === "all") return timeline.turns;
    return timeline.turns.filter((t) => t.turnKey === turnFilter);
  }, [timeline, turnFilter]);

  const filteredActions = useMemo(() => {
    return turnScopedActions.filter((action) => {
      if (!matchesStatusFilter(action, statusFilter)) return false;
      if (axisFilter !== "all" && action.axis !== axisFilter) return false;
      return true;
    });
  }, [axisFilter, statusFilter, turnScopedActions]);

  const ledgerRows = useMemo<LedgerRow[]>(() => {
    if (!timeline) return [];
    const actionsByTurn = new Map<string, TimelineActionNode[]>();
    for (const action of filteredActions) {
      const list = actionsByTurn.get(action.turnKey);
      if (list) list.push(action);
      else actionsByTurn.set(action.turnKey, [action]);
    }
    const rows: LedgerRow[] = [];
    for (const turn of turnScopedTurns) {
      const list = actionsByTurn.get(turn.turnKey);
      if (!list || list.length === 0) continue;
      rows.push({ key: `turn:${turn.turnKey}`, type: "turn", turn });
      for (const action of list) {
        rows.push({ key: `action:${action.actionId}`, type: "action", action });
      }
    }
    return rows;
  }, [filteredActions, timeline, turnScopedTurns]);

  const selectedAction = useMemo(
    () => timeline?.actions.find((a) => a.actionId === selectedActionId) ?? null,
    [selectedActionId, timeline],
  );

  const visibleSelectedAction = useMemo(
    () => filteredActions.find((a) => a.actionId === selectedActionId) ?? null,
    [filteredActions, selectedActionId],
  );

  const ledgerOffsets = useMemo(() => {
    const offsets: number[] = [];
    let y = 0;
    for (const row of ledgerRows) {
      offsets.push(y);
      y += row.type === "turn" ? TURN_ROW_SLOT : ACTION_ROW_SLOT;
    }
    return offsets;
  }, [ledgerRows]);

  const clearSelection = useCallback(() => {
    cancelPendingScroll();
    inspectorHeightRef.current = 0;
    setSelectedActionId(null);
    onClearActionDetail();
  }, [cancelPendingScroll, onClearActionDetail]);

  useEffect(() => {
    if (!visibleSelectedAction) {
      inspectorHeightRef.current = 0;
    }
  }, [visibleSelectedAction]);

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

  const applyStatusFilter = useCallback(
    (nextStatus: TimelineStatusFilter) => {
      cancelPendingScroll();
      setStatusFilter(nextStatus);
      if (selectedAction && !matchesStatusFilter(selectedAction, nextStatus)) {
        setSelectedActionId(null);
        onClearActionDetail();
      }
    },
    [cancelPendingScroll, onClearActionDetail, selectedAction],
  );

  const applyAxisFilter = useCallback(
    (nextAxis: "all" | TimelineAxisId) => {
      cancelPendingScroll();
      setAxisFilter(nextAxis);
      if (nextAxis !== "all" && selectedAction && selectedAction.axis !== nextAxis) {
        setSelectedActionId(null);
        onClearActionDetail();
      }
    },
    [cancelPendingScroll, onClearActionDetail, selectedAction],
  );

  const selectAndLocateAction = useCallback(
    (
      action: TimelineActionNode,
      options: { shouldScroll?: boolean; revealIfObscured?: boolean; toggle?: boolean } = {},
    ) => {
      const { shouldScroll = true, revealIfObscured = false, toggle = false } = options;
      if (toggle && selectedActionId === action.actionId) {
        clearSelection();
        return;
      }

      // Preserve measured inspectorHeightRef while the same overlay drawer remains mounted;
      // it is cleared on actual unmount (`!visibleSelectedAction` effect / clearSelection).
      setSelectedActionId(action.actionId);
      if (turnFilter !== "all" && turnFilter !== action.turnKey) {
        setTurnFilter("all");
      }
      if (!matchesStatusFilter(action, statusFilter)) {
        setStatusFilter("all");
      }
      if (axisFilter !== "all" && axisFilter !== action.axis) {
        setAxisFilter("all");
      }

      if (shouldScroll || revealIfObscured) {
        if (settleScrollTimerRef.current !== null) {
          clearTimeout(settleScrollTimerRef.current);
          settleScrollTimerRef.current = null;
        }
        const nextMode = shouldScroll ? "locate" : "reveal";
        pendingScrollModeRef.current = nextMode;
        activeRevealTargetRef.current = { actionId: action.actionId, mode: nextMode };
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
    [
      axisFilter,
      cancelPendingScroll,
      clearSelection,
      onClearActionDetail,
      onLoadActionDetail,
      selectedActionId,
      statusFilter,
      turnFilter,
    ],
  );

  const paneBudget = computeDockedPaneBudget(tabHeight, compact, visibleSelectedAction !== null);

  const scrollLedgerToActionId = useCallback(
    (targetActionId: string, mode: "locate" | "reveal"): boolean => {
      const idx = ledgerRows.findIndex(
        (row) => row.type === "action" && row.action.actionId === targetActionId,
      );
      if (idx < 0) return false;

      const viewportH = ledgerViewportHeightRef.current;
      if (viewportH > 0) {
        const top = ledgerOffsets[idx] ?? 0;
        const bottom = top + ACTION_ROW_HEIGHT;
        const drawerH =
          inspectorHeightRef.current > 0 ? inspectorHeightRef.current : paneBudget.drawerEstimateHeight;
        // True physical unobscured viewport height above the floating overlay drawer (no artificial floor)
        const safeVisibleH = Math.max(0, viewportH - drawerH);
        const curY = programmaticScrollRef.current?.targetY ?? ledgerScrollYRef.current;

        // Already fully visible inside the unobscured viewport above the floating drawer -> zero jump!
        if (safeVisibleH >= ACTION_ROW_HEIGHT + 12 && top >= curY + 4 && bottom <= curY + safeVisibleH - 8) {
          return true;
        }

        const targetY =
          safeVisibleH < ACTION_ROW_HEIGHT + 12 || top < curY + 4
            ? Math.max(0, top - 12)
            : Math.max(0, Math.min(top - 12, bottom - safeVisibleH + 12));
        if (Math.abs(targetY - curY) < 1) {
          return true;
        }
        const fromY = ledgerScrollYRef.current;
        programmaticScrollRef.current = {
          minY: Math.min(fromY, targetY) - 6,
          maxY: Math.max(fromY, targetY) + 6,
          targetY,
          until: Date.now() + 600,
        };
        ledgerListRef.current?.scrollToOffset({ offset: targetY, animated: true });
        ledgerScrollYRef.current = targetY;
        return true;
      }

      if (mode === "reveal") {
        return true;
      }
      try {
        ledgerListRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.25 });
      } catch {
        const fallbackOffset = Math.max(0, (ledgerOffsets[idx] ?? idx * ACTION_ROW_SLOT) - 36);
        const fromY = ledgerScrollYRef.current;
        programmaticScrollRef.current = {
          minY: Math.min(fromY, fallbackOffset) - 6,
          maxY: Math.max(fromY, fallbackOffset) + 6,
          targetY: fallbackOffset,
          until: Date.now() + 600,
        };
        ledgerListRef.current?.scrollToOffset({
          offset: fallbackOffset,
          animated: true,
        });
      }
      return true;
    },
    [ledgerOffsets, ledgerRows, paneBudget.drawerEstimateHeight],
  );

  const scrollLedgerToActionIdRef = useRef(scrollLedgerToActionId);
  scrollLedgerToActionIdRef.current = scrollLedgerToActionId;

  useEffect(() => {
    if (!pendingScrollActionId) return;
    const targetActionId = pendingScrollActionId;
    const mode = pendingScrollModeRef.current;
    if (!scrollLedgerToActionId(targetActionId, mode)) return;

    setPendingScrollActionId(null);
    if (settleScrollTimerRef.current !== null) {
      clearTimeout(settleScrollTimerRef.current);
    }
    // Gentle re-check once floating overlay drawer measures its actual rendered height (guarded against cancellation)
    settleScrollTimerRef.current = setTimeout(() => {
      settleScrollTimerRef.current = null;
      if (activeRevealTargetRef.current?.actionId !== targetActionId) return;
      scrollLedgerToActionIdRef.current(targetActionId, mode);
    }, 85);
  }, [locateSeq, pendingScrollActionId, scrollLedgerToActionId]);

  useEffect(() => {
    if (!activeIntent || activeIntent.tab !== "timeline" || !inspection) return;
    if (resolvedIntentSeqRef.current === activeIntent.intentSeq) return;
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
        selectAndLocateAction(matched, { shouldScroll: true, toggle: false });
      } else if (!pendingRefresh) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        setUnavailableWarning("目标动作已被撤回或超出当前加载窗口，已定位到最新可用记录。");
        setTurnFilter("all");
        setStatusFilter("all");
        setAxisFilter("all");
        const fallback =
          (activeIntent.turnKey ? actions.filter((a) => a.turnKey === activeIntent.turnKey).at(-1) : undefined) ??
          actions.at(-1);
        if (fallback) {
          selectAndLocateAction(fallback, { shouldScroll: false, toggle: false });
        }
      }
      return;
    }

    if (activeIntent.turnKey) {
      const matchedTurn = inspection.timeline.turns.find((t) => t.turnKey === activeIntent.turnKey);
      if (matchedTurn) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        setUnavailableWarning(null);
        setStatusFilter("all");
        setAxisFilter("all");
        applyTurnFilter(matchedTurn.turnKey);
      } else if (!pendingRefresh) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        setUnavailableWarning("目标轮次已被撤回或超出当前加载窗口，已展示全部可用轮次。");
        setStatusFilter("all");
        setAxisFilter("all");
        applyTurnFilter("all");
      }
      return;
    }
    if (activeIntent.turnIndex !== null && activeIntent.turnIndex !== undefined) {
      const matchedTurn = inspection.timeline.turns.find((t) => t.turnIndex === activeIntent.turnIndex);
      if (matchedTurn) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        setUnavailableWarning(null);
        setStatusFilter("all");
        setAxisFilter("all");
        applyTurnFilter(matchedTurn.turnKey);
      } else if (!pendingRefresh) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        setUnavailableWarning("目标轮次已被撤回或超出当前加载窗口，已展示全部可用轮次。");
        setStatusFilter("all");
        setAxisFilter("all");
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
    const set = new Set(turnScopedActions.map((a) => a.axis));
    return TIMELINE_AXES.filter((axis) => set.has(axis));
  }, [timeline, turnFilter, turnScopedActions]);

  const collapsedEmptyAxes = Math.max(0, TIMELINE_AXES.length - activeAxes.length);

  const labelColumnWidth = compact ? 74 : 84;
  const [measuredViewportWidth, setMeasuredViewportWidth] = useState<number>(0);
  const effectiveViewportWidth = measuredViewportWidth > 40 ? measuredViewportWidth : compact ? 250 : 340;

  const swimlaneLayout = useMemo(() => {
    const fallbackNow = inspection?.generatedAt ?? Date.now();
    return buildSwimlaneLayout(turnScopedTurns, turnScopedActions, effectiveViewportWidth, {
      minStageWidth: compact ? 16 : 20,
      now: fallbackNow,
    });
  }, [compact, effectiveViewportWidth, inspection?.generatedAt, turnScopedActions, turnScopedTurns]);

  const selectedBlock = visibleSelectedAction
    ? swimlaneLayout.blocksByActionId[visibleSelectedAction.actionId] ?? null
    : null;

  const concurrentSiblings = useMemo(() => {
    if (!selectedBlock || selectedBlock.concurrentGroupIds.length < 2) return [] as TimelineActionNode[];
    const byId = new Map(turnScopedActions.map((a) => [a.actionId, a]));
    return selectedBlock.concurrentGroupIds
      .map((id) => byId.get(id))
      .filter((a): a is TimelineActionNode => Boolean(a));
  }, [selectedBlock, turnScopedActions]);

  const selectableTurns = useMemo(() => {
    if (!timeline) return [];
    const turnKeysWithActions = new Set(timeline.actions.map((a) => a.turnKey));
    return timeline.turns.filter((t) => turnKeysWithActions.has(t.turnKey));
  }, [timeline]);

  const activeTurnMeta = useMemo(
    () => (turnFilter === "all" ? null : selectableTurns.find((t) => t.turnKey === turnFilter) ?? null),
    [selectableTurns, turnFilter],
  );

  useEffect(() => {
    if (!visibleSelectedAction || swimlaneCollapsed) return;
    const blk = swimlaneLayout.blocksByActionId[visibleSelectedAction.actionId];
    if (blk && swimlaneLayout.trackWidth > effectiveViewportWidth) {
      const targetX = Math.max(
        0,
        Math.min(
          swimlaneLayout.trackWidth - effectiveViewportWidth,
          Math.round(blk.left + blk.width / 2 - effectiveViewportWidth / 2),
        ),
      );
      swimlaneScrollRef.current?.scrollTo({ x: targetX, animated: true });
    }
    const axisIdx = activeAxes.indexOf(visibleSelectedAction.axis);
    if (axisIdx >= 0 && blk) {
      const cockpitBudgetH =
        cockpitViewportHeightRef.current > 0
          ? cockpitViewportHeightRef.current
          : typeof paneBudget.cockpitMaxHeight === "number"
            ? paneBudget.cockpitMaxHeight
            : 0;
      if (swimlaneCardLayout.y > 0 && cockpitBudgetH > 0) {
        // Swimlane has no inner vertical scroll; check whether the selected block's exact vertical rectangle
        // `[blockTop, blockBottom]` is already visible inside the outer cockpit viewport `[curY, curY + cockpitBudgetH]`.
        const gridTopInCard = swimlaneGridTopInCardRef.current > 0 ? swimlaneGridTopInCardRef.current : 28;
        let axisTopInCard = gridTopInCard + 20 + 3; // 20px turn ruler + 3px lane gap
        for (let i = 0; i < axisIdx; i += 1) {
          axisTopInCard += (swimlaneLayout.laneHeightByAxis[activeAxes[i]!] ?? 18) + 3;
        }
        const blockTop = swimlaneCardLayout.y + axisTopInCard + blk.top;
        const blockBottom = blockTop + blk.height;
        const curY = cockpitScrollYRef.current;
        const padMargin = 6;
        if (blockTop < curY + padMargin) {
          const targetCockpitY = Math.max(0, Math.round(blockTop - 12));
          cockpitScrollYRef.current = targetCockpitY;
          cockpitScrollRef.current?.scrollTo({
            y: targetCockpitY,
            animated: true,
          });
        } else if (blockBottom > curY + cockpitBudgetH - padMargin) {
          const targetCockpitY = Math.max(0, Math.round(blockBottom - cockpitBudgetH + 12));
          cockpitScrollYRef.current = targetCockpitY;
          cockpitScrollRef.current?.scrollTo({
            y: targetCockpitY,
            animated: true,
          });
        }
      }
    }
  }, [
    activeAxes,
    effectiveViewportWidth,
    locateSeq,
    paneBudget.cockpitMaxHeight,
    swimlaneCardLayout,
    swimlaneCollapsed,
    swimlaneLayout,
    visibleSelectedAction,
  ]);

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

  const failedActionsCount = turnScopedActions.filter((a) => a.status === "failed" || a.status === "canceled").length;
  const totalFailedCount = timeline.actions.filter((a) => a.status === "failed").length;
  const sortedHighlights = sortByHealthSeverity(timeline.highlights);
  const hasActiveFilters = turnFilter !== "all" || statusFilter !== "all" || axisFilter !== "all";

  const handleHighlightPress = (hl: TimelineHighlight) => {
    const target =
      (hl.actionId ? timeline.actions.find((a) => a.actionId === hl.actionId) : undefined) ??
      (hl.seqStart !== null ? timeline.actions.find((a) => a.seqStart === hl.seqStart) : undefined) ??
      (hl.actionId === null && hl.seqStart === null
        ? timeline.actions.find((a) => a.turnIndex === hl.turnIndex)
        : undefined);
    if (target) {
      setUnavailableWarning(null);
      selectAndLocateAction(target, { shouldScroll: true, toggle: false });
    } else {
      setUnavailableWarning("目标动作已被撤回或超出当前加载窗口，已定位到最新可用记录。");
    }
  };

  const hasSelection = visibleSelectedAction !== null;
  const selectedAxis = visibleSelectedAction?.axis ?? null;

  const statusOptions: ReadonlyArray<{ id: TimelineStatusFilter; label: string }> = [
    { id: "all", label: "全部" },
    { id: "failed", label: failedActionsCount > 0 ? `仅异常 (${failedActionsCount})` : "仅异常" },
    { id: "tools", label: "工具" },
    { id: "thinking", label: "思考" },
  ];

  return (
    <View
      style={{ flex: 1, minHeight: 0, position: "relative" }}
      onLayout={(e) => {
        const nextH = Math.floor(e.nativeEvent.layout.height);
        if (nextH > 0 && Math.abs(nextH - tabHeight) >= 4) {
          setTabHeight(nextH);
        }
      }}
    >
      {/* Docked Fixed Top Cockpit — bounded so ledger below ALWAYS retains usable height even on compact short screens */}
      <View
        style={{
          flexShrink: 0,
          maxHeight: paneBudget.cockpitMaxHeight,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
          backgroundColor: colors.surface0,
        }}
      >
        <ScrollView
          ref={cockpitScrollRef}
          nestedScrollEnabled
          onLayout={(e) => {
            const nextH = Math.round(e.nativeEvent.layout.height);
            if (nextH > 0) cockpitViewportHeightRef.current = nextH;
          }}
          onScroll={(e) => {
            cockpitScrollYRef.current = Math.max(0, e.nativeEvent.contentOffset.y);
          }}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: pad,
            paddingTop: 10,
            paddingBottom: 8,
            gap: 8,
          }}
        >
        {unavailableWarning ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 9,
              paddingVertical: 6,
              borderRadius: 6,
              backgroundColor: colors.surface1,
              borderLeftWidth: 3,
              borderLeftColor: colors.statusWarning,
            }}
          >
            <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, flex: 1 }}>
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

        {/* Row 1: Compact Single-Band Telemetry KPI Strip */}
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 7,
            borderRadius: 7,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
          }}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, flex: 1, minWidth: 0 }}>
            <InlineKpi label="动作" value={`${timeline.actions.length} 步/${timeline.turns.length} 轮`} theme={theme} />
            <InlineKpi label="活跃" value={formatDuration(timeline.totalActiveMs)} theme={theme} />
            <InlineKpi
              label="并发省"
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
            <InlineKpi
              label="失败"
              value={`${totalFailedCount} 步`}
              tone={totalFailedCount > 0 ? "danger" : "default"}
              theme={theme}
            />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            {inspection?.localBacked ? (
              <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: colors.surface2 }}>
                <Text style={{ color: colors.statusSuccess, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>
                  {`完整历史已由本地偏移索引接管（零截断 · ${inspection.loadedEntries} 条）`}
                </Text>
              </View>
            ) : inspection?.truncated ? (
              <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14 }}>
                {`长会话保护 · 最近 ${inspection.loadedEntries} 条`}
              </Text>
            ) : null}
            {timeline.subagentTree && timeline.subagentTree.totalDescendants > 0 ? (
              <View
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 2,
                  borderRadius: 4,
                  backgroundColor: colors.surface2,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <Icon name="Network" size={10} color={axisColor("agent", theme)} />
                <Text style={{ color: colors.foreground, fontSize: 10, lineHeight: 14, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                  {`含 ${timeline.subagentTree.totalDescendants} 个子 Agent / Swarm 会话 · ${timeline.subagentTree.aggregateSteps} 步`}
                </Text>
              </View>
            ) : null}
          </View>
        </View>

        {/* Row 2: Compact Horizontal Highlight Chips Strip */}
        {sortedHighlights.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {sortedHighlights.map((hl) => {
              const accent = toneColor(theme, hl.tone);
              return (
                <Pressable
                  key={hl.id}
                  accessibilityRole="button"
                  accessibilityLabel={`时间轴重点：${hl.title}`}
                  onPress={() => handleHighlightPress(hl)}
                  style={{
                    minHeight: 28,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 6,
                    backgroundColor: colors.surface1,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderLeftWidth: 3,
                    borderLeftColor: accent,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>
                    {hl.title}
                  </Text>
                  {hl.badge ? (
                    <Text style={{ color: accent, fontSize: 10, lineHeight: 14, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
                      {hl.badge}
                    </Text>
                  ) : null}
                  <Icon name="LocateFixed" size={11} color={colors.foregroundMuted} />
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {/* Row 3 (Collapsed Fallback): Turn Filter Pills — when swimlane is expanded, turn filtering lives directly in the swimlane top ruler to save vertical space */}
        {swimlaneCollapsed ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 5 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="筛选轮次：全部"
              onPress={() => applyTurnFilter("all")}
              style={{
                minHeight: 24,
                paddingHorizontal: 8,
                borderRadius: 12,
                backgroundColor: turnFilter === "all" ? colors.foreground : colors.surface1,
                borderWidth: 1,
                borderColor: turnFilter === "all" ? colors.foreground : colors.border,
                justifyContent: "center",
              }}
            >
              <Text
                style={{
                  color: turnFilter === "all" ? colors.surface0 : colors.foreground,
                  fontSize: 10.5,
                  lineHeight: 14,
                  fontWeight: "600",
                }}
              >
                {`全部轮次 (${selectableTurns.length})`}
              </Text>
            </Pressable>
            {selectableTurns.map((turn) => {
              const active = turnFilter === turn.turnKey;
              return (
                <Pressable
                  key={turn.turnKey}
                  accessibilityRole="button"
                  accessibilityLabel={`筛选轮次：第 ${turn.turnIndex} 轮`}
                  accessibilityState={{ selected: active }}
                  onPress={() => applyTurnFilter(active ? "all" : turn.turnKey)}
                  style={{
                    minHeight: 24,
                    paddingHorizontal: 8,
                    borderRadius: 12,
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
                      fontSize: 10.5,
                      lineHeight: 14,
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
                        fontSize: 9.5,
                        lineHeight: 13,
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
        ) : null}

        {/* Row 4: Quick Status/Kind Segmented Filter + Active Turn/Axis Pills + Swimlane Collapse Toggle */}
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 2,
                padding: 2,
                borderRadius: 6,
                backgroundColor: colors.surface2,
              }}
            >
              {statusOptions.map((opt) => {
                const active = statusFilter === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    accessibilityRole="button"
                    accessibilityLabel={`时间轴筛选：${opt.label}`}
                    accessibilityState={{ selected: active }}
                    onPress={() => applyStatusFilter(opt.id)}
                    style={{
                      minHeight: 24,
                      paddingHorizontal: 7,
                      borderRadius: 4,
                      backgroundColor: active ? colors.surface0 : "transparent",
                      justifyContent: "center",
                    }}
                  >
                    <Text
                      style={{
                        color:
                          active
                            ? colors.foreground
                            : opt.id === "failed" && failedActionsCount > 0
                              ? colors.statusDanger
                              : colors.foregroundMuted,
                        fontSize: 10,
                        lineHeight: 14,
                        fontWeight: active ? "700" : "500",
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {activeTurnMeta ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`清除轮次筛选：第 ${activeTurnMeta.turnIndex} 轮`}
                onPress={() => applyTurnFilter("all")}
                style={{
                  minHeight: 24,
                  paddingHorizontal: 7,
                  borderRadius: 5,
                  backgroundColor: colors.surface2,
                  borderWidth: 1,
                  borderColor: colors.accent,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <Text style={{ color: colors.accent, fontSize: 10, lineHeight: 14, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
                  {`第 ${activeTurnMeta.turnIndex} 轮`}
                </Text>
                <Icon name="X" size={10} color={colors.accent} />
              </Pressable>
            ) : null}

            {axisFilter !== "all" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`清除泳道筛选：${TIMELINE_AXIS_META[axisFilter].shortLabel}`}
                onPress={() => applyAxisFilter("all")}
                style={{
                  minHeight: 24,
                  paddingHorizontal: 7,
                  borderRadius: 5,
                  backgroundColor: colors.surface2,
                  borderWidth: 1,
                  borderColor: colors.accent,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: axisColor(axisFilter, theme) }} />
                <Text style={{ color: colors.accent, fontSize: 10, lineHeight: 14, fontWeight: "700" }}>
                  {`泳道：${TIMELINE_AXIS_META[axisFilter].shortLabel}`}
                </Text>
                <Icon name="X" size={10} color={colors.accent} />
              </Pressable>
            ) : null}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="切换折叠执行泳道"
            onPress={() =>
              setSwimlaneCollapsed((prev) => {
                const next = !prev;
                if (next) {
                  setSwimlaneCardLayout({ y: 0, height: 0 });
                  swimlaneGridTopInCardRef.current = 0;
                }
                return next;
              })
            }
            style={{
              minHeight: 26,
              paddingHorizontal: 8,
              borderRadius: 5,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
            }}
          >
            <Icon name="GanttChart" size={11} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foreground, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>
              {swimlaneCollapsed ? `展开泳道 (${activeAxes.length} 轴)` : "收起泳道"}
            </Text>
            <Icon name={swimlaneCollapsed ? "ChevronDown" : "ChevronUp"} size={11} color={colors.foregroundMuted} />
          </Pressable>
        </View>

        {/* Row 5: Collapsible Adaptive B2 9-Axis Swimlane Chart (NO inner vertical scroll; clickable turn ruler!) */}
        {!swimlaneCollapsed ? (
          <View
            onLayout={(e) => {
              const nextY = Math.max(0, Math.round(e.nativeEvent.layout.y));
              const nextH = Math.max(0, Math.round(e.nativeEvent.layout.height));
              setSwimlaneCardLayout((prev) =>
                Math.abs(nextY - prev.y) >= 2 || Math.abs(nextH - prev.height) >= 2
                  ? { y: nextY, height: nextH }
                  : prev,
              );
            }}
            style={{
              padding: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
              gap: 5,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1, minWidth: 0 }}>
                <Icon name="GanttChart" size={12} color={colors.foregroundMuted} />
                <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "700", flexShrink: 0 }}>
                  执行泳道
                </Text>
                {!compact ? (
                  <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, flexShrink: 1 }}>
                    点轮次标尺/左轴筛选 · 再点已选块可取消
                  </Text>
                ) : null}
              </View>
              <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, flexShrink: 0 }}>
                {collapsedEmptyAxes > 0 ? `已自动折叠 ${collapsedEmptyAxes} 条空轴` : "9 轴全活跃"}
              </Text>
            </View>

            <View
              onLayout={(e) => {
                const nextY = Math.max(0, Math.round(e.nativeEvent.layout.y));
                if (nextY > 0) swimlaneGridTopInCardRef.current = nextY;
              }}
              style={{ flexDirection: "row", alignItems: "flex-start" }}
            >
              <View style={{ width: labelColumnWidth, gap: 3, paddingRight: 7 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="筛选轮次：全部"
                  accessibilityState={{ selected: turnFilter === "all" }}
                  onPress={() => applyTurnFilter("all")}
                  style={{
                    height: 20,
                    paddingHorizontal: 3,
                    borderRadius: 4,
                    flexDirection: "row",
                    alignItems: "center",
                    backgroundColor: turnFilter !== "all" ? colors.surface2 : "transparent",
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      color: turnFilter !== "all" ? colors.accent : colors.foregroundMuted,
                      fontSize: 10,
                      lineHeight: 14,
                      fontWeight: turnFilter !== "all" ? "700" : "600",
                    }}
                  >
                    {turnFilter === "all" ? `全部 (${selectableTurns.length})` : "全部 ↺"}
                  </Text>
                </Pressable>
                {activeAxes.map((axis) => {
                  const meta = TIMELINE_AXIS_META[axis];
                  const count = turnScopedActions.filter((a) => a.axis === axis).length;
                  const rowHeight = swimlaneLayout.laneHeightByAxis[axis] ?? 18;
                  const isAxisFiltered = axisFilter === axis;
                  const isAxisSelected = selectedAxis === axis || isAxisFiltered;
                  const dotColor = axisColor(axis, theme);
                  return (
                    <Pressable
                      key={axis}
                      accessibilityRole="button"
                      accessibilityLabel={`按泳道筛选：${meta.shortLabel}`}
                      accessibilityState={{ selected: isAxisFiltered }}
                      onPress={() => applyAxisFilter(isAxisFiltered ? "all" : axis)}
                      style={{
                        height: rowHeight,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 3,
                        paddingHorizontal: isAxisSelected ? 4 : 2,
                        borderRadius: 4,
                        backgroundColor: isAxisFiltered ? colors.foreground : isAxisSelected ? colors.surface2 : undefined,
                        borderLeftWidth: isAxisSelected && !isAxisFiltered ? 2 : 0,
                        borderLeftColor: isAxisSelected && !isAxisFiltered ? colors.accent : undefined,
                        opacity:
                          axisFilter !== "all"
                            ? isAxisFiltered
                              ? 1
                              : 0.45
                            : hasSelection && !isAxisSelected
                              ? 0.55
                              : 1,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}>
                        <View
                          style={{
                            width: 5,
                            height: 5,
                            borderRadius: 2.5,
                            backgroundColor: isAxisFiltered ? colors.surface0 : dotColor,
                            flexShrink: 0,
                          }}
                        />
                        <Text
                          numberOfLines={1}
                          style={{
                            color: isAxisFiltered ? colors.surface0 : isAxisSelected ? colors.accent : colors.foreground,
                            fontSize: 10.5,
                            lineHeight: 14,
                            fontWeight: isAxisSelected ? "700" : "500",
                            flexShrink: 1,
                          }}
                        >
                          {meta.shortLabel}
                        </Text>
                      </View>
                      <Text
                        style={{
                          color: isAxisFiltered ? colors.surface0 : isAxisSelected ? colors.accent : colors.foregroundMuted,
                          fontSize: 9.5,
                          lineHeight: 13,
                          fontWeight: isAxisSelected ? "700" : "400",
                          fontVariant: ["tabular-nums"],
                          flexShrink: 0,
                        }}
                      >
                        {count}
                      </Text>
                    </Pressable>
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
                  <View style={{ width: swimlaneLayout.trackWidth, gap: 3 }}>
                    <View
                      style={{
                        height: 20,
                        position: "relative",
                        backgroundColor: colors.surface2,
                        borderRadius: 4,
                        overflow: "hidden",
                      }}
                    >
                      {swimlaneLayout.turns.map((turnSpan, idx) => {
                        const isTurnActive = turnFilter === turnSpan.turnKey;
                        const labelText = `#${turnSpan.turnIndex}`;
                        const durationText =
                          turnSpan.durationMs !== null ? formatShortDuration(turnSpan.durationMs) : null;
                        const padX = turnSpan.width < 28 ? 2 : 5;
                        const labelFontSize = turnSpan.width < 24 ? 8.5 : 10;
                        const estimatedLabelWidth = labelText.length * (labelFontSize * 0.65);
                        const estimatedDurationWidth = durationText ? durationText.length * 5.8 + 4 : 0;
                        const showDuration =
                          durationText !== null &&
                          turnSpan.width >= padX * 2 + estimatedLabelWidth + estimatedDurationWidth + 4;
                        return (
                          <Pressable
                            key={turnSpan.turnKey}
                            accessibilityRole="button"
                            accessibilityLabel={`筛选轮次：第 ${turnSpan.turnIndex} 轮`}
                            accessibilityState={{ selected: isTurnActive }}
                            onPress={() => applyTurnFilter(isTurnActive ? "all" : turnSpan.turnKey)}
                            style={{
                              position: "absolute",
                              left: turnSpan.left,
                              top: 0,
                              bottom: 0,
                              width: turnSpan.width,
                              paddingHorizontal: padX,
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 4,
                              overflow: "hidden",
                              backgroundColor: isTurnActive ? colors.foreground : "transparent",
                              borderLeftWidth: idx > 0 ? 1 : 0,
                              borderLeftColor: colors.border,
                            }}
                          >
                            <Text
                              numberOfLines={1}
                              style={{
                                color: isTurnActive
                                  ? colors.surface0
                                  : turnSpan.failedCount > 0
                                    ? colors.statusDanger
                                    : colors.foreground,
                                fontSize: labelFontSize,
                                lineHeight: 14,
                                fontWeight: isTurnActive ? "700" : "600",
                                fontVariant: ["tabular-nums"],
                                flexShrink: 1,
                              }}
                            >
                              {labelText}
                            </Text>
                            {showDuration ? (
                              <Text
                                numberOfLines={1}
                                style={{
                                  color: isTurnActive ? colors.surface0 : colors.foregroundMuted,
                                  fontSize: 9.5,
                                  lineHeight: 13,
                                  fontVariant: ["tabular-nums"],
                                  opacity: isTurnActive ? 0.85 : 1,
                                  flexShrink: 0,
                                }}
                              >
                                {durationText}
                              </Text>
                            ) : null}
                          </Pressable>
                        );
                      })}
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
                      const laneActions = turnScopedActions.filter((a) => a.axis === axis);
                      const tint = axisColor(axis, theme);
                      const rowHeight = swimlaneLayout.laneHeightByAxis[axis] ?? 18;
                      const isAxisSelected = selectedAxis === axis || axisFilter === axis;
                      return (
                        <View
                          key={axis}
                          style={{
                            height: rowHeight,
                            position: "relative",
                            borderRadius: 4,
                            backgroundColor: isAxisSelected ? colors.surface2 : colors.surface0,
                            overflow: "hidden",
                          }}
                        >
                          {isAxisSelected ? (
                            <View
                              pointerEvents="none"
                              style={{
                                position: "absolute",
                                left: 0,
                                right: 0,
                                top: 0,
                                bottom: 0,
                                borderRadius: 4,
                                borderWidth: 1,
                                borderColor: colors.accent,
                                zIndex: 12,
                              }}
                            />
                          ) : null}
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
                            const passesLedgerFilters =
                              matchesStatusFilter(action, statusFilter) &&
                              (axisFilter === "all" || action.axis === axisFilter);
                            const blockColor =
                              action.status === "failed"
                                ? colors.statusDanger
                                : action.status === "canceled"
                                  ? colors.statusWarning
                                  : tint;
                            const blockOpacity = isSelected
                              ? 1
                              : hasSelection
                                ? 0.28
                                : !passesLedgerFilters
                                  ? 0.24
                                  : action.status === "running"
                                    ? 0.82
                                    : 1;
                            const radius = blk.height >= 10 ? 3 : 2;
                            const canShowDot = isSelected && blk.height >= 11 && blk.width >= 14;
                            const canShowLabel = blk.height >= 12 && blk.width >= 44;

                            return (
                              <Pressable
                                key={action.actionId}
                                accessibilityRole="button"
                                accessibilityLabel={`时间轴块 #${action.turnIndex}.${action.turnActionIndex} ${action.name}`}
                                accessibilityState={{ selected: isSelected }}
                                onPress={() => selectAndLocateAction(action, { shouldScroll: true, toggle: true })}
                                style={
                                  isSelected
                                    ? {
                                        position: "absolute",
                                        left: blk.left,
                                        top: blk.top,
                                        height: blk.height,
                                        width: blk.width,
                                        zIndex: 10,
                                        borderRadius: radius,
                                        borderWidth: 1.5,
                                        borderColor: colors.foreground,
                                        backgroundColor: blockColor,
                                        flexDirection: "row",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        paddingHorizontal: canShowLabel ? 3 : 0,
                                        gap: 2,
                                      }
                                    : {
                                        position: "absolute",
                                        left: blk.left,
                                        top: blk.top,
                                        height: blk.height,
                                        width: blk.width,
                                        borderTopLeftRadius: blk.touchesPrevSameAxis ? 1 : radius,
                                        borderBottomLeftRadius: blk.touchesPrevSameAxis ? 1 : radius,
                                        borderTopRightRadius: blk.touchesNextSameAxis ? 1 : radius,
                                        borderBottomRightRadius: blk.touchesNextSameAxis ? 1 : radius,
                                        backgroundColor: blockColor,
                                        opacity: blockOpacity,
                                        justifyContent: "center",
                                        paddingHorizontal: canShowLabel ? 3 : 0,
                                      }
                                }
                              >
                                {canShowDot ? (
                                  <View
                                    style={{
                                      width: 4,
                                      height: 4,
                                      borderRadius: 2,
                                      backgroundColor: colors.surface0,
                                      flexShrink: 0,
                                    }}
                                  />
                                ) : null}
                                {canShowLabel ? (
                                  <Text
                                    numberOfLines={1}
                                    style={{
                                      color: colors.surface0,
                                      fontSize: 8.5,
                                      lineHeight: 10,
                                      fontWeight: isSelected ? "800" : "700",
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
        ) : null}
        </ScrollView>
      </View>

      {/* Budgeted Independent Action Ledger Region (subheader + FlatList share minBodyHeight so combined pane heights never exceed tabHeight) */}
      <View style={{ flex: 1, minHeight: paneBudget.minBodyHeight }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: pad,
          paddingVertical: 6,
          backgroundColor: colors.surface0,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="ListTree" size={12} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "700" }}>
            按轮动作记录
          </Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontVariant: ["tabular-nums"] }}>
            {hasActiveFilters
              ? `匹配 ${filteredActions.length} / ${timeline.actions.length} 步`
              : `共 ${filteredActions.length} 步`}
          </Text>
        </View>
        {hasActiveFilters ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重置时间轴筛选条件"
            onPress={() => {
              cancelPendingScroll();
              setTurnFilter("all");
              setStatusFilter("all");
              setAxisFilter("all");
            }}
          >
            <Text style={{ color: colors.accent, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>重置筛选</Text>
          </Pressable>
        ) : (
          <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14 }}>
            点击展开检查器 · 再点取消选中
          </Text>
        )}
      </View>

      {/* Independently Scrollable Action Ledger */}
      {ledgerRows.length === 0 ? (
        <View style={{ flex: 1, minHeight: 0, padding: pad, alignItems: "center", justifyContent: "center", gap: 8 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
            当前筛选条件下暂无匹配的动作记录。
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="清除时间轴筛选"
            onPress={() => {
              cancelPendingScroll();
              setTurnFilter("all");
              setStatusFilter("all");
              setAxisFilter("all");
            }}
            style={{
              minHeight: 30,
              paddingHorizontal: 10,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
              justifyContent: "center",
            }}
          >
            <Text style={{ color: colors.accent, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>显示全部动作</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          ref={ledgerListRef}
          style={{ flex: 1, minHeight: 0 }}
          contentContainerStyle={{ paddingHorizontal: pad, paddingBottom: pad + paneBudget.drawerClearance }}
          scrollEventThrottle={16}
          getItemLayout={(_data, index) => ({
            length: ledgerRows[index]?.type === "turn" ? TURN_ROW_SLOT : ACTION_ROW_SLOT,
            offset: ledgerOffsets[index] ?? 0,
            index,
          })}
          onLayout={(e) => {
            const nextH = Math.max(0, Math.round(e.nativeEvent.layout.height));
            if (nextH > 0) ledgerViewportHeightRef.current = nextH;
          }}
          onScrollBeginDrag={() => {
            cancelPendingScroll();
          }}
          onScroll={(e) => {
            const nextY = Math.max(0, e.nativeEvent.contentOffset.y);
            const prevY = ledgerScrollYRef.current;
            ledgerScrollYRef.current = nextY;
            const prog = programmaticScrollRef.current;
            if (prog !== null) {
              if (Math.abs(nextY - prog.targetY) <= 1) {
                programmaticScrollRef.current = null;
                return;
              }
              if (Date.now() <= prog.until && nextY >= prog.minY && nextY <= prog.maxY) {
                // Intermediate frame of our own animated programmatic scroll — keep delayed-growth reveal armed!
                return;
              }
              // Diverged outside animation corridor or past animation window -> genuine manual scroll
              cancelPendingScroll();
              return;
            }
            if (Math.abs(nextY - prevY) > 2) {
              cancelPendingScroll();
            }
          }}
          data={ledgerRows}
          keyExtractor={(item) => item.key}
          onScrollToIndexFailed={(info) => {
            const fallbackOffset = Math.max(0, (ledgerOffsets[info.index] ?? info.index * ACTION_ROW_SLOT) - 36);
            const fromY = ledgerScrollYRef.current;
            programmaticScrollRef.current = {
              minY: Math.min(fromY, fallbackOffset) - 6,
              maxY: Math.max(fromY, fallbackOffset) + 6,
              targetY: fallbackOffset,
              until: Date.now() + 600,
            };
            ledgerListRef.current?.scrollToOffset({
              offset: fallbackOffset,
              animated: true,
            });
          }}
          renderItem={({ item }) => {
            if (item.type === "turn") {
              const turn = item.turn;
              return (
                <View
                  style={{
                    height: TURN_ROW_HEIGHT,
                    marginTop: TURN_ROW_MARGIN_TOP,
                    marginBottom: LEDGER_ROW_MARGIN_BOTTOM,
                    paddingHorizontal: 9,
                    borderRadius: 5,
                    backgroundColor: colors.surface1,
                    borderLeftWidth: 3,
                    borderLeftColor: turn.failedCount > 0 ? colors.statusDanger : colors.border,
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
                        fontSize: 11,
                        lineHeight: 15,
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
                      fontSize: 10,
                      lineHeight: 14,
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
                onPress={() => selectAndLocateAction(action, { shouldScroll: false, revealIfObscured: true, toggle: true })}
                style={{
                  height: ACTION_ROW_HEIGHT,
                  marginBottom: LEDGER_ROW_MARGIN_BOTTOM,
                  paddingHorizontal: 10,
                  justifyContent: "center",
                  borderRadius: 6,
                  backgroundColor: selected ? colors.surface2 : colors.surface0,
                  borderTopWidth: 1,
                  borderRightWidth: 1,
                  borderBottomWidth: 1,
                  borderLeftWidth: selected ? 4 : 3,
                  borderColor: selected ? colors.accent : action.status === "failed" ? colors.statusDanger : colors.border,
                  borderLeftColor: selected ? colors.accent : action.status === "failed" ? colors.statusDanger : laneTint,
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
                    ) : null}
                    <Text
                      style={{
                        color: selected ? colors.accent : colors.foregroundMuted,
                        fontSize: 10,
                        lineHeight: 14,
                        fontWeight: selected ? "700" : "500",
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
                    <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 3, backgroundColor: colors.surface1, flexShrink: 0 }}>
                      <Text style={{ color: colors.foregroundMuted, fontSize: 9, lineHeight: 12, fontWeight: "600" }}>
                        {laneMeta.shortLabel}
                      </Text>
                    </View>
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
                      fontWeight: "700",
                      fontVariant: ["tabular-nums"],
                      flexShrink: 0,
                    }}
                  >
                    {trailingStatus}
                  </Text>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, flex: 1 }}>
                    {action.target ? `${action.target} — ${action.summary}` : action.summary}
                  </Text>
                  {action.linesAdded > 0 || action.linesRemoved > 0 ? (
                    <Text style={{ color: colors.foreground, fontSize: 10, lineHeight: 14, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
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
      )}
      </View>

      {visibleSelectedAction ? (
        <View
          onLayout={(e) => {
            const nextH = Math.round(e.nativeEvent.layout.height);
            if (nextH <= 0) return;
            const prevH = inspectorHeightRef.current;
            inspectorHeightRef.current = nextH;
            // If async detail RPC grew the overlay drawer after initial open, gently re-check visibility
            if (nextH > prevH && activeRevealTargetRef.current?.actionId === visibleSelectedAction.actionId) {
              scrollLedgerToActionIdRef.current(
                activeRevealTargetRef.current.actionId,
                activeRevealTargetRef.current.mode,
              );
            }
          }}
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 20,
            maxHeight: paneBudget.inspectorMaxHeight,
            borderTopWidth: 1.5,
            borderTopColor: colors.accent,
            borderTopLeftRadius: 10,
            borderTopRightRadius: 10,
            backgroundColor: colors.surface0,
            shadowColor: "#000000",
            shadowOffset: { width: 0, height: -4 },
            shadowOpacity: 0.16,
            shadowRadius: 12,
            elevation: 8,
          }}
        >
          {concurrentSiblings.length >= 2 ? (
            <View
              style={{
                paddingHorizontal: pad,
                paddingVertical: 6,
                borderBottomWidth: 1,
                borderBottomColor: colors.border,
                backgroundColor: colors.surface1,
                borderTopLeftRadius: 9,
                borderTopRightRadius: 9,
              }}
            >
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ alignItems: "center", gap: 5 }}>
                <Text
                  style={{
                    color: colors.accent,
                    fontSize: 10,
                    lineHeight: 14,
                    fontWeight: "700",
                    fontVariant: ["tabular-nums"],
                    flexShrink: 0,
                  }}
                >
                  {`同组并行 (${concurrentSiblings.length})`}
                </Text>
                {concurrentSiblings.map((sib) => {
                  const isActiveSib = sib.actionId === visibleSelectedAction.actionId;
                  const isFailedSib = sib.status === "failed";
                  const shortTarget = sib.target ? sib.target.split("/").pop() ?? sib.target : sib.name;
                  return (
                    <Pressable
                      key={sib.actionId}
                      accessibilityRole="button"
                      accessibilityLabel={`切换同组并行动作：#${sib.turnIndex}.${sib.turnActionIndex} ${sib.name}`}
                      accessibilityState={{ selected: isActiveSib }}
                      onPress={() => selectAndLocateAction(sib, { shouldScroll: true, toggle: false })}
                      style={{
                        minHeight: 22,
                        paddingHorizontal: 7,
                        borderRadius: 5,
                        borderWidth: 1,
                        borderColor: isActiveSib
                          ? colors.accent
                          : isFailedSib
                            ? colors.statusDanger
                            : colors.border,
                        backgroundColor: isActiveSib ? colors.accent : colors.surface0,
                        justifyContent: "center",
                        maxWidth: 160,
                      }}
                    >
                      <Text
                        numberOfLines={1}
                        style={{
                          color: isActiveSib
                            ? colors.surface0
                            : isFailedSib
                              ? colors.statusDanger
                              : colors.foreground,
                          fontSize: 10,
                          lineHeight: 14,
                          fontWeight: isActiveSib ? "700" : "500",
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {`#${sib.turnIndex}.${sib.turnActionIndex} ${shortTarget}${isFailedSib ? " ✕" : ""}`}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}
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
              onClose={clearSelection}
            />
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

function InlineKpi({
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
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>{label}</Text>
      <Text style={{ color, fontSize: 13, lineHeight: 17, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
        {value}
      </Text>
    </View>
  );
}
