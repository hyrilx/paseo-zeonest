import { z } from "zod";
import { DEFAULT_USAGE_ICON, USAGE_ICON_IDS, type UsageIconId } from "./icons";

export const STRATEGY_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/;
export const METRIC_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
export const MAX_STRATEGIES = 32;
export const MAX_WINDOWS = 8;
export const MAX_BALANCES = 8;
export const MAX_DETAILS = 12;
export const MAX_HEADERS = 20;

export const usageIconIdSchema = z
  .string()
  .refine((value): value is UsageIconId => (USAGE_ICON_IDS as readonly string[]).includes(value), {
    message: "请选择受支持的图标。",
  });

export const httpMethodSchema = z.enum(["GET", "POST"]);
export type HttpMethod = z.infer<typeof httpMethodSchema>;

export const authTypeSchema = z.enum(["bearer", "header", "query", "none"]);
export type AuthType = z.infer<typeof authTypeSchema>;

export const refreshModeSchema = z.enum(["automatic", "manual"]);
export type RefreshMode = z.infer<typeof refreshModeSchema>;

export const headerEntrySchema = z.object({
  name: z.string().trim().min(1, "请求头名称不能为空").max(120),
  value: z.string().max(4096),
});
export type HeaderEntry = z.infer<typeof headerEntrySchema>;

export const secondaryRequestSchema = z.object({
  enabled: z.boolean().default(false),
  method: httpMethodSchema.default("GET"),
  endpoint: z.string().trim().max(2048).default(""),
  body: z.string().max(32768).default(""),
});
export type SecondaryRequestConfig = z.infer<typeof secondaryRequestSchema>;

export const requestConfigSchema = z.object({
  method: httpMethodSchema.default("GET"),
  endpoint: z
    .string()
    .trim()
    .min(1, "请填写网关接口地址")
    .max(2048)
    .refine((value) => /^https?:\/\//i.test(value), {
      message: "接口地址须以 http:// 或 https:// 开头",
    }),
  authType: authTypeSchema.default("bearer"),
  authParamName: z.string().trim().max(120).default("x-api-key"),
  apiKey: z.string().max(4096).default(""),
  headers: z.array(headerEntrySchema).max(MAX_HEADERS).default([]),
  body: z.string().max(32768).default(""),
  timeoutMs: z.number().int().min(1000).max(18000).default(15000),
  secondary: secondaryRequestSchema.default({
    enabled: false,
    method: "GET",
    endpoint: "",
    body: "",
  }),
});
export type RequestConfig = z.infer<typeof requestConfigSchema>;

export const resetModeSchema = z.enum([
  "none",
  "field_iso",
  "field_unix_s",
  "field_unix_ms",
  "field_relative_s",
  "daily",
  "weekly",
  "monthly",
  "rolling",
  "formula",
]);
export type ResetMode = z.infer<typeof resetModeSchema>;

export const timeHHmmSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "时间格式须为 HH:mm（例如 00:00 或 08:30）");

export const resetRuleSchema = z.object({
  mode: resetModeSchema.default("none"),
  /** Formula used by field_* / formula / rolling anchor modes. */
  formula: z.string().max(1024).default(""),
  /** HH:mm time-of-day for daily / weekly / monthly resets. */
  time: timeHHmmSchema.default("00:00"),
  /** Timezone identifier: "local", "UTC", IANA name ("Asia/Shanghai"), or fixed offset ("UTC+8"). */
  timezone: z.string().trim().min(1).max(64).default("UTC"),
  /** 0 = Sunday .. 6 = Saturday (for weekly mode). */
  weekday: z.number().int().min(0).max(6).default(1),
  /** 1..31 (for monthly mode, clamped to month length). */
  dayOfMonth: z.number().int().min(1).max(31).default(1),
  /** Rolling cycle length in minutes (for rolling mode, e.g. 300 = 5 hours). */
  intervalMinutes: z.number().int().min(1).max(525600).default(300),
});
export type ResetRule = z.infer<typeof resetRuleSchema>;

export const DEFAULT_RESET_RULE: ResetRule = {
  mode: "none",
  formula: "",
  time: "00:00",
  timezone: "UTC",
  weekday: 1,
  dayOfMonth: 1,
  intervalMinutes: 300,
};

export const windowCalcModeSchema = z.enum([
  "used_limit",
  "remaining_limit",
  "direct_pct",
  "formula",
]);
export type WindowCalcMode = z.infer<typeof windowCalcModeSchema>;

export const pctScaleSchema = z.enum(["auto", "0_100", "0_1"]);
export type PctScale = z.infer<typeof pctScaleSchema>;

