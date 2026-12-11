import { createElement } from "react";
import type { PluginClientContext, PluginScreenProps } from "@getpaseo/plugin/client";
import { screenId, sessionScreenId } from "../shared/contracts";
import { serviceAlertNotificationKind, settingsScreenId } from "../shared/managed-contracts";
import { DashboardScreen, DashboardSidebar } from "./screen";
import { SessionDetailScreen } from "./session-detail-screen";

export default function contribute(client: PluginClientContext) {
  const cleanup: (() => void)[] = [];
  let stopped = false;
  const track = (remove: void | (() => void | Promise<void>)) => {
    if (remove) cleanup.push(() => { void remove(); });
  };
  try {
    const ScreenComponent = (props: PluginScreenProps) =>
      createElement(DashboardScreen, {
        ...props,
        onOpenSettings: () => client.openSettings(settingsScreenId),
      });

    track(client.addScreen({ id: screenId, title: "Billion Context", Component: ScreenComponent }));
    track(client.addScreen({ id: sessionScreenId, title: "Billion Context · 会话详情", Component: SessionDetailScreen }));
    track(client.addSidebarHeaderItem({ id: "billion-context-sidebar", title: "Billion Context", Component: DashboardSidebar }));
    track(client.addCommandCenterItem({
      id: "billion-context-session",
      title: "Billion Context：查看当前会话详情",
      icon: "ChartPie",
      context: "agent",
      keywords: ["上下文", "上下文详情", "dashboard", "session"],
      onSelect({ workspace, agent, openScreen }) {
        if (stopped) return;
        openScreen({
          screenId: sessionScreenId,
          params: {
            workspaceId: workspace.id,
            agentId: agent.id,
            openedAt: String(Date.now()),
          },
        });
      },
    }));
    track(client.onNotificationOpen(({ event, openScreen }) => {
      if (stopped) return;
      if (event.data?.kind === serviceAlertNotificationKind) {
        openScreen({ screenId });
      }
    }));
  } catch (error) {
    stopped = true;
    for (const remove of [...cleanup].reverse()) remove();
    throw error;
  }
  return () => {
    if (stopped) return;
    stopped = true;
    for (const remove of [...cleanup].reverse()) remove();
  };
}
