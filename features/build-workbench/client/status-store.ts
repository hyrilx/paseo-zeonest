import type { PluginClientContext, PluginSubscriptionHandle, PluginWorkspaceLayoutState } from "@getpaseo/plugin/client";
import type { WorkspaceRowBadgeTone } from "@getpaseo/plugin/client/ui";
import * as rpc from "../shared/contracts";
import type { ActionKind, ScopeStatusEntry, ScopeStatusLatest, WorkbenchScope } from "../shared/contracts";

export const SUCCESS_BADGE_TTL_MS = 30_000;

export type ExternalBadge = {
  kind: "active" | "failed" | "success";
  tone: WorkspaceRowBadgeTone;
  icon: string;
  label: string;
  accessibilityLabel: string;
  expiresAt?: number;
};

export type GlobalSidebarBadge = {
  kind: "active" | "failed" | "success";
  tone: "info" | "warning" | "danger" | "success";
  text: string;
  accessibilityLabel: string;
  expiresAt?: number;
};

function actionVerb(action?: ActionKind, operation?: "probe"): string {
  const kind = action ?? (operation === "probe" ? "probe" : "build");
  switch (kind) {
    case "sync":
    case "probe":
      return "同步";
    case "run":
      return "运行";
    case "clean":
      return "清理";
    default:
      return "构建";
  }
}

export function resolveScopeBadge(
  entry: ScopeStatusEntry | undefined,
  ackedRunId: string | undefined,
  now = Date.now(),
): ExternalBadge | null {
  if (!entry) return null;
  const totalActive = entry.runningCount + entry.queuedCount + entry.stoppingCount;
  if (totalActive > 0) {
    if (entry.stoppingCount > 0) {
      const label = totalActive > 1 ? `停止中 · ${totalActive}` : "停止中";
      return {
        kind: "active",
        tone: "warning",
        icon: "Square",
        label,
        accessibilityLabel: `工作台：构建 ${label}`,
      };
    }
    if (entry.runningCount > 0) {
      const verb = `${actionVerb(entry.latest?.action, entry.latest?.operation)}中`;
      const label = totalActive > 1 ? `${verb} · ${totalActive}` : verb;
      return {
        kind: "active",
        tone: "info",
        icon: "Hammer",
        label,
        accessibilityLabel: `工作台：构建 ${label}`,
      };
    }
    const label = totalActive > 1 ? `排队中 · ${totalActive}` : "排队中";
    return {
      kind: "active",
      tone: "muted",
      icon: "Clock",
      label,
      accessibilityLabel: `工作台：构建 ${label}`,
    };
  }

  const latest = entry.latest;
  if (!latest) return null;
  if (ackedRunId && ackedRunId === latest.id) return null;

  if (latest.status === "failed" || latest.status === "interrupted") {
    const verb = actionVerb(latest.action, latest.operation);
    const label = latest.status === "interrupted" ? `${verb}中断` : `${verb}失败`;
    return {
      kind: "failed",
      tone: "danger",
      icon: "CircleAlert",
      label,
      accessibilityLabel: `工作台：构建 ${label}：${latest.targetName}`,
    };
  }

  if (latest.status === "success") {
    const endedAt = latest.endedAt ?? latest.createdAt;
    const expiresAt = endedAt + SUCCESS_BADGE_TTL_MS;
    if (now >= expiresAt) return null;
    const verb = actionVerb(latest.action, latest.operation);
    const label = `${verb}成功`;
    return {
      kind: "success",
      tone: "success",
      icon: "CircleCheck",
      label,
      accessibilityLabel: `工作台：构建 ${label}：${latest.targetName}`,
      expiresAt,
    };
  }

  return null;
}

