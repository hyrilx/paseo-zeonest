import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const COCKPIT_FEATURE_ID = "cockpit-workbench" as const;
export const COCKPIT_SIDEBAR_VIEW_ID = "cockpit-triage" as const;
export const COCKPIT_BRIEF_PANEL_ID = "cockpit-brief" as const;
export const COCKPIT_SETTINGS_ID = "cockpit-workbench-settings" as const;
export const COCKPIT_SIDEBAR_ITEM_ID = "cockpit-workbench-sidebar" as const;

export const COCKPIT_TOGGLE_SIDEBAR_ACTION_ID = "cockpit.toggle-sidebar" as const;
export const COCKPIT_NEXT_URGENT_ACTION_ID = "cockpit.next-urgent" as const;
export const COCKPIT_OPEN_BRIEF_ACTION_ID = "cockpit.open-brief" as const;

export const COCKPIT_DEFAULT_KEYBINDING = "Mod+Alt+C" as const;
export const COCKPIT_BRIEF_KEYBINDING = "Mod+Alt+I" as const;

export const AutoOpenBriefModeSchema = z.enum([
  "urgent_only",
  "when_collapsed",
  "always",
  "manual",
]);
export type AutoOpenBriefMode = z.infer<typeof AutoOpenBriefModeSchema>;

export const DefaultSnoozeMinutesSchema = z.union([
  z.literal(15),
  z.literal(60),
  z.literal(240),
]);
export type SnoozePresetMinutes = z.infer<typeof DefaultSnoozeMinutesSchema>;

export const StaleInactiveDaysSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(3),
  z.literal(7),
  z.literal(14),
  z.literal(30),
]);
export type StaleInactiveDays = z.infer<typeof StaleInactiveDaysSchema>;

export const AiSummaryEngineSchema = z.enum(["paseo", "http"]);
export type AiSummaryEngine = z.infer<typeof AiSummaryEngineSchema>;

export const PaseoModelModeSchema = z.enum(["follow_agent", "fixed"]);
export type PaseoModelMode = z.infer<typeof PaseoModelModeSchema>;

export const HttpProtocolSchema = z.enum(["openai", "anthropic"]);
export type HttpProtocol = z.infer<typeof HttpProtocolSchema>;

export const cockpitPreferencesSchema = z.object({
  // 分诊、联动与未读
  autoMarkReadOnFocus: z.boolean().default(true),
  autoReadDelayMs: z.number().int().min(500).max(15_000).default(2000),
  defaultSnoozeMinutes: DefaultSnoozeMinutesSchema.default(60),
  staleInactiveDays: StaleInactiveDaysSchema.default(7),
  stuckMinutes: z.number().int().min(2).max(60).default(5),
  toolErrorLoopThreshold: z.number().int().min(2).max(10).default(3),
  autoOpenBriefMode: AutoOpenBriefModeSchema.default("urgent_only"),

  // 提醒与提示音
  notifyOnPermission: z.boolean().default(true),
  notifyOnErrorOrStuck: z.boolean().default(true),
  notifyOnFinish: z.boolean().default(false),
  soundEnabled: z.boolean().default(false),

  // 可选 AI 每轮一句话小结（默认关闭）
  aiSummaryEnabled: z.boolean().default(false),
  aiSummaryEngine: AiSummaryEngineSchema.default("paseo"),
  aiDelaySeconds: z.number().int().min(2).max(60).default(6),
  paseoModelMode: PaseoModelModeSchema.default("follow_agent"),
  paseoFixedModel: z.string().trim().max(200).default(""),
  httpProtocol: HttpProtocolSchema.default("openai"),
  httpBaseUrl: z.string().trim().max(500).default("https://api.openai.com/v1"),
  httpModel: z.string().trim().max(200).default(""),
  httpTimeoutMs: z.number().int().min(3_000).max(60_000).default(20_000),
});

export type CockpitPreferences = z.infer<typeof cockpitPreferencesSchema>;

export const defaultCockpitPreferences: CockpitPreferences = cockpitPreferencesSchema.parse({});

export const cockpitPreferences = defineSettings({
  id: "cockpit-workbench-preferences",
  scope: "host",
  version: 1,
  schema: cockpitPreferencesSchema,
});

export function normalizeHttpOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function normalizeHttpBaseUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}
