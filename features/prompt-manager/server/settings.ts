import type { PluginServerContext } from "@getpaseo/plugin/server";
import { promptManagerPreferences } from "../shared/settings";

export default function contributeSettings(server: PluginServerContext) {
  server.registerSettings(promptManagerPreferences);
  return () => {};
}
