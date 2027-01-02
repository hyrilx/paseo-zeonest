import type { PluginTheme } from "@getpaseo/plugin";
import { Platform } from "react-native";
import type { FlowTag } from "../../shared/contracts";
import type { CockpitBucket } from "../../shared/triage";

export interface CockpitPalette {
  isDark: boolean;
  surface0: string;
  surface1: string;
  surface2: string;
  surfaceHover: string;
  surfaceSelected: string;
  border: string;
  borderSoft: string;
  hairline: string;
  fg: string;
  fgSecondary: string;
  fgMuted: string;
  fgSubtle: string;
  accent: string;
  accentFg: string;
  success: string;
  warning: string;
  danger: string;
  info: string;
  snooze: string;
  accentSoft: string;
  accentBorder: string;
  successSoft: string;
  successBorder: string;
  warningSoft: string;
  warningTint: string;
  warningBorder: string;
  dangerSoft: string;
  dangerTint: string;
  dangerBorder: string;
  infoSoft: string;
  infoBorder: string;
  snoozeSoft: string;
  snoozeBorder: string;
  monoFont: string;
  fontXs: number;
  fontSm: number;
  fontBase: number;
  fontLg: number;
  fontCode: number;
}

export const TABULAR_NUMS = ["tabular-nums"] as const;

type ThemeWithFontSize = PluginTheme & {
  readonly fontSize?: {
    readonly sm?: number;
    readonly base?: number;
    readonly lg?: number;
    readonly code?: number;
  };
};

interface ParsedRgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColorRgba(color: string): ParsedRgba | null {
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return {
      r: Number.parseInt(trimmed.slice(1, 3), 16),
      g: Number.parseInt(trimmed.slice(3, 5), 16),
      b: Number.parseInt(trimmed.slice(5, 7), 16),
      a: 1,
    };
  }
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) {
    return {
      r: Number.parseInt(trimmed.slice(1, 3), 16),
      g: Number.parseInt(trimmed.slice(3, 5), 16),
      b: Number.parseInt(trimmed.slice(5, 7), 16),
      a: Number.parseInt(trimmed.slice(7, 9), 16) / 255,
    };
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed.slice(1, 2);
    const g = trimmed.slice(2, 3);
    const b = trimmed.slice(3, 4);
    return {
      r: Number.parseInt(r + r, 16),
      g: Number.parseInt(g + g, 16),
      b: Number.parseInt(b + b, 16),
      a: 1,
    };
  }
  const rgbMatch =
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9]*\.?[0-9]+))?\s*\)$/.exec(
      trimmed,
    );
  if (rgbMatch) {
    const parsedAlpha = rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1;
    return {
      r: Math.min(255, Number(rgbMatch[1])),
      g: Math.min(255, Number(rgbMatch[2])),
      b: Math.min(255, Number(rgbMatch[3])),
      a: Number.isFinite(parsedAlpha) ? Math.max(0, Math.min(1, parsedAlpha)) : 1,
    };
  }
  return null;
}

function isDarkSurface(surfaceColor: string): boolean {
  const rgba = parseColorRgba(surfaceColor);
  if (!rgba) return true;
  const luminance = (0.299 * rgba.r + 0.587 * rgba.g + 0.114 * rgba.b) / 255;
  return luminance < 0.5;
}

export function withAlpha(color: string, alpha: number, fallback: string): string {
  const rgba = parseColorRgba(color);
  if (!rgba) return fallback;
  const combined = Math.max(0, Math.min(1, Number((rgba.a * alpha).toFixed(4))));
  return `rgba(${rgba.r}, ${rgba.g}, ${rgba.b}, ${combined})`;
}

