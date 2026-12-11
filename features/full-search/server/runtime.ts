import type { PluginSettings } from "@getpaseo/plugin/server";
import type { preferencesSchema } from "../shared/settings";
import { activateFeature, assertFeatureActive, isTokenActive } from "./activation";
import type { FullSearchService } from "./indexer";

interface ActiveRuntime {
  token: symbol;
  service: FullSearchService;
}

let activeRuntime: ActiveRuntime | null = null;
let sharedSettings: PluginSettings<typeof preferencesSchema> | null = null;

export function registerSharedSettings(handle: PluginSettings<typeof preferencesSchema>): () => void {
  sharedSettings = handle;
  return () => {
    if (sharedSettings === handle) sharedSettings = null;
  };
}

export function getSharedSettings(): PluginSettings<typeof preferencesSchema> | null {
  return sharedSettings;
}

export function mountRuntime(service: FullSearchService): () => void {
  const deactivate = activateFeature();
  const token = assertFeatureActive();
  activeRuntime = { token, service };
  let released = false;

  return () => {
    if (released) return;
    released = true;
    if (activeRuntime?.token === token) {
      activeRuntime = null;
    }
    deactivate();
    service.dispose();
  };
}

export function getActiveRuntime(): FullSearchService {
  const token = assertFeatureActive();
  if (!activeRuntime || activeRuntime.token !== token || !isTokenActive(token) || activeRuntime.service.isDisposed()) {
    throw new Error("完整搜索 未启用或已停止。");
  }
  return activeRuntime.service;
}
