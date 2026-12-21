import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { defaultPreferences } from "../shared/settings";
import { FullSearchService } from "./indexer";
import { getSharedSettings, mountRuntime } from "./runtime";

export interface ServerStartOptions {
  paseo?: PaseoApi | null;
  dbPath?: string;
  hookDebounceMs?: number;
  initialMigrationBudgetMs?: number;
  migrationBatchBudgetMs?: number;
  migrationMaxRows?: number;
  migrationYieldMs?: number;
}

export function startFullSearchServer(server: PluginServerContext, options: ServerStartOptions = {}) {
  let stopped = false;
  const cleanups: Array<() => void> = [];

  const service = new FullSearchService({
    paseo: options.paseo ?? null,
    dbPath: options.dbPath,
    maxToolOutputChars: defaultPreferences.maxToolOutputChars,
    hookDebounceMs: options.hookDebounceMs,
    initialMigrationBudgetMs: options.initialMigrationBudgetMs,
    migrationBatchBudgetMs: options.migrationBatchBudgetMs,
    migrationMaxRows: options.migrationMaxRows,
    migrationYieldMs: options.migrationYieldMs,
    autoStartMigration: false,
  });
  const unmountRuntime = mountRuntime(service);

  const rollbackCleanups = () => {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      try {
        cleanups[i]?.();
      } catch {
        // Continue tearing down remaining registrations
      }
    }
    cleanups.length = 0;
  };

  try {
    const settingsHandle = getSharedSettings();
    if (settingsHandle) {
      cleanups.push(
        settingsHandle.subscribe((state) => {
          if (stopped) return;
          if (state.status === "ready") {
            service.setMaxToolOutputChars(state.values.maxToolOutputChars);
          }
        }),
      );
      void settingsHandle
        .read()
        .then((state) => {
          if (stopped) return;
          if (state.status === "ready") {
            service.setMaxToolOutputChars(state.values.maxToolOutputChars);
          }
        })
        .catch(() => {});
    }

    cleanups.push(
      server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
        if (stopped) return;
        service.attachPaseo(paseo);
        service.scheduleAgentRefresh(agent.id);
      }),
    );
    cleanups.push(
      server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
        if (stopped) return;
        service.attachPaseo(paseo);
        service.scheduleAgentRefresh(agent.id);
      }),
    );
    cleanups.push(
      server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
        if (stopped) return;
        service.attachPaseo(paseo);
        service.scheduleAgentRefresh(agent.id);
      }),
    );
    cleanups.push(
      server.addHook("agent.close.after", async ({ agent }, { paseo }) => {
        if (stopped) return;
        service.attachPaseo(paseo);
        service.scheduleAgentRefresh(agent.id);
      }),
    );
    cleanups.push(
      server.addHook("workspace.create.after", async (_payload, { paseo }) => {
        if (stopped) return;
        service.attachPaseo(paseo);
        service.scheduleMetadataRefresh();
      }),
    );
    cleanups.push(
      server.addHook("workspace.archive.after", async (_payload, { paseo }) => {
        if (stopped) return;
        service.attachPaseo(paseo);
        service.scheduleMetadataRefresh();
      }),
    );
  } catch (error) {
    stopped = true;
    rollbackCleanups();
    unmountRuntime();
    throw error;
  }

  // Only start background migration/sync after all runtime registrations have succeeded.
  service.startBackgroundMigration();
  if (options.paseo) {
    void service.startSync("incremental").catch(() => {});
  }

  return () => {
    if (stopped) return;
    stopped = true;
    rollbackCleanups();
    unmountRuntime();
  };
}

export default function contribute(server: PluginServerContext) {
  return startFullSearchServer(server);
}
