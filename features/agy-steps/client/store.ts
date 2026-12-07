import { stepsEqual } from "../shared/steps";
import type { StepsSnapshot } from "./types";

const initialSnapshot: StepsSnapshot = {
  steps: [],
  status: "loading",
  warning: "",
  removed: false,
};

function snapshotEqual(left: StepsSnapshot, right: StepsSnapshot): boolean {
  return (
    left.status === right.status &&
    left.warning === right.warning &&
    left.removed === right.removed &&
    stepsEqual(left.steps, right.steps)
  );
}

export function createStepsStore() {
  let snapshot: StepsSnapshot = initialSnapshot;
  const listeners = new Set<() => void>();

  return {
    get: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: StepsSnapshot) {
      if (snapshotEqual(snapshot, next)) return;
      snapshot = next;
      for (const listener of listeners) listener();
    },
  };
}

export type StepsStore = ReturnType<typeof createStepsStore>;
