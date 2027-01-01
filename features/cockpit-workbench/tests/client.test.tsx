import assert from "node:assert/strict";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { projectRoot } from "../../../tools/features.mjs";
import {
  autoReadReceiptRpc,
  getAgentBriefRpc,
  respondPermissionRpc,
  secretStatusRpc,
  sendMessageRpc,
} from "../shared/contracts";
import {
  COCKPIT_BRIEF_PANEL_ID,
  COCKPIT_SETTINGS_ID,
  COCKPIT_SIDEBAR_ITEM_ID,
  COCKPIT_SIDEBAR_VIEW_ID,
  defaultCockpitPreferences,
} from "../shared/settings";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const THEME = {
  colors: {
    surface0: "#101216",
    surface1: "#171a21",
    surface2: "#202530",
    border: "#2c3240",
    foreground: "#eceff4",
    foregroundMuted: "#9aa5b8",
    accent: "#4c8bf5",
    accentForeground: "#ffffff",
    statusSuccess: "#34c759",
    statusWarning: "#f59e0b",
    statusDanger: "#ef4444",
  },
  fontSize: {
    sm: 11,
    base: 13,
    lg: 15,
    xl: 18,
    "2xl": 22,
    "3xl": 26,
    "4xl": 32,
    content: 14,
    code: 12,
  },
};

