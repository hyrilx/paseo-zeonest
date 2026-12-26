import { createHash } from "node:crypto";
import { lstatSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type {
  BaselineSection,
  BranchSummary,
  CacheDropDiagnostic,
  CheckHistoryEntry,
  CompactionSummaryRecord,
  ContextItemEdit,
  CostBreakdown,
  EnrichmentStatus,
  ErrorCluster,
  FileChurnEntry,
  SubagentTree,
  ToolSchemaEntry,
} from "../shared/contracts";
import type { CanonicalTimelineEntry } from "./metrics-engine";

export const MAX_LOCAL_SCAN_BYTES = 128 * 1024 * 1024;
export const MAX_LOCAL_SLICE_BYTES = 8 * 1024 * 1024;
const SCAN_CHUNK_BYTES = 64 * 1024;
const PREFIX_HASH_BYTES = 512;

export interface FileIdentity {
  filePath: string;
  dev: number;
  ino: number;
  sizeBytes: number;
  mtimeMs: number;
  prefixSha256: string;
  tailSha256?: string;
  committedByteEnd: number;
}

export interface ByteLineRef {
  filePath: string;
  trustedRoot?: string;
  allowRootSymlink?: boolean;
  dev: number;
  ino: number;
  byteStart: number;
  byteLength: number;
  /** Expected stable record ID (`entry.id` for Pi, `step_index` for Antigravity) checked on read-back. */
  recordId: string;
  /** Optional 16-hex SHA-256 of the raw line bytes for in-place content integrity verification. */
  lineSha256?: string;
}

export interface LocalApiStepRecord {
  apiStepId: string;
  stepOrder: number;
  turnIndexHint: number;
  timestamp: number;
  provider: string | null;
  model: string | null;
  thinkingLevel: string | null;
  stopReason: string | null;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number | null;
  totalPromptTokens: number;
  costUsd: number | null;
  costBreakdown: CostBreakdown | null;
  durationMs: number | null;
  ttftMs: number | null;
  /** Tool call IDs emitted directly by this API step (1-to-many anchor for canonical alignment). */
  toolCallIds: string[];
  /** Assistant text excerpt (first 80 chars) for canonical tie-breaking. */
  textAnchor: string;
}

export interface LocalCompactionRecord {
  id: string;
  timestamp: number;
  trigger: "auto" | "manual";
  tokensBefore: number | null;
  tokensAfter: number | null;
  reclaimedTokens: number | null;
  firstKeptEntryId: string | null;
  /** Exact entry IDs strictly before `firstKeptEntryId` compacted by THIS compaction (Pi). */
  compactedEntryIds?: string[];
  /** Exact tool call IDs whose assistant toolCall declaration was compacted by THIS compaction (compacts `tool_input`). */
  compactedToolCallIds?: string[];
  /** Exact tool call IDs whose `toolResult` entry was compacted by THIS compaction (compacts `tool_output`). */
  compactedToolResultCallIds?: string[];
  summary: string;
  readFiles: string[];
  modifiedFiles: string[];
  costUsd: number | null;
}

export interface LocalContextEditTransition {
  editId: string;
  targetEntryId: string;
  /** Associated toolCallId when `targetEntryId` is a Pi `toolResult` node (enables canonical matching). */
  targetCallId: string | null;
  /** Timestamp of the `context_edit` event (used to compute exact `editActionOrder` against canonical actions). */
  timestamp: number;
  localSeq: number;
  tokensAfter: number;
  removed: boolean;
}

export interface LocalActionOffsetBinding {
  /** Stable local entry identifier (Pi `entry.id`, Antigravity `step:<step_index>`). */
  localId: string;
  /** Primary compact file offset (Pi `.jsonl` or Antigravity `transcript.jsonl`). */
  primaryRef: ByteLineRef;
  /** Optional full-payload offset (Antigravity `transcript_full.jsonl` joined strictly by `step_index`). */
  fullRef?: ByteLineRef | null;
  /** Tool call ID if this entry represents a tool call or result. */
  callId?: string | null;
}

export interface LocalEnrichmentResult {
  status: EnrichmentStatus;
  fileIdentity: FileIdentity | null;
  fullFileIdentity?: FileIdentity | null;
  /** True ONLY when local active-path scan is complete (no malformed lines, no size-cap truncation, confirmed path). */
  usageComplete: boolean;
  /** Prefix hashes for lightweight persistence in `agent_insights_meta`. */
  prefixHashes?: { systemHash: string | null; toolsHash: string | null } | null;
  /** Per-API-step exact usage (1-to-many with actions). */
  apiSteps: LocalApiStepRecord[];
  /** Exact session-level totals computed from confirmed active path (replaces SDK same-scope totals ONLY when `usageComplete`). */
  sessionUsage: {
    inputTokens: number;
    cachedInputTokens: number;
    cacheWriteTokens: number | null;
    outputTokens: number;
    reasoningTokens: number | null;
    totalCostUsd: number | null;
    costBreakdown: CostBreakdown | null;
    latestContextWindowUsedTokens: number | null;
  } | null;
  /** Historical tool execution timings by callId (only fills missing observed durations). */
  toolTimingsByCallId: Map<string, { durationMs: number | null; isError: boolean; exitCode: number | null }>;
  /** Whitebox baseline breakdown (Pi dynamic sections + full tool schemas; Antigravity API anchor). */
  baseline: {
    reason: "whitebox_sections" | "api_anchor";
    totalTokens: number | null;
    sections: BaselineSection[];
    toolSchemas: ToolSchemaEntry[];
    unusedToolSchemaTokens: number;
  } | null;
  /** Authoritative compaction records & whether active archival boundary is exact (Pi firstKeptEntryId). */
  compactionExact: boolean;
  compactions: LocalCompactionRecord[];
  compactionSummaries: CompactionSummaryRecord[];
  /** Pi context_edit records keyed by target entry id or action match. */
  contextEditsByTargetId: Map<string, ContextItemEdit[]>;
  /** Detailed Pi context_edit transitions with targetCallId + timestamp for canonical alignment. */
  contextEditTransitions?: LocalContextEditTransition[];
  /** Compaction boundary callIds (merged union for diagnostics/backwards compatibility). */
  compactedCallIds?: Set<string>;
  /** Surviving entry IDs after latest Pi compaction (when `compactionExact === true`). */
  compactedEntryIds: Set<string>;
  /** Deterministic KV Cache drop diagnostics. */
  cacheDiagnostics: CacheDropDiagnostic[];
  /** Pi DAG branch sunk cost (null when active leaf could not be uniquely confirmed). */
  branchSummary: BranchSummary | null;
  /** Antigravity parent/child/swarm tree summary. */
  subagentTree: SubagentTree | null;
  /** Light structured execution metadata extracted directly from local file. */
  fileChurn: FileChurnEntry[];
  errorClusters: ErrorCluster[];
  checkHistory: CheckHistoryEntry[];
  /** Full zero-truncation local timeline entries (used when Paseo timeline hits 32-page / 12 MiB truncation). */
  localEntries: CanonicalTimelineEntry[];
  /** Assistant entry identity anchors independent of billable `usage` completeness (for exact reasoning compaction). */
  localAssistantEntryAnchors?: Array<{
    entryId: string;
    turnIndexHint: number;
    timestamp: number;
    toolCallIds: string[];
    textAnchor: string;
  }>;
  /** Byte-offset bindings keyed by local seq / callId / apiStepId for zero-copy detail reads. */
  offsetByLocalSeq: Map<number, LocalActionOffsetBinding>;
  offsetByCallId: Map<string, LocalActionOffsetBinding>;
  offsetByApiStepId?: Map<string, LocalActionOffsetBinding>;
}

export interface CanonicalAlignmentAnchors {
  hasCanonicalHistory: boolean;
  /** True when canonical history was actually fetched (distinguishes "not fetched yet" from "fetched and legitimately empty, e.g. resetLeaf()"). */
  canonicalFetched?: boolean;
  /** True when canonical timeline fetch was truncated/partial (so `activeRounds` is only a tail window, NOT total session rounds!). */
  canonicalTruncated?: boolean;
  /** Active (non-retired) tool call IDs present in canonical timeline. */
  activeToolCallIds: ReadonlySet<string>;
  /** Retired tool call IDs (must NEVER appear on the selected active branch!). */
  retiredToolCallIds: ReadonlySet<string>;
  /** Active non-retired user/assistant/tool item count. */
  activeMessageCount?: number;
  /** Active non-retired assistant output/step count (helps detect same-turn assistant reply withdrawal!). */
  activeAssistantMessageCount?: number;
  /** Kind of the last active canonical entry (`user` | `assistant` | `tool` | null). */
  lastActiveEntryKind?: "user" | "assistant" | "tool" | null;
  /** Call ID of the last active tool call in canonical timeline (guards truncated tail-tool withdrawal!). */
  lastActiveToolCallId?: string | null;
  /** Timestamp of the last active canonical entry (ms). */
  lastActiveTimestampMs?: number | null;
  /** Last active user message text excerpt for tie-breaking. */
  lastUserText: string | null;
  /** Last active assistant message text excerpt for tie-breaking. */
  lastAssistantText: string | null;
  /** Active canonical round count (within fetched canonical window). */
  activeRounds: number;
}

export function expandHomePath(raw: string, homeDir: string = homedir()): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed === "~") return resolve(homeDir);
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return resolve(join(homeDir, trimmed.slice(2)));
  }
  return resolve(trimmed);
}

