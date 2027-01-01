import type { PluginTheme } from "@getpaseo/plugin";
import type { CockpitBucket } from "../../shared/triage";

export interface CockpitPalette {
  surface0: string;
  surface1: string;
  surface2: string;
  border: string;
  fg: string;
  fgMuted: string;
  accent: string;
  accentFg: string;
  success: string;
  warning: string;
  danger: string;
  fontSm: number;
  fontBase: number;
  fontLg: number;
  fontCode: number;
}

export function buildCockpitPalette(theme: PluginTheme): CockpitPalette {
  const c = theme.colors;
  const f = theme.fontSize;
  return {
    surface0: c.surface0,
    surface1: c.surface1,
    surface2: c.surface2,
    border: c.border,
    fg: c.foreground,
    fgMuted: c.foregroundMuted,
    accent: c.accent,
    accentFg: c.accentForeground,
    success: c.statusSuccess,
    warning: c.statusWarning,
    danger: c.statusDanger,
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
    case "idle":
      return p.fgMuted;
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
  }
}
