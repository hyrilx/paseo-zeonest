import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, symlink, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { BridgeSnapshot } from "../shared/contracts";
import { createPreload, observerEnvironment, providerNodeOptions } from "../server/preload";
import { preloadSource } from "../server/preload-source";
import { executeExpansion } from "../server/actions";
import type { Bridge } from "../server/bridge";
import { preferencesSchema, type Preferences } from "../shared/settings";
import { setPreferencesReader } from "../server/configuration";
import contribute from "../server/index";
import contributeRpc from "../server/rpc";
import contributeSettings from "../server/settings";

function post(env: Record<string, string>, packet: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(env.ZEONEST_PI_STATUS_URL!, { method: "POST", headers: { authorization: `Bearer ${env.ZEONEST_PI_STATUS_TOKEN}` } }, (res) => {
      res.resume(); res.on("end", () => resolve(res.statusCode!));
    });
    req.on("error", reject); req.end(JSON.stringify(packet));
  });
}

async function home(t: { after(fn: () => Promise<void>): void }) {
  const path = await mkdtemp(join(tmpdir(), "zeonest-status-")); t.after(() => rm(path, { recursive: true, force: true })); return path;
}
test("automatic preload preparation is atomic, idempotent and never overwrites edits", async (t) => {
  const setup = createPreload(await home(t));
  const paths = await Promise.all(Array.from({ length: 8 }, () => setup.prepare()));
  const path = paths[0]!; assert.ok(paths.every((value) => value === path));
  assert.equal(await readFile(path, "utf8"), preloadSource);
  await setup.prepare(); await writeFile(path, "personal code");
  await assert.rejects(setup.prepare(), /改变/);
  assert.equal(await readFile(path, "utf8"), "personal code");
});
test("preload preparation rejects symlink directories and files", async (t) => {
  const directory = await home(t); const destination = join(directory, "destination"); await mkdir(destination);
  await symlink(destination, join(directory, ".zeonest"));
  await assert.rejects(createPreload(directory).prepare(), /普通目录/);
  await rm(join(directory, ".zeonest"));
  const setup = createPreload(directory); const path = await setup.prepare(); await rm(path);
  await symlink(join(destination, "target"), path);
  await assert.rejects(setup.prepare(), /普通观察器/);
});

test("injection preserves effective Node options, quotes paths and replaces only its own duplicate", () => {
  const channel = { ZEONEST_PI_STATUS_URL: "http://127.0.0.1:1/snapshot", ZEONEST_PI_STATUS_TOKEN: "token" };
  const path = join(tmpdir(), 'a space # and "quote"', "observer.mjs");
  const first = observerEnvironment(path, channel, { KEEP: "yes", NODE_OPTIONS: "--trace-warnings" }, "--no-warnings");
  assert.equal(first.KEEP, "yes"); assert.match(first.NODE_OPTIONS, /^--trace-warnings --import=/);
  assert.ok(first.NODE_OPTIONS.includes("%20")); assert.ok(first.NODE_OPTIONS.includes("%23"));
  assert.deepEqual(observerEnvironment(path, channel, first), first);
  assert.match(observerEnvironment(path, channel, {}, "--no-warnings").NODE_OPTIONS, /^--no-warnings /);
  assert.equal(providerNodeOptions({ NODE_OPTIONS: "" }), "");
  assert.equal(providerNodeOptions({ OTHER: "yes" }), undefined);
  assert.throws(() => providerNodeOptions({ NODE_OPTIONS: 42 }));
});

