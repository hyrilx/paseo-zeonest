import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const id = z.string().min(1).max(2048);

export const screenId = "billion-context-dashboard";
export const sessionScreenId = "billion-context-session";

export const paseoAgentLinkSchema = z.object({
  agentId: id,
  workspaceId: id,
  title: z.string().nullable().optional(),
});
export type PaseoAgentLink = z.infer<typeof paseoAgentLinkSchema>;

export const biliSessionSummarySchema = z.object({
  id: z.string(),
  title: z.string().nullable().optional(),
  label: z.string().nullable().optional(),
  firstBlockHint: z.string().nullable().optional(),
  protocol: z.string().nullable().optional(),
  upstreamOrigin: z.string().nullable().optional(),
  clientHint: z.string().nullable().optional(),
  engineLane: z.string().nullable().optional(),
  live: z.boolean().optional(),
  restored: z.boolean().optional(),
  parentSessionId: z.string().nullable().optional(),
  requests: z.number().optional(),
  contextTokens: z.number().optional(),
  contextBest: z.object({ tokens: z.number() }).passthrough().nullable().optional(),
  inputTokens: z.number().optional(),
  cachedTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  tokensSaved: z.number().optional(),
  netSaved: z.number().nullable().optional(),
  grossSaved: z.number().nullable().optional(),
  savedUsd: z.number().nullable().optional(),
  cacheHitPct: z.number().nullable().optional(),
  missDropNew: z.number().nullable().optional(),
  missDropComp: z.number().nullable().optional(),
  missDropTtl: z.number().nullable().optional(),
  modelSwitches: z.number().optional(),
  switchMissedTokens: z.number().optional(),
  keySwitches: z.number().optional(),
  keySwitchMissedTokens: z.number().optional(),
  promptSwitches: z.number().optional(),
  promptSwitchMissedTokens: z.number().optional(),
  projSwitches: z.number().optional(),
  projSwitchMissedTokens: z.number().optional(),
  foldCount: z.number().optional(),
  blocks: z.number().optional(),
  coverageLostFolds: z.number().optional(),
  coverageLostFrozenTokens: z.number().optional(),
  selfHeal: z.unknown().optional(),
  autoModeForge: z.unknown().optional(),
  keepalive: z.object({
    pingCount: z.number().optional(),
    tierLabel: z.string().optional(),
    cadenceMs: z.number().optional(),
    lastHitAt: z.number().optional(),
  }).passthrough().nullable().optional(),
  lastSeen: z.string().optional(),
}).passthrough();
export type BiliSessionSummary = z.infer<typeof biliSessionSummarySchema>;

export const biliProtocolRowSchema = z.object({
  protocol: z.string(),
  sessions: z.number(),
  requests: z.number(),
  inputTokens: z.number(),
  cachedTokens: z.number(),
  savedNet: z.number(),
  folds: z.number(),
  hitPct: z.number().nullable().optional(),
  missDropNew: z.number().nullable().optional(),
  missDropComp: z.number().nullable().optional(),
  missDropTtl: z.number().nullable().optional(),
  savedUsd: z.number().nullable().optional(),
}).passthrough();
export type BiliProtocolRow = z.infer<typeof biliProtocolRowSchema>;

