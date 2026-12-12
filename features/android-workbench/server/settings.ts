import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import { probeToolsRpc } from "../shared/contracts";
import {
  DEFAULT_PREFERENCES,
  androidWorkbenchSettings,
  type AndroidWorkbenchPreferences,
  type preferencesSchema,
} from "../shared/settings";
import { probeTools } from "./tools";

let settingsHandle: PluginSettings<typeof preferencesSchema> | null = null;

export async function readCurrentPreferences(): Promise<AndroidWorkbenchPreferences> {
  if (!settingsHandle) return { ...DEFAULT_PREFERENCES };
  try {
    const state = await settingsHandle.read();
    return state.status === "ready" ? state.values : { ...DEFAULT_PREFERENCES };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function setSettingsHandleForTest(
  handle: PluginSettings<typeof preferencesSchema> | null,
): void {
  settingsHandle = handle;
}

export default function contributeSettings(server: PluginServerContext) {
  let closed = false;
  const registered = server.registerSettings(androidWorkbenchSettings);
  settingsHandle = registered;

  // Tool probe RPC stays available in settings even when the feature is disabled.
  server.handle(probeToolsRpc, async (input) => {
    if (closed) {
      throw new Error("android-workbench settings contribution has stopped");
    }
    const saved = await readCurrentPreferences();
    return probeTools(process.env, {
      adbPath: input.adbPath ?? saved.adbPath,
      scrcpyPath: input.scrcpyPath ?? saved.scrcpyPath,
      scrcpyServerPath: input.scrcpyServerPath ?? saved.scrcpyServerPath,
    });
  });

  return () => {
    closed = true;
    if (settingsHandle === registered) {
      settingsHandle = null;
    }
  };
}
