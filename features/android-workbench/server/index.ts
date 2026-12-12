import type { PluginServerContext } from "@getpaseo/plugin/server";
import { activateService } from "./activation";
import { AndroidWorkbenchService } from "./service";

export default function contributeServer(_server: PluginServerContext) {
  const service = new AndroidWorkbenchService();
  return activateService(service);
}