export const biliOverviewCoreSchema = z.object({
  sessions: z.number().default(0),
  live: z.number().default(0),
  requests: z.number().default(0),
  inputTokens: z.number().default(0),
  cachedTokens: z.number().default(0),
  outputTokens: z.number().default(0),
  tokensSaved: z.number().default(0),
  savedEstimated: z.number().default(0),
  grossSavedTotal: z.number().default(0),
  netSavedTotal: z.number().default(0),
  hasFoldData: z.boolean().default(false),
  repayTotal: z.number().default(0),
  summaryCostTotal: z.number().default(0),
  coverageLostFoldTotal: z.number().default(0),
  coverageLostFrozenTotal: z.number().default(0),
  costUsdTotal: z.number().default(0),
  costUsdSplitTotal: z.object({
    i: z.number(),
    r: z.number(),
    w: z.number(),
    o: z.number(),
  }).optional(),
  savedUsdTotal: z.number().default(0),
  savedUsdGrossTotal: z.number().default(0),
  foldsTotal: z.number().default(0),
  moneyRates: z.object({
    w: z.number(),
    r: z.number(),
    q: z.number(),
  }).optional(),
  paybackUsdTotal: z.object({
    spent: z.number(),
    saved: z.number(),
    turns: z.number(),
  }).optional(),
  missSplitUsdTotal: z.object({
    n: z.number(),
    c: z.number(),
    x: z.number(),
  }).optional(),
  hasMoneyData: z.boolean().default(false),
  missNewTotal: z.number().default(0),
  missCompTotal: z.number().default(0),
  missTtlTotal: z.number().default(0),
  missInputTotal: z.number().default(0),
  hitPct: z.number().nullable().optional(),
  blocks: z.number().default(0),
  byProtocol: z.array(biliProtocolRowSchema).default([]),
  recent: z.array(biliSessionSummarySchema).default([]),
  hiddenEmpty: z.number().default(0),
}).passthrough();
export type BiliOverviewCore = z.infer<typeof biliOverviewCoreSchema>;

export const biliOverviewPayloadSchema = z.object({
  overview: biliOverviewCoreSchema,
  version: z.string().nullable().optional(),
  origin: z.string().nullable().optional(),
  commit: z.string().nullable().optional(),
  diskVersion: z.string().nullable().optional(),
  stale: z.boolean().optional(),
  inFlight: z.number().optional(),
  blindTunnels: z.object({ total: z.number().optional() }).passthrough().nullable().optional(),
  passthrough: z.object({
    enabled: z.boolean().optional(),
    source: z.string().nullable().optional(),
  }).passthrough().nullable().optional(),
  updateReady: z.unknown().nullable().optional(),
  autoRestartOnUpdate: z.boolean().optional(),
  advisory: z.unknown().nullable().optional(),
  resolverWedge: z.unknown().nullable().optional(),
  updatePolicy: z.unknown().nullable().optional(),
  pluginAdvisories: z.array(z.unknown()).optional(),
  hostPluginNotices: z.array(z.unknown()).optional(),
  notices: z.array(z.unknown()).optional(),
  conflicts: z.unknown().nullable().optional(),
  alerts: z.array(z.unknown()).optional(),
  pckSuppressions: z.unknown().nullable().optional(),
  storage: z.unknown().nullable().optional(),
  attribution: z.unknown().nullable().optional(),
  serviceOrigin: z.string(),
  dashboardOrigin: z.string(),
  dashboardUrl: z.string(),
  paseoLinks: z.record(z.string(), paseoAgentLinkSchema).default({}),
  fetchedAt: z.number(),
}).passthrough();
export type BiliOverviewPayload = z.infer<typeof biliOverviewPayloadSchema>;

export const biliSessionsPageSchema = z.object({
  sessions: z.array(biliSessionSummarySchema),
  total: z.number(),
  unfilteredTotal: z.number(),
  protocols: z.array(z.string()),
  clients: z.array(z.string()),
  page: z.number(),
  pageSize: z.number(),
  hiddenEmpty: z.number().default(0),
  dashboardOrigin: z.string(),
  paseoLinks: z.record(z.string(), paseoAgentLinkSchema).default({}),
});
export type BiliSessionsPage = z.infer<typeof biliSessionsPageSchema>;

export const biliUpstreamEntrySchema = z.object({
  host: z.string(),
  port: z.number().nullable().optional(),
  kind: z.string().optional(),
  code: z.union([z.string(), z.number()]).nullable().optional(),
  hint: z.string().nullable().optional(),
  count: z.number().optional(),
  firstSeen: z.number().optional(),
  lastSeen: z.number().optional(),
  circuit: z.object({
    state: z.string(),
    nextProbeInMs: z.number().optional(),
  }).nullable().optional(),
}).passthrough();
export type BiliUpstreamEntry = z.infer<typeof biliUpstreamEntrySchema>;

