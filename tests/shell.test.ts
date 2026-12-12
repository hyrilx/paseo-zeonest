import assert from "node:assert/strict";
import test from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { contributeShell } from "../shell/server/shell";
import { collectCatalogTagGroups, groupFeaturesByDomain, resolveDomainIconName } from "../shell/shared/catalog";
import { createLifetime } from "../shell/shared/lifetime";
import { enabledFeatureIds, pendingFeatureIds } from "../shell/shared/selection";
import { shellSettings } from "../shell/shared/settings";
import { createRuntimeStore } from "../shell/client/runtime-store";
import { createSidebarRegistry } from "../shell/client/sidebar-store";

const catalog = [
  { id: "one", name: "One", description: "First", version: "0.1.0", tags: [], author: "test" },
  { id: "two", name: "Two", description: "Second", version: "0.1.0", tags: [], author: "test" },
];

test("missing switches are off, unknown and removed features never activate", () => {
  assert.deepEqual(enabledFeatureIds(catalog, {}), []);
  assert.deepEqual(enabledFeatureIds(catalog, { one: true, two: false, removed: true }), ["one"]);
});

test("pending changes include both activation and deactivation", () => {
  assert.deepEqual(pendingFeatureIds(catalog, { two: true }, ["one"]), ["one", "two"]);
  assert.deepEqual(pendingFeatureIds(catalog, { one: true }, ["one"]), []);
});

test("catalog tag groups follow ecosystem, domain, surface slots and sort by count", () => {
  assert.deepEqual(collectCatalogTagGroups([]), []);
  assert.deepEqual(collectCatalogTagGroups(catalog), []);
  const groups = collectCatalogTagGroups([
    { id: "a", name: "A", description: "A", version: "0.1.0", tags: ["对话展示", "Pi", "时间线"], author: "t" },
    { id: "b", name: "B", description: "B", version: "0.1.0", tags: ["对话展示", "通用", "侧边栏"], author: "t" },
    { id: "c", name: "C", description: "C", version: "0.1.0", tags: ["效率工具", "通用", "侧边栏"], author: "t" },
  ]);
  assert.deepEqual(groups, [
    { key: "ecosystem", label: "生态", tags: [{ tag: "通用", count: 2 }, { tag: "Pi", count: 1 }] },
    { key: "domain", label: "领域", tags: [{ tag: "对话展示", count: 2 }, { tag: "效率工具", count: 1 }] },
    { key: "surface", label: "入口", tags: [{ tag: "侧边栏", count: 2 }, { tag: "时间线", count: 1 }] },
  ]);
});

test("domain grouping orders canonical domains, appends custom and fallback buckets, and resolves domain icons", () => {
  assert.deepEqual(groupFeaturesByDomain([]), []);
  const grouped = groupFeaturesByDomain([
    { id: "untagged", name: "Untagged", description: "D", version: "0.1.0", tags: [], author: "t" },
    { id: "custom", name: "Custom", description: "D", version: "0.1.0", tags: ["自定义领域", "通用"], author: "t" },
    { id: "cfg", name: "Cfg", description: "D", version: "0.1.0", tags: ["配置与服务", "Pi"], author: "t" },
    { id: "dev", name: "Dev", description: "D", version: "0.1.0", tags: ["开发构建", "通用"], author: "t" },
    { id: "chat", name: "Chat", description: "D", version: "0.1.0", tags: ["对话展示", "Pi"], author: "t" },
  ]);
  assert.deepEqual(
    grouped.map((g) => ({ key: g.key, icon: g.icon, ids: g.features.map((f) => f.id) })),
    [
      { key: "开发构建", icon: "Hammer", ids: ["dev"] },
      { key: "对话展示", icon: "MessageSquare", ids: ["chat"] },
      { key: "配置与服务", icon: "SlidersHorizontal", ids: ["cfg"] },
      { key: "自定义领域", icon: "Blocks", ids: ["custom"] },
      { key: "其他", icon: "Blocks", ids: ["untagged"] },
    ],
  );
  assert.equal(resolveDomainIconName("效率工具"), "Zap");
  assert.equal(resolveDomainIconName("观测分析"), "Activity");
  assert.equal(resolveDomainIconName(null), "Blocks");
});

