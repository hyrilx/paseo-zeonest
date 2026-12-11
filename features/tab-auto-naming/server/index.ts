import type { PluginServerContext } from "@getpaseo/plugin/server";
import { activateFeature, assertFeatureActive, isTokenActive } from "./activation";
import { createSettingsScopeService, setActiveBusinessService } from "./runtime";

export default function contribute(server: PluginServerContext) {
  const releaseToken = activateFeature();
  const token = assertFeatureActive();
  const service = createSettingsScopeService();
  const releaseService = setActiveBusinessService(service);
  const cleanups: Array<() => void> = [];

  try {
    cleanups.push(
      server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
        if (!isTokenActive(token)) return;
        await service.handleAgentCreated(agent, paseo);
      }),
    );

    cleanups.push(
      server.addHook("agent.turn.before", async (payload, { paseo }) => {
        if (!isTokenActive(token)) return;
        await service.handleTurnEvent("turn_before", payload, paseo, () => isTokenActive(token));
      }),
    );

    cleanups.push(
      server.addHook("agent.turn.after", async (payload, { paseo }) => {
        if (!isTokenActive(token)) return;
        await service.handleTurnEvent("turn_after", payload, paseo, () => isTokenActive(token));
      }),
    );
  } catch (error) {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      cleanups[i]?.();
    }
    releaseService();
    releaseToken();
    throw error;
  }

  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      cleanups[i]?.();
    }
    releaseService();
    releaseToken();
  };
}
