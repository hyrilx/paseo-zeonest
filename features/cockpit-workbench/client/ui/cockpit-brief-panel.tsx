import {
  usePaseo,
  useRpc,
  useSettings,
  useSubscription,
  useWorkspaceLayout,
  type PluginClientContext,
  type PluginWorkspaceLayoutState,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { Icon, ProviderIcon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  autoReadReceiptRpc,
  companionRuntimeProbeRpc,
  companionSessionStatsRefreshRpc,
  companionSessionStatsWatchSub,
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
  type PendingPermissionItem,
  type QueueRecoveryItem,
} from "../../shared/contracts";
import {
  cockpitPreferences,
  defaultCockpitPreferences,
} from "../../shared/settings";
import {
  PROJECTLESS_GROUP_LABEL,
  buildCockpitTriage,
  formatCompactCount,
  formatRelativeTimeZh,
  type TriagedAgentNode,
} from "../../shared/triage";
import type { CockpitClientStore } from "../cockpit-store";
import { SingleHostRosterCollector, useRosterSnapshot, type RosterBus } from "../roster";
import {
  getCockpitDomElementVisibility,
  isCockpitWindowVisibleAndFocused,
  subscribeCockpitDomElementVisibility,
  subscribeCockpitWindowFocus,
  type CockpitDomVisibility,
} from "../web";
import { PermissionDecisionCard } from "./cockpit-brief-decision";
import {
  BackgroundWorkSection,
  CompanionInsightsSection,
  CompanionUnavailableNotice,
  DockedComposerTray,
  FlowAndSnoozeSection,
  SubagentHierarchySection,
  type CompanionProbeStatus,
  type VanishedQueueEditDraft,
} from "./cockpit-brief-sections";
import { CockpitModals } from "./cockpit-modals";
import {
  CockpitChip,
  CockpitIconButton,
  QuietActionMenu,
  SectionHeader,
  StatusSignalDot,
  type PressState,
  type QuietMenuEntry,
} from "./cockpit-primitives";
import {
  TABULAR_NUMS,
  bucketToneColor,
  buildCockpitPalette,
} from "./cockpit-theme";

const HAIRLINE = StyleSheet.hairlineWidth || 1;

const COMPANION_FILE_ACTIVITY_ID = "file-activity" as const;
const COMPANION_SESSION_STATS_ID = "session-stats" as const;
const FILE_ACTIVITY_AGENT_PANEL_ID = "file-activity-agent" as const;
const SESSION_STATS_PANEL_ID = "session-stats-panel" as const;

/**
 * Identifies client-local draft/placeholder IDs (e.g. `tab_*`, `draft_msg_*`) that do not yet
 * exist as daemon agents and therefore MUST NOT trigger `session-stats` queries.
 */
export function isDraftOrPlaceholderAgentId(agentId: string): boolean {
  return /^(?:tab_|draft_msg_|draft_|new_agent_|pending_)/i.test(agentId.trim());
}

function CompanionSessionStatsSubscriber({
  agentId,
  nonce,
  onSnapshot,
  onSubError,
  onSubClosed,
}: {
  agentId: string;
  nonce: number;
  onSnapshot: (snap: CompanionSessionStatsSummary) => void;
  onSubError: (err: Error) => void;
  onSubClosed: () => void;
}) {
  const input = useMemo(() => ({ agentId, nonce }), [agentId, nonce]);
  const sub = useSubscription(companionSessionStatsWatchSub, input, onSnapshot);
  useEffect(() => {
    if (sub.status === "error") {
      onSubError(sub.error);
    } else if (sub.status === "closed") {
      onSubClosed();
    }
  }, [sub, onSubError, onSubClosed]);
  return null;
}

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

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  topBar: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: HAIRLINE,
    gap: 6,
  },
  rowBetween: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
  },
  rowLead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  toolbarActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  metaLine: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 5,
    minWidth: 0,
  },
  branchInline: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    minWidth: 0,
    flexShrink: 1,
  },
  pickerList: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 4,
    gap: 2,
  },
  pickerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 6,
    minWidth: 0,
  },
  body: {
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 14,
  },
  callout: {
    borderRadius: 8,
    padding: 10,
    gap: 8,
    position: "relative",
    overflow: "hidden",
    marginVertical: 4,
  },
  calloutStripe: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: 2.5,
  },
  section: {
    paddingVertical: 11,
    borderBottomWidth: HAIRLINE,
    gap: 8,
  },
  aiCallout: {
    borderLeftWidth: 2,
    paddingLeft: 10,
    paddingVertical: 2,
    gap: 6,
  },
  wrapRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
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
    const { theme, host, layout, workspaceId, tab, navigation } = props;
    const compact = Boolean(layout?.compact);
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

    const [sessionStatsStatus, setSessionStatsStatus] = useState<CompanionProbeStatus>("probing");
    const [fileActivityStatus, setFileActivityStatus] = useState<CompanionProbeStatus>("probing");
    const [companionStats, setCompanionStats] = useState<CompanionSessionStatsSummary | null>(null);
    const [sessionStatsError, setSessionStatsError] = useState<string | null>(null);
    const [statsSubNonce, setStatsSubNonce] = useState(0);
    const windowFocused = useSyncExternalStore(
      subscribeCockpitWindowFocus,
      isCockpitWindowVisibleAndFocused,
      () => true,
    );
    const rootRef = useRef<unknown>(null);
    const [domVisibility, setDomVisibility] = useState<CockpitDomVisibility>("unsupported");

    const [replyDraftsByAgent, setReplyDraftsByAgent] = useState<
      Record<string, { text: string; behavior: CockpitTurnBehavior }>
    >({});
    const [sendingReply, setSendingReply] = useState(false);
    const [generatingAi, setGeneratingAi] = useState(false);
    const [showAgentPicker, setShowAgentPicker] = useState(false);
    const [showMoreMenu, setShowMoreMenu] = useState(false);
    const [expandSummaryExcerpt, setExpandSummaryExcerpt] = useState(false);
    const [panelHeight, setPanelHeight] = useState(0);
    const [editingQueue, setEditingQueue] = useState<{
      agentId: string;
      messageId: string;
      text: string;
      saving: boolean;
      gen: number;
    } | null>(null);
    const [queueRecoveryByAgent, setQueueRecoveryByAgent] = useState<
      Record<string, readonly QueueRecoveryItem[]>
    >({});
    const [queueNeedsRefreshByAgent, setQueueNeedsRefreshByAgent] = useState<Record<string, boolean>>({});
    const [vanishedEditDraftByAgent, setVanishedEditDraftByAgent] = useState<
      Record<string, VanishedQueueEditDraft>
    >({});
    const [resendingRecoveryId, setResendingRecoveryId] = useState<string | null>(null);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const collectorId = useId();
    const briefReqIdRef = useRef(0);
    const statsReqIdRef = useRef(0);
    const probeReqIdRef = useRef(0);
    const queueEditGenRef = useRef(0);
    const editingQueueRef = useRef(editingQueue);
    editingQueueRef.current = editingQueue;
    const latestQueueIdsByAgentRef = useRef<Record<string, ReadonlySet<string>>>({});
    const vanishedEditDraftByAgentRef = useRef(vanishedEditDraftByAgent);
    vanishedEditDraftByAgentRef.current = vanishedEditDraftByAgent;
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

    useEffect(() => {
      setShowMoreMenu(false);
      setShowAgentPicker(false);
      setExpandSummaryExcerpt(false);
    }, [resolvedAgentId]);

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
          // Track latest observed queue IDs and reconcile unsaved inline queue edits without
          // mistaking a transient empty queue read for confirmed deletion OR losing unsaved drafts!
          const liveIds = new Set(data.queueItems.map((q) => q.messageId));
          latestQueueIdsByAgentRef.current[agentId] = liveIds;
          const currentEdit = editingQueueRef.current;
          const existingVanished = vanishedEditDraftByAgentRef.current[agentId];
          if (existingVanished && liveIds.has(existingVanished.messageId)) {
            const reappeared = data.queueItems.find((q) => q.messageId === existingVanished.messageId);
            const canRestoreEditor =
              Boolean(reappeared && reappeared.editable) &&
              (!currentEdit || currentEdit.agentId !== agentId);
            if (canRestoreEditor) {
              // Restore the user's exact unsaved draft right back into the reappeared queue item editor!
              setEditingQueue({
                agentId,
                messageId: existingVanished.messageId,
                text: existingVanished.text,
                saving: false,
                gen: ++queueEditGenRef.current,
              });
              setVanishedEditDraftByAgent((prev) => {
                if (prev[agentId]?.messageId !== existingVanished.messageId) return prev;
                const copy = { ...prev };
                delete copy[agentId];
                return copy;
              });
            }
          }
          if (currentEdit && currentEdit.agentId === agentId && !currentEdit.saving) {
            if (!liveIds.has(currentEdit.messageId)) {
              setEditingQueue((prev) =>
                prev &&
                prev.agentId === agentId &&
                prev.messageId === currentEdit.messageId &&
                !prev.saving
                  ? null
                  : prev,
              );
              if (currentEdit.text.trim().length > 0) {
                setVanishedEditDraftByAgent((drafts) => ({
                  ...drafts,
                  [agentId]: {
                    messageId: currentEdit.messageId,
                    text: currentEdit.text,
                    uncertain: liveIds.size === 0,
                  },
                }));
              }
            }
          }
          return true;
        } catch {
          return false;
        } finally {
          if (reqId === briefReqIdRef.current) setLoadingBrief(false);
        }
      },
      [getAgentBrief],
    );

    const refreshCompanionSessionStats = useCallback(
      async (agentId: string) => {
        if (
          sessionStatsStatus !== "enabled" ||
          activeTargetIdRef.current !== agentId ||
          isDraftOrPlaceholderAgentId(agentId)
        ) {
          return;
        }
        const reqId = ++statsReqIdRef.current;
        const probeGen = probeReqIdRef.current;
        setSessionStatsError(null);
        setStatsSubNonce((n) => n + 1);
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

    const handleCompanionStatsEvent = useCallback((snap: CompanionSessionStatsSummary) => {
      if (activeTargetIdRef.current !== snap.agentId) return;
      if (snap.status === "error") {
        setCompanionStats(null);
        setSessionStatsError("「会话洞察」返回异常状态，请点击刷新重试。");
      } else if (snap.status === "ready") {
        setCompanionStats(snap);
        setSessionStatsError(null);
      } else {
        setSessionStatsError(null);
      }
    }, []);

    const handleCompanionStatsSubError = useCallback((err: Error) => {
      const msg = err.message || String(err);
      if (/未启用|已停止|not enabled|not found|unknown/i.test(msg)) {
        setSessionStatsStatus("disabled");
        setCompanionStats(null);
        setSessionStatsError(null);
      } else {
        setCompanionStats(null);
        setSessionStatsError(`读取会话洞察失败：${msg}`);
      }
    }, []);

    const handleCompanionStatsSubClosed = useCallback(() => {
      setCompanionStats(null);
      setSessionStatsError("「会话洞察」实时订阅已断开，请点击刷新重试。");
    }, []);

    useEffect(() => {
      const syncDom = () => {
        setDomVisibility(getCockpitDomElementVisibility(rootRef.current));
      };
      syncDom();
      return subscribeCockpitDomElementVisibility(rootRef.current, syncDom);
    }, [node !== null]);

    // Strict workspace liveness gate:
    // - Auto-read ALWAYS requires positive confirmation: either Sidebar confirms this exact workspace
    //   (`activeWorkspaceKnown && lastActiveWorkspaceId === workspaceId`) OR real Web DOM visibility proves
    //   this panel is visibly rendered on screen (`domVisibility === "visible"`). Panel count NEVER grants auto-read!
    // - Companion session-stats subscription likewise blocks known cross-host states even after Sidebar unmounts!
    const isWorkspaceConfirmedForAutoRead = state.activeWorkspaceKnown
      ? state.lastActiveWorkspaceId === workspaceId
      : domVisibility === "visible";
    const isWorkspaceActiveForBrief = state.activeWorkspaceKnown
      ? state.lastActiveWorkspaceId === workspaceId
      : domVisibility === "visible"
        ? true
        : domVisibility === "hidden"
          ? false
          : !state.lastKnownCrossHost &&
            (state.lastConfirmedWorkspaceId === null ||
              state.lastConfirmedWorkspaceId === workspaceId) &&
            state.briefMountedCount <= 1;
    const isSessionStatsPendingInit =
      node !== null &&
      (isDraftOrPlaceholderAgentId(node.agent.id) || node.agent.status === "initializing");
    const shouldSubscribeSessionStats =
      sessionStatsStatus === "enabled" &&
      isPanelVisible &&
      isWorkspaceActiveForBrief &&
      node !== null &&
      !isSessionStatsPendingInit;

    useEffect(() => {
      setBriefRecord((prev) => (prev && prev.data.agentId === resolvedAgentId ? prev : null));
      setEditingQueue((prev) => (prev && prev.agentId === resolvedAgentId ? prev : null));
      if (!resolvedAgentId) return;
      void fetchBrief(resolvedAgentId, false);
    }, [resolvedAgentId, state.watch.revision, fetchBrief]);

    // Reset companion session-stats state ONLY when target agent changes (NEVER on unrelated watch.revision!)
    useEffect(() => {
      setCompanionStats((prev) => (prev && prev.agentId === resolvedAgentId ? prev : null));
      setSessionStatsError(null);
      setStatsSubNonce(0);
    }, [resolvedAgentId]);

    useEffect(() => {
      if (!resolvedAgentId || sessionStatsStatus !== "enabled" || isSessionStatsPendingInit) {
        setCompanionStats(null);
        setSessionStatsError(null);
      }
    }, [resolvedAgentId, sessionStatsStatus, isSessionStatsPendingInit]);

    const canAutoRead =
      windowFocused &&
      isPanelVisible &&
      isWorkspaceConfirmedForAutoRead &&
      lockedAgentId === null &&
      strictlyFocusedAgentId !== null &&
      node !== null &&
      node.agent.id === strictlyFocusedAgentId &&
      node.agent.hostId === host.id &&
      node.ledger.activeTurn === null &&
      !node.waitingOnChildren &&
      node.runningSubtaskCount === 0 &&
      !node.isSnoozeExpired;

    useEffect(() => {
      if (!preferences.autoMarkReadOnFocus || !canAutoRead || !node) return;
      if (node.bucket !== "review" && !node.isUnread) return;
      if (node.receipt.keepUnread || node.isSnoozeExpired) return;
      const targetId = node.agent.id;
      const expectedUnreadVersion = node.receipt.unreadVersion;
      const expectedTurnId = node.ledger.latestTurnId;

      const timer = setTimeout(() => {
        if (activeTargetIdRef.current !== targetId) return;
        if (!isCockpitWindowVisibleAndFocused()) return;
        const latestState = store.getState();
        const latestDomVis = getCockpitDomElementVisibility(rootRef.current);
        const stillConfirmedForAutoRead = latestState.activeWorkspaceKnown
          ? latestState.lastActiveWorkspaceId === workspaceId
          : latestDomVis === "visible";
        if (!stillConfirmedForAutoRead) return;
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
      workspaceId,
      node?.agent.id,
      node?.bucket,
      node?.isUnread,
      node?.isSnoozeExpired,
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
      const submittedRawText = textOverride ?? replyText;
      const text = submittedRawText.trim();
      if (!text) return;
      setSendingReply(true);
      try {
        await sendMessage({
          agentId: targetId,
          text,
          activeTurnBehavior: behaviorOverride ?? replyBehavior,
        });
        if (!textOverride) {
          setReplyDraftsByAgent((prev) => {
            // Only clear if the draft was NOT modified or refilled while sendMessage was in flight!
            const current = prev[targetId];
            if (!current || current.text !== submittedRawText) return prev;
            return {
              ...prev,
              [targetId]: { text: "", behavior: current.behavior },
            };
          });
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
        const res = await updateReceipt(patch);
        if (patch.dismissError && res && res.applied === false) {
          toast.show("会话状态已更新，请查看最新报错", { variant: "warning" });
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

    const handleSaveQueueEdit = async () => {
      if (!node || !editingQueue || editingQueue.saving) return;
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
            toast.error(res.detail || "队列恢复存在未完成或状态未知条目，已保留至「待恢复排队消息」区");
          } else {
            toast.error(res.detail || "修改排队消息失败");
          }
          const refreshed = await fetchBrief(targetAgentId, false);
          if (!refreshed && (res.reason === "partial_requeue_failed" || res.reason === "uncertain_state")) {
            setQueueNeedsRefreshByAgent((prev) => ({ ...prev, [targetAgentId]: true }));
          }
          const hasRecoveryItems = Boolean(res.recoveryItems && res.recoveryItems.length > 0);
          const latestIds = latestQueueIdsByAgentRef.current[targetAgentId];
          const targetGoneAfterFailure =
            !hasRecoveryItems &&
            (res.reason === "not_found" ||
              res.reason === "already_dispatching" ||
              (refreshed && latestIds !== undefined && !latestIds.has(targetMessageId)));
          const stillSameEdit = isSameEdit(editingQueueRef.current);

          if (stillSameEdit && targetGoneAfterFailure) {
            setEditingQueue((prev) => (isSameEdit(prev) ? null : prev));
            if (submittedText.trim().length > 0) {
              setVanishedEditDraftByAgent((drafts) => ({
                ...drafts,
                [targetAgentId]: {
                  messageId: targetMessageId,
                  text: submittedText,
                  uncertain:
                    res.reason === "already_dispatching" || (latestIds?.size ?? 0) === 0,
                },
              }));
            }
          } else {
            setEditingQueue((prev) =>
              isSameEdit(prev)
                ? hasRecoveryItems
                  ? null
                  : { ...prev, saving: false }
                : prev,
            );
          }
        } else {
          if (res.orderPreserved === false) {
            toast.show(res.detail || "已更新排队消息，但并发变动导致无法保证严格原序", {
              variant: "warning",
            });
          } else {
            toast.show(res.detail || "已更新排队消息（保留原队列顺序）", { variant: "success" });
          }
          const refreshed = await fetchBrief(targetAgentId, false);
          if (!refreshed) {
            setQueueNeedsRefreshByAgent((prev) => ({ ...prev, [targetAgentId]: true }));
          }
          setEditingQueue((prev) => (isSameEdit(prev) ? null : prev));
        }
      } catch (err) {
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
    const candidateAiError = watchSupersedesBriefLedger
      ? (watchLedger?.aiSummaryError ?? null)
      : (watchLedger?.aiSummaryError ?? validBrief?.ledger.aiSummaryError ?? null);
    const aiSummaryError =
      candidateAiError &&
      watchLedger?.activeTurn === null &&
      (watchTurnId === null || candidateAiError.turnId === watchTurnId)
        ? candidateAiError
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
          <Icon name="Radar" size={20} color={p.fgSubtle} />
          <Text style={{ color: p.fg, fontSize: p.fontBase, fontWeight: "600" }}>
            当前工作区暂无活跃 Agent
          </Text>
          <Text style={{ color: p.fgMuted, fontSize: p.fontSm, textAlign: "center", lineHeight: 18 }}>
            打开或新建会话后，决策简报将自动跟随展示待审批项、进展与队列状态。
          </Text>
        </View>
      );
    }

    const tone = bucketToneColor(node.bucket, p);
    const agentTitle = node.agent.title?.trim() || `${node.agent.provider} · ${node.agent.id.slice(0, 8)}`;
    const isDecisionBlocked = pendingPermissions.length > 0 || node.bucket === "decision";

    const unavailableCompanions: string[] = [];
    if (fileActivityStatus === "disabled") unavailableCompanions.push("文件活动");
    if (sessionStatsStatus === "disabled") unavailableCompanions.push("会话洞察");
    const hasProbeFailed =
      fileActivityStatus === "probe_failed" || sessionStatsStatus === "probe_failed";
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
    const diffAdd = workspace?.diffStat?.additions ?? 0;
    const diffDel = workspace?.diffStat?.deletions ?? 0;
    const hasHeaderDiff = diffAdd > 0 || diffDel > 0;
    const relativeActivity = formatRelativeTimeZh(node.agent.lastActivityAt, nowMs);

    const overflowMenuEntries: QuietMenuEntry[] = [
      {
        key: "rename",
        label: "重命名会话",
        icon: "Pencil",
        onPress: () => {
          setShowMoreMenu(false);
          store.openModal({
            owner: "brief",
            kind: "rename",
            agentId: node.agent.id,
            agentTitle: node.agent.title ?? "",
          });
        },
      },
      {
        key: "archive-agent",
        label: "归档当前会话",
        icon: "Archive",
        tone: "danger",
        separatorBefore: true,
        onPress: () => {
          setShowMoreMenu(false);
          store.openModal({
            owner: "brief",
            kind: "archive-agent",
            agentId: node.agent.id,
            agentTitle,
          });
        },
      },
      {
        key: "archive-workspace",
        label: "归档整个工作区",
        icon: "FolderArchive",
        tone: "danger",
        onPress: () => {
          setShowMoreMenu(false);
          store.openModal({
            owner: "brief",
            kind: "archive-workspace",
            workspaceId,
            workspaceTitle: workspace?.title || workspace?.name || workspaceId,
          });
        },
      },
    ];

    const headerMetaSegments: Array<{ key: string; node: React.ReactNode }> = [];
    if (wsDisplayTitle) {
      headerMetaSegments.push({
        key: "ws",
        node: (
          <Text numberOfLines={1} style={{ color: p.fgMuted, fontSize: p.fontXs, flexShrink: 1 }}>
            {wsDisplayTitle}
          </Text>
        ),
      });
    }
    if (cleanProjectLabel) {
      headerMetaSegments.push({
        key: "proj",
        node: (
          <Text numberOfLines={1} style={{ color: p.fgSubtle, fontSize: p.fontXs, flexShrink: 1 }}>
            {cleanProjectLabel}
          </Text>
        ),
      });
    }
    if (workspace?.branch) {
      headerMetaSegments.push({
        key: "branch",
        node: (
          <View style={styles.branchInline}>
            <Icon name="GitBranch" size={10} color={p.fgSubtle} />
            <Text
              numberOfLines={1}
              style={{
                color: p.fgSubtle,
                fontSize: p.fontXs,
                fontFamily: p.monoFont,
                flexShrink: 1,
              }}
            >
              {workspace.branch}
            </Text>
          </View>
        ),
      });
    }
    if (hasHeaderDiff) {
      headerMetaSegments.push({
        key: "diff",
        node: (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}>
            {diffAdd > 0 ? (
              <Text
                style={{
                  color: p.success,
                  fontSize: p.fontXs,
                  fontWeight: "600",
                  fontVariant: [...TABULAR_NUMS],
                }}
              >
                +{formatCompactCount(diffAdd)}
              </Text>
            ) : null}
            {diffDel > 0 ? (
              <Text
                style={{
                  color: p.danger,
                  fontSize: p.fontXs,
                  fontWeight: "600",
                  fontVariant: [...TABULAR_NUMS],
                }}
              >
                -{formatCompactCount(diffDel)}
              </Text>
            ) : null}
          </View>
        ),
      });
    }
    if (relativeActivity !== "—") {
      headerMetaSegments.push({
        key: "time",
        node: (
          <Text
            style={{
              color: p.fgSubtle,
              fontSize: p.fontXs,
              fontVariant: [...TABULAR_NUMS],
              flexShrink: 0,
            }}
          >
            {relativeActivity}
          </Text>
        ),
      });
    }

    return (
      <View
        ref={rootRef as never}
        style={[styles.root, { backgroundColor: p.surface0 }]}
        testID="cockpit-brief-panel"
        onLayout={(ev) => {
          const h = ev.nativeEvent?.layout?.height;
          if (typeof h === "number" && h > 0) setPanelHeight(h);
        }}
      >
        {shouldSubscribeSessionStats && node ? (
          <CompanionSessionStatsSubscriber
            agentId={node.agent.id}
            nonce={statsSubNonce}
            onSnapshot={handleCompanionStatsEvent}
            onSubError={handleCompanionStatsSubError}
            onSubClosed={handleCompanionStatsSubClosed}
          />
        ) : null}
        {/* Clean Focused Header: Agent Switcher + Essential High-Freq Controls + Safe Overflow Menu */}
        <View style={[styles.topBar, { borderBottomColor: p.hairline, backgroundColor: p.surface0 }]}>
          <View style={styles.rowBetween}>
            <Pressable
              disabled={workspaceAgents.length <= 1}
              onPress={() => {
                setShowMoreMenu(false);
                setShowAgentPicker((v) => !v);
              }}
              style={({ pressed }: PressState) => [
                styles.rowLead,
                { opacity: pressed && workspaceAgents.length > 1 ? 0.78 : 1 },
              ]}
            >
              <StatusSignalDot
                color={tone}
                size={6}
                hollow={node.bucket === "idle" || node.bucket === "dormant"}
                halo={node.bucket === "decision" || node.bucket === "running"}
              />
              <ProviderIcon
                provider={node.agent.provider}
                hostId={host.id}
                size={13}
                color={p.fgMuted}
              />
              <Text
                numberOfLines={1}
                style={{
                  color: p.fg,
                  fontSize: p.fontBase,
                  fontWeight: "600",
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {agentTitle}
              </Text>
              {workspaceAgents.length > 1 ? (
                <Icon
                  name={showAgentPicker ? "ChevronUp" : "ChevronDown"}
                  size={12}
                  color={p.fgSubtle}
                />
              ) : null}
            </Pressable>

            <View style={styles.toolbarActions}>
              {lockedAgentId ? (
                compact ? (
                  <CockpitIconButton
                    icon="LocateFixed"
                    size="xs"
                    tone="active"
                    compact={compact}
                    accessibilityLabel="跟随当前会话"
                    palette={p}
                    onPress={() => setLockedAgentId(null)}
                  />
                ) : (
                  <CockpitChip
                    label="跟随"
                    fgColor={p.accent}
                    bgColor={p.accentSoft}
                    borderColor={p.accentBorder}
                    palette={p}
                    onPress={() => setLockedAgentId(null)}
                  />
                )
              ) : null}

              {node.agent.status === "running" ? (
                <CockpitIconButton
                  icon="Square"
                  label={compact ? undefined : "停止"}
                  size="xs"
                  tone="danger"
                  compact={compact}
                  accessibilityLabel="中断"
                  palette={p}
                  onPress={async () => {
                    try {
                      await stopAgent({ agentId: node.agent.id });
                      toast.show("已发送中断信号", { variant: "info" });
                    } catch (err) {
                      toast.error(err instanceof Error ? err.message : String(err));
                    }
                  }}
                />
              ) : null}

              <CockpitIconButton
                icon={node.isUnread ? "Check" : "EyeOff"}
                tone={node.isUnread ? "active" : "ghost"}
                compact={compact}
                accessibilityLabel={node.isUnread ? "标已读" : "保持未读"}
                palette={p}
                onPress={() =>
                  void handlePatchReceipt(
                    node.isUnread
                      ? { agentId: node.agent.id, markRead: true }
                      : { agentId: node.agent.id, keepUnread: true },
                  )
                }
              />

              <CockpitIconButton
                icon="Pin"
                tone={node.receipt.pinned ? "active" : "ghost"}
                compact={compact}
                accessibilityLabel={node.receipt.pinned ? "取消置顶" : "置顶"}
                palette={p}
                onPress={() =>
                  void handlePatchReceipt({
                    agentId: node.agent.id,
                    pinned: !node.receipt.pinned,
                  })
                }
              />

              <CockpitIconButton
                icon="RefreshCw"
                tone={loadingBrief ? "active" : "ghost"}
                compact={compact}
                accessibilityLabel="刷新简报"
                palette={p}
                onPress={() => {
                  void fetchBrief(node.agent.id, true);
                  runCompanionProbe();
                }}
              />

              <CockpitIconButton
                icon="MoreHorizontal"
                tone={showMoreMenu ? "active" : "ghost"}
                compact={compact}
                accessibilityLabel="更多操作"
                palette={p}
                onPress={() => {
                  setShowAgentPicker(false);
                  setShowMoreMenu((v) => !v);
                }}
              />
            </View>
          </View>

          {headerMetaSegments.length > 0 ? (
            <View style={styles.metaLine}>
              {headerMetaSegments.map((seg, idx) => (
                <View key={seg.key} style={{ flexDirection: "row", alignItems: "center", gap: 5, maxWidth: "100%" }}>
                  {idx > 0 ? (
                    <Text style={{ color: p.fgSubtle, fontSize: p.fontXs, opacity: 0.55 }}>·</Text>
                  ) : null}
                  {seg.node}
                </View>
              ))}
            </View>
          ) : null}

          {showAgentPicker && workspaceAgents.length > 1 ? (
            <View
              testID="cockpit-brief-agent-picker"
              style={[
                styles.pickerList,
                { borderColor: p.borderSoft, backgroundColor: p.surface1 },
              ]}
            >
              <ScrollView style={{ maxHeight: 210 }} contentContainerStyle={{ gap: 2 }}>
                {workspaceAgents.map((a) => {
                  const selected = a.id === node.agent.id;
                  const candidate = triage.allNodesById.get(a.id);
                  const cTone = candidate ? bucketToneColor(candidate.bucket, p) : p.fgSubtle;
                  return (
                    <Pressable
                      key={a.id}
                      onPress={() => {
                        setLockedAgentId(a.id === focusedAgentId ? null : a.id);
                        setShowAgentPicker(false);
                      }}
                      style={({ pressed, hovered }: PressState) => [
                        styles.pickerRow,
                        {
                          backgroundColor: selected
                            ? p.surfaceSelected
                            : hovered
                              ? p.surfaceHover
                              : "transparent",
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <View style={styles.rowLead}>
                        <StatusSignalDot
                          color={cTone}
                          size={5}
                          hollow={!candidate || candidate.bucket === "idle" || candidate.bucket === "dormant"}
                        />
                        <ProviderIcon provider={a.provider} hostId={host.id} size={11} color={p.fgMuted} />
                        <Text
                          numberOfLines={1}
                          style={{
                            color: selected ? p.fg : p.fgSecondary,
                            fontSize: p.fontSm,
                            fontWeight: selected ? "600" : "400",
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          {a.title?.trim() || a.id.slice(0, 8)}
                        </Text>
                      </View>
                      {selected ? <Icon name="Check" size={12} color={p.accent} /> : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}

          {showMoreMenu ? (
            <QuietActionMenu
              testID="cockpit-brief-more-menu"
              palette={p}
              entries={overflowMenuEntries}
            />
          ) : null}
        </View>

        {/* Contextual Priority Scroll Body (ZERO empty boilerplate blocks!) */}
        <ScrollView style={styles.root}>
          <View style={styles.body}>
            {/* 1. Pending Permissions / Inline Structured Questions */}
            {pendingPermissions.length > 0 ? (
              <View style={[styles.callout, { backgroundColor: p.warningTint }]}>
                <View style={[styles.calloutStripe, { backgroundColor: p.warning }]} />
                <View style={{ paddingLeft: 4, gap: 8 }}>
                  <View style={styles.rowBetween}>
                    <View style={styles.rowLead}>
                      <Icon name="ShieldAlert" size={13} color={p.warning} />
                      <Text
                        style={{
                          color: p.warning,
                          fontSize: p.fontSm,
                          fontWeight: "600",
                          fontVariant: [...TABULAR_NUMS],
                        }}
                      >
                        待决策请求（{pendingPermissions.length}）
                      </Text>
                    </View>
                    <Text style={{ color: p.fgSubtle, fontSize: p.fontXs }}>逐条确认</Text>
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
              </View>
            ) : null}

            {/* 2. Stuck / Error Alert */}
            {node.stuckReason || node.hasActiveError || activeLedger?.lastError ? (
              <View style={[styles.callout, { backgroundColor: p.dangerTint }]} testID="cockpit-brief-alert-callout">
                <View style={[styles.calloutStripe, { backgroundColor: p.danger }]} />
                <View style={{ paddingLeft: 4, gap: 6 }}>
                  <View style={styles.rowBetween}>
                    <View style={styles.rowLead}>
                      <Icon name="AlertTriangle" size={13} color={p.danger} />
                      <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>
                        {node.stuckReason ? "疑似卡滞告警" : "执行出错"}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                      {node.stuckReason && activeLedger?.activeTurn?.turnId ? (
                        <CockpitChip
                          label="忽略本轮"
                          bgColor={p.surface0}
                          palette={p}
                          onPress={() =>
                            void handlePatchReceipt({
                              agentId: node.agent.id,
                              dismissStuckTurnId: activeLedger.activeTurn?.turnId ?? null,
                            })
                          }
                        />
                      ) : null}
                      {node.hasActiveError || activeLedger?.lastError ? (
                        <CockpitChip
                          label="解除出错"
                          fgColor={p.danger}
                          bgColor={p.surface0}
                          borderColor={p.dangerBorder}
                          palette={p}
                          testID="cockpit-brief-dismiss-error"
                          onPress={() =>
                            void handlePatchReceipt({
                              agentId: node.agent.id,
                              dismissError: true,
                              dismissErrorAt: node.agent.lastActivityAt,
                              expectedUnreadVersion: node.receipt.unreadVersion,
                              expectedTurnId: node.ledger.latestTurnId,
                            })
                          }
                        />
                      ) : null}
                    </View>
                  </View>
                  <Text style={{ color: p.fg, fontSize: p.fontSm, lineHeight: 18 }}>
                    {activeLedger?.lastError || node.headline}
                  </Text>
                </View>
              </View>
            ) : null}

            {/* 3. Latest Turn Progress & Optional AI One-Liner */}
            <View style={[styles.section, { borderBottomColor: p.hairline }]}>
              <SectionHeader
                title="最新进展"
                palette={p}
                trailing={
                  <CockpitIconButton
                    icon="Sparkles"
                    label={generatingAi || validBrief?.aiSummaryInFlight ? "生成中…" : "AI 复盘本轮"}
                    size="xs"
                    tone="active"
                    disabled={generatingAi || Boolean(validBrief?.aiSummaryInFlight)}
                    accessibilityLabel="AI 复盘本轮"
                    palette={p}
                    onPress={() => void handleGenerateAi()}
                  />
                }
              />

              {aiSummary ? (
                <View style={[styles.aiCallout, { borderLeftColor: p.accent }]}>
                  <Text style={{ color: p.fg, fontSize: p.fontSm, fontWeight: "600", lineHeight: 18 }}>
                    {aiSummary.progress}
                  </Text>
                  <Text style={{ color: p.fgMuted, fontSize: p.fontSm, lineHeight: 17 }}>
                    下一步：{aiSummary.nextStep}
                  </Text>
                  {aiSummary.suggestedReplies.length > 0 ? (
                    <View style={styles.wrapRow}>
                      {aiSummary.suggestedReplies.map((suggestion, idx) => (
                        <CockpitChip
                          key={idx}
                          label={`↳ ${suggestion}`}
                          multiline
                          fgColor={p.accent}
                          bgColor={p.accentSoft}
                          borderColor={p.accentBorder}
                          palette={p}
                          onPress={() => void handleSendReply(suggestion, "queue")}
                        />
                      ))}
                    </View>
                  ) : null}
                </View>
              ) : aiSummaryError ? (
                <View
                  style={[styles.rowBetween, { paddingVertical: 2 }]}
                  testID="cockpit-ai-summary-error"
                >
                  <Text style={{ color: p.fgMuted, fontSize: p.fontXs, flex: 1, minWidth: 0, lineHeight: 16 }}>
                    自动复盘失败：{aiSummaryError.message}
                  </Text>
                  <CockpitChip
                    label="重试"
                    fgColor={p.accent}
                    palette={p}
                    onPress={() => void handleGenerateAi()}
                  />
                </View>
              ) : null}

              {summary ? (
                <View style={{ gap: 4 }}>
                  <Text
                    numberOfLines={expandSummaryExcerpt ? undefined : 4}
                    style={{ color: p.fgSecondary, fontSize: p.fontSm, lineHeight: 19 }}
                  >
                    {summary.latestReplyExcerpt || "（本轮尚无助手正文输出）"}
                  </Text>
                  {summary.latestReplyExcerpt && summary.latestReplyExcerpt.length > 140 ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setExpandSummaryExcerpt((v) => !v)}
                      style={({ pressed }: PressState) => ({
                        alignSelf: "flex-start",
                        opacity: pressed ? 0.72 : 1,
                      })}
                    >
                      <Text style={{ color: p.fgSubtle, fontSize: p.fontXs, fontWeight: "500" }}>
                        {expandSummaryExcerpt ? "收起摘录" : "展开完整摘录"}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : (
                <Text style={{ color: p.fgSubtle, fontSize: p.fontSm }}>
                  暂无最新轮次摘录，点击右上角刷新获取。
                </Text>
              )}
            </View>

            {/* 4. Background Work (Rendered only when non-empty; message queue is docked directly above composer) */}
            <BackgroundWorkSection
              backgroundWorkItems={validBrief?.backgroundWorkItems ?? []}
              palette={p}
              onStopBg={async (itemId) => {
                try {
                  await stopBackgroundWork({ agentId: node.agent.id, itemId });
                  toast.show("已停止后台任务", { variant: "info" });
                  void fetchBrief(node.agent.id, false);
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err));
                }
              }}
            />

            {/* 5. Dual-Layer Subagent & Parent-Child Hierarchy (Hidden when empty!) */}
            <SubagentHierarchySection
              node={node}
              hostId={host.id}
              palette={p}
              onOpenAgent={(agentId, serverId) => {
                navigation?.openAgent({ agentId, serverId });
              }}
              onDetachChild={(childId) => void handleDetachChild(childId)}
            />

            {/* 7. Unified Compact Companion Insights & File Activity */}
            <CompanionInsightsSection
              sessionStatsStatus={sessionStatsStatus}
              fileActivityStatus={fileActivityStatus}
              visibleCompanionStats={visibleCompanionStats}
              sessionStatsError={sessionStatsError}
              isInitializing={isSessionStatsPendingInit}
              onOpenSessionStats={handleOpenSessionStats}
              onOpenFileActivity={handleOpenFileActivity}
              onRetrySessionStats={() => void refreshCompanionSessionStats(node.agent.id)}
              palette={p}
            />

            {/* 8. Compact Flow Tag & Snooze Control */}
            <FlowAndSnoozeSection
              flowTag={node.receipt.flowTag}
              snoozedUntil={node.receipt.snoozedUntil}
              isSnoozeExpired={node.isSnoozeExpired}
              isDecisionBlocked={isDecisionBlocked}
              defaultSnoozeMinutes={preferences.defaultSnoozeMinutes}
              nowMs={nowMs}
              palette={p}
              onSelectFlowTag={(tag) =>
                void handlePatchReceipt({ agentId: node.agent.id, flowTag: tag })
              }
              onSnoozeMinutes={(minutes) =>
                void handlePatchReceipt({
                  agentId: node.agent.id,
                  snoozedUntil: new Date(Date.now() + minutes * 60_000).toISOString(),
                })
              }
              onClearSnooze={() =>
                void handlePatchReceipt({ agentId: node.agent.id, snoozedUntil: null })
              }
              onMarkRead={() =>
                void handlePatchReceipt({ agentId: node.agent.id, markRead: true })
              }
            />

            {/* 9. Low-Profile Companion Unavailable / Probe Failure Notice */}
            <CompanionUnavailableNotice
              unavailableCompanions={unavailableCompanions}
              hasProbeFailed={hasProbeFailed}
              canOpenSettings={Boolean(client)}
              palette={p}
              onRetryProbe={runCompanionProbe}
              onOpenSettings={() => client?.openSettings("zeonest-features")}
            />
          </View>
        </ScrollView>

        {/* Signature: Unified Docked Queue + Auto-Growing Expandable Composer Tray */}
        <DockedComposerTray
          agentId={node.agent.id}
          text={replyText}
          behavior={replyBehavior}
          sending={sendingReply}
          compact={compact}
          panelHeight={panelHeight}
          queueItems={validBrief?.queueItems ?? []}
          recoveryItems={queueRecoveryByAgent[node.agent.id] ?? []}
          resendingRecoveryId={resendingRecoveryId}
          needsRefresh={Boolean(queueNeedsRefreshByAgent[node.agent.id])}
          editingQueue={editingQueue}
          vanishedEditDraft={vanishedEditDraftByAgent[node.agent.id] ?? null}
          palette={p}
          onChangeText={setReplyTextForCurrent}
          onChangeBehavior={setReplyBehaviorForCurrent}
          onSend={() => void handleSendReply()}
          onRefreshQueue={() => void fetchBrief(node.agent.id, true)}
          onStartEditQueue={(item) => {
            setEditingQueue({
              agentId: node.agent.id,
              messageId: item.messageId,
              text: item.rawText ?? "",
              saving: false,
              gen: ++queueEditGenRef.current,
            });
          }}
          onChangeEditQueueText={(text) =>
            setEditingQueue((prev) => (prev ? { ...prev, text } : null))
          }
          onCancelEditQueue={() => setEditingQueue(null)}
          onSaveEditQueue={() => void handleSaveQueueEdit()}
          onBlockedEditTip={(reason) => toast.show(reason, { variant: "info" })}
          onPromoteQueue={async (messageId) => {
            try {
              const res = await manageQueue({
                action: "promote",
                agentId: node.agent.id,
                messageId,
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
          onWithdrawQueue={async (messageId) => {
            try {
              const res = await manageQueue({
                action: "withdraw",
                agentId: node.agent.id,
                messageId,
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
          onFillRecoveryToReply={(recoveredText) => {
            setReplyDraftsByAgent((prev) => ({
              ...prev,
              [node.agent.id]: { text: recoveredText, behavior: "queue" },
            }));
            toast.show("已将原文填入底部快捷回复框", { variant: "info" });
          }}
          onResendRecovery={(item) => void handleResendRecoveryItem(node.agent.id, item)}
          onDismissRecovery={(id) => void handleDismissRecoveryItem(node.agent.id, id)}
          onFillVanishedDraftToReply={(draftText) => {
            setReplyDraftsByAgent((prev) => ({
              ...prev,
              [node.agent.id]: { text: draftText, behavior: "queue" },
            }));
            setVanishedEditDraftByAgent((prev) => {
              const copy = { ...prev };
              delete copy[node.agent.id];
              return copy;
            });
            toast.show("已将草稿填入底部快捷回复框", { variant: "info" });
          }}
          onDismissVanishedDraft={() => {
            setVanishedEditDraftByAgent((prev) => {
              const copy = { ...prev };
              delete copy[node.agent.id];
              return copy;
            });
          }}
        />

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
