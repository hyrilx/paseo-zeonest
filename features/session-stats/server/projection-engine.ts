import { createHash } from "node:crypto";
import type { AgentTimelineItem, AgentUsage, ToolCallTimelineItem } from "@getpaseo/protocol/agent-types";
import { reconstructContextAtOrder } from "../shared/context-model";
import {
  CHECK_KIND_LABELS,
  CONTEXT_CATEGORY_META,
  formatDuration,
  formatPercent,
  formatSignedTokens,
  formatTokens,
  TIMELINE_AXIS_META,
} from "../shared/format";
import {
  CONTEXT_CATEGORIES,
  TIMELINE_AXES,
  type ActionAttachmentSummary,
  type ActionDetailPayload,
  type CheckKind,
  type ContextBrowserItem,
  type ContextCategoryDeltas,
  type ContextCategoryId,
  type ContextCategoryTotals,
  type ContextChangeEvent,
  type ContextCompositionRow,
  type ContextHighlight,
  type ContextMilestoneFlag,
  type ContextProjection,
  type ContextTimelinePoint,
  type ObservedToolCatalogRow,
  type SessionInspectionFull,
  type TimelineActionNode,
  type TimelineActionStatus,
  type TimelineAxisId,
  type TimelineHighlight,
  type TimelineProjection,
  type TimelineTurnPartition,
  type TruncatedTextBlock,
} from "../shared/contracts";
import {
  classifyTimelineItemAxis,
  classifyToolSource,
  countToolDiffLines,
  detectCheckKind,
  measureItemTokenFootprint,
  safeBoundedJson,
} from "./classify";
import {
  buildStableTurnKey,
  classifyProviderUsageScope,
  estimateTokens,
  isSpanRetired,
  parseNativeMetrics,
  type CanonicalTimelineEntry,
  type LiveTurnSnapshot,
  type PersistedTurnRecord,
  type TimelineRetirement,
  type TurnToolEntry,
} from "./metrics-engine";

export { reconstructContextAtOrder };

export const COMPACT_DETAIL_CHAR_LIMIT = 24_000;
export const EXPANDED_DETAIL_CHAR_LIMIT = 160_000;
const HEAVY_OUTPUT_TOKEN_THRESHOLD = 4_000;

