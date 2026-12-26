import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export function isValidAntigravityDataDir(value: string): boolean {
  if (value.includes("\0") || /[\r\n]/.test(value)) return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  return /^(?:\/|~(?:\/|$)|[A-Za-z]:[\\/]|\\\\)/.test(trimmed);
}

export const preferencesSchema = z.object({
  antigravityDataDir: z
    .string()
    .refine(isValidAntigravityDataDir, "请留空自动探测，或填写绝对路径（支持以 ~/ 开头）。")
    .default(""),
});

export type Preferences = z.infer<typeof preferencesSchema>;

export const preferences = defineSettings({
  id: "ask-user-question-preferences",
  scope: "host",
  version: 1,
  schema: preferencesSchema,
});
