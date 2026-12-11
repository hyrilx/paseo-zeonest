import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";

export type SemanticTone = "neutral" | "accent" | "success" | "warning" | "danger";

export function toneColor(theme: PluginSurfaceProps["theme"], tone: SemanticTone): string {
  if (tone === "accent") return theme.colors.accent;
  if (tone === "success") return theme.colors.statusSuccess;
  if (tone === "warning") return theme.colors.statusWarning;
  if (tone === "danger") return theme.colors.statusDanger;
  return theme.colors.foregroundMuted;
}

export function StatusBadge({
  theme,
  label,
  tone = "neutral",
  dot = false,
  testID,
}: {
  theme: PluginSurfaceProps["theme"];
  label: string;
  tone?: SemanticTone;
  dot?: boolean;
  testID?: string;
}) {
  const color = tone === "neutral" ? theme.colors.foregroundMuted : toneColor(theme, tone);
  const borderColor = tone === "neutral" ? theme.colors.border : color;
  return (
    <View
      testID={testID}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        borderWidth: 1,
        borderColor,
        backgroundColor: theme.colors.surface2,
      }}
    >
      {dot ? (
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
      ) : null}
      <Text style={{ color, fontSize: 11, fontWeight: "600" }} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

function buttonPalette(
  theme: PluginSurfaceProps["theme"],
  variant: "primary" | "secondary" | "danger" | "ghost",
) {
  if (variant === "primary") {
    return {
      bg: theme.colors.accent,
      pressedBg: theme.colors.accent,
      fg: theme.colors.accentForeground,
      border: theme.colors.accent,
    };
  }
  if (variant === "danger") {
    return {
      bg: theme.colors.surface1,
      pressedBg: theme.colors.surface2,
      fg: theme.colors.statusDanger,
      border: theme.colors.statusDanger,
    };
  }
  if (variant === "ghost") {
    return {
      bg: "transparent",
      pressedBg: theme.colors.surface2,
      fg: theme.colors.foreground,
      border: "transparent",
    };
  }
  return {
    bg: theme.colors.surface1,
    pressedBg: theme.colors.surface2,
    fg: theme.colors.foreground,
    border: theme.colors.border,
  };
}

function pressOpacity(disabled: boolean, pressed: boolean): number {
  if (disabled) return 0.45;
  if (pressed) return 0.85;
  return 1;
}

export function ActionButton({
  theme,
  label,
  icon,
  variant = "secondary",
  disabled = false,
  compact = false,
  onPress,
  testID,
  accessibilityLabel,
}: {
  theme: PluginSurfaceProps["theme"];
  label: string;
  icon?: string;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  disabled?: boolean;
  compact?: boolean;
  onPress: () => void;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const palette = buttonPalette(theme, variant);
  const isGhost = variant === "ghost";

  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        minHeight: compact ? 36 : 32,
        paddingHorizontal: compact ? 12 : 10,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: isGhost ? 0 : 1,
        borderColor: palette.border,
        backgroundColor: pressed ? palette.pressedBg : palette.bg,
        opacity: pressOpacity(disabled, pressed),
      })}
    >
      {icon ? <Icon name={icon} size={14} color={palette.fg} /> : null}
      <Text
        style={{ color: palette.fg, fontSize: 12, fontWeight: variant === "primary" ? "600" : "500" }}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function SectionCard({
  theme,
  title,
  subtitle,
  trailing,
  children,
  testID,
}: {
  theme: PluginSurfaceProps["theme"];
  title: string;
  subtitle?: string;
  trailing?: ReactNode;
  children: ReactNode;
  testID?: string;
}) {
  return (
    <View
      testID={testID}
      style={{
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
          paddingHorizontal: 14,
          paddingVertical: 11,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
        }}
      >
        <View style={{ flexShrink: 1, gap: 2 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>
            {title}
          </Text>
          {subtitle ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        {trailing ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            {trailing}
          </View>
        ) : null}
      </View>
      <View style={{ padding: 14, gap: 12 }}>{children}</View>
    </View>
  );
}

function pillBackground(theme: PluginSurfaceProps["theme"], active: boolean, pressed: boolean, idleBg: string): string {
  if (active) return theme.colors.accent;
  if (pressed) return theme.colors.surface2;
  return idleBg;
}

export function FilterChip({
  theme,
  label,
  active,
  onPress,
}: {
  theme: PluginSurfaceProps["theme"];
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: active ? theme.colors.accent : theme.colors.border,
        backgroundColor: pillBackground(theme, active, pressed, theme.colors.surface1),
      })}
    >
      <Text
        style={{
          color: active ? theme.colors.accentForeground : theme.colors.foreground,
          fontSize: 12,
          fontWeight: active ? "600" : "500",
        }}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function SegmentedTabs<Key extends string>({
  theme,
  tabs,
  active,
  onChange,
}: {
  theme: PluginSurfaceProps["theme"];
  tabs: ReadonlyArray<{ id: Key; label: string; icon?: string; badge?: string; alert?: boolean }>;
  active: Key;
  onChange: (id: Key) => void;
}) {
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 6,
        padding: 4,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      {tabs.map((tab) => {
        const selected = tab.id === active;
        const fg = selected ? theme.colors.accentForeground : theme.colors.foreground;
        return (
          <Pressable
            key={tab.id}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={tab.label}
            onPress={() => onChange(tab.id)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 7,
              backgroundColor: pillBackground(theme, selected, pressed, "transparent"),
            })}
          >
            {tab.icon ? <Icon name={tab.icon} size={14} color={fg} /> : null}
            <Text style={{ color: fg, fontSize: 13, fontWeight: selected ? "600" : "500" }}>
              {tab.label}
            </Text>
            {tab.badge ? (
              <Text
                style={{
                  color: selected ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                  fontSize: 11,
                  fontWeight: "600",
                  opacity: selected ? 0.9 : 1,
                }}
              >
                {tab.badge}
              </Text>
            ) : null}
            {tab.alert ? (
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: selected ? theme.colors.accentForeground : theme.colors.statusDanger,
                }}
              />
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}
