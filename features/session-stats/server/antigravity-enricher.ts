import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import type { AgentTimelineItem, ToolCallDetail } from "@getpaseo/protocol/agent-types";
import type {
  CompactionSummaryRecord,
  SubagentNode,
  SubagentTree,
} from "../shared/contracts";
import { detectCheckKind, safeBoundedJson } from "./classify";
import {
  analyzeCacheDiagnostics,
  analyzeCheckHistory,
  analyzeErrorClusters,
  analyzeFileChurn,
  normalizeCommandResolutionKey,
  type CacheStepObservation,
  type FileActivitySample,
  type ToolExecutionSample,
} from "./diagnostics";
import { estimateTokens, type CanonicalTimelineEntry } from "./metrics-engine";
import {
  assertSafeRegularFile,
  expandHomePath,
  scanJsonlOffsetsStreaming,
  scanJsonlWithOffsets,
  type ByteLineRef,
  type FileIdentity,
  type LocalActionOffsetBinding,
  type LocalApiStepRecord,
  type LocalCompactionRecord,
  type LocalEnrichmentResult,
  type ScannedJsonlLine,
} from "./local-enricher-types";

const SAFE_CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_SUBAGENT_DEPTH = 4;
const MAX_SUBAGENT_NODES = 64;

export interface AntigravityFileCacheEntry {
  identity: FileIdentity;
  lines: ScannedJsonlLine[];
  malformedLines: number;
  fullIdentity: FileIdentity | null;
  fullOffsetsByStepIndex: Map<number, ByteLineRef>;
}