export function buildCockpitPalette(theme: PluginTheme): CockpitPalette {
  const c = theme.colors;
  const f = (theme as ThemeWithFontSize).fontSize;
  const isDark = isDarkSurface(c.surface0);
  const byMode = <T,>(dark: T, light: T): T => (isDark ? dark : light);

  // Quiet Paseo-aligned layering: subtle alpha tints, preserve host rgba border delicacy!
  const softAlpha = byMode(0.12, 0.09);
  const tintAlpha = byMode(0.075, 0.065);
  const borderAlpha = byMode(0.28, 0.22);

  const info = byMode("#60a5fa", "#2563eb");
  const snooze = byMode("#a78bfa", "#7c3aed");

  const parsedBorder = parseColorRgba(c.border);
  const borderAlreadyTranslucent = Boolean(parsedBorder && parsedBorder.a < 0.8);
  const hairline = borderAlreadyTranslucent
    ? withAlpha(c.border, byMode(0.85, 0.88), c.border)
    : withAlpha(c.border, byMode(0.48, 0.58), c.border);
  const borderSoft = borderAlreadyTranslucent
    ? c.border
    : withAlpha(c.border, byMode(0.72, 0.78), c.border);
  const fgSecondary = withAlpha(c.foreground, byMode(0.86, 0.84), c.foreground);
  const fgSubtle = withAlpha(c.foregroundMuted, byMode(0.72, 0.76), c.foregroundMuted);

  const surfaceHover = withAlpha(c.foreground, byMode(0.045, 0.04), c.surface1);
  const surfaceSelected = withAlpha(c.foreground, byMode(0.085, 0.068), c.surface2);

  const fontSm = f?.sm ?? 11.5;

  return {
    isDark,
    surface0: c.surface0,
    surface1: c.surface1,
    surface2: c.surface2,
    surfaceHover,
    surfaceSelected,
    border: c.border,
    borderSoft,
    hairline,
    fg: c.foreground,
    fgSecondary,
    fgMuted: c.foregroundMuted,
    fgSubtle,
    accent: c.accent,
    accentFg: c.accentForeground,
    success: c.statusSuccess,
    warning: c.statusWarning,
    danger: c.statusDanger,
    info,
    snooze,
    accentSoft: withAlpha(c.accent, softAlpha, c.surface2),
    accentBorder: withAlpha(c.accent, borderAlpha, c.border),
    successSoft: withAlpha(c.statusSuccess, softAlpha, c.surface2),
    successBorder: withAlpha(c.statusSuccess, borderAlpha, c.border),
    warningSoft: withAlpha(c.statusWarning, softAlpha, c.surface2),
    warningTint: withAlpha(c.statusWarning, tintAlpha, c.surface1),
    warningBorder: withAlpha(c.statusWarning, borderAlpha, c.border),
    dangerSoft: withAlpha(c.statusDanger, softAlpha, c.surface2),
    dangerTint: withAlpha(c.statusDanger, tintAlpha, c.surface1),
    dangerBorder: withAlpha(c.statusDanger, borderAlpha, c.border),
    infoSoft: withAlpha(info, softAlpha, c.surface2),
    infoBorder: withAlpha(info, borderAlpha, c.border),
    snoozeSoft: withAlpha(snooze, softAlpha, c.surface2),
    snoozeBorder: withAlpha(snooze, borderAlpha, c.border),
    monoFont: Platform.OS === "ios" ? "Menlo" : "monospace",
    fontXs: Math.max(10, Math.round((fontSm - 0.5) * 2) / 2),
    fontSm,
    fontBase: f?.base ?? 13,
    fontLg: f?.lg ?? 15,
    fontCode: f?.code ?? 12,
  };
}

export function bucketToneColor(bucket: CockpitBucket, p: CockpitPalette): string {
  switch (bucket) {
    case "decision":
      return p.warning;
    case "alert":
      return p.danger;
    case "review":
      return p.accent;
    case "running":
      return p.success;
    case "snoozed":
      return p.snooze;
    case "idle":
    case "dormant":
    default:
      return p.fgSubtle;
  }
}

export function bucketSoftColors(
  bucket: CockpitBucket,
  p: CockpitPalette,
): { bg: string; border: string; fg: string } {
  switch (bucket) {
    case "decision":
      return { bg: p.warningSoft, border: p.warningBorder, fg: p.warning };
    case "alert":
      return { bg: p.dangerSoft, border: p.dangerBorder, fg: p.danger };
    case "review":
      return { bg: p.accentSoft, border: p.accentBorder, fg: p.accent };
    case "running":
      return { bg: p.successSoft, border: p.successBorder, fg: p.success };
    case "snoozed":
      return { bg: p.snoozeSoft, border: p.snoozeBorder, fg: p.snooze };
    case "idle":
    case "dormant":
    default:
      return { bg: p.surface1, border: p.hairline, fg: p.fgMuted };
  }
}

export function isUrgentBucket(bucket: CockpitBucket): boolean {
  return bucket === "decision" || bucket === "alert";
}

export function urgentRowTint(bucket: CockpitBucket, p: CockpitPalette): string | undefined {
  if (bucket === "decision") return p.warningTint;
  if (bucket === "alert") return p.dangerTint;
  return undefined;
}

export function flowTagToneColors(
  tag: FlowTag,
  p: CockpitPalette,
): { bg: string; border: string; fg: string } {
  switch (tag) {
    case "followup":
      return { bg: p.warningSoft, border: p.warningBorder, fg: p.warning };
    case "reviewing":
      return { bg: p.infoSoft, border: p.infoBorder, fg: p.info };
    case "blocked":
      return { bg: p.dangerSoft, border: p.dangerBorder, fg: p.danger };
    case "ready":
      return { bg: p.successSoft, border: p.successBorder, fg: p.success };
    default:
      return { bg: p.surface2, border: p.hairline, fg: p.fgMuted };
  }
}

export function bucketIconName(bucket: CockpitBucket): string {
  switch (bucket) {
    case "decision":
      return "ShieldAlert";
    case "alert":
      return "AlertTriangle";
    case "review":
      return "Eye";
    case "running":
      return "Activity";
    case "snoozed":
      return "Clock";
    case "idle":
      return "Circle";
    case "dormant":
    default:
      return "Moon";
  }
}
