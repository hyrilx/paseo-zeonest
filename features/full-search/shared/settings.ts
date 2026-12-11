import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const ALL_SEARCH_SCOPES = ["meta", "user", "assistant", "thinking", "tool"] as const;
export const searchScopeSchema = z.enum(ALL_SEARCH_SCOPES);
export type SearchScope = z.infer<typeof searchScopeSchema>;

export const ARCHIVE_SCOPES = ["all", "active", "archived"] as const;
export const archiveScopeSchema = z.enum(ARCHIVE_SCOPES);
export type ArchiveScope = z.infer<typeof archiveScopeSchema>;

export const SORT_KEYS = ["relevance", "lastActivity", "createdAt", "title", "matchCount"] as const;
export const sortKeySchema = z.enum(SORT_KEYS);
export type SortKey = z.infer<typeof sortKeySchema>;

export const SORT_DIRECTIONS = ["desc", "asc"] as const;
export const sortDirectionSchema = z.enum(SORT_DIRECTIONS);
export type SortDirection = z.infer<typeof sortDirectionSchema>;

export const GROUP_BY_KEYS = ["none", "workspace", "project", "branch", "status", "date"] as const;
export const groupByKeySchema = z.enum(GROUP_BY_KEYS);
export type GroupByKey = z.infer<typeof groupByKeySchema>;

export const STATE_RETENTION_MODES = ["5m", "10m", "30m", "always", "reset"] as const;
export const stateRetentionSchema = z.enum(STATE_RETENTION_MODES);
export type StateRetention = z.infer<typeof stateRetentionSchema>;

export const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 65_536;
export const DEFAULT_MAX_SNIPPET_MATCHES = 5;

export const preferencesSchema = z.object({
  defaultScopes: z
    .array(searchScopeSchema)
    .min(1)
    .default([...ALL_SEARCH_SCOPES]),
  defaultArchiveScope: archiveScopeSchema.default("all"),
  includeBackground: z.boolean().default(false),
  defaultSort: sortKeySchema.default("relevance"),
  defaultGroupBy: groupByKeySchema.default("none"),
  stateRetention: stateRetentionSchema.default("10m"),
  maxToolOutputChars: z.number().int().min(4096).max(524_288).default(DEFAULT_MAX_TOOL_OUTPUT_CHARS),
  maxSnippetMatches: z.number().int().min(1).max(20).default(DEFAULT_MAX_SNIPPET_MATCHES),
});

export type Preferences = z.infer<typeof preferencesSchema>;

export const preferences = defineSettings({
  id: "full-search-preferences",
  scope: "host",
  version: 1,
  schema: preferencesSchema,
});

export const defaultPreferences: Preferences = preferencesSchema.parse({});
