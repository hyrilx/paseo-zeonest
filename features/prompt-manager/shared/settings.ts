import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const promptManagerPreferencesSchema = z.object({
  wideEditorLayout: z.enum(["split", "stacked"]).default("split"),
  editorFontSize: z.enum(["compact", "standard", "large"]).default("standard"),
  highlightPlaceholdersInEditor: z.boolean().default(true),
  insertAtCursor: z.boolean().default(true),
  cursorSyncPlaceholder: z.boolean().default(true),
  compactPlaceholderInteraction: z.enum(["modal", "inline"]).default("modal"),
  compactAnnotateMode: z.boolean().default(true),
  showCollapsedSummary: z.boolean().default(true),
  showLocateButton: z.boolean().default(true),
});

export type PromptManagerPreferences = z.infer<typeof promptManagerPreferencesSchema>;

export const defaultPromptManagerPreferences: PromptManagerPreferences =
  promptManagerPreferencesSchema.parse({});

export const promptManagerPreferences = defineSettings({
  id: "prompt-manager-preferences",
  scope: "host",
  version: 1,
  schema: promptManagerPreferencesSchema,
});
