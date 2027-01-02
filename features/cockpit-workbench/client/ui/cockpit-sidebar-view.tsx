import {
  useRpc,
  useSettings,
  type AgentRef,
  type PluginClientContext,
  type PluginSidebarViewProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View, type TextInput as NativeTextInput } from "react-native";
import {
  autoReadReceiptRpc,
  enrichAgentsRpc,
  markAllReadRpc,
  stopAgentRpc,
  updateReceiptRpc,
} from "../../shared/contracts";
import {
  COCKPIT_BRIEF_PANEL_ID,
  COCKPIT_SETTINGS_ID,
  COCKPIT_SIDEBAR_VIEW_ID,
  cockpitPreferences,
  defaultCockpitPreferences,
} from "../../shared/settings";
import {
  COCKPIT_BUCKET_LABELS,
  buildCockpitTriage,
  formatSnoozeRemainingZh,
  pickNextUrgentAgentId,
  type CockpitBucket,
  type TriagedAgentNode,
} from "../../shared/triage";
import {
  shouldAutoOpenBrief,
  type CockpitClientStore,
} from "../cockpit-store";
import { SingleHostRosterCollector, useRosterSnapshot, type RosterBus } from "../roster";
import {
  isCockpitWindowVisibleAndFocused,
  subscribeCockpitWebShortcuts,
  subscribeCockpitWindowFocus,
} from "../web";
import { selectStrictlyFocusedAgentId } from "./cockpit-brief-panel";
import { CockpitModals } from "./cockpit-modals";
import {
  CockpitChip,
  CockpitIconButton,
  type PressState,
} from "./cockpit-primitives";
import { WorkspaceRow, isActiveBucket, type RowActionHandlers } from "./cockpit-sidebar-rows";
import {
  TABULAR_NUMS,
  bucketSoftColors,
  bucketToneColor,
  buildCockpitPalette,
} from "./cockpit-theme";

const HAIRLINE = StyleSheet.hairlineWidth || 1;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderBottomWidth: HAIRLINE,
  },
  headerLead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minWidth: 0,
    flexShrink: 1,
  },
  headerTitle: {
    fontWeight: "600",
    letterSpacing: -0.15,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  searchSection: {
    paddingHorizontal: 8,
    paddingTop: 6,
    paddingBottom: 6,
    gap: 6,
    borderBottomWidth: HAIRLINE,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 7,
    paddingLeft: 8,
    paddingRight: 4,
    minHeight: 28,
    minWidth: 0,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 3,
  },
  filterTriggerWrap: {
    position: "relative",
    flexShrink: 0,
  },
  filterDot: {
    position: "absolute",
    top: 3,
    right: 3,
    width: 5,
    height: 5,
    borderRadius: 3,
  },
  pulseChipsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 4,
  },
  filterDrawer: {
    paddingHorizontal: 8,
    paddingVertical: 7,
    gap: 6,
    borderBottomWidth: HAIRLINE,
  },
  filterGroup: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 4,
  },
  multiBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderBottomWidth: HAIRLINE,
  },
  listContent: {
    paddingHorizontal: 6,
    paddingTop: 6,
    paddingBottom: 14,
    gap: 12,
  },
  bucketSection: {
    gap: 2,
  },
  bucketHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 5,
  },
  bucketHeaderLead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minWidth: 0,
    flexShrink: 1,
  },
  emptyBox: {
    paddingVertical: 32,
    paddingHorizontal: 16,
    alignItems: "center",
    gap: 8,
  },
});

export interface CockpitSidebarViewFactoryDeps {
  client: PluginClientContext;
  store: CockpitClientStore;
  rosterBus: RosterBus;
}

