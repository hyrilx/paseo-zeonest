import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginAgentPanelProps, PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { buildPanelTabTitle } from "../shared/format";

export const SESSION_STATS_PANEL_ID = "session-stats-panel";

export function openSessionStatsPanel(workspaceLayout: PluginWorkspaceLayout, agentId: string): void {
  try {
    workspaceLayout.open({ panelId: SESSION_STATS_PANEL_ID, params: { agentId } }, { placement: { type: "beside" } });
  } catch {
    try {
      workspaceLayout.open({ panelId: SESSION_STATS_PANEL_ID, params: { agentId } }, { placement: { type: "explorer" } });
    } catch {
      // Ignore if workspace layout is unavailable on this host
    }
  }
}
import {
  ContextAndCacheSection,
  HealthAlertsSection,
  LivePhaseStrip,
  NativeMetricsSection,
  RecentTurnsSection,
  SpeedAndLatencySection,
  TimeDistributionSection,
  ToolHealthSection,
} from "./insights-view";
import { useAgentStats, useSessionStatsPreferences } from "./use-agent-stats";

export function SessionStatsPanel({ params, tab, theme, layout }: PluginAgentPanelProps) {
  const { agentId } = params;
  const { setTitle } = tab;
  const { snapshot, localDeltaMs, busy, actionError, refresh, reset, resubscribe } = useAgentStats(agentId);
  const prefs = useSessionStatsPreferences();
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    setTitle(buildPanelTabTitle(snapshot, prefs.values.instantWindowSeconds, prefs.values.showCounts));
  }, [setTitle, snapshot, prefs.values.instantWindowSeconds, prefs.values.showCounts]);

  useEffect(() => {
    setConfirmReset(false);
  }, [agentId]);

  const colors = theme.colors;
  const pad = layout.compact ? 14 : 18;
  const sections = prefs.values.visibleSections;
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
          paddingVertical: 12,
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
            disabled={busy}
            onPress={() => {
              void refresh();
            }}
            style={{
              minHeight: 32,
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
            <Icon name="RefreshCw" size={13} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 16 }}>{busy ? "刷新中…" : "刷新"}</Text>
          </Pressable>

          {confirmReset ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="确认清空实测记录"
                disabled={busy}
                onPress={() => {
                  setConfirmReset(false);
                  void reset();
                }}
                style={{
                  minHeight: 32,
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
                style={{ minHeight: 32, paddingHorizontal: 8, justifyContent: "center" }}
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
                minHeight: 32,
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
              <Icon name="RotateCcw" size={13} color={colors.foregroundMuted} />
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>清空实测</Text>
            </Pressable>
          )}
        </View>
      </View>

      <ScrollView
        style={{ flex: 1, minHeight: 0 }}
        contentContainerStyle={{ padding: pad, gap: 16 }}
      >
        <LivePhaseStrip snapshot={snapshot} preferences={prefs.values} localDeltaMs={localDeltaMs} theme={theme} />
        <HealthAlertsSection snapshot={snapshot} theme={theme} />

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
          <ToolHealthSection snapshot={snapshot} preferences={prefs.values} theme={theme} />
        ) : null}
        {sections.length === 0 && snapshot.status !== "error" ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
            未选择显示分区
          </Text>
        ) : null}
        <RecentTurnsSection snapshot={snapshot} theme={theme} />
        {sections.includes("native") ? (
          <NativeMetricsSection snapshot={snapshot} theme={theme} />
        ) : null}

        {snapshot.calibration.samples > 0 ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
            {`流式估算已在线校准：系数 ${snapshot.calibration.factor.toFixed(2)}×（基于 ${snapshot.calibration.samples} 个纯输出轮次）`}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
}