interface ChildTokenSummaryCache {
  mtimeMs: number;
  sizeBytes: number;
  stepCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asNonNegNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

function parseTsMs(raw: unknown, fallback: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  if (typeof raw === "string") {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return fallback;
}

/**
 * Extracts & validates an Antigravity conversation UUID from Paseo persistence metadata or sessionId.
 * Rejects any path-traversal characters strictly via SAFE_CONVERSATION_ID_RE.
 */
export function extractAntigravityConversationId(persistence: {
  sessionId?: string | null;
  metadata?: Record<string, unknown> | null;
} | null | undefined): string | null {
  if (!persistence) return null;
  const meta = asRecord(persistence.metadata);
  const ppp = asRecord(meta?.pluginProviderPersistence);
  const pppData = asRecord(ppp?.data);
  if (typeof pppData?.sessionId === "string" && SAFE_CONVERSATION_ID_RE.test(pppData.sessionId.trim())) {
    return pppData.sessionId.trim();
  }
  const rawSid = typeof persistence.sessionId === "string" ? persistence.sessionId.trim() : "";
  if (!rawSid) return null;
  if (rawSid.startsWith("plugin:")) {
    try {
      const parsed = JSON.parse(rawSid.slice("plugin:".length)) as unknown;
      const data = asRecord(asRecord(parsed)?.data);
      if (typeof data?.sessionId === "string" && SAFE_CONVERSATION_ID_RE.test(data.sessionId.trim())) {
        return data.sessionId.trim();
      }
    } catch {
      return null;
    }
  }
  if (SAFE_CONVERSATION_ID_RE.test(rawSid)) return rawSid;
  return null;
}

export function resolveAntigravityAppDataDirs(options: {
  overrideDir?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  extraCandidates?: readonly string[];
}): string[] {
  const home = options.homeDir ?? homedir();
  const env = options.env ?? process.env;
  const out: string[] = [];
  const push = (raw: string | undefined) => {
    if (!raw || !raw.trim() || raw.includes("\0")) return;
    const resolved = expandHomePath(raw, home);
    if (resolved && !out.includes(resolved)) out.push(resolved);
  };
  if (options.overrideDir?.trim()) {
    push(options.overrideDir);
    return out;
  }
  if (options.extraCandidates) {
    for (const dir of options.extraCandidates) push(dir);
  }
  push(env.AGY_APP_DATA_DIR);
  push(join(home, ".gemini", "antigravity-cli"));
  push(join(home, ".gemini", "antigravity"));
  return out;
}

export function locateAntigravityTranscript(
  conversationId: string,
  candidateDirs: readonly string[],
): { appDataDir: string; transcriptPath: string; fullTranscriptPath: string | null } | null {
  if (!SAFE_CONVERSATION_ID_RE.test(conversationId)) return null;
  for (const dir of candidateDirs) {
    try {
      const dirStat = lstatSync(dir);
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue;
    } catch {
      continue;
    }
    const logsDir = join(dir, "brain", conversationId, ".system_generated", "logs");
    const transcriptPath = join(logsDir, "transcript.jsonl");
    try {
      assertSafeRegularFile(transcriptPath, { trustedRoot: dir });
      const fullCandidate = join(logsDir, "transcript_full.jsonl");
      let fullTranscriptPath: string | null = null;
      try {
        assertSafeRegularFile(fullCandidate, { trustedRoot: dir });
        fullTranscriptPath = fullCandidate;
      } catch {
        fullTranscriptPath = null;
      }
      return { appDataDir: dir, transcriptPath, fullTranscriptPath };
    } catch {
      // Try next candidate dir
    }
  }
  return null;
}

function buildAgyToolDetail(name: string, args: Record<string, unknown>, output?: string): ToolCallDetail {
  const low = name.trim().toLowerCase();
  const filePath =
    typeof args.Path === "string"
      ? args.Path
      : typeof args.AbsolutePath === "string"
        ? args.AbsolutePath
        : typeof args.TargetFile === "string"
          ? args.TargetFile
          : "";
  if (low === "read_file" || low === "view_file") {
    return {
      type: "read",
      filePath: filePath || "(unknown)",
      ...(output !== undefined ? { content: output } : {}),
      ...(typeof args.StartLine === "number" ? { offset: args.StartLine } : {}),
      ...(typeof args.EndLine === "number" && typeof args.StartLine === "number"
        ? { limit: Math.max(1, args.EndLine - args.StartLine + 1) }
        : {}),
    };
  }
  if (low === "edit_file" || low === "replace_file_content" || low === "multi_replace_file_content") {
    return {
      type: "edit",
      filePath: filePath || "(unknown)",
      ...(typeof args.Target === "string" ? { oldString: args.Target } : {}),
      ...(typeof args.Replacement === "string" ? { newString: args.Replacement } : {}),
    };
  }
  if (low === "write_file" || low === "write_to_file") {
    return {
      type: "write",
      filePath: filePath || "(unknown)",
      ...(typeof args.Content === "string" ? { content: args.Content } : {}),
    };
  }
  if (low === "run_command") {
    const cmd = typeof args.CommandLine === "string" ? args.CommandLine : safeBoundedJson(args, 512);
    return {
      type: "shell",
      command: cmd,
      ...(output !== undefined ? { output } : {}),
    };
  }
  if (low === "search_web" || low === "grep_search" || low === "find_by_name") {
    const query = typeof args.query === "string" ? args.query : typeof args.Query === "string" ? args.Query : safeBoundedJson(args, 256);
    return {
      type: "search",
      query,
      ...(low === "search_web" ? { toolName: "web_search" } : {}),
      ...(output !== undefined ? { content: output } : {}),
    };
  }
  return {
    type: "unknown",
    input: args,
    output: output ?? null,
  };
}

interface RawSummaryRow {
  conversationId: string;
  parentConversationId: string | null;
  title: string;
  agentName: string;
  status: string;
  depth: number;
  coordinator: boolean;
  stepCount: number;
  lastModifiedAt: number | null;
}

/**
 * Queries Antigravity `conversation_summaries.db` strictly non-blocking:
 * - Verifies non-symlink regular file
 * - Opens `{ readOnly: true }`, sets `PRAGMA query_only = ON; PRAGMA busy_timeout = 0;`
 * - Runs bounded BFS (max depth 4, max 64 descendants) and closes DB IMMEDIATELY in `finally`
 *   BEFORE any child `transcript.jsonl` filesystem reads occur!
 */
function queryAntigravitySubagentRows(
  appDataDir: string,
  rootConversationId: string,
): {
  parentConversationId: string | null;
  rows: RawSummaryRow[];
  degradedReason: string | null;
} {
  const dbPath = join(appDataDir, "conversation_summaries.db");
  if (!existsSync(dbPath)) {
    return { parentConversationId: null, rows: [], degradedReason: null };
  }
  try {
    assertSafeRegularFile(dbPath, { trustedRoot: appDataDir });
  } catch (err) {
    return {
      parentConversationId: null,
      rows: [],
      degradedReason: err instanceof Error ? err.message : "conversation_summaries.db 路径不可安全读取",
    };
  }

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA query_only = ON;");
    // Zero-block main-thread invariant: fail immediately on write lock conflict instead of stalling event loop!
    db.exec("PRAGMA busy_timeout = 0;");

    const rootRow = db
      .prepare(
        `SELECT parent_conversation_id, spawner_conversation_id
         FROM conversation_summaries
         WHERE conversation_id = ?`,
      )
      .get(rootConversationId) as { parent_conversation_id?: unknown; spawner_conversation_id?: unknown } | undefined;

    const parentConversationId =
      (typeof rootRow?.parent_conversation_id === "string" && rootRow.parent_conversation_id.trim()) ||
      (typeof rootRow?.spawner_conversation_id === "string" && rootRow.spawner_conversation_id.trim()) ||
      null;

    const childStmt = db.prepare(
      `SELECT conversation_id, parent_conversation_id, spawner_conversation_id, title, agent_name,
              status, step_count, coordinator, last_modified_time
       FROM conversation_summaries
       WHERE (parent_conversation_id = ? OR spawner_conversation_id = ?)
         AND conversation_id != ?
       ORDER BY last_modified_time DESC
       LIMIT ?`,
    );

    const visited = new Set<string>([rootConversationId]);
    const collected: RawSummaryRow[] = [];
    let frontier: Array<{ id: string; depth: number }> = [{ id: rootConversationId, depth: 0 }];

    while (frontier.length > 0 && collected.length < MAX_SUBAGENT_NODES) {
      const nextFrontier: Array<{ id: string; depth: number }> = [];
      for (const item of frontier) {
        if (item.depth >= MAX_SUBAGENT_DEPTH || collected.length >= MAX_SUBAGENT_NODES) continue;
        const remaining = MAX_SUBAGENT_NODES - collected.length;
        const children = childStmt.all(item.id, item.id, item.id, remaining) as Array<Record<string, unknown>>;
        for (const ch of children) {
          const cid = typeof ch.conversation_id === "string" ? ch.conversation_id.trim() : "";
          if (!cid || !SAFE_CONVERSATION_ID_RE.test(cid) || visited.has(cid)) continue;
          visited.add(cid);
          const parentId =
            (typeof ch.parent_conversation_id === "string" && ch.parent_conversation_id.trim()) ||
            (typeof ch.spawner_conversation_id === "string" && ch.spawner_conversation_id.trim()) ||
            item.id;
          const lastMod = parseTsMs(ch.last_modified_time, 0);
          collected.push({
            conversationId: cid,
            parentConversationId: parentId,
            title: typeof ch.title === "string" && ch.title.trim() ? ch.title.trim() : cid.slice(0, 8),
            agentName: typeof ch.agent_name === "string" ? ch.agent_name.trim() : "",
            status: typeof ch.status === "string" ? ch.status.trim() : "",
            depth: item.depth + 1,
            coordinator: Number(ch.coordinator) === 1,
            stepCount: typeof ch.step_count === "number" && Number.isFinite(ch.step_count) ? Math.max(0, Math.floor(ch.step_count)) : 0,
            lastModifiedAt: lastMod > 0 ? lastMod : null,
          });
          nextFrontier.push({ id: cid, depth: item.depth + 1 });
          if (collected.length >= MAX_SUBAGENT_NODES) break;
        }
      }
      frontier = nextFrontier;
    }

    return { parentConversationId, rows: collected, degradedReason: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isLock = /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(msg);
    return {
      parentConversationId: null,
      rows: [],
      degradedReason: isLock ? "conversation_summaries.db 正在写入锁定，已非阻塞跳过子 Agent 树查询" : `子 Agent 索引读取降级：${msg.slice(0, 120)}`,
    };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close failure
      }
    }
  }
}

