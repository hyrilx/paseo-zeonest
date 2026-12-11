import type { PluginSettingsScreenContribution } from "@getpaseo/plugin/client";
import { TabAutoNamingSettings } from "./ui/tab-auto-naming-settings";

export default {
  id: "tab-auto-naming-settings",
  title: "Tab 自动命名",
  icon: "Sparkles",
  Component: TabAutoNamingSettings,
} satisfies PluginSettingsScreenContribution;
