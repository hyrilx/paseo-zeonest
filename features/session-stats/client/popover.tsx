import { useCallback } from "react";
import { Pressable, Text, View } from "react-native";
import { useWorkspaceLayout, type PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import type { PanelTabId } from "../shared/contracts";
import {
  LivePhaseStrip,
  PinnedHighlightsSection,
  PopoverCategoriesSummary,
  toneColor,
  type DeepLinkJumpTarget,
} from "./insights-view";
import { openSessionStatsPanel, SESSION_STATS_PANEL_ID } from "./panel";
import { useAgentStats, useSessionStatsPreferences } from "./use-agent-stats";

export { SESSION_STATS_PANEL_ID };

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

  const jumpToPanel = useCallback(
    (target?: DeepLinkJumpTarget) => {
      openSessionStatsPanel(workspaceLayout, agentId, target);
      close();
    },
    [agentId, close, workspaceLayout],
  );

  const jumpToTab = useCallback(
    (tab: PanelTabId) => {
      jumpToPanel({ tab });
    },
    [jumpToPanel],
  );

  const colors = theme.colors;
  const padX = layout.compact ? 16 : 14;
  const categories = prefs.values.visibleCategories;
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

  const hasCategoryData =
    categories.length > 0 &&
    (snapshot.context.percent !== null ||
      snapshot.usage.inputTokens !== null ||
      snapshot.usage.outputTokens !== null ||
      snapshot.cache.hitPercent !== null ||
      snapshot.speed.averageTps !== null ||
      snapshot.speed.lastTurnTps !== null ||
      snapshot.speed.liveTps !== null ||
      snapshot.latency.averageTtftMs !== null ||
      snapshot.timeSplit.observedWallMs !== null ||
      snapshot.counts.tools > 0 ||
      snapshot.nativeMetrics.length > 0 ||
      prefs.values.missingValues === "label");

  let emptyMessage = "未选择显示类别";
  if (snapshot.status === "loading") emptyMessage = "正在读取会话洞察…";
  else if (categories.length > 0) emptyMessage = "等待采集";

  return (
    <View style={{ flex: 1, minHeight: 0, width: layout.compact ? undefined : 360, maxWidth: "100%", minWidth: 0 }}>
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
            onPress={() => jumpToPanel({ tab: "overview" })}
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
        contentContainerStyle={{ paddingHorizontal: padX, paddingVertical: 11, gap: 10 }}
      >
        <LivePhaseStrip snapshot={snapshot} preferences={prefs.values} localDeltaMs={localDeltaMs} theme={theme} />

        <PinnedHighlightsSection
          snapshot={snapshot}
          theme={theme}
          variant="popover"
          maxItems={2}
          onSelectJump={(target) => jumpToPanel(target)}
          onOpenOverview={() => jumpToTab("overview")}
        />

        {categories.length > 0 ? (
          <PopoverCategoriesSummary
            snapshot={snapshot}
            preferences={prefs.values}
            theme={theme}
            onSelectJump={(target) => jumpToPanel(target)}
          />
        ) : null}

        {!hasCategoryData && snapshot.status !== "error" ? (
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
          gap: 8,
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
          style={{ minHeight: 30, flexDirection: "row", alignItems: "center", gap: 4, opacity: busy ? 0.5 : 1 }}
        >
          <Icon name="RefreshCw" size={12} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
            {busy ? "刷新中…" : "刷新"}
          </Text>
        </Pressable>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          {(
            [
              { id: "overview", label: "总览" },
              { id: "timeline", label: "时间轴" },
              { id: "context", label: "上下文" },
            ] as const
          ).map((item) => (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`在侧栏打开${item.label}`}
              onPress={() => jumpToTab(item.id)}
              style={{
                minHeight: 28,
                paddingHorizontal: 8,
                borderRadius: 5,
                backgroundColor: colors.surface1,
                borderWidth: 1,
                borderColor: colors.border,
                flexDirection: "row",
                alignItems: "center",
                gap: 3,
              }}
            >
              <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "500" }}>
                {item.label}
              </Text>
              <Icon name="ArrowUpRight" size={11} color={colors.accent} />
            </Pressable>
          ))}
        </View>
      </View>
    </View>
  );
}
