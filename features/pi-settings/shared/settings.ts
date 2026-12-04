import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const piHostPreferencesSchema = z.object({
  agentDir: z.string().default(""),
  piExecutable: z.string().min(1).default("pi"),
  confirmDiff: z.boolean().default(true),
});

export type PiHostPreferences = z.infer<typeof piHostPreferencesSchema>;

export const piHostPreferences = defineSettings({
  id: "zeonest-pi-settings",
  scope: "host",
  version: 1,
  schema: piHostPreferencesSchema,
});
