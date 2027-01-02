import {
  useRpc,
  useSettings,
  type AgentRef,
  type PluginClientContext,
  type PluginSidebarViewProps,
} from "@getpaseo/plugin/client";
import { Icon, ProviderIcon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View, type TextInput as NativeTextInput } from "react-native";
import {
  autoReadReceiptRpc,
  enrichAgentsRpc,
  markAllReadRpc,
  stopAgentRpc,
  updateReceiptRpc,
  type ProviderSubagentItem,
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
  PROJECTLESS_GROUP_LABEL,
  buildCockpitTriage,
  formatCompactCount,
  formatFlowTagLabel,
  formatRelativeTimeZh,
  formatSnoozeRemainingZh,
  pickNextUrgentAgentId,
  type CockpitBucket,
  type TriagedAgentNode,
  type TriagedWorkspaceGroup,
} from "../../shared/triage";
import {
  shouldAutoOpenBrief,
  type CockpitClientStore,
} from "../cockpit-store";
import { SingleHostRosterCollector, useRosterSnapshot, type RosterBus } from "../roster";
import { subscribeCockpitWebShortcuts } from "../web";
import { CockpitModals } from "./cockpit-modals";
import {
  bucketSoftColors,
  bucketToneColor,
  buildCockpitPalette,
  flowTagToneColors,
  type CockpitPalette,
} from "./cockpit-theme";

function isActiveBucket(bucket: CockpitBucket): boolean {
  return bucket !== "idle" && bucket !== "dormant";
}

function getWorkspaceDisplayTitle(group: TriagedWorkspaceGroup): string {
  return (
    group.workspace?.title ||
    group.workspace?.name ||
    group.primaryNode.agent.title ||
    group.workspaceId
  );
}

