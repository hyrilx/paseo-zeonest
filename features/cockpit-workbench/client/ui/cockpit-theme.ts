import type { PluginTheme } from "@getpaseo/plugin";
import type { FlowTag } from "../../shared/contracts";
import type { CockpitBucket } from "../../shared/triage";

export interface CockpitPalette {
  isDark: boolean;
  surface0: string;
  surface1: string;
  surface2: string;
  border: string;
  hairline: string;
  fg: string;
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
  warningBorder: string;
  dangerSoft: string;
  dangerBorder: string;
  infoSoft: string;
  infoBorder: string;
  snoozeSoft: string;
  snoozeBorder: string;
  fontSm: number;
  fontBase: number;
  fontLg: number;
  fontCode: number;
}

function parseHexRgb(color: string): [number, number, number] | null {
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return [
      Number.parseInt(trimmed.slice(1, 3), 16),
      Number.parseInt(trimmed.slice(3, 5), 16),
      Number.parseInt(trimmed.slice(5, 7), 16),
    ];
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return [
      Number.parseInt(trimmed[1]! + trimmed[1]!, 16),
      Number.parseInt(trimmed[2]! + trimmed[2]!, 16),
      Number.parseInt(trimmed[3]! + trimmed[3]!, 16),
    ];
  }
  const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/.exec(trimmed);
  if (rgbMatch) {
    return [
      Math.min(255, Number(rgbMatch[1])),
      Math.min(255, Number(rgbMatch[2])),
      Math.min(255, Number(rgbMatch[3])),
    ];
  }
  return null;
}

function isDarkSurface(surfaceColor: string): boolean {
  const rgb = parseHexRgb(surfaceColor);
  if (!rgb) return true;
  const luminance = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  return luminance < 0.5;
}

export function withAlpha(color: string, alpha: number, fallback: string): string {
  const rgb = parseHexRgb(color);
  if (!rgb) return fallback;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

export function buildCockpitPalette(theme: PluginTheme): CockpitPalette {
  const c = theme.colors;
  const f = theme.fontSize;
  const isDark = isDarkSurface(c.surface0);
  const softAlpha = isDark ? 0.14 : 0.1;
  const borderAlpha = isDark ? 0.36 : 0.28;
  const info = isDark ? "#60a5fa" : "#2563eb";
  const snooze = isDark ? "#a78bfa" : "#7c3aed";
  const hairline = withAlpha(c.border, isDark ? 0.55 : 0.65, c.border);
  const fgSubtle = withAlpha(c.foregroundMuted, isDark ? 0.72 : 0.78, c.foregroundMuted);

  return {
    isDark,
    surface0: c.surface0,
    surface1: c.surface1,
    surface2: c.surface2,
    border: c.border,
    hairline,
    fg: c.foreground,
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
    warningBorder: withAlpha(c.statusWarning, borderAlpha, c.border),
    dangerSoft: withAlpha(c.statusDanger, softAlpha, c.surface2),
    dangerBorder: withAlpha(c.statusDanger, borderAlpha, c.border),
    infoSoft: withAlpha(info, softAlpha, c.surface2),
    infoBorder: withAlpha(info, borderAlpha, c.border),
    snoozeSoft: withAlpha(snooze, softAlpha, c.surface2),
    snoozeBorder: withAlpha(snooze, borderAlpha, c.border),
    fontSm: f?.sm ?? 11,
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
      return p.fgMuted;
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
      return { bg: p.surface2, border: p.border, fg: p.fgMuted };
  }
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
      return { bg: p.surface2, border: p.border, fg: p.fgMuted };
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
      return "Moon";
  }
}
