import { findSvgIconProblem } from "@getpaseo/plugin";
import assert from "node:assert/strict";
import test from "node:test";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React, { type ReactElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";

import { projectRoot, loadFeatures, renderEntry } from "../tools/features.mjs";
import { createFeature } from "../tools/new-feature.mjs";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function uiFixture(t: { after(fn: () => Promise<void>): void }, populated = true, allSettings = false) {
  const root = await mkdtemp(path.join(tmpdir(), "zeonest-ui-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const item of ["shell", "kit"]) {
    await cp(path.join(projectRoot, item), path.join(root, item), { recursive: true });
  }
  await symlink(path.join(projectRoot, "node_modules"), path.join(root, "node_modules"), "dir");
  await mkdir(path.join(root, "features"));
  if (populated) {
    for (const id of ["alpha", "beta"]) {
      await createFeature(root, {
        id,
        name: id === "alpha" ? "功能甲" : "功能乙",
        description: id === "alpha"
          ? "在侧边栏管理甲功能的全部 Pi 扩展配置，支持一键切换与校验。"
          : "在时间线展示乙功能的 API 请求详情与响应摘要，支持分页回看。",
        version: "1.2.3",
        tags: id === "alpha" ? ["配置与服务", "Pi", "侧边栏"] : ["对话展示", "通用", "时间线"],
        author: "测试作者",
      }, "both", id === "alpha" || allSettings);
      await writeFile(
        path.join(root, "features", id, "client/index.ts"),
        `import type { PluginClientContext } from "@getpaseo/plugin/client"; export default (client: PluginClientContext) => { const removeCommand = client.addCommandCenterItem({ id: "${id}-command", title: "${id}", icon: "Blocks", context: "global", onSelect({ openSettings }) { openSettings("${id}-settings"); } }); const removeAction = client.addAction({ id: "${id}.open", title: "${id}", icon: "Blocks", context: "global", run({ openSettings }) { openSettings("${id}-settings"); } }); const removeActionCmd = client.addCommandCenterItem({ id: "${id}-action-command", action: "${id}.open" }); const removeNotification = client.onNotificationOpen(({ event, openSettings }) => { openSettings(typeof event.data?.settingsId === "string" ? event.data.settingsId : "${id}-settings"); }); const removeFooter = client.addChatFooterItem?.({ id: "${id}-footer", Component: () => null }); const removeSidebarViewSub = client.sidebarView?.subscribe(() => {}); return () => { removeSidebarViewSub?.(); removeFooter?.(); removeNotification?.(); removeActionCmd?.(); removeAction?.(); removeCommand?.(); }; };`,
      );
    }
  }
  const outfile = path.join(root, "ui-test.mjs");
  await build({
    absWorkingDir: root,
    stdin: {
      contents: renderEntry(await loadFeatures(root), "client") + '\nimport { FeatureManager as RawFeatureManager } from "./shell/client/feature-manager"; import { useSettings } from "@getpaseo/plugin/client"; export const FeatureManager = (props) => RawFeatureManager({...props, settings: useSettings(), featureCatalog, featureSettingsScreens}); export { setSettingsState } from "@getpaseo/plugin/client";',
      resolveDir: root, loader: "ts",
    },
    outfile, bundle: true, format: "esm", platform: "node", packages: "external",
    jsx: "automatic", logLevel: "silent",
    plugins: [{
      name: "native-host-test-adapter",
      setup(builder) {
        builder.onResolve({ filter: /^(@getpaseo\/plugin\/client(?:\/ui)?|react-native)$/ }, ({ path: p }) => ({ path: p, namespace: "test-host" }));
        builder.onLoad({ filter: /.*/, namespace: "test-host" }, ({ path: p }) => ({
          resolveDir: root,
          contents: p === "@getpaseo/plugin/client"
            ? 'import { useSyncExternalStore } from "react"; let state; const listeners = new Set(); export function setSettingsState(next) { state = next; for (const l of listeners) l(); } export function useSettings() { return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state, () => state); }'
            : p === "react-native"
              ? 'export const ActivityIndicator = "ActivityIndicator", Modal = "Modal", View = "View", Text = "Text", Switch = "Switch", Pressable = "Pressable"; export const StyleSheet = { create: (styles) => styles, absoluteFillObject: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } }; export const useWindowDimensions = () => ({ width: 1000, height: 800 });'
              : ["Icon", "TextInput", "ScrollView", "SettingsAction", "SettingsCard", "SettingsRow", "SettingsSection", "SettingsSwitch"]
                .map((name) => "export const " + name + " = " + JSON.stringify(name) + ";").join("\n"),
          loader: "js",
        }));
      },
    }],
  });
  return import(pathToFileURL(outfile).href);
}

type Node = ReactElement<Record<string, any>, string>;
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, any>;
  if ("props" in record) {
    const childList = "children" in record ? record.children : record.props?.children;
    return [record as Node, ...nodes(childList)];
  }
  return [];
}
function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (value && typeof value === "object") {
    const record = value as Record<string, any>;
    if ("children" in record) return text(record.children);
    if ("props" in record) return text(record.props?.children);
  }
  return "";
}

const colors = Object.fromEntries([
  "surface0", "surface1", "surface2", "border", "foreground", "foregroundMuted",
  "accent", "accentForeground", "statusSuccess", "statusWarning", "statusDanger",
].map((key) => [key, "theme-" + key]));
const props = {
  theme: { colors }, layout: { compact: false, platform: "web" }, host: { id: "host-a", label: "A" },
  runtime: { status: "ready", enabledIds: [], error: null, featureErrors: {} }, openSettings: (_id: string) => {},
  reloadState: { status: "idle", message: null }, reloadPlugin: () => {}, width: 720, query: "", setQuery: (_query: string) => {},
  statusFilter: "all" as const, setStatusFilter: (_filter: string) => {},
};

function readySettings(overrides = {}) {
  return {
    status: "ready", revision: "revision-1", values: { enabled: {} },
    saving: false, saveError: null, save: async () => true, reset: async () => true, reload: async () => {},
    ...overrides,
  };
}

async function renderManager(Component: React.ComponentType<any>, elementProps: any) {
  let root!: ReactTestRenderer;
  await act(async () => { root = create(React.createElement(Component, elementProps)); });
  return root;
}

function findSwitches(root: ReactTestRenderer) {
  return root.root.findAll((node) => String(node.type) === "Pressable" && node.props.accessibilityRole === "switch");
}

function findSwitch(root: ReactTestRenderer, testID: string) {
  return root.root.find((node) => String(node.type) === "Pressable" && node.props.testID === testID);
}

function findFeatureCards(root: ReactTestRenderer) {
  return root.root.findAll((node) =>
    String(node.type) === "View" &&
    typeof node.props.testID === "string" &&
    node.props.testID.startsWith("zeonest-feature-") &&
    node.props.testID !== "zeonest-feature-grid" &&
    node.props.testID !== "zeonest-feature-groups" &&
    !node.props.testID.startsWith("zeonest-feature-icon-") &&
    !node.props.testID.startsWith("zeonest-feature-switch-") &&
    !node.props.testID.startsWith("zeonest-feature-error-"),
  );
}

test("empty shell renders an honest empty state without fictitious feature switches", async (t) => {
  const ui = await uiFixture(t, false);
  ui.setSettingsState(readySettings());
  const root = await renderManager(ui.FeatureManager, props);
  try {
    const tree = root.toJSON();
    assert.match(text(tree), /尚未集成子功能/);
    assert.equal(findSwitches(root).length, 0);
    assert.equal(nodes(tree).some((node) => node.type === "Switch" || node.type === "TextInput"), false);
  } finally {
    await act(async () => root.unmount());
  }
});

