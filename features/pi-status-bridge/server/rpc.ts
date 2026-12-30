import type { PluginServerContext } from "@getpaseo/plugin/server";
import { expandStatus, listStatuses, reconnectSession, watchStatuses } from "../shared/contracts";
import { executeExpansion, executeReconnect } from "./actions";
import { runtime } from "./runtime";

const DEFAULT_PUSH_BATCH_MS = 50;

export default function contributeRpc(server: PluginServerContext, batchMs = DEFAULT_PUSH_BATCH_MS) {
  let closed = false;
  const activeSubscriptions = new Set<(error?: Error) => void>();

  const requireActive = () => {
    if (closed) throw new Error("Pi 状态桥接已停止");
    return runtime.requireActive();
  };

  server.handle(listStatuses, async () => {
    const active = requireActive();
    const prefState = await runtime.readPreferencesState();
    if (closed || !active.alive()) throw new Error("Pi 状态桥接已停止");
    return active.bridge.snapshot(prefState.values, { preferencesError: prefState.error });
  });

  server.handle(watchStatuses, (_input, context) => {
    const active = requireActive();
    if (context.signal.aborted) return;

    return new Promise<void>((resolve, reject) => {
      let done = false;
      let flushing = false;
      let dirty = false;
      let debounceTimer: ReturnType<typeof setTimeout> | undefined;
      let lastSerialized: string | undefined;
      let unsubBridge: (() => void) | undefined;
      let unsubPreferences: (() => void) | undefined;

      const onAbort = () => {
        finish();
      };

      function finish(error?: Error) {
        if (done) return;
        done = true;
        if (debounceTimer !== undefined) {
          clearTimeout(debounceTimer);
          debounceTimer = undefined;
        }
        activeSubscriptions.delete(finish);
        context.signal.removeEventListener("abort", onAbort);
        try {
          unsubBridge?.();
        } catch {}
        try {
          unsubPreferences?.();
        } catch {}
        unsubBridge = undefined;
        unsubPreferences = undefined;
        if (error) reject(error);
        else resolve();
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
          if (closed || !active.alive()) {
            finish(new Error("Pi 状态桥接已停止"));
            return;
          }
          const prefState = await runtime.readPreferencesState();
          if (done || context.signal.aborted) return;
          if (closed || !active.alive()) {
            finish(new Error("Pi 状态桥接已停止"));
            return;
          }
          const snapshot = active.bridge.snapshot(prefState.values, {
            preferencesError: prefState.error,
          });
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
        unsubBridge = active.bridge.subscribe(schedulePush, () => finish(new Error("Pi 状态桥接已停止")));
        unsubPreferences = runtime.subscribePreferences(schedulePush);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      void flush();
    });
  });

  server.handle(expandStatus, async (input, context) => {
    const active = requireActive();
    if (active.busy.has(input.agentId)) {
      throw new Error("正在处理此会话的状态操作，请稍候");
    }
    active.busy.add(input.agentId);
    try {
      return await executeExpansion(
        input,
        context,
        active,
        () => runtime.readPreferencesState(),
        () => !closed && active.alive(),
      );
    } finally {
      active.busy.delete(input.agentId);
    }
  });

  server.handle(reconnectSession, async (input, context) => {
    const active = requireActive();
    if (active.busy.has(input.agentId)) {
      throw new Error("正在处理此会话的状态操作，请稍候");
    }
    active.busy.add(input.agentId);
    try {
      return await executeReconnect(
        input,
        context,
        active,
        () => !closed && active.alive(),
      );
    } finally {
      active.busy.delete(input.agentId);
    }
  });

  return () => {
    closed = true;
    for (const stop of [...activeSubscriptions]) {
      stop(new Error("Pi 状态桥接已停止"));
    }
  };
}
