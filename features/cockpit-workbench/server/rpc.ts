import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  archiveAgentRpc,
  archiveWorkspaceRpc,
  autoReadReceiptRpc,
  broadcastMessageRpc,
  cancelBroadcastRpc,
  clearSummariesRpc,
  enrichAgentsRpc,
  generateSummaryRpc,
  getAgentBriefRpc,
  manageQueueRpc,
  markAllReadRpc,
  renameAgentRpc,
  respondPermissionRpc,
  sendMessageRpc,
  snapshotRpc,
  stopAgentRpc,
  stopBackgroundWorkRpc,
  updateReceiptRpc,
  watchCockpitSub,
} from "../shared/contracts";
import { assertFeatureActive, isGenerationCurrent } from "./activation";
import { getActiveCockpitService } from "./runtime";
import type { CockpitService } from "./service";

export default function contributeRpc(server: PluginServerContext) {
  let closed = false;
  const activeWatchCleanups = new Set<() => void>();

  const requireService = (): { service: CockpitService; gen: number } => {
    if (closed) {
      throw new Error("工作台：驾驶舱 未启用或已停止。");
    }
    const gen = assertFeatureActive();
    const service = getActiveCockpitService();
    if (!service) {
      throw new Error("工作台：驾驶舱 服务尚未就绪。");
    }
    return { service, gen };
  };

  const guardAfterAwait = (gen: number, service: CockpitService): void => {
    if (closed || !isGenerationCurrent(gen) || getActiveCockpitService() !== service) {
      throw new Error("工作台：驾驶舱 已停用或已重载。");
    }
  };

  server.handle(watchCockpitSub, (_input, context) => {
    const { service } = requireService();
    const releasePaseo = service.bindPersistentPaseo(context.paseo, context.signal);
    const unsub = service.subscribeWatch(context.push, context.signal);
    const wrapped = () => {
      activeWatchCleanups.delete(wrapped);
      unsub();
      releasePaseo();
    };
    activeWatchCleanups.add(wrapped);
    return wrapped;
  });

  server.handle(snapshotRpc, async (_input, context) => {
    const { service, gen } = requireService();
    const snap = await service.getSnapshotReady(context.paseo);
    guardAfterAwait(gen, service);
    return snap;
  });

  server.handle(enrichAgentsRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.enrichAgents(input.agentIds, context.paseo);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(updateReceiptRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.updateReceipt(input);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(autoReadReceiptRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.autoReadReceipt(input);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(markAllReadRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.markAllRead(input.agentIds);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(getAgentBriefRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.getAgentBrief(input.agentId, Boolean(input.forceRefresh), context.paseo);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(respondPermissionRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.respondPermission(input, context.paseo);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(sendMessageRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.sendMessage(input, context.paseo);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(broadcastMessageRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.broadcastMessage(input, context.paseo);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(cancelBroadcastRpc, (input) => {
    const { service } = requireService();
    return { canceled: service.cancelBroadcast(input.broadcastId) };
  });

  server.handle(stopAgentRpc, async (input) => {
    const { service, gen } = requireService();
    const res = await service.stopAgent(input.agentId);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(renameAgentRpc, async (input) => {
    const { service, gen } = requireService();
    const res = await service.renameAgent(input.agentId, input.title);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(archiveAgentRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.archiveAgent(input.agentId, context.paseo);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(archiveWorkspaceRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.archiveWorkspace(input, context.paseo);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(manageQueueRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.manageQueue(input, context.paseo);
    // For edit recovery results (partial_requeue_failed / uncertain_state), return the recovery payload
    // transparently even if teardown started mid-recovery so recoveryItems are NEVER masked (P0-2/P0-R2-1)!
    if (
      input.action === "edit" &&
      (res.reason === "partial_requeue_failed" || res.reason === "uncertain_state")
    ) {
      return res;
    }
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(stopBackgroundWorkRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.stopBackgroundWork(input, context.paseo);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(generateSummaryRpc, async (input, context) => {
    const { service, gen } = requireService();
    service.discoverHostId(context.paseo);
    const res = await service.generateSummaryManual(input.agentId, context.paseo);
    guardAfterAwait(gen, service);
    return res;
  });

  server.handle(clearSummariesRpc, async () => {
    const { service, gen } = requireService();
    const res = await service.clearAllAiSummaries();
    guardAfterAwait(gen, service);
    return res;
  });

  return () => {
    closed = true;
    for (const cleanup of Array.from(activeWatchCleanups)) {
      try {
        cleanup();
      } catch {
        // ignore
      }
    }
    activeWatchCleanups.clear();
  };
}
