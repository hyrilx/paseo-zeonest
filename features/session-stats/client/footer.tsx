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

function formatInlineLabel(presentation: LiveFooterPresentation): string {
  if (presentation.icon === "Wrench" && presentation.detail) {
    return presentation.detail;
  }
  if (presentation.detail) {
    return `${presentation.phaseLabel} · ${presentation.detail}`;
  }
  return presentation.phaseLabel;
}

function FooterInlineContent({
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
  const inlineLabel = formatInlineLabel(presentation);

  return (
    <>
      <View style={{ flexShrink: 0 }}>
        <Icon name={presentation.icon} size={12} color={accent} />
      </View>
      <Text
        numberOfLines={1}
        style={{
          color: theme.colors.foregroundMuted,
          fontSize,
          lineHeight,
          fontWeight: "500",
          flexShrink: 1,
        }}
      >
        {inlineLabel}
      </Text>
      <Text
        style={{
          color: theme.colors.foregroundMuted,
          fontSize,
          lineHeight,
          opacity: 0.55,
          flexShrink: 0,
        }}
      >
        ·
      </Text>
      <Text
        numberOfLines={1}
        style={{
          color: accent,
          fontSize,
          lineHeight,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
          flexShrink: 0,
        }}
      >
        {presentation.primaryMetric}
      </Text>
      {interactive ? (
        <View style={{ opacity: 0.6, flexShrink: 0 }}>
          <Icon name="ChevronRight" size={12} color={theme.colors.foregroundMuted} />
        </View>
      ) : null}
    </>
  );
}

function buildInlineRowStyle(layout: PluginHostProps["layout"]) {
  return {
    alignSelf: "flex-start" as const,
    maxWidth: "100%" as const,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 5,
    marginTop: 4,
    paddingHorizontal: layout.compact ? 8 : 0,
    paddingVertical: layout.compact ? 4 : 2,
    minHeight: layout.compact ? 28 : 22,
  };
}

function InteractiveFooterInline({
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

  const rowStyle = useMemo(() => buildInlineRowStyle(layout), [layout]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${presentation.accessibilityLabel}，在侧栏查看详情`}
      onPress={handlePress}
      style={({ pressed }) => [rowStyle, pressed ? { opacity: 0.6 } : null]}
    >
      <FooterInlineContent presentation={presentation} theme={theme} interactive />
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
  const rowStyle = useMemo(() => buildInlineRowStyle(layout), [layout]);

  if (subscriptionStatus !== "live" || !presentation) return null;

  if (workspaceId) {
    return (
      <InteractiveFooterInline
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
      <FooterInlineContent presentation={presentation} theme={theme} interactive={false} />
    </View>
  );
}

export function SessionStatsChatFooter({ agentId, theme, layout }: PluginChatFooterItemProps) {
  const prefs = useSessionStatsPreferences();
  if (!agentId || !prefs.resolved || !prefs.values.showLiveFooter) return null;
  return <SessionStatsChatFooterLive agentId={agentId} theme={theme} layout={layout} prefs={prefs.values} />;
}