export function hashLineBytes(rawLineBuf: Buffer): string {
  return createHash("sha256").update(rawLineBuf).digest("hex").slice(0, 16);
}

export function resolveTrustedRootForPath(absPath: string, homeDir: string = homedir()): { trustedRoot: string; allowRootSymlink: boolean } {
  const resolvedTarget = resolve(absPath);
  const absHome = resolve(homeDir);
  const relHome = relative(absHome, resolvedTarget);
  if (relHome && !relHome.startsWith("..") && !relHome.startsWith(sep)) {
    return { trustedRoot: absHome, allowRootSymlink: false };
  }
  const absTmp = resolve(tmpdir());
  const relTmp = relative(absTmp, resolvedTarget);
  if (relTmp && !relTmp.startsWith("..") && !relTmp.startsWith(sep)) {
    // macOS `os.tmpdir()` sits under `/var -> /private/var`; allow OS temp root itself while strictly checking every component inside it!
    return { trustedRoot: absTmp, allowRootSymlink: true };
  }
  return { trustedRoot: resolve(sep), allowRootSymlink: false };
}

/**
 * Verifies a target file path and its parent chain contain no symlinks and resolves to a regular file.
 * - When `trustedRoot` is provided: verifies `filePath` resides strictly inside `trustedRoot`, and walks
 *   EVERY intermediate path component from `trustedRoot` down to `filePath` via `lstatSync`
 *   (catching symlinks at any depth, e.g. `appDataDir/brain` or 5-deep Pi directories).
 * - Otherwise checks the leaf and `checkAncestorsDepth` ancestor directories via `lstatSync`.
 */
