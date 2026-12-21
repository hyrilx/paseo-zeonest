import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRpc, useSettings, useSubscription } from "@getpaseo/plugin/client";
import {
  createEmptySnapshot,
  refreshAgentStatsRpc,
  resetAgentStatsRpc,
  watchAgentStatsSubscription,
  type AgentStatsSnapshot,
} from "../shared/contracts";
import { preferences, preferencesSchema, type Preferences } from "../shared/settings";

const DEFAULT_PREFERENCES: Preferences = preferencesSchema.parse({});

// Coordinates resubscription across all mounted surfaces (pill, popover, side panel) for the same agentId.
const resubscribeListeners = new Map<string, Set<() => void>>();

function subscribeResubscribe(agentId: string, listener: () => void): () => void {
  let set = resubscribeListeners.get(agentId);
  if (!set) {
    set = new Set();
    resubscribeListeners.set(agentId, set);
  }
  set.add(listener);
  return () => {
    const current = resubscribeListeners.get(agentId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) resubscribeListeners.delete(agentId);
  };
}

function broadcastResubscribe(agentId: string): void {
  const set = resubscribeListeners.get(agentId);
  if (!set) return;
  for (const listener of [...set]) {
    try {
      listener();
    } catch {
      // Isolate individual listener errors
    }
  }
}

export interface UseAgentStatsResult {
  snapshot: AgentStatsSnapshot;
  subscriptionStatus: "connecting" | "live" | "closed" | "error";
  busy: boolean;
  actionError: string | null;
  /** Client-local elapsed milliseconds since the latest snapshot arrived (immune to daemon/client clock skew). */
  localDeltaMs: number;
  refresh(): Promise<void>;
  reset(): Promise<void>;
  resubscribe(): void;
}

export function useAgentStats(agentId: string): UseAgentStatsResult {
  const [nonce, setNonce] = useState(0);
  const [snapshot, setSnapshot] = useState<AgentStatsSnapshot>(() => createEmptySnapshot(agentId, "loading"));
  const [receivedAtMs, setReceivedAtMs] = useState<number>(() => Date.now());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const activeAgentRef = useRef(agentId);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (activeAgentRef.current !== agentId) {
      activeAgentRef.current = agentId;
      setSnapshot(createEmptySnapshot(agentId, "loading"));
      setActionError(null);
      setNonce(0);
      const now = Date.now();
      setReceivedAtMs(now);
      setNowMs(now);
    }
  }, [agentId]);

  useEffect(
    () =>
      subscribeResubscribe(agentId, () => {
        if (!mountedRef.current) return;
        setActionError(null);
        setSnapshot(createEmptySnapshot(agentId, "loading"));
        const now = Date.now();
        setReceivedAtMs(now);
        setNowMs(now);
        setNonce((prev) => prev + 1);
      }),
    [agentId],
  );

  const input = useMemo(() => ({ agentId, nonce }), [agentId, nonce]);
  const sub = useSubscription(watchAgentStatsSubscription, input, (event) => {
    if (!mountedRef.current || activeAgentRef.current !== agentId) return;
    const now = Date.now();
    setSnapshot(event);
    setReceivedAtMs(now);
    setNowMs(now);
  });

  const invokeRefresh = useRpc(refreshAgentStatsRpc);
  const invokeReset = useRpc(resetAgentStatsRpc);

  const effectiveSnapshot = useMemo<AgentStatsSnapshot>(() => {
    if (sub.status === "error") {
      return {
        ...snapshot,
        status: "error",
        warning: sub.error.message || "统计连接已断开，请点击重试。",
      };
    }
    if (sub.status === "closed") {
      return {
        ...snapshot,
        status: "error",
        warning: "统计订阅已结束，请点击重试。",
      };
    }
    if (sub.status === "connecting" && snapshot.status === "ready") {
      return {
        ...snapshot,
        status: "loading",
        livePhase: { kind: "idle", label: "空闲", detail: null, startedAt: null, elapsedMs: 0 },
      };
    }
    return snapshot;
  }, [snapshot, sub]);

  const isPhaseRunning =
    sub.status === "live" &&
    effectiveSnapshot.status === "ready" &&
    effectiveSnapshot.livePhase.kind !== "idle" &&
    effectiveSnapshot.livePhase.kind !== "error" &&
    effectiveSnapshot.livePhase.startedAt !== null;

  useEffect(() => {
    if (!isPhaseRunning) return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      if (mountedRef.current) setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [isPhaseRunning]);

  const resubscribe = useCallback(() => {
    broadcastResubscribe(agentId);
  }, [agentId]);

  const refresh = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const next = await invokeRefresh({ agentId });
      if (mountedRef.current && activeAgentRef.current === agentId) {
        const now = Date.now();
        setSnapshot(next);
        setReceivedAtMs(now);
        setNowMs(now);
      }
      if (sub.status === "error" || sub.status === "closed") {
        broadcastResubscribe(agentId);
      }
    } catch (error) {
      if (mountedRef.current) {
        setActionError(error instanceof Error ? error.message : "刷新失败");
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [agentId, busy, invokeRefresh, sub.status]);

  const reset = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const next = await invokeReset({ agentId });
      if (mountedRef.current && activeAgentRef.current === agentId) {
        const now = Date.now();
        setSnapshot(next);
        setReceivedAtMs(now);
        setNowMs(now);
      }
    } catch (error) {
      if (mountedRef.current) {
        setActionError(error instanceof Error ? error.message : "清空实测记录失败");
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [agentId, busy, invokeReset]);

  const localDeltaMs = isPhaseRunning ? Math.max(0, nowMs - receivedAtMs) : 0;

  return {
    snapshot: effectiveSnapshot,
    subscriptionStatus: sub.status,
    busy,
    actionError,
    localDeltaMs,
    refresh,
    reset,
    resubscribe,
  };
}

export interface UseSessionStatsPreferencesResult {
  values: Preferences;
  /** True once host settings have resolved to `ready` at least once. */
  resolved: boolean;
  error: string | null;
  reload(): Promise<void>;
}

export function useSessionStatsPreferences(): UseSessionStatsPreferencesResult {
  const state = useSettings(preferences);
  const lastValidRef = useRef<Preferences>(DEFAULT_PREFERENCES);
  const resolvedRef = useRef(false);

  if (state.status === "ready") {
    lastValidRef.current = state.values;
    resolvedRef.current = true;
  }

  let error: string | null = null;
  if (state.status === "error" || state.status === "invalid") {
    error = state.error || "配置读取失败";
  }

  return {
    values: state.status === "ready" ? state.values : lastValidRef.current,
    resolved: state.status === "ready" || resolvedRef.current,
    error,
    reload: state.reload,
  };
}
