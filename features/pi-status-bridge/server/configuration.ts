import type { Preferences } from "../shared/settings";

type PreferencesSubscriber = (listener: () => void) => () => void;
interface PreferencesSource {
  read: () => Promise<Preferences>;
  subscribe?: PreferencesSubscriber;
}

let source: PreferencesSource | undefined;
const listeners = new Set<() => void>();
let detachUpstream: (() => void) | undefined;

function emitChange() {
  for (const listener of [...listeners]) {
    try { listener(); } catch (error) { console.error("[pi-status-bridge] Preferences listener error", error); }
  }
}

function syncUpstream() {
  if (detachUpstream) {
    const detach = detachUpstream;
    detachUpstream = undefined;
    detach();
  }
  if (listeners.size > 0 && source?.subscribe) {
    detachUpstream = source.subscribe(emitChange);
  }
}

export function setPreferencesReader(read: () => Promise<Preferences>, subscribe?: PreferencesSubscriber) {
  const current: PreferencesSource = { read, subscribe };
  source = current;
  syncUpstream();
  return () => {
    if (source === current) {
      source = undefined;
      syncUpstream();
    }
  };
}

export function readPreferences(): Promise<Preferences> {
  if (!source) return Promise.reject(new Error("Pi 状态桥接配置服务尚未就绪"));
  return source.read();
}

export function subscribePreferences(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) syncUpstream();
  return () => {
    if (!listeners.delete(listener)) return;
    if (listeners.size === 0) syncUpstream();
  };
}
