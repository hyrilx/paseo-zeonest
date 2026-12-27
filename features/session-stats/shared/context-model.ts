import {
  CONTEXT_CATEGORIES,
  TIMELINE_AXES,
  type ContextBrowserItem,
  type ContextCategoryId,
  type ContextCompositionRow,
  type ContextProjection,
  type ContextTimelinePoint,
  type TimelineActionNode,
  type TimelineAxisId,
  type TimelineTurnPartition,
} from "./contracts";

export interface ReconstructedContextSnapshot {
  targetOrder: number;
  activeItems: ContextBrowserItem[];
  archivedItems: ContextBrowserItem[];
  composition: ContextCompositionRow[];
  totalTokens: number;
}

export function resolveItemStateAtOrder(
  item: ContextBrowserItem,
  order: number,
): { archived: boolean; tokens: number } {
  if (item.estimatedCompactedAtOrder !== null && item.estimatedCompactedAtOrder <= order) {
    return { archived: true, tokens: 0 };
  }
  const edits = item.contextEdits;
  if (edits && edits.length > 0) {
    let applied: { tokensAfter: number; removed: boolean } | null = null;
    for (const edit of edits) {
      if (edit.editActionOrder <= order) {
        applied = edit;
      }
    }
    if (applied) {
      if (applied.removed) return { archived: true, tokens: 0 };
      return { archived: false, tokens: applied.tokensAfter };
    }
  }
  return { archived: false, tokens: item.tokens };
}

export interface ReconstructContextOptions {
  /**
   * Independent baseline token count anchored to the selected historical point (e.g. a turnPoint
   * with its own measured `reportedWindowUsedTokens`). Never retroactively borrows the latest
   * session baseline when null/undefined.
   */
  anchoredBaselineTokens?: number | null;
}

/**
 * Pure client/server reconstruction of the active context window at any historical `actionOrder`.
 * - Active items: introduced on or before `targetOrder`, not compacted, and not removed by an earlier `context_edit`.
 * - Archived items: compacted at/before `targetOrder` OR removed by a `context_edit` at/before `targetOrder`.
 * - Context edits: replays only the latest `context_edit` with `editActionOrder <= targetOrder` so final edits
 *   never retroactively overwrite earlier historical snapshots.
 * - Baseline: included when viewing the latest step (`projection.baselineTokens !== null`) OR when an
 *   explicit per-point `anchoredBaselineTokens` measured for that historical point is supplied
 *   (never retroactively fabricated onto unanchored historical steps!).
 */
export function reconstructContextAtOrder(
  projection: ContextProjection,
  targetOrder?: number | null,
  options?: ReconstructContextOptions,
): ReconstructedContextSnapshot {
  const maxOrder = Math.max(
    projection.items.reduce((max, item) => Math.max(max, item.actionOrder), 0),
    projection.stepPoints.reduce((max, pt) => Math.max(max, pt.actionOrder), 0),
    projection.turnPoints.reduce((max, pt) => Math.max(max, pt.actionOrder), 0),
    projection.events.reduce((max, ev) => Math.max(max, ev.actionOrder), 0),
  );
  const effectiveOrder = targetOrder === undefined || targetOrder === null ? maxOrder : targetOrder;
  const isLatest = effectiveOrder >= maxOrder;

  if (isLatest && projection.currentComposition.length > 0 && maxOrder > 0) {
    const activeItems: ContextBrowserItem[] = [];
    const archivedItems: ContextBrowserItem[] = [];
    for (const item of projection.items) {
      const state = resolveItemStateAtOrder(item, effectiveOrder);
      if (state.archived) {
        archivedItems.push(item);
      } else {
        activeItems.push(state.tokens === item.tokens ? item : { ...item, tokens: state.tokens });
      }
    }
    const totalTokens = projection.currentComposition.reduce((sum, row) => sum + row.tokens, 0);
    return {
      targetOrder: effectiveOrder,
      activeItems,
      archivedItems,
      composition: projection.currentComposition,
      totalTokens,
    };
  }

  const activeItems: ContextBrowserItem[] = [];
  const archivedItems: ContextBrowserItem[] = [];
  const anchoredHistoricalBaseline =
    !isLatest &&
    options?.anchoredBaselineTokens !== undefined &&
    options.anchoredBaselineTokens !== null &&
    Number.isFinite(options.anchoredBaselineTokens) &&
    options.anchoredBaselineTokens > 0
      ? Math.round(options.anchoredBaselineTokens)
      : 0;
  const resolvedBaselineTokens =
    isLatest && projection.baselineTokens !== null
      ? projection.baselineTokens
      : anchoredHistoricalBaseline;
  const hasBaseline = resolvedBaselineTokens > 0 || (isLatest && projection.baselineTokens !== null);

  const bucketTokens: Record<ContextCategoryId, number> = {
    baseline: resolvedBaselineTokens,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };
  const bucketCounts: Record<ContextCategoryId, number> = {
    baseline: hasBaseline ? 1 : 0,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };

  const prevOrder = Math.max(0, effectiveOrder - 1);
  const prevBucketTokens: Record<ContextCategoryId, number> = {
    baseline: bucketTokens.baseline,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };
  const prevBucketCounts: Record<ContextCategoryId, number> = {
    baseline: bucketCounts.baseline,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };

  for (const item of projection.items) {
    if (item.actionOrder <= prevOrder) {
      const prevState = resolveItemStateAtOrder(item, prevOrder);
      if (!prevState.archived) {
        prevBucketTokens[item.category] += prevState.tokens;
        prevBucketCounts[item.category] += 1;
      }
    }
    if (item.actionOrder > effectiveOrder) continue;
    const state = resolveItemStateAtOrder(item, effectiveOrder);
    if (state.archived) {
      archivedItems.push(item);
    } else {
      activeItems.push(state.tokens === item.tokens ? item : { ...item, tokens: state.tokens });
      bucketTokens[item.category] += state.tokens;
      bucketCounts[item.category] += 1;
    }
  }

  const totalTokens = CONTEXT_CATEGORIES.reduce((sum, cat) => sum + bucketTokens[cat], 0);
  const windowMax = projection.windowMaxTokens;

  const composition: ContextCompositionRow[] = CONTEXT_CATEGORIES.map((category) => {
    const tokens = Math.round(bucketTokens[category]);
    const sharePercent = totalTokens > 0 ? Math.min(100, (tokens / totalTokens) * 100) : 0;
    const windowPercent = windowMax && windowMax > 0 ? (tokens / windowMax) * 100 : null;
    return {
      category,
      tokens,
      sharePercent,
      windowPercent,
      itemCount: bucketCounts[category],
      deltaTokens: Math.round(tokens - prevBucketTokens[category]),
      deltaItems: bucketCounts[category] - prevBucketCounts[category],
      estimated: true,
    };
  });

  return {
    targetOrder: effectiveOrder,
    activeItems,
    archivedItems,
    composition,
    totalTokens: Math.round(totalTokens),
  };
}

