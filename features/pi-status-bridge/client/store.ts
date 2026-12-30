import { useSyncExternalStore } from "react";
import type {
  BridgeSnapshot,
  BridgeWarning,
  DiscoveredKey,
  EntryKind,
  HiddenStatusSummary,
  WarningCode,
  WidgetPlacement,
} from "../shared/contracts";

export interface DisplayEntry {
  readonly id: string;
  readonly agentId: string;
  readonly workspaceId: string;
  readonly kind: EntryKind;
  readonly key: string;
  readonly text: string;
  readonly placement?: WidgetPlacement;
  readonly updatedAt: number;
  readonly command: string | null;
  readonly pinned: boolean;
}

export interface HiddenEntry extends HiddenStatusSummary {
  readonly id: string;
}

export interface WarningEntry {
  readonly id: string;
  readonly warningId: string;
  readonly agentId: string;
  readonly workspaceId: string;
  readonly code: WarningCode;
  readonly key: string | null;
  readonly text: string;
}

export interface UndoHideNotice {
  readonly key: string;
  readonly hiddenAt: number;
}

export interface ConnectionState {
  readonly status: "idle" | "connecting" | "live" | "error" | "stopped";
  readonly error: string | null;
}

export interface StatusStoreSnapshot {
  readonly entries: readonly DisplayEntry[];
  readonly hiddenEntries: readonly HiddenEntry[];
  readonly warnings: readonly WarningEntry[];
  readonly discoveredKeys: readonly DiscoveredKey[];
  readonly undoHideByAgent: Readonly<Record<string, UndoHideNotice>>;
  readonly connection: ConnectionState;
}

export function statusId(agentId: string, key: string, kind: EntryKind = "status"): string {
  return JSON.stringify([agentId, kind, key]);
}

export function warningEntryId(agentId: string, warningId: string): string {
  return JSON.stringify([agentId, "warning", warningId]);
}

function mergeFirstSeenOrder<T extends { readonly id: string }>(
  previous: readonly T[],
  next: readonly T[],
): readonly T[] {
  const remaining = new Map(next.map((item) => [item.id, item]));
  const ordered: T[] = [];
  for (const item of previous) {
    const updated = remaining.get(item.id);
    if (updated) {
      ordered.push(updated);
      remaining.delete(item.id);
    }
  }
  return [...ordered, ...remaining.values()];
}

