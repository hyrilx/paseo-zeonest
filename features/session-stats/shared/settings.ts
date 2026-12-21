import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const sectionOptions = [
  { id: "context", label: "上下文与缓存健康" },
  { id: "speed", label: "速度与延迟（本轮 vs 均值）" },
  { id: "time", label: "时间占比分布" },
  { id: "tools", label: "工具健康与慢工具" },
  { id: "native", label: "提供方原生指标" },
] as const;

export type InsightSectionId = (typeof sectionOptions)[number]["id"];

export const allSectionIds: readonly InsightSectionId[] = sectionOptions.map(({ id }) => id);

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
export const sectionIdSchema = z.enum(["context", "speed", "time", "tools", "native"]);

const legacyIdleDisplaySchema = z.enum(["icon", "lastTps", "contextPct"]);
const legacyMetricEnum = z.enum(["modelMs", "toolMs", "ttftMs", "averageTps", "tools"]);
const legacyVisibleMetricsSchema = z
  .array(legacyMetricEnum)
  .max(5)
  .refine((values) => new Set(values).size === values.length, "显示指标不能重复");

const ALL_LEGACY_METRICS = ["modelMs", "toolMs", "ttftMs", "averageTps", "tools"] as const;

/**
 * Losslessly maps legacy v0.2.x `visibleMetrics` to `visibleSections` when `visibleSections`
 * is absent. Preserves empty selection and subsets instead of silently re-enabling hidden metrics.
 */
export function mapLegacyVisibleMetrics(legacy: readonly z.infer<typeof legacyMetricEnum>[]): InsightSectionId[] {
  if (legacy.length === 0) return [];
  const set = new Set<string>(legacy);
  const allEnabled = ALL_LEGACY_METRICS.every((metric) => set.has(metric));
  if (allEnabled) return [...allSectionIds];
  const sections: InsightSectionId[] = [];
  if (set.has("averageTps") || set.has("ttftMs")) sections.push("speed");
  if (set.has("modelMs") || set.has("toolMs")) sections.push("time");
  if (set.has("tools")) sections.push("tools");
  return sections;
}

const basePreferencesSchema = z.object({
  showLiveFooter: z.boolean().default(true),
  instantWindowSeconds: instantWindowSchema.default(3),
  showCounts: z.boolean().default(true),
  visibleSections: z
    .array(sectionIdSchema)
    .max(sectionOptions.length)
    .refine((values) => new Set(values).size === values.length, "显示分区不能重复")
    .default([...allSectionIds]),
  missingValues: missingValuesSchema.default("hide"),
});

export const preferencesSchema = z.preprocess((raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  if ("visibleSections" in record || !("visibleMetrics" in record)) {
    return record;
  }
  const parsedLegacy = legacyVisibleMetricsSchema.safeParse(record.visibleMetrics);
  if (!parsedLegacy.success) {
    // Propagate invalid legacy value to fail validation explicitly rather than masking corrupt docs.
    return { ...record, visibleSections: record.visibleMetrics };
  }
  const { visibleMetrics: _legacy, ...rest } = record;
  return {
    ...rest,
    visibleSections: mapLegacyVisibleMetrics(parsedLegacy.data),
  };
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

export const preferences = defineSettings({
  id: "session-stats-preferences",
  scope: "host",
  version: 2,
  schema: preferencesSchema,
  migrate: (values, fromVersion) => {
    if (fromVersion !== 1) throw new Error("不支持的会话洞察配置版本");
    return migrateV1Preferences(values);
  },
});
