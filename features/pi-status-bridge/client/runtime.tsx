import type {
  PluginButtonContentProps,
  PluginButtonIcon,
  PluginButtonIconProps,
  PluginButtonRegistration,
  PluginClientContext,
  PluginSubscriptionHandle,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ComponentType } from "react";
import {
  expandStatus,
  reconnectSession,
  watchStatuses,
  type BridgeSnapshot,
} from "../shared/contracts";
import { SETTINGS_SCREEN_ID } from "../shared/protocol";
import { errorMessage, pillLabel, truncateCodepoints } from "../shared/text";
import { StatusDetails, type StatusScope } from "./details";
import {
  clearClientConnection,
  createStatusStore,
  publishClientConnection,
  type DisplayEntry,
} from "./store";

export interface StatusClientOptions {
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  maxReconnectAttempts?: number;
}

const DEFAULT_RECONNECT_BASE_MS = 1_000;
const DEFAULT_RECONNECT_MAX_MS = 30_000;
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 8;

type PillIconTone = "default" | "warning" | "muted";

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

const iconCache = new Map<string, PluginButtonIcon>();

function pillIcon(name: string, tone: PillIconTone): PluginButtonIcon {
  if (tone === "default") return name;
  const cacheKey = `${name}:${tone}`;
  const cached = iconCache.get(cacheKey);
  if (cached) return cached;
  const TintedIcon = ({ size, theme }: PluginButtonIconProps) => {
    const color =
      tone === "warning" ? theme.colors.statusWarning : theme.colors.foregroundMuted;
    return <Icon name={name} size={size} color={color} />;
  };
  iconCache.set(cacheKey, TintedIcon);
  return TintedIcon;
}

interface PillGroup {
  scope: StatusScope;
  count: number;
  warnings: number;
  hiddenCount: number;
  label: string;
  title: string;
  iconName: string;
  iconTone: PillIconTone;
}

