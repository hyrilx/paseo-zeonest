import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const TAB_AUTO_NAMING_METADATA_KEY = "zeonest.tabAutoNaming";
export const TAB_AUTO_NAMING_HELPER_METADATA_KEY = "zeonest.tabAutoNaming.helper";
export const MAX_PASEO_AGENT_TITLE_CHARS = 200;

export const namingEngineSchema = z.enum(["paseo", "http"]);
export const paseoModelModeSchema = z.enum(["follow_agent", "fixed"]);
export const httpProtocolSchema = z.enum(["openai", "anthropic"]);
export const triggerModeSchema = z.enum(["after_first_turn", "on_first_message", "periodic"]);
export const overwritePolicySchema = z.enum(["smart", "empty_only", "always"]);
export const titleLanguageSchema = z.enum(["auto", "zh", "en"]);

export const tabAutoNamingPreferencesSchema = z.object({
  engine: namingEngineSchema.default("paseo"),
  paseoModelMode: paseoModelModeSchema.default("follow_agent"),
  paseoProviderModel: z.string().max(240).default(""),
  paseoThinkingOptionId: z.string().max(80).default(""),
  httpProtocol: httpProtocolSchema.default("openai"),
  httpBaseUrl: z.string().max(500).default(""),
  httpModel: z.string().max(240).default(""),
  httpTimeoutMs: z.number().int().min(3000).max(60000).default(15000),
  triggerMode: triggerModeSchema.default("after_first_turn"),
  periodicIntervalTurns: z.number().int().min(2).max(20).default(3),
  maxAutoRenames: z.number().int().min(1).max(10).default(3),
  includeSubagents: z.boolean().default(false),
  overwritePolicy: overwritePolicySchema.default("smart"),
  maxLength: z.number().int().min(6).max(80).default(18),
  language: titleLanguageSchema.default("auto"),
  includeEmoji: z.boolean().default(false),
  extraPrompt: z.string().max(2000).default(""),
  contextTurns: z.number().int().min(1).max(10).default(3),
  maxContextChars: z.number().int().min(500).max(16000).default(4000),
});

export type NamingEngine = z.infer<typeof namingEngineSchema>;
export type PaseoModelMode = z.infer<typeof paseoModelModeSchema>;
export type HttpProtocol = z.infer<typeof httpProtocolSchema>;
export type TriggerMode = z.infer<typeof triggerModeSchema>;
export type OverwritePolicy = z.infer<typeof overwritePolicySchema>;
export type TitleLanguage = z.infer<typeof titleLanguageSchema>;
export type TabAutoNamingPreferences = z.infer<typeof tabAutoNamingPreferencesSchema>;

export const preferences = defineSettings({
  id: "tab-auto-naming-preferences",
  scope: "host",
  version: 1,
  schema: tabAutoNamingPreferencesSchema,
});

export interface AgentNamingMetadata {
  lastAutoTitle: string | null;
  namingCount: number;
  lastNamedTurnCount: number;
  initialTitleAtCreate: string | null;
  locked: boolean;
  updatedAt: string | null;
}

function readNullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readNonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

export function parseAgentNamingMetadata(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): AgentNamingMetadata {
  const raw = metadata && typeof metadata === "object" && Object.prototype.hasOwnProperty.call(metadata, TAB_AUTO_NAMING_METADATA_KEY)
    ? metadata[TAB_AUTO_NAMING_METADATA_KEY]
    : null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      lastAutoTitle: null,
      namingCount: 0,
      lastNamedTurnCount: 0,
      initialTitleAtCreate: null,
      locked: false,
      updatedAt: null,
    };
  }
  const record = raw as Record<string, unknown>;
  return {
    lastAutoTitle: readNullableString(record.lastAutoTitle),
    namingCount: readNonNegativeInt(record.namingCount),
    lastNamedTurnCount: readNonNegativeInt(record.lastNamedTurnCount),
    initialTitleAtCreate: readNullableString(record.initialTitleAtCreate),
    locked: record.locked === true,
    updatedAt: readNullableString(record.updatedAt),
  };
}

export function isHelperAgentMetadata(
  metadata: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
  return Boolean(
    metadata
    && typeof metadata === "object"
    && Object.prototype.hasOwnProperty.call(metadata, TAB_AUTO_NAMING_HELPER_METADATA_KEY)
    && metadata[TAB_AUTO_NAMING_HELPER_METADATA_KEY] === true,
  );
}
