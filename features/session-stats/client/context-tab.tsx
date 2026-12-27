import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View, type ScrollView as NativeScrollView } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import {
  CONTEXT_CATEGORIES,
  type ContextBrowserItem,
  type ContextCategoryId,
  type ContextEventKind,
  type ContextHighlight,
  type ContextMilestoneFlag,
  type ContextTimelinePoint,
  type SessionInspectionFull,
  type TimelineActionNode,
} from "../shared/contracts";
import {
  reconstructContextAtOrder,
  reconstructContextDeltaAtPoint,
  resolveItemStateAtOrder,
  type ContextDeltaBrowserEntry,
  type ContextDeltaChangeKind,
} from "../shared/context-model";
import {
  CACHE_DROP_REASON_LABELS,
  CONTEXT_CATEGORY_META,
  formatBaselineSectionLabel,
  formatCost,
  formatPercent,
  formatSignedTokens,
  formatTokens,
  sortByHealthSeverity,
} from "../shared/format";
import { ActionDetailInspector } from "./action-inspector";
import {
  computeDockedPaneBudget,
  contextCategoryColor,
  SectionHeader,
  toneColor,
  type DeepLinkJumpTarget,
} from "./insights-view";
import type { SessionPanelIntent } from "./panel-intent";
import type { ActionDetailRequest, ActionDetailState } from "./use-session-inspection";

type ContextSubViewId = "browse" | "changes" | "diagnostics";
type DeltaKindFilter = "all" | "added" | "edited" | "removed";

const DEFAULT_CATEGORY_VISIBLE_ITEMS = 8;

const EVENT_FILTER_OPTIONS: ReadonlyArray<{ id: "all" | ContextEventKind; label: string }> = [
  { id: "all", label: "全部原因" },
  { id: "heavy_output", label: "大体积返回" },
  { id: "skill_injection", label: "技能与规则注入" },
  { id: "compaction", label: "上下文压缩" },
  { id: "context_edit", label: "上下文裁剪" },
  { id: "cache_drop", label: "缓存失温" },
  { id: "model_switch", label: "模型切换" },
];

const MILESTONE_LABELS: Record<ContextMilestoneFlag, string> = {
  compaction: "压缩",
  context_edit: "已裁剪",
  cache_drop: "缓存跌落",
  skill_injection: "注入",
  heavy_output: "大输出",
  model_switch: "切模型",
  sub_agent: "子任务",
};

function baselineReasonNote(reason: SessionInspectionFull["context"]["baselineReason"]): string {
  if (reason === "whitebox_sections") return "Pi 本地日志白盒解析：系统提示分段与完整注册工具 Schema";
  if (reason === "api_anchor") return "Antigravity 本地日志精确输入锚点估算系统基座";
  if (reason === "window_anchor") return "系统基座按当前时点窗口占用差值估算";
  if (reason === "first_turn_prompt") return "系统基座按首轮单请求输入差值估算";
  if (reason === "truncated_history") return "长会话分页已截断早期历史，不推算系统基座";
  return "宿主未上报时点窗口占用，仅统计可见上下文体积";
}

function matchesBrowserSearch(item: ContextBrowserItem, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  return (
    item.title.toLowerCase().includes(q) ||
    item.subtitle.toLowerCase().includes(q) ||
    item.excerpt.toLowerCase().includes(q)
  );
}

function matchesDeltaKindFilter(kind: ContextDeltaChangeKind, filter: DeltaKindFilter): boolean {
  if (filter === "all") return true;
  if (filter === "removed") return kind === "compacted" || kind === "removed";
  return kind === filter;
}

function buildFallbackActionNode(item: ContextBrowserItem): TimelineActionNode {
  return {
    actionId: item.actionId,
    actionOrder: item.actionOrder,
    turnKey: item.turnKey,
    turnIndex: item.turnIndex,
    turnActionIndex: 1,
    axis: item.category === "reasoning" ? "thinking" : "other",
    itemType: item.category,
    name: item.title,
    target: item.subtitle,
    summary: item.excerpt,
    previewExcerpt: item.excerpt,
    status: "completed",
    startedAt: 0,
    endedAt: 0,
    durationMs: 0,
    ttftMs: null,
    tps: null,
    tpsSource: null,
    timingSource: "timeline",
    seqStart: item.seqStart,
    seqEnd: item.seqEnd,
    callId: null,
    linesAdded: 0,
    linesRemoved: 0,
    exitCode: null,
    checkKind: null,
    estimatedTokens: item.tokens,
    attachmentCount: item.attachmentCount,
    hasDetail: true,
  };
}

interface BrowserDisplayEntry {
  item: ContextBrowserItem;
  deltaMeta: ContextDeltaBrowserEntry | null;
}