export const windowRuleSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(METRIC_ID_PATTERN, "窗口标识仅允许字母、数字、点、下划线和连字符"),
  label: z.string().trim().min(1, "窗口名称不能为空").max(60),
  shortLabel: z.string().trim().max(16).default(""),
  summary: z.boolean().default(true),
  mode: windowCalcModeSchema.default("used_limit"),
  usedFormula: z.string().max(1024).default(""),
  remainingFormula: z.string().max(1024).default(""),
  limitFormula: z.string().max(1024).default(""),
  pctFormula: z.string().max(1024).default(""),
  pctScale: pctScaleSchema.default("auto"),
  /** Optional explicit window duration in seconds (overrides inferred reset duration). */
  durationSeconds: z.number().int().min(60).max(31_536_000).nullable().default(null),
  reset: resetRuleSchema.default(DEFAULT_RESET_RULE),
});
export type WindowRule = z.infer<typeof windowRuleSchema>;

export const balanceUnitSchema = z.enum(["usd", "credits", "requests", "tokens"]);
export type BalanceUnit = z.infer<typeof balanceUnitSchema>;

export const balanceRuleSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(METRIC_ID_PATTERN, "余额标识仅允许字母、数字、点、下划线和连字符"),
  label: z.string().trim().min(1, "余额名称不能为空").max(60),
  unit: balanceUnitSchema.default("usd"),
  usedFormula: z.string().max(1024).default(""),
  remainingFormula: z.string().max(1024).default(""),
  limitFormula: z.string().max(1024).default(""),
  reset: resetRuleSchema.default(DEFAULT_RESET_RULE),
});
export type BalanceRule = z.infer<typeof balanceRuleSchema>;

export const detailRuleSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(METRIC_ID_PATTERN, "明细标识仅允许字母、数字、点、下划线和连字符"),
  label: z.string().trim().min(1, "明细标签不能为空").max(60),
  valueFormula: z.string().trim().min(1, "请填写明细表达式").max(1024),
});
export type DetailRule = z.infer<typeof detailRuleSchema>;

const strategyBaseSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(STRATEGY_ID_PATTERN, "策略 ID 须为小写字母或数字开头，仅含 a-z、0-9、._-（最多 48 字符）"),
  name: z.string().trim().min(1, "请填写策略名称").max(60),
  icon: usageIconIdSchema.default(DEFAULT_USAGE_ICON),
  enabled: z.boolean().default(true),
  refresh: refreshModeSchema.default("automatic"),
  /** Optional static badge or formula (prefix with "=" to evaluate as formula). */
  planLabel: z.string().trim().max(256).default(""),
  /** Optional static footer label or formula (prefix with "=" to evaluate as formula). */
  accountLabel: z.string().trim().max(256).default(""),
  request: requestConfigSchema,
  windows: z.array(windowRuleSchema).max(MAX_WINDOWS).default([]),
  balances: z.array(balanceRuleSchema).max(MAX_BALANCES).default([]),
  details: z.array(detailRuleSchema).max(MAX_DETAILS).default([]),
  updatedAt: z.number().finite().default(0),
});

function validateStrategyCrossFields(
  strategy: {
    windows: readonly { id: string }[];
    balances: readonly { id: string }[];
    details: readonly { id: string }[];
    request: {
      authType: AuthType;
      authParamName: string;
      secondary: { enabled: boolean; endpoint: string };
    };
  },
  ctx: z.RefinementCtx,
): void {
  const windowIds = new Set<string>();
  strategy.windows.forEach((win, index) => {
    if (windowIds.has(win.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["windows", index, "id"],
        message: `窗口标识「${win.id}」重复`,
      });
    }
    windowIds.add(win.id);
  });
  const balanceIds = new Set<string>();
  strategy.balances.forEach((bal, index) => {
    if (balanceIds.has(bal.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["balances", index, "id"],
        message: `余额标识「${bal.id}」重复`,
      });
    }
    balanceIds.add(bal.id);
  });
  const detailIds = new Set<string>();
  strategy.details.forEach((det, index) => {
    if (detailIds.has(det.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["details", index, "id"],
        message: `明细标识「${det.id}」重复`,
      });
    }
    detailIds.add(det.id);
  });
  if (strategy.request.secondary.enabled && !/^https?:\/\//i.test(strategy.request.secondary.endpoint)) {
    ctx.addIssue({
      code: "custom",
      path: ["request", "secondary", "endpoint"],
      message: "已启用附加请求时，接口地址须以 http:// 或 https:// 开头",
    });
  }
  if (strategy.request.authType === "header" && !strategy.request.authParamName.trim()) {
    ctx.addIssue({
      code: "custom",
      path: ["request", "authParamName"],
      message: "自定义请求头鉴权须填写请求头名称",
    });
  }
  if (strategy.request.authType === "query" && !strategy.request.authParamName.trim()) {
    ctx.addIssue({
      code: "custom",
      path: ["request", "authParamName"],
      message: "Query 参数鉴权须填写参数名",
    });
  }
}

export const strategySchema = strategyBaseSchema.superRefine(validateStrategyCrossFields);

export type UsageStrategy = z.infer<typeof strategySchema>;

export const strategyStoreSchema = z.object({
  version: z.literal(1).default(1),
  strategies: z.array(strategySchema).max(MAX_STRATEGIES).default([]),
});
export type StrategyStoreData = z.infer<typeof strategyStoreSchema>;

