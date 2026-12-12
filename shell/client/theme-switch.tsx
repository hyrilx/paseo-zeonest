import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Pressable, View } from "react-native";

type ThemeColors = PluginSurfaceProps["theme"]["colors"];

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColorRgba(color: string): Rgba | null {
  const trimmed = color.trim();
  const hex3 = /^#([0-9a-f]{3})$/i.exec(trimmed);
  if (hex3?.[1]) {
    const [r, g, b] = hex3[1].split("").map((ch) => Number.parseInt(ch + ch, 16));
    return { r: r!, g: g!, b: b!, a: 1 };
  }
  const hex6 = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(trimmed);
  if (hex6?.[1]) {
    const raw = hex6[1];
    const alphaByte = hex6[2] ? Number.parseInt(hex6[2], 16) / 255 : 1;
    return {
      r: Number.parseInt(raw.slice(0, 2), 16),
      g: Number.parseInt(raw.slice(2, 4), 16),
      b: Number.parseInt(raw.slice(4, 6), 16),
      a: alphaByte,
    };
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(trimmed);
  if (rgb) {
    const parsedAlpha = rgb[4] !== undefined ? Number.parseFloat(rgb[4]) : 1;
    return {
      r: Math.min(255, Number.parseInt(rgb[1]!, 10)),
      g: Math.min(255, Number.parseInt(rgb[2]!, 10)),
      b: Math.min(255, Number.parseInt(rgb[3]!, 10)),
      a: Number.isFinite(parsedAlpha) ? Math.max(0, Math.min(1, parsedAlpha)) : 1,
    };
  }
  return null;
}

/**
 * Derive a subtle translucent tint from a Paseo theme color token.
 * Respects any pre-existing alpha channel and falls back cleanly when non-RGB (e.g. unit test mocks).
 */
export function withAlpha(color: string, alpha: number, fallback: string): string {
  const parsed = parseColorRgba(color);
  if (!parsed) return fallback;
  const clamped = Math.max(0, Math.min(1, alpha)) * parsed.a;
  return `rgba(${parsed.r}, ${parsed.g}, ${parsed.b}, ${Number(clamped.toFixed(3))})`;
}

/**
 * Blend two opaque Paseo theme colors linearly (weight 0 = base, 1 = target).
 * Falls back to `base` when either token cannot be parsed as hex/rgb.
 */
export function mixThemeColors(base: string, target: string, weight: number): string {
  const a = parseColorRgba(base);
  const b = parseColorRgba(target);
  if (!a || !b) return base;
  const t = Math.max(0, Math.min(1, weight));
  const r = Math.round(a.r + (b.r - a.r) * t);
  const g = Math.round(a.g + (b.g - a.g) * t);
  const bl = Math.round(a.b + (b.b - a.b) * t);
  return `rgb(${r}, ${g}, ${bl})`;
}

/**
 * Detect whether a theme background is dark using relative sRGB luminance.
 */
export function isDarkSurface(surfaceColor: string): boolean {
  const parsed = parseColorRgba(surfaceColor);
  if (!parsed) return false;
  const luminance = (0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b) / 255;
  return luminance < 0.48;
}

export interface ThemeSwitchProps {
  value: boolean;
  onValueChange(value: boolean): void;
  disabled?: boolean;
  colors: ThemeColors;
  accessibilityLabel: string;
  testID?: string;
}

/**
 * Paseo-native 34x20 pill toggle switch driven 100% by `theme.colors.*`.
 * Replaces React Native Web's `<Switch>` (which hardcodes a `#009688` teal thumb and
 * renders an `<input type="checkbox">` susceptible to DOM-level form restylers).
 */
export function ThemeSwitch({
  value,
  onValueChange,
  disabled = false,
  colors,
  accessibilityLabel,
  testID,
}: ThemeSwitchProps) {
  const dark = isDarkSurface(colors.surface0);
  // Mix opaque surface2 + foregroundMuted so translucent rgba border tokens never wash out dark tracks.
  const offTrack = dark
    ? mixThemeColors(colors.surface2, colors.foregroundMuted, 0.24)
    : mixThemeColors(colors.surface2, colors.foregroundMuted, 0.28);
  const offThumb = dark
    ? mixThemeColors(colors.foreground, colors.foregroundMuted, 0.14)
    : colors.surface1;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={() => {
        if (!disabled) onValueChange(!value);
      }}
      style={({ pressed }) => ({
        width: 34,
        height: 20,
        borderRadius: 10,
        padding: 2,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: value ? "flex-end" : "flex-start",
        backgroundColor: value ? colors.accent : offTrack,
        opacity: disabled ? 0.45 : pressed ? 0.88 : 1,
        flexShrink: 0,
      })}
    >
      <View
        style={{
          width: 16,
          height: 16,
          borderRadius: 8,
          backgroundColor: value ? colors.accentForeground : offThumb,
          shadowColor: "#000000",
          shadowOpacity: dark ? 0.35 : 0.18,
          shadowRadius: 2,
          shadowOffset: { width: 0, height: 1 },
          elevation: 1,
        }}
      />
    </Pressable>
  );
}
