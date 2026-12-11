import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  biliLogsSnapshotSchema,
  biliOverviewCoreSchema,
  biliOverviewPayloadSchema,
  biliSessionSummarySchema,
  biliSessionsPageSchema,
  biliUpstreamEntrySchema,
  biliUpstreamsSnapshotSchema,
  biliUpstreamTestResultSchema,
  dashboardUrl,
  expandBrowserOrigin,
  type BiliLogsSnapshot,
  type BiliOverviewPayload,
  type BiliSessionSummary,
  type BiliSessionsPage,
  type BiliUpstreamsSnapshot,
  type BiliUpstreamTestResult,
  type PaseoAgentLink,
} from "../shared/contracts";
import type { Preferences } from "../shared/settings";
import {
  postUpstreamTest,
  readLogs,
  readOverview,
  readSessions,
  readStatus,
  readUpstreamConfig,
  readUpstreamsReport,
  type LogsQuery,
  type SessionsQuery,
} from "./http";

type Paseo = PluginHandlerContext["paseo"];

const statusSchema = z.object({
  ok: z.literal(true),
  sessionId: z.string().min(1).max(2048),
  fallback: z.literal(false).optional(),
});

interface Page<T> {
  entries: T[];
  pageInfo: { hasMore: boolean; nextCursor?: string | null };
}

async function collectPages<T>(load: (cursor?: string) => Promise<Page<T>>, alive: () => boolean): Promise<T[]> {
  const entries: T[] = [];
  const visited = new Set<string>();
  let cursor: string | undefined;
  do {
    if (!alive()) throw new Error("Billion Context 已停止");
    const result = await load(cursor);
    if (!alive()) throw new Error("Billion Context 已停止");
    entries.push(...result.entries);
    if (entries.length > 10_000) throw new Error("宿主条目超过 10000");
    if (!result.pageInfo.hasMore) break;
    cursor = result.pageInfo.nextCursor ?? undefined;
    if (!cursor || visited.has(cursor)) throw new Error("宿主分页游标无效");
    visited.add(cursor);
  } while (cursor);
  return entries;
}

export async function buildPaseoAgentLinks(
  paseo: Paseo,
  sessions: readonly BiliSessionSummary[],
  alive: () => boolean,
): Promise<Record<string, PaseoAgentLink>> {
  if (!sessions.length) return {};
  let entries: Array<{
    agent: {
      id: string;
      workspaceId?: string | null;
      provider?: string | null;
      title?: string | null;
      archivedAt?: string | null;
      internal?: boolean;
      persistence?: { sessionId?: string | null } | null;
    };
  }>;
  try {
    entries = await collectPages(
      (cursor) => paseo.agents.list({
        filter: { includeArchived: false, includeInternal: false },
        page: { limit: 200, cursor },
      }),
      alive,
    );
  } catch {
    return {};
  }
  const bySessionId = new Map<string, PaseoAgentLink>();
  for (const { agent } of entries) {
    if (agent.archivedAt || agent.internal || !agent.workspaceId) continue;
    const providerSessionId = agent.persistence?.sessionId;
    if (!providerSessionId) continue;
    bySessionId.set(providerSessionId, {
      agentId: agent.id,
      workspaceId: agent.workspaceId,
      title: agent.title ?? null,
    });
  }
  if (bySessionId.size === 0) return {};
  const links: Record<string, PaseoAgentLink> = {};
  for (const session of sessions) {
    const baseId = session.id.includes("|") ? session.id.slice(0, session.id.indexOf("|")) : session.id;
    const matched = bySessionId.get(session.id)
      ?? (session.label ? bySessionId.get(session.label) : undefined)
      ?? bySessionId.get(baseId);
    if (matched) links[session.id] = matched;
  }
  return links;
}