export type ContextDeltaChangeKind = "added" | "edited" | "compacted" | "removed";

export interface ContextDeltaBrowserEntry {
  item: ContextBrowserItem;
  changeKind: ContextDeltaChangeKind;
  tokensBefore: number;
  tokensAfter: number;
  deltaTokens: number;
  /** True when the item was introduced AND compacted/removed within the same interval (net delta = 0). */
  sameIntervalArchived: boolean;
}

export interface ContextDeltaSnapshot {
  prevOrder: number;
  targetOrder: number;
  pointId: string | null;
  pointLabel: string;
  turnIndex: number | null;
  granularity: "turn" | "step";
  entries: ContextDeltaBrowserEntry[];
  addedCount: number;
  editedCount: number;
  removedCount: number;
  addedTokens: number;
  editedDeltaTokens: number;
  removedTokens: number;
  netVisibleDeltaTokens: number;
  baselineDeltaTokens: number;
  compositionDeltas: ContextCompositionRow[];
}

function resolveArchivalKindAtOrder(item: ContextBrowserItem, order: number): "compacted" | "removed" {
  const compactedApplies = item.estimatedCompactedAtOrder !== null && item.estimatedCompactedAtOrder <= order;
  const editCutoff = compactedApplies ? item.estimatedCompactedAtOrder! - 1 : order;
  let effectiveEditRemoved = false;
  if (item.contextEdits) {
    for (const edit of item.contextEdits) {
      if (edit.editActionOrder <= editCutoff) {
        effectiveEditRemoved = edit.removed;
      }
    }
  }
  if (compactedApplies) {
    // Only attribute archival to edit-removal if the item was STILL removed right before compaction;
    // if an earlier removal was later restored before compaction, compaction is the archival cause.
    return effectiveEditRemoved ? "removed" : "compacted";
  }
  return "removed";
}

/**
 * Pure client/server reconstruction of item-level context net changes across `(prevOrder, targetOrder]`
 * for any selected (or latest) turn/step timeline point:
 * - Surfaces `added` (+tokens), `edited` (±delta), `compacted` (-tokens), and `removed` (-tokens) items.
 * - Includes items both introduced and archived within the same interval (`sameIntervalArchived: true`, `deltaTokens: 0`).
 * - Strictly conserves visible token delta: `sum(entries.deltaTokens) === visible(targetOrder) - visible(prevOrder)`.
 */
