import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const mirrorEngineSchema = z.enum(["auto", "scrcpy", "screencap"]);
export type MirrorEnginePreference = z.infer<typeof mirrorEngineSchema>;

export const preferencesSchema = z.object({
  adbPath: z.string().default(""),
  scrcpyPath: z.string().default(""),
  scrcpyServerPath: z.string().default(""),
  scrcpyExtraArgs: z.string().default("--stay-awake"),
  mirrorMaxSize: z.number().int().min(0).max(4096).default(1080),
  mirrorMaxFps: z.number().int().min(5).max(120).default(30),
  mirrorBitRateMbps: z.number().int().min(1).max(32).default(4),
  defaultMirrorEngine: mirrorEngineSchema.default("auto"),
});

export type AndroidWorkbenchPreferences = z.infer<typeof preferencesSchema>;

export const DEFAULT_PREFERENCES: AndroidWorkbenchPreferences = preferencesSchema.parse({});

export const androidWorkbenchSettings = defineSettings({
  id: "android-workbench-preferences",
  scope: "host",
  version: 1,
  schema: preferencesSchema,
});
