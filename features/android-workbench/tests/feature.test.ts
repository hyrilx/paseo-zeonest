import assert from "node:assert/strict";
import test from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  getStateRpc,
  listDevicesRpc,
  logcatSubscription,
  mirrorSubscription,
  probeToolsRpc,
} from "../shared/contracts";
import { DEFAULT_PREFERENCES } from "../shared/settings";
import { activateService } from "../server/activation";
import contributeServer from "../server/index";
import contributeRpc from "../server/rpc";
import contributeSettings from "../server/settings";
import { AndroidWorkbenchService } from "../server/service";

function createMockServer() {
  const handlers = new Map<string, (input: unknown, ctx: unknown) => unknown>();
  const settingsRegistered: string[] = [];
  const server = {
    registerSettings(def: { id: string }) {
      settingsRegistered.push(def.id);
      return {
        async read() {
          return { status: "ready" as const, revision: "1", values: { ...DEFAULT_PREFERENCES } };
        },
        subscribe() {
          return () => {};
        },
      };
    },
    handle(contract: { name: string }, handler: (input: unknown, ctx: unknown) => unknown) {
      handlers.set(contract.name, handler);
    },
  } as unknown as PluginServerContext;
  return { server, handlers, settingsRegistered };
}

test("server/rpc.ts synchronously registers contracts and guards disabled / stopped / post-cleanup calls", async () => {
  const { server, handlers, settingsRegistered } = createMockServer();

  const stopSettings = contributeSettings(server);
  const stopRpc = contributeRpc(server);

  assert.deepEqual(settingsRegistered, ["android-workbench-preferences"]);
  assert.ok(handlers.has(probeToolsRpc.name));
  assert.ok(handlers.has(listDevicesRpc.name));
  assert.ok(handlers.has(getStateRpc.name));
  assert.ok(handlers.has(logcatSubscription.name));
  assert.ok(handlers.has(mirrorSubscription.name));

  // Settings probe RPC works even while feature is disabled
  const probeHandler = handlers.get(probeToolsRpc.name)!;
  const probeResult = await probeHandler({ adbPath: "/nonexistent/adb" }, {});
  assert.ok(probeResult && typeof probeResult === "object");

  // Business RPCs and subscriptions reject while disabled
  const getStateHandler = handlers.get(getStateRpc.name)!;
  await assert.rejects(() => Promise.resolve(getStateHandler({}, {})), /未启用/u);

  const logcatHandler = handlers.get(logcatSubscription.name)!;
  const abortCtrl = new AbortController();
  assert.throws(
    () => logcatHandler({ serial: "emulator-5554" }, { signal: abortCtrl.signal, push: async () => {} }),
    /未启用/u,
  );

  // Activate service via server/index.ts -> RPC succeeds
  const stopServer = contributeServer(server);
  const state = (await getStateHandler({}, {})) as { version: number };
  assert.equal(state.version, 1);

  // Deactivate service -> RPC rejects again
  stopServer();
  await assert.rejects(() => Promise.resolve(getStateHandler({}, {})), /未启用/u);

  // After rpc cleanup, even re-activating a service does not revive old rpc handler
  const svc = new AndroidWorkbenchService();
  const stopManual = activateService(svc);
  stopRpc();
  await assert.rejects(() => Promise.resolve(getStateHandler({}, {})), /已停止/u);

  stopManual();
  stopSettings();
});
