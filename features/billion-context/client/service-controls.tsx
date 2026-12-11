import { useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useRpc, useSubscription, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { errorMessage } from "../shared/contracts";
import {
  serviceControl,
  serviceStatus,
  serviceStatusSubscription,
  type ServiceAction,
  type ServiceStatus,
} from "../shared/managed-contracts";
import { NONE } from "./format";
import { ActionButton, SectionCard, StatusBadge, type SemanticTone } from "./ui-primitives";

export const SERVICE_PHASE_LABELS: Record<ServiceStatus["phase"], string> = {
  unconfigured: "尚未分配端口",
  running: "运行中",
  stopped: "已手动停止",
  error: "服务未就绪",
  conflict: "端口或进程身份冲突",
};

export const SERVICE_ACTION_TITLES: Record<Exclude<ServiceAction, "start">, string> = {
  stop: "停止服务",
  restart: "重启服务",
  rotate: "强制更换端口",
};

export function phaseTone(phase: ServiceStatus["phase"] | undefined): SemanticTone {
  if (phase === "running") return "success";
  if (phase === "error" || phase === "conflict") return "danger";
  if (phase === "stopped") return "warning";
  return "neutral";
}

function actionResultMessage(action: ServiceAction): string {
  if (action === "rotate") {
    return "端口已更换。旧 Pi 会话仍使用旧地址，请在空闲时重新打开；本功能不会中断并重开对话。";
  }
  if (action === "stop") {
    return "服务已手动停止，不会自动拉起。启动新的 Pi 会话前请先启动服务。";
  }
  return "服务已就绪，总览页和新打开的 Pi 会话将使用此固定地址。";
}

function confirmHint(action: Exclude<ServiceAction, "start">): string {
  if (action === "rotate") {
    return "将停止已验证的托管进程并分配新端口。旧 Pi 仍持有旧地址，需要在空闲时重新打开；正在运行的请求可能失败。不会替你中断或重开会话。";
  }
  if (action === "stop") {
    return "停止后会影响使用此服务的 Pi 请求，且不会自动重启。插件关闭或重载本身不会停止服务。";
  }
  return "将停止并在原端口重启已验证的托管进程，期间使用此服务的 Pi 请求可能失败。";
}

type Confirmation = { action: Exclude<ServiceAction, "start">; revision: string };

export interface ManagedServiceController {
  status: ServiceStatus | null;
  subscriptionStatus: "connecting" | "live" | "closed" | "error";
  subscriptionError: unknown;
  busy: boolean;
  error: string;
  refreshError: string;
  message: string;
  confirmation: Confirmation | null;
  refresh(): Promise<void>;
  reconnect(): void;
  start(): Promise<void>;
  requestConfirm(action: Exclude<ServiceAction, "start">): void;
  cancelConfirm(): void;
  confirm(): Promise<void>;
}

export function useManagedService(
  onStatusChange?: (status: ServiceStatus) => void,
): ManagedServiceController {
  const read = useRpc(serviceStatus);
  const control = useRpc(serviceControl);
  const api = useRef({ read, control, onStatusChange });
  api.current = { read, control, onStatusChange };

  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [error, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const mounted = useRef(true);
  const sequence = useRef(0);
  const controlling = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sequence.current++;
    };
  }, []);

  const subscriptionInput = useMemo(
    () => (retryAttempt === 0 ? {} : { attempt: retryAttempt }),
    [retryAttempt],
  );

  const subscription = useSubscription(serviceStatusSubscription, subscriptionInput, (next) => {
    if (!mounted.current || controlling.current) return;
    sequence.current++;
    setStatus(next);
    setRefreshError("");
    setConfirmation((previous) => (previous && previous.revision !== next.revision ? null : previous));
    api.current.onStatusChange?.(next);
  });

  function reconnect() {
    setRefreshError("");
    setRetryAttempt((attempt) => attempt + 1);
  }

  async function refresh() {
    if (controlling.current) return;
    const request = ++sequence.current;
    try {
      const next = await api.current.read({});
      if (!mounted.current || request !== sequence.current) return;
      setStatus(next);
      setRefreshError("");
      setConfirmation((previous) => (previous && previous.revision !== next.revision ? null : previous));
      api.current.onStatusChange?.(next);
    } catch (failure) {
      if (mounted.current && request === sequence.current) {
        setRefreshError(errorMessage(failure));
      }
    }
  }

  async function run(action: ServiceAction, revision: string) {
    if (controlling.current) return;
    controlling.current = true;
    const request = ++sequence.current;
    setBusy(true);
    setError("");
    setMessage("");
    setConfirmation(null);
    try {
      const next = await api.current.control({
        action,
        revision,
        ...(action === "rotate" ? { confirmPortChange: true } : {}),
      });
      if (!mounted.current || request !== sequence.current) return;
      setStatus(next);
      setMessage(actionResultMessage(action));
      api.current.onStatusChange?.(next);
    } catch (failure) {
      if (mounted.current && request === sequence.current) {
        setError(errorMessage(failure));
      }
    } finally {
      controlling.current = false;
      if (mounted.current && request === sequence.current) {
        setBusy(false);
      }
    }
  }

  return {
    status,
    subscriptionStatus: subscription.status,
    subscriptionError: subscription.status === "error" ? subscription.error : undefined,
    busy,
    error,
    refreshError,
    message,
    confirmation,
    refresh,
    reconnect,
    async start() {
      if (status) await run("start", status.revision);
    },
    requestConfirm(action) {
      if (status) {
        setConfirmation({ action, revision: status.revision });
        setMessage("");
      }
    },
    cancelConfirm() {
      setConfirmation(null);
    },
    async confirm() {
      if (confirmation) await run(confirmation.action, confirmation.revision);
    },
  };
}