function getCleanProjectName(
  projectDisplayName: string,
  workspaceTitle: string,
): string | null {
  const proj = projectDisplayName.trim();
  if (!proj || proj === PROJECTLESS_GROUP_LABEL) return null;
  if (proj.toLowerCase() === workspaceTitle.trim().toLowerCase()) return null;
  return proj;
}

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
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    flexShrink: 1,
  },
  headerTitle: {
    fontWeight: "600",
    letterSpacing: -0.1,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  ghostBtn: {
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  pulseRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pulsePill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingVertical: 3,
    paddingHorizontal: 4,
    borderRadius: 6,
    borderWidth: 1,
    minWidth: 0,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
  },
  smallDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    flexShrink: 0,
  },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  searchBox: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 4,
    minWidth: 0,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 0,
  },
  filterDrawer: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  filterChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
  },
  miniChip: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    borderWidth: 1,
  },
  multiBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  listContent: {
    paddingHorizontal: 7,
    paddingVertical: 6,
    gap: 10,
  },
  bucketSection: {
    gap: 5,
  },
  bucketHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  bucketHeaderLead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  wsCard: {
    borderWidth: 1,
    borderRadius: 8,
    overflow: "hidden",
    flexDirection: "row",
  },
  wsRail: {
    width: 3,
    flexShrink: 0,
  },
  wsCardInner: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 9,
    paddingVertical: 7,
    gap: 4,
  },
  rowCenter: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minWidth: 0,
  },
  rowBetween: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    minWidth: 0,
  },
  titleText: {
    fontWeight: "600",
    flex: 1,
    minWidth: 0,
  },
  metaLine: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
    minWidth: 0,
  },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    maxWidth: "100%",
  },
  badgeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 4,
    minWidth: 0,
  },
  softPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
    maxWidth: "100%",
  },
  headline: {
    lineHeight: 15,
  },
  ghostActionStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4,
    paddingTop: 4,
    marginTop: 1,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  ghostActionGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexWrap: "wrap",
  },
  ghostActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
  },
  membersWrap: {
    marginTop: 2,
    paddingTop: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 3,
  },
  memberRow: {
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 5,
    gap: 3,
  },
  subtaskTree: {
    marginLeft: 8,
    paddingLeft: 8,
    borderLeftWidth: 1.5,
    gap: 3,
    marginTop: 3,
  },
  subtaskRow: {
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 4,
    gap: 2,
  },
  emptyBox: {
    paddingVertical: 28,
    paddingHorizontal: 14,
    alignItems: "center",
    gap: 6,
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
    const [nowMs, setNowMs] = useState(() => Date.now());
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

    useEffect(() => {
      store.setLastActiveAgentId(activeAgentId);
    }, [activeAgentId]);

    useEffect(() => {
      if (!state.sidebarViewActive || !preferences.autoMarkReadOnFocus || !activeNode) return;
      if (activeNode.ledger.activeTurn !== null) return;
      // Never auto-read while still waiting on running subagents/subtasks!
      if (activeNode.waitingOnChildren || activeNode.runningSubtaskCount > 0) return;
      if (activeNode.bucket !== "review" && !activeNode.isUnread) return;
      if (activeNode.receipt.keepUnread) return;
      const expectedUnreadVersion = activeNode.receipt.unreadVersion;
      const expectedTurnId = activeNode.ledger.latestTurnId;
      const targetId = activeNode.agent.id;

      const timer = setTimeout(() => {
        if (!store.getState().sidebarViewActive) return;
        void autoReadReceipt({
          agentId: targetId,
          expectedUnreadVersion,
          expectedTurnId,
        }).catch(() => {});
      }, preferences.autoReadDelayMs);
      return () => clearTimeout(timer);
    }, [
      state.sidebarViewActive,
      preferences.autoMarkReadOnFocus,
      preferences.autoReadDelayMs,
      activeNode?.agent.id,
      activeNode?.bucket,
      activeNode?.isUnread,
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
            if (state.multiSelectMode) store.toggleMultiSelect(false);
          },
        },
        !state.modal,
      );
    }, [triage.roots, triage.allNodesById, activeAgentId, openAgentFromNode, state.modal, state.multiSelectMode]);

    const projectOptions = useMemo(() => {
      const seen = new Map<string, string>();
      for (const node of triage.roots) {
        if (!seen.has(node.projectGroupKey)) {
          seen.set(node.projectGroupKey, node.projectDisplayName);
        }
      }
      return Array.from(seen.entries());
    }, [triage.roots]);

    const handleToggleRead = async (node: TriagedAgentNode) => {
      try {
        await updateReceipt(
          node.isUnread
            ? { agentId: node.agent.id, markRead: true }
            : { agentId: node.agent.id, keepUnread: true },
        );
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

    const handleTogglePin = async (node: TriagedAgentNode) => {
      try {
        await updateReceipt({
          agentId: node.agent.id,
          pinned: !node.receipt.pinned,
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

    const handleQuickDefaultSnooze = async (node: TriagedAgentNode) => {
      if (node.bucket === "decision") {
        toast.show("待决策请求不可稍后处理，请先完成审批或作答", { variant: "warning" });
        return;
      }
      try {
        const until = new Date(Date.now() + preferences.defaultSnoozeMinutes * 60_000).toISOString();
        await updateReceipt({ agentId: node.agent.id, snoozedUntil: until });
        const info = formatSnoozeRemainingZh(until, Date.now());
        toast.show(
          info ? `已稍后处理：${info.fullLabel}` : `已稍后处理（${preferences.defaultSnoozeMinutes} 分钟）`,
          { variant: "info" },
        );
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

    const handleClearSnooze = async (agentId: string) => {
      try {
        await updateReceipt({ agentId, snoozedUntil: null });
        toast.show("已取消稍后处理", { variant: "info" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

    const handleQuickStop = async (agentId: string) => {
      try {
        await stopAgent({ agentId });
        toast.show("已发送中断信号", { variant: "info" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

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

    const pulseItems: ReadonlyArray<{
      bucket: CockpitBucket;
      label: string;
      count: number;
    }> = [
      { bucket: "decision", label: "决策", count: triage.workspaceCounts.decision },
      { bucket: "alert", label: "异常", count: triage.workspaceCounts.alert },
      { bucket: "review", label: "未读", count: triage.workspaceCounts.review },
      { bucket: "running", label: "运行", count: triage.workspaceCounts.running },
    ];

    const hasActiveFilter =
      state.filter.query.trim().length > 0 ||
      state.filter.bucket !== "all" ||
      state.filter.projectKey !== "all" ||
      state.filter.showBackground ||
      !state.filter.showSnoozed;

    const hasAnyVisible = triage.workspaceBuckets.some((b) => b.workspaces.length > 0);

    return (
      <View style={[styles.root, { backgroundColor: p.surface0 }]} testID="cockpit-sidebar-view">
        {/* Clean ghost header */}
        <View style={[styles.header, { borderBottomColor: p.hairline }]}>
          <View style={styles.headerLead}>
            <Icon name="Radar" size={14} color={p.accent} />
            <Text numberOfLines={1} style={[styles.headerTitle, { color: p.fg, fontSize: p.fontBase }]}>
              驾驶舱
            </Text>
          </View>
          <View style={styles.headerActions}>
            <Pressable
              accessibilityLabel="批量广播多选"
              onPress={() => store.toggleMultiSelect()}
              style={[
                styles.ghostBtn,
                state.multiSelectMode ? { backgroundColor: p.accent } : undefined,
              ]}
            >
              <Icon
                name="Send"
                size={13}
                color={state.multiSelectMode ? p.accentFg : p.fgMuted}
              />
            </Pressable>
            <Pressable
              accessibilityLabel="驾驶舱配置"
              onPress={() => client.openSettings(COCKPIT_SETTINGS_ID)}
              style={styles.ghostBtn}
            >
              <Icon name="Settings" size={13} color={p.fgMuted} />
            </Pressable>
            <Pressable
              accessibilityLabel="返回默认侧栏"
              onPress={() => void client.sidebarView.selectDefault()}
              style={styles.ghostBtn}
            >
              <Icon name="PanelLeft" size={13} color={p.fgMuted} />
              <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>默认</Text>
            </Pressable>
          </View>
        </View>

        {/* Quiet compact status strip: zero counts stay whisper-quiet, active counts pop crisply */}
        <View style={[styles.pulseRow, { borderBottomColor: p.hairline }]}>
          {pulseItems.map((item) => {
            const selected = state.filter.bucket === item.bucket;
            const tone = bucketToneColor(item.bucket, p);
            const soft = bucketSoftColors(item.bucket, p);
            const activeCount = item.count > 0;
            const highlighted = selected || activeCount;
            return (
              <Pressable
                key={item.bucket}
                onPress={() =>
                  store.setFilter({ bucket: selected ? "all" : item.bucket })
                }
                style={[
                  styles.pulsePill,
                  {
                    borderColor: selected ? tone : activeCount ? soft.border : "transparent",
                    backgroundColor: highlighted ? soft.bg : "transparent",
                  },
                ]}
              >
                {activeCount || selected ? (
                  <View style={[styles.smallDot, { backgroundColor: tone }]} />
                ) : null}
                <Text
                  numberOfLines={1}
                  style={{
                    color: highlighted ? tone : p.fgSubtle,
                    fontSize: p.fontSm,
                    fontWeight: highlighted ? "600" : "400",
                  }}
                >
                  {item.label} {item.count}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Search & Filter */}
        <View style={[styles.searchWrap, { borderBottomColor: p.hairline }]}>
          <View
            style={[
              styles.searchBox,
              { borderColor: p.hairline, backgroundColor: p.surface1 },
            ]}
          >
            <Icon name="Search" size={12} color={p.fgSubtle} />
            <TextInput
              ref={searchRef}
              value={state.filter.query}
              onChangeText={(text) => store.setFilter({ query: text })}
              placeholder="筛选工作区、项目、分支…"
              placeholderTextColor={p.fgSubtle}
              style={[styles.searchInput, { color: p.fg, fontSize: p.fontSm }]}
            />
            {state.filter.query ? (
              <Pressable onPress={() => store.setFilter({ query: "" })}>
                <Icon name="X" size={12} color={p.fgMuted} />
              </Pressable>
            ) : null}
          </View>
          <Pressable
            accessibilityLabel="筛选条件"
            onPress={() => setShowFilters((v) => !v)}
            style={[
              styles.ghostBtn,
              showFilters || hasActiveFilter ? { backgroundColor: p.accentSoft } : undefined,
            ]}
          >
            <Icon
              name="SlidersHorizontal"
              size={13}
              color={showFilters || hasActiveFilter ? p.accent : p.fgMuted}
            />
          </Pressable>
        </View>

        {showFilters ? (
          <View style={[styles.filterDrawer, { borderBottomColor: p.hairline, backgroundColor: p.surface1 }]}>
            <View style={styles.filterChips}>
              <Pressable
                onPress={() => store.setFilter({ projectKey: "all" })}
                style={[
                  styles.miniChip,
                  {
                    borderColor: state.filter.projectKey === "all" ? p.accentBorder : p.hairline,
                    backgroundColor: state.filter.projectKey === "all" ? p.accentSoft : p.surface0,
                  },
                ]}
              >
                <Text style={{ color: p.fg, fontSize: p.fontSm }}>全部项目</Text>
              </Pressable>
              {projectOptions.map(([key, label]) => {
                const activeProj = state.filter.projectKey === key;
                return (
                  <Pressable
                    key={key}
                    onPress={() => store.setFilter({ projectKey: activeProj ? "all" : key })}
                    style={[
                      styles.miniChip,
                      {
                        borderColor: activeProj ? p.accentBorder : p.hairline,
                        backgroundColor: activeProj ? p.accentSoft : p.surface0,
                      },
                    ]}
                  >
                    <Text numberOfLines={1} style={{ color: p.fg, fontSize: p.fontSm }}>
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.filterChips}>
              <Pressable
                onPress={() => store.setFilter({ showSnoozed: !state.filter.showSnoozed })}
                style={[
                  styles.miniChip,
                  {
                    borderColor: state.filter.showSnoozed ? p.snoozeBorder : p.hairline,
                    backgroundColor: state.filter.showSnoozed ? p.snoozeSoft : p.surface0,
                  },
                ]}
              >
                <Text
                  style={{
                    color: state.filter.showSnoozed ? p.snooze : p.fgMuted,
                    fontSize: p.fontSm,
                  }}
                >
                  {state.filter.showSnoozed ? "✓ 含稍后" : "隐藏稍后"}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => store.setFilter({ showBackground: !state.filter.showBackground })}
                style={[
                  styles.miniChip,
                  {
                    borderColor: state.filter.showBackground ? p.accentBorder : p.hairline,
                    backgroundColor: p.surface0,
                  },
                ]}
              >
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                  {state.filter.showBackground ? "✓ 含后台" : "不含后台"}
                </Text>
              </Pressable>
              {hasActiveFilter ? (
                <Pressable
                  onPress={() => store.resetFilter()}
                  style={[styles.miniChip, { borderColor: p.hairline, backgroundColor: p.surface0 }]}
                >
                  <Text style={{ color: p.accent, fontSize: p.fontSm }}>重置</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        {/* Multi-select batch broadcast bar */}
        {state.multiSelectMode ? (
          <View style={[styles.multiBar, { borderBottomColor: p.hairline, backgroundColor: p.surface2 }]}>
            <Text style={{ color: p.fg, fontSize: p.fontSm, fontWeight: "600" }}>
              已选 {state.selectedAgentIds.length}/20
            </Text>
            <View style={styles.headerActions}>
              <Pressable
                disabled={state.selectedAgentIds.length === 0}
                onPress={() => void handleBatchMarkRead()}
                style={[
                  styles.miniChip,
                  {
                    borderColor: p.hairline,
                    backgroundColor: p.surface0,
                    opacity: state.selectedAgentIds.length === 0 ? 0.45 : 1,
                  },
                ]}
              >
                <Text style={{ color: p.fg, fontSize: p.fontSm }}>标已读</Text>
              </Pressable>
              <Pressable
                disabled={state.selectedAgentIds.length === 0}
                onPress={() =>
                  store.openModal({
                    owner: "sidebar",
                    kind: "broadcast",
                    agentIds: [...state.selectedAgentIds],
                  })
                }
                style={[
                  styles.miniChip,
                  {
                    borderColor: p.accent,
                    backgroundColor: p.accent,
                    opacity: state.selectedAgentIds.length === 0 ? 0.45 : 1,
                  },
                ]}
              >
                <Text style={{ color: p.accentFg, fontSize: p.fontSm, fontWeight: "600" }}>
                  批量发送
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* Unified 7-bucket Workspace-first list (ZERO split workspaces!) */}
        <ScrollView style={styles.root} contentContainerStyle={styles.listContent}>
          {!state.installationHostId ? (
            <View style={styles.emptyBox}>
              <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                正在同步当前宿主名册…
              </Text>
            </View>
          ) : !hasAnyVisible ? (
            <View style={styles.emptyBox}>
              <Icon name="CheckCircle2" size={20} color={p.fgSubtle} />
              <Text style={{ color: p.fgMuted, fontSize: p.fontSm, textAlign: "center" }}>
                {hasActiveFilter ? "当前筛选条件下没有匹配工作区" : "当前宿主暂无活跃会话"}
              </Text>
              {hasActiveFilter ? (
                <Pressable
                  onPress={() => store.resetFilter()}
                  style={[styles.miniChip, { borderColor: p.hairline, backgroundColor: p.surface1 }]}
                >
                  <Text style={{ color: p.accent, fontSize: p.fontSm }}>清除筛选</Text>
                </Pressable>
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

              return (
                <View key={bucket} style={styles.bucketSection}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: !collapsed }}
                    onPress={() => store.toggleBucketCollapsed(bucket)}
                    style={styles.bucketHeader}
                  >
                    <View style={styles.bucketHeaderLead}>
                      <Icon
                        name={collapsed ? "ChevronRight" : "ChevronDown"}
                        size={12}
                        color={p.fgSubtle}
                      />
                      {bucket === "dormant" ? (
                        <Icon name="Moon" size={11} color={p.fgMuted} />
                      ) : (
                        <View style={[styles.smallDot, { backgroundColor: tone }]} />
                      )}
                      <Text
                        style={{
                          color: isActiveBucket(bucket) ? tone : p.fgMuted,
                          fontSize: p.fontSm,
                          fontWeight: "600",
                        }}
                      >
                        {headerLabel}
                      </Text>
                      <Text style={{ color: p.fgSubtle, fontSize: p.fontSm }}>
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
                        // Active multi-agent workspaces default EXPANDED (sibling sessions NEVER vanish!);
                        // Inactive multi-agent workspaces default COLLAPSED (auto-expand if selected or toggled)
                        const isExpanded = activeMode
                          ? !state.collapsedActiveWorkspaceIds.includes(wsGroup.workspaceId)
                          : containsSelected ||
                            state.expandedWorkspaceIds.includes(wsGroup.workspaceId);

                        return (
                          <WorkspaceCard
                            key={`${bucket}:${wsGroup.workspaceId}`}
                            group={wsGroup}
                            p={p}
                            nowMs={nowMs}
                            activeAgentId={activeAgentId}
                            multiSelectMode={state.multiSelectMode}
                            selectedAgentIds={state.selectedAgentIds}
                            expandedParentIds={state.expandedParentIds}
                            isExpanded={isExpanded}
                            onToggleExpand={() =>
                              activeMode
                                ? store.toggleActiveWorkspaceCollapsed(wsGroup.workspaceId)
                                : store.toggleWorkspaceExpanded(wsGroup.workspaceId)
                            }
                            onOpenAgent={(node) => {
                              if (state.multiSelectMode) {
                                store.toggleSelectedAgent(node.agent.id);
                              } else {
                                openAgentFromNode(node);
                              }
                            }}
                            onOpenChild={(child) => openAgentFromNode(child)}
                            onOpenBrief={(node) => {
                              openAgentFromNode(node);
                              if (node.agent.workspaceId) {
                                openBriefInExplorer(node.agent.workspaceId);
                              }
                            }}
                            onToggleParentExpanded={(id) => store.toggleParentExpanded(id)}
                            onToggleRead={(node) => void handleToggleRead(node)}
                            onTogglePin={(node) => void handleTogglePin(node)}
                            onQuickSnooze={(node) => void handleQuickDefaultSnooze(node)}
                            onClearSnooze={(id) => void handleClearSnooze(id)}
                            onStop={(id) => void handleQuickStop(id)}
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

function QuietMetaLine({
  projectName,
  branch,
  diffStat,
  p,
}: {
  projectName: string | null;
  branch: string | null;
  diffStat: { readonly additions: number; readonly deletions: number } | null | undefined;
  p: CockpitPalette;
}) {
  const hasDiff = Boolean(diffStat && (diffStat.additions > 0 || diffStat.deletions > 0));
  if (!projectName && !branch && !hasDiff) return null;

  return (
    <View style={styles.metaLine}>
      {projectName ? (
        <Text numberOfLines={1} style={{ color: p.fgSubtle, fontSize: p.fontSm, flexShrink: 1 }}>
          {projectName}
        </Text>
      ) : null}
      {projectName && (branch || hasDiff) ? (
        <Text style={{ color: p.fgSubtle, fontSize: p.fontSm }}>·</Text>
      ) : null}
      {branch ? (
        <View style={styles.metaItem}>
          <Icon name="GitBranch" size={10} color={p.info} />
          <Text numberOfLines={1} style={{ color: p.info, fontSize: p.fontSm, flexShrink: 1 }}>
            {branch}
          </Text>
        </View>
      ) : null}
      {branch && hasDiff ? (
        <Text style={{ color: p.fgSubtle, fontSize: p.fontSm }}>·</Text>
      ) : null}
      {hasDiff && diffStat ? (
        <View style={styles.metaItem}>
          <Text style={{ color: p.success, fontSize: p.fontSm, fontWeight: "600" }}>
            +{formatCompactCount(diffStat.additions)}
          </Text>
          <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>
            -{formatCompactCount(diffStat.deletions)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function SubtaskTogglePill({
  node,
  expanded,
  p,
  onToggle,
}: {
  node: TriagedAgentNode;
  expanded: boolean;
  p: CockpitPalette;
  onToggle: () => void;
}) {
  const hasSubagents = node.totalSubagentCount > 0;
  const hasRunningSubtasks = node.runningSubtaskCount > 0 || node.waitingOnChildren;
  if (!hasSubagents && !hasRunningSubtasks) return null;

  const runningCount =
    node.runningSubtaskCount > 0 ? node.runningSubtaskCount : node.waitingOnCount;
  const label = node.waitingOnChildren
    ? `等待 ${runningCount} 个子任务`
    : node.runningSubtaskCount > 0
      ? `${node.runningSubtaskCount} 子任务运行中`
      : `${node.totalSubagentCount} 子任务`;

  const emphasized = hasRunningSubtasks || node.childDecisionCount > 0 || node.childAlertCount > 0;
  const tone =
    node.childDecisionCount > 0
      ? p.warning
      : node.childAlertCount > 0
        ? p.danger
        : p.info;
  const bg =
    node.childDecisionCount > 0
      ? p.warningSoft
      : node.childAlertCount > 0
        ? p.dangerSoft
        : emphasized
          ? p.infoSoft
          : "transparent";
  const border =
    node.childDecisionCount > 0
      ? p.warningBorder
      : node.childAlertCount > 0
        ? p.dangerBorder
        : emphasized
          ? p.infoBorder
          : p.hairline;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={hasSubagents ? { expanded } : undefined}
      onPress={hasSubagents ? onToggle : undefined}
      disabled={!hasSubagents}
      style={[
        styles.softPill,
        {
          borderColor: border,
          backgroundColor: bg,
        },
      ]}
    >
      {hasSubagents ? (
        <Icon
          name={expanded ? "ChevronDown" : "ChevronRight"}
          size={10}
          color={emphasized ? tone : p.fgMuted}
        />
      ) : (
        <Icon name="GitBranch" size={10} color={tone} />
      )}
      <Text
        numberOfLines={1}
        style={{
          color: emphasized ? tone : p.fgMuted,
          fontSize: p.fontSm,
          fontWeight: emphasized ? "600" : "500",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function SubtaskTree({
  node,
  activeAgentId,
  p,
  onOpenChild,
}: {
  node: TriagedAgentNode;
  activeAgentId: string | null;
  p: CockpitPalette;
  onOpenChild: (child: TriagedAgentNode) => void;
}) {
  if (node.children.length === 0 && node.providerSubagents.length === 0) return null;

  const statusMeta = (status: ProviderSubagentItem["status"]) => {
    switch (status) {
      case "running":
        return { color: p.info, label: "运行中" };
      case "completed":
        return { color: p.success, label: "完成" };
      case "failed":
        return { color: p.danger, label: "失败" };
      case "canceled":
        return { color: p.fgSubtle, label: "已取消" };
    }
  };

  return (
    <View style={[styles.subtaskTree, { borderLeftColor: p.infoBorder }]}>
      {node.children.map((child) => {
        const cTone = bucketToneColor(child.bucket, p);
        const cSelected = child.agent.id === activeAgentId;
        return (
          <Pressable
            key={child.agent.id}
            onPress={() => onOpenChild(child)}
            style={[
              styles.subtaskRow,
              { backgroundColor: cSelected ? p.accentSoft : p.surface0 },
            ]}
          >
            <View style={styles.rowBetween}>
              <View style={styles.rowCenter}>
                <View style={[styles.smallDot, { backgroundColor: cTone }]} />
                <Text
                  numberOfLines={1}
                  style={{ color: p.fg, fontSize: p.fontSm, fontWeight: "500", flex: 1 }}
                >
                  {child.agent.title || child.agent.id.slice(0, 8)}
                </Text>
              </View>
              <Text style={{ color: cTone, fontSize: p.fontSm }}>
                {COCKPIT_BUCKET_LABELS[child.bucket]}
              </Text>
            </View>
            {isActiveBucket(child.bucket) ? (
              <Text numberOfLines={1} style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                {child.headline}
              </Text>
            ) : null}
          </Pressable>
        );
      })}

      {node.providerSubagents.map((sub) => {
        const meta = statusMeta(sub.status);
        return (
          <View
            key={sub.id}
            style={[styles.subtaskRow, { backgroundColor: p.surface0 }]}
          >
            <View style={styles.rowBetween}>
              <View style={styles.rowCenter}>
                <View style={[styles.smallDot, { backgroundColor: meta.color }]} />
                <Text
                  numberOfLines={1}
                  style={{ color: p.fg, fontSize: p.fontSm, fontWeight: "500", flex: 1 }}
                >
                  {sub.title}
                </Text>
              </View>
              <Text style={{ color: meta.color, fontSize: p.fontSm }}>{meta.label}</Text>
            </View>
            {sub.lastAction ? (
              <Text numberOfLines={1} style={{ color: p.fgSubtle, fontSize: p.fontSm }}>
                {sub.lastAction}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function GhostQuickActions({
  node,
  p,
  onToggleRead,
  onTogglePin,
  onQuickSnooze,
  onClearSnooze,
  onStop,
  onOpenBrief,
}: {
  node: TriagedAgentNode;
  p: CockpitPalette;
  onToggleRead: () => void;
  onTogglePin: () => void;
  onQuickSnooze: () => void;
  onClearSnooze: () => void;
  onStop: () => void;
  onOpenBrief: () => void;
}) {
  const isRunning = node.agent.status === "running" || node.agent.status === "initializing";
  const snoozeBlockedByDecision = node.bucket === "decision";

  return (
    <View style={[styles.ghostActionStrip, { borderTopColor: p.hairline }]}>
      <View style={styles.ghostActionGroup}>
        {isRunning ? (
          <Pressable
            accessibilityLabel="中断运行"
            onPress={onStop}
            style={[styles.ghostActionBtn, { backgroundColor: p.dangerSoft }]}
          >
            <Icon name="Square" size={10} color={p.danger} />
            <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "500" }}>停止</Text>
          </Pressable>
        ) : null}

        <Pressable
          accessibilityLabel={node.isUnread ? "标为已读" : "保持未读"}
          onPress={onToggleRead}
          style={styles.ghostActionBtn}
        >
          <Icon
            name={node.isUnread ? "Check" : "EyeOff"}
            size={11}
            color={node.isUnread ? p.accent : p.fgMuted}
          />
          <Text
            style={{
              color: node.isUnread ? p.accent : p.fgMuted,
              fontSize: p.fontSm,
            }}
          >
            {node.isUnread ? "已读" : "未读"}
          </Text>
        </Pressable>

        <Pressable
          accessibilityLabel={node.receipt.pinned ? "取消置顶" : "置顶"}
          onPress={onTogglePin}
          style={styles.ghostActionBtn}
        >
          <Icon
            name="Pin"
            size={11}
            color={node.receipt.pinned ? p.accent : p.fgMuted}
          />
        </Pressable>

        {snoozeBlockedByDecision ? (
          <Pressable
            accessibilityLabel="待决策不可稍后处理"
            onPress={onQuickSnooze}
            style={[styles.ghostActionBtn, { opacity: 0.65 }]}
          >
            <Icon name="Clock" size={10} color={p.warning} />
            <Text style={{ color: p.warning, fontSize: p.fontSm }}>待决策禁稍后</Text>
          </Pressable>
        ) : node.isSnoozed ? (
          <Pressable
            accessibilityLabel="取消稍后"
            onPress={onClearSnooze}
            style={[styles.ghostActionBtn, { backgroundColor: p.snoozeSoft }]}
          >
            <Icon name="Clock" size={10} color={p.snooze} />
            <Text style={{ color: p.snooze, fontSize: p.fontSm, fontWeight: "500" }}>唤醒</Text>
          </Pressable>
        ) : (
          <Pressable
            accessibilityLabel="稍后处理"
            onPress={onQuickSnooze}
            style={styles.ghostActionBtn}
          >
            <Icon name="Clock" size={11} color={p.fgMuted} />
          </Pressable>
        )}
      </View>

      <Pressable
        accessibilityLabel="打开决策简报"
        onPress={onOpenBrief}
        style={styles.ghostActionBtn}
      >
        <Icon name="PanelRight" size={12} color={p.fgMuted} />
      </Pressable>
    </View>
  );
}

function MemberSessionRow({
  node,
  p,
  nowMs,
  isSelected,
  multiSelectMode,
  isChecked,
  subtasksExpanded,
  activeAgentId,
  onOpen,
  onOpenChild,
  onOpenBrief,
  onToggleSubtasks,
  onToggleRead,
  onTogglePin,
  onQuickSnooze,
  onClearSnooze,
  onStop,
}: {
  node: TriagedAgentNode;
  p: CockpitPalette;
  nowMs: number;
  isSelected: boolean;
  multiSelectMode: boolean;
  isChecked: boolean;
  subtasksExpanded: boolean;
  activeAgentId: string | null;
  onOpen: () => void;
  onOpenChild: (child: TriagedAgentNode) => void;
  onOpenBrief: () => void;
  onToggleSubtasks: () => void;
  onToggleRead: () => void;
  onTogglePin: () => void;
  onQuickSnooze: () => void;
  onClearSnooze: () => void;
  onStop: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const mTone = bucketToneColor(node.bucket, p);
  const memberActive = isActiveBucket(node.bucket);
  const snoozeInfo = node.isSnoozed
    ? formatSnoozeRemainingZh(node.receipt.snoozedUntil, nowMs)
    : null;
  const flowLabel = formatFlowTagLabel(node.receipt.flowTag);
  const flowColors = flowTagToneColors(node.receipt.flowTag, p);
  const showActions = !multiSelectMode && (isSelected || memberActive);
  const autoExpandSubtasks =
    subtasksExpanded || node.childDecisionCount > 0 || node.childAlertCount > 0;

  return (
    <View
      style={[
        styles.memberRow,
        {
          backgroundColor: isSelected
            ? p.accentSoft
            : hovered
              ? p.surface2
              : "transparent",
        },
      ]}
    >
      <Pressable
        accessibilityRole={multiSelectMode ? "checkbox" : "button"}
        accessibilityState={multiSelectMode ? { checked: isChecked } : undefined}
        onPress={onOpen}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={{ gap: 3 }}
      >
        <View style={styles.rowBetween}>
          <View style={styles.rowCenter}>
            {multiSelectMode ? (
              <Icon
                name={isChecked ? "CheckSquare" : "Square"}
                size={12}
                color={isChecked ? p.accent : p.fgMuted}
              />
            ) : null}
            <View style={[styles.smallDot, { backgroundColor: mTone }]} />
            <ProviderIcon provider={node.agent.provider} size={11} />
            <Text
              numberOfLines={1}
              style={{
                color: p.fg,
                fontSize: p.fontSm,
                fontWeight: isSelected || memberActive ? "600" : "400",
                flex: 1,
              }}
            >
              {node.agent.title || node.agent.id.slice(0, 8)}
            </Text>
            {node.receipt.pinned ? <Icon name="Pin" size={10} color={p.accent} /> : null}
          </View>
          <Text
            style={{
              color: memberActive ? mTone : p.fgSubtle,
              fontSize: p.fontSm,
              fontWeight: memberActive ? "600" : "400",
              flexShrink: 0,
            }}
          >
            {snoozeInfo ? snoozeInfo.remainingLabel : COCKPIT_BUCKET_LABELS[node.bucket]}
          </Text>
        </View>

        {memberActive && !node.isSnoozed ? (
          <Text
            numberOfLines={1}
            style={[
              styles.headline,
              {
                color:
                  node.bucket === "decision"
                    ? p.warning
                    : node.bucket === "alert"
                      ? p.danger
                      : p.fgMuted,
                fontSize: p.fontSm,
              },
            ]}
          >
            {node.headline}
          </Text>
        ) : null}
      </Pressable>

      {snoozeInfo || flowLabel || node.totalSubagentCount > 0 || node.waitingOnChildren ? (
        <View style={styles.badgeRow}>
          {snoozeInfo ? (
            <View style={[styles.softPill, { borderColor: p.snoozeBorder, backgroundColor: p.snoozeSoft }]}>
              <Icon name="Clock" size={10} color={p.snooze} />
              <Text style={{ color: p.snooze, fontSize: p.fontSm, fontWeight: "600" }}>
                {snoozeInfo.fullLabel}
              </Text>
            </View>
          ) : null}
          {flowLabel ? (
            <View style={[styles.softPill, { borderColor: flowColors.border, backgroundColor: flowColors.bg }]}>
              <Text style={{ color: flowColors.fg, fontSize: p.fontSm }}>{flowLabel}</Text>
            </View>
          ) : null}
          <SubtaskTogglePill
            node={node}
            expanded={autoExpandSubtasks}
            p={p}
            onToggle={onToggleSubtasks}
          />
        </View>
      ) : null}

      {autoExpandSubtasks ? (
        <SubtaskTree
          node={node}
          activeAgentId={activeAgentId}
          p={p}
          onOpenChild={onOpenChild}
        />
      ) : null}

      {showActions ? (
        <GhostQuickActions
          node={node}
          p={p}
          onToggleRead={onToggleRead}
          onTogglePin={onTogglePin}
          onQuickSnooze={onQuickSnooze}
          onClearSnooze={onClearSnooze}
          onStop={onStop}
          onOpenBrief={onOpenBrief}
        />
      ) : null}
    </View>
  );
}

function WorkspaceCard({
  group,
  p,
  nowMs,
  activeAgentId,
  multiSelectMode,
  selectedAgentIds,
  expandedParentIds,
  isExpanded,
  onToggleExpand,
  onOpenAgent,
  onOpenChild,
  onOpenBrief,
  onToggleParentExpanded,
  onToggleRead,
  onTogglePin,
  onQuickSnooze,
  onClearSnooze,
  onStop,
}: {
  group: TriagedWorkspaceGroup;
  p: CockpitPalette;
  nowMs: number;
  activeAgentId: string | null;
  multiSelectMode: boolean;
  selectedAgentIds: readonly string[];
  expandedParentIds: readonly string[];
  isExpanded: boolean;
  onToggleExpand: () => void;
  onOpenAgent: (node: TriagedAgentNode) => void;
  onOpenChild: (child: TriagedAgentNode) => void;
  onOpenBrief: (node: TriagedAgentNode) => void;
  onToggleParentExpanded: (id: string) => void;
  onToggleRead: (node: TriagedAgentNode) => void;
  onTogglePin: (node: TriagedAgentNode) => void;
  onQuickSnooze: (node: TriagedAgentNode) => void;
  onClearSnooze: (id: string) => void;
  onStop: (id: string) => void;
}) {
  const [hovered, setHovered] = useState(false);

  const wsTitle = getWorkspaceDisplayTitle(group);
  const projectName = getCleanProjectName(group.projectDisplayName, wsTitle);
  const branch = group.workspace?.branch ?? null;
  const diffStat = group.workspace?.diffStat;
  const tone = bucketToneColor(group.bucket, p);
  const soft = bucketSoftColors(group.bucket, p);
  const activeWs = isActiveBucket(group.bucket);
  const isSingleMember = group.members.length === 1;
  const primary = group.primaryNode;
  const containsSelected = group.members.some(
    (m) =>
      m.agent.id === activeAgentId ||
      m.children.some((c) => c.agent.id === activeAgentId),
  );
  const showLeftRail = containsSelected || activeWs;
  const railColor = containsSelected && !activeWs ? p.accent : tone;

  if (isSingleMember) {
    const isSelected = primary.agent.id === activeAgentId;
    const isChecked = selectedAgentIds.includes(primary.agent.id);
    const snoozeInfo = primary.isSnoozed
      ? formatSnoozeRemainingZh(primary.receipt.snoozedUntil, nowMs)
      : null;
    const flowLabel = formatFlowTagLabel(primary.receipt.flowTag);
    const flowColors = flowTagToneColors(primary.receipt.flowTag, p);
    const subtasksExpanded =
      expandedParentIds.includes(primary.agent.id) ||
      primary.childDecisionCount > 0 ||
      primary.childAlertCount > 0;
    const showActions = !multiSelectMode && (isSelected || activeWs);

    return (
      <View
        style={[
          styles.wsCard,
          {
            borderColor: isSelected
              ? p.accentBorder
              : activeWs
                ? soft.border
                : p.hairline,
            backgroundColor: isSelected
              ? p.accentSoft
              : hovered
                ? p.surface2
                : p.surface1,
          },
        ]}
      >
        {showLeftRail ? <View style={[styles.wsRail, { backgroundColor: railColor }]} /> : null}
        <View style={styles.wsCardInner}>
          <Pressable
            accessibilityRole={multiSelectMode ? "checkbox" : "button"}
            accessibilityState={multiSelectMode ? { checked: isChecked } : undefined}
            onPress={() => onOpenAgent(primary)}
            onHoverIn={() => setHovered(true)}
            onHoverOut={() => setHovered(false)}
            style={{ gap: 4 }}
          >
            <View style={styles.rowBetween}>
              <View style={styles.rowCenter}>
                {multiSelectMode ? (
                  <Icon
                    name={isChecked ? "CheckSquare" : "Square"}
                    size={13}
                    color={isChecked ? p.accent : p.fgMuted}
                  />
                ) : null}
                <View style={[styles.dot, { backgroundColor: tone }]} />
                <Text numberOfLines={1} style={[styles.titleText, { color: p.fg, fontSize: p.fontBase }]}>
                  {wsTitle}
                </Text>
                {primary.receipt.pinned ? <Icon name="Pin" size={11} color={p.accent} /> : null}
              </View>
              <Text style={{ color: p.fgSubtle, fontSize: p.fontSm, flexShrink: 0 }}>
                {formatRelativeTimeZh(primary.agent.lastActivityAt, nowMs)}
              </Text>
            </View>

            <QuietMetaLine
              projectName={projectName}
              branch={branch}
              diffStat={diffStat}
              p={p}
            />

            {activeWs && !primary.isSnoozed ? (
              <Text
                numberOfLines={2}
                style={[
                  styles.headline,
                  {
                    color:
                      primary.bucket === "decision"
                        ? p.warning
                        : primary.bucket === "alert"
                          ? p.danger
                          : p.fgMuted,
                    fontSize: p.fontSm,
                  },
                ]}
              >
                {primary.headline}
              </Text>
            ) : null}
          </Pressable>

          {snoozeInfo || flowLabel || primary.totalSubagentCount > 0 || primary.waitingOnChildren ? (
            <View style={styles.badgeRow}>
              {snoozeInfo ? (
                <View style={[styles.softPill, { borderColor: p.snoozeBorder, backgroundColor: p.snoozeSoft }]}>
                  <Icon name="Clock" size={10} color={p.snooze} />
                  <Text style={{ color: p.snooze, fontSize: p.fontSm, fontWeight: "600" }}>
                    稍后 · {snoozeInfo.fullLabel}
                  </Text>
                </View>
              ) : null}
              {flowLabel ? (
                <View style={[styles.softPill, { borderColor: flowColors.border, backgroundColor: flowColors.bg }]}>
                  <Text style={{ color: flowColors.fg, fontSize: p.fontSm }}>{flowLabel}</Text>
                </View>
              ) : null}
              <SubtaskTogglePill
                node={primary}
                expanded={subtasksExpanded}
                p={p}
                onToggle={() => onToggleParentExpanded(primary.agent.id)}
              />
            </View>
          ) : null}

          {subtasksExpanded ? (
            <SubtaskTree
              node={primary}
              activeAgentId={activeAgentId}
              p={p}
              onOpenChild={onOpenChild}
            />
          ) : null}

          {showActions ? (
            <GhostQuickActions
              node={primary}
              p={p}
              onToggleRead={() => onToggleRead(primary)}
              onTogglePin={() => onTogglePin(primary)}
              onQuickSnooze={() => onQuickSnooze(primary)}
              onClearSnooze={() => onClearSnooze(primary.agent.id)}
              onStop={() => onStop(primary.agent.id)}
              onOpenBrief={() => onOpenBrief(primary)}
            />
          ) : null}
        </View>
      </View>
    );
  }

  // Multi-agent Workspace card: NEVER splits across buckets; active buckets show inline session rows!
  const selectedMemberCount = multiSelectMode
    ? group.members.filter((m) => selectedAgentIds.includes(m.agent.id)).length
    : 0;

  return (
    <View
      style={[
        styles.wsCard,
        {
          borderColor: containsSelected
            ? p.accentBorder
            : activeWs
              ? soft.border
              : p.hairline,
          backgroundColor: hovered && !isExpanded ? p.surface2 : p.surface1,
        },
      ]}
    >
      {showLeftRail ? <View style={[styles.wsRail, { backgroundColor: railColor }]} /> : null}
      <View style={styles.wsCardInner}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: isExpanded }}
          onPress={onToggleExpand}
          onHoverIn={() => setHovered(true)}
          onHoverOut={() => setHovered(false)}
          style={{ gap: 4 }}
        >
          <View style={styles.rowBetween}>
            <View style={styles.rowCenter}>
              <View style={[styles.dot, { backgroundColor: tone }]} />
              <Text numberOfLines={1} style={[styles.titleText, { color: p.fg, fontSize: p.fontBase }]}>
                {wsTitle}
              </Text>
              {group.hasPinned ? <Icon name="Pin" size={11} color={p.accent} /> : null}
            </View>
            <View style={styles.rowCenter}>
              {!isExpanded && selectedMemberCount > 0 ? (
                <View style={[styles.softPill, { borderColor: p.accentBorder, backgroundColor: p.accentSoft }]}>
                  <Text style={{ color: p.accent, fontSize: p.fontSm, fontWeight: "600" }}>
                    已选 {selectedMemberCount}
                  </Text>
                </View>
              ) : null}
              <View
                style={[
                  styles.softPill,
                  {
                    borderColor: activeWs ? soft.border : p.hairline,
                    backgroundColor: activeWs ? soft.bg : p.surface0,
                  },
                ]}
              >
                <Icon
                  name={isExpanded ? "ChevronDown" : "ChevronRight"}
                  size={10}
                  color={activeWs ? tone : p.fgMuted}
                />
                <Text
                  style={{
                    color: activeWs ? tone : p.fgMuted,
                    fontSize: p.fontSm,
                    fontWeight: "600",
                  }}
                >
                  {group.members.length} 会话
                </Text>
              </View>
              <Text style={{ color: p.fgSubtle, fontSize: p.fontSm }}>
                {formatRelativeTimeZh(group.latestActivityAt, nowMs)}
              </Text>
            </View>
          </View>

          <QuietMetaLine
            projectName={projectName}
            branch={branch}
            diffStat={diffStat}
            p={p}
          />

          {!isExpanded && group.runningSubtaskCount > 0 ? (
            <View style={styles.badgeRow}>
              <View style={[styles.softPill, { borderColor: p.infoBorder, backgroundColor: p.infoSoft }]}>
                <Icon name="GitBranch" size={10} color={p.info} />
                <Text style={{ color: p.info, fontSize: p.fontSm, fontWeight: "600" }}>
                  {group.runningSubtaskCount} 子任务运行中
                </Text>
              </View>
            </View>
          ) : null}
        </Pressable>

        {isExpanded ? (
          <View style={[styles.membersWrap, { borderTopColor: p.hairline }]}>
            {group.members.map((member) => (
              <MemberSessionRow
                key={member.agent.id}
                node={member}
                p={p}
                nowMs={nowMs}
                isSelected={member.agent.id === activeAgentId}
                multiSelectMode={multiSelectMode}
                isChecked={selectedAgentIds.includes(member.agent.id)}
                subtasksExpanded={expandedParentIds.includes(member.agent.id)}
                activeAgentId={activeAgentId}
                onOpen={() => onOpenAgent(member)}
                onOpenChild={onOpenChild}
                onOpenBrief={() => onOpenBrief(member)}
                onToggleSubtasks={() => onToggleParentExpanded(member.agent.id)}
                onToggleRead={() => onToggleRead(member)}
                onTogglePin={() => onTogglePin(member)}
                onQuickSnooze={() => onQuickSnooze(member)}
                onClearSnooze={() => onClearSnooze(member.agent.id)}
                onStop={() => onStop(member.agent.id)}
              />
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}
