import {
  CONTEXT_CATEGORIES,
  type ContextBrowserItem,
  type ContextCategoryId,
  type ContextCompositionRow,
  type ContextProjection,
} from "./contracts";

export interface ReconstructedContextSnapshot {
  targetOrder: number;
  activeItems: ContextBrowserItem[];
  archivedItems: ContextBrowserItem[];
  composition: ContextCompositionRow[];
  totalTokens: number;
}

/**
 * Pure client/server reconstruction of the active context window at any historical `actionOrder`.
 * - Active items: introduced on or before `targetOrder` AND not yet compacted at `targetOrder`.
 * - Archived items: introduced before `targetOrder` AND separated by an estimated compaction boundary <= `targetOrder`.
 * - Baseline: included ONLY when viewing the latest step and `projection.baselineTokens !== null`
 *   (never retroactively fabricated onto historical steps!).
 */
export function reconstructContextAtOrder(
  projection: ContextProjection,
  targetOrder?: number | null,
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
      if (item.estimatedCompactedAtOrder !== null && item.estimatedCompactedAtOrder <= effectiveOrder) {
        archivedItems.push(item);
      } else {
        activeItems.push(item);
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
  const bucketTokens: Record<ContextCategoryId, number> = {
    baseline: isLatest && projection.baselineTokens !== null ? projection.baselineTokens : 0,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };
  const bucketCounts: Record<ContextCategoryId, number> = {
    baseline: isLatest && projection.baselineTokens !== null ? 1 : 0,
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
      const compactedAtPrev = item.estimatedCompactedAtOrder !== null && item.estimatedCompactedAtOrder <= prevOrder;
      if (!compactedAtPrev) {
        prevBucketTokens[item.category] += item.tokens;
        prevBucketCounts[item.category] += 1;
      }
    }
    if (item.actionOrder > effectiveOrder) continue;
    const compacted = item.estimatedCompactedAtOrder !== null && item.estimatedCompactedAtOrder <= effectiveOrder;
    if (compacted) {
      archivedItems.push(item);
    } else {
      activeItems.push(item);
      bucketTokens[item.category] += item.tokens;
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

export interface SwimlanePiece {
  from: number;
  to: number;
  x: number;
  width: number;
}

export interface SwimlaneBreak {
  x: number;
  width: number;
  gapMs: number;
}

export interface SwimlaneTimeAxis {
  pieces: SwimlanePiece[];
  breaks: SwimlaneBreak[];
  width: number;
  x(at: number): number;
}

/**
 * Pure time-to-pixel axis mapper for multi-turn execution timelines:
 * merges spans closer than `gapMs` into proportional pieces and folds long idle pauses
 * into fixed-width breaks so multi-hour sessions preserve intra-turn step detail.
 */
export function buildSwimlaneAxis(
  spans: ReadonlyArray<{ start: number; end: number }>,
  trackWidth: number,
  options: { gapMs?: number; breakWidth?: number; minPieceWidth?: number } = {},
): SwimlaneTimeAxis {
  const gapMs = options.gapMs ?? 90_000;
  const breakWidth = options.breakWidth ?? 16;
  const minPieceWidth = options.minPieceWidth ?? 20;

  const sorted = spans
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end))
    .map((s) => ({ start: s.start, end: Math.max(s.start + 1, s.end) }))
    .sort((a, b) => a.start - b.start);

  const clusters: Array<{ start: number; end: number }> = [];
  for (const span of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && span.start - last.end <= gapMs) {
      last.end = Math.max(last.end, span.end);
    } else {
      clusters.push({ ...span });
    }
  }

  if (clusters.length === 0 || trackWidth <= 0) {
    return { pieces: [], breaks: [], width: Math.max(0, trackWidth), x: () => 0 };
  }

  const breakCount = clusters.length - 1;
  const available = Math.max(0, trackWidth - breakCount * breakWidth);
  const durations = clusters.map((c) => Math.max(1, c.end - c.start));
  const totalDuration = durations.reduce((sum, d) => sum + d, 0);
  const minEach = Math.min(minPieceWidth, available / clusters.length);
  const spare = Math.max(0, available - minEach * clusters.length);

  const pieces: SwimlanePiece[] = [];
  const breaks: SwimlaneBreak[] = [];
  let cursorX = 0;

  for (let i = 0; i < clusters.length; i += 1) {
    const cluster = clusters[i]!;
    const dur = durations[i]!;
    const pieceWidth = minEach + (totalDuration > 0 ? (spare * dur) / totalDuration : 0);
    pieces.push({ from: cluster.start, to: cluster.end, x: cursorX, width: pieceWidth });
    cursorX += pieceWidth;
    if (i < clusters.length - 1) {
      const next = clusters[i + 1]!;
      breaks.push({ x: cursorX, width: breakWidth, gapMs: Math.max(0, next.start - cluster.end) });
      cursorX += breakWidth;
    }
  }

  return {
    pieces,
    breaks,
    width: trackWidth,
    x(at: number) {
      let piece = pieces[0]!;
      for (const candidate of pieces) {
        if (at >= candidate.from) piece = candidate;
        else break;
      }
      if (at >= piece.to) return piece.x + piece.width;
      const span = piece.to - piece.from;
      return piece.x + (span > 0 ? (Math.max(0, at - piece.from) / span) * piece.width : 0);
    },
  };
}
