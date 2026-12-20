import { useCallback } from "react";
import { Pressable, Text, View } from "react-native";
import { useWorkspaceLayout, type PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import {
  ContextAndCacheSection,
  HealthAlertsSection,
  LivePhaseStrip,
  NativeMetricsSection,
  SpeedAndLatencySection,
  TimeDistributionSection,
  ToolHealthSection,
  toneColor,
} from "./insights-view";
import { useAgentStats, useSessionStatsPreferences } from "./use-agent-stats";

export const SESSION_STATS_PANEL_ID = "session-stats-panel";

export function SessionStatsPopover({
  workspaceId,
  agentId,
  theme,
  layout,
  close,
}: PluginComposerPillPopoverProps) {
  const { snapshot, localDeltaMs, busy, actionError, refresh, resubscribe } = useAgentStats(agentId);
  const prefs = useSessionStatsPreferences();
  const workspaceLayout = useWorkspaceLayout(workspaceId);

  const openSidePanel = useCallback(() => {
    try {
      workspaceLayout.open({ panelId: SESSION_STATS_PANEL_ID, params: { agentId } }, { placement: { type: "beside" } });
    } catch {
      try {
        workspaceLayout.open({ panelId: SESSION_STATS_PANEL_ID, params: { agentId } }, { placement: { type: "explorer" } });
      } catch {
        // Ignore if workspace layout is unavailable on this host
      }
    }
    close();
  }, [agentId, close, workspaceLayout]);

  const colors = theme.colors;
  const padX = layout.compact ? 16 : 14;
  const sections = prefs.values.visibleSections;
  const countsText =
    snapshot.status === "loading"
      ? "加载中…"
      : `${snapshot.counts.rounds} 轮 ${snapshot.counts.steps} 步${snapshot.partial ? "（部分）" : ""}`;

  let headerIconColor = colors.foreground;
  if (snapshot.status === "error") headerIconColor = colors.statusDanger;
  else if (snapshot.alerts.some((a) => a.tone === "danger")) headerIconColor = colors.statusDanger;
  else if (snapshot.alerts.some((a) => a.tone === "warning")) headerIconColor = colors.statusWarning;
  else if (snapshot.livePhase.kind === "streaming" || snapshot.livePhase.kind === "reasoning") {
    headerIconColor = toneColor(theme, "ok");
  }

  const hasSectionData =
    sections.length > 0 &&
    (snapshot.context.percent !== null ||
      snapshot.context.inputTokens !== null ||
      snapshot.context.outputTokens !== null ||
      snapshot.cache.hitPercent !== null ||
      snapshot.speed.averageTps !== null ||
      snapshot.speed.liveTps !== null ||
      snapshot.latency.averageTtftMs !== null ||
      snapshot.timeSplit.observedWallMs !== null ||
      snapshot.counts.tools > 0 ||
      snapshot.nativeMetrics.length > 0 ||
      prefs.values.missingValues === "label");

  let emptyMessage = "未选择显示分区";
  if (snapshot.status === "loading") emptyMessage = "正在读取会话洞察…";
  else if (sections.length > 0) emptyMessage = "等待采集";

  return (
    <View style={{ flex: 1, minHeight: 0, width: layout.compact ? undefined : 340, maxWidth: "100%", minWidth: 0 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: padX,
          paddingTop: layout.compact ? 12 : 13,
          paddingBottom: 10,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 1, minWidth: 0 }}>
          <Icon name="Gauge" size={16} color={headerIconColor} />
          <View style={{ flexShrink: 1, minWidth: 0 }}>
            <Text accessibilityRole="header" numberOfLines={1} style={{ color: colors.foreground, fontSize: 14, lineHeight: 19, fontWeight: "600" }}>
              会话洞察
            </Text>
            {snapshot.agentMeta.model ? (
              <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 14 }}>
                {snapshot.agentMeta.thinkingOptionId
                  ? `${snapshot.agentMeta.model} · ${snapshot.agentMeta.thinkingOptionId}`
                  : snapshot.agentMeta.model}
              </Text>
            ) : null}
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
          {prefs.values.showCounts ? (
            <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17, fontVariant: ["tabular-nums"] }}>
              {countsText}
            </Text>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="在侧栏打开会话洞察"
            onPress={openSidePanel}
            style={{
              width: 28,
              height: 28,
              borderRadius: 6,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.surface1,
            }}
          >
            <Icon name="PanelRight" size={14} color={colors.foregroundMuted} />
          </Pressable>
        </View>
      </View>

      <ScrollView
        style={{ flex: 1, minHeight: 0 }}
        contentContainerStyle={{ paddingHorizontal: padX, paddingVertical: 12, gap: 12 }}
      >
        <LivePhaseStrip snapshot={snapshot} preferences={prefs.values} localDeltaMs={localDeltaMs} theme={theme} />
        <HealthAlertsSection snapshot={snapshot} theme={theme} />

        {sections.includes("context") ? (
          <ContextAndCacheSection snapshot={snapshot} preferences={prefs.values} theme={theme} />
        ) : null}

        {sections.includes("speed") ? (
          <SpeedAndLatencySection snapshot={snapshot} preferences={prefs.values} theme={theme} />
        ) : null}

        {sections.includes("time") ? (
          <TimeDistributionSection snapshot={snapshot} preferences={prefs.values} theme={theme} />
        ) : null}

        {sections.includes("tools") ? (
          <ToolHealthSection snapshot={snapshot} preferences={prefs.values} theme={theme} limit={3} />
        ) : null}

        {sections.includes("native") ? (
          <NativeMetricsSection snapshot={snapshot} theme={theme} />
        ) : null}

        {!hasSectionData && snapshot.status !== "error" ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{emptyMessage}</Text>
        ) : null}

        {snapshot.status === "error" ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重新连接会话洞察"
            onPress={resubscribe}
            style={{ minHeight: 44, justifyContent: "center" }}
          >
            <Text style={{ color: colors.accent, fontSize: 13, lineHeight: 18, fontWeight: "500" }}>
              读取失败，点此重试
            </Text>
          </Pressable>
        ) : null}

        {prefs.error ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重新读取会话洞察配置"
            onPress={() => {
              void prefs.reload();
            }}
            style={{ minHeight: 44, justifyContent: "center" }}
          >
            <Text style={{ color: colors.accent, fontSize: 13, lineHeight: 18, fontWeight: "500" }}>
              配置读取失败，点此重试
            </Text>
          </Pressable>
        ) : null}

        {actionError ? (
          <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>{actionError}</Text>
        ) : null}
      </ScrollView>

      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: padX,
          paddingVertical: 8,
          borderTopWidth: 1,
          borderTopColor: colors.border,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="刷新会话洞察"
          disabled={busy}
          onPress={() => {
            void refresh();
          }}
          style={{ minHeight: 32, flexDirection: "row", alignItems: "center", gap: 5, opacity: busy ? 0.5 : 1 }}
        >
          <Icon name="RefreshCw" size={12} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
            {busy ? "刷新中…" : "刷新"}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="在侧栏查看完整明细"
          onPress={openSidePanel}
          style={{ minHeight: 32, flexDirection: "row", alignItems: "center", gap: 5 }}
        >
          <Text style={{ color: colors.accent, fontSize: 12, lineHeight: 16, fontWeight: "500" }}>
            侧栏完整明细
          </Text>
          <Icon name="ArrowUpRight" size={12} color={colors.accent} />
        </Pressable>
      </View>
    </View>
  );
}
