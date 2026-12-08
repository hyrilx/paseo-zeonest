import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import {
  exportedStrategySchema,
  publicStrategySchema,
  registeredSourceSnapshotSchema,
  strategyWriteInputSchema,
} from "./schema";

const toneSchema = z.enum(["default", "ok", "warning", "danger"]);

const evaluatedWindowSchema = z.object({
  id: z.string(),
  label: z.string(),
  shortLabel: z.string().optional(),
  summary: z.boolean().optional(),
  usedPct: z.number().nullable().optional(),
  remainingPct: z.number().nullable().optional(),
  resetsAt: z.string().nullable().optional(),
  durationSeconds: z.number().optional(),
  tone: toneSchema.optional(),
});

const evaluatedBalanceSchema = z.object({
  id: z.string(),
  label: z.string(),
  used: z.number().nullable().optional(),
  remaining: z.number().nullable().optional(),
  limit: z.number().nullable().optional(),
  unit: z.enum(["usd", "credits", "requests", "tokens"]),
  resetsAt: z.string().nullable().optional(),
  tone: toneSchema.optional(),
});

const evaluatedDetailSchema = z.object({
  id: z.string(),
  label: z.string(),
  value: z.string(),
  tone: toneSchema.optional(),
});

const evaluatedReportSchema = z.object({
  status: z.literal("available"),
  planLabel: z.string().optional(),
  observedAt: z.string().optional(),
  windows: z.array(evaluatedWindowSchema),
  balances: z.array(evaluatedBalanceSchema).optional(),
  details: z.array(evaluatedDetailSchema).optional(),
});

const fieldSuggestionSchema = z.object({
  path: z.string(),
  preview: z.string(),
  valueType: z.enum(["number", "string", "boolean", "null", "array", "object"]),
  numericValue: z.number().nullable(),
});

export const strategiesStateOutputSchema = z.object({
  strategies: z.array(publicStrategySchema),
  registered: z.array(registeredSourceSnapshotSchema),
  pendingReload: z.boolean(),
  pendingReasons: z.array(z.string()),
  featureActive: z.boolean(),
  storePath: z.string(),
});
export type StrategiesStateOutput = z.infer<typeof strategiesStateOutputSchema>;

export const listStrategiesRpc = defineRpc({
  name: "zeonest.custom-usage-monitor.strategies.list",
  input: z.object({}),
  output: strategiesStateOutputSchema,
});

export const saveStrategyRpc = defineRpc({
  name: "zeonest.custom-usage-monitor.strategies.save",
  input: z.object({
    previousId: z.string().optional(),
    strategy: strategyWriteInputSchema,
  }),
  output: strategiesStateOutputSchema,
});

export const deleteStrategyRpc = defineRpc({
  name: "zeonest.custom-usage-monitor.strategies.delete",
  input: z.object({
    id: z.string().min(1),
  }),
  output: strategiesStateOutputSchema,
});

export const toggleStrategyRpc = defineRpc({
  name: "zeonest.custom-usage-monitor.strategies.toggle",
  input: z.object({
    id: z.string().min(1),
    enabled: z.boolean(),
  }),
  output: strategiesStateOutputSchema,
});

export const reorderStrategiesRpc = defineRpc({
  name: "zeonest.custom-usage-monitor.strategies.reorder",
  input: z.object({
    ids: z.array(z.string().min(1)),
  }),
  output: strategiesStateOutputSchema,
});

export const importStrategiesRpc = defineRpc({
  name: "zeonest.custom-usage-monitor.strategies.import",
  input: z.object({
    strategies: z.array(exportedStrategySchema).min(1).max(32),
  }),
  output: strategiesStateOutputSchema.extend({
    importedCount: z.number().int(),
  }),
});

export const testStrategyRpc = defineRpc({
  name: "zeonest.custom-usage-monitor.strategies.test",
  input: z.object({
    /** Existing strategy ID whose saved key can be reused when keepExistingKey is true. */
    existingId: z.string().optional(),
    strategy: strategyWriteInputSchema,
    /** Optional dry-run mock response JSON (skips network request). */
    mockJson: z.string().optional(),
    mockJson2: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    mode: z.enum(["live", "mock"]),
    httpStatus: z.number().nullable(),
    latencyMs: z.number(),
    rawPreview: z.string().nullable(),
    rawPreview2: z.string().nullable(),
    fields: z.array(fieldSuggestionSchema),
    report: evaluatedReportSchema.nullable(),
    accountLabel: z.string().nullable(),
    diagnostics: z.array(z.string()),
    error: z.string().nullable(),
  }),
});
