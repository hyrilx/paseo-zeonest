import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  refreshAgentStatsRpc,
  resetAgentStatsRpc,
  watchAgentStatsSubscription,
  type AgentStatsSnapshot,
} from "../shared/contracts";
import { getActiveRuntime, onRuntimeStop } from "./runtime";

export default function contributeRpc(server: PluginServerContext) {
  let closed = false;
  const activeSubscriptions = new Set<() => void>();

  const closeAllSubscriptions = () => {
    for (const closeSub of [...activeSubscriptions]) {
      closeSub();
    }
    activeSubscriptions.clear();
  };

  const stopListener = onRuntimeStop(closeAllSubscriptions);

  const ensureService = () => {
    if (closed) throw new Error("会话洞察 未启用或已停止。");
    return getActiveRuntime();
  };

  server.handle(refreshAgentStatsRpc, async (input, context) => {
    const service = ensureService();
    return service.refreshAgent(input.agentId, context?.paseo);
  });

  server.handle(resetAgentStatsRpc, async (input, context) => {
    const service = ensureService();
    return service.resetAgent(input.agentId, context?.paseo);
  });

  server.handle(watchAgentStatsSubscription, (input, context) => {
    const service = ensureService();
    if (context.signal.aborted) return;

    return new Promise<void>((resolve, reject) => {
      let done = false;
      let queue = Promise.resolve();
      let unsubscribe: (() => void) | null = null;

      const finish = (error?: unknown) => {
        if (done) return;
        done = true;
        activeSubscriptions.delete(closeSub);
        context.signal.removeEventListener("abort", onAbort);
        const stopSub = unsubscribe;
        unsubscribe = null;
        stopSub?.();
        if (error === undefined) resolve();
        else reject(error);
      };

      const onAbort = () => finish();
      const closeSub = () => finish();

      const enqueue = (snapshot: AgentStatsSnapshot) => {
        if (done || closed || context.signal.aborted) return;
        queue = queue
          .then(async () => {
            if (done || closed || context.signal.aborted) return;
            await context.push(snapshot);
          })
          .catch((error) => {
            if (!done && !context.signal.aborted) finish(error);
          });
      };

      activeSubscriptions.add(closeSub);
      context.signal.addEventListener("abort", onAbort, { once: true });
      try {
        unsubscribe = service.subscribeAgent(input.agentId, enqueue, context?.paseo);
      } catch (error) {
        finish(error);
      }
    });
  });

  return () => {
    if (closed) return;
    closed = true;
    stopListener();
    closeAllSubscriptions();
  };
}
