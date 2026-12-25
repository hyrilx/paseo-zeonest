import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginAgentPanelProps, PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import type { PanelTabId } from "../shared/contracts";
import { buildPanelTabTitle } from "../shared/format";
import { ContextTab } from "./context-tab";
import {
  LivePhaseStrip,
  OverviewCategoriesView,
  PinnedHighlightsSection,
  RecentTurnsSection,
  type DeepLinkJumpTarget,
} from "./insights-view";
import {
  consumePendingPanelIntent,
  dispatchPanelIntent,
  markPanelIntentConsumed,
  subscribePanelIntent,
  type SessionPanelIntent,
} from "./panel-intent";
import { TimelineTab } from "./timeline-tab";
import { useAgentStats, useSessionStatsPreferences } from "./use-agent-stats";
import { useSessionInspection } from "./use-session-inspection";

export const SESSION_STATS_PANEL_ID = "session-stats-panel";

export function openSessionStatsPanel(
  workspaceLayout: PluginWorkspaceLayout,
  agentId: string,
  target?: DeepLinkJumpTarget,
): void {
  if (target) {
    dispatchPanelIntent(agentId, {
      tab: target.tab,
      turnKey: target.turnKey ?? null,
      turnIndex: target.turnIndex ?? null,
      actionId: target.actionId ?? null,
      seqStart: target.seqStart ?? null,
      actionOrder: target.actionOrder ?? null,
      contextCategory: target.contextCategory ?? null,
      contextItemId: target.contextItemId ?? null,
    });
  }
  try {
    workspaceLayout.open({ panelId: SESSION_STATS_PANEL_ID, params: { agentId } }, { placement: { type: "beside" } });
  } catch {
    try {
      workspaceLayout.open(
        { panelId: SESSION_STATS_PANEL_ID, params: { agentId } },
        { placement: { type: "explorer" } },
      );
    } catch {
      // Ignore if workspace layout is unavailable on this host
    }
  }
}

const PANEL_TAB_ITEMS: ReadonlyArray<{ id: PanelTabId; label: string; icon: string }> = [
  { id: "overview", label: "总览", icon: "Gauge" },
  { id: "timeline", label: "时间轴", icon: "GanttChart" },
  { id: "context", label: "上下文", icon: "Layers" },
];

