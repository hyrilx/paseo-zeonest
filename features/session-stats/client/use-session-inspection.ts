import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import {
  getAgentActionDetailRpc,
  inspectAgentSessionRpc,
  type ActionDetailPayload,
  type AgentStatsSnapshot,
  type SessionInspectionFull,
  type TimelineActionNode,
} from "../shared/contracts";

export interface ActionDetailRequest {
  actionId: string;
  seqStart: number;
  seqEnd: number;
  callId?: string | null;
  status?: string | null;
  nodeSig?: string | null;
  expandFull?: boolean;
  charOffset?: number;
}

export function buildActionNodeVersionSig(node: TimelineActionNode): string {
  return [
    node.seqStart,
    node.seqEnd,
    node.status,
    node.startedAt,
    node.endedAt ?? "null",
    node.durationMs ?? "null",
    node.ttftMs ?? "null",
    node.tps ?? "null",
    node.tpsSource ?? "null",
    node.timingSource,
    node.exitCode ?? "null",
    node.checkKind ?? "null",
    node.linesAdded,
    node.linesRemoved,
    node.estimatedTokens,
    node.attachmentCount,
    node.target,
    node.summary,
    node.previewExcerpt,
  ].join("|");
}

export interface ActionDetailState {
  actionId: string | null;
  detail: ActionDetailPayload | null;
  loading: boolean;
  expanding: boolean;
  error: string | null;
}

export interface UseSessionInspectionResult {
  inspection: SessionInspectionFull | null;
  loading: boolean;
  /** True when `snapshotUpdatedAt` is newer than the last completed inspection fetch while enabled. */
  pendingForUpdatedAt: boolean;
  error: string | null;
  detailState: ActionDetailState;
  reload(forceFull?: boolean): Promise<void>;
  clearAndReload(): Promise<void>;
  loadActionDetail(request: ActionDetailRequest): Promise<ActionDetailPayload | null>;
  clearActionDetail(): void;
}

const EMPTY_DETAIL_STATE: ActionDetailState = {
  actionId: null,
  detail: null,
  loading: false,
  expanding: false,
  error: null,
};

function mergeTruncatedChunk(
  prev: ActionDetailPayload["preview"]["body"],
  next: ActionDetailPayload["preview"]["body"],
): ActionDetailPayload["preview"]["body"] {
  if (
    prev.nextCharOffset !== null &&
    prev.nextCharOffset !== undefined &&
    next.charOffset === prev.nextCharOffset &&
    next.text.length > 0
  ) {
    return {
      text: `${prev.text}${next.text}`,
      totalChars: Math.max(prev.totalChars, next.totalChars),
      truncated: next.truncated,
      charOffset: prev.charOffset ?? 0,
      nextCharOffset: next.nextCharOffset ?? null,
    };
  }
  return prev;
}

function mergeActionDetailChunk(prev: ActionDetailPayload, next: ActionDetailPayload): ActionDetailPayload {
  return {
    ...prev,
    expanded: prev.expanded || next.expanded,
    preview: {
      ...prev.preview,
      body: mergeTruncatedChunk(prev.preview.body, next.preview.body),
    },
    params: {
      ...prev.params,
      raw: mergeTruncatedChunk(prev.params.raw, next.params.raw),
    },
    result: {
      ...prev.result,
      body: mergeTruncatedChunk(prev.result.body, next.result.body),
    },
    raw: mergeTruncatedChunk(prev.raw, next.raw),
  };
}

