import type { PluginSettingsScreenContribution } from "@getpaseo/plugin/client";
import { CustomUsageMonitorSettings } from "./ui/settings-screen";

export default {
  id: "custom-usage-monitor-settings",
  title: "自定义用量监控",
  icon: "Gauge",
  Component: CustomUsageMonitorSettings,
} satisfies PluginSettingsScreenContribution;