export function assertSafeRegularFile(
  filePath: string,
  optionsOrDepth: number | { trustedRoot?: string; allowRootSymlink?: boolean; checkAncestorsDepth?: number } = 2,
): { dev: number; ino: number; size: number; mtimeMs: number } {
  if (!filePath || filePath.includes("\0")) {
    throw new Error("非法本地文件路径");
  }
  const absPath = resolve(filePath);
  const trustedRoot = typeof optionsOrDepth === "object" ? optionsOrDepth.trustedRoot : undefined;
  const allowRootSymlink = typeof optionsOrDepth === "object" ? Boolean(optionsOrDepth.allowRootSymlink) : false;
  const checkAncestorsDepth = typeof optionsOrDepth === "number" ? optionsOrDepth : (optionsOrDepth.checkAncestorsDepth ?? 3);

  if (trustedRoot) {
    const absRoot = resolve(trustedRoot);
    const rootStat = allowRootSymlink ? statSync(absRoot) : lstatSync(absRoot);
    if ((!allowRootSymlink && rootStat.isSymbolicLink()) || !rootStat.isDirectory()) {
      throw new Error(`拒绝访问非法根目录或符号链接：${absRoot}`);
    }
    const rel = relative(absRoot, absPath);
    if (!rel || rel.startsWith("..") || rel.startsWith(sep)) {
      throw new Error(`目标文件路径超出受信任根目录：${absPath}`);
    }
    const segments = rel.split(sep).filter(Boolean);
    let cursor = absRoot;
    for (let i = 0; i < segments.length; i += 1) {
      cursor = join(cursor, segments[i]!);
      const st = lstatSync(cursor);
      if (st.isSymbolicLink()) {
        throw new Error(`拒绝穿越符号链接路径组件：${cursor}`);
      }
      const isLast = i === segments.length - 1;
      if (isLast) {
        if (!st.isFile()) throw new Error(`目标不是常规文件：${absPath}`);
        return {
          dev: Number(st.dev),
          ino: Number(st.ino),
          size: Number(st.size),
          mtimeMs: Number(st.mtimeMs),
        };
      }
      if (!st.isDirectory()) {
        throw new Error(`路径中间组件不是目录：${cursor}`);
      }
    }
    throw new Error(`无法校验本地文件路径：${absPath}`);
  }

  const leaf = lstatSync(absPath);
  if (leaf.isSymbolicLink()) {
    throw new Error(`拒绝读取符号链接文件：${absPath}`);
  }
  if (!leaf.isFile()) {
    throw new Error(`目标不是常规文件：${absPath}`);
  }
  let cur = dirname(absPath);
  for (let i = 0; i < checkAncestorsDepth; i += 1) {
    const parentStat = lstatSync(cur);
    if (parentStat.isSymbolicLink()) {
      throw new Error(`拒绝穿越符号链接目录：${cur}`);
    }
    const next = dirname(cur);
    if (next === cur) break;
    cur = next;
  }
  return {
    dev: Number(leaf.dev),
    ino: Number(leaf.ino),
    size: Number(leaf.size),
    mtimeMs: Number(leaf.mtimeMs),
  };
}

