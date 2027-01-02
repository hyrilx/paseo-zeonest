import type {
  AiTurnSummary,
  CockpitPersistedAgentRecord,
  CockpitPersistedState,
  DeterministicTurnSummary,
  ProviderSubagentItem,
  ProviderSubagentStatus,
  TouchedFile,
} from "./contracts";

export const MAX_STATE_READ_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_STATE_WRITE_BYTES = 1_536 * 1024; // 1.5 MiB hard write ceiling (< 2 MiB read cap)
export const MAX_PERSISTED_AGENTS = 300;
const MAX_REPLY_EXCERPT_CHARS = 280;
const MAX_PROMPT_EXCERPT_CHARS = 160;
const MAX_ERROR_EXCERPT_CHARS = 220;
export const MAX_TOUCHED_FILES = 20;
export const MAX_PROVIDER_SUBAGENTS_PER_AGENT = 40;

export interface TimelineEntryLike {
  turnId?: string | null;
  timestamp?: string | null;
  item: {
    type: string;
    text?: string;
    message?: string;
    callId?: string;
    name?: string;
    status?: string;
    error?: unknown;
    detail?: {
      type?: string;
      filePath?: string;
      command?: string;
      query?: string;
      subAgentType?: string;
      description?: string;
      childSessionId?: string;
      actions?: ReadonlyArray<{
        index?: number;
        toolName?: string;
        summary?: string;
      }>;
    };
  };
}