async function readChildTranscriptTokens(
  appDataDir: string,
  childCid: string,
  childCache: Map<string, ChildTokenSummaryCache>,
): Promise<{ stepCount: number; inputTokens: number; cacheReadTokens: number; outputTokens: number }> {
  const transcriptPath = join(appDataDir, "brain", childCid, ".system_generated", "logs", "transcript.jsonl");
  try {
    const st = assertSafeRegularFile(transcriptPath, { trustedRoot: appDataDir });
    const cached = childCache.get(transcriptPath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.sizeBytes === st.size) {
      return cached;
    }
    const scan = await scanJsonlWithOffsets(transcriptPath, null, undefined, appDataDir);
    let inputTokens = 0;
    let cacheReadTokens = 0;
    let outputTokens = 0;
    let steps = 0;
    for (const line of scan.lines) {
      if (line.parsed.type === "PLANNER_RESPONSE") {
        steps += 1;
        inputTokens += asNonNegNum(line.parsed.input_tokens) ?? 0;
        cacheReadTokens += asNonNegNum(line.parsed.cache_read_tokens) ?? 0;
        outputTokens += asNonNegNum(line.parsed.output_tokens) ?? 0;
      }
    }
    const next: ChildTokenSummaryCache = {
      mtimeMs: st.mtimeMs,
      sizeBytes: st.size,
      stepCount: steps,
      inputTokens: Math.round(inputTokens),
      cacheReadTokens: Math.round(cacheReadTokens),
      outputTokens: Math.round(outputTokens),
    };
    childCache.set(transcriptPath, next);
    if (childCache.size > 128) {
      const oldest = childCache.keys().next().value;
      if (oldest !== undefined) childCache.delete(oldest);
    }
    return next;
  } catch {
    return { stepCount: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
  }
}

export async function enrichAntigravitySessionFiles(input: {
  conversationId: string;
  appDataDir: string;
  transcriptPath: string;
  fullTranscriptPath: string | null;
  previousCache?: AntigravityFileCacheEntry | null;
  warmFullOffsets?: { identity: FileIdentity; offsetsByStepIndex: Map<number, ByteLineRef> } | null;
  childCache: Map<string, ChildTokenSummaryCache>;
  now: number;
}): Promise<{ result: LocalEnrichmentResult; cache: AntigravityFileCacheEntry }> {
  const scan = await scanJsonlWithOffsets(
    input.transcriptPath,
    input.previousCache
      ? {
          identity: input.previousCache.identity,
          lines: input.previousCache.lines,
          malformedLines: input.previousCache.malformedLines,
        }
      : null,
    undefined,
    input.appDataDir,
  );

  // Build step_index-keyed offset map for `transcript_full.jsonl` incrementally & zero-retention (NEVER paired by line number!)
  // Reuses warm persisted offset cache on cold startup when file identity `(dev, ino, size, mtime, prefix, tail)` still matches!
  let fullIdentity: FileIdentity | null = null;
  const seedFullIdentity =
    input.previousCache?.fullIdentity?.filePath === input.fullTranscriptPath
      ? input.previousCache.fullIdentity
      : input.warmFullOffsets?.identity.filePath === input.fullTranscriptPath
        ? input.warmFullOffsets.identity
        : null;
  const fullOffsetsByStepIndex = new Map<number, ByteLineRef>(
    input.previousCache && input.previousCache.fullIdentity?.filePath === input.fullTranscriptPath
      ? input.previousCache.fullOffsetsByStepIndex
      : input.warmFullOffsets && input.warmFullOffsets.identity.filePath === input.fullTranscriptPath
        ? input.warmFullOffsets.offsetsByStepIndex
        : [],
  );
  if (input.fullTranscriptPath) {
    try {
      const pendingFullRefs: Array<{ stepIdx: number; byteStart: number; byteLength: number; lineSha256: string }> = [];
      const fullScan = await scanJsonlOffsetsStreaming(
        input.fullTranscriptPath,
        seedFullIdentity,
        (byteStart, byteLength, lineSha256, parsed) => {
          const stepIdx = parsed.step_index;
          if (typeof stepIdx === "number" && Number.isInteger(stepIdx) && stepIdx >= 0) {
            pendingFullRefs.push({ stepIdx, byteStart, byteLength, lineSha256 });
          }
        },
        undefined,
        input.appDataDir,
      );
      fullIdentity = fullScan.identity;
      if (fullScan.reset) {
        fullOffsetsByStepIndex.clear();
      }
      for (const item of pendingFullRefs) {
        fullOffsetsByStepIndex.set(item.stepIdx, {
          filePath: fullScan.identity.filePath,
          trustedRoot: input.appDataDir,
          dev: fullScan.identity.dev,
          ino: fullScan.identity.ino,
          byteStart: item.byteStart,
          byteLength: item.byteLength,
          recordId: `step:${item.stepIdx}`,
          lineSha256: item.lineSha256,
        });
      }
    } catch {
      fullIdentity = null;
      fullOffsetsByStepIndex.clear();
    }
  } else {
    fullOffsetsByStepIndex.clear();
  }

  const cache: AntigravityFileCacheEntry = {
    identity: scan.identity,
    lines: scan.lines,
    malformedLines: scan.malformedLines,
    fullIdentity,
    fullOffsetsByStepIndex,
  };

  const apiSteps: LocalApiStepRecord[] = [];
  const cacheObservations: CacheStepObservation[] = [];
  const compactions: LocalCompactionRecord[] = [];
  const compactionSummaries: CompactionSummaryRecord[] = [];
  const localEntries: CanonicalTimelineEntry[] = [];
  const offsetByLocalSeq = new Map<number, LocalActionOffsetBinding>();
  const offsetByCallId = new Map<string, LocalActionOffsetBinding>();
  const offsetByApiStepId = new Map<string, LocalActionOffsetBinding>();
  const fileSamples: FileActivitySample[] = [];
  const toolSamples: ToolExecutionSample[] = [];

  let currentTurnIndex = 0;
  let seqCounter = 0;
  let lastTs = 0;
  let sessionIn = 0;
  let sessionCacheRead = 0;
  let sessionOut = 0;
  let latestContextWindowUsedTokens: number | null = null;
  let billablePlannerSteps = 0;
  let plannerStepsMissingUsage = 0;
  let pendingCompactionBetween = false;
  let pendingCheckpointIdx: number | null = null;
  let invalidIndexRecords = 0;

  // Queue of recently declared tool calls from PLANNER_RESPONSE to correlate subsequent GENERIC outputs
  const pendingCalls: Array<{
    callId: string;
    name: string;
    args: Record<string, unknown>;
    turnIndex: number;
    seq: number;
  }> = [];

  const makeRefs = (
    line: ScannedJsonlLine,
    stepIdx: number | null,
  ): { primaryRef: ByteLineRef | null; fullRef: ByteLineRef | null } => {
    if (stepIdx === null) return { primaryRef: null, fullRef: null };
    return {
      primaryRef: {
        filePath: scan.identity.filePath,
        trustedRoot: input.appDataDir,
        dev: scan.identity.dev,
        ino: scan.identity.ino,
        byteStart: line.byteStart,
        byteLength: line.byteLength,
        recordId: `step:${stepIdx}`,
        lineSha256: line.lineSha256,
      },
      fullRef: fullOffsetsByStepIndex.get(stepIdx) ?? null,
    };
  };

  for (let i = 0; i < scan.lines.length; i += 1) {
    const line = scan.lines[i]!;
    const raw = line.parsed;
    const type = typeof raw.type === "string" ? raw.type : "GENERIC";
    const hasValidStepIndex = typeof raw.step_index === "number" && Number.isInteger(raw.step_index) && raw.step_index >= 0;
    const stepIdx: number | null = hasValidStepIndex ? (raw.step_index as number) : null;
    if (stepIdx === null) invalidIndexRecords += 1;
    const stepLabel = stepIdx !== null ? `step:${stepIdx}` : `unindexed:${i}`;
    const tsMs = parseTsMs(raw.created_at, lastTs);
    lastTs = Math.max(lastTs, tsMs);
    const tsIso = typeof raw.created_at === "string" ? raw.created_at : new Date(tsMs || input.now).toISOString();
    const { primaryRef, fullRef } = makeRefs(line, stepIdx);

    if (type === "USER_INPUT") {
      currentTurnIndex += 1;
      const text = typeof raw.content === "string" ? raw.content : "";
      const seq = ++seqCounter;
      localEntries.push({
        provider: "antigravity",
        item: { type: "user_message", text, messageId: `agy-${stepLabel}` },
        turnId: `agy-turn-${currentTurnIndex}`,
        timestamp: tsIso,
        seqStart: seq,
        seqEnd: seq,
      });
      if (primaryRef) offsetByLocalSeq.set(seq, { localId: stepLabel, primaryRef, fullRef });
      continue;
    }

    if (type === "SYSTEM_MESSAGE") {
      const content = typeof raw.content === "string" ? raw.content : "";
      const seq = ++seqCounter;
      localEntries.push({
        provider: "antigravity",
        item: { type: "notification", level: "info", message: content || "系统消息" },
        turnId: currentTurnIndex > 0 ? `agy-turn-${currentTurnIndex}` : undefined,
        timestamp: tsIso,
        seqStart: seq,
        seqEnd: seq,
      });
      if (primaryRef) offsetByLocalSeq.set(seq, { localId: stepLabel, primaryRef, fullRef });
      continue;
    }

    if (type === "CHECKPOINT") {
      pendingCompactionBetween = true;
      fileSamples.push({ kind: "compaction" });
      const uIn = asNonNegNum(raw.input_tokens) ?? 0;
      const uCache = asNonNegNum(raw.cache_read_tokens) ?? 0;
      const tokensBefore = latestContextWindowUsedTokens ?? (uIn + uCache > 0 ? uIn + uCache : null);
      const summary = typeof raw.content === "string" ? raw.content : "";
      const seq = ++seqCounter;
      localEntries.push({
        provider: "antigravity",
        item: {
          type: "compaction",
          status: "completed",
          trigger: "auto",
          ...(tokensBefore !== null ? { preTokens: tokensBefore } : {}),
        },
        turnId: currentTurnIndex > 0 ? `agy-turn-${currentTurnIndex}` : undefined,
        timestamp: tsIso,
        seqStart: seq,
        seqEnd: seq,
      });
      if (primaryRef) offsetByLocalSeq.set(seq, { localId: stepLabel, primaryRef, fullRef });

      pendingCheckpointIdx = compactions.length;
      compactions.push({
        id: stepLabel,
        timestamp: tsMs,
        trigger: "auto",
        tokensBefore,
        tokensAfter: null,
        reclaimedTokens: null,
        firstKeptEntryId: null,
        summary: summary.slice(0, 800),
        readFiles: [],
        modifiedFiles: [],
        costUsd: null,
      });
      compactionSummaries.push({
        actionOrder: seq,
        summary: summary.slice(0, 400),
        tokensBefore,
        tokensAfter: null,
        readFiles: [],
        modifiedFiles: [],
      });
      continue;
    }

    if (type === "PLANNER_RESPONSE") {
      if (currentTurnIndex === 0) currentTurnIndex = 1;
      const rawIn = asNonNegNum(raw.input_tokens);
      const rawOut = asNonNegNum(raw.output_tokens);
      const rawCache =
        raw.cache_read_tokens === undefined || raw.cache_read_tokens === null
          ? 0
          : asNonNegNum(raw.cache_read_tokens);
      const uIn = rawIn ?? 0;
      const uCache = rawCache ?? 0;
      const uOut = rawOut ?? 0;
      // Verified empirically on Antigravity CLI 1.6.4: input_tokens is uncached input; total prompt = input_tokens + cache_read_tokens!
      const totalPromptTokens = uIn + uCache;
      const hasCompleteStepUsage = rawIn !== null && rawOut !== null && rawCache !== null && totalPromptTokens > 0;
      billablePlannerSteps += 1;
      if (!hasCompleteStepUsage) plannerStepsMissingUsage += 1;
      const model = typeof raw.model === "string" ? raw.model : null;

      sessionIn += uIn;
      sessionCacheRead += uCache;
      sessionOut += uOut;
      if (totalPromptTokens > 0) {
        latestContextWindowUsedTokens = totalPromptTokens;
        if (pendingCheckpointIdx !== null) {
          const comp = compactions[pendingCheckpointIdx];
          if (comp && comp.tokensAfter === null) {
            comp.tokensAfter = totalPromptTokens;
            if (comp.tokensBefore !== null && comp.tokensBefore >= totalPromptTokens) {
              comp.reclaimedTokens = comp.tokensBefore - totalPromptTokens;
            }
            const sumRec = compactionSummaries[pendingCheckpointIdx];
            if (sumRec) sumRec.tokensAfter = totalPromptTokens;
          }
          pendingCheckpointIdx = null;
        }
      }

      const primaryStepSeqStart = seqCounter + 1;
      const thinking = typeof raw.thinking === "string" ? raw.thinking : "";
      const content = typeof raw.content === "string" ? raw.content : "";
      const stepOffsetBinding = primaryRef ? { localId: stepLabel, primaryRef, fullRef } : null;
      if (stepOffsetBinding && stepIdx !== null) {
        offsetByApiStepId.set(stepLabel, stepOffsetBinding);
      }
      if (thinking) {
        const seq = ++seqCounter;
        localEntries.push({
          provider: "antigravity",
          item: { type: "reasoning", text: thinking },
          turnId: `agy-turn-${currentTurnIndex}`,
          timestamp: tsIso,
          seqStart: seq,
          seqEnd: seq,
        });
        if (stepOffsetBinding) offsetByLocalSeq.set(seq, stepOffsetBinding);
      }
      if (content) {
        const seq = ++seqCounter;
        localEntries.push({
          provider: "antigravity",
          item: { type: "assistant_message", text: content, messageId: `agy-${stepLabel}` },
          turnId: `agy-turn-${currentTurnIndex}`,
          timestamp: tsIso,
          seqStart: seq,
          seqEnd: seq,
        });
        if (stepOffsetBinding) offsetByLocalSeq.set(seq, stepOffsetBinding);
      }

      const rawCalls = Array.isArray(raw.tool_calls) ? raw.tool_calls : [];
      const emittedCallIds: string[] = [];
      for (let cIdx = 0; cIdx < rawCalls.length; cIdx += 1) {
        const tc = asRecord(rawCalls[cIdx]);
        if (!tc || typeof tc.name !== "string") continue;
        const callId = stepIdx !== null ? `agy:${stepIdx}:${cIdx}` : `agy:u${i}:${cIdx}`;
        const args = asRecord(tc.args) ?? {};
        const seq = ++seqCounter;
        emittedCallIds.push(callId);
        pendingCalls.push({ callId, name: tc.name, args, turnIndex: currentTurnIndex, seq });
        localEntries.push({
          provider: "antigravity",
          item: {
            type: "tool_call",
            callId,
            name: tc.name,
            status: "running",
            detail: buildAgyToolDetail(tc.name, args),
            error: null,
          },
          turnId: `agy-turn-${currentTurnIndex}`,
          timestamp: tsIso,
          seqStart: seq,
          seqEnd: seq,
        });
        if (primaryRef) {
          const binding: LocalActionOffsetBinding = { localId: stepLabel, primaryRef, fullRef, callId };
          offsetByLocalSeq.set(seq, binding);
          offsetByCallId.set(callId, binding);
        }
      }

      if (hasCompleteStepUsage) {
        const stepOrder = apiSteps.length + 1;
        apiSteps.push({
          apiStepId: stepLabel,
          stepOrder,
          turnIndexHint: currentTurnIndex,
          timestamp: tsMs,
          provider: "antigravity",
          model,
          thinkingLevel: null,
          stopReason: typeof raw.status === "string" ? raw.status : null,
          inputTokens: uIn,
          cacheReadTokens: uCache,
          cacheWriteTokens: 0,
          outputTokens: uOut,
          reasoningTokens: null,
          totalPromptTokens,
          costUsd: null,
          costBreakdown: null,
          durationMs: null,
          ttftMs: null,
          toolCallIds: emittedCallIds,
          textAnchor: (content || thinking).replace(/\s+/g, " ").trim().slice(0, 80),
        });
        cacheObservations.push({
          apiStepId: stepLabel,
          stepOrder,
          turnIndex: currentTurnIndex,
          timestamp: tsMs,
          model,
          provider: "antigravity",
          inputTokens: uIn,
          cacheReadTokens: uCache,
          cacheWriteTokens: 0,
          totalPromptTokens,
          compactionBetween: pendingCompactionBetween,
          // Never assert `prefix_mutated` without concrete prefix hash proof (SYSTEM_MESSAGE alone lacks prefix hash evidence)
          verifiedPrefixMutated: false,
          seqStart: primaryStepSeqStart,
        });
        pendingCompactionBetween = false;
      }
      continue;
    }

    if (type === "GENERIC") {
      const matched = pendingCalls.shift();
      const content = typeof raw.content === "string" ? raw.content : "";
      const exitCode = typeof raw.exit_code === "number" ? raw.exit_code : null;
      const errStr = typeof raw.error === "string" && raw.error.trim() ? raw.error.trim() : null;
      const statusRaw = typeof raw.status === "string" ? raw.status.toUpperCase() : "";
      const isFailed = Boolean(errStr) || (exitCode !== null && exitCode !== 0) || statusRaw === "ERROR";
      const isCanceled = statusRaw === "CANCELED" || statusRaw === "CANCELLED";
      const status = isFailed ? "failed" : isCanceled ? "canceled" : "completed";

      if (matched) {
        const detail = buildAgyToolDetail(matched.name, matched.args, content);
        if (detail.type === "shell" && exitCode !== null) {
          detail.exitCode = exitCode;
        }
        const seq = ++seqCounter;
        localEntries.push({
          provider: "antigravity",
          item: isFailed
            ? {
                type: "tool_call",
                callId: matched.callId,
                name: matched.name,
                status: "failed",
                detail,
                error: errStr || content.slice(0, 2000) || `退出码 ${exitCode ?? "非零"}`,
              }
            : {
                type: "tool_call",
                callId: matched.callId,
                name: matched.name,
                status,
                detail,
                error: null,
              },
          turnId: `agy-turn-${matched.turnIndex}`,
          timestamp: tsIso,
          seqStart: seq,
          seqEnd: seq,
        });
        if (primaryRef) {
          const binding: LocalActionOffsetBinding = { localId: stepLabel, primaryRef, fullRef, callId: matched.callId };
          offsetByLocalSeq.set(seq, binding);
          offsetByCallId.set(matched.callId, binding);
        }

        let targetKey: string | null = null;
        let checkKind = null;
        let commandSummary: string | null = null;
        if (detail.type === "read" || detail.type === "edit" || detail.type === "write") {
          targetKey = detail.filePath;
          fileSamples.push({
            kind: detail.type,
            filePath: detail.filePath,
            offset: detail.type === "read" ? detail.offset : undefined,
            limit: detail.type === "read" ? detail.limit : undefined,
            estimatedTokens: detail.type === "read" ? estimateTokens(content) : undefined,
            status,
          });
        } else if (detail.type === "shell") {
          checkKind = detectCheckKind(detail.command);
          commandSummary = detail.command.split(/\r?\n/, 1)[0]?.trim() ?? detail.command;
          targetKey = checkKind ? `check:${checkKind}` : normalizeCommandResolutionKey(detail.command);
        }
        toolSamples.push({
          toolName: matched.name,
          status,
          turnIndex: matched.turnIndex,
          seqStart: matched.seq,
          targetKey,
          checkKind,
          commandSummary,
          errorText: isFailed ? errStr || content : null,
        });
      }
    }
  }

  // Non-blocking read-only subagent / swarm tree lookup (DB closed before reading child transcripts!)
  const dbQuery = queryAntigravitySubagentRows(input.appDataDir, input.conversationId);
  let subagentTree: SubagentTree | null = null;
  if (dbQuery.rows.length > 0 || dbQuery.parentConversationId || dbQuery.degradedReason) {
    const nodes: SubagentNode[] = [];
    let aggIn = sessionIn;
    let aggCache = sessionCacheRead;
    let aggOut = sessionOut;
    let aggSteps = apiSteps.length;
    let maxDepth = 0;

    for (const row of dbQuery.rows) {
      maxDepth = Math.max(maxDepth, row.depth);
      const childTok = await readChildTranscriptTokens(input.appDataDir, row.conversationId, input.childCache);
      aggIn += childTok.inputTokens;
      aggCache += childTok.cacheReadTokens;
      aggOut += childTok.outputTokens;
      aggSteps += childTok.stepCount || row.stepCount;
      nodes.push({
        conversationId: row.conversationId,
        parentConversationId: row.parentConversationId,
        title: row.title,
        agentName: row.agentName,
        status: row.status,
        depth: row.depth,
        coordinator: row.coordinator,
        stepCount: childTok.stepCount || row.stepCount,
        inputTokens: childTok.inputTokens,
        cacheReadTokens: childTok.cacheReadTokens,
        outputTokens: childTok.outputTokens,
        lastModifiedAt: row.lastModifiedAt,
      });
    }

    if (nodes.length > 0 || dbQuery.degradedReason) {
      subagentTree = {
        rootConversationId: input.conversationId,
        parentConversationId: dbQuery.parentConversationId,
        totalDescendants: nodes.length,
        maxDepth,
        degradedReason: dbQuery.degradedReason,
        aggregateInputTokens: Math.round(aggIn),
        aggregateCacheReadTokens: Math.round(aggCache),
        aggregateOutputTokens: Math.round(aggOut),
        aggregateSteps: aggSteps,
        nodes,
      };
    }
  }

  const cacheDiagnostics = analyzeCacheDiagnostics(cacheObservations);
  const fileChurn = analyzeFileChurn(fileSamples);
  const errorClusters = analyzeErrorClusters(toolSamples);
  const checkHistory = analyzeCheckHistory(toolSamples);

  const detailParts: string[] = [];
  if (scan.malformedLines > 0) detailParts.push(`已跳过 ${scan.malformedLines} 条损坏日志行`);
  if (scan.hasIncompleteTrailingLine) detailParts.push("文件末尾存在未写完的半行日志，总用量暂保留 SDK 口径");
  if (plannerStepsMissingUsage > 0) detailParts.push(`存在 ${plannerStepsMissingUsage} 条缺失完整用量字段的规划记录，总用量保留 SDK 口径`);
  if (invalidIndexRecords > 0) detailParts.push(`发现 ${invalidIndexRecords} 条缺失合法 step_index 的记录（已禁用其原文偏移关联）`);
  if (scan.truncatedBySizeCap) detailParts.push("日志文件超过 128 MiB 上限");
  if (dbQuery.degradedReason) detailParts.push(dbQuery.degradedReason);

  const usageComplete =
    scan.malformedLines === 0 &&
    !scan.hasIncompleteTrailingLine &&
    !scan.truncatedBySizeCap &&
    invalidIndexRecords === 0 &&
    billablePlannerSteps > 0 &&
    plannerStepsMissingUsage === 0 &&
    apiSteps.length === billablePlannerSteps;

  return {
    cache,
    result: {
      status: {
        mode: "local",
        provider: "antigravity",
        label: "Agy 本地日志",
        detail: detailParts.length > 0 ? detailParts.join("；") : null,
        fileLabel: `${input.conversationId.slice(0, 8)}/${basename(scan.identity.filePath)}`,
        lastSyncedAt: input.now,
      },
      fileIdentity: scan.identity,
      fullFileIdentity: fullIdentity,
      usageComplete,
      prefixHashes: null,
      apiSteps,
      sessionUsage:
        usageComplete
          ? {
              inputTokens: Math.round(sessionIn),
              cachedInputTokens: Math.round(sessionCacheRead),
              cacheWriteTokens: null,
              outputTokens: Math.round(sessionOut),
              reasoningTokens: null,
              totalCostUsd: null,
              costBreakdown: null,
              latestContextWindowUsedTokens,
            }
          : null,
      toolTimingsByCallId: new Map(),
      baseline:
        latestContextWindowUsedTokens !== null
          ? {
              reason: "api_anchor",
              totalTokens: null, // Computed accurately against active visible items in projection-engine!
              sections: [],
              toolSchemas: [],
              unusedToolSchemaTokens: 0,
            }
          : null,
      compactionExact: false,
      compactions,
      compactionSummaries,
      contextEditsByTargetId: new Map(),
      compactedEntryIds: new Set(),
      cacheDiagnostics,
      branchSummary: null,
      subagentTree,
      fileChurn,
      errorClusters,
      checkHistory,
      localEntries,
      offsetByLocalSeq,
      offsetByCallId,
      offsetByApiStepId,
    },
  };
}

export function normalizeAntigravityDataDir(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return resolve(expandHomePath(trimmed));
}