export interface SystemMetaOverlay {
  version?: string | null;
  commit?: string | null;
  diskVersion?: string | null;
  stale?: boolean;
  laneOrigin?: string | null;
  inFlight?: number;
  blindTunnelsTotal?: number;
}

function syncBadgeMeta(status: ManagedServiceController["subscriptionStatus"]): { label: string; tone: SemanticTone } {
  if (status === "live") return { label: "实时同步", tone: "success" };
  if (status === "connecting") return { label: "连接中", tone: "neutral" };
  return { label: "实时连接已断开", tone: "warning" };
}

function MetaItem({
  theme,
  label,
  value,
  sub,
  highlight = false,
  compact,
}: {
  theme: PluginSurfaceProps["theme"];
  label: string;
  value: string;
  sub?: string;
  highlight?: boolean;
  compact: boolean;
}) {
  return (
    <View
      style={{
        flexGrow: 1,
        flexBasis: compact ? "46%" : "22%",
        minWidth: compact ? 130 : 160,
        padding: 10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
        gap: 3,
      }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
      <Text
        selectable
        style={{
          color: highlight ? theme.colors.statusWarning : theme.colors.foreground,
          fontSize: 12,
          fontWeight: "600",
        }}
        numberOfLines={2}
      >
        {value}
      </Text>
      {sub ? (
        <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 11 }} numberOfLines={2}>
          {sub}
        </Text>
      ) : null}
    </View>
  );
}

