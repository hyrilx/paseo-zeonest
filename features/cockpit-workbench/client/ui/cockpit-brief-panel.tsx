import {
  usePaseo,
  useRpc,
  useSettings,
  useWorkspaceLayout,
  type PluginClientContext,
  type PluginWorkspaceLayoutState,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { Icon, ProviderIcon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  FLOW_TAG_LABELS,
  autoReadReceiptRpc,
  companionRuntimeProbeRpc,
  companionSessionStatsRefreshRpc,
  generateSummaryRpc,
  getAgentBriefRpc,
  manageQueueRpc,
  respondPermissionRpc,
  sendMessageRpc,
  stopAgentRpc,
  stopBackgroundWorkRpc,
  updateReceiptRpc,
  type AgentBrief,
  type CockpitTurnBehavior,
  type CompanionSessionStatsSummary,
  type FlowTag,
  type PendingPermissionItem,
  type QueueRecoveryItem,
} from "../../shared/contracts";
import {
  areQuestionsAnswered,
  buildQuestionFormAnswers,
  isQuestionAnswered,
  questionShowsTextInput,
  shouldSubmitEmptyOnDismiss,
  type QuestionFormItem,
} from "../../shared/questions";
import {
  cockpitPreferences,
  defaultCockpitPreferences,
} from "../../shared/settings";
import {
  COCKPIT_BUCKET_LABELS,
  PROJECTLESS_GROUP_LABEL,
  buildCockpitTriage,
  formatRelativeTimeZh,
  formatSnoozeRemainingZh,
  type TriagedAgentNode,
} from "../../shared/triage";
import type { CockpitClientStore } from "../cockpit-store";
import { SingleHostRosterCollector, useRosterSnapshot, type RosterBus } from "../roster";
import { CockpitModals } from "./cockpit-modals";
import {
  bucketSoftColors,
  bucketToneColor,
  buildCockpitPalette,
  flowTagToneColors,
  type CockpitPalette,
} from "./cockpit-theme";

const FLOW_TAGS: readonly FlowTag[] = ["none", "followup", "reviewing", "blocked", "ready"];

const SNOOZE_PRESETS: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 15, label: "15m" },
  { minutes: 60, label: "1h" },
  { minutes: 240, label: "4h" },
];

const REPLY_BEHAVIORS: ReadonlyArray<{ value: CockpitTurnBehavior; label: string }> = [
  { value: "queue", label: "排队" },
  { value: "steer", label: "插话" },
  { value: "interrupt", label: "中断" },
];

const COMPANION_FILE_ACTIVITY_ID = "file-activity" as const;
const COMPANION_SESSION_STATS_ID = "session-stats" as const;
const FILE_ACTIVITY_AGENT_PANEL_ID = "file-activity-agent" as const;
const SESSION_STATS_PANEL_ID = "session-stats-panel" as const;

/**
 * Strictly returns the Agent currently focused in the active main tab/pane — NEVER falls back
 * to unfocused split panes (used exclusively to gate automatic read receipts).
 */
export function selectStrictlyFocusedAgentId(state: PluginWorkspaceLayoutState): string | null {
  const readAgentId = (tabId: string | null | undefined): string | null => {
    if (!tabId) return null;
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab || tab.panelId !== "paseo/agent") return null;
    const id = tab.params.agentId;
    return typeof id === "string" && id ? id : null;
  };

  if (state.focusedTabId) {
    return readAgentId(state.focusedTabId);
  }
  if (state.focusedPaneId) {
    const focusedPane = state.panes.find(
      (pane) => pane.id === state.focusedPaneId && pane.kind === "main",
    );
    return readAgentId(focusedPane?.activeTabId);
  }
  return null;
}

export function selectFocusedAgentId(state: PluginWorkspaceLayoutState): string | null {
  const strict = selectStrictlyFocusedAgentId(state);
  if (strict) return strict;

  const readAgentId = (tabId: string | null | undefined): string | null => {
    if (!tabId) return null;
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab || tab.panelId !== "paseo/agent") return null;
    const id = tab.params.agentId;
    return typeof id === "string" && id ? id : null;
  };

  for (const pane of state.panes) {
    if (pane.kind !== "main") continue;
    const candidate = readAgentId(pane.activeTabId);
    if (candidate) return candidate;
  }

  return null;
}

