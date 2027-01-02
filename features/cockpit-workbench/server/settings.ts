import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  listSettingsModelsRpc,
  secretSaveRpc,
  secretStatusRpc,
  testSummaryRpc,
} from "../shared/contracts";
import { cockpitPreferences, defaultCockpitPreferences } from "../shared/settings";
import { resolveCockpitDataDir, setSharedSettingsHandle } from "./runtime";
import { CockpitSecretStore } from "./secret-store";
import {
  createHelperArchiveTracker,
  generateAiTurnSummary,
  listAvailableModelsForSettings,
} from "./summary-engine";

export default function contributeSettings(server: PluginServerContext) {
  let closed = false;
  const settingsHandle = server.registerSettings(cockpitPreferences);
  setSharedSettingsHandle(settingsHandle);

  const secretStore = new CockpitSecretStore(resolveCockpitDataDir());
  const helperTracker = createHelperArchiveTracker();
  const activeControllers = new Set<AbortController>();

  const assertOpen = () => {
    if (closed) throw new Error("工作台：驾驶舱配置服务已停止。");
  };

  server.handle(secretStatusRpc, async (input) => {
    assertOpen();
    return secretStore.getStatus({
      httpProtocol: input.httpProtocol,
      httpBaseUrl: input.httpBaseUrl,
    });
  });

  server.handle(secretSaveRpc, async (input) => {
    assertOpen();
    return secretStore.save({
      apiKey: input.apiKey,
      httpProtocol: input.httpProtocol,
      httpBaseUrl: input.httpBaseUrl,
      confirmRebind: input.confirmRebind,
    });
  });

  server.handle(listSettingsModelsRpc, async (input, context) => {
    assertOpen();
    const models = await listAvailableModelsForSettings({
      engine: input.engine,
      paseo: context.paseo,
      secretStore,
      httpProtocol: input.httpProtocol,
      httpBaseUrl: input.httpBaseUrl,
      draftApiKey: input.draftApiKey,
      draftApiKeyProtocol: input.draftApiKeyProtocol,
      draftApiKeyOrigin: input.draftApiKeyOrigin,
    });
    return { models };
  });

  server.handle(testSummaryRpc, async (input, context) => {
    assertOpen();
    const started = Date.now();
    const ctrl = new AbortController();
    activeControllers.add(ctrl);
    try {
      const explicitHttpUrl = input.httpBaseUrl?.trim() ?? "";
      if (input.engine === "http" && !explicitHttpUrl) {
        throw new Error("请先填写有效的 HTTP Base URL（不可留空）。");
      }
      const prefs = {
        ...defaultCockpitPreferences,
        aiSummaryEnabled: true,
        aiSummaryEngine: input.engine,
        paseoModelMode: input.paseoFixedModel?.trim() ? ("fixed" as const) : ("follow_agent" as const),
        paseoFixedModel: input.paseoFixedModel?.trim() ?? "",
        httpProtocol: input.httpProtocol ?? defaultCockpitPreferences.httpProtocol,
        httpBaseUrl: explicitHttpUrl,
        httpModel: input.httpModel?.trim() ?? "",
        httpTimeoutMs: input.httpTimeoutMs ?? defaultCockpitPreferences.httpTimeoutMs,
      };

      const summary = await generateAiTurnSummary({
        paseo: context.paseo,
        secretStore,
        preferences: prefs,
        agentTitle: "驾驶舱测试会话",
        workspaceName: "demo-workspace",
        agentProvider: null,
        agentModel: null,
        agentCwd: process.cwd(),
        summary: {
          turnId: "test-turn-1",
          latestUserPromptExcerpt: "修复登录状态刷新异常并补充单元测试",
          latestReplyExcerpt: "已修复 token 刷新竞态问题，新增 3 条回归单测且全部通过。",
          touchedFiles: [
            { path: "src/auth/refresh.ts", kind: "edit" },
            { path: "tests/auth.test.ts", kind: "edit" },
          ],
          toolStats: { total: 4, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 },
          lastToolSummary: "bash: npm test",
          outcome: "completed",
          errorExcerpt: null,
          extractedAt: new Date().toISOString(),
        },
        signal: ctrl.signal,
        helperTracker,
        draftApiKey: input.draftApiKey,
        draftApiKeyProtocol: input.draftApiKeyProtocol,
        draftApiKeyOrigin: input.draftApiKeyOrigin,
      });

      return {
        progress: summary.progress,
        nextStep: summary.nextStep,
        suggestedReplies: summary.suggestedReplies,
        model: summary.model,
        durationMs: Math.max(0, Date.now() - started),
      };
    } finally {
      activeControllers.delete(ctrl);
    }
  });

  return async () => {
    closed = true;
    setSharedSettingsHandle(null);
    for (const ctrl of activeControllers) ctrl.abort();
    activeControllers.clear();
    await helperTracker.reclaimAll(3_000);
  };
}
