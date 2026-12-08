import type { CommitItem } from "./contracts";

export interface GraphEdge {
  fromLane: number;
  toLane: number;
  colorIndex: number;
  kind: "straight" | "merge-out" | "branch-in";
}

export interface GraphRowLayout {
  hash: string;
  lane: number;
  colorIndex: number;
  isMerge: boolean;
  isHead: boolean;
  /** True when at least one parent commit lies outside the currently loaded/filtered commit window. */
  hasExternalParent?: boolean;
  /** Lanes that enter this row from the row above. */
  incomingLanes: Array<{ lane: number; colorIndex: number }>;
  /** Lanes that exit this row toward the row below. */
  outgoingLanes: Array<{ lane: number; colorIndex: number }>;
  /** Connections between this commit node (or converging lanes) and the lanes below/above. */
  edges: GraphEdge[];
  laneCount: number;
}

interface LaneSlot {
  expectedHash: string;
  colorIndex: number;
}

const MAX_COLORS = 7;

/**
 * Computes a deterministic multi-lane commit graph layout for a commit list.
 * Each lane tracks the next expected parent hash that actually appears later
 * in the current commit window; external parents outside the window (or filtered
 * out) free their lane immediately so parallel branches/filters never leak rails.
 */
export function computeCommitGraph(commits: readonly CommitItem[]): GraphRowLayout[] {
  const lanes: Array<LaneSlot | null> = [];
  let nextColor = 0;
  let maxSeenLanes = 1;

  const commitIndexByHash = new Map<string, number>();
  for (let i = 0; i < commits.length; i++) {
    commitIndexByHash.set(commits[i]!.hash, i);
  }
  const hasVisibleParent = (parentHash: string, rowIndex: number): boolean => {
    const idx = commitIndexByHash.get(parentHash);
    return idx !== undefined && idx > rowIndex;
  };

  const allocColor = () => {
    const color = nextColor % MAX_COLORS;
    nextColor++;
    return color;
  };

  const compactTrailing = () => {
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
    }
  };

  const firstFreeLane = (): number => {
    const idx = lanes.indexOf(null);
    if (idx !== -1) return idx;
    lanes.push(null);
    return lanes.length - 1;
  };

  const rows: GraphRowLayout[] = [];

  for (let rowIndex = 0; rowIndex < commits.length; rowIndex++) {
    const commit = commits[rowIndex]!;
    const incomingLanes: Array<{ lane: number; colorIndex: number }> = [];
    for (let i = 0; i < lanes.length; i++) {
      const slot = lanes[i];
      if (slot) incomingLanes.push({ lane: i, colorIndex: slot.colorIndex });
    }

    // Find all lanes currently expecting this commit hash
    const matchingIndices: number[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i]?.expectedHash === commit.hash) {
        matchingIndices.push(i);
      }
    }

    let lane: number;
    let colorIndex: number;
    const edges: GraphEdge[] = [];

    if (matchingIndices.length > 0) {
      lane = matchingIndices[0]!;
      colorIndex = lanes[lane]!.colorIndex;
      // Converge any duplicate lanes expecting this commit into `lane`
      for (let m = 1; m < matchingIndices.length; m++) {
        const dupIdx = matchingIndices[m]!;
        const dupSlot = lanes[dupIdx]!;
        edges.push({
          fromLane: dupIdx,
          toLane: lane,
          colorIndex: dupSlot.colorIndex,
          kind: "branch-in",
        });
        lanes[dupIdx] = null;
      }
    } else {
      lane = firstFreeLane();
      colorIndex = allocColor();
      lanes[lane] = { expectedHash: commit.hash, colorIndex };
    }

    let hasExternalParent = false;

    // Advance this commit's lane(s) only to parents present later in this commit window
    const [firstParent, ...otherParents] = commit.parents;
    if (firstParent) {
      if (hasVisibleParent(firstParent, rowIndex)) {
        // Check if another lane already expects firstParent
        const existingParentLane = lanes.findIndex((s, idx) => idx !== lane && s?.expectedHash === firstParent);
        if (existingParentLane !== -1) {
          // Keep the left-most lane straight (e.g. main trunk on lane 0) and fold the rightward lane into it
          if (lane < existingParentLane) {
            const foldedSlot = lanes[existingParentLane]!;
            lanes[lane] = { expectedHash: firstParent, colorIndex };
            lanes[existingParentLane] = null;
            edges.push({
              fromLane: lane,
              toLane: lane,
              colorIndex,
              kind: "straight",
            });
            edges.push({
              fromLane: existingParentLane,
              toLane: lane,
              colorIndex: foldedSlot.colorIndex,
              kind: "branch-in",
            });
          } else {
            edges.push({
              fromLane: lane,
              toLane: existingParentLane,
              colorIndex,
              kind: "merge-out",
            });
            lanes[lane] = null;
          }
        } else {
          lanes[lane] = { expectedHash: firstParent, colorIndex };
          edges.push({
            fromLane: lane,
            toLane: lane,
            colorIndex,
            kind: "straight",
          });
        }
      } else {
        // Parent lies outside this loaded/filtered window: free the rail immediately
        hasExternalParent = true;
        lanes[lane] = null;
      }
    } else {
      // Root commit ends this rail
      lanes[lane] = null;
    }

    // Spawn/connect lanes for secondary parents (merge commits) that exist in this window
    for (const parentHash of otherParents) {
      if (!hasVisibleParent(parentHash, rowIndex)) {
        hasExternalParent = true;
        continue;
      }
      const existingIdx = lanes.findIndex((s) => s?.expectedHash === parentHash);
      if (existingIdx !== -1) {
        edges.push({
          fromLane: lane,
          toLane: existingIdx,
          colorIndex: lanes[existingIdx]!.colorIndex,
          kind: "merge-out",
        });
      } else {
        const targetLane = firstFreeLane();
        const targetColor = allocColor();
        lanes[targetLane] = { expectedHash: parentHash, colorIndex: targetColor };
        edges.push({
          fromLane: lane,
          toLane: targetLane,
          colorIndex: targetColor,
          kind: "merge-out",
        });
      }
    }

    compactTrailing();

    const outgoingLanes: Array<{ lane: number; colorIndex: number }> = [];
    for (let i = 0; i < lanes.length; i++) {
      const slot = lanes[i];
      if (slot) outgoingLanes.push({ lane: i, colorIndex: slot.colorIndex });
    }

    const rowWidth = Math.max(
      lane + 1,
      ...incomingLanes.map((l) => l.lane + 1),
      ...outgoingLanes.map((l) => l.lane + 1),
      1,
    );
    maxSeenLanes = Math.max(maxSeenLanes, rowWidth);

    rows.push({
      hash: commit.hash,
      lane,
      colorIndex,
      isMerge: commit.parents.length > 1,
      isHead: commit.refs.some((r) => r.kind === "head"),
      ...(hasExternalParent ? { hasExternalParent: true } : {}),
      incomingLanes,
      outgoingLanes,
      edges,
      laneCount: rowWidth,
    });
  }

  for (const row of rows) {
    row.laneCount = maxSeenLanes;
  }

  return rows;
}
