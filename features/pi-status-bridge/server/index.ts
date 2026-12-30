import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createBridge, type BridgeOptions } from "./bridge";
import { createPreload, observerEnvironment, providerNodeOptions } from "./preload";
import { runtime } from "./runtime";

export interface ServerContributionOptions {
  preload?: ReturnType<typeof createPreload>;
  bridgeOptions?: BridgeOptions;
}

export default function contribute(
  server: PluginServerContext,
  preloadOrOptions: ReturnType<typeof createPreload> | ServerContributionOptions = createPreload(),
) {
  const options: ServerContributionOptions =
    "prepare" in preloadOrOptions ? { preload: preloadOrOptions } : preloadOrOptions;
  const preload = options.preload ?? createPreload();

  // Captured from the latest agent.open.before hook context so startup timeout probes can verify host agent state.
  let latestPaseo: PaseoApi | undefined;
  let stopped = false;

  async function probeAgentAlive(agentId: string): Promise<boolean | null> {
    if (stopped || !latestPaseo?.agents?.ref) return null;
    try {
      const handle = latestPaseo.agents.ref(agentId);
      const result = await handle.refresh();
      if (result === null) return false;
      const current = handle.current();
      if (!current) return false;
      if (current.archivedAt || current.status === "closed" || current.status === "error") {
        return false;
      }
      return true;
    } catch {
      return null;
    }
  }

  const bridge = createBridge({
    probeAgentAlive,
    ...options.bridgeOptions,
  });

  const removers: (() => void)[] = [];
  try {
    removers.push(
      server.addHook("agent.open.before", async ({ request }, context) => {
        if (
          stopped ||
          context.signal.aborted ||
          request.provider !== "pi" ||
          request.purpose !== "interactive" ||
          request.background ||
          !request.workspaceId
        ) {
          return;
        }
        latestPaseo = context.paseo;
        try {
          // Preserve effective Node options: session hook env > provider env > daemon env.
          const fallback =
            request.env.NODE_OPTIONS === undefined
              ? providerNodeOptions((await context.paseo.config.get()).config.providers.pi?.env) ??
                process.env.NODE_OPTIONS
              : undefined;
          const path = await preload.prepare();
          if (stopped || context.signal.aborted) return;
          const channel = await bridge.open(request.agentId, request.workspaceId);
          if (stopped || context.signal.aborted) {
            bridge.remove(request.agentId);
            return;
          }
          // Paseo uses the returned request; mutations of its cloned hook input are discarded.
          return { ...request, env: observerEnvironment(path, channel, request.env, fallback) };
        } catch {
          bridge.remove(request.agentId);
          // Do not log config/env/token values. Failure is observational, never a launch veto.
          if (!stopped) {
            console.error(
              "[pi-status-bridge] Cannot inject status observer; Pi launch is unchanged. Check observer files and Node options.",
            );
          }
        }
      }),
    );

    removers.push(
      server.addHook("agent.close.after", async ({ agent }) => {
        bridge.remove(agent.id);
      }),
    );

    removers.push(
      server.addHook("agent.archive.after", async ({ agent }) => {
        bridge.remove(agent.id);
      }),
    );

    removers.push(runtime.activate(bridge, () => !stopped));
  } catch (error) {
    stopped = true;
    for (const remove of removers.reverse()) remove();
    void bridge.close();
    throw error;
  }

  return async () => {
    stopped = true;
    try {
      for (const remove of removers.reverse()) remove();
    } finally {
      latestPaseo = undefined;
      await bridge.close();
    }
  };
}
