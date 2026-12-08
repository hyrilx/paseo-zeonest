import type { PluginClientContext } from "@getpaseo/plugin/client";

export default function contribute(client: PluginClientContext) {
  const removeCommand = client.addCommandCenterItem({
    id: "custom-usage-monitor-settings",
    title: "自定义用量监控：管理策略",
    icon: "Gauge",
    context: "global",
    onSelect({ openSettings }) {
      openSettings("custom-usage-monitor-settings");
    },
  });
  return () => {
    removeCommand();
  };
}
