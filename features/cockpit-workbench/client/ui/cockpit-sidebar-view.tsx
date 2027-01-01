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
} from "../../shared/contracts";
import {
  COCKPIT_BRIEF_PANEL_ID,
  COCKPIT_SETTINGS_ID,
  cockpitPreferences,
  defaultCockpitPreferences,
} from "../../shared/settings";
import {
  COCKPIT_BUCKET_LABELS,
  buildCockpitTriage,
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

const ACTIVE_AGENT_BUCKETS: readonly CockpitBucket[] = [
  "decision",
  "alert",
  "review",
  "running",
  "snoozed",
];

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
    paddingVertical: 8,
    borderBottomWidth: 1,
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
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  iconBtn: {
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  pulseRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  pulsePill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingVertical: 4,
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
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  searchBox: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 6,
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
    borderBottomWidth: 1,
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
    borderBottomWidth: 1,
  },
  listContent: {
    padding: 6,
    gap: 8,
  },
  bucketSection: {
    gap: 4,
  },
  bucketHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 4,
    paddingVertical: 3,
  },
  bucketHeaderLead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  bucketCountBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 999,
    borderWidth: 1,
  },
  card: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 7,
    gap: 4,
    overflow: "hidden",
  },
  cardTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minWidth: 0,
  },
  cardTitleWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  cardTitle: {
    fontWeight: "600",
    flexShrink: 1,
  },
  cardAgentSuffix: {
    flexShrink: 2,
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 4,
    minWidth: 0,
  },
  tagPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    borderWidth: 1,
    maxWidth: "100%",
  },
  diffWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    borderWidth: 1,
  },
  cardHeadline: {
    lineHeight: 15,
  },
  quickBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4,
    paddingTop: 3,
    borderTopWidth: 1,
  },
  quickGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  quickBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
  },
  childWrap: {
    marginLeft: 10,
    paddingLeft: 8,
    borderLeftWidth: 2,
    gap: 3,
    marginTop: 3,
  },
  childCard: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 5,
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

    // Track mounted sidebar view, sync resolved preferences, and register single roster collector fallback
    useEffect(() => {
      const unmountView = store.mountSidebarView();
      const unclaimCollector = store.registerRosterCollectorCandidate(collectorId);
      return () => {
        unclaimCollector();
        unmountView();
      };
    }, [collectorId]);

    useEffect(() => {
      if (settingsState.status === "ready") {
        store.setPreferences(settingsState.values);
      }
    }, [settingsState]);

    // Refresh relative timestamps, snooze countdowns & silent-stuck evaluation every 20s while visible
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

    // Hydrate server summaries/permissions for visible agents (covers cold-start & projectless workspaces!)
    const enrichKey = useMemo(() => {
      const ids = triage.roots
        .filter(
          (n) =>
            !n.ledger.deterministicSummary ||
            n.agent.attentionReason === "permission" ||
            n.agent.status === "running",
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

    // Conditional auto-read ONLY when sidebarView is genuinely active and observing an idle unread agent on this host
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
      activeNode?.receipt.keepUnread,
      activeNode?.receipt.unreadVersion,
      activeNode?.ledger.latestTurnId,
      activeNode?.ledger.activeTurn,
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

        // Apply 4-mode right Explorer linkage: urgent_only / when_collapsed / always / manual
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

    // Execute intent-based cross-workspace jump requested by Command Center `cockpit.next-urgent`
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

    // Web-gated lightweight shortcuts inside Cockpit SidebarView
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
      { bucket: "decision", label: "决策", count: triage.counts.decision },
      { bucket: "alert", label: "异常", count: triage.counts.alert },
      { bucket: "review", label: "未读", count: triage.counts.review },
      { bucket: "running", label: "运行", count: triage.counts.running },
    ];

    const hasActiveFilter =
      state.filter.query.trim().length > 0 ||
      state.filter.bucket !== "all" ||
      state.filter.projectKey !== "all" ||
      state.filter.showBackground ||
      !state.filter.showSnoozed;

    const activeBucketsByKey = useMemo(() => {
      const map = new Map<CockpitBucket, readonly TriagedAgentNode[]>();
      for (const group of triage.buckets) {
        map.set(group.bucket, group.items);
      }
      return map;
    }, [triage.buckets]);

    const hasAnyVisible =
      ACTIVE_AGENT_BUCKETS.some((b) => (activeBucketsByKey.get(b)?.length ?? 0) > 0) ||
      triage.idleWorkspaces.length > 0 ||
      triage.dormantWorkspaces.length > 0;

    return (
      <View style={[styles.root, { backgroundColor: p.surface0 }]} testID="cockpit-sidebar-view">
        {/* Top bar */}
        <View style={[styles.header, { borderBottomColor: p.border }]}>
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
                styles.iconBtn,
                {
                  borderColor: state.multiSelectMode ? p.accent : p.border,
                  backgroundColor: state.multiSelectMode ? p.accent : p.surface1,
                },
              ]}
            >
              <Icon
                name="Send"
                size={12}
                color={state.multiSelectMode ? p.accentFg : p.fgMuted}
              />
            </Pressable>
            <Pressable
              accessibilityLabel="驾驶舱配置"
              onPress={() => client.openSettings(COCKPIT_SETTINGS_ID)}
              style={[styles.iconBtn, { borderColor: p.border, backgroundColor: p.surface1 }]}
            >
              <Icon name="Settings" size={12} color={p.fgMuted} />
            </Pressable>
            <Pressable
              accessibilityLabel="返回默认侧栏"
              onPress={() => void client.sidebarView.selectDefault()}
              style={[styles.iconBtn, { borderColor: p.border, backgroundColor: p.surface1 }]}
            >
              <Icon name="PanelLeft" size={12} color={p.fgMuted} />
              <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>默认</Text>
            </Pressable>
          </View>
        </View>

        {/* Live attention pulse strip with semantic tint when count > 0 */}
        <View style={[styles.pulseRow, { borderBottomColor: p.border }]}>
          {pulseItems.map((item) => {
            const selected = state.filter.bucket === item.bucket;
            const tone = bucketToneColor(item.bucket, p);
            const soft = bucketSoftColors(item.bucket, p);
            const emphasized = selected || item.count > 0;
            return (
              <Pressable
                key={item.bucket}
                onPress={() =>
                  store.setFilter({ bucket: selected ? "all" : item.bucket })
                }
                style={[
                  styles.pulsePill,
                  {
                    borderColor: selected ? tone : item.count > 0 ? soft.border : p.border,
                    backgroundColor: emphasized ? soft.bg : p.surface1,
                  },
                ]}
              >
                <View style={[styles.dot, { backgroundColor: item.count > 0 ? tone : p.fgMuted }]} />
                <Text
                  numberOfLines={1}
                  style={{
                    color: emphasized ? tone : p.fgMuted,
                    fontSize: p.fontSm,
                    fontWeight: emphasized ? "600" : "400",
                  }}
                >
                  {item.label} {item.count}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Search & Filter */}
        <View style={[styles.searchWrap, { borderBottomColor: p.border }]}>
          <View
            style={[
              styles.searchBox,
              { borderColor: p.border, backgroundColor: p.surface1 },
            ]}
          >
            <Icon name="Search" size={12} color={p.fgMuted} />
            <TextInput
              ref={searchRef}
              value={state.filter.query}
              onChangeText={(text) => store.setFilter({ query: text })}
              placeholder="筛选工作区、项目、分支…"
              placeholderTextColor={p.fgMuted}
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
              styles.iconBtn,
              {
                borderColor: showFilters || hasActiveFilter ? p.accent : p.border,
                backgroundColor: showFilters || hasActiveFilter ? p.accentSoft : p.surface1,
              },
            ]}
          >
            <Icon
              name="SlidersHorizontal"
              size={12}
              color={showFilters || hasActiveFilter ? p.accent : p.fgMuted}
            />
          </Pressable>
        </View>

        {showFilters ? (
          <View style={[styles.filterDrawer, { borderBottomColor: p.border, backgroundColor: p.surface1 }]}>
            <View style={styles.filterChips}>
              <Pressable
                onPress={() => store.setFilter({ projectKey: "all" })}
                style={[
                  styles.miniChip,
                  {
                    borderColor: state.filter.projectKey === "all" ? p.accent : p.border,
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
                        borderColor: activeProj ? p.accent : p.border,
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
                    borderColor: state.filter.showSnoozed ? p.snoozeBorder : p.border,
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
                    borderColor: state.filter.showBackground ? p.accent : p.border,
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
                  style={[styles.miniChip, { borderColor: p.border, backgroundColor: p.surface0 }]}
                >
                  <Text style={{ color: p.accent, fontSize: p.fontSm }}>重置</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        {/* Multi-select batch broadcast bar */}
        {state.multiSelectMode ? (
          <View style={[styles.multiBar, { borderBottomColor: p.border, backgroundColor: p.surface2 }]}>
            <Text style={{ color: p.fg, fontSize: p.fontSm, fontWeight: "600" }}>
              已选 {state.selectedAgentIds.length}/20
            </Text>
            <View style={styles.headerActions}>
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
                  styles.iconBtn,
                  {
                    borderColor: p.accent,
                    backgroundColor: p.accent,
                    opacity: state.selectedAgentIds.length === 0 ? 0.45 : 1,
                  },
                ]}
              >
                <Icon name="Send" size={11} color={p.accentFg} />
                <Text style={{ color: p.accentFg, fontSize: p.fontSm, fontWeight: "600" }}>
                  广播
                </Text>
              </Pressable>
              <Pressable
                disabled={state.selectedAgentIds.length === 0}
                onPress={() => void handleBatchMarkRead()}
                style={[
                  styles.iconBtn,
                  {
                    borderColor: p.border,
                    backgroundColor: p.surface1,
                    opacity: state.selectedAgentIds.length === 0 ? 0.45 : 1,
                  },
                ]}
              >
                <Text style={{ color: p.fg, fontSize: p.fontSm }}>已读</Text>
              </Pressable>
              <Pressable
                onPress={() => store.toggleMultiSelect(false)}
                style={[styles.iconBtn, { borderColor: p.border, backgroundColor: p.surface1 }]}
              >
                <Icon name="X" size={11} color={p.fgMuted} />
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* Hybrid 7-Bucket Triage Queue */}
        <ScrollView style={{ flex: 1 }}>
          <View style={styles.listContent}>
            {!state.installationHostId ? (
              <View style={styles.emptyBox}>
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                  正在同步本地宿主名册…
                </Text>
              </View>
            ) : !hasAnyVisible ? (
              <View style={styles.emptyBox}>
                <Icon name="CheckCircle2" size={20} color={p.fgMuted} />
                <Text style={{ color: p.fg, fontSize: p.fontBase, fontWeight: "500" }}>
                  {hasActiveFilter ? "没有匹配的本地工作区或会话" : "当前宿主暂无活跃会话"}
                </Text>
                {hasActiveFilter ? (
                  <Pressable
                    onPress={() => store.resetFilter()}
                    style={[styles.miniChip, { borderColor: p.accent, backgroundColor: p.surface1 }]}
                  >
                    <Text style={{ color: p.accent, fontSize: p.fontSm }}>清除筛选</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : (
              <>
                {/* 1. Active & Urgent Buckets (per-Agent cards) */}
                {ACTIVE_AGENT_BUCKETS.map((bucket) => {
                  const items = activeBucketsByKey.get(bucket) ?? [];
                  if (items.length === 0) return null;
                  const collapsed = state.collapsedBuckets.includes(bucket);
                  const tone = bucketToneColor(bucket, p);
                  const soft = bucketSoftColors(bucket, p);
                  return (
                    <View key={bucket} style={styles.bucketSection}>
                      <Pressable
                        onPress={() => store.toggleBucketCollapsed(bucket)}
                        style={styles.bucketHeader}
                      >
                        <View style={styles.bucketHeaderLead}>
                          <Icon
                            name={collapsed ? "ChevronRight" : "ChevronDown"}
                            size={12}
                            color={tone}
                          />
                          <View style={[styles.dot, { backgroundColor: tone }]} />
                          <Text
                            style={{
                              color: tone,
                              fontSize: p.fontSm,
                              fontWeight: "600",
                            }}
                          >
                            {COCKPIT_BUCKET_LABELS[bucket]}
                          </Text>
                          <View
                            style={[
                              styles.bucketCountBadge,
                              { backgroundColor: soft.bg, borderColor: soft.border },
                            ]}
                          >
                            <Text style={{ color: soft.fg, fontSize: p.fontSm, fontWeight: "600" }}>
                              {items.length}
                            </Text>
                          </View>
                        </View>
                      </Pressable>

                      {!collapsed
                        ? items.map((node) => (
                            <TriageAgentRow
                              key={node.agent.id}
                              node={node}
                              workspaceAgentCount={
                                triage.agentCountByWorkspaceId.get(node.agent.workspaceId) ?? 1
                              }
                              palette={p}
                              nowMs={nowMs}
                              isActive={activeAgentId === node.agent.id}
                              activeAgentId={activeAgentId}
                              multiSelectMode={state.multiSelectMode}
                              selected={state.selectedAgentIds.includes(node.agent.id)}
                              expanded={state.expandedParentIds.includes(node.agent.id)}
                              onPress={() =>
                                state.multiSelectMode
                                  ? store.toggleSelectedAgent(node.agent.id)
                                  : openAgentFromNode(node)
                              }
                              onToggleExpand={() => store.toggleParentExpanded(node.agent.id)}
                              onOpenChild={(child) => openAgentFromNode(child)}
                              onOpenBrief={() => {
                                openAgentFromNode(node);
                                if (node.agent.workspaceId) openBriefInExplorer(node.agent.workspaceId);
                              }}
                              onToggleRead={() => void handleToggleRead(node)}
                              onTogglePin={() => void handleTogglePin(node)}
                              onDefaultSnooze={() => void handleQuickDefaultSnooze(node)}
                              onClearSnooze={() => void handleClearSnooze(node.agent.id)}
                              onStop={() => void handleQuickStop(node.agent.id)}
                            />
                          ))
                        : null}
                    </View>
                  );
                })}

                {/* 2. Idle & Dormant Buckets (Workspace-grouped cards!) */}
                {(
                  [
                    {
                      bucket: "idle" as const,
                      label: COCKPIT_BUCKET_LABELS.idle,
                      groups: triage.idleWorkspaces,
                    },
                    {
                      bucket: "dormant" as const,
                      label:
                        preferences.staleInactiveDays > 0
                          ? `${COCKPIT_BUCKET_LABELS.dormant}（>${preferences.staleInactiveDays}d）`
                          : COCKPIT_BUCKET_LABELS.dormant,
                      groups: triage.dormantWorkspaces,
                    },
                  ] as const
                ).map(({ bucket, label, groups }) => {
                  if (groups.length === 0) return null;
                  const searching = state.filter.query.trim().length > 0;
                  const collapsed = !searching && state.collapsedBuckets.includes(bucket);
                  return (
                    <View key={bucket} style={styles.bucketSection}>
                      <Pressable
                        onPress={() => store.toggleBucketCollapsed(bucket)}
                        style={styles.bucketHeader}
                      >
                        <View style={styles.bucketHeaderLead}>
                          <Icon
                            name={collapsed ? "ChevronRight" : "ChevronDown"}
                            size={12}
                            color={p.fgMuted}
                          />
                          <Icon
                            name={bucket === "dormant" ? "Moon" : "Circle"}
                            size={10}
                            color={p.fgMuted}
                          />
                          <Text
                            style={{
                              color: p.fgMuted,
                              fontSize: p.fontSm,
                              fontWeight: "600",
                            }}
                          >
                            {label} · {groups.length}
                          </Text>
                        </View>
                      </Pressable>

                      {!collapsed
                        ? groups.map((group) => (
                            <WorkspaceBucketRow
                              key={`${bucket}:${group.workspaceId}`}
                              group={group}
                              palette={p}
                              nowMs={nowMs}
                              activeAgentId={activeAgentId}
                              multiSelectMode={state.multiSelectMode}
                              selectedAgentIds={state.selectedAgentIds}
                              expanded={
                                searching ||
                                state.expandedWorkspaceIds.includes(group.workspaceId)
                              }
                              expandedParentIds={state.expandedParentIds}
                              autoExpandChildren={searching}
                              onToggleExpand={() => store.toggleWorkspaceExpanded(group.workspaceId)}
                              onToggleParentExpand={(parentId) => store.toggleParentExpanded(parentId)}
                              onOpenAgent={(member) =>
                                state.multiSelectMode
                                  ? store.toggleSelectedAgent(member.agent.id)
                                  : openAgentFromNode(member)
                              }
                              onOpenChild={(child) => openAgentFromNode(child)}
                              onOpenBrief={(member) => {
                                openAgentFromNode(member);
                                if (member.agent.workspaceId) openBriefInExplorer(member.agent.workspaceId);
                              }}
                              onToggleRead={(member) => void handleToggleRead(member)}
                              onTogglePin={(member) => void handleTogglePin(member)}
                              onDefaultSnooze={(member) => void handleQuickDefaultSnooze(member)}
                            />
                          ))
                        : null}
                    </View>
                  );
                })}
              </>
            )}
          </View>
        </ScrollView>

        {state.rosterCollectorOwnerId === collectorId ? (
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

function ColorizedDiffBadge({
  additions,
  deletions,
  palette: p,
}: {
  additions: number;
  deletions: number;
  palette: CockpitPalette;
}) {
  if (additions <= 0 && deletions <= 0) return null;
  return (
    <View
      style={[
        styles.diffWrap,
        { backgroundColor: p.surface0, borderColor: p.border },
      ]}
    >
      {additions > 0 ? (
        <Text style={{ color: p.success, fontSize: p.fontSm, fontWeight: "600" }}>
          +{additions}
        </Text>
      ) : null}
      {deletions > 0 ? (
        <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>
          -{deletions}
        </Text>
      ) : null}
    </View>
  );
}

function WorkspaceContextRow({
  projectName,
  branch,
  diffStat,
  palette: p,
}: {
  projectName: string;
  branch: string | null | undefined;
  diffStat: { readonly additions: number; readonly deletions: number } | null | undefined;
  palette: CockpitPalette;
}) {
  return (
    <View style={styles.metaRow}>
      <View
        style={[
          styles.tagPill,
          { backgroundColor: p.surface2, borderColor: p.border },
        ]}
      >
        <Icon name="Folder" size={10} color={p.fgMuted} />
        <Text numberOfLines={1} style={{ color: p.fgMuted, fontSize: p.fontSm, flexShrink: 1 }}>
          {projectName}
        </Text>
      </View>
      {branch ? (
        <View
          style={[
            styles.tagPill,
            { backgroundColor: p.infoSoft, borderColor: p.infoBorder },
          ]}
        >
          <Icon name="GitBranch" size={10} color={p.info} />
          <Text numberOfLines={1} style={{ color: p.info, fontSize: p.fontSm, fontWeight: "500", flexShrink: 1 }}>
            {branch}
          </Text>
        </View>
      ) : null}
      {diffStat ? (
        <ColorizedDiffBadge
          additions={diffStat.additions}
          deletions={diffStat.deletions}
          palette={p}
        />
      ) : null}
    </View>
  );
}

function TriageAgentRow({
  node,
  workspaceAgentCount,
  palette: p,
  nowMs,
  isActive,
  activeAgentId,
  multiSelectMode,
  selected,
  expanded,
  onPress,
  onToggleExpand,
  onOpenChild,
  onOpenBrief,
  onToggleRead,
  onTogglePin,
  onDefaultSnooze,
  onClearSnooze,
  onStop,
}: {
  node: TriagedAgentNode;
  workspaceAgentCount: number;
  palette: CockpitPalette;
  nowMs: number;
  isActive: boolean;
  activeAgentId: string | null;
  multiSelectMode: boolean;
  selected: boolean;
  expanded: boolean;
  onPress: () => void;
  onToggleExpand: () => void;
  onOpenChild: (child: TriagedAgentNode) => void;
  onOpenBrief: () => void;
  onToggleRead: () => void;
  onTogglePin: () => void;
  onDefaultSnooze: () => void;
  onClearSnooze: () => void;
  onStop: () => void;
}) {
  const tone = bucketToneColor(node.bucket, p);
  const wsTitle = node.workspace?.title || node.workspace?.name || node.projectDisplayName;
  const agentTitle = node.agent.title?.trim() || `${node.agent.provider} · ${node.agent.id.slice(0, 6)}`;
  const showAgentSuffix = workspaceAgentCount >= 2 || !node.workspace;
  const flowLabel = formatFlowTagLabel(node.receipt.flowTag);
  const flowTone = flowTagToneColors(node.receipt.flowTag, p);
  const snoozeInfo = node.isSnoozed ? formatSnoozeRemainingZh(node.receipt.snoozedUntil, nowMs) : null;
  const isDecisionBlocked = node.bucket === "decision";
  const showHeadline =
    node.bucket === "decision" ||
    node.bucket === "alert" ||
    node.bucket === "review" ||
    Boolean(node.ledger.aiSummary?.progress);

  const hasChildUrgency = node.childDecisionCount > 0 || node.childAlertCount > 0;
  const showChildren = expanded || hasChildUrgency;

  return (
    <View>
      <View
        style={[
          styles.card,
          {
            borderColor: isActive ? p.accent : p.border,
            borderLeftWidth: 3,
            borderLeftColor: isActive ? p.accent : tone,
            backgroundColor: isActive ? p.surface2 : p.surface1,
          },
        ]}
      >
        <Pressable onPress={onPress} style={{ gap: 4 }}>
          {/* Row 1: Primary Workspace Title (+ Agent suffix only when multi-agent workspace) */}
          <View style={styles.cardTop}>
            {multiSelectMode ? (
              <Icon
                name={selected ? "CheckSquare" : "Square"}
                size={13}
                color={selected ? p.accent : p.fgMuted}
              />
            ) : (
              <View style={[styles.dot, { backgroundColor: tone }]} />
            )}
            <ProviderIcon
              provider={node.agent.provider}
              hostId={node.agent.hostId}
              size={13}
              color={p.fgMuted}
            />
            <View style={styles.cardTitleWrap}>
              <Text
                numberOfLines={1}
                style={[styles.cardTitle, { color: p.fg, fontSize: p.fontBase }]}
              >
                {wsTitle}
              </Text>
              {showAgentSuffix ? (
                <Text
                  numberOfLines={1}
                  style={[styles.cardAgentSuffix, { color: p.fgMuted, fontSize: p.fontSm }]}
                >
                  · {agentTitle}
                </Text>
              ) : null}
            </View>
            {node.receipt.pinned ? <Icon name="Pin" size={11} color={p.warning} /> : null}
            <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
              {formatRelativeTimeZh(node.agent.lastActivityAt, nowMs)}
            </Text>
          </View>

          {/* Row 2: Mandatory Project + Branch + Colorized diffStat */}
          <WorkspaceContextRow
            projectName={node.projectDisplayName}
            branch={node.workspace?.branch}
            diffStat={node.workspace?.diffStat}
            palette={p}
          />

          {/* Row 4: Contextual Headline */}
          {showHeadline ? (
            <Text
              numberOfLines={1}
              style={[
                styles.cardHeadline,
                {
                  color:
                    node.bucket === "decision"
                      ? p.warning
                      : node.bucket === "alert"
                        ? p.danger
                        : p.fgMuted,
                  fontSize: p.fontSm,
                  fontWeight: node.bucket === "decision" || node.bucket === "alert" ? "500" : "400",
                },
              ]}
            >
              {node.headline}
            </Text>
          ) : null}
        </Pressable>

        {/* Row 3: Vivid Semantic Status Badges & Independent Subagent Fold Toggle */}
        {node.waitingOnChildren || snoozeInfo || flowLabel || node.children.length > 0 ? (
          <View style={styles.metaRow}>
            {node.waitingOnChildren ? (
              <View
                style={[
                  styles.tagPill,
                  { backgroundColor: p.infoSoft, borderColor: p.infoBorder },
                ]}
              >
                <Icon name="GitFork" size={10} color={p.info} />
                <Text style={{ color: p.info, fontSize: p.fontSm, fontWeight: "600" }}>
                  等待 {node.runningChildCount} 个子任务
                </Text>
              </View>
            ) : null}

            {snoozeInfo ? (
              <View
                style={[
                  styles.tagPill,
                  { backgroundColor: p.snoozeSoft, borderColor: p.snoozeBorder },
                ]}
              >
                <Icon name="Clock" size={10} color={p.snooze} />
                <Text style={{ color: p.snooze, fontSize: p.fontSm, fontWeight: "600" }}>
                  稍后 · {snoozeInfo.fullLabel}
                </Text>
              </View>
            ) : null}

            {flowLabel ? (
              <View
                style={[
                  styles.tagPill,
                  { backgroundColor: flowTone.bg, borderColor: flowTone.border },
                ]}
              >
                <Text style={{ color: flowTone.fg, fontSize: p.fontSm, fontWeight: "600" }}>
                  {flowLabel}
                </Text>
              </View>
            ) : null}

            {node.children.length > 0 ? (
              <Pressable
                accessibilityLabel={`展开或折叠 ${node.children.length} 个子任务`}
                onPress={onToggleExpand}
                hitSlop={4}
                style={[
                  styles.tagPill,
                  {
                    backgroundColor: hasChildUrgency
                      ? p.warningSoft
                      : node.runningChildCount > 0
                        ? p.infoSoft
                        : p.surface0,
                    borderColor: hasChildUrgency
                      ? p.warningBorder
                      : node.runningChildCount > 0
                        ? p.infoBorder
                        : p.border,
                  },
                ]}
              >
                <Text
                  style={{
                    color: hasChildUrgency
                      ? p.warning
                      : node.runningChildCount > 0
                        ? p.info
                        : p.fgMuted,
                    fontSize: p.fontSm,
                    fontWeight: "600",
                  }}
                >
                  {showChildren ? "▾" : "▸"} {node.children.length} 子任务
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* Row 5: All-state Quick Action Strip (strictly sibling outside Pressable!) */}
        {!multiSelectMode ? (
          <View style={[styles.quickBar, { borderTopColor: p.border }]}>
            <View style={styles.quickGroup}>
              {node.agent.status === "running" ? (
                <Pressable
                  accessibilityLabel="中断运行"
                  onPress={onStop}
                  hitSlop={4}
                  style={[
                    styles.quickBtn,
                    { backgroundColor: p.dangerSoft, borderColor: p.dangerBorder },
                  ]}
                >
                  <Icon name="Square" size={10} color={p.danger} />
                  <Text style={{ color: p.danger, fontSize: p.fontSm, fontWeight: "600" }}>
                    中断
                  </Text>
                </Pressable>
              ) : null}

              <Pressable
                accessibilityLabel={node.isUnread ? "标为已读" : "保持未读"}
                onPress={onToggleRead}
                hitSlop={4}
                style={[
                  styles.quickBtn,
                  {
                    backgroundColor: node.isUnread ? p.accentSoft : p.surface0,
                    borderColor: node.isUnread ? p.accentBorder : p.border,
                  },
                ]}
              >
                <Icon
                  name={node.isUnread ? "Check" : "EyeOff"}
                  size={10}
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
                hitSlop={4}
                style={[
                  styles.quickBtn,
                  {
                    backgroundColor: node.receipt.pinned ? p.warningSoft : p.surface0,
                    borderColor: node.receipt.pinned ? p.warningBorder : p.border,
                  },
                ]}
              >
                <Icon
                  name="Pin"
                  size={10}
                  color={node.receipt.pinned ? p.warning : p.fgMuted}
                />
              </Pressable>

              {isDecisionBlocked ? (
                <Pressable
                  accessibilityLabel="待决策不可稍后"
                  disabled
                  style={[
                    styles.quickBtn,
                    {
                      backgroundColor: p.warningSoft,
                      borderColor: p.warningBorder,
                      opacity: 0.6,
                    },
                  ]}
                >
                  <Icon name="Clock" size={10} color={p.warning} />
                  <Text style={{ color: p.warning, fontSize: p.fontSm }}>待决策禁稍后</Text>
                </Pressable>
              ) : node.isSnoozed ? (
                <Pressable
                  accessibilityLabel="取消稍后"
                  onPress={onClearSnooze}
                  hitSlop={4}
                  style={[
                    styles.quickBtn,
                    { backgroundColor: p.snoozeSoft, borderColor: p.snoozeBorder },
                  ]}
                >
                  <Icon name="Clock" size={10} color={p.snooze} />
                  <Text style={{ color: p.snooze, fontSize: p.fontSm }}>唤醒</Text>
                </Pressable>
              ) : (
                <Pressable
                  accessibilityLabel="按默认时长稍后处理"
                  onPress={onDefaultSnooze}
                  hitSlop={4}
                  style={[
                    styles.quickBtn,
                    { backgroundColor: p.surface0, borderColor: p.border },
                  ]}
                >
                  <Icon name="Clock" size={10} color={p.fgMuted} />
                </Pressable>
              )}
            </View>

            <Pressable
              accessibilityLabel="打开决策简报"
              onPress={onOpenBrief}
              hitSlop={4}
              style={[
                styles.quickBtn,
                { backgroundColor: p.surface0, borderColor: p.border },
              ]}
            >
              <Icon name="PanelRightOpen" size={11} color={p.fgMuted} />
            </Pressable>
          </View>
        ) : null}
      </View>

      {/* Folded Child Subagents Tree */}
      {node.children.length > 0 && showChildren ? (
        <View style={[styles.childWrap, { borderLeftColor: hasChildUrgency ? p.warning : p.infoBorder }]}>
          {node.children.map((child) => {
            const childTone = bucketToneColor(child.bucket, p);
            const childSoft = bucketSoftColors(child.bucket, p);
            const childActive = activeAgentId === child.agent.id;
            return (
              <Pressable
                key={child.agent.id}
                onPress={() => onOpenChild(child)}
                style={[
                  styles.childCard,
                  {
                    borderColor: childActive ? p.accent : p.border,
                    backgroundColor: childActive ? p.surface2 : p.surface0,
                  },
                ]}
              >
                <View style={styles.cardTop}>
                  <View style={[styles.dot, { backgroundColor: childTone }]} />
                  <Text
                    numberOfLines={1}
                    style={[styles.cardTitle, { color: p.fg, fontSize: p.fontSm, flex: 1 }]}
                  >
                    {child.agent.title?.trim() || child.agent.id.slice(0, 8)}
                  </Text>
                  <View
                    style={[
                      styles.tagPill,
                      { backgroundColor: childSoft.bg, borderColor: childSoft.border },
                    ]}
                  >
                    <Text style={{ color: childSoft.fg, fontSize: p.fontSm }}>
                      {COCKPIT_BUCKET_LABELS[child.bucket]}
                    </Text>
                  </View>
                  <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                    {formatRelativeTimeZh(child.agent.lastActivityAt, nowMs)}
                  </Text>
                </View>
                {child.bucket === "decision" || child.bucket === "alert" ? (
                  <Text
                    numberOfLines={1}
                    style={{
                      color: child.bucket === "decision" ? p.warning : p.danger,
                      fontSize: p.fontSm,
                    }}
                  >
                    {child.headline}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function SubagentChildrenList({
  childrenNodes,
  palette: p,
  nowMs,
  activeAgentId,
  borderColor,
  onOpenChild,
}: {
  childrenNodes: readonly TriagedAgentNode[];
  palette: CockpitPalette;
  nowMs: number;
  activeAgentId: string | null;
  borderColor: string;
  onOpenChild: (child: TriagedAgentNode) => void;
}) {
  if (childrenNodes.length === 0) return null;
  return (
    <View style={[styles.childWrap, { borderLeftColor: borderColor }]}>
      {childrenNodes.map((child) => {
        const childTone = bucketToneColor(child.bucket, p);
        const childSoft = bucketSoftColors(child.bucket, p);
        const childActive = activeAgentId === child.agent.id;
        return (
          <Pressable
            key={child.agent.id}
            onPress={() => onOpenChild(child)}
            style={[
              styles.childCard,
              {
                borderColor: childActive ? p.accent : p.border,
                backgroundColor: childActive ? p.surface2 : p.surface0,
              },
            ]}
          >
            <View style={styles.cardTop}>
              <View style={[styles.dot, { backgroundColor: childTone }]} />
              <Text
                numberOfLines={1}
                style={[styles.cardTitle, { color: p.fg, fontSize: p.fontSm, flex: 1 }]}
              >
                {child.agent.title?.trim() || child.agent.id.slice(0, 8)}
              </Text>
              <View
                style={[
                  styles.tagPill,
                  { backgroundColor: childSoft.bg, borderColor: childSoft.border },
                ]}
              >
                <Text style={{ color: childSoft.fg, fontSize: p.fontSm }}>
                  {COCKPIT_BUCKET_LABELS[child.bucket]}
                </Text>
              </View>
              <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                {formatRelativeTimeZh(child.agent.lastActivityAt, nowMs)}
              </Text>
            </View>
            {child.bucket === "decision" || child.bucket === "alert" ? (
              <Text
                numberOfLines={1}
                style={{
                  color: child.bucket === "decision" ? p.warning : p.danger,
                  fontSize: p.fontSm,
                }}
              >
                {child.headline}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function WorkspaceBucketRow({
  group,
  palette: p,
  nowMs,
  activeAgentId,
  multiSelectMode,
  selectedAgentIds,
  expanded,
  expandedParentIds,
  autoExpandChildren,
  onToggleExpand,
  onToggleParentExpand,
  onOpenAgent,
  onOpenChild,
  onOpenBrief,
  onToggleRead,
  onTogglePin,
  onDefaultSnooze,
}: {
  group: TriagedWorkspaceGroup;
  palette: CockpitPalette;
  nowMs: number;
  activeAgentId: string | null;
  multiSelectMode: boolean;
  selectedAgentIds: readonly string[];
  expanded: boolean;
  expandedParentIds: readonly string[];
  autoExpandChildren: boolean;
  onToggleExpand: () => void;
  onToggleParentExpand: (parentId: string) => void;
  onOpenAgent: (member: TriagedAgentNode) => void;
  onOpenChild: (child: TriagedAgentNode) => void;
  onOpenBrief: (member: TriagedAgentNode) => void;
  onToggleRead: (member: TriagedAgentNode) => void;
  onTogglePin: (member: TriagedAgentNode) => void;
  onDefaultSnooze: (member: TriagedAgentNode) => void;
}) {
  const primary = group.primaryNode;
  const isMultiMember = group.members.length >= 2;
  const wsTitle = group.workspace?.title || group.workspace?.name || group.projectDisplayName;
  const isWorkspaceActive = group.members.some((m) => m.agent.id === activeAgentId);
  const primarySelected = selectedAgentIds.includes(primary.agent.id);
  const selectedMemberCount = group.members.filter((m) =>
    selectedAgentIds.includes(m.agent.id),
  ).length;
  const flowLabel = !isMultiMember ? formatFlowTagLabel(primary.receipt.flowTag) : "";
  const flowTone = flowTagToneColors(primary.receipt.flowTag, p);
  const singleChildrenExpanded =
    !isMultiMember &&
    primary.children.length > 0 &&
    (autoExpandChildren || expandedParentIds.includes(primary.agent.id));

  // For multi-member workspaces, clicking the workspace shell expands/collapses the member list
  // so quick actions & broadcast selection ALWAYS have an explicit per-agent target (P1-7)!
  const handleShellPress = () => {
    if (isMultiMember) {
      onToggleExpand();
    } else {
      onOpenAgent(primary);
    }
  };

  return (
    <View>
      <View
        style={[
          styles.card,
          {
            borderColor: isWorkspaceActive ? p.accent : p.border,
            backgroundColor: isWorkspaceActive ? p.surface2 : p.surface1,
          },
        ]}
      >
        {/* Row 1: Workspace Title ONLY (no redundant first-agent title!) */}
        <View style={styles.cardTop}>
          <Pressable
            onPress={handleShellPress}
            style={[styles.cardTop, { flex: 1 }]}
          >
            {multiSelectMode && !isMultiMember ? (
              <Icon
                name={primarySelected ? "CheckSquare" : "Square"}
                size={13}
                color={primarySelected ? p.accent : p.fgMuted}
              />
            ) : (
              <View
                style={[
                  styles.dot,
                  { backgroundColor: isWorkspaceActive ? p.accent : p.fgMuted },
                ]}
              />
            )}
            <Text
              numberOfLines={1}
              style={[styles.cardTitle, { color: p.fg, fontSize: p.fontBase, flex: 1 }]}
            >
              {wsTitle}
            </Text>
          </Pressable>
          {isMultiMember ? (
            <Pressable
              accessibilityLabel={`展开工作区内的 ${group.members.length} 个会话`}
              onPress={onToggleExpand}
              hitSlop={4}
              style={[
                styles.tagPill,
                { backgroundColor: p.infoSoft, borderColor: p.infoBorder },
              ]}
            >
              <Text style={{ color: p.info, fontSize: p.fontSm, fontWeight: "600" }}>
                {expanded ? "▾" : "▸"} {group.members.length} 会话
                {multiSelectMode && selectedMemberCount > 0 ? ` · 已选 ${selectedMemberCount}` : ""}
              </Text>
            </Pressable>
          ) : null}
          {group.hasPinned ? <Icon name="Pin" size={11} color={p.warning} /> : null}
          <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
            {formatRelativeTimeZh(group.latestActivityAt, nowMs)}
          </Text>
        </View>

        {/* Row 2: Mandatory Project + Branch + Colorized diffStat */}
        <Pressable onPress={handleShellPress} style={{ gap: 4 }}>
          <WorkspaceContextRow
            projectName={group.projectDisplayName}
            branch={group.workspace?.branch}
            diffStat={group.workspace?.diffStat}
            palette={p}
          />
        </Pressable>

        {/* Single-member flow tag & subagent expansion toggle (P1-8) */}
        {!isMultiMember && (flowLabel || primary.children.length > 0) ? (
          <View style={styles.metaRow}>
            {flowLabel ? (
              <View
                style={[
                  styles.tagPill,
                  { backgroundColor: flowTone.bg, borderColor: flowTone.border },
                ]}
              >
                <Text style={{ color: flowTone.fg, fontSize: p.fontSm, fontWeight: "600" }}>
                  {flowLabel}
                </Text>
              </View>
            ) : null}
            {primary.children.length > 0 ? (
              <Pressable
                accessibilityLabel={`展开或折叠 ${primary.children.length} 个子任务`}
                onPress={() => onToggleParentExpand(primary.agent.id)}
                hitSlop={4}
                style={[
                  styles.tagPill,
                  { backgroundColor: p.surface0, borderColor: p.border },
                ]}
              >
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm, fontWeight: "600" }}>
                  {singleChildrenExpanded ? "▾" : "▸"} {primary.children.length} 子任务
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* Row 3: Quick Actions ONLY on unambiguous single-member workspace card (P1-7) */}
        {!multiSelectMode && !isMultiMember ? (
          <View style={[styles.quickBar, { borderTopColor: p.border }]}>
            <View style={styles.quickGroup}>
              <Pressable
                accessibilityLabel="保持未读"
                onPress={() => onToggleRead(primary)}
                hitSlop={4}
                style={[
                  styles.quickBtn,
                  { backgroundColor: p.surface0, borderColor: p.border },
                ]}
              >
                <Icon name="EyeOff" size={10} color={p.fgMuted} />
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>未读</Text>
              </Pressable>
              <Pressable
                accessibilityLabel={primary.receipt.pinned ? "取消置顶" : "置顶"}
                onPress={() => onTogglePin(primary)}
                hitSlop={4}
                style={[
                  styles.quickBtn,
                  {
                    backgroundColor: primary.receipt.pinned ? p.warningSoft : p.surface0,
                    borderColor: primary.receipt.pinned ? p.warningBorder : p.border,
                  },
                ]}
              >
                <Icon
                  name="Pin"
                  size={10}
                  color={primary.receipt.pinned ? p.warning : p.fgMuted}
                />
              </Pressable>
              <Pressable
                accessibilityLabel="按默认时长稍后处理"
                onPress={() => onDefaultSnooze(primary)}
                hitSlop={4}
                style={[
                  styles.quickBtn,
                  { backgroundColor: p.surface0, borderColor: p.border },
                ]}
              >
                <Icon name="Clock" size={10} color={p.fgMuted} />
              </Pressable>
            </View>

            <Pressable
              accessibilityLabel="打开决策简报"
              onPress={() => onOpenBrief(primary)}
              hitSlop={4}
              style={[
                styles.quickBtn,
                { backgroundColor: p.surface0, borderColor: p.border },
              ]}
            >
              <Icon name="PanelRightOpen" size={11} color={p.fgMuted} />
            </Pressable>
          </View>
        ) : null}
      </View>

      {/* Single-member folded subagent tree (P1-8 & P1-R2-4: subagents always navigate consistently!) */}
      {singleChildrenExpanded ? (
        <SubagentChildrenList
          childrenNodes={primary.children}
          palette={p}
          nowMs={nowMs}
          activeAgentId={activeAgentId}
          borderColor={p.border}
          onOpenChild={onOpenChild}
        />
      ) : null}

      {/* Expandable Multi-Member Workspace Agents Sub-List with Explicit Per-Agent Controls (P1-7 & P1-8) */}
      {isMultiMember && expanded ? (
        <View style={[styles.childWrap, { borderLeftColor: p.infoBorder }]}>
          {group.members.map((member) => {
            const memberActive = activeAgentId === member.agent.id;
            const memberSelected = selectedAgentIds.includes(member.agent.id);
            const memberTitle =
              member.agent.title?.trim() || `${member.agent.provider} · ${member.agent.id.slice(0, 6)}`;
            const memberFlow = formatFlowTagLabel(member.receipt.flowTag);
            const memberFlowTone = flowTagToneColors(member.receipt.flowTag, p);
            const memberChildrenExpanded =
              member.children.length > 0 &&
              (autoExpandChildren || expandedParentIds.includes(member.agent.id));
            return (
              <View key={member.agent.id}>
                <View
                  style={[
                    styles.childCard,
                    {
                      borderColor: memberActive ? p.accent : p.border,
                      backgroundColor: memberActive ? p.surface2 : p.surface0,
                      gap: 4,
                    },
                  ]}
                >
                  <Pressable onPress={() => onOpenAgent(member)} style={styles.cardTop}>
                    {multiSelectMode ? (
                      <Icon
                        name={memberSelected ? "CheckSquare" : "Square"}
                        size={12}
                        color={memberSelected ? p.accent : p.fgMuted}
                      />
                    ) : (
                      <ProviderIcon
                        provider={member.agent.provider}
                        hostId={member.agent.hostId}
                        size={12}
                        color={p.fgMuted}
                      />
                    )}
                    <Text
                      numberOfLines={1}
                      style={[styles.cardTitle, { color: p.fg, fontSize: p.fontSm, flex: 1 }]}
                    >
                      {memberTitle}
                    </Text>
                    {member.receipt.pinned ? <Icon name="Pin" size={10} color={p.warning} /> : null}
                    <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                      {formatRelativeTimeZh(member.agent.lastActivityAt, nowMs)}
                    </Text>
                  </Pressable>

                  {memberFlow || member.children.length > 0 ? (
                    <View style={styles.metaRow}>
                      {memberFlow ? (
                        <View
                          style={[
                            styles.tagPill,
                            { backgroundColor: memberFlowTone.bg, borderColor: memberFlowTone.border },
                          ]}
                        >
                          <Text style={{ color: memberFlowTone.fg, fontSize: p.fontSm, fontWeight: "600" }}>
                            {memberFlow}
                          </Text>
                        </View>
                      ) : null}
                      {member.children.length > 0 ? (
                        <Pressable
                          accessibilityLabel={`展开或折叠 ${member.children.length} 个子任务`}
                          onPress={() => onToggleParentExpand(member.agent.id)}
                          hitSlop={4}
                          style={[
                            styles.tagPill,
                            { backgroundColor: p.surface1, borderColor: p.border },
                          ]}
                        >
                          <Text style={{ color: p.fgMuted, fontSize: p.fontSm, fontWeight: "600" }}>
                            {memberChildrenExpanded ? "▾" : "▸"} {member.children.length} 子任务
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}

                  {!multiSelectMode ? (
                    <View style={[styles.quickBar, { borderTopColor: p.border }]}>
                      <View style={styles.quickGroup}>
                        <Pressable
                          accessibilityLabel={`保持未读：${memberTitle}`}
                          onPress={() => onToggleRead(member)}
                          hitSlop={4}
                          style={[
                            styles.quickBtn,
                            { backgroundColor: p.surface1, borderColor: p.border },
                          ]}
                        >
                          <Icon name="EyeOff" size={10} color={p.fgMuted} />
                          <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>未读</Text>
                        </Pressable>
                        <Pressable
                          accessibilityLabel={`${member.receipt.pinned ? "取消置顶" : "置顶"}：${memberTitle}`}
                          onPress={() => onTogglePin(member)}
                          hitSlop={4}
                          style={[
                            styles.quickBtn,
                            {
                              backgroundColor: member.receipt.pinned ? p.warningSoft : p.surface1,
                              borderColor: member.receipt.pinned ? p.warningBorder : p.border,
                            },
                          ]}
                        >
                          <Icon
                            name="Pin"
                            size={10}
                            color={member.receipt.pinned ? p.warning : p.fgMuted}
                          />
                        </Pressable>
                        <Pressable
                          accessibilityLabel={`稍后处理：${memberTitle}`}
                          onPress={() => onDefaultSnooze(member)}
                          hitSlop={4}
                          style={[
                            styles.quickBtn,
                            { backgroundColor: p.surface1, borderColor: p.border },
                          ]}
                        >
                          <Icon name="Clock" size={10} color={p.fgMuted} />
                        </Pressable>
                      </View>
                      <Pressable
                        accessibilityLabel={`打开决策简报：${memberTitle}`}
                        onPress={() => onOpenBrief(member)}
                        hitSlop={4}
                        style={[
                          styles.quickBtn,
                          { backgroundColor: p.surface1, borderColor: p.border },
                        ]}
                      >
                        <Icon name="PanelRightOpen" size={10} color={p.fgMuted} />
                      </Pressable>
                    </View>
                  ) : null}
                </View>

                {memberChildrenExpanded ? (
                  <SubagentChildrenList
                    childrenNodes={member.children}
                    palette={p}
                    nowMs={nowMs}
                    activeAgentId={activeAgentId}
                    borderColor={p.border}
                    onOpenChild={onOpenChild}
                  />
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}
