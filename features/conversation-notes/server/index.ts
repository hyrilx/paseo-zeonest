import type { PluginServerContext } from "@getpaseo/plugin/server";
import { NoteStore } from "./store";

let active: NoteStore | undefined;
const stopListeners = new Set<() => void>();

export function activeStore() {
  if (!active) throw new Error("会话笔记未启用或已停止");
  return active;
}

export function onStoreStop(listener: () => void) {
  stopListeners.add(listener);
  return () => {
    stopListeners.delete(listener);
  };
}

export default function contribute(_server: PluginServerContext) {
  const store = new NoteStore();
  active = store;
  return () => {
    if (active === store) {
      active = undefined;
      for (const listener of [...stopListeners]) {
        try {
          listener();
        } catch {}
      }
    }
  };
}
