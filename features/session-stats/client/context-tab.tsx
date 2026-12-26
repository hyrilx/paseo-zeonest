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
import { reconstructContextAtOrder } from "../shared/context-model";
import {
  CACHE_DROP_REASON_LABELS,
  CONTEXT_CATEGORY_META,
  formatBaselineSectionLabel,
  formatCost,
  formatPercent,
  formatSignedTokens,
  formatTokens,
} from "../shared/format";
import { ActionDetailInspector } from "./action-inspector";
import {
  contextCategoryColor,
  SectionHeader,
  toneColor,
  type DeepLinkJumpTarget,
} from "./insights-view";
import type { SessionPanelIntent } from "./panel-intent";
import type { ActionDetailRequest, ActionDetailState } from "./use-session-inspection";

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

export function ContextTab({
  inspection,
  loading,
  pendingRefresh = false,
  error,
  detailState,
  activeIntent,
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
  theme: PluginTheme;
  pad: number;
  onReload: () => void;
  onLoadActionDetail: (req: ActionDetailRequest) => Promise<unknown>;
  onClearActionDetail: () => void;
  onCrossJump: (target: DeepLinkJumpTarget) => void;
}) {
  const colors = theme.colors;
  const [granularity, setGranularity] = useState<"turn" | "step">("turn");
  const [trendMode, setTrendMode] = useState<"total" | "delta">("total");
  const [pinnedOrder, setPinnedOrder] = useState<number | null>(null);
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [eventFilter, setEventFilter] = useState<"all" | ContextEventKind>("all");
  const [browserMode, setBrowserMode] = useState<"grouped" | "dna">("grouped");
  const [showArchived, setShowArchived] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [pendingScrollItemId, setPendingScrollItemId] = useState<string | null>(null);
  const [locateSeq, setLocateSeq] = useState<number>(0);
  const [layoutVersion, setLayoutVersion] = useState<number>(0);
  const [unavailableWarning, setUnavailableWarning] = useState<string | null>(null);

  const mainScrollRef = useRef<NativeScrollView | null>(null);
  const timelineScrollRef = useRef<NativeScrollView | null>(null);
  const browserSectionYRef = useRef<number | null>(null);
  const browserBodyYRef = useRef<number | null>(null);
  const categoryCardYRef = useRef<Record<string, number>>({});
  const categoryItemsWrapYRef = useRef<Record<string, number>>({});
  const dnaItemsWrapYRef = useRef<number | null>(null);
  const itemLocalYRef = useRef<Record<string, { y: number; category: string }>>({});
  const scrollSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAgentIdRef = useRef<string | null>(inspection?.agentId ?? null);
  const resolvedIntentSeqRef = useRef<number>(-1);
  const lastAttemptedIntentRevRef = useRef<string | null>(null);

  const cancelPendingScroll = useCallback(() => {
    if (scrollSettleTimerRef.current !== null) {
      clearTimeout(scrollSettleTimerRef.current);
      scrollSettleTimerRef.current = null;
    }
    setPendingScrollItemId(null);
  }, []);

  const resetBrowserBodyMeasurements = useCallback(() => {
    browserBodyYRef.current = null;
    dnaItemsWrapYRef.current = null;
    categoryCardYRef.current = {};
    categoryItemsWrapYRef.current = {};
    itemLocalYRef.current = {};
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
    setSelectedItemId(null);
    setSelectedPointId(null);
    setPinnedOrder(null);
    setSearchQuery("");
    setShowArchived(false);
    setCollapsedCategories({});
    setUnavailableWarning(null);
  }, [cancelPendingScroll, inspection?.agentId, resetBrowserBodyMeasurements]);

  const bumpLayoutVersion = useCallback(() => {
    setLayoutVersion((v) => v + 1);
  }, []);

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

  const reconstructed = useMemo(() => {
    if (!context) return null;
    return reconstructContextAtOrder(context, pinnedOrder);
  }, [context, pinnedOrder]);

  useEffect(() => {
    if (!context) return;
    if (selectedItemId && !context.items.some((item) => item.itemId === selectedItemId)) {
      cancelPendingScroll();
      setSelectedItemId(null);
      onClearActionDetail();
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
  }, [cancelPendingScroll, context, maxActionOrder, onClearActionDetail, pinnedOrder, selectedItemId, selectedPointId]);

  const selectBrowserItem = useCallback(
    (
      item: ContextBrowserItem,
      options: { toggle?: boolean; shouldScroll?: boolean; targetOrder?: number | null } = {},
    ) => {
      const { toggle = true, shouldScroll = false, targetOrder } = options;
      if (toggle && selectedItemId === item.itemId && !shouldScroll) {
        cancelPendingScroll();
        setSelectedItemId(null);
        onClearActionDetail();
        return;
      }
      setSelectedItemId(item.itemId);
      if (shouldScroll) {
        if (scrollSettleTimerRef.current !== null) {
          clearTimeout(scrollSettleTimerRef.current);
          scrollSettleTimerRef.current = null;
        }
        setCollapsedCategories((prev) => ({ ...prev, [item.category]: false }));
        if (!matchesBrowserSearch(item, searchQuery)) {
          setSearchQuery("");
        }
        const effectiveOrder =
          targetOrder !== undefined ? (targetOrder ?? maxActionOrder) : (pinnedOrder ?? maxActionOrder);
        if (
          !showArchived &&
          item.estimatedCompactedAtOrder !== null &&
          item.estimatedCompactedAtOrder <= effectiveOrder
        ) {
          setShowArchived(true);
        }
        setPendingScrollItemId(item.itemId);
        setLocateSeq((s) => s + 1);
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
      cancelPendingScroll,
      inspection?.timeline.actions,
      maxActionOrder,
      onClearActionDetail,
      onLoadActionDetail,
      pinnedOrder,
      searchQuery,
      selectedItemId,
      showArchived,
    ],
  );

  useEffect(() => {
    if (!activeIntent || activeIntent.tab !== "context" || !inspection) return;
    if (resolvedIntentSeqRef.current === activeIntent.intentSeq) return;
    // Wait while an authoritative inspection refresh is pending so retained stale snapshots
    // cannot prematurely consume targets that a pending rewind or append just mutated!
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

      // Prioritize exact stable identities (`contextItemId` -> `actionId` -> exact `seqStart`) over mutable `actionOrder`!
      // Never substitute a different overlapping parallel action when an exact `seqStart` target is missing!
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
    if (activeIntent.contextCategory) {
      setCollapsedCategories((prev) => ({ ...prev, [activeIntent.contextCategory!]: false }));
    }
  }, [activeIntent, cancelPendingScroll, inspection, maxActionOrder, onClearActionDetail, pendingRefresh, selectBrowserItem]);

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

  const isPinnedHistorical = pinnedOrder !== null && pinnedOrder < maxActionOrder;
  const hasExplicitPointSelection = selectedPointId !== null || pinnedOrder !== null;

  // Auto-scroll horizontal Context Timeline bar using the actual 62px stride (54px card + 8px gap),
  // resolving activePoint across granularity switches and repeated deep-link jumps.
  useEffect(() => {
    if (!hasExplicitPointSelection || !activePoint || timelinePoints.length === 0) return;
    const idx = timelinePoints.findIndex((p) => p.pointId === activePoint.pointId);
    if (idx < 0) return;
    timelineScrollRef.current?.scrollTo({ x: Math.max(0, idx * 62 - 96), animated: true });
  }, [activePoint, hasExplicitPointSelection, locateSeq, timelinePoints]);

  const filteredEvents = useMemo(() => {
    if (!context) return [];
    if (eventFilter === "all") return context.events;
    return context.events.filter((ev) => ev.kind === eventFilter);
  }, [context, eventFilter]);

  const visibleBrowserItems = useMemo(() => {
    if (!reconstructed) return [];
    const pool = showArchived
      ? [...reconstructed.activeItems, ...reconstructed.archivedItems]
      : reconstructed.activeItems;
    return pool.filter((item) => matchesBrowserSearch(item, searchQuery));
  }, [reconstructed, searchQuery, showArchived]);

  const visibleBrowserItemIds = useMemo(
    () => new Set(visibleBrowserItems.map((item) => item.itemId)),
    [visibleBrowserItems],
  );

  // Prune cached layout offsets for filtered-out, collapsed, or mode-switched browser targets
  useEffect(() => {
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
      const activeCats = new Set(visibleBrowserItems.map((it) => it.category));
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
  }, [browserMode, collapsedCategories, visibleBrowserItemIds, visibleBrowserItems]);

  // Auto-scroll main vertical ScrollView to bring jumped/located Context Browser item card directly into view
  useEffect(() => {
    if (!pendingScrollItemId) return;
    const targetItemId = pendingScrollItemId;
    const targetItem = context?.items.find((it) => it.itemId === targetItemId) ?? null;
    if (
      !targetItem ||
      !visibleBrowserItemIds.has(targetItemId) ||
      (browserMode === "grouped" && Boolean(collapsedCategories[targetItem.category]))
    ) {
      cancelPendingScroll();
      return;
    }

    const computeTargetY = (itemId: string): number | null => {
      if (!visibleBrowserItemIds.has(itemId)) return null;
      if (browserSectionYRef.current === null || browserBodyYRef.current === null) return null;
      const currentRec = itemLocalYRef.current[itemId];
      if (!currentRec) return null;
      const base = browserSectionYRef.current + browserBodyYRef.current;
      if (browserMode === "grouped") {
        if (currentRec.category === "__dna__") return null;
        if (Boolean(collapsedCategories[currentRec.category])) return null;
        const catY = categoryCardYRef.current[currentRec.category];
        const wrapY = categoryItemsWrapYRef.current[currentRec.category];
        if (catY === undefined || wrapY === undefined) return null;
        return Math.max(0, base + catY + wrapY + currentRec.y - 56);
      }
      if (currentRec.category !== "__dna__" || dnaItemsWrapYRef.current === null) return null;
      return Math.max(0, base + dnaItemsWrapYRef.current + currentRec.y - 56);
    };

    const targetY = computeTargetY(targetItemId);
    if (targetY !== null) {
      setPendingScrollItemId(null);
      mainScrollRef.current?.scrollTo({ y: targetY, animated: true });
      if (scrollSettleTimerRef.current !== null) {
        clearTimeout(scrollSettleTimerRef.current);
      }
      scrollSettleTimerRef.current = setTimeout(() => {
        scrollSettleTimerRef.current = null;
        const settledY = computeTargetY(targetItemId);
        if (settledY !== null) {
          mainScrollRef.current?.scrollTo({ y: settledY, animated: true });
        }
      }, 85);
    } else if (browserSectionYRef.current !== null) {
      // Scroll toward the Context Browser section while layout of a newly expanded category settles
      mainScrollRef.current?.scrollTo({ y: Math.max(0, browserSectionYRef.current - 24), animated: true });
    }
  }, [browserMode, cancelPendingScroll, collapsedCategories, context?.items, layoutVersion, locateSeq, pendingScrollItemId, visibleBrowserItemIds]);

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

  if (!context || !reconstructed) {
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
    selectBrowserItem(item, { toggle: !shouldScroll, shouldScroll });
  };

  const handleContextHighlightPress = (hl: ContextHighlight) => {
    pinToActionStep(hl.targetActionOrder);
    if (hl.targetCategory) {
      setCollapsedCategories((prev) => ({ ...prev, [hl.targetCategory!]: false }));
    }
    if (hl.targetItemId) {
      const targetItem = context.items.find((item) => item.itemId === hl.targetItemId);
      if (targetItem) {
        selectBrowserItem(targetItem, {
          toggle: false,
          shouldScroll: true,
          targetOrder: hl.targetActionOrder ?? maxActionOrder,
        });
        return;
      }
    }
    cancelPendingScroll();
    setSelectedItemId(null);
    onClearActionDetail();
  };

  const hasSelectedBrowserItem =
    selectedBrowserItem !== null &&
    visibleBrowserItemIds.has(selectedBrowserItem.itemId) &&
    (browserMode === "dna" || !collapsedCategories[selectedBrowserItem.category]);
  const maxTotalBar = Math.max(
    1,
    ...timelinePoints.map((pt) => pt.totalEstimatedWindowTokens ?? pt.totalVisibleTokens),
  );
  const maxAbsDeltaBar = Math.max(1, ...timelinePoints.map((pt) => Math.abs(pt.netDeltaTokens)));

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <ScrollView ref={mainScrollRef} style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: pad, gap: 14 }}>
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
            accessibilityLabel="关闭上下文定位提示"
            onPress={() => setUnavailableWarning(null)}
          >
            <Icon name="X" size={13} color={colors.foregroundMuted} />
          </Pressable>
        </View>
      ) : null}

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
          title="上下文窗口总览"
          icon="Layers"
          trailing={
            !isPinnedHistorical && context.windowUsedTokens !== null && context.windowMaxTokens !== null
              ? `${formatTokens(context.windowUsedTokens)} / ${formatTokens(context.windowMaxTokens)}${context.windowPercent !== null ? ` · ${Math.round(context.windowPercent)}%` : ""}`
              : `可见体积 ${formatTokens(reconstructed.totalTokens)}`
          }
          theme={theme}
        />

        {!isPinnedHistorical && context.windowPercent !== null ? (
          <View style={{ height: 7, borderRadius: 4, backgroundColor: colors.surface2, overflow: "hidden" }}>
            <View
              style={{
                height: 7,
                width: `${Math.max(0, Math.min(100, context.windowPercent))}%`,
                backgroundColor:
                  context.windowPercent >= 90
                    ? colors.statusDanger
                    : context.windowPercent >= 75
                      ? colors.statusWarning
                      : colors.accent,
              }}
            />
          </View>
        ) : null}

        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
            {isPinnedHistorical ? "历史节点回溯态（仅统计该步可见上下文，不倒推当前基座）" : baselineReasonNote(context.baselineReason)}
          </Text>
          {!isPinnedHistorical && context.remainingTokens !== null ? (
            <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
              {`余量 ${formatTokens(context.remainingTokens)}`}
            </Text>
          ) : null}
        </View>
      </View>

      {context.highlights.length > 0 ? (
        <View style={{ gap: 6 }}>
          {context.highlights.map((hl) => {
            const accent = toneColor(theme, hl.tone);
            return (
              <Pressable
                key={hl.id}
                accessibilityRole="button"
                accessibilityLabel={`上下文重点：${hl.title}`}
                onPress={() => handleContextHighlightPress(hl)}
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
                <Icon name="ChevronRight" size={13} color={colors.foregroundMuted} />
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {isPinnedHistorical ? (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderRadius: 6,
            backgroundColor: colors.surface2,
            borderLeftWidth: 3,
            borderLeftColor: colors.accent,
          }}
        >
          <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 17, fontWeight: "600", flexShrink: 1 }}>
            {`正在回溯动作 #${pinnedOrder} 时的上下文快照（活跃 ${reconstructed.activeItems.length} 项 · ${context.compactionExact ? "精确归档" : "估算归档"} ${reconstructed.archivedItems.length} 项）`}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="回到最新上下文状态"
            onPress={() => {
              cancelPendingScroll();
              setPinnedOrder(null);
              setSelectedPointId(null);
            }}
            style={{
              minHeight: 28,
              paddingHorizontal: 9,
              borderRadius: 5,
              backgroundColor: colors.surface1,
              justifyContent: "center",
            }}
          >
            <Text style={{ color: colors.accent, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>回到最新状态</Text>
          </Pressable>
        </View>
      ) : null}

      <View
        style={{
          padding: 11,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
          gap: 9,
        }}
      >
        <SectionHeader
          title="组成类别及比例"
          icon="PieChart"
          trailing={`合计 ${formatTokens(reconstructed.totalTokens)} Token`}
          theme={theme}
        />

        {reconstructed.totalTokens > 0 ? (
          <View
            style={{
              flexDirection: "row",
              height: 8,
              borderRadius: 4,
              overflow: "hidden",
              backgroundColor: colors.surface2,
              gap: 1,
            }}
          >
            {reconstructed.composition
              .filter((row) => row.tokens > 0)
              .map((row) => (
                <View
                  key={row.category}
                  style={{
                    flex: row.tokens,
                    backgroundColor: contextCategoryColor(row.category, theme),
                  }}
                />
              ))}
          </View>
        ) : null}

        <View style={{ gap: 6 }}>
          {reconstructed.composition
            .filter((row) => row.tokens > 0 || row.category === "baseline")
            .map((row) => {
              if (row.category === "baseline" && row.tokens === 0 && isPinnedHistorical) {
                return null;
              }
              const meta = CONTEXT_CATEGORY_META[row.category];
              const swatch = contextCategoryColor(row.category, theme);
              return (
                <Pressable
                  key={row.category}
                  accessibilityRole="button"
                  accessibilityLabel={`聚焦上下文类别：${meta.label}`}
                  onPress={() => {
                    switchBrowserMode("grouped");
                    setCollapsedCategories((prev) => ({ ...prev, [row.category]: false }));
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
                    <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: swatch }} />
                    <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 12, lineHeight: 17, flexShrink: 1 }}>
                      {meta.label}
                    </Text>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontVariant: ["tabular-nums"] }}>
                      {row.category === "baseline"
                        ? context.toolSchemas && context.toolSchemas.length > 0
                          ? `${context.toolSchemas.length} 注册工具`
                          : context.observedTools.length > 0
                            ? `${context.observedTools.length} 工具`
                            : "估算"
                        : `${row.itemCount} 项`}
                    </Text>
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
                    {row.deltaTokens !== 0 ? (
                      <Text
                        style={{
                          color: row.deltaTokens > 0 ? colors.statusWarning : colors.statusSuccess,
                          fontSize: 11,
                          lineHeight: 15,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {formatSignedTokens(row.deltaTokens)}
                      </Text>
                    ) : null}
                    <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 17, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                      {row.tokens > 0 ? formatTokens(row.tokens) : "未锚定"}
                    </Text>
                    <Text
                      style={{
                        color: colors.foregroundMuted,
                        fontSize: 11,
                        lineHeight: 16,
                        width: 42,
                        textAlign: "right",
                        fontVariant: ["tabular-nums"],
                      }}
                    >
                      {formatPercent(row.sharePercent, 1)}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
        </View>
      </View>

      <View
        style={{
          padding: 11,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
          gap: 10,
        }}
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <SectionHeader title="上下文时间线与趋势" icon="TrendingUp" theme={theme} />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <SegmentButton
              label="按轮"
              accessibilityLabel="上下文粒度：按轮"
              active={granularity === "turn"}
              onPress={() => setGranularity("turn")}
              theme={theme}
            />
            <SegmentButton
              label="按步"
              accessibilityLabel="上下文粒度：按步"
              active={granularity === "step"}
              onPress={() => setGranularity("step")}
              theme={theme}
            />
            <View style={{ width: 1, height: 14, backgroundColor: colors.border }} />
            <SegmentButton
              label="累计总量"
              accessibilityLabel="上下文趋势：累计总量"
              active={trendMode === "total"}
              onPress={() => setTrendMode("total")}
              theme={theme}
            />
            <SegmentButton
              label="净变化"
              accessibilityLabel="上下文趋势：净变化"
              active={trendMode === "delta"}
              onPress={() => setTrendMode("delta")}
              theme={theme}
            />
          </View>
        </View>

        <ScrollView
          ref={timelineScrollRef}
          horizontal
          showsHorizontalScrollIndicator
          contentContainerStyle={{ gap: 8, paddingVertical: 4 }}
        >
          {timelinePoints.map((pt) => {
            const isSelected = activePoint?.pointId === pt.pointId;
            const totalValue = pt.totalEstimatedWindowTokens ?? pt.totalVisibleTokens;
            const barHeight =
              trendMode === "total"
                ? Math.max(8, Math.round((totalValue / maxTotalBar) * 64))
                : Math.max(8, Math.round((Math.abs(pt.netDeltaTokens) / maxAbsDeltaBar) * 64));

            return (
              <Pressable
                key={pt.pointId}
                accessibilityRole="button"
                accessibilityLabel={`上下文时间线节点 ${pt.label}`}
                accessibilityState={{ selected: isSelected }}
                onPress={() => {
                  cancelPendingScroll();
                  if (selectedPointId === pt.pointId) {
                    setSelectedPointId(null);
                    setPinnedOrder(null);
                  } else {
                    setSelectedPointId(pt.pointId);
                    setPinnedOrder(pt.actionOrder);
                  }
                }}
                style={{
                  width: 54,
                  paddingVertical: 6,
                  paddingHorizontal: 4,
                  borderRadius: 6,
                  backgroundColor: isSelected ? colors.surface2 : colors.surface0,
                  borderWidth: isSelected ? 2 : 1,
                  borderColor: isSelected ? colors.accent : colors.border,
                  opacity: hasExplicitPointSelection && !isSelected ? 0.42 : 1,
                  alignItems: "center",
                  gap: 4,
                }}
              >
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
                    fontWeight: isSelected ? "700" : "400",
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {trendMode === "total" ? formatTokens(totalValue) : formatSignedTokens(pt.netDeltaTokens)}
                </Text>

                <View style={{ height: 66, width: 22, justifyContent: "flex-end", borderRadius: 3, overflow: "hidden" }}>
                  {trendMode === "total" ? (
                    <View style={{ height: barHeight, width: 22, borderRadius: 3, overflow: "hidden" }}>
                      {CONTEXT_CATEGORIES.map((cat) => {
                        const val = pt.categories[cat];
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
                  style={
                    isSelected
                      ? {
                          paddingHorizontal: 5,
                          paddingVertical: 1,
                          borderRadius: 4,
                          backgroundColor: colors.accent,
                        }
                      : undefined
                  }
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

                {pt.flags[0] ? (
                  <Text numberOfLines={1} style={{ color: colors.accent, fontSize: 9, lineHeight: 12 }}>
                    {MILESTONE_LABELS[pt.flags[0]]}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>

        {activePoint ? (
          <View
            style={{
              padding: 9,
              borderRadius: 6,
              backgroundColor: colors.surface0,
              gap: 4,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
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
                <Text style={{ color: colors.accent, fontSize: 11, lineHeight: 15 }}>定位时间轴 →</Text>
              </Pressable>
            </View>
            <BriefLine label="用户" text={activePoint.brief.user} theme={theme} />
            <BriefLine label="新增" text={activePoint.brief.incoming} theme={theme} />
            <BriefLine label="响应" text={activePoint.brief.response} theme={theme} />
          </View>
        ) : null}
      </View>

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
        <SectionHeader title="变化原因" icon="GitCommitHorizontal" trailing={`共 ${filteredEvents.length} 条事件`} theme={theme} />

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {EVENT_FILTER_OPTIONS.map((opt) => (
            <SegmentButton
              key={opt.id}
              label={opt.label}
              accessibilityLabel={`筛选变化原因：${opt.label}`}
              active={eventFilter === opt.id}
              onPress={() => setEventFilter(opt.id)}
              theme={theme}
            />
          ))}
        </ScrollView>

        {filteredEvents.length === 0 ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>当前筛选下无变化事件。</Text>
        ) : (
          <View style={{ gap: 6 }}>
            {filteredEvents.map((ev) => {
              const isEvSelected =
                (ev.itemId !== null && ev.itemId === selectedItemId) ||
                (ev.itemId === null && selectedItemId === null && pinnedOrder !== null && pinnedOrder === ev.actionOrder);
              return (
                <Pressable
                  key={ev.eventId}
                  accessibilityRole="button"
                  accessibilityLabel={`变化事件：${ev.title}`}
                  accessibilityState={{ selected: isEvSelected }}
                  onPress={() => {
                    pinToActionStep(ev.actionOrder);
                    if (ev.itemId) {
                      const matched = context.items.find((it) => it.itemId === ev.itemId);
                      if (matched) {
                        selectBrowserItem(matched, {
                          toggle: false,
                          shouldScroll: true,
                          targetOrder: ev.actionOrder,
                        });
                        return;
                      }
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
                    borderTopWidth: isEvSelected ? 1.5 : 1,
                    borderRightWidth: isEvSelected ? 1.5 : 1,
                    borderBottomWidth: isEvSelected ? 1.5 : 1,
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
                          fontWeight: isEvSelected ? "700" : "500",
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
                      fontWeight: "600",
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {ev.deltaTokens === null ? "未上报后置窗口锚点" : formatSignedTokens(ev.deltaTokens)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </View>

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
                    <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                      {`#${diag.turnIndex} · ${Math.round(diag.prevHitPercent)}% → ${Math.round(diag.currHitPercent)}%`}
                    </Text>
                    <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: colors.surface2 }}>
                      <Text style={{ color: colors.statusWarning, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>
                        {CACHE_DROP_REASON_LABELS[diag.reason]}
                      </Text>
                    </View>
                  </View>
                  <Text style={{ color: colors.statusWarning, fontSize: 10, lineHeight: 14, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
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
      ) : null}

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
            {context.compactionSummaries.map((comp, idx) => (
              <View
                key={`comp:${comp.actionOrder}:${idx}`}
                style={{ padding: 8, borderRadius: 6, backgroundColor: colors.surface0, gap: 4 }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                    {`动作 #${comp.actionOrder}`}
                  </Text>
                  <Text style={{ color: colors.statusSuccess, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                    {comp.tokensBefore !== null && comp.tokensAfter !== null
                      ? `${formatTokens(comp.tokensBefore)} → ${formatTokens(comp.tokensAfter)}`
                      : comp.tokensBefore !== null
                        ? `压缩前 ${formatTokens(comp.tokensBefore)}`
                        : "压缩已完成"}
                  </Text>
                </View>
                {comp.summary ? (
                  <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                    {comp.summary}
                  </Text>
                ) : null}
                {comp.readFiles.length > 0 || comp.modifiedFiles.length > 0 ? (
                  <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontVariant: ["tabular-nums"] }}>
                    {`摘要追踪文件：读 ${comp.readFiles.length} · 改 ${comp.modifiedFiles.length}`}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        </View>
      ) : null}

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
          gap: 10,
        }}
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <SectionHeader
            title="上下文浏览器"
            icon="FolderTree"
            trailing={`${visibleBrowserItems.length} 项`}
            theme={theme}
          />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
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
          </View>
        </View>

        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <View
            style={{
              flex: 1,
              minWidth: 160,
              minHeight: 32,
              paddingHorizontal: 9,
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
              style={{ flex: 1, color: colors.foreground, fontSize: 12, paddingVertical: 4 }}
            />
          </View>

          {reconstructed.archivedItems.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={context.compactionExact ? "切换显示精确已压缩归档" : "切换显示估算已压缩归档"}
              onPress={() => {
                cancelPendingScroll();
                setShowArchived((prev) => !prev);
              }}
              style={{
                minHeight: 32,
                paddingHorizontal: 9,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: showArchived ? colors.accent : colors.border,
                backgroundColor: showArchived ? colors.surface2 : colors.surface0,
                justifyContent: "center",
              }}
            >
              <Text style={{ color: showArchived ? colors.accent : colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
                {`${context.compactionExact ? "精确归档" : "估算归档"} (${reconstructed.archivedItems.length})`}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {browserMode === "grouped" ? (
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
            {!isPinnedHistorical &&
            (context.baselineTokens !== null ||
              context.observedTools.length > 0 ||
              (context.baselineSections && context.baselineSections.length > 0) ||
              (context.toolSchemas && context.toolSchemas.length > 0)) ? (
              <View style={{ borderRadius: 6, backgroundColor: colors.surface0, padding: 9, gap: 6 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="折叠或展开类别：系统与工具基座"
                  onPress={() => {
                    cancelPendingScroll();
                    setCollapsedCategories((prev) => ({ ...prev, baseline: !prev.baseline }));
                  }}
                  style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: contextCategoryColor("baseline", theme) }} />
                    <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>
                      系统与工具基座
                    </Text>
                  </View>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                    {context.baselineTokens !== null ? formatTokens(context.baselineTokens) : "未锚定"}
                  </Text>
                </Pressable>

                {!collapsedCategories.baseline && context.baselineSections && context.baselineSections.length > 0 ? (
                  <View style={{ gap: 5, paddingTop: 4, borderTopWidth: 1, borderTopColor: colors.border }}>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>
                      Pi 系统提示白盒分段
                    </Text>
                    {context.baselineSections.map((sec) => {
                      const denom = Math.max(1, context.baselineTokens ?? context.baselineSections!.reduce((s, x) => s + x.tokens, 0));
                      const pct = Math.min(100, Math.round((sec.tokens / denom) * 100));
                      return (
                        <View key={sec.id} style={{ gap: 2 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, flexShrink: 1 }}>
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

                {!collapsedCategories.baseline && context.toolSchemas && context.toolSchemas.length > 0 ? (
                  <View style={{ gap: 4, paddingTop: 4, borderTopWidth: 1, borderTopColor: colors.border }}>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>
                        {`完整注册工具 Schema 目录 (${context.toolSchemas.length} 个)`}
                      </Text>
                      {(context.unusedToolSchemaTokens ?? 0) > 0 ? (
                        <Text style={{ color: colors.statusWarning, fontSize: 10, lineHeight: 14, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                          {`未调用隐性税 ~${formatTokens(context.unusedToolSchemaTokens ?? 0)}`}
                        </Text>
                      ) : null}
                    </View>
                    {context.toolSchemas.map((tool) => (
                      <View
                        key={tool.name}
                        style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, flexShrink: 1 }}>
                            {tool.name}
                          </Text>
                          <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, flexShrink: 0 }}>
                            {tool.sourceLabel}
                          </Text>
                          {tool.unused ? (
                            <View style={{ paddingHorizontal: 4, paddingVertical: 1, borderRadius: 3, backgroundColor: colors.surface2, flexShrink: 0 }}>
                              <Text numberOfLines={1} style={{ color: colors.statusWarning, fontSize: 9, lineHeight: 12, fontWeight: "600" }}>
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
                ) : !collapsedCategories.baseline && context.observedTools.length > 0 ? (
                  <View style={{ gap: 4, paddingTop: 4, borderTopWidth: 1, borderTopColor: colors.border }}>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14 }}>
                      本会话已观测工具目录（当前模式未公开未调用工具 Schema 原文）
                    </Text>
                    {context.observedTools.map((tool) => (
                      <View
                        key={tool.name}
                        style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, flexShrink: 1 }}>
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
            ) : null}

            {CONTEXT_CATEGORIES.filter((cat) => cat !== "baseline").map((category) => {
              const catItems = visibleBrowserItems.filter((it) => it.category === category);
              if (catItems.length === 0) return null;
              const meta = CONTEXT_CATEGORY_META[category];
              const catTokens = catItems.reduce((sum, it) => sum + it.tokens, 0);
              const isCollapsed = Boolean(collapsedCategories[category]);
              const categoryHasSelected = catItems.some((it) => it.itemId === selectedItemId);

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
                    padding: 9,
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
                      <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: contextCategoryColor(category, theme) }} />
                      <Text
                        style={{
                          color: categoryHasSelected ? colors.accent : colors.foreground,
                          fontSize: 12,
                          lineHeight: 16,
                          fontWeight: categoryHasSelected ? "700" : "600",
                        }}
                      >
                        {`${meta.label} (${catItems.length})`}
                      </Text>
                    </View>
                    <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                      {formatTokens(catTokens)}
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
                      {catItems.map((item) => (
                        <View
                          key={item.itemId}
                          onLayout={(e) => {
                            const nextY = Math.round(e.nativeEvent.layout.y);
                            const prev = itemLocalYRef.current[item.itemId];
                            if (!prev || prev.category !== category || Math.abs(nextY - prev.y) >= 1) {
                              itemLocalYRef.current[item.itemId] = { y: nextY, category };
                              if (pendingScrollItemId === item.itemId) bumpLayoutVersion();
                            }
                          }}
                        >
                          <BrowserItemCard
                            item={item}
                            selected={selectedItemId === item.itemId}
                            hasAnySelection={hasSelectedBrowserItem}
                            effectiveOrder={reconstructed.targetOrder}
                            compactionExact={Boolean(context.compactionExact)}
                            theme={theme}
                            onPress={() => handleInspectBrowserItem(item, false)}
                          />
                        </View>
                      ))}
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
            {visibleBrowserItems.length > 0 ? (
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
                {visibleBrowserItems.map((item) => {
                  const isDnaSelected = selectedItemId === item.itemId;
                  const isCompacted =
                    item.estimatedCompactedAtOrder !== null &&
                    item.estimatedCompactedAtOrder <= reconstructed.targetOrder;
                  return (
                    <Pressable
                      key={`dna:${item.itemId}`}
                      accessibilityRole="button"
                      accessibilityLabel={`DNA 片段：${item.title}`}
                      accessibilityState={{ selected: isDnaSelected }}
                      onPress={() => handleInspectBrowserItem(item, true)}
                      style={{
                        flex: Math.max(1, item.tokens),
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
            ) : null}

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
              {[...visibleBrowserItems].reverse().map((item) => (
                <View
                  key={item.itemId}
                  onLayout={(e) => {
                    const nextY = Math.round(e.nativeEvent.layout.y);
                    const prev = itemLocalYRef.current[item.itemId];
                    if (!prev || prev.category !== "__dna__" || Math.abs(nextY - prev.y) >= 1) {
                      itemLocalYRef.current[item.itemId] = { y: nextY, category: "__dna__" };
                      if (pendingScrollItemId === item.itemId) bumpLayoutVersion();
                    }
                  }}
                >
                  <BrowserItemCard
                    item={item}
                    selected={selectedItemId === item.itemId}
                    hasAnySelection={hasSelectedBrowserItem}
                    effectiveOrder={reconstructed.targetOrder}
                    compactionExact={Boolean(context.compactionExact)}
                    showCategoryBadge
                    theme={theme}
                    onPress={() => handleInspectBrowserItem(item, false)}
                  />
                </View>
              ))}
            </View>
          </View>
        )}
      </View>
      </ScrollView>

      {selectedBrowserItem && selectedActionForInspector ? (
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
                setSelectedItemId(null);
                onClearActionDetail();
              }}
            />
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

function BrowserItemCard({
  item,
  selected,
  hasAnySelection = false,
  effectiveOrder,
  compactionExact = false,
  showCategoryBadge = false,
  theme,
  onPress,
}: {
  item: ContextBrowserItem;
  selected: boolean;
  hasAnySelection?: boolean;
  effectiveOrder: number;
  compactionExact?: boolean;
  showCategoryBadge?: boolean;
  theme: PluginTheme;
  onPress: () => void;
}) {
  const colors = theme.colors;
  const archived =
    item.estimatedCompactedAtOrder !== null && item.estimatedCompactedAtOrder <= effectiveOrder;
  const effectiveEdits = (item.contextEdits ?? []).filter((e) => e.editActionOrder <= effectiveOrder);
  const latestEdit = effectiveEdits.at(-1) ?? null;
  const catColor = contextCategoryColor(item.category, theme);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`上下文条目：${item.title}`}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{
        paddingHorizontal: 9,
        paddingVertical: 8,
        borderRadius: 6,
        backgroundColor: selected ? colors.surface2 : colors.surface1,
        borderTopWidth: selected ? 1.5 : 1,
        borderRightWidth: selected ? 1.5 : 1,
        borderBottomWidth: selected ? 1.5 : 1,
        borderLeftWidth: selected ? 4 : 1,
        borderColor: selected ? colors.accent : colors.border,
        opacity: selected ? 1 : hasAnySelection ? (archived ? 0.45 : 0.62) : archived ? 0.72 : 1,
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
          ) : showCategoryBadge ? (
            <View style={{ width: 7, height: 7, borderRadius: 2, backgroundColor: catColor, flexShrink: 0 }} />
          ) : null}
          <Text
            style={{
              color: selected ? colors.accent : colors.foregroundMuted,
              fontSize: 10,
              lineHeight: 14,
              fontWeight: selected ? "700" : "400",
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
          {archived ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, flexShrink: 0 }}>
              {compactionExact ? "精确已压缩" : "估算已归档"}
            </Text>
          ) : null}
          {latestEdit ? (
            <Text style={{ color: colors.statusWarning, fontSize: 10, lineHeight: 14, flexShrink: 0 }}>
              {latestEdit.removed ? "编辑已移除" : "已裁剪"}
            </Text>
          ) : null}
        </View>
        <Text
          style={{
            color: selected ? colors.accent : colors.foreground,
            fontSize: 11,
            lineHeight: 15,
            fontWeight: "700",
            fontVariant: ["tabular-nums"],
            flexShrink: 0,
          }}
        >
          {formatTokens(item.tokens)}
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

function SegmentButton({
  label,
  accessibilityLabel,
  active,
  onPress,
  theme,
}: {
  label: string;
  accessibilityLabel: string;
  active: boolean;
  onPress: () => void;
  theme: PluginTheme;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={{
        minHeight: 26,
        paddingHorizontal: 8,
        borderRadius: 5,
        backgroundColor: active ? theme.colors.foreground : theme.colors.surface0,
        justifyContent: "center",
      }}
    >
      <Text
        style={{
          color: active ? theme.colors.surface0 : theme.colors.foregroundMuted,
          fontSize: 11,
          lineHeight: 15,
          fontWeight: active ? "600" : "500",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function BriefLine({ label, text, theme }: { label: string; text: string; theme: PluginTheme }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 15, fontWeight: "600" }}>
        {label}
      </Text>
      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 11, lineHeight: 16, flex: 1 }}>
        {text || "—"}
      </Text>
    </View>
  );
}
