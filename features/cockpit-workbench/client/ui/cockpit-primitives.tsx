import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { TABULAR_NUMS, withAlpha, type CockpitPalette } from "./cockpit-theme";

export type PressState = { pressed: boolean; hovered?: boolean };

const HIT_SLOP_SM = { top: 4, bottom: 4, left: 4, right: 4 } as const;

const styles = StyleSheet.create({
  iconBtnBase: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    borderRadius: 6,
    flexShrink: 0,
  },
  dotWrap: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
  },
  sectionHeaderLead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    flexShrink: 1,
  },
  sectionTitleText: {
    fontWeight: "600",
    letterSpacing: 0.15,
  },
  menuPanel: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 4,
    gap: 2,
  },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 6,
    minWidth: 0,
  },
  menuItemLead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  menuSeparator: {
    height: StyleSheet.hairlineWidth || 1,
    marginVertical: 2,
    marginHorizontal: 4,
  },
});

export function StatusSignalDot({
  color,
  size = 6,
  hollow = false,
  halo = false,
}: {
  color: string;
  size?: number;
  hollow?: boolean;
  halo?: boolean;
}) {
  const outerSize = halo ? size + 6 : size;
  return (
    <View
      style={[
        styles.dotWrap,
        {
          width: outerSize,
          height: outerSize,
          borderRadius: outerSize / 2,
          backgroundColor: halo ? withAlpha(color, 0.2, "transparent") : "transparent",
        },
      ]}
    >
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: hollow ? "transparent" : color,
          borderWidth: hollow ? 1.5 : 0,
          borderColor: hollow ? color : "transparent",
        }}
      />
    </View>
  );
}

export type CockpitIconButtonTone = "ghost" | "active" | "accent" | "danger" | "warning" | "snooze";

const BUTTON_METRICS = {
  xs: { iconSize: 11, minHeight: 22, padH: 6 },
  sm: { iconSize: 13, minHeight: 24, padH: 8 },
  md: { iconSize: 14, minHeight: 28, padH: 8 },
} as const;

function resolveButtonOpacity(disabled: boolean, pressed: boolean): number {
  if (disabled) return 0.4;
  if (pressed) return 0.78;
  return 1;
}

