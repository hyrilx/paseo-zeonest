import type { SessionStatsService } from "./service";

let activeService: SessionStatsService | null = null;
const stopListeners = new Set<() => void>();

export function mountRuntime(service: SessionStatsService): () => Promise<void> {
  activeService = service;
  let unmounted = false;
  return async () => {
    if (unmounted) return;
    unmounted = true;
    if (activeService === service) {
      activeService = null;
      for (const listener of [...stopListeners]) {
        try {
          listener();
        } catch {
          // Isolate subscriber teardown errors
        }
      }
    }
    await service.stop();
  };
}

export function getActiveRuntime(): SessionStatsService {
  if (!activeService || activeService.isDisposed()) {
    throw new Error("会话洞察 未启用或已停止。");
  }
  return activeService;
}

export function onRuntimeStop(listener: () => void): () => void {
  stopListeners.add(listener);
  return () => {
    stopListeners.delete(listener);
  };
}
