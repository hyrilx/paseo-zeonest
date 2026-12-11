import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  discoverHttpModelsRpc,
  listPaseoModelsRpc,
  secretSaveRpc,
  secretStatusRpc,
  testNamingRpc,
} from "../shared/contracts";
import { preferences } from "../shared/settings";
import {
  bindSettingsHandle,
  createSettingsScopeService,
  getSecretStore,
} from "./runtime";

export default function contributeSettings(server: PluginServerContext) {
  let closed = false;
  const handle = server.registerSettings(preferences);
  const unbindSettings = bindSettingsHandle(handle);
  const settingsService = createSettingsScopeService();

  const ensureOpen = () => {
    if (closed) throw new Error("Tab 自动命名 配置服务已停止。");
  };

  server.handle(secretStatusRpc, async () => {
    ensureOpen();
    return getSecretStore().getStatus();
  });

  server.handle(secretSaveRpc, async (input) => {
    ensureOpen();
    return getSecretStore().saveApiKey(input.apiKey);
  });

  server.handle(listPaseoModelsRpc, async (_input, context) => {
    ensureOpen();
    const models = await settingsService.listPaseoModels(context.paseo);
    return { models };
  });

  server.handle(discoverHttpModelsRpc, async (input) => {
    ensureOpen();
    const models = await settingsService.discoverHttpModels(input);
    return { models };
  });

  server.handle(testNamingRpc, async (input, context) => {
    ensureOpen();
    return settingsService.testNaming(input, context.paseo);
  });

  return () => {
    closed = true;
    settingsService.dispose();
    unbindSettings();
  };
}
