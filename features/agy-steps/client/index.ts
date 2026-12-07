import type { PluginClientContext } from "@getpaseo/plugin/client";
import { startAgySteps } from "./runtime";

export default function contribute(client: PluginClientContext) {
  return startAgySteps(client);
}
