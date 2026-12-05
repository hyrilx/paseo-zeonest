import type { PluginServerContext } from "@getpaseo/plugin/server";
import { expandStatus, listStatuses, watchStatuses } from "../shared/contracts";
import { activeBridge } from "./activation";
import { readPreferences, subscribePreferences } from "./configuration";
import { executeExpansion } from "./actions";

const DEFAULT_PUSH_BATCH_MS = 50;

export default function contribute(server: PluginServerContext, batchMs = DEFAULT_PUSH_BATCH_MS) {
  let closed = false;
  const activeSubscriptions = new Set<(error?: Error) => void>();
  const current = () => {
    if (closed) throw new Error("Pi 状态桥接已停止");
    return activeBridge();
  };
  server.handle(listStatuses, async () => {
    const runtime = current();
    const preferences = await readPreferences();
    if (closed || !runtime.alive()) throw new Error("Pi 状态桥接已停止");
    return runtime.bridge.snapshot(preferences);
  });
  server.handle(watchStatuses, (_input, context) => {
    const runtime = current();
    if (context.signal.aborted) return;
    return new Promise<void>((resolve, reject) => {
      let done = false;
      let flushing = false;
      let dirty = false;
      let debounceTimer: ReturnType<typeof setTimeout> | undefined;
      let lastSerialized: string | undefined;
      let unsubBridge: (() => void) | undefined;
      let unsubPreferences: (() => void) | undefined;

      const onAbort = () => { finish(); };

      function finish(error?: Error) {
        if (done) return;
        done = true;
        if (debounceTimer !== undefined) {
          clearTimeout(debounceTimer);
          debounceTimer = undefined;
        }
        activeSubscriptions.delete(finish);
        context.signal.removeEventListener("abort", onAbort);
        try { unsubBridge?.(); } catch {}
        try { unsubPreferences?.(); } catch {}
        unsubBridge = undefined;
        unsubPreferences = undefined;
        if (error) reject(error); else resolve();
      }

      function schedulePush() {
        if (done || context.signal.aborted) return;
        if (flushing) {
          dirty = true;
          return;
        }
        if (debounceTimer !== undefined) return;
        if (batchMs <= 0) {
          void flush();
          return;
        }
        debounceTimer = setTimeout(() => {
          debounceTimer = undefined;
          void flush();
        }, batchMs);
      }

      async function flush() {
        if (done || context.signal.aborted) return;
        flushing = true;
        dirty = false;
        try {
          if (closed || !runtime.alive()) {
            finish(new Error("Pi 状态桥接已停止"));
            return;
          }
          const preferences = await readPreferences();
          if (done || context.signal.aborted) return;
          if (closed || !runtime.alive()) {
            finish(new Error("Pi 状态桥接已停止"));
            return;
          }
          const snapshot = runtime.bridge.snapshot(preferences);
          const serialized = JSON.stringify(snapshot);
          if (serialized !== lastSerialized) {
            await context.push(snapshot);
            if (done || context.signal.aborted) return;
            lastSerialized = serialized;
          }
        } catch (error) {
          if (done || context.signal.aborted) return;
          finish(error instanceof Error ? error : new Error(String(error)));
          return;
        } finally {
          flushing = false;
        }
        if (!done && !context.signal.aborted && dirty) {
          dirty = false;
          schedulePush();
        }
      }

      activeSubscriptions.add(finish);
      context.signal.addEventListener("abort", onAbort, { once: true });
      try {
        unsubBridge = runtime.bridge.subscribe(schedulePush, () => finish(new Error("Pi 状态桥接已停止")));
        unsubPreferences = subscribePreferences(schedulePush);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      void flush();
    });
  });
  server.handle(expandStatus, async (input, context) => {
    const runtime = current();
    if (runtime.busy.has(input.agentId)) throw new Error("正在处理此会话的展开操作");
    runtime.busy.add(input.agentId);
    try {
      return await executeExpansion(input, context, runtime.bridge, await readPreferences(), () => !closed && runtime.alive());
    } finally { runtime.busy.delete(input.agentId); }
  });
  return () => {
    closed = true;
    for (const stop of [...activeSubscriptions]) stop(new Error("Pi 状态桥接已停止"));
  };
}
