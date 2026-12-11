import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  listBiliSessions,
  readBiliLogs,
  readBiliUpstreams,
  readDashboardOverview,
  resolveDashboard,
  testBiliUpstream,
} from "../shared/contracts";
import { preferencesSchema, type Preferences } from "../shared/settings";
import { activeController } from "./activation";
import { readPreferences } from "./configuration";
import { serviceManager } from "./managed-context";
import {
  loadLogsSnapshot,
  loadOverviewSnapshot,
  loadSessionsPage,
  loadUpstreamsSnapshot,
  resolveTarget,
  runUpstreamTest,
} from "./service";

async function safeReadPreferences(): Promise<Preferences> {
  try {
    return await readPreferences();
  } catch {
    return preferencesSchema.parse({});
  }
}

export default function contribute(server: PluginServerContext) {
  let closed = false;
  const current = () => {
    if (closed) throw new Error("Billion Context 已停止");
    return activeController();
  };

  async function requireRunningOrigin(controller: AbortController): Promise<string> {
    const status = await serviceManager().status();
    if (closed || controller.signal.aborted) throw new Error("Billion Context 已停止");
    if (status.phase !== "running" || !status.origin) {
      if (status.phase === "stopped") {
        throw new Error("托管 Bili 服务已手动停止，请先启动服务后再查看数据");
      }
      throw new Error(status.error || "托管 Bili 服务尚未运行，请检查服务状态后重试");
    }
    return status.origin;
  }

  server.handle(resolveDashboard, async (input, { paseo }) => {
    const controller = current();
    const preferences = await readPreferences();
    if (closed || controller.signal.aborted) throw new Error("Billion Context 已停止");
    const target = await serviceManager().ensure(preferences.biliCommand);
    if (closed || controller.signal.aborted) throw new Error("Billion Context 已停止");
    return resolveTarget(paseo, input, preferences, target.origin, controller.signal);
  });

  server.handle(readDashboardOverview, async (_, { paseo }) => {
    const controller = current();
    const origin = await requireRunningOrigin(controller);
    const preferences = await safeReadPreferences();
    if (closed || controller.signal.aborted) throw new Error("Billion Context 已停止");
    return loadOverviewSnapshot(paseo, origin, preferences, controller.signal);
  });

  server.handle(listBiliSessions, async (input, { paseo }) => {
    const controller = current();
    const origin = await requireRunningOrigin(controller);
    const preferences = await safeReadPreferences();
    if (closed || controller.signal.aborted) throw new Error("Billion Context 已停止");
    return loadSessionsPage(paseo, origin, preferences, input, controller.signal);
  });

  server.handle(readBiliUpstreams, async () => {
    const controller = current();
    const origin = await requireRunningOrigin(controller);
    return loadUpstreamsSnapshot(origin, controller.signal);
  });

  server.handle(testBiliUpstream, async () => {
    const controller = current();
    const origin = await requireRunningOrigin(controller);
    return runUpstreamTest(origin, controller.signal);
  });

  server.handle(readBiliLogs, async (input) => {
    const controller = current();
    const origin = await requireRunningOrigin(controller);
    return loadLogsSnapshot(origin, input, controller.signal);
  });

  return () => {
    closed = true;
  };
}
