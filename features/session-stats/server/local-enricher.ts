import { homedir } from "node:os";
import process from "node:process";
import type { AgentPersistenceHandle } from "@getpaseo/protocol/agent-types";
import type { EnrichmentStatus } from "../shared/contracts";
import {
  enrichAntigravitySessionFiles,
  extractAntigravityConversationId,
  locateAntigravityTranscript,
  resolveAntigravityAppDataDirs,
  type AntigravityFileCacheEntry,
} from "./antigravity-enricher";
import {
  assertSafeRegularFile,
  expandHomePath,
  readValidatedJsonlSlice,
  resolveTrustedRootForPath,
  type ByteLineRef,
  type CanonicalAlignmentAnchors,
  type FileIdentity,
  type LocalEnrichmentResult,
  type ValidatedSliceResult,
} from "./local-enricher-types";
import { enrichPiSessionFile, type PiFileCacheEntry } from "./pi-enricher";
import type { PersistedOffsetCacheRecord } from "./stats-store";

export {
  expandHomePath,
  readValidatedJsonlSlice,
  type ByteLineRef,
  type CanonicalAlignmentAnchors,
  type FileIdentity,
  type LocalActionOffsetBinding,
  type LocalApiStepRecord,
  type LocalCompactionRecord,
  type LocalEnrichmentResult,
  type ValidatedSliceResult,
} from "./local-enricher-types";

export interface LocalEnrichmentConfig {
  enableLocalEnrichment: boolean;
  antigravityDataDir: string;
}

export interface LocalSessionEnricherOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Test seam: explicit candidate dirs for Antigravity auto-discovery. */
  antigravityCandidateDirs?: readonly string[];
}

const MAX_FILE_CACHE_ENTRIES = 16;

function normalizeProviderKind(provider: string | null | undefined): "pi" | "antigravity" | null {
  if (!provider) return null;
  const low = provider.trim().toLowerCase();
  if (low === "pi" || low.startsWith("pi-") || low.startsWith("pi/") || low.startsWith("pi_")) return "pi";
  if (
    low === "antigravity" ||
    low === "agy" ||
    low.startsWith("antigravity-") ||
    low.startsWith("antigravity/") ||
    low.startsWith("agy-") ||
    low.startsWith("agy/")
  ) {
    return "antigravity";
  }
  return null;
}

export function createEmptyEnrichmentResult(status: EnrichmentStatus): LocalEnrichmentResult {
  return {
    status,
    fileIdentity: null,
    fullFileIdentity: null,
    usageComplete: false,
    prefixHashes: null,
    apiSteps: [],
    sessionUsage: null,
    toolTimingsByCallId: new Map(),
    baseline: null,
    compactionExact: false,
    compactions: [],
    compactionSummaries: [],
    contextEditsByTargetId: new Map(),
    compactedEntryIds: new Set(),
    cacheDiagnostics: [],
    branchSummary: null,
    subagentTree: null,
    fileChurn: [],
    errorClusters: [],
    checkHistory: [],
    localEntries: [],
    offsetByLocalSeq: new Map(),
    offsetByCallId: new Map(),
    offsetByApiStepId: new Map(),
  };
}

export class LocalSessionEnricher {
  private readonly homeDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private readonly antigravityCandidateDirs?: readonly string[];

  private readonly piCache = new Map<string, PiFileCacheEntry>();
  private readonly agyCache = new Map<string, AntigravityFileCacheEntry>();
  private readonly agyChildCache = new Map<
    string,
    { mtimeMs: number; sizeBytes: number; stepCount: number; inputTokens: number; cacheReadTokens: number; outputTokens: number }
  >();

  constructor(options: LocalSessionEnricherOptions = {}) {
    this.homeDir = options.homeDir ?? homedir();
    this.env = options.env ?? process.env;
    this.now = options.now ?? (() => Date.now());
    this.antigravityCandidateDirs = options.antigravityCandidateDirs;
  }

  clearCache(): void {
    this.piCache.clear();
    this.agyCache.clear();
    this.agyChildCache.clear();
  }

