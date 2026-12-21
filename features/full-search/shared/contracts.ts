import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import {
  ALL_SEARCH_SCOPES,
  archiveScopeSchema,
  searchScopeSchema,
  sortDirectionSchema,
  sortKeySchema,
} from "./settings";

export const CONTENT_KINDS = ["user", "assistant", "thinking", "tool"] as const;
export const contentKindSchema = z.enum(CONTENT_KINDS);
export type ContentKind = z.infer<typeof contentKindSchema>;

export const AGENT_STATUSES = ["initializing", "idle", "running", "error", "closed"] as const;
export const agentStatusSchema = z.enum(AGENT_STATUSES);
export type AgentStatus = z.infer<typeof agentStatusSchema>;

export const MATCH_FIELDS = [
  "title",
  "workspace",
  "project",
  "branch",
  "path",
  "provider",
  "model",
  "status",
  "label",
  "id",
  "time",
  "user",
  "assistant",
  "thinking",
  "tool",
] as const;
export const matchFieldSchema = z.enum(MATCH_FIELDS);
export type MatchField = z.infer<typeof matchFieldSchema>;

export const matchRangeSchema = z.object({
  start: z.number().int().min(0),
  length: z.number().int().min(1),
});
export type MatchRange = z.infer<typeof matchRangeSchema>;

export const searchSnippetSchema = z.object({
  id: z.string(),
  seq: z.number().int().nullable(),
  scope: searchScopeSchema,
  field: matchFieldSchema,
  label: z.string(),
  text: z.string(),
  timestamp: z.string().nullable(),
  ranges: z.array(matchRangeSchema),
});
export type SearchSnippet = z.infer<typeof searchSnippetSchema>;

export const conversationSearchHitSchema = z.object({
  agentId: z.string(),
  shortId: z.string(),
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  projectName: z.string().nullable(),
  title: z.string(),
  branch: z.string().nullable(),
  cwd: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  status: agentStatusSchema,
  archived: z.boolean(),
  archivedAt: z.string().nullable(),
  background: z.boolean(),
  requiresAttention: z.boolean(),
  attentionReason: z.string().nullable(),
  labels: z.record(z.string(), z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastActivityAt: z.string(),
  lastUserMessageAt: z.string().nullable(),
  score: z.number(),
  totalMatches: z.number().int().min(0),
  matchedScopes: z.array(searchScopeSchema),
  matchedFields: z.array(matchFieldSchema),
  titleRanges: z.array(matchRangeSchema).default([]),
  branchRanges: z.array(matchRangeSchema).default([]),
  workspaceRanges: z.array(matchRangeSchema).default([]),
  snippets: z.array(searchSnippetSchema),
  hasMoreSnippets: z.boolean(),
  contentIndexed: z.boolean(),
});
export type ConversationSearchHit = z.infer<typeof conversationSearchHitSchema>;

export const facetBucketSchema = z.object({
  value: z.string(),
  label: z.string(),
  count: z.number().int().min(0),
});
export type FacetBucket = z.infer<typeof facetBucketSchema>;

export const searchFacetsSchema = z.object({
  workspaces: z.array(facetBucketSchema),
  branches: z.array(facetBucketSchema),
  providers: z.array(facetBucketSchema),
  statuses: z.array(facetBucketSchema),
  scopes: z.array(facetBucketSchema),
  archivedCounts: z.object({
    all: z.number().int().min(0),
    active: z.number().int().min(0),
    archived: z.number().int().min(0),
  }),
});
export type SearchFacets = z.infer<typeof searchFacetsSchema>;

export const searchFiltersSchema = z.object({
  statuses: z.array(agentStatusSchema).optional(),
  workspaces: z.array(z.string()).optional(),
  branches: z.array(z.string()).optional(),
  providers: z.array(z.string()).optional(),
  matchedScopes: z.array(searchScopeSchema).optional(),
  includeBackground: z.boolean().optional(),
});
export type SearchFilters = z.infer<typeof searchFiltersSchema>;

export const indexStatusSchema = z.object({
  phase: z.enum(["idle", "syncing-meta", "indexing-content", "error"]),
  metadataReady: z.boolean(),
  totalConversations: z.number().int().min(0),
  indexedConversations: z.number().int().min(0),
  pendingConversations: z.number().int().min(0),
  archivedConversations: z.number().int().min(0),
  totalChunks: z.number().int().min(0),
  lastSyncedAt: z.string().nullable(),
  error: z.string().nullable(),
  migrationProgress: z.number().min(0).max(1).optional(),
});
export type IndexStatus = z.infer<typeof indexStatusSchema>;

export const queryParseErrorSchema = z.object({
  message: z.string(),
  start: z.number().int().min(0),
  end: z.number().int().min(0),
});
export type QueryParseError = z.infer<typeof queryParseErrorSchema>;

export const searchConversationsInputSchema = z.object({
  query: z.string().max(2000).default(""),
  scopes: z.array(searchScopeSchema).min(1).default([...ALL_SEARCH_SCOPES]),
  archiveScope: archiveScopeSchema.default("all"),
  filters: searchFiltersSchema.optional(),
  sort: sortKeySchema.default("relevance"),
  sortDirection: sortDirectionSchema.default("desc"),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
  maxSnippets: z.number().int().min(1).max(20).default(2),
  allowSingleCharFullText: z.boolean().optional(),
});
export type SearchConversationsInput = z.infer<typeof searchConversationsInputSchema>;

export const searchConversationsOutputSchema = z.object({
  ok: z.boolean(),
  parseError: queryParseErrorSchema.nullable(),
  elapsedMs: z.number().min(0),
  searchMode: z.enum(["metadata-fast", "full-text"]),
  shortQueryDeferred: z.boolean().default(false),
  cached: z.boolean().default(false),
  totalHits: z.number().int().min(0),
  totalConversations: z.number().int().min(0),
  truncated: z.boolean(),
  hits: z.array(conversationSearchHitSchema),
  facets: searchFacetsSchema,
  indexStatus: indexStatusSchema,
});
export type SearchConversationsOutput = z.infer<typeof searchConversationsOutputSchema>;

export const searchConversationsRpc = defineRpc({
  name: "zeonest.full-search.search",
  input: searchConversationsInputSchema,
  output: searchConversationsOutputSchema,
});

export const getConversationMatchesRpc = defineRpc({
  name: "zeonest.full-search.matches",
  input: z.object({
    agentId: z.string().min(1).max(256),
    query: z.string().max(2000).default(""),
    scopes: z.array(searchScopeSchema).min(1).default([...ALL_SEARCH_SCOPES]),
    limit: z.number().int().min(1).max(100).default(30),
    offset: z.number().int().min(0).default(0),
  }),
  output: z.object({
    agentId: z.string(),
    totalMatches: z.number().int().min(0),
    snippets: z.array(searchSnippetSchema),
    hasMore: z.boolean(),
  }),
});

export const getIndexStatusRpc = defineRpc({
  name: "zeonest.full-search.status",
  input: z.object({}),
  output: indexStatusSchema,
});

export const triggerReindexRpc = defineRpc({
  name: "zeonest.full-search.reindex",
  input: z.object({
    mode: z.enum(["incremental", "full"]).default("incremental"),
  }),
  output: indexStatusSchema,
});

export const indexStatusSubscription = defineSubscription({
  name: "zeonest.full-search.index-status",
  input: z.object({}),
  event: indexStatusSchema,
});
