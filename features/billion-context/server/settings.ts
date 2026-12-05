import type { PluginServerContext } from "@getpaseo/plugin/server";
import { preferences } from "../shared/settings";
import { setPreferencesReader, readPreferences } from "./configuration";
import { serviceControl, serviceStatus, serviceStatusSubscription, type ServiceStatus } from "../shared/managed-contracts";
import { setServiceManager } from "./managed-context";
import { ManagedService, type ServiceManager } from "./managed-service";

export default function contributeSettings(server: PluginServerContext, manager: ServiceManager = new ManagedService()) {
  const settings = server.registerSettings(preferences);
  let closed = false;
  const activeSubscriptions = new Set<() => void>();
  const removeReader = setPreferencesReader(async () => {
    const state = await settings.read();
    if (state.status !== "ready") throw new Error("Billion Context 配置无效：" + state.error);
    return state.values;
  });
  const removeManager = setServiceManager(manager);
  server.handle(serviceStatus, async () => {
    if (closed) throw new Error("服务配置入口已停止");
    return manager.status();
  });
  server.handle(serviceStatusSubscription, (_input, context) => {
    if (closed) throw new Error("服务配置入口已停止");
    if (context.signal.aborted) return;
    return new Promise<void>((resolve, reject) => {
      let done = false;
      let receivedLive = false;
      let queue = Promise.resolve();
      const finish = (error?: unknown) => {
        if (done) return;
        done = true;
        activeSubscriptions.delete(closeSubscription);
        context.signal.removeEventListener("abort", onAbort);
        unsubscribe();
        if (error !== undefined) reject(error);
        else resolve();
      };
      const onAbort = () => finish();
      const closeSubscription = () => finish();
      const enqueue = (status: ServiceStatus) => {
        if (done || closed || context.signal.aborted) return;
        queue = queue.then(async () => {
          if (done || closed || context.signal.aborted) return;
          await context.push(status);
        }).catch((error) => {
          if (!done && !context.signal.aborted) finish(error);
        });
      };
      const unsubscribe = manager.subscribe((status) => {
        receivedLive = true;
        enqueue(status);
      });
      activeSubscriptions.add(closeSubscription);
      context.signal.addEventListener("abort", onAbort, { once: true });
      void manager.status().then((initial) => {
        if (!done && !closed && !context.signal.aborted && !receivedLive) enqueue(initial);
      }, (error) => {
        if (!done && !closed && !context.signal.aborted && !receivedLive) finish(error);
      });
    });
  });
  server.handle(serviceControl, async (input) => {
    if (closed) throw new Error("服务配置入口已停止");
    // Stopping an owned process must remain possible even when editable preferences are invalid.
    const command = input.action === "stop" ? "" : (await readPreferences()).biliCommand;
    if (closed) throw new Error("服务配置入口已停止");
    return manager.control(input.action, input.revision, command, input.confirmPortChange);
  });
  return async () => {
    if (closed) return;
    closed = true;
    for (const stopSubscription of [...activeSubscriptions]) stopSubscription();
    activeSubscriptions.clear();
    removeManager();
    removeReader();
    await manager.close();
  };
}