function formatCompactCount(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  topBar: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    gap: 6,
  },
  rowBetween: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
  },
  rowGap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    flexShrink: 1,
  },
  wrapRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
  },
  body: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 4,
  },
  section: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    gap: 8,
    marginVertical: 4,
  },
  flatSection: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 7,
  },
  ghostIconBtn: {
    paddingHorizontal: 5,
    paddingVertical: 4,
    borderRadius: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  sectionTitle: {
    fontWeight: "600",
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
  },
  pill: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  replyInput: {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 6,
    minHeight: 54,
    textAlignVertical: "top",
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  itemRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingVertical: 5,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  kpiGrid: {
    gap: 6,
  },
  kpiRow: {
    flexDirection: "row",
    gap: 6,
  },
  kpiChip: {
    flex: 1,
    borderRadius: 6,
    paddingHorizontal: 9,
    paddingVertical: 6,
    gap: 2,
    minWidth: 0,
  },
  questionOption: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 7,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  placeholderCard: {
    borderWidth: 1,
    borderStyle: "dashed",
    borderRadius: 8,
    padding: 10,
    gap: 7,
  },
  emptyCenter: {
    flex: 1,
    padding: 24,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
});

export interface CockpitBriefPanelFactoryDeps {
  client?: PluginClientContext;
  store: CockpitClientStore;
  rosterBus: RosterBus;
}

export function createCockpitBriefPanel({
  client,
  store,
  rosterBus,
}: CockpitBriefPanelFactoryDeps) {
  return function CockpitBriefPanel(props: PluginWorkspacePanelProps) {
    const { theme, host, workspaceId, tab, navigation } = props;
    const p = useMemo(() => buildCockpitPalette(theme), [theme]);
    const paseo = usePaseo();
    const toast = useToast();

    const settingsState = useSettings(cockpitPreferences);
    const preferences =
      settingsState.status === "ready" ? settingsState.values : defaultCockpitPreferences;

    const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
    const roster = useRosterSnapshot(rosterBus);

    const workspaceLayout = useWorkspaceLayout(workspaceId);
    const focusedAgentId = useWorkspaceLayout(workspaceId, selectFocusedAgentId);
    const strictlyFocusedAgentId = useWorkspaceLayout(workspaceId, selectStrictlyFocusedAgentId);
    const isPanelVisible = useWorkspaceLayout(workspaceId, (layoutState) => {
      if (layoutState.explorer.visible) {
        const explorerPane = layoutState.panes.find((pane) => pane.kind === "explorer");
        if (!explorerPane || explorerPane.activeTabId === tab.id) return true;
      }
      return layoutState.panes.some(
        (pane) => pane.kind === "main" && pane.activeTabId === tab.id,
      );
    });

    const getAgentBrief = useRpc(getAgentBriefRpc);
    const respondPermission = useRpc(respondPermissionRpc);
    const sendMessage = useRpc(sendMessageRpc);
    const updateReceipt = useRpc(updateReceiptRpc);
    const autoReadReceipt = useRpc(autoReadReceiptRpc);
    const stopAgent = useRpc(stopAgentRpc);
    const manageQueue = useRpc(manageQueueRpc);
    const stopBackgroundWork = useRpc(stopBackgroundWorkRpc);
    const generateSummary = useRpc(generateSummaryRpc);
    const probeCompanionRuntime = useRpc(companionRuntimeProbeRpc);
    const fetchCompanionStats = useRpc(companionSessionStatsRefreshRpc);

    const [lockedAgentId, setLockedAgentId] = useState<string | null>(null);
    const [briefRecord, setBriefRecord] = useState<{ data: AgentBrief; watchRevision: number } | null>(null);
    const brief = briefRecord?.data ?? null;
    const [loadingBrief, setLoadingBrief] = useState(false);

    // Explicit 4-state companion feature lifecycle (P1-9)
    type CompanionProbeStatus = "probing" | "enabled" | "disabled" | "probe_failed";
    const [sessionStatsStatus, setSessionStatsStatus] = useState<CompanionProbeStatus>("probing");
    const [fileActivityStatus, setFileActivityStatus] = useState<CompanionProbeStatus>("probing");
    const [companionStats, setCompanionStats] = useState<CompanionSessionStatsSummary | null>(null);
    const [sessionStatsError, setSessionStatsError] = useState<string | null>(null);

    // Isolate reply text & send behavior strictly per agentId
    const [replyDraftsByAgent, setReplyDraftsByAgent] = useState<
      Record<string, { text: string; behavior: CockpitTurnBehavior }>
    >({});
    const [sendingReply, setSendingReply] = useState(false);
    const [generatingAi, setGeneratingAi] = useState(false);
    const [showAgentPicker, setShowAgentPicker] = useState(false);
    // In-place queue editing state with monotonic request generation guard (P1-2 & P1-R2-3)
    const [editingQueue, setEditingQueue] = useState<{
      agentId: string;
      messageId: string;
      text: string;
      saving: boolean;
      gen: number;
    } | null>(null);
    // Standalone per-agent recovery tray synced from authoritative server brief & manageQueue responses (P0-R2-1)!
    const [queueRecoveryByAgent, setQueueRecoveryByAgent] = useState<
      Record<string, readonly QueueRecoveryItem[]>
    >({});
    const [queueNeedsRefreshByAgent, setQueueNeedsRefreshByAgent] = useState<Record<string, boolean>>({});
    const [resendingRecoveryId, setResendingRecoveryId] = useState<string | null>(null);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const collectorId = useId();
    const briefReqIdRef = useRef(0);
    const statsReqIdRef = useRef(0);
    const probeReqIdRef = useRef(0);
    const queueEditGenRef = useRef(0);
    const activeTargetIdRef = useRef<string | null>(null);

    useEffect(() => {
      store.setInstallationHostId(host.id);
      const unmountBrief = store.mountBriefPanel();
      const unclaimCollector = store.registerRosterCollectorCandidate(collectorId);
      return () => {
        unclaimCollector();
        unmountBrief();
      };
    }, [host.id, collectorId]);

    useEffect(() => {
      if (settingsState.status === "ready") {
        store.setPreferences(settingsState.values);
      }
    }, [settingsState]);

    useEffect(() => {
      const id = setInterval(() => setNowMs(Date.now()), 20_000);
      return () => clearInterval(id);
    }, []);

    // Re-usable Zeonest runtime probe — explicit failure ALWAYS degrades cleanly and bumps probe generation (P1-R2-5)!
    const runCompanionProbe = useCallback(() => {
      const reqId = ++probeReqIdRef.current;
      statsReqIdRef.current += 1;
      setSessionStatsStatus("probing");
      setFileActivityStatus("probing");
      setSessionStatsError(null);
      void probeCompanionRuntime({})
        .then((res) => {
          if (reqId !== probeReqIdRef.current) return;
          const set = new Set(res.enabledIds);
          setSessionStatsStatus(set.has(COMPANION_SESSION_STATS_ID) ? "enabled" : "disabled");
          setFileActivityStatus(set.has(COMPANION_FILE_ACTIVITY_ID) ? "enabled" : "disabled");
        })
        .catch(() => {
          if (reqId !== probeReqIdRef.current) return;
          setSessionStatsStatus("probe_failed");
          setFileActivityStatus("probe_failed");
          setCompanionStats(null);
        });
    }, [probeCompanionRuntime]);

    useEffect(() => {
      runCompanionProbe();
      return () => {
        probeReqIdRef.current += 1;
      };
    }, [runCompanionProbe]);

    const triage = useMemo(
      () =>
        buildCockpitTriage({
          agents: roster.agents,
          workspaces: roster.workspaces,
          projects: roster.projects,
          ledgers: state.watch.ledgers,
          preferences,
          now: nowMs,
          filter: {
            query: "",
            projectKey: "all",
            workspaceId: "all",
            provider: "all",
            bucket: "all",
            showBackground: true,
            showSnoozed: true,
          },
        }),
      [roster, state.watch.ledgers, preferences, nowMs],
    );

    const workspaceAgents = useMemo(
      () =>
        roster.agents
          .filter((a) => a.workspaceId === workspaceId && !a.background)
          .sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt)),
      [roster.agents, workspaceId],
    );

    const resolvedAgentId = useMemo(() => {
      if (lockedAgentId && triage.allNodesById.has(lockedAgentId)) return lockedAgentId;
      if (focusedAgentId && triage.allNodesById.has(focusedAgentId)) return focusedAgentId;
      return workspaceAgents[0]?.id ?? null;
    }, [lockedAgentId, focusedAgentId, triage.allNodesById, workspaceAgents]);

    const node: TriagedAgentNode | null = resolvedAgentId
      ? triage.allNodesById.get(resolvedAgentId) ?? null
      : null;

    activeTargetIdRef.current = resolvedAgentId;

    const currentReplyDraft = resolvedAgentId
      ? replyDraftsByAgent[resolvedAgentId] ?? { text: "", behavior: "queue" as CockpitTurnBehavior }
      : { text: "", behavior: "queue" as CockpitTurnBehavior };
    const replyText = currentReplyDraft.text;
    const replyBehavior = currentReplyDraft.behavior;

    const setReplyTextForCurrent = (nextText: string) => {
      if (!resolvedAgentId) return;
      setReplyDraftsByAgent((prev) => ({
        ...prev,
        [resolvedAgentId]: {
          text: nextText,
          behavior: prev[resolvedAgentId]?.behavior ?? "queue",
        },
      }));
    };

    const setReplyBehaviorForCurrent = (nextBehavior: CockpitTurnBehavior) => {
      if (!resolvedAgentId) return;
      setReplyDraftsByAgent((prev) => ({
        ...prev,
        [resolvedAgentId]: {
          text: prev[resolvedAgentId]?.text ?? "",
          behavior: nextBehavior,
        },
      }));
    };

    const { setTitle } = tab;
    useEffect(() => {
      const name = node?.agent.title?.trim();
      setTitle(name ? `简报 · ${name}` : null);
    }, [node?.agent.title, setTitle]);

    const fetchBrief = useCallback(
      async (agentId: string, forceRefresh = false): Promise<boolean> => {
        if (activeTargetIdRef.current !== agentId) return false;
        const reqId = ++briefReqIdRef.current;
        const watchRevAtStart = store.getState().watch.revision;
        setLoadingBrief(true);
        try {
          const data = await getAgentBrief({ agentId, forceRefresh });
          if (reqId !== briefReqIdRef.current || activeTargetIdRef.current !== agentId) {
            return false;
          }
          setBriefRecord({ data, watchRevision: watchRevAtStart });
          if (Array.isArray(data.queueRecoveryItems)) {
            setQueueRecoveryByAgent((prev) => {
              const existingById = new Map((prev[agentId] ?? []).map((item) => [item.id, item]));
              return {
                ...prev,
                [agentId]: data.queueRecoveryItems.map((serverItem) => {
                  const local = existingById.get(serverItem.id);
                  // Never downgrade a locally observed "uncertain" resend back to "unrecovered"!
                  if (local && local.status === "uncertain" && serverItem.status === "unrecovered") {
                    return local;
                  }
                  return serverItem;
                }),
              };
            });
          }
          setQueueNeedsRefreshByAgent((prev) =>
            prev[agentId] ? { ...prev, [agentId]: false } : prev,
          );
          return true;
        } catch {
          // keep previous valid view cleanly, report false so callers know queue IDs are NOT refreshed (P1-4)!
          return false;
        } finally {
          if (reqId === briefReqIdRef.current) setLoadingBrief(false);
        }
      },
      [getAgentBrief],
    );

    const refreshCompanionSessionStats = useCallback(
      async (agentId: string) => {
        if (sessionStatsStatus !== "enabled" || activeTargetIdRef.current !== agentId) return;
        const reqId = ++statsReqIdRef.current;
        const probeGen = probeReqIdRef.current;
        setSessionStatsError(null);
        try {
          const snap = await fetchCompanionStats({ agentId });
          if (
            reqId !== statsReqIdRef.current ||
            probeGen !== probeReqIdRef.current ||
            activeTargetIdRef.current !== agentId
          ) {
            return;
          }
          if (snap.status === "error") {
            setCompanionStats(null);
            setSessionStatsError("「会话洞察」返回异常状态，请点击刷新重试。");
          } else {
            setCompanionStats(snap);
            setSessionStatsError(null);
          }
        } catch (err) {
          if (
            reqId !== statsReqIdRef.current ||
            probeGen !== probeReqIdRef.current ||
            activeTargetIdRef.current !== agentId
          ) {
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          if (/未启用|已停止|not enabled|not found|unknown/i.test(msg)) {
            setSessionStatsStatus("disabled");
            setCompanionStats(null);
            setSessionStatsError(null);
          } else {
            setCompanionStats(null);
            setSessionStatsError(`读取会话洞察失败：${msg}`);
          }
        }
      },
      [sessionStatsStatus, fetchCompanionStats],
    );

    useEffect(() => {
      setBriefRecord((prev) => (prev && prev.data.agentId === resolvedAgentId ? prev : null));
      setCompanionStats((prev) => (prev && prev.agentId === resolvedAgentId ? prev : null));
      setSessionStatsError(null);
      setEditingQueue((prev) => (prev && prev.agentId === resolvedAgentId ? prev : null));
      if (!resolvedAgentId) return;
      void fetchBrief(resolvedAgentId, false);
    }, [resolvedAgentId, state.watch.revision, fetchBrief]);

    useEffect(() => {
      if (!resolvedAgentId || sessionStatsStatus !== "enabled") {
        setCompanionStats(null);
        setSessionStatsError(null);
        return;
      }
      void refreshCompanionSessionStats(resolvedAgentId);
    }, [resolvedAgentId, sessionStatsStatus, state.watch.revision, refreshCompanionSessionStats]);

    // Conditional auto-read ONLY when panel is visible, unlocked, target equals STRICTLY focused main pane, idle & NOT waiting on subtasks
    const canAutoRead =
      isPanelVisible &&
      lockedAgentId === null &&
      strictlyFocusedAgentId !== null &&
      node !== null &&
      node.agent.id === strictlyFocusedAgentId &&
      node.agent.hostId === host.id &&
      node.ledger.activeTurn === null &&
      !node.waitingOnChildren &&
      node.runningSubtaskCount === 0;

    useEffect(() => {
      if (!preferences.autoMarkReadOnFocus || !canAutoRead || !node) return;
      if (node.bucket !== "review" && !node.isUnread) return;
      if (node.receipt.keepUnread) return;
      const targetId = node.agent.id;
      const expectedUnreadVersion = node.receipt.unreadVersion;
      const expectedTurnId = node.ledger.latestTurnId;

      const timer = setTimeout(() => {
        if (activeTargetIdRef.current !== targetId) return;
        void autoReadReceipt({
          agentId: targetId,
          expectedUnreadVersion,
          expectedTurnId,
        }).catch(() => {});
      }, preferences.autoReadDelayMs);
      return () => clearTimeout(timer);
    }, [
      preferences.autoMarkReadOnFocus,
      preferences.autoReadDelayMs,
      canAutoRead,
      node?.agent.id,
      node?.bucket,
      node?.isUnread,
      node?.receipt.keepUnread,
      node?.receipt.unreadVersion,
      node?.ledger.latestTurnId,
      state.watchReconnectSeq,
      autoReadReceipt,
    ]);

    const handlePermissionAction = async (
      perm: PendingPermissionItem,
      behavior: "allow" | "deny",
      selectedActionId?: string,
      updatedInput?: Record<string, unknown>,
      message?: string,
    ) => {
      if (!node) return;
      const targetId = node.agent.id;
      try {
        const res = await respondPermission({
          agentId: targetId,
          requestId: perm.id,
          behavior,
          selectedActionId,
          updatedInput,
          message,
        });
        toast.show(
          res.status === "already_resolved" ? "该请求已处理完成" : "已提交决策，等待宿主确认",
          { variant: "info" },
        );
        void fetchBrief(targetId, true);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

    const handleSendReply = async (textOverride?: string, behaviorOverride?: CockpitTurnBehavior) => {
      if (!node || sendingReply) return;
      const targetId = node.agent.id;
      const text = (textOverride ?? replyText).trim();
      if (!text) return;
      setSendingReply(true);
      try {
        await sendMessage({
          agentId: targetId,
          text,
          activeTurnBehavior: behaviorOverride ?? replyBehavior,
        });
        if (!textOverride) {
          setReplyDraftsByAgent((prev) => ({
            ...prev,
            [targetId]: { text: "", behavior: prev[targetId]?.behavior ?? "queue" },
          }));
        }
        toast.show("已发送回复", { variant: "success" });
        void fetchBrief(targetId, false);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setSendingReply(false);
      }
    };

    const handleGenerateAi = async () => {
      if (!node || generatingAi) return;
      setGeneratingAi(true);
      try {
        await generateSummary({ agentId: node.agent.id });
        toast.show("已生成本轮 AI 一句话小结", { variant: "success" });
        void fetchBrief(node.agent.id, false);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setGeneratingAi(false);
      }
    };

    const handlePatchReceipt = async (patch: Parameters<typeof updateReceipt>[0]) => {
      try {
        await updateReceipt(patch);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

    const handleSaveQueueEdit = async () => {
      if (!node || !editingQueue || editingQueue.saving) return;
      // Only check non-blank via trim(); send the EXACT un-trimmed verbatim text (P0-3)!
      if (editingQueue.text.trim().length === 0) {
        toast.show("排队消息内容不能为空", { variant: "warning" });
        return;
      }
      const targetAgentId = node.agent.id;
      const targetMessageId = editingQueue.messageId;
      const submittedText = editingQueue.text;
      const editGen = ++queueEditGenRef.current;

      setEditingQueue((prev) =>
        prev && prev.agentId === targetAgentId && prev.messageId === targetMessageId
          ? { ...prev, saving: true, gen: editGen }
          : prev,
      );
      const isSameEdit = (
        prev: { agentId: string; messageId: string; text: string; saving: boolean; gen: number } | null,
      ): prev is { agentId: string; messageId: string; text: string; saving: boolean; gen: number } =>
        Boolean(
          prev &&
            prev.agentId === targetAgentId &&
            prev.messageId === targetMessageId &&
            prev.gen === editGen,
        );

      try {
        const res = await manageQueue({
          action: "edit",
          agentId: targetAgentId,
          messageId: targetMessageId,
          text: submittedText,
        });
        // Merge returned server recovery items into standalone tray (server also persists them across RPC timeouts!)
        if (res.recoveryItems && res.recoveryItems.length > 0) {
          setQueueRecoveryByAgent((prev) => {
            const existing = prev[targetAgentId] ?? [];
            const seen = new Set(existing.map((i) => i.id));
            const merged = [...existing];
            for (const item of res.recoveryItems!) {
              if (!seen.has(item.id)) {
                merged.push(item);
                seen.add(item.id);
              }
            }
            return { ...prev, [targetAgentId]: merged };
          });
        }

        if (!res.ok) {
          if (res.reason === "already_dispatching") {
            toast.show("该消息已开始分发，无法修改", { variant: "warning" });
          } else if (res.reason === "not_found") {
            toast.show("该排队消息已不存在", { variant: "warning" });
          } else if (res.reason === "not_editable") {
            toast.show(res.detail || "该排队消息或后续队列项不支持无损编辑", { variant: "warning" });
          } else if (res.reason === "partial_requeue_failed" || res.reason === "uncertain_state") {
            toast.error(res.detail || "队列恢复存在未完成或状态未知条目，已保留至下方「待恢复排队消息」区");
          } else {
            toast.error(res.detail || "修改排队消息失败");
          }
          const refreshed = await fetchBrief(targetAgentId, false);
          if (!refreshed && (res.reason === "partial_requeue_failed" || res.reason === "uncertain_state")) {
            setQueueNeedsRefreshByAgent((prev) => ({ ...prev, [targetAgentId]: true }));
          }
          setEditingQueue((prev) =>
            isSameEdit(prev)
              ? res.recoveryItems && res.recoveryItems.length > 0
                ? null
                : { ...prev, saving: false }
              : prev,
          );
        } else {
          if (res.orderPreserved === false) {
            toast.show(res.detail || "已更新排队消息，但并发变动导致无法保证严格原序", {
              variant: "warning",
            });
          } else {
            toast.show(res.detail || "已更新排队消息（保留原队列顺序）", { variant: "success" });
          }
          // Wait for authoritative refreshed queue IDs; if refresh fails/superseded, lock stale queue until refreshed (P1-4)!
          const refreshed = await fetchBrief(targetAgentId, false);
          if (!refreshed) {
            setQueueNeedsRefreshByAgent((prev) => ({ ...prev, [targetAgentId]: true }));
          }
          setEditingQueue((prev) => (isSameEdit(prev) ? null : prev));
        }
      } catch (err) {
        // Outer RPC timeout/disconnect: lock stale queue & trigger brief refresh so server-retained recoveryItems sync!
        toast.error(err instanceof Error ? err.message : String(err));
        setQueueNeedsRefreshByAgent((prev) => ({ ...prev, [targetAgentId]: true }));
        setEditingQueue((prev) => (isSameEdit(prev) ? null : prev));
        void fetchBrief(targetAgentId, false);
      }
    };

    const handleResendRecoveryItem = async (
      agentId: string,
      item: QueueRecoveryItem,
    ) => {
      if (resendingRecoveryId) return;
      setResendingRecoveryId(item.id);
      try {
        // Resend via server-held verbatim recovery item (ZERO .trim() mutation, P1-1!)
        const res = await manageQueue({
          action: "resend_recovery",
          agentId,
          recoveryId: item.id,
        });
        if (res.recoveryItems) {
          setQueueRecoveryByAgent((prev) => ({ ...prev, [agentId]: res.recoveryItems! }));
        } else if (res.ok) {
          setQueueRecoveryByAgent((prev) => ({
            ...prev,
            [agentId]: (prev[agentId] ?? []).filter((entry) => entry.id !== item.id),
          }));
        }
        if (res.ok) {
          toast.show("已按原文重新入队", { variant: "success" });
        } else {
          toast.error(res.detail || "重新入队响应异常，已转为状态未知，请先核对队列或对话");
        }
        void fetchBrief(agentId, false);
      } catch (err) {
        // Transport error during manual resend -> flip item to "uncertain" so user is NEVER told it's safe to resend (P1-2)!
        const errMsg = err instanceof Error ? err.message : String(err);
        toast.error(errMsg);
        setQueueRecoveryByAgent((prev) => ({
          ...prev,
          [agentId]: (prev[agentId] ?? []).map((entry) =>
            entry.id === item.id
              ? {
                  ...entry,
                  status: "uncertain" as const,
                  reason: `手动重发响应异常（可能已送达或分发），请先核对队列或对话再决定是否重发：${errMsg}`,
                }
              : entry,
          ),
        }));
        void fetchBrief(agentId, false);
      } finally {
        setResendingRecoveryId(null);
      }
    };

    const handleDismissRecoveryItem = async (agentId: string, recoveryId: string) => {
      try {
        const res = await manageQueue({
          action: "dismiss_recovery",
          agentId,
          recoveryId,
        });
        if (res.recoveryItems) {
          setQueueRecoveryByAgent((prev) => ({ ...prev, [agentId]: res.recoveryItems! }));
          return;
        }
      } catch {
        // Remove locally if already gone on server
      }
      setQueueRecoveryByAgent((prev) => ({
        ...prev,
        [agentId]: (prev[agentId] ?? []).filter((entry) => entry.id !== recoveryId),
      }));
    };

    const handleDetachChild = async (childId: string) => {
      try {
        await paseo.agents.ref(childId).detach();
        toast.show("子 Agent 已独立", { variant: "success" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

    const handleOpenFileActivity = () => {
      if (!node) return;
      try {
        workspaceLayout.open(
          { panelId: FILE_ACTIVITY_AGENT_PANEL_ID, params: { agentId: node.agent.id } },
          { placement: { type: "explorer" }, intent: "reveal" },
        );
        setFileActivityStatus("enabled");
      } catch {
        setFileActivityStatus("disabled");
        toast.show("「文件活动」当前未启用，可在 Zeonest 功能集中开启", { variant: "info" });
      }
    };

    const handleOpenSessionStats = () => {
      if (!node) return;
      try {
        workspaceLayout.open(
          { panelId: SESSION_STATS_PANEL_ID, params: { agentId: node.agent.id } },
          { placement: { type: "explorer" }, intent: "reveal" },
        );
      } catch {
        setSessionStatsStatus("disabled");
        toast.show("「会话洞察」当前未启用，可在 Zeonest 功能集中开启", { variant: "info" });
      }
    };

    const hasAuthoritativeWatchLedger =
      node !== null && Object.prototype.hasOwnProperty.call(state.watch.ledgers, node.agent.id);
    const watchLedger = node?.ledger ?? null;
    const watchTurnId = watchLedger?.latestTurnId ?? null;
    const briefTurnMatchesWatch =
      brief !== null &&
      node !== null &&
      brief.agentId === node.agent.id &&
      (watchLedger?.activeTurn === null || brief.ledger.activeTurn?.turnId === watchLedger?.activeTurn?.turnId) &&
      (watchTurnId === null || brief.ledger.latestTurnId === watchTurnId);
    const validBrief = briefTurnMatchesWatch ? brief : null;
    const watchSupersedesBriefLedger =
      hasAuthoritativeWatchLedger &&
      briefRecord !== null &&
      state.watch.revision > briefRecord.watchRevision;

    const pendingPermissions = watchSupersedesBriefLedger
      ? (watchLedger?.pendingPermissions ?? [])
      : watchLedger && watchLedger.pendingPermissions.length > 0
        ? watchLedger.pendingPermissions
        : validBrief?.ledger.pendingPermissions ?? [];
    const candidateSummary = watchSupersedesBriefLedger
      ? (watchLedger?.deterministicSummary ?? null)
      : (watchLedger?.deterministicSummary ?? validBrief?.ledger.deterministicSummary ?? null);
    const activeTurnId = watchLedger?.activeTurn?.turnId ?? null;
    const summary =
      candidateSummary &&
      watchLedger?.activeTurn === null &&
      (watchTurnId === null || candidateSummary.turnId === watchTurnId)
        ? candidateSummary
        : candidateSummary && activeTurnId !== null && candidateSummary.turnId === activeTurnId
          ? candidateSummary
          : null;
    const candidateAi = watchSupersedesBriefLedger
      ? (watchLedger?.aiSummary ?? null)
      : (watchLedger?.aiSummary ?? validBrief?.ledger.aiSummary ?? null);
    const aiSummary =
      candidateAi &&
      watchLedger?.activeTurn === null &&
      (watchTurnId === null || candidateAi.turnId === watchTurnId)
        ? candidateAi
        : null;
    const activeLedger = watchLedger ?? validBrief?.ledger ?? null;
    const workspace = node?.workspace ?? roster.workspaces.find((w) => w.id === workspaceId) ?? null;

    const collectorElement =
      state.rosterCollectorOwnerId === collectorId ? (
        <SingleHostRosterCollector hostId={host.id} bus={rosterBus} />
      ) : null;

    if (!node) {
      return (
        <View style={[styles.emptyCenter, { backgroundColor: p.surface0 }]} testID="cockpit-brief-empty">
          {collectorElement}
          <Icon name="Radar" size={22} color={p.fgMuted} />
          <Text style={{ color: p.fg, fontSize: p.fontBase, fontWeight: "600" }}>
            当前工作区暂无活跃 Agent
          </Text>
          <Text style={{ color: p.fgMuted, fontSize: p.fontSm, textAlign: "center" }}>
            在工作区打开或新建一个会话后，决策简报将自动跟随展示待审批项、最新产出与队列状态。
          </Text>
        </View>
      );
    }

    const tone = bucketToneColor(node.bucket, p);
    const agentTitle = node.agent.title?.trim() || `${node.agent.provider} · ${node.agent.id.slice(0, 8)}`;
    const isDecisionBlocked = pendingPermissions.length > 0 || node.bucket === "decision";
    const snoozeInfo = node.isSnoozed ? formatSnoozeRemainingZh(node.receipt.snoozedUntil, nowMs) : null;

    const unavailableCompanions: string[] = [];
    if (fileActivityStatus === "disabled") unavailableCompanions.push("文件活动");
    if (sessionStatsStatus === "disabled") unavailableCompanions.push("会话洞察");
    const hasProbeFailed =
      fileActivityStatus === "probe_failed" || sessionStatsStatus === "probe_failed";
    // Render-time agentId + ready guard so switching agents NEVER flashes previous agent's stats (P1-9)!
    const visibleCompanionStats =
      companionStats &&
      companionStats.agentId === node.agent.id &&
      companionStats.status === "ready"
        ? companionStats
        : null;

    const wsDisplayTitle = workspace?.title || workspace?.name || null;
    const cleanProjectLabel =
      node.projectDisplayName &&
      node.projectDisplayName !== PROJECTLESS_GROUP_LABEL &&
      (!wsDisplayTitle ||
        node.projectDisplayName.trim().toLowerCase() !== wsDisplayTitle.trim().toLowerCase())
        ? node.projectDisplayName
        : null;
    const hasHeaderDiff = Boolean(
      workspace?.diffStat && (workspace.diffStat.additions > 0 || workspace.diffStat.deletions > 0),
    );

    return (
      <View style={[styles.root, { backgroundColor: p.surface0 }]} testID="cockpit-brief-panel">
        {/* Compact Refined Header: Agent Switcher + Ghost Icon Toolbar + Quiet Single-Line Meta */}
        <View style={[styles.topBar, { borderBottomColor: p.hairline, backgroundColor: p.surface0 }]}>
          <View style={styles.rowBetween}>
            <Pressable
              onPress={() => setShowAgentPicker((v) => !v)}
              style={styles.rowGap}
            >
              <View style={[styles.dot, { backgroundColor: tone }]} />
              <ProviderIcon
                provider={node.agent.provider}
                hostId={host.id}
                size={13}
                color={p.fgMuted}
              />
              <Text numberOfLines={1} style={{ color: p.fg, fontSize: p.fontBase, fontWeight: "600", flexShrink: 1 }}>
                {agentTitle}
              </Text>
              {workspaceAgents.length > 1 ? (
                <Icon name="ChevronDown" size={12} color={p.fgMuted} />
              ) : null}
            </Pressable>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
              {lockedAgentId ? (
                <Pressable
                  onPress={() => setLockedAgentId(null)}
                  style={[styles.pill, { borderColor: p.accentBorder, backgroundColor: p.accentSoft }]}
                >
                  <Text style={{ color: p.accent, fontSize: p.fontSm, fontWeight: "600" }}>跟随</Text>
                </Pressable>
              ) : null}

              {node.agent.status === "running" ? (
                <Pressable
                  accessibilityLabel="中断"
                  onPress={async () => {
                    try {
                      await stopAgent({ agentId: node.agent.id });
                      toast.show("已发送中断信号", { variant: "info" });
                    } catch (err) {
                      toast.error(err instanceof Error ? err.message : String(err));
                    }
                  }}
                  style={[styles.ghostIconBtn, { backgroundColor: p.dangerSoft }]}
                >
                  <Icon name="Square" size={11} color={p.danger} />
                  <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>中断</Text>
                </Pressable>
              ) : null}

              <Pressable
                accessibilityLabel={node.isUnread ? "标已读" : "保持未读"}
                onPress={() =>
                  void handlePatchReceipt(
                    node.isUnread
                      ? { agentId: node.agent.id, markRead: true }
                      : { agentId: node.agent.id, keepUnread: true },
                  )
                }
                style={[
                  styles.ghostIconBtn,
                  node.isUnread ? { backgroundColor: p.accentSoft } : undefined,
                ]}
              >
                <Icon
                  name={node.isUnread ? "Check" : "EyeOff"}
                  size={13}
                  color={node.isUnread ? p.accent : p.fgMuted}
                />
              </Pressable>

              <Pressable
                accessibilityLabel={node.receipt.pinned ? "取消置顶" : "置顶"}
                onPress={() =>
                  void handlePatchReceipt({
                    agentId: node.agent.id,
                    pinned: !node.receipt.pinned,
                  })
                }
                style={[
                  styles.ghostIconBtn,
                  node.receipt.pinned ? { backgroundColor: p.warningSoft } : undefined,
                ]}
              >
                <Icon
                  name="Pin"
                  size={13}
                  color={node.receipt.pinned ? p.warning : p.fgMuted}
                />
              </Pressable>

              <Pressable
                accessibilityLabel="改名"
                onPress={() =>
                  store.openModal({
                    owner: "brief",
                    kind: "rename",
                    agentId: node.agent.id,
                    agentTitle: node.agent.title ?? "",
                  })
                }
                style={styles.ghostIconBtn}
              >
                <Icon name="Pencil" size={12} color={p.fgMuted} />
              </Pressable>

              <Pressable
                accessibilityLabel="归档"
                onPress={() =>
                  store.openModal({
                    owner: "brief",
                    kind: "archive-agent",
                    agentId: node.agent.id,
                    agentTitle,
                  })
                }
                style={styles.ghostIconBtn}
              >
                <Icon name="Archive" size={12} color={p.fgMuted} />
              </Pressable>

              <Pressable
                accessibilityLabel="刷新简报"
                onPress={() => {
                  void fetchBrief(node.agent.id, true);
                  runCompanionProbe();
                }}
                style={styles.ghostIconBtn}
              >
                <Icon name="RefreshCw" size={12} color={loadingBrief ? p.accent : p.fgMuted} />
              </Pressable>
            </View>
          </View>

          {/* Quiet Single-Line Workspace Metadata (Deduplicated Workspace/Project + Branch + Compact Diff) */}
          <View style={styles.wrapRow}>
            {wsDisplayTitle ? (
              <Text numberOfLines={1} style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                {wsDisplayTitle}
              </Text>
            ) : null}
            {wsDisplayTitle && cleanProjectLabel ? (
              <Text style={{ color: p.fgSubtle, fontSize: p.fontSm }}>·</Text>
            ) : null}
            {cleanProjectLabel ? (
              <Text numberOfLines={1} style={{ color: p.fgSubtle, fontSize: p.fontSm }}>
                {cleanProjectLabel}
              </Text>
            ) : null}
            {(wsDisplayTitle || cleanProjectLabel) && workspace?.branch ? (
              <Text style={{ color: p.fgSubtle, fontSize: p.fontSm }}>·</Text>
            ) : null}
            {workspace?.branch ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                <Icon name="GitBranch" size={10} color={p.info} />
                <Text style={{ color: p.info, fontSize: p.fontSm, fontWeight: "500" }}>
                  {workspace.branch}
                </Text>
              </View>
            ) : null}
            {hasHeaderDiff && workspace?.diffStat ? (
              <>
                <Text style={{ color: p.fgSubtle, fontSize: p.fontSm }}>·</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                  {workspace.diffStat.additions > 0 ? (
                    <Text style={{ color: p.success, fontSize: p.fontSm, fontWeight: "600" }}>
                      +{formatCompactCount(workspace.diffStat.additions)}
                    </Text>
                  ) : null}
                  {workspace.diffStat.deletions > 0 ? (
                    <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>
                      -{formatCompactCount(workspace.diffStat.deletions)}
                    </Text>
                  ) : null}
                </View>
              </>
            ) : null}
          </View>

          {showAgentPicker && workspaceAgents.length > 1 ? (
            <View style={styles.wrapRow}>
              {workspaceAgents.map((a) => {
                const selected = a.id === node.agent.id;
                return (
                  <Pressable
                    key={a.id}
                    onPress={() => {
                      setLockedAgentId(a.id === focusedAgentId ? null : a.id);
                      setShowAgentPicker(false);
                    }}
                    style={[
                      styles.pill,
                      {
                        borderColor: selected ? p.accentBorder : p.hairline,
                        backgroundColor: selected ? p.accentSoft : p.surface1,
                      },
                    ]}
                  >
                    <Text numberOfLines={1} style={{ color: selected ? p.accent : p.fg, fontSize: p.fontSm }}>
                      {a.title?.trim() || a.id.slice(0, 8)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </View>

        <ScrollView style={{ flex: 1 }}>
          <View style={styles.body}>
            {/* 1. Pending Permissions (strictly single-item + in-place structured ask_question!) */}
            {pendingPermissions.length > 0 ? (
              <View
                style={[
                  styles.section,
                  { borderColor: p.warningBorder, backgroundColor: p.warningSoft },
                ]}
              >
                <View style={styles.rowBetween}>
                  <View style={styles.rowGap}>
                    <Icon name="ShieldAlert" size={14} color={p.warning} />
                    <Text style={[styles.sectionTitle, { color: p.warning, fontSize: p.fontBase }]}>
                      待决策请求（{pendingPermissions.length}）
                    </Text>
                  </View>
                  <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>逐条确认</Text>
                </View>

                {pendingPermissions.map((perm) => (
                  <PermissionDecisionCard
                    key={`${node.agent.id}:${perm.id}`}
                    agentId={node.agent.id}
                    perm={perm}
                    palette={p}
                    onAction={(behavior, actionId, updatedInput, message) =>
                      void handlePermissionAction(perm, behavior, actionId, updatedInput, message)
                    }
                    onOpenNative={() => {
                      navigation?.openAgent({
                        agentId: node.agent.id,
                        serverId: host.id,
                      });
                    }}
                  />
                ))}
              </View>
            ) : null}

            {/* 2. Stuck / Error Alert */}
            {node.stuckReason || activeLedger?.lastError ? (
              <View
                style={[
                  styles.section,
                  { borderColor: p.dangerBorder, backgroundColor: p.dangerSoft },
                ]}
              >
                <View style={styles.rowBetween}>
                  <View style={styles.rowGap}>
                    <Icon name="AlertTriangle" size={14} color={p.danger} />
                    <Text style={[styles.sectionTitle, { color: p.danger, fontSize: p.fontBase }]}>
                      {node.stuckReason ? "疑似卡滞告警" : "最近报错"}
                    </Text>
                  </View>
                  {node.stuckReason && activeLedger?.activeTurn?.turnId ? (
                    <Pressable
                      onPress={() =>
                        void handlePatchReceipt({
                          agentId: node.agent.id,
                          dismissStuckTurnId: activeLedger.activeTurn?.turnId ?? null,
                        })
                      }
                      style={[styles.pill, { borderColor: p.border, backgroundColor: p.surface0 }]}
                    >
                      <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>忽略本轮</Text>
                    </Pressable>
                  ) : null}
                </View>
                <Text style={{ color: p.fg, fontSize: p.fontSm, lineHeight: 18 }}>
                  {activeLedger?.lastError || node.headline}
                </Text>
              </View>
            ) : null}

            {/* 3. Latest Turn Output & Optional AI One-Liner (Flat hairline section) */}
            <View style={[styles.flatSection, { borderBottomColor: p.hairline }]}>
              <View style={styles.rowBetween}>
                <View style={styles.rowGap}>
                  <Icon name="FileText" size={13} color={p.accent} />
                  <Text style={[styles.sectionTitle, { color: p.fg, fontSize: p.fontBase }]}>
                    最新产出与复盘
                  </Text>
                </View>
                <Pressable
                  disabled={generatingAi || validBrief?.aiSummaryInFlight}
                  onPress={() => void handleGenerateAi()}
                  style={[
                    styles.ghostIconBtn,
                    {
                      backgroundColor: p.accentSoft,
                      paddingHorizontal: 8,
                      opacity: generatingAi || validBrief?.aiSummaryInFlight ? 0.5 : 1,
                    },
                  ]}
                >
                  <Icon name="Sparkles" size={11} color={p.accent} />
                  <Text style={{ color: p.accent, fontSize: p.fontSm, fontWeight: "600" }}>
                    {generatingAi || validBrief?.aiSummaryInFlight ? "生成中…" : "AI 复盘本轮"}
                  </Text>
                </Pressable>
              </View>

              {aiSummary ? (
                <View
                  style={{
                    borderWidth: 1,
                    borderColor: p.accentBorder,
                    borderRadius: 6,
                    padding: 8,
                    backgroundColor: p.surface0,
                    gap: 5,
                  }}
                >
                  <Text style={{ color: p.fg, fontSize: p.fontSm, fontWeight: "600" }}>
                    进展：{aiSummary.progress}
                  </Text>
                  <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                    下一步：{aiSummary.nextStep}
                  </Text>
                  {aiSummary.suggestedReplies.length > 0 ? (
                    <View style={styles.wrapRow}>
                      {aiSummary.suggestedReplies.map((suggestion, idx) => (
                        <Pressable
                          key={idx}
                          onPress={() => void handleSendReply(suggestion, "queue")}
                          style={[
                            styles.pill,
                            { borderColor: p.accentBorder, backgroundColor: p.accentSoft },
                          ]}
                        >
                          <Text style={{ color: p.accent, fontSize: p.fontSm }}>
                            ↳ {suggestion}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  ) : null}
                </View>
              ) : null}

              {summary ? (
                <Text style={{ color: p.fg, fontSize: p.fontSm, lineHeight: 18 }}>
                  {summary.latestReplyExcerpt || "（本轮尚无助手正文输出）"}
                </Text>
              ) : (
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                  暂无最新轮次摘录，点击右上刷新获取。
                </Text>
              )}
            </View>

            {/* 4. Quick Reply Composer */}
            <View style={[styles.section, { borderColor: p.border, backgroundColor: p.surface1 }]}>
              <View style={styles.rowBetween}>
                <Text style={[styles.sectionTitle, { color: p.fg, fontSize: p.fontBase }]}>
                  快捷回复
                </Text>
                <View style={styles.rowGap}>
                  {REPLY_BEHAVIORS.map((b) => {
                    const active = replyBehavior === b.value;
                    return (
                      <Pressable
                        key={b.value}
                        onPress={() => setReplyBehaviorForCurrent(b.value)}
                        style={[
                          styles.pill,
                          {
                            borderColor: active ? p.accent : p.border,
                            backgroundColor: active ? p.accent : p.surface0,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: active ? p.accentFg : p.fgMuted,
                            fontSize: p.fontSm,
                            fontWeight: active ? "600" : "400",
                          }}
                        >
                          {b.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
              <TextInput
                value={replyText}
                onChangeText={setReplyTextForCurrent}
                multiline
                editable={!sendingReply}
                placeholder="发送后续指令给当前会话…"
                placeholderTextColor={p.fgMuted}
                style={[
                  styles.replyInput,
                  {
                    borderColor: p.border,
                    backgroundColor: p.surface0,
                    color: p.fg,
                    fontSize: p.fontSm,
                  },
                ]}
              />
              <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                <Pressable
                  disabled={!replyText.trim() || sendingReply}
                  onPress={() => void handleSendReply()}
                  style={[
                    styles.actionBtn,
                    {
                      borderColor: p.accent,
                      backgroundColor: p.accent,
                      opacity: !replyText.trim() || sendingReply ? 0.45 : 1,
                    },
                  ]}
                >
                  <Icon name="Send" size={11} color={p.accentFg} />
                  <Text style={{ color: p.accentFg, fontSize: p.fontSm, fontWeight: "600" }}>
                    {sendingReply ? "发送中…" : "发送"}
                  </Text>
                </Pressable>
              </View>
            </View>

            {/* 5. Companion Session Stats & File Activity (Balanced 2x2 grid + sleek single-line File Activity, no duplicate diffStat!) */}
            {sessionStatsStatus === "enabled" ? (
              <View
                style={[styles.flatSection, { borderBottomColor: p.hairline }]}
                testID="cockpit-companion-session-stats"
              >
                <View style={styles.rowBetween}>
                  <View style={styles.rowGap}>
                    <Icon name="Gauge" size={13} color={p.info} />
                    <Text style={[styles.sectionTitle, { color: p.fg, fontSize: p.fontBase }]}>
                      会话洞察（联动）
                    </Text>
                  </View>
                  <Pressable
                    onPress={handleOpenSessionStats}
                    style={[styles.ghostIconBtn, { backgroundColor: p.infoSoft, paddingHorizontal: 8 }]}
                  >
                    <Text style={{ color: p.info, fontSize: p.fontSm, fontWeight: "600" }}>
                      打开洞察
                    </Text>
                  </Pressable>
                </View>

                {sessionStatsError ? (
                  <View style={styles.rowBetween}>
                    <Text style={{ color: p.danger, fontSize: p.fontSm, flex: 1 }}>
                      {sessionStatsError}
                    </Text>
                    <Pressable
                      onPress={() => void refreshCompanionSessionStats(node.agent.id)}
                      style={[styles.pill, { borderColor: p.hairline, backgroundColor: p.surface1 }]}
                    >
                      <Text style={{ color: p.accent, fontSize: p.fontSm }}>重试</Text>
                    </Pressable>
                  </View>
                ) : visibleCompanionStats ? (
                  <View style={styles.kpiGrid}>
                    <View style={styles.kpiRow}>
                      <View style={[styles.kpiChip, { backgroundColor: p.surface1 }]}>
                        <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>工具调用</Text>
                        <View style={styles.rowGap}>
                          <Text style={{ color: p.fg, fontSize: p.fontBase, fontWeight: "600" }}>
                            {visibleCompanionStats.counts?.tools ?? 0}
                          </Text>
                          {(visibleCompanionStats.counts?.toolsFailed ?? 0) > 0 ? (
                            <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>
                              失败 {visibleCompanionStats.counts?.toolsFailed}
                            </Text>
                          ) : null}
                        </View>
                      </View>

                      <View style={[styles.kpiChip, { backgroundColor: p.surface1 }]}>
                        <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>上下文</Text>
                        <Text
                          style={{
                            color:
                              visibleCompanionStats.context?.tone === "danger"
                                ? p.danger
                                : visibleCompanionStats.context?.tone === "warning"
                                  ? p.warning
                                  : p.fg,
                            fontSize: p.fontBase,
                            fontWeight: "600",
                          }}
                        >
                          {typeof visibleCompanionStats.context?.percent === "number"
                            ? `${Math.round(visibleCompanionStats.context.percent)}%`
                            : "—"}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.kpiRow}>
                      <View style={[styles.kpiChip, { backgroundColor: p.surface1 }]}>
                        <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>缓存命中</Text>
                        <Text
                          style={{
                            color:
                              typeof visibleCompanionStats.cache?.hitPercent === "number" &&
                              visibleCompanionStats.cache.hitPercent >= 50
                                ? p.success
                                : p.fg,
                            fontSize: p.fontBase,
                            fontWeight: "600",
                          }}
                        >
                          {typeof visibleCompanionStats.cache?.hitPercent === "number"
                            ? `${Math.round(visibleCompanionStats.cache.hitPercent)}%`
                            : "—"}
                        </Text>
                      </View>

                      <View style={[styles.kpiChip, { backgroundColor: p.surface1 }]}>
                        <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>用量与费用</Text>
                        <Text numberOfLines={1} style={{ color: p.fg, fontSize: p.fontSm, fontWeight: "600" }}>
                          {formatCompactCount(visibleCompanionStats.usage?.inputTokens)} / {formatCompactCount(visibleCompanionStats.usage?.outputTokens)}
                          {typeof visibleCompanionStats.usage?.totalCostUsd === "number"
                            ? ` · $${visibleCompanionStats.usage.totalCostUsd.toFixed(3)}`
                            : ""}
                        </Text>
                      </View>
                    </View>
                  </View>
                ) : (
                  <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                    正在从「会话洞察」读取只读摘要…
                  </Text>
                )}
              </View>
            ) : null}

            {fileActivityStatus === "enabled" ? (
              <View
                style={[styles.flatSection, { borderBottomColor: p.hairline }]}
                testID="cockpit-companion-file-activity"
              >
                <View style={styles.rowBetween}>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View style={styles.rowGap}>
                      <Icon name="Files" size={13} color={p.accent} />
                      <Text style={[styles.sectionTitle, { color: p.fg, fontSize: p.fontBase }]}>
                        文件活动（联动）
                      </Text>
                    </View>
                    <Text numberOfLines={1} style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                      {typeof visibleCompanionStats?.execution?.filesTouched === "number" &&
                      visibleCompanionStats.execution.filesTouched > 0
                        ? `本会话已涉及 ${visibleCompanionStats.execution.filesTouched} 个文件`
                        : "按需查看逐文件 Diff 与读写时间线"}
                    </Text>
                  </View>
                  <Pressable
                    onPress={handleOpenFileActivity}
                    style={[styles.ghostIconBtn, { backgroundColor: p.accentSoft, paddingHorizontal: 8, flexShrink: 0 }]}
                  >
                    <Text style={{ color: p.accent, fontSize: p.fontSm, fontWeight: "600" }}>
                      打开文件活动
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {/* 6. Dual-Layer Subagent & Parent-Child Hierarchy (Paseo child sessions + Provider subagents!) */}
            <View
              style={[styles.flatSection, { borderBottomColor: p.hairline }]}
              testID="cockpit-subagent-section"
            >
              <View style={styles.rowBetween}>
                <View style={styles.rowGap}>
                  <Icon name="GitFork" size={13} color={p.info} />
                  <Text style={[styles.sectionTitle, { color: p.fg, fontSize: p.fontBase }]}>
                    父子 Agent 链路
                  </Text>
                </View>
                {node.totalSubagentCount > 0 ? (
                  <View
                    style={[
                      styles.badge,
                      {
                        borderColor: node.runningSubtaskCount > 0 ? p.infoBorder : p.hairline,
                        backgroundColor: node.runningSubtaskCount > 0 ? p.infoSoft : p.surface1,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: node.runningSubtaskCount > 0 ? p.info : p.fgMuted,
                        fontSize: p.fontSm,
                        fontWeight: "600",
                      }}
                    >
                      {node.runningSubtaskCount > 0
                        ? `${node.runningSubtaskCount} 运行 / ${node.totalSubagentCount} 共`
                        : `${node.totalSubagentCount} 个子任务`}
                    </Text>
                  </View>
                ) : null}
              </View>

              {node.agent.parentAgentId ? (
                <Pressable
                  onPress={() =>
                    navigation?.openAgent({
                      agentId: node.agent.parentAgentId!,
                      serverId: host.id,
                    })
                  }
                  style={[styles.actionBtn, { borderColor: p.infoBorder, backgroundColor: p.infoSoft, alignSelf: "flex-start" }]}
                >
                  <Icon name="CornerLeftUp" size={12} color={p.info} />
                  <Text style={{ color: p.info, fontSize: p.fontSm, fontWeight: "600" }}>
                    回到上级父会话
                  </Text>
                </Pressable>
              ) : null}

              {node.children.length > 0 ? (
                <View style={{ gap: 4 }}>
                  {node.children.map((child) => {
                    const childSoft = bucketSoftColors(child.bucket, p);
                    return (
                      <View
                        key={child.agent.id}
                        style={[styles.itemRow, { borderTopColor: p.hairline }]}
                      >
                        <Pressable
                          onPress={() =>
                            navigation?.openAgent({
                              agentId: child.agent.id,
                              serverId: host.id,
                            })
                          }
                          style={styles.rowGap}
                        >
                          <View
                            style={[
                              styles.dot,
                              { backgroundColor: bucketToneColor(child.bucket, p) },
                            ]}
                          />
                          <Text
                            numberOfLines={1}
                            style={{ color: p.fg, fontSize: p.fontSm, fontWeight: "500", flexShrink: 1 }}
                          >
                            {child.agent.title?.trim() || child.agent.id.slice(0, 8)}
                          </Text>
                          <View
                            style={[
                              styles.badge,
                              { borderColor: childSoft.border, backgroundColor: childSoft.bg },
                            ]}
                          >
                            <Text style={{ color: childSoft.fg, fontSize: p.fontSm }}>
                              {COCKPIT_BUCKET_LABELS[child.bucket]}
                            </Text>
                          </View>
                        </Pressable>
                        <Pressable
                          onPress={() => void handleDetachChild(child.agent.id)}
                          style={[styles.pill, { borderColor: p.hairline, backgroundColor: p.surface1 }]}
                        >
                          <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>独立</Text>
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {node.providerSubagents.length > 0 ? (
                <View style={{ gap: 4 }} testID="cockpit-provider-subagents">
                  {node.providerSubagents.map((sub) => {
                    const subColor =
                      sub.status === "running"
                        ? p.info
                        : sub.status === "completed"
                          ? p.success
                          : sub.status === "failed"
                            ? p.danger
                            : p.fgMuted;
                    const subBg =
                      sub.status === "running"
                        ? p.infoSoft
                        : sub.status === "completed"
                          ? p.successSoft
                          : sub.status === "failed"
                            ? p.dangerSoft
                            : p.surface1;
                    const subLabel =
                      sub.status === "running"
                        ? "运行中"
                        : sub.status === "completed"
                          ? "已完成"
                          : sub.status === "failed"
                            ? "失败"
                            : "已取消";
                    const detailLine = sub.lastAction || sub.subtitle || sub.description;
                    return (
                      <View
                        key={sub.id}
                        style={{
                          paddingVertical: 5,
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: p.hairline,
                          gap: 2,
                        }}
                      >
                        <View style={styles.rowBetween}>
                          <View style={styles.rowGap}>
                            <View style={[styles.dot, { backgroundColor: subColor }]} />
                            <Text
                              numberOfLines={1}
                              style={{ color: p.fg, fontSize: p.fontSm, fontWeight: "500", flexShrink: 1 }}
                            >
                              {sub.title}
                            </Text>
                          </View>
                          <View
                            style={{
                              paddingHorizontal: 6,
                              paddingVertical: 1,
                              borderRadius: 4,
                              backgroundColor: subBg,
                              flexShrink: 0,
                            }}
                          >
                            <Text style={{ color: subColor, fontSize: p.fontSm, fontWeight: "600" }}>
                              {subLabel}
                            </Text>
                          </View>
                        </View>
                        {detailLine ? (
                          <Text numberOfLines={1} style={{ color: p.fgMuted, fontSize: p.fontSm, paddingLeft: 12 }}>
                            {detailLine}
                          </Text>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {node.children.length === 0 &&
              node.providerSubagents.length === 0 &&
              !node.agent.parentAgentId ? (
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                  当前会话暂无关联的父/子 Agent 或内置子智能体。
                </Text>
              ) : null}
            </View>

            {/* 7a. Standalone Queue Recovery Tray (Independent of queueItems — survives empty queue refresh, P0-R2-1!) */}
            {(queueRecoveryByAgent[node.agent.id]?.length ?? 0) > 0 ? (
              <View
                style={[styles.section, { borderColor: p.dangerBorder, backgroundColor: p.dangerSoft }]}
                testID="cockpit-queue-recovery-tray"
              >
                <View style={styles.rowBetween}>
                  <View style={styles.rowGap}>
                    <Icon name="AlertTriangle" size={14} color={p.danger} />
                    <Text style={[styles.sectionTitle, { color: p.danger, fontSize: p.fontBase }]}>
                      待恢复排队消息（{queueRecoveryByAgent[node.agent.id]?.length ?? 0}）
                    </Text>
                  </View>
                </View>
                {(queueRecoveryByAgent[node.agent.id] ?? []).map((item) => {
                  const isUncertain = item.status === "uncertain";
                  const resending = resendingRecoveryId === item.id;
                  return (
                    <View
                      key={item.id}
                      style={{
                        borderWidth: 1,
                        borderColor: isUncertain ? p.warningBorder : p.dangerBorder,
                        borderRadius: 6,
                        padding: 8,
                        backgroundColor: p.surface0,
                        gap: 6,
                      }}
                    >
                      <View style={styles.wrapRow}>
                        <View
                          style={[
                            styles.badge,
                            {
                              borderColor: isUncertain ? p.warningBorder : p.dangerBorder,
                              backgroundColor: isUncertain ? p.warningSoft : p.dangerSoft,
                            },
                          ]}
                        >
                          <Text
                            style={{
                              color: isUncertain ? p.warning : p.danger,
                              fontSize: p.fontSm,
                              fontWeight: "600",
                            }}
                          >
                            {isUncertain ? "发送状态未知（请先核对队列/对话）" : "未重新发送（可安全重发）"}
                          </Text>
                        </View>
                      </View>
                      {item.reason ? (
                        <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>{item.reason}</Text>
                      ) : null}
                      <ScrollView style={{ maxHeight: 120 }}>
                        <Text selectable style={{ color: p.fg, fontSize: p.fontCode }}>
                          {item.text}
                        </Text>
                      </ScrollView>
                      <View style={styles.wrapRow}>
                        <Pressable
                          disabled={resending}
                          onPress={() => {
                            setReplyDraftsByAgent((prev) => ({
                              ...prev,
                              [node.agent.id]: { text: item.text, behavior: "queue" },
                            }));
                            toast.show("已将原文填入上方快捷回复框", { variant: "info" });
                          }}
                          style={[styles.pill, { borderColor: p.border, backgroundColor: p.surface1 }]}
                        >
                          <Text style={{ color: p.fg, fontSize: p.fontSm }}>填回回复框</Text>
                        </Pressable>
                        <Pressable
                          disabled={resending}
                          onPress={() => void handleResendRecoveryItem(node.agent.id, item)}
                          style={[
                            styles.pill,
                            {
                              borderColor: isUncertain ? p.warningBorder : p.accent,
                              backgroundColor: isUncertain ? p.warningSoft : p.accent,
                              opacity: resending ? 0.5 : 1,
                            },
                          ]}
                        >
                          <Text
                            style={{
                              color: isUncertain ? p.warning : p.accentFg,
                              fontSize: p.fontSm,
                              fontWeight: "600",
                            }}
                          >
                            {resending ? "发送中…" : isUncertain ? "核对后仍重新入队" : "重新入队"}
                          </Text>
                        </Pressable>
                        <Pressable
                          disabled={resending}
                          onPress={() => void handleDismissRecoveryItem(node.agent.id, item.id)}
                          style={[styles.pill, { borderColor: p.border, backgroundColor: p.surface1 }]}
                        >
                          <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>已知晓移除</Text>
                        </Pressable>
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {/* 7. Queue Messages (with In-Place Order-Preserving Edit!) & Background Work */}
            {(validBrief?.queueItems.length ?? 0) > 0 || (validBrief?.backgroundWorkItems.length ?? 0) > 0 ? (
              <View style={[styles.flatSection, { borderBottomColor: p.hairline }]}>
                <View style={styles.rowBetween}>
                  <Text style={[styles.sectionTitle, { color: p.fg, fontSize: p.fontBase }]}>
                    排队消息与后台任务
                  </Text>
                  {queueNeedsRefreshByAgent[node.agent.id] ? (
                    <Pressable
                      onPress={() => void fetchBrief(node.agent.id, true)}
                      style={[styles.pill, { borderColor: p.warningBorder, backgroundColor: p.warningSoft }]}
                    >
                      <Text style={{ color: p.warning, fontSize: p.fontSm, fontWeight: "600" }}>
                        队列待刷新
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
                {queueNeedsRefreshByAgent[node.agent.id] ? (
                  <Text style={{ color: p.warning, fontSize: p.fontSm }}>
                    队列更新后未能拉取最新列表，已暂时锁定旧条目操作；请点击「队列待刷新」获取最新队列。
                  </Text>
                ) : null}
                {(validBrief?.queueItems ?? []).map((q) => {
                  const isEditingThis =
                    editingQueue?.agentId === node.agent.id &&
                    editingQueue?.messageId === q.messageId;
                  // Lock ALL queue row mutations while saving OR while stale queue IDs await authoritative refresh (P1-R2-3 & P1-4)!
                  const isAgentQueueSaving =
                    (editingQueue?.agentId === node.agent.id && editingQueue.saving) ||
                    Boolean(queueNeedsRefreshByAgent[node.agent.id]);
                  return (
                    <View
                      key={q.messageId}
                      style={{
                        borderTopWidth: 1,
                        borderTopColor: p.border,
                        paddingTop: 6,
                        gap: 6,
                      }}
                    >
                      {isEditingThis ? (
                        <>
                          <TextInput
                            value={editingQueue.text}
                            onChangeText={(text) =>
                              setEditingQueue((prev) => (prev ? { ...prev, text } : null))
                            }
                            multiline
                            editable={!editingQueue.saving}
                            style={[
                              styles.replyInput,
                              {
                                borderColor: p.accent,
                                backgroundColor: p.surface0,
                                color: p.fg,
                                fontSize: p.fontSm,
                              },
                            ]}
                          />
                          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
                            <Pressable
                              disabled={editingQueue.saving}
                              onPress={() => setEditingQueue(null)}
                              style={[styles.pill, { borderColor: p.border, backgroundColor: p.surface0 }]}
                            >
                              <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>取消</Text>
                            </Pressable>
                            <Pressable
                              disabled={editingQueue.saving || !editingQueue.text.trim()}
                              onPress={() => void handleSaveQueueEdit()}
                              style={[
                                styles.pill,
                                {
                                  borderColor: p.accent,
                                  backgroundColor: p.accent,
                                  opacity: editingQueue.saving || !editingQueue.text.trim() ? 0.45 : 1,
                                },
                              ]}
                            >
                              <Text style={{ color: p.accentFg, fontSize: p.fontSm, fontWeight: "600" }}>
                                {editingQueue.saving ? "保存中…" : "保存修改"}
                              </Text>
                            </Pressable>
                          </View>
                        </>
                      ) : (
                        <View style={styles.rowBetween}>
                          <Text
                            numberOfLines={2}
                            style={{ color: p.fg, fontSize: p.fontSm, flex: 1, minWidth: 0 }}
                          >
                            {q.text}
                          </Text>
                          <View style={styles.rowGap}>
                            {q.editable && q.rawText !== null ? (
                              <Pressable
                                disabled={isAgentQueueSaving}
                                onPress={() => {
                                  if (isAgentQueueSaving) return;
                                  setEditingQueue({
                                    agentId: node.agent.id,
                                    messageId: q.messageId,
                                    text: q.rawText ?? "",
                                    saving: false,
                                    gen: ++queueEditGenRef.current,
                                  });
                                }}
                                style={[
                                  styles.pill,
                                  {
                                    borderColor: p.border,
                                    backgroundColor: p.surface0,
                                    opacity: isAgentQueueSaving ? 0.45 : 1,
                                  },
                                ]}
                              >
                                <Text style={{ color: p.info, fontSize: p.fontSm }}>编辑</Text>
                              </Pressable>
                            ) : (
                              <Pressable
                                accessibilityLabel={q.editBlockedReason || "当前排队项不可就地编辑"}
                                onPress={() =>
                                  toast.show(
                                    q.editBlockedReason || "当前排队项或后续队列项不支持无损编辑",
                                    { variant: "info" },
                                  )
                                }
                                style={[
                                  styles.pill,
                                  { borderColor: p.border, backgroundColor: p.surface0, opacity: 0.45 },
                                ]}
                              >
                                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>不可编辑</Text>
                              </Pressable>
                            )}
                            <Pressable
                              disabled={isAgentQueueSaving}
                              onPress={async () => {
                                if (isAgentQueueSaving) return;
                                try {
                                  const res = await manageQueue({
                                    action: "promote",
                                    agentId: node.agent.id,
                                    messageId: q.messageId,
                                    behavior: "steer",
                                  });
                                  if (!res.ok) {
                                    toast.show(
                                      res.reason === "already_dispatching"
                                        ? "该消息已开始分发，无法插队"
                                        : "该排队消息已不存在",
                                      { variant: "warning" },
                                    );
                                  }
                                  void fetchBrief(node.agent.id, false);
                                } catch (err) {
                                  toast.error(err instanceof Error ? err.message : String(err));
                                }
                              }}
                              style={[
                                styles.pill,
                                {
                                  borderColor: p.border,
                                  backgroundColor: p.surface0,
                                  opacity: isAgentQueueSaving ? 0.45 : 1,
                                },
                              ]}
                            >
                              <Text style={{ color: p.accent, fontSize: p.fontSm }}>插队</Text>
                            </Pressable>
                            <Pressable
                              disabled={isAgentQueueSaving}
                              onPress={async () => {
                                if (isAgentQueueSaving) return;
                                try {
                                  const res = await manageQueue({
                                    action: "withdraw",
                                    agentId: node.agent.id,
                                    messageId: q.messageId,
                                  });
                                  if (!res.ok) {
                                    toast.show(
                                      res.reason === "already_dispatching"
                                        ? "该消息已开始分发，无法撤回"
                                        : "该排队消息已不存在",
                                      { variant: "warning" },
                                    );
                                  }
                                  void fetchBrief(node.agent.id, false);
                                } catch (err) {
                                  toast.error(err instanceof Error ? err.message : String(err));
                                }
                              }}
                              style={[styles.pill, { borderColor: p.border, backgroundColor: p.surface0 }]}
                            >
                              <Text style={{ color: p.danger, fontSize: p.fontSm }}>撤回</Text>
                            </Pressable>
                          </View>
                        </View>
                      )}
                    </View>
                  );
                })}

                {(validBrief?.backgroundWorkItems ?? []).map((bg) => (
                  <View key={bg.id} style={[styles.itemRow, { borderTopColor: p.border }]}>
                    <Text
                      numberOfLines={1}
                      style={{ color: p.fg, fontSize: p.fontSm, flex: 1, minWidth: 0 }}
                    >
                      [{bg.kind}] {bg.label}
                    </Text>
                    <Pressable
                      onPress={async () => {
                        try {
                          await stopBackgroundWork({ agentId: node.agent.id, itemId: bg.id });
                          toast.show("已停止后台任务", { variant: "info" });
                          void fetchBrief(node.agent.id, false);
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : String(err));
                        }
                      }}
                      style={[styles.pill, { borderColor: p.dangerBorder, backgroundColor: p.dangerSoft }]}
                    >
                      <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>停止</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : null}

            {/* 8. Flow Tag, Live-Countdown Snooze & Workspace Archive */}
            <View style={[styles.flatSection, { borderBottomColor: p.hairline }]}>
              <Text style={[styles.sectionTitle, { color: p.fg, fontSize: p.fontBase }]}>
                流程状态与稍后处理
              </Text>
              <View style={styles.wrapRow}>
                {FLOW_TAGS.map((tag) => {
                  const active = node.receipt.flowTag === tag;
                  const tagTone = flowTagToneColors(tag, p);
                  return (
                    <Pressable
                      key={tag}
                      onPress={() =>
                        void handlePatchReceipt({ agentId: node.agent.id, flowTag: tag })
                      }
                      style={[
                        styles.pill,
                        {
                          borderColor: active
                            ? tag === "none"
                              ? p.accent
                              : tagTone.border
                            : p.border,
                          backgroundColor: active
                            ? tag === "none"
                              ? p.accent
                              : tagTone.bg
                            : p.surface0,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: active
                            ? tag === "none"
                              ? p.accentFg
                              : tagTone.fg
                            : p.fg,
                          fontSize: p.fontSm,
                          fontWeight: active ? "600" : "400",
                        }}
                      >
                        {FLOW_TAG_LABELS[tag]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {/* Explicit Decision Guard OR Active Snooze Countdown Banner */}
              {isDecisionBlocked ? (
                <View
                  style={[
                    styles.banner,
                    { borderColor: p.warningBorder, backgroundColor: p.warningSoft },
                  ]}
                  testID="cockpit-snooze-decision-blocked"
                >
                  <View style={styles.rowGap}>
                    <Icon name="ShieldAlert" size={13} color={p.warning} />
                    <Text style={{ color: p.warning, fontSize: p.fontSm, flexShrink: 1 }}>
                      待决策请求不可稍后处理，请先在上方完成审批或作答
                    </Text>
                  </View>
                </View>
              ) : snoozeInfo ? (
                <View
                  style={[
                    styles.banner,
                    { borderColor: p.snoozeBorder, backgroundColor: p.snoozeSoft },
                  ]}
                  testID="cockpit-snooze-active-banner"
                >
                  <View style={styles.rowGap}>
                    <Icon name="Clock" size={13} color={p.snooze} />
                    <Text style={{ color: p.snooze, fontSize: p.fontSm, fontWeight: "600", flexShrink: 1 }}>
                      已稍后 · {snoozeInfo.fullLabel}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() =>
                      void handlePatchReceipt({
                        agentId: node.agent.id,
                        snoozedUntil: null,
                      })
                    }
                    style={[styles.pill, { borderColor: p.snoozeBorder, backgroundColor: p.surface0 }]}
                  >
                    <Text style={{ color: p.snooze, fontSize: p.fontSm, fontWeight: "600" }}>取消稍后</Text>
                  </Pressable>
                </View>
              ) : null}

              {/* Neutral Snooze Presets — NO misleading highlight on default preset! */}
              <View style={styles.wrapRow}>
                {SNOOZE_PRESETS.map((preset) => {
                  const isDefault = preset.minutes === preferences.defaultSnoozeMinutes;
                  return (
                    <Pressable
                      key={preset.minutes}
                      disabled={isDecisionBlocked}
                      onPress={() =>
                        void handlePatchReceipt({
                          agentId: node.agent.id,
                          snoozedUntil: new Date(Date.now() + preset.minutes * 60_000).toISOString(),
                        })
                      }
                      style={[
                        styles.actionBtn,
                        {
                          borderColor: p.border,
                          backgroundColor: p.surface0,
                          opacity: isDecisionBlocked ? 0.4 : 1,
                        },
                      ]}
                    >
                      <Icon name="Clock" size={11} color={p.fgMuted} />
                      <Text style={{ color: p.fg, fontSize: p.fontSm }}>
                        稍后 {preset.label}
                      </Text>
                      {isDefault ? (
                        <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>默认</Text>
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>

              <View style={[styles.itemRow, { borderTopColor: p.border, paddingTop: 8 }]}>
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                  最近活跃：{formatRelativeTimeZh(node.agent.lastActivityAt, nowMs)}
                </Text>
                <Pressable
                  onPress={() =>
                    store.openModal({
                      owner: "brief",
                      kind: "archive-workspace",
                      workspaceId,
                      workspaceTitle: workspace?.title || workspace?.name || workspaceId,
                    })
                  }
                  style={[styles.actionBtn, { borderColor: p.dangerBorder, backgroundColor: p.dangerSoft }]}
                >
                  <Icon name="FolderArchive" size={11} color={p.danger} />
                  <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>
                    归档工作区
                  </Text>
                </Pressable>
              </View>
            </View>

            {/* 9. Bottom Placeholder for Disabled or Probe-Failed Companion Features (P1-9) */}
            {unavailableCompanions.length > 0 || hasProbeFailed ? (
              <View
                style={[
                  styles.placeholderCard,
                  { borderColor: p.border, backgroundColor: p.surface1 },
                ]}
                testID="cockpit-companion-unavailable"
              >
                {unavailableCompanions.length > 0 ? (
                  <View style={styles.rowGap}>
                    <Icon name="Info" size={13} color={p.fgMuted} />
                    <Text style={{ color: p.fgMuted, fontSize: p.fontSm, flex: 1, lineHeight: 17 }}>
                      {`「${unavailableCompanions.join("」「")}」当前未启用，对应文件变更与工具/用量区块已自动隐藏。`}
                    </Text>
                  </View>
                ) : null}
                {hasProbeFailed ? (
                  <View style={styles.rowGap}>
                    <Icon name="AlertTriangle" size={13} color={p.warning} />
                    <Text style={{ color: p.fgMuted, fontSize: p.fontSm, flex: 1, lineHeight: 17 }}>
                      暂未能确认「文件活动 / 会话洞察」启用状态，可点击重试或按需打开面板。
                    </Text>
                  </View>
                ) : null}
                <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
                  {hasProbeFailed ? (
                    <Pressable
                      onPress={() => {
                        runCompanionProbe();
                      }}
                      style={[styles.pill, { borderColor: p.border, backgroundColor: p.surface0 }]}
                    >
                      <Text style={{ color: p.fg, fontSize: p.fontSm }}>重新探测</Text>
                    </Pressable>
                  ) : null}
                  {client && unavailableCompanions.length > 0 ? (
                    <Pressable
                      onPress={() => client.openSettings("zeonest-features")}
                      style={[styles.pill, { borderColor: p.border, backgroundColor: p.surface0 }]}
                    >
                      <Text style={{ color: p.accent, fontSize: p.fontSm, fontWeight: "500" }}>
                        前往功能集开启
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ) : null}
          </View>
        </ScrollView>

        {collectorElement}

        <CockpitModals
          modal={state.modal?.owner === "brief" ? state.modal : null}
          palette={p}
          nodesById={triage.allNodesById}
          onClose={() => store.closeModal()}
          onArchivedAgent={(id) => {
            if (lockedAgentId === id) setLockedAgentId(null);
          }}
        />
      </View>
    );
  };
}

function PermissionDecisionCard({
  agentId,
  perm,
  palette: p,
  onAction,
  onOpenNative,
}: {
  agentId: string;
  perm: PendingPermissionItem;
  palette: CockpitPalette;
  onAction: (
    behavior: "allow" | "deny",
    selectedActionId?: string,
    updatedInput?: Record<string, unknown>,
    message?: string,
  ) => void;
  onOpenNative: () => void;
}) {
  const isSubmitted = perm.submittedAt !== null;
  const kindLabel =
    perm.kind === "question"
      ? "提问"
      : perm.kind === "plan"
        ? "计划"
        : perm.kind === "mode"
          ? "模式"
          : "权限";
  const kindTone =
    perm.kind === "question"
      ? { fg: p.info, bg: p.infoSoft, border: p.infoBorder }
      : perm.kind === "plan"
        ? { fg: p.accent, bg: p.accentSoft, border: p.accentBorder }
        : perm.kind === "mode"
          ? { fg: p.snooze, bg: p.snoozeSoft, border: p.snoozeBorder }
          : { fg: p.warning, bg: p.warningSoft, border: p.warningBorder };

  const hasStructuredQuestions = Boolean(
    !perm.requiresNativeUi && perm.questions && perm.questions.length > 0,
  );

  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: p.border,
        borderRadius: 6,
        padding: 8,
        backgroundColor: p.surface0,
        gap: 6,
      }}
    >
      <View style={styles.rowBetween}>
        <View style={styles.rowGap}>
          <View style={[styles.badge, { borderColor: kindTone.border, backgroundColor: kindTone.bg }]}>
            <Text style={{ color: kindTone.fg, fontSize: p.fontSm, fontWeight: "600" }}>
              {kindLabel}
            </Text>
          </View>
          <Text numberOfLines={2} style={{ color: p.fg, fontSize: p.fontSm, fontWeight: "600", flexShrink: 1 }}>
            {perm.title || perm.name}
          </Text>
        </View>
        {isSubmitted ? (
          <Text style={{ color: p.accent, fontSize: p.fontSm, fontWeight: "600" }}>
            已发送，待确认
          </Text>
        ) : null}
      </View>

      {perm.commandOrTarget ? (
        <ScrollView style={{ maxHeight: 160 }}>
          <Text style={{ color: p.fgMuted, fontSize: p.fontCode }}>
            {perm.commandOrTarget}
          </Text>
        </ScrollView>
      ) : null}
      {perm.planText ? (
        <ScrollView style={{ maxHeight: 180 }}>
          <Text style={{ color: p.fg, fontSize: p.fontSm, lineHeight: 17 }}>
            {perm.planText}
          </Text>
        </ScrollView>
      ) : null}
      {perm.description && !hasStructuredQuestions ? (
        <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
          {perm.description}
        </Text>
      ) : null}

      {hasStructuredQuestions && perm.questions ? (
        <InPlaceQuestionForm
          key={`${agentId}:${perm.id}:${JSON.stringify(perm.questions)}`}
          questions={perm.questions}
          disabled={isSubmitted}
          palette={p}
          onSubmitAnswers={(answers) => onAction("allow", undefined, { answers })}
          onDismiss={(answersOnOptionalSkip) => {
            if (answersOnOptionalSkip !== null) {
              onAction("allow", undefined, { answers: answersOnOptionalSkip });
            } else {
              onAction("deny", undefined, undefined, "Dismissed by user");
            }
          }}
        />
      ) : (
        <View style={styles.wrapRow}>
          {perm.requiresNativeUi ? (
            <>
              <Pressable
                onPress={onOpenNative}
                style={[
                  styles.actionBtn,
                  { borderColor: p.accent, backgroundColor: p.accent },
                ]}
              >
                <Text style={{ color: p.accentFg, fontSize: p.fontSm, fontWeight: "600" }}>
                  {perm.commandTruncated || perm.planText
                    ? "内容过长，前往原生会话核对"
                    : "前往原生会话作答"}
                </Text>
              </Pressable>
              <Pressable
                disabled={isSubmitted}
                onPress={() => onAction("deny")}
                style={[
                  styles.actionBtn,
                  {
                    borderColor: p.dangerBorder,
                    backgroundColor: p.dangerSoft,
                    opacity: isSubmitted ? 0.45 : 1,
                  },
                ]}
              >
                <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>
                  拒绝
                </Text>
              </Pressable>
            </>
          ) : perm.actions && perm.actions.length > 0 ? (
            perm.actions.map((act) => {
              const isPrimary = act.variant === "primary" || act.behavior === "allow";
              const isDanger = act.variant === "danger" || act.behavior === "deny";
              return (
                <Pressable
                  key={act.id}
                  disabled={isSubmitted}
                  onPress={() => onAction(act.behavior, act.id)}
                  style={[
                    styles.actionBtn,
                    {
                      borderColor: isDanger ? p.dangerBorder : isPrimary ? p.accent : p.border,
                      backgroundColor: isPrimary && !isDanger ? p.accent : isDanger ? p.dangerSoft : p.surface1,
                      opacity: isSubmitted ? 0.45 : 1,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: isPrimary && !isDanger ? p.accentFg : isDanger ? p.danger : p.fg,
                      fontSize: p.fontSm,
                      fontWeight: "600",
                    }}
                  >
                    {act.label}
                  </Text>
                </Pressable>
              );
            })
          ) : (
            <>
              <Pressable
                disabled={isSubmitted}
                onPress={() => onAction("allow")}
                style={[
                  styles.actionBtn,
                  {
                    borderColor: p.accent,
                    backgroundColor: p.accent,
                    opacity: isSubmitted ? 0.45 : 1,
                  },
                ]}
              >
                <Text style={{ color: p.accentFg, fontSize: p.fontSm, fontWeight: "600" }}>
                  允许
                </Text>
              </Pressable>
              <Pressable
                disabled={isSubmitted}
                onPress={() => onAction("deny")}
                style={[
                  styles.actionBtn,
                  {
                    borderColor: p.dangerBorder,
                    backgroundColor: p.dangerSoft,
                    opacity: isSubmitted ? 0.45 : 1,
                  },
                ]}
              >
                <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>
                  拒绝
                </Text>
              </Pressable>
            </>
          )}
        </View>
      )}
    </View>
  );
}

function InPlaceQuestionForm({
  questions,
  disabled,
  palette: p,
  onSubmitAnswers,
  onDismiss,
}: {
  questions: readonly QuestionFormItem[];
  disabled: boolean;
  palette: CockpitPalette;
  onSubmitAnswers: (answers: Record<string, string>) => void;
  /** Non-null answers when dismissing an all-optional free-text form (preserves already-filled answers, P1-4); null for deny. */
  onDismiss: (answersOnOptionalSkip: Record<string, string> | null) => void;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [selectedByIdx, setSelectedByIdx] = useState<Record<number, ReadonlySet<number>>>({});
  const [customTextByIdx, setCustomTextByIdx] = useState<Record<number, string>>({});

  const safeIndex = Math.min(activeIndex, Math.max(0, questions.length - 1));
  const current = questions[safeIndex];
  if (!current) return null;

  const currentSelected = selectedByIdx[safeIndex] ?? new Set<number>();
  const currentCustom = customTextByIdx[safeIndex] ?? "";
  const showInput = questionShowsTextInput(current);
  const currentAnswered = isQuestionAnswered(current, safeIndex, selectedByIdx, customTextByIdx);
  const allAnswered = areQuestionsAnswered(questions, selectedByIdx, customTextByIdx);
  const isLast = safeIndex === questions.length - 1;
  const submitsOnDismiss = shouldSubmitEmptyOnDismiss(questions);
  const dismissLabel =
    questions.find((q) => q.dismissLabel)?.dismissLabel ?? (submitsOnDismiss ? "跳过" : "拒绝");

  const toggleOption = (optIndex: number) => {
    const next = new Set(currentSelected);
    if (current.multiSelect) {
      if (next.has(optIndex)) next.delete(optIndex);
      else next.add(optIndex);
    } else if (next.has(optIndex)) {
      next.clear();
    } else {
      next.clear();
      next.add(optIndex);
    }
    setSelectedByIdx((prev) => ({ ...prev, [safeIndex]: next }));
    if (!current.multiSelect && currentCustom) {
      setCustomTextByIdx((prev) => {
        const copy = { ...prev };
        delete copy[safeIndex];
        return copy;
      });
    }
  };

  const handleCustomTextChange = (text: string) => {
    setCustomTextByIdx((prev) => ({ ...prev, [safeIndex]: text }));
    if (!current.multiSelect && text.length > 0 && currentSelected.size > 0) {
      setSelectedByIdx((prev) => ({ ...prev, [safeIndex]: new Set<number>() }));
    }
  };

  const handlePrimary = () => {
    if (disabled) return;
    if (isLast) {
      if (!allAnswered) return;
      onSubmitAnswers(buildQuestionFormAnswers(questions, selectedByIdx, customTextByIdx));
    } else {
      if (!currentAnswered) return;
      setActiveIndex((idx) => Math.min(idx + 1, questions.length - 1));
    }
  };

  return (
    <View style={{ gap: 7 }} testID="cockpit-inline-question-form">
      {questions.length > 1 ? (
        <View style={styles.wrapRow}>
          {questions.map((q, idx) => {
            const active = idx === safeIndex;
            const answered = isQuestionAnswered(q, idx, selectedByIdx, customTextByIdx);
            return (
              <Pressable
                key={`${idx}:${q.header}`}
                disabled={disabled}
                onPress={() => setActiveIndex(idx)}
                style={[
                  styles.pill,
                  {
                    borderColor: active ? p.accent : answered ? p.successBorder : p.border,
                    backgroundColor: active ? p.accentSoft : answered ? p.successSoft : p.surface1,
                  },
                ]}
              >
                <Text
                  style={{
                    color: active ? p.accent : answered ? p.success : p.fgMuted,
                    fontSize: p.fontSm,
                    fontWeight: active ? "600" : "400",
                  }}
                >
                  {answered ? "✓ " : ""}
                  {q.header}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <Text style={{ color: p.fg, fontSize: p.fontSm, lineHeight: 18, fontWeight: "500" }}>
        {current.question}
      </Text>

      {current.options.length > 0 ? (
        <View style={{ gap: 5 }}>
          {current.options.map((opt, optIdx) => {
            const checked = currentSelected.has(optIdx);
            return (
              <Pressable
                key={`${optIdx}:${opt.label}`}
                disabled={disabled}
                onPress={() => toggleOption(optIdx)}
                style={[
                  styles.questionOption,
                  {
                    borderColor: checked ? p.accent : p.border,
                    backgroundColor: checked ? p.accentSoft : p.surface1,
                  },
                ]}
              >
                <Icon
                  name={
                    current.multiSelect
                      ? checked
                        ? "CheckSquare"
                        : "Square"
                      : checked
                        ? "CheckCircle2"
                        : "Circle"
                  }
                  size={13}
                  color={checked ? p.accent : p.fgMuted}
                />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text
                    style={{
                      color: p.fg,
                      fontSize: p.fontSm,
                      fontWeight: checked ? "600" : "400",
                    }}
                  >
                    {opt.label}
                  </Text>
                  {opt.description ? (
                    <Text style={{ color: p.fgMuted, fontSize: p.fontSm, lineHeight: 16 }}>
                      {opt.description}
                    </Text>
                  ) : null}
                  {opt.preview ? (
                    <Text
                      style={{
                        color: p.fgMuted,
                        fontSize: p.fontCode,
                        backgroundColor: p.surface0,
                        padding: 5,
                        borderRadius: 4,
                      }}
                    >
                      {opt.preview}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {showInput ? (
        <TextInput
          value={currentCustom}
          onChangeText={handleCustomTextChange}
          editable={!disabled}
          placeholder={
            current.placeholder ??
            (current.options.length === 0 ? "输入你的回答…" : "或输入自定义回答…")
          }
          placeholderTextColor={p.fgMuted}
          style={{
            borderWidth: 1,
            borderColor: currentCustom.trim() ? p.accent : p.border,
            borderRadius: 6,
            paddingHorizontal: 8,
            paddingVertical: 6,
            backgroundColor: p.surface1,
            color: p.fg,
            fontSize: p.fontSm,
          }}
        />
      ) : null}

      <View style={styles.wrapRow}>
        <Pressable
          disabled={disabled || (isLast ? !allAnswered : !currentAnswered)}
          onPress={handlePrimary}
          style={[
            styles.actionBtn,
            {
              borderColor: p.accent,
              backgroundColor: p.accent,
              opacity: disabled || (isLast ? !allAnswered : !currentAnswered) ? 0.45 : 1,
            },
          ]}
        >
          <Icon name="Check" size={11} color={p.accentFg} />
          <Text style={{ color: p.accentFg, fontSize: p.fontSm, fontWeight: "600" }}>
            {isLast ? "提交回答" : "下一题"}
          </Text>
        </Pressable>
        <Pressable
          disabled={disabled}
          onPress={() =>
            onDismiss(
              submitsOnDismiss
                ? buildQuestionFormAnswers(questions, selectedByIdx, customTextByIdx)
                : null,
            )
          }
          style={[
            styles.actionBtn,
            {
              borderColor: p.border,
              backgroundColor: p.surface1,
              opacity: disabled ? 0.45 : 1,
            },
          ]}
        >
          <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>{dismissLabel}</Text>
        </Pressable>
      </View>
    </View>
  );
}
