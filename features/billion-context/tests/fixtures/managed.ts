import type { EnableOptions, ServiceAlert, ServiceManager } from "../../server/managed-service";
import type { ServiceStatus } from "../../shared/managed-contracts";

export function fakeManager() {
  const calls: string[] = [];
  const listeners = new Set<(status: ServiceStatus) => void>();
  let failure: Error | undefined;
  let statusFailure: Error | undefined;
  let alertHandler: EnableOptions["onAlert"];
  const status: ServiceStatus = { enabled: false, busy: false, revision: "r1", phase: "running", origin: "http://127.0.0.1:42001", port: 42001, pid: 1000, instanceId: "owned", startedAt: 1700000000000, version: "test" };
  const emit = (next: Partial<ServiceStatus> = {}) => {
    Object.assign(status, next);
    for (const listener of [...listeners]) listener({ ...status });
  };
  const manager: ServiceManager = {
    async enable(command, _readCommand, options) {
      status.enabled = true;
      alertHandler = options?.onAlert;
      calls.push("enable:" + await command);
      emit();
      if (failure) {
        await alertHandler?.({ title: "Billion Context 托管服务异常", body: failure.message });
        throw failure;
      }
    },
    async disable() { calls.push("disable"); status.enabled = false; alertHandler = undefined; emit(); },
    async close() { calls.push("close"); status.enabled = false; alertHandler = undefined; listeners.clear(); },
    async ensure(command) {
      calls.push("ensure:" + command); if (failure) throw failure;
      return { origin: status.origin!, pid: status.pid!, instanceId: status.instanceId!, startedAt: status.startedAt!, version: status.version! };
    },
    async status() { if (statusFailure) throw statusFailure; return { ...status }; },
    async control(action) { calls.push(action); emit(); return { ...status }; },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return {
    manager,
    calls,
    status,
    listeners,
    emit,
    async triggerAlert(alert: ServiceAlert) { await alertHandler?.(alert); },
    fail(error?: Error) { failure = error; },
    failStatus(error?: Error) { statusFailure = error; },
  };
}