export function createEmptyPersistedState(): CockpitPersistedState {
  return { version: 1, agents: {} };
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function truncateChars(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (maxChars <= 0) return "";
  const chars = Array.from(normalized);
  if (chars.length <= maxChars) return normalized;
  if (maxChars <= 1) return chars.slice(0, maxChars).join("");
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

function stringifyError(err: unknown): string {
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && "message" in err && typeof (err as { message?: unknown }).message === "string") {
    return (err as { message: string }).message;
  }
  try {
    return JSON.stringify(err) ?? "";
  } catch {
    return String(err);
  }
}

export function extractDeterministicTurnSummary(
  entries: readonly TimelineEntryLike[],
  targetTurnId: string | null,
  options?: {
    outcome?: DeterministicTurnSummary["outcome"];
    extractedAt?: string;
  },
): DeterministicTurnSummary | null {
  let resolvedFilterTurnId = targetTurnId;
  if (resolvedFilterTurnId === null) {
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const tid = entries[i]?.turnId;
      if (typeof tid === "string" && tid.length > 0) {
        resolvedFilterTurnId = tid;
        break;
      }
    }
  }
  const filtered =
    resolvedFilterTurnId !== null
      ? entries.filter((entry) => entry.turnId === resolvedFilterTurnId)
      : entries;

  if (targetTurnId !== null && filtered.length === 0) {
    return null;
  }
  if (filtered.length === 0) {
    return null;
  }

  let latestReply = "";
  let latestUserPrompt = "";
  let errorExcerpt: string | null = null;
  let lastToolSummary: string | null = null;

  const touchedMap = new Map<string, TouchedFile["kind"]>();
  // Track per-callId terminal outcome in chronological order of first terminal observation
  const seenCallOrder: string[] = [];
  const callRecords = new Map<
    string,
    { name: string; status: "running" | "completed" | "failed" | "canceled" }
  >();

  let hasRunningTool = false;

  for (const entry of filtered) {
    const item = entry.item;
    if (item.type === "assistant_message" && typeof item.text === "string" && item.text.trim()) {
      latestReply = item.text;
    } else if (item.type === "user_message" && typeof item.text === "string" && item.text.trim()) {
      latestUserPrompt = item.text;
    } else if (item.type === "error" && typeof item.message === "string" && item.message.trim()) {
      errorExcerpt = truncateChars(item.message, MAX_ERROR_EXCERPT_CHARS);
    } else if (item.type === "tool_call") {
      const toolName = (item.name ?? "tool").trim() || "tool";
      const callId = (item.callId ?? "").trim();
      const status =
        item.status === "completed" || item.status === "failed" || item.status === "canceled"
          ? item.status
          : "running";

      if (callId) {
        if (!callRecords.has(callId)) {
          seenCallOrder.push(callId);
        }
        callRecords.set(callId, { name: toolName, status });
      } else {
        const syntheticId = `__anon_${seenCallOrder.length}`;
        seenCallOrder.push(syntheticId);
        callRecords.set(syntheticId, { name: toolName, status });
      }

      const detail = item.detail;
      if (detail?.type === "edit" && detail.filePath) {
        touchedMap.set(detail.filePath, "edit");
        lastToolSummary = `edit: ${detail.filePath}`;
      } else if (detail?.type === "write" && detail.filePath) {
        touchedMap.set(detail.filePath, "write");
        lastToolSummary = `write: ${detail.filePath}`;
      } else if (detail?.type === "read" && detail.filePath) {
        if (!touchedMap.has(detail.filePath)) {
          touchedMap.set(detail.filePath, "read");
        }
        lastToolSummary = `read: ${detail.filePath}`;
      } else if (detail?.type === "shell" && detail.command) {
        lastToolSummary = `bash: ${truncateChars(detail.command, 80)}`;
      } else if (detail?.type === "search" && detail.query) {
        lastToolSummary = `search: ${truncateChars(detail.query, 60)}`;
      } else if (detail?.type === "sub_agent") {
        const subTitle = detail.subAgentType?.trim() || toolName;
        lastToolSummary = `subagent: ${truncateChars(subTitle, 60)}`;
      } else {
        lastToolSummary = toolName;
      }

      if (status === "failed" && item.error !== null && item.error !== undefined && !errorExcerpt) {
        const msg = stringifyError(item.error).trim();
        if (msg) errorExcerpt = truncateChars(msg, MAX_ERROR_EXCERPT_CHARS);
      }
    }
  }

  let totalTools = 0;
  let failedTools = 0;
  let consecutiveErrorTool: string | null = null;
  let consecutiveErrorCount = 0;

  for (const callId of seenCallOrder) {
    const rec = callRecords.get(callId);
    if (!rec) continue;
    totalTools += 1;
    if (rec.status === "running") {
      hasRunningTool = true;
      continue;
    }
    if (rec.status === "failed") {
      failedTools += 1;
      if (consecutiveErrorTool === rec.name) {
        consecutiveErrorCount += 1;
      } else {
        consecutiveErrorTool = rec.name;
        consecutiveErrorCount = 1;
      }
    } else if (rec.status === "completed") {
      consecutiveErrorTool = null;
      consecutiveErrorCount = 0;
    }
  }

  const touchedFiles: TouchedFile[] = [];
  for (const [filePath, kind] of touchedMap.entries()) {
    // Preserve raw path without whitespace normalization or ellipsis so paseo/file always opens cleanly
    if (filePath.length <= 1024) {
      touchedFiles.push({ path: filePath, kind });
    }
    if (touchedFiles.length >= MAX_TOUCHED_FILES) break;
  }

  const resolvedOutcome: DeterministicTurnSummary["outcome"] =
    options?.outcome ?? (hasRunningTool ? "running" : errorExcerpt ? "failed" : "completed");

  const resolvedTurnId = targetTurnId ?? filtered[filtered.length - 1]?.turnId ?? null;

  return {
    turnId: resolvedTurnId,
    latestReplyExcerpt: truncateChars(latestReply, MAX_REPLY_EXCERPT_CHARS),
    latestUserPromptExcerpt: truncateChars(latestUserPrompt, MAX_PROMPT_EXCERPT_CHARS),
    touchedFiles,
    toolStats: {
      total: totalTools,
      failed: failedTools,
      consecutiveErrorTool,
      consecutiveErrorCount,
    },
    lastToolSummary: lastToolSummary ? truncateChars(lastToolSummary, 120) : null,
    outcome: resolvedOutcome,
    errorExcerpt,
    extractedAt: options?.extractedAt ?? new Date().toISOString(),
  };
}

export interface ParsedAiSummary {
  progress: string;
  nextStep: string;
  suggestedReplies: string[];
}