export function CockpitIconButton({
  icon,
  label,
  accessibilityLabel,
  tone = "ghost",
  size = "sm",
  compact = false,
  disabled = false,
  onPress,
  palette: p,
  style,
  testID,
}: {
  icon?: string;
  label?: string;
  accessibilityLabel: string;
  tone?: CockpitIconButtonTone;
  size?: "xs" | "sm" | "md";
  compact?: boolean;
  disabled?: boolean;
  onPress: () => void;
  palette: CockpitPalette;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const iconOnly = !label;
  const metrics = BUTTON_METRICS[size];
  const minHeight = compact ? 34 : metrics.minHeight;
  const minWidth = compact ? 34 : iconOnly ? minHeight : undefined;
  const padH = iconOnly ? 4 : metrics.padH;

  const paletteForTone = () => {
    switch (tone) {
      case "accent":
        return {
          fg: p.accentFg,
          bg: p.accent,
          hoverBg: p.accent,
          border: p.accent,
        };
      case "active":
        return {
          fg: p.accent,
          bg: p.accentSoft,
          hoverBg: p.accentSoft,
          border: "transparent",
        };
      case "danger":
        return {
          fg: p.danger,
          bg: p.dangerSoft,
          hoverBg: p.dangerSoft,
          border: "transparent",
        };
      case "warning":
        return {
          fg: p.warning,
          bg: p.warningSoft,
          hoverBg: p.warningSoft,
          border: "transparent",
        };
      case "snooze":
        return {
          fg: p.snooze,
          bg: p.snoozeSoft,
          hoverBg: p.snoozeSoft,
          border: "transparent",
        };
      default:
        return {
          fg: p.fgMuted,
          bg: "transparent",
          hoverBg: p.surfaceHover,
          border: "transparent",
        };
    }
  };

  const colors = paletteForTone();

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={HIT_SLOP_SM}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => [
        styles.iconBtnBase,
        {
          minHeight,
          minWidth,
          paddingHorizontal: padH,
          backgroundColor: hovered && !disabled ? colors.hoverBg : colors.bg,
          borderWidth: colors.border === "transparent" ? 0 : 1,
          borderColor: colors.border,
          opacity: resolveButtonOpacity(disabled, pressed),
          transform: pressed && !disabled ? [{ scale: 0.96 }] : undefined,
        },
        style,
      ]}
    >
      {icon ? <Icon name={icon} size={metrics.iconSize} color={colors.fg} /> : null}
      {label ? (
        <Text
          numberOfLines={1}
          style={{
            color: colors.fg,
            fontSize: size === "xs" ? p.fontXs : p.fontSm,
            fontWeight: tone === "ghost" ? "500" : "600",
            fontVariant: [...TABULAR_NUMS],
          }}
        >
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function CockpitChip({
  label,
  count,
  icon,
  dotColor,
  active = false,
  disabled = false,
  multiline = false,
  fgColor,
  bgColor,
  borderColor,
  accessibilityLabel,
  onPress,
  palette: p,
  testID,
}: {
  label: string;
  count?: number | string;
  icon?: string;
  dotColor?: string;
  active?: boolean;
  disabled?: boolean;
  multiline?: boolean;
  fgColor?: string;
  bgColor?: string;
  borderColor?: string;
  accessibilityLabel?: string;
  onPress?: () => void;
  palette: CockpitPalette;
  testID?: string;
}) {
  const fg = fgColor ?? (active ? p.fg : p.fgMuted);
  const bg = bgColor ?? (active ? p.surfaceSelected : "transparent");
  const border = borderColor ?? (active ? p.borderSoft : p.hairline);

  const inner = (
    <>
      {dotColor ? <StatusSignalDot color={dotColor} size={5} /> : null}
      {icon ? <Icon name={icon} size={11} color={fg} /> : null}
      <Text
        numberOfLines={multiline ? undefined : 1}
        style={{
          color: fg,
          fontSize: p.fontSm,
          fontWeight: active ? "600" : "500",
          fontVariant: [...TABULAR_NUMS],
          lineHeight: multiline ? 17 : undefined,
          flexShrink: 1,
        }}
      >
        {label}
      </Text>
      {count !== undefined ? (
        <Text
          style={{
            color: fg,
            fontSize: p.fontXs,
            fontWeight: "600",
            fontVariant: [...TABULAR_NUMS],
            opacity: active ? 1 : 0.85,
          }}
        >
          {count}
        </Text>
      ) : null}
    </>
  );

  const baseContainer = {
    flexDirection: "row" as const,
    alignItems: multiline ? ("flex-start" as const) : ("center" as const),
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: multiline ? 4 : 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: border,
    flexShrink: multiline ? 1 : 0,
    maxWidth: "100%" as const,
  };

  if (!onPress) {
    return (
      <View
        testID={testID}
        style={[baseContainer, { backgroundColor: bg }]}
      >
        {inner}
      </View>
    );
  }

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => [
        baseContainer,
        {
          backgroundColor: hovered && !disabled && !active ? p.surfaceHover : bg,
          opacity: resolveButtonOpacity(disabled, pressed),
          transform: pressed && !disabled ? [{ scale: 0.97 }] : undefined,
        },
      ]}
    >
      {inner}
    </Pressable>
  );
}

export function SectionHeader({
  title,
  badge,
  trailing,
  palette: p,
}: {
  title: string;
  badge?: string;
  trailing?: ReactNode;
  palette: CockpitPalette;
}) {
  return (
    <View style={styles.sectionHeaderRow}>
      <View style={styles.sectionHeaderLead}>
        <Text
          numberOfLines={1}
          style={[
            styles.sectionTitleText,
            { color: p.fgMuted, fontSize: p.fontSm },
          ]}
        >
          {title}
        </Text>
        {badge ? (
          <Text
            numberOfLines={1}
            style={{
              color: p.fgSubtle,
              fontSize: p.fontXs,
              fontWeight: "500",
              fontVariant: [...TABULAR_NUMS],
            }}
          >
            {badge}
          </Text>
        ) : null}
      </View>
      {trailing ? <View style={{ flexShrink: 0 }}>{trailing}</View> : null}
    </View>
  );
}

export interface QuietMenuEntry {
  key: string;
  label: string;
  icon: string;
  tone?: "default" | "danger" | "accent" | "warning" | "snooze";
  hint?: string;
  disabled?: boolean;
  separatorBefore?: boolean;
  onPress: () => void;
}

export function QuietActionMenu({
  entries,
  palette: p,
  testID,
}: {
  entries: readonly QuietMenuEntry[];
  palette: CockpitPalette;
  testID?: string;
}) {
  const colorFor = (tone: QuietMenuEntry["tone"]) => {
    switch (tone) {
      case "danger":
        return p.danger;
      case "accent":
        return p.accent;
      case "warning":
        return p.warning;
      case "snooze":
        return p.snooze;
      default:
        return p.fg;
    }
  };

  return (
    <View
      testID={testID}
      style={[
        styles.menuPanel,
        {
          backgroundColor: p.surface1,
          borderColor: p.borderSoft,
        },
      ]}
    >
      {entries.map((entry, idx) => {
        const fg = colorFor(entry.tone);
        return (
          <View key={entry.key}>
            {entry.separatorBefore && idx > 0 ? (
              <View style={[styles.menuSeparator, { backgroundColor: p.hairline }]} />
            ) : null}
            <Pressable
              accessibilityRole="menuitem"
              accessibilityLabel={entry.label}
              accessibilityState={{ disabled: !!entry.disabled }}
              disabled={entry.disabled}
              onPress={entry.onPress}
              style={({ pressed, hovered }: PressState) => [
                styles.menuItem,
                {
                  backgroundColor: hovered && !entry.disabled ? p.surfaceHover : "transparent",
                  opacity: resolveButtonOpacity(!!entry.disabled, pressed),
                },
              ]}
            >
              <View style={styles.menuItemLead}>
                <Icon
                  name={entry.icon}
                  size={13}
                  color={entry.tone && entry.tone !== "default" ? fg : p.fgMuted}
                />
                <Text
                  numberOfLines={1}
                  style={{
                    color: fg,
                    fontSize: p.fontSm,
                    fontWeight: entry.tone === "danger" ? "500" : "400",
                    flexShrink: 1,
                  }}
                >
                  {entry.label}
                </Text>
              </View>
              {entry.hint ? (
                <Text
                  numberOfLines={1}
                  style={{
                    color: p.fgSubtle,
                    fontSize: p.fontXs,
                    flexShrink: 0,
                  }}
                >
                  {entry.hint}
                </Text>
              ) : null}
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}