function actionFixture() {
  const calls: string[] = [];
  const current = { provider: "pi", workspaceId: "w", status: "idle", archivedAt: null, activeTurn: null, pendingPermissions: [] };
  let commands = { error: null as string | null, commands: [{ name: "lens", kind: "command" }] };
  let alive = true;
  const agent = { refresh: async () => { calls.push("refresh"); }, current: () => current,
    commands: async () => { calls.push("commands"); return commands; }, send: async (command: string) => { calls.push(command); } };
  const context = { paseo: { agents: { ref: () => agent } } } as unknown as PluginHandlerContext;
  const bridge = { snapshot: () => ({ statuses: [{ agentId: "a", workspaceId: "w", key: "lens", command: "/lens detail" }] }) } as unknown as Bridge;
  const run = (command = "/lens detail") => executeExpansion({ agentId: "a", key: "lens", command }, context, bridge, preferencesSchema.parse({}), () => alive);
  return { current, calls, agent, run, setCommands: (value: typeof commands) => { commands = value; }, stop: () => { alive = false; } };
}
test("expansion only sends the exact mapped loaded command to an idle Pi agent", async () => {
  const f = actionFixture(); assert.match((await f.run()).message, /已发送/);
  assert.deepEqual(f.calls, ["refresh", "commands", "refresh", "/lens detail"]);
  await assert.rejects(f.run("/different"), /改变/);
});
test("busy, missing/skill commands, discovery errors and stopped actions cannot send", async () => {
  for (const mode of ["running", "missing", "skill", "error", "stopped", "late-busy", "other-provider"]) {
    const f = actionFixture();
    if (mode === "running") f.current.status = "running";
    if (mode === "missing") f.setCommands({ error: null, commands: [] });
    if (mode === "skill") f.setCommands({ error: null, commands: [{ name: "lens", kind: "skill" }] });
    if (mode === "error") f.setCommands({ error: "offline", commands: [] });
    if (mode === "stopped") f.stop();
    if (mode === "other-provider") f.current.provider = "codex";
    if (mode === "late-busy") f.agent.commands = async () => { f.current.status = "running"; return { error: null, commands: [{ name: "lens", kind: "command" }] }; };
    await assert.rejects(f.run()); assert.equal(f.calls.includes("/lens detail"), false, mode);
  }
});
test("native hooks return transformed session requests, skip non-Pi/history and are cleaned up", async (t) => {
  const hooks = new Map<string, Function>(); const handlers = new Map<string, Function>();
  const server = { addHook: (name: string, callback: Function) => { hooks.set(name, callback); return () => { hooks.delete(name); }; },
    handle: (contract: { name: string }, callback: Function) => handlers.set(contract.name, callback) } as unknown as PluginServerContext;
  let reads = 0;
  const removeReader = setPreferencesReader(async () => { reads++; return preferencesSchema.parse({}); });
  const stopRpc = contributeRpc(server);
  const published = new Set(handlers.keys());
  assert.equal(published.size, 3);
  assert.ok(published.has("zeonest.pi-status-bridge.watch"));
  for (const handler of handlers.values()) await assert.rejects(async () => handler({ agentId: "a" }, {}), /未启用或已停止/);
  assert.equal(reads, 0); assert.equal(hooks.size, 0);
  const cleanup = contribute(server, createPreload(await home(t)));
  assert.deepEqual(new Set(handlers.keys()), published);
  try {
    const base = { agentId: "a", workspaceId: "w", purpose: "interactive", provider: "pi", env: { EXISTING: "keep" } };
    const request = { ...base }; const ctx = { signal: new AbortController().signal, paseo: { config: { get: async () => ({ config: { providers: { pi: { env: { NODE_OPTIONS: "--trace-warnings" } } } } }) } } };
    // Paseo 0.15.4 clones the request and discards mutations unless the hook returns it.
    const result = await hooks.get("agent.open.before")!({ request: structuredClone(request) }, ctx);
    assert.ok(result, "The transformed request must be returned to Paseo");
    const opened = structuredClone(result);
    assert.deepEqual(request.env, { EXISTING: "keep" });
    assert.equal(opened.env.EXISTING, "keep"); assert.ok("ZEONEST_PI_STATUS_URL" in opened.env);
    assert.match(opened.env.NODE_OPTIONS, /^--trace-warnings --import=/);
    for (const patch of [{ provider: "codex" }, { purpose: "history" }, { workspaceId: null }]) {
      const skipped = { ...base, ...patch, env: {} };
      assert.equal(await hooks.get("agent.open.before")!({ request: structuredClone(skipped) }, ctx), undefined);
      assert.deepEqual(skipped.env, {});
    }
    assert.equal((await handlers.get("zeonest.pi-status-bridge.list")!()).statuses.length, 0);
  } finally { await cleanup!(); removeReader(); }
  assert.equal(hooks.size, 0);
  for (const handler of handlers.values()) await assert.rejects(async () => handler({ agentId: "a" }, {}), /已停止/);
  stopRpc();
});
test("failed preparation, aborts and cleanup during injection leave the original launch environment untouched", async () => {
  for (const mode of ["failure", "aborted", "cleanup", "options", "config-failure"]) {
    const hooks = new Map<string, Function>();
    const server = { addHook: (name: string, callback: Function) => { hooks.set(name, callback); return () => hooks.delete(name); }, handle() {} } as unknown as PluginServerContext;
    let release!: (path: string) => void;
    const pending = new Promise<string>((resolve) => { release = resolve; });
    let prepares = 0, configReads = 0;
    const cleanup = contribute(server, { prepare: async () => { prepares++; if (mode === "failure") throw new Error("private detail"); return mode === "cleanup" ? pending : "/observer.mjs"; } });
    const controller = new AbortController(); if (mode === "aborted") controller.abort();
    const original = mode === "config-failure" ? { KEEP: "yes" } : { KEEP: "yes", NODE_OPTIONS: "--trace-warnings" };
    const request = { agentId: "a", workspaceId: "w", provider: "pi", purpose: "interactive", env: original };
    const context = { signal: controller.signal, paseo: { config: { get: async () => { configReads++; throw new Error("config unavailable"); } } } };
    const opening = hooks.get("agent.open.before")!({ request: structuredClone(request) }, context);
    if (mode === "cleanup") { await cleanup!(); release("/observer.mjs"); }
    const result = await opening;
    assert.equal(request.env, original, mode);
    if (mode === "options") {
      assert.ok(result, "Explicit session Node options must also be returned");
      assert.match(result.env.NODE_OPTIONS, /^--trace-warnings --import=/);
    } else assert.equal(result, undefined, mode);
    assert.equal(configReads, mode === "config-failure" ? 1 : 0);
    assert.equal(prepares, ["aborted", "config-failure"].includes(mode) ? 0 : 1);
    await cleanup!();
  }
});

