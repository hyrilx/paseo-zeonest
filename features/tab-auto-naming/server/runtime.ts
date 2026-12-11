import type { PluginSettings } from "@getpaseo/plugin/server";
import { preferences, type TabAutoNamingPreferences } from "../shared/settings";
import { createCliAgentRenamer } from "./cli-renamer";
import { createTabAutoNamingService, type TabAutoNamingService } from "./naming-service";
import { createSecretStore, type SecretStore } from "./secrets";

type SettingsHandle = PluginSettings<typeof preferences.schema>;

let registeredSettings: SettingsHandle | null = null;
let sharedSecretStore: SecretStore | null = null;
let activeService: TabAutoNamingService | null = null;

export function bindSettingsHandle(handle: SettingsHandle): () => void {
  registeredSettings = handle;
  sharedSecretStore = createSecretStore();
  return () => {
    if (registeredSettings === handle) {
      registeredSettings = null;
    }
    sharedSecretStore = null;
  };
}

export function getSecretStore(): SecretStore {
  sharedSecretStore ??= createSecretStore();
  return sharedSecretStore;
}

export async function readCurrentPreferences(): Promise<TabAutoNamingPreferences> {
  if (!registeredSettings) {
    return preferences.schema.parse({});
  }
  const state = await registeredSettings.read();
  if (state.status === "ready") {
    return state.values;
  }
  return preferences.schema.parse({});
}

export function createSettingsScopeService(): TabAutoNamingService {
  return createTabAutoNamingService({
    readSettings: readCurrentPreferences,
    secretStore: getSecretStore(),
    renamer: createCliAgentRenamer(),
  });
}

export function setActiveBusinessService(service: TabAutoNamingService): () => void {
  activeService = service;
  return () => {
    if (activeService === service) {
      activeService = null;
    }
    service.dispose();
  };
}

export function getActiveBusinessService(): TabAutoNamingService {
  if (!activeService) {
    throw new Error("Tab 自动命名 未启用或已停止。");
  }
  return activeService;
}
