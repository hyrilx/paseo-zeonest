import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  deleteStrategyRpc,
  importStrategiesRpc,
  listStrategiesRpc,
  reorderStrategiesRpc,
  saveStrategyRpc,
  testStrategyRpc,
  toggleStrategyRpc,
  type StrategiesStateOutput,
} from "../shared/contracts";
import { evaluateStrategyReport } from "../shared/evaluate";
import { flattenJsonFields, type JsonFieldSuggestion } from "../shared/formula";
import {
  computePendingReloadReasons,
  toPublicStrategy,
  type UsageStrategy,
} from "../shared/schema";
import { getRegisteredSnapshot, isFeatureActive } from "./activation";
import { fetchStrategyData, type FetchLike } from "./fetcher";
import { StrategyStore } from "./store";

const MAX_RAW_PREVIEW_CHARS = 8000;

function truncatePreview(text: string): string {
  if (text.length <= MAX_RAW_PREVIEW_CHARS) return text;
  return `${text.slice(0, MAX_RAW_PREVIEW_CHARS)}\n…（响应过长，已截断）`;
}

function prettyJsonPreview(value: unknown, fallback: string): string {
  try {
    return truncatePreview(JSON.stringify(value, null, 2));
  } catch {
    return truncatePreview(fallback);
  }
}

export interface SettingsRpcOptions {
  store?: StrategyStore;
  fetchImpl?: FetchLike;
  now?: () => number;
}

export function registerSettingsHandlers(
  server: PluginServerContext,
  options: SettingsRpcOptions = {},
): () => void {
  const store = options.store ?? new StrategyStore();
  const now = options.now ?? Date.now;
  let closed = false;

  function ensureOpen(): void {
    if (closed) throw new Error("插件配置服务已停止。");
  }

  function buildState(strategies: readonly UsageStrategy[]): StrategiesStateOutput {
    const registered = [...getRegisteredSnapshot()];
    const pendingReasons = computePendingReloadReasons(strategies, registered);
    return {
      strategies: strategies.map(toPublicStrategy),
      registered,
      pendingReload: pendingReasons.length > 0,
      pendingReasons,
      featureActive: isFeatureActive(),
      storePath: store.filePath,
    };
  }

  server.handle(listStrategiesRpc, async () => {
    ensureOpen();
    const strategies = await store.list();
    return buildState(strategies);
  });

  server.handle(saveStrategyRpc, async ({ previousId, strategy }) => {
    ensureOpen();
    const strategies = await store.save(strategy, previousId);
    return buildState(strategies);
  });

  server.handle(deleteStrategyRpc, async ({ id }) => {
    ensureOpen();
    const strategies = await store.delete(id);
    return buildState(strategies);
  });

  server.handle(toggleStrategyRpc, async ({ id, enabled }) => {
    ensureOpen();
    const strategies = await store.toggle(id, enabled);
    return buildState(strategies);
  });

  server.handle(reorderStrategiesRpc, async ({ ids }) => {
    ensureOpen();
    const strategies = await store.reorder(ids);
    return buildState(strategies);
  });

  server.handle(importStrategiesRpc, async ({ strategies: templates }) => {
    ensureOpen();
    const { strategies, importedCount } = await store.importTemplates(templates);
    return {
      ...buildState(strategies),
      importedCount,
    };
  });

  server.handle(testStrategyRpc, async ({ existingId, strategy, mockJson, mockJson2 }) => {
    ensureOpen();
    const nowMs = now();

    if (mockJson !== undefined && mockJson.trim().length > 0) {
      let parsed1: unknown;
      let parsed2: unknown;
      try {
        parsed1 = JSON.parse(mockJson);
      } catch (error) {
        return {
          ok: false,
          mode: "mock" as const,
          httpStatus: null,
          latencyMs: 0,
          rawPreview: truncatePreview(mockJson),
          rawPreview2: null,
          fields: [],
          report: null,
          accountLabel: null,
          diagnostics: [],
          error: `主样例 JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
        };
      }
      if (mockJson2 !== undefined && mockJson2.trim().length > 0) {
        try {
          parsed2 = JSON.parse(mockJson2);
        } catch (error) {
          return {
            ok: false,
            mode: "mock" as const,
            httpStatus: null,
            latencyMs: 0,
            rawPreview: prettyJsonPreview(parsed1, mockJson),
            rawPreview2: truncatePreview(mockJson2),
            fields: flattenJsonFields(parsed1),
            report: null,
            accountLabel: null,
            diagnostics: [],
            error: `附加样例 JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
          };
        }
      }
      const fields: JsonFieldSuggestion[] = [
        ...flattenJsonFields(parsed1),
        ...(parsed2 !== undefined ? flattenJsonFields(parsed2, { prefix: "res2" }) : []),
      ];
      const evaluated = evaluateStrategyReport(strategy, {
        res: parsed1,
        res2: parsed2,
        headers: {},
        status: 200,
        nowMs,
      });
      return {
        ok: true,
        mode: "mock" as const,
        httpStatus: 200,
        latencyMs: 0,
        rawPreview: prettyJsonPreview(parsed1, mockJson),
        rawPreview2: parsed2 !== undefined ? prettyJsonPreview(parsed2, mockJson2 ?? "") : null,
        fields,
        report: evaluated.report,
        accountLabel: evaluated.accountLabel,
        diagnostics: evaluated.diagnostics,
        error: null,
      };
    }

    let resolvedApiKey = strategy.request.apiKey;
    if (strategy.keepExistingKey && !resolvedApiKey && existingId) {
      const existing = await store.get(existingId);
      if (existing) resolvedApiKey = existing.request.apiKey;
    }

    const fetched = await fetchStrategyData(
      {
        request: {
          ...strategy.request,
          apiKey: resolvedApiKey,
        },
      },
      { fetchImpl: options.fetchImpl, nowMs },
    );

    if (!fetched.ok) {
      return {
        ok: false,
        mode: "live" as const,
        httpStatus: fetched.httpStatus,
        latencyMs: fetched.latencyMs,
        rawPreview: null,
        rawPreview2: null,
        fields: [],
        report: null,
        accountLabel: null,
        diagnostics: [],
        error: fetched.error,
      };
    }

    const fields: JsonFieldSuggestion[] = [
      ...flattenJsonFields(fetched.res),
      ...(fetched.res2 !== undefined ? flattenJsonFields(fetched.res2, { prefix: "res2" }) : []),
    ];
    const evaluated = evaluateStrategyReport(strategy, {
      res: fetched.res,
      res2: fetched.res2,
      headers: fetched.headers,
      status: fetched.httpStatus,
      nowMs,
    });

    return {
      ok: true,
      mode: "live" as const,
      httpStatus: fetched.httpStatus,
      latencyMs: fetched.latencyMs,
      rawPreview: prettyJsonPreview(fetched.res, fetched.rawText),
      rawPreview2:
        fetched.res2 !== undefined
          ? prettyJsonPreview(fetched.res2, fetched.rawText2 ?? "")
          : null,
      fields,
      report: evaluated.report,
      accountLabel: evaluated.accountLabel,
      diagnostics: evaluated.diagnostics,
      error: null,
    };
  });

  return () => {
    closed = true;
  };
}

export default function contributeSettings(server: PluginServerContext) {
  return registerSettingsHandlers(server);
}