  private putBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
    map.delete(key);
    map.set(key, value);
    while (map.size > MAX_FILE_CACHE_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  /**
   * Attempts read-only local log enrichment for Pi & Antigravity.
   * NEVER throws: missing handles, symlinks, malformed files, or unsupported providers
   * gracefully degrade to explicit SDK/degraded/disabled statuses.
   */
  async enrich(input: {
    provider: string | null;
    persistence: AgentPersistenceHandle | null | undefined;
    config: LocalEnrichmentConfig;
    configConfirmed: boolean;
    canonicalAnchors?: CanonicalAlignmentAnchors | null;
    persistedOffsetCache?: PersistedOffsetCacheRecord | null;
  }): Promise<LocalEnrichmentResult> {
    const providerKind = normalizeProviderKind(input.provider ?? input.persistence?.provider);

    if (!input.configConfirmed) {
      return createEmptyEnrichmentResult({
        mode: "sdk_only",
        provider: providerKind,
        label: "SDK 模式",
        detail: "本地日志增强配置尚未就绪，暂按官方 SDK 统计",
        fileLabel: null,
        lastSyncedAt: null,
      });
    }

    if (!input.config.enableLocalEnrichment) {
      return createEmptyEnrichmentResult({
        mode: "disabled",
        provider: providerKind,
        label: "SDK 模式（已关闭本地增强）",
        detail: "已在会话洞察配置页关闭本地日志增强",
        fileLabel: null,
        lastSyncedAt: null,
      });
    }

    if (!providerKind) {
      return createEmptyEnrichmentResult({
        mode: "sdk_only",
        provider: null,
        label: "SDK 模式",
        detail: input.provider ? `当前 Provider（${input.provider}）暂未接入本地日志增强` : null,
        fileLabel: null,
        lastSyncedAt: null,
      });
    }

    if (providerKind === "pi") {
      const rawHandle = input.persistence?.nativeHandle?.trim() ?? "";
      if (!rawHandle) {
        return createEmptyEnrichmentResult({
          mode: "degraded",
          provider: "pi",
          label: "已降级 · SDK",
          detail: "宿主未提供 Pi 会话本地路径句柄（persistence.nativeHandle），已自动回退 SDK",
          fileLabel: null,
          lastSyncedAt: null,
        });
      }
      const resolvedPath = expandHomePath(rawHandle, this.homeDir);
      if (!resolvedPath.endsWith(".jsonl")) {
        return createEmptyEnrichmentResult({
          mode: "degraded",
          provider: "pi",
          label: "已降级 · SDK",
          detail: "Pi 会话句柄不是 .jsonl 文件，已回退 SDK",
          fileLabel: null,
          lastSyncedAt: null,
        });
      }
      const piRoot = resolveTrustedRootForPath(resolvedPath, this.homeDir);
      try {
        assertSafeRegularFile(resolvedPath, piRoot);
      } catch (err) {
        return createEmptyEnrichmentResult({
          mode: "degraded",
          provider: "pi",
          label: "已降级 · SDK",
          detail: err instanceof Error ? err.message : "无法安全读取 Pi 本地会话文件",
          fileLabel: null,
          lastSyncedAt: null,
        });
      }
      try {
        const { result, cache } = await enrichPiSessionFile({
          filePath: resolvedPath,
          trustedRoot: piRoot.trustedRoot,
          allowRootSymlink: piRoot.allowRootSymlink,
          previousCache: this.piCache.get(resolvedPath) ?? null,
          canonicalAnchors: input.canonicalAnchors,
          now: this.now(),
        });
        this.putBounded(this.piCache, resolvedPath, cache);
        return result;
      } catch (err) {
        this.piCache.delete(resolvedPath);
        return createEmptyEnrichmentResult({
          mode: "degraded",
          provider: "pi",
          label: "已降级 · SDK",
          detail: `解析 Pi 本地日志失败，已回退 SDK：${err instanceof Error ? err.message : "未知错误"}`,
          fileLabel: null,
          lastSyncedAt: null,
        });
      }
    }

    // Antigravity
    const conversationId = extractAntigravityConversationId(input.persistence);
    if (!conversationId) {
      return createEmptyEnrichmentResult({
        mode: "degraded",
        provider: "antigravity",
        label: "已降级 · SDK",
        detail: "未能从宿主持久化句柄提取合法 Antigravity 会话 ID，已回退 SDK",
        fileLabel: null,
        lastSyncedAt: null,
      });
    }

    const candidateDirs = resolveAntigravityAppDataDirs({
      overrideDir: input.config.antigravityDataDir,
      env: this.env,
      homeDir: this.homeDir,
      extraCandidates: this.antigravityCandidateDirs,
    });
    const located = locateAntigravityTranscript(conversationId, candidateDirs);
    if (!located) {
      return createEmptyEnrichmentResult({
        mode: "degraded",
        provider: "antigravity",
        label: "已降级 · SDK",
        detail: input.config.antigravityDataDir
          ? "在指定的 Antigravity 数据目录下未找到对应 transcript.jsonl"
          : "未在本机 Antigravity 目录找到对应 transcript.jsonl（可能是远端宿主或目录不同）",
        fileLabel: null,
        lastSyncedAt: null,
      });
    }

    try {
      let warmFullOffsets: { identity: FileIdentity; offsetsByStepIndex: Map<number, ByteLineRef> } | null = null;
      const persisted = input.persistedOffsetCache;
      if (
        !this.agyCache.has(located.transcriptPath) &&
        persisted &&
        persisted.provider === "antigravity" &&
        persisted.fullIdentity &&
        located.fullTranscriptPath &&
        persisted.fullIdentity.filePath === located.fullTranscriptPath
      ) {
        const hydrated = new Map<number, ByteLineRef>();
        for (const entry of persisted.offsets) {
          if (
            entry.localId.startsWith("step:") &&
            typeof entry.fullByteStart === "number" &&
            typeof entry.fullByteLength === "number" &&
            entry.fullByteLength > 0
          ) {
            const idxNum = Number(entry.localId.slice(5));
            if (Number.isInteger(idxNum) && idxNum >= 0) {
              hydrated.set(idxNum, {
                filePath: persisted.fullIdentity.filePath,
                trustedRoot: located.appDataDir,
                dev: persisted.fullIdentity.dev,
                ino: persisted.fullIdentity.ino,
                byteStart: entry.fullByteStart,
                byteLength: entry.fullByteLength,
                recordId: entry.localId,
                ...(entry.fullLineSha256 ? { lineSha256: entry.fullLineSha256 } : {}),
              });
            }
          }
        }
        if (hydrated.size > 0) {
          warmFullOffsets = { identity: persisted.fullIdentity, offsetsByStepIndex: hydrated };
        }
      }
      const { result, cache } = await enrichAntigravitySessionFiles({
        conversationId,
        appDataDir: located.appDataDir,
        transcriptPath: located.transcriptPath,
        fullTranscriptPath: located.fullTranscriptPath,
        previousCache: this.agyCache.get(located.transcriptPath) ?? null,
        warmFullOffsets,
        childCache: this.agyChildCache,
        now: this.now(),
      });
      this.putBounded(this.agyCache, located.transcriptPath, cache);
      return result;
    } catch (err) {
      this.agyCache.delete(located.transcriptPath);
      return createEmptyEnrichmentResult({
        mode: "degraded",
        provider: "antigravity",
        label: "已降级 · SDK",
        detail: `解析 Antigravity 本地日志失败，已回退 SDK：${err instanceof Error ? err.message : "未知错误"}`,
        fileLabel: null,
        lastSyncedAt: null,
      });
    }
  }

  /**
   * Reads a single validated record by byte offset from either Pi `.jsonl` or Antigravity `transcript*.jsonl`.
   * Verifies non-symlink path, `(dev, ino)` file identity, and target record ID (`entry.id` or `step_index`).
   */
  async readValidatedRecord(ref: ByteLineRef): Promise<ValidatedSliceResult> {
    return readValidatedJsonlSlice(ref, (record) => {
      if (ref.recordId.startsWith("step:")) {
        const expectedIdx = Number(ref.recordId.slice(5));
        return typeof record.step_index === "number" && record.step_index === expectedIdx;
      }
      return typeof record.id === "string" && record.id === ref.recordId;
    });
  }
}