export function buildAiSummaryPrompt(input: {
  agentTitle: string | null;
  workspaceName: string | null;
  summary: DeterministicTurnSummary;
}): string {
  const files = input.summary.touchedFiles
    .slice(0, 10)
    .map((f) => `${f.kind}:${f.path}`)
    .join(", ");
  return [
    "你是开发工作台驾驶舱的轮次复盘助手。仅根据下方单轮摘录，用简洁中文输出严格 JSON（不要附加任何多余文字或解释）：",
    '{"progress":"一句话总结本轮进展(<=60字)","nextStep":"一句话说明当前状态或建议下一步(<=60字)","suggestedReplies":["可直接发给Agent的简短中文回复1(<=40字)","可选回复2"]}',
    "",
    `会话标题: ${input.agentTitle ?? "未命名"}`,
    `工作区: ${input.workspaceName ?? "未知"}`,
    `本轮状态: ${input.summary.outcome}`,
    `用户提示摘录: ${input.summary.latestUserPromptExcerpt || "(无)"}`,
    `助手回复摘录: ${input.summary.latestReplyExcerpt || "(无)"}`,
    `改动/读取文件: ${files || "(无)"}`,
    `工具统计: 共 ${input.summary.toolStats.total} 次，失败 ${input.summary.toolStats.failed} 次`,
    input.summary.errorExcerpt ? `错误信息: ${input.summary.errorExcerpt}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function parseAiSummaryResponse(raw: string): ParsedAiSummary | null {
  const stripped = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, "")
    .trim();
  if (!stripped) return null;

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(stripped);
  const candidate = (fenceMatch?.[1] ?? stripped).trim();

  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;

  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
    const progress = typeof parsed.progress === "string" ? truncateChars(parsed.progress, 120) : "";
    const nextStep = typeof parsed.nextStep === "string" ? truncateChars(parsed.nextStep, 120) : "";
    if (!progress && !nextStep) return null;

    const rawReplies = Array.isArray(parsed.suggestedReplies) ? parsed.suggestedReplies : [];
    const suggestedReplies: string[] = [];
    for (const item of rawReplies) {
      if (typeof item !== "string") continue;
      const cleaned = truncateChars(item, 80);
      if (cleaned && !suggestedReplies.includes(cleaned)) {
        suggestedReplies.push(cleaned);
      }
      if (suggestedReplies.length >= 2) break;
    }

    return {
      progress: progress || nextStep,
      nextStep: nextStep || "查看本轮详情后决定下一步",
      suggestedReplies,
    };
  } catch {
    return null;
  }
}

function cloneRecord(rec: CockpitPersistedAgentRecord): CockpitPersistedAgentRecord {
  return {
    ...rec,
    receipt: { ...rec.receipt },
    deterministicSummary: rec.deterministicSummary
      ? {
          ...rec.deterministicSummary,
          touchedFiles: rec.deterministicSummary.touchedFiles.map((f) => ({ ...f })),
          toolStats: { ...rec.deterministicSummary.toolStats },
        }
      : null,
    aiSummary: rec.aiSummary
      ? {
          ...rec.aiSummary,
          suggestedReplies: [...rec.aiSummary.suggestedReplies],
        }
      : null,
  };
}

function evictionRank(rec: CockpitPersistedAgentRecord): number {
  // Higher rank = keep longer! Pinned & keepUnread & tagged/snoozed are most precious.
  let score = 0;
  if (rec.receipt.pinned) score += 4;
  if (rec.receipt.keepUnread) score += 3;
  if (rec.receipt.flowTag !== "none") score += 2;
  if (rec.receipt.snoozedUntil) score += 1;
  return score;
}

function sortIdsByEvictionOrder(agents: Record<string, CockpitPersistedAgentRecord>): string[] {
  return Object.keys(agents).sort((a, b) => {
    const recA = agents[a]!;
    const recB = agents[b]!;
    const rankDiff = evictionRank(recA) - evictionRank(recB);
    if (rankDiff !== 0) return rankDiff;
    const timeA = Date.parse(recA.updatedAt) || 0;
    const timeB = Date.parse(recB.updatedAt) || 0;
    if (timeA !== timeB) return timeA - timeB;
    return a.localeCompare(b);
  });
}

export function fitStateToByteBudget(
  input: CockpitPersistedState,
  maxBytes: number = MAX_STATE_WRITE_BYTES,
): CockpitPersistedState {
  const agents: Record<string, CockpitPersistedAgentRecord> = {};
  for (const [id, rec] of Object.entries(input.agents)) {
    agents[id] = cloneRecord(rec);
  }

  // First enforce MAX_PERSISTED_AGENTS count cap
  let ordered = sortIdsByEvictionOrder(agents);
  while (ordered.length > MAX_PERSISTED_AGENTS) {
    const victim = ordered.shift()!;
    delete agents[victim];
  }

  const measure = () => utf8ByteLength(JSON.stringify({ version: 1, agents }));
  if (measure() <= maxBytes) {
    return { version: 1, agents };
  }

  // Stage 1: Compact regenerable excerpts & drop excess touchedFiles (never mutate real file paths!)
  for (const id of Object.keys(agents)) {
    const rec = agents[id]!;
    if (rec.deterministicSummary) {
      rec.deterministicSummary.touchedFiles = rec.deterministicSummary.touchedFiles.slice(0, 6);
      rec.deterministicSummary.latestReplyExcerpt = truncateChars(
        rec.deterministicSummary.latestReplyExcerpt,
        120,
      );
      rec.deterministicSummary.latestUserPromptExcerpt = truncateChars(
        rec.deterministicSummary.latestUserPromptExcerpt,
        80,
      );
      if (rec.deterministicSummary.errorExcerpt) {
        rec.deterministicSummary.errorExcerpt = truncateChars(
          rec.deterministicSummary.errorExcerpt,
          100,
        );
      }
    }
    if (rec.aiSummary) {
      rec.aiSummary.progress = truncateChars(rec.aiSummary.progress, 80);
      rec.aiSummary.nextStep = truncateChars(rec.aiSummary.nextStep, 80);
      rec.aiSummary.suggestedReplies = rec.aiSummary.suggestedReplies
        .slice(0, 2)
        .map((s) => truncateChars(s, 48));
    }
  }
  if (measure() <= maxBytes) {
    return { version: 1, agents };
  }

  // Stage 2: Drop regenerable summaries from oldest / lowest-rank records first
  ordered = sortIdsByEvictionOrder(agents);
  for (const id of ordered) {
    const rec = agents[id]!;
    if (rec.deterministicSummary || rec.aiSummary) {
      rec.deterministicSummary = null;
      rec.aiSummary = null;
      if (measure() <= maxBytes) {
        return { version: 1, agents };
      }
    }
  }

  // Stage 3: Trim lastError text
  for (const id of ordered) {
    const rec = agents[id]!;
    if (rec.lastError) {
      rec.lastError = truncateChars(rec.lastError, 80);
    }
  }
  if (measure() <= maxBytes) {
    return { version: 1, agents };
  }

  // Stage 4: Evict lowest-priority / oldest records until strictly within budget
  ordered = sortIdsByEvictionOrder(agents);
  while (ordered.length > 0 && measure() > maxBytes) {
    const victim = ordered.shift()!;
    delete agents[victim];
  }

  return { version: 1, agents };
}

export function buildAiTurnSummaryRecord(
  parsed: ParsedAiSummary,
  meta: {
    turnId: string | null;
    engine: "paseo" | "http";
    model: string;
    generatedAt?: string;
  },
): AiTurnSummary {
  return {
    turnId: meta.turnId,
    progress: parsed.progress,
    nextStep: parsed.nextStep,
    suggestedReplies: parsed.suggestedReplies,
    engine: meta.engine,
    model: meta.model,
    generatedAt: meta.generatedAt ?? new Date().toISOString(),
  };
}

function normalizeProviderSubagentStatus(raw: string | undefined): ProviderSubagentStatus {
  if (raw === "completed" || raw === "failed" || raw === "canceled") return raw;
  return "running";
}

function formatSubagentLastAction(
  actions:
    | ReadonlyArray<{
        index?: number;
        toolName?: string;
        summary?: string;
      }>
    | undefined,
): string | null {
  if (!actions || actions.length === 0) return null;
  const last = actions[actions.length - 1];
  if (!last) return null;
  const tool = typeof last.toolName === "string" ? last.toolName.trim() : "";
  const summary = typeof last.summary === "string" ? truncateChars(last.summary, 64) : "";
  if (tool && summary) return `${tool}: ${summary}`;
  if (summary) return summary;
  return tool || null;
}

export function extractTimelineProviderSubagents(
  entries: readonly TimelineEntryLike[],
  fallbackTimestamp = "1970-01-01T00:00:00.000Z",
  options?: { maxItems?: number },
): ProviderSubagentItem[] {
  const byKey = new Map<string, ProviderSubagentItem>();
  let anonIdx = 0;

  for (const entry of entries) {
    const item = entry.item;
    if (item.type !== "tool_call") continue;
    const detail = item.detail;
    if (!detail || detail.type !== "sub_agent") continue;

    const callId = typeof item.callId === "string" && item.callId.trim() ? item.callId.trim() : null;
    const childSessionId =
      typeof detail.childSessionId === "string" && detail.childSessionId.trim()
        ? detail.childSessionId.trim()
        : null;
    const id = childSessionId ?? callId ?? `subagent_${++anonIdx}`;
    const key = callId ?? id;

    const title = truncateChars(
      (typeof detail.subAgentType === "string" && detail.subAgentType.trim()) ||
        (typeof item.name === "string" && item.name.trim()) ||
        "子智能体",
      80,
    );
    const description =
      typeof detail.description === "string" && detail.description.trim()
        ? truncateChars(detail.description, 160)
        : null;
    const lastAction = formatSubagentLastAction(detail.actions);
    const updatedAt =
      typeof entry.timestamp === "string" && entry.timestamp.trim()
        ? entry.timestamp.trim()
        : fallbackTimestamp;

    const prev = byKey.get(key);
    byKey.set(key, {
      id,
      parentSubagentId: prev?.parentSubagentId ?? null,
      provider: prev?.provider,
      title: title || prev?.title || "子智能体",
      description: description ?? prev?.description ?? null,
      subtitle: prev?.subtitle ?? null,
      status: normalizeProviderSubagentStatus(item.status),
      toolCallId: callId ?? prev?.toolCallId ?? null,
      updatedAt,
      lastAction: lastAction ?? prev?.lastAction ?? null,
      archived: false,
    });
  }

  return sortAndBoundProviderSubagents(Array.from(byKey.values()), options?.maxItems);
}

function sortAndBoundProviderSubagents(
  items: readonly ProviderSubagentItem[],
  maxItems = MAX_PROVIDER_SUBAGENTS_PER_AGENT,
): ProviderSubagentItem[] {
  const sorted = [...items].sort((a, b) => {
    const aRun = !a.archived && a.status === "running" ? 0 : 1;
    const bRun = !b.archived && b.status === "running" ? 0 : 1;
    if (aRun !== bRun) return aRun - bRun;
    const aMs = Date.parse(a.updatedAt) || 0;
    const bMs = Date.parse(b.updatedAt) || 0;
    if (bMs !== aMs) return bMs - aMs;
    return a.id.localeCompare(b.id);
  });
  return Number.isFinite(maxItems) ? sorted.slice(0, maxItems) : sorted;
}

/**
 * Authoritatively merges real-time `agent.provider_subagents.update` items with timeline-extracted
 * `detail.type === "sub_agent"` entries. Live daemon updates always win on status/title/archived
 * (including async background subagents whose parent tool call already returned), while timeline
 * fills historical entries and descriptions/actions not yet present in live memory.
 */
export function mergeProviderSubagents(
  live: readonly ProviderSubagentItem[],
  timeline: readonly ProviderSubagentItem[],
): ProviderSubagentItem[] {
  if (live.length === 0 && timeline.length === 0) return [];

  const merged: ProviderSubagentItem[] = [];
  const byId = new Map<string, number>();
  const byToolCallId = new Map<string, number>();

  for (const item of live) {
    const idx = merged.length;
    merged.push({ ...item });
    byId.set(item.id, idx);
    if (item.toolCallId) byToolCallId.set(item.toolCallId, idx);
  }

  for (const tl of timeline) {
    const matchIdx =
      byId.get(tl.id) ??
      (tl.toolCallId ? byToolCallId.get(tl.toolCallId) : undefined);
    if (matchIdx !== undefined) {
      const existing = merged[matchIdx]!;
      merged[matchIdx] = {
        ...existing,
        description: existing.description ?? tl.description,
        lastAction: existing.lastAction ?? tl.lastAction,
        toolCallId: existing.toolCallId ?? tl.toolCallId,
      };
      if (tl.toolCallId && !byToolCallId.has(tl.toolCallId)) {
        byToolCallId.set(tl.toolCallId, matchIdx);
      }
    } else {
      const idx = merged.length;
      merged.push({ ...tl });
      byId.set(tl.id, idx);
      if (tl.toolCallId) byToolCallId.set(tl.toolCallId, idx);
    }
  }

  return sortAndBoundProviderSubagents(merged);
}

/**
 * Compares business-significant fields of two deterministic turn summaries, ignoring `extractedAt`
 * so idempotent brief refetches on unchanged timelines do not bump watch revisions or loop!
 */
export function isDeterministicSummaryContentEqual(
  a: DeterministicTurnSummary | null,
  b: DeterministicTurnSummary | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.turnId !== b.turnId ||
    a.latestReplyExcerpt !== b.latestReplyExcerpt ||
    a.latestUserPromptExcerpt !== b.latestUserPromptExcerpt ||
    a.lastToolSummary !== b.lastToolSummary ||
    a.outcome !== b.outcome ||
    a.errorExcerpt !== b.errorExcerpt ||
    a.toolStats.total !== b.toolStats.total ||
    a.toolStats.failed !== b.toolStats.failed ||
    a.toolStats.consecutiveErrorTool !== b.toolStats.consecutiveErrorTool ||
    a.toolStats.consecutiveErrorCount !== b.toolStats.consecutiveErrorCount ||
    a.touchedFiles.length !== b.touchedFiles.length
  ) {
    return false;
  }
  for (let i = 0; i < a.touchedFiles.length; i += 1) {
    if (
      a.touchedFiles[i]?.path !== b.touchedFiles[i]?.path ||
      a.touchedFiles[i]?.kind !== b.touchedFiles[i]?.kind
    ) {
      return false;
    }
  }
  return true;
}
