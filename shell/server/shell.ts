import type { PluginServerContext, PluginServerContribution } from "@getpaseo/plugin/server";
import type { FeatureMetadata } from "../shared/catalog";
import { createLifetime, errorMessage } from "../shared/lifetime";
import { enabledFeatureIds } from "../shared/selection";
import { runtimeRpc } from "../shared/runtime";
import { reloadRpc } from "../shared/reload";
import { createPluginReloader } from "./reload";
import { shellSettings } from "../shared/settings";

type FeatureContributionMap =
  | Readonly<Record<string, PluginServerContribution>>
  | readonly PluginServerContribution[];

function toEntries(contributions: FeatureContributionMap): Array<[string, PluginServerContribution]> {
  if (Array.isArray(contributions)) {
    return contributions.map((contribute, index) => [`#${index}`, contribute]);
  }
  return Object.entries(contributions);
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

export function contributeShell(
  server: PluginServerContext,
  featureCatalog: readonly FeatureMetadata[],
  featureContributions: Readonly<Record<string, PluginServerContribution>>,
  featureSettingsContributions: FeatureContributionMap,
  featureRpcContributions: FeatureContributionMap = {},
) {
  const lifetime = createLifetime();
  const reloader = createPluginReloader();
  server.handle(reloadRpc, () => reloader.reload());
  const settings = server.registerSettings(shellSettings);
  const featureErrors: Record<string, string> = {};
  let snapshot: {
    enabledIds: string[];
    error: string | null;
    featureErrors: Record<string, string>;
  } = { enabledIds: [], error: null, featureErrors: {} };

  function recordFeatureError(id: string, phase: string, error: unknown) {
    const message = errorMessage(error);
    featureErrors[id] = featureErrors[id] ? `${featureErrors[id]}；${message}` : message;
    console.error(`[zeonest] Feature "${id}" failed during ${phase}`, error);
  }

  // The host snapshots RPC names when this synchronous entry returns.
  // Declarations stay present; each feature guards its own disabled behavior.
  // Isolate per-feature registration errors so one broken feature cannot break the shell or healthy features.
  for (const [id, contribute] of toEntries(featureSettingsContributions)) {
    try {
      lifetime.add(contribute(server));
    } catch (error) {
      recordFeatureError(id, "settings registration", error);
    }
  }
  for (const [id, contribute] of toEntries(featureRpcContributions)) {
    try {
      lifetime.add(contribute(server));
    } catch (error) {
      recordFeatureError(id, "RPC registration", error);
    }
  }

  // Entries must return cleanup synchronously. Defer host-backed reads, not the entry.
  // Yield before and between enabled feature startups so Paseo's post-contribute async steps
  // (e.g. UsageSource SVG icon loading before `ready`) and teardown signals can interleave cleanly.
  const ready = settings.read().then(async (state) => {
    if (lifetime.closed) return;
    if (state.status !== "ready") throw new Error(state.error);
    await yieldToEventLoop();
    if (lifetime.closed) return;
    const enabledIds = enabledFeatureIds(featureCatalog, state.values.enabled);
    const startedIds: string[] = [];
    for (const id of enabledIds) {
      if (lifetime.closed) return;
      if (featureErrors[id]) continue;
      const contribute = featureContributions[id];
      if (!contribute) {
        startedIds.push(id);
        continue;
      }
      let featureCleanup: ReturnType<PluginServerContribution> | undefined;
      // Reserve this feature's reverse-order cleanup slot before invoking contribute(server)
      // so synchronous reentrant teardown still serializes and aggregates its cleanup.
      lifetime.add(async () => {
        if (featureCleanup) await featureCleanup();
      });
      try {
        featureCleanup = contribute(server);
      } catch (error) {
        recordFeatureError(id, "server startup", error);
        await yieldToEventLoop();
        continue;
      }
      if (lifetime.closed) return;
      startedIds.push(id);
      await yieldToEventLoop();
    }
    if (lifetime.closed) return;
    snapshot = { enabledIds: startedIds, error: null, featureErrors: { ...featureErrors } };
  }).catch((error: unknown) => {
    snapshot = { enabledIds: [], error: errorMessage(error), featureErrors: { ...featureErrors } };
    console.error("[zeonest] Startup failed; reload the plugin after fixing the error", error);
  });

  server.handle(runtimeRpc, async () => {
    await ready;
    return snapshot;
  });

  return async () => {
    // Mark closed before awaiting the read so delayed startup cannot resurrect features.
    reloader.dispose();
    await Promise.all([ready, lifetime.dispose()]);
  };
}