test("always-available settings registration neither prepares files nor registers setup RPCs", () => {
  const methods: string[] = [];
  const server = { registerSettings: () => { methods.push("settings"); return {}; }, handle: (contract: { name: string }) => { methods.push(contract.name); } } as unknown as PluginServerContext;
  const cleanup = contributeSettings(server);
  assert.deepEqual(methods, ["settings"]);
  cleanup!();
});

async function waitFor(predicate: () => boolean, timeoutMs = 1500) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start >= timeoutMs) break;
    await delay(5);
  }
  assert.ok(predicate(), "condition did not settle in time");
}

test("watchStatuses pushes initial snapshot, batches live status mutations, reacts to preference updates, and cleans up on signal abort", async (t) => {
  const hooks = new Map<string, Function>();
  const handlers = new Map<string, Function>();
  let currentPrefs: Preferences = preferencesSchema.parse({});
  const settingsListeners = new Set<() => void>();
  let settingsSubscribes = 0;
  let settingsUnsubscribes = 0;
  const server = {
    addHook: (name: string, callback: Function) => { hooks.set(name, callback); return () => { hooks.delete(name); }; },
    handle: (contract: { name: string }, callback: Function) => handlers.set(contract.name, callback),
    registerSettings: () => ({
      read: async () => ({ status: "ready", revision: "r1", values: currentPrefs }),
      subscribe: (listener: () => void) => {
        settingsSubscribes++;
        settingsListeners.add(listener);
        return () => {
          if (settingsListeners.delete(listener)) settingsUnsubscribes++;
        };
      },
    }),
  } as unknown as PluginServerContext;

  const stopSettings = contributeSettings(server);
  const stopRpc = contributeRpc(server, 15);
  t.after(() => { stopRpc!(); stopSettings!(); });

  // Disabled state rejects watchStatuses synchronously without attaching settings listeners.
  const watch = handlers.get("zeonest.pi-status-bridge.watch")!;
  assert.throws(() => watch({}, { signal: new AbortController().signal, push: async () => {} }), /未启用或已停止/);
  assert.equal(settingsSubscribes, 0);

  const stopFeature = contribute(server, createPreload(await home(t)));
  t.after(async () => { await stopFeature!(); });

  // Already-aborted signal returns immediately without pushing or leaking listeners.
  const preAborted = new AbortController();
  preAborted.abort();
  let preAbortedPushes = 0;
  assert.equal(watch({}, { signal: preAborted.signal, push: async () => { preAbortedPushes++; } }), undefined);
  assert.equal(preAbortedPushes, 0);
  assert.equal(settingsListeners.size, 0);

  // Active subscription pushes initial snapshot immediately.
  const events: BridgeSnapshot[] = [];
  const controller = new AbortController();
  const running = watch({}, {
    signal: controller.signal,
    push: async (event: BridgeSnapshot) => { events.push(event); },
  });
  await waitFor(() => events.length === 1);
  assert.deepEqual(events[0], { statuses: [], warnings: [] });
  assert.equal(settingsListeners.size, 1);

  // Open a Pi session and burst multiple status packets -> coalesced into a batched push.
  const opened = await hooks.get("agent.open.before")!(
    { request: { agentId: "a", workspaceId: "w", purpose: "interactive", provider: "pi", env: { NODE_OPTIONS: "" } } },
    { signal: new AbortController().signal, paseo: { config: { get: async () => ({ config: { providers: {} } }) } } },
  );
  assert.equal(await post(opened.env, { version: 1, sequence: 0, statuses: [{ key: "lens", text: "step-1" }], warning: null }), 204);
  assert.equal(await post(opened.env, { version: 1, sequence: 1, statuses: [{ key: "lens", text: "step-2" }], warning: null }), 204);
  await waitFor(() => events.length === 2);
  assert.equal(events[1]!.statuses.length, 1);
  assert.equal(events[1]!.statuses[0]!.text, "step-2");
  assert.equal(events[1]!.statuses[0]!.pinned, false);

  // Preferences change triggers immediate snapshot push with updated pinned/command flags.
  currentPrefs = preferencesSchema.parse({ pinnedKeys: ["lens"], actions: [{ key: "lens", command: "/lens detail" }] });
  for (const listener of [...settingsListeners]) listener();
  await waitFor(() => events.length === 3);
  assert.equal(events[2]!.statuses[0]!.pinned, true);
  assert.equal(events[2]!.statuses[0]!.command, "/lens detail");

  // Session close removes status and pushes updated snapshot.
  await hooks.get("agent.close.after")!({ agent: { id: "a" } });
  await waitFor(() => events.length === 4);
  assert.deepEqual(events[3], { statuses: [], warnings: [] });

  // Aborting signal resolves subscription cleanly and releases all listeners without leaks.
  controller.abort();
  await running;
  assert.equal(settingsListeners.size, 0);
  assert.equal(settingsSubscribes, 1);
  assert.equal(settingsUnsubscribes, 1);
  // Subsequent changes do not push to aborted subscriber.
  currentPrefs = preferencesSchema.parse({ hiddenKeys: ["lens"] });
  await delay(30);
  assert.equal(events.length, 4);
});