export async function resolveTarget(
  paseo: Paseo,
  input: { workspaceId?: string; agentId?: string },
  preferences: Preferences,
  serviceOrigin: string,
  signal: AbortSignal,
  lookup: typeof readStatus = readStatus,
): Promise<{ url: string; sessionId?: string; workspaceId?: string }> {
  const check = () => {
    if (signal.aborted) throw new Error("Billion Context 已停止");
  };
  check();
  if (!serviceOrigin) throw new Error("托管 Bili 服务未运行，请先在总览页启动服务");
  const browserOrigin = expandBrowserOrigin(preferences.browserOrigin, serviceOrigin);

  if (!input.agentId) {
    return { url: dashboardUrl(browserOrigin), ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}) };
  }
  if (!input.workspaceId) {
    throw new Error("缺少会话工作区，请从聊天框重新打开详情");
  }

  const workspace = await paseo.workspaces.ref(input.workspaceId).refresh();
  check();
  if (!workspace || workspace.archivingAt) {
    throw new Error("工作区不存在或已归档，请重新选择");
  }

  const handle = paseo.agents.ref(input.agentId);
  const agent = (await handle.refresh())?.agent;
  check();
  if (!agent || agent.archivedAt || agent.internal || agent.workspaceId !== input.workspaceId) {
    throw new Error("当前会话已不可用或不属于此工作区");
  }
  const conversationId = agent.persistence?.sessionId;
  if (!conversationId) {
    throw new Error("当前会话尚无 provider session ID，请在会话建立后重试");
  }

  const value = await lookup(serviceOrigin, conversationId, signal, 5000);
  check();
  const parsed = statusSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("Dashboard 尚未建立当前会话，或返回了非精确匹配。请在首轮请求后重试；不会打开最近会话。");
  }

  // Second refresh guards against archive/move/session-switch races during HTTP lookup.
  const latest = (await handle.refresh())?.agent;
  check();
  if (!latest || latest.archivedAt || latest.internal || latest.workspaceId !== input.workspaceId || latest.persistence?.sessionId !== conversationId) {
    throw new Error("当前会话已改变，请重新点击详情入口");
  }

  return {
    url: dashboardUrl(browserOrigin, parsed.data.sessionId),
    sessionId: parsed.data.sessionId,
    workspaceId: input.workspaceId,
  };
}

export async function loadOverviewSnapshot(
  paseo: Paseo,
  serviceOrigin: string,
  preferences: Preferences,
  signal: AbortSignal,
  fetchOverview: typeof readOverview = readOverview,
): Promise<BiliOverviewPayload> {
  if (signal.aborted) throw new Error("Billion Context 已停止");
  const raw = await fetchOverview(serviceOrigin, signal);
  if (signal.aborted) throw new Error("Billion Context 已停止");
  if (!raw || typeof raw !== "object") {
    throw new Error("Bili 总览接口未返回有效对象");
  }
  const record = raw as Record<string, unknown>;
  const parsedCore = biliOverviewCoreSchema.safeParse(record.overview ?? {});
  if (!parsedCore.success) {
    throw new Error("Bili 总览数据结构异常，请检查 Bili 版本后重试");
  }
  const dashboardOrigin = expandBrowserOrigin(preferences.browserOrigin, serviceOrigin);
  const paseoLinks = await buildPaseoAgentLinks(paseo, parsedCore.data.recent, () => !signal.aborted);
  if (signal.aborted) throw new Error("Billion Context 已停止");
  return biliOverviewPayloadSchema.parse({
    ...record,
    overview: parsedCore.data,
    serviceOrigin,
    dashboardOrigin,
    dashboardUrl: dashboardUrl(dashboardOrigin),
    paseoLinks,
    fetchedAt: Date.now(),
  });
}

export async function loadSessionsPage(
  paseo: Paseo,
  serviceOrigin: string,
  preferences: Preferences,
  query: SessionsQuery,
  signal: AbortSignal,
  fetchSessions: typeof readSessions = readSessions,
): Promise<BiliSessionsPage> {
  if (signal.aborted) throw new Error("Billion Context 已停止");
  const raw = await fetchSessions(serviceOrigin, query, signal);
  if (signal.aborted) throw new Error("Billion Context 已停止");
  if (!raw || typeof raw !== "object") {
    throw new Error("Bili 会话列表接口未返回有效对象");
  }
  const record = raw as Record<string, unknown>;
  const sessions = z.array(biliSessionSummarySchema).safeParse(record.sessions ?? []);
  if (!sessions.success) {
    throw new Error("Bili 会话列表数据结构异常");
  }
  const dashboardOrigin = expandBrowserOrigin(preferences.browserOrigin, serviceOrigin);
  const paseoLinks = await buildPaseoAgentLinks(paseo, sessions.data, () => !signal.aborted);
  if (signal.aborted) throw new Error("Billion Context 已停止");
  return biliSessionsPageSchema.parse({
    sessions: sessions.data,
    total: typeof record.total === "number" ? record.total : sessions.data.length,
    unfilteredTotal: typeof record.unfilteredTotal === "number" ? record.unfilteredTotal : sessions.data.length,
    protocols: Array.isArray(record.protocols) ? record.protocols.filter((item): item is string => typeof item === "string") : [],
    clients: Array.isArray(record.clients) ? record.clients.filter((item): item is string => typeof item === "string") : [],
    page: typeof record.page === "number" ? record.page : (query.page ?? 1),
    pageSize: typeof record.pageSize === "number" ? record.pageSize : (query.pageSize ?? 20),
    hiddenEmpty: typeof record.hiddenEmpty === "number" ? record.hiddenEmpty : 0,
    dashboardOrigin,
    paseoLinks,
  });
}

