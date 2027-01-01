import type { PluginServerContext } from "@getpaseo/plugin/server";
import { defaultCockpitPreferences, type CockpitPreferences } from "../shared/settings";
import { activateFeature, isGenerationCurrent } from "./activation";
import {
  getSharedSettingsHandle,
  resolveCockpitDataDir,
  setActiveCockpitService,
} from "./runtime";
import { CockpitService } from "./service";

export default function contribute(server: PluginServerContext) {
  const cleanups: Array<() => void | Promise<void>> = [];
  let currentPrefs: CockpitPreferences = defaultCockpitPreferences;
  let settingsSeq = 0;

  const deactivate = activateFeature();
  cleanups.push(deactivate);

  const service = new CockpitService({
    dataDir: resolveCockpitDataDir(),
    getPreferences: () => currentPrefs,
    notify: (input) => server.notifications.send(input),
  });

  setActiveCockpitService(service);
  cleanups.push(async () => {
    if (service) {
      setActiveCockpitService(null);
      await service.dispose();
    }
  });

  try {
    const settingsHandle = getSharedSettingsHandle();
    if (settingsHandle) {
      // Subscribe BEFORE initial read() with monotonic sequence to prevent stale read clobbering newer subscribe!
      const unsubSettings = settingsHandle.subscribe((state) => {
        settingsSeq += 1;
        if (state.status === "ready") {
          currentPrefs = state.values;
          service.onPreferencesUpdated(currentPrefs);
        }
      });
      cleanups.push(unsubSettings);

      const readSeq = settingsSeq;
      void settingsHandle
        .read()
        .then((state) => {
          if (readSeq !== settingsSeq) return;
          if (state.status === "ready") {
            currentPrefs = state.values;
            service.onPreferencesUpdated(currentPrefs);
          }
        })
        .catch(() => {});
    }

    cleanups.push(
      server.addHook("agent.create.after", async (payload, context) => {
        service.bindPaseo(context.paseo);
        await service.handleAgentCreated(payload);
      }),
    );

    cleanups.push(
      server.addHook("agent.turn.before", async (payload, context) => {
        service.bindPaseo(context.paseo);
        await service.handleTurnBefore(payload);
      }),
    );

    cleanups.push(
      server.addHook("agent.turn.after", async (payload, context) => {
        service.bindPaseo(context.paseo);
        await service.handleTurnAfter(payload);
      }),
    );

    cleanups.push(
      server.addHook("agent.permission.before", async (payload, context) => {
        service.bindPaseo(context.paseo);
        await service.handlePermissionBefore(payload);
      }),
    );

    cleanups.push(
      server.addHook("agent.permission.after", async (payload, context) => {
        service.bindPaseo(context.paseo);
        await service.handlePermissionAfter(payload);
      }),
    );

    cleanups.push(
      server.addHook("agent.close.after", async (payload, context) => {
        service.bindPaseo(context.paseo);
        await service.handleAgentClosed(payload);
      }),
    );

    cleanups.push(
      server.addHook("agent.archive.after", async (payload, context) => {
        service.bindPaseo(context.paseo);
        await service.handleAgentArchived(payload);
      }),
    );

    // Non-blocking async load of persisted state ledger
    void service.start().catch(() => {});
  } catch (error) {
    // Atomic reverse rollback on partial registration failure
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        void cleanups[i]!();
      } catch {
        // continue rollback
      }
    }
    throw error;
  }

  let cleaned = false;
  return async () => {
    if (cleaned) return;
    cleaned = true;
    const errors: unknown[] = [];
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        await cleanups[i]!();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Cockpit server cleanup failed");
  };
}

export { isGenerationCurrent };
