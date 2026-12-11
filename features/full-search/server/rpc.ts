import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  getConversationMatchesRpc,
  getIndexStatusRpc,
  indexStatusSubscription,
  searchConversationsRpc,
  triggerReindexRpc,
  type IndexStatus,
} from "../shared/contracts";
import { getActiveRuntime } from "./runtime";

export default function contributeRpc(server: PluginServerContext) {
  let closed = false;
  const activeSubscriptions = new Set<() => void>();

  const ensureService = () => {
    if (closed) throw new Error("完整搜索 未启用或已停止。");
    return getActiveRuntime();
  };

  server.handle(searchConversationsRpc, (input, context) => {
    const service = ensureService();
    if (context?.paseo) service.attachPaseo(context.paseo);
    return service.search(input);
  });

  server.handle(getConversationMatchesRpc, (input, context) => {
    const service = ensureService();
    if (context?.paseo) service.attachPaseo(context.paseo);
    return service.getConversationMatches(input);
  });

  server.handle(getIndexStatusRpc, (_input, context) => {
    const service = ensureService();
    if (context?.paseo) service.attachPaseo(context.paseo);
    return service.getStatus();
  });

  server.handle(triggerReindexRpc, (input, context) => {
    const service = ensureService();
    if (context?.paseo) service.attachPaseo(context.paseo);
    void service.startSync(input.mode).catch(() => {});
    return service.getStatus();
  });

  server.handle(indexStatusSubscription, (_input, context) => {
    const service = ensureService();
    if (context?.paseo) service.attachPaseo(context.paseo);
    if (context.signal.aborted) return;

    return new Promise<void>((resolve, reject) => {
      let done = false;
      let queue = Promise.resolve();
      const finish = (error?: unknown) => {
        if (done) return;
        done = true;
        activeSubscriptions.delete(closeSub);
        context.signal.removeEventListener("abort", onAbort);
        unsubscribe();
        if (error !== undefined) reject(error);
        else resolve();
      };
      const onAbort = () => finish();
      const closeSub = () => finish();

      const enqueue = (status: IndexStatus) => {
        if (done || closed || context.signal.aborted) return;
        queue = queue
          .then(async () => {
            if (done || closed || context.signal.aborted) return;
            await context.push(status);
          })
          .catch((error) => {
            if (!done && !context.signal.aborted) finish(error);
          });
      };

      const unsubscribe = service.subscribeStatus((status) => {
        enqueue(status);
      });
      activeSubscriptions.add(closeSub);
      context.signal.addEventListener("abort", onAbort, { once: true });
      enqueue(service.getStatus());
    });
  });

  return () => {
    if (closed) return;
    closed = true;
    for (const closeSub of [...activeSubscriptions]) closeSub();
    activeSubscriptions.clear();
  };
}