async function buildUiHarness(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(path.join(tmpdir(), "zeonest-cockpit-ui-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await cp(path.join(projectRoot, "kit"), path.join(root, "kit"), { recursive: true });
  await cp(
    path.join(projectRoot, "features", "cockpit-workbench"),
    path.join(root, "features", "cockpit-workbench"),
    { recursive: true },
  );
  await symlink(path.join(projectRoot, "node_modules"), path.join(root, "node_modules"), "dir");

  const outfile = path.join(root, "cockpit-ui-harness.mjs");
  await build({
    absWorkingDir: root,
    stdin: {
      contents: `
export { default as contributeClient } from "./features/cockpit-workbench/client/index.ts";
export { default as settingsScreen } from "./features/cockpit-workbench/client/settings.tsx";
export { CockpitSettings } from "./features/cockpit-workbench/client/ui/cockpit-settings.tsx";
export { shouldIgnoreCockpitShortcut, subscribeCockpitWebShortcuts } from "./features/cockpit-workbench/client/web.ts";
export {
  resetMockHost,
  setSettingsState,
  setRpcResponder,
  setRosterData,
  mutateAgentInPlaceKeepingRefOrder,
  setWorkspaceLayoutState,
  getLayoutOpenCalls,
  getToasts,
} from "@getpaseo/plugin/client";
`,
      resolveDir: root,
      loader: "ts",
    },
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    jsx: "automatic",
    logLevel: "silent",
    plugins: [
      {
        name: "cockpit-ui-host",
        setup(builder) {
          builder.onResolve(
            { filter: /^(@getpaseo\/plugin\/client(?:\/ui)?|react-native)$/ },
            ({ path: p }) => ({ path: p, namespace: "ui-host" }),
          );
          builder.onLoad({ filter: /.*/, namespace: "ui-host" }, ({ path: p }) => {
            if (p === "@getpaseo/plugin/client") {
              return {
                resolveDir: root,
                loader: "js",
                contents: `
import { useCallback, useSyncExternalStore } from "react";

let settingsState = null;
const settingsListeners = new Set();
let rpcResponder = async () => ({});
const toasts = [];

// Roster store that intentionally REUSES AgentRef[] array identity when only entity fields change!
let agentsById = new Map();
let workspacesById = new Map();
let projectsById = new Map();
let agentRefsByHost = new Map();
let workspaceRefsByHost = new Map();
let projectRefsByHost = new Map();
const rosterListeners = new Set();

let layoutStates = new Map();
const layoutListeners = new Set();
const layoutOpenCalls = [];

function emitRoster() {
  for (const l of rosterListeners) l();
}

export function resetMockHost() {
  settingsState = null;
  rpcResponder = async () => ({});
  toasts.length = 0;
  agentsById = new Map();
  workspacesById = new Map();
  projectsById = new Map();
  agentRefsByHost = new Map();
  workspaceRefsByHost = new Map();
  projectRefsByHost = new Map();
  layoutStates = new Map();
  layoutOpenCalls.length = 0;
}

export function setSettingsState(next) {
  settingsState = next;
  for (const l of settingsListeners) l();
}

export function setRpcResponder(fn) {
  rpcResponder = fn;
}

export function getToasts() {
  return toasts;
}

export function getLayoutOpenCalls() {
  return layoutOpenCalls;
}

export function setRosterData({ agents = [], workspaces = [], projects = [] }) {
  agentsById = new Map();
  workspacesById = new Map();
  projectsById = new Map();
  agentRefsByHost = new Map();
  workspaceRefsByHost = new Map();
  projectRefsByHost = new Map();

  for (const a of agents) {
    const ref = Object.freeze({ kind: "agent", key: a.hostId + ":" + a.id, hostId: a.hostId, id: a.id });
    agentsById.set(ref.key, { ...a, ref });
    const list = agentRefsByHost.get(a.hostId) ?? [];
    list.push(ref);
    agentRefsByHost.set(a.hostId, list);
  }
  for (const w of workspaces) {
    const ref = Object.freeze({ kind: "workspace", key: w.hostId + ":" + w.id, hostId: w.hostId, id: w.id });
    workspacesById.set(ref.key, { ...w, ref });
    const list = workspaceRefsByHost.get(w.hostId) ?? [];
    list.push(ref);
    workspaceRefsByHost.set(w.hostId, list);
  }
  for (const pr of projects) {
    const ref = Object.freeze({ kind: "project", key: pr.hostId + ":" + pr.id, hostId: pr.hostId, id: pr.id });
    projectsById.set(ref.key, { ...pr, ref });
    const list = projectRefsByHost.get(pr.hostId) ?? [];
    list.push(ref);
    projectRefsByHost.set(pr.hostId, list);
  }
  emitRoster();
}

// Simulates real Paseo query.js ref-sequence reuse while updating an entity's snapshot!
export function mutateAgentInPlaceKeepingRefOrder(hostId, agentId, patch) {
  const key = hostId + ":" + agentId;
  const prev = agentsById.get(key);
  if (!prev) return;
  agentsById.set(key, { ...prev, ...patch });
  emitRoster();
}

export function setWorkspaceLayoutState(workspaceId, state) {
  layoutStates.set(workspaceId, state);
  for (const l of layoutListeners) l();
}

const EMPTY_REFS = Object.freeze([]);
function selectRefs(mapByHost, query) {
  if (!query) return EMPTY_REFS;
  if (query.where && query.where({}) === false) return EMPTY_REFS;
  if (query.hosts && query.hosts.length === 1) {
    return mapByHost.get(query.hosts[0]) ?? EMPTY_REFS;
  }
  return EMPTY_REFS;
}

export function useAgents(query) {
  return useSyncExternalStore(
    (l) => { rosterListeners.add(l); return () => rosterListeners.delete(l); },
    () => selectRefs(agentRefsByHost, query),
    () => selectRefs(agentRefsByHost, query),
  );
}

export function useWorkspaces(query) {
  return useSyncExternalStore(
    (l) => { rosterListeners.add(l); return () => rosterListeners.delete(l); },
    () => selectRefs(workspaceRefsByHost, query),
    () => selectRefs(workspaceRefsByHost, query),
  );
}

export function useProjects(query) {
  return useSyncExternalStore(
    (l) => { rosterListeners.add(l); return () => rosterListeners.delete(l); },
    () => selectRefs(projectRefsByHost, query),
    () => selectRefs(projectRefsByHost, query),
  );
}

export function useAgent(ref) {
  return useSyncExternalStore(
    (l) => { rosterListeners.add(l); return () => rosterListeners.delete(l); },
    () => (ref && typeof ref === "object" ? agentsById.get(ref.key) ?? null : null),
    () => (ref && typeof ref === "object" ? agentsById.get(ref.key) ?? null : null),
  );
}

export function useWorkspace(ref) {
  return useSyncExternalStore(
    (l) => { rosterListeners.add(l); return () => rosterListeners.delete(l); },
    () => (ref && typeof ref === "object" ? workspacesById.get(ref.key) ?? null : null),
    () => (ref && typeof ref === "object" ? workspacesById.get(ref.key) ?? null : null),
  );
}

export function useProject(ref) {
  return useSyncExternalStore(
    (l) => { rosterListeners.add(l); return () => rosterListeners.delete(l); },
    () => (ref && typeof ref === "object" ? projectsById.get(ref.key) ?? null : null),
    () => (ref && typeof ref === "object" ? projectsById.get(ref.key) ?? null : null),
  );
}

export function useSettings() {
  return useSyncExternalStore(
    (l) => { settingsListeners.add(l); return () => settingsListeners.delete(l); },
    () => settingsState,
    () => settingsState,
  );
}

export function useRpc(contract) {
  return useCallback((input) => rpcResponder(contract.name, input), [contract.name]);
}

export function usePaseo() {
  return {
    agents: {
      ref: () => ({ detach: async () => {} }),
    },
  };
}

export function useWorkspaceLayout(workspaceId, selector) {
  const state = useSyncExternalStore(
    (l) => { layoutListeners.add(l); return () => layoutListeners.delete(l); },
    () => layoutStates.get(workspaceId) ?? { panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: false } },
    () => layoutStates.get(workspaceId) ?? { panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: false } },
  );
  if (typeof selector === "function") return selector(state);
  return {
    workspaceId,
    open: (target, options) => {
      layoutOpenCalls.push({ workspaceId, target, options });
      return { tabId: "tab-1", paneId: "explorer" };
    },
    get: () => state,
    explorer: { show() {}, hide() {}, toggle() {} },
  };
}
`,
              };
            }
            if (p === "@getpaseo/plugin/client/ui") {
              return {
                resolveDir: root,
                loader: "js",
                contents: `
import React from "react";
const comp = (name) => (props) => React.createElement(name, props, props?.children);
export const Icon = comp("Icon");
export const ProviderIcon = comp("ProviderIcon");
export const ProjectIcon = comp("ProjectIcon");
export const ScrollView = comp("ScrollView");
export const TextInput = comp("TextInput");
export const SidebarRow = comp("SidebarRow");
export const SettingsSection = comp("SettingsSection");
export const SettingsCard = comp("SettingsCard");
export const SettingsRow = comp("SettingsRow");
export const SettingsSwitch = comp("SettingsSwitch");
export const SettingsSelect = comp("SettingsSelect");
export const SettingsAction = comp("SettingsAction");
export const Modal = Object.assign(
  (props) => (props.open ? React.createElement("Modal", props, props.children) : null),
  { Content: comp("ModalContent") },
);
export function useToast() {
  return { show() {}, error() {} };
}
`,
              };
            }
            if (p === "react-native") {
              return {
                resolveDir: root,
                loader: "js",
                contents: `
export const View = "View";
export const Text = "Text";
export const Pressable = "Pressable";
export const TextInput = "TextInput";
export const Platform = { OS: "web" };
export const StyleSheet = { create: (s) => s };
`,
              };
            }
            return null;
          });
        },
      },
    ],
  });

  return import(pathToFileURL(outfile).href);
}

function collectText(renderer: ReactTestRenderer): string {
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === "string" || typeof node === "number") {
      parts.push(String(node));
      return;
    }
    if (!node || typeof node !== "object") return;
    const el = node as { children?: unknown[] };
    if (Array.isArray(el.children)) {
      for (const child of el.children) walk(child);
    }
  };
  walk(renderer.toJSON());
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function instanceText(node: unknown): string {
  const parts: string[] = [];
  const walk = (cur: unknown) => {
    if (typeof cur === "string" || typeof cur === "number") {
      parts.push(String(cur));
      return;
    }
    if (!cur || typeof cur !== "object") return;
    const children = (cur as { children?: unknown[] }).children;
    if (Array.isArray(children)) {
      for (const c of children) walk(c);
    }
  };
  walk(node);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

test("client entry registers native sidebarView, explorer brief panel, sidebar header item, actions/keybindings, rolls back on failure, and cleans up", async (t) => {
  const mod = await buildUiHarness(t);
  mod.resetMockHost();

  const registered: string[] = [];
  const cleanups: string[] = [];
  let sidebarViewComp: React.ComponentType<Record<string, unknown>> | null = null;
  let briefPanelComp: React.ComponentType<Record<string, unknown>> | null = null;
  let sidebarItemComp: React.ComponentType<Record<string, unknown>> | null = null;
  let watchCallback: ((ev: unknown) => void) | null = null;
  const explorerOpens: Array<{ wsId: string; target: unknown; options: unknown }> = [];
  let explorerVisibleByWs: Record<string, boolean> = { "ws-1": false, "ws-2": true };

  const mockClient = {
    subscribe: (_contract: unknown, _input: unknown, onEvent: (ev: unknown) => void) => {
      registered.push("subscribe");
      watchCallback = onEvent;
      return () => cleanups.push("subscribe");
    },
    rpc: async () => ({ instanceId: "srv-1", hostId: "host-local", revision: 1, ledgers: {}, soundCue: null }),
    sidebarView: {
      isActive: () => false,
      select: async () => {},
      selectDefault: async () => {},
      toggle: async () => {},
      subscribe: () => {
        registered.push("sidebarView.subscribe");
        return () => cleanups.push("sidebarView.subscribe");
      },
    },
    addSidebarView: (c: { id: string; Component: React.ComponentType<Record<string, unknown>> }) => {
      registered.push(`sidebarView:${c.id}`);
      sidebarViewComp = c.Component;
      return () => cleanups.push(`sidebarView:${c.id}`);
    },
    addWorkspacePanel: (c: { id: string; locations: string[]; Component: React.ComponentType<Record<string, unknown>> }) => {
      assert.deepEqual(c.locations, ["explorer", "workspace"]);
      registered.push(`panel:${c.id}`);
      briefPanelComp = c.Component;
      return () => cleanups.push(`panel:${c.id}`);
    },
    addSidebarHeaderItem: (c: { id: string; Component: React.ComponentType<Record<string, unknown>> }) => {
      registered.push(`sidebarItem:${c.id}`);
      sidebarItemComp = c.Component;
      return () => cleanups.push(`sidebarItem:${c.id}`);
    },
    addAction: (a: { id: string }) => {
      registered.push(`action:${a.id}`);
      return () => cleanups.push(`action:${a.id}`);
    },
    addKeybinding: (k: { action: string; combo: string }) => {
      registered.push(`key:${k.action}:${k.combo}`);
      return () => cleanups.push(`key:${k.action}:${k.combo}`);
    },
    addCommandCenterItem: (item: { id: string }) => {
      registered.push(`cmd:${item.id}`);
      return () => cleanups.push(`cmd:${item.id}`);
    },
    onNotificationOpen: () => {
      registered.push("notificationOpen");
      return () => cleanups.push("notificationOpen");
    },
    openSettings: () => {},
    workspaceLayout: (wsId: string) => ({
      get: () => ({
        panes: [],
        tabs: [],
        focusedPaneId: null,
        focusedTabId: null,
        explorer: { visible: Boolean(explorerVisibleByWs[wsId]) },
      }),
      open: (target: unknown, options: unknown) => {
        explorerOpens.push({ wsId, target, options });
        return { tabId: "t-brief", paneId: "explorer" };
      },
    }),
  };

  const stop = mod.contributeClient(mockClient);
  assert.ok(registered.includes(`sidebarView:${COCKPIT_SIDEBAR_VIEW_ID}`));
  assert.ok(registered.includes(`panel:${COCKPIT_BRIEF_PANEL_ID}`));
  assert.ok(registered.includes(`sidebarItem:${COCKPIT_SIDEBAR_ITEM_ID}`));
  assert.ok(sidebarViewComp && briefPanelComp && sidebarItemComp);

  // Test single-host filtering + real Ref-reuse entity mutation reactivity + when_collapsed Explorer linkage!
  mod.setSettingsState({
    status: "ready",
    revision: "r1",
    values: {
      ...defaultCockpitPreferences,
      autoOpenBriefMode: "when_collapsed",
      autoReadDelayMs: 500,
    },
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  });

  const rpcCalls: Array<{ name: string; input: unknown }> = [];
  mod.setRpcResponder(async (name: string, input: unknown) => {
    rpcCalls.push({ name, input });
    if (name === getAgentBriefRpc.name) {
      return {
        agentId: "a-local-1",
        ledger: {
          receipt: {
            readAt: null,
            readTurnId: null,
            unreadVersion: 2,
            keepUnread: false,
            snoozedUntil: null,
            pinned: false,
            flowTag: "none",
            stuckDismissedTurnId: null,
          },
          pendingPermissions: [
            {
              id: "perm-1",
              provider: "pi",
              name: "plan",
              kind: "plan",
              title: "确认实施计划",
              actions: [{ id: "implement", label: "开始实施", behavior: "allow", variant: "primary" }],
              submittedAt: null,
            },
          ],
          activeTurn: null,
          latestTurnId: "t-2",
          latestTurnEndedAt: "2027-01-01T00:05:00.000Z",
          lastError: null,
          deterministicSummary: {
            turnId: "t-2",
            latestReplyExcerpt: "已完成核心重构",
            latestUserPromptExcerpt: "请重构",
            touchedFiles: [{ path: "src/app.ts", kind: "edit" }],
            toolStats: { total: 2, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 },
            lastToolSummary: "edit: src/app.ts",
            outcome: "completed",
            errorExcerpt: null,
            extractedAt: "2027-01-01T00:05:00.000Z",
          },
          aiSummary: {
            turnId: "t-2",
            progress: "重构完成且单测绿灯",
            nextStep: "准备提交",
            suggestedReplies: ["继续提交变更"],
            engine: "paseo",
            model: "pi/gemini",
            generatedAt: "2027-01-01T00:05:05.000Z",
          },
        },
        queueItems: [],
        backgroundWorkItems: [],
        lastUsage: { inputTokens: 1200, outputTokens: 300 },
        aiSummaryInFlight: false,
      };
    }
    if (name === respondPermissionRpc.name) {
      return { status: "submitted", requestId: "perm-1" };
    }
    if (name === sendMessageRpc.name) {
      return { status: "submitted" };
    }
    return { applied: true, receipt: { readAt: "2027-01-01T00:06:00.000Z", readTurnId: "t-2", unreadVersion: 2, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null } };
  });

  mod.setRosterData({
    workspaces: [
      { id: "ws-1", hostId: "host-local", name: "zeonest", title: "Zeonest", projectId: "p1", projectDisplayName: "paseo-zeonest", branch: "main", directory: "/tmp/1", kind: "worktree", background: false, indicator: "done", diffStat: { additions: 5, deletions: 1 }, pinnedAt: null, labels: [] },
      { id: "ws-2", hostId: "host-local", name: "other-ws", title: "已有右栏空间", projectId: null, projectDisplayName: null, branch: null, directory: "/tmp/2", kind: "directory", background: false, indicator: "done", diffStat: null, pinnedAt: null, labels: [] },
      { id: "ws-remote", hostId: "host-remote", name: "remote-ws", title: "远程宿主空间", projectId: "p-rem", projectDisplayName: "remote", branch: "main", directory: "/tmp/r", kind: "checkout", background: false, indicator: "done", diffStat: null, pinnedAt: null, labels: [] },
    ],
    agents: [
      { id: "a-local-1", hostId: "host-local", workspaceId: "ws-1", parentAgentId: null, provider: "pi", model: "gemini", status: "running", background: false, backgroundWork: { count: 0 }, title: "本地任务一", cwd: "/tmp/1", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:01:00.000Z", lastActivityAt: "2027-01-01T00:01:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-local-2", hostId: "host-local", workspaceId: "ws-2", parentAgentId: null, provider: "pi", model: "gemini", status: "idle", background: false, backgroundWork: { count: 0 }, title: "本地任务二", cwd: "/tmp/2", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:01:00.000Z", lastActivityAt: "2027-01-01T00:01:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-remote-1", hostId: "host-remote", workspaceId: "ws-remote", parentAgentId: null, provider: "pi", model: "gemini", status: "running", background: false, backgroundWork: { count: 0 }, title: "远程不应显示", cwd: "/tmp/r", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:01:00.000Z", lastActivityAt: "2027-01-01T00:01:00.000Z", requiresAttention: true, attentionReason: "permission", currentModeId: null, thinkingOptionId: null },
    ],
    projects: [{ id: "p1", hostId: "host-local", displayName: "paseo-zeonest", rootPath: "/tmp/1" }],
  });

  const openedAgents: unknown[] = [];
  let renderer: ReactTestRenderer | null = null;
  let briefRenderer: ReactTestRenderer | null = null;
  t.after(async () => {
    await act(async () => {
      briefRenderer?.unmount();
      renderer?.unmount();
    });
    await stop();
  });
  await act(async () => {
    watchCallback?.({
      instanceId: "srv-1",
      hostId: "host-local",
      revision: 2,
      ledgers: {
        "a-local-1": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 2, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-2",
          latestTurnEndedAt: "2027-01-01T00:05:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
        },
      },
      soundCue: null,
    });
    const SidebarView = sidebarViewComp!;
    renderer = create(
      React.createElement(SidebarView, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: { workspace: null, agent: null },
        navigation: {
          openAgent: (ref: unknown) => openedAgents.push(ref),
          openWorkspace: () => {},
          openTerminal: () => {},
          openProject: () => {},
        },
        dismiss: () => {},
      }),
    );
  });

  const textInitial = collectText(renderer!);
  assert.match(textInitial, /本地任务一/);
  assert.doesNotMatch(textInitial, /远程不应显示/, "must strictly filter to installation hostId");

  // Mutate a-local-1 IN PLACE keeping the exact same AgentRef[] array identity!
  await act(async () => {
    mod.mutateAgentInPlaceKeepingRefOrder("host-local", "a-local-1", {
      status: "idle",
      requiresAttention: true,
      attentionReason: "permission",
    });
  });
  const textAfterMutate = collectText(renderer!);
  assert.match(textAfterMutate, /决策 1/, "entity mutation with reused Ref[] MUST trigger triage re-projection");

  // Click a-local-1 (ws-1 has explorer.visible=false) -> when_collapsed MUST open brief!
  const cardLocal1 = renderer!.root.findAll((node) => {
    if (String(node.type) !== "Pressable") return false;
    const tStr = instanceText(node);
    return tStr.includes("本地任务一") && !tStr.includes("本地任务二");
  })[0];
  assert.ok(cardLocal1);
  await act(async () => {
    cardLocal1.props.onPress();
  });
  assert.equal(openedAgents.length, 1);
  assert.equal(explorerOpens.length, 1);
  assert.equal(explorerOpens[0]?.wsId, "ws-1");

  // Click a-local-2 (ws-2 has explorer.visible=true; idle bucket is expanded by default) -> when_collapsed MUST leave existing Explorer untouched!
  const cardLocal2 = renderer!.root.findAll((node) => {
    if (String(node.type) !== "Pressable") return false;
    const tStr = instanceText(node);
    return tStr.includes("本地任务二") && !tStr.includes("本地任务一");
  })[0];
  assert.ok(cardLocal2);
  await act(async () => {
    cardLocal2.props.onPress();
  });
  assert.equal(explorerOpens.length, 1, "when_collapsed must NOT open or steal Explorer when already visible");

  // Mount Right Explorer Brief Panel & test auto-follow + native permission action + quick reply!
  mod.setWorkspaceLayoutState("ws-1", {
    panes: [{ id: "main-1", kind: "main", tabIds: ["tab-a1"], activeTabId: "tab-a1" }],
    tabs: [{ id: "tab-a1", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-local-1" }, locations: ["workspace"], title: "本地任务一", modified: false }],
    focusedPaneId: "main-1",
    focusedTabId: "tab-a1",
    explorer: { visible: true },
  });

  const tabTitles: Array<string | null> = [];
  await act(async () => {
    const BriefPanel = briefPanelComp!;
    briefRenderer = create(
      React.createElement(BriefPanel, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-1",
        params: {},
        revision: 1,
        tab: {
          id: "tab-brief",
          setModified: () => {},
          setTitle: (v: string | null) => tabTitles.push(v),
          state: undefined,
          setState: () => {},
        },
        openScreen: () => {},
      }),
    );
  });

  const briefText = collectText(briefRenderer!);
  assert.match(briefText, /确认实施计划/);
  assert.match(briefText, /重构完成且单测绿灯/);
  assert.ok(tabTitles.includes("简报 · 本地任务一"));

  // Click native permission action ("开始实施") -> sends selectedActionId: "implement"
  const permActionBtn = briefRenderer!.root.findAll((node) =>
    String(node.type) === "Pressable" && instanceText(node).includes("开始实施"),
  )[0];
  assert.ok(permActionBtn);
  await act(async () => {
    await permActionBtn.props.onPress();
  });
  const permCall = rpcCalls.find((c) => c.name === respondPermissionRpc.name);
  assert.ok(permCall);
  assert.equal((permCall.input as { selectedActionId?: string }).selectedActionId, "implement");

  // Click AI suggested quick reply pill ("继续提交变更") -> sends via sendMessageRpc with queue
  const suggestionBtn = briefRenderer!.root.findAll((node) =>
    String(node.type) === "Pressable" && instanceText(node).includes("继续提交变更"),
  )[0];
  assert.ok(suggestionBtn);
  await act(async () => {
    await suggestionBtn.props.onPress();
  });
  const sendCall = rpcCalls.find((c) => c.name === sendMessageRpc.name);
  assert.ok(sendCall);
  assert.equal((sendCall.input as { text?: string; activeTurnBehavior?: string }).activeTurnBehavior, "queue");

  // Verify conditional auto-read fires with expectedUnreadVersion while mounted
  await act(async () => {
    await new Promise((r) => setTimeout(r, 560));
  });
  const autoReadCall = rpcCalls.find((c) => c.name === autoReadReceiptRpc.name);
  assert.ok(autoReadCall, "auto-read should fire while Brief/Sidebar is active");
  assert.equal((autoReadCall.input as { expectedUnreadVersion: number }).expectedUnreadVersion, 2);

  await act(async () => {
    briefRenderer?.unmount();
    briefRenderer = null;
    renderer?.unmount();
    renderer = null;
  });

  // Idempotent reverse cleanup
  await stop();
  await stop();
  assert.equal(cleanups[0], "notificationOpen");
  assert.equal(cleanups[cleanups.length - 1], "subscribe");

  // Rollback on partial failure
  const rolledBack: string[] = [];
  const failingClient = {
    ...mockClient,
    subscribe: () => () => rolledBack.push("subscribe"),
    sidebarView: { ...mockClient.sidebarView, subscribe: () => () => rolledBack.push("sidebarView.subscribe") },
    addSidebarView: () => () => rolledBack.push("sidebarView"),
    addWorkspacePanel: () => {
      throw new Error("panel boom");
    },
  };
  assert.throws(() => mod.contributeClient(failingClient), /panel boom/);
  assert.deepEqual(rolledBack, ["sidebarView", "sidebarView.subscribe", "subscribe"]);
});

test("CockpitSettings uses kit/client draft conflict protection and renders 4-mode brief linkage + originMismatch warning", async (t) => {
  const mod = await buildUiHarness(t);
  mod.resetMockHost();

  let saveResult = false;
  mod.setSettingsState({
    status: "ready",
    revision: "rev-1",
    values: {
      ...defaultCockpitPreferences,
      aiSummaryEngine: "http",
      httpBaseUrl: "https://api.new-origin.example/v1",
    },
    saving: false,
    saveError: null,
    save: async () => saveResult,
    reset: async () => true,
    reload: async () => {},
  });

  mod.setRpcResponder(async (name: string) => {
    if (name === secretStatusRpc.name) {
      return {
        hasApiKey: true,
        maskedPreview: "sk-••••9999",
        boundProtocol: "openai",
        boundOrigin: "https://api.old-origin.example",
        originMismatch: true,
      };
    }
    return {};
  });

  assert.equal(mod.settingsScreen.id, COCKPIT_SETTINGS_ID);

  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      React.createElement(mod.CockpitSettings, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
      }),
    );
  });

  const renderedText = collectText(renderer);
  assert.match(renderedText, /目标端点已变更/);
  assert.match(renderedText, /确认将原密钥重新绑定至当前端点/);

  // Verify 4 autoOpenBriefMode options exist on the SettingsSelect
  const selects = renderer.root.findAll((node) => String(node.type) === "SettingsSelect");
  const briefSelect = selects.find((s) => s.props.label === "右侧决策简报联动策略");
  assert.ok(briefSelect);
  assert.deepEqual(
    (briefSelect.props.options as Array<{ value: string }>).map((o) => o.value),
    ["urgent_only", "when_collapsed", "always", "manual"],
  );

  // Switch to when_collapsed -> dirty becomes true; remote revision bump triggers stale conflict without clobbering draft!
  await act(async () => {
    briefSelect.props.onValueChange("when_collapsed");
  });
  await act(async () => {
    mod.setSettingsState({
      status: "ready",
      revision: "rev-2",
      values: {
        ...defaultCockpitPreferences,
        aiSummaryEngine: "http",
        httpBaseUrl: "https://api.new-origin.example/v1",
      },
      saving: false,
      saveError: null,
      save: async () => saveResult,
      reset: async () => true,
      reload: async () => {},
    });
  });

  const conflictSelect = renderer.root
    .findAll((node) => String(node.type) === "SettingsSelect")
    .find((s) => s.props.label === "右侧决策简报联动策略");
  assert.equal(conflictSelect?.props.value, "when_collapsed", "remote revision bump must NOT clobber unsaved local draft");

  // Verify Web shortcut IME / editable-target avoidance INCLUDING real Escape dispatch (P2-3)
  assert.equal(mod.shouldIgnoreCockpitShortcut({ key: "]", isComposing: true }), true);
  assert.equal(mod.shouldIgnoreCockpitShortcut({ key: "]", keyCode: 229 }), true);
  assert.equal(mod.shouldIgnoreCockpitShortcut({ key: "]", metaKey: true }), true);
  assert.equal(mod.shouldIgnoreCockpitShortcut({ key: "]", target: { tagName: "INPUT" } }), true);
  assert.equal(mod.shouldIgnoreCockpitShortcut({ key: "]", target: { isContentEditable: true } }), true);
  assert.equal(mod.shouldIgnoreCockpitShortcut({ key: "]", target: { tagName: "DIV" } }), false);

  let escCalls = 0;
  const listenerBox: { current: ((ev: unknown) => void) | null } = { current: null };
  const prevWin = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    addEventListener: (_t: string, fn: (ev: unknown) => void) => {
      listenerBox.current = fn;
    },
    removeEventListener: () => {
      listenerBox.current = null;
    },
  };
  try {
    const unsubKeys = mod.subscribeCockpitWebShortcuts({ onEscape: () => { escCalls += 1; } }, true);
    listenerBox.current?.({ key: "Escape", isComposing: true });
    listenerBox.current?.({ key: "Escape", target: { tagName: "INPUT" } });
    assert.equal(escCalls, 0, "Escape inside INPUT or IME composition MUST NOT trigger Cockpit escape");
    listenerBox.current?.({ key: "Escape", target: { tagName: "DIV" } });
    assert.equal(escCalls, 1);
    unsubKeys();
  } finally {
    (globalThis as { window?: unknown }).window = prevWin;
  }

  await act(async () => {
    renderer.unmount();
  });
});