export function ManagedServicePanel({
  theme,
  compact,
  controller,
  systemMeta,
}: {
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  controller: ManagedServiceController;
  systemMeta?: SystemMetaOverlay;
}) {
  const { status, busy, confirmation } = controller;
  const disabled = busy || !!status?.busy || !status;
  const subscriptionDisconnected = controller.subscriptionStatus === "error" || controller.subscriptionStatus === "closed";
  const syncBadge = syncBadgeMeta(controller.subscriptionStatus);

  const runningVersion = systemMeta?.version ?? status?.version ?? null;
  let versionText = NONE;
  if (runningVersion) {
    versionText = systemMeta?.commit ? `${runningVersion} (${systemMeta.commit})` : runningVersion;
  }
  const pidText = status?.pid ? `PID ${status.pid}` : "尚无已验证进程";
  const diskVersionText = systemMeta?.diskVersion ?? NONE;
  const inFlightText = systemMeta?.inFlight === undefined ? NONE : String(systemMeta.inFlight);
  const blindText = systemMeta?.blindTunnelsTotal === undefined ? NONE : String(systemMeta.blindTunnelsTotal);

  return (
    <SectionCard
      testID="billion-managed-service-panel"
      theme={theme}
      title="托管 Bili 服务与系统状态"
      subtitle="按宿主共享单个固定端口守护进程，重载或关闭插件不中断后台服务"
      trailing={
        <>
          <StatusBadge
            testID="billion-service-phase-badge"
            theme={theme}
            dot
            tone={phaseTone(status?.phase)}
            label={status ? `${SERVICE_PHASE_LABELS[status.phase]}${status.busy ? " · 处理中" : ""}` : "读取状态中…"}
          />
          <StatusBadge theme={theme} tone={syncBadge.tone} label={syncBadge.label} />
        </>
      }
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <MetaItem
          theme={theme}
          compact={compact}
          label="固定服务地址 / 运行实例"
          value={status?.origin ?? systemMeta?.laneOrigin ?? "首次启动时分配随机端口"}
          sub={status?.instanceId ? `实例 ${status.instanceId.slice(0, 12)}` : undefined}
        />
        <MetaItem
          theme={theme}
          compact={compact}
          label="进程与运行版本"
          value={`${pidText} · ${versionText}`}
          sub={status?.startedAt ? `启动 ${new Date(status.startedAt).toISOString()}` : undefined}
        />
        <MetaItem
          theme={theme}
          compact={compact}
          label="磁盘版本"
          value={diskVersionText}
          sub={systemMeta?.stale ? "已有更新版本，重启后生效" : "与运行版本同步"}
          highlight={Boolean(systemMeta?.stale)}
        />
        <MetaItem
          theme={theme}
          compact={compact}
          label="实时请求 / MITM 盲隧道"
          value={`进行中 ${inFlightText} · 盲隧道 ${blindText}`}
          sub={status && !status.enabled ? "当前子功能未启用" : undefined}
        />
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <ActionButton
          theme={theme}
          compact={compact}
          icon="Play"
          variant="primary"
          label="启动服务"
          disabled={disabled || !status?.enabled || status.phase === "running"}
          onPress={() => { void controller.start(); }}
        />
        <ActionButton
          theme={theme}
          compact={compact}
          icon="Square"
          variant="danger"
          label="停止服务"
          disabled={disabled || status?.phase === "unconfigured" || status?.phase === "stopped"}
          onPress={() => controller.requestConfirm("stop")}
        />
        <ActionButton
          theme={theme}
          compact={compact}
          icon="RotateCw"
          variant="secondary"
          label="重启服务"
          disabled={disabled || !status?.enabled || status?.phase === "unconfigured"}
          onPress={() => controller.requestConfirm("restart")}
        />
        <ActionButton
          theme={theme}
          compact={compact}
          icon="Shuffle"
          variant="secondary"
          label="强制更换端口"
          disabled={disabled || !status?.enabled || status?.phase === "unconfigured"}
          onPress={() => controller.requestConfirm("rotate")}
        />
        <ActionButton
          theme={theme}
          compact={compact}
          icon="RefreshCw"
          variant="ghost"
          label="刷新状态"
          disabled={busy}
          onPress={() => { void controller.refresh(); }}
        />
        {subscriptionDisconnected ? (
          <ActionButton
            theme={theme}
            compact={compact}
            icon="Wifi"
            variant="secondary"
            label="重连实时状态"
            disabled={busy}
            onPress={controller.reconnect}
          />
        ) : null}
      </View>

      {confirmation ? (
        <View
          testID="billion-service-confirmation"
          style={{
            padding: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.statusWarning,
            backgroundColor: theme.colors.surface0,
            gap: 10,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
            {`确认${SERVICE_ACTION_TITLES[confirmation.action]}`}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
            {confirmHint(confirmation.action)}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <ActionButton
              theme={theme}
              compact={compact}
              variant={confirmation.action === "stop" ? "danger" : "primary"}
              label={`确认${SERVICE_ACTION_TITLES[confirmation.action]}`}
              disabled={busy}
              onPress={() => { void controller.confirm(); }}
            />
            <ActionButton
              theme={theme}
              compact={compact}
              variant="secondary"
              label="取消服务操作"
              disabled={busy}
              onPress={controller.cancelConfirm}
            />
          </View>
        </View>
      ) : null}

      {status?.error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12, lineHeight: 18 }}>
          {status.error}
        </Text>
      ) : null}
      {controller.subscriptionStatus === "error" ? (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12, lineHeight: 18 }}>
          {`实时状态订阅失败：${errorMessage(controller.subscriptionError)}`}
        </Text>
      ) : null}
      {controller.subscriptionStatus === "closed" ? (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusWarning, fontSize: 12, lineHeight: 18 }}>
          实时状态订阅已断开，可点击「重连实时状态」或「刷新状态」手动探测。
        </Text>
      ) : null}
      {controller.refreshError ? (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12, lineHeight: 18 }}>
          {controller.refreshError}
        </Text>
      ) : null}
      {controller.error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12, lineHeight: 18 }}>
          {controller.error}
        </Text>
      ) : null}
      {controller.message ? (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
          {controller.message}
        </Text>
      ) : null}
    </SectionCard>
  );
}