// One live subscription per installation, not per pill or per open popover. Updates preserve native registrations.
export function startStatusClient(client: PluginClientContext, options: StatusClientOptions = {}) {
  const reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
  const maxReconnectAttempts = options.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS;

  const owner = {};
  const source = createStatusStore();
  const pills = new Map<
    string,
    {
      registration: PluginButtonRegistration;
      Content: ComponentType<PluginButtonContentProps>;
      label: string;
      title: string;
      iconKey: string;
      workspaceId: string;
    }
  >();

  let stopped = false;
  let nextId = 0;
  let reported = false;
  let generation = 0;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let activeController: AbortController | undefined;
  let activeHandle: PluginSubscriptionHandle | undefined;

  const openSettings =
    typeof client.openSettings === "function"
      ? () => client.openSettings(SETTINGS_SCREEN_ID)
      : undefined;

  function syncConnectionBridge() {
    if (stopped) return;
    const conn = source.get().connection;
    publishClientConnection(owner, {
      status: conn.status,
      error: conn.error,
      retry: conn.status === "stopped" ? null : retrySubscription,
    });
  }

  function clearReconnectTimer() {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  }

  function releaseActiveSubscription() {
    generation += 1;
    const controller = activeController;
    const handle = activeHandle;
    activeController = undefined;
    activeHandle = undefined;
    if (controller && !controller.signal.aborted) {
      controller.abort();
    }
    safeReleaseHandle(handle);
  }

  function ensureSummaryGroup(
    groups: Map<string, PillGroup>,
    agentId: string,
    workspaceId: string,
  ): PillGroup {
    const id = JSON.stringify([agentId]);
    let group = groups.get(id);
    if (!group) {
      group = {
        scope: { agentId, workspaceId },
        count: 0,
        warnings: 0,
        hiddenCount: 0,
        label: "",
        title: "Pi 状态",
        iconName: "Activity",
        iconTone: "default",
      };
      groups.set(id, group);
    }
    return group;
  }

  function reconcile() {
    const snapshot = source.get();
    const groups = new Map<string, PillGroup>();

    for (const entry of snapshot.entries) {
      if (entry.pinned) {
        const prefix = entry.kind === "widget" ? "Pi 小组件" : "Pi 状态";
        groups.set(entry.id, {
          scope: { agentId: entry.agentId, workspaceId: entry.workspaceId, entryId: entry.id },
          count: 1,
          warnings: 0,
          hiddenCount: 0,
          label: pillLabel(entry.key, entry.text),
          title: `${prefix} · ${truncateCodepoints(entry.key, 28)}`,
          iconName: entry.kind === "widget" ? "LayoutList" : "Activity",
          iconTone: "default",
        });
        continue;
      }
      const group = ensureSummaryGroup(groups, entry.agentId, entry.workspaceId);
      group.count += 1;
    }

    for (const warning of snapshot.warnings) {
      const group = ensureSummaryGroup(groups, warning.agentId, warning.workspaceId);
      group.warnings += 1;
    }

    for (const hidden of snapshot.hiddenEntries) {
      const group = ensureSummaryGroup(groups, hidden.agentId, hidden.workspaceId);
      group.hiddenCount += 1;
    }

    for (const group of groups.values()) {
      if (group.scope.entryId) continue;
      if (group.count > 0 || group.warnings > 0) {
        group.label = group.count > 0 ? `Pi 状态 · ${group.count}` : "Pi 状态";
        if (group.warnings > 0) group.label += ` · ${group.warnings} 异常`;
        group.iconName = group.warnings > 0 ? "TriangleAlert" : "Activity";
        group.iconTone = group.warnings > 0 ? "warning" : "default";

        // Keep pill.title concise: Paseo renders it both as desktop hover tooltip and compact sheet title.
        const parts: string[] = [];
        if (group.count > 0) parts.push(`${group.count} 项显示`);
        if (group.warnings > 0) parts.push(`${group.warnings} 项异常`);
        if (group.hiddenCount > 0) parts.push(`${group.hiddenCount} 项已隐藏`);
        group.title = parts.length > 0 ? `Pi 状态（${parts.join(" · ")}）` : "Pi 状态";
      } else if (group.hiddenCount > 0) {
        // Keep a muted session anchor while hidden items remain active so Undo and Unhide stay reachable.
        group.label = `Pi 状态 · ${group.hiddenCount} 已隐藏`;
        group.title = `Pi 状态（已隐藏 ${group.hiddenCount} 项）`;
        group.iconName = "EyeOff";
        group.iconTone = "muted";
      }
    }

    for (const [id, pill] of pills) {
      if (!groups.has(id)) {
        pill.registration.remove();
        pills.delete(id);
      }
    }

    for (const [id, group] of groups) {
      const { scope, label, title, iconName, iconTone } = group;
      const iconKey = `${iconName}:${iconTone}`;
      const icon = pillIcon(iconName, iconTone);
      let existing = pills.get(id);
      if (existing && existing.workspaceId !== scope.workspaceId) {
        existing.registration.remove();
        pills.delete(id);
        existing = undefined;
      }
      if (existing) {
        if (existing.label !== label || existing.title !== title || existing.iconKey !== iconKey) {
          existing.registration.update({ label, title, icon });
          existing.label = label;
          existing.title = title;
          existing.iconKey = iconKey;
        }
        continue;
      }

      const Content = (props: PluginButtonContentProps) => (
        <StatusDetails
          {...props}
          source={source}
          scope={scope}
          expand={(entry: DisplayEntry) =>
            client.rpc(expandStatus, {
              agentId: entry.agentId,
              key: entry.key,
              command: entry.command!,
              kind: entry.kind,
            })
          }
          reconnect={() =>
            client.rpc(reconnectSession, {
              agentId: scope.agentId,
              workspaceId: scope.workspaceId,
            })
          }
          retrySubscription={retrySubscription}
          openSettings={openSettings}
        />
      );
      const registration = client.addComposerPill({
        id: `pi-status-bridge-${++nextId}`,
        agentId: scope.agentId,
        workspaceId: scope.workspaceId,
        button: {
          title,
          label,
          icon,
          behavior: { kind: "popover", Content },
        },
      });
      pills.set(id, {
        registration,
        Content,
        label,
        title,
        iconKey,
        workspaceId: scope.workspaceId,
      });
    }
  }

  function handleSubscriptionEnded(error: unknown, expectedGeneration: number) {
    if (stopped || expectedGeneration !== generation) return;
    releaseActiveSubscription();
    const terminal = isTerminalSubscriptionError(error);
    const message =
      error !== undefined
        ? `无法订阅 Pi 状态，旧状态已隐藏：${errorMessage(error)}`
        : "Pi 状态订阅已关闭，旧状态已隐藏。";
    source.fail(message, terminal);
    reconcile();
    syncConnectionBridge();
    if (!reported) {
      console.error("[pi-status-bridge]", message);
      reported = true;
    }
    if (terminal) return;
    if (reconnectAttempt >= maxReconnectAttempts) return;
    const delayMs = Math.min(reconnectMaxMs, reconnectBaseMs * 2 ** reconnectAttempt);
    reconnectAttempt += 1;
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
    source.setConnecting();
    syncConnectionBridge();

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
          syncConnectionBridge();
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

  function retrySubscription() {
    if (stopped) return;
    clearReconnectTimer();
    reconnectAttempt = 0;
    reported = false;
    connect();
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
    clearClientConnection(owner);
  };
}