test("feature UI displays all metadata, pending state, revert action and settings even while disabled", async (t) => {
  const ui = await uiFixture(t);
  const saves: unknown[] = [];
  ui.setSettingsState(readySettings({
    values: { enabled: { removed: true, beta: true }, sidebar: { pinned: { x: true }, hoverExpand: true, order: [] } },
    save: async (...args: unknown[]) => { saves.push(args); return true; },
  }));
  let opened = "";
  const root = await renderManager(ui.FeatureManager, { ...props, openSettings: (id: string) => { opened = id; } });
  try {
    const visible = text(root.toJSON());
    assert.match(visible, /1 项开关待生效/);
    assert.match(visible, /v1\.2\.3 · 测试作者/);
    assert.match(visible, /未启用 · 待启用/);
    const openBtn = root.root.findByProps({ accessibilityLabel: "功能甲：打开配置" });
    openBtn.props.onPress();
    assert.equal(opened, "alpha");

    // Revert pending switches restores known features to live runtime snapshot while preserving unknown IDs and sidebar.
    const revertBtn = root.root.findByProps({ testID: "zeonest-revert-pending-button" });
    revertBtn.props.onPress();
    assert.deepEqual(saves, [[
      {
        enabled: { removed: true, alpha: false, beta: false },
        sidebar: { pinned: { x: true }, hoverExpand: true, order: [] },
      },
      "revision-1",
    ]]);
  } finally {
    await act(async () => root.unmount());
  }
});

test("feature names appear once as headings; domain grouping, flat toggle and grid adapt to width and compact layout", async (t) => {
  const ui = await uiFixture(t);
  ui.setSettingsState(readySettings());
  for (const [compact, width, cardWidth] of [[false, 720, 355], [false, 540, "100%"], [true, 720, "100%"]] as const) {
    const root = await renderManager(ui.FeatureManager, { ...props, layout: { ...props.layout, compact }, width });
    try {
      // Defaults to domain-grouped view with canonical ordering (对话展示 before 配置与服务)
      const groups = root.root.findByProps({ testID: "zeonest-feature-groups" });
      const groupIds = groups.children
        .filter((c): c is any => typeof c === "object" && c !== null)
        .map((c: any) => c.props.testID);
      assert.deepEqual(groupIds, ["zeonest-domain-group-对话展示", "zeonest-domain-group-配置与服务"]);

      // One-click switch to flat grid
      await act(async () => {
        root.root.findByProps({ testID: "zeonest-view-flat" }).props.onPress();
      });
      assert.ok(root.root.findByProps({ testID: "zeonest-feature-grid" }));
      const cards = findFeatureCards(root);
      assert.equal(cards.length, 2);
      for (const [index, [name, description]] of ([
        ["功能甲", "在侧边栏管理甲功能的全部 Pi 扩展配置，支持一键切换与校验。"],
        ["功能乙", "在时间线展示乙功能的 API 请求详情与响应摘要，支持分页回看。"],
      ] as const).entries()) {
        const card = cards[index]!;
        assert.equal(card.props.style.width, cardWidth);
        const headings = card.findAll((n: any) => n.props.accessibilityRole === "header");
        assert.deepEqual(headings.map((h: any) => text(h.props.children)), [name]);
        assert.match(text(card.props.children), new RegExp(description));
      }
      // Never uses raw RN Switch (hardcoded teal thumb)
      assert.equal(nodes(root.toJSON()).some((node) => node.type === "Switch"), false);
    } finally {
      await act(async () => root.unmount());
    }
  }
});

test("search matches feature ID, tags, author and supports clear button, collapsible tag drawer and status filters", async (t) => {
  const ui = await uiFixture(t);
  ui.setSettingsState(readySettings({ values: { enabled: { alpha: true, beta: false } } }));
  const runtime = { status: "ready" as const, enabledIds: ["alpha"], error: null, featureErrors: {} };
  const findCardIds = (root: ReactTestRenderer) =>
    findFeatureCards(root).map((node) => node.props.testID);

  for (const [query, expected] of [
    [" ALPHA ", ["alpha"]],
    ["beta", ["beta"]],
    ["侧边栏", ["alpha"]],
    ["时间线", ["beta"]],
    ["测试作者", ["beta", "alpha"]],
    ["未匹配", []],
  ] as const) {
    const root = await renderManager(ui.FeatureManager, { ...props, runtime, query });
    try {
      assert.deepEqual(findCardIds(root), expected.map((id) => `zeonest-feature-${id}`));
      if (!expected.length) assert.match(text(root.toJSON()), /没有匹配的功能/);
    } finally {
      await act(async () => root.unmount());
    }
  }

  // Clear button, default-collapsed tag drawer, card tag & drawer tag click, status filter pills
  let currentQuery = "alpha";
  let currentFilter = "all";
  let currentTag: string | null = null;
  const root = await renderManager(ui.FeatureManager, {
    ...props,
    runtime,
    query: currentQuery,
    setQuery: (q: string) => { currentQuery = q; },
    statusFilter: currentFilter,
    setStatusFilter: (f: string) => { currentFilter = f; },
    tagFilter: currentTag,
    setTagFilter: (tag: string | null) => { currentTag = tag; },
  });
  try {
    // Tag drawer is collapsed by default on wide screens too
    const drawerToggle = root.root.findByProps({ testID: "zeonest-tag-filters-toggle" });
    assert.equal(drawerToggle.props.accessibilityState.expanded, false);
    assert.equal(root.root.findAllByProps({ testID: "zeonest-tag-filter-通用" }).length, 0);

    root.root.findByProps({ testID: "zeonest-search-clear" }).props.onPress();
    assert.equal(currentQuery, "");
    root.root.findByProps({ testID: "zeonest-tag-alpha-Pi" }).props.onPress();
    assert.equal(currentTag, "Pi");
    assert.equal(currentQuery, "");

    // Expand tag drawer and pick tag from grouped drawer
    await act(async () => { drawerToggle.props.onPress(); });
    assert.equal(root.root.findByProps({ testID: "zeonest-tag-filters-toggle" }).props.accessibilityState.expanded, true);
    root.root.findByProps({ testID: "zeonest-tag-filter-通用" }).props.onPress();
    assert.equal(currentTag, "通用");
    root.root.findByProps({ testID: "zeonest-filter-running" }).props.onPress();
    assert.equal(currentFilter, "running");
  } finally {
    await act(async () => root.unmount());
  }

  // Exact tag filter "Pi" matches only alpha and surfaces active tag chip even when drawer is collapsed.
  const piOnly = await renderManager(ui.FeatureManager, {
    ...props,
    runtime,
    tagFilter: "Pi",
    setTagFilter: (tag: string | null) => { currentTag = tag; },
  });
  try {
    assert.deepEqual(findCardIds(piOnly), ["zeonest-feature-alpha"]);
    assert.equal(piOnly.root.findAllByProps({ testID: "zeonest-tag-filter-Pi" }).length, 0);
    piOnly.root.findByProps({ testID: "zeonest-tag-filter-clear" }).props.onPress();
    assert.equal(currentTag, null);
  } finally {
    await act(async () => piOnly.unmount());
  }

  // Combining tagFilter + statusFilter + query yields empty state and reset clears all three.
  let resetQuery = "配置";
  let resetStatus = "disabled";
  let resetTag: string | null = "Pi";
  const combinedEmpty = await renderManager(ui.FeatureManager, {
    ...props,
    runtime,
    query: resetQuery,
    setQuery: (q: string) => { resetQuery = q; },
    statusFilter: resetStatus,
    setStatusFilter: (f: string) => { resetStatus = f; },
    tagFilter: resetTag,
    setTagFilter: (tag: string | null) => { resetTag = tag; },
  });
  try {
    assert.deepEqual(findCardIds(combinedEmpty), []);
    combinedEmpty.root.findByProps({ testID: "zeonest-reset-filters" }).props.onPress();
    assert.equal(resetQuery, "");
    assert.equal(resetStatus, "all");
    assert.equal(resetTag, null);
  } finally {
    await act(async () => combinedEmpty.unmount());
  }

  // Compact layout also collapses tag drawer by default, surfaces active tag chip, and expands on tap.
  const compactView = await renderManager(ui.FeatureManager, {
    ...props,
    layout: { ...props.layout, compact: true },
    width: 390,
    runtime,
    tagFilter: "Pi",
    setTagFilter: (tag: string | null) => { currentTag = tag; },
  });
  try {
    const toggle = compactView.root.findByProps({ testID: "zeonest-tag-filters-toggle" });
    assert.equal(toggle.props.accessibilityState.expanded, false);
    assert.equal(compactView.root.findAllByProps({ testID: "zeonest-tag-filter-Pi" }).length, 0);
    assert.ok(compactView.root.findByProps({ testID: "zeonest-tag-filter-clear" }));
    await act(async () => { toggle.props.onPress(); });
    assert.equal(compactView.root.findByProps({ testID: "zeonest-tag-filters-toggle" }).props.accessibilityState.expanded, true);
    assert.ok(compactView.root.findByProps({ testID: "zeonest-tag-filter-Pi" }));
  } finally {
    await act(async () => compactView.unmount());
  }

  const runningOnly = await renderManager(ui.FeatureManager, { ...props, runtime, statusFilter: "running" });
  try {
    assert.deepEqual(findCardIds(runningOnly), ["zeonest-feature-alpha"]);
  } finally {
    await act(async () => runningOnly.unmount());
  }
});

