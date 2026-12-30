import type { PluginSettings, PluginSettingsState } from "@getpaseo/plugin/server";
import { DEFAULT_PREFERENCES, type Preferences, type preferencesSchema } from "../shared/settings";
import type { Bridge } from "./bridge";

export type PreferencesSnapshot =
  | { status: "ready"; values: Preferences; error: null }
  | { status: "invalid"; values: Preferences; error: string };

export interface ActiveRuntime {
  readonly generation: number;
  readonly bridge: Bridge;
  readonly busy: Set<string>;
  alive(): boolean;
}

type SettingsSource = Pick<PluginSettings<typeof preferencesSchema>, "read"> &
  Partial<Pick<PluginSettings<typeof preferencesSchema>, "subscribe">>;

function normalizeSettingsState(state: PluginSettingsState<typeof preferencesSchema>): PreferencesSnapshot {
  if (state.status === "ready") {
    return { status: "ready", values: state.values, error: null };
  }
  return {
    status: "invalid",
    values: DEFAULT_PREFERENCES,
    error: state.error,
  };
}

/**
 * Deep server runtime coordinator owning both the active bridge generation and
 * continuous-subscription preferences caching (invalidated across subscription gaps).
 */
export function createStatusBridgeRuntime() {
  let settingsSource: SettingsSource | undefined;
  let sourceGeneration = 0;
  let subscriptionGeneration = 0;
  let eventSeq = 0;
  let upstreamSubscribed = false;
  let detachUpstream: (() => void) | undefined;
  let cachedState: PreferencesSnapshot | undefined;
  const prefListeners = new Set<() => void>();

  let activeGeneration = 0;
  let active: ActiveRuntime | undefined;

  function emitPreferencesChange() {
    for (const listener of [...prefListeners]) {
      try {
        listener();
      } catch (error) {
        console.error("[pi-status-bridge] Preferences listener error", error);
      }
    }
  }

  function detachUpstreamSubscription() {
    subscriptionGeneration += 1;
    upstreamSubscribed = false;
    cachedState = undefined;
    if (detachUpstream) {
      const detach = detachUpstream;
      detachUpstream = undefined;
      try {
        detach();
      } catch {
        // Ignore teardown detach errors.
      }
    }
  }

  function attachUpstreamSubscription() {
    detachUpstreamSubscription();
    const subscribe = settingsSource?.subscribe;
    if (prefListeners.size === 0 || !subscribe) return;
    const currentSourceGen = sourceGeneration;
    const currentSubGen = ++subscriptionGeneration;
    upstreamSubscribed = true;
    const cleanup = subscribe((state) => {
      if (sourceGeneration !== currentSourceGen || subscriptionGeneration !== currentSubGen || !upstreamSubscribed) {
        return;
      }
      eventSeq += 1;
      cachedState = normalizeSettingsState(state);
      emitPreferencesChange();
    });
    detachUpstream = () => {
      void cleanup?.();
    };
  }

  function setSettingsSource(source: SettingsSource) {
    sourceGeneration += 1;
    eventSeq += 1;
    settingsSource = source;
    if (prefListeners.size > 0) {
      attachUpstreamSubscription();
    } else {
      detachUpstreamSubscription();
    }
    return () => {
      if (settingsSource === source) {
        sourceGeneration += 1;
        eventSeq += 1;
        settingsSource = undefined;
        detachUpstreamSubscription();
      }
    };
  }

  async function readPreferencesState(): Promise<PreferencesSnapshot> {
    if (!settingsSource) {
      throw new Error("Pi 状态桥接配置服务尚未就绪");
    }
    if (upstreamSubscribed && cachedState !== undefined) {
      return cachedState;
    }
    const currentSource = settingsSource;
    const currentSourceGen = sourceGeneration;
    const wasSubscribed = upstreamSubscribed;
    const currentSubGen = subscriptionGeneration;
    const seqBeforeRead = eventSeq;
    const raw = await currentSource.read();
    const normalized = normalizeSettingsState(raw);
    if (
      wasSubscribed &&
      upstreamSubscribed &&
      sourceGeneration === currentSourceGen &&
      subscriptionGeneration === currentSubGen
    ) {
      if (eventSeq === seqBeforeRead) {
        cachedState = normalized;
        return normalized;
      }
      if (cachedState !== undefined) {
        return cachedState;
      }
    }
    return normalized;
  }

  function subscribePreferences(listener: () => void): () => void {
    prefListeners.add(listener);
    if (prefListeners.size === 1) {
      attachUpstreamSubscription();
    }
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      prefListeners.delete(listener);
      if (prefListeners.size === 0) {
        detachUpstreamSubscription();
      }
    };
  }

  function activate(bridge: Bridge, aliveCheck: () => boolean) {
    if (active) {
      throw new Error("Pi 状态桥接已启动");
    }
    const generation = ++activeGeneration;
    const busy = new Set<string>();
    const entry: ActiveRuntime = {
      generation,
      bridge,
      busy,
      alive: () => active === entry && aliveCheck(),
    };
    active = entry;
    return () => {
      if (active === entry) {
        active = undefined;
        busy.clear();
      }
    };
  }

  function requireActive(): ActiveRuntime {
    if (!active || !active.alive()) {
      throw new Error("Pi 状态桥接未启用或已停止");
    }
    return active;
  }

  return {
    setSettingsSource,
    readPreferencesState,
    subscribePreferences,
    activate,
    requireActive,
  };
}

export type StatusBridgeRuntime = ReturnType<typeof createStatusBridgeRuntime>;

export const runtime: StatusBridgeRuntime = createStatusBridgeRuntime();