export interface ScannedJsonlLine {
  byteStart: number;
  byteLength: number;
  lineSha256: string;
  parsed: Record<string, unknown>;
}

export interface JsonlScanResult {
  identity: FileIdentity;
  lines: ScannedJsonlLine[];
  malformedLines: number;
  hasIncompleteTrailingLine: boolean;
  truncatedBySizeCap: boolean;
  incrementalAppended: boolean;
}

async function computePrefixHash(
  fh: Awaited<ReturnType<typeof open>>,
  committedByteEnd: number,
): Promise<string> {
  const prefixLen = Math.min(PREFIX_HASH_BYTES, Math.max(0, committedByteEnd));
  const prefixBuf = Buffer.allocUnsafe(prefixLen);
  if (prefixLen > 0) {
    await fh.read(prefixBuf, 0, prefixLen, 0);
  }
  return createHash("sha256").update(prefixBuf).digest("hex").slice(0, 24);
}

async function computeTailHash(
  fh: Awaited<ReturnType<typeof open>>,
  committedByteEnd: number,
): Promise<string> {
  const safeEnd = Math.max(0, committedByteEnd);
  const tailLen = Math.min(PREFIX_HASH_BYTES, safeEnd);
  const startPos = Math.max(0, safeEnd - tailLen);
  const tailBuf = Buffer.allocUnsafe(tailLen);
  if (tailLen > 0) {
    await fh.read(tailBuf, 0, tailLen, startPos);
  }
  return createHash("sha256").update(tailBuf).digest("hex").slice(0, 24);
}