test("theme-adaptive switch adapts across light/dark palettes, saves full document and preserves unknown switches", async (t) => {
  const ui = await uiFixture(t);
  const calls: unknown[] = [];
  ui.setSettingsState(readySettings({
    values: { enabled: { removed: true, beta: false } },
    save: async (...args: unknown[]) => { calls.push(args); return true; },
  }));
  const customTheme = {
    colors: {
      surface0: "#0E131B",
      surface1: "#151C28",
      surface2: "#1E2837",
      border: "#273447",
      foreground: "#F1F5F9",
      foregroundMuted: "#94A3B8",
      accent: "#4B8BFF",
      accentForeground: "#FFFFFF",
      statusSuccess: "#34D399",
      statusWarning: "#F59E0B",
      statusDanger: "#F87171",
    },
  };
  const root = await renderManager(ui.FeatureManager, { ...props, theme: customTheme });
  try {
    const alphaSwitch = findSwitch(root, "zeonest-feature-switch-alpha");
    const offStyle = alphaSwitch.props.style({ pressed: false });
    assert.equal(offStyle.width, 34);
    assert.equal(offStyle.height, 20);
    assert.notEqual(offStyle.backgroundColor, "#009688");
    alphaSwitch.props.onPress();
    assert.deepEqual(calls, [[{ enabled: { removed: true, beta: false, alpha: true } }, "revision-1"]]);
  } finally {
    await act(async () => root.unmount());
  }

  // Enabled switch uses active theme accent and accentForeground on thumb
  ui.setSettingsState(readySettings({ values: { enabled: { alpha: true } } }));
  const onRoot = await renderManager(ui.FeatureManager, { ...props, theme: customTheme });
  try {
    const alphaSwitch = findSwitch(onRoot, "zeonest-feature-switch-alpha");
    const onStyle = alphaSwitch.props.style({ pressed: false });
    assert.equal(onStyle.backgroundColor, "#4B8BFF");
    assert.equal(onStyle.justifyContent, "flex-end");
    const thumb = alphaSwitch.findByType("View" as never);
    assert.equal(thumb.props.style.backgroundColor, "#FFFFFF");
  } finally {
    await act(async () => onRoot.unmount());
  }
});

test("loading/saving/invalid states never offer an enabled switch; invalid reset is explicit", async (t) => {
  const ui = await uiFixture(t);
  for (const settings of [{ status: "loading" }, readySettings({ saving: true })]) {
    ui.setSettingsState(settings);
    const root = await renderManager(ui.FeatureManager, props);
    try {
      const switches = findSwitches(root);
      assert.equal(switches.length, 2);
      assert.ok(switches.every((node) => node.props.disabled === true));
    } finally {
      await act(async () => root.unmount());
    }
  }
  let resets = 0;
  ui.setSettingsState(readySettings({ status: "invalid", error: "schema invalid", reset: async () => { resets++; } }));
  const root = await renderManager(ui.FeatureManager, props);
  try {
    const reset = root.root.findByProps({ actionLabel: "重置开关" });
    assert.equal(resets, 0);
    reset.props.onPress();
    assert.equal(resets, 1);
  } finally {
    await act(async () => root.unmount());
  }
});

test("conflict errors allow reload, per-feature errors show on card and startup failures offer retry", async (t) => {
  const ui = await uiFixture(t);
  let reloads = 0;
  let retries = 0;
  ui.setSettingsState(readySettings({ saveError: "revision conflict", reload: async () => { reloads++; } }));
  const root = await renderManager(ui.FeatureManager, {
    ...props,
    layout: { compact: true, platform: "ios" },
    retryRuntime: () => { retries++; },
    runtime: { status: "error", error: "startup failed", enabledIds: [], featureErrors: {} },
  });
  try {
    assert.match(text(root.toJSON()), /状态未确认/);
    assert.match(text(root.toJSON()), /启动失败：startup failed/);
    root.root.findByProps({ label: "revision conflict" }).props.onPress();
    assert.equal(reloads, 1);
    root.root.findByProps({ testID: "zeonest-retry-runtime-button" }).props.onPress();
    assert.equal(retries, 1);
    for (const node of nodes(root.toJSON()).filter((node) => node.type === "Text")) {
      assert.ok(node.props.style?.color?.startsWith("theme-"));
    }
  } finally {
    await act(async () => root.unmount());
  }

  // Per-feature startup error attribution
  ui.setSettingsState(readySettings({ values: { enabled: { alpha: true, beta: true } } }));
  const partialRoot = await renderManager(ui.FeatureManager, {
    ...props,
    runtime: { status: "ready", enabledIds: ["alpha"], error: null, featureErrors: { beta: "bad config" } },
  });
  try {
    assert.match(text(partialRoot.toJSON()), /1 项功能启动失败/);
    assert.match(text(partialRoot.root.findByProps({ testID: "zeonest-feature-error-beta" }).props.children), /bad config/);
  } finally {
    await act(async () => partialRoot.unmount());
  }
});