export function createCockpitSidebarView({
  client,
  store,
  rosterBus,
}: CockpitSidebarViewFactoryDeps) {
  return function CockpitSidebarView(props: PluginSidebarViewProps) {
    const { theme, layout, active, navigation, dismiss } = props;
    const p = useMemo(() => buildCockpitPalette(theme), [theme]);
    const toast = useToast();

    const settingsState = useSettings(cockpitPreferences);
    const preferences =
      settingsState.status === "ready" ? settingsState.values : defaultCockpitPreferences;

    const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
    const roster = useRosterSnapshot(rosterBus);

    const enrichAgents = useRpc(enrichAgentsRpc);
    const updateReceipt = useRpc(updateReceiptRpc);
    const autoReadReceipt = useRpc(autoReadReceiptRpc);
    const markAllRead = useRpc(markAllReadRpc);
    const stopAgent = useRpc(stopAgentRpc);

    const [showFilters, setShowFilters] = useState(false);
    const [searchFocused, setSearchFocused] = useState(false);
    const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
    const [collapsedSelectedWsIds, setCollapsedSelectedWsIds] = useState<readonly string[]>([]);
    const [strictlyFocusedAgentId, setStrictlyFocusedAgentId] = useState<string | null>(null);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const windowFocused = useSyncExternalStore(
      subscribeCockpitWindowFocus,
      isCockpitWindowVisibleAndFocused,
      () => true,
    );
    const searchRef = useRef<NativeTextInput | null>(null);
    const collectorId = useId();

    useEffect(() => {
      const unmountView = store.mountSidebarView();
      const unclaimCollector = store.registerRosterCollectorCandidate(collectorId);
      const syncActive = () => {
        if (client.sidebarView && typeof client.sidebarView.isActive === "function") {
          store.setSidebarViewActive(client.sidebarView.isActive(COCKPIT_SIDEBAR_VIEW_ID));
        }
      };
      syncActive();
      const postMountTimer = setTimeout(syncActive, 50);
      return () => {
        clearTimeout(postMountTimer);
        store.setActiveWorkspaceState(false, null);
        unclaimCollector();
        unmountView();
      };
    }, [collectorId]);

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
          filter: state.filter,
        }),
      [roster, state.watch.ledgers, preferences, nowMs, state.filter],
    );

    const enrichKey = useMemo(() => {
      const ids = triage.roots
        .filter(
          (n) =>
            !n.ledger.deterministicSummary ||
            n.agent.attentionReason === "permission" ||
            n.agent.status === "running" ||
            n.waitingOnCount > 0,
        )
        .slice(0, 30)
        .map((n) => n.agent.id);
      return ids.join(",");
    }, [triage.roots]);

    useEffect(() => {
      if (!enrichKey) return;
      const timer = setTimeout(() => {
        const ids = enrichKey.split(",").filter(Boolean);
        if (ids.length > 0) {
          void enrichAgents({ agentIds: ids }).catch(() => {});
        }
      }, 280);
      return () => clearTimeout(timer);
    }, [enrichKey, enrichAgents]);

    const activeAgentId =
      active.agent &&
      (!state.installationHostId || active.agent.hostId === state.installationHostId)
        ? active.agent.id
        : null;
    const activeNode = activeAgentId ? triage.allNodesById.get(activeAgentId) ?? null : null;
    const activeWorkspaceId = active.workspace
      ? !state.installationHostId || active.workspace.hostId === state.installationHostId
        ? active.workspace.id
        : null
      : activeNode?.agent.workspaceId ?? null;
    const isCrossHostActive = Boolean(
      state.installationHostId &&
        ((active.workspace && active.workspace.hostId !== state.installationHostId) ||
          (active.agent && active.agent.hostId !== state.installationHostId)),
    );

    useEffect(() => {
      store.setLastActiveAgentId(activeAgentId);
      // Selecting a new agent clears manual collapse override so the newly focused workspace auto-reveals once
      setCollapsedSelectedWsIds([]);
    }, [activeAgentId]);

    useEffect(() => {
      store.setActiveWorkspaceState(true, activeWorkspaceId, isCrossHostActive);
    }, [activeWorkspaceId, isCrossHostActive]);

    useEffect(() => {
      const layoutWsId = activeWorkspaceId ?? activeNode?.agent.workspaceId ?? null;
      if (!layoutWsId) {
        setStrictlyFocusedAgentId(null);
        return;
      }
      try {
        const wsLayout = client.workspaceLayout(layoutWsId);
        const syncLayout = () => {
          try {
            setStrictlyFocusedAgentId(selectStrictlyFocusedAgentId(wsLayout.get()));
          } catch {
            setStrictlyFocusedAgentId(null);
          }
        };
        syncLayout();
        if (typeof wsLayout.subscribe === "function") {
          return wsLayout.subscribe(syncLayout);
        }
      } catch {
        setStrictlyFocusedAgentId(null);
      }
      return undefined;
    }, [activeWorkspaceId, activeNode?.agent.workspaceId]);

    useEffect(() => {
      if (
        !state.sidebarViewActive ||
        !windowFocused ||
        !preferences.autoMarkReadOnFocus ||
        !activeNode
      ) {
        return;
      }
      const targetWsId = activeWorkspaceId ?? activeNode.agent.workspaceId;
      if (activeWorkspaceId !== null && activeNode.agent.workspaceId !== activeWorkspaceId) return;
      if (strictlyFocusedAgentId !== activeNode.agent.id) return;
      if (activeNode.ledger.activeTurn !== null) return;
      if (activeNode.waitingOnChildren || activeNode.runningSubtaskCount > 0) return;
      if (activeNode.bucket !== "review" && !activeNode.isUnread) return;
      if (activeNode.receipt.keepUnread || activeNode.isSnoozeExpired) return;
      const expectedUnreadVersion = activeNode.receipt.unreadVersion;
      const expectedTurnId = activeNode.ledger.latestTurnId;
      const targetId = activeNode.agent.id;

      const timer = setTimeout(() => {
        if (!store.getState().sidebarViewActive) return;
        if (!isCockpitWindowVisibleAndFocused()) return;
        const latestState = store.getState();
        if (latestState.activeWorkspaceKnown && latestState.lastActiveWorkspaceId !== activeNode.agent.workspaceId) {
          return;
        }
        if (targetWsId) {
          try {
            const focusedNow = selectStrictlyFocusedAgentId(client.workspaceLayout(targetWsId).get());
            if (focusedNow !== targetId) return;
          } catch {
            return;
          }
        }
        void autoReadReceipt({
          agentId: targetId,
          expectedUnreadVersion,
          expectedTurnId,
        }).catch(() => {});
      }, preferences.autoReadDelayMs);
      return () => clearTimeout(timer);
    }, [
      state.sidebarViewActive,
      windowFocused,
      preferences.autoMarkReadOnFocus,
      preferences.autoReadDelayMs,
      activeWorkspaceId,
      strictlyFocusedAgentId,
      activeNode?.agent.id,
      activeNode?.agent.workspaceId,
      activeNode?.bucket,
      activeNode?.isUnread,
      activeNode?.isSnoozeExpired,
      activeNode?.waitingOnChildren,
      activeNode?.runningSubtaskCount,
      activeNode?.receipt.keepUnread,
      activeNode?.receipt.unreadVersion,
      activeNode?.ledger.latestTurnId,
      activeNode?.ledger.activeTurn,
      state.watchReconnectSeq,
      autoReadReceipt,
    ]);

    const openBriefInExplorer = useCallback((workspaceId: string) => {
      try {
        client.workspaceLayout(workspaceId).open(
          { panelId: COCKPIT_BRIEF_PANEL_ID },
          { placement: { type: "explorer" }, intent: "reveal" },
        );
      } catch {
        // Transient workspace unavailable
      }
    }, []);

    const openAgentFromNode = useCallback(
      (node: TriagedAgentNode) => {
        setOpenMenuKey(null);
        const ref: AgentRef | undefined = roster.agentRefsById.get(node.agent.id);
        if (ref) {
          navigation.openAgent(ref);
        }

        if (node.agent.workspaceId) {
          try {
            const wsLayout = client.workspaceLayout(node.agent.workspaceId);
            const explorerVisible = Boolean(wsLayout.get().explorer.visible);
            if (
              shouldAutoOpenBrief({
                mode: preferences.autoOpenBriefMode,
                bucket: node.bucket,
                explorerVisible,
              })
            ) {
              wsLayout.open(
                { panelId: COCKPIT_BRIEF_PANEL_ID },
                { placement: { type: "explorer" }, intent: "reveal" },
              );
            }
          } catch {
            // Safe fallback if workspace layout unavailable
          }
        }

        if (layout.compact) {
          dismiss();
        }
      },
      [roster.agentRefsById, navigation, preferences.autoOpenBriefMode, layout.compact, dismiss],
    );

    useEffect(() => {
      if (state.pendingNextUrgentSeq === 0) return;
      if (settingsState.status === "loading") return;
      if (!state.installationHostId || triage.roots.length === 0) return;
      if (!store.consumeNextUrgent(state.pendingNextUrgentSeq)) return;
      const nextId = pickNextUrgentAgentId(triage.roots, activeAgentId);
      const target = nextId ? triage.allNodesById.get(nextId) : null;
      if (target) {
        openAgentFromNode(target);
      }
    }, [
      state.pendingNextUrgentSeq,
      settingsState.status,
      state.installationHostId,
      triage.roots,
      triage.allNodesById,
      activeAgentId,
      openAgentFromNode,
    ]);

    useEffect(() => {
      return subscribeCockpitWebShortcuts(
        {
          onNextUrgent: () => {
            const nextId = pickNextUrgentAgentId(triage.roots, activeAgentId);
            const target = nextId ? triage.allNodesById.get(nextId) : null;
            if (target) openAgentFromNode(target);
          },
          onFocusSearch: () => {
            searchRef.current?.focus?.();
          },
          onEscape: () => {
            if (openMenuKey) {
              setOpenMenuKey(null);
            } else if (state.multiSelectMode) {
              store.toggleMultiSelect(false);
            }
          },
        },
        !state.modal,
      );
    }, [
      triage.roots,
      triage.allNodesById,
      activeAgentId,
      openAgentFromNode,
      openMenuKey,
      state.modal,
      state.multiSelectMode,
    ]);

    const projectOptions = useMemo(() => {
      const seen = new Map<string, string>();
      for (const node of triage.roots) {
        if (!seen.has(node.projectGroupKey)) {
          seen.set(node.projectGroupKey, node.projectDisplayName);
        }
      }
      return Array.from(seen.entries());
    }, [triage.roots]);

    const handleToggleRead = useCallback(
      async (node: TriagedAgentNode) => {
        try {
          await updateReceipt(
            node.isUnread
              ? { agentId: node.agent.id, markRead: true }
              : { agentId: node.agent.id, keepUnread: true },
          );
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      },
      [updateReceipt, toast],
    );

    const handleTogglePin = useCallback(
      async (node: TriagedAgentNode) => {
        try {
          await updateReceipt({
            agentId: node.agent.id,
            pinned: !node.receipt.pinned,
          });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      },
      [updateReceipt, toast],
    );

    const handleQuickDefaultSnooze = useCallback(
      async (node: TriagedAgentNode) => {
        if (node.bucket === "decision") {
          toast.show("待决策请求不可稍后处理，请先完成审批或作答", { variant: "warning" });
          return;
        }
        try {
          const until = new Date(Date.now() + preferences.defaultSnoozeMinutes * 60_000).toISOString();
          await updateReceipt({ agentId: node.agent.id, snoozedUntil: until });
          const info = formatSnoozeRemainingZh(until, Date.now());
          toast.show(
            info
              ? `已稍后处理：${info.fullLabel}`
              : `已稍后处理（${preferences.defaultSnoozeMinutes} 分钟）`,
            { variant: "info" },
          );
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      },
      [preferences.defaultSnoozeMinutes, updateReceipt, toast],
    );

    const handleClearSnooze = useCallback(
      async (agentId: string) => {
        try {
          await updateReceipt({ agentId, snoozedUntil: null });
          toast.show("已取消稍后处理", { variant: "info" });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      },
      [updateReceipt, toast],
    );

    const handleQuickStop = useCallback(
      async (agentId: string) => {
        try {
          await stopAgent({ agentId });
          toast.show("已发送中断信号", { variant: "info" });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      },
      [stopAgent, toast],
    );

    const handleDismissError = useCallback(
      async (node: TriagedAgentNode) => {
        try {
          const res = await updateReceipt({
            agentId: node.agent.id,
            dismissError: true,
            dismissErrorAt: node.agent.lastActivityAt,
            expectedUnreadVersion: node.receipt.unreadVersion,
            expectedTurnId: node.ledger.latestTurnId,
          });
          if (res && res.applied === false) {
            toast.show("会话状态已更新，请查看最新报错", { variant: "warning" });
          } else {
            toast.show("已解除出错状态", { variant: "info" });
          }
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      },
      [updateReceipt, toast],
    );

    const handleDismissStuck = useCallback(
      async (node: TriagedAgentNode) => {
        try {
          await updateReceipt({
            agentId: node.agent.id,
            dismissStuckTurnId: node.ledger.activeTurn?.turnId ?? null,
          });
          toast.show("已忽略本轮卡滞告警", { variant: "info" });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      },
      [updateReceipt, toast],
    );

    const handleBatchMarkRead = async () => {
      if (state.selectedAgentIds.length === 0) return;
      try {
        const res = await markAllRead({ agentIds: [...state.selectedAgentIds] });
        toast.show(`已标已读 ${res.updated} 个会话`, { variant: "success" });
        store.toggleMultiSelect(false);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

    const rowHandlers = useMemo<RowActionHandlers>(
      () => ({
        onOpenAgent: (node) => {
          if (state.multiSelectMode) {
            store.toggleSelectedAgent(node.agent.id);
          } else {
            openAgentFromNode(node);
          }
        },
        onOpenChild: (child) => openAgentFromNode(child),
        onOpenBrief: (node) => {
          openAgentFromNode(node);
          if (node.agent.workspaceId) {
            openBriefInExplorer(node.agent.workspaceId);
          }
        },
        onToggleParentExpanded: (id) => store.toggleParentExpanded(id),
        onToggleRead: (node) => void handleToggleRead(node),
        onTogglePin: (node) => void handleTogglePin(node),
        onQuickSnooze: (node) => void handleQuickDefaultSnooze(node),
        onClearSnooze: (id) => void handleClearSnooze(id),
        onStop: (id) => void handleQuickStop(id),
        onDismissError: (node) => void handleDismissError(node),
        onDismissStuck: (node) => void handleDismissStuck(node),
      }),
      [
        state.multiSelectMode,
        openAgentFromNode,
        openBriefInExplorer,
        handleToggleRead,
        handleTogglePin,
        handleQuickDefaultSnooze,
        handleClearSnooze,
        handleQuickStop,
        handleDismissError,
        handleDismissStuck,
      ],
    );

    // Dynamic non-zero status chips: zero-count buckets take ZERO space unless actively selected!
    const activePulseItems = useMemo(() => {
      const candidates: ReadonlyArray<{
        bucket: CockpitBucket;
        label: string;
        count: number;
      }> = [
        { bucket: "decision", label: "决策", count: triage.workspaceCounts.decision },
        { bucket: "alert", label: "异常", count: triage.workspaceCounts.alert },
        { bucket: "review", label: "未读", count: triage.workspaceCounts.review },
        { bucket: "running", label: "运行", count: triage.workspaceCounts.running },
      ];
      return candidates.filter((item) => item.count > 0 || state.filter.bucket === item.bucket);
    }, [triage.workspaceCounts, state.filter.bucket]);

    const hasDrawerFilter =
      state.filter.projectKey !== "all" ||
      state.filter.showBackground ||
      !state.filter.showSnoozed;

    const hasActiveFilter =
      state.filter.query.trim().length > 0 ||
      state.filter.bucket !== "all" ||
      hasDrawerFilter;

    const hasAnyVisible = triage.workspaceBuckets.some((b) => b.workspaces.length > 0);

    return (
      <View style={[styles.root, { backgroundColor: "transparent" }]} testID="cockpit-sidebar-view">
        {/* Layer 1: Minimal Native Paseo Header */}
        <View style={[styles.header, { borderBottomColor: p.hairline }]}>
          <View style={styles.headerLead}>
            <CockpitIconButton
              icon="ArrowLeft"
              accessibilityLabel="返回默认侧栏"
              compact={layout.compact}
              palette={p}
              onPress={() => void client.sidebarView.selectDefault()}
            />
            <Text
              numberOfLines={1}
              style={[styles.headerTitle, { color: p.fg, fontSize: p.fontBase }]}
            >
              驾驶舱
            </Text>
          </View>

          <View style={styles.headerActions}>
            <CockpitIconButton
              icon="CheckSquare"
              tone={state.multiSelectMode ? "accent" : "ghost"}
              compact={layout.compact}
              accessibilityLabel="批量广播多选"
              palette={p}
              onPress={() => {
                setOpenMenuKey(null);
                store.toggleMultiSelect();
              }}
            />
            <CockpitIconButton
              icon="Settings"
              compact={layout.compact}
              accessibilityLabel="驾驶舱配置"
              palette={p}
              onPress={() => client.openSettings(COCKPIT_SETTINGS_ID)}
            />
          </View>
        </View>

        {/* Layer 2: Inset Search Field with Integrated Filter Funnel + Dynamic Non-Zero Status Chips */}
        <View style={[styles.searchSection, { borderBottomColor: p.hairline }]}>
          <View
            style={[
              styles.searchBox,
              {
                borderColor: searchFocused ? p.borderSoft : p.hairline,
                backgroundColor: p.surface1,
                minHeight: layout.compact ? 36 : 28,
              },
            ]}
          >
            <Icon name="Search" size={12} color={p.fgSubtle} />
            <TextInput
              ref={searchRef}
              value={state.filter.query}
              onChangeText={(text) => store.setFilter({ query: text })}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              placeholder="筛选工作区、分支、摘要…"
              placeholderTextColor={p.fgSubtle}
              style={[styles.searchInput, { color: p.fg, fontSize: p.fontSm }]}
            />
            {state.filter.query ? (
              <CockpitIconButton
                icon="X"
                size="xs"
                accessibilityLabel="清除搜索词"
                palette={p}
                onPress={() => store.setFilter({ query: "" })}
              />
            ) : null}
            <View style={styles.filterTriggerWrap}>
              <CockpitIconButton
                icon="SlidersHorizontal"
                size="xs"
                tone={showFilters || hasDrawerFilter ? "active" : "ghost"}
                accessibilityLabel="筛选条件"
                palette={p}
                onPress={() => setShowFilters((v) => !v)}
              />
              {hasDrawerFilter && !showFilters ? (
                <View style={[styles.filterDot, { backgroundColor: p.accent }]} />
              ) : null}
            </View>
          </View>

          {activePulseItems.length > 0 ? (
            <View style={styles.pulseChipsRow} testID="cockpit-pulse-chips">
              {activePulseItems.map((item) => {
                const selected = state.filter.bucket === item.bucket;
                const tone = bucketToneColor(item.bucket, p);
                const soft = bucketSoftColors(item.bucket, p);
                return (
                  <CockpitChip
                    key={item.bucket}
                    label={`${item.label} ${item.count}`}
                    dotColor={tone}
                    active={selected}
                    fgColor={selected ? tone : p.fgSecondary}
                    bgColor={selected ? soft.bg : p.surface1}
                    borderColor={selected ? soft.border : "transparent"}
                    palette={p}
                    onPress={() =>
                      store.setFilter({ bucket: selected ? "all" : item.bucket })
                    }
                  />
                );
              })}
              {state.filter.bucket !== "all" ? (
                <CockpitChip
                  label="全部"
                  fgColor={p.fgMuted}
                  bgColor="transparent"
                  borderColor={p.hairline}
                  palette={p}
                  onPress={() => store.setFilter({ bucket: "all" })}
                />
              ) : null}
            </View>
          ) : null}
        </View>

        {/* Optional Collapsible Filter Drawer */}
        {showFilters ? (
          <View
            style={[
              styles.filterDrawer,
              { borderBottomColor: p.hairline, backgroundColor: p.surface1 },
            ]}
          >
            <View style={styles.filterGroup}>
              <CockpitChip
                label="全部项目"
                active={state.filter.projectKey === "all"}
                palette={p}
                onPress={() => store.setFilter({ projectKey: "all" })}
              />
              {projectOptions.map(([key, label]) => {
                const activeProj = state.filter.projectKey === key;
                return (
                  <CockpitChip
                    key={key}
                    label={label}
                    active={activeProj}
                    palette={p}
                    onPress={() => store.setFilter({ projectKey: activeProj ? "all" : key })}
                  />
                );
              })}
            </View>
            <View style={styles.filterGroup}>
              <CockpitChip
                label={state.filter.showSnoozed ? "含稍后" : "隐藏稍后"}
                icon={state.filter.showSnoozed ? "Check" : undefined}
                active={state.filter.showSnoozed}
                fgColor={state.filter.showSnoozed ? p.snooze : p.fgMuted}
                bgColor={state.filter.showSnoozed ? p.snoozeSoft : "transparent"}
                borderColor={state.filter.showSnoozed ? p.snoozeBorder : p.hairline}
                palette={p}
                onPress={() => store.setFilter({ showSnoozed: !state.filter.showSnoozed })}
              />
              <CockpitChip
                label={state.filter.showBackground ? "含后台" : "不含后台"}
                icon={state.filter.showBackground ? "Check" : undefined}
                active={state.filter.showBackground}
                palette={p}
                onPress={() => store.setFilter({ showBackground: !state.filter.showBackground })}
              />
              {hasActiveFilter ? (
                <CockpitChip
                  label="重置"
                  fgColor={p.accent}
                  bgColor="transparent"
                  borderColor="transparent"
                  palette={p}
                  onPress={() => store.resetFilter()}
                />
              ) : null}
            </View>
          </View>
        ) : null}

        {/* Multi-Select Batch Broadcast Bar */}
        {state.multiSelectMode ? (
          <View
            style={[
              styles.multiBar,
              { borderBottomColor: p.hairline, backgroundColor: p.surface1 },
            ]}
          >
            <Text
              style={{
                color: p.fg,
                fontSize: p.fontSm,
                fontWeight: "600",
                fontVariant: [...TABULAR_NUMS],
              }}
            >
              已选 {state.selectedAgentIds.length}/20
            </Text>
            <View style={styles.headerActions}>
              <CockpitChip
                label="标已读"
                disabled={state.selectedAgentIds.length === 0}
                palette={p}
                onPress={() => void handleBatchMarkRead()}
              />
              <CockpitChip
                label="批量发送"
                disabled={state.selectedAgentIds.length === 0}
                fgColor={p.accentFg}
                bgColor={p.accent}
                borderColor={p.accent}
                palette={p}
                onPress={() =>
                  store.openModal({
                    owner: "sidebar",
                    kind: "broadcast",
                    agentIds: [...state.selectedAgentIds],
                  })
                }
              />
              <CockpitIconButton
                icon="X"
                size="xs"
                accessibilityLabel="退出多选"
                palette={p}
                onPress={() => store.toggleMultiSelect(false)}
              />
            </View>
          </View>
        ) : null}

        {/* Unified 7-Bucket Native Linear Workspace List */}
        <ScrollView style={styles.root} contentContainerStyle={styles.listContent}>
          {!state.installationHostId ? (
            <View style={styles.emptyBox}>
              <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                正在同步当前宿主名册…
              </Text>
            </View>
          ) : !hasAnyVisible ? (
            <View style={styles.emptyBox}>
              <Icon name="CheckCircle2" size={18} color={p.fgSubtle} />
              <Text style={{ color: p.fgMuted, fontSize: p.fontSm, textAlign: "center" }}>
                {hasActiveFilter ? "当前筛选条件下没有匹配工作区" : "当前宿主暂无活跃会话"}
              </Text>
              {hasActiveFilter ? (
                <CockpitChip
                  label="清除筛选"
                  fgColor={p.accent}
                  palette={p}
                  onPress={() => store.resetFilter()}
                />
              ) : null}
            </View>
          ) : (
            triage.workspaceBuckets.map((bucketGroup) => {
              if (bucketGroup.workspaces.length === 0) return null;
              const bucket = bucketGroup.bucket;
              const collapsed = state.collapsedBuckets.includes(bucket);
              const tone = bucketToneColor(bucket, p);
              const headerLabel =
                bucket === "dormant" && preferences.staleInactiveDays > 0
                  ? `${COCKPIT_BUCKET_LABELS.dormant}（>${preferences.staleInactiveDays}d）`
                  : bucketGroup.label;
              const isUrgentOrActive = isActiveBucket(bucket);

              return (
                <View key={bucket} style={styles.bucketSection}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: !collapsed }}
                    onPress={() => store.toggleBucketCollapsed(bucket)}
                    style={({ hovered, pressed }: PressState) => [
                      styles.bucketHeader,
                      {
                        backgroundColor: hovered ? p.surfaceHover : "transparent",
                        opacity: pressed ? 0.78 : 1,
                      },
                    ]}
                  >
                    <View style={styles.bucketHeaderLead}>
                      <Icon
                        name={collapsed ? "ChevronRight" : "ChevronDown"}
                        size={11}
                        color={p.fgSubtle}
                      />
                      <Text
                        numberOfLines={1}
                        style={{
                          color: isUrgentOrActive ? tone : p.fgMuted,
                          fontSize: p.fontXs,
                          fontWeight: "600",
                          letterSpacing: 0.2,
                        }}
                      >
                        {headerLabel}
                      </Text>
                      <Text
                        style={{
                          color: p.fgSubtle,
                          fontSize: p.fontXs,
                          fontVariant: [...TABULAR_NUMS],
                        }}
                      >
                        · {bucketGroup.workspaces.length}
                      </Text>
                    </View>
                  </Pressable>

                  {!collapsed
                    ? bucketGroup.workspaces.map((wsGroup) => {
                        const activeMode = isActiveBucket(wsGroup.bucket);
                        const containsSelected = wsGroup.members.some(
                          (m) =>
                            m.agent.id === activeAgentId ||
                            m.children.some((c) => c.agent.id === activeAgentId),
                        );
                        const isExpanded = activeMode
                          ? !state.collapsedActiveWorkspaceIds.includes(wsGroup.workspaceId)
                          : state.expandedWorkspaceIds.includes(wsGroup.workspaceId) ||
                            (containsSelected &&
                              !collapsedSelectedWsIds.includes(wsGroup.workspaceId));

                        return (
                          <WorkspaceRow
                            key={`${bucket}:${wsGroup.workspaceId}`}
                            group={wsGroup}
                            visibilityFilter={state.filter}
                            p={p}
                            compact={layout.compact}
                            nowMs={nowMs}
                            activeAgentId={activeAgentId}
                            multiSelectMode={state.multiSelectMode}
                            selectedAgentIds={state.selectedAgentIds}
                            expandedParentIds={state.expandedParentIds}
                            isExpanded={isExpanded}
                            openMenuKey={openMenuKey}
                            onToggleMenuKey={(key) =>
                              setOpenMenuKey((prev) => (prev === key ? null : key))
                            }
                            onToggleExpand={() => {
                              if (activeMode) {
                                store.toggleActiveWorkspaceCollapsed(wsGroup.workspaceId);
                                return;
                              }
                              if (containsSelected) {
                                if (isExpanded) {
                                  if (state.expandedWorkspaceIds.includes(wsGroup.workspaceId)) {
                                    store.toggleWorkspaceExpanded(wsGroup.workspaceId);
                                  }
                                  setCollapsedSelectedWsIds((prev) =>
                                    prev.includes(wsGroup.workspaceId)
                                      ? prev
                                      : [...prev, wsGroup.workspaceId],
                                  );
                                } else {
                                  setCollapsedSelectedWsIds((prev) =>
                                    prev.filter((id) => id !== wsGroup.workspaceId),
                                  );
                                  if (!state.expandedWorkspaceIds.includes(wsGroup.workspaceId)) {
                                    store.toggleWorkspaceExpanded(wsGroup.workspaceId);
                                  }
                                }
                              } else {
                                store.toggleWorkspaceExpanded(wsGroup.workspaceId);
                              }
                            }}
                            handlers={rowHandlers}
                          />
                        );
                      })
                    : null}
                </View>
              );
            })
          )}
        </ScrollView>

        {state.installationHostId && state.rosterCollectorOwnerId === collectorId ? (
          <SingleHostRosterCollector hostId={state.installationHostId} bus={rosterBus} />
        ) : null}

        <CockpitModals
          modal={state.modal?.owner === "sidebar" ? state.modal : null}
          palette={p}
          nodesById={triage.allNodesById}
          onClose={() => store.closeModal()}
          onBroadcastDone={() => store.toggleMultiSelect(false)}
        />
      </View>
    );
  };
}