function collapseLine(text: string, maxLen = 140): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1))}…`;
}

function truncateBlock(text: string, limit: number): TruncatedTextBlock {
  const totalChars = text.length;
  if (totalChars <= limit) {
    return { text, truncated: false, totalChars };
  }
  return {
    text: text.slice(0, limit),
    truncated: true,
    totalChars,
  };
}

function parseTimestampMs(iso: string, fallback: number): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function summarizeToolTargetAndPreview(item: ToolCallTimelineItem): {
  target: string;
  summary: string;
  preview: string;
  exitCode: number | null;
  checkKind: CheckKind | null;
} {
  const d = item.detail;
  switch (d.type) {
    case "read":
      return {
        target: d.filePath,
        summary: collapseLine(`读取 ${d.filePath}`, 120),
        preview: collapseLine(d.content ?? d.filePath, 200),
        exitCode: null,
        checkKind: null,
      };
    case "edit":
      return {
        target: d.filePath,
        summary: collapseLine(`修改 ${d.filePath}`, 120),
        preview: collapseLine(d.unifiedDiff || d.newString || d.filePath, 200),
        exitCode: null,
        checkKind: null,
      };
    case "write":
      return {
        target: d.filePath,
        summary: collapseLine(`写入 ${d.filePath}`, 120),
        preview: collapseLine(d.content || d.filePath, 200),
        exitCode: null,
        checkKind: null,
      };
    case "shell": {
      const firstCmd = d.command.split(/\r?\n/, 1)[0]?.trim() || d.command;
      return {
        target: collapseLine(firstCmd, 96),
        summary: collapseLine(firstCmd, 120),
        preview: collapseLine(d.output || firstCmd, 200),
        exitCode: typeof d.exitCode === "number" ? d.exitCode : null,
        checkKind: detectCheckKind(d.command),
      };
    }
    case "search":
      return {
        target: collapseLine(d.query, 96),
        summary: collapseLine(`检索 ${d.query}`, 120),
        preview: collapseLine(
          d.content ||
            (d.filePaths ? `${d.filePaths.length} 个文件` : "") ||
            (d.webResults ? `${d.webResults.length} 条网页结果` : d.query),
          200,
        ),
        exitCode: null,
        checkKind: null,
      };
    case "fetch":
      return {
        target: collapseLine(d.url, 96),
        summary: collapseLine(`请求 ${d.url}`, 120),
        preview: collapseLine(d.result || d.url, 200),
        exitCode: null,
        checkKind: null,
      };
    case "sub_agent":
      return {
        target: collapseLine(d.description || d.subAgentType || item.name, 96),
        summary: collapseLine(d.description || d.subAgentType || "子 Agent 调用", 120),
        preview: collapseLine(d.log || d.description || "", 200),
        exitCode: null,
        checkKind: null,
      };
    case "worktree_setup":
      return {
        target: collapseLine(d.branchName || d.worktreePath, 96),
        summary: collapseLine(`工作树 ${d.branchName}`, 120),
        preview: collapseLine(d.log || d.worktreePath, 200),
        exitCode: null,
        checkKind: null,
      };
    case "plan":
      return {
        target: "计划",
        summary: collapseLine(d.text, 120),
        preview: collapseLine(d.text, 200),
        exitCode: null,
        checkKind: null,
      };
    case "plain_text":
      return {
        target: collapseLine(d.label || item.name, 96),
        summary: collapseLine(d.label || d.text || item.name, 120),
        preview: collapseLine(d.text || d.label || "", 200),
        exitCode: null,
        checkKind: null,
      };
    case "unknown": {
      const inPreview = safeBoundedJson(d.input, 240);
      const outPreview = safeBoundedJson(d.output, 240);
      return {
        target: collapseLine(inPreview, 80),
        summary: collapseLine(`${item.name} ${inPreview}`, 120),
        preview: collapseLine(outPreview || inPreview, 200),
        exitCode: null,
        checkKind: null,
      };
    }
  }
}

export interface BuildSessionInspectionInput {
  agentId: string;
  provider: string | null;
  epoch: string | null;
  incarnation?: number;
  projectionVersion?: number;
  entries: readonly CanonicalTimelineEntry[];
  retirements: readonly TimelineRetirement[];
  persistedTurns: readonly PersistedTurnRecord[];
  liveTurn: LiveTurnSnapshot | null;
  latestUsage: AgentUsage | null;
  /** Timeline sequence number at which `latestUsage` was recorded, when observed live. */
  latestUsageSeq?: number | null;
  /** False when `latestUsage` came from a prior turn superseded by a newer turn or unanchored compaction. */
  latestUsageAligned?: boolean;
  calibrationFactor: number;
  truncated: boolean;
  now: number;
}

interface InternalCoalescedAction {
  actionId: string;
  actionOrder: number;
  turnKey: string;
  localTurnOrd: number;
  turnActionIndex: number;
  axis: TimelineAxisId;
  itemType: string;
  name: string;
  target: string;
  summary: string;
  previewExcerpt: string;
  status: TimelineActionStatus;
  startedAt: number;
  endedAt: number | null;
  seqStart: number;
  seqEnd: number;
  callId: string | null;
  linesAdded: number;
  linesRemoved: number;
  exitCode: number | null;
  checkKind: CheckKind | null;
  inputTokensEst: number;
  outputTokensEst: number;
  contextCategory: Exclude<ContextCategoryId, "baseline">;
  isSkillInjection: boolean;
  compactionPreTokens: number | null;
  compactionTrigger: string | null;
  providerSwitchSummary: string | null;
  attachmentCount: number;
  accumulatedText: string;
  latestItem: AgentTimelineItem;
}

interface InternalTurnBucket {
  localOrd: number;
  turnId: string | null;
  userMessageKey: string | null;
  turnKey: string;
  seqStart: number;
  seqEnd: number;
  startedAt: number;
  endedAt: number;
  promptExcerpt: string;
  replyExcerpt: string;
  nativeMetrics: ReturnType<typeof parseNativeMetrics> | null;
}

function buildSnapshotHash(
  epoch: string | null,
  incarnation: number,
  projectionVersion: number,
  retirements: readonly TimelineRetirement[],
  truncated: boolean,
): string {
  const retiredSig = [...retirements]
    .sort((a, b) => a.retireFromSeq - b.retireFromSeq || a.seq - b.seq)
    .map((r) => `${r.retireFromSeq}-${r.seq}`)
    .join(",");
  const hash = createHash("sha256")
    .update(`${epoch ?? "none"}|inc:${incarnation}|pv:${projectionVersion}|${truncated ? "1" : "0"}|${retiredSig}`)
    .digest("hex")
    .slice(0, 16);
  return `${epoch ?? "none"}:inc${incarnation}:pv${projectionVersion}:${hash}`;
}

export function buildSessionInspection(input: BuildSessionInspectionInput): SessionInspectionFull {
  const epoch = input.epoch ?? "default";
  const cal = Number.isFinite(input.calibrationFactor) && input.calibrationFactor > 0 ? input.calibrationFactor : 1;
  const activeEntries = input.entries.filter((entry) => !isSpanRetired(entry.seqStart, entry.seqEnd, input.retirements));

  const persistedByKey = new Map<string, PersistedTurnRecord>();
  const persistedByTurnId = new Map<string, PersistedTurnRecord>();
  const persistedToolByCallId = new Map<string, { turn: PersistedTurnRecord; tool: TurnToolEntry }>();
  for (const pt of input.persistedTurns) {
    persistedByKey.set(pt.turnKey, pt);
    if (pt.turnId) persistedByTurnId.set(pt.turnId, pt);
    for (const tool of pt.tools) {
      persistedToolByCallId.set(tool.callId, { turn: pt, tool });
    }
  }
  if (input.liveTurn) {
    for (const tool of input.liveTurn.tools) {
      if (!persistedToolByCallId.has(tool.callId)) {
        persistedToolByCallId.set(tool.callId, {
          turn: {
            turnKey: input.liveTurn.turnKey,
            turnIndex: 0,
            epoch: input.liveTurn.epoch,
            seqStart: input.liveTurn.seqStart,
            seqEnd: input.liveTurn.seqEnd,
            turnId: input.liveTurn.turnId,
            userMessageKey: input.liveTurn.userMessageKey,
            outcome: "completed",
            source: "observed",
            model: null,
            startedAt: input.liveTurn.startedAt,
            endedAt: null,
            completeObserved: input.liveTurn.completeObserved,
            modelMs: input.liveTurn.modelMs,
            toolWallMs: input.liveTurn.toolWallMs,
            toolCumulativeMs: input.liveTurn.toolCumulativeMs,
            parallelSavedMs: input.liveTurn.parallelSavedMs,
            permissionMs: input.liveTurn.permissionMs,
            ttftSumMs: input.liveTurn.ttftSumMs,
            ttftCount: input.liveTurn.ttftCount,
            decodeTokens: input.liveTurn.decodeTokens,
            decodeMs: input.liveTurn.decodeMs,
            fullEstimatedTokens: 0,
            steps: input.liveTurn.steps,
            toolCount: input.liveTurn.tools.length,
            toolFailedCount: 0,
            toolCanceledCount: 0,
            tools: input.liveTurn.tools,
            nativeSpeedTps: null,
            nativeModelMs: null,
            nativeToolMs: null,
            nativeTtftMs: null,
            nativeSteps: null,
            nativeInputTokens: null,
            nativeOutputTokens: null,
            nativeCacheHitPercent: null,
            nativeCostUsd: null,
          },
          tool,
        });
      }
    }
  }

  const turns: InternalTurnBucket[] = [];
  let currentTurn: InternalTurnBucket | null = null;
  const seenUsers = new Set<string>();
  const actions: InternalCoalescedAction[] = [];
  const toolActionIndexByCallId = new Map<string, number>();
  let lastClockMs = 0;
  let highSeq = -1;

  for (const entry of activeEntries) {
    highSeq = Math.max(highSeq, entry.seqEnd);
    const ts = parseTimestampMs(entry.timestamp, lastClockMs);
    lastClockMs = Math.max(lastClockMs, ts);
    const item = entry.item;
    const entryTurnId = entry.turnId?.trim() || null;

    let startsNewTurn = false;
    let userMessageKey: string | null = null;
    if (item.type === "user_message") {
      const keys = [item.messageId, item.clientMessageId].filter((k): k is string => Boolean(k));
      const seen = keys.some((k) => seenUsers.has(k));
      for (const k of keys) seenUsers.add(k);
      userMessageKey = keys[0] ?? null;
      if (seen) {
        continue;
      }
      if (!currentTurn) startsNewTurn = true;
      else if (entryTurnId && currentTurn.turnId && entryTurnId === currentTurn.turnId) startsNewTurn = false;
      else startsNewTurn = true;
    } else if (entryTurnId && (!currentTurn || (currentTurn.turnId && currentTurn.turnId !== entryTurnId))) {
      // If a status-only tool completion arrives without matching turn, keep it attached to its starting callId's turn!
      if (item.type === "tool_call" && toolActionIndexByCallId.has(item.callId)) {
        startsNewTurn = false;
      } else {
        startsNewTurn = true;
      }
    } else if (!currentTurn) {
      startsNewTurn = true;
    }

    if (startsNewTurn || !currentTurn) {
      const localOrd = turns.length + 1;
      const turnKey = buildStableTurnKey({
        turnId: entryTurnId,
        userMessageKey,
        epoch,
        seqStart: entry.seqStart,
      });
      currentTurn = {
        localOrd,
        turnId: entryTurnId,
        userMessageKey,
        turnKey,
        seqStart: entry.seqStart,
        seqEnd: entry.seqEnd,
        startedAt: ts,
        endedAt: ts,
        promptExcerpt: item.type === "user_message" ? collapseLine(item.text, 180) : "",
        replyExcerpt: "",
        nativeMetrics: entry.turnMetrics ? parseNativeMetrics(entry.turnMetrics) : null,
      };
      turns.push(currentTurn);
    } else {
      if (!currentTurn.turnId && entryTurnId) {
        currentTurn.turnId = entryTurnId;
        currentTurn.turnKey = buildStableTurnKey({
          turnId: entryTurnId,
          userMessageKey: currentTurn.userMessageKey,
          epoch,
          seqStart: currentTurn.seqStart,
        });
      }
      if (!currentTurn.userMessageKey && userMessageKey) {
        currentTurn.userMessageKey = userMessageKey;
        if (!currentTurn.turnId) {
          currentTurn.turnKey = buildStableTurnKey({
            userMessageKey,
            epoch,
            seqStart: currentTurn.seqStart,
          });
        }
      }
      currentTurn.seqStart = Math.min(currentTurn.seqStart, entry.seqStart);
      currentTurn.seqEnd = Math.max(currentTurn.seqEnd, entry.seqEnd);
      currentTurn.startedAt = Math.min(currentTurn.startedAt, ts);
      currentTurn.endedAt = Math.max(currentTurn.endedAt, ts);
      if (item.type === "user_message" && !currentTurn.promptExcerpt) {
        currentTurn.promptExcerpt = collapseLine(item.text, 180);
      }
      if (entry.turnMetrics && entry.turnMetrics.length > 0) {
        currentTurn.nativeMetrics = parseNativeMetrics(entry.turnMetrics);
      }
    }

    // Coalesce consecutive streaming `reasoning` or `assistant_message` chunks within the same turn
    // (never coalescing across a retirement boundary so every advertised action span remains retrievable!)
    if (item.type === "reasoning" || item.type === "assistant_message") {
      if (!item.text) continue;
      const prev = actions[actions.length - 1];
      if (
        prev &&
        prev.localTurnOrd === currentTurn.localOrd &&
        prev.itemType === item.type &&
        !isSpanRetired(prev.seqStart, Math.max(prev.seqEnd, entry.seqEnd), input.retirements)
      ) {
        prev.seqEnd = Math.max(prev.seqEnd, entry.seqEnd);
        prev.endedAt = Math.max(prev.endedAt ?? ts, ts);
        prev.accumulatedText += item.text;
        prev.outputTokensEst = estimateTokens(prev.accumulatedText) * cal;
        prev.summary = collapseLine(prev.accumulatedText, 120);
        prev.previewExcerpt = collapseLine(prev.accumulatedText, 200);
        prev.latestItem = { ...item, text: prev.accumulatedText };
        if (item.type === "assistant_message") {
          currentTurn.replyExcerpt = collapseLine(prev.accumulatedText, 200);
        }
        continue;
      }

      const tok = estimateTokens(item.text) * cal;
      const isReasoning = item.type === "reasoning";
      if (!isReasoning) {
        currentTurn.replyExcerpt = collapseLine(item.text, 200);
      }
      const turnActionCount = actions.filter((a) => a.localTurnOrd === currentTurn!.localOrd).length + 1;
      actions.push({
        actionId: `${epoch}:${entry.seqStart}`,
        actionOrder: actions.length + 1,
        turnKey: currentTurn.turnKey,
        localTurnOrd: currentTurn.localOrd,
        turnActionIndex: turnActionCount,
        axis: "thinking",
        itemType: item.type,
        name: isReasoning ? "思考推理" : "助手回复",
        target: isReasoning ? "推理链" : "文本输出",
        summary: collapseLine(item.text, 120),
        previewExcerpt: collapseLine(item.text, 200),
        status: "completed",
        startedAt: ts,
        endedAt: ts,
        seqStart: entry.seqStart,
        seqEnd: entry.seqEnd,
        callId: null,
        linesAdded: 0,
        linesRemoved: 0,
        exitCode: null,
        checkKind: null,
        inputTokensEst: 0,
        outputTokensEst: tok,
        contextCategory: isReasoning ? "reasoning" : "assistant",
        isSkillInjection: false,
        compactionPreTokens: null,
        compactionTrigger: null,
        providerSwitchSummary: null,
        attachmentCount: 0,
        accumulatedText: item.text,
        latestItem: item,
      });
      continue;
    }

    // Coalesce `tool_call` start (`running`) and terminal (`completed`/`failed`/`canceled`) by `callId`
    if (item.type === "tool_call") {
      const existingIdx = toolActionIndexByCallId.get(item.callId);
      const axis = classifyTimelineItemAxis(item);
      const meta = summarizeToolTargetAndPreview(item);
      const diff = countToolDiffLines(item.detail);
      const footprint = measureItemTokenFootprint(item, estimateTokens);
      let status: TimelineActionStatus = item.status;
      if (item.detail.type === "shell" && typeof item.detail.exitCode === "number" && item.detail.exitCode !== 0) {
        status = "failed";
      }

      if (existingIdx !== undefined) {
        const existing = actions[existingIdx]!;
        if (!isSpanRetired(existing.seqStart, Math.max(existing.seqEnd, entry.seqEnd), input.retirements)) {
          existing.seqEnd = Math.max(existing.seqEnd, entry.seqEnd);
          existing.status = status;
          existing.endedAt = status === "running" ? null : Math.max(existing.startedAt, ts);
          if (meta.target) existing.target = meta.target;
          if (meta.summary) existing.summary = meta.summary;
          if (meta.preview) existing.previewExcerpt = meta.preview;
          existing.linesAdded = Math.max(existing.linesAdded, diff.added);
          existing.linesRemoved = Math.max(existing.linesRemoved, diff.removed);
          if (meta.exitCode !== null) existing.exitCode = meta.exitCode;
          if (meta.checkKind !== null) existing.checkKind = meta.checkKind;
          existing.inputTokensEst = Math.max(existing.inputTokensEst, footprint.inputTokens * cal);
          existing.outputTokensEst = Math.max(existing.outputTokensEst, footprint.outputTokens * cal);
          existing.isSkillInjection = existing.isSkillInjection || footprint.isSkillInjection;
          existing.contextCategory = existing.isSkillInjection
            ? "injected"
            : existing.outputTokensEst >= existing.inputTokensEst
              ? "tool_output"
              : "tool_input";
          existing.latestItem = item;
          continue;
        }
        // Close superseded pre-gap fragment so a retired middle delta never leaves an open running phantom block!
        if (existing.status === "running") {
          existing.status = "canceled";
          existing.endedAt = existing.endedAt ?? existing.startedAt;
        }
      }

      const turnActionCount = actions.filter((a) => a.localTurnOrd === currentTurn!.localOrd).length + 1;
      const idx = actions.length;
      toolActionIndexByCallId.set(item.callId, idx);
      actions.push({
        actionId: `${epoch}:${entry.seqStart}`,
        actionOrder: idx + 1,
        turnKey: currentTurn.turnKey,
        localTurnOrd: currentTurn.localOrd,
        turnActionIndex: turnActionCount,
        axis,
        itemType: "tool_call",
        name: item.name || "tool",
        target: meta.target,
        summary: meta.summary,
        previewExcerpt: meta.preview,
        status,
        startedAt: ts,
        endedAt: status === "running" ? null : ts,
        seqStart: entry.seqStart,
        seqEnd: entry.seqEnd,
        callId: item.callId,
        linesAdded: diff.added,
        linesRemoved: diff.removed,
        exitCode: meta.exitCode,
        checkKind: meta.checkKind,
        inputTokensEst: footprint.inputTokens * cal,
        outputTokensEst: footprint.outputTokens * cal,
        contextCategory: footprint.isSkillInjection
          ? "injected"
          : footprint.outputTokens >= footprint.inputTokens
            ? "tool_output"
            : "tool_input",
        isSkillInjection: footprint.isSkillInjection,
        compactionPreTokens: null,
        compactionTrigger: null,
        providerSwitchSummary: null,
        attachmentCount: 0,
        accumulatedText: "",
        latestItem: item,
      });
      continue;
    }

    // Coalesce `compaction` loading + completed
    if (item.type === "compaction") {
      const prev = actions[actions.length - 1];
      const preTok =
        typeof item.preTokens === "number" && Number.isFinite(item.preTokens) && item.preTokens > 0 ? item.preTokens : null;
      if (
        prev &&
        prev.itemType === "compaction" &&
        prev.status === "running" &&
        !isSpanRetired(prev.seqStart, Math.max(prev.seqEnd, entry.seqEnd), input.retirements)
      ) {
        prev.seqEnd = Math.max(prev.seqEnd, entry.seqEnd);
        prev.status = item.status === "completed" ? "completed" : "running";
        prev.endedAt = item.status === "completed" ? Math.max(prev.startedAt, ts) : null;
        if (preTok !== null) prev.compactionPreTokens = preTok;
        if (item.trigger) prev.compactionTrigger = item.trigger;
        prev.latestItem = item;
        continue;
      }
      const turnActionCount = actions.filter((a) => a.localTurnOrd === currentTurn!.localOrd).length + 1;
      const done = item.status === "completed";
      actions.push({
        actionId: `${epoch}:${entry.seqStart}`,
        actionOrder: actions.length + 1,
        turnKey: currentTurn.turnKey,
        localTurnOrd: currentTurn.localOrd,
        turnActionIndex: turnActionCount,
        axis: "system",
        itemType: "compaction",
        name: "上下文压缩",
        target: item.trigger === "manual" ? "手动压缩" : "自动压缩",
        summary: preTok ? `压缩前 ${formatTokens(preTok)}` : "压缩上下文窗口",
        previewExcerpt: preTok ? `触发压缩（压缩前 ${formatTokens(preTok)}）` : "触发上下文压缩",
        status: done ? "completed" : "running",
        startedAt: ts,
        endedAt: done ? ts : null,
        seqStart: entry.seqStart,
        seqEnd: entry.seqEnd,
        callId: null,
        linesAdded: 0,
        linesRemoved: 0,
        exitCode: null,
        checkKind: null,
        inputTokensEst: 0,
        outputTokensEst: 0,
        contextCategory: "injected",
        isSkillInjection: false,
        compactionPreTokens: preTok,
        compactionTrigger: item.trigger ?? null,
        providerSwitchSummary: null,
        attachmentCount: 0,
        accumulatedText: "",
        latestItem: item,
      });
      continue;
    }

    // Remaining item types: `user_message`, `todo`, `provider_switch`, `error`, `notification`, `plugin`
    const footprint = measureItemTokenFootprint(item, estimateTokens);
    const axis = classifyTimelineItemAxis(item);
    const turnActionCount = actions.filter((a) => a.localTurnOrd === currentTurn!.localOrd).length + 1;
    let name: string = item.type;
    let target = "";
    let summary = "";
    let status: TimelineActionStatus = "completed";
    let attachmentCount = 0;
    let providerSwitchSummary: string | null = null;

    if (item.type === "user_message") {
      name = "用户消息";
      attachmentCount = item.images?.length ?? 0;
      target = attachmentCount > 0 ? `${attachmentCount} 个图片附件` : "用户指令";
      summary = collapseLine(item.text || (attachmentCount > 0 ? `[${attachmentCount} 张图片]` : "空消息"), 120);
    } else if (item.type === "todo") {
      name = "任务清单";
      const doneCount = item.items.filter((t) => t.completed || t.status === "completed").length;
      target = `${doneCount}/${item.items.length} 完成`;
      summary = collapseLine(item.items.map((t) => t.text).join(" · "), 120);
    } else if (item.type === "provider_switch") {
      name = "模型/供应方切换";
      const fromStr = item.fromModel ? `${item.fromProvider}/${item.fromModel}` : item.fromProvider;
      const toStr = item.toModel ? `${item.toProvider}/${item.toModel}` : item.toProvider;
      target = `${fromStr} → ${toStr}`;
      providerSwitchSummary = target;
      summary = `切换至 ${toStr}（携带 ${item.context.includedItems} 项上下文）`;
    } else if (item.type === "error") {
      name = "会话错误";
      status = "failed";
      target = "运行异常";
      summary = collapseLine(item.message, 120);
    } else if (item.type === "notification") {
      name = "系统通知";
      if (item.level === "error") status = "failed";
      target = item.level;
      summary = collapseLine(item.message, 120);
    } else if (item.type === "plugin") {
      name = `插件记录 · ${item.kind}`;
      target = item.pluginId;
      summary = collapseLine(safeBoundedJson(item.data, 160), 120);
    }

    actions.push({
      actionId: `${epoch}:${entry.seqStart}`,
      actionOrder: actions.length + 1,
      turnKey: currentTurn.turnKey,
      localTurnOrd: currentTurn.localOrd,
      turnActionIndex: turnActionCount,
      axis,
      itemType: item.type,
      name,
      target,
      summary,
      previewExcerpt: summary,
      status,
      startedAt: ts,
      endedAt: ts,
      seqStart: entry.seqStart,
      seqEnd: entry.seqEnd,
      callId: null,
      linesAdded: 0,
      linesRemoved: 0,
      exitCode: null,
      checkKind: null,
      inputTokensEst: footprint.inputTokens * cal,
      outputTokensEst: footprint.outputTokens * cal,
      contextCategory: footprint.primaryCategory,
      isSkillInjection: footprint.isSkillInjection,
      compactionPreTokens: null,
      compactionTrigger: null,
      providerSwitchSummary,
      attachmentCount,
      accumulatedText: "",
      latestItem: item,
    });
  }

  // Propagate final upgraded `turnKey` from each owning turn bucket to all actions in that turn,
  // and mark actively streaming/reasoning tail output as `running` instead of prematurely `completed`.
  const turnBucketByOrd = new Map<number, InternalTurnBucket>();
  for (const t of turns) turnBucketByOrd.set(t.localOrd, t);
  const thinkingCountByTurnOrd = new Map<number, number>();
  for (const act of actions) {
    const bucket = turnBucketByOrd.get(act.localTurnOrd);
    if (bucket) act.turnKey = bucket.turnKey;
    if (act.axis === "thinking") {
      thinkingCountByTurnOrd.set(act.localTurnOrd, (thinkingCountByTurnOrd.get(act.localTurnOrd) ?? 0) + 1);
    }
  }

  if (
    input.liveTurn &&
    (input.liveTurn.phase.kind === "streaming" || input.liveTurn.phase.kind === "reasoning") &&
    actions.length > 0 &&
    turns.length > 0
  ) {
    const tailAct = actions[actions.length - 1]!;
    const tailTurn = turns[turns.length - 1]!;
    const matchesLiveTurnBucket =
      tailAct.localTurnOrd === tailTurn.localOrd &&
      (input.liveTurn.turnKey === tailTurn.turnKey ||
        (tailTurn.turnId && input.liveTurn.turnId === tailTurn.turnId) ||
        !input.liveTurn.turnId);
    const matchesLiveKind =
      (input.liveTurn.phase.kind === "reasoning" && tailAct.itemType === "reasoning") ||
      (input.liveTurn.phase.kind === "streaming" && tailAct.itemType === "assistant_message");
    if (matchesLiveTurnBucket && matchesLiveKind) {
      tailAct.status = "running";
      tailAct.endedAt = null;
    }
  }

  // Resolve stable turnIndex aligned to persisted turn ledger (prevents renumbering on truncated tail!)
  const resolvedTurnIndexByOrd = new Map<number, { turnIndex: number; persisted: PersistedTurnRecord | null }>();
  let fallbackNextTurnIndex = 1;
  for (const t of turns) {
    const matched =
      persistedByKey.get(t.turnKey) ??
      (t.turnId ? persistedByTurnId.get(t.turnId) : undefined) ??
      null;
    const turnIndex = matched && matched.turnIndex > 0 ? matched.turnIndex : fallbackNextTurnIndex;
    fallbackNextTurnIndex = Math.max(fallbackNextTurnIndex, turnIndex) + 1;
    resolvedTurnIndexByOrd.set(t.localOrd, { turnIndex, persisted: matched });
  }

  // Build TimelineActionNodes with fused observed durations/TTFT/TPS (and strict running = null duration!)
  const timelineActions: TimelineActionNode[] = [];
  const presentAxes = new Set<TimelineAxisId>();
  let totalParallelSavedMs = 0;
  let anyParallelSaved = false;
  for (const pt of input.persistedTurns) {
    if (pt.parallelSavedMs !== null && pt.parallelSavedMs !== undefined) {
      anyParallelSaved = true;
      totalParallelSavedMs += Math.max(0, pt.parallelSavedMs);
    }
  }

  for (const act of actions) {
    const turnResolution = resolvedTurnIndexByOrd.get(act.localTurnOrd)!;
    const turnIndex = turnResolution.turnIndex;
    const pt = turnResolution.persisted;
    presentAxes.add(act.axis);

    let durationMs: number | null = null;
    let timingSource: TimelineActionNode["timingSource"] = "timeline";
    let endedAt: number | null = act.endedAt;
    let ttftMs: number | null = null;
    let tps: number | null = null;
    let tpsSource: TimelineActionNode["tpsSource"] = null;

    if (act.status === "running") {
      endedAt = null;
      durationMs = null;
      timingSource = "running";
    } else if (act.callId && persistedToolByCallId.has(act.callId)) {
      const obsTool = persistedToolByCallId.get(act.callId)!.tool;
      if (obsTool.durationMs !== null) {
        durationMs = obsTool.durationMs;
        endedAt = act.startedAt + obsTool.durationMs;
        timingSource = "observed";
      } else if (act.endedAt !== null) {
        durationMs = Math.max(0, act.endedAt - act.startedAt);
      }
    } else if (act.endedAt !== null) {
      durationMs = Math.max(0, act.endedAt - act.startedAt);
    }

    if (act.axis === "thinking" && pt && act.status !== "running") {
      const turnThinkingCount = thinkingCountByTurnOrd.get(act.localTurnOrd) ?? 1;
      if (turnThinkingCount === 1) {
        if (pt.ttftCount > 0) ttftMs = pt.ttftSumMs / pt.ttftCount;
        else if (pt.nativeTtftMs !== null) ttftMs = pt.nativeTtftMs;
      }
      if (pt.nativeSpeedTps !== null) {
        tps = pt.nativeSpeedTps;
        tpsSource = "exact";
      } else if (pt.decodeMs > 0 && pt.decodeTokens > 0) {
        tps = (pt.decodeTokens * cal * 1000) / pt.decodeMs;
        tpsSource = "calibrated";
      }
      // Never substitute whole-turn `pt.modelMs` onto an output event's timestamp (`startedAt + pt.modelMs`
      // can extend past turn end when prefill preceded `startedAt`). Retain observed/timeline segment boundaries only.
    }

    timelineActions.push({
      actionId: act.actionId,
      actionOrder: act.actionOrder,
      turnKey: act.turnKey,
      turnIndex,
      turnActionIndex: act.turnActionIndex,
      axis: act.axis,
      itemType: act.itemType,
      name: act.name,
      target: act.target,
      summary: act.summary,
      previewExcerpt: act.previewExcerpt,
      status: act.status,
      startedAt: act.startedAt,
      endedAt,
      durationMs,
      ttftMs,
      tps,
      tpsSource,
      timingSource,
      seqStart: act.seqStart,
      seqEnd: act.seqEnd,
      callId: act.callId,
      linesAdded: act.linesAdded,
      linesRemoved: act.linesRemoved,
      exitCode: act.exitCode,
      checkKind: act.checkKind,
      estimatedTokens: Math.round(act.inputTokensEst + act.outputTokensEst),
      attachmentCount: act.attachmentCount,
      hasDetail: true,
    });
  }

  const activeAxes = TIMELINE_AXES.filter((axis) => presentAxes.has(axis));

  const timelineTurns: TimelineTurnPartition[] = [];
  let totalActiveMs = 0;

  for (const t of turns) {
    const { turnIndex, persisted } = resolvedTurnIndexByOrd.get(t.localOrd)!;
    const ownActions = timelineActions.filter((a) => a.turnIndex === turnIndex);
    const hasRunningAction = ownActions.some((a) => a.status === "running");
    const isLiveRunning =
      hasRunningAction ||
      Boolean(input.liveTurn && (input.liveTurn.turnKey === t.turnKey || (t.turnId && input.liveTurn.turnId === t.turnId)));

    let outcome: TimelineTurnPartition["outcome"] = persisted?.outcome ?? "completed";
    if (isLiveRunning) outcome = "running";
    else if (ownActions.some((a) => a.itemType === "error")) outcome = "failed";

    const maxActionEnd = ownActions.reduce((m, a) => Math.max(m, a.endedAt ?? a.startedAt), t.endedAt);
    const persistedWall =
      persisted && (persisted.modelMs !== null || persisted.toolWallMs !== null || persisted.permissionMs !== null)
        ? (persisted.modelMs ?? 0) + (persisted.toolWallMs ?? 0) + (persisted.permissionMs ?? 0)
        : null;
    const durationMs = isLiveRunning ? null : persistedWall ?? Math.max(0, maxActionEnd - t.startedAt);
    if (durationMs !== null) totalActiveMs += durationMs;

    timelineTurns.push({
      turnKey: t.turnKey,
      turnIndex,
      outcome,
      promptExcerpt: t.promptExcerpt,
      replyExcerpt: t.replyExcerpt,
      startedAt: t.startedAt,
      endedAt: isLiveRunning ? null : Math.max(t.startedAt, maxActionEnd),
      durationMs,
      actionCount: ownActions.length,
      toolCount: ownActions.filter((a) => a.itemType === "tool_call").length,
      failedCount: ownActions.filter((a) => a.status === "failed").length,
      outputTokens: persisted?.nativeOutputTokens ?? t.nativeMetrics?.outputTokens ?? null,
      costUsd: persisted?.nativeCostUsd ?? t.nativeMetrics?.costUsd ?? null,
    });
  }

  // Extract notable Timeline Highlights
  const timelineHighlights: TimelineHighlight[] = [];
  const toolNodes = timelineActions.filter((a) => a.itemType === "tool_call");

  // 1. Consecutive failure streak
  let streakNodes: TimelineActionNode[] = [];
  let worstStreak: TimelineActionNode[] = [];
  for (const node of toolNodes) {
    if (node.status === "failed") {
      streakNodes.push(node);
      if (streakNodes.length > worstStreak.length) worstStreak = [...streakNodes];
    } else if (node.status === "completed") {
      streakNodes = [];
    }
  }
  if (worstStreak.length >= 2) {
    const tail = worstStreak[worstStreak.length - 1]!;
    timelineHighlights.push({
      id: "tl-fail-streak",
      tone: "danger",
      title: `连续 ${worstStreak.length} 次工具失败`,
      detail: `${tail.name} · ${tail.target || tail.summary}`,
      badge: `${worstStreak.length} 连败`,
      turnKey: tail.turnKey,
      turnIndex: tail.turnIndex,
      actionId: tail.actionId,
      seqStart: tail.seqStart,
    });
  }

  // 2. Slowest tool action
  const slowestTool = [...toolNodes]
    .filter((n) => n.durationMs !== null && n.durationMs >= 1000)
    .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))[0];
  if (slowestTool && slowestTool.durationMs !== null) {
    timelineHighlights.push({
      id: "tl-slowest-tool",
      tone: slowestTool.durationMs >= 30_000 ? "warning" : "default",
      title: `最慢工具：${slowestTool.name}`,
      detail: slowestTool.target || slowestTool.summary,
      badge: formatDuration(slowestTool.durationMs),
      turnKey: slowestTool.turnKey,
      turnIndex: slowestTool.turnIndex,
      actionId: slowestTool.actionId,
      seqStart: slowestTool.seqStart,
    });
  }

  // 3. Highest TTFT or longest thinking
  const slowestThinking = [...timelineActions]
    .filter((n) => n.axis === "thinking" && ((n.ttftMs ?? 0) >= 1500 || (n.durationMs ?? 0) >= 3000))
    .sort((a, b) => Math.max(b.ttftMs ?? 0, b.durationMs ?? 0) - Math.max(a.ttftMs ?? 0, a.durationMs ?? 0))[0];
  if (slowestThinking) {
    const useTtft = (slowestThinking.ttftMs ?? 0) >= 2000;
    const metricMs = useTtft ? slowestThinking.ttftMs! : slowestThinking.durationMs!;
    timelineHighlights.push({
      id: "tl-longest-think",
      tone: metricMs >= 15_000 ? "warning" : "default",
      title: useTtft ? "最高首字延迟 TTFT" : "最长单段思考与生成",
      detail: slowestThinking.summary,
      badge: formatDuration(metricMs),
      turnKey: slowestThinking.turnKey,
      turnIndex: slowestThinking.turnIndex,
      actionId: slowestThinking.actionId,
      seqStart: slowestThinking.seqStart,
    });
  }

  // 4. Largest confirmed file edit
  const biggestEdit = [...toolNodes]
    .filter((n) => n.axis === "write" && n.status === "completed" && n.linesAdded + n.linesRemoved >= 20)
    .sort((a, b) => b.linesAdded + b.linesRemoved - (a.linesAdded + a.linesRemoved))[0];
  if (biggestEdit) {
    timelineHighlights.push({
      id: "tl-biggest-edit",
      tone: "default",
      title: "最大代码变更",
      detail: biggestEdit.target,
      badge: `+${biggestEdit.linesAdded} -${biggestEdit.linesRemoved}`,
      turnKey: biggestEdit.turnKey,
      turnIndex: biggestEdit.turnIndex,
      actionId: biggestEdit.actionId,
      seqStart: biggestEdit.seqStart,
    });
  }

  // 5. Verification checks status (only confirmed completed checks count as passed)
  const checkNodes = toolNodes.filter((n) => n.checkKind !== null && n.status !== "running");
  if (checkNodes.length > 0) {
    const lastCheck = checkNodes[checkNodes.length - 1]!;
    const passedChecks = checkNodes.filter((n) => n.status === "completed").length;
    const failedChecks = checkNodes.filter((n) => n.status === "failed").length;
    const checkLabel = CHECK_KIND_LABELS[lastCheck.checkKind!];
    timelineHighlights.push({
      id: "tl-check-status",
      tone: lastCheck.status === "failed" ? "danger" : lastCheck.status === "canceled" ? "warning" : "ok",
      title:
        lastCheck.status === "failed"
          ? `${checkLabel}未通过`
          : lastCheck.status === "canceled"
            ? `${checkLabel}已取消`
            : failedChecks > 0
              ? `${checkLabel}修复后通过`
              : `${checkLabel}通过`,
      detail: lastCheck.target,
      badge: `${passedChecks}/${checkNodes.length}`,
      turnKey: lastCheck.turnKey,
      turnIndex: lastCheck.turnIndex,
      actionId: lastCheck.actionId,
      seqStart: lastCheck.seqStart,
    });
  }

  // 6. Parallel overlap saved
  if (anyParallelSaved && totalParallelSavedMs >= 1000 && timelineTurns.length > 0) {
    const firstTurn = timelineTurns[0]!;
    timelineHighlights.push({
      id: "tl-parallel-saved",
      tone: "ok",
      title: "并行工具节省等待",
      detail: "多工具并发重叠执行缩短了总墙钟耗时",
      badge: `省 ${formatDuration(totalParallelSavedMs)}`,
      turnKey: firstTurn.turnKey,
      turnIndex: firstTurn.turnIndex,
      actionId: null,
      seqStart: null,
    });
  }

  const timeline: TimelineProjection = {
    activeAxes,
    totalActiveMs,
    parallelSavedMs: anyParallelSaved ? totalParallelSavedMs : null,
    turns: timelineTurns,
    actions: timelineActions,
    highlights: timelineHighlights,
  };

  /* ==========================================================================
   * Context Projection (7 Categories, Step/Turn Timeline, Change Reasons, Browser)
   * ======================================================================== */

  // Find completed compaction orders to assign deterministic estimated archival boundaries
  const completedCompactionOrders = actions
    .filter((a) => a.itemType === "compaction" && a.status === "completed")
    .map((a) => a.actionOrder);

  const findNextCompactionOrder = (order: number): number | null => {
    for (const compOrder of completedCompactionOrders) {
      if (compOrder > order) return compOrder;
    }
    return null;
  };

  const contextItems: ContextBrowserItem[] = [];
  const toolCatalogMap = new Map<
    string,
    { calls: number; inputTokens: number; outputTokens: number }
  >();

  for (const act of actions) {
    const turnIndex = resolvedTurnIndexByOrd.get(act.localTurnOrd)!.turnIndex;
    const estCompacted = findNextCompactionOrder(act.actionOrder);

    if (act.itemType === "tool_call") {
      const catEntry = toolCatalogMap.get(act.name) ?? { calls: 0, inputTokens: 0, outputTokens: 0 };
      catEntry.calls += 1;
      catEntry.inputTokens += act.inputTokensEst;
      catEntry.outputTokens += act.outputTokensEst;
      toolCatalogMap.set(act.name, catEntry);

      if (act.isSkillInjection) {
        contextItems.push({
          itemId: `${act.actionId}:injected`,
          actionId: act.actionId,
          actionOrder: act.actionOrder,
          turnKey: act.turnKey,
          turnIndex,
          seqStart: act.seqStart,
          seqEnd: act.seqEnd,
          category: "injected",
          assistantKind: "tool",
          title: `技能/规则加载 · ${act.name}`,
          subtitle: act.target,
          excerpt: act.previewExcerpt,
          tokens: Math.round(act.inputTokensEst + act.outputTokensEst),
          attachmentCount: 0,
          estimatedCompactedAtOrder: estCompacted,
        });
      } else {
        if (act.inputTokensEst > 0) {
          contextItems.push({
            itemId: `${act.actionId}:in`,
            actionId: act.actionId,
            actionOrder: act.actionOrder,
            turnKey: act.turnKey,
            turnIndex,
            seqStart: act.seqStart,
            seqEnd: act.seqEnd,
            category: "tool_input",
            assistantKind: "tool",
            title: `${act.name}（调用参数）`,
            subtitle: act.target,
            excerpt: act.summary,
            tokens: Math.round(act.inputTokensEst),
            attachmentCount: 0,
            estimatedCompactedAtOrder: estCompacted,
          });
        }
        if (act.outputTokensEst > 0) {
          contextItems.push({
            itemId: `${act.actionId}:out`,
            actionId: act.actionId,
            actionOrder: act.actionOrder,
            turnKey: act.turnKey,
            turnIndex,
            seqStart: act.seqStart,
            seqEnd: act.seqEnd,
            category: "tool_output",
            assistantKind: "tool",
            title: `${act.name}（返回结果）`,
            subtitle: act.target,
            excerpt: act.previewExcerpt,
            tokens: Math.round(act.outputTokensEst),
            attachmentCount: 0,
            estimatedCompactedAtOrder: estCompacted,
          });
        }
      }
      continue;
    }

    if (act.itemType === "compaction") continue;

    const totalTok = Math.round(act.inputTokensEst + act.outputTokensEst);
    let assistantKind: ContextBrowserItem["assistantKind"] = null;
    if (act.itemType === "reasoning") assistantKind = "thinking";
    else if (act.itemType === "assistant_message") assistantKind = "answer";

    contextItems.push({
      itemId: `${act.actionId}:body`,
      actionId: act.actionId,
      actionOrder: act.actionOrder,
      turnKey: act.turnKey,
      turnIndex,
      seqStart: act.seqStart,
      seqEnd: act.seqEnd,
      category: act.contextCategory,
      assistantKind,
      title: act.name,
      subtitle: act.target,
      excerpt: act.previewExcerpt,
      tokens: totalTok,
      attachmentCount: act.attachmentCount,
      estimatedCompactedAtOrder: estCompacted,
    });
  }

  const observedTools: ObservedToolCatalogRow[] = [...toolCatalogMap.entries()]
    .map(([name, agg]) => {
      const src = classifyToolSource(name);
      return {
        name,
        sourceKind: src.sourceKind,
        sourceLabel: src.sourceLabel,
        calls: agg.calls,
        inputTokens: Math.round(agg.inputTokens),
        outputTokens: Math.round(agg.outputTokens),
        totalTokens: Math.round(agg.inputTokens + agg.outputTokens),
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls || a.name.localeCompare(b.name));

  // Helper: verifies that a persisted turn's `contextWindowUsedTokens` strictly follows `afterSeq`
  // (or all completed compactions in that turn) AND strictly precedes `beforeSeq` when bounded by a next compaction.
  const getPostCompactionPersistedUsed = (
    localTurnOrd: number,
    persisted: PersistedTurnRecord | null,
    afterSeq = -1,
    beforeSeq: number | null = null,
  ): number | null => {
    if (
      !persisted ||
      typeof persisted.contextWindowUsedTokens !== "number" ||
      !Number.isFinite(persisted.contextWindowUsedTokens) ||
      persisted.contextWindowUsedTokens < 0
    ) {
      return null;
    }
    const turnActs = actions.filter((a) => a.localTurnOrd === localTurnOrd);
    if (beforeSeq !== null) {
      // Another completed compaction occurs later: a turn-end occupancy sample in the SAME turn cannot precede a later same-turn compaction
      // unless its explicit sequence sits strictly inside `(afterSeq, beforeSeq)`.
      const hasLaterSameTurnComp = turnActs.some(
        (a) => a.itemType === "compaction" && a.status === "completed" && a.seqStart >= beforeSeq,
      );
      if (persisted.contextWindowUsedSeq !== null && persisted.contextWindowUsedSeq !== undefined) {
        return persisted.contextWindowUsedSeq > afterSeq && persisted.contextWindowUsedSeq < beforeSeq
          ? persisted.contextWindowUsedTokens
          : null;
      }
      if (hasLaterSameTurnComp) return null;
    }
    const maxTurnCompSeq = turnActs
      .filter((a) => a.itemType === "compaction" && a.status === "completed")
      .reduce((m, a) => Math.max(m, a.seqEnd), afterSeq);
    if (maxTurnCompSeq < 0) return persisted.contextWindowUsedTokens;
    if (persisted.contextWindowUsedSeq !== null && persisted.contextWindowUsedSeq !== undefined) {
      return persisted.contextWindowUsedSeq > maxTurnCompSeq ? persisted.contextWindowUsedTokens : null;
    }
    // Without an explicit usage sequence, occupancy can only follow a compaction if a completed model response occurred strictly after it
    const hasModelOutputAfterComp = turnActs.some(
      (a) =>
        (a.itemType === "assistant_message" || a.itemType === "reasoning") &&
        a.status === "completed" &&
        a.seqStart > maxTurnCompSeq,
    );
    return hasModelOutputAfterComp ? persisted.contextWindowUsedTokens : null;
  };

  // Determine point-in-time baseline strictly from temporally aligned occupancy evidence
  // (NEVER cumulative inputTokens, NEVER stale occupancy retained from a pre-compaction or older turn, and NEVER truncated history!)
  const tailTurnBucket = turns.at(-1) ?? null;
  const tailTurnPersisted = tailTurnBucket ? (resolvedTurnIndexByOrd.get(tailTurnBucket.localOrd)?.persisted ?? null) : null;
  const maxOverallCompSeq = actions
    .filter((a) => a.itemType === "compaction" && a.status === "completed")
    .reduce((m, a) => Math.max(m, a.seqEnd), -1);
  const hasCompletedModelOutputInTailAfterComp =
    tailTurnBucket !== null &&
    actions.some(
      (a) =>
        a.localTurnOrd === tailTurnBucket.localOrd &&
        (a.itemType === "assistant_message" || a.itemType === "reasoning") &&
        a.status === "completed" &&
        a.seqStart > maxOverallCompSeq,
    );
  const latestUsageFollowsCompaction =
    maxOverallCompSeq < 0
      ? tailTurnBucket === null ||
        (input.latestUsageSeq !== null &&
          input.latestUsageSeq !== undefined &&
          input.latestUsageSeq >= tailTurnBucket.seqStart) ||
        actions.some(
          (a) =>
            a.localTurnOrd === tailTurnBucket.localOrd &&
            (a.itemType === "assistant_message" || a.itemType === "reasoning" || a.itemType === "tool_call") &&
            a.status !== "running",
        )
      : (input.latestUsageSeq !== null &&
          input.latestUsageSeq !== undefined &&
          input.latestUsageSeq > maxOverallCompSeq) ||
        (input.latestUsageAligned === true && hasCompletedModelOutputInTailAfterComp);

  const rawLatestWindowUsed =
    typeof input.latestUsage?.contextWindowUsedTokens === "number" &&
    Number.isFinite(input.latestUsage.contextWindowUsedTokens) &&
    input.latestUsage.contextWindowUsedTokens >= 0
      ? input.latestUsage.contextWindowUsedTokens
      : null;
  const tailValidPersistedUsed = tailTurnBucket
    ? getPostCompactionPersistedUsed(tailTurnBucket.localOrd, tailTurnPersisted, maxOverallCompSeq)
    : null;
  const priorTurnMatchesLatestWindowUsed =
    turns.length >= 2 &&
    rawLatestWindowUsed !== null &&
    tailValidPersistedUsed === null &&
    input.persistedTurns.some(
      (pt) =>
        tailTurnBucket !== null &&
        pt.turnKey !== tailTurnBucket.turnKey &&
        pt.contextWindowUsedTokens === rawLatestWindowUsed,
    );
  const usageAlignedToTail =
    input.latestUsageAligned !== false &&
    !input.liveTurn &&
    latestUsageFollowsCompaction &&
    !priorTurnMatchesLatestWindowUsed;

  const windowMaxTokens =
    typeof input.latestUsage?.contextWindowMaxTokens === "number" &&
    Number.isFinite(input.latestUsage.contextWindowMaxTokens) &&
    input.latestUsage.contextWindowMaxTokens > 0
      ? input.latestUsage.contextWindowMaxTokens
      : tailTurnPersisted?.contextWindowMaxTokens ?? null;
  const windowUsedTokens = usageAlignedToTail ? rawLatestWindowUsed : tailValidPersistedUsed;
  const remainingTokens =
    windowMaxTokens !== null && windowUsedTokens !== null ? Math.max(0, windowMaxTokens - windowUsedTokens) : null;
  const windowPercent =
    windowMaxTokens !== null && windowUsedTokens !== null ? (windowUsedTokens / windowMaxTokens) * 100 : null;

  const maxOrder = actions.length;
  const currentActiveVisibleSum = contextItems
    .filter((item) => item.estimatedCompactedAtOrder === null || item.estimatedCompactedAtOrder > maxOrder)
    .reduce((sum, item) => sum + item.tokens, 0);

  let baselineTokens: number | null = null;
  let baselineReason: ContextProjection["baselineReason"] = "unreported";

  if (input.truncated) {
    baselineTokens = null;
    baselineReason = "truncated_history";
  } else if (windowUsedTokens !== null) {
    baselineTokens = Math.max(0, Math.round(windowUsedTokens - currentActiveVisibleSum));
    baselineReason = "window_anchor";
  } else if (
    usageAlignedToTail &&
    turns.length === 1 &&
    classifyProviderUsageScope(input.provider) === "per_turn" &&
    actions.every((a) => a.itemType !== "tool_call" && a.itemType !== "compaction" && a.itemType !== "provider_switch") &&
    typeof input.latestUsage?.inputTokens === "number" &&
    Number.isFinite(input.latestUsage.inputTokens)
  ) {
    const firstOutputIdx = actions.findIndex(
      (a) => a.itemType === "assistant_message" || a.itemType === "reasoning",
    );
    if (firstOutputIdx >= 0) {
      const firstOutputSeq = actions[firstOutputIdx]!.seqStart;
      // Ensure there was only ONE request boundary (no user_message interleaved after output started)
      const hasSecondRequest = actions
        .slice(firstOutputIdx + 1)
        .some((a) => a.itemType === "user_message");
      if (!hasSecondRequest) {
        const singlePromptTotal =
          input.latestUsage.inputTokens +
          (typeof input.latestUsage.cachedInputTokens === "number" ? input.latestUsage.cachedInputTokens : 0);
        // Subtract ONLY prompt items that existed strictly BEFORE the model response began!
        const requestBoundaryVisibleSum = contextItems
          .filter(
            (item) =>
              item.seqEnd < firstOutputSeq &&
              (item.category === "user" || item.category === "injected"),
          )
          .reduce((sum, item) => sum + item.tokens, 0);
        baselineTokens = Math.max(0, Math.round(singlePromptTotal - requestBoundaryVisibleSum));
        baselineReason = "first_turn_prompt";
      }
    }
  }

  // Build step-level Context Timeline points & Change Events
  const stepPoints: ContextTimelinePoint[] = [];
  const contextEvents: ContextChangeEvent[] = [];
  let runningCats: ContextCategoryTotals = {
    baseline: 0,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };
  let prevTotalVisible = 0;

  for (let idx = 0; idx < actions.length; idx += 1) {
    const act = actions[idx]!;
    const { turnIndex, persisted } = resolvedTurnIndexByOrd.get(act.localTurnOrd)!;
    const turnMeta = turns.find((t) => t.localOrd === act.localTurnOrd)!;
    const isLastOverall = idx === actions.length - 1;
    const prevCats = { ...runningCats };
    const flags: ContextMilestoneFlag[] = [];
    let compactedDropTokens = 0;

    if (act.itemType === "compaction" && act.status === "completed") {
      flags.push("compaction");
      compactedDropTokens = prevTotalVisible;
      runningCats = {
        baseline: 0,
        user: 0,
        tool_output: 0,
        tool_input: 0,
        assistant: 0,
        reasoning: 0,
        injected: 0,
      };

      // Comparable before/after occupancy anchor check for compaction event (post-anchor MUST sit inside `(act.seqEnd, nextCompSeq)`!)
      let comparableDelta: number | null = null;
      const nextCompletedComp = actions
        .slice(idx + 1)
        .find((a) => a.itemType === "compaction" && a.status === "completed");
      const prevPersisted = input.persistedTurns.find((p) => p.turnIndex === turnIndex - 1);
      const prevValidPreUsed =
        persisted &&
        persisted.contextWindowUsedTokens !== null &&
        persisted.contextWindowUsedTokens !== undefined &&
        persisted.contextWindowUsedSeq !== null &&
        persisted.contextWindowUsedSeq !== undefined &&
        persisted.contextWindowUsedSeq < act.seqStart
          ? persisted.contextWindowUsedTokens
          : (prevPersisted?.contextWindowUsedTokens ?? null);
      const preAnchor = act.compactionPreTokens ?? persisted?.compactionPreTokens ?? prevValidPreUsed;
      const postPersisted = getPostCompactionPersistedUsed(
        act.localTurnOrd,
        persisted,
        act.seqEnd,
        nextCompletedComp ? nextCompletedComp.seqStart : null,
      );
      const postAnchor = postPersisted ?? (!nextCompletedComp && isLastOverall ? windowUsedTokens : null);
      if (preAnchor !== null && postAnchor !== null && postAnchor <= preAnchor) {
        comparableDelta = Math.round(postAnchor - preAnchor);
      }

      contextEvents.push({
        eventId: `evt:${act.actionId}:compaction`,
        kind: "compaction",
        turnKey: act.turnKey,
        turnIndex,
        actionOrder: act.actionOrder,
        actionId: act.actionId,
        itemId: null,
        timestamp: act.startedAt,
        title: act.compactionTrigger === "manual" ? "手动压缩上下文" : "自动压缩上下文",
        source: preAnchor ? `压缩前 ${formatTokens(preAnchor)}` : "上下文压缩检查点",
        deltaTokens: comparableDelta,
        estimated: comparableDelta === null,
      });
    } else {
      const ownItems = contextItems.filter((item) => item.actionOrder === act.actionOrder);
      for (const item of ownItems) {
        runningCats[item.category] += item.tokens;
      }

      if (act.isSkillInjection) {
        flags.push("skill_injection");
        const skillTok = Math.round(act.inputTokensEst + act.outputTokensEst);
        contextEvents.push({
          eventId: `evt:${act.actionId}:skill`,
          kind: "skill_injection",
          turnKey: act.turnKey,
          turnIndex,
          actionOrder: act.actionOrder,
          actionId: act.actionId,
          itemId: ownItems[0]?.itemId ?? null,
          timestamp: act.startedAt,
          title: "技能或规则上下文加载",
          source: act.target || act.name,
          deltaTokens: skillTok,
          estimated: true,
        });
      }

      const outTok = Math.round(act.outputTokensEst);
      if (act.itemType === "tool_call" && !act.isSkillInjection && outTok >= HEAVY_OUTPUT_TOKEN_THRESHOLD) {
        flags.push("heavy_output");
        contextEvents.push({
          eventId: `evt:${act.actionId}:heavy`,
          kind: "heavy_output",
          turnKey: act.turnKey,
          turnIndex,
          actionOrder: act.actionOrder,
          actionId: act.actionId,
          itemId: `${act.actionId}:out`,
          timestamp: act.startedAt,
          title: `大体积工具结果：${act.name}`,
          source: act.target || act.summary,
          deltaTokens: outTok,
          estimated: true,
        });
      }

      if (act.itemType === "provider_switch") {
        flags.push("model_switch");
        contextEvents.push({
          eventId: `evt:${act.actionId}:switch`,
          kind: "model_switch",
          turnKey: act.turnKey,
          turnIndex,
          actionOrder: act.actionOrder,
          actionId: act.actionId,
          itemId: ownItems[0]?.itemId ?? null,
          timestamp: act.startedAt,
          title: "模型或提供方切换",
          source: act.providerSwitchSummary ?? act.summary,
          deltaTokens: Math.round(act.inputTokensEst),
          estimated: true,
        });
      }

      if (act.axis === "agent" && act.itemType === "tool_call") {
        flags.push("sub_agent");
      }
    }

    const totalVisible = Math.round(
      runningCats.user +
        runningCats.tool_output +
        runningCats.tool_input +
        runningCats.assistant +
        runningCats.reasoning +
        runningCats.injected,
    );

    // NEVER retroactively assign latest baselineTokens to historical steps!
    const pointBaseline = isLastOverall && baselineTokens !== null ? baselineTokens : 0;
    const pointCats: ContextCategoryTotals = {
      baseline: pointBaseline,
      user: Math.round(runningCats.user),
      tool_output: Math.round(runningCats.tool_output),
      tool_input: Math.round(runningCats.tool_input),
      assistant: Math.round(runningCats.assistant),
      reasoning: Math.round(runningCats.reasoning),
      injected: Math.round(runningCats.injected),
    };

    const deltas: ContextCategoryDeltas = {
      baseline: 0,
      user: Math.round(runningCats.user - prevCats.user),
      tool_output: Math.round(runningCats.tool_output - prevCats.tool_output),
      tool_input: Math.round(runningCats.tool_input - prevCats.tool_input),
      assistant: Math.round(runningCats.assistant - prevCats.assistant),
      reasoning: Math.round(runningCats.reasoning - prevCats.reasoning),
      injected: Math.round(runningCats.injected - prevCats.injected),
    };

    const ownItems = contextItems.filter((i) => i.actionOrder === act.actionOrder);
    const turnUserItem = contextItems.find((i) => i.turnIndex === turnIndex && i.category === "user");
    const inItem = ownItems.find((i) => i.category === "tool_output" || i.category === "injected" || i.category === "tool_input");
    const respItem = ownItems.find((i) => i.category === "assistant" || i.category === "reasoning");

    stepPoints.push({
      pointId: `step:${act.actionOrder}`,
      granularity: "step",
      order: stepPoints.length + 1,
      turnKey: act.turnKey,
      turnIndex,
      actionOrder: act.actionOrder,
      label: `#${turnIndex}.${act.turnActionIndex}`,
      timestamp: act.startedAt,
      totalVisibleTokens: totalVisible,
      totalEstimatedWindowTokens: isLastOverall && baselineTokens !== null ? totalVisible + baselineTokens : null,
      netDeltaTokens: totalVisible - prevTotalVisible,
      compactedDropTokens: Math.round(compactedDropTokens),
      categories: pointCats,
      deltas,
      flags,
      brief: {
        user: turnMeta.promptExcerpt || "（无用户文本）",
        incoming: inItem ? `${inItem.title} · ${inItem.subtitle || inItem.excerpt}` : act.summary,
        response: respItem ? respItem.excerpt : turnMeta.replyExcerpt || `${TIMELINE_AXIS_META[act.axis].shortLabel} · ${act.name}`,
        userItemId: turnUserItem?.itemId ?? null,
        incomingItemId: inItem?.itemId ?? null,
        responseItemId: respItem?.itemId ?? null,
      },
      reportedWindowUsedTokens: isLastOverall ? windowUsedTokens : null,
      reportedOutputTokens: null,
      reportedCacheHitPercent: null,
    });

    prevTotalVisible = totalVisible;
  }

  // Fold stepPoints into turnPoints (1 bar per turn)
  const turnPoints: ContextTimelinePoint[] = [];
  let prevTurnCats: ContextCategoryTotals = {
    baseline: 0,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };
  let prevTurnVisible = 0;

  for (let tIdx = 0; tIdx < turns.length; tIdx += 1) {
    const t = turns[tIdx]!;
    const { turnIndex, persisted } = resolvedTurnIndexByOrd.get(t.localOrd)!;
    const ownSteps = stepPoints.filter((p) => p.turnIndex === turnIndex);
    if (ownSteps.length === 0) continue;
    const lastStep = ownSteps[ownSteps.length - 1]!;
    const isLastTurn = tIdx === turns.length - 1;

    let turnBaseline = lastStep.categories.baseline;
    let estWindowTotal = lastStep.totalEstimatedWindowTokens;
    const validTurnPersistedUsed = getPostCompactionPersistedUsed(t.localOrd, persisted);
    const turnReportedUsed = validTurnPersistedUsed ?? (isLastTurn ? windowUsedTokens : null);
    if (!input.truncated && turnReportedUsed !== null) {
      turnBaseline = Math.max(0, Math.round(turnReportedUsed - lastStep.totalVisibleTokens));
      estWindowTotal = lastStep.totalVisibleTokens + turnBaseline;
    }

    const cats: ContextCategoryTotals = {
      ...lastStep.categories,
      baseline: turnBaseline,
    };
    const flagSet = new Set<ContextMilestoneFlag>();
    let compactedDrop = 0;
    for (const s of ownSteps) {
      compactedDrop += s.compactedDropTokens;
      for (const f of s.flags) flagSet.add(f);
    }

    const turnUserItem = contextItems.find((i) => i.turnIndex === turnIndex && i.category === "user");
    const biggestTurnToolItem = [...contextItems]
      .filter((i) => i.turnIndex === turnIndex && (i.category === "tool_output" || i.category === "injected"))
      .sort((a, b) => b.tokens - a.tokens)[0];
    const lastTurnRespItem = [...contextItems]
      .filter((i) => i.turnIndex === turnIndex && (i.category === "assistant" || i.category === "reasoning"))
      .at(-1);

    turnPoints.push({
      pointId: `turn:${turnIndex}`,
      granularity: "turn",
      order: turnPoints.length + 1,
      turnKey: t.turnKey,
      turnIndex,
      actionOrder: lastStep.actionOrder,
      label: `#${turnIndex}`,
      timestamp: lastStep.timestamp,
      totalVisibleTokens: lastStep.totalVisibleTokens,
      totalEstimatedWindowTokens: estWindowTotal,
      netDeltaTokens: lastStep.totalVisibleTokens - prevTurnVisible,
      compactedDropTokens: compactedDrop,
      categories: cats,
      deltas: {
        baseline: cats.baseline - prevTurnCats.baseline,
        user: cats.user - prevTurnCats.user,
        tool_output: cats.tool_output - prevTurnCats.tool_output,
        tool_input: cats.tool_input - prevTurnCats.tool_input,
        assistant: cats.assistant - prevTurnCats.assistant,
        reasoning: cats.reasoning - prevTurnCats.reasoning,
        injected: cats.injected - prevTurnCats.injected,
      },
      flags: [...flagSet],
      brief: {
        user: t.promptExcerpt || "（无用户消息）",
        incoming: biggestTurnToolItem
          ? `${biggestTurnToolItem.title} · ${biggestTurnToolItem.subtitle}（${formatTokens(biggestTurnToolItem.tokens)}）`
          : "无新增工具返回",
        response: t.replyExcerpt || lastStep.brief.response,
        userItemId: turnUserItem?.itemId ?? null,
        incomingItemId: biggestTurnToolItem?.itemId ?? null,
        responseItemId: lastTurnRespItem?.itemId ?? null,
      },
      reportedWindowUsedTokens: turnReportedUsed,
      reportedOutputTokens: persisted?.nativeOutputTokens ?? t.nativeMetrics?.outputTokens ?? null,
      reportedCacheHitPercent: persisted?.nativeCacheHitPercent ?? t.nativeMetrics?.cacheHitPercent ?? null,
    });

    prevTurnCats = cats;
    prevTurnVisible = lastStep.totalVisibleTokens;
  }

  // Current composition breakdown (with vs-previous-turn signed deltas!)
  const activeNowItems = contextItems.filter(
    (item) => item.estimatedCompactedAtOrder === null || item.estimatedCompactedAtOrder > maxOrder,
  );
  const prevTurnEndOrder =
    turnPoints.length >= 2 ? turnPoints[turnPoints.length - 2]!.actionOrder : 0;
  const activePrevTurnItems =
    prevTurnEndOrder > 0
      ? contextItems.filter(
          (item) =>
            item.actionOrder <= prevTurnEndOrder &&
            (item.estimatedCompactedAtOrder === null || item.estimatedCompactedAtOrder > prevTurnEndOrder),
        )
      : [];

  const currCatTokens: Record<ContextCategoryId, number> = {
    baseline: baselineTokens ?? 0,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };
  const currCatCounts: Record<ContextCategoryId, number> = {
    baseline: baselineTokens !== null ? 1 : 0,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };
  for (const item of activeNowItems) {
    currCatTokens[item.category] += item.tokens;
    currCatCounts[item.category] += 1;
  }

  const prevCatTokens: Record<ContextCategoryId, number> = {
    baseline: turnPoints.length >= 2 ? turnPoints[turnPoints.length - 2]!.categories.baseline : currCatTokens.baseline,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };
  const prevCatCounts: Record<ContextCategoryId, number> = {
    baseline: currCatCounts.baseline,
    user: 0,
    tool_output: 0,
    tool_input: 0,
    assistant: 0,
    reasoning: 0,
    injected: 0,
  };
  for (const item of activePrevTurnItems) {
    prevCatTokens[item.category] += item.tokens;
    prevCatCounts[item.category] += 1;
  }

  const totalCurrentTokens = CONTEXT_CATEGORIES.reduce((s, c) => s + currCatTokens[c], 0);
  const currentComposition: ContextCompositionRow[] = CONTEXT_CATEGORIES.map((category) => {
    const tokens = Math.round(currCatTokens[category]);
    const sharePercent = totalCurrentTokens > 0 ? Math.min(100, (tokens / totalCurrentTokens) * 100) : 0;
    const wPct = windowMaxTokens && windowMaxTokens > 0 ? (tokens / windowMaxTokens) * 100 : null;
    return {
      category,
      tokens,
      sharePercent,
      windowPercent: wPct,
      itemCount: currCatCounts[category],
      deltaTokens: prevTurnEndOrder > 0 ? Math.round(tokens - prevCatTokens[category]) : tokens,
      deltaItems: prevTurnEndOrder > 0 ? currCatCounts[category] - prevCatCounts[category] : currCatCounts[category],
      estimated: true,
    };
  });

  // Notable Context Highlights
  const contextHighlights: ContextHighlight[] = [];
  if (windowPercent !== null && windowUsedTokens !== null && windowMaxTokens !== null) {
    contextHighlights.push({
      id: "ctx-window-pressure",
      tone: windowPercent >= 90 ? "danger" : windowPercent >= 75 ? "warning" : "ok",
      title: "当前窗口水位与余量",
      detail: `已用 ${formatTokens(windowUsedTokens)} / ${formatTokens(windowMaxTokens)}，剩余 ${formatTokens(remainingTokens)}`,
      badge: `${windowPercent.toFixed(1)}%`,
      targetCategory: null,
      targetActionOrder: maxOrder || null,
      targetItemId: null,
    });
  }

  const topVisibleRow = [...currentComposition]
    .filter((r) => r.category !== "baseline" && r.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)[0];
  if (topVisibleRow) {
    const meta = CONTEXT_CATEGORY_META[topVisibleRow.category];
    contextHighlights.push({
      id: "ctx-top-category",
      tone: topVisibleRow.sharePercent >= 55 ? "warning" : "default",
      title: `头号可见组成：${meta.shortLabel}`,
      detail: `当前约 ${formatTokens(topVisibleRow.tokens)}（占总载荷 ${formatPercent(topVisibleRow.sharePercent, 0)}）`,
      badge: formatPercent(topVisibleRow.sharePercent, 0),
      targetCategory: topVisibleRow.category,
      targetActionOrder: maxOrder || null,
      targetItemId: null,
    });
  }

  const largestItem = [...activeNowItems].sort((a, b) => b.tokens - a.tokens)[0];
  if (largestItem && largestItem.tokens >= 500) {
    contextHighlights.push({
      id: "ctx-largest-item",
      tone: largestItem.tokens >= 12_000 ? "warning" : "default",
      title: `最大单条载荷：${largestItem.title}`,
      detail: largestItem.subtitle || largestItem.excerpt,
      badge: formatTokens(largestItem.tokens),
      targetCategory: largestItem.category,
      targetActionOrder: largestItem.actionOrder,
      targetItemId: largestItem.itemId,
    });
  }

  if (baselineTokens !== null && totalCurrentTokens > 0) {
    const basePct = (baselineTokens / totalCurrentTokens) * 100;
    contextHighlights.push({
      id: "ctx-baseline-share",
      tone: "default",
      title: "系统提示词与工具基座",
      detail: `差值估算约 ${formatTokens(baselineTokens)}（已观测 ${observedTools.length} 种工具）`,
      badge: formatPercent(basePct, 0),
      targetCategory: "baseline",
      targetActionOrder: maxOrder || null,
      targetItemId: null,
    });
  }

  const compactionEvents = contextEvents.filter((e) => e.kind === "compaction");
  if (compactionEvents.length > 0) {
    const lastComp = compactionEvents[compactionEvents.length - 1]!;
    contextHighlights.push({
      id: "ctx-compactions",
      tone: "ok",
      title: `已压缩 ${compactionEvents.length} 次`,
      detail:
        lastComp.deltaTokens !== null
          ? `最近一次净变化 ${formatSignedTokens(lastComp.deltaTokens)}`
          : lastComp.source,
      badge: lastComp.deltaTokens !== null ? formatSignedTokens(lastComp.deltaTokens) : `${compactionEvents.length} 次`,
      targetCategory: null,
      targetActionOrder: lastComp.actionOrder,
      targetItemId: null,
    });
  }

  const context: ContextProjection = {
    windowMaxTokens,
    windowUsedTokens,
    remainingTokens,
    windowPercent,
    baselineTokens,
    baselineReason,
    currentComposition,
    turnPoints,
    stepPoints,
    events: contextEvents,
    items: contextItems,
    observedTools,
    highlights: contextHighlights,
  };

  const snapshotToken = buildSnapshotHash(
    epoch,
    input.incarnation ?? 0,
    input.projectionVersion ?? 0,
    input.retirements,
    input.truncated,
  );
  const revisionDigest = createHash("sha256")
    .update(
      JSON.stringify({
        s: snapshotToken,
        seq: highSeq,
        tr: input.truncated,
        live: input.liveTurn?.phase.kind ?? "idle",
        tl: timeline,
        cx: context,
      }),
    )
    .digest("hex")
    .slice(0, 20);
  const revision = `${snapshotToken}:rev:${revisionDigest}`;

  return {
    mode: "full",
    revision,
    snapshotToken,
    agentId: input.agentId,
    epoch: input.epoch,
    truncated: input.truncated,
    loadedEntries: activeEntries.length,
    generatedAt: input.now,
    timeline,
    context,
  };
}

