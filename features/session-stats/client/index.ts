import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SessionStatsPanel } from "./panel";
import { SessionStatsPill } from "./pill";
import { SESSION_STATS_PANEL_ID } from "./popover";

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];

  cleanups.push(
    client.addComposerPillItem({
      id: "session-stats-pill",
      title: "会话洞察",
      Component: SessionStatsPill,
    }),
  );

  if (client.addAgentPanel) {
    cleanups.push(
      client.addAgentPanel({
        id: SESSION_STATS_PANEL_ID,
        title: "会话洞察",
        icon: "Gauge",
        locations: ["workspace", "explorer"],
        minWidth: 340,
        Component: SessionStatsPanel,
      }),
    );
  }

  cleanups.push(
    client.addCommandCenterItem({
      id: "session-stats-open-panel",
      title: "会话洞察：打开详情面板",
      icon: "Gauge",
      context: "agent",
      keywords: ["stats", "insight", "tps", "ttft", "统计", "洞察", "速度"],
      onSelect({ agent, workspaceLayout }) {
        try {
          workspaceLayout.open(
            { panelId: SESSION_STATS_PANEL_ID, params: { agentId: agent.id } },
            { placement: { type: "beside" } },
          );
        } catch {
          workspaceLayout.open(
            { panelId: SESSION_STATS_PANEL_ID, params: { agentId: agent.id } },
            { placement: { type: "explorer" } },
          );
        }
      },
    }),
  );

  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        cleanups[i]?.();
      } catch {
        // Continue tearing down remaining registrations
      }
    }
  };
}