export async function loadUpstreamsSnapshot(
  serviceOrigin: string,
  signal: AbortSignal,
  fetchConfig: typeof readUpstreamConfig = readUpstreamConfig,
  fetchReport: typeof readUpstreamsReport = readUpstreamsReport,
): Promise<BiliUpstreamsSnapshot> {
  if (signal.aborted) throw new Error("Billion Context 已停止");
  const [configRaw, reportRaw] = await Promise.all([
    fetchConfig(serviceOrigin, signal).catch(() => ({})),
    fetchReport(serviceOrigin, signal).catch(() => ({ upstreams: [] })),
  ]);
  if (signal.aborted) throw new Error("Billion Context 已停止");
  const config = configRaw && typeof configRaw === "object" ? (configRaw as Record<string, unknown>) : {};
  const report = reportRaw && typeof reportRaw === "object" ? (reportRaw as Record<string, unknown>) : {};
  const parsedEntries = z.array(biliUpstreamEntrySchema).safeParse(report.upstreams ?? []);
  return biliUpstreamsSnapshotSchema.parse({
    target: typeof config.target === "string" ? config.target : null,
    proxy: typeof config.proxy === "string" ? config.proxy : null,
    source: typeof config.source === "string" ? config.source : null,
    mode: typeof config.mode === "string" ? config.mode : null,
    autoConfigUrl: typeof config.autoConfigUrl === "string" ? config.autoConfigUrl : null,
    connected: typeof config.connected === "boolean" ? config.connected : null,
    error: typeof config.error === "string" ? config.error : null,
    checkedAt: typeof config.checkedAt === "number" ? config.checkedAt : null,
    connectionUrl: typeof config.connectionUrl === "string" ? config.connectionUrl : null,
    connectionProxy: typeof config.connectionProxy === "string" ? config.connectionProxy : null,
    upstreams: parsedEntries.success ? parsedEntries.data : [],
  });
}

export async function runUpstreamTest(
  serviceOrigin: string,
  signal: AbortSignal,
  executeTest: typeof postUpstreamTest = postUpstreamTest,
): Promise<BiliUpstreamTestResult> {
  if (signal.aborted) throw new Error("Billion Context 已停止");
  const raw = await executeTest(serviceOrigin, signal);
  if (signal.aborted) throw new Error("Billion Context 已停止");
  if (!raw || typeof raw !== "object") {
    throw new Error("上游连通测试接口未返回有效响应");
  }
  const record = raw as Record<string, unknown>;
  if (record.ok === true) {
    return biliUpstreamTestResultSchema.parse({
      ok: true,
      status: typeof record.status === "number" ? record.status : undefined,
      target: typeof record.target === "string" ? record.target : undefined,
      proxy: typeof record.proxy === "string" ? record.proxy : null,
    });
  }
  return biliUpstreamTestResultSchema.parse({
    ok: false,
    error: typeof record.error === "string" ? record.error : "上游连通测试失败",
  });
}

export async function loadLogsSnapshot(
  serviceOrigin: string,
  query: LogsQuery,
  signal: AbortSignal,
  fetchLogs: typeof readLogs = readLogs,
): Promise<BiliLogsSnapshot> {
  if (signal.aborted) throw new Error("Billion Context 已停止");
  const raw = await fetchLogs(serviceOrigin, query, signal);
  if (signal.aborted) throw new Error("Billion Context 已停止");
  if (!raw || typeof raw !== "object") {
    throw new Error("Bili 日志接口未返回有效对象");
  }
  const record = raw as Record<string, unknown>;
  return biliLogsSnapshotSchema.parse({
    path: typeof record.path === "string" ? record.path : null,
    total: typeof record.total === "number" ? record.total : 0,
    shown: typeof record.shown === "number" ? record.shown : 0,
    omitted: typeof record.omitted === "number" ? record.omitted : 0,
    lines: Array.isArray(record.lines) ? record.lines.filter((line): line is string => typeof line === "string") : [],
    ...(Array.isArray(record.isMatch) ? { isMatch: record.isMatch.filter((flag): flag is boolean => typeof flag === "boolean") } : {}),
    ...(Array.isArray(record.unreadable) ? { unreadable: record.unreadable.filter((item): item is string => typeof item === "string") } : {}),
  });
}