test("settings defaults cover switches and sidebar preferences (including order), preserve backward compatibility, and reject invalid values", () => {
  assert.deepEqual(shellSettings.schema.parse({}), {
    enabled: {},
    sidebar: { pinned: {}, hoverExpand: true, order: [] },
  });
  assert.deepEqual(shellSettings.schema.parse({ enabled: { one: true } }), {
    enabled: { one: true },
    sidebar: { pinned: {}, hoverExpand: true, order: [] },
  });
  assert.deepEqual(shellSettings.schema.parse({ sidebar: { pinned: { a: true }, hoverExpand: false } }), {
    enabled: {},
    sidebar: { pinned: { a: true }, hoverExpand: false, order: [] },
  });
  assert.equal(shellSettings.schema.safeParse({ enabled: { one: "yes" } }).success, false);
  assert.equal(shellSettings.schema.safeParse({ sidebar: { pinned: { one: "yes" } } }).success, false);
  assert.equal(shellSettings.schema.safeParse({ sidebar: { hoverExpand: "yes" } }).success, false);
  assert.equal(shellSettings.schema.safeParse({ sidebar: { order: [123] } }).success, false);
});

test("sidebar registry tracks items per installation with idempotent removal and title fallback", () => {
  const first = createSidebarRegistry();
  const second = createSidebarRegistry();
  let updates = 0;
  const stop = first.subscribe(() => { updates++; });
  const Dummy = () => null;
  const removeA = first.register("alpha", "功能甲", { id: "alpha-sidebar", title: "甲入口", Component: Dummy });
  const removeB = first.register("beta", "功能乙", { id: "beta-sidebar", title: "" as string, Component: Dummy });
  assert.equal(updates, 2);
  assert.deepEqual(first.getSnapshot().map(({ id, featureId, title }) => ({ id, featureId, title })), [
    { id: "alpha-sidebar", featureId: "alpha", title: "甲入口" },
    { id: "beta-sidebar", featureId: "beta", title: "功能乙" },
  ]);
  assert.deepEqual(second.getSnapshot(), []);
  const removeScreen = first.registerScreen("alpha", "alpha-screen");
  assert.equal(first.getFeatureIdForScreen("alpha-screen"), "alpha");
  assert.equal(second.getFeatureIdForScreen("alpha-screen"), undefined);
  removeScreen();
  removeScreen();
  assert.equal(first.getFeatureIdForScreen("alpha-screen"), undefined);
  removeA();
  removeA();
  assert.equal(updates, 3);
  assert.deepEqual(first.getSnapshot().map(({ id }) => id), ["beta-sidebar"]);
  stop();
  removeB();
  assert.equal(updates, 3);
  assert.deepEqual(first.getSnapshot(), []);
});

test("cleanup runs once in reverse order and continues after an error", async () => {
  const lifetime = createLifetime();
  const calls: number[] = [];
  lifetime.add(() => { calls.push(1); });
  lifetime.add(() => { calls.push(2); throw new Error("cleanup"); });
  lifetime.add(async () => { calls.push(3); });
  const disposal = lifetime.dispose();
  assert.equal(lifetime.closed, true);
  assert.equal(disposal, lifetime.dispose());
  await assert.rejects(disposal, AggregateError);
  assert.deepEqual(calls, [3, 2, 1]);
  assert.throws(() => lifetime.add(() => {}));
});

test("client runtime stores are installation-local and subscriptions are removable", () => {
  const first = createRuntimeStore();
  const second = createRuntimeStore();
  let updates = 0;
  const stop = first.subscribe(() => { updates++; });
  first.set({ status: "ready", enabledIds: ["one"], error: null, featureErrors: {} });
  assert.equal(updates, 1);
  assert.equal(second.getSnapshot().status, "loading");
  stop();
  first.set({ status: "error", enabledIds: [], error: "offline", featureErrors: {} });
  assert.equal(updates, 1);
});

