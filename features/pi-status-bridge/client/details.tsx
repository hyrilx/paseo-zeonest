import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { useSettings, type PluginButtonContentProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, copyText } from "@getpaseo/plugin/client/ui";
import {
  applyQuickHide,
  applyQuickPin,
  applyQuickUnhide,
  applyQuickUnpin,
  preferences,
  type Preferences,
} from "../shared/settings";
import { errorMessage, formatRelativeTime } from "../shared/text";
import type { DisplayEntry, StatusStore, WarningEntry } from "./store";

export interface StatusScope {
  agentId: string;
  workspaceId: string;
  entryId?: string;
}

type Props = PluginButtonContentProps & {
  source: StatusStore;
  scope: StatusScope;
  expand(entry: DisplayEntry): Promise<{ message: string }>;
  reconnect(): Promise<{ message: string }>;
  retrySubscription(): void;
  openSettings?(): void;
};

const MULTILINE_COLLAPSE_THRESHOLD = 8;
const COPY_FEEDBACK_MS = 1_800;
const CLOCK_TICK_MS = 15_000;

function countLines(text: string): number {
  return text.split("\n").length;
}

function previewLines(text: string, limit: number): string {
  return text.split("\n").slice(0, limit).join("\n");
}

export function StatusDetails({
  source,
  scope,
  expand,
  reconnect,
  retrySubscription,
  openSettings,
  close,
  theme,
  layout,
}: Props) {
  const snapshot = useSyncExternalStore(source.subscribe, source.get, source.get);
  const settings = useSettings(preferences);

  const entries = snapshot.entries.filter(
    (entry) =>
      entry.agentId === scope.agentId &&
      entry.workspaceId === scope.workspaceId &&
      (scope.entryId ? entry.id === scope.entryId : !entry.pinned),
  );
  const warnings = scope.entryId
    ? []
    : snapshot.warnings.filter(
        (warning) => warning.agentId === scope.agentId && warning.workspaceId === scope.workspaceId,
      );
  const hiddenEntries = snapshot.hiddenEntries.filter(
    (entry) => entry.agentId === scope.agentId && entry.workspaceId === scope.workspaceId,
  );
  const undoHide = snapshot.undoHideByAgent[scope.agentId] ?? null;

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [expandedTextIds, setExpandedTextIds] = useState<ReadonlySet<string>>(() => new Set());
  const [hiddenDrawerOpen, setHiddenDrawerOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyErrors, setCopyErrors] = useState<Readonly<Record<string, string>>>({});
  const [busyAction, setBusyAction] = useState<{ id: string; kind: "expand" | "reconnect" } | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ id: string; message: string; error: boolean } | null>(null);
  const [mutatingSettings, setMutatingSettings] = useState(false);
  const [settingsFeedback, setSettingsFeedback] = useState<{ message: string; error: boolean } | null>(null);

  const actionLockRef = useRef(false);
  const settingsLockRef = useRef(false);
  const mountedRef = useRef(true);
  const copyTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    mountedRef.current = true;
    const tick = setInterval(() => {
      if (mountedRef.current) setNowMs(Date.now());
    }, CLOCK_TICK_MS);
    return () => {
      mountedRef.current = false;
      clearInterval(tick);
      for (const timer of copyTimersRef.current.values()) clearTimeout(timer);
      copyTimersRef.current.clear();
    };
  }, []);

  const colors = theme.colors;
  const padX = layout.compact ? 16 : 14;
  const compactButtonHeight = layout.compact ? 44 : 30;
  const iconButtonSize = layout.compact ? 44 : 28;
  const settingsReady = settings?.status === "ready" && !settings.saving && !mutatingSettings;

  function toggleExpandedText(id: string) {
    setExpandedTextIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleCopy(entry: { id: string; text: string }) {
    const existingTimer = copyTimersRef.current.get(entry.id);
    if (existingTimer) clearTimeout(existingTimer);
    setCopyErrors((current) => {
      if (!(entry.id in current)) return current;
      const next = { ...current };
      delete next[entry.id];
      return next;
    });
    try {
      await copyText(entry.text);
      if (!mountedRef.current) return;
      setCopiedId(entry.id);
      const timer = setTimeout(() => {
        copyTimersRef.current.delete(entry.id);
        if (mountedRef.current) {
          setCopiedId((current) => (current === entry.id ? null : current));
        }
      }, COPY_FEEDBACK_MS);
      copyTimersRef.current.set(entry.id, timer);
    } catch (failure) {
      if (!mountedRef.current) return;
      setCopyErrors((current) => ({ ...current, [entry.id]: errorMessage(failure) }));
    }
  }

  async function runSerializedAction(
    id: string,
    kind: "expand" | "reconnect",
    action: () => Promise<{ message: string }>,
  ) {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setBusyAction({ id, kind });
    setActionFeedback(null);
    try {
      const result = await action();
      if (mountedRef.current) {
        setActionFeedback({ id, message: result.message, error: false });
      }
    } catch (failure) {
      if (mountedRef.current) {
        setActionFeedback({ id, message: errorMessage(failure), error: true });
      }
    } finally {
      actionLockRef.current = false;
      if (mountedRef.current) setBusyAction(null);
    }
  }

  async function mutatePreferences(
    transform: (current: Preferences) => Preferences,
    callbacks?: { onCommitted?: () => void; onMountedSuccess?: () => void },
  ) {
    if (!settings || settings.status !== "ready" || settings.saving || settingsLockRef.current) {
      return;
    }
    let nextValues: Preferences;
    try {
      nextValues = transform(settings.values);
    } catch (failure) {
      setSettingsFeedback({ message: errorMessage(failure), error: true });
      return;
    }
    settingsLockRef.current = true;
    setMutatingSettings(true);
    setSettingsFeedback(null);
    try {
      const ok = await settings.save(nextValues, settings.revision);
      // Shared store side effects (like recording cross-popover Undo) must still run even if the
      // subscription update already unmounted a pinned pill before save() resolved.
      if (ok && source.get().connection.status !== "stopped") {
        callbacks?.onCommitted?.();
      }
      if (!mountedRef.current) return;
      if (ok) {
        callbacks?.onMountedSuccess?.();
      } else {
        setSettingsFeedback({
          message: settings.saveError || "配置已被其他客户端更新，正在重新读取，请重试。",
          error: true,
        });
        void settings.reload();
      }
    } catch (failure) {
      if (mountedRef.current) {
        setSettingsFeedback({ message: errorMessage(failure), error: true });
      }
    } finally {
      settingsLockRef.current = false;
      if (mountedRef.current) setMutatingSettings(false);
    }
  }

  function handlePinToggle(entry: DisplayEntry) {
    if (entry.pinned) {
      void mutatePreferences((current) => applyQuickUnpin(current, entry.key), {
        onMountedSuccess: () => {
          if (scope.entryId) close();
        },
      });
    } else {
      void mutatePreferences((current) => applyQuickPin(current, entry.key));
    }
  }

  function handleHide(entry: DisplayEntry) {
    void mutatePreferences((current) => applyQuickHide(current, entry.key), {
      onCommitted: () => {
        source.recordUndoHide(scope.agentId, entry.key);
      },
      onMountedSuccess: () => {
        if (scope.entryId) close();
      },
    });
  }

  function handleUnhide(key: string) {
    void mutatePreferences((current) => applyQuickUnhide(current, key), {
      onCommitted: () => {
        source.clearUndoHide(scope.agentId, key);
      },
    });
  }

  function handleOpenSettings() {
    if (!openSettings) return;
    close();
    openSettings();
  }

  const statusCount = entries.filter((entry) => entry.kind === "status").length;
  const widgetCount = entries.filter((entry) => entry.kind === "widget").length;
  const subtitleParts: string[] = [];
  if (scope.entryId) {
    subtitleParts.push("单独常驻");
    if (entries[0]?.kind === "widget") subtitleParts.push("小组件");
  } else {
    if (statusCount > 0) subtitleParts.push(`${statusCount} 项状态`);
    if (widgetCount > 0) subtitleParts.push(`${widgetCount} 项小组件`);
    if (warnings.length > 0) subtitleParts.push(`${warnings.length} 项异常`);
    if (statusCount === 0 && widgetCount === 0 && warnings.length === 0 && hiddenEntries.length > 0) {
      subtitleParts.push(`${hiddenEntries.length} 项已隐藏`);
    }
  }

  const headerIconName =
    warnings.length > 0
      ? "TriangleAlert"
      : entries.length === 0 && hiddenEntries.length > 0
        ? "EyeOff"
        : scope.entryId
          ? "Pin"
          : "Activity";
  const headerIconColor =
    warnings.length > 0
      ? colors.statusWarning
      : entries.length === 0 && hiddenEntries.length > 0
        ? colors.foregroundMuted
        : colors.accent;

  function renderWarningAction(warning: WarningEntry) {
    if (warning.code === "channel_unconnected" || warning.code === "channel_disconnected") {
      const running = busyAction?.id === warning.id && busyAction.kind === "reconnect";
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="空闲时重连 Pi 会话"
          disabled={busyAction !== null}
          onPress={() => {
            void runSerializedAction(warning.id, "reconnect", reconnect);
          }}
          style={({ pressed }) => ({
            alignSelf: "flex-start",
            minHeight: compactButtonHeight,
            paddingHorizontal: 10,
            borderRadius: 7,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: pressed ? colors.surface2 : colors.surface0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            opacity: busyAction !== null ? 0.5 : 1,
          })}
        >
          <Icon name="RefreshCw" size={13} color={colors.accent} />
          <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "500" }}>
            {running ? "正在重连…" : "空闲时重连会话"}
          </Text>
        </Pressable>
      );
    }

    if (warning.code === "subscription_error") {
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="重新连接 Pi 状态订阅"
          onPress={retrySubscription}
          style={({ pressed }) => ({
            alignSelf: "flex-start",
            minHeight: compactButtonHeight,
            paddingHorizontal: 10,
            borderRadius: 7,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: pressed ? colors.surface2 : colors.surface0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          })}
        >
          <Icon name="RefreshCw" size={13} color={colors.accent} />
          <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "500" }}>重新连接订阅</Text>
        </Pressable>
      );
    }

    if (warning.code === "preferences_invalid" && openSettings) {
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开配置修复无效设置"
          onPress={handleOpenSettings}
          style={({ pressed }) => ({
            alignSelf: "flex-start",
            minHeight: compactButtonHeight,
            paddingHorizontal: 10,
            borderRadius: 7,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: pressed ? colors.surface2 : colors.surface0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          })}
        >
          <Icon name="Settings" size={13} color={colors.accent} />
          <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "500" }}>打开配置修复</Text>
        </Pressable>
      );
    }

    return null;
  }

  // Paseo 0.20+ popovers provide a raw bounded canvas (maxWidth 420, maxHeight 440 on desktop; 80% sheet on compact).
  // Keep root and ScrollView background transparent so the popover inherits the host surface seamlessly.
  return (
    <View
      testID="pi-status-bridge-popover"
      style={{
        flex: 1,
        minHeight: 0,
        width: layout.compact ? undefined : 400,
        maxWidth: "100%",
        minWidth: 0,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          paddingHorizontal: padX,
          paddingTop: layout.compact ? 8 : 13,
          paddingBottom: layout.compact ? 8 : 10,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0, flexShrink: 1 }}>
          <Icon name={headerIconName} size={layout.compact ? 14 : 16} color={headerIconColor} />
          <View style={{ minWidth: 0, flexShrink: 1, gap: 2 }}>
            {/* Paseo compact bottom sheets already display pill.title as the sheet title; omit duplicate heading on compact. */}
            {!layout.compact ? (
              <Text
                accessibilityRole="header"
                numberOfLines={1}
                style={{ color: colors.foreground, fontSize: 15, fontWeight: "600", lineHeight: 20 }}
              >
                Pi 状态
              </Text>
            ) : null}
            {subtitleParts.length > 0 ? (
              <Text
                numberOfLines={1}
                style={{
                  color: colors.foregroundMuted,
                  fontSize: layout.compact ? 12 : 11,
                  lineHeight: layout.compact ? 16 : 15,
                }}
              >
                {subtitleParts.join(" · ")}
              </Text>
            ) : null}
          </View>
        </View>

        {openSettings ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="打开 Pi 状态桥接配置"
            onPress={handleOpenSettings}
            style={({ pressed }) => ({
              width: iconButtonSize,
              height: iconButtonSize,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: pressed ? colors.surface2 : colors.surface1,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            })}
          >
            <Icon name="Settings" size={14} color={colors.foregroundMuted} />
          </Pressable>
        ) : null}
      </View>

      {undoHide && !scope.entryId ? (
        <View
          testID="pi-status-undo-hide"
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: padX,
            paddingVertical: 8,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
            backgroundColor: colors.surface1,
          }}
        >
          <Text
            numberOfLines={1}
            style={{ color: colors.foreground, fontSize: 12, lineHeight: 17, flexShrink: 1 }}
          >
            {`已隐藏「${undoHide.key}」`}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`撤销隐藏 ${undoHide.key}`}
              disabled={!settingsReady}
              onPress={() => handleUnhide(undoHide.key)}
              style={{
                minHeight: layout.compact ? 44 : 26,
                paddingHorizontal: 8,
                borderRadius: 6,
                justifyContent: "center",
                opacity: settingsReady ? 1 : 0.5,
              }}
            >
              <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>撤销</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭撤销提示"
              onPress={() => source.clearUndoHide(scope.agentId, undoHide.key)}
              style={{
                width: layout.compact ? 44 : 24,
                height: layout.compact ? 44 : 24,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Icon name="X" size={13} color={colors.foregroundMuted} />
            </Pressable>
          </View>
        </View>
      ) : null}

      {settingsFeedback ? (
        <View
          style={{
            paddingHorizontal: padX,
            paddingVertical: 8,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
          }}
        >
          <Text
            accessibilityLiveRegion="polite"
            style={{
              color: settingsFeedback.error ? colors.statusDanger : colors.statusSuccess,
              fontSize: 12,
              lineHeight: 17,
            }}
          >
            {settingsFeedback.message}
          </Text>
        </View>
      ) : null}

      <ScrollView
        style={{ flex: 1, minHeight: 0 }}
        contentContainerStyle={{ paddingHorizontal: padX, paddingVertical: 12, gap: 10 }}
      >
        {warnings.map((warning) => (
          <View
            key={warning.id}
            testID={`pi-status-warning-${warning.warningId}`}
            style={{
              gap: 8,
              padding: 12,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: colors.statusWarning,
              backgroundColor: colors.surface1,
              minWidth: 0,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, flexShrink: 1 }}>
                <Icon name="TriangleAlert" size={14} color={colors.statusWarning} />
                <Text
                  selectable
                  numberOfLines={1}
                  style={{ color: colors.statusWarning, fontSize: 13, fontWeight: "600", lineHeight: 18 }}
                >
                  {warning.key ? `异常 · ${warning.key}` : "状态桥接异常"}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`复制 ${warning.key ?? "状态桥接异常"} 完整内容`}
                onPress={() => {
                  void handleCopy({ id: warning.id, text: warning.text });
                }}
                style={{
                  width: iconButtonSize,
                  height: iconButtonSize,
                  borderRadius: 6,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon
                  name={copiedId === warning.id ? "Check" : "Copy"}
                  size={13}
                  color={copiedId === warning.id ? colors.statusSuccess : colors.foregroundMuted}
                />
              </Pressable>
            </View>
            <Text selectable style={{ color: colors.foreground, fontSize: 13, lineHeight: 20 }}>
              {warning.text}
            </Text>
            {renderWarningAction(warning)}
            {actionFeedback?.id === warning.id ? (
              <Text
                accessibilityLiveRegion="polite"
                style={{
                  color: actionFeedback.error ? colors.statusDanger : colors.foregroundMuted,
                  fontSize: 12,
                  lineHeight: 18,
                }}
              >
                {actionFeedback.message}
              </Text>
            ) : null}
            {copyErrors[warning.id] ? (
              <Text accessibilityLiveRegion="polite" style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 18 }}>
                {copyErrors[warning.id]}
              </Text>
            ) : null}
          </View>
        ))}

        {entries.map((entry) => {
          const totalLines = countLines(entry.text);
          const collapsible = entries.length > 1 && totalLines > MULTILINE_COLLAPSE_THRESHOLD;
          const isExpanded = !collapsible || expandedTextIds.has(entry.id);
          const visibleText = isExpanded ? entry.text : previewLines(entry.text, MULTILINE_COLLAPSE_THRESHOLD);
          const expandingThis = busyAction?.id === entry.id && busyAction.kind === "expand";
          const copied = copiedId === entry.id;

          return (
            <View
              key={entry.id}
              testID={`pi-status-card-${entry.kind}-${entry.key}`}
              style={{
                gap: 8,
                padding: 12,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                minWidth: 0,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  minWidth: 0,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 6,
                    minWidth: 0,
                    flexShrink: 1,
                  }}
                >
                  <Text
                    selectable
                    style={{
                      color: colors.foreground,
                      fontSize: 13,
                      fontWeight: "600",
                      lineHeight: 18,
                    }}
                  >
                    {entry.key}
                  </Text>
                  {entry.kind === "widget" ? (
                    <View
                      style={{
                        paddingHorizontal: 6,
                        paddingVertical: 1,
                        borderRadius: 4,
                        backgroundColor: colors.surface2,
                      }}
                    >
                      <Text style={{ color: colors.foregroundMuted, fontSize: 10, fontWeight: "500" }}>小组件</Text>
                    </View>
                  ) : null}
                  {entry.pinned ? (
                    <View
                      style={{
                        paddingHorizontal: 6,
                        paddingVertical: 1,
                        borderRadius: 4,
                        backgroundColor: colors.surface2,
                      }}
                    >
                      <Text style={{ color: colors.accent, fontSize: 10, fontWeight: "500" }}>常驻</Text>
                    </View>
                  ) : null}
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
                    {formatRelativeTime(entry.updatedAt, nowMs)}
                  </Text>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={entry.pinned ? `取消常驻 ${entry.key}` : `设为常驻 ${entry.key}`}
                    disabled={!settingsReady}
                    onPress={() => handlePinToggle(entry)}
                    style={({ pressed }) => ({
                      width: iconButtonSize,
                      height: iconButtonSize,
                      borderRadius: 6,
                      backgroundColor: pressed ? colors.surface2 : "transparent",
                      alignItems: "center",
                      justifyContent: "center",
                      opacity: settingsReady ? 1 : 0.45,
                    })}
                  >
                    <Icon
                      name={entry.pinned ? "PinOff" : "Pin"}
                      size={13}
                      color={entry.pinned ? colors.accent : colors.foregroundMuted}
                    />
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`隐藏 ${entry.key}`}
                    disabled={!settingsReady}
                    onPress={() => handleHide(entry)}
                    style={({ pressed }) => ({
                      width: iconButtonSize,
                      height: iconButtonSize,
                      borderRadius: 6,
                      backgroundColor: pressed ? colors.surface2 : "transparent",
                      alignItems: "center",
                      justifyContent: "center",
                      opacity: settingsReady ? 1 : 0.45,
                    })}
                  >
                    <Icon name="EyeOff" size={13} color={colors.foregroundMuted} />
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`复制 ${entry.key} 完整内容`}
                    onPress={() => {
                      void handleCopy({ id: entry.id, text: entry.text });
                    }}
                    style={({ pressed }) => ({
                      width: iconButtonSize,
                      height: iconButtonSize,
                      borderRadius: 6,
                      backgroundColor: pressed ? colors.surface2 : "transparent",
                      alignItems: "center",
                      justifyContent: "center",
                    })}
                  >
                    <Icon
                      name={copied ? "Check" : "Copy"}
                      size={13}
                      color={copied ? colors.statusSuccess : colors.foregroundMuted}
                    />
                  </Pressable>
                </View>
              </View>

              <Text
                selectable
                style={{
                  color: colors.foreground,
                  fontSize: 13,
                  lineHeight: 20,
                  flexShrink: 1,
                }}
              >
                {visibleText}
              </Text>

              {collapsible ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    isExpanded ? `收起 ${entry.key} 全文` : `展开 ${entry.key} 全部 ${totalLines} 行`
                  }
                  onPress={() => toggleExpandedText(entry.id)}
                  style={{
                    alignSelf: "flex-start",
                    minHeight: layout.compact ? 44 : 26,
                    justifyContent: "center",
                  }}
                >
                  <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "500" }}>
                    {isExpanded ? "收起长文" : `展开全部（共 ${totalLines} 行）`}
                  </Text>
                </Pressable>
              ) : null}

              {entry.command ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    paddingTop: 8,
                    borderTopWidth: 1,
                    borderTopColor: colors.border,
                    minWidth: 0,
                  }}
                >
                  <Text
                    selectable
                    numberOfLines={1}
                    style={{
                      color: colors.foregroundMuted,
                      fontSize: 12,
                      lineHeight: 16,
                      flexShrink: 1,
                    }}
                  >
                    {entry.command}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`执行 ${entry.key} 的 Pi 展开命令`}
                    disabled={busyAction !== null}
                    onPress={() => {
                      void runSerializedAction(entry.id, "expand", () => expand(entry));
                    }}
                    style={({ pressed }) => ({
                      minHeight: compactButtonHeight,
                      paddingHorizontal: 10,
                      borderRadius: 7,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: pressed ? colors.surface2 : colors.surface0,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      flexShrink: 0,
                      opacity: busyAction !== null ? 0.5 : 1,
                    })}
                  >
                    <Icon name="Play" size={12} color={colors.accent} />
                    <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "500" }}>
                      {expandingThis ? "执行中…" : "执行展开命令"}
                    </Text>
                  </Pressable>
                </View>
              ) : null}

              {copied ? (
                <Text accessibilityLiveRegion="polite" style={{ color: colors.statusSuccess, fontSize: 12, lineHeight: 17 }}>
                  已复制完整内容
                </Text>
              ) : null}

              {copyErrors[entry.id] ? (
                <Text accessibilityLiveRegion="polite" style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>
                  {copyErrors[entry.id]}
                </Text>
              ) : null}

              {actionFeedback?.id === entry.id ? (
                <Text
                  accessibilityLiveRegion="polite"
                  style={{
                    color: actionFeedback.error ? colors.statusDanger : colors.foregroundMuted,
                    fontSize: 12,
                    lineHeight: 18,
                  }}
                >
                  {actionFeedback.message}
                </Text>
              ) : null}
            </View>
          );
        })}

        {entries.length === 0 && warnings.length === 0 ? (
          <View style={{ paddingVertical: 8, gap: 6 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
              {hiddenEntries.length > 0 && !scope.entryId
                ? "当前会话的活跃状态已全部隐藏，可在下方展开「已隐藏项」一键恢复。"
                : "此状态已移除、已切换展示位置或通道已断开，请关闭后重新查看。"}
            </Text>
          </View>
        ) : null}
      </ScrollView>

      {!scope.entryId && hiddenEntries.length > 0 ? (
        <View
          testID="pi-status-hidden-drawer"
          style={{
            borderTopWidth: 1,
            borderTopColor: colors.border,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={hiddenDrawerOpen ? "收起已隐藏状态列表" : `查看已隐藏的 ${hiddenEntries.length} 项状态`}
            onPress={() => setHiddenDrawerOpen((open) => !open)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: padX,
              minHeight: layout.compact ? 44 : 34,
              backgroundColor: pressed ? colors.surface1 : "transparent",
            })}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name="EyeOff" size={13} color={colors.foregroundMuted} />
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "500" }}>
                {`已隐藏 ${hiddenEntries.length} 项`}
              </Text>
            </View>
            <Icon
              name={hiddenDrawerOpen ? "ChevronDown" : "ChevronUp"}
              size={14}
              color={colors.foregroundMuted}
            />
          </Pressable>

          {hiddenDrawerOpen ? (
            <ScrollView
              style={{ maxHeight: 150 }}
              contentContainerStyle={{ paddingHorizontal: padX, paddingBottom: 10, gap: 6 }}
            >
              {hiddenEntries.map((item) => (
                <View
                  key={item.id}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface1,
                  }}
                >
                  <View style={{ minWidth: 0, flexShrink: 1, gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                        {item.key}
                      </Text>
                      {item.kind === "widget" ? (
                        <Text style={{ color: colors.foregroundMuted, fontSize: 10 }}>小组件</Text>
                      ) : null}
                    </View>
                    {item.preview ? (
                      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                        {item.preview}
                      </Text>
                    ) : null}
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`恢复显示 ${item.key}`}
                    disabled={!settingsReady}
                    onPress={() => handleUnhide(item.key)}
                    style={({ pressed }) => ({
                      minHeight: layout.compact ? 44 : 28,
                      paddingHorizontal: 9,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: pressed ? colors.surface2 : colors.surface0,
                      justifyContent: "center",
                      flexShrink: 0,
                      opacity: settingsReady ? 1 : 0.45,
                    })}
                  >
                    <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "500" }}>恢复显示</Text>
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
