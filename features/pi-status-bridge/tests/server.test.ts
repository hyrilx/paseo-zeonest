import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, symlink, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginHandlerContext, PluginServerContext, PluginSettingsState } from "@getpaseo/plugin/server";
import type { BridgeSnapshot } from "../shared/contracts";
import { createPreload, observerEnvironment, providerNodeOptions } from "../server/preload";
import { preloadSource } from "../server/preload-source";
import { executeExpansion, executeReconnect } from "../server/actions";
import { createBridge } from "../server/bridge";
import { preferencesSchema, type Preferences } from "../shared/settings";
import { createStatusBridgeRuntime, runtime, type PreferencesSnapshot } from "../server/runtime";
import contribute from "../server/index";
import contributeRpc from "../server/rpc";
import contributeSettings from "../server/settings";

function post(env: Record<string, string>, packet: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      env.ZEONEST_PI_STATUS_URL!,
      { method: "POST", headers: { authorization: `Bearer ${env.ZEONEST_PI_STATUS_TOKEN}` } },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode!));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(packet));
  });
}

async function home(t: { after(fn: () => Promise<void>): void }) {
  const path = await mkdtemp(join(tmpdir(), "zeonest-status-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start >= timeoutMs) break;
    await delay(5);
  }
  assert.ok(predicate(), "condition did not settle in time");
}

test("automatic preload preparation is atomic, idempotent and never overwrites edits", async (t) => {
  const setup = createPreload(await home(t));
  const paths = await Promise.all(Array.from({ length: 8 }, () => setup.prepare()));
  const path = paths[0]!;
  assert.ok(paths.every((value) => value === path));
  assert.equal(await readFile(path, "utf8"), preloadSource);
  await setup.prepare();
  await writeFile(path, "personal code");
  await assert.rejects(setup.prepare(), /改变/);
  assert.equal(await readFile(path, "utf8"), "personal code");
});

test("preload preparation rejects symlink directories and files", async (t) => {
  const directory = await home(t);
  const destination = join(directory, "destination");
  await mkdir(destination);
  await symlink(destination, join(directory, ".zeonest"));
  await assert.rejects(createPreload(directory).prepare(), /普通目录/);
  await rm(join(directory, ".zeonest"));
  const setup = createPreload(directory);
  const path = await setup.prepare();
  await rm(path);
  await symlink(join(destination, "target"), path);
  await assert.rejects(setup.prepare(), /普通观察器/);
});

test("injection formats NODE_OPTIONS cleanly without leading space and is idempotent for both empty and non-empty base", () => {
  const channel = { ZEONEST_PI_STATUS_URL: "http://127.0.0.1:1/snapshot", ZEONEST_PI_STATUS_TOKEN: "token" };
  const path = join(tmpdir(), 'a space # and "quote"', "observer.mjs");

  // Non-empty base.
  const withBase = observerEnvironment(path, channel, { KEEP: "yes", NODE_OPTIONS: "--trace-warnings" }, "--no-warnings");
  assert.equal(withBase.KEEP, "yes");
  assert.match(withBase.NODE_OPTIONS, /^--trace-warnings --import=/);
  assert.ok(withBase.NODE_OPTIONS.includes("%20"));
  assert.ok(withBase.NODE_OPTIONS.includes("%23"));
  assert.deepEqual(observerEnvironment(path, channel, withBase), withBase);

  // Empty / undefined base has NO leading space and dedups idempotently on second injection.
  const emptyBase = observerEnvironment(path, channel, {}, undefined);
  assert.match(emptyBase.NODE_OPTIONS, /^--import=/);
  assert.equal(emptyBase.NODE_OPTIONS.startsWith(" "), false);
  assert.deepEqual(observerEnvironment(path, channel, emptyBase, undefined), emptyBase);

  const blankBase = observerEnvironment(path, channel, { NODE_OPTIONS: "" }, undefined);
  assert.match(blankBase.NODE_OPTIONS, /^--import=/);
  assert.deepEqual(observerEnvironment(path, channel, blankBase, undefined), blankBase);

  assert.match(observerEnvironment(path, channel, {}, "--no-warnings").NODE_OPTIONS, /^--no-warnings --import=/);
  assert.equal(providerNodeOptions({ NODE_OPTIONS: "" }), "");
  assert.equal(providerNodeOptions({ OTHER: "yes" }), undefined);
  assert.throws(() => providerNodeOptions({ NODE_OPTIONS: 42 }));
});

test("expand validates kind, idle+nextTurnPending, commands, and re-verifies session/preferences/visibility right before send", async (t) => {
  const calls: string[] = [];
  let current: any = {
    provider: "pi",
    workspaceId: "w",
    status: "idle",
    archivedAt: null,
    activeTurn: null,
    nextTurnPending: false,
    pendingPermissions: [],
  };
  let commands = { error: null as string | null, commands: [{ name: "lens", kind: "command" }] };
  let prefState: PreferencesSnapshot = {
    status: "ready",
    error: null,
    values: preferencesSchema.parse({ actions: [{ key: "lens", command: "/lens detail" }] }),
  };
  let alive = true;

  const bridge = createBridge();
  t.after(() => bridge.close());
  const env = await bridge.open("a", "w");
  await post(env, {
    version: 1,
    sequence: 0,
    entries: [
      { kind: "status", key: "lens", text: "status body" },
      { kind: "widget", key: "lens", text: "widget body" },
    ],
    warnings: [],
  });

  const active = { generation: 1, bridge, busy: new Set<string>(), alive: () => alive };
  const agent = {
    refresh: async () => { calls.push("refresh"); },
    current: () => current,
    commands: async () => { calls.push("commands"); return commands; },
    send: async (command: string) => { calls.push(command); },
  };
  const context = { paseo: { agents: { ref: () => agent } } } as unknown as PluginHandlerContext;

  // 1. Default omitted kind resolves strictly to "status", explicit "widget" works too.
  const res1 = await executeExpansion(
    { agentId: "a", key: "lens", command: "/lens detail" },
    context,
    active,
    async () => prefState,
    () => alive,
  );
  assert.match(res1.message, /已发送/);
  assert.deepEqual(calls, ["refresh", "commands", "refresh", "/lens detail"]);

  const resWidget = await executeExpansion(
    { agentId: "a", key: "lens", command: "/lens detail", kind: "widget" },
    context,
    active,
    async () => prefState,
    () => alive,
  );
  assert.match(resWidget.message, /已发送/);

  // 2. Omitted kind MUST NOT fall back to widget when only widget exists.
  await post(env, {
    version: 1,
    sequence: 1,
    entries: [{ kind: "widget", key: "lens", text: "widget only" }],
    warnings: [],
  });
  await assert.rejects(
    executeExpansion(
      { agentId: "a", key: "lens", command: "/lens detail" },
      context,
      active,
      async () => prefState,
      () => alive,
    ),
    /已移除|已隐藏|改变/,
  );

  // Restore status entry for negative guard tests.
  await post(env, {
    version: 1,
    sequence: 2,
    entries: [{ kind: "status", key: "lens", text: "status body" }],
    warnings: [],
  });

  // 3. Rejects nextTurnPending, running, skill, invalid preferences, and mid-commands hidden/reopen drift.
  for (const mode of [
    "running",
    "nextTurnPending",
    "missing",
    "skill",
    "error",
    "invalid-prefs",
    "hidden-mid-commands",
    "reopened-mid-commands",
    "other-provider",
  ]) {
    calls.length = 0;
    current = {
      provider: mode === "other-provider" ? "codex" : "pi",
      workspaceId: "w",
      status: mode === "running" ? "running" : "idle",
      archivedAt: null,
      activeTurn: null,
      nextTurnPending: mode === "nextTurnPending",
      pendingPermissions: [],
    };
    commands =
      mode === "missing"
        ? { error: null, commands: [] }
        : mode === "skill"
          ? { error: null, commands: [{ name: "lens", kind: "skill" }] }
          : mode === "error"
            ? { error: "offline", commands: [] }
            : { error: null, commands: [{ name: "lens", kind: "command" }] };
    prefState =
      mode === "invalid-prefs"
        ? { status: "invalid", error: "corrupt", values: preferencesSchema.parse({}) }
        : { status: "ready", error: null, values: preferencesSchema.parse({ actions: [{ key: "lens", command: "/lens detail" }] }) };

    agent.commands = async () => {
      calls.push("commands");
      if (mode === "hidden-mid-commands") {
        prefState = {
          status: "ready",
          error: null,
          values: preferencesSchema.parse({ hiddenKeys: ["lens"], actions: [{ key: "lens", command: "/lens detail" }] }),
        };
      }
      if (mode === "reopened-mid-commands") {
        await bridge.open("a", "w");
      }
      return commands;
    };

    await assert.rejects(
      executeExpansion(
        { agentId: "a", key: "lens", command: "/lens detail", kind: "status" },
        context,
        active,
        async () => prefState,
        () => alive,
      ),
      Error,
      mode,
    );
    assert.equal(calls.includes("/lens detail"), false, mode);

    if (mode === "reopened-mid-commands") {
      const freshEnv = await bridge.open("a", "w");
      await post(freshEnv, { version: 1, sequence: 0, entries: [{ kind: "status", key: "lens", text: "ok" }], warnings: [] });
    }
  }
});

test("reconnect enforces bridge ownership, disconnected state, idle+nextTurnPending guard, and calls reload safely", async (t) => {
  let now = 0;
  const bridge = createBridge({ now: () => now, startupLeaseMs: 100, leaseMs: 100 });
  t.after(() => bridge.close());

  let reloads = 0;
  const current: any = {
    provider: "pi",
    workspaceId: "w",
    status: "idle",
    archivedAt: null,
    activeTurn: null,
    nextTurnPending: false,
    pendingPermissions: [],
  };
  let onRefresh: (() => Promise<void>) | undefined;
  const agent = {
    refresh: async () => {
      if (onRefresh) await onRefresh();
    },
    current: () => current,
    reload: async () => {
      reloads += 1;
      return null;
    },
  };
  const context = { paseo: { agents: { ref: () => agent } } } as unknown as PluginHandlerContext;
  const active = { generation: 1, bridge, busy: new Set<string>(), alive: () => true };

  // Unbridged agent rejected.
  await assert.rejects(executeReconnect({ agentId: "unknown", workspaceId: "w" }, context, active, () => true), /未接入/);

  // Healthy connected agent rejected.
  const env = await bridge.open("a", "w");
  await post(env, { version: 1, sequence: 0, entries: [{ kind: "status", key: "lens", text: "ok" }], warnings: [] });
  await assert.rejects(executeReconnect({ agentId: "a", workspaceId: "w" }, context, active, () => true), /已恢复正常/);

  // Expire steady-state lease -> disconnected.
  now = 150;

  // Auto-recovery during refresh aborts reload cleanly.
  onRefresh = async () => {
    await post(env, { version: 1, sequence: 1, entries: [{ kind: "status", key: "lens", text: "back" }], warnings: [] });
  };
  await assert.rejects(executeReconnect({ agentId: "a", workspaceId: "w" }, context, active, () => true), /已恢复正常/);
  assert.equal(reloads, 0);

  // Expire again; reject when nextTurnPending is true.
  onRefresh = undefined;
  now = 300;
  current.nextTurnPending = true;
  await assert.rejects(executeReconnect({ agentId: "a", workspaceId: "w" }, context, active, () => true), /等待/);
  assert.equal(reloads, 0);

  // Idle disconnected session succeeds and does NOT claim already connected.
  current.nextTurnPending = false;
  const result = await executeReconnect({ agentId: "a", workspaceId: "w" }, context, active, () => true);
  assert.equal(reloads, 1);
  assert.match(result.message, /等待观察器/);
});

test("StatusBridgeRuntime caches only during continuous subscription, invalidates across gaps, rejects stale reads, and degrades invalid state", async () => {
  const rt = createStatusBridgeRuntime();
  let readCount = 0;
  let state: PluginSettingsState<typeof preferencesSchema> = {
    status: "ready",
    revision: "r1",
    values: preferencesSchema.parse({ pinnedKeys: ["a"] }),
  };
  const listeners = new Set<(next: PluginSettingsState<typeof preferencesSchema>) => void>();
  let resolveSlowRead: ((val: PluginSettingsState<typeof preferencesSchema>) => void) | undefined;

  const detachSource = rt.setSettingsSource({
    read: async () => {
      readCount += 1;
      if (resolveSlowRead) {
        return new Promise((resolve) => {
          const prev = resolveSlowRead!;
          resolveSlowRead = undefined;
          prev(state);
          resolve(state);
        });
      }
      return state;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });

  // Standalone read without subscribers does not cache.
  assert.deepEqual((await rt.readPreferencesState()).values.pinnedKeys, ["a"]);
  state = { status: "ready", revision: "r2", values: preferencesSchema.parse({ pinnedKeys: ["b"] }) };
  assert.deepEqual((await rt.readPreferencesState()).values.pinnedKeys, ["b"]);
  assert.equal(readCount, 2);

  // Subscribe -> first read primes cache; subsequent reads reuse cache (0 extra reads).
  let notifications = 0;
  const unsub = rt.subscribePreferences(() => {
    notifications += 1;
  });
  assert.deepEqual((await rt.readPreferencesState()).values.pinnedKeys, ["b"]);
  assert.deepEqual((await rt.readPreferencesState()).values.pinnedKeys, ["b"]);
  assert.equal(readCount, 3);

  // Subscription event updates cache immediately (including invalid -> ready).
  const invalidState: PluginSettingsState<typeof preferencesSchema> = {
    status: "invalid",
    revision: "r3",
    error: "corrupted JSON",
  };
  state = invalidState;
  for (const listener of listeners) listener(invalidState);
  assert.equal(notifications, 1);
  const degraded = await rt.readPreferencesState();
  assert.equal(degraded.status, "invalid");
  assert.equal(degraded.error, "corrupted JSON");
  assert.deepEqual(degraded.values.pinnedKeys, []);
  assert.equal(readCount, 3);

  // Last subscriber leaves -> cache invalidated; gap update is observed on next read!
  unsub();
  state = { status: "ready", revision: "r4", values: preferencesSchema.parse({ pinnedKeys: ["after-gap"] }) };
  const afterGap = await rt.readPreferencesState();
  assert.equal(afterGap.status, "ready");
  assert.deepEqual(afterGap.values.pinnedKeys, ["after-gap"]);
  assert.equal(readCount, 4);

  // Late initial read during subscription must NOT overwrite a newer subscribe event.
  let finishLateRead!: (value: PluginSettingsState<typeof preferencesSchema>) => void;
  detachSource();
  const detachLate = rt.setSettingsSource({
    read: () => new Promise((resolve) => { finishLateRead = resolve; }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  const unsub2 = rt.subscribePreferences(() => {});
  const pendingRead = rt.readPreferencesState();
  const newer: PluginSettingsState<typeof preferencesSchema> = {
    status: "ready",
    revision: "r5",
    values: preferencesSchema.parse({ pinnedKeys: ["newer"] }),
  };
  for (const listener of listeners) listener(newer);
  finishLateRead({ status: "ready", revision: "r-old", values: preferencesSchema.parse({ pinnedKeys: ["stale"] }) });
  assert.deepEqual((await pendingRead).values.pinnedKeys, ["newer"]);
  assert.deepEqual((await rt.readPreferencesState()).values.pinnedKeys, ["newer"]);
  unsub2();
  detachLate();

  // Interleaved cross-gap late read (P0 regression): Sub A's slow read MUST NOT poison Sub B's fresh cache.
  const gapReadResolvers: Array<(value: PluginSettingsState<typeof preferencesSchema>) => void> = [];
  const detachGap = rt.setSettingsSource({
    read: () => new Promise((resolve) => { gapReadResolvers.push(resolve); }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  const unsubA = rt.subscribePreferences(() => {});
  const readA = rt.readPreferencesState();
  unsubA(); // Sub A exits while readA is still in-flight!
  const unsubB = rt.subscribePreferences(() => {});
  const readB = rt.readPreferencesState();
  // Sub B finishes with fresh config first.
  gapReadResolvers[1]!({ status: "ready", revision: "r-fresh", values: preferencesSchema.parse({ pinnedKeys: ["fresh-B"] }) });
  assert.deepEqual((await readB).values.pinnedKeys, ["fresh-B"]);
  // Sub A's stale read resolves later -> MUST NOT overwrite Sub B's cache!
  gapReadResolvers[0]!({ status: "ready", revision: "r-stale", values: preferencesSchema.parse({ pinnedKeys: ["stale-A"] }) });
  await readA;
  assert.deepEqual((await rt.readPreferencesState()).values.pinnedKeys, ["fresh-B"]);
  unsubB();
  detachGap();
});

test("native hooks skip background/non-Pi/history, return transformed requests, and freeze 4-method RPC catalog", async (t) => {
  const hooks = new Map<string, Function>();
  const handlers = new Map<string, Function>();
  const server = {
    addHook: (name: string, callback: Function) => {
      hooks.set(name, callback);
      return () => {
        hooks.delete(name);
      };
    },
    handle: (contract: { name: string }, callback: Function) => handlers.set(contract.name, callback),
  } as unknown as PluginServerContext;

  let reads = 0;
  const removeReader = runtime.setSettingsSource({
    read: async () => {
      reads += 1;
      return { status: "ready", revision: "r1", values: preferencesSchema.parse({}) };
    },
  });
  const stopRpc = contributeRpc(server);
  const published = new Set(handlers.keys());
  assert.equal(published.size, 4);
  for (const name of [
    "zeonest.pi-status-bridge.list",
    "zeonest.pi-status-bridge.watch",
    "zeonest.pi-status-bridge.expand",
    "zeonest.pi-status-bridge.reconnect",
  ]) {
    assert.ok(published.has(name), name);
  }
  for (const handler of handlers.values()) {
    await assert.rejects(async () => handler({ agentId: "a", workspaceId: "w" }, {}), /未启用或已停止/);
  }
  assert.equal(reads, 0);
  assert.equal(hooks.size, 0);

  const cleanup = contribute(server, createPreload(await home(t)));
  try {
    const base = {
      agentId: "a",
      workspaceId: "w",
      purpose: "interactive",
      provider: "pi",
      background: false,
      env: { EXISTING: "keep" },
    };
    const ctx = {
      signal: new AbortController().signal,
      paseo: { config: { get: async () => ({ config: { providers: { pi: { env: { NODE_OPTIONS: "--trace-warnings" } } } } }) } },
    };
    const result = await hooks.get("agent.open.before")!({ request: structuredClone(base) }, ctx);
    assert.ok(result);
    assert.equal(result.env.EXISTING, "keep");
    assert.match(result.env.NODE_OPTIONS, /^--trace-warnings --import=/);

    for (const patch of [{ provider: "codex" }, { purpose: "history" }, { workspaceId: null }, { background: true }]) {
      const skipped = { ...base, ...patch, env: {} };
      assert.equal(await hooks.get("agent.open.before")!({ request: structuredClone(skipped) }, ctx), undefined);
    }
    assert.equal((await handlers.get("zeonest.pi-status-bridge.list")!()).statuses.length, 0);
  } finally {
    await cleanup!();
    removeReader();
  }
  assert.equal(hooks.size, 0);
  for (const handler of handlers.values()) {
    await assert.rejects(async () => handler({ agentId: "a", workspaceId: "w" }, {}), /已停止/);
  }
  stopRpc();
});

test("watchStatuses degrades gracefully on invalid settings without dropping stream, then recovers cleanly", async (t) => {
  const hooks = new Map<string, Function>();
  const handlers = new Map<string, Function>();
  let currentSettings: PluginSettingsState<typeof preferencesSchema> = {
    status: "ready",
    revision: "r1",
    values: preferencesSchema.parse({}),
  };
  const settingsListeners = new Set<(state: PluginSettingsState<typeof preferencesSchema>) => void>();

  const server = {
    addHook: (name: string, callback: Function) => {
      hooks.set(name, callback);
      return () => { hooks.delete(name); };
    },
    handle: (contract: { name: string }, callback: Function) => handlers.set(contract.name, callback),
    registerSettings: () => ({
      read: async () => currentSettings,
      subscribe: (listener: (state: PluginSettingsState<typeof preferencesSchema>) => void) => {
        settingsListeners.add(listener);
        return () => { settingsListeners.delete(listener); };
      },
    }),
  } as unknown as PluginServerContext;

  const stopSettings = contributeSettings(server);
  const stopRpc = contributeRpc(server, 15);
  const stopFeature = contribute(server, createPreload(await home(t)));
  t.after(async () => {
    await stopFeature!();
    stopRpc!();
    stopSettings!();
  });

  const watch = handlers.get("zeonest.pi-status-bridge.watch")!;
  const events: BridgeSnapshot[] = [];
  const controller = new AbortController();
  const running = watch({}, {
    signal: controller.signal,
    push: async (event: BridgeSnapshot) => { events.push(event); },
  });
  await waitFor(() => events.length === 1);

  const opened = await hooks.get("agent.open.before")!(
    { request: { agentId: "a", workspaceId: "w", purpose: "interactive", provider: "pi", background: false, env: { NODE_OPTIONS: "" } } },
    { signal: new AbortController().signal, paseo: { config: { get: async () => ({ config: { providers: {} } }) } } },
  );
  assert.equal(
    await post(opened.env, { version: 1, sequence: 0, entries: [{ kind: "status", key: "lens", text: "live" }], warnings: [] }),
    204,
  );
  await waitFor(() => events.length === 2);
  assert.equal(events[1]!.statuses[0]?.text, "live");

  // Settings become invalid -> stream stays ALIVE, degrades to defaults, and emits preferences_invalid warning!
  currentSettings = { status: "invalid", revision: "r2", error: "broken prefs" };
  for (const listener of [...settingsListeners]) listener(currentSettings);
  await waitFor(() => events.length === 3);
  assert.equal(events[2]!.statuses[0]?.text, "live");
  assert.equal(events[2]!.warnings[0]?.code, "preferences_invalid");

  // Settings recover -> warning clears cleanly!
  currentSettings = { status: "ready", revision: "r3", values: preferencesSchema.parse({ pinnedKeys: ["lens"] }) };
  for (const listener of [...settingsListeners]) listener(currentSettings);
  await waitFor(() => events.length === 4);
  assert.equal(events[3]!.warnings.length, 0);
  assert.equal(events[3]!.statuses[0]?.pinned, true);

  controller.abort();
  await running;
  assert.equal(settingsListeners.size, 0);
});

test("RPC handlers enforce shared per-agent busy lock across expand and reconnect, release on error, and clean up watch on push error and teardown", async (t) => {
  const hooks = new Map<string, Function>();
  const handlers = new Map<string, Function>();
  let prefAttached = 0;
  const server = {
    addHook: (name: string, callback: Function) => {
      hooks.set(name, callback);
      return () => { hooks.delete(name); };
    },
    handle: (contract: { name: string }, callback: Function) => handlers.set(contract.name, callback),
  } as unknown as PluginServerContext;

  const removeReader = runtime.setSettingsSource({
    read: async () => ({
      status: "ready",
      revision: "r1",
      values: preferencesSchema.parse({ actions: [{ key: " build ", command: "/build" }] }),
    }),
    subscribe: () => {
      prefAttached += 1;
      return () => { prefAttached -= 1; };
    },
  });
  const stopRpc = contributeRpc(server, 10);
  const stopFeature = contribute(server, { preload: createPreload(await home(t)), bridgeOptions: { leaseMs: 5000, startupLeaseMs: 5000 } });
  t.after(async () => {
    await stopFeature!();
    stopRpc!();
    removeReader();
  });

  // Open two Pi sessions (agent "a" with leading/trailing space key " build ", agent "b").
  const openHook = hooks.get("agent.open.before")!;
  const envA = (await openHook(
    { request: { agentId: "a", workspaceId: "w", purpose: "interactive", provider: "pi", background: false, env: { NODE_OPTIONS: "" } } },
    { signal: new AbortController().signal, paseo: { config: { get: async () => ({ config: { providers: {} } }) } } },
  )).env;
  const envB = (await openHook(
    { request: { agentId: "b", workspaceId: "w", purpose: "interactive", provider: "pi", background: false, env: { NODE_OPTIONS: "" } } },
    { signal: new AbortController().signal, paseo: { config: { get: async () => ({ config: { providers: {} } }) } } },
  )).env;
  assert.equal(await post(envA, { version: 1, sequence: 0, entries: [{ kind: "status", key: " build ", text: "ok" }], warnings: [] }), 204);
  assert.equal(await post(envB, { version: 1, sequence: 0, entries: [{ kind: "status", key: " build ", text: "ok" }], warnings: [] }), 204);

  let releaseRefreshA!: () => void;
  let failRefreshA = false;
  const makeContext = (agentId: string) => ({
    paseo: {
      agents: {
        ref: () => ({
          refresh: async () => {
            if (agentId === "a" && failRefreshA) throw new Error("refresh failed");
            if (agentId === "a" && !releaseRefreshA) {
              await new Promise<void>((resolve) => { releaseRefreshA = resolve; });
            }
          },
          current: () => ({ provider: "pi", workspaceId: "w", status: "idle", archivedAt: null, activeTurn: null, nextTurnPending: false, pendingPermissions: [] }),
          commands: async () => ({ error: null, commands: [{ name: "build", kind: "command" }] }),
          send: async () => {},
          reload: async () => null,
        }),
      },
    },
  });

  const expand = handlers.get("zeonest.pi-status-bridge.expand")!;
  const reconnect = handlers.get("zeonest.pi-status-bridge.reconnect")!;
  const watch = handlers.get("zeonest.pi-status-bridge.watch")!;

  // Start expand on "a" (holds busy lock on "a").
  const inFlightA = expand({ agentId: "a", key: " build ", command: "/build", kind: "status" }, makeContext("a"));
  await waitFor(() => Boolean(releaseRefreshA));

  // Concurrent reconnect AND expand on SAME agent "a" are rejected by shared busy lock.
  await assert.rejects(() => reconnect({ agentId: "a", workspaceId: "w" }, makeContext("a")), /正在处理/);
  await assert.rejects(() => expand({ agentId: "a", key: " build ", command: "/build", kind: "status" }, makeContext("a")), /正在处理/);

  // Concurrent expand on DIFFERENT agent "b" succeeds independently!
  assert.match((await expand({ agentId: "b", key: " build ", command: "/build", kind: "status" }, makeContext("b"))).message, /已发送/);

  // Release "a" -> completes cleanly and releases busy lock.
  releaseRefreshA();
  assert.match((await inFlightA).message, /已发送/);

  // Failure releases busy lock so subsequent call is not stuck.
  failRefreshA = true;
  await assert.rejects(() => expand({ agentId: "a", key: " build ", command: "/build", kind: "status" }, makeContext("a")), /refresh failed/);
  failRefreshA = false;
  assert.match((await expand({ agentId: "a", key: " build ", command: "/build", kind: "status" }, makeContext("a"))).message, /已发送/);

  // Watch: async push failure rejects and detaches settings listener.
  await assert.rejects(
    () => watch({}, { signal: new AbortController().signal, push: async () => { throw new Error("transport broken"); } }),
    /transport broken/,
  );
  assert.equal(prefAttached, 0);

  // Watch: stopping feature actively terminates open subscription and detaches listeners.
  const liveEvents: BridgeSnapshot[] = [];
  const liveRun = watch({}, { signal: new AbortController().signal, push: async (ev: BridgeSnapshot) => { liveEvents.push(ev); } });
  await waitFor(() => liveEvents.length === 1);
  assert.equal(prefAttached, 1);
  await stopFeature!();
  await assert.rejects(() => liveRun, /已停止/);
  assert.equal(prefAttached, 0);

  // Watch: stopping RPC while active also terminates open subscription and detaches listeners.
  const stopFeature2 = contribute(server, createPreload(await home(t)));
  t.after(async () => { await stopFeature2!(); });
  const secondEvents: BridgeSnapshot[] = [];
  const secondRun = watch({}, { signal: new AbortController().signal, push: async (ev: BridgeSnapshot) => { secondEvents.push(ev); } });
  await waitFor(() => secondEvents.length === 1);
  assert.equal(prefAttached, 1);
  stopRpc!();
  await assert.rejects(() => secondRun, /已停止/);
  assert.equal(prefAttached, 0);
});

test("failed preparation, aborts and cleanup during injection leave the original launch environment untouched", async () => {
  for (const mode of ["failure", "aborted", "cleanup", "options", "config-failure"]) {
    const hooks = new Map<string, Function>();
    const server = {
      addHook: (name: string, callback: Function) => {
        hooks.set(name, callback);
        return () => hooks.delete(name);
      },
      handle() {},
    } as unknown as PluginServerContext;
    let release!: (path: string) => void;
    const pending = new Promise<string>((resolve) => {
      release = resolve;
    });
    let prepares = 0;
    let configReads = 0;
    const cleanup = contribute(server, {
      prepare: async () => {
        prepares += 1;
        if (mode === "failure") throw new Error("private detail");
        return mode === "cleanup" ? pending : "/observer.mjs";
      },
    });
    const controller = new AbortController();
    if (mode === "aborted") controller.abort();
    const original = mode === "config-failure" ? { KEEP: "yes" } : { KEEP: "yes", NODE_OPTIONS: "--trace-warnings" };
    const request = { agentId: "a", workspaceId: "w", provider: "pi", purpose: "interactive", background: false, env: original };
    const context = {
      signal: controller.signal,
      paseo: {
        config: {
          get: async () => {
            configReads += 1;
            throw new Error("config unavailable");
          },
        },
      },
    };
    const opening = hooks.get("agent.open.before")!({ request: structuredClone(request) }, context);
    if (mode === "cleanup") {
      await cleanup!();
      release("/observer.mjs");
    }
    const result = await opening;
    assert.equal(request.env, original, mode);
    if (mode === "options") {
      assert.ok(result, "Explicit session Node options must also be returned");
      assert.match(result.env.NODE_OPTIONS, /^--trace-warnings --import=/);
    } else {
      assert.equal(result, undefined, mode);
    }
    assert.equal(configReads, mode === "config-failure" ? 1 : 0);
    assert.equal(prepares, ["aborted", "config-failure"].includes(mode) ? 0 : 1);
    await cleanup!();
  }
});

test("always-available settings registration neither prepares files nor registers setup RPCs", () => {
  const methods: string[] = [];
  const server = {
    registerSettings: () => {
      methods.push("settings");
      return { read: async () => ({ status: "ready", revision: "r1", values: preferencesSchema.parse({}) }) };
    },
    handle: (contract: { name: string }) => {
      methods.push(contract.name);
    },
  } as unknown as PluginServerContext;
  const cleanup = contributeSettings(server);
  assert.deepEqual(methods, ["settings"]);
  cleanup!();
});
