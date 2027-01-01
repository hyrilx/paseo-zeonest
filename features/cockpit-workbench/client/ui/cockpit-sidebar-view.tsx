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
  buildCockpitTriage,
  formatFlowTagLabel,
  formatRelativeTimeZh,
  pickNextUrgentAgentId,
  type CockpitBucket,
  type TriagedAgentNode,
} from "../../shared/triage";
import {
  shouldAutoOpenBrief,
  type CockpitClientStore,
} from "../cockpit-store";
import { SingleHostRosterCollector, useRosterSnapshot, type RosterBus } from "../roster";
import { subscribeCockpitWebShortcuts } from "../web";
import { CockpitModals } from "./cockpit-modals";
import { bucketToneColor, buildCockpitPalette, type CockpitPalette } from "./cockpit-theme";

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
  card: {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 3,
    overflow: "hidden",
  },
  cardTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minWidth: 0,
  },
  cardTitle: {
    flex: 1,
    minWidth: 0,
    fontWeight: "500",
  },
  cardMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minWidth: 0,
  },
  cardHeadline: {
    lineHeight: 15,
  },
  childWrap: {
    marginLeft: 12,
    paddingLeft: 8,
    borderLeftWidth: 1,
    gap: 3,
    marginTop: 2,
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

    // Refresh relative timestamps & silent-stuck evaluation every 20s while visible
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

    // Conditional auto-read ONLY when sidebarView is genuinely active and observing an idle unread agent on this host (P1-1)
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

    const openBriefInExplorer = useCallback(
      (workspaceId: string) => {
        try {
          client.workspaceLayout(workspaceId).open(
            { panelId: COCKPIT_BRIEF_PANEL_ID },
            { placement: { type: "explorer" }, intent: "reveal" },
          );
        } catch {
          // Transient workspace unavailable
        }
      },
      [],
    );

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
    // ONLY after real `activeAgentId`, live roster, AND user preferences are resolved (R2-P1-7 & R3-P1-5)!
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

    // Web-gated lightweight shortcuts inside Cockpit SidebarView (native Modal handles its own Escape)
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

    const handleQuickMarkRead = async (agentId: string) => {
      try {
        await updateReceipt({ agentId, markRead: true });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };

    const handleQuickDefaultSnooze = async (agentId: string) => {
      try {
        const until = new Date(Date.now() + preferences.defaultSnoozeMinutes * 60_000).toISOString();
        await updateReceipt({ agentId, snoozedUntil: until });
        toast.show(`已稍后处理（${preferences.defaultSnoozeMinutes} 分钟）`, { variant: "info" });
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

        {/* Live attention pulse strip */}
        <View style={[styles.pulseRow, { borderBottomColor: p.border }]}>
          {pulseItems.map((item) => {
            const selected = state.filter.bucket === item.bucket;
            const tone = bucketToneColor(item.bucket, p);
            return (
              <Pressable
                key={item.bucket}
                onPress={() =>
                  store.setFilter({ bucket: selected ? "all" : item.bucket })
                }
                style={[
                  styles.pulsePill,
                  {
                    borderColor: selected ? tone : p.border,
                    backgroundColor: selected ? p.surface2 : p.surface1,
                  },
                ]}
              >
                <View style={[styles.dot, { backgroundColor: item.count > 0 ? tone : p.fgMuted }]} />
                <Text
                  numberOfLines={1}
                  style={{
                    color: item.count > 0 || selected ? p.fg : p.fgMuted,
                    fontSize: p.fontSm,
                    fontWeight: item.count > 0 ? "600" : "400",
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
              placeholder="筛选标题、分支、项目…"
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
                backgroundColor: p.surface1,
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
                    backgroundColor: state.filter.projectKey === "all" ? p.surface2 : p.surface0,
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
                        backgroundColor: activeProj ? p.surface2 : p.surface0,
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
                    borderColor: state.filter.showSnoozed ? p.accent : p.border,
                    backgroundColor: p.surface0,
                  },
                ]}
              >
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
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

        {/* Triage Queue */}
        <ScrollView style={{ flex: 1 }}>
          <View style={styles.listContent}>
            {!state.installationHostId ? (
              <View style={styles.emptyBox}>
                <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
                  正在同步本地宿主名册…
                </Text>
              </View>
            ) : triage.visibleRoots.length === 0 ? (
              <View style={styles.emptyBox}>
                <Icon name="CheckCircle2" size={20} color={p.fgMuted} />
                <Text style={{ color: p.fg, fontSize: p.fontBase, fontWeight: "500" }}>
                  {hasActiveFilter ? "没有匹配的本地 Agent" : "当前宿主暂无活跃 Agent"}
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
              triage.buckets.map((group) => {
                if (group.items.length === 0) return null;
                const collapsed = state.collapsedBuckets.includes(group.bucket);
                const tone = bucketToneColor(group.bucket, p);
                return (
                  <View key={group.bucket} style={styles.bucketSection}>
                    <Pressable
                      onPress={() => store.toggleBucketCollapsed(group.bucket)}
                      style={styles.bucketHeader}
                    >
                      <View style={styles.bucketHeaderLead}>
                        <Icon
                          name={collapsed ? "ChevronRight" : "ChevronDown"}
                          size={12}
                          color={p.fgMuted}
                        />
                        <View style={[styles.dot, { backgroundColor: tone }]} />
                        <Text
                          style={{
                            color: p.fgMuted,
                            fontSize: p.fontSm,
                            fontWeight: "600",
                          }}
                        >
                          {group.label} · {group.items.length}
                        </Text>
                      </View>
                    </Pressable>

                    {!collapsed
                      ? group.items.map((node) => (
                          <TriageAgentRow
                            key={node.agent.id}
                            node={node}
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
                            onMarkRead={() => void handleQuickMarkRead(node.agent.id)}
                            onDefaultSnooze={() => void handleQuickDefaultSnooze(node.agent.id)}
                            onStop={() => void handleQuickStop(node.agent.id)}
                          />
                        ))
                      : null}
                  </View>
                );
              })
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

function TriageAgentRow({
  node,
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
  onMarkRead,
  onDefaultSnooze,
  onStop,
}: {
  node: TriagedAgentNode;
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
  onMarkRead: () => void;
  onDefaultSnooze: () => void;
  onStop: () => void;
}) {
  const tone = bucketToneColor(node.bucket, p);
  const title = node.agent.title?.trim() || `${node.agent.provider} · ${node.agent.id.slice(0, 6)}`;
  const wsName = node.workspace?.title || node.workspace?.name || node.projectDisplayName;
  const flowLabel = formatFlowTagLabel(node.receipt.flowTag);
  const showHeadline =
    node.bucket === "decision" ||
    node.bucket === "alert" ||
    node.bucket === "review" ||
    node.waitingOnChildren ||
    Boolean(node.ledger.aiSummary?.progress);

  const hasChildUrgency = node.childDecisionCount > 0 || node.childAlertCount > 0;
  const showChildren = expanded || hasChildUrgency;

  return (
    <View>
      <Pressable
        onPress={onPress}
        style={[
          styles.card,
          {
            borderColor: isActive ? p.accent : p.border,
            borderLeftWidth: node.bucket === "decision" || node.bucket === "alert" ? 3 : 1,
            borderLeftColor:
              node.bucket === "decision" || node.bucket === "alert"
                ? tone
                : isActive
                  ? p.accent
                  : p.border,
            backgroundColor: isActive ? p.surface2 : p.surface1,
          },
        ]}
      >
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
          <Text
            numberOfLines={1}
            style={[styles.cardTitle, { color: p.fg, fontSize: p.fontBase }]}
          >
            {title}
          </Text>
          {node.receipt.pinned ? <Icon name="Pin" size={11} color={p.accent} /> : null}
          <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
            {formatRelativeTimeZh(node.agent.lastActivityAt, nowMs)}
          </Text>
          {!multiSelectMode ? (
            <>
              {node.agent.status === "running" ? (
                <Pressable accessibilityLabel="中断运行" onPress={onStop} hitSlop={4}>
                  <Icon name="Square" size={11} color={p.danger} />
                </Pressable>
              ) : node.bucket === "review" ? (
                <>
                  <Pressable accessibilityLabel="标为已读" onPress={onMarkRead} hitSlop={4}>
                    <Icon name="Check" size={12} color={p.accent} />
                  </Pressable>
                  <Pressable accessibilityLabel="按默认时长稍后处理" onPress={onDefaultSnooze} hitSlop={4}>
                    <Icon name="Clock" size={11} color={p.fgMuted} />
                  </Pressable>
                </>
              ) : null}
              <Pressable accessibilityLabel="打开决策简报" onPress={onOpenBrief} hitSlop={4}>
                <Icon name="PanelRightOpen" size={12} color={p.fgMuted} />
              </Pressable>
            </>
          ) : null}
        </View>

        <View style={styles.cardMeta}>
          <Text numberOfLines={1} style={{ color: p.fgMuted, fontSize: p.fontSm, flexShrink: 1 }}>
            {wsName}
            {node.workspace?.branch ? ` · ${node.workspace.branch}` : ""}
          </Text>
          {node.workspace?.diffStat &&
          (node.workspace.diffStat.additions > 0 || node.workspace.diffStat.deletions > 0) ? (
            <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>
              +{node.workspace.diffStat.additions}/-{node.workspace.diffStat.deletions}
            </Text>
          ) : null}
          {flowLabel ? (
            <Text style={{ color: p.accent, fontSize: p.fontSm, fontWeight: "500" }}>
              {flowLabel}
            </Text>
          ) : null}
          {node.children.length > 0 ? (
            <Pressable onPress={onToggleExpand} hitSlop={4}>
              <Text
                style={{
                  color: hasChildUrgency ? p.warning : p.fgMuted,
                  fontSize: p.fontSm,
                  fontWeight: hasChildUrgency ? "600" : "400",
                }}
              >
                {showChildren ? "▾" : "▸"} {node.children.length}子
              </Text>
            </Pressable>
          ) : null}
        </View>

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
              },
            ]}
          >
            {node.headline}
          </Text>
        ) : null}
      </Pressable>

      {node.children.length > 0 && showChildren ? (
        <View style={[styles.childWrap, { borderLeftColor: p.border }]}>
          {node.children.map((child) => {
            const childTone = bucketToneColor(child.bucket, p);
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
                    style={[styles.cardTitle, { color: p.fg, fontSize: p.fontSm }]}
                  >
                    {child.agent.title?.trim() || child.agent.id.slice(0, 8)}
                  </Text>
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
