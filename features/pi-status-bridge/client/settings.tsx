import type { PluginSettingsScreenContribution } from "@getpaseo/plugin/client";
import { SETTINGS_SCREEN_ID } from "../shared/protocol";
import { StatusBridgeSettings } from "./settings-page";

export default {
  id: SETTINGS_SCREEN_ID,
  title: "Pi 状态桥接",
  icon: "Activity",
  Component: StatusBridgeSettings,
} satisfies PluginSettingsScreenContribution;
