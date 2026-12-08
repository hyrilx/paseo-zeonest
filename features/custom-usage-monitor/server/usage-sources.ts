import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  hashAccountKey,
  unavailable,
  type UsageAccount,
  type UsageReport,
  type UsageScope,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import { evaluateStrategyReport } from "../shared/evaluate";
import { usageIconPath } from "../shared/icons";
import {
  usageSourceIdForStrategy,
  type RegisteredSourceSnapshot,
  type UsageStrategy,
} from "../shared/schema";
import { isFeatureActive, setRegisteredSnapshot } from "./activation";
import { fetchStrategyData, type FetchLike } from "./fetcher";
import { readStrategiesSync, StrategyStore } from "./store";

const usageInputSchema = z
  .object({
    strategyId: z.string().min(1),
  })
  .strict();

function hostFallbackLabel(endpoint: string): string | undefined {
  try {
    return new URL(endpoint).host || undefined;
  } catch {
    return undefined;
  }
}

export interface RegisterUsageSourcesOptions {
  store?: StrategyStore;
  initialStrategies?: readonly UsageStrategy[];
  isActive?: () => boolean;
  fetchImpl?: FetchLike;
  now?: () => number;
}

export function registerCustomUsageSources(
  server: PluginServerContext,
  options: RegisterUsageSourcesOptions = {},
): () => void {
  const store = options.store ?? new StrategyStore();
  const isActive = options.isActive ?? isFeatureActive;
  const now = options.now ?? Date.now;
  const initialStrategies = options.initialStrategies ?? readStrategiesSync(store.filePath);
  const dynamicAccountLabels = new Map<string, string>();
  const snapshots: RegisteredSourceSnapshot[] = [];

  for (const initial of initialStrategies) {
    const sourceId = usageSourceIdForStrategy(initial.id);
    snapshots.push({
      id: initial.id,
      sourceId,
      name: initial.name,
      icon: initial.icon,
      refresh: initial.refresh,
    });

    server.registerUsageSource({
      id: sourceId,
      label: initial.name,
      icon: usageIconPath(initial.icon),
      refresh: initial.refresh,
      input: usageInputSchema,
      discover: async (scope: UsageScope): Promise<UsageAccount[]> => {
        if (!isActive() || scope.kind !== "global") return [];
        const latest = await store.get(initial.id);
        if (!latest || !latest.enabled) return [];
        const staticLabel =
          latest.accountLabel.trim() && !latest.accountLabel.trim().startsWith("=")
            ? latest.accountLabel.trim()
            : undefined;
        const label =
          staticLabel ?? dynamicAccountLabels.get(latest.id) ?? hostFallbackLabel(latest.request.endpoint);
        return [
          {
            key: hashAccountKey(`zeonest-custom-usage:${latest.id}`),
            ...(label ? { label } : {}),
            input: { strategyId: latest.id },
          },
        ];
      },
      fetch: async (rawInput: unknown): Promise<UsageReport> => {
        if (!isActive()) {
          return unavailable({ kind: "no_quota", detail: "自定义用量监控功能未启用" });
        }
        const { strategyId } = usageInputSchema.parse(rawInput);
        const latest = await store.get(strategyId);
        if (!latest) {
          return unavailable({ kind: "no_quota", detail: "该用量监控策略已删除，请重载插件清理。" });
        }
        if (!latest.enabled) {
          return unavailable({ kind: "no_quota", detail: "该用量监控策略已停用。" });
        }

        const nowMs = now();
        const fetched = await fetchStrategyData(latest, {
          fetchImpl: options.fetchImpl,
          nowMs,
        });

        if (!fetched.ok) {
          if (fetched.kind === "rejected" && fetched.httpStatus) {
            return unavailable({ kind: "rejected", status: fetched.httpStatus });
          }
          return {
            status: "error",
            error: fetched.error,
            ...(fetched.retryAt ? { retryAt: fetched.retryAt } : {}),
          };
        }

        const evaluated = evaluateStrategyReport(latest, {
          res: fetched.res,
          res2: fetched.res2,
          headers: fetched.headers,
          status: fetched.httpStatus,
          nowMs,
        });

        if (evaluated.accountLabel) {
          dynamicAccountLabels.set(latest.id, evaluated.accountLabel);
        }

        if (
          evaluated.report.windows.length === 0 &&
          (!evaluated.report.balances || evaluated.report.balances.length === 0) &&
          (!evaluated.report.details || evaluated.report.details.length === 0)
        ) {
          return unavailable({
            kind: "no_quota",
            detail:
              evaluated.diagnostics[0] ??
              "策略未配置任何窗口、余额或明细指标，请在配置面板中添加。",
          });
        }

        return evaluated.report;
      },
    });
  }

  const releaseSnapshot = setRegisteredSnapshot(snapshots);
  return () => {
    dynamicAccountLabels.clear();
    releaseSnapshot();
  };
}
