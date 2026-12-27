import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { AgentTimelineItem, ToolCallDetail } from "@getpaseo/protocol/agent-types";
import type {
  BaselineSection,
  BranchSummary,
  CompactionSummaryRecord,
  ContextItemEdit,
  CostBreakdown,
  ToolSchemaEntry,
} from "../shared/contracts";
import { formatBaselineSectionLabel } from "../shared/format";
import { classifyToolSource, countToolDiffLines, detectCheckKind, safeBoundedJson } from "./classify";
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
  MAX_LOCAL_SCAN_BYTES,
  resolveTrustedRootForPath,
  scanJsonlWithOffsets,
  type ByteLineRef,
  type CanonicalAlignmentAnchors,
  type FileIdentity,
  type LocalActionOffsetBinding,
  type LocalApiStepRecord,
  type LocalCompactionRecord,
  type LocalContextEditTransition,
  type LocalEnrichmentResult,
  type ScannedJsonlLine,
} from "./local-enricher-types";

export interface PiFileCacheEntry {
  identity: FileIdentity;
  lines: ScannedJsonlLine[];
  malformedLines: number;
}

interface PiParsedNode {
  id: string;
  parentId: string | null;
  type: string;
  timestampIso: string;
  timestampMs: number;
  byteStart: number;
  byteLength: number;
  lineSha256: string;
  raw: Record<string, unknown>;
  orderIndex: number;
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

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    const rec = asRecord(block);
    if (!rec) continue;
    if (rec.type === "text" && typeof rec.text === "string") parts.push(rec.text);
  }
  return parts.join("\n");
}

function extractThinkingFromContent(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    const rec = asRecord(block);
    if (!rec) continue;
    if (rec.type === "thinking" && typeof rec.thinking === "string") parts.push(rec.thinking);
  }
  return parts.join("\n");
}

interface PiToolCallBlock {
  callId: string;
  name: string;
  arguments: Record<string, unknown>;
}

function extractToolCallsFromContent(content: unknown): PiToolCallBlock[] {
  if (!Array.isArray(content)) return [];
  const calls: PiToolCallBlock[] = [];
  for (const block of content) {
    const rec = asRecord(block);
    if (!rec) continue;
    if (rec.type === "toolCall" && typeof rec.id === "string" && typeof rec.name === "string") {
      calls.push({
        callId: rec.id,
        name: rec.name,
        arguments: asRecord(rec.arguments) ?? {},
      });
    }
  }
  return calls;
}

function buildToolCallDetail(
  name: string,
  args: Record<string, unknown>,
  resultText: string | undefined,
): ToolCallDetail {
  const low = name.trim().toLowerCase();
  const filePath =
    typeof args.path === "string"
      ? args.path
      : typeof args.filePath === "string"
        ? args.filePath
        : typeof args.file_path === "string"
          ? args.file_path
          : "";
  if (low === "read" || low === "read_file") {
    return {
      type: "read",
      filePath: filePath || "(unknown)",
      ...(resultText !== undefined ? { content: resultText } : {}),
      ...(typeof args.offset === "number" ? { offset: args.offset } : {}),
      ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
    };
  }
  if (low === "edit" || low === "edit_file") {
    return {
      type: "edit",
      filePath: filePath || "(unknown)",
      ...(typeof args.oldText === "string" ? { oldString: args.oldText } : typeof args.old_string === "string" ? { oldString: args.old_string } : {}),
      ...(typeof args.newText === "string" ? { newString: args.newText } : typeof args.new_string === "string" ? { newString: args.new_string } : {}),
      ...(resultText ? { unifiedDiff: resultText } : {}),
    };
  }
  if (low === "write" || low === "write_file") {
    return {
      type: "write",
      filePath: filePath || "(unknown)",
      ...(typeof args.content === "string" ? { content: args.content } : {}),
    };
  }
  if (low === "bash" || low === "shell" || low === "sh" || low === "exec") {
    const command = typeof args.command === "string" ? args.command : safeBoundedJson(args, 512);
    return {
      type: "shell",
      command,
      ...(typeof args.cwd === "string" ? { cwd: args.cwd } : {}),
      ...(resultText !== undefined ? { output: resultText } : {}),
    };
  }
  if (low === "grep" || low === "glob" || low === "search" || low === "find") {
    const query =
      typeof args.pattern === "string"
        ? args.pattern
        : typeof args.query === "string"
          ? args.query
          : safeBoundedJson(args, 256);
    return {
      type: "search",
      query,
      ...(resultText !== undefined ? { content: resultText } : {}),
    };
  }
  return {
    type: "unknown",
    input: args,
    output: resultText ?? null,
  };
}

interface ActiveLeafResolution {
  pathNodes: PiParsedNode[];
  activeLeafConfirmed: boolean;
  abandonedBranchCount: number;
  note: string | null;
}

/**
 * Resolves the active DAG path in a Pi session JSONL while honoring canonical history + retirements:
 * - Pi's `branch()` and `resetLeaf()` only update an in-memory leaf pointer without appending a line,
 *   so the final line in the file may still belong to a rewound/abandoned branch!
 * - When canonical anchors exist, match candidate paths against active vs retired toolCallIds & text anchors.
 * - If multiple branches exist and canonical anchors cannot uniquely confirm the active leaf, mark
 *   `activeLeafConfirmed = false` so branch sunk-cost and exact archival degrade cleanly instead of reviving retired items.
 */
