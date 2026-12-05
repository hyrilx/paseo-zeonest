import type {
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
  PluginSubscriptionHandle,
} from "@getpaseo/plugin/client";
import type { ComponentType } from "react";
import { expandStatus, watchStatuses, type BridgeSnapshot } from "../shared/contracts";
import { errorMessage, pillLabel } from "../shared/text";
import { createStatusStore } from "./store";
import { StatusDetails } from "./details";
import type { StatusScope } from "./details";

export interface StatusClientOptions {
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  maxReconnectAttempts?: number;
}

const DEFAULT_RECONNECT_BASE_MS = 1000;
const DEFAULT_RECONNECT_MAX_MS = 30000;
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 8;

function isTerminalSubscriptionError(error: unknown): boolean {
  if (!error) return false;
  return /未启用|已停止|plugin stopped|invalid event/i.test(errorMessage(error));
}

function safeReleaseHandle(handle: PluginSubscriptionHandle | undefined) {
  if (!handle) return;
  try {
    const released = typeof handle.release === "function" ? handle.release() : handle();
    if (released && typeof (released as Promise<void>).catch === "function") {
      void (released as Promise<void>).catch(() => {});
    }
  } catch {
    // Ignore teardown release errors.
  }
}

// One live subscription per installation, not per pill or per open popover. Updates preserve native registrations.
export function startStatusClient(client: PluginClientContext, options: StatusClientOptions = {}) {
  const reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
  const maxReconnectAttempts = options.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS;

  const source = createStatusStore();
  const pills = new Map<string, { registration: PluginButtonRegistration; Content: ComponentType<PluginButtonContentProps>; label: string; warning: boolean; workspaceId: string }>();
  let stopped = false;
  let nextId = 0;
  let reported = false;
  let generation = 0;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let activeController: AbortController | undefined;
  let activeHandle: PluginSubscriptionHandle | undefined;

  function clearReconnectTimer() {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  }

  function releaseActiveSubscription() {
    generation++;
    const controller = activeController;
    const handle = activeHandle;
    activeController = undefined;
    activeHandle = undefined;
    if (controller && !controller.signal.aborted) {
      controller.abort();
    }
    safeReleaseHandle(handle);
  }

  function reconcile() {
    const groups = new Map<string, { scope: StatusScope; count: number; warnings: number; label: string; title: string }>();
    for (const entry of source.get()) {
      if (entry.pinned && !entry.warning) {
        groups.set(entry.id, { scope: { agentId: entry.agentId, workspaceId: entry.workspaceId, entryId: entry.id },
          count: 1, warnings: 0, label: pillLabel(entry.key, entry.text), title: entry.key });
        continue;
      }
      const id = JSON.stringify([entry.agentId]);
      let group = groups.get(id);
      if (!group) {
        group = { scope: { agentId: entry.agentId, workspaceId: entry.workspaceId }, count: 0, warnings: 0, label: "", title: "Pi 状态" };
        groups.set(id, group);
      }
      if (entry.warning) group.warnings++; else group.count++;
    }
    for (const group of groups.values()) if (!group.scope.entryId) {
      group.label = group.count ? `Pi 状态 · ${group.count}` : "Pi 状态";
      if (group.warnings) group.label += ` · ${group.warnings} 异常`;
      group.title = group.label;
    }
    for (const [id, pill] of pills) if (!groups.has(id)) { pill.registration.remove(); pills.delete(id); }
    for (const [id, group] of groups) {
      const { scope, label, title } = group;
      const warning = group.warnings > 0;
      const icon = warning ? "TriangleAlert" : "Activity";
      let existing = pills.get(id);
      if (existing && existing.workspaceId !== scope.workspaceId) { existing.registration.remove(); pills.delete(id); existing = undefined; }
      if (existing) {
        if (existing.label !== label || existing.warning !== warning) {
          existing.registration.update({ label, title, icon });
          existing.label = label; existing.warning = warning;
        }
        continue;
      }
      const Content = (props: PluginButtonContentProps) => <StatusDetails {...props} source={source} scope={scope}
        expand={(status) => client.rpc(expandStatus, { agentId: status.agentId, key: status.key, command: status.command! })} />;
      const registration = client.addComposerPill({
        id: `pi-status-bridge-${++nextId}`, agentId: scope.agentId, workspaceId: scope.workspaceId,
        button: { title, label, icon, behavior: { kind: "popover", Content } },
      });
      pills.set(id, { registration, Content, label, warning, workspaceId: scope.workspaceId });
    }
  }

  function handleSubscriptionEnded(error: unknown, expectedGeneration: number) {
    if (stopped || expectedGeneration !== generation) return;
    releaseActiveSubscription();
    const message = error !== undefined
      ? "无法订阅 Pi 状态，旧状态已隐藏：" + errorMessage(error)
      : "Pi 状态订阅已关闭，旧状态已隐藏。";
    source.fail(message);
    reconcile();
    if (!reported) {
      console.error("[pi-status-bridge]", message);
      reported = true;
    }
    if (isTerminalSubscriptionError(error)) return;
    if (reconnectAttempt >= maxReconnectAttempts) return;
    const delayMs = Math.min(reconnectMaxMs, reconnectBaseMs * 2 ** reconnectAttempt);
    reconnectAttempt++;
    clearReconnectTimer();
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      if (!stopped) connect();
    }, delayMs);
  }

  function connect() {
    if (stopped) return;
    clearReconnectTimer();
    releaseActiveSubscription();
    const currentGeneration = generation;
    const controller = new AbortController();
    activeController = controller;
    try {
      const handle = client.subscribe(
        watchStatuses,
        {},
        (snapshot: BridgeSnapshot) => {
          if (stopped || currentGeneration !== generation) return;
          reconnectAttempt = 0;
          reported = false;
          source.apply(snapshot);
          reconcile();
        },
        {
          signal: controller.signal,
          onClosed(closed) {
            handleSubscriptionEnded(closed.error, currentGeneration);
          },
        },
      );
      if (stopped || currentGeneration !== generation) {
        void handle.ready?.catch(() => {});
        safeReleaseHandle(handle);
        return;
      }
      activeHandle = handle;
      void handle.ready?.catch((error: unknown) => {
        handleSubscriptionEnded(error, currentGeneration);
      });
    } catch (error) {
      handleSubscriptionEnded(error, currentGeneration);
    }
  }

  connect();

  return () => {
    if (stopped) return;
    stopped = true;
    clearReconnectTimer();
    releaseActiveSubscription();
    for (const pill of pills.values()) pill.registration.remove();
    pills.clear();
    source.clear();
  };
}