function fakeClient(onReload: () => Promise<{ error: string | null }> = async () => ({ error: null })) {
  const screens: string[] = [];
  const components = new Map<string, React.ComponentType<PluginSurfaceProps>>();
  const actions: { id: string; run?: (ctx: any) => void | Promise<void> }[] = [];
  const commands: { id: string; action?: string; onSelect?: (ctx: any) => void }[] = [];
  const notificationHandlers: ((ctx: any) => void | Promise<void>)[] = [];
  const chatFooterItems: { id: string; receiver: unknown }[] = [];
  const sidebarViewListeners: (() => void)[] = [];
  const removed: string[] = [];
  const opened: string[] = [];
  let resolve!: (value: { enabledIds: string[]; error: string | null; featureErrors?: Record<string, string> }) => void;
  let reject!: (error: Error) => void;
  let rpcFactory: (() => Promise<any>) | null = null;
  const resetReady = () => {
    const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
    rpcFactory = () => promise;
  };
  resetReady();
  const sidebarView = {
    isActive: () => false,
    select: async () => {},
    selectDefault: async () => {},
    toggle: async () => {},
    subscribe: (listener: () => void) => {
      sidebarViewListeners.push(listener);
      return () => { removed.push("sidebar-view-sub"); };
    },
  };
  const client = {
    sidebarView,
    addSettingsScreen: (screen: { id: string; Component: React.ComponentType<PluginSurfaceProps> }) => {
      screens.push(screen.id);
      components.set(screen.id, screen.Component);
      return () => { removed.push(screen.id); };
    },
    addAction: (action: { id: string; run?: (ctx: any) => void | Promise<void> }) => {
      actions.push(action);
      return () => { removed.push(action.id); };
    },
    addCommandCenterItem: (command: { id: string; action?: string; onSelect?: (ctx: any) => void }) => {
      commands.push(command);
      return () => { removed.push(command.id); };
    },
    addSlashCommand: (command: { name: string }) => {
      return () => { removed.push(command.name); };
    },
    addChatFooterItem(item: { id: string }) {
      chatFooterItems.push({ id: item.id, receiver: this });
      return () => { removed.push(item.id); };
    },
    onNotificationOpen: (handler: (ctx: any) => void | Promise<void>) => {
      notificationHandlers.push(handler);
      return () => { removed.push("notification-open"); };
    },
    openSettings: (id: string) => { opened.push(id); },
    rpc: (contract: { name: string }) => contract.name === "zeonest.shell.reload" ? onReload() : rpcFactory!(),
  };
  return {
    client, screens, actions, commands, notificationHandlers, chatFooterItems, sidebarViewListeners, removed, opened, components,
    resolve: (v: { enabledIds: string[]; error: string | null; featureErrors?: Record<string, string> }) => resolve(v),
    reject: (e: Error) => reject(e),
    resetReady,
  };
}

test("all child settings stay inside one menu entry, show feature status badge, receive native surface props and support transparent openSettings", async (t) => {
  const ui = await uiFixture(t, true, true);
  for (const compact of [false, true]) {
    ui.setSettingsState(readySettings());
    const fake = fakeClient();
    const cleanup = ui.default(fake.client);
    fake.resolve({ enabledIds: ["alpha"], error: null, featureErrors: {} });
    await new Promise((done) => setImmediate(done));
    const Component = fake.components.get("zeonest-features")!;
    const surfaceProps = {
      theme: props.theme, host: props.host, layout: { ...props.layout, compact },
      openScreen: () => {}, openSettings: () => {},
    };
    let root!: ReactTestRenderer;
    await act(async () => { root = create(React.createElement(Component, surfaceProps as unknown as PluginSurfaceProps)); });
    try {
      assert.deepEqual(fake.screens, ["zeonest-features"]);
      assert.deepEqual(fake.commands.map((c) => c.id), ["zeonest-settings", "alpha-command", "alpha-action-command"]);
      assert.equal(fake.chatFooterItems.length, 1);
      assert.equal(fake.chatFooterItems[0]?.id, "alpha-footer");
      assert.equal(fake.chatFooterItems[0]?.receiver, fake.client);
      assert.equal(fake.sidebarViewListeners.length, 1);
      const actionCmd = fake.commands.find((c) => c.id === "alpha-action-command")!;
      assert.equal(actionCmd.action, "alpha.open");
      assert.equal(actionCmd.onSelect, undefined);
      for (const [featureId, screen] of Object.entries(ui.featureSettingsScreens) as [string, { id: string; title: string; Component: React.ComponentType<PluginSurfaceProps> }][]) {
        assert.equal(root.root.findAllByType(screen.Component).length, 0);
        const action = root.root.findByProps({ accessibilityLabel: `${screen.title}：打开配置` });
        await act(async () => action.props.onPress());
        assert.deepEqual(root.root.findByType(screen.Component).props, surfaceProps);
        const badge = root.root.findByProps({ testID: "zeonest-child-settings-status" });
        assert.equal(badge.props.testID, "zeonest-child-settings-status");
        assert.match(JSON.stringify(root.toJSON()), featureId === "alpha" ? /运行中/ : /未启用/);
        assert.equal(findSwitches(root).length, 0);
        const back = root.root.findByProps({ accessibilityLabel: "返回功能集" });
        await act(async () => back.props.onPress());
        assert.equal(root.root.findAllByType(screen.Component).length, 0);
        assert.equal(findSwitches(root).length, 2);
      }

      // Transparent openSettings from feature command routes straight into alpha settings!
      const alphaCommand = fake.commands.find((c) => c.id === "alpha-command")!;
      await act(async () => {
        alphaCommand.onSelect!({ openSettings: fake.client.openSettings });
      });
      assert.deepEqual(fake.opened, ["zeonest-features"]);
      assert.equal(root.root.findAllByType(ui.featureSettingsScreens.alpha.Component).length, 1);
      assert.deepEqual(fake.screens, ["zeonest-features"]);

      // Return to list, then verify transparent openSettings from addAction!
      await act(async () => root.root.findByProps({ accessibilityLabel: "返回功能集" }).props.onPress());
      assert.equal(root.root.findAllByType(ui.featureSettingsScreens.alpha.Component).length, 0);
      const alphaAction = fake.actions.find((a) => a.id === "alpha.open")!;
      await act(async () => {
        await alphaAction.run!({ openSettings: fake.client.openSettings });
      });
      assert.deepEqual(fake.opened, ["zeonest-features", "zeonest-features"]);
      assert.equal(root.root.findAllByType(ui.featureSettingsScreens.alpha.Component).length, 1);

      // Return to list, then verify transparent openSettings from onNotificationOpen (child + external passthrough).
      await act(async () => root.root.findByProps({ accessibilityLabel: "返回功能集" }).props.onPress());
      assert.equal(root.root.findAllByType(ui.featureSettingsScreens.alpha.Component).length, 0);
      assert.equal(fake.notificationHandlers.length, 1);
      await act(async () => {
        await fake.notificationHandlers[0]!({
          event: { type: "opened", notificationId: "n-1", data: { settingsId: "alpha-settings" } },
          openSettings: fake.client.openSettings,
        });
      });
      assert.deepEqual(fake.opened, ["zeonest-features", "zeonest-features", "zeonest-features"]);
      assert.equal(root.root.findAllByType(ui.featureSettingsScreens.alpha.Component).length, 1);
      await act(async () => {
        await fake.notificationHandlers[0]!({
          event: { type: "opened", notificationId: "n-2", data: { settingsId: "other-host-settings" } },
          openSettings: fake.client.openSettings,
        });
      });
      assert.deepEqual(fake.opened, ["zeonest-features", "zeonest-features", "zeonest-features", "other-host-settings"]);
    } finally {
      await act(async () => root.unmount());
      await cleanup();
    }
    assert.ok(fake.removed.includes("alpha-footer"));
    assert.ok(fake.removed.includes("sidebar-view-sub"));
  }
});

