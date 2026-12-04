import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsAction, SettingsCard, SettingsRow } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { ZodType } from "zod";
import type { DraftSettingsController } from "./use-draft-settings";

export interface SettingsStatusViewProps<Schema extends ZodType, Draft> {
  controller: DraftSettingsController<Schema, Draft>;
  loadingLabel?: string;
  errorLabel?: string;
  invalidResetLabel?: string;
}

/**
 * Standard loading, error, and invalid-settings recovery card for native `useSettings` screens.
 * Renders nothing once `controller.status === "ready"`.
 */
export function SettingsStatusView<Schema extends ZodType, Draft>({
  controller,
  loadingLabel = "正在读取配置…",
  errorLabel = "无法读取配置",
  invalidResetLabel = "恢复默认配置",
}: SettingsStatusViewProps<Schema, Draft>) {
  const { settings, busy } = controller;
  if (settings.status === "ready") return null;
  if (settings.status === "loading") {
    return (
      <SettingsCard testID="zeonest-kit-settings-loading">
        <SettingsRow label={loadingLabel} />
      </SettingsCard>
    );
  }
  return (
    <SettingsCard testID="zeonest-kit-settings-error">
      <SettingsRow
        label={errorLabel}
        hint={settings.error}
        error={controller.saveError}
      />
      <SettingsAction
        testID="zeonest-kit-settings-error-reload"
        label="重新读取宿主配置"
        actionLabel={busy ? "读取中…" : "重新读取"}
        disabled={busy}
        onPress={() => { void controller.reload(); }}
      />
      {settings.status === "invalid" && (
        <SettingsAction
          testID="zeonest-kit-settings-invalid-reset"
          label={invalidResetLabel}
          hint="当前存储的配置格式无效，重置将用默认值覆盖。"
          actionLabel={busy ? "重置中…" : "重置为默认"}
          disabled={busy}
          onPress={() => { void controller.reset(); }}
        />
      )}
    </SettingsCard>
  );
}

export interface SettingsActionBarProps<Schema extends ZodType, Draft> {
  controller: DraftSettingsController<Schema, Draft>;
  theme: PluginSurfaceProps["theme"];
  layout: PluginSurfaceProps["layout"];
  /** Optional concise note about how saved settings take effect (e.g. "保存后立即生效，无需重载插件。"). */
  hint?: string;
  saveLabel?: string;
  discardLabel?: string;
  defaultsLabel?: string;
  reloadLabel?: string;
  /** Hide the "恢复默认" button when a feature manages custom reset semantics. Defaults to true. */
  showDefaults?: boolean;
}

/**
 * Unified, compact action bar for Save / Discard / Apply Defaults / Reload and status feedback.
 * Purely optional; reads only from the feature's own `DraftSettingsController`.
 */