export function reconstructContextDeltaAtPoint(
  projection: ContextProjection,
  granularity: "turn" | "step",
  targetPoint?: ContextTimelinePoint | null,
): ContextDeltaSnapshot {
  const points = granularity === "turn" ? projection.turnPoints : projection.stepPoints;
  const maxOrder = Math.max(
    projection.items.reduce((max, item) => Math.max(max, item.actionOrder), 0),
    projection.stepPoints.reduce((max, pt) => Math.max(max, pt.actionOrder), 0),
    projection.turnPoints.reduce((max, pt) => Math.max(max, pt.actionOrder), 0),
    projection.events.reduce((max, ev) => Math.max(max, ev.actionOrder), 0),
  );

  let idx = -1;
  if (targetPoint && points.length > 0) {
    idx = points.findIndex((p) => p.pointId === targetPoint.pointId);
    if (idx < 0) {
      idx = points.findIndex((p) => p.actionOrder === targetPoint.actionOrder);
    }
    if (idx < 0) {
      idx = points.findIndex((p) => p.actionOrder >= targetPoint.actionOrder);
    }
  }
  if (idx < 0 && points.length > 0) {
    idx = points.length - 1;
  }

  const resolvedPoint = idx >= 0 ? points[idx]! : targetPoint ?? null;
  const prevOrder = idx > 0 ? points[idx - 1]!.actionOrder : 0;
  const targetOrder = resolvedPoint?.actionOrder ?? maxOrder;

  const prevPoint = idx > 0 ? points[idx - 1]! : null;
  const rawBaselineDelta = resolvedPoint ? Math.round(resolvedPoint.deltas.baseline) : 0;
  // Guard against synthetic 0 -> >0 baseline anchor jumps when a prior turn lacked a baseline anchor
  const safeBaselineDelta =
    prevPoint && prevPoint.categories.baseline === 0 && (resolvedPoint?.categories.baseline ?? 0) > 0
      ? 0
      : rawBaselineDelta;

  const entries: ContextDeltaBrowserEntry[] = [];
  const catDeltaTokens: Record<ContextCategoryId, number> = {
    baseline: safeBaselineDelta,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };
  const catItemCount: Record<ContextCategoryId, number> = {
    baseline: safeBaselineDelta !== 0 ? 1 : 0,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };
  const catDeltaItems: Record<ContextCategoryId, number> = {
    baseline: safeBaselineDelta > 0 ? 1 : safeBaselineDelta < 0 ? -1 : 0,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };

  let addedCount = 0;
  let editedCount = 0;
  let removedCount = 0;
  let addedTokens = 0;
  let editedDeltaTokens = 0;
  let removedTokens = 0;
  let netVisibleDeltaTokens = 0;

  for (const item of projection.items) {
    if (item.actionOrder > targetOrder) continue;
    const after = resolveItemStateAtOrder(item, targetOrder);

    if (item.actionOrder <= prevOrder) {
      const before = resolveItemStateAtOrder(item, prevOrder);
      if (before.archived) {
        // Restore transition: previously edit-removed at `prevOrder`, restored to visible at `targetOrder`!
        if (!after.archived) {
          const delta = Math.round(after.tokens);
          const displayItem = after.tokens === item.tokens ? item : { ...item, tokens: after.tokens };
          entries.push({
            item: displayItem,
            changeKind: "added",
            tokensBefore: 0,
            tokensAfter: delta,
            deltaTokens: delta,
            sameIntervalArchived: false,
          });
          addedCount += 1;
          addedTokens += delta;
          netVisibleDeltaTokens += delta;
          catDeltaTokens[item.category] += delta;
          catItemCount[item.category] += 1;
          catDeltaItems[item.category] += 1;
        }
        continue;
      }

      if (after.archived) {
        const changeKind = resolveArchivalKindAtOrder(item, targetOrder);
        const delta = -Math.round(before.tokens);
        const displayItem = before.tokens === item.tokens ? item : { ...item, tokens: before.tokens };
        entries.push({
          item: displayItem,
          changeKind,
          tokensBefore: Math.round(before.tokens),
          tokensAfter: 0,
          deltaTokens: delta,
          sameIntervalArchived: false,
        });
        removedCount += 1;
        removedTokens += Math.round(before.tokens);
        netVisibleDeltaTokens += delta;
        catDeltaTokens[item.category] += delta;
        catItemCount[item.category] += 1;
        catDeltaItems[item.category] -= 1;
      } else if (Math.round(after.tokens) !== Math.round(before.tokens)) {
        const delta = Math.round(after.tokens) - Math.round(before.tokens);
        const displayItem = after.tokens === item.tokens ? item : { ...item, tokens: after.tokens };
        entries.push({
          item: displayItem,
          changeKind: "edited",
          tokensBefore: Math.round(before.tokens),
          tokensAfter: Math.round(after.tokens),
          deltaTokens: delta,
          sameIntervalArchived: false,
        });
        editedCount += 1;
        editedDeltaTokens += delta;
        netVisibleDeltaTokens += delta;
        catDeltaTokens[item.category] += delta;
        catItemCount[item.category] += 1;
      }
      continue;
    }

    // Introduced inside (prevOrder, targetOrder]
    if (!after.archived) {
      const delta = Math.round(after.tokens);
      const displayItem = after.tokens === item.tokens ? item : { ...item, tokens: after.tokens };
      entries.push({
        item: displayItem,
        changeKind: "added",
        tokensBefore: 0,
        tokensAfter: delta,
        deltaTokens: delta,
        sameIntervalArchived: false,
      });
      addedCount += 1;
      addedTokens += delta;
      netVisibleDeltaTokens += delta;
      catDeltaTokens[item.category] += delta;
      catItemCount[item.category] += 1;
      catDeltaItems[item.category] += 1;
    } else {
      const changeKind = resolveArchivalKindAtOrder(item, targetOrder);
      entries.push({
        item,
        changeKind,
        tokensBefore: 0,
        tokensAfter: 0,
        deltaTokens: 0,
        sameIntervalArchived: true,
      });
      removedCount += 1;
      catItemCount[item.category] += 1;
    }
  }

  const totalAbsDelta = CONTEXT_CATEGORIES.reduce((sum, cat) => sum + Math.abs(catDeltaTokens[cat]), 0);
  const windowMax = projection.windowMaxTokens;
  const compositionDeltas: ContextCompositionRow[] = CONTEXT_CATEGORIES.map((category) => {
    const deltaTokens = Math.round(catDeltaTokens[category]);
    const absTokens = Math.abs(deltaTokens);
    const sharePercent = totalAbsDelta > 0 ? Math.min(100, (absTokens / totalAbsDelta) * 100) : 0;
    const windowPercent = windowMax && windowMax > 0 ? (absTokens / windowMax) * 100 : null;
    return {
      category,
      tokens: absTokens,
      sharePercent,
      windowPercent,
      itemCount: catItemCount[category],
      deltaTokens,
      deltaItems: catDeltaItems[category],
      estimated: true,
    };
  });

  return {
    prevOrder,
    targetOrder,
    pointId: resolvedPoint?.pointId ?? null,
    pointLabel: resolvedPoint?.label ?? (granularity === "turn" ? "当前轮" : "当前步"),
    turnIndex: resolvedPoint?.turnIndex ?? null,
    granularity,
    entries,
    addedCount,
    editedCount,
    removedCount,
    addedTokens: Math.round(addedTokens),
    editedDeltaTokens: Math.round(editedDeltaTokens),
    removedTokens: Math.round(removedTokens),
    netVisibleDeltaTokens: Math.round(netVisibleDeltaTokens),
    baselineDeltaTokens: Math.round(catDeltaTokens.baseline),
    compositionDeltas,
  };
}