/**
 * Lightweight zero-retention offset scanner (e.g. for `transcript_full.jsonl`):
 * scans incrementally from `prevIdentity.committedByteEnd` and invokes `onRecord` per complete line
 * WITHOUT holding parsed full payloads in memory!
 */
export async function scanJsonlOffsetsStreaming(
  filePath: string,
  previousIdentity: FileIdentity | null,
  onRecord: (byteStart: number, byteLength: number, lineSha256: string, parsed: Record<string, unknown>) => void,
  maxBytes: number = MAX_LOCAL_SCAN_BYTES,
  trustedRoot?: string,
  allowRootSymlink = false,
): Promise<{ identity: FileIdentity; reset: boolean; malformedLines: number; truncatedBySizeCap: boolean }> {
  const absPath = resolve(filePath);
  const checked = assertSafeRegularFile(absPath, trustedRoot ? { trustedRoot, allowRootSymlink } : 3);

  const fh = await open(absPath, "r");
  try {
    const fst = await fh.stat();
    if (!fst.isFile() || Number(fst.dev) !== checked.dev || Number(fst.ino) !== checked.ino) {
      throw new Error(`文件描述符身份与已校验常规文件不一致：${absPath}`);
    }
    const dev = Number(fst.dev);
    const ino = Number(fst.ino);
    const sizeBytes = Number(fst.size);
    const mtimeMs = Number(fst.mtimeMs);

    let canIncremental = false;
    if (
      previousIdentity &&
      previousIdentity.filePath === absPath &&
      previousIdentity.dev === dev &&
      previousIdentity.ino === ino &&
      sizeBytes >= previousIdentity.sizeBytes &&
      sizeBytes >= previousIdentity.committedByteEnd &&
      previousIdentity.committedByteEnd <= maxBytes
    ) {
      // Compare against previous actual `sizeBytes` (NOT just `committedByteEnd`) so same-length in-place
      // rewrites while an uncommitted trailing half-line exists are ALWAYS detected and trigger full rescan!
      const inPlaceNonAppendRewrite = sizeBytes <= previousIdentity.sizeBytes && mtimeMs !== previousIdentity.mtimeMs;
      if (!inPlaceNonAppendRewrite) {
        const prevCheckHash = await computePrefixHash(fh, previousIdentity.committedByteEnd);
        const prevTailMatch =
          !previousIdentity.tailSha256 ||
          (await computeTailHash(fh, previousIdentity.committedByteEnd)) === previousIdentity.tailSha256;
        canIncremental = prevCheckHash === previousIdentity.prefixSha256 && prevTailMatch;
      }
    }

    if (
      canIncremental &&
      previousIdentity &&
      sizeBytes === previousIdentity.sizeBytes &&
      sizeBytes === previousIdentity.committedByteEnd &&
      mtimeMs === previousIdentity.mtimeMs
    ) {
      return {
        identity: previousIdentity,
        reset: false,
        malformedLines: 0,
        truncatedBySizeCap: sizeBytes > maxBytes,
      };
    }

    let cursor = canIncremental && previousIdentity ? previousIdentity.committedByteEnd : 0;
    const scanLimit = Math.min(sizeBytes, maxBytes);
    const truncatedBySizeCap = sizeBytes > maxBytes;
    let malformedLines = 0;
    let leftover: Buffer = Buffer.alloc(0);
    let leftoverStart = cursor;
    let committedByteEnd = cursor;
    const chunkBuf = Buffer.allocUnsafe(SCAN_CHUNK_BYTES);

    while (cursor < scanLimit) {
      const toRead = Math.min(SCAN_CHUNK_BYTES, scanLimit - cursor);
      const { bytesRead } = await fh.read(chunkBuf, 0, toRead, cursor);
      if (bytesRead <= 0) break;
      const slice = chunkBuf.subarray(0, bytesRead);
      const combined = leftover.length > 0 ? Buffer.concat([leftover, slice]) : Buffer.from(slice);

      let lineOffsetInBuf = 0;
      while (lineOffsetInBuf < combined.length) {
        const nl = combined.indexOf(0x0a, lineOffsetInBuf);
        if (nl === -1) break;
        const rawLineBuf = combined.subarray(lineOffsetInBuf, nl);
        const byteStart = leftoverStart + lineOffsetInBuf;
        const byteLength = nl - lineOffsetInBuf;
        committedByteEnd = leftoverStart + nl + 1;
        lineOffsetInBuf = nl + 1;

        const trimmed = rawLineBuf.toString("utf8").trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            onRecord(byteStart, byteLength, hashLineBytes(rawLineBuf), parsed as Record<string, unknown>);
          } else {
            malformedLines += 1;
          }
        } catch {
          malformedLines += 1;
        }
      }

      if (lineOffsetInBuf < combined.length) {
        leftover = Buffer.from(combined.subarray(lineOffsetInBuf));
        leftoverStart = leftoverStart + lineOffsetInBuf;
      } else {
        leftover = Buffer.alloc(0);
        leftoverStart = committedByteEnd;
      }
      cursor += bytesRead;
    }

    if (leftover.length > 0 && !truncatedBySizeCap) {
      const trimmed = leftover.toString("utf8").trim();
      if (trimmed) {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            onRecord(leftoverStart, leftover.length, hashLineBytes(leftover), parsed as Record<string, unknown>);
            committedByteEnd = leftoverStart + leftover.length;
          }
        } catch {
          // Incomplete trailing JSON line -> keep committedByteEnd before it
        }
      } else {
        committedByteEnd = leftoverStart + leftover.length;
      }
    }

    const prefixSha256 = await computePrefixHash(fh, committedByteEnd);
    const tailSha256 = await computeTailHash(fh, committedByteEnd);
    return {
      identity: {
        filePath: absPath,
        dev,
        ino,
        sizeBytes,
        mtimeMs,
        prefixSha256,
        tailSha256,
        committedByteEnd,
      },
      reset: !canIncremental,
      malformedLines,
      truncatedBySizeCap,
    };
  } finally {
    await fh.close();
  }
}

