import os from "node:os";
import path from "node:path";
import type { PluginSettings } from "@getpaseo/plugin/server";
import type { cockpitPreferencesSchema } from "../shared/settings";
import type { CockpitService } from "./service";

type CockpitSettingsHandle = PluginSettings<typeof cockpitPreferencesSchema>;

let sharedSettingsHandle: CockpitSettingsHandle | null = null;
let activeServiceInstance: CockpitService | null = null;
let customDataDirOverride: string | null = null;

export function setSharedSettingsHandle(handle: CockpitSettingsHandle | null): void {
  sharedSettingsHandle = handle;
}

export function getSharedSettingsHandle(): CockpitSettingsHandle | null {
  return sharedSettingsHandle;
}

export function setActiveCockpitService(service: CockpitService | null): void {
  activeServiceInstance = service;
}

export function getActiveCockpitService(): CockpitService | null {
  return activeServiceInstance;
}

export function setCockpitDataDirOverride(dir: string | null): void {
  customDataDirOverride = dir;
}

export function resolvePaseoHomeDir(): string {
  const envHome = process.env.PASEO_HOME?.trim();
  if (envHome) {
    if (envHome === "~") return os.homedir();
    if (envHome.startsWith("~/") || envHome.startsWith("~\\")) {
      return path.join(os.homedir(), envHome.slice(2));
    }
    return path.resolve(envHome);
  }
  return path.join(os.homedir(), ".paseo");
}

export function resolveCockpitDataDir(): string {
  if (customDataDirOverride) return customDataDirOverride;
  return path.join(resolvePaseoHomeDir(), "zeonest", "cockpit-workbench");
}
