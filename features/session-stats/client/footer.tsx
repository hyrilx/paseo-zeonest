import { useCallback, useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import {
  useAgent,
  useWorkspaceLayout,
  type PluginChatFooterItemProps,
  type PluginHostProps,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import {
  buildLiveFooterPresentation,
  type LiveFooterPresentation,
  type PillTone,
} from "../shared/format";
import type { Preferences } from "../shared/settings";
import { openSessionStatsPanel } from "./panel";
import { useAgentStats, useSessionStatsPreferences } from "./use-agent-stats";

function footerAccentColor(theme: PluginHostProps["theme"], tone: PillTone): string {
  if (tone === "danger") return theme.colors.statusDanger;
  if (tone === "warning") return theme.colors.statusWarning;
  if (tone === "ok") return theme.colors.statusSuccess;
  if (tone === "active") return theme.colors.accent;
  return theme.colors.foregroundMuted;
}

function FooterStripContent({
  presentation,
  theme,
  interactive,
}: {
  presentation: LiveFooterPresentation;
  theme: PluginHostProps["theme"];
  interactive: boolean;
}) {
  const accent = footerAccentColor(theme, presentation.tone);
  const fontSize = theme.fontSize?.sm ?? 12;
  const lineHeight = Math.round(fontSize * 1.35);

  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
        <Icon name={presentation.icon} size={13} color={accent} />
        <Text
          numberOfLines={1}
          style={{
            color: theme.colors.foreground,
            fontSize,
            lineHeight,
            fontWeight: "600",
            flexShrink: 0,
          }}
        >
          {presentation.phaseLabel}
        </Text>
        {presentation.detail ? (
          <Text
            numberOfLines={1}
            style={{
              color: theme.colors.foregroundMuted,
              fontSize,
              lineHeight,
              flexShrink: 1,
            }}
          >
            {presentation.detail}
          </Text>
        ) : null}
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
        <Text
          numberOfLines={1}
          style={{
            color: accent,
            fontSize,
            lineHeight,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          {presentation.primaryMetric}
        </Text>
        {interactive ? <Icon name="PanelRight" size={12} color={theme.colors.foregroundMuted} /> : null}
      </View>
    </>
  );
}

function buildRowStyle(theme: PluginHostProps["theme"], layout: PluginHostProps["layout"]) {
  return {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "space-between" as const,
    gap: 8,
    marginTop: 6,
    paddingHorizontal: 10,
    paddingVertical: layout.compact ? 7 : 5,
    minHeight: layout.compact ? 36 : 28,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  };
}

function InteractiveFooterStrip({
  workspaceId,
  agentId,
  presentation,
  theme,
  layout,
}: {
  workspaceId: string;
  agentId: string;
  presentation: LiveFooterPresentation;
  theme: PluginHostProps["theme"];
  layout: PluginHostProps["layout"];
}) {
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const handlePress = useCallback(() => {
    openSessionStatsPanel(workspaceLayout, agentId);
  }, [agentId, workspaceLayout]);

  const rowStyle = useMemo(() => buildRowStyle(theme, layout), [theme, layout]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${presentation.accessibilityLabel}，在侧栏查看详情`}
      onPress={handlePress}
      style={({ pressed }) => [rowStyle, pressed ? { opacity: 0.78 } : null]}
    >
      <FooterStripContent presentation={presentation} theme={theme} interactive />
    </Pressable>
  );
}

function SessionStatsChatFooterLive({
  agentId,
  theme,
  layout,
  prefs,
}: {
  agentId: string;
  theme: PluginHostProps["theme"];
  layout: PluginHostProps["layout"];
  prefs: Preferences;
}) {
  const { snapshot, subscriptionStatus, localDeltaMs } = useAgentStats(agentId);
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);

  const presentation = useMemo(
    () => buildLiveFooterPresentation(snapshot, prefs, localDeltaMs),
    [snapshot, prefs, localDeltaMs],
  );
  const rowStyle = useMemo(() => buildRowStyle(theme, layout), [theme, layout]);

  if (subscriptionStatus !== "live" || !presentation) return null;

  if (workspaceId) {
    return (
      <InteractiveFooterStrip
        workspaceId={workspaceId}
        agentId={agentId}
        presentation={presentation}
        theme={theme}
        layout={layout}
      />
    );
  }

  return (
    <View accessible accessibilityLabel={presentation.accessibilityLabel} style={rowStyle}>
      <FooterStripContent presentation={presentation} theme={theme} interactive={false} />
    </View>
  );
}

export function SessionStatsChatFooter({ agentId, theme, layout }: PluginChatFooterItemProps) {
  const prefs = useSessionStatsPreferences();
  if (!agentId || !prefs.resolved || !prefs.values.showLiveFooter) return null;
  return <SessionStatsChatFooterLive agentId={agentId} theme={theme} layout={layout} prefs={prefs.values} />;
}
