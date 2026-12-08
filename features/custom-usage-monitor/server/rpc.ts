import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerCustomUsageSources } from "./usage-sources";

export default function contributeRpc(server: PluginServerContext) {
  // Paseo snapshots registered usage sources synchronously when plugin setup returns.
  // Each source checks feature activation at discover/fetch time, so disabled features emit zero accounts.
  return registerCustomUsageSources(server);
}