test("web navigation resets the host scroller and restores both list scroll and search", async (t) => {
  const ui = await uiFixture(t);
  ui.setSettingsState(readySettings());
  const fake = fakeClient();
  const cleanup = ui.default(fake.client);
  fake.resolve({ enabledIds: [], error: null });
  const Component = fake.components.get("zeonest-features")!;
  const scroller = { scrollTop: 0 };
  const view = {
    parentElement: { parentElement: scroller },
    ownerDocument: { defaultView: { getComputedStyle: (node: unknown) => ({ overflowY: node === scroller ? "auto" : "visible" }) } },
  };
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(React.createElement(Component, props as unknown as PluginSurfaceProps), {
      createNodeMock: (element) => (element.props as { collapsable?: boolean }).collapsable === false ? view : null,
    });
  });
  try {
    await act(async () => root.root.findByProps({ accessibilityLabel: "搜索功能" }).props.onChangeText("alpha"));
    await act(async () => root.root.findByProps({ testID: "zeonest-tag-filters-toggle" }).props.onPress());
    await act(async () => root.root.findByProps({ testID: "zeonest-tag-filter-Pi" }).props.onPress());
    await act(async () => root.root.findByProps({ testID: "zeonest-view-flat" }).props.onPress());
    for (const offset of [216, 483]) {
      scroller.scrollTop = offset;
      await act(async () => root.root.findByProps({ accessibilityLabel: "功能甲：打开配置" }).props.onPress());
      assert.equal(scroller.scrollTop, 0);
      scroller.scrollTop = 830;
      await act(async () => root.root.findByProps({ accessibilityLabel: "返回功能集" }).props.onPress());
      assert.equal(scroller.scrollTop, offset);
      assert.equal(root.root.findByProps({ accessibilityLabel: "搜索功能" }).props.value, "alpha");
      assert.ok(root.root.findByProps({ testID: "zeonest-tag-filter-clear" }));
      assert.equal(root.root.findByProps({ testID: "zeonest-view-flat" }).props.accessibilityState.selected, true);
    }
  } finally {
    await act(async () => root.unmount());
    await cleanup();
  }
});

test("native navigation opens a fresh scroller and remounts the list at its captured offset", async (t) => {
  const ui = await uiFixture(t);
  ui.setSettingsState(readySettings());
  for (const platform of ["ios", "android"]) {
    const fake = fakeClient();
    const cleanup = ui.default(fake.client);
    fake.resolve({ enabledIds: [], error: null });
    const Component = fake.components.get("zeonest-features")!;
    const surface = { ...props, layout: { compact: true, platform } } as unknown as PluginSurfaceProps;
    let root!: ReactTestRenderer;
    await act(async () => { root = create(React.createElement(Component, surface)); });
    try {
      const scroll = () => root.root.findByProps({ testID: "zeonest-settings-scroll" });
      assert.equal(scroll().props.contentOffset.y, 0);
      scroll().props.onScroll({ nativeEvent: { contentOffset: { y: 269 } } });
      await act(async () => root.root.findByProps({ accessibilityLabel: "功能甲：打开配置" }).props.onPress());
      assert.equal(scroll().props.contentOffset.y, 0);
      assert.equal(scroll().props.onScroll, undefined);
      await act(async () => root.root.findByProps({ accessibilityLabel: "返回功能集" }).props.onPress());
      assert.equal(scroll().props.contentOffset.y, 269);
    } finally {
      await act(async () => root.unmount());
      await cleanup();
    }
  }
});

test("child settings remain reachable while shell settings and startup are loading or failed, and runtime error can retry", async (t) => {
  const ui = await uiFixture(t);
  t.mock.method(console, "error", () => {});
  for (const status of ["loading", "invalid", "error"]) {
    ui.setSettingsState(status === "loading" ? { status } : readySettings({ status, error: "settings failed" }));
    const fake = fakeClient();
    const cleanup = ui.default(fake.client);
    if (status !== "loading") fake.resolve({ enabledIds: [], error: "startup failed" });
    const Component = fake.components.get("zeonest-features")!;
    let root!: ReactTestRenderer;
    await act(async () => { root = create(React.createElement(Component, props as unknown as PluginSurfaceProps)); });
    try {
      const action = root.root.findByProps({ accessibilityLabel: "功能甲：打开配置" });
      await act(async () => action.props.onPress());
      assert.equal(root.root.findAllByType(ui.featureSettingsScreens.alpha.Component).length, 1);
      const back = root.root.findByProps({ accessibilityLabel: "返回功能集" });
      await act(async () => back.props.onPress());
      assert.equal(root.root.findAllByType(ui.featureSettingsScreens.alpha.Component).length, 0);
      assert.match(JSON.stringify(root.toJSON()), status === "loading" ? /正在读取运行状态/ : /startup failed/);
      if (status === "error") {
        fake.resetReady();
        await act(async () => {
          root.root.findByProps({ testID: "zeonest-retry-runtime-button" }).props.onPress();
          fake.resolve({ enabledIds: ["alpha"], error: null });
          await new Promise((done) => setImmediate(done));
        });
        assert.match(JSON.stringify(root.toJSON()), /运行正常/);
      }
      assert.deepEqual(fake.opened, []);
      assert.deepEqual(fake.screens, ["zeonest-features"]);
    } finally {
      await act(async () => root.unmount());
      fake.resolve({ enabledIds: [], error: null });
      await cleanup();
    }
  }
});

test("client starts only the server snapshot and registers a single settings screen", async (t) => {
  const ui = await uiFixture(t);
  ui.setSettingsState(readySettings({ values: { enabled: { beta: true } } }));
  const fake = fakeClient();
  const cleanup = ui.default(fake.client);
  assert.deepEqual(fake.screens, ["zeonest-features"]);
  assert.deepEqual(fake.commands.map((c) => c.id), ["zeonest-settings"]);
  fake.resolve({ enabledIds: ["alpha"], error: null });
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(fake.commands.map((c) => c.id), ["zeonest-settings", "alpha-command", "alpha-action-command"]);
  await cleanup(); await cleanup();
  assert.deepEqual(fake.removed, ["sidebar-view-sub", "alpha-footer", "notification-open", "alpha-action-command", "alpha.open", "alpha-command", "zeonest-settings", "zeonest-features"]);
});

test("a late client snapshot after teardown cannot resurrect native contributions", async (t) => {
  const ui = await uiFixture(t);
  const fake = fakeClient();
  const cleanup = ui.default(fake.client);
  const closed = cleanup();
  fake.resolve({ enabledIds: ["alpha", "beta"], error: null });
  await closed;
  assert.deepEqual(fake.commands.map((c) => c.id), ["zeonest-settings"]);
  assert.deepEqual(fake.removed, ["zeonest-settings", "zeonest-features"]);
});

test("status banner is permanent and transitions cleanly across normal, loading, pending, reloading and error states", async (t) => {
  const ui = await uiFixture(t);
  let calls: number = 0;

  // Normal ready state
  ui.setSettingsState(readySettings());
  const readyRoot = await renderManager(ui.FeatureManager, { ...props, reloadPlugin: () => { calls++; } });
  try {
    assert.ok(readyRoot.root.findByProps({ testID: "zeonest-status-banner" }));
    assert.match(text(readyRoot.toJSON()), /运行正常/);
    assert.equal(readyRoot.root.findByProps({ testID: "zeonest-status-icon" }).findByType("Icon" as never).props.name, "CircleCheck");
    const btn = readyRoot.root.findByProps({ testID: "zeonest-reload-button" });
    assert.equal(btn.props.disabled, false);
    btn.props.onPress();
    assert.equal(calls, 1);
  } finally {
    await act(async () => readyRoot.unmount());
  }

  // Loading settings or runtime
  ui.setSettingsState({ status: "loading" });
  const loadingRoot = await renderManager(ui.FeatureManager, { ...props, reloadPlugin: () => { calls++; } });
  try {
    assert.equal(loadingRoot.root.findByProps({ testID: "zeonest-status-icon" }).findAllByType("ActivityIndicator" as never).length, 1);
    const btn = loadingRoot.root.findByProps({ testID: "zeonest-reload-button" });
    assert.equal(btn.props.disabled, true);
    btn.props.onPress();
    assert.equal(calls, 1);
  } finally {
    await act(async () => loadingRoot.unmount());
  }

  // Pending switches & saving/reloading locks
  for (const saving of [false, true]) {
    for (const running of [false, true]) {
      ui.setSettingsState(readySettings({ values: { enabled: { alpha: true } }, saving }));
      const root = await renderManager(ui.FeatureManager, {
        ...props,
        reloadState: { status: running ? "running" : "idle", message: null },
        reloadPlugin: () => { calls++; },
      });
      try {
        const iconBox = root.root.findByProps({ testID: "zeonest-status-icon" });
        if (running) {
          assert.equal(iconBox.findAllByType("ActivityIndicator" as never).length, 1);
          assert.match(text(root.toJSON()), /正在重新加载/);
        } else {
          assert.equal(iconBox.findByType("Icon" as never).props.name, "TriangleAlert");
          assert.match(text(root.toJSON()), /1 项开关待生效/);
        }
        const button = root.root.findByProps({ testID: "zeonest-reload-button" });
        assert.equal(button.props.disabled, saving || running);
        const before: number = calls;
        button.props.onPress();
        assert.equal(calls, before + (saving || running ? 0 : 1));
      } finally {
        await act(async () => root.unmount());
      }
    }
  }
});

