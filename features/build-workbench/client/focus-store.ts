const pending = new Map<string, string>();
const listeners = new Map<string, Set<(runId: string) => void>>();

export function requestRunFocus(workspaceId: string, runId: string) {
  const active = listeners.get(workspaceId);
  if (active && active.size > 0) {
    pending.delete(workspaceId);
    for (const listener of [...active]) listener(runId);
    return;
  }
  pending.set(workspaceId, runId);
}

export function subscribeRunFocus(workspaceId: string, listener: (runId: string) => void) {
  let set = listeners.get(workspaceId);
  if (!set) {
    set = new Set();
    listeners.set(workspaceId, set);
  }
  set.add(listener);
  const queued = pending.get(workspaceId);
  if (queued) {
    pending.delete(workspaceId);
    listener(queued);
  }
  return () => {
    const current = listeners.get(workspaceId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listeners.delete(workspaceId);
  };
}

export function clearRunFocus() {
  pending.clear();
  listeners.clear();
}