test("review regressions (client): P0-5 per-agent reply isolation & out-of-order brief drop, P1-1 hidden/locked auto-read guard, P1-2 empty brief collector & null->hostId", async (t) => {
  const mod = await buildUiHarness(t);
  mod.resetMockHost();

  let sidebarViewComp: React.ComponentType<Record<string, unknown>> | null = null;
  let briefPanelComp: React.ComponentType<Record<string, unknown>> | null = null;
  let watchCb: ((ev: unknown) => void) | null = null;

  const mockClient = {
    subscribe: (_c: unknown, _i: unknown, onEvent: (ev: unknown) => void) => {
      watchCb = onEvent;
      return () => {};
    },
    rpc: async () => ({ instanceId: "srv-r", hostId: null, revision: 0, ledgers: {}, soundCue: null }),
    sidebarView: {
      isActive: () => false,
      select: async () => {},
      selectDefault: async () => {},
      toggle: async () => {},
      subscribe: () => () => {},
    },
    addSidebarView: (c: { Component: React.ComponentType<Record<string, unknown>> }) => {
      sidebarViewComp = c.Component;
      return () => {};
    },
    addWorkspacePanel: (c: { Component: React.ComponentType<Record<string, unknown>> }) => {
      briefPanelComp = c.Component;
      return () => {};
    },
    addSidebarHeaderItem: () => () => {},
    addAction: () => () => {},
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
    onNotificationOpen: () => () => {},
    openSettings: () => {},
    workspaceLayout: () => ({
      get: () => ({ panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: false } }),
      open: () => ({ tabId: "t", paneId: "explorer" }),
    }),
  };

  const stop = mod.contributeClient(mockClient);
  mod.setSettingsState({
    status: "ready",
    revision: "r1",
    values: { ...defaultCockpitPreferences, autoReadDelayMs: 500 },
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  });

  // Out-of-order brief responses: brief A resolves AFTER switching to B!
  let resolveBriefA!: (v: unknown) => void;
  const briefAPromise = new Promise((r) => {
    resolveBriefA = r;
  });
  const sentMessages: Array<Record<string, unknown>> = [];
  const autoReadCalls: Array<Record<string, unknown>> = [];

  mod.setRpcResponder(async (name: string, input: Record<string, unknown>) => {
    if (name === getAgentBriefRpc.name) {
      if (input.agentId === "a-A") return briefAPromise;
      return {
        agentId: "a-B",
        ledger: {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 3, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "tB",
          latestTurnEndedAt: "2027-01-01T00:05:00.000Z",
          lastError: null,
          deterministicSummary: { turnId: "tB", latestReplyExcerpt: "REPLY_FROM_B", latestUserPromptExcerpt: "", touchedFiles: [], toolStats: { total: 0, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 }, lastToolSummary: null, outcome: "completed", errorExcerpt: null, extractedAt: "2027-01-01T00:05:00.000Z" },
          aiSummary: null,
        },
        queueItems: [{ messageId: "q-B", text: "QUEUE_ITEM_B" }],
        backgroundWorkItems: [],
        lastUsage: null,
        aiSummaryInFlight: false,
      };
    }
    if (name === sendMessageRpc.name) {
      sentMessages.push(input);
      return { status: "submitted" };
    }
    if (name === autoReadReceiptRpc.name) {
      autoReadCalls.push(input);
      return { applied: true, receipt: { readAt: "2027-01-01T00:06:00.000Z", readTurnId: "tB", unreadVersion: 3, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null } };
    }
    return {};
  });

  // [P1-2] Mount BriefPanel FIRST when workspace is EMPTY -> collector MUST still mount & receive subsequent agents!
  mod.setWorkspaceLayoutState("ws-1", {
    panes: [{ id: "main-1", kind: "main", tabIds: ["tab-A"], activeTabId: "tab-A" }],
    tabs: [{ id: "tab-A", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-A" }, locations: ["workspace"], title: "A", modified: false }],
    focusedPaneId: "main-1",
    focusedTabId: "tab-A",
    explorer: { visible: false }, // Explorer HIDDEN -> P1-1 auto-read MUST NOT fire!
  });

  let briefRenderer: ReactTestRenderer | null = null;
  let sidebarRenderer: ReactTestRenderer | null = null;
  t.after(async () => {
    await act(async () => {
      briefRenderer?.unmount();
      sidebarRenderer?.unmount();
    });
    await stop();
  });

  await act(async () => {
    const BriefPanel = briefPanelComp!;
    briefRenderer = create(
      React.createElement(BriefPanel, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-1",
        params: {},
        revision: 1,
        tab: { id: "tab-brief", setModified: () => {}, setTitle: () => {}, state: undefined, setState: () => {} },
        openScreen: () => {},
      }),
    );
  });
  assert.match(collectText(briefRenderer!), /当前工作区暂无活跃 Agent/);

  // Now populate roster — empty BriefPanel's mounted collector MUST discover agents A and B!
  await act(async () => {
    mod.setRosterData({
      workspaces: [
        { id: "ws-1", hostId: "host-local", name: "w1", title: "W1", projectId: "p1", projectDisplayName: "P1", branch: "main", directory: "/tmp/1", kind: "worktree", background: false, indicator: "done", diffStat: null, pinnedAt: null, labels: [] },
      ],
      agents: [
        { id: "a-A", hostId: "host-local", workspaceId: "ws-1", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "会话A", cwd: "/tmp/1", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:02:00.000Z", lastActivityAt: "2027-01-01T00:02:00.000Z", requiresAttention: true, attentionReason: "finished", currentModeId: null, thinkingOptionId: null },
        { id: "a-B", hostId: "host-local", workspaceId: "ws-1", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "会话B", cwd: "/tmp/1", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:03:00.000Z", lastActivityAt: "2027-01-01T00:03:00.000Z", requiresAttention: true, attentionReason: "finished", currentModeId: null, thinkingOptionId: null },
      ],
      projects: [],
    });
  });
  assert.match(collectText(briefRenderer!), /会话A/, "empty BriefPanel collector discovered newly arriving agent");

  // Type draft & switch behavior to "interrupt" on A
  const replyInputA = briefRenderer!.root.findAll((n) => String(n.type) === "TextInput")[0];
  assert.ok(replyInputA);
  const interruptBtn = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "中断")[0];
  assert.ok(interruptBtn);
  await act(async () => {
    replyInputA.props.onChangeText("只给A的草稿");
    interruptBtn.props.onPress();
  });

  // Switch focus to B while A's brief request is STILL in flight!
  await act(async () => {
    mod.setWorkspaceLayoutState("ws-1", {
      panes: [{ id: "main-1", kind: "main", tabIds: ["tab-A", "tab-B"], activeTabId: "tab-B" }],
      tabs: [
        { id: "tab-A", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-A" }, locations: ["workspace"], title: "A", modified: false },
        { id: "tab-B", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-B" }, locations: ["workspace"], title: "B", modified: false },
      ],
      focusedPaneId: "main-1",
      focusedTabId: "tab-B",
      explorer: { visible: false },
    });
  });

  // P0-5: B's reply input MUST be empty (NOT "只给A的草稿"!)
  const replyInputB = briefRenderer!.root.findAll((n) => String(n.type) === "TextInput")[0];
  assert.equal(replyInputB?.props.value, "", "reply draft MUST be isolated per agent");

  // Late out-of-order brief A resolves AFTER B is focused -> MUST be dropped and NOT replace B's queue/summary!
  await act(async () => {
    resolveBriefA({
      agentId: "a-A",
      ledger: {
        receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
        pendingPermissions: [],
        activeTurn: null,
        latestTurnId: "tA",
        latestTurnEndedAt: null,
        lastError: null,
        deterministicSummary: { turnId: "tA", latestReplyExcerpt: "STALE_A_REPLY", latestUserPromptExcerpt: "", touchedFiles: [], toolStats: { total: 0, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 }, lastToolSummary: null, outcome: "completed", errorExcerpt: null, extractedAt: "2027-01-01T00:00:00.000Z" },
        aiSummary: null,
      },
      queueItems: [{ messageId: "q-A", text: "STALE_QUEUE_A" }],
      backgroundWorkItems: [],
      lastUsage: null,
      aiSummaryInFlight: false,
    });
  });
  const textOnB = collectText(briefRenderer!);
  assert.match(textOnB, /REPLY_FROM_B/);
  assert.match(textOnB, /QUEUE_ITEM_B/);
  assert.doesNotMatch(textOnB, /STALE_A_REPLY/);
  assert.doesNotMatch(textOnB, /STALE_QUEUE_A/);

  // P1-1: Explorer is hidden (visible: false), wait past 500ms -> auto-read MUST NOT fire!
  await act(async () => {
    await new Promise((r) => setTimeout(r, 560));
  });
  assert.equal(autoReadCalls.length, 0, "hidden Explorer BriefPanel MUST NOT auto-read");

  // [P1-2] Mount SidebarView when hostId transitions null -> "host-local" via watchCb (no clear-after-child wipe!)
  await act(async () => {
    briefRenderer?.unmount();
    briefRenderer = null;
    const SidebarView = sidebarViewComp!;
    sidebarRenderer = create(
      React.createElement(SidebarView, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: { workspace: null, agent: null },
        navigation: { openAgent: () => {}, openWorkspace: () => {}, openTerminal: () => {}, openProject: () => {} },
        dismiss: () => {},
      }),
    );
  });
  await act(async () => {
    watchCb?.({ instanceId: "srv-r", hostId: "host-local", revision: 1, ledgers: {}, soundCue: null });
  });
  assert.match(collectText(sidebarRenderer!), /会话A/, "null -> hostId transition must preserve discovered entities");
});

test("review round-2 regressions (client): same-agent turn-switch invalidates cached brief, split-pane unfocused agent skips auto-read, stale A refresh does not cancel B load, unclipped approval & next-urgent skips active A to B", async (t) => {
  const mod = await buildUiHarness(t);
  mod.resetMockHost();

  let sidebarViewComp: React.ComponentType<Record<string, unknown>> | null = null;
  let briefPanelComp: React.ComponentType<Record<string, unknown>> | null = null;
  const watchBox: { current: ((ev: unknown) => void) | null } = { current: null };
  const nextUrgentBox: { current: (() => Promise<void>) | null } = { current: null };
  let sidebarActive = false;
  const sidebarListeners = new Set<() => void>();

  const mockClient = {
    subscribe: (_c: unknown, _i: unknown, onEvent: (ev: unknown) => void) => {
      watchBox.current = onEvent;
      return () => {};
    },
    rpc: async () => ({ instanceId: "srv-r2", hostId: "host-local", revision: 0, ledgers: {}, soundCue: null }),
    sidebarView: {
      isActive: () => sidebarActive,
      select: async () => {
        sidebarActive = true;
        for (const l of sidebarListeners) l();
      },
      selectDefault: async () => {
        sidebarActive = false;
        for (const l of sidebarListeners) l();
      },
      toggle: async () => {},
      subscribe: (l: () => void) => {
        sidebarListeners.add(l);
        return () => sidebarListeners.delete(l);
      },
    },
    addSidebarView: (c: { Component: React.ComponentType<Record<string, unknown>> }) => {
      sidebarViewComp = c.Component;
      return () => {};
    },
    addWorkspacePanel: (c: { Component: React.ComponentType<Record<string, unknown>> }) => {
      briefPanelComp = c.Component;
      return () => {};
    },
    addSidebarHeaderItem: () => () => {},
    addAction: (a: { id: string; run?: () => Promise<void> }) => {
      if (a.id === "cockpit.next-urgent" && a.run) nextUrgentBox.current = a.run;
      return () => {};
    },
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
    onNotificationOpen: () => () => {},
    openSettings: () => {},
    workspaceLayout: (_wsId: string) => ({
      get: () => ({ panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: false } }),
      open: () => ({ tabId: "t", paneId: "explorer" }),
    }),
  };

  const stop = mod.contributeClient(mockClient);
  mod.setSettingsState({
    status: "ready",
    revision: "r1",
    values: { ...defaultCockpitPreferences, autoReadDelayMs: 500 },
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  });

  let sendAResolve!: () => void;
  const sendAGate = new Promise<void>((r) => { sendAResolve = r; });
  let briefBResolve!: (v: unknown) => void;
  const briefBGate = new Promise((r) => { briefBResolve = r; });
  const autoReadCalls: Array<Record<string, unknown>> = [];

  mod.setRpcResponder(async (name: string, input: Record<string, unknown>) => {
    if (name === sendMessageRpc.name && input.agentId === "a-A") {
      await sendAGate;
      return { status: "submitted" };
    }
    if (name === getAgentBriefRpc.name) {
      if (input.agentId === "a-B") return briefBGate;
      return {
        agentId: "a-A",
        ledger: {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [
            {
              id: "p-long-plan",
              provider: "pi",
              name: "plan",
              kind: "plan",
              title: "超长计划",
              planText: "计划内容",
              requiresNativeUi: true,
              submittedAt: null,
            },
          ],
          activeTurn: null,
          latestTurnId: "turn-A",
          latestTurnEndedAt: "2027-01-01T00:02:00.000Z",
          lastError: null,
          deterministicSummary: { turnId: "turn-A", latestReplyExcerpt: "TURN_A_CACHED_TEXT", latestUserPromptExcerpt: "", touchedFiles: [], toolStats: { total: 1, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 }, lastToolSummary: null, outcome: "completed", errorExcerpt: null, extractedAt: "2027-01-01T00:02:00.000Z" },
          aiSummary: { turnId: "turn-A", progress: "TURN_A_AI_PROGRESS", nextStep: "step", suggestedReplies: ["TURN_A_QUICK_REPLY"], engine: "paseo", model: "m", generatedAt: "2027-01-01T00:02:05.000Z" },
        },
        queueItems: [],
        backgroundWorkItems: [],
        lastUsage: null,
        aiSummaryInFlight: false,
      };
    }
    if (name === autoReadReceiptRpc.name) {
      autoReadCalls.push(input);
      return { applied: true, receipt: { readAt: "2027-01-01T00:06:00.000Z", readTurnId: "turn-A", unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null } };
    }
    return {};
  });

  mod.setRosterData({
    workspaces: [
      { id: "ws-1", hostId: "host-local", name: "w1", title: "W1", projectId: "p1", projectDisplayName: "P1", branch: "main", directory: "/tmp/1", kind: "worktree", background: false, indicator: "done", diffStat: null, pinnedAt: null, labels: [] },
    ],
    agents: [
      { id: "a-A", hostId: "host-local", workspaceId: "ws-1", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "会话A", cwd: "/tmp/1", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:04:00.000Z", lastActivityAt: "2027-01-01T00:04:00.000Z", requiresAttention: true, attentionReason: "permission", currentModeId: null, thinkingOptionId: null },
      { id: "a-B", hostId: "host-local", workspaceId: "ws-1", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "会话B", cwd: "/tmp/1", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:03:00.000Z", lastActivityAt: "2027-01-01T00:03:00.000Z", requiresAttention: true, attentionReason: "finished", currentModeId: null, thinkingOptionId: null },
    ],
    projects: [],
  });

  // [R2-P1-1] Split panes: focused pane is paseo/file, unfocused pane is unread a-A -> Brief shows a-A as fallback,
  //           yet auto-read MUST NOT fire!
  mod.setWorkspaceLayoutState("ws-1", {
    panes: [
      { id: "main-file", kind: "main", tabIds: ["tab-file"], activeTabId: "tab-file" },
      { id: "main-agent", kind: "main", tabIds: ["tab-A"], activeTabId: "tab-A" },
    ],
    tabs: [
      { id: "tab-file", paneId: "main-file", panelId: "paseo/file", params: { path: "README.md" }, locations: ["workspace"], title: "README", modified: false },
      { id: "tab-A", paneId: "main-agent", panelId: "paseo/agent", params: { agentId: "a-A" }, locations: ["workspace"], title: "A", modified: false },
    ],
    focusedPaneId: "main-file",
    focusedTabId: "tab-file",
    explorer: { visible: true },
  });

  let briefRenderer: ReactTestRenderer | null = null;
  let sidebarRenderer: ReactTestRenderer | null = null;
  t.after(async () => {
    await act(async () => {
      briefRenderer?.unmount();
      sidebarRenderer?.unmount();
    });
    await stop();
  });

  await act(async () => {
    watchBox.current?.({
      instanceId: "srv-r2",
      hostId: "host-local",
      revision: 1,
      ledgers: {
        "a-A": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "turn-A",
          latestTurnEndedAt: "2027-01-01T00:02:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
        },
      },
      soundCue: null,
    });
    const BriefPanel = briefPanelComp!;
    briefRenderer = create(
      React.createElement(BriefPanel, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-1",
        params: {},
        revision: 1,
        tab: { id: "tab-brief", setModified: () => {}, setTitle: () => {}, state: undefined, setState: () => {} },
        openScreen: () => {},
      }),
    );
  });

  const textA = collectText(briefRenderer!);
  assert.match(textA, /TURN_A_AI_PROGRESS/);
  assert.match(textA, /TURN_A_QUICK_REPLY/);
  // [R2-P1-5] Truncated plan shows native-redirect button and NO blind Allow button!
  assert.match(textA, /内容过长，前往原生会话核对/);
  assert.doesNotMatch(textA, /允许/);

  // Wait past autoReadDelayMs -> MUST NOT auto-read because a-A is in an UNFOCUSED split pane (R2-P1-1)!
  await act(async () => {
    await new Promise((r) => setTimeout(r, 560));
  });
  assert.equal(autoReadCalls.length, 0, "unfocused split-pane agent MUST NOT be auto-marked read");

  // [R2-P0 client] Watch announces Turn B started on same agent a-A -> cached Turn A AI quick reply MUST disappear immediately!
  await act(async () => {
    watchBox.current?.({
      instanceId: "srv-r2",
      hostId: "host-local",
      revision: 2,
      ledgers: {
        "a-A": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: { turnId: "turn-B", startedAt: "2027-01-01T00:05:00.000Z", lastProgressAt: "2027-01-01T00:05:00.000Z", consecutiveErrorTool: null, consecutiveErrorCount: 0 },
          latestTurnId: "turn-B",
          latestTurnEndedAt: "2027-01-01T00:02:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
        },
      },
      soundCue: null,
    });
  });
  const textDuringTurnB = collectText(briefRenderer!);
  assert.doesNotMatch(textDuringTurnB, /TURN_A_AI_PROGRESS/, "same-agent Turn B MUST invalidate cached Turn A AI summary");
  assert.doesNotMatch(textDuringTurnB, /TURN_A_QUICK_REPLY/, "same-agent Turn B MUST hide stale Turn A quick reply button");

  // [R2-P1-2] Start slow send on A -> switch to B -> B starts loading -> A's send finishes & triggers fetchBrief("a-A") -> MUST NOT cancel B's load!
  const inputA = briefRenderer!.root.findAll((n) => String(n.type) === "TextInput")[0];
  await act(async () => {
    inputA?.props.onChangeText("msg for A");
  });
  const sendBtnA = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "发送")[0];
  assert.ok(sendBtnA);
  let sendPromise!: Promise<void>;
  await act(async () => {
    sendPromise = Promise.resolve(sendBtnA.props.onPress());
  });
  // Switch focus to B
  await act(async () => {
    mod.setWorkspaceLayoutState("ws-1", {
      panes: [{ id: "main-1", kind: "main", tabIds: ["tab-B"], activeTabId: "tab-B" }],
      tabs: [{ id: "tab-B", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-B" }, locations: ["workspace"], title: "B", modified: false }],
      focusedPaneId: "main-1",
      focusedTabId: "tab-B",
      explorer: { visible: true },
    });
  });
  // A's send completes while B's brief is STILL in flight!
  await act(async () => {
    sendAResolve();
    await sendPromise;
  });
  // Now B's brief resolves -> MUST commit B's queue item cleanly!
  await act(async () => {
    briefBResolve({
      agentId: "a-B",
      ledger: {
        receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
        pendingPermissions: [],
        activeTurn: null,
        latestTurnId: "turn-B-done",
        latestTurnEndedAt: "2027-01-01T00:05:00.000Z",
        lastError: null,
        deterministicSummary: null,
        aiSummary: null,
      },
      queueItems: [{ messageId: "q-B-fresh", text: "FRESH_QUEUE_FOR_B" }],
      backgroundWorkItems: [],
      lastUsage: null,
      aiSummaryInFlight: false,
    });
  });
  assert.match(collectText(briefRenderer!), /FRESH_QUEUE_FOR_B/, "late A refresh MUST NOT cancel B brief load");

  // [R2-P1-7] Command Center `cockpit.next-urgent` invoked while user is in default sidebar focused on urgent a-A
  //           MUST jump to a-B (NOT re-select a-A!) once SidebarView mounts with real active.agent!
  assert.ok(nextUrgentBox.current);
  await nextUrgentBox.current();
  const jumpedRefs: Array<{ id: string }> = [];
  const nextUrgentExplorerOpens: string[] = [];
  mockClient.workspaceLayout = (wsId: string) => ({
    get: () => ({ panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: false } }),
    open: () => {
      nextUrgentExplorerOpens.push(wsId);
      return { tabId: "t", paneId: "explorer" };
    },
  });

  // [R3-P1-5] Settings still "loading" when next-urgent runs -> SidebarView waits for settings ("manual")
  //           before consuming intent so it does NOT wrongly open Explorer with default urgent_only!
  mod.setSettingsState({
    status: "loading",
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  });
  await act(async () => {
    const SidebarView = sidebarViewComp!;
    sidebarRenderer = create(
      React.createElement(SidebarView, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: { workspace: null, agent: { kind: "agent", key: "host-local:a-A", hostId: "host-local", id: "a-A" } },
        navigation: {
          openAgent: (ref: { id: string }) => jumpedRefs.push(ref),
          openWorkspace: () => {},
          openTerminal: () => {},
          openProject: () => {},
        },
        dismiss: () => {},
      }),
    );
  });
  assert.equal(jumpedRefs.length, 0, "must wait while settings are loading");

  // Settings resolve with autoOpenBriefMode="manual" -> now consumes intent, jumps to a-B, and keeps Explorer closed!
  await act(async () => {
    mod.setSettingsState({
      status: "ready",
      revision: "r-manual",
      values: { ...defaultCockpitPreferences, autoOpenBriefMode: "manual" },
      saving: false,
      saveError: null,
      save: async () => true,
      reset: async () => true,
      reload: async () => {},
    });
  });
  assert.equal(jumpedRefs.length, 1);
  assert.equal(jumpedRefs[0]?.id, "a-B", "first next-urgent from default sidebar while on a-A MUST jump to a-B");
  assert.equal(nextUrgentExplorerOpens.length, 0, "manual autoOpenBriefMode must NOT open Explorer on next-urgent jump");

  // [R3-P1-4] Same-turn watch push explicitly clearing pendingPermissions & aiSummary MUST override older cached brief!
  let pendingFreshBrief!: (v: unknown) => void;
  mod.setRpcResponder(async (name: string) => {
    if (name === getAgentBriefRpc.name) {
      return new Promise((r) => { pendingFreshBrief = r; });
    }
    return {};
  });
  await act(async () => {
    // Focus back on a-A where cached brief held Turn A AI + perm-long-plan, then watch rev 3 clears both on SAME turn!
    mod.setWorkspaceLayoutState("ws-1", {
      panes: [{ id: "main-1", kind: "main", tabIds: ["tab-A"], activeTabId: "tab-A" }],
      tabs: [{ id: "tab-A", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-A" }, locations: ["workspace"], title: "A", modified: false }],
      focusedPaneId: "main-1",
      focusedTabId: "tab-A",
      explorer: { visible: true },
    });
  });
  await act(async () => {
    pendingFreshBrief({
      agentId: "a-A",
      ledger: {
        receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
        pendingPermissions: [{ id: "p-clear", provider: "pi", name: "bash", kind: "tool", title: "WILL_BE_CLEARED", submittedAt: null }],
        activeTurn: null,
        latestTurnId: "turn-same",
        latestTurnEndedAt: "2027-01-01T00:05:00.000Z",
        lastError: null,
        deterministicSummary: null,
        aiSummary: { turnId: "turn-same", progress: "AI_WILL_BE_CLEARED", nextStep: "n", suggestedReplies: [], engine: "paseo", model: "m", generatedAt: "2027-01-01T00:05:00.000Z" },
      },
      queueItems: [],
      backgroundWorkItems: [],
      lastUsage: null,
      aiSummaryInFlight: false,
    });
  });
  // Watch revision 2 seeded turn-same with cached brief at rev 2; now rev 3 explicitly clears pendingPermissions & aiSummary on SAME turn!
  await act(async () => {
    watchBox.current?.({
      instanceId: "srv-r2",
      hostId: "host-local",
      revision: 3,
      ledgers: {
        "a-A": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "turn-same",
          latestTurnEndedAt: "2027-01-01T00:05:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
        },
      },
      soundCue: null,
    });
  });
  const textAfterWatchClear = collectText(briefRenderer!);
  assert.doesNotMatch(textAfterWatchClear, /WILL_BE_CLEARED/, "same-turn authoritative watch clear MUST remove cleared permission immediately");
  assert.doesNotMatch(textAfterWatchClear, /AI_WILL_BE_CLEARED/, "same-turn authoritative watch clear MUST remove cleared AI summary immediately");
});
