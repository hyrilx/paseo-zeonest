import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import {
  httpProtocolSchema,
  tabAutoNamingPreferencesSchema,
} from "./settings";

export const secretStatusOutputSchema = z.object({
  hasApiKey: z.boolean(),
  maskedKey: z.string().nullable(),
});

export const secretStatusRpc = defineRpc({
  name: "zeonest.tab-auto-naming.secret.status",
  input: z.object({}),
  output: secretStatusOutputSchema,
});

export const secretSaveRpc = defineRpc({
  name: "zeonest.tab-auto-naming.secret.save",
  input: z.object({
    apiKey: z.string().max(4096),
  }),
  output: secretStatusOutputSchema,
});

export const paseoModelOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
  provider: z.string(),
  providerLabel: z.string(),
  modelId: z.string(),
  thinkingOptions: z.array(z.object({
    id: z.string(),
    label: z.string(),
  })),
});

export type PaseoModelOption = z.infer<typeof paseoModelOptionSchema>;

export const listPaseoModelsRpc = defineRpc({
  name: "zeonest.tab-auto-naming.paseo.models",
  input: z.object({}),
  output: z.object({
    models: z.array(paseoModelOptionSchema),
  }),
});

export const discoverHttpModelsRpc = defineRpc({
  name: "zeonest.tab-auto-naming.http.models",
  input: z.object({
    protocol: httpProtocolSchema,
    baseUrl: z.string().min(1).max(500),
    apiKey: z.string().max(4096).optional(),
    keepExistingKey: z.boolean().optional(),
    timeoutMs: z.number().int().min(3000).max(60000).optional(),
  }),
  output: z.object({
    models: z.array(z.string()),
  }),
});

export const testNamingRpc = defineRpc({
  name: "zeonest.tab-auto-naming.test",
  input: z.object({
    config: tabAutoNamingPreferencesSchema,
    sampleTranscript: z.string().min(1).max(16000),
    currentTitle: z.string().max(200).nullable().optional(),
    apiKey: z.string().max(4096).optional(),
    keepExistingKey: z.boolean().optional(),
  }),
  output: z.object({
    title: z.string().nullable(),
    keptExisting: z.boolean(),
    rawOutput: z.string(),
    durationMs: z.number().int().nonnegative(),
    engineUsed: z.enum(["paseo", "http"]),
    modelUsed: z.string(),
  }),
});

export const renameAgentRpc = defineRpc({
  name: "zeonest.tab-auto-naming.agent.rename",
  input: z.object({
    agentId: z.string().min(1).max(200),
    extraInstruction: z.string().max(500).optional(),
    force: z.boolean().optional(),
  }),
  output: z.object({
    agentId: z.string(),
    title: z.string().nullable(),
    previousTitle: z.string().nullable(),
    changed: z.boolean(),
    skippedReason: z.string().nullable(),
  }),
});

export const toggleAgentLockRpc = defineRpc({
  name: "zeonest.tab-auto-naming.agent.toggle-lock",
  input: z.object({
    agentId: z.string().min(1).max(200),
    locked: z.boolean().optional(),
  }),
  output: z.object({
    agentId: z.string(),
    locked: z.boolean(),
  }),
});