export function SessionStatsPanel({ params, tab, theme, layout }: PluginAgentPanelProps) {
  const { agentId } = params;
  const { setTitle } = tab;
  const { snapshot, localDeltaMs, busy, actionError, refresh, reset, resubscribe } = useAgentStats(agentId);
  const prefs = useSessionStatsPreferences();

  const [activeIntent, setActiveIntent] = useState<SessionPanelIntent | null>(() =>
    consumePendingPanelIntent(agentId),
  );
  const [activeTab, setActiveTab] = useState<PanelTabId>(() => activeIntent?.tab ?? "overview");
  const [confirmReset, setConfirmReset] = useState(false);
  const prevAgentIdRef = useRef(agentId);

  // Consume any unconsumed pending intent on agentId switch, and subscribe to live repeated intents
  useEffect(() => {
    const agentChanged = prevAgentIdRef.current !== agentId;
    prevAgentIdRef.current = agentId;
    setConfirmReset(false);
    const pending = consumePendingPanelIntent(agentId);
    if (pending) {
      setActiveTab(pending.tab);
      setActiveIntent(pending);
    } else if (agentChanged) {
      setActiveTab("overview");
      setActiveIntent(null);
    }

    return subscribePanelIntent(agentId, (nextIntent) => {
      markPanelIntentConsumed(agentId, nextIntent.intentSeq);
      setActiveTab(nextIntent.tab);
      setActiveIntent(nextIntent);
    });
  }, [agentId]);

  const inspectionEnabled = activeTab === "timeline" || activeTab === "context";
  const inspectionState = useSessionInspection(
    agentId,
    inspectionEnabled,
    snapshot.updatedAt,
    snapshot.status,
  );

  useEffect(() => {
    setTitle(buildPanelTabTitle(snapshot, prefs.values.instantWindowSeconds, prefs.values.showCounts));
  }, [setTitle, snapshot, prefs.values.instantWindowSeconds, prefs.values.showCounts]);

  const navigateWithinPanel = useCallback(
    (target: DeepLinkJumpTarget) => {
      dispatchPanelIntent(agentId, {
        tab: target.tab,
        turnKey: target.turnKey ?? null,
        turnIndex: target.turnIndex ?? null,
        actionId: target.actionId ?? null,
        seqStart: target.seqStart ?? null,
        actionOrder: target.actionOrder ?? null,
        contextCategory: target.contextCategory ?? null,
        contextItemId: target.contextItemId ?? null,
      });
    },
    [agentId],
  );

  const handleRefreshAll = useCallback(async () => {
    await refresh();
    if (inspectionEnabled) {
      await inspectionState.reload(true);
    }
  }, [inspectionEnabled, inspectionState, refresh]);

  const handleResetAll = useCallback(async () => {
    setConfirmReset(false);
    await reset();
    await inspectionState.clearAndReload();
  }, [inspectionState, reset]);

  const colors = theme.colors;
  const pad = layout.compact ? 14 : 16;
  const countsText =
    snapshot.status === "loading"
      ? "加载中…"
      : `${snapshot.counts.rounds} 轮 · ${snapshot.counts.steps} 步 · ${snapshot.counts.tools} 次工具${snapshot.partial ? "（部分）" : ""}`;

  let subtitleText: string | null = null;
  if (snapshot.agentMeta.model && prefs.values.showCounts) {
    subtitleText = `${snapshot.agentMeta.model} · ${countsText}`;
  } else if (snapshot.agentMeta.model) {
    subtitleText = snapshot.agentMeta.model;
  } else if (prefs.values.showCounts) {
    subtitleText = countsText;
  }

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          paddingHorizontal: pad,
          paddingVertical: 11,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1, minWidth: 0 }}>
          <Icon name="Gauge" size={18} color={colors.foreground} />
          <View style={{ flexShrink: 1, minWidth: 0 }}>
            <Text accessibilityRole="header" numberOfLines={1} style={{ color: colors.foreground, fontSize: 15, lineHeight: 20, fontWeight: "600" }}>
              会话洞察
            </Text>
            {subtitleText ? (
              <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
                {subtitleText}
              </Text>
            ) : null}
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新会话洞察"
            disabled={busy || inspectionState.loading}
            onPress={() => {
              void handleRefreshAll();
            }}
            style={{
              minHeight: 30,
              paddingHorizontal: 10,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              opacity: busy || inspectionState.loading ? 0.5 : 1,
            }}
          >
            <Icon name="RefreshCw" size={12} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 16 }}>
              {busy ? "刷新中…" : "刷新"}
            </Text>
          </Pressable>

          {confirmReset ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="确认清空实测记录"
                disabled={busy}
                onPress={() => {
                  void handleResetAll();
                }}
                style={{
                  minHeight: 30,
                  paddingHorizontal: 10,
                  borderRadius: 6,
                  backgroundColor: colors.statusDanger,
                  justifyContent: "center",
                }}
              >
                <Text style={{ color: colors.accentForeground, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>
                  确认清空
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="取消清空实测记录"
                onPress={() => setConfirmReset(false)}
                style={{ minHeight: 30, paddingHorizontal: 8, justifyContent: "center" }}
              >
                <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>取消</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="清空本会话实测记录"
              disabled={busy}
              onPress={() => setConfirmReset(true)}
              style={{
                minHeight: 30,
                paddingHorizontal: 10,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                opacity: busy ? 0.5 : 1,
              }}
            >
              <Icon name="RotateCcw" size={12} color={colors.foregroundMuted} />
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>清空实测</Text>
            </Pressable>
          )}
        </View>
      </View>

      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: pad,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
          backgroundColor: colors.surface0,
        }}
      >
        {PANEL_TAB_ITEMS.map((item) => {
          const selected = activeTab === item.id;
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`切换到${item.label}页签`}
              onPress={() => setActiveTab(item.id)}
              style={{
                flex: 1,
                minHeight: 32,
                borderRadius: 6,
                backgroundColor: selected ? colors.surface2 : colors.surface1,
                borderWidth: 1,
                borderColor: selected ? colors.accent : colors.border,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 5,
              }}
            >
              <Icon name={item.icon} size={13} color={selected ? colors.accent : colors.foregroundMuted} />
              <Text
                style={{
                  color: selected ? colors.foreground : colors.foregroundMuted,
                  fontSize: 12,
                  lineHeight: 16,
                  fontWeight: selected ? "600" : "500",
                }}
              >
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {activeTab === "overview" ? (
        <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: pad, gap: 14 }}>
          <LivePhaseStrip snapshot={snapshot} preferences={prefs.values} localDeltaMs={localDeltaMs} theme={theme} />

          <PinnedHighlightsSection snapshot={snapshot} theme={theme} onSelectJump={navigateWithinPanel} />

          {snapshot.status === "error" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="重新连接会话洞察"
              onPress={resubscribe}
              style={{
                minHeight: 44,
                paddingHorizontal: 12,
                borderRadius: 6,
                backgroundColor: colors.surface1,
                justifyContent: "center",
              }}
            >
              <Text style={{ color: colors.accent, fontSize: 13, lineHeight: 18, fontWeight: "500" }}>
                连接或读取失败，点此重试
              </Text>
            </Pressable>
          ) : null}

          {actionError ? (
            <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>{actionError}</Text>
          ) : null}

          <OverviewCategoriesView
            snapshot={snapshot}
            preferences={prefs.values}
            theme={theme}
            onSelectJump={navigateWithinPanel}
          />

          <RecentTurnsSection snapshot={snapshot} theme={theme} onSelectJump={navigateWithinPanel} />

          {snapshot.calibration.samples > 0 ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
              {`流式估算已在线校准：系数 ${snapshot.calibration.factor.toFixed(2)}×（基于 ${snapshot.calibration.samples} 个纯输出轮次）`}
            </Text>
          ) : null}
        </ScrollView>
      ) : null}

      {activeTab === "timeline" ? (
        <TimelineTab
          inspection={inspectionState.inspection}
          loading={inspectionState.loading}
          pendingRefresh={inspectionState.loading || inspectionState.pendingForUpdatedAt}
          error={inspectionState.error}
          detailState={inspectionState.detailState}
          activeIntent={activeIntent}
          compact={layout.compact}
          theme={theme}
          pad={pad}
          onReload={() => {
            void inspectionState.reload(true);
          }}
          onLoadActionDetail={inspectionState.loadActionDetail}
          onClearActionDetail={inspectionState.clearActionDetail}
          onCrossJump={navigateWithinPanel}
        />
      ) : null}

      {activeTab === "context" ? (
        <ContextTab
          inspection={inspectionState.inspection}
          loading={inspectionState.loading}
          pendingRefresh={inspectionState.loading || inspectionState.pendingForUpdatedAt}
          error={inspectionState.error}
          detailState={inspectionState.detailState}
          activeIntent={activeIntent}
          theme={theme}
          pad={pad}
          onReload={() => {
            void inspectionState.reload(true);
          }}
          onLoadActionDetail={inspectionState.loadActionDetail}
          onClearActionDetail={inspectionState.clearActionDetail}
          onCrossJump={navigateWithinPanel}
        />
      ) : null}
    </View>
  );
}
