import type { PluginServerContext } from "@getpaseo/plugin/server";
import { preferences } from "../shared/settings";
import { bindPreferencesReader } from "./settings-store";

export default function contributeSettings(server: PluginServerContext) {
  const handle = server.registerSettings(preferences);
  return bindPreferencesReader(async () => {
    const state = await handle.read();
    if (state.status !== "ready") return null;
    return state.values;
  });
}
