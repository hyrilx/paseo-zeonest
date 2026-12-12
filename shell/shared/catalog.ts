/** Only presentation metadata. Feature implementation uses the native Paseo SDK. */
export interface FeatureMetadata {
  id: string;
  name: string;
  description: string;
  version: string;
  tags: readonly string[];
  author: string;
}

export type CatalogTagGroupKey = "ecosystem" | "domain" | "surface" | "other";

export interface CatalogTagEntry {
  tag: string;
  count: number;
}

export interface CatalogTagGroup {
  key: CatalogTagGroupKey;
  label: string;
  tags: readonly CatalogTagEntry[];
}

export interface FeatureDomainGroup {
  key: string;
  label: string;
  icon: string;
  features: readonly FeatureMetadata[];
}

export interface FeatureTagSlots {
  domain: string | null;
  ecosystem: string | null;
  surface: string | null;
}

export const CANONICAL_DOMAIN_ORDER = [
  "开发构建",
  "效率工具",
  "对话展示",
  "观测分析",
  "配置与服务",
] as const;

const DOMAIN_ICONS: Readonly<Record<string, string>> = {
  开发构建: "Hammer",
  效率工具: "Zap",
  对话展示: "MessageSquare",
  观测分析: "Activity",
  配置与服务: "SlidersHorizontal",
};

export function resolveDomainIconName(domain: string | null | undefined): string {
  if (!domain) return "Blocks";
  return DOMAIN_ICONS[domain] ?? "Blocks";
}

export function extractFeatureTagSlots(feature: FeatureMetadata): FeatureTagSlots {
  return {
    domain: feature.tags[0] ?? null,
    ecosystem: feature.tags[1] ?? null,
    surface: feature.tags[2] ?? null,
  };
}

/**
 * Group features by their canonical domain tag (`tags[0]`), ordered by `CANONICAL_DOMAIN_ORDER`,
 * followed by any custom domains in locale order and an "其他" fallback bucket for untagged entries.
 */
export function groupFeaturesByDomain(features: readonly FeatureMetadata[]): FeatureDomainGroup[] {
  const buckets = new Map<string, FeatureMetadata[]>();
  for (const feature of features) {
    const domain = feature.tags[0]?.trim() || "其他";
    const list = buckets.get(domain);
    if (list) list.push(feature);
    else buckets.set(domain, [feature]);
  }

  const orderedKeys: string[] = [];
  for (const domain of CANONICAL_DOMAIN_ORDER) {
    if (buckets.has(domain)) orderedKeys.push(domain);
  }
  const extraKeys = Array.from(buckets.keys())
    .filter((key) => key !== "其他" && !orderedKeys.includes(key))
    .sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  orderedKeys.push(...extraKeys);
  if (buckets.has("其他")) orderedKeys.push("其他");

  return orderedKeys.map((key) => ({
    key,
    label: key,
    icon: resolveDomainIconName(key),
    features: buckets.get(key) ?? [],
  }));
}

const SLOT_GROUPS: ReadonlyArray<{ slot: number; key: CatalogTagGroupKey; label: string }> = [
  { slot: 1, key: "ecosystem", label: "生态" },
  { slot: 0, key: "domain", label: "领域" },
  { slot: 2, key: "surface", label: "入口" },
];

/**
 * Group catalog tags by their canonical positional dimensions ([领域, 生态, 入口?]),
 * presenting ecosystem first for fast provider filtering, followed by domain and surface.
 */
export function collectCatalogTagGroups(featureCatalog: readonly FeatureMetadata[]): CatalogTagGroup[] {
  const counts = new Map<string, number>();
  for (const feature of featureCatalog) {
    const uniqueInFeature = new Set(feature.tags);
    for (const tag of uniqueInFeature) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  if (counts.size === 0) return [];

  const assigned = new Set<string>();
  const groups: CatalogTagGroup[] = [];

  const sortTags = (tags: Iterable<string>): CatalogTagEntry[] =>
    Array.from(tags)
      .map((tag) => ({ tag, count: counts.get(tag) ?? 0 }))
      .sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag, "zh-Hans-CN"));

  for (const { slot, key, label } of SLOT_GROUPS) {
    const slotTags = new Set<string>();
    for (const feature of featureCatalog) {
      const tag = feature.tags[slot];
      if (tag && !assigned.has(tag)) slotTags.add(tag);
    }
    if (slotTags.size > 0) {
      for (const tag of slotTags) assigned.add(tag);
      groups.push({ key, label, tags: sortTags(slotTags) });
    }
  }

  const remaining = new Set<string>();
  for (const tag of counts.keys()) {
    if (!assigned.has(tag)) remaining.add(tag);
  }
  if (remaining.size > 0) {
    groups.push({ key: "other", label: "其他", tags: sortTags(remaining) });
  }

  return groups;
}