export function ContextTab({
  inspection,
  loading,
  pendingRefresh = false,
  error,
  detailState,
  activeIntent,
  compact = false,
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
  compact?: boolean;
  theme: PluginTheme;
  pad: number;
  onReload: () => void;
  onLoadActionDetail: (req: ActionDetailRequest) => Promise<unknown>;
  onClearActionDetail: () => void;
  onCrossJump: (target: DeepLinkJumpTarget) => void;
}) {
  const colors = theme.colors;
  const [activeSubView, setActiveSubView] = useState<ContextSubViewId>("browse");
  const [trendCollapsed, setTrendCollapsed] = useState(false);
  const [granularity, setGranularity] = useState<"turn" | "step">("turn");
  const [trendMode, setTrendMode] = useState<"total" | "delta">("total");
  const [includeBaselineInTrend, setIncludeBaselineInTrend] = useState(false);
  const [pinnedOrder, setPinnedOrder] = useState<number | null>(null);
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [eventFilter, setEventFilter] = useState<"all" | ContextEventKind>("all");
  const [browserMode, setBrowserMode] = useState<"grouped" | "dna">("grouped");
  const [categoryFilter, setCategoryFilter] = useState<"all" | ContextCategoryId>("all");
  const [deltaKindFilter, setDeltaKindFilter] = useState<DeltaKindFilter>("all");
  const [showArchived, setShowArchived] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
  const [expandedCategoryCaps, setExpandedCategoryCaps] = useState<Record<string, boolean>>({});
  const [onlyUnusedToolSchemas, setOnlyUnusedToolSchemas] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [pendingScrollItemId, setPendingScrollItemId] = useState<string | null>(null);
  const [pendingScrollTarget, setPendingScrollTarget] = useState<
    | { kind: "event"; eventId: string }
    | { kind: "section"; section: "baseline" | "browser" }
    | null
  >(null);
  const [locateSeq, setLocateSeq] = useState<number>(0);
  const [itemRevealSeq, setItemRevealSeq] = useState<number>(0);
  const [layoutVersion, setLayoutVersion] = useState<number>(0);
  const [tabHeight, setTabHeight] = useState<number>(0);
  const [unavailableWarning, setUnavailableWarning] = useState<string | null>(null);

  const mainScrollRef = useRef<NativeScrollView | null>(null);
  const mainScrollYRef = useRef<number>(0);
  const mainViewportHeightRef = useRef<number>(0);
  const inspectorHeightRef = useRef<number>(0);
  const programmaticScrollRef = useRef<{ minY: number; maxY: number; targetY: number; until: number } | null>(null);
  const activeRevealItemRef = useRef<{ itemId: string; mode: "locate" | "reveal" } | null>(null);
  const pendingItemScrollModeRef = useRef<"locate" | "reveal">("locate");
  const timelineScrollRef = useRef<NativeScrollView | null>(null);
  const browserSectionYRef = useRef<number | null>(null);
  const browserBodyYRef = useRef<number | null>(null);
  const categoryCardYRef = useRef<Record<string, number>>({});
  const categoryItemsWrapYRef = useRef<Record<string, number>>({});
  const dnaItemsWrapYRef = useRef<number | null>(null);
  const itemLocalYRef = useRef<Record<string, { y: number; height: number; category: string }>>({});
  const eventsCardYRef = useRef<number | null>(null);
  const eventsListWrapYRef = useRef<number | null>(null);
  const eventRowLocalYRef = useRef<Record<string, number>>({});
  const baselineSectionYRef = useRef<number | null>(null);
  const scrollSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAgentIdRef = useRef<string | null>(inspection?.agentId ?? null);
  const resolvedIntentSeqRef = useRef<number>(-1);
  const lastAttemptedIntentRevRef = useRef<string | null>(null);

  const cancelPendingScroll = useCallback(() => {
    if (scrollSettleTimerRef.current !== null) {
      clearTimeout(scrollSettleTimerRef.current);
      scrollSettleTimerRef.current = null;
    }
    activeRevealItemRef.current = null;
    programmaticScrollRef.current = null;
    setPendingScrollItemId(null);
    setPendingScrollTarget(null);
  }, []);

  const resetBrowserBodyMeasurements = useCallback(() => {
    browserBodyYRef.current = null;
    dnaItemsWrapYRef.current = null;
    categoryCardYRef.current = {};
    categoryItemsWrapYRef.current = {};
    itemLocalYRef.current = {};
  }, []);

  const resetChangesMeasurements = useCallback(() => {
    eventsCardYRef.current = null;
    eventsListWrapYRef.current = null;
    eventRowLocalYRef.current = {};
  }, []);

  const resetDiagnosticsMeasurements = useCallback(() => {
    baselineSectionYRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      if (scrollSettleTimerRef.current !== null) {
        clearTimeout(scrollSettleTimerRef.current);
        scrollSettleTimerRef.current = null;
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
    browserSectionYRef.current = null;
    resetBrowserBodyMeasurements();
    resetChangesMeasurements();
    resetDiagnosticsMeasurements();
    mainScrollYRef.current = 0;
    inspectorHeightRef.current = 0;
    setActiveSubView("browse");
    setTrendCollapsed(false);
    setIncludeBaselineInTrend(false);
    setSelectedItemId(null);
    setSelectedPointId(null);
    setSelectedEventId(null);
    setPinnedOrder(null);
    setCategoryFilter("all");
    setDeltaKindFilter("all");
    setSearchQuery("");
    setShowArchived(false);
    setCollapsedCategories({});
    setExpandedCategoryCaps({});
    setOnlyUnusedToolSchemas(false);
    setUnavailableWarning(null);
  }, [
    cancelPendingScroll,
    inspection?.agentId,
    resetBrowserBodyMeasurements,
    resetChangesMeasurements,
    resetDiagnosticsMeasurements,
  ]);

  const bumpLayoutVersion = useCallback(() => {
    setLayoutVersion((v) => v + 1);
  }, []);

  const switchSubView = useCallback(
    (nextView: ContextSubViewId, resetScroll = true) => {
      if (nextView !== activeSubView) {
        cancelPendingScroll();
        if (activeSubView === "browse") {
          browserSectionYRef.current = null;
          resetBrowserBodyMeasurements();
        } else if (activeSubView === "changes") {
          resetChangesMeasurements();
        } else if (activeSubView === "diagnostics") {
          resetDiagnosticsMeasurements();
        }
        setActiveSubView(nextView);
        if (resetScroll) {
          mainScrollYRef.current = 0;
          mainScrollRef.current?.scrollTo({ y: 0, animated: false });
        }
      }
    },
    [
      activeSubView,
      cancelPendingScroll,
      resetBrowserBodyMeasurements,
      resetChangesMeasurements,
      resetDiagnosticsMeasurements,
    ],
  );

  const switchTrendMode = useCallback(
    (nextMode: "total" | "delta") => {
      if (nextMode !== trendMode) {
        cancelPendingScroll();
        setTrendMode(nextMode);
        if (nextMode === "total") {
          setDeltaKindFilter("all");
        }
      }
    },
    [cancelPendingScroll, trendMode],
  );

  const switchBrowserMode = useCallback(
    (nextMode: "grouped" | "dna") => {
      cancelPendingScroll();
      setBrowserMode((prev) => {
        if (prev !== nextMode) {
          resetBrowserBodyMeasurements();
        }
        return nextMode;
      });
    },
    [cancelPendingScroll, resetBrowserBodyMeasurements],
  );

  const context = inspection?.context ?? null;
  const maxActionOrder = useMemo(() => {
    if (!inspection) return 0;
    const maxItemOrder = inspection.context.items.reduce((m, item) => Math.max(m, item.actionOrder), 0);
    const maxTimelineOrder = inspection.timeline.actions.reduce((m, act) => Math.max(m, act.actionOrder), 0);
    const maxStepOrder = inspection.context.stepPoints.reduce((m, pt) => Math.max(m, pt.actionOrder), 0);
    return Math.max(maxItemOrder, maxTimelineOrder, maxStepOrder);
  }, [inspection]);

  const timelinePoints = useMemo(() => {
    if (!context) return [];
    return granularity === "turn" ? context.turnPoints : context.stepPoints;
  }, [context, granularity]);

  const activePoint: ContextTimelinePoint | null = useMemo(() => {
    if (timelinePoints.length === 0) return null;
    if (selectedPointId) {
      const found = timelinePoints.find((p) => p.pointId === selectedPointId);
      if (found) return found;
    }
    if (pinnedOrder !== null) {
      const exact = timelinePoints.find((p) => p.actionOrder === pinnedOrder);
      if (exact) return exact;
      const covering = timelinePoints.find((p) => p.actionOrder >= pinnedOrder);
      if (covering) return covering;
    }
    return timelinePoints.at(-1) ?? null;
  }, [pinnedOrder, selectedPointId, timelinePoints]);

  const hasExplicitPointSelection = selectedPointId !== null || pinnedOrder !== null;
  const resolvedPinnedOrder = hasExplicitPointSelection ? (activePoint?.actionOrder ?? pinnedOrder) : null;

  const switchGranularity = useCallback(
    (nextGranularity: "turn" | "step") => {
      if (nextGranularity === granularity) return;
      cancelPendingScroll();
      setGranularity(nextGranularity);
      if (context && hasExplicitPointSelection) {
        const nextPoints = nextGranularity === "turn" ? context.turnPoints : context.stepPoints;
        const anchorOrder = resolvedPinnedOrder ?? activePoint?.actionOrder ?? null;
        if (nextPoints.length > 0 && anchorOrder !== null) {
          const matched =
            nextPoints.find((p) => p.actionOrder === anchorOrder) ??
            nextPoints.find((p) => p.actionOrder >= anchorOrder) ??
            nextPoints.at(-1)!;
          setSelectedPointId(matched.pointId);
          setPinnedOrder(matched.actionOrder);
        } else {
          setSelectedPointId(null);
          setPinnedOrder(null);
        }
      }
    },
    [activePoint?.actionOrder, cancelPendingScroll, context, granularity, hasExplicitPointSelection, resolvedPinnedOrder],
  );

  const historicalAnchoredBaseline =
    hasExplicitPointSelection && activePoint && activePoint.categories.baseline > 0
      ? activePoint.categories.baseline
      : null;

  const reconstructed = useMemo(() => {
    if (!context) return null;
    return reconstructContextAtOrder(context, resolvedPinnedOrder, {
      anchoredBaselineTokens: historicalAnchoredBaseline,
    });
  }, [context, historicalAnchoredBaseline, resolvedPinnedOrder]);

  const deltaSnapshot = useMemo(() => {
    if (!context) return null;
    return reconstructContextDeltaAtPoint(context, granularity, activePoint);
  }, [activePoint, context, granularity]);

  useEffect(() => {
    if (!context) return;
    if (selectedItemId && !context.items.some((item) => item.itemId === selectedItemId)) {
      cancelPendingScroll();
      setSelectedItemId(null);
      onClearActionDetail();
    }
    if (selectedEventId && !context.events.some((ev) => ev.eventId === selectedEventId)) {
      setSelectedEventId(null);
    }
    if (pinnedOrder !== null && pinnedOrder > maxActionOrder) {
      setPinnedOrder(null);
      setSelectedPointId(null);
      return;
    }
    if (selectedPointId) {
      const existsInStep = context.stepPoints.some((p) => p.pointId === selectedPointId);
      const existsInTurn = context.turnPoints.some((p) => p.pointId === selectedPointId);
      if (!existsInStep && !existsInTurn) {
        setSelectedPointId(null);
        setPinnedOrder(null);
      }
    }
  }, [cancelPendingScroll, context, maxActionOrder, onClearActionDetail, pinnedOrder, selectedEventId, selectedItemId, selectedPointId]);

  const selectBrowserItem = useCallback(
    (
      item: ContextBrowserItem,
      options: {
        toggle?: boolean;
        shouldScroll?: boolean;
        revealIfObscured?: boolean;
        targetOrder?: number | null;
        ensureBrowseSubView?: boolean;
        clearFiltersIfIncompatible?: boolean;
        keepEventSelection?: boolean;
      } = {},
    ) => {
      const {
        toggle = true,
        shouldScroll = false,
        revealIfObscured = false,
        targetOrder,
        ensureBrowseSubView = false,
        clearFiltersIfIncompatible = false,
        keepEventSelection = false,
      } = options;
      if (toggle && selectedItemId === item.itemId) {
        cancelPendingScroll();
        inspectorHeightRef.current = 0;
        setSelectedItemId(null);
        if (!keepEventSelection) setSelectedEventId(null);
        onClearActionDetail();
        return;
      }
      // Preserve measured inspectorHeightRef while the same overlay drawer remains mounted;
      // it is cleared on actual unmount (`!hasOpenInspector` effect / onClose / toggle-off).
      setSelectedItemId(item.itemId);
      if (!keepEventSelection) setSelectedEventId(null);
      if (ensureBrowseSubView || shouldScroll) {
        setActiveSubView("browse");
      }
      if (shouldScroll || revealIfObscured) {
        if (scrollSettleTimerRef.current !== null) {
          clearTimeout(scrollSettleTimerRef.current);
          scrollSettleTimerRef.current = null;
        }
        if (shouldScroll) {
          setCollapsedCategories((prev) => ({ ...prev, [item.category]: false }));
          setExpandedCategoryCaps((prev) => ({ ...prev, [item.category]: true }));
          if (clearFiltersIfIncompatible) {
            if (categoryFilter !== "all" && categoryFilter !== item.category) {
              setCategoryFilter("all");
            }
            if (deltaKindFilter !== "all") {
              setDeltaKindFilter("all");
            }
            if (!matchesBrowserSearch(item, searchQuery)) {
              setSearchQuery("");
            }
          }
          const effectiveOrder =
            targetOrder !== undefined ? (targetOrder ?? maxActionOrder) : (resolvedPinnedOrder ?? maxActionOrder);
          const archivedAtEffectiveOrder = resolveItemStateAtOrder(item, effectiveOrder).archived;
          if (trendMode === "total" && !showArchived && archivedAtEffectiveOrder) {
            setShowArchived(true);
          }
          if (clearFiltersIfIncompatible && trendMode === "delta" && context) {
            const checkGranularity = targetOrder !== undefined && targetOrder !== null ? "step" : granularity;
            const checkPoint =
              targetOrder !== undefined && targetOrder !== null
                ? context.stepPoints.find((p) => p.actionOrder === targetOrder) ??
                  context.stepPoints.find((p) => p.actionOrder >= targetOrder) ??
                  activePoint
                : activePoint;
            const freshDelta = reconstructContextDeltaAtPoint(context, checkGranularity, checkPoint);
            if (!freshDelta.entries.some((e) => e.item.itemId === item.itemId)) {
              setTrendMode("total");
              if (!showArchived && archivedAtEffectiveOrder) {
                setShowArchived(true);
              }
            }
          }
        }
        const nextMode = shouldScroll ? "locate" : "reveal";
        pendingItemScrollModeRef.current = nextMode;
        activeRevealItemRef.current = { itemId: item.itemId, mode: nextMode };
        setPendingScrollTarget(null);
        setPendingScrollItemId(item.itemId);
        // Use separate itemRevealSeq for reveal-only clicks so ordinary browser selection does NOT recenter a pinned horizontal timeline;
        // still bump locateSeq on explicit deep-link/highlight locates (`shouldScroll: true`)!
        setItemRevealSeq((s) => s + 1);
        if (shouldScroll) {
          setLocateSeq((s) => s + 1);
        }
      } else {
        cancelPendingScroll();
      }
      const matchedAction = inspection?.timeline.actions.find((a) => a.actionId === item.actionId);
      void onLoadActionDetail({
        actionId: item.actionId,
        seqStart: matchedAction ? matchedAction.seqStart : item.seqStart,
        seqEnd: matchedAction ? matchedAction.seqEnd : item.seqEnd,
        callId: matchedAction?.callId ?? null,
        status: matchedAction?.status ?? null,
        expandFull: false,
      });
    },
    [
      activePoint,
      cancelPendingScroll,
      categoryFilter,
      context,
      deltaKindFilter,
      granularity,
      inspection?.timeline.actions,
      maxActionOrder,
      onClearActionDetail,
      onLoadActionDetail,
      resolvedPinnedOrder,
      searchQuery,
      selectedItemId,
      showArchived,
      trendMode,
    ],
  );

  useEffect(() => {
    if (!activeIntent || activeIntent.tab !== "context" || !inspection) return;
    if (resolvedIntentSeqRef.current === activeIntent.intentSeq) return;
    if (pendingRefresh) return;
    const attemptKey = `${activeIntent.intentSeq}:${inspection.revision}:settled`;
    if (lastAttemptedIntentRevRef.current === attemptKey) return;
    lastAttemptedIntentRevRef.current = attemptKey;

    const items = inspection.context.items;
    const timelineActions = inspection.timeline.actions;
    const stepPts = inspection.context.stepPoints;
    const hasItemId = Boolean(activeIntent.contextItemId);
    const hasActionId = Boolean(activeIntent.actionId);
    const hasSeqStart = activeIntent.seqStart !== null && activeIntent.seqStart !== undefined;
    const hasActionOrder = activeIntent.actionOrder !== null && activeIntent.actionOrder !== undefined;

    if (hasItemId || hasActionId || hasSeqStart || hasActionOrder) {
      let matchedItem: ContextBrowserItem | undefined;
      let resolvedOrder: number | null = null;

      if (hasItemId) {
        matchedItem = items.find((item) => item.itemId === activeIntent.contextItemId);
        if (matchedItem) resolvedOrder = matchedItem.actionOrder;
      } else if (hasActionId) {
        matchedItem = items.find((item) => item.actionId === activeIntent.actionId);
        const matchedAct = timelineActions.find((a) => a.actionId === activeIntent.actionId);
        if (matchedAct) resolvedOrder = matchedAct.actionOrder;
        else if (matchedItem) resolvedOrder = matchedItem.actionOrder;
      } else if (hasSeqStart) {
        matchedItem = items.find((item) => item.seqStart === activeIntent.seqStart);
        const matchedAct = timelineActions.find((a) => a.seqStart === activeIntent.seqStart);
        if (matchedAct) resolvedOrder = matchedAct.actionOrder;
        else if (matchedItem) resolvedOrder = matchedItem.actionOrder;
      } else if (hasActionOrder) {
        matchedItem = items.find((item) => item.actionOrder === activeIntent.actionOrder);
        if (activeIntent.actionOrder! >= 1 && activeIntent.actionOrder! <= maxActionOrder) {
          resolvedOrder = activeIntent.actionOrder!;
        }
      }

      if (!matchedItem && resolvedOrder === null) {
        if (!pendingRefresh) {
          resolvedIntentSeqRef.current = activeIntent.intentSeq;
          cancelPendingScroll();
          setUnavailableWarning("目标动作已被撤回或超出当前加载窗口，已展示最新上下文快照。");
          setPinnedOrder(null);
          setSelectedPointId(null);
          setSelectedItemId(null);
          onClearActionDetail();
        }
        return;
      }

      resolvedIntentSeqRef.current = activeIntent.intentSeq;
      setUnavailableWarning(null);
      setActiveSubView("browse");
      if (resolvedOrder !== null) {
        setGranularity("step");
        const stepPt =
          stepPts.find((p) => p.actionOrder === resolvedOrder) ??
          stepPts.find((p) => p.actionOrder >= resolvedOrder);
        setSelectedPointId(stepPt?.pointId ?? null);
        setPinnedOrder(resolvedOrder);
      } else {
        setSelectedPointId(null);
        setPinnedOrder(null);
      }
      if (matchedItem) {
        selectBrowserItem(matchedItem, {
          toggle: false,
          shouldScroll: true,
          targetOrder: resolvedOrder ?? maxActionOrder,
          ensureBrowseSubView: true,
          clearFiltersIfIncompatible: true,
        });
      } else {
        cancelPendingScroll();
        setSelectedItemId(null);
        setLocateSeq((s) => s + 1);
        onClearActionDetail();
      }
      return;
    }

    if (activeIntent.turnKey) {
      const tp = inspection.context.turnPoints.find((p) => p.turnKey === activeIntent.turnKey);
      if (tp) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        cancelPendingScroll();
        setUnavailableWarning(null);
        setActiveSubView("browse");
        setGranularity("turn");
        setSelectedPointId(tp.pointId);
        setPinnedOrder(tp.actionOrder);
        setSelectedItemId(null);
        setLocateSeq((s) => s + 1);
        onClearActionDetail();
      } else if (!pendingRefresh) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        cancelPendingScroll();
        setUnavailableWarning("目标轮次已被撤回或超出当前加载窗口，已展示最新上下文快照。");
        setPinnedOrder(null);
        setSelectedPointId(null);
        setSelectedItemId(null);
        onClearActionDetail();
      }
      return;
    }

    if (activeIntent.turnIndex !== null && activeIntent.turnIndex !== undefined) {
      const tp = inspection.context.turnPoints.find((p) => p.turnIndex === activeIntent.turnIndex);
      if (tp) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        cancelPendingScroll();
        setUnavailableWarning(null);
        setActiveSubView("browse");
        setGranularity("turn");
        setSelectedPointId(tp.pointId);
        setPinnedOrder(tp.actionOrder);
        setSelectedItemId(null);
        setLocateSeq((s) => s + 1);
        onClearActionDetail();
      } else if (!pendingRefresh) {
        resolvedIntentSeqRef.current = activeIntent.intentSeq;
        cancelPendingScroll();
        setUnavailableWarning("目标轮次已被撤回或超出当前加载窗口，已展示最新上下文快照。");
        setPinnedOrder(null);
        setSelectedPointId(null);
        setSelectedItemId(null);
        onClearActionDetail();
      }
      return;
    }

    resolvedIntentSeqRef.current = activeIntent.intentSeq;
    cancelPendingScroll();
    setUnavailableWarning(null);
    setSelectedItemId(null);
    onClearActionDetail();
    if (activeIntent.contextCategory === "baseline") {
      setActiveSubView("diagnostics");
      setPendingScrollTarget({ kind: "section", section: "baseline" });
      setLocateSeq((s) => s + 1);
    } else if (activeIntent.contextCategory) {
      setActiveSubView("browse");
      setCategoryFilter(activeIntent.contextCategory);
      setCollapsedCategories((prev) => ({ ...prev, [activeIntent.contextCategory!]: false }));
    }
  }, [activeIntent, cancelPendingScroll, inspection, maxActionOrder, onClearActionDetail, pendingRefresh, selectBrowserItem]);

  const isPinnedHistorical = resolvedPinnedOrder !== null && resolvedPinnedOrder < maxActionOrder;

  useEffect(() => {
    if (trendCollapsed || !hasExplicitPointSelection || !activePoint || timelinePoints.length === 0) return;
    const idx = timelinePoints.findIndex((p) => p.pointId === activePoint.pointId);
    if (idx < 0) return;
    timelineScrollRef.current?.scrollTo({ x: Math.max(0, idx * 62 - 96), animated: true });
  }, [activePoint, hasExplicitPointSelection, locateSeq, timelinePoints, trendCollapsed]);

  const filteredEvents = useMemo(() => {
    if (!context) return [];
    if (eventFilter === "all") return context.events;
    return context.events.filter((ev) => ev.kind === eventFilter);
  }, [context, eventFilter]);

  const visibleBrowserEntries = useMemo<BrowserDisplayEntry[]>(() => {
    if (trendMode === "delta") {
      if (!deltaSnapshot) return [];
      return deltaSnapshot.entries
        .filter((entry) => matchesDeltaKindFilter(entry.changeKind, deltaKindFilter))
        .filter((entry) => categoryFilter === "all" || entry.item.category === categoryFilter)
        .filter((entry) => matchesBrowserSearch(entry.item, searchQuery))
        .map((entry) => ({ item: entry.item, deltaMeta: entry }));
    }
    if (!reconstructed) return [];
    const pool = showArchived
      ? [...reconstructed.activeItems, ...reconstructed.archivedItems]
      : reconstructed.activeItems;
    return pool
      .filter((item) => categoryFilter === "all" || item.category === categoryFilter)
      .filter((item) => matchesBrowserSearch(item, searchQuery))
      .map((item) => ({ item, deltaMeta: null }));
  }, [categoryFilter, deltaKindFilter, deltaSnapshot, reconstructed, searchQuery, showArchived, trendMode]);

  const visibleBrowserItemIds = useMemo(
    () => new Set(visibleBrowserEntries.map((entry) => entry.item.itemId)),
    [visibleBrowserEntries],
  );

  // Prune stale cached layout offsets whenever active view, mode, or filters change
  useEffect(() => {
    if (activeSubView !== "browse") {
      browserSectionYRef.current = null;
      resetBrowserBodyMeasurements();
    } else if (visibleBrowserEntries.length === 0) {
      resetBrowserBodyMeasurements();
    } else {
      for (const id of Object.keys(itemLocalYRef.current)) {
        const rec = itemLocalYRef.current[id];
        const expectedCat = browserMode === "dna" ? "__dna__" : rec?.category;
        if (
          !visibleBrowserItemIds.has(id) ||
          (browserMode === "dna" && rec?.category !== "__dna__") ||
          (browserMode === "grouped" &&
            (rec?.category === "__dna__" || Boolean(expectedCat && collapsedCategories[expectedCat])))
        ) {
          delete itemLocalYRef.current[id];
        }
      }
      if (browserMode === "grouped") {
        const activeCats = new Set(visibleBrowserEntries.map((e) => e.item.category));
        for (const cat of Object.keys(categoryCardYRef.current)) {
          if (!activeCats.has(cat as ContextCategoryId)) {
            delete categoryCardYRef.current[cat];
            delete categoryItemsWrapYRef.current[cat];
          }
        }
        for (const cat of Object.keys(categoryItemsWrapYRef.current)) {
          if (Boolean(collapsedCategories[cat])) {
            delete categoryItemsWrapYRef.current[cat];
          }
        }
      }
    }

    if (activeSubView !== "changes") {
      resetChangesMeasurements();
    } else if (filteredEvents.length === 0) {
      eventsListWrapYRef.current = null;
      eventRowLocalYRef.current = {};
    } else {
      const visibleEventIds = new Set(filteredEvents.map((ev) => ev.eventId));
      for (const evId of Object.keys(eventRowLocalYRef.current)) {
        if (!visibleEventIds.has(evId)) {
          delete eventRowLocalYRef.current[evId];
        }
      }
    }

    if (activeSubView !== "diagnostics") {
      resetDiagnosticsMeasurements();
    }
  }, [
    activeSubView,
    browserMode,
    collapsedCategories,
    filteredEvents,
    resetBrowserBodyMeasurements,
    resetChangesMeasurements,
    resetDiagnosticsMeasurements,
    visibleBrowserEntries,
    visibleBrowserItemIds,
  ]);

  const selectedBrowserItem = useMemo(
    () => context?.items.find((item) => item.itemId === selectedItemId) ?? null,
    [context?.items, selectedItemId],
  );

  const selectedActionForInspector = useMemo(() => {
    if (!selectedBrowserItem || !inspection) return null;
    return (
      inspection.timeline.actions.find((a) => a.actionId === selectedBrowserItem.actionId) ??
      buildFallbackActionNode(selectedBrowserItem)
    );
  }, [inspection, selectedBrowserItem]);

  const hasOpenInspector = Boolean(selectedBrowserItem && selectedActionForInspector);
  const paneBudget = computeDockedPaneBudget(tabHeight, compact, hasOpenInspector);

  useEffect(() => {
    if (!hasOpenInspector) {
      inspectorHeightRef.current = 0;
    }
  }, [hasOpenInspector]);

  useEffect(() => {
    if (!pendingScrollTarget) return;

    const scrollIfOutsideViewport = (targetY: number, itemHeight: number): boolean => {
      const viewportH = mainViewportHeightRef.current;
      if (viewportH > 0) {
        const curY = programmaticScrollRef.current?.targetY ?? mainScrollYRef.current;
        const drawerH =
          selectedItemId !== null
            ? inspectorHeightRef.current > 0
              ? inspectorHeightRef.current
              : paneBudget.drawerEstimateHeight
            : 0;
        const safeVisibleH = Math.max(0, viewportH - drawerH);
        const targetBottom = targetY + itemHeight;
        if (safeVisibleH >= itemHeight + 12 && targetY >= curY + 4 && targetBottom <= curY + safeVisibleH - 8) {
          return false; // Already visible -> zero jump!
        }
        const nextY =
          safeVisibleH < itemHeight + 12 || targetY < curY + 4
            ? Math.max(0, targetY - 16)
            : Math.max(0, Math.min(targetY - 16, targetBottom - safeVisibleH + 12));
        if (Math.abs(nextY - curY) < 1) return false;
        const fromY = mainScrollYRef.current;
        programmaticScrollRef.current = {
          minY: Math.min(fromY, nextY) - 6,
          maxY: Math.max(fromY, nextY) + 6,
          targetY: nextY,
          until: Date.now() + 600,
        };
        mainScrollRef.current?.scrollTo({ y: nextY, animated: true });
        mainScrollYRef.current = nextY;
        return true;
      }
      const fromY = mainScrollYRef.current;
      programmaticScrollRef.current = {
        minY: Math.min(fromY, targetY) - 6,
        maxY: Math.max(fromY, targetY) + 6,
        targetY,
        until: Date.now() + 600,
      };
      mainScrollRef.current?.scrollTo({ y: targetY, animated: true });
      return true;
    };

    if (pendingScrollTarget.kind === "event") {
      if (activeSubView !== "changes") return;
      const targetEventId = pendingScrollTarget.eventId;
      if (!filteredEvents.some((ev) => ev.eventId === targetEventId)) {
        cancelPendingScroll();
        return;
      }
      const computeEventRowTop = (eventId: string): number | null => {
        if (eventsCardYRef.current === null || eventsListWrapYRef.current === null) return null;
        const rowY = eventRowLocalYRef.current[eventId];
        if (rowY === undefined) return null;
        return eventsCardYRef.current + eventsListWrapYRef.current + rowY;
      };
      const rowTop = computeEventRowTop(targetEventId);
      if (rowTop !== null) {
        setPendingScrollTarget(null);
        const scrollVal = mainViewportHeightRef.current > 0 ? rowTop : Math.max(0, rowTop - 36);
        scrollIfOutsideViewport(scrollVal, 52);
        if (scrollSettleTimerRef.current !== null) {
          clearTimeout(scrollSettleTimerRef.current);
        }
        scrollSettleTimerRef.current = setTimeout(() => {
          scrollSettleTimerRef.current = null;
          const settledTop = computeEventRowTop(targetEventId);
          if (settledTop !== null) {
            const settledVal = mainViewportHeightRef.current > 0 ? settledTop : Math.max(0, settledTop - 36);
            scrollIfOutsideViewport(settledVal, 52);
          }
        }, 85);
      } else if (eventsCardYRef.current !== null) {
        const preY = Math.max(0, eventsCardYRef.current - 16);
        const fromY = mainScrollYRef.current;
        programmaticScrollRef.current = {
          minY: Math.min(fromY, preY) - 6,
          maxY: Math.max(fromY, preY) + 6,
          targetY: preY,
          until: Date.now() + 600,
        };
        mainScrollRef.current?.scrollTo({ y: preY, animated: true });
      }
      return;
    }

    if (pendingScrollTarget.section === "baseline") {
      if (activeSubView !== "diagnostics") return;
      const computeBaselineTop = (): number | null => {
        if (baselineSectionYRef.current === null) return null;
        return baselineSectionYRef.current;
      };
      const sectionTop = computeBaselineTop();
      if (sectionTop !== null) {
        setPendingScrollTarget(null);
        const scrollVal = mainViewportHeightRef.current > 0 ? sectionTop : Math.max(0, sectionTop - 16);
        scrollIfOutsideViewport(scrollVal, 64);
        if (scrollSettleTimerRef.current !== null) {
          clearTimeout(scrollSettleTimerRef.current);
        }
        scrollSettleTimerRef.current = setTimeout(() => {
          scrollSettleTimerRef.current = null;
          const settledTop = computeBaselineTop();
          if (settledTop !== null) {
            const settledVal = mainViewportHeightRef.current > 0 ? settledTop : Math.max(0, settledTop - 16);
            scrollIfOutsideViewport(settledVal, 64);
          }
        }, 85);
      }
      return;
    }

    if (pendingScrollTarget.section === "browser") {
      if (activeSubView !== "browse") return;
      const computeBrowserTop = (): number | null => {
        if (browserSectionYRef.current === null) return null;
        return browserSectionYRef.current;
      };
      const sectionTop = computeBrowserTop();
      if (sectionTop !== null) {
        setPendingScrollTarget(null);
        const scrollVal = mainViewportHeightRef.current > 0 ? sectionTop : Math.max(0, sectionTop - 16);
        scrollIfOutsideViewport(scrollVal, 64);
        if (scrollSettleTimerRef.current !== null) {
          clearTimeout(scrollSettleTimerRef.current);
        }
        scrollSettleTimerRef.current = setTimeout(() => {
          scrollSettleTimerRef.current = null;
          const settledTop = computeBrowserTop();
          if (settledTop !== null) {
            const settledVal = mainViewportHeightRef.current > 0 ? settledTop : Math.max(0, settledTop - 16);
            scrollIfOutsideViewport(settledVal, 64);
          }
        }, 85);
      }
    }
  }, [
    activeSubView,
    cancelPendingScroll,
    filteredEvents,
    layoutVersion,
    locateSeq,
    paneBudget.drawerEstimateHeight,
    pendingScrollTarget,
    selectedItemId,
  ]);

  const computeBrowserItemBounds = useCallback(
    (itemId: string): { top: number; bottom: number } | null => {
      if (!visibleBrowserItemIds.has(itemId)) return null;
      if (browserSectionYRef.current === null || browserBodyYRef.current === null) return null;
      const currentRec = itemLocalYRef.current[itemId];
      if (!currentRec) return null;
      const base = browserSectionYRef.current + browserBodyYRef.current;
      const itemHeight = currentRec.height > 0 ? currentRec.height : 54;
      if (browserMode === "grouped") {
        if (currentRec.category === "__dna__") return null;
        if (Boolean(collapsedCategories[currentRec.category])) return null;
        const catY = categoryCardYRef.current[currentRec.category];
        const wrapY = categoryItemsWrapYRef.current[currentRec.category];
        if (catY === undefined || wrapY === undefined) return null;
        const top = base + catY + wrapY + currentRec.y;
        return { top, bottom: top + itemHeight };
      }
      if (currentRec.category !== "__dna__" || dnaItemsWrapYRef.current === null) return null;
      const top = base + dnaItemsWrapYRef.current + currentRec.y;
      return { top, bottom: top + itemHeight };
    },
    [browserMode, collapsedCategories, visibleBrowserItemIds],
  );

  const revealBrowserItemBounds = useCallback(
    (bounds: { top: number; bottom: number }, scrollMode: "locate" | "reveal"): void => {
      const viewportH = mainViewportHeightRef.current;
      if (viewportH > 0) {
        const drawerH =
          inspectorHeightRef.current > 0 ? inspectorHeightRef.current : paneBudget.drawerEstimateHeight;
        // True physical unobstructed viewport height above the floating overlay drawer
        const safeVisibleH = Math.max(0, viewportH - drawerH);
        const curY = programmaticScrollRef.current?.targetY ?? mainScrollYRef.current;
        const itemH = Math.max(1, bounds.bottom - bounds.top);
        if (safeVisibleH >= itemH + 12 && bounds.top >= curY + 4 && bounds.bottom <= curY + safeVisibleH - 8) {
          return; // Already fully visible above the floating drawer -> zero jump!
        }
        const targetY =
          safeVisibleH < itemH + 12 || bounds.top < curY + 4
            ? Math.max(0, bounds.top - 12)
            : Math.max(0, Math.min(bounds.top - 12, bounds.bottom - safeVisibleH + 12));
        if (Math.abs(targetY - curY) < 1) return;
        const fromY = mainScrollYRef.current;
        programmaticScrollRef.current = {
          minY: Math.min(fromY, targetY) - 6,
          maxY: Math.max(fromY, targetY) + 6,
          targetY,
          until: Date.now() + 600,
        };
        mainScrollRef.current?.scrollTo({ y: targetY, animated: true });
        mainScrollYRef.current = targetY;
        return;
      }
      if (scrollMode === "reveal") {
        return;
      }
      const targetY = Math.max(0, bounds.top - 56);
      const fromY = mainScrollYRef.current;
      programmaticScrollRef.current = {
        minY: Math.min(fromY, targetY) - 6,
        maxY: Math.max(fromY, targetY) + 6,
        targetY,
        until: Date.now() + 600,
      };
      mainScrollRef.current?.scrollTo({ y: targetY, animated: true });
    },
    [paneBudget.drawerEstimateHeight],
  );

  const recheckActiveBrowserRevealRef = useRef<() => void>(() => {});
  recheckActiveBrowserRevealRef.current = () => {
    const active = activeRevealItemRef.current;
    if (!active || activeSubView !== "browse") return;
    const bounds = computeBrowserItemBounds(active.itemId);
    if (bounds) {
      revealBrowserItemBounds(bounds, active.mode);
    }
  };

  useEffect(() => {
    if (!pendingScrollItemId || activeSubView !== "browse") return;
    const targetItemId = pendingScrollItemId;
    const scrollMode = pendingItemScrollModeRef.current;
    const targetItem = context?.items.find((it) => it.itemId === targetItemId) ?? null;
    if (
      !targetItem ||
      !visibleBrowserItemIds.has(targetItemId) ||
      (browserMode === "grouped" && Boolean(collapsedCategories[targetItem.category]))
    ) {
      cancelPendingScroll();
      return;
    }

    const bounds = computeBrowserItemBounds(targetItemId);
    if (bounds !== null) {
      setPendingScrollItemId(null);
      revealBrowserItemBounds(bounds, scrollMode);
      if (scrollSettleTimerRef.current !== null) {
        clearTimeout(scrollSettleTimerRef.current);
      }
      scrollSettleTimerRef.current = setTimeout(() => {
        scrollSettleTimerRef.current = null;
        if (activeRevealItemRef.current?.itemId !== targetItemId) return;
        const settledBounds = computeBrowserItemBounds(targetItemId);
        if (settledBounds !== null) {
          revealBrowserItemBounds(settledBounds, scrollMode);
        }
      }, 85);
    } else if (scrollMode === "locate" && browserSectionYRef.current !== null) {
      const fallbackY = Math.max(0, browserSectionYRef.current - 24);
      const fromY = mainScrollYRef.current;
      programmaticScrollRef.current = {
        minY: Math.min(fromY, fallbackY) - 6,
        maxY: Math.max(fromY, fallbackY) + 6,
        targetY: fallbackY,
        until: Date.now() + 600,
      };
      mainScrollRef.current?.scrollTo({ y: fallbackY, animated: true });
      if (mainViewportHeightRef.current > 0) {
        mainScrollYRef.current = fallbackY;
      }
    }
  }, [
    activeSubView,
    browserMode,
    cancelPendingScroll,
    collapsedCategories,
    computeBrowserItemBounds,
    context?.items,
    itemRevealSeq,
    layoutVersion,
    pendingScrollItemId,
    revealBrowserItemBounds,
    visibleBrowserItemIds,
  ]);

  if (loading && !context) {
    return (
      <View style={{ flex: 1, padding: pad, justifyContent: "center", alignItems: "center" }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
          正在分析上下文组成与演变轨迹…
        </Text>
      </View>
    );
  }

  if (error && !context) {
    return (
      <View style={{ flex: 1, padding: pad, gap: 10 }}>
        <Text style={{ color: colors.statusDanger, fontSize: 13, lineHeight: 19 }}>{error}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="重试读取上下文分析"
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
          <Text style={{ color: colors.accent, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>重新加载上下文</Text>
        </Pressable>
      </View>
    );
  }

  if (!context || !reconstructed || !deltaSnapshot) {
    return (
      <View style={{ flex: 1, padding: pad }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
          当前会话暂无上下文数据。
        </Text>
      </View>
    );
  }

  const pinToActionStep = (order: number | null) => {
    if (order === null) {
      setPinnedOrder(null);
      setSelectedPointId(null);
      return;
    }
    setGranularity("step");
    const stepPt =
      context.stepPoints.find((p) => p.actionOrder === order) ??
      context.stepPoints.find((p) => p.actionOrder >= order);
    setSelectedPointId(stepPt?.pointId ?? null);
    setPinnedOrder(order);
    setLocateSeq((s) => s + 1);
  };

  const handleInspectBrowserItem = (item: ContextBrowserItem, shouldScroll = false) => {
    selectBrowserItem(item, {
      toggle: true,
      shouldScroll,
      revealIfObscured: !shouldScroll,
      clearFiltersIfIncompatible: false,
    });
  };

  const handleContextHighlightPress = (hl: ContextHighlight) => {
    if (hl.id === "ctx-compactions") {
      const compactionEvents = context.events.filter((ev) => ev.kind === "compaction");
      const targetCompEvent =
        (hl.targetActionOrder !== null
          ? [...compactionEvents].reverse().find((ev) => ev.actionOrder === hl.targetActionOrder)
          : undefined) ??
        compactionEvents.at(-1) ??
        null;
      pinToActionStep(targetCompEvent?.actionOrder ?? hl.targetActionOrder);
      if (eventFilter !== "all") {
        setEventFilter("all");
      }
      setSelectedEventId(targetCompEvent?.eventId ?? null);
      switchSubView("changes", false);
      cancelPendingScroll();
      setSelectedItemId(null);
      onClearActionDetail();
      if (targetCompEvent) {
        setPendingScrollTarget({ kind: "event", eventId: targetCompEvent.eventId });
        setLocateSeq((s) => s + 1);
      } else {
        mainScrollRef.current?.scrollTo({ y: 0, animated: true });
      }
      return;
    }
    setSelectedEventId(null);
    pinToActionStep(hl.targetActionOrder);
    if (hl.targetCategory === "baseline" && !hl.targetItemId) {
      setOnlyUnusedToolSchemas(false);
      switchSubView("diagnostics", false);
      cancelPendingScroll();
      setSelectedItemId(null);
      onClearActionDetail();
      setPendingScrollTarget({ kind: "section", section: "baseline" });
      setLocateSeq((s) => s + 1);
      return;
    }
    switchSubView("browse", false);
    if (hl.targetItemId) {
      const targetItem = context.items.find((item) => item.itemId === hl.targetItemId);
      if (targetItem) {
        if (hl.targetCategory) {
          setCategoryFilter("all");
          setCollapsedCategories((prev) => ({ ...prev, [hl.targetCategory!]: false }));
        }
        selectBrowserItem(targetItem, {
          toggle: false,
          shouldScroll: true,
          targetOrder: hl.targetActionOrder ?? maxActionOrder,
          ensureBrowseSubView: true,
          clearFiltersIfIncompatible: true,
        });
        return;
      }
    }
    // Current-composition / category highlights without a specific target item: switch to Total & clear conflicting filters
    if (trendMode === "delta") {
      switchTrendMode("total");
    }
    setDeltaKindFilter("all");
    setSearchQuery("");
    if (hl.targetCategory) {
      setCategoryFilter(hl.targetCategory);
      setCollapsedCategories((prev) => ({ ...prev, [hl.targetCategory!]: false }));
    } else {
      setCategoryFilter("all");
    }
    cancelPendingScroll();
    setSelectedItemId(null);
    onClearActionDetail();
    if (hl.targetCategory) {
      setPendingScrollTarget({ kind: "section", section: "browser" });
      setLocateSeq((s) => s + 1);
    } else {
      mainScrollRef.current?.scrollTo({ y: 0, animated: true });
    }
  };

  const hasSelectedBrowserItem =
    selectedBrowserItem !== null &&
    visibleBrowserItemIds.has(selectedBrowserItem.itemId) &&
    (browserMode === "dna" || !collapsedCategories[selectedBrowserItem.category]);

  // Align the latest timeline point's full-stack categories & total strictly with `currentComposition`
  // so `含基座` never diverges from the Composition card (e.g. whitebox 15K baseline vs 21.1K reported window).
  const latestCompositionCats: Record<ContextCategoryId, number> | null =
    context.currentComposition.length > 0
      ? CONTEXT_CATEGORIES.reduce(
          (acc, cat) => {
            acc[cat] = context.currentComposition.find((r) => r.category === cat)?.tokens ?? 0;
            return acc;
          },
          {} as Record<ContextCategoryId, number>,
        )
      : null;

  const resolvePointDisplay = (pt: ContextTimelinePoint) => {
    const isLatestPoint = maxActionOrder > 0 && pt.actionOrder >= maxActionOrder;
    const cats = isLatestPoint && latestCompositionCats ? latestCompositionCats : pt.categories;
    const visibleSum =
      cats.user + cats.tool_output + cats.tool_input + cats.assistant + cats.reasoning + cats.injected;
    const baselineVal = cats.baseline;
    const barTotalValue = includeBaselineInTrend ? visibleSum + baselineVal : visibleSum;
    // Strictly gate `窗 ...` measured captions on non-null `reportedWindowUsedTokens` (never fabricate from estimates)
    const measuredWindowTokens = pt.reportedWindowUsedTokens;
    const showMeasuredWindowCaption =
      measuredWindowTokens !== null && (!includeBaselineInTrend || measuredWindowTokens !== barTotalValue);
    return {
      cats,
      barTotalValue,
      measuredWindowTokens,
      windowCaption: showMeasuredWindowCaption ? `窗 ${formatTokens(measuredWindowTokens)}` : null,
    };
  };

  const pointDisplayById = new Map(timelinePoints.map((pt) => [pt.pointId, resolvePointDisplay(pt)]));
  const hasAnyPointBaseline =
    context.baselineTokens !== null || timelinePoints.some((pt) => (pointDisplayById.get(pt.pointId)?.cats.baseline ?? 0) > 0);
  const maxTotalBar = Math.max(
    1,
    ...timelinePoints.map((pt) => pointDisplayById.get(pt.pointId)?.barTotalValue ?? pt.totalVisibleTokens),
  );
  const maxAbsDeltaBar = Math.max(1, ...timelinePoints.map((pt) => Math.abs(pt.netDeltaTokens)));
  const hasAnyMeasuredWindowCaption =
    trendMode === "total" &&
    timelinePoints.some((pt) => pointDisplayById.get(pt.pointId)?.windowCaption !== null);
  const hasAnyMilestoneFlag = timelinePoints.some((pt) => Boolean(pt.flags[0]));

  const hasMeasuredHistoricalWindow = activePoint !== null && activePoint.reportedWindowUsedTokens !== null;
  const historicalWindowTokens = hasMeasuredHistoricalWindow ? activePoint!.reportedWindowUsedTokens : null;
  const historicalWindowPercent =
    historicalWindowTokens !== null && context.windowMaxTokens && context.windowMaxTokens > 0
      ? Math.min(100, (historicalWindowTokens / context.windowMaxTokens) * 100)
      : null;

  const sortedHighlights = sortByHealthSeverity(context.highlights);
  const changesBadgeCount = context.events.length + (context.compactionSummaries?.length ?? 0);
  const diagnosticsAlertsCount = context.cacheDiagnostics?.length ?? 0;
  const toolSchemaCount = context.toolSchemas?.length ?? context.observedTools.length;
  const diagnosticsBadgeText =
    diagnosticsAlertsCount > 0
      ? `${diagnosticsAlertsCount} 失温`
      : toolSchemaCount > 0
        ? `${toolSchemaCount} 工具`
        : null;

  const activeCompositionRows =
    trendMode === "delta"
      ? deltaSnapshot.compositionDeltas.filter(
          (row) => row.category !== "baseline" && (row.deltaTokens !== 0 || row.itemCount > 0),
        )
      : reconstructed.composition.filter(
          (row) => (row.tokens > 0 || row.category === "baseline") && !(row.category === "baseline" && row.tokens === 0 && isPinnedHistorical),
        );

  const allToolSchemas = context.toolSchemas ?? [];
  const displayedToolSchemas = onlyUnusedToolSchemas
    ? allToolSchemas.filter((t) => t.unused)
    : allToolSchemas;

  const scopeLabel =
    trendMode === "delta"
      ? `${granularity === "turn" ? `第 ${deltaSnapshot.turnIndex ?? "?"} 轮` : deltaSnapshot.pointLabel}净变化`
      : isPinnedHistorical
        ? `动作 #${resolvedPinnedOrder} 全集`
        : "全集";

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
      {/* Fixed Compact Context Cockpit — bounded so sub-view below ALWAYS retains usable viewport height */}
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
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: pad,
            paddingTop: 10,
            paddingBottom: 8,
            gap: 7,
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
              accessibilityLabel="关闭上下文定位提示"
              onPress={() => setUnavailableWarning(null)}
            >
              <Icon name="X" size={13} color={colors.foregroundMuted} />
            </Pressable>
          </View>
        ) : null}

        {/* Row 1: Compact Window Meter + Historical Pin Banner + Trend Collapse Toggle */}
        <View
          style={{
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: 7,
            borderWidth: 1,
            borderColor: isPinnedHistorical ? colors.accent : colors.border,
            backgroundColor: colors.surface1,
            gap: 6,
          }}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <View style={{ flexDirection: "row", alignItems: "baseline", gap: 7, flexShrink: 1, minWidth: 0 }}>
              <Text
                numberOfLines={1}
                style={{
                  color:
                    !isPinnedHistorical && context.windowPercent !== null && context.windowPercent >= 90
                      ? colors.statusDanger
                      : !isPinnedHistorical && context.windowPercent !== null && context.windowPercent >= 75
                        ? colors.statusWarning
                        : colors.foreground,
                  fontSize: 16,
                  lineHeight: 20,
                  fontWeight: "700",
                  fontVariant: ["tabular-nums"],
                }}
              >
                {isPinnedHistorical
                  ? `正在回溯动作 #${resolvedPinnedOrder}`
                  : context.windowPercent !== null
                    ? `${Math.round(context.windowPercent)}%`
                    : formatTokens(reconstructed.totalTokens)}
              </Text>
              <Text
                numberOfLines={1}
                style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"], flexShrink: 1 }}
              >
                {isPinnedHistorical
                  ? `${historicalWindowTokens !== null ? `窗口 ${formatTokens(historicalWindowTokens)} · ` : ""}活跃 ${reconstructed.activeItems.length} 项 · ${context.compactionExact ? "精确归档" : "估算归档"} ${reconstructed.archivedItems.length} 项`
                  : context.windowUsedTokens !== null && context.windowMaxTokens !== null
                    ? `${formatTokens(context.windowUsedTokens)} / ${formatTokens(context.windowMaxTokens)}${context.remainingTokens !== null ? ` · 余 ${formatTokens(context.remainingTokens)}` : ""}`
                    : `可见体积 ${formatTokens(reconstructed.totalTokens)}`}
              </Text>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
              {isPinnedHistorical ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="回到最新上下文状态"
                  onPress={() => {
                    cancelPendingScroll();
                    setPinnedOrder(null);
                    setSelectedPointId(null);
                    setSelectedEventId(null);
                  }}
                  style={{
                    minHeight: 24,
                    paddingHorizontal: 7,
                    borderRadius: 5,
                    backgroundColor: colors.accent,
                    justifyContent: "center",
                  }}
                >
                  <Text style={{ color: colors.surface0, fontSize: 10, lineHeight: 14, fontWeight: "700" }}>回到最新状态</Text>
                </Pressable>
              ) : null}

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="切换折叠上下文时间线"
                onPress={() => setTrendCollapsed((prev) => !prev)}
                style={{
                  minHeight: 24,
                  paddingHorizontal: 7,
                  borderRadius: 5,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface0,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 3,
                }}
              >
                <Icon name="TrendingUp" size={11} color={colors.foregroundMuted} />
                <Text style={{ color: colors.foreground, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>
                  {trendCollapsed ? "展开趋势" : "收起趋势"}
                </Text>
                <Icon name={trendCollapsed ? "ChevronDown" : "ChevronUp"} size={11} color={colors.foregroundMuted} />
              </Pressable>
            </View>
          </View>

          {context.windowPercent !== null ? (
            <View style={{ height: 5, borderRadius: 3, backgroundColor: colors.surface2, overflow: "hidden" }}>
              {!isPinnedHistorical ? (
                <View
                  style={{
                    height: 5,
                    width: `${Math.max(0, Math.min(100, context.windowPercent))}%`,
                    backgroundColor:
                      context.windowPercent >= 90
                        ? colors.statusDanger
                        : context.windowPercent >= 75
                          ? colors.statusWarning
                          : colors.accent,
                  }}
                />
              ) : historicalWindowPercent !== null ? (
                <View
                  style={{
                    height: 5,
                    width: `${Math.max(0, Math.min(100, historicalWindowPercent))}%`,
                    backgroundColor: colors.accent,
                    opacity: 0.72,
                  }}
                />
              ) : null}
            </View>
          ) : null}

          <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14 }}>
            {isPinnedHistorical
              ? historicalAnchoredBaseline !== null
                ? "历史节点回溯态（已锚定该轮实测窗口基座，不倒推最新基座）"
                : hasMeasuredHistoricalWindow
                  ? "历史节点回溯态（已记录该步实测窗口占用，基座未单独拆分，不倒推当前基座）"
                  : "历史节点回溯态（该节点无独立窗口锚点，仅统计可见上下文，不倒推当前基座）"
              : baselineReasonNote(context.baselineReason)}
          </Text>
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
                  accessibilityLabel={`上下文重点：${hl.title}`}
                  onPress={() => handleContextHighlightPress(hl)}
                  style={{
                    minHeight: 27,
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
                  <Icon name="ChevronRight" size={11} color={colors.foregroundMuted} />
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {/* Row 3: Collapsible Context Timeline & Trend (stays docked so clicking bars immediately updates browser below!) */}
        {!trendCollapsed ? (
          <View
            style={{
              padding: 9,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
              gap: 7,
            }}
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Icon name="TrendingUp" size={12} color={colors.foregroundMuted} />
                <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "700" }}>
                  上下文时间线与趋势
                </Text>
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5, maxWidth: "100%", flexShrink: 1 }}>
                <SegmentedTrack theme={theme}>
                  <SegmentButton
                    label="按轮"
                    accessibilityLabel="上下文粒度：按轮"
                    active={granularity === "turn"}
                    onPress={() => switchGranularity("turn")}
                    theme={theme}
                  />
                  <SegmentButton
                    label="按步"
                    accessibilityLabel="上下文粒度：按步"
                    active={granularity === "step"}
                    onPress={() => switchGranularity("step")}
                    theme={theme}
                  />
                </SegmentedTrack>
                <SegmentedTrack theme={theme}>
                  <SegmentButton
                    label="累计总量"
                    accessibilityLabel="上下文趋势：累计总量"
                    active={trendMode === "total"}
                    onPress={() => switchTrendMode("total")}
                    theme={theme}
                  />
                  <SegmentButton
                    label="净变化"
                    accessibilityLabel="上下文趋势：净变化"
                    active={trendMode === "delta"}
                    onPress={() => switchTrendMode("delta")}
                    theme={theme}
                  />
                </SegmentedTrack>
                {trendMode === "total" && hasAnyPointBaseline ? (
                  <SegmentedTrack theme={theme}>
                    <SegmentButton
                      label="仅看对话"
                      accessibilityLabel="上下文柱图口径：仅看对话"
                      active={!includeBaselineInTrend}
                      onPress={() => setIncludeBaselineInTrend(false)}
                      theme={theme}
                    />
                    <SegmentButton
                      label="含基座"
                      accessibilityLabel="上下文柱图口径：含基座"
                      active={includeBaselineInTrend}
                      onPress={() => setIncludeBaselineInTrend(true)}
                      theme={theme}
                    />
                  </SegmentedTrack>
                ) : null}
              </View>
            </View>

            <ScrollView
              ref={timelineScrollRef}
              horizontal
              showsHorizontalScrollIndicator
              contentContainerStyle={{ gap: 8, paddingVertical: 2, alignItems: "stretch" }}
            >
              {timelinePoints.map((pt) => {
                const isSelected = activePoint?.pointId === pt.pointId;
                const display = pointDisplayById.get(pt.pointId)!;
                const barTotalValue = display.barTotalValue;
                const barCategories = includeBaselineInTrend
                  ? CONTEXT_CATEGORIES
                  : CONTEXT_CATEGORIES.filter((cat) => cat !== "baseline");
                const hasPositiveSegment = barCategories.some((cat) => display.cats[cat] > 0);
                const windowCaption = display.windowCaption;
                const barHeight =
                  trendMode === "total"
                    ? Math.max(7, Math.round((barTotalValue / maxTotalBar) * 44))
                    : Math.max(7, Math.round((Math.abs(pt.netDeltaTokens) / maxAbsDeltaBar) * 44));

                return (
                  <Pressable
                    key={pt.pointId}
                    accessibilityRole="button"
                    accessibilityLabel={`上下文时间线节点 ${pt.label}`}
                    accessibilityState={{ selected: isSelected }}
                    onPress={() => {
                      cancelPendingScroll();
                      setSelectedEventId(null);
                      if (hasExplicitPointSelection && activePoint?.pointId === pt.pointId) {
                        setSelectedPointId(null);
                        setPinnedOrder(null);
                      } else {
                        setSelectedPointId(pt.pointId);
                        setPinnedOrder(pt.actionOrder);
                      }
                    }}
                    style={{
                      width: 54,
                      // Compensate selected 2px border vs unselected 1px border so every bar baseline aligns identically
                      paddingVertical: isSelected ? 4 : 5,
                      paddingHorizontal: isSelected ? 2 : 3,
                      borderRadius: 6,
                      backgroundColor: isSelected ? colors.surface2 : colors.surface0,
                      borderWidth: isSelected ? 2 : 1,
                      borderColor: isSelected ? colors.accent : colors.border,
                      opacity: hasExplicitPointSelection && !isSelected ? 0.42 : 1,
                      alignItems: "center",
                      gap: 3,
                    }}
                  >
                    {hasAnyMeasuredWindowCaption ? (
                      <View style={{ height: 11, justifyContent: "center", alignItems: "center" }}>
                        {windowCaption ? (
                          <Text
                            numberOfLines={1}
                            style={{
                              color: colors.foregroundMuted,
                              fontSize: 8.5,
                              lineHeight: 11,
                              fontVariant: ["tabular-nums"],
                            }}
                          >
                            {windowCaption}
                          </Text>
                        ) : null}
                      </View>
                    ) : null}

                    <View style={{ height: 12, justifyContent: "center", alignItems: "center" }}>
                      <Text
                        numberOfLines={1}
                        style={{
                          color: isSelected
                            ? colors.accent
                            : trendMode === "delta"
                              ? pt.netDeltaTokens < 0
                                ? colors.statusSuccess
                                : colors.foregroundMuted
                              : colors.foregroundMuted,
                          fontSize: 9,
                          lineHeight: 12,
                          fontWeight: isSelected ? "700" : "500",
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {trendMode === "total" ? formatTokens(barTotalValue) : formatSignedTokens(pt.netDeltaTokens)}
                      </Text>
                    </View>

                    <View style={{ height: 46, width: 22, justifyContent: "flex-end", borderRadius: 3, overflow: "hidden" }}>
                      {trendMode === "total" ? (
                        <View
                          style={{
                            height: barHeight,
                            width: 22,
                            borderRadius: 3,
                            overflow: "hidden",
                            backgroundColor: hasPositiveSegment ? undefined : colors.surface2,
                          }}
                        >
                          {barCategories.map((cat) => {
                            const val = display.cats[cat];
                            if (val <= 0) return null;
                            return (
                              <View
                                key={cat}
                                style={{ flex: val, backgroundColor: contextCategoryColor(cat, theme) }}
                              />
                            );
                          })}
                        </View>
                      ) : (
                        <View
                          style={{
                            height: barHeight,
                            width: 22,
                            borderRadius: 3,
                            backgroundColor: pt.netDeltaTokens < 0 ? colors.statusSuccess : colors.accent,
                          }}
                        />
                      )}
                    </View>

                    <View
                      style={{
                        height: 16,
                        paddingHorizontal: 5,
                        borderRadius: 4,
                        justifyContent: "center",
                        alignItems: "center",
                        backgroundColor: isSelected ? colors.accent : "transparent",
                      }}
                    >
                      <Text
                        style={{
                          color: isSelected ? colors.surface0 : colors.foreground,
                          fontSize: 10,
                          lineHeight: 13,
                          fontWeight: isSelected ? "700" : "500",
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {pt.label}
                      </Text>
                    </View>

                    {hasAnyMilestoneFlag ? (
                      <View style={{ height: 12, justifyContent: "center", alignItems: "center" }}>
                        {pt.flags[0] ? (
                          <Text numberOfLines={1} style={{ color: colors.accent, fontSize: 9, lineHeight: 11 }}>
                            {MILESTONE_LABELS[pt.flags[0]]}
                          </Text>
                        ) : null}
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>

            {activePoint ? (
              <View
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 5,
                  borderRadius: 5,
                  backgroundColor: colors.surface0,
                  gap: 2,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <Text
                    numberOfLines={1}
                    style={{
                      color: colors.foreground,
                      fontSize: 11,
                      lineHeight: 15,
                      fontWeight: "600",
                      fontVariant: ["tabular-nums"],
                      flex: 1,
                    }}
                  >
                    {`节点 ${activePoint.label}（第 ${activePoint.turnIndex} 轮 · 动作 #${activePoint.actionOrder}）`}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="在执行时间轴定位当前上下文节点"
                    onPress={() =>
                      onCrossJump({
                        tab: "timeline",
                        turnKey: activePoint.turnKey,
                        turnIndex: activePoint.turnIndex,
                        actionId:
                          inspection?.timeline.actions.find((a) => a.actionOrder === activePoint.actionOrder)?.actionId ??
                          null,
                      })
                    }
                  >
                    <Text style={{ color: colors.accent, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>定位时间轴 →</Text>
                  </Pressable>
                </View>
                <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14 }}>
                  {[
                    activePoint.brief.user && activePoint.brief.user !== "—" ? `用户：${activePoint.brief.user}` : null,
                    activePoint.brief.incoming && activePoint.brief.incoming !== "—" ? `新增：${activePoint.brief.incoming}` : null,
                    activePoint.brief.response && activePoint.brief.response !== "—" ? `响应：${activePoint.brief.response}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "—"}
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}

        {/* Row 4: 3-Way Sub-View Segmented Switcher */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 3,
            padding: 3,
            borderRadius: 7,
            backgroundColor: colors.surface2,
          }}
        >
          {(
            [
              {
                id: "browse" as const,
                label: "浏览与组成",
                badge:
                  trendMode === "delta"
                    ? formatSignedTokens(deltaSnapshot.netVisibleDeltaTokens)
                    : `${visibleBrowserEntries.length}`,
                tone:
                  trendMode === "delta"
                    ? deltaSnapshot.netVisibleDeltaTokens < 0
                      ? colors.statusSuccess
                      : colors.accent
                    : colors.foregroundMuted,
              },
              {
                id: "changes" as const,
                label: "变化与压缩",
                badge: changesBadgeCount > 0 ? `${changesBadgeCount}` : null,
                tone: colors.foregroundMuted,
              },
              {
                id: "diagnostics" as const,
                label: "缓存与基座",
                badge: diagnosticsBadgeText,
                tone: diagnosticsAlertsCount > 0 ? colors.statusWarning : colors.foregroundMuted,
              },
            ] as const
          ).map((sv) => {
            const active = activeSubView === sv.id;
            return (
              <Pressable
                key={sv.id}
                accessibilityRole="button"
                accessibilityLabel={`上下文子视图：${sv.label}`}
                accessibilityState={{ selected: active }}
                onPress={() => switchSubView(sv.id)}
                style={{
                  flex: 1,
                  minHeight: 28,
                  paddingHorizontal: 6,
                  borderRadius: 5,
                  backgroundColor: active ? colors.surface0 : "transparent",
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    color: active ? colors.foreground : colors.foregroundMuted,
                    fontSize: 11,
                    lineHeight: 15,
                    fontWeight: active ? "700" : "500",
                  }}
                >
                  {sv.label}
                </Text>
                {sv.badge ? (
                  <Text
                    numberOfLines={1}
                    style={{
                      color: active ? (sv.tone === colors.foregroundMuted ? colors.accent : sv.tone) : sv.tone,
                      fontSize: 10,
                      lineHeight: 14,
                      fontWeight: "700",
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {sv.badge}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
        </ScrollView>
      </View>

      {/* Active Sub-View Scrollable Area — full height, constant bottom clearance so overlay drawer never triggers jump */}
      <ScrollView
        ref={mainScrollRef}
        style={{ flex: 1, minHeight: paneBudget.minBodyHeight }}
        scrollEventThrottle={16}
        onLayout={(e) => {
          const nextH = Math.max(0, Math.round(e.nativeEvent.layout.height));
          if (nextH > 0) mainViewportHeightRef.current = nextH;
        }}
        onScrollBeginDrag={() => {
          cancelPendingScroll();
        }}
        onScroll={(e) => {
          const nextY = Math.max(0, e.nativeEvent.contentOffset.y);
          const prevY = mainScrollYRef.current;
          mainScrollYRef.current = nextY;
          const prog = programmaticScrollRef.current;
          if (prog !== null) {
            if (Math.abs(nextY - prog.targetY) <= 1) {
              programmaticScrollRef.current = null;
              return;
            }
            if (Date.now() <= prog.until && nextY >= prog.minY && nextY <= prog.maxY) {
              // Intermediate frame of animated programmatic scroll — keep delayed-growth reveal armed!
              return;
            }
            cancelPendingScroll();
            return;
          }
          if (Math.abs(nextY - prevY) > 2) {
            cancelPendingScroll();
          }
        }}
        contentContainerStyle={{ padding: pad, paddingBottom: pad + paneBudget.drawerClearance, gap: 12 }}
      >
        {activeSubView === "browse" ? (
          <>
            {/* Interactive 7-Category Composition Strip (syncs cleanly between Total and Delta modes!) */}
            <View
              style={{
                padding: 11,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                gap: 8,
              }}
            >
              <SectionHeader
                title={trendMode === "delta" ? `类别净变化（${scopeLabel}）` : "组成类别及比例"}
                icon="PieChart"
                trailing={
                  trendMode === "delta"
                    ? `净值 ${formatSignedTokens(deltaSnapshot.netVisibleDeltaTokens)}`
                    : `合计 ${formatTokens(reconstructed.totalTokens)} Token`
                }
                theme={theme}
              />

              {activeCompositionRows.some((r) => r.tokens > 0) ? (
                <View
                  style={{
                    flexDirection: "row",
                    height: 7,
                    borderRadius: 4,
                    overflow: "hidden",
                    backgroundColor: colors.surface2,
                    gap: 1,
                  }}
                >
                  {activeCompositionRows
                    .filter((row) => row.tokens > 0)
                    .map((row) => (
                      <View
                        key={row.category}
                        style={{
                          flex: row.tokens,
                          backgroundColor: contextCategoryColor(row.category, theme),
                          opacity: categoryFilter === "all" || categoryFilter === row.category ? 1 : 0.25,
                        }}
                      />
                    ))}
                </View>
              ) : null}

              {activeCompositionRows.length === 0 ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                  当前节点无上下文净变化。
                </Text>
              ) : (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {activeCompositionRows.map((row) => {
                    const meta = CONTEXT_CATEGORY_META[row.category];
                    const swatch = contextCategoryColor(row.category, theme);
                    const isBaseline = row.category === "baseline";
                    const isFocused = categoryFilter === row.category;
                    const primaryMetric =
                      trendMode === "delta"
                        ? formatSignedTokens(row.deltaTokens)
                        : row.tokens > 0
                          ? formatTokens(row.tokens)
                          : "未锚定";
                    const metricColor =
                      trendMode === "delta"
                        ? row.deltaTokens < 0
                          ? colors.statusSuccess
                          : row.deltaTokens > 0
                            ? colors.statusWarning
                            : colors.foregroundMuted
                        : colors.foreground;

                    return (
                      <Pressable
                        key={row.category}
                        accessibilityRole="button"
                        accessibilityLabel={
                          isBaseline
                            ? `查看系统与工具基座明细`
                            : `聚焦上下文类别：${meta.label}`
                        }
                        accessibilityState={{ selected: isFocused }}
                        onPress={() => {
                          if (isBaseline) {
                            switchSubView("diagnostics", false);
                            cancelPendingScroll();
                            setPendingScrollTarget({ kind: "section", section: "baseline" });
                            setLocateSeq((s) => s + 1);
                            return;
                          }
                          cancelPendingScroll();
                          setCategoryFilter((prev) => (prev === row.category ? "all" : row.category));
                          setCollapsedCategories((prev) => ({ ...prev, [row.category]: false }));
                        }}
                        style={{
                          flexBasis: "47%",
                          flexGrow: 1,
                          minWidth: 140,
                          paddingHorizontal: 8,
                          paddingVertical: 6,
                          borderRadius: 6,
                          backgroundColor: isFocused ? colors.surface2 : colors.surface0,
                          borderWidth: 1,
                          borderColor: isFocused ? colors.accent : colors.border,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1, minWidth: 0 }}>
                          <View style={{ width: 7, height: 7, borderRadius: 2, backgroundColor: swatch, flexShrink: 0 }} />
                          <Text
                            numberOfLines={1}
                            style={{
                              color: isFocused ? colors.accent : colors.foreground,
                              fontSize: 11,
                              lineHeight: 15,
                              fontWeight: isFocused ? "700" : "500",
                              flexShrink: 1,
                            }}
                          >
                            {meta.label}
                          </Text>
                        </View>
                        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 4, flexShrink: 0 }}>
                          <Text
                            style={{
                              color: metricColor,
                              fontSize: 11,
                              lineHeight: 15,
                              fontWeight: "700",
                              fontVariant: ["tabular-nums"],
                            }}
                          >
                            {primaryMetric}
                          </Text>
                          {trendMode === "total" ? (
                            <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontVariant: ["tabular-nums"] }}>
                              {formatPercent(row.sharePercent, 0)}
                            </Text>
                          ) : null}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>

            {/* Context Browser — supports BOTH Cumulative Total AND Synced Net Delta! */}
            <View
              onLayout={(e) => {
                const nextY = Math.round(e.nativeEvent.layout.y);
                if (browserSectionYRef.current === null || Math.abs(nextY - browserSectionYRef.current) >= 1) {
                  browserSectionYRef.current = nextY;
                  bumpLayoutVersion();
                }
              }}
              style={{
                padding: 11,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                gap: 9,
              }}
            >
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <SectionHeader
                  title="上下文浏览器"
                  icon="FolderTree"
                  trailing={`${scopeLabel} · ${visibleBrowserEntries.length} 项`}
                  theme={theme}
                />
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
                  <SegmentedTrack theme={theme}>
                    <SegmentButton
                      label="全集"
                      accessibilityLabel="上下文浏览器口径：全集"
                      active={trendMode === "total"}
                      onPress={() => switchTrendMode("total")}
                      theme={theme}
                    />
                    <SegmentButton
                      label="净变化"
                      accessibilityLabel="上下文浏览器口径：净变化"
                      active={trendMode === "delta"}
                      onPress={() => switchTrendMode("delta")}
                      theme={theme}
                    />
                  </SegmentedTrack>
                  <SegmentedTrack theme={theme}>
                    <SegmentButton
                      label="按类别分组"
                      accessibilityLabel="上下文浏览器视图：按类别分组"
                      active={browserMode === "grouped"}
                      onPress={() => switchBrowserMode("grouped")}
                      theme={theme}
                    />
                    <SegmentButton
                      label="DNA 平铺"
                      accessibilityLabel="上下文浏览器视图：DNA 平铺"
                      active={browserMode === "dna"}
                      onPress={() => switchBrowserMode("dna")}
                      theme={theme}
                    />
                  </SegmentedTrack>
                </View>
              </View>

              {/* Delta Mode Quick Breakdown & Change-Kind Filter Chips */}
              {trendMode === "delta" ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 5 }}>
                  {(
                    [
                      {
                        id: "all" as const,
                        label: `全部变更 (${deltaSnapshot.entries.length})`,
                        color: colors.foreground,
                      },
                      {
                        id: "added" as const,
                        label: `新增 ${deltaSnapshot.addedCount}${deltaSnapshot.addedTokens > 0 ? ` (+${formatTokens(deltaSnapshot.addedTokens)})` : ""}`,
                        color: colors.accent,
                      },
                      ...(deltaSnapshot.editedCount > 0 || deltaKindFilter === "edited"
                        ? [
                            {
                              id: "edited" as const,
                              label: `裁剪 ${deltaSnapshot.editedCount}${deltaSnapshot.editedDeltaTokens !== 0 ? ` (${formatSignedTokens(deltaSnapshot.editedDeltaTokens)})` : ""}`,
                              color: colors.statusWarning,
                            },
                          ]
                        : []),
                      {
                        id: "removed" as const,
                        label: `压缩/移除 ${deltaSnapshot.removedCount}${deltaSnapshot.removedTokens > 0 ? ` (-${formatTokens(deltaSnapshot.removedTokens)})` : ""}`,
                        color: colors.statusSuccess,
                      },
                    ] as const
                  ).map((chip) => {
                    const active = deltaKindFilter === chip.id;
                    return (
                      <Pressable
                        key={chip.id}
                        accessibilityRole="button"
                        accessibilityLabel={`净变化筛选：${chip.label}`}
                        accessibilityState={{ selected: active }}
                        onPress={() => {
                          cancelPendingScroll();
                          setDeltaKindFilter(chip.id);
                        }}
                        style={{
                          minHeight: 24,
                          paddingHorizontal: 8,
                          borderRadius: 12,
                          backgroundColor: active ? colors.foreground : colors.surface0,
                          borderWidth: 1,
                          borderColor: active ? colors.foreground : colors.border,
                          justifyContent: "center",
                        }}
                      >
                        <Text
                          style={{
                            color: active ? colors.surface0 : chip.color,
                            fontSize: 10,
                            lineHeight: 14,
                            fontWeight: "600",
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {chip.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}

              {/* Search + Active Category Chip + Archive Toggle (Total mode) */}
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 7 }}>
                <View
                  style={{
                    flex: 1,
                    minWidth: 150,
                    minHeight: 30,
                    paddingHorizontal: 8,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface0,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <Icon name="Search" size={12} color={colors.foregroundMuted} />
                  <TextInput
                    accessibilityLabel="搜索上下文条目"
                    value={searchQuery}
                    onChangeText={(nextQuery) => {
                      cancelPendingScroll();
                      setSearchQuery(nextQuery);
                    }}
                    placeholder="搜索标题、文件或摘要…"
                    placeholderTextColor={colors.foregroundMuted}
                    style={{ flex: 1, color: colors.foreground, fontSize: 12, paddingVertical: 3 }}
                  />
                  {searchQuery ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="清空上下文搜索"
                      onPress={() => setSearchQuery("")}
                    >
                      <Icon name="X" size={12} color={colors.foregroundMuted} />
                    </Pressable>
                  ) : null}
                </View>

                {categoryFilter !== "all" ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`清除类别筛选：${CONTEXT_CATEGORY_META[categoryFilter].label}`}
                    onPress={() => {
                      cancelPendingScroll();
                      setCategoryFilter("all");
                    }}
                    style={{
                      minHeight: 30,
                      paddingHorizontal: 8,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: colors.accent,
                      backgroundColor: colors.surface2,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    <View style={{ width: 6, height: 6, borderRadius: 2, backgroundColor: contextCategoryColor(categoryFilter, theme) }} />
                    <Text style={{ color: colors.accent, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>
                      {CONTEXT_CATEGORY_META[categoryFilter].shortLabel}
                    </Text>
                    <Icon name="X" size={11} color={colors.accent} />
                  </Pressable>
                ) : null}

                {trendMode === "total" && reconstructed.archivedItems.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={context.compactionExact ? "切换显示精确已压缩归档" : "切换显示估算已压缩归档"}
                    onPress={() => {
                      cancelPendingScroll();
                      setShowArchived((prev) => !prev);
                    }}
                    style={{
                      minHeight: 30,
                      paddingHorizontal: 8,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: showArchived ? colors.accent : colors.border,
                      backgroundColor: showArchived ? colors.surface2 : colors.surface0,
                      justifyContent: "center",
                    }}
                  >
                    <Text style={{ color: showArchived ? colors.accent : colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontWeight: "500" }}>
                      {`${context.compactionExact ? "精确归档" : "估算归档"} (${reconstructed.archivedItems.length})`}
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              {visibleBrowserEntries.length === 0 ? (
                <View style={{ paddingVertical: 14, alignItems: "center", gap: 8 }}>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                    {trendMode === "delta"
                      ? `节点 ${deltaSnapshot.pointLabel} 在当前筛选下无净变化条目。`
                      : "当前筛选条件下暂无上下文条目。"}
                  </Text>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    {trendMode === "delta" ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="切换回全集浏览"
                        onPress={() => switchTrendMode("total")}
                        style={{
                          minHeight: 28,
                          paddingHorizontal: 10,
                          borderRadius: 5,
                          borderWidth: 1,
                          borderColor: colors.border,
                          backgroundColor: colors.surface0,
                          justifyContent: "center",
                        }}
                      >
                        <Text style={{ color: colors.accent, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>切换到全集</Text>
                      </Pressable>
                    ) : null}
                    {categoryFilter !== "all" || deltaKindFilter !== "all" || searchQuery ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="重置浏览器筛选"
                        onPress={() => {
                          setCategoryFilter("all");
                          setDeltaKindFilter("all");
                          setSearchQuery("");
                        }}
                        style={{
                          minHeight: 28,
                          paddingHorizontal: 10,
                          borderRadius: 5,
                          borderWidth: 1,
                          borderColor: colors.border,
                          backgroundColor: colors.surface0,
                          justifyContent: "center",
                        }}
                      >
                        <Text style={{ color: colors.accent, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>重置筛选</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              ) : browserMode === "grouped" ? (
                <View
                  onLayout={(e) => {
                    const nextY = Math.round(e.nativeEvent.layout.y);
                    if (browserBodyYRef.current === null || Math.abs(nextY - browserBodyYRef.current) >= 1) {
                      browserBodyYRef.current = nextY;
                      bumpLayoutVersion();
                    }
                  }}
                  style={{ gap: 7 }}
                >
                  {CONTEXT_CATEGORIES.filter((cat) => cat !== "baseline").map((category) => {
                    const catEntries = visibleBrowserEntries.filter((e) => e.item.category === category);
                    if (catEntries.length === 0) return null;
                    const meta = CONTEXT_CATEGORY_META[category];
                    const catTotalTokens =
                      trendMode === "delta"
                        ? catEntries.reduce((sum, e) => sum + (e.deltaMeta?.deltaTokens ?? 0), 0)
                        : catEntries.reduce((sum, e) => sum + e.item.tokens, 0);
                    const isCollapsed = Boolean(collapsedCategories[category]);
                    const isCapExpanded = Boolean(expandedCategoryCaps[category]);
                    const categoryHasSelected = catEntries.some((e) => e.item.itemId === selectedItemId);
                    const shouldExpandCap =
                      isCapExpanded || catEntries.length <= DEFAULT_CATEGORY_VISIBLE_ITEMS;
                    const shownEntries = shouldExpandCap
                      ? catEntries
                      : catEntries.slice(0, DEFAULT_CATEGORY_VISIBLE_ITEMS);

                    return (
                      <View
                        key={category}
                        onLayout={(e) => {
                          const nextY = Math.round(e.nativeEvent.layout.y);
                          const prev = categoryCardYRef.current[category];
                          if (prev === undefined || Math.abs(nextY - prev) >= 1) {
                            categoryCardYRef.current[category] = nextY;
                            bumpLayoutVersion();
                          }
                        }}
                        style={{
                          borderRadius: 6,
                          backgroundColor: colors.surface0,
                          borderWidth: categoryHasSelected ? 1 : 0,
                          borderColor: categoryHasSelected ? colors.accent : undefined,
                          padding: 8,
                          gap: 6,
                        }}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`折叠或展开类别：${meta.label}`}
                          onPress={() => {
                            cancelPendingScroll();
                            setCollapsedCategories((prev) => ({ ...prev, [category]: !prev[category] }));
                          }}
                          style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <Icon
                              name={isCollapsed ? "ChevronRight" : "ChevronDown"}
                              size={12}
                              color={colors.foregroundMuted}
                            />
                            <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: contextCategoryColor(category, theme) }} />
                            <Text
                              style={{
                                color: categoryHasSelected ? colors.accent : colors.foreground,
                                fontSize: 12,
                                lineHeight: 16,
                                fontWeight: "700",
                              }}
                            >
                              {`${meta.label} (${catEntries.length})`}
                            </Text>
                          </View>
                          <Text
                            style={{
                              color:
                                trendMode === "delta"
                                  ? catTotalTokens < 0
                                    ? colors.statusSuccess
                                    : catTotalTokens > 0
                                      ? colors.statusWarning
                                      : colors.foregroundMuted
                                  : colors.foreground,
                              fontSize: 11,
                              lineHeight: 15,
                              fontWeight: "700",
                              fontVariant: ["tabular-nums"],
                            }}
                          >
                            {trendMode === "delta" ? formatSignedTokens(catTotalTokens) : formatTokens(catTotalTokens)}
                          </Text>
                        </Pressable>

                        {!isCollapsed ? (
                          <View
                            onLayout={(e) => {
                              const nextY = Math.round(e.nativeEvent.layout.y);
                              const prev = categoryItemsWrapYRef.current[category];
                              if (prev === undefined || Math.abs(nextY - prev) >= 1) {
                                categoryItemsWrapYRef.current[category] = nextY;
                                bumpLayoutVersion();
                              }
                            }}
                            style={{ gap: 5 }}
                          >
                            {shownEntries.map((entry) => (
                              <View
                                key={entry.item.itemId}
                                onLayout={(e) => {
                                  const nextY = Math.round(e.nativeEvent.layout.y);
                                  const nextH = Math.round(e.nativeEvent.layout.height);
                                  const prev = itemLocalYRef.current[entry.item.itemId];
                                  if (
                                    !prev ||
                                    prev.category !== category ||
                                    Math.abs(nextY - prev.y) >= 1 ||
                                    Math.abs(nextH - prev.height) >= 1
                                  ) {
                                    itemLocalYRef.current[entry.item.itemId] = {
                                      y: nextY,
                                      height: nextH > 0 ? nextH : 54,
                                      category,
                                    };
                                    if (pendingScrollItemId === entry.item.itemId) bumpLayoutVersion();
                                  }
                                }}
                              >
                                <BrowserItemCard
                                  item={entry.item}
                                  deltaMeta={entry.deltaMeta}
                                  selected={selectedItemId === entry.item.itemId}
                                  hasAnySelection={hasSelectedBrowserItem}
                                  effectiveOrder={reconstructed.targetOrder}
                                  compactionExact={Boolean(context.compactionExact)}
                                  theme={theme}
                                  onPress={() => handleInspectBrowserItem(entry.item, false)}
                                />
                              </View>
                            ))}

                            {catEntries.length > DEFAULT_CATEGORY_VISIBLE_ITEMS ? (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={
                                  shouldExpandCap
                                    ? `收起类别条目：${meta.label}`
                                    : `展开类别全部条目：${meta.label}`
                                }
                                onPress={() => {
                                  const nextExpanded = !shouldExpandCap;
                                  setExpandedCategoryCaps((prev) => ({
                                    ...prev,
                                    [category]: nextExpanded,
                                  }));
                                  if (!nextExpanded && selectedItemId) {
                                    const hiddenSelected = catEntries
                                      .slice(DEFAULT_CATEGORY_VISIBLE_ITEMS)
                                      .some((e) => e.item.itemId === selectedItemId);
                                    if (hiddenSelected) {
                                      cancelPendingScroll();
                                      setSelectedItemId(null);
                                      setSelectedEventId(null);
                                      onClearActionDetail();
                                    }
                                  }
                                }}
                                style={{
                                  minHeight: 26,
                                  borderRadius: 5,
                                  borderWidth: 1,
                                  borderColor: colors.border,
                                  backgroundColor: colors.surface1,
                                  alignItems: "center",
                                  justifyContent: "center",
                                }}
                              >
                                <Text style={{ color: colors.accent, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>
                                  {shouldExpandCap
                                    ? `收起（仅显示前 ${DEFAULT_CATEGORY_VISIBLE_ITEMS} 项）`
                                    : `展开其余 ${catEntries.length - DEFAULT_CATEGORY_VISIBLE_ITEMS} 项`}
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : (
                <View
                  onLayout={(e) => {
                    const nextY = Math.round(e.nativeEvent.layout.y);
                    if (browserBodyYRef.current === null || Math.abs(nextY - browserBodyYRef.current) >= 1) {
                      browserBodyYRef.current = nextY;
                      bumpLayoutVersion();
                    }
                  }}
                  style={{ gap: 8 }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      height: 18,
                      alignItems: "center",
                      borderRadius: 4,
                      paddingHorizontal: 2,
                      backgroundColor: colors.surface0,
                      gap: 1,
                    }}
                  >
                    {visibleBrowserEntries.map((entry) => {
                      const item = entry.item;
                      const isDnaSelected = selectedItemId === item.itemId;
                      const isCompacted =
                        entry.deltaMeta !== null
                          ? entry.deltaMeta.changeKind === "compacted" || entry.deltaMeta.changeKind === "removed"
                          : resolveItemStateAtOrder(item, reconstructed.targetOrder).archived;
                      const weight =
                        entry.deltaMeta !== null
                          ? Math.max(1, Math.abs(entry.deltaMeta.deltaTokens) || entry.item.tokens)
                          : Math.max(1, item.tokens);
                      return (
                        <Pressable
                          key={`dna:${item.itemId}`}
                          accessibilityRole="button"
                          accessibilityLabel={`DNA 片段：${item.title}`}
                          accessibilityState={{ selected: isDnaSelected }}
                          onPress={() => handleInspectBrowserItem(item, true)}
                          style={{
                            flex: weight,
                            height: isDnaSelected ? 16 : 10,
                            borderRadius: isDnaSelected ? 3 : 1,
                            backgroundColor: contextCategoryColor(item.category, theme),
                            borderWidth: isDnaSelected ? 2 : 0,
                            borderColor: isDnaSelected ? colors.foreground : undefined,
                            opacity: isDnaSelected
                              ? 1
                              : hasSelectedBrowserItem
                                ? 0.28
                                : isCompacted
                                  ? 0.38
                                  : 1,
                          }}
                        />
                      );
                    })}
                  </View>

                  <View
                    onLayout={(e) => {
                      const nextY = Math.round(e.nativeEvent.layout.y);
                      if (dnaItemsWrapYRef.current === null || Math.abs(nextY - dnaItemsWrapYRef.current) >= 1) {
                        dnaItemsWrapYRef.current = nextY;
                        bumpLayoutVersion();
                      }
                    }}
                    style={{ gap: 5 }}
                  >
                    {[...visibleBrowserEntries].reverse().map((entry) => (
                      <View
                        key={entry.item.itemId}
                        onLayout={(e) => {
                          const nextY = Math.round(e.nativeEvent.layout.y);
                          const nextH = Math.round(e.nativeEvent.layout.height);
                          const prev = itemLocalYRef.current[entry.item.itemId];
                          if (
                            !prev ||
                            prev.category !== "__dna__" ||
                            Math.abs(nextY - prev.y) >= 1 ||
                            Math.abs(nextH - prev.height) >= 1
                          ) {
                            itemLocalYRef.current[entry.item.itemId] = {
                              y: nextY,
                              height: nextH > 0 ? nextH : 54,
                              category: "__dna__",
                            };
                            if (pendingScrollItemId === entry.item.itemId) bumpLayoutVersion();
                          }
                        }}
                      >
                        <BrowserItemCard
                          item={entry.item}
                          deltaMeta={entry.deltaMeta}
                          selected={selectedItemId === entry.item.itemId}
                          hasAnySelection={hasSelectedBrowserItem}
                          effectiveOrder={reconstructed.targetOrder}
                          compactionExact={Boolean(context.compactionExact)}
                          showCategoryBadge
                          theme={theme}
                          onPress={() => handleInspectBrowserItem(entry.item, false)}
                        />
                      </View>
                    ))}
                  </View>
                </View>
              )}
            </View>
          </>
        ) : null}

        {activeSubView === "changes" ? (
          <>
            <View
              onLayout={(e) => {
                const nextY = Math.round(e.nativeEvent.layout.y);
                if (eventsCardYRef.current === null || Math.abs(nextY - eventsCardYRef.current) >= 1) {
                  eventsCardYRef.current = nextY;
                  if (pendingScrollTarget?.kind === "event") bumpLayoutVersion();
                }
              }}
              style={{
                padding: 11,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                gap: 8,
              }}
            >
              <SectionHeader title="变化原因" icon="GitCommitHorizontal" trailing={`共 ${filteredEvents.length} 条事件`} theme={theme} />

              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {EVENT_FILTER_OPTIONS.map((opt) => (
                  <SegmentButton
                    key={opt.id}
                    label={opt.label}
                    accessibilityLabel={`筛选变化原因：${opt.label}`}
                    active={eventFilter === opt.id}
                    onPress={() => {
                      if (opt.id !== eventFilter) {
                        setEventFilter(opt.id);
                      }
                    }}
                    theme={theme}
                    pill
                  />
                ))}
              </ScrollView>

              {filteredEvents.length === 0 ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>当前筛选下无变化事件。</Text>
              ) : (
                <View
                  onLayout={(e) => {
                    const nextY = Math.round(e.nativeEvent.layout.y);
                    if (eventsListWrapYRef.current === null || Math.abs(nextY - eventsListWrapYRef.current) >= 1) {
                      eventsListWrapYRef.current = nextY;
                      if (pendingScrollTarget?.kind === "event") bumpLayoutVersion();
                    }
                  }}
                  style={{ gap: 6 }}
                >
                  {filteredEvents.map((ev) => {
                    const isEvSelected = selectedEventId === ev.eventId;
                    const matchedItem = ev.itemId ? context.items.find((it) => it.itemId === ev.itemId) : undefined;
                    return (
                      <View
                        key={ev.eventId}
                        onLayout={(e) => {
                          const nextY = Math.round(e.nativeEvent.layout.y);
                          const prev = eventRowLocalYRef.current[ev.eventId];
                          if (prev === undefined || Math.abs(nextY - prev) >= 1) {
                            eventRowLocalYRef.current[ev.eventId] = nextY;
                            if (pendingScrollTarget?.kind === "event" && pendingScrollTarget.eventId === ev.eventId) {
                              bumpLayoutVersion();
                            }
                          }
                        }}
                      >
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`变化事件：${ev.title}`}
                        accessibilityState={{ selected: isEvSelected }}
                        onPress={() => {
                          if (isEvSelected) {
                            cancelPendingScroll();
                            setSelectedEventId(null);
                            setSelectedItemId(null);
                            setSelectedPointId(null);
                            setPinnedOrder(null);
                            onClearActionDetail();
                            return;
                          }
                          setSelectedEventId(ev.eventId);
                          pinToActionStep(ev.actionOrder);
                          if (matchedItem) {
                            selectBrowserItem(matchedItem, {
                              toggle: false,
                              shouldScroll: false,
                              targetOrder: ev.actionOrder,
                              keepEventSelection: true,
                            });
                            return;
                          }
                          cancelPendingScroll();
                          setSelectedItemId(null);
                          onClearActionDetail();
                        }}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          paddingHorizontal: 9,
                          paddingVertical: 7,
                          borderRadius: 6,
                          backgroundColor: isEvSelected ? colors.surface2 : colors.surface0,
                          borderTopWidth: 1,
                          borderRightWidth: 1,
                          borderBottomWidth: 1,
                          borderLeftWidth: isEvSelected ? 4 : 1,
                          borderColor: isEvSelected ? colors.accent : colors.border,
                        }}
                      >
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            {isEvSelected ? (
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
                              numberOfLines={1}
                              style={{
                                color: isEvSelected ? colors.accent : colors.foreground,
                                fontSize: 12,
                                lineHeight: 16,
                                fontWeight: isEvSelected ? "700" : "600",
                                flexShrink: 1,
                              }}
                            >
                              {`#${ev.turnIndex} · ${ev.title}`}
                            </Text>
                          </View>
                          <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
                            {ev.source}
                          </Text>
                        </View>
                        <View style={{ alignItems: "flex-end", gap: 3, flexShrink: 0 }}>
                          <Text
                            style={{
                              color:
                                ev.deltaTokens === null
                                  ? colors.foregroundMuted
                                  : ev.deltaTokens < 0
                                    ? colors.statusSuccess
                                    : colors.statusWarning,
                              fontSize: 11,
                              lineHeight: 15,
                              fontWeight: "700",
                              fontVariant: ["tabular-nums"],
                            }}
                          >
                            {ev.deltaTokens === null ? "未上报后置窗口锚点" : formatSignedTokens(ev.deltaTokens)}
                          </Text>
                          {matchedItem ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={`在浏览器定位变化事件：${ev.title}`}
                              onPress={() => {
                                setSelectedEventId(ev.eventId);
                                pinToActionStep(ev.actionOrder);
                                selectBrowserItem(matchedItem, {
                                  toggle: false,
                                  shouldScroll: true,
                                  targetOrder: ev.actionOrder,
                                  ensureBrowseSubView: true,
                                  clearFiltersIfIncompatible: true,
                                  keepEventSelection: true,
                                });
                              }}
                            >
                              <Text style={{ color: colors.accent, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>
                                浏览器定位 →
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                      </Pressable>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>

            {context.compactionSummaries && context.compactionSummaries.length > 0 ? (
              <View
                style={{
                  padding: 11,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface1,
                  gap: 8,
                }}
              >
                <SectionHeader
                  title={context.compactionExact ? "精确压缩边界与摘要" : "压缩检查点摘要"}
                  icon="Minimize2"
                  trailing={`${context.compactionSummaries.length} 次`}
                  theme={theme}
                />
                <View style={{ gap: 6 }}>
                  {context.compactionSummaries.map((comp, idx) => {
                    const navOrder =
                      comp.projectedActionOrder !== undefined
                        ? comp.projectedActionOrder
                        : context.stepPoints.some(
                              (p) => p.actionOrder === comp.actionOrder && p.flags.includes("compaction"),
                            ) || context.events.some((e) => e.kind === "compaction" && e.actionOrder === comp.actionOrder)
                          ? comp.actionOrder
                          : null;
                    const cardContent = (
                      <View
                        style={{
                          padding: 9,
                          borderRadius: 6,
                          backgroundColor: colors.surface0,
                          borderLeftWidth: 3,
                          borderLeftColor: colors.statusSuccess,
                          gap: 4,
                        }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
                            {navOrder !== null ? `动作 #${navOrder}` : `压缩检查点 #${idx + 1}`}
                          </Text>
                          <Text style={{ color: colors.statusSuccess, fontSize: 11, lineHeight: 15, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
                            {comp.tokensBefore !== null && comp.tokensAfter !== null
                              ? `${formatTokens(comp.tokensBefore)} → ${formatTokens(comp.tokensAfter)}`
                              : comp.tokensBefore !== null
                                ? `压缩前 ${formatTokens(comp.tokensBefore)}`
                                : "压缩已完成"}
                          </Text>
                        </View>
                        {comp.summary ? (
                          <Text numberOfLines={3} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                            {comp.summary}
                          </Text>
                        ) : null}
                        {comp.readFiles.length > 0 || comp.modifiedFiles.length > 0 || navOrder !== null ? (
                          <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontVariant: ["tabular-nums"] }}>
                            {[
                              comp.readFiles.length > 0 || comp.modifiedFiles.length > 0
                                ? `摘要追踪文件：读 ${comp.readFiles.length} · 改 ${comp.modifiedFiles.length}`
                                : null,
                              navOrder !== null ? "点击查看压缩净变化 →" : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </Text>
                        ) : null}
                      </View>
                    );

                    if (navOrder === null) {
                      return <View key={`comp:${comp.actionOrder}:${idx}`}>{cardContent}</View>;
                    }
                    return (
                      <Pressable
                        key={`comp:${comp.actionOrder}:${idx}`}
                        accessibilityRole="button"
                        accessibilityLabel={`回溯压缩动作 #${navOrder}`}
                        onPress={() => {
                          setSelectedEventId(null);
                          pinToActionStep(navOrder);
                          switchTrendMode("delta");
                          switchSubView("browse");
                        }}
                      >
                        {cardContent}
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}
          </>
        ) : null}

        {activeSubView === "diagnostics" ? (
          <>
            {context.cacheDiagnostics && context.cacheDiagnostics.length > 0 ? (
              <View
                style={{
                  padding: 11,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface1,
                  gap: 8,
                }}
              >
                <SectionHeader
                  title="KV Cache 失效根因诊断"
                  icon="Flame"
                  trailing={`${context.cacheDiagnostics.length} 次骤降`}
                  theme={theme}
                />
                <View style={{ gap: 6 }}>
                  {context.cacheDiagnostics.map((diag) => (
                    <Pressable
                      key={diag.id}
                      accessibilityRole="button"
                      accessibilityLabel={`定位缓存失温：第 ${diag.turnIndex} 轮 ${CACHE_DROP_REASON_LABELS[diag.reason]}`}
                      onPress={() => {
                        if (diag.actionId || diag.seqStart !== null) {
                          onCrossJump({
                            tab: "timeline",
                            turnIndex: diag.turnIndex,
                            actionId: diag.actionId ?? null,
                            seqStart: diag.seqStart ?? null,
                          });
                        }
                      }}
                      style={{
                        paddingHorizontal: 9,
                        paddingVertical: 7,
                        borderRadius: 6,
                        backgroundColor: colors.surface0,
                        borderLeftWidth: 3,
                        borderLeftColor: colors.statusWarning,
                        gap: 3,
                      }}
                    >
                      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
                            {`#${diag.turnIndex} · ${Math.round(diag.prevHitPercent)}% → ${Math.round(diag.currHitPercent)}%`}
                          </Text>
                          <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: colors.surface2 }}>
                            <Text style={{ color: colors.statusWarning, fontSize: 10, lineHeight: 14, fontWeight: "700" }}>
                              {CACHE_DROP_REASON_LABELS[diag.reason]}
                            </Text>
                          </View>
                        </View>
                        <Text style={{ color: colors.statusWarning, fontSize: 10, lineHeight: 14, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
                          {`+${formatTokens(diag.estimatedExtraInputTokens)} 重算${diag.estimatedExtraCostUsd !== null ? ` (${formatCost(diag.estimatedExtraCostUsd)})` : ""}`}
                        </Text>
                      </View>
                      <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
                        {diag.detail}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : (
              <View
                style={{
                  padding: 11,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface1,
                  gap: 4,
                }}
              >
                <SectionHeader title="KV Cache 失效根因诊断" icon="Flame" trailing="无骤降" theme={theme} />
                <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                  当前会话未检测到暖缓存骤降事件（持续冷缓存或稳定低命中不误报）。
                </Text>
              </View>
            )}

            <View
              onLayout={(e) => {
                const nextY = Math.round(e.nativeEvent.layout.y);
                if (baselineSectionYRef.current === null || Math.abs(nextY - baselineSectionYRef.current) >= 1) {
                  baselineSectionYRef.current = nextY;
                  if (pendingScrollTarget?.kind === "section" && pendingScrollTarget.section === "baseline") {
                    bumpLayoutVersion();
                  }
                }
              }}
              style={{
                padding: 11,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                gap: 10,
              }}
            >
              <SectionHeader
                title="系统与工具基座"
                icon="Cpu"
                trailing={context.baselineTokens !== null ? formatTokens(context.baselineTokens) : "未锚定"}
                theme={theme}
              />

              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                {baselineReasonNote(context.baselineReason)}
              </Text>

              {context.baselineSections && context.baselineSections.length > 0 ? (
                <View style={{ gap: 6, paddingTop: 8, borderTopWidth: 1, borderTopColor: colors.border }}>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontWeight: "700" }}>
                    Pi 系统提示白盒分段
                  </Text>
                  {context.baselineSections.map((sec) => {
                    const denom = Math.max(
                      1,
                      context.baselineTokens ?? context.baselineSections!.reduce((s, x) => s + x.tokens, 0),
                    );
                    const pct = Math.min(100, Math.round((sec.tokens / denom) * 100));
                    return (
                      <View key={sec.id} style={{ gap: 2 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "500", flexShrink: 1 }}>
                            {sec.label || formatBaselineSectionLabel(sec.id)}
                          </Text>
                          <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontVariant: ["tabular-nums"] }}>
                            {`${formatTokens(sec.tokens)} (${pct}%)`}
                          </Text>
                        </View>
                        <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.surface2, overflow: "hidden" }}>
                          <View
                            style={{
                              height: 4,
                              width: `${Math.max(2, pct)}%`,
                              backgroundColor: contextCategoryColor("baseline", theme),
                            }}
                          />
                        </View>
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {context.toolSchemas && context.toolSchemas.length > 0 ? (
                <View style={{ gap: 6, paddingTop: 8, borderTopWidth: 1, borderTopColor: colors.border }}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <View style={{ gap: 1 }}>
                      <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontWeight: "700" }}>
                        {`完整注册工具 Schema 目录 (${context.toolSchemas.length} 个)`}
                      </Text>
                      {(context.unusedToolSchemaTokens ?? 0) > 0 ? (
                        <Text style={{ color: colors.statusWarning, fontSize: 10, lineHeight: 14, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
                          {`未调用隐性税 ~${formatTokens(context.unusedToolSchemaTokens ?? 0)}`}
                        </Text>
                      ) : null}
                    </View>
                    <SegmentedTrack theme={theme}>
                      <SegmentButton
                        label="全部"
                        accessibilityLabel="工具 Schema 筛选：全部"
                        active={!onlyUnusedToolSchemas}
                        onPress={() => setOnlyUnusedToolSchemas(false)}
                        theme={theme}
                      />
                      <SegmentButton
                        label={`仅未调用 (${context.toolSchemas.filter((t) => t.unused).length})`}
                        accessibilityLabel="工具 Schema 筛选：仅未调用"
                        active={onlyUnusedToolSchemas}
                        onPress={() => setOnlyUnusedToolSchemas(true)}
                        theme={theme}
                      />
                    </SegmentedTrack>
                  </View>
                  {displayedToolSchemas.map((tool, idx) => (
                    <View
                      key={tool.name}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        paddingTop: idx > 0 ? 4 : 0,
                        borderTopWidth: idx > 0 ? 1 : 0,
                        borderTopColor: colors.border,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, fontWeight: "500", flexShrink: 1 }}>
                          {tool.name}
                        </Text>
                        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, flexShrink: 0 }}>
                          {tool.sourceLabel}
                        </Text>
                        {tool.unused ? (
                          <View style={{ paddingHorizontal: 4, paddingVertical: 1, borderRadius: 3, backgroundColor: colors.surface2, flexShrink: 0 }}>
                            <Text numberOfLines={1} style={{ color: colors.statusWarning, fontSize: 9, lineHeight: 12, fontWeight: "700" }}>
                              未调用
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, flexShrink: 0, fontVariant: ["tabular-nums"] }}>
                        {`${tool.calledCount} 次 · Schema ${formatTokens(tool.schemaTokens)}`}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : context.observedTools.length > 0 ? (
                <View style={{ gap: 5, paddingTop: 8, borderTopWidth: 1, borderTopColor: colors.border }}>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>
                    本会话已观测工具目录（当前模式未公开未调用工具 Schema 原文）
                  </Text>
                  {context.observedTools.map((tool, idx) => (
                    <View
                      key={tool.name}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        paddingTop: idx > 0 ? 4 : 0,
                        borderTopWidth: idx > 0 ? 1 : 0,
                        borderTopColor: colors.border,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, fontWeight: "500", flexShrink: 1 }}>
                          {tool.name}
                        </Text>
                        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, flexShrink: 0 }}>
                          {tool.sourceLabel}
                        </Text>
                      </View>
                      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, flexShrink: 0, fontVariant: ["tabular-nums"] }}>
                        {`${tool.calls} 次 · ${formatTokens(tool.totalTokens)}`}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
          </>
        ) : null}
      </ScrollView>

      {selectedBrowserItem && selectedActionForInspector ? (
        <View
          onLayout={(e) => {
            const nextH = Math.round(e.nativeEvent.layout.height);
            if (nextH <= 0) return;
            const prevH = inspectorHeightRef.current;
            inspectorHeightRef.current = nextH;
            // Re-evaluate visibility if async detail RPC grew the floating drawer after initial open
            if (nextH > prevH && activeRevealItemRef.current?.itemId === selectedBrowserItem.itemId) {
              recheckActiveBrowserRevealRef.current();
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
          <ScrollView contentContainerStyle={{ padding: pad }}>
            <ActionDetailInspector
              action={selectedActionForInspector}
              detailState={detailState}
              theme={theme}
              defaultTab="preview"
              crossJumpLabel="在时间轴查看此步"
              crossJumpAccessibilityLabel="在时间轴查看此步"
              onCrossJump={() =>
                onCrossJump({
                  tab: "timeline",
                  turnKey: selectedBrowserItem.turnKey,
                  turnIndex: selectedBrowserItem.turnIndex,
                  actionId: selectedBrowserItem.actionId,
                  seqStart: selectedBrowserItem.seqStart,
                })
              }
              onExpandFull={() => {
                const matchedAction = inspection?.timeline.actions.find(
                  (a) => a.actionId === selectedBrowserItem.actionId,
                );
                void onLoadActionDetail({
                  actionId: selectedBrowserItem.actionId,
                  seqStart: matchedAction ? matchedAction.seqStart : selectedBrowserItem.seqStart,
                  seqEnd: matchedAction ? matchedAction.seqEnd : selectedBrowserItem.seqEnd,
                  callId: matchedAction?.callId ?? null,
                  status: matchedAction?.status ?? null,
                  expandFull: true,
                });
              }}
              onLoadNextChunk={(nextCharOffset) => {
                const matchedAction = inspection?.timeline.actions.find(
                  (a) => a.actionId === selectedBrowserItem.actionId,
                );
                void onLoadActionDetail({
                  actionId: selectedBrowserItem.actionId,
                  seqStart: matchedAction ? matchedAction.seqStart : selectedBrowserItem.seqStart,
                  seqEnd: matchedAction ? matchedAction.seqEnd : selectedBrowserItem.seqEnd,
                  callId: matchedAction?.callId ?? null,
                  status: matchedAction?.status ?? null,
                  expandFull: true,
                  charOffset: nextCharOffset,
                });
              }}
              onClose={() => {
                cancelPendingScroll();
                inspectorHeightRef.current = 0;
                setSelectedItemId(null);
                setSelectedEventId(null);
                onClearActionDetail();
              }}
            />
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

function resolveDeltaBadge(
  deltaMeta: ContextDeltaBrowserEntry,
  itemCompactionExact: boolean,
  theme: PluginTheme,
): { label: string; color: string } {
  const colors = theme.colors;
  if (deltaMeta.changeKind === "added") {
    return { label: "新增", color: colors.accent };
  }
  if (deltaMeta.changeKind === "edited") {
    return { label: "已裁剪", color: colors.statusWarning };
  }
  if (deltaMeta.changeKind === "compacted") {
    return {
      label: deltaMeta.sameIntervalArchived ? "同轮已压缩" : itemCompactionExact ? "精确压缩" : "估算压缩",
      color: colors.statusSuccess,
    };
  }
  return {
    label: deltaMeta.sameIntervalArchived ? "同轮已移除" : "已移除",
    color: colors.statusSuccess,
  };
}

function BrowserItemCard({
  item,
  deltaMeta = null,
  selected,
  hasAnySelection = false,
  effectiveOrder,
  compactionExact = false,
  showCategoryBadge = false,
  theme,
  onPress,
}: {
  item: ContextBrowserItem;
  deltaMeta?: ContextDeltaBrowserEntry | null;
  selected: boolean;
  hasAnySelection?: boolean;
  effectiveOrder: number;
  compactionExact?: boolean;
  showCategoryBadge?: boolean;
  theme: PluginTheme;
  onPress: () => void;
}) {
  const colors = theme.colors;
  const isItemCompactionExact =
    item.compactionPrecision !== undefined ? item.compactionPrecision === "exact" : compactionExact;
  const compactedAtOrder =
    item.estimatedCompactedAtOrder !== null && item.estimatedCompactedAtOrder <= effectiveOrder;
  const archived =
    deltaMeta !== null
      ? deltaMeta.changeKind === "compacted" || deltaMeta.changeKind === "removed"
      : resolveItemStateAtOrder(item, effectiveOrder).archived;
  const effectiveEdits = (item.contextEdits ?? []).filter((e) => e.editActionOrder <= effectiveOrder);
  const latestEdit = effectiveEdits.at(-1) ?? null;
  const catColor = contextCategoryColor(item.category, theme);
  const deltaBadge = deltaMeta ? resolveDeltaBadge(deltaMeta, isItemCompactionExact, theme) : null;

  const rightValue =
    deltaMeta !== null ? formatSignedTokens(deltaMeta.deltaTokens) : formatTokens(item.tokens);
  const rightColor = selected
    ? colors.accent
    : deltaMeta !== null
      ? deltaMeta.deltaTokens < 0
        ? colors.statusSuccess
        : deltaMeta.deltaTokens > 0
          ? colors.statusWarning
          : colors.foregroundMuted
      : colors.foreground;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`上下文条目：${item.title}`}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{
        paddingHorizontal: 9,
        paddingVertical: 7,
        borderRadius: 6,
        backgroundColor: selected ? colors.surface2 : colors.surface1,
        borderTopWidth: 1,
        borderRightWidth: 1,
        borderBottomWidth: 1,
        borderLeftWidth: selected ? 4 : 3,
        borderColor: selected ? colors.accent : colors.border,
        borderLeftColor: selected ? colors.accent : deltaBadge ? deltaBadge.color : catColor,
        opacity: selected ? 1 : hasAnySelection ? (archived ? 0.45 : 0.62) : archived ? 0.78 : 1,
        gap: 2,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1, minWidth: 0 }}>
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
          ) : deltaBadge ? (
            <View
              style={{
                paddingHorizontal: 5,
                paddingVertical: 1,
                borderRadius: 4,
                backgroundColor: colors.surface2,
                flexShrink: 0,
              }}
            >
              <Text style={{ color: deltaBadge.color, fontSize: 9, lineHeight: 13, fontWeight: "700" }}>
                {deltaBadge.label}
              </Text>
            </View>
          ) : showCategoryBadge ? (
            <View style={{ width: 7, height: 7, borderRadius: 2, backgroundColor: catColor, flexShrink: 0 }} />
          ) : null}
          <Text
            style={{
              color: selected ? colors.accent : colors.foregroundMuted,
              fontSize: 10,
              lineHeight: 14,
              fontWeight: selected ? "700" : "500",
              fontVariant: ["tabular-nums"],
              flexShrink: 0,
            }}
          >
            {`#${item.turnIndex}·S${item.actionOrder}`}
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
            {item.title}
          </Text>
          {deltaMeta === null && compactedAtOrder ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, flexShrink: 0 }}>
              {isItemCompactionExact ? "精确已压缩" : "估算已归档"}
            </Text>
          ) : null}
          {deltaMeta === null && latestEdit ? (
            <Text style={{ color: colors.statusWarning, fontSize: 10, lineHeight: 14, flexShrink: 0 }}>
              {latestEdit.removed ? "编辑已移除" : "已裁剪"}
            </Text>
          ) : null}
        </View>
        <Text
          style={{
            color: rightColor,
            fontSize: 11,
            lineHeight: 15,
            fontWeight: "700",
            fontVariant: ["tabular-nums"],
            flexShrink: 0,
          }}
        >
          {rightValue}
        </Text>
      </View>

      {item.excerpt ? (
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
          {item.excerpt}
        </Text>
      ) : null}
    </Pressable>
  );
}

function SegmentedTrack({ theme, children }: { theme: PluginTheme; children: React.ReactNode }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        padding: 2,
        borderRadius: 6,
        backgroundColor: theme.colors.surface2,
      }}
    >
      {children}
    </View>
  );
}

function SegmentButton({
  label,
  accessibilityLabel,
  active,
  onPress,
  theme,
  pill = false,
}: {
  label: string;
  accessibilityLabel: string;
  active: boolean;
  onPress: () => void;
  theme: PluginTheme;
  pill?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={{
        minHeight: 24,
        paddingHorizontal: 7,
        borderRadius: pill ? 12 : 4,
        backgroundColor: active
          ? pill
            ? theme.colors.foreground
            : theme.colors.surface0
          : pill
            ? theme.colors.surface0
            : "transparent",
        borderWidth: pill ? 1 : 0,
        borderColor: pill ? (active ? theme.colors.foreground : theme.colors.border) : undefined,
        justifyContent: "center",
      }}
    >
      <Text
        style={{
          color: active
            ? pill
              ? theme.colors.surface0
              : theme.colors.foreground
            : theme.colors.foregroundMuted,
          fontSize: 10,
          lineHeight: 14,
          fontWeight: active ? "700" : "500",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