export function useSessionInspection(
  agentId: string,
  enabled: boolean,
  snapshotUpdatedAt: number,
  snapshotStatus: AgentStatsSnapshot["status"],
): UseSessionInspectionResult {
  const invokeInspect = useRpc(inspectAgentSessionRpc);
  const invokeActionDetail = useRpc(getAgentActionDetailRpc);
  const invokeInspectRef = useRef(invokeInspect);
  invokeInspectRef.current = invokeInspect;
  const invokeActionDetailRef = useRef(invokeActionDetail);
  invokeActionDetailRef.current = invokeActionDetail;

  const [inspection, setInspection] = useState<SessionInspectionFull | null>(null);
  const [loading, setLoading] = useState(false);
  const [lastCompletedUpdatedAt, setLastCompletedUpdatedAt] = useState(-1);
  const [error, setError] = useState<string | null>(null);
  const [detailState, setDetailState] = useState<ActionDetailState>(EMPTY_DETAIL_STATE);

  const mountedRef = useRef(true);
  const activeAgentRef = useRef(agentId);
  const snapshotUpdatedAtRef = useRef(snapshotUpdatedAt);
  snapshotUpdatedAtRef.current = snapshotUpdatedAt;
  const inspectionRef = useRef<SessionInspectionFull | null>(null);
  inspectionRef.current = inspection;
  const generationRef = useRef(0);
  const inspectSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const revisionRef = useRef<string | undefined>(undefined);
  const snapshotTokenRef = useRef<string | null>(null);
  const detailCacheRef = useRef<Map<string, ActionDetailPayload>>(new Map());
  const lastRequestRef = useRef<ActionDetailRequest | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (activeAgentRef.current !== agentId) {
      activeAgentRef.current = agentId;
      generationRef.current += 1;
      revisionRef.current = undefined;
      snapshotTokenRef.current = null;
      detailCacheRef.current.clear();
      lastRequestRef.current = null;
      setInspection(null);
      setLoading(false);
      setLastCompletedUpdatedAt(-1);
      setError(null);
      setDetailState(EMPTY_DETAIL_STATE);
    }
  }, [agentId]);

  const runInspect = useCallback(
    async (forceFull = false) => {
      if (!enabled) return;
      const capturedAgentId = agentId;
      const capturedGen = generationRef.current;
      const capturedUpdatedAt = snapshotUpdatedAtRef.current;
      const reqSeq = ++inspectSeqRef.current;

      if (forceFull) {
        revisionRef.current = undefined;
      }

      setLoading(true);
      setError(null);
      try {
        const res = await invokeInspectRef.current({
          agentId: capturedAgentId,
          revision: forceFull ? undefined : revisionRef.current,
        });
        if (
          !mountedRef.current ||
          activeAgentRef.current !== capturedAgentId ||
          generationRef.current !== capturedGen ||
          reqSeq !== inspectSeqRef.current
        ) {
          return;
        }
        revisionRef.current = res.revision;
        setLastCompletedUpdatedAt((prev) => Math.max(prev, capturedUpdatedAt));
        if (res.mode === "full") {
          const tokenChanged = snapshotTokenRef.current !== null && snapshotTokenRef.current !== res.snapshotToken;
          snapshotTokenRef.current = res.snapshotToken;
          if (tokenChanged) {
            detailCacheRef.current.clear();
          }
          inspectionRef.current = res;
          setInspection(res);

          const openReq = lastRequestRef.current;
          if (openReq) {
            const updatedNode = res.timeline.actions.find((action) => action.actionId === openReq.actionId);
            if (!updatedNode) {
              lastRequestRef.current = null;
              detailSeqRef.current += 1;
              setDetailState(EMPTY_DETAIL_STATE);
            } else {
              const nextSig = buildActionNodeVersionSig(updatedNode);
              if (
                tokenChanged ||
                updatedNode.seqEnd !== openReq.seqEnd ||
                updatedNode.seqStart !== openReq.seqStart ||
                (openReq.nodeSig ? openReq.nodeSig !== nextSig : openReq.status && updatedNode.status !== openReq.status)
              ) {
                // Evict superseded cached versions for this actionId before reloading
                const prefix = `${res.snapshotToken}:${updatedNode.actionId}:`;
                for (const key of [...detailCacheRef.current.keys()]) {
                  if (key.startsWith(prefix)) detailCacheRef.current.delete(key);
                }
                void loadActionDetailRef.current({
                  actionId: updatedNode.actionId,
                  seqStart: updatedNode.seqStart,
                  seqEnd: updatedNode.seqEnd,
                  callId: updatedNode.callId,
                  status: updatedNode.status,
                  nodeSig: nextSig,
                  expandFull: openReq.expandFull,
                });
              }
            }
          }
        }
      } catch (err) {
        if (
          mountedRef.current &&
          activeAgentRef.current === capturedAgentId &&
          generationRef.current === capturedGen &&
          reqSeq === inspectSeqRef.current
        ) {
          setError(err instanceof Error ? err.message : "读取时间轴与上下文投影失败");
        }
      } finally {
        if (
          mountedRef.current &&
          activeAgentRef.current === capturedAgentId &&
          generationRef.current === capturedGen &&
          reqSeq === inspectSeqRef.current
        ) {
          setLoading(false);
        }
      }
    },
    [agentId, enabled],
  );

  useEffect(() => {
    if (!enabled) return;
    if (snapshotStatus === "error") return;
    void runInspect(false);
  }, [enabled, runInspect, snapshotStatus, snapshotUpdatedAt]);

  const loadActionDetail = useCallback(
    async (request: ActionDetailRequest): Promise<ActionDetailPayload | null> => {
      const token = snapshotTokenRef.current;
      if (!token) return null;

      const resolvedNode = inspectionRef.current?.timeline.actions.find((a) => a.actionId === request.actionId);
      const effectiveSig =
        request.nodeSig ??
        (resolvedNode ? buildActionNodeVersionSig(resolvedNode) : `${request.seqStart}-${request.seqEnd}:${request.status ?? ""}`);
      const normalizedReq: ActionDetailRequest = { ...request, nodeSig: effectiveSig };
      lastRequestRef.current = normalizedReq;
      const expandFull = Boolean(request.expandFull);
      const charOffset = typeof request.charOffset === "number" && request.charOffset > 0 ? Math.floor(request.charOffset) : 0;
      const actionPrefix = `${token}:${request.actionId}:`;
      const versionPrefix = `${actionPrefix}${effectiveSig}:`;
      // Evict obsolete cached versions of the same actionId immediately
      for (const existingKey of [...detailCacheRef.current.keys()]) {
        if (existingKey.startsWith(actionPrefix) && !existingKey.startsWith(versionPrefix)) {
          detailCacheRef.current.delete(existingKey);
        }
      }
      const cacheKey = `${versionPrefix}${expandFull ? "full" : "preview"}`;
      const fullCacheKey = `${versionPrefix}full`;
      const cached = detailCacheRef.current.get(fullCacheKey) ?? detailCacheRef.current.get(cacheKey);
      if (charOffset === 0 && cached && (!expandFull || detailCacheRef.current.has(fullCacheKey))) {
        detailSeqRef.current += 1;
        setDetailState({
          actionId: request.actionId,
          detail: cached,
          loading: false,
          expanding: false,
          error: null,
        });
        return cached;
      }

      const capturedAgentId = agentId;
      const capturedGen = generationRef.current;
      const reqSeq = ++detailSeqRef.current;

      setDetailState((prev) => ({
        actionId: request.actionId,
        detail: prev.actionId === request.actionId ? prev.detail : null,
        loading: (!expandFull && charOffset === 0) || prev.actionId !== request.actionId,
        expanding: (expandFull || charOffset > 0) && prev.actionId === request.actionId,
        error: null,
      }));

      try {
        const payload = await invokeActionDetailRef.current({
          agentId: capturedAgentId,
          snapshotToken: token,
          actionId: request.actionId,
          seqStart: request.seqStart,
          seqEnd: request.seqEnd,
          callId: request.callId ?? null,
          expandFull: expandFull || charOffset > 0,
          ...(charOffset > 0 ? { charOffset } : {}),
        });
        if (
          !mountedRef.current ||
          activeAgentRef.current !== capturedAgentId ||
          generationRef.current !== capturedGen ||
          snapshotTokenRef.current !== token
        ) {
          return null;
        }
        const mergedPayload =
          charOffset > 0 && cached && cached.actionId === payload.actionId
            ? mergeActionDetailChunk(cached, payload)
            : payload;
        detailCacheRef.current.set(charOffset > 0 ? fullCacheKey : cacheKey, mergedPayload);
        while (detailCacheRef.current.size > 24) {
          const oldest = detailCacheRef.current.keys().next().value;
          if (oldest === undefined) break;
          detailCacheRef.current.delete(oldest);
        }
        if (reqSeq === detailSeqRef.current) {
          setDetailState({
            actionId: request.actionId,
            detail: mergedPayload,
            loading: false,
            expanding: false,
            error: null,
          });
        }
        return mergedPayload;
      } catch (err) {
        if (
          mountedRef.current &&
          activeAgentRef.current === capturedAgentId &&
          generationRef.current === capturedGen &&
          reqSeq === detailSeqRef.current
        ) {
          setDetailState((prev) => ({
            actionId: request.actionId,
            detail: prev.actionId === request.actionId ? prev.detail : null,
            loading: false,
            expanding: false,
            error: err instanceof Error ? err.message : "读取动作原文详情失败",
          }));
        }
        return null;
      }
    },
    [agentId],
  );

  const loadActionDetailRef = useRef(loadActionDetail);
  loadActionDetailRef.current = loadActionDetail;

  const clearActionDetail = useCallback(() => {
    lastRequestRef.current = null;
    detailSeqRef.current += 1;
    setDetailState(EMPTY_DETAIL_STATE);
  }, []);

  const clearAndReload = useCallback(async () => {
    generationRef.current += 1;
    revisionRef.current = undefined;
    snapshotTokenRef.current = null;
    detailCacheRef.current.clear();
    lastRequestRef.current = null;
    setInspection(null);
    setLastCompletedUpdatedAt(-1);
    setDetailState(EMPTY_DETAIL_STATE);
    if (enabled) {
      await runInspect(true);
    }
  }, [enabled, runInspect]);

  const pendingForUpdatedAt =
    enabled &&
    !error &&
    snapshotStatus !== "error" &&
    (lastCompletedUpdatedAt < 0 || lastCompletedUpdatedAt < snapshotUpdatedAt);

  return {
    inspection,
    loading,
    pendingForUpdatedAt,
    error,
    detailState,
    reload: runInspect,
    clearAndReload,
    loadActionDetail,
    clearActionDetail,
  };
}
