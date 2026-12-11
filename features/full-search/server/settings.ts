import type { PluginServerContext } from "@getpaseo/plugin/server";
import { preferences } from "../shared/settings";
import { registerSharedSettings } from "./runtime";

export default function contributeSettings(server: PluginServerContext) {
  const handle = server.registerSettings(preferences);
  const unregister = registerSharedSettings(handle);
  return () => {
    unregister();
  };
}