/**
 * Rendered on the Settings screen ONLY when the feature is disabled or preferences are invalid
 * AND a managed background process is still running, errored, or conflicted.
 */
export function SettingsEscapeHatch({
  theme,
  preferencesInvalid = false,
}: Pick<PluginSurfaceProps, "theme"> & { preferencesInvalid?: boolean }) {
  const controller = useManagedService();
  const { status, busy, confirmation } = controller;

  const needsEscape = Boolean(
    status
    && (!status.enabled || preferencesInvalid)
    && (status.phase === "running" || status.phase === "error" || status.phase === "conflict"),
  );

  if (!needsEscape || !status) return null;

  const detail = [
    SERVICE_PHASE_LABELS[status.phase],
    status.origin ? `地址 ${status.origin}` : "",
    status.pid ? `PID ${status.pid}` : "",
  ].filter(Boolean).join(" · ");

  return (
    <SettingsSection testID="billion-settings-escape-hatch" title="后台托管服务应急停止">
      <View style={{ gap: 10 }}>
        <SettingsCard>
          <SettingsRow
            label={status.enabled ? "启动器配置异常，托管服务仍在后台" : "功能已关闭，后台托管服务仍在运行"}
            hint={`${detail}。正常启用态可在侧边栏「Billion Context」原生页面管理服务；当前可直接在此停止已验证的受管进程。`}
          />
          <SettingsAction
            label="停止后台托管服务"
            actionLabel="停止…"
            disabled={busy || status.busy}
            onPress={() => controller.requestConfirm("stop")}
          />
        </SettingsCard>

        {confirmation ? (
          <SettingsCard>
            <SettingsRow
              label="确认停止服务"
              hint={confirmHint("stop")}
            />
            <SettingsAction
              label="确认停止服务"
              actionLabel="确认停止"
              disabled={busy}
              onPress={() => { void controller.confirm(); }}
            />
            <SettingsAction
              label="取消服务操作"
              actionLabel="取消"
              disabled={busy}
              onPress={controller.cancelConfirm}
            />
          </SettingsCard>
        ) : null}

        {status.error ? (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
            {status.error}
          </Text>
        ) : null}
        {controller.error ? (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
            {controller.error}
          </Text>
        ) : null}
        {controller.message ? (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {controller.message}
          </Text>
        ) : null}
      </View>
    </SettingsSection>
  );
}