/**
 * Buffer-accurate incremental JSONL scanner:
 * - Verifies regular non-symlink file (full component walk when `trustedRoot` provided) and compares open fd `(dev, ino)`.
 * - Reuses previous lines & starts at `prevIdentity.committedByteEnd` ONLY when `(dev, ino, prefixSha256, tailSha256)`
 *   match, file size grew monotonically, and no same-size in-place mtime rewrite occurred.
 * - Operates directly on raw byte offsets (`0x0a` newline delimiter) before UTF-8 decoding and NEVER
 *   commits an incomplete trailing line.
 */
export async function scanJsonlWithOffsets(
  filePath: string,
  previous?: { identity: FileIdentity; lines: ScannedJsonlLine[]; malformedLines: number } | null,
  maxBytes: number = MAX_LOCAL_SCAN_BYTES,
  trustedRoot?: string,
  allowRootSymlink = false,
): Promise<JsonlScanResult> {
  const absPath = resolve(filePath);
  const checked = assertSafeRegularFile(absPath, trustedRoot ? { trustedRoot, allowRootSymlink } : 3);

  const fh = await open(absPath, "r");
  try {
    const fst = await fh.stat();
    if (!fst.isFile() || Number(fst.dev) !== checked.dev || Number(fst.ino) !== checked.ino) {
      throw new Error(`文件描述符身份与已校验常规文件不一致：${absPath}`);
    }
    const dev = Number(fst.dev);
    const ino = Number(fst.ino);
    const sizeBytes = Number(fst.size);
    const mtimeMs = Number(fst.mtimeMs);

    let canIncremental = false;
    if (
      previous &&
      previous.identity.filePath === absPath &&
      previous.identity.dev === dev &&
      previous.identity.ino === ino &&
      sizeBytes >= previous.identity.sizeBytes &&
      sizeBytes >= previous.identity.committedByteEnd &&
      previous.identity.committedByteEnd <= maxBytes
    ) {
      const inPlaceNonAppendRewrite = sizeBytes <= previous.identity.sizeBytes && mtimeMs !== previous.identity.mtimeMs;
      if (!inPlaceNonAppendRewrite) {
        const prevCheckHash = await computePrefixHash(fh, previous.identity.committedByteEnd);
        const prevTailMatch =
          !previous.identity.tailSha256 ||
          (await computeTailHash(fh, previous.identity.committedByteEnd)) === previous.identity.tailSha256;
        canIncremental = prevCheckHash === previous.identity.prefixSha256 && prevTailMatch;
      }
    }

    if (
      canIncremental &&
      previous &&
      sizeBytes === previous.identity.sizeBytes &&
      sizeBytes === previous.identity.committedByteEnd &&
      mtimeMs === previous.identity.mtimeMs
    ) {
      return {
        identity: previous.identity,
        lines: previous.lines,
        malformedLines: previous.malformedLines,
        hasIncompleteTrailingLine: false,
        truncatedBySizeCap: sizeBytes > maxBytes,
        incrementalAppended: false,
      };
    }

    const lines: ScannedJsonlLine[] = canIncremental && previous ? [...previous.lines] : [];
    let malformedLines = canIncremental && previous ? previous.malformedLines : 0;
    let cursor = canIncremental && previous ? previous.identity.committedByteEnd : 0;
    const scanLimit = Math.min(sizeBytes, maxBytes);
    const truncatedBySizeCap = sizeBytes > maxBytes;

    let leftover: Buffer = Buffer.alloc(0);
    let leftoverStart = cursor;
    let committedByteEnd = cursor;
    const chunkBuf = Buffer.allocUnsafe(SCAN_CHUNK_BYTES);

    while (cursor < scanLimit) {
      const toRead = Math.min(SCAN_CHUNK_BYTES, scanLimit - cursor);
      const { bytesRead } = await fh.read(chunkBuf, 0, toRead, cursor);
      if (bytesRead <= 0) break;
      const slice = chunkBuf.subarray(0, bytesRead);
      const combined = leftover.length > 0 ? Buffer.concat([leftover, slice]) : Buffer.from(slice);

      let lineOffsetInBuf = 0;
      while (lineOffsetInBuf < combined.length) {
        const nl = combined.indexOf(0x0a, lineOffsetInBuf);
        if (nl === -1) break;
        const rawLineBuf = combined.subarray(lineOffsetInBuf, nl);
        const byteStart = leftoverStart + lineOffsetInBuf;
        const byteLength = nl - lineOffsetInBuf;
        committedByteEnd = leftoverStart + nl + 1;
        lineOffsetInBuf = nl + 1;

        const trimmed = rawLineBuf.toString("utf8").trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            lines.push({
              byteStart,
              byteLength,
              lineSha256: hashLineBytes(rawLineBuf),
              parsed: parsed as Record<string, unknown>,
            });
          } else {
            malformedLines += 1;
          }
        } catch {
          malformedLines += 1;
        }
      }

      if (lineOffsetInBuf < combined.length) {
        leftover = Buffer.from(combined.subarray(lineOffsetInBuf));
        leftoverStart = leftoverStart + lineOffsetInBuf;
      } else {
        leftover = Buffer.alloc(0);
        leftoverStart = committedByteEnd;
      }
      cursor += bytesRead;
    }

    // Trailing EOF line without trailing '\n': ONLY commit if it parses cleanly as a complete JSON object!
    let hasIncompleteTrailingLine = false;
    if (leftover.length > 0 && !truncatedBySizeCap) {
      const trimmed = leftover.toString("utf8").trim();
      if (trimmed) {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            lines.push({
              byteStart: leftoverStart,
              byteLength: leftover.length,
              lineSha256: hashLineBytes(leftover),
              parsed: parsed as Record<string, unknown>,
            });
            committedByteEnd = leftoverStart + leftover.length;
          } else {
            hasIncompleteTrailingLine = true;
          }
          // Otherwise leave committedByteEnd BEFORE this incomplete line so next scan re-reads it cleanly!
        } catch {
          // Incomplete trailing JSON line (mid-write) -> do not advance committedByteEnd!
          hasIncompleteTrailingLine = true;
        }
      } else {
        committedByteEnd = leftoverStart + leftover.length;
      }
    }

    const prefixSha256 = await computePrefixHash(fh, committedByteEnd);
    const tailSha256 = await computeTailHash(fh, committedByteEnd);
    return {
      identity: {
        filePath: absPath,
        dev,
        ino,
        sizeBytes,
        mtimeMs,
        prefixSha256,
        tailSha256,
        committedByteEnd,
      },
      lines,
      malformedLines,
      hasIncompleteTrailingLine,
      truncatedBySizeCap,
      incrementalAppended: canIncremental,
    };
  } finally {
    await fh.close();
  }
}

