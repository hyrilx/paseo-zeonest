import type { PluginHostProps } from "@getpaseo/plugin/client";
import type { SearchScope } from "../shared/settings";

type ThemeColors = PluginHostProps["theme"]["colors"];

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseHexColor(raw: string): Rgba | null {
  const hex = raw.slice(1);
  if (hex.length === 3 || hex.length === 4) {
    const r = Number.parseInt(hex[0]! + hex[0]!, 16);
    const g = Number.parseInt(hex[1]! + hex[1]!, 16);
    const b = Number.parseInt(hex[2]! + hex[2]!, 16);
    const a = hex.length === 4 ? Number.parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
    if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
    return null;
  }
  if (hex.length === 6 || hex.length === 8) {
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
    if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
  }
  return null;
}

function parseRgbColor(raw: string): Rgba | null {
  const match = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(raw);
  if (!match) return null;
  const r = Number(match[1]);
  const g = Number(match[2]);
  const b = Number(match[3]);
  const a = match[4] === undefined ? 1 : Number(match[4]);
  if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
  return null;
}

function parseColor(raw: string): Rgba | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith("#")) return parseHexColor(trimmed);
  if (trimmed.toLowerCase().startsWith("rgb")) return parseRgbColor(trimmed);
  return null;
}

function relativeLuminance(c: Rgba): number {
  return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
}

export function isDarkSurface(surfaceColor: string): boolean {
  const parsed = parseColor(surfaceColor);
  if (!parsed) return true;
  return relativeLuminance(parsed) < 0.5;
}

/**
 * Multiplies existing alpha rather than replacing it, so semi-transparent theme tokens
 * (such as Paseo's native `rgba(..., 0.12)` borders) are never accidentally darkened.
 */
export function withAlpha(color: string, alpha: number): string {
  const parsed = parseColor(color);
  if (!parsed) return color;
  const clamped = Math.max(0, Math.min(1, parsed.a * alpha));
  return `rgba(${Math.round(parsed.r)}, ${Math.round(parsed.g)}, ${Math.round(parsed.b)}, ${clamped.toFixed(3)})`;
}

/**
 * Lifts dark-toned accent colors slightly on dark surfaces (and deepens light ones on light surfaces)
 * so tinted pill labels and scope badges stay crisp and accessible across every Paseo theme.
 */
function readableTintText(color: string, dark: boolean, fallback: string): string {
  const parsed = parseColor(color);
  if (!parsed) return fallback;
  const lum = relativeLuminance(parsed);
  if (dark && lum < 0.52) {
    const t = Math.min(0.55, (0.62 - lum) * 1.15);
    const r = Math.round(parsed.r + (255 - parsed.r) * t);
    const g = Math.round(parsed.g + (255 - parsed.g) * t);
    const b = Math.round(parsed.b + (255 - parsed.b) * t);
    return `rgb(${r}, ${g}, ${b})`;
  }
  if (!dark && lum > 0.58) {
    const t = 0.28;
    const r = Math.round(parsed.r * (1 - t));
    const g = Math.round(parsed.g * (1 - t));
    const b = Math.round(parsed.b * (1 - t));
    return `rgb(${r}, ${g}, ${b})`;
  }
  return color;
}

export interface SearchVisualPalette {
  dark: boolean;
  highlightBg: string;
  highlightFg: string;
  selectedRowBg: string;
  activeChipBg: string;
  activeChipFg: string;
  subtleDivider: string;
  insetSurface: string;
}

export function resolveSearchPalette(colors: ThemeColors): SearchVisualPalette {
  const dark = isDarkSurface(colors.surface0);
  const readableAccent = readableTintText(colors.accent, dark, colors.foreground);
  return {
    dark,
    highlightBg: withAlpha(colors.accent, dark ? 0.32 : 0.18),
    highlightFg: colors.foreground,
    selectedRowBg: withAlpha(colors.accent, dark ? 0.14 : 0.08),
    activeChipBg: withAlpha(colors.accent, dark ? 0.24 : 0.13),
    activeChipFg: readableAccent,
    subtleDivider: colors.border,
    insetSurface: colors.surface1,
  };
}

export interface ScopeVisualTone {
  railColor: string;
  badgeBg: string;
  badgeFg: string;
  shortLabel: string;
  fullLabel: string;
  icon: string;
  monospace: boolean;
}

export function resolveScopeVisual(scope: SearchScope, colors: ThemeColors): ScopeVisualTone {
  const dark = isDarkSurface(colors.surface0);
  switch (scope) {
    case "user": {
      const fg = readableTintText(colors.accent, dark, colors.foreground);
      return {
        railColor: fg,
        badgeBg: withAlpha(colors.accent, dark ? 0.24 : 0.13),
        badgeFg: fg,
        shortLabel: "用户",
        fullLabel: "用户输入",
        icon: "User",
        monospace: false,
      };
    }
    case "assistant": {
      // Keep assistant visually distinct from user even in green-accent Paseo themes
      const rail = withAlpha(colors.foreground, dark ? 0.42 : 0.34);
      return {
        railColor: rail,
        badgeBg: colors.surface2,
        badgeFg: colors.foreground,
        shortLabel: "输出",
        fullLabel: "Agent 输出",
        icon: "Bot",
        monospace: false,
      };
    }
    case "tool": {
      const fg = readableTintText(colors.statusWarning, dark, colors.foreground);
      return {
        railColor: fg,
        badgeBg: withAlpha(colors.statusWarning, dark ? 0.22 : 0.14),
        badgeFg: fg,
        shortLabel: "工具",
        fullLabel: "工具调用",
        icon: "Terminal",
        monospace: true,
      };
    }
    case "thinking":
      return {
        railColor: withAlpha(colors.foregroundMuted, 0.55),
        badgeBg: colors.surface2,
        badgeFg: colors.foregroundMuted,
        shortLabel: "思考",
        fullLabel: "思考过程",
        icon: "Brain",
        monospace: false,
      };
    case "meta":
      return {
        railColor: colors.border,
        badgeBg: colors.surface2,
        badgeFg: colors.foregroundMuted,
        shortLabel: "元信息",
        fullLabel: "元数据",
        icon: "Tag",
        monospace: false,
      };
  }
}
