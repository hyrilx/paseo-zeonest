import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const sidebarSettingsSchema = z.object({
  pinned: z.record(z.string(), z.boolean()).default({}),
  hoverExpand: z.boolean().default(true),
  order: z.array(z.string()).default([]),
});

export type SidebarSettings = z.infer<typeof sidebarSettingsSchema>;

export const DEFAULT_SIDEBAR_SETTINGS: SidebarSettings = {
  pinned: {},
  hoverExpand: true,
  order: [],
};

export function normalizeSidebarSettings(value?: Partial<SidebarSettings> | null): SidebarSettings {
  return {
    pinned: value?.pinned ?? {},
    hoverExpand: value?.hoverExpand ?? true,
    order: Array.isArray(value?.order) ? value.order.filter((id): id is string => typeof id === "string") : [],
  };
}

export const shellSettings = defineSettings({
  id: "zeonest-shell",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.record(z.string(), z.boolean()).default({}),
    sidebar: sidebarSettingsSchema.default(DEFAULT_SIDEBAR_SETTINGS),
  }),
});