export interface SwimlaneBreak {
  x: number;
  width: number;
  gapMs: number;
}

export interface SwimlaneTurnSpan {
  turnKey: string;
  turnIndex: number;
  failedCount: number;
  left: number;
  width: number;
}

export interface SwimlaneActionBlock {
  actionId: string;
  axis: TimelineAxisId;
  left: number;
  /** Visual width after applying 1px hairline seam between same-axis touching neighbors. */
  width: number;
  /** Exact contiguous right boundary before same-axis 1px seam adjustment (`left .. endX`). */
  endX: number;
  subRow: number;
  touchesPrevSameAxis: boolean;
  touchesNextSameAxis: boolean;
}

export interface SwimlaneLayout {
  trackWidth: number;
  turns: SwimlaneTurnSpan[];
  breaks: SwimlaneBreak[];
  blocksByActionId: Record<string, SwimlaneActionBlock>;
  subRowsByAxis: Record<TimelineAxisId, number>;
  laneHeightByAxis: Record<TimelineAxisId, number>;
}

export interface BuildSwimlaneLayoutOptions {
  /** Idle pause threshold between turns before inserting a folded `‖` break column (default 30s). */
  idleBreakGapMs?: number;
  /** Pixel width of a folded inter-turn idle break column (default 16px). */
  breakWidth?: number;
  /** Minimum pixel width guaranteed to each sequential stage (default 20px, or 16px on compact). */
  minStageWidth?: number;
  /** Reference wall-clock timestamp for currently running actions. */
  now?: number;
}

const SIDEBAND_CONCURRENT_TYPES = new Set(["notification", "plugin", "todo"]);

function isActionConcurrentWithStage(
  stage: readonly TimelineActionNode[],
  stageMaxToolSeqEnd: number,
  stageHasRunningTool: boolean,
  candidate: TimelineActionNode,
): boolean {
  const hasToolInStage = stage.some((act) => act.itemType === "tool_call");
  if (!hasToolInStage) return false;

  const isToolCandidate = candidate.itemType === "tool_call";
  const isSidebandCandidate = SIDEBAND_CONCURRENT_TYPES.has(candidate.itemType);
  if (!isToolCandidate && !isSidebandCandidate) return false;

  // 1. Sequence-interval overlap: candidate started strictly before an earlier tool in the stage finished
  if (candidate.seqStart < stageMaxToolSeqEnd) return true;
  // 2. An earlier tool in this open batch is still `running` (even if a faster sibling tool already completed!)
  if (stageHasRunningTool) return true;
  // 3. Observed wall-clock overlap against any timed tool in the stage (>5ms tolerance against timestamp rounding)
  return stage.some((act) => {
    if (act.itemType !== "tool_call" || act.durationMs === null || act.durationMs <= 10) return false;
    if (isToolCandidate && candidate.durationMs === null) return false;
    return candidate.startedAt < act.startedAt + act.durationMs - 5;
  });
}