export function SettingsActionBar<Schema extends ZodType, Draft>({
  controller,
  theme,
  layout,
  hint,
  saveLabel = "保存",
  discardLabel = "放弃修改",
  defaultsLabel = "恢复默认",
  reloadLabel = "重新读取",
  showDefaults = true,
}: SettingsActionBarProps<Schema, Draft>) {
  if (controller.status !== "ready") return null;

  const { colors } = theme;
  const { dirty, stale, busy, isDefault, validationError, saveError, notice } = controller;
  const minHeight = layout.compact ? 44 : 36;
  const saveDisabled = busy || stale || !dirty;
  const discardDisabled = busy || (!dirty && !stale);
  const defaultsDisabled = busy || stale || isDefault;
  const reloadDisabled = busy;

  const statusText = stale
    ? "其他客户端已更新配置，当前修改已保留。请放弃修改或重新读取后再保存。"
    : dirty
      ? "有未保存的修改"
      : hint ?? "当前配置已与宿主同步";
  const statusColor = stale
    ? colors.statusWarning
    : dirty
      ? colors.statusWarning
      : colors.foregroundMuted;

  return (
    <View testID="zeonest-kit-settings-actions" style={{ gap: 8 }}>
      {validationError ? (
        <Text
          testID="zeonest-kit-settings-validation-error"
          accessibilityRole="alert"
          style={{ color: colors.statusDanger, fontSize: 13, lineHeight: 19 }}
        >
          {validationError}
        </Text>
      ) : null}

      {saveError ? (
        <Text
          testID="zeonest-kit-settings-save-error"
          accessibilityRole="alert"
          style={{ color: colors.statusDanger, fontSize: 13, lineHeight: 19 }}
        >
          {saveError}
        </Text>
      ) : null}

      {notice ? (
        <Text
          testID="zeonest-kit-settings-notice"
          accessibilityLiveRegion="polite"
          style={{ color: colors.statusSuccess, fontSize: 13, lineHeight: 19 }}
        >
          {notice}
        </Text>
      ) : null}

      <SettingsCard>
        <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 10 }}>
          <Text
            testID="zeonest-kit-settings-status"
            accessibilityRole={stale ? "alert" : undefined}
            accessibilityLiveRegion="polite"
            style={{ color: statusColor, fontSize: 12, lineHeight: 18 }}
          >
            {statusText}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <ActionButton
              buttonTestID="zeonest-kit-save"
              label={busy ? "保存中…" : saveLabel}
              icon="Check"
              variant="primary"
              disabled={saveDisabled}
              minHeight={minHeight}
              colors={colors}
              onPress={() => { void controller.save(); }}
            />
            {(dirty || stale) && (
              <ActionButton
                buttonTestID="zeonest-kit-discard"
                label={discardLabel}
                icon="Undo2"
                variant="secondary"
                disabled={discardDisabled}
                minHeight={minHeight}
                colors={colors}
                onPress={controller.discard}
              />
            )}
            {showDefaults && (
              <ActionButton
                buttonTestID="zeonest-kit-defaults"
                label={defaultsLabel}
                icon="RotateCcw"
                variant="secondary"
                disabled={defaultsDisabled}
                minHeight={minHeight}
                colors={colors}
                onPress={controller.applyDefaults}
              />
            )}
            <ActionButton
              buttonTestID="zeonest-kit-reload"
              label={reloadLabel}
              icon="RefreshCw"
              variant="secondary"
              disabled={reloadDisabled}
              minHeight={minHeight}
              colors={colors}
              onPress={() => { void controller.reload(); }}
            />
          </View>
        </View>
      </SettingsCard>
    </View>
  );
}

export interface SettingsStateGateProps<Schema extends ZodType, Draft>
  extends SettingsStatusViewProps<Schema, Draft> {
  children: (draft: Draft) => ReactNode;
}

/** Renders standard loading/error/invalid cards until ready, then passes the typed draft to `children`. */
export function SettingsStateGate<Schema extends ZodType, Draft>({
  controller,
  children,
  ...statusProps
}: SettingsStateGateProps<Schema, Draft>) {
  if (controller.status !== "ready" || controller.draft === null) {
    return <SettingsStatusView controller={controller} {...statusProps} />;
  }
  return <>{children(controller.draft)}</>;
}

function ActionButton({
  buttonTestID,
  label,
  icon,
  variant,
  disabled,
  minHeight,
  colors,
  onPress,
}: {
  buttonTestID: string;
  label: string;
  icon: string;
  variant: "primary" | "secondary";
  disabled: boolean;
  minHeight: number;
  colors: PluginSurfaceProps["theme"]["colors"];
  onPress(): void;
}) {
  const accent = variant === "primary" && !disabled;
  return (
    <Pressable
      testID={buttonTestID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={4}
      onPress={() => { if (!disabled) onPress(); }}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        minHeight,
        paddingHorizontal: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: accent ? colors.accent : colors.border,
        backgroundColor: accent
          ? colors.accent
          : pressed ? colors.surface2 : colors.surface0,
        opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
      })}
    >
      <Icon
        name={icon}
        size={14}
        color={accent ? colors.accentForeground : colors.foregroundMuted}
      />
      <Text
        style={{
          color: accent ? colors.accentForeground : colors.foreground,
          fontSize: 13,
          fontWeight: variant === "primary" ? "600" : "500",
          lineHeight: 18,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
