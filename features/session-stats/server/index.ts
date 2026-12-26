import type { PluginServerContext, PluginSettingsState } from "@getpaseo/plugin/server";
import type { preferencesSchema } from "../shared/settings";
import { getSharedSettings, mountRuntime, type SharedSessionStatsSettings } from "./runtime";
import { SessionStatsService, type SessionStatsServiceOptions } from "./service";

export interface StartSessionStatsOptions extends SessionStatsServiceOptions {
  /** Test seam: explicit settings handle override when running without `server/settings.ts`. */
  settingsHandle?: SharedSessionStatsSettings | null;
}

export function startSessionStatsServer(server: PluginServerContext, options: StartSessionStatsOptions = {}) {
  let stopped = false;
  const settingsHandle = options.settingsHandle !== undefined ? options.settingsHandle : getSharedSettings();
  const service = new SessionStatsService({
    ...options,
    // When backed by host settings, hold local enrichment unconfirmed until initial read/subscribe settles.
    ...(settingsHandle && options.enrichmentConfigConfirmed === undefined
      ? { enrichmentConfigConfirmed: false }
      : {}),
  });
  const unmount = mountRuntime(service);
  const cleanups: Array<() => void> = [];

  const applySettingsState = (state: PluginSettingsState<typeof preferencesSchema>) => {
    if (stopped || service.isDisposed()) return;
    if (state.status === "ready") {
      service.updateEnrichmentConfig(
        {
          enableLocalEnrichment: state.values.enableLocalEnrichment,
          antigravityDataDir: state.values.antigravityDataDir,
        },
        true,
      );
    } else {
      service.updateEnrichmentConfig(
        {
          enableLocalEnrichment: false,
          antigravityDataDir: "",
        },
        false,
      );
    }
  };

  try {
    if (settingsHandle) {
      // Subscribe FIRST with a monotonic event guard so an older async `read()` can NEVER overwrite a newer `subscribe()` update!
      let receivedSubscriptionEvent = false;
      const unsubSettings = settingsHandle.subscribe((state) => {
        receivedSubscriptionEvent = true;
        applySettingsState(state);
      });
      cleanups.push(() => {
        void unsubSettings();
      });
      void settingsHandle
        .read()
        .then((state) => {
          if (stopped || receivedSubscriptionEvent) return;
          applySettingsState(state);
        })
        .catch(() => {
          if (stopped || receivedSubscriptionEvent) return;
          service.updateEnrichmentConfig({ enableLocalEnrichment: false, antigravityDataDir: "" }, false);
        });
    }

    // Deliberately omit `agent.open.before` so plugin reloads never trigger active agents to reopen.
    cleanups.push(
      server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
        if (stopped) return;
        service.onHookAgentCreated(agent, paseo);
      }),
    );
    cleanups.push(
      server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
        if (stopped) return;
        service.onHookTurnBefore(agent, turnId, paseo);
      }),
    );
    cleanups.push(
      server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
        if (stopped) return;
        service.onHookTurnAfter(agent, turnId, outcome.kind, paseo);
      }),
    );
    cleanups.push(
      server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
        if (stopped) return;
        service.onHookPermissionBefore(agent, request.id, paseo);
      }),
    );
    cleanups.push(
      server.addHook("agent.permission.after", async ({ agent, requestId }, { paseo }) => {
        if (stopped) return;
        service.onHookPermissionAfter(agent, requestId, paseo);
      }),
    );
    cleanups.push(
      server.addHook("agent.close.after", async ({ agent }, { paseo }) => {
        if (stopped) return;
        service.onHookAgentClosed(agent, paseo);
      }),
    );
    cleanups.push(
      server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
        if (stopped) return;
        service.onHookAgentArchived(agent, paseo);
      }),
    );
  } catch (error) {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      cleanups[i]?.();
    }
    void unmount();
    throw error;
  }

  return async () => {
    if (stopped) return;
    stopped = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        cleanups[i]?.();
      } catch {
        // Continue releasing remaining hooks
      }
    }
    await unmount();
  };
}

export default function contribute(server: PluginServerContext) {
  return startSessionStatsServer(server);
}