async function mountShell(t: { after(fn: () => Promise<void>): void }, onReload: () => Promise<{ error: string | null }>) {
  const ui = await uiFixture(t);
  ui.setSettingsState(readySettings({ values: { enabled: { alpha: true } } }));
  const fake = fakeClient(onReload);
  const cleanup = ui.default(fake.client);
  fake.resolve({ enabledIds: [], error: null });
  const Component = fake.components.get("zeonest-features")!;
  let root!: ReactTestRenderer;
  await act(async () => { root = create(React.createElement(Component, props as unknown as PluginSurfaceProps)); });
  t.after(async () => {
    await act(async () => root.unmount());
    await cleanup();
  });
  const button = () => root.root.findByProps({ testID: "zeonest-reload-button" });
  const statusIcon = () => root.root.findByProps({ testID: "zeonest-status-icon" });
  return { root, button, statusIcon, cleanup, ui };
}

test("real settings hooks coalesce double clicks, lock switches, surface CLI errors and clear stale error on switch save", async (t) => {
  let finish!: (value: { error: string | null }) => void;
  let calls: number = 0;
  const { root, button, statusIcon } = await mountShell(t, () => {
    calls++;
    return new Promise((resolve) => { finish = resolve; });
  });
  await act(async () => {
    const press = button().props.onPress;
    press(); press();
  });
  assert.equal(calls, 1);
  assert.equal(button().props.disabled, true);
  assert.equal(statusIcon().findAll((node) => String(node.type) === "ActivityIndicator").length, 1);
  assert.match(JSON.stringify(root.toJSON()), /正在重新加载/);
  assert.ok(findSwitches(root).every((node) => node.props.disabled));
  await act(async () => { finish({ error: "CLI missing" }); });
  assert.match(JSON.stringify(root.toJSON()), /CLI missing/);
  assert.equal(statusIcon().find((node) => String(node.type) === "Icon").props.name, "CircleAlert");
  assert.equal(button().props.disabled, false);
  assert.ok(findSwitches(root).every((node) => !node.props.disabled));

  // Changing a switch clears the stale reload error banner so pending status is visible again.
  await act(async () => {
    findSwitch(root, "zeonest-feature-switch-alpha").props.onPress();
  });
  assert.doesNotMatch(JSON.stringify(root.toJSON()), /CLI missing/);

  await act(async () => { button().props.onPress(); finish({ error: null }); });
  assert.equal(calls, 2);
  assert.equal(statusIcon().findAll((node) => String(node.type) === "ActivityIndicator").length, 1);
  assert.doesNotMatch(JSON.stringify(root.toJSON()), /重载结果尚未确认|确认本次运行状态/);
});

test("self-reload RPC interruption stays in loading state until refresh, falls back on timeout and ignores teardown", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reject!: (error: Error) => void;
  const { root, button, statusIcon, cleanup } = await mountShell(t, () => new Promise((_resolve, fail) => { reject = fail; }));
  await act(async () => button().props.onPress());
  await act(async () => reject(new Error("Plugin stopped: zeonest")));
  assert.equal(statusIcon().findAll((node) => String(node.type) === "ActivityIndicator").length, 1);
  assert.equal(button().props.disabled, true);
  assert.ok(findSwitches(root).every((node) => node.props.disabled));
  assert.doesNotMatch(JSON.stringify(root.toJSON()), /重载结果尚未确认|重载成功/);
  await act(async () => { t.mock.timers.tick(30_000); });
  assert.match(JSON.stringify(root.toJSON()), /等待页面刷新超时/);
  assert.equal(button().props.disabled, false);
  await act(async () => button().props.onPress());
  await act(async () => { root.unmount(); await cleanup(); });
  await act(async () => reject(new Error("late disconnect")));
  t.mock.timers.tick(30_000);
  assert.equal(root.toJSON(), null);
});

async function sidebarFixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(path.join(tmpdir(), "zeonest-sidebar-ui-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const item of ["shell", "kit"]) {
    await cp(path.join(projectRoot, item), path.join(root, item), { recursive: true });
  }
  await symlink(path.join(projectRoot, "node_modules"), path.join(root, "node_modules"), "dir");
  await mkdir(path.join(root, "features"));
  for (const [id, name, label] of [["alpha", "功能甲", "甲面板"], ["beta", "功能乙", "乙面板"]] as const) {
    await createFeature(root, {
      id,
      name,
      description: `在侧边栏快速切换并管理 ${id} 的工作区视图与快捷操作入口。`,
      version: "1.0.0",
      tags: ["效率工具", "通用", "侧边栏"],
      author: "测试作者",
    }, "client", false);
    await writeFile(
      path.join(root, "features", id, "client/index.ts"),
      `import { createElement, useEffect } from "react";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Pressable, Text } from "react-native";
export const mountCounts: Record<string, number> = { alpha: 0, beta: 0 };
export const unmountCounts: Record<string, number> = { alpha: 0, beta: 0 };
function Item({ openScreen }: PluginSidebarItemProps) {
  useEffect(() => {
    const counts = (globalThis as any).__zeonestSidebarCounts;
    if (counts) counts.mount.${id}++;
    return () => { if (counts) counts.unmount.${id}++; };
  }, []);
  return createElement(Pressable, { testID: "feature-row-${id}", onPress: () => openScreen({ screenId: "${id}-screen" }) }, createElement(Text, null, "${label}"));
}
export default function contribute(client: PluginClientContext) {
  const removeScreen = client.addScreen({ id: "${id}-screen", title: "${label}", Component: () => null });
  const removeSidebar = client.addSidebarHeaderItem({ id: "${id}-sidebar", title: "${label}", Component: Item });
  return () => { removeSidebar?.(); removeScreen?.(); };
}`,
    );
  }
  const outfile = path.join(root, "sidebar-test.mjs");
  await build({
    absWorkingDir: root,
    stdin: {
      contents: renderEntry(await loadFeatures(root), "client") + '\nexport { setSettingsState } from "@getpaseo/plugin/client";\nexport { HOVER_OPEN_DELAY_MS, HOVER_CLOSE_DELAY_MS, HOVER_CLICK_GUARD_MS, resolveDropdownFrame, sortSidebarItems } from "./shell/client/sidebar-drawer";\nexport { buildZeonestMarkSvg } from "./shell/client/zeonest-icon";',
      resolveDir: root, loader: "ts",
    },
    outfile, bundle: true, format: "esm", platform: "node", packages: "external",
    jsx: "automatic", logLevel: "silent",
    plugins: [{
      name: "native-sidebar-test-adapter",
      setup(builder) {
        builder.onResolve({ filter: /^(@getpaseo\/plugin\/client(?:\/ui)?|react-native)$/ }, ({ path: p }) => ({ path: p, namespace: "test-host" }));
        builder.onLoad({ filter: /.*/, namespace: "test-host" }, ({ path: p }) => ({
          resolveDir: root,
          contents: p === "@getpaseo/plugin/client"
            ? 'import { useSyncExternalStore } from "react"; let state; const listeners = new Set(); export function setSettingsState(next) { state = next; for (const l of listeners) l(); } export function useSettings() { return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state, () => state); }'
            : p === "react-native"
              ? 'export const ActivityIndicator = "ActivityIndicator", Modal = "Modal", View = "View", Text = "Text", Switch = "Switch", Pressable = "Pressable"; export const StyleSheet = { create: (styles) => styles, absoluteFillObject: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } }; export const useWindowDimensions = () => ({ width: 1280, height: 800 });'
              : ["Icon", "TextInput", "ScrollView", "SettingsAction", "SettingsCard", "SettingsRow", "SettingsSection", "SettingsSwitch"]
                .map((name) => "export const " + name + " = " + JSON.stringify(name) + ";").join("\n"),
          loader: "js",
        }));
      },
    }],
  });
  return import(pathToFileURL(outfile).href);
}