/**
 * Contiguous head-to-tail swimlane layout engine:
 * - Partitions actions by turn into sequential stages (meeting strictly head-to-tail: `stage[g].endX === stage[g+1].startX`)
 *   and concurrent tool batches (horizontally co-aligned; same-axis concurrent tools stack into sub-rows without overlap).
 * - Reconstructs effective visual weights from observed durations, intra-turn canonical timestamp gaps, and token floors
 *   so multi-second model/tool steps appear proportionally wider than instant triggers while fast steps remain clickable.
 * - Guarantees `0 <= block.left` and `block.left + block.width <= trackWidth` (zero right-edge overflow, zero overlap).
 */
export function buildSwimlaneLayout(
  turns: readonly TimelineTurnPartition[],
  actions: readonly TimelineActionNode[],
  viewportWidth: number,
  options: BuildSwimlaneLayoutOptions = {},
): SwimlaneLayout {
  const idleBreakGapMs = options.idleBreakGapMs ?? 30_000;
  const breakWidth = options.breakWidth ?? 16;
  const minStageWidth = Math.max(12, options.minStageWidth ?? 20);
  const now = options.now ?? Date.now();

  const subRowsByAxis = {} as Record<TimelineAxisId, number>;
  const laneHeightByAxis = {} as Record<TimelineAxisId, number>;
  for (const axis of TIMELINE_AXES) {
    subRowsByAxis[axis] = 1;
    laneHeightByAxis[axis] = 24;
  }

  const safeViewport = Math.max(0, Math.floor(Number.isFinite(viewportWidth) ? viewportWidth : 0));
  if (actions.length === 0 || safeViewport <= 0) {
    return {
      trackWidth: safeViewport,
      turns: [],
      breaks: [],
      blocksByActionId: {},
      subRowsByAxis,
      laneHeightByAxis,
    };
  }

  // Bucket actions by turn preserving turn order (and appending any unmatched bucket safely)
  const actionsByTurnKey = new Map<string, TimelineActionNode[]>();
  for (const act of actions) {
    const list = actionsByTurnKey.get(act.turnKey) ?? [];
    list.push(act);
    actionsByTurnKey.set(act.turnKey, list);
  }

  interface StageItem {
    actions: TimelineActionNode[];
    maxSeqEnd: number;
    maxToolSeqEnd: number;
    hasRunningTool: boolean;
    minStartTs: number;
    maxEndTs: number;
    explicitMs: number;
    effectiveMs: number;
    weight: number;
    minWidth: number;
  }

  interface TurnGroup {
    turnKey: string;
    turnIndex: number;
    failedCount: number;
    startedAt: number;
    endedAt: number;
    durationMs: number | null;
    stages: StageItem[];
  }

  const turnGroups: TurnGroup[] = [];
  const consumedTurnKeys = new Set<string>();

  const pushTurnBucket = (
    turnKey: string,
    turnIndex: number,
    failedCount: number,
    turnStartedAt: number,
    turnEndedAt: number | null,
    turnDurationMs: number | null,
    rawTurnActions: readonly TimelineActionNode[],
  ) => {
    if (rawTurnActions.length === 0) return;
    const ordered = [...rawTurnActions].sort(
      (a, b) => a.seqStart - b.seqStart || a.actionOrder - b.actionOrder,
    );

    const stages: StageItem[] = [];
    for (const act of ordered) {
      const actEndTs =
        act.status === "running"
          ? Math.max(act.startedAt + 400, now)
          : (act.endedAt ?? (act.durationMs !== null ? act.startedAt + act.durationMs : act.startedAt));
      const actExplicitMs =
        act.status === "running"
          ? Math.max(400, now - act.startedAt)
          : (act.durationMs ?? Math.max(0, actEndTs - act.startedAt));

      const prevStage = stages[stages.length - 1];
      if (
        prevStage &&
        isActionConcurrentWithStage(
          prevStage.actions,
          prevStage.maxToolSeqEnd,
          prevStage.hasRunningTool,
          act,
        )
      ) {
        prevStage.actions.push(act);
        prevStage.maxSeqEnd = Math.max(prevStage.maxSeqEnd, act.seqEnd);
        if (act.itemType === "tool_call") {
          prevStage.maxToolSeqEnd = Math.max(prevStage.maxToolSeqEnd, act.seqEnd);
          if (act.status === "running") prevStage.hasRunningTool = true;
        }
        prevStage.minStartTs = Math.min(prevStage.minStartTs, act.startedAt);
        prevStage.maxEndTs = Math.max(prevStage.maxEndTs, actEndTs);
        prevStage.explicitMs = Math.max(prevStage.explicitMs, actExplicitMs, prevStage.maxEndTs - prevStage.minStartTs);
        prevStage.effectiveMs = prevStage.explicitMs;
      } else {
        const isTool = act.itemType === "tool_call";
        stages.push({
          actions: [act],
          maxSeqEnd: act.seqEnd,
          maxToolSeqEnd: isTool ? act.seqEnd : -1,
          hasRunningTool: isTool && act.status === "running",
          minStartTs: act.startedAt,
          maxEndTs: actEndTs,
          explicitMs: actExplicitMs,
          effectiveMs: actExplicitMs,
          weight: 1,
          minWidth: minStageWidth,
        });
      }
    }

    // Reconstruct unattributed intra-turn canonical inference gaps onto 0ms thinking/tool stages
    for (let i = 0; i < stages.length; i += 1) {
      const st = stages[i]!;
      st.effectiveMs = st.explicitMs;
      const isParallel = st.actions.length > 1;
      if (isParallel) {
        st.minWidth = Math.max(minStageWidth, Math.round(minStageWidth * 1.35));
      }
      if (st.effectiveMs > 0) continue;

      const primary = st.actions[0]!;
      if (primary.itemType === "user_message") {
        st.effectiveMs = 80;
        continue;
      }

      const prevEnd = i > 0 ? stages[i - 1]!.maxEndTs : turnStartedAt;
      const nextStart = i + 1 < stages.length ? stages[i + 1]!.minStartTs : (turnEndedAt ?? st.maxEndTs);
      const gapBefore = Math.max(0, st.minStartTs - prevEnd);
      const gapAfter = Math.max(0, nextStart - st.maxEndTs);

      if (primary.axis === "thinking") {
        // Canonical reasoning/assistant items are stamped either at first-chunk (gapAfter > 0) or flush (gapBefore > 0)
        const prevIsInstantPoint = i > 0 && stages[i - 1]!.explicitMs === 0 && stages[i - 1]!.actions[0]?.axis === "thinking";
        if (gapAfter > 0) {
          st.effectiveMs = gapAfter;
        } else if (gapBefore > 0 && !prevIsInstantPoint) {
          st.effectiveMs = gapBefore;
        } else {
          st.effectiveMs = Math.max(120, Math.min(8000, primary.estimatedTokens * 14));
        }
      } else {
        st.effectiveMs = gapAfter > 0 && gapAfter <= 2500 ? gapAfter : 90;
      }
    }

    // If overall turn duration still exceeds stage sum, distribute residual model time across thinking stages by token weight
    const knownTurnMs =
      turnDurationMs ?? Math.max(0, (turnEndedAt ?? stages[stages.length - 1]!.maxEndTs) - turnStartedAt);
    const stageSumMs = stages.reduce((sum, st) => sum + st.effectiveMs, 0);
    if (knownTurnMs > stageSumMs + 200) {
      const residual = knownTurnMs - stageSumMs;
      const thinkingStages = stages.filter((st) => st.actions.length === 1 && st.actions[0]!.axis === "thinking");
      if (thinkingStages.length > 0) {
        const tokTotal = thinkingStages.reduce((sum, st) => sum + Math.max(20, st.actions[0]!.estimatedTokens), 0);
        for (const st of thinkingStages) {
          const share = Math.max(20, st.actions[0]!.estimatedTokens) / Math.max(1, tokTotal);
          st.effectiveMs += residual * share;
        }
      }
    }

    for (const st of stages) {
      const clampedMs = Math.max(60, Math.min(180_000, st.effectiveMs));
      st.weight = Math.sqrt(clampedMs);
    }

    const minTurnStart = Math.min(turnStartedAt, stages[0]!.minStartTs);
    const maxTurnEnd = Math.max(turnEndedAt ?? 0, stages[stages.length - 1]!.maxEndTs);
    turnGroups.push({
      turnKey,
      turnIndex,
      failedCount,
      startedAt: minTurnStart,
      endedAt: maxTurnEnd,
      durationMs: turnDurationMs,
      stages,
    });
  };

  for (const t of turns) {
    const bucket = actionsByTurnKey.get(t.turnKey);
    if (!bucket || bucket.length === 0) continue;
    consumedTurnKeys.add(t.turnKey);
    pushTurnBucket(t.turnKey, t.turnIndex, t.failedCount, t.startedAt, t.endedAt, t.durationMs, bucket);
  }
  for (const [turnKey, bucket] of actionsByTurnKey.entries()) {
    if (consumedTurnKeys.has(turnKey) || bucket.length === 0) continue;
    const sample = bucket[0]!;
    pushTurnBucket(
      turnKey,
      sample.turnIndex,
      bucket.filter((a) => a.status === "failed").length,
      sample.startedAt,
      bucket[bucket.length - 1]!.endedAt,
      null,
      bucket,
    );
  }

  if (turnGroups.length === 0) {
    return {
      trackWidth: safeViewport,
      turns: [],
      breaks: [],
      blocksByActionId: {},
      subRowsByAxis,
      laneHeightByAxis,
    };
  }

  // Determine inter-turn idle breaks (> idleBreakGapMs)
  const interTurnGaps: Array<{ hasBreak: boolean; gapMs: number }> = [];
  let totalBreakWidth = 0;
  for (let i = 0; i < turnGroups.length - 1; i += 1) {
    const curr = turnGroups[i]!;
    const next = turnGroups[i + 1]!;
    const gapMs = Math.max(0, next.startedAt - curr.endedAt);
    const hasBreak = gapMs > idleBreakGapMs;
    if (hasBreak) totalBreakWidth += breakWidth;
    interTurnGaps.push({ hasBreak, gapMs });
  }

  const allStages = turnGroups.flatMap((tg) => tg.stages);
  const minStagesWidthSum = allStages.reduce((sum, st) => sum + st.minWidth, 0);
  const trackWidth = Math.max(safeViewport, minStagesWidthSum + totalBreakWidth);
  const spareWidth = Math.max(0, trackWidth - (minStagesWidthSum + totalBreakWidth));
  const totalWeight = allStages.reduce((sum, st) => sum + st.weight, 0);

  interface SubRowSlot {
    endX: number;
    stageIdx: number;
    maxSeqEnd: number;
    hasRunning: boolean;
    maxTimeEnd: number | null;
  }

  // Assign exact integer boundaries via cumulative rounding so `prev.endX === next.startX` and `last.endX === trackWidth`!
  const turnSpans: SwimlaneTurnSpan[] = [];
  const breaks: SwimlaneBreak[] = [];
  const rawBlocks: SwimlaneActionBlock[] = [];
  const subRowSlotsByAxis = new Map<TimelineAxisId, SubRowSlot[]>();

  const allocateSubRow = (
    act: TimelineActionNode,
    stageIdx: number,
    bLeft: number,
    bRight: number,
    timedEnd: number | null,
  ): number => {
    const slots = subRowSlotsByAxis.get(act.axis) ?? [];
    let chosen = -1;
    for (let r = 0; r < slots.length; r += 1) {
      const slot = slots[r]!;
      if (slot.endX > bLeft) continue;
      // Within the same concurrent stage, reject reuse even when pixel rounding touches at `slot.endX === bLeft`
      // if the underlying sequence or observed wall-clock intervals genuinely overlapped!
      if (slot.stageIdx === stageIdx) {
        if (slot.hasRunning) continue;
        if (act.seqStart < slot.maxSeqEnd) continue;
        if (slot.maxTimeEnd !== null && timedEnd !== null && act.startedAt < slot.maxTimeEnd) continue;
      }
      chosen = r;
      break;
    }
    const nextSlot: SubRowSlot = {
      endX: bRight,
      stageIdx,
      maxSeqEnd: act.seqEnd,
      hasRunning: act.status === "running",
      maxTimeEnd: timedEnd,
    };
    if (chosen < 0) {
      chosen = slots.length;
      slots.push(nextSlot);
    } else {
      slots[chosen] = nextSlot;
    }
    subRowSlotsByAxis.set(act.axis, slots);
    return chosen;
  };

  let exactCursor = 0;
  let globalStageIdx = 0;

  for (let tIdx = 0; tIdx < turnGroups.length; tIdx += 1) {
    const tg = turnGroups[tIdx]!;
    const turnLeft = Math.round(exactCursor);

    for (let sIdx = 0; sIdx < tg.stages.length; sIdx += 1) {
      const st = tg.stages[sIdx]!;
      globalStageIdx += 1;
      const isVeryLastStage = globalStageIdx === allStages.length;
      const stageLeft = Math.round(exactCursor);
      const exactStageWidth = st.minWidth + (totalWeight > 0 ? (spareWidth * st.weight) / totalWeight : 0);
      exactCursor += exactStageWidth;
      const stageRight = isVeryLastStage ? trackWidth : Math.round(exactCursor);
      const stageWidth = Math.max(1, stageRight - stageLeft);

      if (st.actions.length === 1) {
        const act = st.actions[0]!;
        const timedEnd = act.durationMs !== null && act.durationMs > 0 ? act.startedAt + act.durationMs : null;
        const subRow = allocateSubRow(act, globalStageIdx, stageLeft, stageRight, timedEnd);

        rawBlocks.push({
          actionId: act.actionId,
          axis: act.axis,
          left: stageLeft,
          width: stageWidth,
          endX: stageRight,
          subRow,
          touchesPrevSameAxis: false,
          touchesNextSameAxis: false,
        });
      } else {
        // Concurrent multi-tool stage: evaluate timed-span eligibility across `tool_call` members independently of
        // zero-duration sideband records (`notification`/`plugin`/`todo`), preserving relative tool sub-spans!
        const stageTools = st.actions.filter((a) => a.itemType === "tool_call");
        const toolsHaveTimedSpan =
          st.maxEndTs - st.minStartTs > 20 &&
          stageTools.length > 0 &&
          stageTools.every((a) => a.durationMs !== null && a.durationMs > 0);
        const spanMs = Math.max(1, st.maxEndTs - st.minStartTs);
        const minSubW = Math.min(stageWidth, 14);

        for (const act of st.actions) {
          let bLeft = stageLeft;
          let bRight = stageRight;
          const timedEnd = act.durationMs !== null && act.durationMs > 0 ? act.startedAt + act.durationMs : null;
          if (toolsHaveTimedSpan) {
            if (timedEnd !== null) {
              const relStart = Math.max(0, Math.min(1, (act.startedAt - st.minStartTs) / spanMs));
              const relEnd = Math.max(relStart, Math.min(1, (timedEnd - st.minStartTs) / spanMs));
              const rawL = stageLeft + Math.round(relStart * stageWidth);
              const rawR = stageLeft + Math.round(relEnd * stageWidth);
              const w = Math.max(minSubW, rawR - rawL);
              bLeft = Math.max(stageLeft, Math.min(rawL, stageRight - w));
              bRight = Math.min(stageRight, bLeft + w);
            } else {
              // Zero-duration sideband event inside a timed concurrent tool stage: anchor at its relative event timestamp
              const relAt = Math.max(0, Math.min(1, (act.startedAt - st.minStartTs) / spanMs));
              const rawL = stageLeft + Math.round(relAt * stageWidth);
              bLeft = Math.max(stageLeft, Math.min(rawL, stageRight - minSubW));
              bRight = Math.min(stageRight, bLeft + minSubW);
            }
          }

          const subRow = allocateSubRow(act, globalStageIdx, bLeft, bRight, timedEnd);

          rawBlocks.push({
            actionId: act.actionId,
            axis: act.axis,
            left: bLeft,
            width: Math.max(1, bRight - bLeft),
            endX: bRight,
            subRow,
            touchesPrevSameAxis: false,
            touchesNextSameAxis: false,
          });
        }
      }
    }

    const turnRight = tIdx === turnGroups.length - 1 ? trackWidth : Math.round(exactCursor);
    turnSpans.push({
      turnKey: tg.turnKey,
      turnIndex: tg.turnIndex,
      failedCount: tg.failedCount,
      left: turnLeft,
      width: Math.max(1, turnRight - turnLeft),
    });

    if (tIdx < interTurnGaps.length) {
      const gap = interTurnGaps[tIdx]!;
      if (gap.hasBreak) {
        const brkX = Math.round(exactCursor);
        exactCursor += breakWidth;
        breaks.push({
          x: brkX,
          width: Math.round(exactCursor) - brkX,
          gapMs: gap.gapMs,
        });
      }
    }
  }

  // Detect same-(axis, subRow) head-to-tail neighbors and apply a 1px visual seam so adjacent blocks stay distinct
  const blocksByLaneRow = new Map<string, SwimlaneActionBlock[]>();
  for (const blk of rawBlocks) {
    const key = `${blk.axis}:${blk.subRow}`;
    const list = blocksByLaneRow.get(key) ?? [];
    list.push(blk);
    blocksByLaneRow.set(key, list);
  }
  for (const list of blocksByLaneRow.values()) {
    list.sort((a, b) => a.left - b.left);
    for (let i = 0; i < list.length - 1; i += 1) {
      const curr = list[i]!;
      const next = list[i + 1]!;
      if (curr.endX >= next.left) {
        curr.endX = next.left;
        curr.touchesNextSameAxis = true;
        next.touchesPrevSameAxis = true;
        const availableSpan = Math.max(1, next.left - curr.left);
        curr.width = availableSpan > 2 ? availableSpan - 1 : availableSpan;
      }
    }
  }

  for (const [axis, subRows] of subRowSlotsByAxis.entries()) {
    const count = Math.max(1, subRows.length);
    subRowsByAxis[axis] = count;
    laneHeightByAxis[axis] = 6 + count * 18 + (count - 1) * 2;
  }

  const blocksByActionId: Record<string, SwimlaneActionBlock> = {};
  for (const blk of rawBlocks) {
    blocksByActionId[blk.actionId] = blk;
  }

  return {
    trackWidth,
    turns: turnSpans,
    breaks,
    blocksByActionId,
    subRowsByAxis,
    laneHeightByAxis,
  };
}