/** Strategy DTO returned to client UI: raw apiKey is stripped and replaced with mask info. */
export const publicRequestConfigSchema = requestConfigSchema.omit({ apiKey: true }).extend({
  hasApiKey: z.boolean(),
  apiKeyPreview: z.string(),
});
export type PublicRequestConfig = z.infer<typeof publicRequestConfigSchema>;

export const publicStrategySchema = strategyBaseSchema.omit({ request: true }).extend({
  request: publicRequestConfigSchema,
});
export type PublicUsageStrategy = z.infer<typeof publicStrategySchema>;

/** Input for creating/updating a strategy from client UI. */
export const strategyWriteInputSchema = strategyBaseSchema
  .omit({ updatedAt: true })
  .extend({
    keepExistingKey: z.boolean().default(false),
  })
  .superRefine(validateStrategyCrossFields);
export type StrategyWriteInput = z.infer<typeof strategyWriteInputSchema>;

/** Sanitized export/import template (no secrets). */
export const exportedStrategySchema = strategyBaseSchema
  .omit({ updatedAt: true, request: true })
  .extend({
    request: requestConfigSchema.omit({ apiKey: true }),
  })
  .superRefine(validateStrategyCrossFields);
export type ExportedStrategy = z.infer<typeof exportedStrategySchema>;

export const registeredSourceSnapshotSchema = z.object({
  id: z.string(),
  sourceId: z.string(),
  name: z.string(),
  icon: usageIconIdSchema,
  refresh: refreshModeSchema,
});
export type RegisteredSourceSnapshot = z.infer<typeof registeredSourceSnapshotSchema>;

export function usageSourceIdForStrategy(strategyId: string): string {
  return `custom-usage.${strategyId}`;
}

export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}••••`;
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function toPublicStrategy(strategy: UsageStrategy): PublicUsageStrategy {
  const { apiKey, ...restRequest } = strategy.request;
  return {
    ...strategy,
    request: {
      ...restRequest,
      hasApiKey: apiKey.trim().length > 0,
      apiKeyPreview: maskSecret(apiKey),
    },
  };
}

export function toExportedStrategy(
  strategy: PublicUsageStrategy | UsageStrategy | StrategyWriteInput,
): ExportedStrategy {
  const req = strategy.request;
  return {
    id: strategy.id,
    name: strategy.name,
    icon: strategy.icon,
    enabled: strategy.enabled,
    refresh: strategy.refresh,
    planLabel: strategy.planLabel,
    accountLabel: strategy.accountLabel,
    request: {
      method: req.method,
      endpoint: req.endpoint,
      authType: req.authType,
      authParamName: req.authParamName,
      headers: req.headers.map((header) => ({
        name: header.name,
        value: /authorization|cookie|token|key|secret/i.test(header.name) ? "" : header.value,
      })),
      body: req.body,
      timeoutMs: req.timeoutMs,
      secondary: { ...req.secondary },
    },
    windows: strategy.windows.map((win) => ({ ...win, reset: { ...win.reset } })),
    balances: strategy.balances.map((bal) => ({ ...bal, reset: { ...bal.reset } })),
    details: strategy.details.map((det) => ({ ...det })),
  };
}

export function slugifyStrategyId(name: string, existingIds: readonly string[] = []): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+/g, "-")
    .replace(/[-_.]+$/, "")
    .slice(0, 40);
  const seed = base || "monitor";
  if (!existingIds.includes(seed)) return seed;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${seed.slice(0, 42)}-${i}`;
    if (!existingIds.includes(candidate)) return candidate;
  }
  return `${seed.slice(0, 36)}-${Date.now().toString(36)}`;
}

export function computePendingReloadReasons(
  strategies: readonly Pick<UsageStrategy, "id" | "name" | "icon" | "refresh">[],
  registered: readonly RegisteredSourceSnapshot[],
): string[] {
  const byId = new Map(registered.map((item) => [item.id, item]));
  const currentIds = new Set(strategies.map((item) => item.id));
  const reasons: string[] = [];

  for (const strategy of strategies) {
    const snapshot = byId.get(strategy.id);
    if (!snapshot) {
      reasons.push(`新增策略「${strategy.name}」尚未注册到 Paseo 用量源`);
      continue;
    }
    const diffs: string[] = [];
    if (snapshot.name !== strategy.name) diffs.push("名称");
    if (snapshot.icon !== strategy.icon) diffs.push("图标");
    if (snapshot.refresh !== strategy.refresh) diffs.push("刷新模式");
    if (diffs.length > 0) {
      reasons.push(`策略「${strategy.name}」的${diffs.join("、")}已变更`);
    }
  }

  for (const snapshot of registered) {
    if (!currentIds.has(snapshot.id)) {
      reasons.push(`已删除策略「${snapshot.name}」的旧用量源仍在当前进程中`);
    }
  }

  return reasons;
}
