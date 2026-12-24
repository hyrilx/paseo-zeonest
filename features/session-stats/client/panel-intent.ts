import type { ContextCategoryId, PanelTabId } from "../shared/contracts";

export interface SessionPanelIntent {
  intentSeq: number;
  tab: PanelTabId;
  turnKey?: string | null;
  turnIndex?: number | null;
  actionId?: string | null;
  seqStart?: number | null;
  actionOrder?: number | null;
  contextCategory?: ContextCategoryId | null;
  contextItemId?: string | null;
}

interface StoredIntent {
  intent: SessionPanelIntent;
  consumed: boolean;
}

let nextIntentSeq = 1;
const pendingIntents = new Map<string, StoredIntent>();
const intentListeners = new Map<string, Set<(intent: SessionPanelIntent) => void>>();

export function dispatchPanelIntent(
  agentId: string,
  payload: Omit<SessionPanelIntent, "intentSeq">,
): SessionPanelIntent {
  const intent: SessionPanelIntent = {
    ...payload,
    intentSeq: nextIntentSeq,
  };
  nextIntentSeq += 1;
  pendingIntents.set(agentId, { intent, consumed: false });

  const listeners = intentListeners.get(agentId);
  if (listeners) {
    for (const listener of [...listeners]) {
      try {
        listener(intent);
      } catch {
        // Isolate subscriber errors
      }
    }
  }
  return intent;
}

export function consumePendingPanelIntent(agentId: string): SessionPanelIntent | null {
  const entry = pendingIntents.get(agentId);
  if (!entry || entry.consumed) return null;
  entry.consumed = true;
  return entry.intent;
}

export function markPanelIntentConsumed(agentId: string, intentSeq: number): void {
  const entry = pendingIntents.get(agentId);
  if (entry && entry.intent.intentSeq <= intentSeq) {
    entry.consumed = true;
  }
}

export function subscribePanelIntent(
  agentId: string,
  listener: (intent: SessionPanelIntent) => void,
): () => void {
  let set = intentListeners.get(agentId);
  if (!set) {
    set = new Set();
    intentListeners.set(agentId, set);
  }
  set.add(listener);
  return () => {
    const current = intentListeners.get(agentId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) intentListeners.delete(agentId);
  };
}

export function clearAllPanelIntents(): void {
  pendingIntents.clear();
  intentListeners.clear();
}