export function createStatusStore() {
  let state: StatusStoreSnapshot = {
    entries: [],
    hiddenEntries: [],
    warnings: [],
    discoveredKeys: [],
    undoHideByAgent: {},
    connection: { status: "connecting", error: null },
  };
  const listeners = new Set<() => void>();

  function emit(next: StatusStoreSnapshot) {
    state = next;
    for (const listener of [...listeners]) {
      listener();
    }
  }

  function pruneUndoNotices(
    currentUndo: Readonly<Record<string, UndoHideNotice>>,
    hiddenEntries: readonly HiddenEntry[],
  ): Readonly<Record<string, UndoHideNotice>> {
    const keys = Object.keys(currentUndo);
    if (keys.length === 0) return currentUndo;
    const hiddenByAgent = new Map<string, Set<string>>();
    for (const item of hiddenEntries) {
      let set = hiddenByAgent.get(item.agentId);
      if (!set) {
        set = new Set<string>();
        hiddenByAgent.set(item.agentId, set);
      }
      set.add(item.key);
    }
    let changed = false;
    const next: Record<string, UndoHideNotice> = {};
    for (const agentId of keys) {
      const notice = currentUndo[agentId]!;
      if (hiddenByAgent.get(agentId)?.has(notice.key)) {
        next[agentId] = notice;
      } else {
        changed = true;
      }
    }
    return changed ? next : currentUndo;
  }

  return {
    get: (): StatusStoreSnapshot => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setConnecting() {
      if (state.connection.status === "connecting" && state.connection.error === null) return;
      emit({
        ...state,
        connection: { status: "connecting", error: null },
      });
    },
    apply(snapshot: BridgeSnapshot) {
      const nextEntries = mergeFirstSeenOrder(
        state.entries,
        snapshot.statuses.map((status) => ({
          ...status,
          id: statusId(status.agentId, status.key, status.kind),
        })),
      );
      const nextHidden = mergeFirstSeenOrder(
        state.hiddenEntries,
        snapshot.hiddenStatuses.map((hidden) => ({
          ...hidden,
          id: statusId(hidden.agentId, hidden.key, hidden.kind),
        })),
      );
      const nextWarnings = mergeFirstSeenOrder(
        state.warnings,
        snapshot.warnings.map((warning: BridgeWarning) => ({
          id: warningEntryId(warning.agentId, warning.id),
          warningId: warning.id,
          agentId: warning.agentId,
          workspaceId: warning.workspaceId,
          code: warning.code,
          key: warning.key,
          text: warning.message,
        })),
      );
      emit({
        entries: nextEntries,
        hiddenEntries: nextHidden,
        warnings: nextWarnings,
        discoveredKeys: snapshot.discoveredKeys,
        undoHideByAgent: pruneUndoNotices(state.undoHideByAgent, nextHidden),
        connection: { status: "live", error: null },
      });
    },
    fail(message: string, terminal = false) {
      const agents = new Map<string, string>();
      for (const entry of state.entries) agents.set(entry.agentId, entry.workspaceId);
      for (const hidden of state.hiddenEntries) agents.set(hidden.agentId, hidden.workspaceId);
      for (const warning of state.warnings) agents.set(warning.agentId, warning.workspaceId);

      const nextWarnings: WarningEntry[] = [...agents].map(([agentId, workspaceId]) => ({
        id: warningEntryId(agentId, "subscription"),
        warningId: "subscription",
        agentId,
        workspaceId,
        code: "subscription_error",
        key: null,
        text: message,
      }));

      emit({
        entries: [],
        hiddenEntries: [],
        warnings: nextWarnings,
        discoveredKeys: state.discoveredKeys,
        undoHideByAgent: {},
        connection: { status: terminal ? "stopped" : "error", error: message },
      });
    },
    recordUndoHide(agentId: string, key: string) {
      emit({
        ...state,
        undoHideByAgent: {
          ...state.undoHideByAgent,
          [agentId]: { key, hiddenAt: Date.now() },
        },
      });
    },
    clearUndoHide(agentId: string, key?: string) {
      const existing = state.undoHideByAgent[agentId];
      if (!existing) return;
      if (key !== undefined && existing.key !== key) return;
      const next = { ...state.undoHideByAgent };
      delete next[agentId];
      emit({ ...state, undoHideByAgent: next });
    },
    clear() {
      emit({
        entries: [],
        hiddenEntries: [],
        warnings: [],
        discoveredKeys: [],
        undoHideByAgent: {},
        connection: { status: "stopped", error: null },
      });
    },
  };
}

export type StatusStore = ReturnType<typeof createStatusStore>;

// Shared feature-local connection bridge so Settings screen can expose manual reconnect even before any session reports.
export interface ClientConnectionBridge {
  readonly status: ConnectionState["status"];
  readonly error: string | null;
  readonly retry: (() => void) | null;
}

const IDLE_CONNECTION: ClientConnectionBridge = { status: "idle", error: null, retry: null };
let activeConnection: ClientConnectionBridge = IDLE_CONNECTION;
let activeOwner: object | undefined;
const connectionListeners = new Set<() => void>();

function notifyConnectionListeners() {
  for (const listener of [...connectionListeners]) {
    listener();
  }
}

export function publishClientConnection(owner: object, next: ClientConnectionBridge) {
  activeOwner = owner;
  if (
    activeConnection.status === next.status &&
    activeConnection.error === next.error &&
    activeConnection.retry === next.retry
  ) {
    return;
  }
  activeConnection = next;
  notifyConnectionListeners();
}

export function clearClientConnection(owner: object) {
  if (activeOwner !== owner) return;
  activeOwner = undefined;
  activeConnection = IDLE_CONNECTION;
  notifyConnectionListeners();
}

export function getClientConnectionSnapshot(): ClientConnectionBridge {
  return activeConnection;
}

export function subscribeClientConnection(listener: () => void) {
  connectionListeners.add(listener);
  return () => {
    connectionListeners.delete(listener);
  };
}

export function useClientConnection(): ClientConnectionBridge {
  return useSyncExternalStore(
    subscribeClientConnection,
    getClientConnectionSnapshot,
    getClientConnectionSnapshot,
  );
}
