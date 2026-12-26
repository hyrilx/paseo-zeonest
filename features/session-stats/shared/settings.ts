import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const categoryOptions = [
  { id: "speed", label: "速度与耗时" },
  { id: "context", label: "上下文与记忆" },
  { id: "usage", label: "用量与缓存" },
  { id: "tools", label: "工具与执行" },
] as const;

export type InsightCategoryId = (typeof categoryOptions)[number]["id"];

export const allCategoryIds: readonly InsightCategoryId[] = categoryOptions.map(({ id }) => id);

export const missingValueOptions = [
  { value: "hide", label: "隐藏" },
  { value: "label", label: "显示「未采集」" },
] as const;

export const instantWindowOptions = [
  { value: "1", label: "1 秒" },
  { value: "3", label: "3 秒" },
  { value: "5", label: "5 秒" },
] as const;

export const missingValuesSchema = z.enum(["hide", "label"]);
export const instantWindowSchema = z.union([z.literal(1), z.literal(3), z.literal(5)]);
export const categoryIdSchema = z.enum(["speed", "context", "usage", "tools"]);

const legacyIdleDisplaySchema = z.enum(["icon", "lastTps", "contextPct"]);
const legacyMetricEnum = z.enum(["modelMs", "toolMs", "ttftMs", "averageTps", "tools"]);
const legacySectionEnum = z.enum(["context", "speed", "time", "tools", "native"]);

const legacyVisibleMetricsSchema = z
  .array(legacyMetricEnum)
  .max(5)
  .refine((values) => new Set(values).size === values.length, "显示指标不能重复");

const legacyVisibleSectionsSchema = z
  .array(legacySectionEnum)
  .max(5)
  .refine((values) => new Set(values).size === values.length, "显示分区不能重复");

const ALL_LEGACY_METRICS = ["modelMs", "toolMs", "ttftMs", "averageTps", "tools"] as const;
const ALL_LEGACY_SECTIONS = ["context", "speed", "time", "tools", "native"] as const;

/**
 * Losslessly maps v2 / v0.3 `visibleSections` to v3 orthogonal `visibleCategories`.
 * Empty selection stays empty; full selection enables all 4 categories; subsets map semantically.
 */
export function mapLegacyVisibleSections(legacy: readonly z.infer<typeof legacySectionEnum>[]): InsightCategoryId[] {
  if (legacy.length === 0) return [];
  const set = new Set<string>(legacy);
  const allEnabled = ALL_LEGACY_SECTIONS.every((section) => set.has(section));
  if (allEnabled) return [...allCategoryIds];
  const categories: InsightCategoryId[] = [];
  if (set.has("speed") || set.has("time")) categories.push("speed");
  if (set.has("context")) categories.push("context");
  if (set.has("context") || set.has("native")) categories.push("usage");
  if (set.has("tools")) categories.push("tools");
  return categories;
}

/**
 * Losslessly maps legacy v0.2.x `visibleMetrics` directly to v3 `visibleCategories`.
 * Preserves empty selection and subsets without re-enabling hidden categories.
 */
export function mapLegacyVisibleMetrics(legacy: readonly z.infer<typeof legacyMetricEnum>[]): InsightCategoryId[] {
  if (legacy.length === 0) return [];
  const set = new Set<string>(legacy);
  const allEnabled = ALL_LEGACY_METRICS.every((metric) => set.has(metric));
  if (allEnabled) return [...allCategoryIds];
  const categories: InsightCategoryId[] = [];
  if (set.has("averageTps") || set.has("ttftMs") || set.has("modelMs") || set.has("toolMs")) {
    categories.push("speed");
  }
  if (set.has("tools")) categories.push("tools");
  return categories;
}

const basePreferencesSchema = z.object({
  showLiveFooter: z.boolean().default(true),
  instantWindowSeconds: instantWindowSchema.default(3),
  showCounts: z.boolean().default(true),
  visibleCategories: z
    .array(categoryIdSchema)
    .max(categoryOptions.length)
    .refine((values) => new Set(values).size === values.length, "显示类别不能重复")
    .default([...allCategoryIds]),
  missingValues: missingValuesSchema.default("hide"),
  enableLocalEnrichment: z.boolean().default(true),
  antigravityDataDir: z
    .string()
    .trim()
    .max(512, "目录路径过长")
    .refine((value) => !value.includes("\0"), "目录路径不能包含非法空字符")
    .default(""),
});

export const preferencesSchema = z.preprocess((raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  if ("visibleCategories" in record) {
    const { visibleSections: _s, visibleMetrics: _m, ...rest } = record;
    return rest;
  }
  if ("visibleSections" in record) {
    const parsedSections = legacyVisibleSectionsSchema.safeParse(record.visibleSections);
    if (!parsedSections.success) {
      return { ...record, visibleCategories: record.visibleSections };
    }
    const { visibleSections: _s, visibleMetrics: _m, ...rest } = record;
    return {
      ...rest,
      visibleCategories: mapLegacyVisibleSections(parsedSections.data),
    };
  }
  if ("visibleMetrics" in record) {
    const parsedMetrics = legacyVisibleMetricsSchema.safeParse(record.visibleMetrics);
    if (!parsedMetrics.success) {
      return { ...record, visibleCategories: record.visibleMetrics };
    }
    const { visibleMetrics: _m, ...rest } = record;
    return {
      ...rest,
      visibleCategories: mapLegacyVisibleMetrics(parsedMetrics.data),
    };
  }
  return record;
}, basePreferencesSchema);

export type Preferences = z.infer<typeof preferencesSchema>;
export type InstantWindowSeconds = z.infer<typeof instantWindowSchema>;

function migrateV1Preferences(raw: unknown): Preferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("无效的会话洞察旧版配置文档");
  }
  const record = raw as Record<string, unknown>;
  if ("idleDisplay" in record && record.idleDisplay !== undefined) {
    legacyIdleDisplaySchema.parse(record.idleDisplay);
  }
  if ("showPhaseInPill" in record && record.showPhaseInPill !== undefined) {
    z.boolean().parse(record.showPhaseInPill);
  }
  const { idleDisplay: _idleDisplay, showPhaseInPill: _showPhaseInPill, ...rest } = record;
  return preferencesSchema.parse(rest);
}

function migrateV2Preferences(raw: unknown): Preferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("无效的会话洞察 v2 配置文档");
  }
  return preferencesSchema.parse(raw);
}

function migrateV3Preferences(raw: unknown): Preferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("无效的会话洞察 v3 配置文档");
  }
  return preferencesSchema.parse(raw);
}

export const preferences = defineSettings({
  id: "session-stats-preferences",
  scope: "host",
  version: 4,
  schema: preferencesSchema,
  migrate: (values, fromVersion) => {
    if (fromVersion === 1) return migrateV1Preferences(values);
    if (fromVersion === 2) return migrateV2Preferences(values);
    if (fromVersion === 3) return migrateV3Preferences(values);
    throw new Error("不支持的会话洞察配置版本");
  },
});
