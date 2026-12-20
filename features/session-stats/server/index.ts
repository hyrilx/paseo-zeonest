import type { PluginServerContext } from "@getpaseo/plugin/server";
import { mountRuntime } from "./runtime";
import { SessionStatsService, type SessionStatsServiceOptions } from "./service";

export function startSessionStatsServer(server: PluginServerContext, options: SessionStatsServiceOptions = {}) {
  let stopped = false;
  const service = new SessionStatsService(options);
  const unmount = mountRuntime(service);
  const cleanups: Array<() => void> = [];

  try {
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
        service.onHookAgentEnded(agent, paseo);
      }),
    );
    cleanups.push(
      server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
        if (stopped) return;
        service.onHookAgentEnded(agent, paseo);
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