function resolvePiActivePath(
  nodes: readonly PiParsedNode[],
  anchors?: CanonicalAlignmentAnchors | null,
): ActiveLeafResolution {
  const byId = new Map<string, PiParsedNode>();
  const childrenByParent = new Map<string, PiParsedNode[]>();
  const branchableNodes: PiParsedNode[] = [];

  for (const node of nodes) {
    if (node.id) {
      byId.set(node.id, node);
      if (node.parentId) {
        const list = childrenByParent.get(node.parentId) ?? [];
        list.push(node);
        childrenByParent.set(node.parentId, list);
      }
      if (node.type !== "session") {
        branchableNodes.push(node);
      }
    }
  }

  if (branchableNodes.length === 0) {
    return { pathNodes: [], activeLeafConfirmed: true, abandonedBranchCount: 0, note: null };
  }

  // Leaf nodes: branchable nodes that have no children in the DAG
  const leaves = branchableNodes.filter((n) => (childrenByParent.get(n.id)?.length ?? 0) === 0);
  const buildChain = (leaf: PiParsedNode): PiParsedNode[] => {
    const chain: PiParsedNode[] = [];
    const visited = new Set<string>();
    let cur: PiParsedNode | undefined = leaf;
    while (cur && !visited.has(cur.id)) {
      visited.add(cur.id);
      chain.push(cur);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return chain.reverse();
  };

  const hasBranches = leaves.length > 1;
  const extractChainToolIds = (chain: readonly PiParsedNode[]): Set<string> => {
    const ids = new Set<string>();
    for (const n of chain) {
      if (n.type !== "message") continue;
      const msg = asRecord(n.raw.message);
      if (!msg) continue;
      if (msg.role === "assistant") {
        for (const tc of extractToolCallsFromContent(msg.content)) ids.add(tc.callId);
      } else if (msg.role === "toolResult" && typeof msg.toolCallId === "string") {
        ids.add(msg.toolCallId);
      }
    }
    return ids;
  };

  const normalizeAnchorText = (s: string | null | undefined): string =>
    (s ?? "").replace(/\s+/g, " ").trim().slice(0, 64);

  const summarizeChain = (chain: readonly PiParsedNode[]) => {
    const toolIds = extractChainToolIds(chain);
    const userIndices: number[] = [];
    // Same scope as canonical `activeAssistantMessageCount`: ONLY assistant steps with visible text or thinking!
    const visibleAssistantIndices: number[] = [];
    // All assistant steps (including pure toolCall steps) for tail withdrawal checks when canonical ends at `user`.
    const allAssistantIndices: number[] = [];
    const toolNodes: Array<{ idx: number; callIds: string[] }> = [];
    let tailToolCallIds = new Set<string>();
    let lastNodeToolCallId: string | null = null;
    let lastUserText = "";
    let lastAssistantText = "";
    let lastKind: "user" | "assistant" | "tool" | null = null;
    for (let i = 0; i < chain.length; i += 1) {
      const n = chain[i]!;
      if (n.type !== "message") continue;
      const msg = asRecord(n.raw.message);
      if (!msg) continue;
      if (msg.role === "user") {
        userIndices.push(i);
        lastKind = "user";
        const t = normalizeAnchorText(extractTextFromContent(msg.content));
        if (t) lastUserText = t;
      } else if (msg.role === "assistant") {
        const text = extractTextFromContent(msg.content);
        const thinking = extractThinkingFromContent(msg.content);
        const calls = extractToolCallsFromContent(msg.content);
        const hasVisible = Boolean(text.trim() || thinking.trim());
        const hasCalls = calls.length > 0;
        if (hasVisible) {
          visibleAssistantIndices.push(i);
        }
        if (hasCalls) {
          const callIds = calls.map((c) => c.callId);
          toolNodes.push({ idx: i, callIds });
          tailToolCallIds = new Set(callIds);
          lastNodeToolCallId = callIds[callIds.length - 1] ?? lastNodeToolCallId;
        }
        if (hasVisible || hasCalls) {
          allAssistantIndices.push(i);
          lastKind = hasCalls ? "tool" : "assistant";
          const norm = normalizeAnchorText(text);
          if (norm) lastAssistantText = norm;
        }
      } else if (msg.role === "toolResult") {
        lastKind = "tool";
        if (typeof msg.toolCallId === "string" && msg.toolCallId) {
          toolNodes.push({ idx: i, callIds: [msg.toolCallId] });
          if (!tailToolCallIds.has(msg.toolCallId)) {
            tailToolCallIds = new Set([msg.toolCallId]);
          }
          lastNodeToolCallId = msg.toolCallId;
        }
      }
    }
    return {
      toolIds,
      toolNodes,
      tailToolCallIds,
      lastNodeToolCallId,
      userIndices,
      visibleAssistantIndices,
      allAssistantIndices,
      lastUserText,
      lastAssistantText,
      lastKind,
    };
  };

  /**
   * Detects unconfirmed trailing tool batches beyond canonical active tool anchors
   * (prevents truncated windows ending at `call-A` from reviving a withdrawn `call-B`!).
   */
  const hasUnconfirmedTailTools = (
    summary: ReturnType<typeof summarizeChain>,
    a: CanonicalAlignmentAnchors,
  ): boolean => {
    if (a.lastActiveEntryKind === "tool") {
      if (summary.tailToolCallIds.size === 0) return true;
      if (a.activeToolCallIds.size > 0) {
        for (const cid of summary.tailToolCallIds) {
          if (!a.activeToolCallIds.has(cid)) return true;
        }
      }
      if (a.lastActiveToolCallId && !summary.tailToolCallIds.has(a.lastActiveToolCallId) && summary.lastNodeToolCallId !== a.lastActiveToolCallId) {
        return true;
      }
    }
    if (a.activeToolCallIds.size > 0 && summary.toolNodes.length > 0) {
      let lastMatchedIdx = -1;
      for (const tn of summary.toolNodes) {
        if (tn.callIds.some((cid) => a.activeToolCallIds.has(cid))) {
          lastMatchedIdx = tn.idx;
        }
      }
      if (lastMatchedIdx >= 0) {
        for (const tn of summary.toolNodes) {
          if (tn.idx > lastMatchedIdx && tn.callIds.some((cid) => !a.activeToolCallIds.has(cid))) {
            return true;
          }
        }
      }
    }
    return false;
  };

  const textsMatch = (a: string, b: string): boolean => {
    if (!a || !b) return false;
    return a.startsWith(b.slice(0, 40)) || b.startsWith(a.slice(0, 40));
  };

  // Explicit empty canonical history (e.g. `resetLeaf()` wiped conversation cleanly on disk before next append!)
  if (
    anchors?.canonicalFetched &&
    !anchors.canonicalTruncated &&
    (anchors.activeMessageCount ?? (anchors.activeRounds > 0 || anchors.activeToolCallIds.size > 0 ? 1 : 0)) === 0
  ) {
    return {
      pathNodes: [],
      activeLeafConfirmed: false,
      abandonedBranchCount: Math.max(0, leaves.length - 1),
      note: "宿主当前活跃历史为空（可能刚执行清空或回退），已降级为 SDK 模式",
    };
  }

  // Single linear path (no forks yet), still verify canonical active history vs file tail!
  if (!hasBranches) {
    const fullChain = buildChain(leaves[0]!);
    if (anchors?.hasCanonicalHistory && anchors.retiredToolCallIds.size > 0) {
      // Trim suffix starting at the earliest node containing any retired toolCallId
      let cutAt = fullChain.length;
      for (let i = 0; i < fullChain.length; i += 1) {
        const n = fullChain[i]!;
        if (n.type !== "message") continue;
        const msg = asRecord(n.raw.message);
        if (!msg) continue;
        const nodeToolIds = extractChainToolIds([n]);
        for (const tid of nodeToolIds) {
          if (anchors.retiredToolCallIds.has(tid)) {
            cutAt = Math.min(cutAt, i);
            break;
          }
        }
        if (cutAt < fullChain.length) break;
      }
      if (cutAt < fullChain.length) {
        return {
          pathNodes: fullChain.slice(0, cutAt),
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "检测到会话回退后尚未写入新分支节点，已按宿主活跃历史截断尾部并降级",
        };
      }
    }

    const summary = summarizeChain(fullChain);

    if (anchors?.canonicalTruncated) {
      // Canonical pagination only fetched a tail window -> relax ONLY total round/assistant counts,
      // NEVER skip tail withdrawal checks or confirm without positive tail evidence!
      const anchorUser = normalizeAnchorText(anchors.lastUserText);
      const anchorAsst = normalizeAnchorText(anchors.lastAssistantText);
      const toolOverlap = [...anchors.activeToolCallIds].some((tid) => summary.toolIds.has(tid));
      const userTailMatch = textsMatch(summary.lastUserText, anchorUser);
      const asstTailMatch = textsMatch(summary.lastAssistantText, anchorAsst);
      const hasPositiveEvidence = toolOverlap || userTailMatch || asstTailMatch;
      if (!hasPositiveEvidence) {
        return {
          pathNodes: [],
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "截断后的宿主窗口缺少正向尾部锚点证据，已保守降级为 SDK 模式",
        };
      }
      // Tail kind consistency: detect withdrawn assistant/tool reply after last user, or extra local tail after canonical end!
      const lastUserIdx = summary.userIndices.at(-1) ?? -1;
      if (
        anchors.lastActiveEntryKind === "user" &&
        (summary.lastKind !== "user" || (lastUserIdx >= 0 && summary.allAssistantIndices.some((ai) => ai > lastUserIdx)))
      ) {
        return {
          pathNodes: [],
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "截断窗口末端为用户消息而本地文件尾部仍含助手/工具回复（可能已撤回），已保守降级",
        };
      }
      if (anchors.lastActiveEntryKind === "assistant" && summary.lastKind !== "assistant") {
        return {
          pathNodes: [],
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "截断窗口末端与本地文件尾部消息类型不一致，已保守降级为 SDK 模式",
        };
      }
      if (anchors.lastActiveEntryKind === "tool" && summary.lastKind !== "tool") {
        return {
          pathNodes: [],
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "截断窗口末端工具状态与本地文件尾部不一致，已保守降级为 SDK 模式",
        };
      }
      if (hasUnconfirmedTailTools(summary, anchors)) {
        return {
          pathNodes: [],
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "本地文件尾部包含截断窗口之外的未确认工具调用（可能已撤回），已保守降级为 SDK 模式",
        };
      }
      if (anchorAsst && summary.lastAssistantText && !asstTailMatch) {
        return {
          pathNodes: [],
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "截断窗口最新助手回复与本地文件尾部不一致，已保守降级为 SDK 模式",
        };
      }
      if (anchorUser && summary.lastUserText && !userTailMatch) {
        return {
          pathNodes: [],
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "截断窗口最新用户消息与本地文件尾部不一致，已保守降级为 SDK 模式",
        };
      }
      return { pathNodes: fullChain, activeLeafConfirmed: true, abandonedBranchCount: 0, note: null };
    }

    if (anchors?.hasCanonicalHistory || anchors?.canonicalFetched) {
      // 1. User round count must match canonical active rounds (rejects BOTH local-ahead rewind AND local-behind lag!)
      if (summary.userIndices.length > anchors.activeRounds) {
        const cutIdx = summary.userIndices[anchors.activeRounds] ?? 0;
        return {
          pathNodes: fullChain.slice(0, cutIdx),
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "宿主活跃轮次少于本地文件尾部（可能刚执行回退），已保守降级",
        };
      }
      if (summary.userIndices.length < anchors.activeRounds) {
        return {
          pathNodes: [],
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "本地日志文件轮次落后于宿主活跃历史（可能尚未落盘完成），已保守回退 SDK 模式",
        };
      }

      // 2. Same-turn assistant/tool withdrawal: canonical ends at `user` while local chain still has assistant/tool after last user
      const lastUserIdx = summary.userIndices.at(-1) ?? -1;
      if (
        anchors.lastActiveEntryKind === "user" &&
        lastUserIdx >= 0 &&
        (summary.lastKind !== "user" || summary.allAssistantIndices.some((ai) => ai > lastUserIdx))
      ) {
        return {
          pathNodes: fullChain.slice(0, lastUserIdx + 1),
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "检测到同轮助手回复已撤回但本地文件尾部尚未更新，已保守降级",
        };
      }

      // 3. Tail entry kind consistency (e.g. canonical ended at tool while local has withdrawn final assistant reply, or vice versa)
      if (anchors.lastActiveEntryKind === "assistant" && summary.lastKind !== "assistant") {
        return {
          pathNodes: [],
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "宿主活跃尾部类型与本地文件尾部不一致，已保守降级",
        };
      }
      if (anchors.lastActiveEntryKind === "tool" && summary.lastKind !== "tool") {
        return {
          pathNodes: [],
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "宿主活跃尾部工具节点与本地文件尾部不一致，已保守降级",
        };
      }

      // 4. Canonical visible assistant output count must match local visible assistant messages
      // (pure toolCall-only assistant steps do NOT inflate `visibleAssistantIndices` and are checked via toolIds below!)
      if (anchors.activeAssistantMessageCount !== undefined) {
        if (summary.visibleAssistantIndices.length > anchors.activeAssistantMessageCount) {
          const cutIdx = summary.visibleAssistantIndices[anchors.activeAssistantMessageCount] ?? 0;
          return {
            pathNodes: fullChain.slice(0, cutIdx),
            activeLeafConfirmed: false,
            abandonedBranchCount: 0,
            note: "宿主活跃助手消息少于本地文件尾部，已保守降级",
          };
        }
        if (summary.visibleAssistantIndices.length < anchors.activeAssistantMessageCount) {
          return {
            pathNodes: [],
            activeLeafConfirmed: false,
            abandonedBranchCount: 0,
            note: "本地日志文件助手消息落后于宿主活跃历史，已保守回退 SDK 模式",
          };
        }
      }

      // 5. Non-truncated full canonical history: local tool IDs and canonical activeToolCallIds must cover each other!
      if (anchors.canonicalFetched && !anchors.canonicalTruncated) {
        for (const tid of summary.toolIds) {
          if (!anchors.activeToolCallIds.has(tid)) {
            return {
              pathNodes: [],
              activeLeafConfirmed: false,
              abandonedBranchCount: 0,
              note: "本地文件包含宿主活跃历史中已不存在的工具调用（可能已撤回），已保守降级",
            };
          }
        }
        for (const tid of anchors.activeToolCallIds) {
          if (!summary.toolIds.has(tid)) {
            return {
              pathNodes: [],
              activeLeafConfirmed: false,
              abandonedBranchCount: 0,
              note: "本地文件缺少宿主活跃历史中的工具调用（尚未落盘完整），已保守回退 SDK 模式",
            };
          }
        }
      }

      // 6. Tail assistant / user text mismatch when both sides carry non-empty text
      const anchorAsst = normalizeAnchorText(anchors.lastAssistantText);
      if (anchorAsst && summary.lastAssistantText && !textsMatch(summary.lastAssistantText, anchorAsst)) {
        return {
          pathNodes: [],
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "本地文件最新助手回复与宿主活跃历史不一致，已保守降级",
        };
      }
      const anchorUser = normalizeAnchorText(anchors.lastUserText);
      if (anchorUser && summary.lastUserText && !textsMatch(summary.lastUserText, anchorUser)) {
        return {
          pathNodes: [],
          activeLeafConfirmed: false,
          abandonedBranchCount: 0,
          note: "本地文件最新用户消息与宿主活跃历史不一致，已保守降级",
        };
      }
    }

    return { pathNodes: fullChain, activeLeafConfirmed: true, abandonedBranchCount: 0, note: null };
  }

  // Multi-branch DAG: canonical history & retirements take precedence over file tail!
  if (!anchors || !anchors.hasCanonicalHistory) {
    if (anchors === undefined) {
      const latestLeaf = leaves[leaves.length - 1]!;
      return {
        pathNodes: buildChain(latestLeaf),
        activeLeafConfirmed: true,
        abandonedBranchCount: Math.max(0, leaves.length - 1),
        note: null,
      };
    }
    return {
      pathNodes: [],
      activeLeafConfirmed: false,
      abandonedBranchCount: Math.max(0, leaves.length - 1),
      note: "尚未获取宿主活跃历史锚点，暂无法确认多分支文件的活跃路径，已降级为 SDK 模式",
    };
  }

  interface CandidateScore {
    leaf: PiParsedNode;
    chain: PiParsedNode[];
    retiredOverlap: number;
    extraLocalTools: number;
    missingCanonicalTools: number;
    tailToolMismatch: boolean;
    activeToolMatches: number;
    lastUserMatch: boolean;
    lastAsstMatch: boolean;
    tailTextMismatch: boolean;
    userRoundDiff: number;
    assistantCountDiff: number;
    tailKindMismatch: boolean;
  }

  const anchorUser = normalizeAnchorText(anchors.lastUserText);
  const anchorAsst = normalizeAnchorText(anchors.lastAssistantText);

  const candidates: CandidateScore[] = leaves.map((leaf) => {
    const chain = buildChain(leaf);
    const summary = summarizeChain(chain);
    let retiredOverlap = 0;
    for (const tid of anchors.retiredToolCallIds) {
      if (summary.toolIds.has(tid)) retiredOverlap += 1;
    }
    let activeToolMatches = 0;
    for (const tid of anchors.activeToolCallIds) {
      if (summary.toolIds.has(tid)) activeToolMatches += 1;
    }
    let extraLocalTools = 0;
    let missingCanonicalTools = 0;
    if (anchors.canonicalFetched && !anchors.canonicalTruncated) {
      for (const tid of summary.toolIds) {
        if (!anchors.activeToolCallIds.has(tid)) extraLocalTools += 1;
      }
      for (const tid of anchors.activeToolCallIds) {
        if (!summary.toolIds.has(tid)) missingCanonicalTools += 1;
      }
    }
    const tailToolMismatch = hasUnconfirmedTailTools(summary, anchors);
    const lastUserMatch = textsMatch(summary.lastUserText, anchorUser);
    const lastAsstMatch = textsMatch(summary.lastAssistantText, anchorAsst);
    const tailTextMismatch = Boolean(
      (anchorAsst && summary.lastAssistantText && !lastAsstMatch) ||
        (anchorUser && summary.lastUserText && !lastUserMatch),
    );
    const userRoundDiff = anchors.canonicalTruncated ? 0 : Math.abs(summary.userIndices.length - anchors.activeRounds);
    const assistantCountDiff =
      anchors.canonicalTruncated || anchors.activeAssistantMessageCount === undefined
        ? 0
        : Math.abs(summary.visibleAssistantIndices.length - anchors.activeAssistantMessageCount);
    const tailKindMismatch = Boolean(
      (anchors.lastActiveEntryKind === "user" && summary.lastKind !== "user") ||
        (anchors.lastActiveEntryKind === "assistant" && summary.lastKind !== "assistant") ||
        (anchors.lastActiveEntryKind === "tool" && summary.lastKind !== "tool"),
    );
    return {
      leaf,
      chain,
      retiredOverlap,
      extraLocalTools,
      missingCanonicalTools,
      tailToolMismatch,
      activeToolMatches,
      lastUserMatch,
      lastAsstMatch,
      tailTextMismatch,
      userRoundDiff,
      assistantCountDiff,
      tailKindMismatch,
    };
  });

  const nonRetired = candidates.filter((c) => c.retiredOverlap === 0);
  const pool = nonRetired.length > 0 ? nonRetired : candidates;
  pool.sort(
    (a, b) =>
      a.retiredOverlap - b.retiredOverlap ||
      a.extraLocalTools - b.extraLocalTools ||
      a.missingCanonicalTools - b.missingCanonicalTools ||
      Number(a.tailToolMismatch) - Number(b.tailToolMismatch) ||
      Number(a.tailKindMismatch) - Number(b.tailKindMismatch) ||
      Number(a.tailTextMismatch) - Number(b.tailTextMismatch) ||
      b.activeToolMatches - a.activeToolMatches ||
      Number(b.lastAsstMatch) - Number(a.lastAsstMatch) ||
      Number(b.lastUserMatch) - Number(a.lastUserMatch) ||
      a.userRoundDiff - b.userRoundDiff ||
      a.assistantCountDiff - b.assistantCountDiff ||
      b.leaf.orderIndex - a.leaf.orderIndex,
  );

  const best = pool[0]!;
  const second = pool[1];
  const hasPositiveAnchor = best.activeToolMatches > 0 || best.lastAsstMatch || best.lastUserMatch;
  const tiedWithSecond = Boolean(
    second &&
      second.retiredOverlap === best.retiredOverlap &&
      second.extraLocalTools === best.extraLocalTools &&
      second.missingCanonicalTools === best.missingCanonicalTools &&
      second.tailToolMismatch === best.tailToolMismatch &&
      second.tailKindMismatch === best.tailKindMismatch &&
      second.tailTextMismatch === best.tailTextMismatch &&
      second.activeToolMatches === best.activeToolMatches &&
      second.lastAsstMatch === best.lastAsstMatch &&
      second.lastUserMatch === best.lastUserMatch &&
      second.userRoundDiff === best.userRoundDiff &&
      second.assistantCountDiff === best.assistantCountDiff,
  );

  if (
    best.retiredOverlap > 0 ||
    best.extraLocalTools > 0 ||
    best.missingCanonicalTools > 0 ||
    best.tailToolMismatch ||
    best.tailKindMismatch ||
    best.tailTextMismatch ||
    !hasPositiveAnchor ||
    tiedWithSecond ||
    best.userRoundDiff > 0 ||
    best.assistantCountDiff > 0
  ) {
    // Ambiguous branch or post-branch()/resetLeaf() state -> return EMPTY pathNodes so candidate branch NEVER leaks!
    return {
      pathNodes: [],
      activeLeafConfirmed: false,
      abandonedBranchCount: Math.max(0, leaves.length - 1),
      note: "本地分支树与宿主活跃历史未能唯一锁定叶节点，已保守降级为 SDK 模式",
    };
  }

  return {
    pathNodes: best.chain,
    activeLeafConfirmed: true,
    abandonedBranchCount: Math.max(0, leaves.length - 1),
    note: null,
  };
}

function hashMapSorted(map: ReadonlyMap<string, string>): string {
  const keys = [...map.keys()].sort();
  const h = createHash("sha256");
  for (const k of keys) {
    h.update(k);
    h.update("\0");
    h.update(map.get(k) ?? "");
    h.update("\n");
  }
  return h.digest("hex").slice(0, 16);
}

interface InternalToolSchema {
  name: string;
  description: string;
  rawSerialized: string;
  schemaTokens: number;
}

function applySystemMessageState(
  msg: Record<string, unknown>,
  sectionsMap: Map<string, string>,
  toolsMap: Map<string, InternalToolSchema>,
): { changedSections: string[]; addedTools: string[]; removedTools: string[] } {
  const changedSections: string[] = [];
  const addedTools: string[] = [];
  const removedTools: string[] = [];

  const sections = asRecord(msg.sections);
  if (sections) {
    for (const [k, v] of Object.entries(sections)) {
      if (v === null) {
        if (sectionsMap.delete(k)) changedSections.push(k);
      } else if (typeof v === "string") {
        if (sectionsMap.get(k) !== v) {
          sectionsMap.set(k, v);
          changedSections.push(k);
        }
      }
    }
  } else if (typeof msg.content === "string" && msg.content.trim()) {
    if (sectionsMap.get("system") !== msg.content) {
      sectionsMap.set("system", msg.content);
      changedSections.push("system");
    }
  }

  if (Array.isArray(msg.toolsRemoved)) {
    for (const rawName of msg.toolsRemoved) {
      const name = typeof rawName === "string" ? rawName : asRecord(rawName)?.name;
      if (typeof name === "string" && toolsMap.delete(name)) {
        removedTools.push(name);
      }
    }
  }

  if (Array.isArray(msg.toolsAdded)) {
    for (const rawTool of msg.toolsAdded) {
      const t = asRecord(rawTool);
      if (!t || typeof t.name !== "string") continue;
      const serialized = safeBoundedJson(t, 32_768);
      const prev = toolsMap.get(t.name);
      if (!prev || prev.rawSerialized !== serialized) {
        toolsMap.set(t.name, {
          name: t.name,
          description: typeof t.description === "string" ? t.description.slice(0, 160) : "",
          rawSerialized: serialized,
          schemaTokens: Math.max(1, Math.round(estimateTokens(serialized))),
        });
        if (!prev) addedTools.push(t.name);
      }
    }
  }

  return { changedSections, addedTools, removedTools };
}

export async function enrichPiSessionFile(input: {
  filePath: string;
  trustedRoot?: string;
  allowRootSymlink?: boolean;
  previousCache?: PiFileCacheEntry | null;
  canonicalAnchors?: CanonicalAlignmentAnchors | null;
  now: number;
}): Promise<{ result: LocalEnrichmentResult; cache: PiFileCacheEntry }> {
  const fallbackRoot = input.trustedRoot ? null : resolveTrustedRootForPath(input.filePath);
  const effectiveTrustedRoot = input.trustedRoot ?? fallbackRoot!.trustedRoot;
  const effectiveAllowRootSymlink = input.trustedRoot ? Boolean(input.allowRootSymlink) : fallbackRoot!.allowRootSymlink;
  const scan = await scanJsonlWithOffsets(
    input.filePath,
    input.previousCache ?? null,
    MAX_LOCAL_SCAN_BYTES,
    effectiveTrustedRoot,
    effectiveAllowRootSymlink,
  );
  const cache: PiFileCacheEntry = {
    identity: scan.identity,
    lines: scan.lines,
    malformedLines: scan.malformedLines,
  };

  let lastTs = 0;
  const allNodes: PiParsedNode[] = [];
  for (let i = 0; i < scan.lines.length; i += 1) {
    const line = scan.lines[i]!;
    const raw = line.parsed;
    const type = typeof raw.type === "string" ? raw.type : "unknown";
    const id = typeof raw.id === "string" ? raw.id : `line:${i}`;
    const parentId = typeof raw.parentId === "string" ? raw.parentId : null;
    const tsMs = parseTsMs(raw.timestamp ?? asRecord(raw.message)?.timestamp, lastTs);
    lastTs = Math.max(lastTs, tsMs);
    const tsIso = typeof raw.timestamp === "string" ? raw.timestamp : new Date(tsMs || input.now).toISOString();
    allNodes.push({
      id,
      parentId,
      type,
      timestampIso: tsIso,
      timestampMs: tsMs,
      byteStart: line.byteStart,
      byteLength: line.byteLength,
      lineSha256: line.lineSha256,
      raw,
      orderIndex: i,
    });
  }

  const leafResolution = resolvePiActivePath(allNodes, input.canonicalAnchors);
  const activePath = leafResolution.pathNodes;
  const activeIdSet = new Set(activePath.map((n) => n.id));

  // Replay dynamic system state, compaction boundaries, context_edit transitions, per-step usage & local timeline
  const sectionsMap = new Map<string, string>();
  const toolsMap = new Map<string, InternalToolSchema>();
  const toolCallCountByName = new Map<string, number>();
  const toolTimingsByCallId = new Map<string, { durationMs: number | null; isError: boolean; exitCode: number | null }>();
  const pendingToolCalls = new Map<string, { name: string; args: Record<string, unknown>; turnIndex: number; seq: number }>();

  const apiSteps: LocalApiStepRecord[] = [];
  const cacheObservations: CacheStepObservation[] = [];
  const compactions: LocalCompactionRecord[] = [];
  const compactionSummaries: CompactionSummaryRecord[] = [];
  const contextEditsByTargetId = new Map<string, ContextItemEdit[]>();
  const contextEditTransitions: LocalContextEditTransition[] = [];
  const toolCallIdByEntryId = new Map<string, string>();
  const localEntries: CanonicalTimelineEntry[] = [];
  const localAssistantEntryAnchors: NonNullable<LocalEnrichmentResult["localAssistantEntryAnchors"]> = [];
  const offsetByLocalSeq = new Map<number, LocalActionOffsetBinding>();
  const offsetByCallId = new Map<string, LocalActionOffsetBinding>();
  const offsetByApiStepId = new Map<string, LocalActionOffsetBinding>();
  const fileSamples: FileActivitySample[] = [];
  const toolSamples: ToolExecutionSample[] = [];

  let currentTurnIndex = 0;
  let seqCounter = 0;
  let pendingCompactionBetween = false;
  let pendingContextEditBetween = false;
  let pendingChangedSections: string[] = [];
  let pendingAddedTools: string[] = [];
  let pendingRemovedTools: string[] = [];
  let currentSystemHash: string | null = null;
  let currentToolsHash: string | null = null;

  let sessionIn = 0;
  let sessionCacheRead = 0;
  let sessionCacheWrite = 0;
  let sessionOut = 0;
  let sessionReasoning = 0;
  let anyReasoningField = false;
  let costReportedSteps = 0;
  let costInput = 0;
  let costOutput = 0;
  let costCacheRead = 0;
  let costCacheWrite = 0;
  let costTotal = 0;
  let latestContextWindowUsedTokens: number | null = null;
  let billableAssistantSteps = 0;
  let assistantStepsMissingUsage = 0;

  // Track active path entry indices for exact firstKeptEntryId resolution
  const entryIndexInActive = new Map<string, number>();
  for (let i = 0; i < activePath.length; i += 1) {
    entryIndexInActive.set(activePath[i]!.id, i);
  }

  let latestCompactionKeptIdx = -1;
  let pendingCompactionRecordIdx: number | null = null;

  const makeLineRef = (node: PiParsedNode): ByteLineRef => ({
    filePath: scan.identity.filePath,
    trustedRoot: effectiveTrustedRoot,
    ...(effectiveAllowRootSymlink ? { allowRootSymlink: true } : {}),
    dev: scan.identity.dev,
    ino: scan.identity.ino,
    byteStart: node.byteStart,
    byteLength: node.byteLength,
    recordId: node.id,
    lineSha256: node.lineSha256,
  });

  for (let idx = 0; idx < activePath.length; idx += 1) {
    const node = activePath[idx]!;
    const raw = node.raw;

    if (node.type === "message") {
      const msg = asRecord(raw.message);
      if (!msg) continue;
      const role = typeof msg.role === "string" ? msg.role : "";

      if (role === "system") {
        const diff = applySystemMessageState(msg, sectionsMap, toolsMap);
        if (diff.changedSections.length > 0) pendingChangedSections.push(...diff.changedSections);
        if (diff.addedTools.length > 0) pendingAddedTools.push(...diff.addedTools);
        if (diff.removedTools.length > 0) pendingRemovedTools.push(...diff.removedTools);
        currentSystemHash = hashMapSorted(sectionsMap);
        const toolHashMap = new Map<string, string>();
        for (const [name, schema] of toolsMap.entries()) toolHashMap.set(name, schema.rawSerialized);
        currentToolsHash = hashMapSorted(toolHashMap);
        continue;
      }

      if (role === "user") {
        currentTurnIndex += 1;
        const text = extractTextFromContent(msg.content);
        const seq = ++seqCounter;
        const item: AgentTimelineItem = {
          type: "user_message",
          text,
          messageId: node.id,
        };
        localEntries.push({
          provider: "pi",
          item,
          turnId: `pi-turn-${currentTurnIndex}`,
          timestamp: node.timestampIso,
          seqStart: seq,
          seqEnd: seq,
        });
        offsetByLocalSeq.set(seq, {
          localId: node.id,
          primaryRef: makeLineRef(node),
        });
        continue;
      }

      if (role === "assistant") {
        if (currentTurnIndex === 0) currentTurnIndex = 1;
        const thinkingText = extractThinkingFromContent(msg.content);
        const replyText = extractTextFromContent(msg.content);
        const toolCalls = extractToolCallsFromContent(msg.content);

        const usage = asRecord(msg.usage);
        const rawIn = asNonNegNum(usage?.input);
        const rawOut = asNonNegNum(usage?.output);
        const uIn = rawIn ?? 0;
        const uCacheRead = asNonNegNum(usage?.cacheRead) ?? 0;
        const uCacheWrite = asNonNegNum(usage?.cacheWrite) ?? 0;
        const uOut = rawOut ?? 0;
        const uReasoning = asNonNegNum(usage?.reasoning);
        const totalPromptTokens = uIn + uCacheRead + uCacheWrite;
        const isBillableResponse = Boolean(thinkingText || replyText || toolCalls.length > 0 || usage !== null);
        const hasCompleteStepUsage = Boolean(usage && rawIn !== null && rawOut !== null && totalPromptTokens > 0);
        if (isBillableResponse) {
          billableAssistantSteps += 1;
          if (!hasCompleteStepUsage) assistantStepsMissingUsage += 1;
        }

        let stepCostUsd: number | null = null;
        let stepCostBreakdown: CostBreakdown | null = null;
        const costObj = asRecord(usage?.cost);
        if (costObj) {
          const cIn = asNonNegNum(costObj.input) ?? 0;
          const cOut = asNonNegNum(costObj.output) ?? 0;
          const cRead = asNonNegNum(costObj.cacheRead) ?? 0;
          const cWrite = asNonNegNum(costObj.cacheWrite) ?? 0;
          const cTotal = asNonNegNum(costObj.total) ?? (cIn + cOut + cRead + cWrite);
          const fromProvider = costObj.totalFromProvider === true;
          if (cTotal > 0 || fromProvider) {
            if (isBillableResponse) costReportedSteps += 1;
            stepCostUsd = cTotal;
            stepCostBreakdown = {
              input: cIn,
              output: cOut,
              cacheRead: cRead,
              cacheWrite: cWrite,
              total: cTotal,
              totalFromProvider: fromProvider,
            };
            costInput += cIn;
            costOutput += cOut;
            costCacheRead += cRead;
            costCacheWrite += cWrite;
            costTotal += cTotal;
          }
        }

        if (usage) {
          sessionIn += uIn;
          sessionCacheRead += uCacheRead;
          sessionCacheWrite += uCacheWrite;
          sessionOut += uOut;
          if (uReasoning !== null) {
            anyReasoningField = true;
            // In Pi, `reasoning` is a subset of `output` (`input + cacheRead + cacheWrite + output === totalTokens`).
            sessionReasoning += Math.min(uReasoning, uOut);
          }
          if (totalPromptTokens > 0) {
            latestContextWindowUsedTokens = totalPromptTokens;
            if (pendingCompactionRecordIdx !== null) {
              const comp = compactions[pendingCompactionRecordIdx];
              if (comp && comp.tokensAfter === null) {
                comp.tokensAfter = totalPromptTokens;
                if (comp.tokensBefore !== null && comp.tokensBefore >= totalPromptTokens) {
                  comp.reclaimedTokens = comp.tokensBefore - totalPromptTokens;
                }
                const summaryRec = compactionSummaries[pendingCompactionRecordIdx];
                if (summaryRec) summaryRec.tokensAfter = totalPromptTokens;
              }
              pendingCompactionRecordIdx = null;
            }
          }
        }

        const primaryStepSeqStart = seqCounter + 1;
        const stepOffsetBinding: LocalActionOffsetBinding = { localId: node.id, primaryRef: makeLineRef(node) };
        offsetByApiStepId.set(node.id, stepOffsetBinding);
        // Record assistant entry identity anchor independently of billable `usage` completeness (R3-P1-3)!
        if (thinkingText || replyText || toolCalls.length > 0) {
          localAssistantEntryAnchors.push({
            entryId: node.id,
            turnIndexHint: currentTurnIndex,
            timestamp: node.timestampMs,
            toolCallIds: toolCalls.map((t) => t.callId),
            textAnchor: (replyText || thinkingText).replace(/\s+/g, " ").trim().slice(0, 80),
          });
        }
        if (thinkingText) {
          const seq = ++seqCounter;
          localEntries.push({
            provider: "pi",
            item: { type: "reasoning", text: thinkingText },
            turnId: `pi-turn-${currentTurnIndex}`,
            timestamp: node.timestampIso,
            seqStart: seq,
            seqEnd: seq,
          });
          offsetByLocalSeq.set(seq, stepOffsetBinding);
        }
        if (replyText) {
          const seq = ++seqCounter;
          localEntries.push({
            provider: "pi",
            item: { type: "assistant_message", text: replyText, messageId: node.id },
            turnId: `pi-turn-${currentTurnIndex}`,
            timestamp: node.timestampIso,
            seqStart: seq,
            seqEnd: seq,
          });
          offsetByLocalSeq.set(seq, stepOffsetBinding);
        }

        for (const tc of toolCalls) {
          toolCallCountByName.set(tc.name, (toolCallCountByName.get(tc.name) ?? 0) + 1);
          const seq = ++seqCounter;
          pendingToolCalls.set(tc.callId, { name: tc.name, args: tc.arguments, turnIndex: currentTurnIndex, seq });
          const detail = buildToolCallDetail(tc.name, tc.arguments, undefined);
          localEntries.push({
            provider: "pi",
            item: {
              type: "tool_call",
              callId: tc.callId,
              name: tc.name,
              status: "running",
              detail,
              error: null,
            },
            turnId: `pi-turn-${currentTurnIndex}`,
            timestamp: node.timestampIso,
            seqStart: seq,
            seqEnd: seq,
          });
          const binding: LocalActionOffsetBinding = {
            localId: node.id,
            primaryRef: makeLineRef(node),
            callId: tc.callId,
          };
          offsetByLocalSeq.set(seq, binding);
          offsetByCallId.set(tc.callId, binding);
        }

        if (hasCompleteStepUsage) {
          const stepOrder = apiSteps.length + 1;
          const model = typeof msg.model === "string" ? msg.model : null;
          const provider = typeof msg.provider === "string" ? msg.provider : null;
          const durationMs = asNonNegNum(msg.durationMs);
          const stopReason = typeof msg.stopReason === "string" ? msg.stopReason : null;
          const thinkingLevel = typeof msg.thinkingLevel === "string" ? msg.thinkingLevel : null;
          apiSteps.push({
            apiStepId: node.id,
            stepOrder,
            turnIndexHint: currentTurnIndex,
            timestamp: node.timestampMs,
            provider,
            model,
            thinkingLevel,
            stopReason,
            inputTokens: uIn,
            cacheReadTokens: uCacheRead,
            cacheWriteTokens: uCacheWrite,
            outputTokens: uOut,
            reasoningTokens: uReasoning !== null ? Math.min(uReasoning, uOut) : null,
            totalPromptTokens,
            costUsd: stepCostUsd,
            costBreakdown: stepCostBreakdown,
            durationMs,
            ttftMs: null,
            toolCallIds: toolCalls.map((t) => t.callId),
            textAnchor: (replyText || thinkingText).replace(/\s+/g, " ").trim().slice(0, 80),
          });
          cacheObservations.push({
            apiStepId: node.id,
            stepOrder,
            turnIndex: currentTurnIndex,
            timestamp: node.timestampMs,
            model,
            provider,
            inputTokens: uIn,
            cacheReadTokens: uCacheRead,
            cacheWriteTokens: uCacheWrite,
            totalPromptTokens,
            inputCostUsd: stepCostBreakdown?.input ?? null,
            cacheReadCostUsd: stepCostBreakdown?.cacheRead ?? null,
            compactionBetween: pendingCompactionBetween,
            contextEditBetween: pendingContextEditBetween,
            systemHash: currentSystemHash,
            changedSystemSections: [...new Set(pendingChangedSections)],
            toolsHash: currentToolsHash,
            addedTools: [...new Set(pendingAddedTools)],
            removedTools: [...new Set(pendingRemovedTools)],
            seqStart: primaryStepSeqStart,
          });
          pendingCompactionBetween = false;
          pendingContextEditBetween = false;
          pendingChangedSections = [];
          pendingAddedTools = [];
          pendingRemovedTools = [];
        }
        continue;
      }

      if (role === "toolResult") {
        const callId = typeof msg.toolCallId === "string" ? msg.toolCallId : "";
        const toolName = typeof msg.toolName === "string" ? msg.toolName : "tool";
        const isError = msg.isError === true;
        const durationMs = asNonNegNum(msg.durationMs);
        const resultText = extractTextFromContent(msg.content);
        if (callId) {
          toolCallIdByEntryId.set(node.id, callId);
          toolTimingsByCallId.set(callId, { durationMs, isError, exitCode: isError ? 1 : 0 });
        }

        const started = callId ? pendingToolCalls.get(callId) : undefined;
        const args = started?.args ?? {};
        const detail = buildToolCallDetail(started?.name ?? toolName, args, resultText);
        const seq = ++seqCounter;
        const status = isError ? "failed" : "completed";
        const turnIdx = started?.turnIndex ?? Math.max(1, currentTurnIndex);

        localEntries.push({
          provider: "pi",
          item: isError
            ? {
                type: "tool_call",
                callId: callId || node.id,
                name: started?.name ?? toolName,
                status: "failed",
                detail,
                error: resultText.slice(0, 2000) || "工具执行失败",
              }
            : {
                type: "tool_call",
                callId: callId || node.id,
                name: started?.name ?? toolName,
                status: "completed",
                detail,
                error: null,
              },
          turnId: `pi-turn-${turnIdx}`,
          timestamp: node.timestampIso,
          seqStart: seq,
          seqEnd: seq,
        });
        const resBinding: LocalActionOffsetBinding = {
          localId: node.id,
          primaryRef: makeLineRef(node),
          callId: callId || null,
        };
        offsetByLocalSeq.set(seq, resBinding);
        if (callId) offsetByCallId.set(callId, resBinding);

        // Collect light structured diagnostics (file churn / error clusters / checks)
        const diff = countToolDiffLines(detail);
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
            estimatedTokens: detail.type === "read" ? estimateTokens(resultText) : undefined,
            linesAdded: diff.added,
            linesRemoved: diff.removed,
            status,
          });
        } else if (detail.type === "shell") {
          checkKind = detectCheckKind(detail.command);
          commandSummary = detail.command.split(/\r?\n/, 1)[0]?.trim() ?? detail.command;
          targetKey = checkKind ? `check:${checkKind}` : normalizeCommandResolutionKey(detail.command);
        }
        toolSamples.push({
          toolName: started?.name ?? toolName,
          status,
          turnIndex: turnIdx,
          seqStart: started?.seq ?? seq,
          targetKey,
          checkKind,
          commandSummary,
          errorText: isError ? resultText : null,
        });
        continue;
      }
    }

    if (node.type === "compaction") {
      pendingCompactionBetween = true;
      fileSamples.push({ kind: "compaction" });
      const tokensBefore = asNonNegNum(raw.tokensBefore);
      const firstKeptEntryId = typeof raw.firstKeptEntryId === "string" ? raw.firstKeptEntryId : null;
      const compKeptIdx =
        firstKeptEntryId && entryIndexInActive.has(firstKeptEntryId) ? entryIndexInActive.get(firstKeptEntryId)! : -1;
      if (compKeptIdx >= 0) {
        latestCompactionKeptIdx = Math.max(latestCompactionKeptIdx, compKeptIdx);
      }
      // Compute per-compaction exact boundary separating toolCall declarations (`tool_input`) vs `toolResult` (`tool_output`)!
      const thisCompactedEntryIds: string[] = [];
      const thisCompactedToolCallIds: string[] = [];
      const thisCompactedToolResultCallIds: string[] = [];
      if (leafResolution.activeLeafConfirmed && compKeptIdx >= 0) {
        const limitIdx = Math.min(compKeptIdx, idx);
        for (let ci = 0; ci < limitIdx; ci += 1) {
          const cn = activePath[ci]!;
          thisCompactedEntryIds.push(cn.id);
          if (cn.type === "message") {
            const cMsg = asRecord(cn.raw.message);
            if (cMsg?.role === "assistant") {
              for (const tc of extractToolCallsFromContent(cMsg.content)) {
                thisCompactedToolCallIds.push(tc.callId);
              }
            } else if (cMsg?.role === "toolResult" && typeof cMsg.toolCallId === "string" && cMsg.toolCallId) {
              thisCompactedToolResultCallIds.push(cMsg.toolCallId);
            }
          }
        }
      }
      const details = asRecord(raw.details);
      const readFiles = Array.isArray(details?.readFiles)
        ? details.readFiles.filter((x): x is string => typeof x === "string").slice(0, 32)
        : [];
      const modifiedFiles = Array.isArray(details?.modifiedFiles)
        ? details.modifiedFiles.filter((x): x is string => typeof x === "string").slice(0, 32)
        : [];
      const summary = typeof raw.summary === "string" ? raw.summary : "";
      const compUsage = asRecord(raw.usage);
      const compCost = asNonNegNum(asRecord(compUsage?.cost)?.total);

      // Apply post-compaction systemMessage if present!
      const postSys = asRecord(raw.systemMessage);
      if (postSys) {
        const diff = applySystemMessageState(postSys, sectionsMap, toolsMap);
        if (diff.changedSections.length > 0) pendingChangedSections.push(...diff.changedSections);
        if (diff.addedTools.length > 0) pendingAddedTools.push(...diff.addedTools);
        if (diff.removedTools.length > 0) pendingRemovedTools.push(...diff.removedTools);
        currentSystemHash = hashMapSorted(sectionsMap);
      }

      const seq = ++seqCounter;
      localEntries.push({
        provider: "pi",
        item: {
          type: "compaction",
          status: "completed",
          trigger: raw.fromHook === true ? "auto" : "manual",
          ...(tokensBefore !== null ? { preTokens: tokensBefore } : {}),
        },
        turnId: currentTurnIndex > 0 ? `pi-turn-${currentTurnIndex}` : undefined,
        timestamp: node.timestampIso,
        seqStart: seq,
        seqEnd: seq,
      });
      offsetByLocalSeq.set(seq, { localId: node.id, primaryRef: makeLineRef(node) });

      pendingCompactionRecordIdx = compactions.length;
      compactions.push({
        id: node.id,
        timestamp: node.timestampMs,
        trigger: raw.fromHook === true ? "auto" : "manual",
        tokensBefore,
        tokensAfter: null,
        reclaimedTokens: null,
        firstKeptEntryId,
        compactedEntryIds: thisCompactedEntryIds,
        compactedToolCallIds: thisCompactedToolCallIds,
        compactedToolResultCallIds: thisCompactedToolResultCallIds,
        summary: summary.slice(0, 800),
        readFiles,
        modifiedFiles,
        costUsd: compCost,
      });
      compactionSummaries.push({
        actionOrder: seq,
        summary: summary.slice(0, 400),
        tokensBefore,
        tokensAfter: null,
        readFiles,
        modifiedFiles,
      });
      continue;
    }

    if (node.type === "context_edit") {
      pendingContextEditBetween = true;
      const targetId = typeof raw.targetId === "string" ? raw.targetId : "";
      if (targetId) {
        const replacement = raw.replacement;
        const removed = replacement === null || replacement === undefined;
        const replacementText =
          typeof replacement === "string" ? replacement : removed ? "" : safeBoundedJson(replacement, 32_768);
        const tokensAfter = removed ? 0 : Math.round(estimateTokens(replacementText));
        const editOrder = Math.max(1, seqCounter + 1);
        const list = contextEditsByTargetId.get(targetId) ?? [];
        list.push({
          editActionOrder: editOrder,
          tokensAfter,
          removed,
        });
        contextEditsByTargetId.set(targetId, list);
        contextEditTransitions.push({
          editId: node.id,
          targetEntryId: targetId,
          targetCallId: toolCallIdByEntryId.get(targetId) ?? null,
          timestamp: node.timestampMs,
          localSeq: editOrder,
          tokensAfter,
          removed,
        });
      }
      continue;
    }

    if (node.type === "custom_message") {
      const content = typeof raw.content === "string" ? raw.content : safeBoundedJson(raw.content, 8192);
      const customType = typeof raw.customType === "string" ? raw.customType : "custom";
      const seq = ++seqCounter;
      localEntries.push({
        provider: "pi",
        item: {
          type: "plugin",
          id: node.id,
          pluginId: "pi",
          kind: customType,
          version: 1,
          data: content.slice(0, 4000),
        },
        turnId: currentTurnIndex > 0 ? `pi-turn-${currentTurnIndex}` : undefined,
        timestamp: node.timestampIso,
        seqStart: seq,
        seqEnd: seq,
      });
      offsetByLocalSeq.set(seq, { localId: node.id, primaryRef: makeLineRef(node) });
    }
  }

  // Exact compacted entry IDs & tool call IDs (ONLY when activeLeafConfirmed AND latestCompactionKeptIdx >= 0!)
  const compactedEntryIds = new Set<string>();
  const compactedCallIds = new Set<string>();
  const compactionExact = leafResolution.activeLeafConfirmed && latestCompactionKeptIdx >= 0;
  if (compactionExact) {
    for (const c of compactions) {
      for (const id of c.compactedEntryIds ?? []) compactedEntryIds.add(id);
      for (const cid of c.compactedToolResultCallIds ?? []) compactedCallIds.add(cid);
    }
  }

  // Build whitebox baseline sections + full tool schema catalog (including unused tool schema tax!)
  const baselineSections: BaselineSection[] = [];
  let rawSectionsTokSum = 0;
  for (const [secId, text] of sectionsMap.entries()) {
    if (!text) continue;
    const tok = Math.max(1, Math.round(estimateTokens(text)));
    rawSectionsTokSum += tok;
    baselineSections.push({
      id: secId,
      label: formatBaselineSectionLabel(secId),
      tokens: tok,
      chars: text.length,
    });
  }
  baselineSections.sort((a, b) => b.tokens - a.tokens || a.id.localeCompare(b.id));

  const toolSchemas: ToolSchemaEntry[] = [];
  let rawToolSchemaTokSum = 0;
  let unusedToolSchemaTokens = 0;
  for (const schema of toolsMap.values()) {
    const src = classifyToolSource(schema.name);
    const calledCount = toolCallCountByName.get(schema.name) ?? 0;
    const unused = calledCount === 0;
    rawToolSchemaTokSum += schema.schemaTokens;
    if (unused) unusedToolSchemaTokens += schema.schemaTokens;
    toolSchemas.push({
      name: schema.name,
      sourceKind: src.sourceKind,
      sourceLabel: src.sourceLabel,
      schemaTokens: schema.schemaTokens,
      calledCount,
      unused,
      ...(schema.description ? { description: schema.description } : {}),
    });
  }
  toolSchemas.sort((a, b) => Number(b.unused) - Number(a.unused) || b.schemaTokens - a.schemaTokens || a.name.localeCompare(b.name));

  const hasWhiteboxBaseline = baselineSections.length > 0 || toolSchemas.length > 0;
  const baseline = hasWhiteboxBaseline
    ? {
        reason: "whitebox_sections" as const,
        totalTokens: rawSectionsTokSum + rawToolSchemaTokSum,
        sections: baselineSections,
        toolSchemas,
        unusedToolSchemaTokens,
      }
    : null;

  // Abandoned branches sunk cost (ONLY when activeLeafConfirmed!)
  let branchSummary: BranchSummary | null = null;
  if (leafResolution.activeLeafConfirmed) {
    let abandonedEntries = 0;
    let sunkIn = 0;
    let sunkOut = 0;
    let sunkCost = 0;
    let anySunkCost = false;
    for (const node of allNodes) {
      if (node.type === "session" || activeIdSet.has(node.id)) continue;
      abandonedEntries += 1;
      if (node.type === "message") {
        const msg = asRecord(node.raw.message);
        if (msg?.role === "assistant") {
          const u = asRecord(msg.usage);
          if (u) {
            sunkIn += (asNonNegNum(u.input) ?? 0) + (asNonNegNum(u.cacheRead) ?? 0) + (asNonNegNum(u.cacheWrite) ?? 0);
            sunkOut += asNonNegNum(u.output) ?? 0;
            const c = asNonNegNum(asRecord(u.cost)?.total);
            if (c !== null && (c > 0 || asRecord(u.cost)?.totalFromProvider === true)) {
              sunkCost += c;
              anySunkCost = true;
            }
          }
        }
      }
    }
    if (abandonedEntries > 0 || leafResolution.abandonedBranchCount > 0) {
      branchSummary = {
        activeLeafConfirmed: true,
        totalEntries: allNodes.length,
        activeBranchEntries: activePath.length,
        abandonedBranchCount: leafResolution.abandonedBranchCount,
        abandonedEntries,
        sunkInputTokens: Math.round(sunkIn),
        sunkOutputTokens: Math.round(sunkOut),
        sunkCostUsd: anySunkCost ? Math.round(sunkCost * 1_000_000) / 1_000_000 : null,
      };
    }
  }

  const cacheDiagnostics = analyzeCacheDiagnostics(cacheObservations);
  const fileChurn = analyzeFileChurn(fileSamples);
  const errorClusters = analyzeErrorClusters(toolSamples);
  const checkHistory = analyzeCheckHistory(toolSamples);

  const detailParts: string[] = [];
  if (leafResolution.note) detailParts.push(leafResolution.note);
  if (scan.malformedLines > 0) detailParts.push(`已跳过 ${scan.malformedLines} 条损坏日志行`);
  if (scan.hasIncompleteTrailingLine) detailParts.push("文件末尾存在未写完的半行日志，总用量暂保留 SDK 口径");
  if (assistantStepsMissingUsage > 0) detailParts.push(`存在 ${assistantStepsMissingUsage} 条缺失完整用量字段的助手记录，总用量保留 SDK 口径`);
  if (scan.truncatedBySizeCap) detailParts.push("日志文件超过 128 MiB 上限，已截断尾部扫描");

  const usageComplete =
    leafResolution.activeLeafConfirmed &&
    scan.malformedLines === 0 &&
    !scan.hasIncompleteTrailingLine &&
    !scan.truncatedBySizeCap &&
    billableAssistantSteps > 0 &&
    assistantStepsMissingUsage === 0 &&
    apiSteps.length === billableAssistantSteps;
  const costComplete = usageComplete && billableAssistantSteps > 0 && costReportedSteps === billableAssistantSteps;

  return {
    cache,
    result: {
      status: {
        mode: leafResolution.activeLeafConfirmed ? "local" : "degraded",
        provider: "pi",
        label: leafResolution.activeLeafConfirmed ? "Pi 本地日志" : "已降级 · SDK",
        detail: detailParts.length > 0 ? detailParts.join("；") : null,
        fileLabel: basename(scan.identity.filePath),
        lastSyncedAt: input.now,
      },
      fileIdentity: scan.identity,
      usageComplete,
      prefixHashes: { systemHash: currentSystemHash, toolsHash: currentToolsHash },
      apiSteps: leafResolution.activeLeafConfirmed ? apiSteps : [],
      sessionUsage:
        usageComplete
          ? {
              inputTokens: Math.round(sessionIn),
              cachedInputTokens: Math.round(sessionCacheRead),
              cacheWriteTokens: Math.round(sessionCacheWrite),
              outputTokens: Math.round(sessionOut),
              reasoningTokens: anyReasoningField ? Math.round(sessionReasoning) : null,
              totalCostUsd: costComplete ? Math.round(costTotal * 1_000_000) / 1_000_000 : null,
              costBreakdown: costComplete
                ? {
                    input: costInput,
                    output: costOutput,
                    cacheRead: costCacheRead,
                    cacheWrite: costCacheWrite,
                    total: costTotal,
                    totalFromProvider: true,
                  }
                : null,
              latestContextWindowUsedTokens,
            }
          : null,
      toolTimingsByCallId: leafResolution.activeLeafConfirmed ? toolTimingsByCallId : new Map(),
      baseline: leafResolution.activeLeafConfirmed ? baseline : null,
      compactionExact,
      compactions: leafResolution.activeLeafConfirmed ? compactions : [],
      compactionSummaries: leafResolution.activeLeafConfirmed ? compactionSummaries : [],
      contextEditsByTargetId: leafResolution.activeLeafConfirmed ? contextEditsByTargetId : new Map(),
      contextEditTransitions: leafResolution.activeLeafConfirmed ? contextEditTransitions : [],
      compactedCallIds,
      compactedEntryIds,
      cacheDiagnostics: leafResolution.activeLeafConfirmed ? cacheDiagnostics : [],
      branchSummary,
      subagentTree: null,
      fileChurn: leafResolution.activeLeafConfirmed ? fileChurn : [],
      errorClusters: leafResolution.activeLeafConfirmed ? errorClusters : [],
      checkHistory: leafResolution.activeLeafConfirmed ? checkHistory : [],
      localEntries: leafResolution.activeLeafConfirmed ? localEntries : [],
      localAssistantEntryAnchors: leafResolution.activeLeafConfirmed ? localAssistantEntryAnchors : [],
      offsetByLocalSeq: leafResolution.activeLeafConfirmed ? offsetByLocalSeq : new Map(),
      offsetByCallId: leafResolution.activeLeafConfirmed ? offsetByCallId : new Map(),
      offsetByApiStepId: leafResolution.activeLeafConfirmed ? offsetByApiStepId : new Map(),
    },
  };
}
