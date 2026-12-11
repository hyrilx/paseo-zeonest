import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { defaultPreferences } from "../shared/settings";
import { FullSearchService } from "./indexer";
import { getSharedSettings, mountRuntime } from "./runtime";

export interface ServerStartOptions {
  paseo?: PaseoApi | null;
  dbPath?: string;
  hookDebounceMs?: number;
}

export function startFullSearchServer(server: PluginServerContext, options: ServerStartOptions = {}) {
  let stopped = false;
  const cleanups: Array<() => void> = [];

  const service = new FullSearchService({
    paseo: options.paseo ?? null,
    dbPath: options.dbPath,
    maxToolOutputChars: defaultPreferences.maxToolOutputChars,
    hookDebounceMs: options.hookDebounceMs,
  });
  const unmountRuntime = mountRuntime(service);

  const settingsHandle = getSharedSettings();
  if (settingsHandle) {
    void settingsHandle
      .read()
      .then((state) => {
        if (stopped) return;
        if (state.status === "ready") {
          service.setMaxToolOutputChars(state.values.maxToolOutputChars);
        }
      })
      .catch(() => {});

    cleanups.push(
      settingsHandle.subscribe((state) => {
        if (stopped) return;
        if (state.status === "ready") {
          service.setMaxToolOutputChars(state.values.maxToolOutputChars);
        }
      }),
    );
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

  if (options.paseo) {
    void service.startSync("incremental").catch(() => {});
  }

  return () => {
    if (stopped) return;
    stopped = true;
    for (const cleanup of cleanups.reverse()) {
      try {
        cleanup();
      } catch {
        // Continue tearing down remaining registrations
      }
    }
    unmountRuntime();
  };
}

export default function contribute(server: PluginServerContext) {
  return startFullSearchServer(server);
}
