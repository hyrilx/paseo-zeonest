import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { MAX_PREVIEW_CHARS } from "./protocol";

export const entryKindSchema = z.enum(["status", "widget"]);
export type EntryKind = z.infer<typeof entryKindSchema>;

export const widgetPlacementSchema = z.enum(["aboveEditor", "belowEditor"]);
export type WidgetPlacement = z.infer<typeof widgetPlacementSchema>;

export const warningCodeSchema = z.enum([
  "channel_unconnected",
  "channel_disconnected",
  "status_limit",
  "preferences_invalid",
  "subscription_error",
]);
export type WarningCode = z.infer<typeof warningCodeSchema>;

export const statusSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string(),
  kind: entryKindSchema,
  key: z.string(),
  text: z.string(),
  placement: widgetPlacementSchema.optional(),
  updatedAt: z.number(),
  command: z.string().nullable(),
  pinned: z.boolean(),
});
export type BridgedStatus = z.infer<typeof statusSchema>;

export const hiddenStatusSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string(),
  kind: entryKindSchema,
  key: z.string(),
  preview: z.string().max(MAX_PREVIEW_CHARS),
  updatedAt: z.number(),
});
export type HiddenStatusSummary = z.infer<typeof hiddenStatusSchema>;

export const warningSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  workspaceId: z.string(),
  code: warningCodeSchema,
  key: z.string().nullable(),
  message: z.string(),
});
export type BridgeWarning = z.infer<typeof warningSchema>;

export const discoveredKeySchema = z.object({
  key: z.string(),
  kind: entryKindSchema,
  sampleText: z.string().max(MAX_PREVIEW_CHARS),
  lastSeenAt: z.number(),
  activeSessions: z.number().int().nonnegative(),
});
export type DiscoveredKey = z.infer<typeof discoveredKeySchema>;

export const snapshotSchema = z.object({
  statuses: z.array(statusSchema),
  hiddenStatuses: z.array(hiddenStatusSchema),
  warnings: z.array(warningSchema),
  discoveredKeys: z.array(discoveredKeySchema),
});
export type BridgeSnapshot = z.infer<typeof snapshotSchema>;

export const listStatuses = defineRpc({
  name: "zeonest.pi-status-bridge.list",
  input: z.object({}),
  output: snapshotSchema,
});

export const watchStatuses = defineSubscription({
  name: "zeonest.pi-status-bridge.watch",
  input: z.object({}),
  event: snapshotSchema,
});

export const expandStatus = defineRpc({
  name: "zeonest.pi-status-bridge.expand",
  input: z.object({
    agentId: z.string().min(1),
    key: z.string().min(1),
    command: z.string().min(1),
    kind: entryKindSchema.optional(),
  }),
  output: z.object({ message: z.string() }),
});

export const reconnectSession = defineRpc({
  name: "zeonest.pi-status-bridge.reconnect",
  input: z.object({
    agentId: z.string().min(1),
    workspaceId: z.string().min(1),
  }),
  output: z.object({ message: z.string() }),
});
