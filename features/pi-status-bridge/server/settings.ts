import type { PluginServerContext } from "@getpaseo/plugin/server";
import { preferences } from "../shared/settings";
import { setPreferencesReader } from "./configuration";

export default function contributeSettings(server: PluginServerContext) {
  const settings = server.registerSettings(preferences);
  const subscribe = typeof settings.subscribe === "function"
    ? (listener: () => void) => {
        const cleanup = settings.subscribe(() => { listener(); });
        return () => { void cleanup?.(); };
      }
    : undefined;
  return setPreferencesReader(async () => {
    const state = await settings.read();
    if (state.status !== "ready") throw new Error("Pi 状态桥接配置无效：" + state.error);
    return state.values;
  }, subscribe);
}
