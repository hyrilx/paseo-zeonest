import {
  usePaseo,
  useRpc,
  useSettings,
  useWorkspaceLayout,
  type PluginWorkspaceLayoutState,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { Icon, ProviderIcon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  FLOW_TAG_LABELS,
  autoReadReceiptRpc,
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
  type FlowTag,
  type PendingPermissionItem,
} from "../../shared/contracts";
import {
  cockpitPreferences,
  defaultCockpitPreferences,
} from "../../shared/settings";
import {
  buildCockpitTriage,
  formatRelativeTimeZh,
  type TriagedAgentNode,
} from "../../shared/triage";
import type { CockpitClientStore } from "../cockpit-store";
import { SingleHostRosterCollector, useRosterSnapshot, type RosterBus } from "../roster";
import { CockpitModals } from "./cockpit-modals";
import { bucketToneColor, buildCockpitPalette, type CockpitPalette } from "./cockpit-theme";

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

/**
 * Strictly returns the Agent currently focused in the active main tab/pane — NEVER falls back
 * to unfocused split panes (used exclusively to gate automatic read receipts, R2-P1-1).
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
    gap: 5,
  },
  body: {
    padding: 12,
    gap: 12,
  },
  section: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    gap: 8,
  },
  sectionTitle: {
    fontWeight: "600",
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    flexShrink: 0,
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
    paddingHorizontal: 8,
    paddingVertical: 4,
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
  itemRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingVertical: 4,
    borderTopWidth: 1,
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
  store: CockpitClientStore;
  rosterBus: RosterBus;
}

export function createCockpitBriefPanel({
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

    const [lockedAgentId, setLockedAgentId] = useState<string | null>(null);
    // Track the watch revision at which each brief was fetched so a newer authoritative watch push
    // clearing pendingPermissions or aiSummary is NEVER overridden by an older cached brief (R3-P1-4)!
    const [briefRecord, setBriefRecord] = useState<{ data: AgentBrief; watchRevision: number } | null>(null);
    const brief = briefRecord?.data ?? null;
    const [loadingBrief, setLoadingBrief] = useState(false);
    // Isolate reply text & send behavior strictly per agentId so switching focus never leaks drafts/interrupt (P0-5)!
    const [replyDraftsByAgent, setReplyDraftsByAgent] = useState<
      Record<string, { text: string; behavior: CockpitTurnBehavior }>
    >({});
    const [sendingReply, setSendingReply] = useState(false);
    const [generatingAi, setGeneratingAi] = useState(false);
    const [showAgentPicker, setShowAgentPicker] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const collectorId = useId();
    const briefReqIdRef = useRef(0);
    const activeTargetIdRef = useRef<string | null>(null);

    // Anchor installation hostId, active brief mount count, preferences, and fallback roster collector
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
      async (agentId: string, forceRefresh = false) => {
        // Reject non-current target refreshes BEFORE bumping briefReqIdRef so late callbacks
        // from an old agent's send/permission action NEVER invalidate the newly focused agent's load (R2-P1-2)!
        if (activeTargetIdRef.current !== agentId) {
          return;
        }
        const reqId = ++briefReqIdRef.current;
        const watchRevAtStart = store.getState().watch.revision;
        setLoadingBrief(true);
        try {
          const data = await getAgentBrief({ agentId, forceRefresh });
          // Drop stale or cross-agent responses arriving out of order (P0-5)!
          if (reqId !== briefReqIdRef.current || activeTargetIdRef.current !== agentId) {
            return;
          }
          setBriefRecord({ data, watchRevision: watchRevAtStart });
        } catch {
          // keep previous valid view cleanly
        } finally {
          if (reqId === briefReqIdRef.current) {
            setLoadingBrief(false);
          }
        }
      },
      [getAgentBrief],
    );

    useEffect(() => {
      // Clear mismatched brief immediately when switching target agent (P0-5)
      setBriefRecord((prev) => (prev && prev.data.agentId === resolvedAgentId ? prev : null));
      if (!resolvedAgentId) {
        return;
      }
      void fetchBrief(resolvedAgentId, false);
    }, [resolvedAgentId, state.watch.revision, fetchBrief]);

    // Conditional auto-read ONLY when panel is visible, unlocked, target equals the STRICTLY focused main pane
    // (never an unfocused split pane!), and no turn is running (R2-P1-1)!
    const canAutoRead =
      isPanelVisible &&
      lockedAgentId === null &&
      strictlyFocusedAgentId !== null &&
      node !== null &&
      node.agent.id === strictlyFocusedAgentId &&
      node.agent.hostId === host.id &&
      node.ledger.activeTurn === null;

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
      autoReadReceipt,
    ]);

    const handlePermissionAction = async (
      perm: PendingPermissionItem,
      behavior: "allow" | "deny",
      selectedActionId?: string,
    ) => {
      if (!node) return;
      const targetId = node.agent.id;
      try {
        const res = await respondPermission({
          agentId: targetId,
          requestId: perm.id,
          behavior,
          selectedActionId,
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

    const handleDetachChild = async (childId: string) => {
      try {
        await paseo.agents.ref(childId).detach();
        toast.show("子 Agent 已独立", { variant: "success" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

    // Bind cached brief strictly to current agentId, live watch turn identity, AND watch revision (R2-P0 & R3-P1-4)!
    // When watch has an authoritative ledger newer than the cached brief (state.watch.revision > briefRecord.watchRevision),
    // respect watch's explicit empty pendingPermissions / null aiSummary — NEVER fall back to older cached brief fields!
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

    // Keep SingleHostRosterCollector in the common shell ABOVE the empty-state return so
    // an initially empty workspace panel never starves roster collection (P1-2)!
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

    return (
      <View style={[styles.root, { backgroundColor: p.surface0 }]} testID="cockpit-brief-panel">
        {/* Header & Agent Switcher */}
        <View style={[styles.topBar, { borderBottomColor: p.border, backgroundColor: p.surface1 }]}>
          <View style={styles.rowBetween}>
            <Pressable
              onPress={() => setShowAgentPicker((v) => !v)}
              style={styles.rowGap}
            >
              <View style={[styles.dot, { backgroundColor: tone }]} />
              <ProviderIcon
                provider={node.agent.provider}
                hostId={host.id}
                size={14}
                color={p.fgMuted}
              />
              <Text numberOfLines={1} style={{ color: p.fg, fontSize: p.fontBase, fontWeight: "600", flexShrink: 1 }}>
                {agentTitle}
              </Text>
              <Icon name="ChevronDown" size={12} color={p.fgMuted} />
            </Pressable>

            <View style={styles.rowGap}>
              {lockedAgentId ? (
                <Pressable
                  onPress={() => setLockedAgentId(null)}
                  style={[styles.pill, { borderColor: p.accent, backgroundColor: p.surface2 }]}
                >
                  <Text style={{ color: p.accent, fontSize: p.fontSm }}>跟随当前</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityLabel="刷新简报"
                onPress={() => void fetchBrief(node.agent.id, true)}
                style={[styles.pill, { borderColor: p.border, backgroundColor: p.surface0 }]}
              >
                <Icon name="RefreshCw" size={12} color={loadingBrief ? p.accent : p.fgMuted} />
              </Pressable>
            </View>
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
                        borderColor: selected ? p.accent : p.border,
                        backgroundColor: selected ? p.surface2 : p.surface0,
                      },
                    ]}
                  >
                    <Text numberOfLines={1} style={{ color: p.fg, fontSize: p.fontSm }}>
                      {a.title?.trim() || a.id.slice(0, 8)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {/* Quick control toolbar */}
          <View style={styles.wrapRow}>
            {node.agent.status === "running" ? (
              <Pressable
                onPress={async () => {
                  try {
                    await stopAgent({ agentId: node.agent.id });
                    toast.show("已发送中断信号", { variant: "info" });
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : String(err));
                  }
                }}
                style={[styles.actionBtn, { borderColor: p.danger, backgroundColor: p.surface0 }]}
              >
                <Icon name="Square" size={11} color={p.danger} />
                <Text style={{ color: p.danger, fontSize: p.fontSm }}>中断</Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() =>
                void handlePatchReceipt(
                  node.isUnread
                    ? { agentId: node.agent.id, markRead: true }
                    : { agentId: node.agent.id, keepUnread: true },
                )
              }
              style={[styles.actionBtn, { borderColor: p.border, backgroundColor: p.surface0 }]}
            >
              <Icon name={node.isUnread ? "Check" : "EyeOff"} size={11} color={p.fg} />
              <Text style={{ color: p.fg, fontSize: p.fontSm }}>
                {node.isUnread ? "标已读" : "保持未读"}
              </Text>
            </Pressable>

            <Pressable
              onPress={() =>
                void handlePatchReceipt({
                  agentId: node.agent.id,
                  pinned: !node.receipt.pinned,
                })
              }
              style={[
                styles.actionBtn,
                {
                  borderColor: node.receipt.pinned ? p.accent : p.border,
                  backgroundColor: p.surface0,
                },
              ]}
            >
              <Icon name="Pin" size={11} color={node.receipt.pinned ? p.accent : p.fgMuted} />
              <Text style={{ color: node.receipt.pinned ? p.accent : p.fg, fontSize: p.fontSm }}>
                {node.receipt.pinned ? "取消置顶" : "置顶"}
              </Text>
            </Pressable>

            <Pressable
              onPress={() =>
                store.openModal({
                  owner: "brief",
                  kind: "rename",
                  agentId: node.agent.id,
                  agentTitle: node.agent.title ?? "",
                })
              }
              style={[styles.actionBtn, { borderColor: p.border, backgroundColor: p.surface0 }]}
            >
              <Icon name="Pencil" size={11} color={p.fgMuted} />
              <Text style={{ color: p.fg, fontSize: p.fontSm }}>改名</Text>
            </Pressable>

            <Pressable
              onPress={() =>
                store.openModal({
                  owner: "brief",
                  kind: "archive-agent",
                  agentId: node.agent.id,
                  agentTitle,
                })
              }
              style={[styles.actionBtn, { borderColor: p.border, backgroundColor: p.surface0 }]}
            >
              <Icon name="Archive" size={11} color={p.fgMuted} />
              <Text style={{ color: p.fg, fontSize: p.fontSm }}>归档</Text>
            </Pressable>
          </View>
        </View>

        <ScrollView style={{ flex: 1 }}>
          <View style={styles.body}>
            {/* 1. Pending Permissions (strictly single-item, native actions preserved!) */}
            {pendingPermissions.length > 0 ? (
              <View
                style={[
                  styles.section,
                  { borderColor: p.warning, backgroundColor: p.surface1 },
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
                    key={perm.id}
                    perm={perm}
                    palette={p}
                    onAction={(behavior, actionId) =>
                      void handlePermissionAction(perm, behavior, actionId)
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
                  { borderColor: p.danger, backgroundColor: p.surface1 },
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

            {/* 3. Deterministic Latest Turn Summary + Optional AI One-Liner */}
            <View style={[styles.section, { borderColor: p.border, backgroundColor: p.surface1 }]}>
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
                    styles.actionBtn,
                    {
                      borderColor: p.border,
                      backgroundColor: p.surface0,
                      opacity: generatingAi || validBrief?.aiSummaryInFlight ? 0.5 : 1,
                    },
                  ]}
                >
                  <Icon name="Sparkles" size={11} color={p.accent} />
                  <Text style={{ color: p.fg, fontSize: p.fontSm }}>
                    {generatingAi || validBrief?.aiSummaryInFlight ? "生成中…" : "AI 复盘本轮"}
                  </Text>
                </Pressable>
              </View>

              {aiSummary ? (
                <View
                  style={{
                    borderWidth: 1,
                    borderColor: p.border,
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
                            { borderColor: p.accent, backgroundColor: p.surface1 },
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
                <View style={{ gap: 4 }}>
                  <Text style={{ color: p.fg, fontSize: p.fontSm, lineHeight: 18 }}>
                    {summary.latestReplyExcerpt || "（本轮尚无助手正文输出）"}
                  </Text>
                  <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                    工具调用 {summary.toolStats.total} 次
                    {summary.toolStats.failed > 0 ? `（失败 ${summary.toolStats.failed}）` : ""}
                    {summary.lastToolSummary ? ` · ${summary.lastToolSummary}` : ""}
                  </Text>
                </View>
              ) : (
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                  暂无最新轮次摘录，点击右上刷新获取。
                </Text>
              )}

              {validBrief?.lastUsage ? (
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                  用量：入 {validBrief.lastUsage.inputTokens ?? 0} / 出 {validBrief.lastUsage.outputTokens ?? 0}
                  {typeof validBrief.lastUsage.totalCostUsd === "number"
                    ? ` · $${validBrief.lastUsage.totalCostUsd.toFixed(4)}`
                    : ""}
                </Text>
              ) : null}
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

            {/* 5. Workspace diffStat & Touched Files */}
            <View style={[styles.section, { borderColor: p.border, backgroundColor: p.surface1 }]}>
              <View style={styles.rowBetween}>
                <Text style={[styles.sectionTitle, { color: p.fg, fontSize: p.fontBase }]}>
                  变更与本轮文件
                </Text>
                {workspace?.diffStat ? (
                  <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                    +{workspace.diffStat.additions} / -{workspace.diffStat.deletions}
                  </Text>
                ) : null}
              </View>
              {workspace?.branch ? (
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                  分支：{workspace.branch}
                </Text>
              ) : null}
              {summary && summary.touchedFiles.length > 0 ? (
                summary.touchedFiles.map((file) => (
                  <Pressable
                    key={`${file.kind}:${file.path}`}
                    onPress={() => {
                      try {
                        workspaceLayout.open({
                          panelId: "paseo/file",
                          params: { path: file.path },
                        });
                      } catch {
                        // ignore
                      }
                    }}
                    style={[styles.itemRow, { borderTopColor: p.border }]}
                  >
                    <Text
                      numberOfLines={1}
                      style={{ color: p.fg, fontSize: p.fontSm, flex: 1, minWidth: 0 }}
                    >
                      {file.path}
                    </Text>
                    <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>{file.kind}</Text>
                  </Pressable>
                ))
              ) : (
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                  本轮暂无记录到的文件读写操作。
                </Text>
              )}
            </View>

            {/* 6. Subagent Hierarchy */}
            {node.children.length > 0 || node.agent.parentAgentId ? (
              <View style={[styles.section, { borderColor: p.border, backgroundColor: p.surface1 }]}>
                <Text style={[styles.sectionTitle, { color: p.fg, fontSize: p.fontBase }]}>
                  父子 Agent 链路
                </Text>
                {node.agent.parentAgentId ? (
                  <Pressable
                    onPress={() =>
                      navigation?.openAgent({
                        agentId: node.agent.parentAgentId!,
                        serverId: host.id,
                      })
                    }
                    style={[styles.actionBtn, { borderColor: p.border, backgroundColor: p.surface0 }]}
                  >
                    <Icon name="CornerLeftUp" size={12} color={p.accent} />
                    <Text style={{ color: p.accent, fontSize: p.fontSm }}>回到上级父会话</Text>
                  </Pressable>
                ) : null}
                {node.children.map((child) => (
                  <View
                    key={child.agent.id}
                    style={[styles.itemRow, { borderTopColor: p.border }]}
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
                        style={{ color: p.fg, fontSize: p.fontSm, flexShrink: 1 }}
                      >
                        {child.agent.title?.trim() || child.agent.id.slice(0, 8)}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void handleDetachChild(child.agent.id)}
                      style={[styles.pill, { borderColor: p.border, backgroundColor: p.surface0 }]}
                    >
                      <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>独立</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : null}

            {/* 7. Queue & Background Work (strictly bound to validBrief for current agent!) */}
            {(validBrief?.queueItems.length ?? 0) > 0 || (validBrief?.backgroundWorkItems.length ?? 0) > 0 ? (
              <View style={[styles.section, { borderColor: p.border, backgroundColor: p.surface1 }]}>
                <Text style={[styles.sectionTitle, { color: p.fg, fontSize: p.fontBase }]}>
                  排队消息与后台任务
                </Text>
                {(validBrief?.queueItems ?? []).map((q) => (
                  <View key={q.messageId} style={[styles.itemRow, { borderTopColor: p.border }]}>
                    <Text
                      numberOfLines={2}
                      style={{ color: p.fg, fontSize: p.fontSm, flex: 1, minWidth: 0 }}
                    >
                      {q.text}
                    </Text>
                    <View style={styles.rowGap}>
                      <Pressable
                        onPress={async () => {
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
                        style={[styles.pill, { borderColor: p.border, backgroundColor: p.surface0 }]}
                      >
                        <Text style={{ color: p.accent, fontSize: p.fontSm }}>插队</Text>
                      </Pressable>
                      <Pressable
                        onPress={async () => {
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
                ))}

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
                      style={[styles.pill, { borderColor: p.danger, backgroundColor: p.surface0 }]}
                    >
                      <Text style={{ color: p.danger, fontSize: p.fontSm }}>停止</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : null}

            {/* 8. Triage Flow Tag, Snooze & Workspace Archive */}
            <View style={[styles.section, { borderColor: p.border, backgroundColor: p.surface1 }]}>
              <Text style={[styles.sectionTitle, { color: p.fg, fontSize: p.fontBase }]}>
                流程状态与稍后处理
              </Text>
              <View style={styles.wrapRow}>
                {FLOW_TAGS.map((tag) => {
                  const active = node.receipt.flowTag === tag;
                  return (
                    <Pressable
                      key={tag}
                      onPress={() =>
                        void handlePatchReceipt({ agentId: node.agent.id, flowTag: tag })
                      }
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
                          color: active ? p.accentFg : p.fg,
                          fontSize: p.fontSm,
                        }}
                      >
                        {FLOW_TAG_LABELS[tag]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={styles.wrapRow}>
                {SNOOZE_PRESETS.map((preset) => {
                  const isDefault = preset.minutes === preferences.defaultSnoozeMinutes;
                  return (
                    <Pressable
                      key={preset.minutes}
                      onPress={() =>
                        void handlePatchReceipt({
                          agentId: node.agent.id,
                          snoozedUntil: new Date(Date.now() + preset.minutes * 60_000).toISOString(),
                        })
                      }
                      style={[
                        styles.actionBtn,
                        {
                          borderColor: isDefault ? p.accent : p.border,
                          backgroundColor: p.surface0,
                        },
                      ]}
                    >
                      <Icon name="Clock" size={11} color={isDefault ? p.accent : p.fgMuted} />
                      <Text
                        style={{
                          color: isDefault ? p.accent : p.fg,
                          fontSize: p.fontSm,
                          fontWeight: isDefault ? "600" : "400",
                        }}
                      >
                        稍后 {preset.label}
                        {isDefault ? " (默认)" : ""}
                      </Text>
                    </Pressable>
                  );
                })}
                {node.isSnoozed ? (
                  <Pressable
                    onPress={() =>
                      void handlePatchReceipt({
                        agentId: node.agent.id,
                        snoozedUntil: null,
                      })
                    }
                    style={[styles.actionBtn, { borderColor: p.accent, backgroundColor: p.surface0 }]}
                  >
                    <Text style={{ color: p.accent, fontSize: p.fontSm }}>取消稍后</Text>
                  </Pressable>
                ) : null}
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
                  style={[styles.actionBtn, { borderColor: p.border, backgroundColor: p.surface0 }]}
                >
                  <Icon name="FolderArchive" size={11} color={p.danger} />
                  <Text style={{ color: p.danger, fontSize: p.fontSm }}>归档工作区</Text>
                </Pressable>
              </View>
            </View>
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
  perm,
  palette: p,
  onAction,
  onOpenNative,
}: {
  perm: PendingPermissionItem;
  palette: CockpitPalette;
  onAction: (behavior: "allow" | "deny", selectedActionId?: string) => void;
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
        <Text style={{ color: p.fg, fontSize: p.fontSm, fontWeight: "600", flex: 1 }}>
          [{kindLabel}] {perm.title || perm.name}
        </Text>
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
      {perm.description ? (
        <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
          {perm.description}
        </Text>
      ) : null}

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
                  borderColor: p.danger,
                  backgroundColor: p.surface1,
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
                    borderColor: isDanger ? p.danger : isPrimary ? p.accent : p.border,
                    backgroundColor: isPrimary && !isDanger ? p.accent : p.surface1,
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
                  borderColor: p.danger,
                  backgroundColor: p.surface1,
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
    </View>
  );
}