test("watchStatuses cleans up on async push failure and actively ends when feature or RPC stops", async (t) => {
  const hooks = new Map<string, Function>();
  const handlers = new Map<string, Function>();
  let prefAttached = 0;
  const server = {
    addHook: (name: string, callback: Function) => { hooks.set(name, callback); return () => { hooks.delete(name); }; },
    handle: (contract: { name: string }, callback: Function) => handlers.set(contract.name, callback),
  } as unknown as PluginServerContext;
  const removeReader = setPreferencesReader(
    async () => preferencesSchema.parse({}),
    () => {
      prefAttached++;
      return () => { prefAttached--; };
    },
  );
  const stopRpc = contributeRpc(server, 10);
  t.after(() => { stopRpc!(); removeReader(); });

  const stopFeature = contribute(server, createPreload(await home(t)));
  const watch = handlers.get("zeonest.pi-status-bridge.watch")!;

  // 1. Async push error closes subscription with error and detaches listeners.
  const failController = new AbortController();
  await assert.rejects(
    () => watch({}, { signal: failController.signal, push: async () => { throw new Error("transport broken"); } }),
    /transport broken/,
  );
  assert.equal(prefAttached, 0);

  // 2. Stopping feature actively ends open subscriptions and detaches listeners.
  const liveEvents: BridgeSnapshot[] = [];
  const liveController = new AbortController();
  const liveRun = watch({}, {
    signal: liveController.signal,
    push: async (event: BridgeSnapshot) => { liveEvents.push(event); },
  });
  await waitFor(() => liveEvents.length === 1);
  assert.equal(prefAttached, 1);
  await stopFeature!();
  await assert.rejects(() => liveRun, /已停止/);
  assert.equal(prefAttached, 0);

  // 3. Stopping RPC while active also ends open subscriptions cleanly.
  const stopFeature2 = contribute(server, createPreload(await home(t)));
  t.after(async () => { await stopFeature2!(); });
  const secondEvents: BridgeSnapshot[] = [];
  const secondRun = watch({}, {
    signal: new AbortController().signal,
    push: async (event: BridgeSnapshot) => { secondEvents.push(event); },
  });
  await waitFor(() => secondEvents.length === 1);
  assert.equal(prefAttached, 1);
  stopRpc!();
  await assert.rejects(() => secondRun, /已停止/);
  assert.equal(prefAttached, 0);
});
