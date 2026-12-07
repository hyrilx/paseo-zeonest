import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const pillStyleOptions = [
  { value: "compact", label: "简洁进度（如：任务 2/5，推荐）" },
  { value: "progress-and-current", label: "进度 + 当前步骤（如：任务 2/5 · 正在执行）" },
] as const;

export const timelineModeOptions = [
  { value: "compact", label: "折叠为步骤摘要行（可展开查看，推荐）" },
  { value: "hide", label: "在时间线中隐藏（仅保留输入框上方列表）" },
  { value: "raw", label: "保留原生工具调用展示" },
] as const;

export const providerScopeOptions = [
  { value: "antigravity", label: "仅 Antigravity / agy 会话" },
  { value: "all", label: "所有调用 update_steps 的会话" },
] as const;

export const preferencesSchema = z.object({
  pillStyle: z.enum(["progress-and-current", "compact"]).default("compact"),
  hideWhenAllDone: z.boolean().default(false),
  timelineMode: z.enum(["compact", "hide", "raw"]).default("compact"),
  providerScope: z.enum(["antigravity", "all"]).default("antigravity"),
});

export type Preferences = z.infer<typeof preferencesSchema>;
export type PillStyle = Preferences["pillStyle"];
export type TimelineMode = Preferences["timelineMode"];
export type ProviderScope = Preferences["providerScope"];

export const preferences = defineSettings({
  id: "agy-steps-preferences",
  scope: "host",
  version: 1,
  schema: preferencesSchema,
});