test("business RPC declarations precede pending settings and stay guarded until activation", async () => {
  let release!: (value: unknown) => void;
  let active = false, closed = false;
  const handlers = new Map<string, Function>();
  const server = {
    registerSettings: () => ({ read: () => new Promise((resolve) => { release = resolve; }) }),
    handle: (contract: { name: string }, callback: Function) => handlers.set(contract.name, callback),
  } as unknown as PluginServerContext;
  const cleanup = contributeShell(server, catalog, { one: () => { active = true; return () => { active = false; }; } }, {}, {
    one: (native) => { assert.equal(native, server); native.handle({ name: "test.business" } as never, () => {
      if (!active || closed) throw new Error("disabled"); return {};
    }); return () => { closed = true; }; },
  });
  const published = new Set(handlers.keys());
  assert.ok(published.has("test.business"));
  assert.throws(() => handlers.get("test.business")!(), /disabled/);
  release({ status: "ready", values: { enabled: { one: true } } });
  assert.deepEqual(await handlers.get("zeonest.shell.runtime")!(), { enabledIds: ["one"], error: null, featureErrors: {} });
  assert.deepEqual(new Set(handlers.keys()), published);
  assert.deepEqual(handlers.get("test.business")!(), {});
  await cleanup(); await cleanup();
  assert.throws(() => handlers.get("test.business")!(), /disabled/);
});

test("server isolates per-feature registration and startup failures so healthy features continue running", async (t) => {
  t.mock.method(console, "error", () => {});
  const handlers = new Map<string, Function>();
  let oneActive = false;
  let twoStarted = false;
  const server = {
    registerSettings: () => ({
      read: async () => ({ status: "ready", revision: "1", values: { enabled: { one: true, two: true } } }),
    }),
    handle: (contract: { name: string }, callback: Function) => handlers.set(contract.name, callback),
  } as unknown as PluginServerContext;
  const cleanup = contributeShell(
    server,
    catalog,
    {
      one: () => { oneActive = true; return () => { oneActive = false; }; },
      two: () => { twoStarted = true; return () => {}; },
    },
    {
      two: () => { throw new Error("broken settings registration"); },
    },
    {},
  );
  const snapshot = await handlers.get("zeonest.shell.runtime")!();
  assert.deepEqual(snapshot, {
    enabledIds: ["one"],
    error: null,
    featureErrors: { two: "broken settings registration" },
  });
  assert.equal(oneActive, true);
  assert.equal(twoStarted, false);
  await cleanup();
  assert.equal(oneActive, false);
});

function fakeServer(read: () => Promise<unknown>) {
  let handler: (() => Promise<unknown>) | undefined;
  const server = {
    registerSettings: () => ({ read, subscribe: () => () => {} }),
    handle: (contract: { name: string }, callback: () => Promise<unknown>) => { if (contract.name === "zeonest.shell.runtime") handler = callback; },
  } as unknown as PluginServerContext;
  const cleanup = contributeShell(server, [], {}, {});
  return { cleanup, snapshot: () => handler!() };
}

test("server exposes a stable startup snapshot, not current desired switches", async () => {
  let reads = 0;
  const server = fakeServer(async () => {
    reads++;
    return { status: "ready", revision: "1", values: { enabled: { unknown: true } } };
  });
  assert.deepEqual(await server.snapshot(), { enabledIds: [], error: null, featureErrors: {} });
  await server.snapshot();
  assert.equal(reads, 1);
  await server.cleanup();
});

test("invalid settings remain invalid and the management RPC reports startup failure", async () => {
  const original = console.error;
  console.error = () => {};
  try {
    const server = fakeServer(async () => ({ status: "invalid", revision: "1", error: "bad settings" }));
    assert.deepEqual(await server.snapshot(), { enabledIds: [], error: "bad settings", featureErrors: {} });
    await server.cleanup();
  } finally { console.error = original; }
});

test("teardown during a pending read prevents delayed startup", async () => {
  let resolve!: (value: unknown) => void;
  const server = fakeServer(() => new Promise((done) => { resolve = done; }));
  const cleanup = server.cleanup();
  resolve({ status: "ready", revision: "1", values: { enabled: {} } });
  await cleanup;
  assert.deepEqual(await server.snapshot(), { enabledIds: [], error: null, featureErrors: {} });
});
