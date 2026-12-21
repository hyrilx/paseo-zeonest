import { useCallback, useMemo, type ComponentType } from "react";
import type { PluginComposerPillItemProps, PluginIconProps } from "@getpaseo/plugin/client";
import { ComposerPill, Icon } from "@getpaseo/plugin/client/ui";
import { buildPillPresentation } from "../shared/format";
import { SessionStatsPopover } from "./popover";
import { useAgentStats, useSessionStatsPreferences } from "./use-agent-stats";

export function SessionStatsPill({ workspaceId, agentId, theme, openPopover }: PluginComposerPillItemProps) {
  const { snapshot, localDeltaMs, resubscribe } = useAgentStats(agentId);
  const prefs = useSessionStatsPreferences();

  const presentation = useMemo(
    () => buildPillPresentation(snapshot, prefs.values, localDeltaMs),
    [snapshot, prefs.values, localDeltaMs],
  );

  let customColor: string | null = null;
  if (presentation.tone === "danger") customColor = theme.colors.statusDanger;
  else if (presentation.tone === "warning") customColor = theme.colors.statusWarning;
  else if (presentation.tone === "ok") customColor = theme.colors.statusSuccess;
  else if (presentation.tone === "active") customColor = theme.colors.accent;

  const iconName = presentation.icon;
  const PillIcon = useMemo<ComponentType<PluginIconProps> | string>(() => {
    if (!customColor) return iconName;
    const tint = customColor;
    const TintedIcon = ({ size }: PluginIconProps) => <Icon name={iconName} size={size} color={tint} />;
    return TintedIcon;
  }, [iconName, customColor]);

  const handlePress = useCallback(() => {
    if (snapshot.status === "error") {
      resubscribe();
    }
    openPopover(SessionStatsPopover);
  }, [openPopover, resubscribe, snapshot.status]);

  if (!workspaceId || !agentId) return null;

  return (
    <ComposerPill
      icon={PillIcon}
      label={presentation.label}
      title={presentation.title}
      onPress={handlePress}
    />
  );
}