export function resolveGlobalSidebarBadge(
  scopes: readonly ScopeStatusEntry[],
  ackedByRoot: ReadonlyMap<string, string>,
  now = Date.now(),
): GlobalSidebarBadge | null {
  let activeTotal = 0;
  let stoppingTotal = 0;
  let failedCount = 0;
  let earliestSuccessExpiry: number | undefined;

  for (const scope of scopes) {
    const active = scope.runningCount + scope.queuedCount + scope.stoppingCount;
    activeTotal += active;
    stoppingTotal += scope.stoppingCount;
    if (active > 0) continue;
    const badge = resolveScopeBadge(scope, ackedByRoot.get(scope.root), now);
    if (!badge) continue;
    if (badge.kind === "failed") {
      failedCount++;
    } else if (badge.kind === "success" && badge.expiresAt !== undefined) {
      earliestSuccessExpiry = earliestSuccessExpiry === undefined
        ? badge.expiresAt
        : Math.min(earliestSuccessExpiry, badge.expiresAt);
    }
  }

  if (activeTotal > 0) {
    return {
      kind: "active",
      tone: stoppingTotal > 0 && stoppingTotal === activeTotal ? "warning" : "info",
      text: String(activeTotal),
      accessibilityLabel: `工作台：构建（${activeTotal} 个任务进行中）`,
    };
  }
  if (failedCount > 0) {
    return {
      kind: "failed",
      tone: "danger",
      text: failedCount > 1 ? String(failedCount) : "!",
      accessibilityLabel: `工作台：构建（${failedCount} 项构建失败）`,
    };
  }
  if (earliestSuccessExpiry !== undefined) {
    return {
      kind: "success",
      tone: "success",
      text: "✓",
      accessibilityLabel: "工作台：构建（最近构建成功）",
      expiresAt: earliestSuccessExpiry,
    };
  }
  return null;
}

export type StatusStoreSnapshot = {
  scopes: readonly ScopeStatusEntry[];
  ackedByRoot: ReadonlyMap<string, string>;
  tick: number;
};

type MountedScopeRef = {
  workspaceId?: string;
  directory?: string;
  tabId?: string;
  visible: boolean;
};

function matchesMountedScope(entry: ScopeStatusEntry, mounted: MountedScopeRef): boolean {
  if (!mounted.visible) return false;
  if (mounted.directory && entry.root === mounted.directory) return true;
  if (mounted.workspaceId && entry.workspaceIds.includes(mounted.workspaceId)) return true;
  return false;
}

function isTabVisibleInLayout(state: PluginWorkspaceLayoutState | undefined, tabId: string): boolean {
  if (!state) return true;
  // Empty layout state indicates a minimal test stub or unavailable workspace layout; default to visible.
  if (state.panes.length === 0 && state.tabs.length === 0 && !state.focusedTabId) return true;
  if (state.focusedTabId === tabId) return true;
  return state.panes.some((pane) => pane.activeTabId === tabId);
}

export interface BuildStatusStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): StatusStoreSnapshot;
  findScope(workspaceId: string, directory?: string): ScopeStatusEntry | undefined;
  mountScope(scope: WorkbenchScope, tabId?: string): () => void;
  acknowledgeScope(scope: WorkbenchScope, runId?: string): void;
  dispose(): void;
}

const activeStores = new Set<BuildStatusStore>();

export function mountActiveWorkbenchScope(scope: WorkbenchScope, tabId?: string): () => void {
  const cleanups: Array<() => void> = [];
  for (const store of activeStores) cleanups.push(store.mountScope(scope, tabId));
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}

export function acknowledgeActiveWorkbenchScope(scope: WorkbenchScope, runId?: string): void {
  for (const store of activeStores) store.acknowledgeScope(scope, runId);
}

