import type { PluginClientContext } from "@getpaseo/plugin/client";
import { screenId } from "../shared/contracts";
import { serviceAlertNotificationKind, settingsScreenId } from "../shared/managed-contracts";
import { DashboardScreen, DashboardSidebar } from "./screen";

export default function contribute(client: PluginClientContext) {
  const cleanup: (() => void)[] = [];
  let stopped = false;
  const track = (remove: void | (() => void | Promise<void>)) => {
    if (remove) cleanup.push(() => { void remove(); });
  };
  try {
    track(client.addScreen({ id: screenId, title: "Billion Context", Component: DashboardScreen }));
    track(client.addSidebarHeaderItem({ id: "billion-context-sidebar", title: "Billion Context", Component: DashboardSidebar }));
    track(client.addCommandCenterItem({
      id: "billion-context-session", title: "Billion Context：查看当前会话详情", icon: "ChartPie",
      context: "agent", keywords: ["上下文", "上下文详情", "dashboard", "session"],
      onSelect({ workspace, agent, openScreen }) {
        if (!stopped) openScreen({ screenId, params: {
          workspaceId: workspace.id, agentId: agent.id, openedAt: String(Date.now()),
        } });
      },
    }));
    track(client.onNotificationOpen(({ event, openSettings }) => {
      if (stopped) return;
      if (event.data?.kind === serviceAlertNotificationKind) {
        openSettings(settingsScreenId);
      }
    }));
  } catch (error) { stopped = true; for (const remove of cleanup.reverse()) remove(); throw error; }
  return () => { if (stopped) return; stopped = true; for (const remove of cleanup.reverse()) remove(); };
}