test("shell aggregates sidebar items into one floating Modal drawer with hover/click, discoverable label, Escape close, live pin and ordering", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = await sidebarFixture(t);
  const saves: unknown[] = [];
  const baseSettings = () => readySettings({
    values: { enabled: { alpha: true, beta: true }, sidebar: { pinned: { removed: true }, hoverExpand: true, order: [] } },
    save: async (values: unknown, revision: string) => {
      saves.push([values, revision]);
      ui.setSettingsState(readySettings({ values, revision: "revision-2", save: baseSettings().save }));
      return true;
    },
  });
  ui.setSettingsState(baseSettings());

  const sidebarItems: { id: string; title: string; Component: React.ComponentType<any> }[] = [];
  const removed: string[] = [];
  const components = new Map<string, React.ComponentType<PluginSurfaceProps>>();
  let resolve!: (value: { enabledIds: string[]; error: string | null }) => void;
  const ready = new Promise((done) => { resolve = done; });
  const client = {
    addSettingsScreen: (screen: { id: string; Component: React.ComponentType<PluginSurfaceProps> }) => { components.set(screen.id, screen.Component); return () => { removed.push(screen.id); }; },
    addScreen: (screen: { id: string }) => () => { removed.push(screen.id); },
    addCommandCenterItem: (command: { id: string }) => () => { removed.push(command.id); },
    addSlashCommand: (command: { name: string }) => () => { removed.push(command.name); },
    addSidebarHeaderItem: (item: { id: string; title: string; Component: React.ComponentType<any> }) => {
      sidebarItems.push(item);
      return () => { removed.push(item.id); };
    },
    openSettings: () => {},
    rpc: () => ready,
  };

  const cleanup = ui.default(client);
  assert.equal(sidebarItems.length, 0);
  resolve({ enabledIds: ["alpha", "beta"], error: null });
  await new Promise((done) => setImmediate(done));

  assert.deepEqual(sidebarItems.map((item) => item.id), ["zeonest-sidebar"]);

  const openedScreens: unknown[] = [];
  const sidebarProps = {
    theme: props.theme,
    host: props.host,
    layout: { compact: false, platform: "web" },
    currentScreen: null,
    openScreen: (input: unknown) => { openedScreens.push(input); },
    openPopover: () => {},
  };

  let sidebarRoot!: ReactTestRenderer;
  await act(async () => {
    sidebarRoot = create(React.createElement(sidebarItems[0]!.Component, sidebarProps), {
      createNodeMock: (element) => (element.props as { collapsable?: boolean }).collapsable === false
        ? { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => cb(8, 128, 303, 26) }
        : null,
    });
  });

  try {
    const isDrawerOpen = () => sidebarRoot.root.findAllByType("Modal" as never).length === 1;

    // Initially mounted in hidden keeper while collapsed, with Zeonest brand icon and label ("Zeonest · 2").
    assert.equal(sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-idle-label" }).props.children, "Zeonest · 2");
    const brandIconWrap = sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-brand-icon" });
    const brandIcon = brandIconWrap.findByType("Icon" as never);
    assert.equal(typeof brandIcon.props.icon?.svg, "string");
    assert.equal(findSvgIconProblem(brandIcon.props.icon.svg), null);
    assert.equal(findSvgIconProblem(ui.buildZeonestMarkSvg("#0F4C81")), null);
    assert.equal(findSvgIconProblem(ui.buildZeonestMarkSvg("rgb(161, 165, 164)")), null);
    assert.equal(findSvgIconProblem(ui.buildZeonestMarkSvg("invalid\"color")), null);
    assert.equal(sidebarRoot.root.findAllByProps({ testID: "zeonest-sidebar-folded-keeper" }).length, 1);
    assert.equal(isDrawerOpen(), false);

    // Quick hover pass (< delay) does not open.
    const trigger = () => sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-drawer-trigger" });
    await act(async () => {
      trigger().props.onHoverIn();
      t.mock.timers.tick(ui.HOVER_OPEN_DELAY_MS - 30);
      trigger().props.onHoverOut();
      t.mock.timers.tick(100);
    });
    assert.equal(isDrawerOpen(), false);

    // Pressing mouse down during pending hover delay cancels hover auto-open so the click opens cleanly as click-pinned.
    await act(async () => {
      trigger().props.onHoverIn();
      t.mock.timers.tick(ui.HOVER_OPEN_DELAY_MS - 20);
      trigger().props.onPressIn();
      t.mock.timers.tick(ui.HOVER_OPEN_DELAY_MS);
    });
    assert.equal(isDrawerOpen(), false);
    await act(async () => { trigger().props.onPress(); });
    assert.equal(isDrawerOpen(), true);
    await act(async () => {
      sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-drawer-close-trigger" }).props.onPress();
    });
    assert.equal(isDrawerOpen(), false);
    await act(async () => { trigger().props.onHoverOut(); });

    // Sustained hover opens floating Modal anchored at trigger coordinates (escapes sidebar overflow clipping).
    await act(async () => {
      trigger().props.onHoverIn();
      t.mock.timers.tick(ui.HOVER_OPEN_DELAY_MS);
    });
    assert.equal(isDrawerOpen(), true);
    const surface = sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-drawer-surface" });
    assert.equal(surface.props.style.left, 8);
    assert.equal(surface.props.style.top, 128);
    assert.equal(surface.props.style.width, 303);

    // Dropdown menu is a plain View (never a Pressable wrapping nested SidebarRow Pressables) inside a continuous hover bridge.
    const menuCard = sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-drawer-menu" });
    assert.equal(menuCard.type, "View");
    assert.equal(menuCard.props.onHoverOut, undefined);
    assert.equal(sidebarRoot.root.findAllByProps({ testID: "zeonest-sidebar-drawer-bridge" }).length, 1);

    // Clicking the trigger right after hover auto-expanded promotes to click-pinned instead of immediately closing.
    const backdrop = () => sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-backdrop" });
    await act(async () => {
      t.mock.timers.tick(ui.HOVER_CLICK_GUARD_MS - 100);
      sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-drawer-close-trigger" }).props.onPress();
    });
    assert.equal(isDrawerOpen(), true);
    await act(async () => {
      backdrop().props.onHoverIn();
      t.mock.timers.tick(ui.HOVER_CLOSE_DELAY_MS + 100);
    });
    assert.equal(isDrawerOpen(), true);
    // Subsequent click on the now click-pinned trigger closes it.
    await act(async () => {
      sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-drawer-close-trigger" }).props.onPress();
    });
    assert.equal(isDrawerOpen(), false);
    await act(async () => { trigger().props.onHoverOut(); });

    // Re-open by hover; after guard expires, clicking trigger dismisses cleanly.
    await act(async () => {
      trigger().props.onHoverIn();
      t.mock.timers.tick(ui.HOVER_OPEN_DELAY_MS);
      t.mock.timers.tick(ui.HOVER_CLICK_GUARD_MS);
    });
    assert.equal(isDrawerOpen(), true);
    await act(async () => {
      sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-drawer-close-trigger" }).props.onPress();
    });
    assert.equal(isDrawerOpen(), false);
    await act(async () => { trigger().props.onHoverOut(); });

    // Hover open again and verify backdrop hover-close debounce & cancel.
    await act(async () => {
      trigger().props.onHoverIn();
      t.mock.timers.tick(ui.HOVER_OPEN_DELAY_MS);
    });
    assert.equal(isDrawerOpen(), true);

    // Leaving to backdrop schedules close; moving back off backdrop (onto surface/menu) cancels close; leaving again closes.
    await act(async () => {
      backdrop().props.onHoverIn();
      t.mock.timers.tick(ui.HOVER_CLOSE_DELAY_MS - 40);
      backdrop().props.onHoverOut();
      t.mock.timers.tick(ui.HOVER_CLOSE_DELAY_MS);
    });
    assert.equal(isDrawerOpen(), true);
    await act(async () => {
      backdrop().props.onHoverIn();
      t.mock.timers.tick(ui.HOVER_CLOSE_DELAY_MS);
    });
    assert.equal(isDrawerOpen(), false);

    // Click opens immediately, does not auto-close on hover out, auto-closes when folded item opens a screen.
    await act(async () => { trigger().props.onPress(); });
    assert.equal(isDrawerOpen(), true);
    await act(async () => {
      backdrop().props.onHoverIn();
      t.mock.timers.tick(ui.HOVER_CLOSE_DELAY_MS + 100);
    });
    assert.equal(isDrawerOpen(), true);
    await act(async () => {
      sidebarRoot.root.findByProps({ testID: "feature-row-alpha" }).props.onPress();
    });
    assert.deepEqual(openedScreens, [{ screenId: "alpha-screen" }]);
    assert.equal(isDrawerOpen(), false);

    // Reorder test works cleanly when Modal is opened.
    await act(async () => { trigger().props.onPress(); });
    assert.equal(isDrawerOpen(), true);
    await act(async () => {
      sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-drawer-close-trigger" }).props.onPress();
    });
    assert.equal(isDrawerOpen(), false);

    // When active screen belongs to a folded item, handle highlights with accent dot and "Zeonest · <title>".
    await act(async () => {
      sidebarRoot.update(React.createElement(sidebarItems[0]!.Component, {
        ...sidebarProps,
        currentScreen: { screenId: "alpha-screen", params: {} },
      }));
    });
    assert.equal(sidebarRoot.root.findAllByProps({ testID: "zeonest-sidebar-active-dot" }).length, 1);
    assert.equal(sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-active-label" }).props.children, "Zeonest · 甲面板");
    assert.equal(trigger().props.accessibilityState.selected, true);

    // Settings UI isolates plugin sidebar configuration in its own dedicated "插件配置 · 侧边栏" tab.
    const Settings = components.get("zeonest-features")!;
    let settingsRoot!: ReactTestRenderer;
    await act(async () => {
      settingsRoot = create(React.createElement(Settings, props as unknown as PluginSurfaceProps));
    });
    try {
      // Features tab is active by default; sidebar panel is isolated inside shell tab.
      assert.equal(settingsRoot.root.findByProps({ testID: "zeonest-tab-features" }).props.accessibilityState.selected, true);
      assert.equal(settingsRoot.root.findAllByProps({ testID: "zeonest-sidebar-settings" }).length, 0);

      // Switch to dedicated plugin config tab
      await act(async () => {
        settingsRoot.root.findByProps({ testID: "zeonest-tab-shell" }).props.onPress();
      });
      assert.equal(settingsRoot.root.findByProps({ testID: "zeonest-tab-shell" }).props.accessibilityState.selected, true);
      const sidebarCard = settingsRoot.root.findByProps({ testID: "zeonest-sidebar-settings" });
      assert.equal(sidebarCard.type, "View");
      assert.equal(settingsRoot.root.findAllByProps({ testID: "zeonest-sidebar-settings-body" }).length, 1);
      assert.equal(settingsRoot.root.findAllByProps({ testID: "zeonest-sidebar-pin-list" }).length, 1);
      // Uses ThemeSwitch (Pressable role=switch), never raw RN Switch
      assert.equal(nodes(settingsRoot.toJSON()).some((node) => node.type === "Switch"), false);

      // Reorder: move beta up above alpha and verify visible order inside opened drawer
      await act(async () => {
        settingsRoot.root.findByProps({ testID: "zeonest-sidebar-move-up-beta-sidebar" }).props.onPress();
      });
      assert.deepEqual((saves[0] as any)[0].sidebar.order, ["beta-sidebar", "alpha-sidebar"]);
      await act(async () => { trigger().props.onPress(); });
      const foldedOrder = sidebarRoot.root
        .findAll((node) => typeof node.props.testID === "string" && node.props.testID.startsWith("zeonest-sidebar-folded-") && node.props.testID !== "zeonest-sidebar-folded-keeper")
        .map((node) => node.props.testID);
      assert.deepEqual(foldedOrder, ["zeonest-sidebar-folded-beta-sidebar", "zeonest-sidebar-folded-alpha-sidebar"]);
      await act(async () => {
        sidebarRoot.root.findByProps({ testID: "zeonest-sidebar-drawer-close-trigger" }).props.onPress();
      });

      // Pin alpha outside
      await act(async () => {
        settingsRoot.root.findByProps({ testID: "zeonest-sidebar-pin-alpha-sidebar" }).props.onPress();
      });
      assert.equal(sidebarRoot.root.findAllByProps({ testID: "zeonest-sidebar-pinned-alpha-sidebar" }).length, 1);
      assert.equal(sidebarRoot.root.findAllByProps({ testID: "zeonest-sidebar-drawer-trigger" }).length, 1);
      assert.equal(sidebarRoot.root.findAllByProps({ testID: "zeonest-sidebar-active-dot" }).length, 0);

      // Disable hoverExpand via ThemeSwitch: hover no longer opens, click still opens
      await act(async () => {
        findSwitch(settingsRoot, "zeonest-sidebar-hover-switch").props.onPress();
      });
      await act(async () => {
        trigger().props.onHoverIn();
        t.mock.timers.tick(ui.HOVER_OPEN_DELAY_MS + 100);
      });
      assert.equal(isDrawerOpen(), false);
      await act(async () => { trigger().props.onPress(); });
      assert.equal(isDrawerOpen(), true);

      // Pinning the remaining item hides the drawer trigger completely.
      await act(async () => {
        settingsRoot.root.findByProps({ testID: "zeonest-sidebar-pin-beta-sidebar" }).props.onPress();
      });
      assert.equal(sidebarRoot.root.findAllByProps({ testID: "zeonest-sidebar-pinned-beta-sidebar" }).length, 1);
      assert.equal(sidebarRoot.root.findAllByProps({ testID: "zeonest-sidebar-drawer-trigger" }).length, 0);
    } finally {
      await act(async () => settingsRoot.unmount());
    }
  } finally {
    await act(async () => sidebarRoot.unmount());
    await cleanup();
  }
  assert.ok(removed.includes("zeonest-sidebar"));
});