export function createBuildStatusStore(
  client: Pick<PluginClientContext, "subscribe"> & Partial<Pick<PluginClientContext, "workspaceLayout">>,
  now: () => number = () => Date.now(),
): BuildStatusStore {
  let disposed = false;
  let scopes: ScopeStatusEntry[] = [];
  let ackedByRoot = new Map<string, string>();
  let tick = 0;
  let snapshot: StatusStoreSnapshot = { scopes, ackedByRoot, tick };
  const mountedScopes = new Set<MountedScopeRef>();
  const listeners = new Set<() => void>();
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let handle: PluginSubscriptionHandle | undefined;

  const clearExpiry = () => {
    if (expiryTimer !== undefined) {
      clearTimeout(expiryTimer);
      expiryTimer = undefined;
    }
  };

  const emit = () => {
    if (disposed) return;
    tick += 1;
    snapshot = { scopes, ackedByRoot: new Map(ackedByRoot), tick };
    scheduleExpiry();
    for (const listener of [...listeners]) {
      try { listener(); } catch { /* Isolate subscriber errors */ }
    }
  };

  const scheduleExpiry = () => {
    clearExpiry();
    if (disposed) return;
    const current = now();
    let earliest: number | undefined;
    for (const entry of scopes) {
      const badge = resolveScopeBadge(entry, ackedByRoot.get(entry.root), current);
      if (badge?.expiresAt !== undefined && badge.expiresAt > current) {
        earliest = earliest === undefined ? badge.expiresAt : Math.min(earliest, badge.expiresAt);
      }
    }
    if (earliest === undefined) return;
    const delay = Math.max(20, earliest - current + 25);
    expiryTimer = setTimeout(() => {
      expiryTimer = undefined;
      emit();
    }, delay);
  };

  const acknowledgeMountedTerminals = (nextScopes: readonly ScopeStatusEntry[]): boolean => {
    let changed = false;
    for (const entry of nextScopes) {
      const latest: ScopeStatusLatest | undefined = entry.latest;
      if (!latest || rpc.live(latest.status)) continue;
      for (const mounted of mountedScopes) {
        if (matchesMountedScope(entry, mounted)) {
          if (ackedByRoot.get(entry.root) !== latest.id) {
            ackedByRoot.set(entry.root, latest.id);
            changed = true;
          }
          break;
        }
      }
    }
    return changed;
  };

  if (typeof client.subscribe === "function") {
    try {
      handle = client.subscribe(rpc.watchStatus, {}, (event) => {
        if (disposed) return;
        scopes = event.scopes;
        // Clear stale acknowledgements if a newer run superseded them, and auto-ack terminals for currently visible panels.
        for (const entry of scopes) {
          const acked = ackedByRoot.get(entry.root);
          if (acked && entry.latest && entry.latest.id !== acked) {
            ackedByRoot.delete(entry.root);
          }
        }
        acknowledgeMountedTerminals(scopes);
        emit();
      });
    } catch {
      // Degrade gracefully when subscription transport is unavailable.
    }
  }

  const store: BuildStatusStore = {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot() {
      return snapshot;
    },
    findScope(workspaceId: string, directory?: string) {
      return scopes.find((entry) =>
        entry.workspaceIds.includes(workspaceId) || (directory !== undefined && entry.root === directory),
      );
    },
    mountScope(scope: WorkbenchScope, tabId?: string) {
      let unsubLayout: (() => void) | undefined;
      const ref: MountedScopeRef = {
        workspaceId: scope.workspaceId,
        directory: scope.directory,
        tabId,
        visible: true,
      };
      if (tabId && scope.workspaceId && typeof client.workspaceLayout === "function") {
        try {
          const layout = client.workspaceLayout(scope.workspaceId);
          if (typeof layout?.get === "function") {
            ref.visible = isTabVisibleInLayout(layout.get(), tabId);
          }
          if (typeof layout?.subscribe === "function") {
            unsubLayout = layout.subscribe(() => {
              if (disposed) return;
              const nextVisible = isTabVisibleInLayout(layout.get(), tabId);
              if (nextVisible === ref.visible) return;
              ref.visible = nextVisible;
              if (nextVisible && acknowledgeMountedTerminals(scopes)) emit();
            });
          }
        } catch {
          // Fallback to visible=true when workspace layout is unavailable.
        }
      }
      mountedScopes.add(ref);
      if (ref.visible && acknowledgeMountedTerminals(scopes)) emit();
      return () => {
        mountedScopes.delete(ref);
        try { unsubLayout?.(); } catch { /* Ignore cleanup error */ }
      };
    },
    acknowledgeScope(scope: WorkbenchScope, runId?: string) {
      const probe: MountedScopeRef = { workspaceId: scope.workspaceId, directory: scope.directory, visible: true };
      let changed = false;
      for (const entry of scopes) {
        if (!matchesMountedScope(entry, probe)) continue;
        const targetRunId = runId ?? (entry.latest && !rpc.live(entry.latest.status) ? entry.latest.id : undefined);
        if (targetRunId && ackedByRoot.get(entry.root) !== targetRunId) {
          ackedByRoot.set(entry.root, targetRunId);
          changed = true;
        }
      }
      if (changed) emit();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      activeStores.delete(store);
      clearExpiry();
      listeners.clear();
      mountedScopes.clear();
      try { handle?.(); } catch { /* Ignore cleanup error */ }
      handle = undefined;
    },
  };

  activeStores.add(store);
  return store;
}
