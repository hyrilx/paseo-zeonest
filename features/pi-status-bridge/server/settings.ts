import type { PluginServerContext } from "@getpaseo/plugin/server";
import { preferences } from "../shared/settings";
import { runtime } from "./runtime";

export default function contributeSettings(server: PluginServerContext) {
  const settings = server.registerSettings(preferences);
  return runtime.setSettingsSource(settings);
}
