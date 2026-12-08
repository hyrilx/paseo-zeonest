import type { PluginServerContext } from "@getpaseo/plugin/server";
import { activateFeature } from "./activation";

export default function contribute(_server: PluginServerContext) {
  const deactivate = activateFeature();
  return () => {
    deactivate();
  };
}