export interface BuildActionDetailInput {
  agentId: string;
  snapshotToken: string;
  node: TimelineActionNode;
  entries: readonly CanonicalTimelineEntry[];
  retirements?: readonly TimelineRetirement[];
  expandFull?: boolean;
}

export function buildActionDetailFromEntries(input: BuildActionDetailInput): ActionDetailPayload {
  const limit = input.expandFull ? EXPANDED_DETAIL_CHAR_LIMIT : COMPACT_DETAIL_CHAR_LIMIT;
  const retirements = input.retirements ?? [];
  const { node } = input;

  const matching = input.entries.filter((entry) => {
    if (isSpanRetired(entry.seqStart, entry.seqEnd, retirements)) return false;
    if (entry.seqStart < node.seqStart || entry.seqEnd > node.seqEnd) return false;
    if (node.callId) {
      return entry.item.type === "tool_call" && entry.item.callId === node.callId;
    }
    return entry.item.type === node.itemType;
  });

  if (matching.length === 0) {
    throw new Error("目标动作已撤回或超出当前保留历史范围。");
  }

  const latest = matching[matching.length - 1]!;
  const item = latest.item;

  let errorMessage: string | null = null;
  const attachments: ActionAttachmentSummary[] = [];
  let previewKind: ActionDetailPayload["preview"]["kind"] = "text";
  let previewTitle = node.name;
  let previewText = "";
  const metaLines: string[] = [];
  const todoItems: ActionDetailPayload["preview"]["todoItems"] = [];
  const paramEntries: Array<{ key: string; value: string }> = [];
  let rawParamsText = "";
  let hasResult = false;
  let isError = node.status === "failed";
  let resultText = "";

  if (item.type === "reasoning" || item.type === "assistant_message") {
    const combined = matching
      .map((m) => (m.item.type === "reasoning" || m.item.type === "assistant_message" ? m.item.text : ""))
      .join("");
    previewKind = "markdown";
    previewTitle = item.type === "reasoning" ? "思考推理全文" : "助手回复正文";
    previewText = combined;
    resultText = combined;
    hasResult = combined.length > 0;
  } else if (item.type === "user_message") {
    previewKind = "markdown";
    previewTitle = "用户消息内容";
    previewText = item.text;
    paramEntries.push({ key: "messageId", value: item.messageId || item.clientMessageId || "—" });
    rawParamsText = item.text;
    if (Array.isArray(item.images)) {
      for (const img of item.images) {
        attachments.push({
          name: img.fileName || img.id,
          mimeType: img.mimeType,
          sizeBytes: img.size,
          estimatedTokens: 258,
        });
      }
    }
  } else if (item.type === "todo") {
    previewKind = "todo";
    previewTitle = "任务步骤清单";
    for (const t of item.items) {
      const st = t.completed || t.status === "completed" ? "completed" : t.status === "in_progress" ? "in_progress" : "pending";
      todoItems.push({ text: t.text, status: st });
    }
    previewText = item.items.map((t) => `[${t.completed ? "x" : " "}] ${t.text}`).join("\n");
    rawParamsText = JSON.stringify(item.items, null, 2);
  } else if (item.type === "compaction") {
    previewKind = "compaction";
    previewTitle = "上下文压缩记录";
    if (item.trigger) metaLines.push(`触发方式：${item.trigger === "manual" ? "手动" : "自动"}`);
    if (item.preTokens) metaLines.push(`压缩前 Token：${formatTokens(item.preTokens)}`);
    previewText = metaLines.join("\n") || "上下文压缩已完成";
  } else if (item.type === "provider_switch") {
    previewKind = "text";
    previewTitle = "模型与提供方切换";
    metaLines.push(`来源：${item.fromProvider}${item.fromModel ? ` / ${item.fromModel}` : ""}`);
    metaLines.push(`目标：${item.toProvider}${item.toModel ? ` / ${item.toModel}` : ""}`);
    metaLines.push(`携带上下文项：${item.context.includedItems} 项（${item.context.charCount} 字符）`);
    previewText = metaLines.join("\n");
    rawParamsText = JSON.stringify(item.context, null, 2);
  } else if (item.type === "error" || item.type === "notification") {
    previewKind = "text";
    previewTitle = item.type === "error" ? "运行错误" : `系统通知 (${item.level})`;
    previewText = item.message;
    resultText = item.message;
    hasResult = true;
    if (item.type === "error" || item.level === "error") {
      isError = true;
      errorMessage = item.message;
    }
  } else if (item.type === "plugin") {
    previewKind = "text";
    previewTitle = `插件记录 (${item.pluginId} · ${item.kind})`;
    previewText = JSON.stringify(item.data, null, 2);
    rawParamsText = previewText;
  } else if (item.type === "tool_call") {
    if (item.status === "failed" && item.error) {
      errorMessage = typeof item.error === "string" ? item.error : safeBoundedJson(item.error, 4000);
      isError = true;
    }
    const d = item.detail;
    switch (d.type) {
      case "shell":
        previewKind = "shell";
        previewTitle = d.command;
        if (d.cwd) {
          metaLines.push(`工作目录：${d.cwd}`);
          paramEntries.push({ key: "cwd", value: d.cwd });
        }
        if (d.exitCode !== undefined && d.exitCode !== null) {
          metaLines.push(`退出码：${d.exitCode}`);
          if (d.exitCode !== 0) isError = true;
        }
        paramEntries.push({ key: "command", value: d.command });
        rawParamsText = JSON.stringify({ command: d.command, ...(d.cwd ? { cwd: d.cwd } : {}) }, null, 2);
        resultText = d.output ?? errorMessage ?? "";
        previewText = `$ ${d.command}\n\n${resultText}`;
        hasResult = resultText.length > 0;
        break;
      case "read":
        previewKind = "text";
        previewTitle = d.filePath;
        paramEntries.push({ key: "filePath", value: d.filePath });
        if (d.offset !== undefined) paramEntries.push({ key: "offset", value: String(d.offset) });
        if (d.limit !== undefined) paramEntries.push({ key: "limit", value: String(d.limit) });
        rawParamsText = JSON.stringify({ filePath: d.filePath, offset: d.offset, limit: d.limit }, null, 2);
        resultText = d.content ?? errorMessage ?? "";
        previewText = resultText || d.filePath;
        hasResult = resultText.length > 0;
        break;
      case "edit":
        previewKind = "diff";
        previewTitle = d.filePath;
        paramEntries.push({ key: "filePath", value: d.filePath });
        metaLines.push(`代码增删：+${node.linesAdded} / -${node.linesRemoved} 行`);
        rawParamsText = JSON.stringify({ filePath: d.filePath, oldString: d.oldString, newString: d.newString }, null, 2);
        previewText =
          d.unifiedDiff ||
          [
            d.oldString ? `--- 原内容\n${d.oldString}` : "",
            d.newString ? `+++ 新内容\n${d.newString}` : "",
          ]
            .filter(Boolean)
            .join("\n\n");
        resultText =
          d.unifiedDiff ??
          errorMessage ??
          (node.status === "completed"
            ? "编辑已应用"
            : node.status === "running"
              ? "正在执行编辑…"
              : node.status === "canceled"
                ? "操作已取消"
                : "编辑未完成");
        hasResult = true;
        break;
      case "write":
        previewKind = "diff";
        previewTitle = d.filePath;
        paramEntries.push({ key: "filePath", value: d.filePath });
        metaLines.push(`写入行数：+${node.linesAdded} 行`);
        rawParamsText = JSON.stringify({ filePath: d.filePath, content: d.content }, null, 2);
        previewText = d.content ?? "";
        resultText =
          errorMessage ??
          (node.status === "completed"
            ? `已写入 ${d.filePath}（+${node.linesAdded} 行）`
            : node.status === "running"
              ? "正在执行写入…"
              : node.status === "canceled"
                ? "操作已取消"
                : "写入未完成");
        hasResult = true;
        break;
      case "search":
        previewKind = "search";
        previewTitle = d.query;
        paramEntries.push({ key: "query", value: d.query });
        if (d.toolName) paramEntries.push({ key: "toolName", value: d.toolName });
        if (d.mode) paramEntries.push({ key: "mode", value: d.mode });
        if (d.numMatches !== undefined) metaLines.push(`匹配数：${d.numMatches}`);
        if (d.numFiles !== undefined) metaLines.push(`命中文件数：${d.numFiles}`);
        rawParamsText = JSON.stringify({ query: d.query, toolName: d.toolName, mode: d.mode }, null, 2);
        resultText =
          d.content ||
          (d.filePaths ? d.filePaths.join("\n") : "") ||
          (d.webResults ? d.webResults.map((w) => `${w.title}\n  ${w.url}`).join("\n\n") : "") ||
          errorMessage ||
          "";
        previewText = resultText || d.query;
        hasResult = resultText.length > 0;
        break;
      case "fetch":
        previewKind = "fetch";
        previewTitle = d.url;
        paramEntries.push({ key: "url", value: d.url });
        if (d.prompt) paramEntries.push({ key: "prompt", value: d.prompt });
        if (d.code !== undefined) metaLines.push(`HTTP 状态：${d.code} ${d.codeText ?? ""}`.trim());
        if (d.bytes !== undefined) metaLines.push(`字节大小：${d.bytes.toLocaleString("en-US")} B`);
        rawParamsText = JSON.stringify({ url: d.url, prompt: d.prompt }, null, 2);
        resultText = d.result ?? errorMessage ?? "";
        previewText = resultText || d.url;
        hasResult = resultText.length > 0;
        break;
      case "sub_agent":
        previewKind = "sub_agent";
        previewTitle = d.description || d.subAgentType || item.name;
        if (d.subAgentType) paramEntries.push({ key: "subAgentType", value: d.subAgentType });
        if (d.childSessionId) paramEntries.push({ key: "childSessionId", value: d.childSessionId });
        if (d.description) paramEntries.push({ key: "description", value: d.description });
        if (d.actions && d.actions.length > 0) {
          metaLines.push(`子动作数：${d.actions.length}`);
        }
        rawParamsText = JSON.stringify(
          { subAgentType: d.subAgentType, description: d.description, childSessionId: d.childSessionId },
          null,
          2,
        );
        resultText =
          d.log ||
          (d.actions ? d.actions.map((a) => `#${a.index + 1} ${a.toolName}: ${a.summary ?? ""}`).join("\n") : "") ||
          errorMessage ||
          "";
        previewText = resultText || previewTitle;
        hasResult = resultText.length > 0;
        break;
      case "worktree_setup":
        previewKind = "shell";
        previewTitle = `${d.branchName} (${d.worktreePath})`;
        paramEntries.push({ key: "branchName", value: d.branchName });
        paramEntries.push({ key: "worktreePath", value: d.worktreePath });
        rawParamsText = JSON.stringify({ branchName: d.branchName, worktreePath: d.worktreePath }, null, 2);
        resultText = d.log || errorMessage || "";
        previewText = resultText;
        hasResult = resultText.length > 0;
        break;
      case "plan":
        previewKind = "markdown";
        previewTitle = "执行计划";
        previewText = d.text;
        rawParamsText = d.text;
        break;
      case "plain_text":
        previewKind = "text";
        previewTitle = d.label || item.name;
        previewText = d.text ?? "";
        resultText = d.text ?? errorMessage ?? "";
        hasResult = resultText.length > 0;
        break;
      case "unknown":
        previewKind = "text";
        previewTitle = item.name;
        if (d.input && typeof d.input === "object" && !Array.isArray(d.input)) {
          for (const [k, v] of Object.entries(d.input as Record<string, unknown>).slice(0, 16)) {
            paramEntries.push({ key: k, value: collapseLine(safeBoundedJson(v, 300), 160) });
          }
        }
        rawParamsText = JSON.stringify(d.input ?? {}, null, 2) ?? "";
        resultText = (typeof d.output === "string" ? d.output : JSON.stringify(d.output ?? null, null, 2)) || errorMessage || "";
        previewText = resultText || rawParamsText;
        hasResult = d.output !== undefined && d.output !== null;
        break;
    }
  }

  const rawItemJson = JSON.stringify(
    matching.length === 1 ? latest : matching.map((m) => ({ seqStart: m.seqStart, seqEnd: m.seqEnd, timestamp: m.timestamp, item: m.item })),
    null,
    2,
  );

  let decodeMs: number | null = null;
  if (node.durationMs !== null && node.ttftMs !== null && node.durationMs >= node.ttftMs) {
    decodeMs = Math.max(0, node.durationMs - node.ttftMs);
  }

  const auxEntryValueCap = input.expandFull ? 4_000 : 320;
  const auxTodoCap = input.expandFull ? 200 : 40;
  const auxTodoTextCap = input.expandFull ? 1_000 : 240;
  const auxErrorCap = input.expandFull ? 16_000 : 600;
  const boundInline = (val: string, cap: number): string =>
    val.length <= cap ? val : `${val.slice(0, Math.max(1, cap - 1))}…`;

  const boundedErrorMessage = errorMessage ? boundInline(errorMessage, auxErrorCap) : null;
  const boundedTitle = boundInline(previewTitle, 240);
  const boundedMetaLines = metaLines.slice(0, 12).map((line) => boundInline(line, 240));
  const boundedTodoItems = todoItems.slice(0, auxTodoCap).map((t) => ({
    text: boundInline(t.text, auxTodoTextCap),
    status: t.status,
  }));
  const boundedParamEntries = paramEntries.slice(0, 24).map((e) => ({
    key: boundInline(e.key, 80),
    value: boundInline(e.value, auxEntryValueCap),
  }));

  return {
    agentId: input.agentId,
    snapshotToken: input.snapshotToken,
    actionId: node.actionId,
    expanded: Boolean(input.expandFull),
    overview: {
      axis: node.axis,
      itemType: node.itemType,
      name: boundInline(node.name, 120),
      status: node.status,
      turnIndex: node.turnIndex,
      turnActionIndex: node.turnActionIndex,
      target: boundInline(node.target, 320),
      summary: boundInline(node.summary, 320),
      linesAdded: node.linesAdded,
      linesRemoved: node.linesRemoved,
      exitCode: node.exitCode,
      errorMessage: boundedErrorMessage,
      estimatedTokens: node.estimatedTokens,
      attachments: attachments.slice(0, 32).map((att) => ({
        ...att,
        name: boundInline(att.name, 160),
        mimeType: boundInline(att.mimeType, 80),
      })),
    },
    preview: {
      kind: previewKind,
      title: boundedTitle,
      body: truncateBlock(previewText, limit),
      metaLines: boundedMetaLines,
      todoItems: boundedTodoItems,
    },
    params: {
      entries: boundedParamEntries,
      raw: truncateBlock(rawParamsText, limit),
    },
    result: {
      hasResult,
      isError,
      body: truncateBlock(resultText, limit),
    },
    raw: truncateBlock(rawItemJson, limit),
    timing: {
      startedAt: node.startedAt,
      endedAt: node.endedAt,
      durationMs: node.durationMs,
      ttftMs: node.ttftMs,
      decodeMs,
      tps: node.tps,
      tpsSource: node.tpsSource,
      timingSource: node.timingSource,
      seqStart: node.seqStart,
      seqEnd: node.seqEnd,
    },
  };
}
