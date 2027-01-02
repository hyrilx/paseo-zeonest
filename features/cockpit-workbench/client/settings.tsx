import type { PluginSettingsScreenContribution } from "@getpaseo/plugin/client";
import { COCKPIT_SETTINGS_ID } from "../shared/settings";
import { CockpitSettings } from "./ui/cockpit-settings";

export default {
  id: COCKPIT_SETTINGS_ID,
  title: "工作台：驾驶舱",
  icon: "Radar",
  Component: CockpitSettings,
} satisfies PluginSettingsScreenContribution;