export type ValidatedSliceResult =
  | { ok: true; record: Record<string, unknown> }
  | { ok: false; stale: boolean; reason: string };

/**
 * Zero-copy O(1) validated byte-offset slice reader:
 * - Re-checks non-symlink path via `lstat` (full component walk when `ref.trustedRoot` is set)
 * - Opens fd and verifies `fstat(fd)` matches `(dev, ino)` and `isFile()`
 * - Reads bounded `[byteStart, byteStart + byteLength)`, checks optional `lineSha256` content integrity,
 *   and verifies expected record identity
 */
export async function readValidatedJsonlSlice(
  ref: ByteLineRef,
  verifyRecord: (record: Record<string, unknown>) => boolean,
): Promise<ValidatedSliceResult> {
  if (ref.byteStart < 0 || ref.byteLength <= 0 || ref.byteLength > MAX_LOCAL_SLICE_BYTES) {
    return { ok: false, stale: false, reason: "目标本地记录字节范围超限或无效。" };
  }
  let checked: { dev: number; ino: number; size: number; mtimeMs: number };
  try {
    checked = assertSafeRegularFile(
      ref.filePath,
      ref.trustedRoot ? { trustedRoot: ref.trustedRoot, allowRootSymlink: ref.allowRootSymlink } : 3,
    );
  } catch (err) {
    return { ok: false, stale: true, reason: err instanceof Error ? err.message : "本地文件不可安全访问。" };
  }

  let fh: Awaited<ReturnType<typeof open>> | null = null;
  try {
    fh = await open(ref.filePath, "r");
    const st = await fh.stat();
    if (
      !st.isFile() ||
      Number(st.dev) !== checked.dev ||
      Number(st.ino) !== checked.ino ||
      Number(st.dev) !== ref.dev ||
      Number(st.ino) !== ref.ino
    ) {
      return { ok: false, stale: true, reason: "本地日志文件已轮转或替换，请刷新时间轴。" };
    }
    if (ref.byteStart + ref.byteLength > Number(st.size)) {
      return { ok: false, stale: true, reason: "本地日志文件已截断，请刷新时间轴。" };
    }
    const buf = Buffer.allocUnsafe(ref.byteLength);
    const { bytesRead } = await fh.read(buf, 0, ref.byteLength, ref.byteStart);
    if (bytesRead !== ref.byteLength) {
      return { ok: false, stale: true, reason: "读取本地日志偏移片段不完整，请刷新时间轴。" };
    }
    if (ref.lineSha256 && hashLineBytes(buf) !== ref.lineSha256) {
      return { ok: false, stale: true, reason: "本地日志偏移处内容已原位变更，请刷新时间轴。" };
    }
    const parsed = JSON.parse(buf.toString("utf8").trim()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, stale: true, reason: "本地日志目标行格式无效。" };
    }
    const record = parsed as Record<string, unknown>;
    if (!verifyRecord(record)) {
      return { ok: false, stale: true, reason: "本地日志偏移内容与目标动作身份不匹配，请刷新时间轴。" };
    }
    return { ok: true, record };
  } catch (err) {
    return { ok: false, stale: true, reason: err instanceof Error ? err.message : "读取本地日志失败。" };
  } finally {
    await fh?.close();
  }
}
