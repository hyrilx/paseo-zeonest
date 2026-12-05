import assert from "node:assert/strict";
import test from "node:test";
import type { PluginNotificationSendInput, PluginServerContext } from "@getpaseo/plugin/server";
import { preferencesSchema } from "../shared/settings";
import {
  serviceAlertNotificationKey,
  serviceAlertNotificationKind,
  serviceControl,
  serviceStatus,
  serviceStatusSubscription,
  type ServiceStatus,
} from "../shared/managed-contracts";
import { fakeManager } from "./fixtures/managed";
import contribute from "../server/index";
import contributeSettings from "../server/settings";

function fixture(t: { after(fn: () => Promise<void>): void }, invalid = false) {
  const f = fakeManager(); const handlers = new Map<string, Function>(); const hooks = new Map<string, Function>();
  const sentNotifications: PluginNotificationSendInput[] = [];
  let notifyFailure: Error | undefined;
  const server = { registerSettings: () => ({ read: async () => invalid ? { status: "invalid", error: "invalid test preferences" } : { status: "ready", values: preferencesSchema.parse({ biliCommand: "/test/bili" }) } }),
    handle: (contract: { name: string }, fn: Function) => { handlers.set(contract.name, fn); },
    addHook: (name: string, fn: Function) => { hooks.set(name, fn); return () => { hooks.delete(name); }; },
    notifications: {
      send: async (input: PluginNotificationSendInput) => {
        sentNotifications.push(input);
        if (notifyFailure) throw notifyFailure;
        return { status: "sent" as const, notificationId: "n-" + sentNotifications.length };
      },
    },
  } as unknown as PluginServerContext;
  const stopSettings = contributeSettings(server, f.manager);
  let stop: (() => Promise<void>) | undefined;
  t.after(async () => { await stop?.(); await stopSettings(); });
  const request = { provider: "pi", purpose: "interactive", agentId: "agent", workspaceId: "w", cwd: "/test", reason: "create", env: { KEEP: "yes", BILI_PI_INLINE: "1", BILLION_CONTEXT_ATTACH: "http://stale:1" } };
  const context = { signal: new AbortController().signal };
  return {
    ...f,
    handlers,
    hooks,
    server,
    request,
    context,
    sentNotifications,
    failNotify(error?: Error) { notifyFailure = error; },
    stopSettings,
    start() { stop = contribute(server); return stop; },
  };
}
test("settings declare service controls and status subscription synchronously without starting a process while disabled", async (t) => {
  const f = fixture(t); assert.deepEqual([...f.handlers.keys()].sort(), [serviceStatus.name, serviceStatusSubscription.name, serviceControl.name].sort());
  assert.deepEqual(f.calls, []); assert.equal((await f.handlers.get(serviceStatus.name)!({})).enabled, false);
});
test("status subscription works while disabled, pushes initial and live updates, and cleans up on abort", async (t) => {
  const f = fixture(t);
  const controller = new AbortController();
  const pushed: ServiceStatus[] = [];
  const subPromise = f.handlers.get(serviceStatusSubscription.name)!({}, {
    signal: controller.signal,
    push: async (event: ServiceStatus) => { pushed.push(event); },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0]!.enabled, false);
  assert.equal(pushed[0]!.revision, "r1");
  assert.equal(f.listeners.size, 1);
  f.emit({ revision: "r2", phase: "stopped", desired: "stopped" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(pushed.length, 2);
  assert.equal(pushed[1]!.phase, "stopped");
  assert.equal(pushed[1]!.revision, "r2");
  controller.abort();
  await subPromise;
  assert.equal(f.listeners.size, 0);
  f.emit({ revision: "r3", phase: "error" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(pushed.length, 2);
});
test("status subscription rejects initial status errors and refuses calls after settings cleanup", async (t) => {
  const f = fixture(t);
  f.failStatus(new Error("corrupt service.json"));
  const controller = new AbortController();
  await assert.rejects(
    f.handlers.get(serviceStatusSubscription.name)!({}, {
      signal: controller.signal,
      push: async () => {},
    }),
    /corrupt service\.json/,
  );
  assert.equal(f.listeners.size, 0);
  f.failStatus(undefined);
  await f.stopSettings();
  assert.throws(
    () => f.handlers.get(serviceStatusSubscription.name)!({}, { signal: new AbortController().signal, push: async () => {} }),
    /已停止/,
  );
});
test("status subscription ignores already-aborted signals and closes cleanly on settings teardown", async (t) => {
  const f = fixture(t);
  const aborted = new AbortController();
  aborted.abort();
  const ret = f.handlers.get(serviceStatusSubscription.name)!({}, { signal: aborted.signal, push: async () => { assert.fail("aborted must not push"); } });
  assert.equal(ret, undefined);
  assert.equal(f.listeners.size, 0);
  const live = new AbortController();
  const pushed: ServiceStatus[] = [];
  const subPromise = f.handlers.get(serviceStatusSubscription.name)!({}, {
    signal: live.signal,
    push: async (event: ServiceStatus) => { pushed.push(event); },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(pushed.length, 1);
  assert.equal(f.listeners.size, 1);
  await f.stopSettings();
  await subPromise;
  assert.equal(f.listeners.size, 0);
});
test("enabled service sends native alert notifications with dedup key/data and isolates send failures", async (t) => {
  const f = fixture(t);
  const stop = f.start();
  await f.triggerAlert({ title: "Billion Context 托管服务异常", body: "端口冲突" });
  assert.deepEqual(f.sentNotifications, [{
    title: "Billion Context 托管服务异常",
    body: "端口冲突",
    key: serviceAlertNotificationKey,
    data: { kind: serviceAlertNotificationKind },
  }]);
  // Notification delivery errors never disrupt service control or hooks
  f.failNotify(new Error("host notifications unavailable"));
  await f.triggerAlert({ title: "Billion Context 托管服务异常", body: "再次告警" });
  assert.equal(f.sentNotifications.length, 2);
  const transformed = await f.hooks.get("agent.open.before")!({ request: f.request }, f.context);
  assert.equal(transformed.env.BILI_PI_INLINE, "0");
  // After business cleanup, stale alert callbacks must not send notifications
  await stop();
  await f.triggerAlert({ title: "late", body: "should not send" });
  assert.equal(f.sentNotifications.length, 2);
});
test("invalid editable preferences do not block status or explicit stop of the owned service", async (t) => {
  const f = fixture(t, true);
  await f.handlers.get(serviceStatus.name)!({});
  await f.handlers.get(serviceControl.name)!({ action: "stop", revision: "r1" });
  assert.ok(f.calls.includes("stop"));
  await assert.rejects(f.handlers.get(serviceControl.name)!({ action: "start", revision: "r1" }), /配置无效/);
});
test("Pi before hook pins attach origin and disables inline while preserving full request/env", async (t) => {
  const f = fixture(t); f.start();
  const transformed = await f.hooks.get("agent.open.before")!({ request: f.request }, f.context);
  assert.equal(transformed.cwd, f.request.cwd); assert.equal(transformed.agentId, "agent"); assert.equal(transformed.reason, "create");
  assert.deepEqual(transformed.env, { KEEP: "yes", BILI_PI_INLINE: "0", BILLION_CONTEXT_ATTACH: "http://127.0.0.1:42001" });
  assert.equal(f.request.env.BILI_PI_INLINE, "1"); assert.deepEqual(f.calls, ["enable:/test/bili", "ensure:/test/bili"]);
});
test("history and non-Pi sessions never receive launcher environment", async (t) => {
  const f = fixture(t); f.start(); const hook = f.hooks.get("agent.open.before")!;
  assert.equal(await hook({ request: { ...f.request, provider: "claude" } }, f.context), undefined);
  assert.equal(await hook({ request: { ...f.request, purpose: "history" } }, f.context), undefined);
  assert.equal(f.calls.filter((value) => value.startsWith("ensure:")).length, 0);
});
test("failed service readiness blocks Pi; no inline or unrelated-instance fallback", async (t) => {
  const f = fixture(t); f.fail(new Error("test service unavailable")); f.start();
  await assert.rejects(f.hooks.get("agent.open.before")!({ request: f.request }, f.context), /service unavailable/);
});
test("explicit disabled/conflicting native environment and cancelled launches are rejected", async (t) => {
  const f = fixture(t); f.start(); const hook = f.hooks.get("agent.open.before")!;
  for (const env of [{ BILLION_CONTEXT_PLUGIN: "0" }, { BILI_NATIVE_PI: "0" }, { BILI_PROVIDER_REWRITES: "" }]) {
    await assert.rejects(hook({ request: { ...f.request, env } }, f.context), /禁用了/);
  }
  const aborted = new AbortController(); aborted.abort(); await assert.rejects(hook({ request: f.request }, { signal: aborted.signal }), /已取消/);
});
test("cleanup unregisters hook and stops monitoring but never sends service stop", async (t) => {
  const f = fixture(t); const stop = f.start(); const hook = f.hooks.get("agent.open.before")!;
  await hook({ request: f.request }, f.context); await stop();
  assert.equal(f.hooks.size, 0); assert.equal(f.calls.includes("stop"), false);
  await assert.rejects(hook({ request: f.request }, f.context), /已取消/);
});
test("settings controls remain available after business cleanup and reject closed entry", async (t) => {
  const f = fixture(t); const stop = f.start(); await stop();
  await f.handlers.get(serviceControl.name)!({ action: "stop", revision: "r1" }); assert.ok(f.calls.includes("stop"));
});