export const biliUpstreamsSnapshotSchema = z.object({
  target: z.string().nullable().optional(),
  proxy: z.string().nullable().optional(),
  source: z.string().nullable().optional(),
  mode: z.string().nullable().optional(),
  autoConfigUrl: z.string().nullable().optional(),
  connected: z.boolean().nullable().optional(),
  error: z.string().nullable().optional(),
  checkedAt: z.number().nullable().optional(),
  connectionUrl: z.string().nullable().optional(),
  connectionProxy: z.string().nullable().optional(),
  upstreams: z.array(biliUpstreamEntrySchema).default([]),
});
export type BiliUpstreamsSnapshot = z.infer<typeof biliUpstreamsSnapshotSchema>;

export const biliUpstreamTestResultSchema = z.object({
  ok: z.boolean(),
  status: z.number().optional(),
  target: z.string().optional(),
  proxy: z.string().nullable().optional(),
  error: z.string().optional(),
});
export type BiliUpstreamTestResult = z.infer<typeof biliUpstreamTestResultSchema>;

export const biliLogsSnapshotSchema = z.object({
  path: z.string().nullable().optional(),
  total: z.number().default(0),
  shown: z.number().default(0),
  omitted: z.number().default(0),
  lines: z.array(z.string()).default([]),
  isMatch: z.array(z.boolean()).optional(),
  unreadable: z.array(z.string()).optional(),
});
export type BiliLogsSnapshot = z.infer<typeof biliLogsSnapshotSchema>;

export const resolveDashboard = defineRpc({
  name: "zeonest.billion-context.resolve",
  input: z.object({
    workspaceId: id.optional(),
    agentId: id.optional(),
  }),
  output: z.object({
    url: z.string(),
    sessionId: z.string().optional(),
    workspaceId: id.optional(),
  }),
});

export const readDashboardOverview = defineRpc({
  name: "zeonest.billion-context.overview",
  input: z.object({}),
  output: biliOverviewPayloadSchema,
});

export const listBiliSessions = defineRpc({
  name: "zeonest.billion-context.sessions",
  input: z.object({
    q: z.string().max(256).optional(),
    protocol: z.string().max(128).optional(),
    client: z.string().max(128).optional(),
    state: z.enum(["live", "history"]).optional(),
    kind: z.enum(["top", "child"]).optional(),
    page: z.number().int().min(1).max(1000).optional(),
    pageSize: z.number().int().min(1).max(100).optional(),
  }),
  output: biliSessionsPageSchema,
});

export const readBiliUpstreams = defineRpc({
  name: "zeonest.billion-context.upstreams",
  input: z.object({}),
  output: biliUpstreamsSnapshotSchema,
});

export const testBiliUpstream = defineRpc({
  name: "zeonest.billion-context.upstream.test",
  input: z.object({}),
  output: biliUpstreamTestResultSchema,
});

export const readBiliLogs = defineRpc({
  name: "zeonest.billion-context.logs",
  input: z.object({
    q: z.string().max(256).optional(),
    lines: z.number().int().min(10).max(1000).optional(),
  }),
  output: biliLogsSnapshotSchema,
});

export function expandBrowserOrigin(template: string, serviceOrigin: string): string {
  const match = /^(https?):\/\/(?:[^/]+?)(?::([0-9]{1,5}))?\/?$/.exec(serviceOrigin.trim());
  if (!match) throw new Error("实例地址无效，请刷新服务状态后重试");
  const port = match[2] || (match[1] === "https" ? "443" : "80");
  return (template || serviceOrigin).replace("{port}", port);
}

export function dashboardUrl(origin: string, sessionId?: string): string {
  return origin + "/__bili/" + (sessionId ? "#/session/" + encodeURIComponent(sessionId) : "");
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
