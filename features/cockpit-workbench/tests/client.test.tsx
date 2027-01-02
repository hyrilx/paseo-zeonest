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
  companionRuntimeProbeRpc,
  companionSessionStatsRefreshRpc,
  companionSessionStatsWatchSub,
  generateSummaryRpc,
  getAgentBriefRpc,
  manageQueueRpc,
  renameAgentRpc,
  respondPermissionRpc,
  secretStatusRpc,
  sendMessageRpc,
  updateReceiptRpc,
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
export { buildCockpitPalette, withAlpha } from "./features/cockpit-workbench/client/ui/cockpit-theme.ts";
export { computeDockLayoutBudgets, countVisualLines, estimateMultilineInputHeight } from "./features/cockpit-workbench/client/ui/cockpit-brief-sections.tsx";
export {
  shouldIgnoreCockpitShortcut,
  subscribeCockpitWebShortcuts,
  isCockpitWindowVisibleAndFocused,
  subscribeCockpitWindowFocus,
  isCockpitDomElementVisible,
} from "./features/cockpit-workbench/client/web.ts";
export {
  resetMockHost,
  setSettingsState,
  setRpcResponder,
  setSubscriptionResponder,
  getSubscriptionCalls,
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
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

let settingsState = null;
const settingsListeners = new Set();
let rpcResponder = async () => ({});
let subscriptionResponder = null;
const subscriptionCalls = [];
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
  subscriptionResponder = null;
  subscriptionCalls.length = 0;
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

export function setSubscriptionResponder(fn) {
  subscriptionResponder = fn;
}

export function getSubscriptionCalls() {
  return subscriptionCalls;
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

export function useSubscription(contract, input, onEvent) {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const inputKey = JSON.stringify(input ?? {});
  const [state, setState] = useState({ status: "connecting" });

  useEffect(() => {
    let active = true;
    setState({ status: "connecting" });
    subscriptionCalls.push({ name: contract.name, input });

    if (typeof subscriptionResponder === "function") {
      try {
        const res = subscriptionResponder(contract.name, input, (ev) => {
          if (active) {
            setState({ status: "live" });
            onEventRef.current(ev);
          }
        });
        if (res && typeof res.then === "function") {
          void res.then(
            () => {
              if (active) setState({ status: "live" });
            },
            (err) => {
              if (active) setState({ status: "error", error: err instanceof Error ? err : new Error(String(err)) });
            },
          );
          return () => {
            active = false;
          };
        }
        setState({ status: "live" });
        return () => {
          active = false;
          if (typeof res === "function") res();
        };
      } catch (err) {
        setState({ status: "error", error: err instanceof Error ? err : new Error(String(err)) });
        return () => {
          active = false;
        };
      }
    }

    // Legacy fallback: bridge session-stats watch to rpcResponder once per mount/input change (never on watch.revision)
    if (contract.name === "zeonest.session-stats.watch") {
      void Promise.resolve(rpcResponder("zeonest.session-stats.refresh", { agentId: input?.agentId }))
        .then((snap) => {
          if (!active) return;
          setState({ status: "live" });
          if (snap) onEventRef.current(snap);
        })
        .catch((err) => {
          if (!active) return;
          setState({ status: "error", error: err instanceof Error ? err : new Error(String(err)) });
        });
    } else {
      setState({ status: "live" });
    }
    return () => {
      active = false;
    };
  }, [contract.name, inputKey]);

  return state;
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
      staleInactiveDays: 0,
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
  assert.match(textInitial, /Zeonest/, "workspace title must be displayed prominently");
  assert.match(textInitial, /paseo-zeonest/, "project name must be displayed");
  assert.match(textInitial, /main/, "git branch must be displayed");
  assert.doesNotMatch(textInitial, /本地任务一/, "single-agent workspace should NOT clutter with redundant first agent title");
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

  // Click ws-1 card (ws-1 has explorer.visible=false) -> when_collapsed MUST open brief!
  const cardLocal1 = renderer!.root.findAll((node) => {
    if (String(node.type) !== "Pressable") return false;
    const tStr = instanceText(node);
    return tStr.includes("Zeonest") && tStr.includes("paseo-zeonest") && !tStr.includes("已有右栏空间");
  })[0];
  assert.ok(cardLocal1);
  await act(async () => {
    cardLocal1.props.onPress();
  });
  assert.equal(openedAgents.length, 1);
  assert.equal(explorerOpens.length, 1);
  assert.equal(explorerOpens[0]?.wsId, "ws-1");

  // Click ws-2 idle workspace card (ws-2 has explorer.visible=true; idle bucket is expanded by default) -> when_collapsed MUST leave existing Explorer untouched!
  const cardLocal2 = renderer!.root.findAll((node) => {
    if (String(node.type) !== "Pressable") return false;
    const tStr = instanceText(node);
    return tStr.includes("已有右栏空间") && !tStr.includes("Zeonest");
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
    const SidebarView = sidebarViewComp!;
    renderer?.update(
      React.createElement(SidebarView, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: {
          workspace: { kind: "workspace", key: "host-local:ws-1", hostId: "host-local", id: "ws-1" },
          agent: { kind: "agent", key: "host-local:a-local-1", hostId: "host-local", id: "a-local-1" },
        },
        navigation: {
          openAgent: (ref: unknown) => openedAgents.push(ref),
          openWorkspace: () => {},
          openTerminal: () => {},
          openProject: () => {},
        },
        dismiss: () => {},
      }),
    );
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
  assert.deepEqual(rolledBack, ["sidebarView.subscribe", "sidebarView", "subscribe"]);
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
  const textAfterHost = collectText(sidebarRenderer!);
  assert.match(textAfterHost, /W1/, "null -> hostId transition must preserve discovered workspace");
  assert.match(textAfterHost, /会话A/, "null -> hostId transition must preserve discovered entities");
  assert.match(textAfterHost, /会话B/, "unified multi-agent workspace MUST display sibling sessions inline");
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

test("UX refinement (client): inline ask_question submission, decision-blocked snooze guard, live snooze countdown, queue edit, subagent section & companion feature linkage/placeholder", async (t) => {
  const mod = await buildUiHarness(t);
  mod.resetMockHost();

  let briefPanelComp: React.ComponentType<Record<string, unknown>> | null = null;
  let watchCb: ((ev: unknown) => void) | null = null;
  const openedSettings: string[] = [];

  const mockClient = {
    subscribe: (_c: unknown, _i: unknown, onEvent: (ev: unknown) => void) => {
      watchCb = onEvent;
      return () => {};
    },
    rpc: async () => ({ instanceId: "srv-ux", hostId: "host-local", revision: 0, ledgers: {}, soundCue: null }),
    sidebarView: {
      isActive: () => false,
      select: async () => {},
      selectDefault: async () => {},
      toggle: async () => {},
      subscribe: () => () => {},
    },
    addSidebarView: () => () => {},
    addWorkspacePanel: (c: { Component: React.ComponentType<Record<string, unknown>> }) => {
      briefPanelComp = c.Component;
      return () => {};
    },
    addSidebarHeaderItem: () => () => {},
    addAction: () => () => {},
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
    onNotificationOpen: () => () => {},
    openSettings: (id: string) => openedSettings.push(id),
    workspaceLayout: () => ({
      get: () => ({ panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: true } }),
      open: () => ({ tabId: "t", paneId: "explorer" }),
    }),
  };

  const stop = mod.contributeClient(mockClient);
  mod.setSettingsState({
    status: "ready",
    revision: "r1",
    values: { ...defaultCockpitPreferences, autoMarkReadOnFocus: false },
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  });

  const rpcCalls: Array<{ name: string; input: Record<string, unknown> }> = [];
  let companionEnabledIds: string[] = [];
  let briefHasPerm = true;
  mod.setRpcResponder(async (name: string, input: Record<string, unknown>) => {
    rpcCalls.push({ name, input });
    if (name === companionRuntimeProbeRpc.name) {
      return { enabledIds: companionEnabledIds };
    }
    if (name === companionSessionStatsRefreshRpc.name) {
      if (!companionEnabledIds.includes("session-stats")) {
        throw new Error("会话洞察 未启用或已停止。");
      }
      return {
        agentId: String(input.agentId),
        status: "ready",
        counts: { rounds: 2, tools: 9, toolsFailed: 1, compactions: 0 },
        context: { percent: 42, tone: "default" },
        cache: { hitPercent: 78, tone: "ok" },
        usage: { inputTokens: 12000, outputTokens: 2400, totalCostUsd: 0.085 },
        execution: { filesTouched: 3, linesAdded: 40, linesRemoved: 10 },
      };
    }
    if (name === getAgentBriefRpc.name) {
      return {
        agentId: "a-ux",
        ledger: {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: briefHasPerm
            ? [
                {
                  id: "perm-q-inline",
                  provider: "pi",
                  name: "ask_user_question",
                  kind: "question",
                  title: "确认策略",
                  questions: [
                    {
                      header: "策略",
                      question: "请选择执行策略？",
                      multiSelect: false,
                      allowOther: true,
                      allowEmpty: false,
                      options: [
                        { label: "保守策略", description: "先验证再修改" },
                        { label: "激进策略" },
                      ],
                    },
                  ],
                  submittedAt: null,
                },
              ]
            : [],
          activeTurn: null,
          latestTurnId: "t-ux",
          latestTurnEndedAt: "2027-01-01T00:05:00.000Z",
          lastError: null,
          deterministicSummary: {
            turnId: "t-ux",
            latestReplyExcerpt: "等待确认策略",
            latestUserPromptExcerpt: "",
            touchedFiles: [],
            toolStats: { total: 1, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 },
            lastToolSummary: null,
            outcome: "completed",
            errorExcerpt: null,
            extractedAt: "2027-01-01T00:05:00.000Z",
          },
          aiSummary: null,
        },
        queueItems: [
          {
            messageId: "q-edit-1",
            text: "旧的排队任务内容",
            rawText: "  旧的排队任务内容\n  保留缩进  ",
            editable: true,
            editBlockedReason: null,
          },
          {
            messageId: "q-edit-blocked",
            text: "带附件的排队任务",
            rawText: null,
            editable: false,
            editBlockedReason: "包含附件的排队消息不可就地编辑",
          },
        ],
        backgroundWorkItems: [],
        lastUsage: null,
        aiSummaryInFlight: false,
      };
    }
    if (name === respondPermissionRpc.name) {
      return { status: "submitted", requestId: String(input.requestId) };
    }
    if (name === manageQueueRpc.name) {
      return { ok: true, requeuedCount: 1 };
    }
    return {};
  });

  mod.setRosterData({
    projects: [{ id: "p-1", hostId: "host-local", displayName: "Zeonest", rootPath: "/repo" }],
    workspaces: [
      { id: "ws-1", hostId: "host-local", name: "cockpit", title: "驾驶舱开发", projectId: "p-1", projectDisplayName: "Zeonest", branch: "feat/ux", directory: "/repo", kind: "worktree", background: false, indicator: "needs_input", diffStat: { additions: 15, deletions: 3 }, pinnedAt: null, labels: [] },
    ],
    agents: [
      { id: "a-ux", hostId: "host-local", workspaceId: "ws-1", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "主控会话", cwd: "/repo", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:05:00.000Z", lastActivityAt: "2027-01-01T00:05:00.000Z", requiresAttention: true, attentionReason: "permission", currentModeId: null, thinkingOptionId: null },
    ],
  });
  mod.setWorkspaceLayoutState("ws-1", {
    panes: [{ id: "main-1", kind: "main", tabIds: ["tab-ux"], activeTabId: "tab-ux" }],
    tabs: [{ id: "tab-ux", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-ux" }, locations: ["workspace"], title: "主控会话", modified: false }],
    focusedPaneId: "main-1",
    focusedTabId: "tab-ux",
    explorer: { visible: true },
  });

  let renderer: ReactTestRenderer | null = null;
  t.after(async () => {
    if (renderer) await act(async () => { renderer?.unmount(); });
    await stop();
  });

  // 1. Mount with companion features DISABLED -> verify bottom placeholder, inline question form, decision-blocked snooze, subagent section & queue edit!
  await act(async () => {
    renderer = create(
      React.createElement(briefPanelComp!, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-1",
        params: {},
        revision: 1,
        tab: { id: "tab-b", setTitle: () => {}, setModified: () => {}, state: {}, setState: () => {}, close: () => {} },
        navigation: { openAgent: () => {}, openWorkspace: () => {} },
      }),
    );
  });

  const textDisabled = collectText(renderer!);
  assert.match(textDisabled, /请选择执行策略？/, "structured question MUST render inline");
  assert.match(textDisabled, /待决策请求不可稍后处理/, "decision-blocked snooze notice MUST be explicit");
  assert.doesNotMatch(textDisabled, /当前会话暂无关联/, "contextual brief MUST omit empty subagent boilerplate");
  assert.match(textDisabled, /「文件活动」「会话洞察」当前未启用/, "disabled companion placeholder MUST appear at bottom");

  // Click "前往功能集开启" -> opens zeonest-features
  const openFeaturesBtn = renderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n).includes("前往功能集开启"))[0];
  assert.ok(openFeaturesBtn);
  await act(async () => { openFeaturesBtn.props.onPress(); });
  assert.deepEqual(openedSettings, ["zeonest-features"]);

  // Select option "保守策略" and submit inline question answer!
  const optBtn = renderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n).includes("保守策略"))[0];
  assert.ok(optBtn);
  await act(async () => { optBtn.props.onPress(); });
  const submitQBtn = renderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n).includes("提交回答"))[0];
  assert.ok(submitQBtn);
  await act(async () => { submitQBtn.props.onPress(); });
  const permCall = rpcCalls.find((c) => c.name === respondPermissionRpc.name);
  assert.ok(permCall);
  assert.equal(permCall.input.behavior, "allow");
  assert.deepEqual((permCall.input.updatedInput as { answers?: Record<string, string> })?.answers, {
    策略: "保守策略",
    "请选择执行策略？": "保守策略",
  });

  // Edit queued message inline using lossless verbatim rawText (preserving leading spaces & newlines, P0-3)!
  const editQueueBtn = renderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "编辑")[0];
  assert.ok(editQueueBtn);
  await act(async () => { editQueueBtn.props.onPress(); });
  const editInput = renderer!.root.findAll(
    (n) => String(n.type) === "TextInput" && n.props.value === "  旧的排队任务内容\n  保留缩进  ",
  )[0];
  assert.ok(editInput, "editor MUST initialize from verbatim rawText");
  await act(async () => { editInput.props.onChangeText("  修改后的排队任务\n  第二行  "); });
  const saveQueueBtn = renderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n).includes("保存修改"))[0];
  assert.ok(saveQueueBtn);
  await act(async () => { saveQueueBtn.props.onPress(); });
  const editCall = rpcCalls.find((c) => c.name === manageQueueRpc.name && c.input.action === "edit");
  assert.ok(editCall);
  assert.equal(editCall.input.messageId, "q-edit-1");
  assert.equal(editCall.input.text, "  修改后的排队任务\n  第二行  ", "submitted edit text MUST NOT be trimmed");
  assert.match(textDisabled, /不可编辑/, "non-editable queue item MUST show disabled indicator");

  // 2. Remount with companion features ENABLED + active snooze countdown!
  companionEnabledIds = ["file-activity", "session-stats"];
  briefHasPerm = false;
  const futureSnooze = new Date(Date.now() + 25 * 60_000).toISOString();
  await act(async () => {
    mod.mutateAgentInPlaceKeepingRefOrder("host-local", "a-ux", {
      requiresAttention: false,
      attentionReason: null,
    });
    watchCb?.({
      instanceId: "srv-ux",
      hostId: "host-local",
      revision: 2,
      ledgers: {
        "a-ux": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: futureSnooze, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-ux",
          latestTurnEndedAt: "2027-01-01T00:05:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
        },
      },
      soundCue: null,
    });
    renderer?.unmount();
    renderer = create(
      React.createElement(briefPanelComp!, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-1",
        params: {},
        revision: 2,
        tab: { id: "tab-b", setTitle: () => {}, setModified: () => {}, state: {}, setState: () => {}, close: () => {} },
        navigation: { openAgent: () => {}, openWorkspace: () => {} },
      }),
    );
  });

  const textEnabled = collectText(renderer!);
  assert.match(textEnabled, /已稍后 · 剩 \d+m（至 /, "active snooze countdown banner MUST be clearly displayed");
  assert.ok(renderer!.root.findByProps({ testID: "cockpit-companion-session-stats" }), "enabled session-stats section MUST render");
  assert.match(textEnabled, /42%/, "session-stats context percent MUST come from companion RPC");
  assert.ok(renderer!.root.findByProps({ testID: "cockpit-companion-file-activity" }), "enabled file-activity row MUST render");
  assert.doesNotMatch(textEnabled, /当前未启用/, "unavailable placeholder MUST hide when both companions are enabled");
});

test("Astra R1 regressions (client): optional skip preserves answers, cross-agent same requestId isolates form, queue edit gen guard, probe_failed/error stats state, multi-member workspace & idle subagent expand", async (t) => {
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
    rpc: async () => ({ instanceId: "srv-r1", hostId: "host-local", revision: 0, ledgers: {}, soundCue: null }),
    sidebarView: { isActive: () => true, select: async () => {}, selectDefault: async () => {}, toggle: async () => {}, subscribe: () => () => {} },
    addSidebarView: (c: { Component: React.ComponentType<Record<string, unknown>> }) => { sidebarViewComp = c.Component; return () => {}; },
    addWorkspacePanel: (c: { Component: React.ComponentType<Record<string, unknown>> }) => { briefPanelComp = c.Component; return () => {}; },
    addSidebarHeaderItem: () => () => {},
    addAction: () => () => {},
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
    onNotificationOpen: () => () => {},
    openSettings: () => {},
    workspaceLayout: () => ({
      get: () => ({ panes: [], tabs: [], focusedPaneId: null, focusedTabId: null, explorer: { visible: true } }),
      open: () => ({ tabId: "t", paneId: "explorer" }),
    }),
  };

  const stop = mod.contributeClient(mockClient);
  mod.setSettingsState({
    status: "ready",
    revision: "r1",
    values: { ...defaultCockpitPreferences, autoMarkReadOnFocus: false, staleInactiveDays: 0 },
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  });

  const rpcCalls: Array<{ name: string; input: Record<string, unknown> }> = [];
  let resolveEdit1!: (v: unknown) => void;
  let statsMode: "probe_fail" | "stats_error" | "ok" = "probe_fail";
  let queueBriefItems: Array<{
    messageId: string;
    text: string;
    rawText: string | null;
    editable: boolean;
    editBlockedReason: string | null;
  }> = [
    { messageId: "q-1", text: "一", rawText: "一", editable: true, editBlockedReason: null },
    { messageId: "q-2", text: "二", rawText: "二", editable: true, editBlockedReason: null },
  ];
  const sidebarOpenedAgents: unknown[] = [];

  let briefFailNext = false;
  let serverRecoveryItems: Array<{ id: string; text: string; status: "unrecovered" | "uncertain"; reason?: string }> = [];
  let resendFailOnce = true;

  mod.setRpcResponder(async (name: string, input: Record<string, unknown>) => {
    rpcCalls.push({ name, input });
    if (name === companionRuntimeProbeRpc.name) {
      if (statsMode === "probe_fail") throw new Error("network blip");
      return { enabledIds: ["file-activity", "session-stats"] };
    }
    if (name === companionSessionStatsRefreshRpc.name) {
      if (statsMode === "probe_fail") throw new Error("transient stats error");
      if (statsMode === "stats_error") return { agentId: String(input.agentId), status: "error" };
      return {
        agentId: String(input.agentId),
        status: "ready",
        counts: { tools: 4, toolsFailed: 0 },
        context: { percent: 30, tone: "default" },
        cache: { hitPercent: 80, tone: "ok" },
        usage: { inputTokens: 1000, outputTokens: 200, totalCostUsd: 0.01 },
        execution: { filesTouched: 1 },
      };
    }
    if (name === manageQueueRpc.name && input.messageId === "q-1") {
      return new Promise((r) => { resolveEdit1 = r; });
    }
    if (name === manageQueueRpc.name && input.messageId === "q-fail") {
      queueBriefItems = [];
      serverRecoveryItems = [
        { id: "rec-a", text: "A_编辑失败未知", status: "uncertain", reason: "网络超时" },
        { id: "rec-b", text: "  B_尚未重发\n  保留缩进  ", status: "unrecovered", reason: "前序失败" },
      ];
      // Simulate 30s outer RPC timeout — client receives error, but subsequent brief fetch recovers server-retained items!
      throw new Error("RPC timed out after 30000ms");
    }
    if (name === manageQueueRpc.name && input.action === "resend_recovery") {
      const recId = String(input.recoveryId);
      if (resendFailOnce) {
        resendFailOnce = false;
        throw new Error("manual resend ack timeout");
      }
      serverRecoveryItems = serverRecoveryItems.filter((item) => item.id !== recId);
      return { ok: true, recoveryItems: [...serverRecoveryItems] };
    }
    if (name === manageQueueRpc.name && input.action === "dismiss_recovery") {
      const recId = String(input.recoveryId);
      serverRecoveryItems = serverRecoveryItems.filter((item) => item.id !== recId);
      return { ok: true, recoveryItems: [...serverRecoveryItems] };
    }
    if (name === sendMessageRpc.name) {
      return { status: "submitted" };
    }
    if (name === getAgentBriefRpc.name) {
      if (briefFailNext) {
        briefFailNext = false;
        throw new Error("brief refresh failed");
      }
      const aid = String(input.agentId);
      return {
        agentId: aid,
        ledger: {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [
            {
              id: "same-req-id",
              provider: "pi",
              name: "ask_user_question",
              kind: "question",
              title: aid === "a-1" ? "问题A" : "问题B",
              questions: [
                { header: "Q1", question: "第一题（可选）", options: [], multiSelect: false, allowOther: false, allowEmpty: true },
                { header: "Q2", question: "第二题（可选）", options: [], multiSelect: false, allowOther: false, allowEmpty: true },
              ],
              submittedAt: null,
            },
          ],
          activeTurn: null,
          latestTurnId: "t-1",
          latestTurnEndedAt: "2027-01-01T00:05:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
        },
        queueItems: queueBriefItems,
        queueRecoveryItems: aid === "a-1" ? serverRecoveryItems : [],
        backgroundWorkItems: [],
        lastUsage: null,
        aiSummaryInFlight: false,
      };
    }
    if (name === respondPermissionRpc.name) {
      return { status: "submitted", requestId: String(input.requestId) };
    }
    return {};
  });

  mod.setRosterData({
    projects: [{ id: "p-1", hostId: "host-local", displayName: "Zeonest", rootPath: "/repo" }],
    workspaces: [
      { id: "ws-multi", hostId: "host-local", name: "multi", title: "多会话空间", projectId: "p-1", projectDisplayName: "Zeonest", branch: "main", directory: "/repo", kind: "worktree", background: false, indicator: "done", diffStat: null, pinnedAt: null, labels: [] },
      { id: "ws-sub", hostId: "host-local", name: "sub", title: "父子空闲空间", projectId: "p-1", projectDisplayName: "Zeonest", branch: "sub", directory: "/repo", kind: "worktree", background: false, indicator: "done", diffStat: null, pinnedAt: null, labels: [] },
    ],
    agents: [
      { id: "a-1", hostId: "host-local", workspaceId: "ws-multi", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "会话一", cwd: "/repo", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:05:00.000Z", lastActivityAt: "2027-01-01T00:05:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-2", hostId: "host-local", workspaceId: "ws-multi", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "会话二", cwd: "/repo", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:04:00.000Z", lastActivityAt: "2027-01-01T00:04:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-parent", hostId: "host-local", workspaceId: "ws-sub", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "空闲父", cwd: "/repo", createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:03:00.000Z", lastActivityAt: "2027-01-01T00:03:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-child", hostId: "host-local", workspaceId: "ws-sub", parentAgentId: "a-parent", provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "已完成子任务", cwd: "/repo", createdAt: "2027-01-01T00:01:00.000Z", updatedAt: "2027-01-01T00:03:00.000Z", lastActivityAt: "2027-01-01T00:03:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
    ],
  });

  mod.setWorkspaceLayoutState("ws-multi", {
    panes: [{ id: "main-1", kind: "main", tabIds: ["tab-1"], activeTabId: "tab-1" }],
    tabs: [{ id: "tab-1", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-1" }, locations: ["workspace"], title: "会话一", modified: false }],
    focusedPaneId: "main-1",
    focusedTabId: "tab-1",
    explorer: { visible: true },
  });

  let briefRenderer: ReactTestRenderer | null = null;
  let sidebarRenderer: ReactTestRenderer | null = null;
  t.after(async () => {
    if (briefRenderer) await act(async () => { briefRenderer?.unmount(); });
    if (sidebarRenderer) await act(async () => { sidebarRenderer?.unmount(); });
    await stop();
  });

  await act(async () => {
    briefRenderer = create(
      React.createElement(briefPanelComp!, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-multi",
        params: {},
        revision: 1,
        tab: { id: "tab-b", setTitle: () => {}, setModified: () => {}, state: {}, setState: () => {}, close: () => {} },
        navigation: { openAgent: () => {}, openWorkspace: () => {} },
      }),
    );
  });

  // [P1-9] Probe failure renders visible retryable degraded placeholder!
  assert.match(collectText(briefRenderer!), /暂未能确认「文件活动 \/ 会话洞察」启用状态/);
  assert.match(collectText(briefRenderer!), /重新探测/);

  // [P1-4] Fill Q1 in optional 2-question form, then click "跳过" -> Q1 answer MUST be preserved!
  const q1Input = briefRenderer!.root.findAll((n) => String(n.type) === "TextInput" && n.props.placeholder === "输入你的回答…")[0];
  assert.ok(q1Input);
  await act(async () => { q1Input.props.onChangeText("已填第一题"); });
  const skipBtn = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "跳过")[0];
  assert.ok(skipBtn);
  await act(async () => { skipBtn.props.onPress(); });
  const skipCall = rpcCalls.find((c) => c.name === respondPermissionRpc.name);
  assert.equal(skipCall?.input.behavior, "allow");
  assert.equal((skipCall?.input.updatedInput as { answers?: Record<string, string> })?.answers?.Q1, "已填第一题");

  // [P1-R2-3 & P1-4] While Q1 save is in-flight, Q2 edit button MUST be disabled; if post-save brief refresh FAILS,
  // queue stays locked ("队列待刷新") until an authoritative refresh succeeds with NEW daemon IDs!
  const editBtns = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "编辑");
  await act(async () => { editBtns[0]!.props.onPress(); });
  const saveBtn1 = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n).includes("保存修改"))[0];
  await act(async () => { saveBtn1!.props.onPress(); });
  const editBtn2WhileSaving = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "编辑")[0];
  assert.equal(editBtn2WhileSaving?.props.disabled, true, "sibling queue edits MUST be locked while save is in-flight");
  briefFailNext = true;
  queueBriefItems = [
    { messageId: "q-1-requeued", text: "一", rawText: "一", editable: true, editBlockedReason: null },
    { messageId: "q-2-requeued", text: "二", rawText: "二", editable: true, editBlockedReason: null },
    { messageId: "q-fail", text: "将失败项", rawText: "将失败项", editable: true, editBlockedReason: null },
  ];
  await act(async () => { resolveEdit1({ ok: true, orderPreserved: true, requeuedCount: 2 }); });
  assert.match(collectText(briefRenderer!), /队列待刷新/, "failed post-save refresh MUST lock stale queue & prompt refresh");
  const staleLockedBtns = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "编辑");
  assert.equal(staleLockedBtns[0]?.props.disabled, true, "stale queue buttons MUST stay disabled until authoritative refresh succeeds");
  const refreshQueueBtn = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "队列待刷新")[0];
  assert.ok(refreshQueueBtn);
  await act(async () => { refreshQueueBtn.props.onPress(); });
  const editBtnsAfterRefresh = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "编辑");
  assert.equal(editBtnsAfterRefresh.length, 3);
  assert.equal(editBtnsAfterRefresh[2]?.props.disabled, false);

  // [P0-R2-1 + P1-1 + P1-2] Outer 30s RPC timeout still surfaces server-retained queueRecoveryItems via brief refresh;
  // failed manual resend flips "unrecovered" -> "uncertain" instead of claiming safe resend!
  await act(async () => { editBtnsAfterRefresh[2]!.props.onPress(); });
  const saveFailBtn = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n).includes("保存修改"))[0];
  await act(async () => { saveFailBtn!.props.onPress(); });
  const textWithRecovery = collectText(briefRenderer!);
  assert.match(textWithRecovery, /待恢复排队消息/, "server-retained recovery tray MUST render even after 30s RPC timeout & empty queue");
  assert.match(textWithRecovery, /A_编辑失败未知/);
  assert.match(textWithRecovery, /B_尚未重发/);
  assert.match(textWithRecovery, /未重新发送/);

  // 1st click on "重新入队" throws transport timeout -> item MUST flip to "发送状态未知" (never stay "可安全重发"!)
  const resendSafeBtn = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "重新入队")[0];
  assert.ok(resendSafeBtn);
  await act(async () => { resendSafeBtn.props.onPress(); });
  assert.doesNotMatch(collectText(briefRenderer!), /未重新发送（可安全重发）/, "failed manual resend MUST flip status to uncertain");

  // 2nd click ("核对后仍重新入队") succeeds via server-side resend_recovery and removes rec-b!
  const resendUncertainBtns = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "核对后仍重新入队");
  assert.ok(resendUncertainBtns.length >= 2);
  await act(async () => { resendUncertainBtns[1]!.props.onPress(); });
  const resendRpcCall = rpcCalls.find((c) => c.name === manageQueueRpc.name && c.input.action === "resend_recovery" && c.input.recoveryId === "rec-b");
  assert.ok(resendRpcCall, "recovery resend MUST invoke server resend_recovery preserving verbatim text");
  assert.doesNotMatch(collectText(briefRenderer!), /B_尚未重发/);

  // [P1-5] Switch from a-1 to a-2 (SAME requestId "same-req-id") -> form state MUST reset clean!
  statsMode = "stats_error";
  await act(async () => {
    mod.setWorkspaceLayoutState("ws-multi", {
      panes: [{ id: "main-1", kind: "main", tabIds: ["tab-2"], activeTabId: "tab-2" }],
      tabs: [{ id: "tab-2", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-2" }, locations: ["workspace"], title: "会话二", modified: false }],
      focusedPaneId: "main-1",
      focusedTabId: "tab-2",
      explorer: { visible: true },
    });
  });
  const q1InputOnA2 = briefRenderer!.root.findAll((n) => String(n.type) === "TextInput" && n.props.placeholder === "输入你的回答…")[0];
  assert.equal(q1InputOnA2?.props.value, "", "same requestId on different agent MUST NOT inherit previous agent's answers");

  // [P1-R2-5] Retry probe -> enabled + stats_error; then refresh while probe FAILS -> MUST degrade back to probe_failed & hide file-activity!
  const retryProbeBtn = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "重新探测")[0];
  assert.ok(retryProbeBtn);
  await act(async () => { retryProbeBtn.props.onPress(); });
  assert.match(collectText(briefRenderer!), /「会话洞察」返回异常状态/);
  assert.ok(briefRenderer!.root.findByProps({ testID: "cockpit-companion-file-activity" }));

  statsMode = "probe_fail";
  const topRefreshBtn = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "刷新简报")[0];
  assert.ok(topRefreshBtn);
  await act(async () => { topRefreshBtn.props.onPress(); });
  const textAfterRefreshFail = collectText(briefRenderer!);
  assert.equal(
    briefRenderer!.root.findAll((n) => n.props?.testID === "cockpit-companion-file-activity").length,
    0,
    "refresh probe failure MUST hide stale enabled companion row",
  );
  assert.match(textAfterRefreshFail, /重新探测/, "refresh probe failure MUST enter visible degraded state");

  statsMode = "ok";
  const retryAfterRefreshFail = briefRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "重新探测")[0];
  assert.ok(retryAfterRefreshFail);
  await act(async () => { retryAfterRefreshFail.props.onPress(); });
  assert.match(collectText(briefRenderer!), /30%/, "retry after refresh failure MUST recover companion stats");

  // [P1-7, P1-8 & P1-R2-4] Left Sidebar: multi-member workspace expands on click, single-member idle workspace
  // retains `▸ 1 子任务`, and clicking subagent during multi-select navigates instead of hidden broadcast selection!
  await act(async () => {
    watchCb?.({ instanceId: "srv-r1", hostId: "host-local", revision: 1, ledgers: {}, soundCue: null });
    sidebarRenderer = create(
      React.createElement(sidebarViewComp!, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: { workspace: null, agent: null },
        navigation: {
          openAgent: (ref: unknown) => sidebarOpenedAgents.push(ref),
          openWorkspace: () => {},
          openTerminal: () => {},
          openProject: () => {},
        },
        dismiss: () => {},
      }),
    );
  });

  const sidebarInitial = collectText(sidebarRenderer!);
  assert.match(sidebarInitial, /多会话空间/);
  assert.match(sidebarInitial, /2 会话/);
  assert.match(sidebarInitial, /父子空闲空间/);
  assert.match(sidebarInitial, /1 子任务/, "single-member idle workspace MUST keep folded subagent toggle");

  // Expand single-member idle parent's subagent!
  const subToggle = sidebarRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n).includes("1 子任务"))[0];
  assert.ok(subToggle);
  await act(async () => { subToggle.props.onPress(); });
  assert.match(collectText(sidebarRenderer!), /已完成子任务/, "clicking subagent toggle in idle workspace MUST reveal child agent");

  // [P1-R2-4] Enter multiSelectMode and click child row -> MUST navigate (NOT silently select for broadcast!)
  const multiBtn = sidebarRenderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "批量广播多选")[0];
  assert.ok(multiBtn);
  await act(async () => { multiBtn.props.onPress(); });
  const childRow = sidebarRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n).includes("已完成子任务"))[0];
  assert.ok(childRow);
  await act(async () => { childRow.props.onPress(); });
  assert.equal(sidebarOpenedAgents.length, 1, "clicking idle subagent in multi-select MUST navigate consistently");
  assert.match(collectText(sidebarRenderer!), /已选 0\s*\/20/, "idle subagent MUST NOT be silently selected for broadcast");

  // Expand multi-member workspace -> reveals explicit per-member rows!
  const multiToggle = sidebarRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n).includes("2 会话"))[0];
  assert.ok(multiToggle);
  await act(async () => { multiToggle.props.onPress(); });
  const sidebarExpanded = collectText(sidebarRenderer!);
  assert.match(sidebarExpanded, /会话一/);
  assert.match(sidebarExpanded, /会话二/);
});

test("unified workspace-first card (no split on running), project dedup & dual-layer provider subagents UI", async (t) => {
  const mod = await buildUiHarness(t);
  mod.resetMockHost();

  let SidebarView: React.ComponentType<Record<string, unknown>> | null = null;
  let BriefPanel: React.ComponentType<Record<string, unknown>> | null = null;
  let watchCb: ((ev: unknown) => void) | null = null;

  const mockClient = {
    subscribe: (_c: unknown, _i: unknown, onEvent: (ev: unknown) => void) => {
      watchCb = onEvent;
      return () => {};
    },
    rpc: async () => ({
      instanceId: "srv-dual",
      hostId: "host-local",
      revision: 0,
      ledgers: {},
      soundCue: null,
    }),
    sidebarView: { isActive: () => true, select: async () => {}, selectDefault: async () => {}, toggle: async () => {}, subscribe: () => () => {} },
    addSidebarView: (c: { Component: React.ComponentType<Record<string, unknown>> }) => { SidebarView = c.Component; return () => {}; },
    addWorkspacePanel: (c: { Component: React.ComponentType<Record<string, unknown>> }) => { BriefPanel = c.Component; return () => {}; },
    addSidebarHeaderItem: () => () => {},
    addAction: () => () => {},
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
    onNotificationOpen: () => () => {},
    openSettings: () => {},
    workspaceLayout: () => ({ get: () => ({ explorer: { visible: true }, tabs: [], panes: [], focusedTabId: null, focusedPaneId: null }), open: () => {}, subscribe: () => () => {} }),
  };

  mod.setSettingsState({
    status: "ready",
    revision: "rev-dual-1",
    values: {
      autoMarkReadOnFocus: false,
      autoReadDelayMs: 2000,
      defaultSnoozeMinutes: 60,
      staleInactiveDays: 7,
      stuckMinutes: 5,
      toolErrorLoopThreshold: 3,
      autoOpenBriefMode: "urgent_only",
      notifyOnPermission: true,
      notifyOnErrorOrStuck: true,
      notifyOnFinish: false,
      soundEnabled: false,
      aiSummaryEnabled: false,
      aiSummaryEngine: "paseo",
      aiDelaySeconds: 6,
      paseoModelMode: "follow_agent",
      paseoFixedModel: "",
      httpProtocol: "openai",
      httpBaseUrl: "https://api.openai.com/v1",
      httpModel: "",
      httpTimeoutMs: 20_000,
    },
  });

  mod.setRpcResponder(async (name: string) => {
    if (name === companionRuntimeProbeRpc.name) {
      return { enabledIds: ["file-activity", "session-stats"] };
    }
    if (name === companionSessionStatsRefreshRpc.name) {
      return {
        agentId: "a-run",
        status: "ready",
        counts: { tools: 4, toolsFailed: 0 },
        context: { percent: 12, tone: "default" },
        cache: { hitPercent: 75, tone: "ok" },
        usage: { inputTokens: 12000, outputTokens: 2000, totalCostUsd: 0.02 },
        execution: { filesTouched: 2 },
      };
    }
    if (name === getAgentBriefRpc.name) {
      return {
        agentId: "a-run",
        ledger: {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 0, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-1",
          latestTurnEndedAt: null,
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
          providerSubagents: [
            {
              id: "ps-1",
              parentSubagentId: null,
              title: "Dev Stack Researcher",
              description: "本地环境深度调研",
              subtitle: null,
              status: "running",
              toolCallId: "call_1",
              updatedAt: "2027-01-20T12:00:00.000Z",
              lastAction: "bash: system_profiler",
              archived: false,
            },
          ],
          waitingOn: 0,
        },
        queueItems: [],
        queueRecoveryItems: [],
        backgroundWorkItems: [],
        lastUsage: null,
        aiSummaryInFlight: false,
      };
    }
    return {};
  });

  mod.setRosterData({
    projects: [
      { id: "p-hy", hostId: "host-local", displayName: "hyrilx", rootPath: "/hyrilx" },
      { id: "p-same", hostId: "host-local", displayName: "same-name", rootPath: "/same" },
    ],
    workspaces: [
      { id: "ws-active", hostId: "host-local", name: "测试用", title: "测试用", projectId: "p-hy", projectDisplayName: "hyrilx", branch: "main", directory: "/hyrilx", kind: "worktree", background: false, indicator: "running", diffStat: { additions: 46130, deletions: 5 }, pinnedAt: null, labels: [] },
      { id: "ws-same", hostId: "host-local", name: "same-name", title: "same-name", projectId: "p-same", projectDisplayName: "same-name", branch: null, directory: "/same", kind: "directory", background: false, indicator: "done", diffStat: null, pinnedAt: null, labels: [] },
    ],
    agents: [
      { id: "a-run", hostId: "host-local", workspaceId: "ws-active", parentAgentId: null, provider: "antigravity", model: "gemini", status: "running", background: false, backgroundWork: { count: 0 }, title: "🤖 测试提问", cwd: "/hyrilx", createdAt: "2027-01-20T10:00:00.000Z", updatedAt: "2027-01-20T12:00:00.000Z", lastActivityAt: "2027-01-20T12:00:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-sibling-idle", hostId: "host-local", workspaceId: "ws-active", parentAgentId: null, provider: "pi", model: "m", status: "closed", background: false, backgroundWork: { count: 0 }, title: "兄弟空闲会话", cwd: "/hyrilx", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z", lastActivityAt: "2026-12-01T10:00:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      // Child agent linked ONLY via labels["paseo.parent-agent-id"] fallback!
      { id: "a-label-child", hostId: "host-local", workspaceId: "ws-active", parentAgentId: null, labels: { "paseo.parent-agent-id": "a-run" }, provider: "pi", model: "m", status: "running", background: false, backgroundWork: { count: 0 }, title: "标签派生子会话", cwd: "/hyrilx", createdAt: "2027-01-20T11:55:00.000Z", updatedAt: "2027-01-20T12:00:00.000Z", lastActivityAt: "2027-01-20T12:00:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-same", hostId: "host-local", workspaceId: "ws-same", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "单会话", cwd: "/same", createdAt: "2027-01-20T11:50:00.000Z", updatedAt: "2027-01-20T11:50:00.000Z", lastActivityAt: "2027-01-20T11:50:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
    ],
  });

  mod.setWorkspaceLayoutState("ws-active", {
    focusedTabId: "tab-run",
    focusedPaneId: "main-1",
    tabs: [{ id: "tab-run", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-run" }, locations: ["workspace"], title: "🤖 测试提问", modified: false }],
    panes: [{ id: "main-1", kind: "main", tabIds: ["tab-run"], activeTabId: "tab-run" }],
    explorer: { visible: true },
  });

  const stop = mod.contributeClient(mockClient);
  assert.ok(SidebarView && BriefPanel);

  let sidebarRenderer: ReactTestRenderer | null = null;
  let briefRenderer: ReactTestRenderer | null = null;
  t.after(async () => {
    if (sidebarRenderer) await act(async () => { sidebarRenderer?.unmount(); });
    if (briefRenderer) await act(async () => { briefRenderer?.unmount(); });
    await stop();
  });
  await act(async () => {
    sidebarRenderer = create(
      React.createElement(SidebarView!, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: { workspace: null, agent: null },
        navigation: { openAgent: () => {}, openWorkspace: () => {}, openTerminal: () => {}, openProject: () => {} },
        dismiss: () => {},
      }),
    );
    briefRenderer = create(
      React.createElement(BriefPanel!, {
        theme: THEME,
        host: { id: "host-local", name: "local" },
        workspaceId: "ws-active",
        tab: { id: "brief-1", setTitle: () => {}, setModified: () => {}, close: () => {} },
        navigation: { openAgent: () => {}, openWorkspace: () => {} },
      }),
    );
  });
  await act(async () => {
    watchCb?.({
      instanceId: "srv-dual",
      hostId: "host-local",
      revision: 1,
      ledgers: {
        "a-run": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 0, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-1",
          latestTurnEndedAt: null,
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
          providerSubagents: [
            {
              id: "ps-1",
              parentSubagentId: null,
              title: "Dev Stack Researcher",
              description: "本地环境深度调研",
              subtitle: null,
              status: "running",
              toolCallId: "call_1",
              updatedAt: "2027-01-20T12:00:00.000Z",
              lastAction: "bash: system_profiler",
              archived: false,
            },
          ],
          waitingOn: 0,
        },
      },
      soundCue: null,
    });
  });

  const sidebarText = collectText(sidebarRenderer!);
  assert.match(sidebarText, /运行中 · 1/);
  assert.match(sidebarText, /测试用/);
  assert.match(sidebarText, /🤖 测试提问/);
  assert.match(sidebarText, /兄弟空闲会话/, "active multi-agent workspace MUST auto-expand and keep sibling idle agent visible inline");
  assert.doesNotMatch(sidebarText, /沉睡（/, "dormant sibling MUST NOT split active workspace into dormant bucket");
  assert.match(sidebarText, /2 子任务运行中/, "BOTH label-linked Paseo child AND running Provider subagent MUST count");
  assert.match(sidebarText, /\+\s*46\.1k/, "large diffStat MUST render compactly");
  // Same-name workspace deduplicates project name (appears once, not twice!)
  assert.equal((sidebarText.match(/same-name/g) ?? []).length, 1, "identical workspace/project name MUST be deduplicated");

  // Expand subtasks in sidebar -> shows BOTH Paseo child AND Provider subagent!
  const subBtn = sidebarRenderer!.root.findAll((n) => String(n.type) === "Pressable" && instanceText(n).includes("2 子任务运行中"))[0];
  assert.ok(subBtn);
  await act(async () => { subBtn.props.onPress(); });
  const sidebarSubText = collectText(sidebarRenderer!);
  assert.match(sidebarSubText, /标签派生子会话/);
  assert.match(sidebarSubText, /Dev Stack Researcher/);

  // Right brief shows BOTH Paseo child AND Provider subagent under 父子 Agent 链路!
  const briefText = collectText(briefRenderer!);
  assert.match(briefText, /父子 Agent 链路/);
  assert.match(briefText, /2 运行 \/ 2 共/);
  assert.match(briefText, /标签派生子会话/);
  assert.match(briefText, /Dev Stack Researcher/);
  assert.match(briefText, /bash: system_profiler/);

  // [P2-3] Multi-select + collapse multi-agent workspace surfaces `已选 1` indicator & expanded/checked a11y states!
  const multiSelectBtn = sidebarRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "批量广播多选",
  )[0];
  assert.ok(multiSelectBtn);
  await act(async () => { multiSelectBtn.props.onPress(); });
  const runningMemberRow = sidebarRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityRole === "checkbox" && instanceText(n).includes("🤖 测试提问"),
  )[0];
  assert.ok(runningMemberRow);
  await act(async () => { runningMemberRow.props.onPress(); });
  const wsCollapseBtn = sidebarRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityState?.expanded === true && instanceText(n).includes("2 会话"),
  )[0];
  assert.ok(wsCollapseBtn);
  await act(async () => { wsCollapseBtn.props.onPress(); });
  assert.match(collectText(sidebarRenderer!), /已选 1/, "collapsed multi-agent workspace MUST display hidden selected count");
});

test("restored sidebarView after reload syncs sidebarViewActive and auto-reads unread focused agent (Bug #2A)", async (t) => {
  const mod = await buildUiHarness(t);
  mod.resetMockHost();

  let SidebarView: React.ComponentType<Record<string, unknown>> | null = null;
  let registered = false;
  let watchCb: ((ev: unknown) => void) | null = null;
  let watchSubscribeCalls = 0;
  let failAutoReadOnce = true;
  let failNextWatchReady = false;
  const watchClosedBox: { fn: ((info: { error?: Error }) => void) | null } = { fn: null };
  const autoReadCalls: Array<Record<string, unknown>> = [];

  const mockClient = {
    subscribe: (
      _c: unknown,
      _i: unknown,
      onEvent: (ev: unknown) => void,
      opts?: { onClosed?: (info: { error?: Error }) => void },
    ) => {
      watchSubscribeCalls += 1;
      watchCb = onEvent;
      watchClosedBox.fn = opts?.onClosed ?? null;
      const stopFn = Object.assign(() => {}, {
        ready: failNextWatchReady
          ? Promise.reject(new Error("ready handshake failed"))
          : Promise.resolve(),
      });
      failNextWatchReady = false;
      return stopFn;
    },
    rpc: async () => ({
      instanceId: "srv-reload",
      hostId: "host-local",
      revision: 1,
      ledgers: {},
      soundCue: null,
    }),
    sidebarView: {
      // Simulate real Paseo reload: returns false BEFORE addSidebarView registers the ID,
      // then returns true AFTER registration WITHOUT firing subscribe()!
      isActive: () => registered,
      select: async () => {},
      selectDefault: async () => {},
      toggle: async () => {},
      subscribe: () => () => {},
    },
    addSidebarView: (c: { Component: React.ComponentType<Record<string, unknown>> }) => {
      registered = true;
      SidebarView = c.Component;
      return () => { registered = false; };
    },
    addWorkspacePanel: () => () => {},
    addSidebarHeaderItem: () => () => {},
    addAction: () => () => {},
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
    onNotificationOpen: () => () => {},
    openSettings: () => {},
    workspaceLayout: () => ({
      get: () => ({
        explorer: { visible: false },
        tabs: [
          { id: "tab-reload", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-unread" }, locations: ["workspace"], title: "你好问候", modified: false },
        ],
        panes: [{ id: "main-1", kind: "main", tabIds: ["tab-reload"], activeTabId: "tab-reload" }],
        focusedTabId: "tab-reload",
        focusedPaneId: "main-1",
      }),
      open: () => {},
      subscribe: () => () => {},
    }),
  };

  mod.setSettingsState({
    status: "ready",
    revision: "rev-reload",
    values: {
      autoMarkReadOnFocus: true,
      autoReadDelayMs: 30,
      defaultSnoozeMinutes: 60,
      staleInactiveDays: 7,
      stuckMinutes: 5,
      toolErrorLoopThreshold: 3,
      autoOpenBriefMode: "urgent_only",
      notifyOnPermission: true,
      notifyOnErrorOrStuck: true,
      notifyOnFinish: false,
      soundEnabled: false,
      aiSummaryEnabled: false,
      aiSummaryEngine: "paseo",
      aiDelaySeconds: 6,
      paseoModelMode: "follow_agent",
      paseoFixedModel: "",
      httpProtocol: "openai",
      httpBaseUrl: "https://api.openai.com/v1",
      httpModel: "",
      httpTimeoutMs: 20_000,
    },
  });

  mod.setRpcResponder(async (name: string, input: Record<string, unknown>) => {
    if (name === autoReadReceiptRpc.name) {
      autoReadCalls.push(input);
      if (failAutoReadOnce) {
        failAutoReadOnce = false;
        throw new Error("offline during auto-read");
      }
      return { applied: true, receipt: { readAt: new Date().toISOString(), readTurnId: "t-1", unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null } };
    }
    return {};
  });

  mod.setRosterData({
    projects: [{ id: "p-1", hostId: "host-local", displayName: "Zeonest", rootPath: "/repo" }],
    workspaces: [
      { id: "ws-1", hostId: "host-local", name: "w1", title: "你好问候", projectId: "p-1", projectDisplayName: "Zeonest", branch: "main", directory: "/repo", kind: "worktree", background: false, indicator: "attention", diffStat: null, pinnedAt: null, labels: [] },
    ],
    agents: [
      { id: "a-unread", hostId: "host-local", workspaceId: "ws-1", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "你好问候", cwd: "/repo", createdAt: "2027-01-20T10:00:00.000Z", updatedAt: "2027-01-20T12:00:00.000Z", lastActivityAt: "2027-01-20T12:00:00.000Z", requiresAttention: true, attentionReason: "finished", currentModeId: null, thinkingOptionId: null },
    ],
  });

  const stop = mod.contributeClient(mockClient);
  assert.ok(SidebarView);

  let renderer: ReactTestRenderer | null = null;
  t.after(async () => {
    if (renderer) await act(async () => { renderer?.unmount(); });
    await stop();
  });

  await act(async () => {
    renderer = create(
      React.createElement(SidebarView!, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: {
          workspace: { kind: "workspace", key: "k-w", hostId: "host-local", id: "ws-1" },
          agent: { kind: "agent", key: "k-a", hostId: "host-local", id: "a-unread" },
        },
        navigation: { openAgent: () => {}, openWorkspace: () => {}, openTerminal: () => {}, openProject: () => {} },
        dismiss: () => {},
      }),
    );
  });

  await act(async () => {
    watchCb?.({
      instanceId: "srv-reload",
      hostId: "host-local",
      revision: 2,
      ledgers: {
        "a-unread": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-1",
          latestTurnEndedAt: "2027-01-20T12:00:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
        },
      },
      soundCue: null,
    });
  });

  await act(async () => {
    await new Promise((r) => setTimeout(r, 90));
  });
  assert.equal(autoReadCalls.length, 1, "restored sidebarView MUST sync sidebarViewActive=true and attempt auto-read");
  assert.equal(autoReadCalls[0]?.agentId, "a-unread");

  // [P1-5 & P1-6] Unexpected watch close -> retry fails via `ready` rejection -> retries again -> recovers to live
  // -> auto-read MUST re-evaluate and retry cleanly on the same still-focused unread agent!
  assert.equal(watchSubscribeCalls, 1);
  failNextWatchReady = true;
  watchClosedBox.fn?.({ error: new Error("transient ws close") });
  await new Promise((r) => setTimeout(r, 1150));
  assert.equal(watchSubscribeCalls, 2, "watchCockpitSub MUST auto-reconnect after unexpected onClosed");
  await new Promise((r) => setTimeout(r, 2200));
  assert.equal(watchSubscribeCalls, 3, "P1-5: watchCockpitSub MUST keep reconnecting after ready rejection");

  await act(async () => {
    watchCb?.({
      instanceId: "srv-reload",
      hostId: "host-local",
      revision: 2,
      ledgers: {
        "a-unread": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-1",
          latestTurnEndedAt: "2027-01-20T12:00:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
        },
      },
      soundCue: null,
    });
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 90));
  });
  assert.equal(autoReadCalls.length, 2, "P1-6: recovering from watch error MUST retry failed auto-read on focused unread agent");
});

test("v0.2 UI overhaul (client): dynamic non-zero pulse chips, hover/overflow actions, direct multi-session open, brief overflow menu, docked composer & break-ui worst-case stress", async (t) => {
  const mod = await buildUiHarness(t);
  mod.resetMockHost();

  let SidebarView: React.ComponentType<Record<string, unknown>> | null = null;
  let BriefPanel: React.ComponentType<Record<string, unknown>> | null = null;
  let watchCb: ((ev: unknown) => void) | null = null;

  const mockClient = {
    subscribe: (_c: unknown, _i: unknown, onEvent: (ev: unknown) => void) => {
      watchCb = onEvent;
      return () => {};
    },
    rpc: async () => ({ instanceId: "srv-v2", hostId: "host-local", revision: 1, ledgers: {}, soundCue: null }),
    sidebarView: { isActive: () => true, select: async () => {}, selectDefault: async () => {}, toggle: async () => {}, subscribe: () => () => {} },
    addSidebarView: (c: { Component: React.ComponentType<Record<string, unknown>> }) => { SidebarView = c.Component; return () => {}; },
    addWorkspacePanel: (c: { Component: React.ComponentType<Record<string, unknown>> }) => { BriefPanel = c.Component; return () => {}; },
    addSidebarHeaderItem: () => () => {},
    addAction: () => () => {},
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
    onNotificationOpen: () => () => {},
    openSettings: () => {},
    workspaceLayout: () => ({
      get: () => ({ explorer: { visible: true }, tabs: [], panes: [], focusedTabId: null, focusedPaneId: null }),
      open: () => ({ tabId: "t", paneId: "explorer" }),
    }),
  };

  const rpcCalls: Array<{ name: string; input: Record<string, unknown> }> = [];
  mod.setRpcResponder(async (name: string, input: Record<string, unknown>) => {
    rpcCalls.push({ name, input });
    if (name === companionRuntimeProbeRpc.name) return { enabledIds: ["file-activity", "session-stats"] };
    if (name === companionSessionStatsRefreshRpc.name) {
      return {
        agentId: String(input.agentId),
        status: "ready",
        counts: { tools: 1284, toolsFailed: 12 },
        context: { percent: 99, tone: "danger" },
        cache: { hitPercent: 100, tone: "ok" },
        usage: { inputTokens: 1_850_000, outputTokens: 245_000, totalCostUsd: 12.345 },
        execution: { filesTouched: 47 },
      };
    }
    if (name === getAgentBriefRpc.name) {
      return {
        agentId: String(input.agentId),
        ledger: {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 0, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-v2",
          latestTurnEndedAt: null,
          lastError: null,
          deterministicSummary: {
            turnId: "t-v2",
            latestReplyExcerpt: "已完成极端长文本、无项目工作区与大额 diffStat 渲染压测。",
            latestUserPromptExcerpt: "",
            touchedFiles: [],
            toolStats: { total: 12, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 },
            lastToolSummary: null,
            outcome: "completed",
            errorExcerpt: null,
            extractedAt: "2027-01-02T10:00:00.000Z",
          },
          aiSummary: null,
        },
        queueItems: [],
        queueRecoveryItems: [],
        backgroundWorkItems: [],
        lastUsage: null,
        aiSummaryInFlight: false,
      };
    }
    if (name === updateReceiptRpc.name || name === renameAgentRpc.name) {
      return { ok: true };
    }
    return {};
  });

  mod.setSettingsState({
    status: "ready",
    revision: "r-v2",
    values: { ...defaultCockpitPreferences, autoMarkReadOnFocus: false, staleInactiveDays: 0 },
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  });

  // Worst-case break-ui dataset: 100-char workspace/branch names, 1-char name "Jo",
  // huge diffStat (+128400 -93210), deletion-only diff (+0 -12), missing project/branch/title, multi-session workspace!
  const LONG_WS_TITLE = "Aleksandra-Wiśniewska-Kowalczyk-超长工作区名称测试-unbreakable-identifier-2027";
  const LONG_BRANCH = "feature/refactor-multi-agent-cockpit-split-rail-navigation-and-zero-overflow-v2";
  mod.setRosterData({
    projects: [
      { id: "p-long", hostId: "host-local", displayName: "northwind-industries-holdings-monorepo", rootPath: "/repo/long" },
    ],
    workspaces: [
      {
        id: "ws-worst",
        hostId: "host-local",
        name: "worst",
        title: LONG_WS_TITLE,
        projectId: "p-long",
        projectDisplayName: "northwind-industries-holdings-monorepo",
        branch: LONG_BRANCH,
        directory: "/repo/long",
        kind: "worktree",
        background: false,
        indicator: "done",
        diffStat: { additions: 128400, deletions: 93210 },
        pinnedAt: null,
        labels: [],
      },
      {
        id: "ws-jo",
        hostId: "host-local",
        name: "Jo",
        title: "Jo",
        projectId: null,
        projectDisplayName: null,
        branch: null,
        directory: "/tmp/jo",
        kind: "directory",
        background: false,
        indicator: "done",
        diffStat: { additions: 0, deletions: 12 },
        pinnedAt: null,
        labels: [],
      },
      {
        id: "ws-multi",
        hostId: "host-local",
        name: "multi",
        title: "多会话直达测试",
        projectId: null,
        projectDisplayName: null,
        branch: "main",
        directory: "/tmp/multi",
        kind: "worktree",
        background: false,
        indicator: "done",
        diffStat: null,
        pinnedAt: null,
        labels: [],
      },
    ],
    agents: [
      { id: "a-worst", hostId: "host-local", workspaceId: "ws-worst", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "长标题会话", cwd: "/repo/long", createdAt: "2027-01-02T09:00:00.000Z", updatedAt: "2027-01-02T10:00:00.000Z", lastActivityAt: "2027-01-02T10:00:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-jo", hostId: "host-local", workspaceId: "ws-jo", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: null, cwd: "/tmp/jo", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T09:00:00.000Z", lastActivityAt: "2027-01-02T09:00:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-m1", hostId: "host-local", workspaceId: "ws-multi", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "主优先会话", cwd: "/tmp/multi", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T09:30:00.000Z", lastActivityAt: "2027-01-02T09:30:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-m2", hostId: "host-local", workspaceId: "ws-multi", parentAgentId: null, provider: "claude", model: "c", status: "idle", background: false, backgroundWork: { count: 0 }, title: "次级会话", cwd: "/tmp/multi", createdAt: "2027-01-02T07:00:00.000Z", updatedAt: "2027-01-02T08:30:00.000Z", lastActivityAt: "2027-01-02T08:30:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
    ],
  });

  mod.setWorkspaceLayoutState("ws-worst", {
    panes: [{ id: "main-1", kind: "main", tabIds: ["tab-w"], activeTabId: "tab-w" }],
    tabs: [{ id: "tab-w", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-worst" }, locations: ["workspace"], title: "长标题会话", modified: false }],
    focusedPaneId: "main-1",
    focusedTabId: "tab-w",
    explorer: { visible: true },
  });

  const stop = mod.contributeClient(mockClient);
  const openedAgents: Array<{ id: string }> = [];
  let sidebarRenderer: ReactTestRenderer | null = null;
  let briefRenderer: ReactTestRenderer | null = null;

  t.after(async () => {
    await act(async () => {
      sidebarRenderer?.unmount();
      briefRenderer?.unmount();
    });
    await stop();
  });

  await act(async () => {
    sidebarRenderer = create(
      React.createElement(SidebarView!, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: { workspace: null, agent: { kind: "agent", key: "host-local:a-worst", hostId: "host-local", id: "a-worst" } },
        navigation: {
          openAgent: (ref: { id: string }) => openedAgents.push(ref),
          openWorkspace: () => {},
          openTerminal: () => {},
          openProject: () => {},
        },
        dismiss: () => {},
      }),
    );
    briefRenderer = create(
      React.createElement(BriefPanel!, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-worst",
        params: {},
        revision: 1,
        tab: { id: "tab-b", setTitle: () => {}, setModified: () => {}, state: {}, setState: () => {} },
        navigation: { openAgent: () => {}, openWorkspace: () => {} },
      }),
    );
  });

  await act(async () => {
    watchCb?.({ instanceId: "srv-v2", hostId: "host-local", revision: 2, ledgers: {}, soundCue: null });
  });

  // 1. Dynamic non-zero status chips: when ALL 4 active buckets are 0, pulse bar MUST NOT mount!
  assert.equal(
    sidebarRenderer!.root.findAll((n) => n.props?.testID === "cockpit-pulse-chips").length,
    0,
    "all-zero pulse chips MUST hide to reclaim vertical sidebar space",
  );

  // 2. Worst-case diff formatting: +128k / -93.2k, and deletion-only Jo omits +0!
  const sidebarText = collectText(sidebarRenderer!);
  assert.match(sidebarText, /\+\s*128k/);
  assert.match(sidebarText, /-\s*93\.2k/);
  assert.match(sidebarText, /-\s*12/);
  assert.doesNotMatch(sidebarText, /\+\s*0\b/, "zero additions MUST NOT render +0");
  assert.match(sidebarText, /Jo/);

  // 3. Multi-session workspace main click opens primaryNode directly (a-m1) without needing to expand first!
  const multiLeadBtn = sidebarRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && instanceText(n).includes("多会话直达测试") && !instanceText(n).includes("2 会话"),
  )[0];
  assert.ok(multiLeadBtn);
  await act(async () => { multiLeadBtn.props.onPress(); });
  assert.equal(openedAgents.at(-1)?.id, "a-m1", "clicking multi-session workspace lead MUST directly open primaryNode");

  // 4. Both selected AND unselected idle workspaces expose accessible `···` overflow menu;
  //    hover on outer row mounts inline action rail WITHOUT unmounting when interacting with rail buttons!
  const unselectedOverflowBtn = sidebarRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel ?? "").startsWith("更多工作区操作：Jo"),
  )[0];
  assert.ok(unselectedOverflowBtn, "unselected idle workspace MUST still expose accessible overflow menu");

  const wsWorstRow = sidebarRenderer!.root.findByProps({ testID: "cockpit-ws-row-ws-worst" });
  const navBeforeHoverPin = openedAgents.length;
  await act(async () => { wsWorstRow.props.onPointerEnter(); });
  // Hover rail AND anchored `···` overflow button MUST coexist during hover (no target swap on pointer enter!)
  const hoverPinBtn = wsWorstRow.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "置顶",
  )[0];
  const overflowDuringHover = wsWorstRow.findAll(
    (n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel ?? "").startsWith("更多工作区操作：Aleksandra"),
  )[0];
  assert.ok(hoverPinBtn, "pointerEnter on outer workspace row MUST reveal inline hover action rail");
  assert.ok(overflowDuringHover, "anchored `···` overflow button MUST stay mounted alongside hover rail");
  await act(async () => { hoverPinBtn.props.onPress(); });
  assert.equal(openedAgents.length, navBeforeHoverPin, "clicking hover rail button MUST NOT trigger row navigation");
  assert.ok(
    rpcCalls.some((c) => c.name === updateReceiptRpc.name && c.input.agentId === "a-worst" && c.input.pinned === true),
    "hover rail pin action MUST call updateReceiptRpc",
  );
  // Clicking anchored `···` WHILE still hovered MUST open menu without navigating away!
  await act(async () => { overflowDuringHover.props.onPress(); });
  assert.equal(openedAgents.length, navBeforeHoverPin, "clicking `···` while hovered MUST NOT trigger row navigation");
  const pinMenuItem = wsWorstRow.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityRole === "menuitem" && instanceText(n).includes("置顶会话"),
  )[0];
  assert.ok(pinMenuItem, "overflow menu MUST open directly from anchored `···` during hover");
  await act(async () => { pinMenuItem.props.onPress(); });
  await act(async () => { wsWorstRow.props.onPointerLeave(); });

  // 5. Right Brief: docked quick reply bar, compact single-strip stats keeping BOTH cost AND tokens ($12.35 + 1.9M / 245.0k),
  //    and safe topbar `···` overflow menu guarding Rename / Archive!
  assert.ok(briefRenderer!.root.findByProps({ testID: "cockpit-docked-reply" }), "docked quick reply bar MUST mount");
  const briefText = collectText(briefRenderer!);
  assert.match(briefText, /99%/);
  assert.match(briefText, /100%/);
  assert.match(briefText, /\$12\.35/);
  assert.match(briefText, /1\.9M \/ 245\.0k/, "session-stats usage cell MUST keep token summary alongside cost");
  assert.match(briefText, /涉及 47 个文件/);
  // Dangerous archive buttons MUST NOT sit exposed on the top toolbar before opening `···`!
  assert.equal(
    briefRenderer!.root.findAll((n) => n.props?.testID === "cockpit-brief-more-menu").length,
    0,
  );
  const moreBtn = briefRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "更多操作",
  )[0];
  assert.ok(moreBtn);
  await act(async () => { moreBtn.props.onPress(); });
  assert.ok(briefRenderer!.root.findByProps({ testID: "cockpit-brief-more-menu" }));
  const renameMenuItem = briefRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityRole === "menuitem" && instanceText(n).includes("重命名会话"),
  )[0];
  assert.ok(renameMenuItem);
  await act(async () => { renameMenuItem.props.onPress(); });
  assert.match(collectText(briefRenderer!), /确认重命名/, "clicking Rename in overflow menu MUST open Rename modal");
});

test("review regressions (client v0.2): multiline AI replies, non-clipped permission actions, scrollable 25-agent picker, focused idle collapse, disabled decision snooze & compact header", async (t) => {
  const mod = await buildUiHarness(t);
  mod.resetMockHost();

  let SidebarView: React.ComponentType<Record<string, unknown>> | null = null;
  let BriefPanel: React.ComponentType<Record<string, unknown>> | null = null;
  let watchCb: ((ev: unknown) => void) | null = null;

  const mockClient = {
    subscribe: (_c: unknown, _i: unknown, onEvent: (ev: unknown) => void) => {
      watchCb = onEvent;
      return () => {};
    },
    rpc: async () => ({ instanceId: "srv-r-v2", hostId: "host-local", revision: 1, ledgers: {}, soundCue: null }),
    sidebarView: { isActive: () => true, select: async () => {}, selectDefault: async () => {}, toggle: async () => {}, subscribe: () => () => {} },
    addSidebarView: (c: { Component: React.ComponentType<Record<string, unknown>> }) => { SidebarView = c.Component; return () => {}; },
    addWorkspacePanel: (c: { Component: React.ComponentType<Record<string, unknown>> }) => { BriefPanel = c.Component; return () => {}; },
    addSidebarHeaderItem: () => () => {},
    addAction: () => () => {},
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
    onNotificationOpen: () => () => {},
    openSettings: () => {},
    workspaceLayout: () => ({
      get: () => ({ explorer: { visible: true }, tabs: [], panes: [], focusedTabId: null, focusedPaneId: null }),
      open: () => ({ tabId: "t", paneId: "explorer" }),
    }),
  };

  const longSuggestion = "请继续运行完整集成测试套件并检查所有边界场景与错误恢复路径，确认无任何回归后再提交本轮修改";
  const actionAllowOnce = "允许执行此危险数据库迁移命令（仅本次会话单次生效，不写入白名单）";
  const actionAllowAlways = "允许执行此危险数据库迁移命令（永久加入当前项目自动放行白名单）";

  mod.setRpcResponder(async (name: string, input: Record<string, unknown>) => {
    if (name === companionRuntimeProbeRpc.name) return { enabledIds: [] };
    if (name === getAgentBriefRpc.name) {
      return {
        agentId: String(input.agentId),
        ledger: {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [
            {
              id: "perm-long-actions",
              provider: "pi",
              name: "bash",
              kind: "tool",
              title: "确认数据库迁移授权范围",
              actions: [
                { id: "allow-once", label: actionAllowOnce, behavior: "allow", variant: "secondary" },
                { id: "allow-always", label: actionAllowAlways, behavior: "allow", variant: "primary" },
              ],
              submittedAt: null,
            },
          ],
          activeTurn: null,
          latestTurnId: "t-r2",
          latestTurnEndedAt: "2027-01-02T10:00:00.000Z",
          lastError: null,
          deterministicSummary: {
            turnId: "t-r2",
            latestReplyExcerpt: "等待审批",
            latestUserPromptExcerpt: "",
            touchedFiles: [],
            toolStats: { total: 1, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 },
            lastToolSummary: null,
            outcome: "completed",
            errorExcerpt: null,
            extractedAt: "2027-01-02T10:00:00.000Z",
          },
          aiSummary: {
            turnId: "t-r2",
            progress: "等待迁移审批",
            nextStep: "确认授权范围",
            suggestedReplies: [longSuggestion],
            engine: "paseo",
            model: "pi/m",
            generatedAt: "2027-01-02T10:00:02.000Z",
          },
        },
        queueItems: [],
        queueRecoveryItems: [],
        backgroundWorkItems: [],
        lastUsage: null,
        aiSummaryInFlight: false,
      };
    }
    return {};
  });

  mod.setSettingsState({
    status: "ready",
    revision: "r-v2-rev",
    values: { ...defaultCockpitPreferences, autoMarkReadOnFocus: false, staleInactiveDays: 0 },
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  });

  // 25 agents in one workspace: #25 is newest (first in picker) and #1 is oldest + running (LAST in picker!)
  const manyAgents = Array.from({ length: 25 }, (_, i) => ({
    id: `a-${i + 1}`,
    hostId: "host-local",
    workspaceId: "ws-many",
    parentAgentId: null,
    provider: "pi",
    model: "m",
    status: i === 0 || i === 1 ? ("running" as const) : ("idle" as const),
    background: false,
    backgroundWork: { count: 0 },
    title: `工作会话 #${i + 1}`,
    cwd: "/repo/many",
    createdAt: "2027-01-02T08:00:00.000Z",
    updatedAt: `2027-01-02T09:${String(i).padStart(2, "0")}:00.000Z`,
    lastActivityAt: `2027-01-02T09:${String(i).padStart(2, "0")}:00.000Z`,
    requiresAttention: false,
    attentionReason: null,
    currentModeId: null,
    thinkingOptionId: null,
  }));

  mod.setRosterData({
    projects: [{ id: "p-1", hostId: "host-local", displayName: "Repo", rootPath: "/repo" }],
    workspaces: [
      { id: "ws-many", hostId: "host-local", name: "many", title: "大并发工作区", projectId: "p-1", projectDisplayName: "Repo", branch: "main", directory: "/repo/many", kind: "worktree", background: false, indicator: "running", diffStat: null, pinnedAt: null, labels: [] },
      { id: "ws-idle-multi", hostId: "host-local", name: "idle-m", title: "聚焦空闲多会话", projectId: "p-1", projectDisplayName: "Repo", branch: "idle", directory: "/repo/idle", kind: "worktree", background: false, indicator: "done", diffStat: null, pinnedAt: null, labels: [] },
      { id: "ws-dec", hostId: "host-local", name: "dec", title: "待决策工作区", projectId: "p-1", projectDisplayName: "Repo", branch: "dec", directory: "/repo/dec", kind: "worktree", background: false, indicator: "needs_input", diffStat: null, pinnedAt: null, labels: [] },
    ],
    agents: [
      ...manyAgents,
      { id: "a-idle-1", hostId: "host-local", workspaceId: "ws-idle-multi", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "空闲成员甲", cwd: "/repo/idle", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T08:20:00.000Z", lastActivityAt: "2027-01-02T08:20:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-idle-2", hostId: "host-local", workspaceId: "ws-idle-multi", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "空闲成员乙", cwd: "/repo/idle", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T08:10:00.000Z", lastActivityAt: "2027-01-02T08:10:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-dec", hostId: "host-local", workspaceId: "ws-dec", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "待审批会话", cwd: "/repo/dec", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T09:50:00.000Z", lastActivityAt: "2027-01-02T09:50:00.000Z", requiresAttention: true, attentionReason: "permission", currentModeId: null, thinkingOptionId: null },
    ],
  });

  mod.setWorkspaceLayoutState("ws-many", {
    panes: [{ id: "main-1", kind: "main", tabIds: ["tab-25"], activeTabId: "tab-25" }],
    tabs: [{ id: "tab-25", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-25" }, locations: ["workspace"], title: "工作会话 #25", modified: false }],
    focusedPaneId: "main-1",
    focusedTabId: "tab-25",
    explorer: { visible: true },
  });

  const stop = mod.contributeClient(mockClient);
  let sidebarRenderer: ReactTestRenderer | null = null;
  let briefRenderer: ReactTestRenderer | null = null;
  t.after(async () => {
    await act(async () => {
      sidebarRenderer?.unmount();
      briefRenderer?.unmount();
    });
    await stop();
  });

  await act(async () => {
    sidebarRenderer = create(
      React.createElement(SidebarView!, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: { workspace: null, agent: { kind: "agent", key: "host-local:a-idle-1", hostId: "host-local", id: "a-idle-1" } },
        navigation: { openAgent: () => {}, openWorkspace: () => {}, openTerminal: () => {}, openProject: () => {} },
        dismiss: () => {},
      }),
    );
    briefRenderer = create(
      React.createElement(BriefPanel!, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: true, platform: "web" },
        workspaceId: "ws-many",
        params: {},
        revision: 1,
        tab: { id: "tab-b", setTitle: () => {}, setModified: () => {}, state: {}, setState: () => {} },
        navigation: { openAgent: () => {}, openWorkspace: () => {} },
      }),
    );
  });

  await act(async () => {
    watchCb?.({ instanceId: "srv-r-v2", hostId: "host-local", revision: 2, ledgers: {}, soundCue: null });
  });

  // [P1-2] AI suggested reply chip MUST NOT truncate text with numberOfLines=1 before sending!
  const suggestionTextNode = briefRenderer!.root.findAll(
    (n) => String(n.type) === "Text" && instanceText(n).includes(longSuggestion),
  )[0];
  assert.ok(suggestionTextNode, "full AI suggested reply text MUST be rendered");
  assert.equal(suggestionTextNode.props.numberOfLines, undefined, "AI suggested reply MUST wrap fully instead of truncating at 1 line");

  // [P1-3] Both long permission action buttons MUST allow shrinking & full text wrapping (maxWidth: 100%, flexShrink: 1)
  const allowOnceBtn = briefRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && instanceText(n).includes(actionAllowOnce),
  )[0];
  const allowAlwaysBtn = briefRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && instanceText(n).includes(actionAllowAlways),
  )[0];
  assert.ok(allowOnceBtn && allowAlwaysBtn, "both long-prefix permission action buttons MUST render completely");
  const allowOnceStyle = typeof allowOnceBtn.props.style === "function"
    ? allowOnceBtn.props.style({ pressed: false, hovered: false })
    : allowOnceBtn.props.style;
  const flatBtnStyle = Object.assign({}, ...(Array.isArray(allowOnceStyle) ? allowOnceStyle : [allowOnceStyle]));
  assert.equal(flatBtnStyle.flexShrink, 1, "permission action button MUST shrink to stay inside panel width");
  assert.equal(flatBtnStyle.maxWidth, "100%", "permission action button MUST constrain maxWidth to 100%");
  const allowOnceText = allowOnceBtn.findAll((n) => String(n.type) === "Text")[0];
  assert.equal(allowOnceText?.props.numberOfLines, undefined, "permission action labels MUST never truncate");

  // [P1-4] 25-agent picker MUST render inside bounded ScrollView (maxHeight <= 240) and allow selecting LAST item (#1, running)!
  const pickerToggle = briefRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && instanceText(n).includes("工作会话 #25"),
  )[0];
  assert.ok(pickerToggle);
  await act(async () => { pickerToggle.props.onPress(); });
  const pickerWrap = briefRenderer!.root.findByProps({ testID: "cockpit-brief-agent-picker" });
  const pickerScroller = pickerWrap.findAll((n) => String(n.type) === "ScrollView")[0];
  assert.ok(pickerScroller, "multi-agent picker MUST wrap rows in a bounded ScrollView");
  assert.ok(
    typeof pickerScroller.props.style?.maxHeight === "number" && pickerScroller.props.style.maxHeight <= 240,
    "picker ScrollView MUST enforce bounded maxHeight",
  );
  const pickerRows = pickerWrap.findAll((n) => String(n.type) === "Pressable");
  assert.equal(pickerRows.length, 25);
  const lastRow = pickerRows[pickerRows.length - 1]!;
  assert.match(instanceText(lastRow), /工作会话 #1/, "oldest agent #1 MUST be the LAST item in picker");
  await act(async () => { lastRow.props.onPress(); });
  assert.match(collectText(briefRenderer!), /工作会话 #1/);
  // [P2-2] In compact mode with locked + RUNNING agent (#1), BOTH follow and stop controls MUST be icon-only!
  const compactFollowBtn = briefRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "跟随当前会话",
  )[0];
  const compactStopBtn = briefRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "中断",
  )[0];
  assert.ok(compactFollowBtn, "compact mode locked agent MUST render icon-only follow button");
  assert.ok(compactStopBtn, "compact mode running agent MUST render icon-only stop button");
  assert.equal(instanceText(compactStopBtn), "", "compact mode stop button MUST omit text label to protect title width");

  // [P2-1] Focused idle multi-agent workspace starts auto-expanded, and clicking `2 会话` MUST collapse & re-expand cleanly!
  assert.match(collectText(sidebarRenderer!), /空闲成员甲/, "focused idle multi-agent workspace starts expanded");
  const idleCollapseBtn = sidebarRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "聚焦空闲多会话 2 会话",
  )[0];
  assert.ok(idleCollapseBtn);
  await act(async () => { idleCollapseBtn.props.onPress(); });
  assert.doesNotMatch(collectText(sidebarRenderer!), /空闲成员甲/, "user manual collapse MUST override focused auto-expand");
  await act(async () => { idleCollapseBtn.props.onPress(); });
  assert.match(collectText(sidebarRenderer!), /空闲成员甲/, "clicking toggle again MUST re-expand");

  // [P2-3] Decision row snooze control MUST be genuinely disabled in BOTH hover rail and overflow menu!
  const decRow = sidebarRenderer!.root.findByProps({ testID: "cockpit-ws-row-ws-dec" });
  await act(async () => { decRow.props.onPointerEnter(); });
  const decHoverSnooze = decRow.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "待决策不可稍后处理",
  )[0];
  assert.equal(decHoverSnooze?.props.disabled, true, "decision hover snooze MUST set disabled=true");
  await act(async () => { decRow.props.onPointerLeave(); });
  const decOverflowBtn = decRow.findAll(
    (n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel ?? "").startsWith("更多工作区操作：待决策工作区"),
  )[0];
  assert.ok(decOverflowBtn);
  await act(async () => { decOverflowBtn.props.onPress(); });
  const decMenuSnooze = decRow.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityRole === "menuitem" && instanceText(n).includes("待决策禁稍后"),
  )[0];
  assert.equal(decMenuSnooze?.props.disabled, true, "decision menu snooze MUST set disabled=true");

  // Translucent Paseo theme border rgba MUST multiply existing alpha rather than replacing it!
  assert.equal(mod.withAlpha("rgba(26, 26, 30, 0.12)", 0.5, "#000"), "rgba(26, 26, 30, 0.06)");
  const translucentPalette = mod.buildCockpitPalette({
    colors: { ...THEME.colors, surface0: "#ffffff", border: "rgba(26, 26, 30, 0.12)" },
  });
  assert.equal(translucentPalette.borderSoft, "rgba(26, 26, 30, 0.12)");
  assert.equal(translucentPalette.hairline, "rgba(26, 26, 30, 0.1056)");
});

test("v0.2 iteration-2 UX (client): collapsed multi-agent flow tags, docked queue directly above auto-growing & expandable multiline composer", async (t) => {
  const mod = await buildUiHarness(t);
  mod.resetMockHost();

  // Pure multiline sizing invariants
  const singleH = mod.estimateMultilineInputHeight({
    text: "",
    measuredHeight: 0,
    expanded: false,
    compact: false,
    panelHeight: 760,
  });
  const sixLineText = "第一行说明\n第二行详细需求\n第三行边界条件\n第四行验收标准\n第五行回滚方案\n第六行补充说明";
  const multiH = mod.estimateMultilineInputHeight({
    text: sixLineText,
    measuredHeight: 0,
    expanded: false,
    compact: false,
    panelHeight: 760,
  });
  const expandedH = mod.estimateMultilineInputHeight({
    text: sixLineText,
    measuredHeight: 0,
    expanded: true,
    compact: false,
    panelHeight: 760,
  });
  const shortViewportH = mod.estimateMultilineInputHeight({
    text: sixLineText + "\n".repeat(12),
    measuredHeight: 0,
    expanded: true,
    compact: false,
    panelHeight: 460,
  });
  assert.equal(singleH, 36);
  assert.ok(multiH >= 120 && multiH <= 206, `multiline auto-grow should reach >=120px, got ${multiH}`);
  assert.ok(expandedH >= 240 && expandedH <= 320, `expanded composer should reach >=240px, got ${expandedH}`);
  assert.ok(shortViewportH <= 230, `short panelHeight must cap expanded composer safely, got ${shortViewportH}`);

  // [P1-1] Combined compact 460px viewport with recovery + queue + expanded 12-line composer MUST share one dock cap
  const combinedBudget = mod.computeDockLayoutBudgets({
    text: sixLineText + "\n" + sixLineText,
    measuredHeight: 0,
    expanded: true,
    compact: true,
    panelHeight: 460,
    hasRecovery: true,
    hasQueueTray: true,
    queueExpanded: true,
    isEditingAny: false,
    hasVanishedDraft: false,
  });
  assert.ok(
    typeof combinedBudget.totalDockMaxHeight === "number" && combinedBudget.totalDockMaxHeight <= 264,
    `combined dock maxHeight must leave >= 196px for topBar & body on 460px viewport, got ${combinedBudget.totalDockMaxHeight}`,
  );
  assert.ok(
    combinedBudget.composerHeight >= 36 &&
      combinedBudget.queueMaxHeight >= 72 &&
      combinedBudget.recoveryMaxHeight >= 72,
    "460px compact viewport MUST keep every inner tray usable instead of collapsing to 0px",
  );
  // 360px ultra-short compact viewport with recovery + queue editing + expanded composer MUST degrade to outer ScrollView!
  const ultraShortBudget = mod.computeDockLayoutBudgets({
    text: sixLineText + "\n" + sixLineText,
    measuredHeight: 0,
    expanded: true,
    compact: true,
    panelHeight: 360,
    hasRecovery: true,
    hasQueueTray: true,
    queueExpanded: true,
    isEditingAny: true,
    hasVanishedDraft: false,
  });
  assert.equal(ultraShortBudget.useOuterScroll, true, "360px tight viewport MUST enable outer dock ScrollView");
  assert.ok(ultraShortBudget.recoveryMaxHeight >= 72, "recovery list MUST NOT collapse to 0px at 360px");
  assert.ok(ultraShortBudget.queueMaxHeight >= 104, "editing queue list MUST keep >= 104px at 360px");
  assert.ok(ultraShortBudget.composerHeight >= 36);
  // 360px compact with multiline vanished-draft banner ONLY + multiline composer MUST also enable outer ScrollView!
  const shortDraftBannerBudget = mod.computeDockLayoutBudgets({
    text: sixLineText,
    measuredHeight: 0,
    expanded: false,
    compact: true,
    panelHeight: 360,
    hasRecovery: false,
    hasQueueTray: false,
    queueExpanded: false,
    isEditingAny: false,
    hasVanishedDraft: true,
  });
  assert.equal(
    shortDraftBannerBudget.useOuterScroll,
    true,
    "360px compact dock with multiline vanished-draft notice MUST enable outer ScrollView so Send button is never clipped",
  );
  assert.ok(shortDraftBannerBudget.composerHeight >= 36);

  // [P1-2] Web RNW scrollHeight feedback MUST NOT lock composer height when shrinking back to 1 line!
  const webShrunkH = mod.estimateMultilineInputHeight({
    text: "只剩一行",
    measuredHeight: 206,
    expanded: false,
    compact: false,
    panelHeight: 760,
  });
  assert.equal(webShrunkH, 36, "Web composer must shrink back to single-line height despite stale 206px measuredHeight");

  let SidebarView: React.ComponentType<Record<string, unknown>> | null = null;
  let BriefPanel: React.ComponentType<Record<string, unknown>> | null = null;
  let watchCb: ((ev: unknown) => void) | null = null;

  const mockClient = {
    subscribe: (_c: unknown, _i: unknown, onEvent: (ev: unknown) => void) => {
      watchCb = onEvent;
      return () => {};
    },
    rpc: async () => ({ instanceId: "srv-it2", hostId: "host-local", revision: 1, ledgers: {}, soundCue: null }),
    sidebarView: { isActive: () => true, select: async () => {}, selectDefault: async () => {}, toggle: async () => {}, subscribe: () => () => {} },
    addSidebarView: (c: { Component: React.ComponentType<Record<string, unknown>> }) => { SidebarView = c.Component; return () => {}; },
    addWorkspacePanel: (c: { Component: React.ComponentType<Record<string, unknown>> }) => { BriefPanel = c.Component; return () => {}; },
    addSidebarHeaderItem: () => () => {},
    addAction: () => () => {},
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
    onNotificationOpen: () => () => {},
    openSettings: () => {},
    workspaceLayout: () => ({
      get: () => ({ explorer: { visible: true }, tabs: [], panes: [], focusedTabId: null, focusedPaneId: null }),
      open: () => ({ tabId: "t", paneId: "explorer" }),
    }),
  };

  let liveQueueItems = [
    { messageId: "q-dock-1", text: "第一条待发排队指令", rawText: "第一条待发排队指令", editable: true, editBlockedReason: null },
    { messageId: "q-dock-2", text: "第二条待发排队指令", rawText: "第二条待发排队指令", editable: true, editBlockedReason: null },
  ];
  mod.setRpcResponder(async (name: string, input: Record<string, unknown>) => {
    if (name === companionRuntimeProbeRpc.name) return { enabledIds: [] };
    if (name === getAgentBriefRpc.name) {
      return {
        agentId: String(input.agentId),
        ledger: {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 0, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "followup", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-it2",
          latestTurnEndedAt: null,
          lastError: null,
          deterministicSummary: {
            turnId: "t-it2",
            latestReplyExcerpt: "已完成初步排查",
            latestUserPromptExcerpt: "",
            touchedFiles: [],
            toolStats: { total: 2, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 },
            lastToolSummary: null,
            outcome: "completed",
            errorExcerpt: null,
            extractedAt: "2027-01-02T10:00:00.000Z",
          },
          aiSummary: null,
        },
        queueItems: liveQueueItems,
        queueRecoveryItems: [],
        backgroundWorkItems: [
          { id: "bg-1", kind: "shell", label: "dev-server", status: "running", raw: {} },
        ],
        lastUsage: null,
        aiSummaryInFlight: false,
      };
    }
    return {};
  });

  mod.setSettingsState({
    status: "ready",
    revision: "r-it2",
    values: { ...defaultCockpitPreferences, autoMarkReadOnFocus: false, staleInactiveDays: 0 },
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  });

  mod.setRosterData({
    projects: [{ id: "p-1", hostId: "host-local", displayName: "Repo", rootPath: "/repo" }],
    workspaces: [
      { id: "ws-collapsed-flow", hostId: "host-local", name: "flow-ws", title: "折叠流程工作区", projectId: "p-1", projectDisplayName: "Repo", branch: "feat/flow", directory: "/repo/flow", kind: "worktree", background: false, indicator: "done", diffStat: null, pinnedAt: null, labels: [] },
    ],
    agents: [
      { id: "a-f1", hostId: "host-local", workspaceId: "ws-collapsed-flow", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "成员一", cwd: "/repo/flow", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T09:50:00.000Z", lastActivityAt: "2027-01-02T09:50:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-f2", hostId: "host-local", workspaceId: "ws-collapsed-flow", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "成员二", cwd: "/repo/flow", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T09:40:00.000Z", lastActivityAt: "2027-01-02T09:40:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-f3", hostId: "host-local", workspaceId: "ws-collapsed-flow", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "成员三", cwd: "/repo/flow", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T09:30:00.000Z", lastActivityAt: "2027-01-02T09:30:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "a-f3-child", hostId: "host-local", workspaceId: "ws-collapsed-flow", parentAgentId: "a-f3", provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "阻塞子会话", cwd: "/repo/flow", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T09:29:00.000Z", lastActivityAt: "2027-01-02T09:29:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
    ],
  });

  mod.setWorkspaceLayoutState("ws-collapsed-flow", {
    panes: [{ id: "main-1", kind: "main", tabIds: ["tab-f1"], activeTabId: "tab-f1" }],
    tabs: [{ id: "tab-f1", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "a-f1" }, locations: ["workspace"], title: "成员一", modified: false }],
    focusedPaneId: "main-1",
    focusedTabId: "tab-f1",
    explorer: { visible: true },
  });

  const stop = mod.contributeClient(mockClient);
  let sidebarRenderer: ReactTestRenderer | null = null;
  let briefRenderer: ReactTestRenderer | null = null;
  t.after(async () => {
    await act(async () => {
      sidebarRenderer?.unmount();
      briefRenderer?.unmount();
    });
    await stop();
  });

  await act(async () => {
    sidebarRenderer = create(
      React.createElement(SidebarView!, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: { workspace: null, agent: null },
        navigation: { openAgent: () => {}, openWorkspace: () => {}, openTerminal: () => {}, openProject: () => {} },
        dismiss: () => {},
      }),
    );
    briefRenderer = create(
      React.createElement(BriefPanel!, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-collapsed-flow",
        params: {},
        revision: 1,
        tab: { id: "tab-b", setTitle: () => {}, setModified: () => {}, state: {}, setState: () => {} },
        navigation: { openAgent: () => {}, openWorkspace: () => {} },
      }),
    );
  });

  await act(async () => {
    watchCb?.({
      instanceId: "srv-it2",
      hostId: "host-local",
      revision: 2,
      ledgers: {
        "a-f1": { receipt: { readAt: null, readTurnId: null, unreadVersion: 0, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "followup", stuckDismissedTurnId: null }, pendingPermissions: [], activeTurn: null, latestTurnId: null, latestTurnEndedAt: null, lastError: null, deterministicSummary: null, aiSummary: null },
        "a-f2": { receipt: { readAt: null, readTurnId: null, unreadVersion: 0, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "followup", stuckDismissedTurnId: null }, pendingPermissions: [], activeTurn: null, latestTurnId: null, latestTurnEndedAt: null, lastError: null, deterministicSummary: null, aiSummary: null },
        "a-f3": { receipt: { readAt: null, readTurnId: null, unreadVersion: 0, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null }, pendingPermissions: [], activeTurn: null, latestTurnId: null, latestTurnEndedAt: null, lastError: null, deterministicSummary: null, aiSummary: null },
        "a-f3-child": { receipt: { readAt: null, readTurnId: null, unreadVersion: 0, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "blocked", stuckDismissedTurnId: null }, pendingPermissions: [], activeTurn: null, latestTurnId: null, latestTurnEndedAt: null, lastError: null, deterministicSummary: null, aiSummary: null },
      },
      soundCue: null,
    });
  });

  // 1. Collapsed multi-agent workspace MUST surface aggregated member flow tags (`已阻塞`, `待跟进 · 2`)!
  const collapsedBadges = sidebarRenderer!.root.findByProps({ testID: "cockpit-ws-collapsed-badges-ws-collapsed-flow" });
  const collapsedText = instanceText(collapsedBadges);
  assert.match(collapsedText, /已阻塞/, "collapsed workspace MUST reveal blocked member flow tag");
  assert.match(collapsedText, /待跟进 · 2/, "collapsed workspace MUST surface count for duplicate member flow tags");

  // Expanding workspace hides aggregated header badge row so member rows do not duplicate it!
  const expandBtn = sidebarRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "折叠流程工作区 3 会话",
  )[0];
  assert.ok(expandBtn);
  await act(async () => { expandBtn.props.onPress(); });
  assert.equal(
    sidebarRenderer!.root.findAll((n) => n.props?.testID === "cockpit-ws-collapsed-badges-ws-collapsed-flow").length,
    0,
    "expanded workspace MUST omit header aggregated flow badges to avoid duplicating member rows",
  );
  // [P2-1] After expanding workspace, member row with blocked child MUST still surface `子任务 · 已阻塞`
  // and expanding subtask tree MUST show `已阻塞` directly on the child row!
  assert.match(collectText(sidebarRenderer!), /子任务 · 已阻塞/, "parent member row MUST surface folded child flow tag");
  const subToggleBtn = sidebarRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && instanceText(n).includes("1 子任务"),
  )[0];
  assert.ok(subToggleBtn);
  await act(async () => { subToggleBtn.props.onPress(); });
  assert.match(collectText(sidebarRenderer!), /阻塞子会话.*已阻塞|已阻塞.*阻塞子会话/, "expanded child row MUST display its own flow tag");

  // 2. Right Brief: queue sits inside docked bottom tray directly adjacent to composer (NOT inside ScrollView),
  //    while background work stays cleanly in body!
  const dockedQueue = briefRenderer!.root.findByProps({ testID: "cockpit-docked-queue" });
  assert.match(instanceText(dockedQueue), /第一条待发排队指令/);
  assert.match(instanceText(dockedQueue), /第二条待发排队指令/);
  const bgSection = briefRenderer!.root.findByProps({ testID: "cockpit-background-work-section" });
  assert.match(instanceText(bgSection), /dev-server/);

  // Collapsing & re-expanding docked queue tray works cleanly!
  const queueToggleBtn = dockedQueue.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "排队消息 2 条",
  )[0];
  assert.ok(queueToggleBtn);
  await act(async () => { queueToggleBtn.props.onPress(); });
  assert.doesNotMatch(instanceText(briefRenderer!.root.findByProps({ testID: "cockpit-docked-queue" })), /第一条待发排队指令/);
  await act(async () => { queueToggleBtn.props.onPress(); });
  assert.match(instanceText(briefRenderer!.root.findByProps({ testID: "cockpit-docked-queue" })), /第一条待发排队指令/);

  // 3. Docked composer auto-grows on multiline text AND supports expand/collapse button!
  const replyCard = briefRenderer!.root.findByProps({ testID: "cockpit-docked-reply" });
  const getInputHeight = () => {
    const inp = briefRenderer!.root.findByProps({ testID: "cockpit-docked-reply" }).findAll((n) => String(n.type) === "TextInput")[0];
    const stylesList = Array.isArray(inp?.props.style) ? inp.props.style : [inp?.props.style];
    return Object.assign({}, ...stylesList).height as number;
  };
  assert.equal(getInputHeight(), 36);
  const replyInput = replyCard.findAll((n) => String(n.type) === "TextInput")[0];
  assert.ok(replyInput);
  await act(async () => { replyInput.props.onChangeText(sixLineText); });
  assert.ok(getInputHeight() >= 120, "multiline reply input MUST auto-grow above 120px");
  assert.match(instanceText(briefRenderer!.root.findByProps({ testID: "cockpit-docked-reply" })), /6 行/);

  const expandComposerBtn = briefRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "放大回复框",
  )[0];
  assert.ok(expandComposerBtn);
  await act(async () => { expandComposerBtn.props.onPress(); });
  assert.ok(getInputHeight() >= 240, "clicking expand button MUST expand reply composer to generous height");
  const collapseComposerBtn = briefRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "收起回复框",
  )[0];
  assert.ok(collapseComposerBtn);
  await act(async () => { collapseComposerBtn.props.onPress(); });
  assert.ok(getInputHeight() < 240 && getInputHeight() >= 120);

  // [P1-2] Simulate RNW onContentSizeChange reporting 206px then deleting back to 1 line -> MUST shrink cleanly!
  const activeReplyInput = briefRenderer!.root.findByProps({ testID: "cockpit-docked-reply" }).findAll((n) => String(n.type) === "TextInput")[0];
  await act(async () => {
    activeReplyInput?.props.onContentSizeChange?.({ nativeEvent: { contentSize: { width: 260, height: 206 } } });
    activeReplyInput?.props.onChangeText("仅剩一行");
  });
  assert.equal(getInputHeight(), 36, "deleting multiline text back to 1 line on Web MUST shrink cleanly back to 36px");

  // [P1-4] Start editing q-dock-1 (unsaved), then authoritative refresh removes q-dock-1 leaving q-dock-2
  // -> vanished draft banner MUST appear AND queue collapse button MUST NOT stay permanently locked!
  const editQ1Btn = briefRenderer!.root.findByProps({ testID: "cockpit-docked-queue" }).findAll(
    (n) => String(n.type) === "Pressable" && instanceText(n) === "编辑",
  )[0];
  assert.ok(editQ1Btn);
  await act(async () => { editQ1Btn.props.onPress(); });
  const q1Editor = briefRenderer!.root.findByProps({ testID: "cockpit-docked-queue" }).findAll((n) => String(n.type) === "TextInput")[0];
  await act(async () => { q1Editor?.props.onChangeText("未保存的编辑草稿内容"); });

  // Simulate q-dock-1 dispatched/removed externally and brief refreshed!
  liveQueueItems = [
    { messageId: "q-dock-2", text: "第二条待发排队指令", rawText: "第二条待发排队指令", editable: true, editBlockedReason: null },
  ];
  const refreshBriefBtn = briefRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "刷新简报",
  )[0];
  assert.ok(refreshBriefBtn);
  await act(async () => { refreshBriefBtn.props.onPress(); });
  assert.ok(
    briefRenderer!.root.findByProps({ testID: "cockpit-vanished-queue-draft" }),
    "vanished unsaved queue edit MUST preserve draft in recovery banner",
  );
  // Queue collapse MUST now work cleanly again on remaining q-dock-2!
  const queueToggleAfterVanish = briefRenderer!.root.findByProps({ testID: "cockpit-docked-queue" }).findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "排队消息 1 条",
  )[0];
  assert.ok(queueToggleAfterVanish);
  await act(async () => { queueToggleAfterVanish.props.onPress(); });
  assert.doesNotMatch(
    instanceText(briefRenderer!.root.findByProps({ testID: "cockpit-docked-queue" })),
    /第二条待发排队指令/,
    "collapsing queue MUST work cleanly once vanished editing item is cleared",
  );
});

test("iter-2 review regressions (client): showSnoozed:false hides child flow tags in rows/subtasks, transient empty queue neutral warning & recovery, failed save not_found draft preservation, and in-flight send draft protection", async (t) => {
  const mod = await buildUiHarness(t);
  mod.resetMockHost();

  let SidebarView: React.ComponentType<Record<string, unknown>> | null = null;
  let BriefPanel: React.ComponentType<Record<string, unknown>> | null = null;
  let watchCb: ((ev: unknown) => void) | null = null;

  const mockClient = {
    subscribe: (_c: unknown, _i: unknown, onEvent: (ev: unknown) => void) => {
      watchCb = onEvent;
      return () => {};
    },
    rpc: async () => ({ instanceId: "srv-it2-r2", hostId: "host-local", revision: 1, ledgers: {}, soundCue: null }),
    sidebarView: { isActive: () => true, select: async () => {}, selectDefault: async () => {}, toggle: async () => {}, subscribe: () => () => {} },
    addSidebarView: (c: { Component: React.ComponentType<Record<string, unknown>> }) => { SidebarView = c.Component; return () => {}; },
    addWorkspacePanel: (c: { Component: React.ComponentType<Record<string, unknown>> }) => { BriefPanel = c.Component; return () => {}; },
    addSidebarHeaderItem: () => () => {},
    addAction: () => () => {},
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
    onNotificationOpen: () => () => {},
    openSettings: () => {},
    workspaceLayout: () => ({
      get: () => ({ explorer: { visible: true }, tabs: [], panes: [], focusedTabId: null, focusedPaneId: null }),
      open: () => ({ tabId: "t", paneId: "explorer" }),
    }),
  };

  let liveQueue = [
    { messageId: "q-1", text: "第一条", rawText: "第一条", editable: true, editBlockedReason: null },
    { messageId: "q-2", text: "第二条", rawText: "第二条", editable: true, editBlockedReason: null },
  ];
  let resolveEditSave: ((v: unknown) => void) | null = null;
  let resolveSendMsg: ((v: unknown) => void) | null = null;

  mod.setRpcResponder(async (name: string, input: Record<string, unknown>) => {
    if (name === companionRuntimeProbeRpc.name) return { enabledIds: [] };
    if (name === getAgentBriefRpc.name) {
      return {
        agentId: String(input.agentId),
        ledger: {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 0, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-r2",
          latestTurnEndedAt: null,
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
        },
        queueItems: liveQueue,
        queueRecoveryItems: [],
        backgroundWorkItems: [],
        lastUsage: null,
        aiSummaryInFlight: false,
      };
    }
    if (name === manageQueueRpc.name && input.action === "edit") {
      return new Promise((r) => { resolveEditSave = r; });
    }
    if (name === sendMessageRpc.name) {
      return new Promise((r) => { resolveSendMsg = r; });
    }
    return {};
  });

  mod.setSettingsState({
    status: "ready",
    revision: "r-it2-r2",
    values: { ...defaultCockpitPreferences, autoMarkReadOnFocus: false, staleInactiveDays: 0 },
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  });

  const futureSnooze = new Date(Date.now() + 3_600_000).toISOString();
  mod.setRosterData({
    projects: [{ id: "p-1", hostId: "host-local", displayName: "Repo", rootPath: "/repo" }],
    workspaces: [
      { id: "ws-child-filter", hostId: "host-local", name: "cf", title: "子会话筛选空间", projectId: "p-1", projectDisplayName: "Repo", branch: "main", directory: "/repo", kind: "worktree", background: false, indicator: "needs_input", diffStat: null, pinnedAt: null, labels: [] },
    ],
    agents: [
      { id: "r-1", hostId: "host-local", workspaceId: "ws-child-filter", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "父会话一", cwd: "/repo", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T09:50:00.000Z", lastActivityAt: "2027-01-02T09:50:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "r-2", hostId: "host-local", workspaceId: "ws-child-filter", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "父会话二", cwd: "/repo", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T09:49:00.000Z", lastActivityAt: "2027-01-02T09:49:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "c-snz", hostId: "host-local", workspaceId: "ws-child-filter", parentAgentId: "r-1", provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "稍后阻塞子", cwd: "/repo", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T09:45:00.000Z", lastActivityAt: "2027-01-02T09:45:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
      { id: "c-dec", hostId: "host-local", workspaceId: "ws-child-filter", parentAgentId: "r-2", provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "决策审阅子", cwd: "/repo", createdAt: "2027-01-02T08:00:00.000Z", updatedAt: "2027-01-02T09:46:00.000Z", lastActivityAt: "2027-01-02T09:46:00.000Z", requiresAttention: true, attentionReason: "permission", currentModeId: null, thinkingOptionId: null },
    ],
  });
  mod.setWorkspaceLayoutState("ws-child-filter", {
    panes: [{ id: "main-1", kind: "main", tabIds: ["tab-r1"], activeTabId: "tab-r1" }],
    tabs: [{ id: "tab-r1", paneId: "main-1", panelId: "paseo/agent", params: { agentId: "r-1" }, locations: ["workspace"], title: "父会话一", modified: false }],
    focusedPaneId: "main-1",
    focusedTabId: "tab-r1",
    explorer: { visible: true },
  });

  const stop = mod.contributeClient(mockClient);
  let sidebarRenderer: ReactTestRenderer | null = null;
  let briefRenderer: ReactTestRenderer | null = null;
  t.after(async () => {
    await act(async () => {
      sidebarRenderer?.unmount();
      briefRenderer?.unmount();
    });
    await stop();
  });

  await act(async () => {
    sidebarRenderer = create(
      React.createElement(SidebarView!, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: { workspace: null, agent: null },
        navigation: { openAgent: () => {}, openWorkspace: () => {}, openTerminal: () => {}, openProject: () => {} },
        dismiss: () => {},
      }),
    );
    briefRenderer = create(
      React.createElement(BriefPanel!, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-child-filter",
        params: {},
        revision: 1,
        tab: { id: "tab-b", setTitle: () => {}, setModified: () => {}, state: {}, setState: () => {} },
        navigation: { openAgent: () => {}, openWorkspace: () => {} },
      }),
    );
  });

  await act(async () => {
    watchCb?.({
      instanceId: "srv-it2-r2",
      hostId: "host-local",
      revision: 2,
      ledgers: {
        "c-snz": { receipt: { readAt: null, readTurnId: null, unreadVersion: 0, keepUnread: false, snoozedUntil: futureSnooze, pinned: false, flowTag: "blocked", stuckDismissedTurnId: null }, pendingPermissions: [], activeTurn: null, latestTurnId: null, latestTurnEndedAt: null, lastError: null, deterministicSummary: null, aiSummary: null },
        "c-dec": { receipt: { readAt: null, readTurnId: null, unreadVersion: 0, keepUnread: false, snoozedUntil: futureSnooze, pinned: false, flowTag: "reviewing", stuckDismissedTurnId: null }, pendingPermissions: [], activeTurn: null, latestTurnId: null, latestTurnEndedAt: null, lastError: null, deterministicSummary: null, aiSummary: null },
      },
      soundCue: null,
    });
  });

  // [P1-2] Toggle "含稍后" -> "隐藏稍后" in sidebar filter drawer: snoozed child's `已阻塞` MUST vanish from BOTH parent row AND subtask tree,
  //        while decision-penetrating child `审阅中` MUST remain visible!
  assert.match(collectText(sidebarRenderer!), /子任务 · 已阻塞/);
  const filterBtn = sidebarRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "筛选条件",
  )[0];
  assert.ok(filterBtn);
  await act(async () => { filterBtn.props.onPress(); });
  const hideSnoozedChip = sidebarRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && instanceText(n).includes("含稍后"),
  )[0];
  assert.ok(hideSnoozedChip);
  await act(async () => { hideSnoozedChip.props.onPress(); });
  const filteredSidebarText = collectText(sidebarRenderer!);
  assert.doesNotMatch(filteredSidebarText, /已阻塞/, "showSnoozed:false MUST hide snoozed child flow tag on member row");
  assert.match(filteredSidebarText, /决策审阅子.*审阅中|审阅中.*决策审阅子/, "decision-penetrating child flow tag MUST stay visible");

  // [P1-3] Transient empty queue read during unsaved edit -> neutral uncertain notice, then reappearance clears notice!
  const editQ1 = briefRenderer!.root.findByProps({ testID: "cockpit-docked-queue" }).findAll(
    (n) => String(n.type) === "Pressable" && instanceText(n) === "编辑",
  )[0];
  assert.ok(editQ1);
  await act(async () => { editQ1.props.onPress(); });
  const q1Editor = briefRenderer!.root.findByProps({ testID: "cockpit-docked-queue" }).findAll((n) => String(n.type) === "TextInput")[0];
  await act(async () => { q1Editor?.props.onChangeText("短暂读取失败时的草稿"); });

  liveQueue = [];
  const refreshBtn = briefRenderer!.root.findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "刷新简报",
  )[0];
  assert.ok(refreshBtn);
  await act(async () => { refreshBtn.props.onPress(); });
  const uncertainBanner = briefRenderer!.root.findByProps({ testID: "cockpit-vanished-queue-draft" });
  assert.match(instanceText(uncertainBanner), /暂未出现在最新列表中/, "empty queue read MUST show neutral uncertain notice");

  // Queue list recovers with q-1 still present -> MUST clear uncertain notice AND restore exact unsaved draft right back into q-1's editor!
  liveQueue = [
    { messageId: "q-1", text: "第一条", rawText: "第一条", editable: true, editBlockedReason: null },
    { messageId: "q-2", text: "第二条", rawText: "第二条", editable: true, editBlockedReason: null },
  ];
  await act(async () => { refreshBtn.props.onPress(); });
  assert.equal(
    briefRenderer!.root.findAll((n) => n.props?.testID === "cockpit-vanished-queue-draft").length,
    0,
    "reappearing queue item MUST clear transient vanished-draft banner",
  );
  const restoredQ1Editor = briefRenderer!.root.findByProps({ testID: "cockpit-docked-queue" }).findAll((n) => String(n.type) === "TextInput")[0];
  assert.equal(
    restoredQ1Editor?.props.value,
    "短暂读取失败时的草稿",
    "reappearing editable queue item MUST restore the user's exact unsaved draft back into its editor",
  );

  // [P1-4] Now save that restored draft and simulate delayed save failing with not_found after q-1 vanished leaving q-2 -> MUST preserve draft AND clear editing state!
  await act(async () => { restoredQ1Editor?.props.onChangeText("保存失败但必须保留的草稿"); });
  const saveQ1Btn = briefRenderer!.root.findByProps({ testID: "cockpit-docked-queue" }).findAll(
    (n) => String(n.type) === "Pressable" && instanceText(n).includes("保存修改"),
  )[0];
  assert.ok(saveQ1Btn);
  let savePromise!: Promise<void>;
  await act(async () => { savePromise = Promise.resolve(saveQ1Btn.props.onPress()); });
  liveQueue = [
    { messageId: "q-2", text: "第二条", rawText: "第二条", editable: true, editBlockedReason: null },
  ];
  await act(async () => {
    resolveEditSave?.({ ok: false, reason: "not_found" });
    await savePromise;
  });
  const preservedBanner = briefRenderer!.root.findByProps({ testID: "cockpit-vanished-queue-draft" });
  assert.ok(preservedBanner, "failed save on vanished item MUST surface draft preservation banner");

  // [P1-5] While another quick reply send is in-flight, refill button MUST be disabled AND completing send MUST NOT wipe modified draft;
  //        once send finishes, clicking "填回回复框" populates exact preserved text!
  const replyInput = briefRenderer!.root.findByProps({ testID: "cockpit-docked-reply" }).findAll((n) => String(n.type) === "TextInput")[0];
  await act(async () => { replyInput?.props.onChangeText("另一条快捷回复"); });
  const sendBtn = briefRenderer!.root.findByProps({ testID: "cockpit-docked-reply" }).findAll(
    (n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "发送回复",
  )[0];
  assert.ok(sendBtn);
  let sendPromise!: Promise<void>;
  await act(async () => { sendPromise = Promise.resolve(sendBtn.props.onPress()); });

  const refillBtnWhileSending = briefRenderer!.root.findByProps({ testID: "cockpit-vanished-queue-draft" }).findAll(
    (n) => String(n.type) === "Pressable" && instanceText(n) === "填回回复框",
  )[0];
  assert.equal(refillBtnWhileSending?.props.disabled, true, "refill button MUST be disabled while reply send is in-flight");
  await act(async () => {
    resolveSendMsg?.({ status: "submitted" });
    await sendPromise;
  });

  const refillBtnAfterSend = briefRenderer!.root.findByProps({ testID: "cockpit-vanished-queue-draft" }).findAll(
    (n) => String(n.type) === "Pressable" && instanceText(n) === "填回回复框",
  )[0];
  assert.ok(refillBtnAfterSend && !refillBtnAfterSend.props.disabled);
  await act(async () => { refillBtnAfterSend.props.onPress(); });
  const replyInputAfterRefill = briefRenderer!.root.findByProps({ testID: "cockpit-docked-reply" }).findAll((n) => String(n.type) === "TextInput")[0];
  assert.equal(replyInputAfterRefill?.props.value, "保存失败但必须保留的草稿", "refill MUST populate exact preserved draft text");
});

test("Five-bug regressions (client): AI error retry (#1), draft/init & watch-scoped session-stats (#2), triple-gated auto-read (#3), expired snooze UI/immunity (#4), and error dismissal (#5)", async (t) => {
  const mod = await buildUiHarness(t);
  mod.resetMockHost();

  // Mock Web document/window focus state cleanly and restore on cleanup
  const g = globalThis as unknown as {
    document?: {
      visibilityState: string;
      hasFocus: () => boolean;
      addEventListener: (type: string, fn: () => void) => void;
      removeEventListener: (type: string, fn: () => void) => void;
    };
    window?: {
      addEventListener: (type: string, fn: () => void) => void;
      removeEventListener: (type: string, fn: () => void) => void;
    };
  };
  const prevDoc = g.document;
  const prevWin = g.window;
  let docVisible = true;
  let docFocused = true;
  const docListeners = new Map<string, Set<() => void>>();
  const winListeners = new Map<string, Set<() => void>>();
  const emitDoc = (type: string) => {
    for (const fn of docListeners.get(type) ?? []) fn();
  };
  const emitWin = (type: string) => {
    for (const fn of winListeners.get(type) ?? []) fn();
  };
  g.document = {
    get visibilityState() {
      return docVisible ? "visible" : "hidden";
    },
    hasFocus: () => docFocused,
    addEventListener: (type, fn) => {
      const set = docListeners.get(type) ?? new Set();
      set.add(fn);
      docListeners.set(type, set);
    },
    removeEventListener: (type, fn) => {
      docListeners.get(type)?.delete(fn);
    },
  };
  g.window = {
    addEventListener: (type, fn) => {
      const set = winListeners.get(type) ?? new Set();
      set.add(fn);
      winListeners.set(type, set);
    },
    removeEventListener: (type, fn) => {
      winListeners.get(type)?.delete(fn);
    },
  };
  t.after(() => {
    g.document = prevDoc;
    g.window = prevWin;
  });

  let SidebarView: React.ComponentType<Record<string, unknown>> | null = null;
  let BriefPanel: React.ComponentType<Record<string, unknown>> | null = null;
  let watchCb: ((ev: unknown) => void) | null = null;

  const wsFocusedTabByWs: Record<string, { panelId: string; agentId?: string }> = {
    "ws-A": { panelId: "paseo/agent", agentId: "a-real" },
    "ws-B": { panelId: "paseo/agent", agentId: "b-bg" },
  };
  const wsLayoutListeners = new Map<string, Set<() => void>>();
  const notifyWsLayout = (wsId: string) => {
    const entry = wsFocusedTabByWs[wsId];
    const layoutState = {
      explorer: { visible: true },
      tabs: entry
        ? [
            { id: `tab-${wsId}`, paneId: "main-1", panelId: entry.panelId, params: entry.agentId ? { agentId: entry.agentId } : {}, locations: ["workspace"], title: "T", modified: false },
            { id: `brief-${wsId}`, paneId: "exp-1", panelId: "cockpit-brief", params: {}, locations: ["explorer"], title: "简报", modified: false },
          ]
        : [],
      panes: [
        { id: "main-1", kind: "main", tabIds: entry ? [`tab-${wsId}`] : [], activeTabId: entry ? `tab-${wsId}` : null },
        { id: "exp-1", kind: "explorer", tabIds: [`brief-${wsId}`], activeTabId: `brief-${wsId}` },
      ],
      focusedTabId: entry ? `tab-${wsId}` : null,
      focusedPaneId: "main-1",
    };
    mod.setWorkspaceLayoutState(wsId, layoutState);
    for (const fn of wsLayoutListeners.get(wsId) ?? []) fn();
  };

  const getClientLayoutState = (wsId: string) => {
    const entry = wsFocusedTabByWs[wsId];
    return {
      explorer: { visible: true },
      tabs: entry
        ? [{ id: `tab-${wsId}`, paneId: "main-1", panelId: entry.panelId, params: entry.agentId ? { agentId: entry.agentId } : {}, locations: ["workspace"], title: "T", modified: false }]
        : [],
      panes: [{ id: "main-1", kind: "main", tabIds: entry ? [`tab-${wsId}`] : [], activeTabId: entry ? `tab-${wsId}` : null }],
      focusedTabId: entry ? `tab-${wsId}` : null,
      focusedPaneId: "main-1",
    };
  };

  const mockClient = {
    subscribe: (_c: unknown, _i: unknown, onEvent: (ev: unknown) => void) => {
      watchCb = onEvent;
      return () => {};
    },
    rpc: async () => ({ instanceId: "srv-5b", hostId: "host-local", revision: 1, ledgers: {}, soundCue: null }),
    sidebarView: {
      isActive: () => true,
      select: async () => {},
      selectDefault: async () => {},
      toggle: async () => {},
      subscribe: () => () => {},
    },
    addSidebarView: (c: { Component: React.ComponentType<Record<string, unknown>> }) => {
      SidebarView = c.Component;
      return () => {};
    },
    addWorkspacePanel: (c: { Component: React.ComponentType<Record<string, unknown>> }) => {
      BriefPanel = c.Component;
      return () => {};
    },
    addSidebarHeaderItem: () => () => {},
    addAction: () => () => {},
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
    onNotificationOpen: () => () => {},
    openSettings: () => {},
    workspaceLayout: (wsId: string) => ({
      get: () => getClientLayoutState(wsId),
      open: () => {},
      subscribe: (fn: () => void) => {
        const set = wsLayoutListeners.get(wsId) ?? new Set();
        set.add(fn);
        wsLayoutListeners.set(wsId, set);
        return () => { set.delete(fn); };
      },
    }),
  };

  mod.setSettingsState({
    status: "ready",
    revision: "rev-5b",
    values: { ...defaultCockpitPreferences, autoMarkReadOnFocus: true, autoReadDelayMs: 35, staleInactiveDays: 0 },
  });

  const rpcCalls: Array<{ name: string; input: Record<string, unknown> }> = [];
  mod.setRpcResponder(async (name: string, input: Record<string, unknown>) => {
    rpcCalls.push({ name, input });
    if (name === companionRuntimeProbeRpc.name) {
      return { enabledIds: ["session-stats", "file-activity"] };
    }
    if (name === companionSessionStatsRefreshRpc.name) {
      return { agentId: String(input.agentId), status: "ready", counts: { tools: 2, toolsFailed: 0 }, context: { percent: 18, tone: "default" } };
    }
    if (name === getAgentBriefRpc.name) {
      return {
        agentId: String(input.agentId),
        ledger: {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null, errorDismissedAt: null, errorDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-1",
          latestTurnEndedAt: "2027-01-20T12:00:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
          aiSummaryError: null,
        },
        queueItems: [],
        queueRecoveryItems: [],
        backgroundWorkItems: [],
        lastUsage: null,
        aiSummaryInFlight: false,
      };
    }
    if (name === generateSummaryRpc.name) {
      return { summary: { turnId: "t-1", progress: "ok", nextStep: "next", suggestedReplies: [], engine: "http", model: "m", generatedAt: "2027-01-20T12:00:00.000Z" } };
    }
    return { applied: true, receipt: { readAt: "2027-01-20T12:01:00.000Z", readTurnId: "t-1", unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null, errorDismissedAt: null, errorDismissedTurnId: null } };
  });

  mod.setSubscriptionResponder((name: string, input: { agentId: string }, onEvent: (ev: unknown) => void) => {
    if (name === companionSessionStatsWatchSub.name) {
      onEvent({
        agentId: input.agentId,
        status: "ready",
        counts: { tools: 5, toolsFailed: 0 },
        context: { percent: 25, tone: "default" },
        cache: { hitPercent: 70, tone: "ok" },
        usage: { inputTokens: 1200, outputTokens: 300, totalCostUsd: 0.02 },
      });
    }
    return () => {};
  });

  const expiredSnoozeIso = new Date(Date.now() - 5 * 60_000).toISOString();
  mod.setRosterData({
    projects: [{ id: "p-1", hostId: "host-local", displayName: "Zeonest", rootPath: "/repo" }],
    workspaces: [
      { id: "ws-A", hostId: "host-local", name: "wsA", title: "工作区A", projectId: "p-1", projectDisplayName: "Zeonest", branch: "main", directory: "/repo/a", kind: "worktree", background: false, indicator: "attention", diffStat: null, pinnedAt: null, labels: [] },
      { id: "ws-B", hostId: "host-local", name: "wsB", title: "工作区B", projectId: "p-1", projectDisplayName: "Zeonest", branch: "feat", directory: "/repo/b", kind: "worktree", background: false, indicator: "attention", diffStat: null, pinnedAt: null, labels: [] },
      { id: "ws-Draft", hostId: "host-local", name: "wsD", title: "草稿区", projectId: "p-1", projectDisplayName: "Zeonest", branch: "main", directory: "/repo/d", kind: "worktree", background: false, indicator: "idle", diffStat: null, pinnedAt: null, labels: [] },
    ],
    agents: [
      { id: "a-real", hostId: "host-local", workspaceId: "ws-A", parentAgentId: null, provider: "pi", model: "m", status: "error", background: false, backgroundWork: { count: 0 }, title: "出错会话", cwd: "/repo/a", createdAt: "2027-01-20T10:00:00.000Z", updatedAt: "2027-01-20T12:00:00.000Z", lastActivityAt: "2027-01-20T12:00:00.000Z", requiresAttention: true, attentionReason: "error", currentModeId: null, thinkingOptionId: null },
      { id: "b-bg", hostId: "host-local", workspaceId: "ws-B", parentAgentId: null, provider: "pi", model: "m", status: "idle", background: false, backgroundWork: { count: 0 }, title: "后台工作区未读", cwd: "/repo/b", createdAt: "2027-01-20T10:00:00.000Z", updatedAt: "2027-01-20T12:00:00.000Z", lastActivityAt: "2027-01-20T12:00:00.000Z", requiresAttention: true, attentionReason: "finished", currentModeId: null, thinkingOptionId: null },
      { id: "tab_draft_1", hostId: "host-local", workspaceId: "ws-Draft", parentAgentId: null, provider: "pi", model: "m", status: "initializing", background: false, backgroundWork: { count: 0 }, title: "新建草稿", cwd: "/repo/d", createdAt: "2027-01-20T12:00:00.000Z", updatedAt: "2027-01-20T12:00:00.000Z", lastActivityAt: "2027-01-20T12:00:00.000Z", requiresAttention: false, attentionReason: null, currentModeId: null, thinkingOptionId: null },
    ],
  });

  notifyWsLayout("ws-A");
  notifyWsLayout("ws-B");
  wsFocusedTabByWs["ws-Draft"] = { panelId: "paseo/agent", agentId: "tab_draft_1" };
  notifyWsLayout("ws-Draft");

  const stop = mod.contributeClient(mockClient);
  let sidebarR: ReactTestRenderer | null = null;
  let briefAR: ReactTestRenderer | null = null;
  let briefBR: ReactTestRenderer | null = null;
  let briefDraftR: ReactTestRenderer | null = null;
  t.after(async () => {
    await act(async () => {
      sidebarR?.unmount();
      briefAR?.unmount();
      briefBR?.unmount();
      briefDraftR?.unmount();
    });
    await stop();
  });

  // Mount Sidebar (active workspace = ws-A), Brief for active ws-A, kept-alive Brief for background ws-B, and Draft Brief!
  await act(async () => {
    sidebarR = create(
      React.createElement(SidebarView!, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: {
          workspace: { kind: "workspace", key: "k-wsA", hostId: "host-local", id: "ws-A" },
          agent: { kind: "agent", key: "k-aReal", hostId: "host-local", id: "a-real" },
        },
        navigation: { openAgent: () => {}, openWorkspace: () => {}, openTerminal: () => {}, openProject: () => {} },
        dismiss: () => {},
      }),
    );
    briefAR = create(
      React.createElement(BriefPanel!, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-A",
        params: {},
        revision: 1,
        tab: { id: "brief-ws-A", setTitle: () => {}, setModified: () => {}, state: {}, setState: () => {}, close: () => {} },
        navigation: { openAgent: () => {}, openWorkspace: () => {} },
      }),
    );
    briefBR = create(
      React.createElement(BriefPanel!, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-B",
        params: {},
        revision: 1,
        tab: { id: "brief-ws-B", setTitle: () => {}, setModified: () => {}, state: {}, setState: () => {}, close: () => {} },
        navigation: { openAgent: () => {}, openWorkspace: () => {} },
      }),
    );
    briefDraftR = create(
      React.createElement(BriefPanel!, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-Draft",
        params: {},
        revision: 1,
        tab: { id: "brief-ws-Draft", setTitle: () => {}, setModified: () => {}, state: {}, setState: () => {}, close: () => {} },
        navigation: { openAgent: () => {}, openWorkspace: () => {} },
      }),
    );
  });

  // Push watch revision with: a-real has aiSummaryError + expired snooze + status:error (lastError:null), b-bg has unread!
  await act(async () => {
    watchCb?.({
      instanceId: "srv-5b",
      hostId: "host-local",
      revision: 2,
      ledgers: {
        "a-real": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 2, keepUnread: false, snoozedUntil: expiredSnoozeIso, pinned: false, flowTag: "none", stuckDismissedTurnId: null, errorDismissedAt: null, errorDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-1",
          latestTurnEndedAt: "2027-01-20T12:00:00.000Z",
          lastError: null,
          deterministicSummary: { turnId: "t-1", latestReplyExcerpt: "出错了", latestUserPromptExcerpt: "测试", touchedFiles: [], toolStats: { total: 0, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 }, lastToolSummary: null, outcome: "failed", errorExcerpt: null, extractedAt: "2027-01-20T12:00:00.000Z" },
          aiSummary: null,
          aiSummaryError: { turnId: "t-1", message: "HTTP 502 Bad Gateway", at: "2027-01-20T12:00:06.000Z" },
        },
        "b-bg": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null, errorDismissedAt: null, errorDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-b1",
          latestTurnEndedAt: "2027-01-20T12:00:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
          aiSummaryError: null,
        },
      },
      soundCue: null,
    });
  });

  // Bump watch revision again to prove session-stats.refresh is NOT spammed!
  await act(async () => {
    watchCb?.({
      instanceId: "srv-5b",
      hostId: "host-local",
      revision: 3,
      ledgers: {
        "a-real": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 2, keepUnread: false, snoozedUntil: expiredSnoozeIso, pinned: false, flowTag: "none", stuckDismissedTurnId: null, errorDismissedAt: null, errorDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-1",
          latestTurnEndedAt: "2027-01-20T12:00:00.000Z",
          lastError: null,
          deterministicSummary: { turnId: "t-1", latestReplyExcerpt: "出错了", latestUserPromptExcerpt: "测试", touchedFiles: [], toolStats: { total: 0, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 }, lastToolSummary: null, outcome: "failed", errorExcerpt: null, extractedAt: "2027-01-20T12:00:00.000Z" },
          aiSummary: null,
          aiSummaryError: { turnId: "t-1", message: "HTTP 502 Bad Gateway", at: "2027-01-20T12:00:06.000Z" },
        },
        "b-bg": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null, errorDismissedAt: null, errorDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-b1",
          latestTurnEndedAt: "2027-01-20T12:00:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
          aiSummaryError: null,
        },
      },
      soundCue: null,
    });
  });

  // Bug #2 assertions: ZERO session-stats.refresh calls on watch.revision; ONLY active ws-A subscribed; draft & bg ws-B did NOT subscribe!
  assert.equal(
    rpcCalls.filter((c) => c.name === companionSessionStatsRefreshRpc.name).length,
    0,
    "watch.revision MUST NOT trigger one-shot session-stats.refresh RPCs",
  );
  const statsSubs = mod.getSubscriptionCalls().filter((c: { name: string }) => c.name === companionSessionStatsWatchSub.name);
  assert.deepEqual(
    statsSubs.map((s: { input: { agentId: string } }) => s.input.agentId),
    ["a-real"],
    "ONLY visible active workspace real agent MUST subscribe to session-stats.watch (never draft/initializing or background ws-B)",
  );
  assert.ok(
    briefDraftR!.root.findByProps({ testID: "cockpit-companion-session-stats-initializing" }),
    "draft/initializing agent MUST show calm initializing placeholder instead of error",
  );

  // Bug #1 UI assertion: aiSummaryError renders with retry button calling generateSummaryRpc
  const aiErrView = briefAR!.root.findByProps({ testID: "cockpit-ai-summary-error" });
  assert.match(instanceText(aiErrView), /HTTP 502 Bad Gateway/);
  const aiRetryBtn = aiErrView.findAll((n) => String(n.type) === "Pressable" && instanceText(n) === "重试")[0];
  assert.ok(aiRetryBtn);
  await act(async () => { aiRetryBtn.props.onPress(); });
  assert.ok(rpcCalls.some((c) => c.name === generateSummaryRpc.name && c.input.agentId === "a-real"));

  // Bug #4 UI assertions: expired snooze pill in sidebar + banner in brief + IMMUNE to auto-read!
  assert.ok(sidebarR!.root.findByProps({ testID: "cockpit-snooze-expired-pill-a-real" }));
  assert.ok(briefAR!.root.findByProps({ testID: "cockpit-snooze-expired-banner" }));

  // Wait longer than autoReadDelayMs (35ms): NEITHER a-real (expired snooze) NOR b-bg (background workspace ws-B) may auto-read!
  await act(async () => { await new Promise((r) => setTimeout(r, 90)); });
  assert.equal(
    rpcCalls.filter((c) => c.name === autoReadReceiptRpc.name).length,
    0,
    "background workspace b-bg and expired-snooze a-real MUST NOT auto-read",
  );

  // Bug #5 UI assertions: alert callout renders EVEN WHEN lastError is null, and clicking 解除出错 sends dismissError:true!
  const dismissErrBtn = briefAR!.root.findByProps({ testID: "cockpit-brief-dismiss-error" });
  assert.ok(dismissErrBtn, "right rail MUST render 解除出错 button when agent.status==='error' even if lastError is null");
  await act(async () => { dismissErrBtn.props.onPress(); });
  assert.ok(
    rpcCalls.some((c) => c.name === updateReceiptRpc.name && c.input.agentId === "a-real" && c.input.dismissError === true),
    "clicking 解除出错 in BriefPanel MUST call updateReceipt with dismissError:true",
  );

  // Left rail ⋯ menu ALSO exposes 解除出错!
  const moreBtn = sidebarR!.root.findAll(
    (n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel ?? "").startsWith("更多工作区操作："),
  )[0];
  assert.ok(moreBtn);
  await act(async () => { moreBtn.props.onPress(); });
  const sidebarDismissErr = sidebarR!.root.findAll(
    (n) => String(n.type) === "Pressable" && instanceText(n).includes("解除出错"),
  )[0];
  assert.ok(sidebarDismissErr, "left rail overflow menu MUST expose 解除出错");

  // Bug #3 UI assertions:
  // (a) Switch active workspace to ws-B while window is BLURRED -> MUST NOT auto-read b-bg!
  docFocused = false;
  await act(async () => { emitWin("blur"); });
  await act(async () => {
    sidebarR!.update(
      React.createElement(SidebarView!, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: {
          workspace: { kind: "workspace", key: "k-wsB", hostId: "host-local", id: "ws-B" },
          agent: { kind: "agent", key: "k-bBg", hostId: "host-local", id: "b-bg" },
        },
        navigation: { openAgent: () => {}, openWorkspace: () => {}, openTerminal: () => {}, openProject: () => {} },
        dismiss: () => {},
      }),
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 90)); });
  assert.equal(
    rpcCalls.filter((c) => c.name === autoReadReceiptRpc.name && c.input.agentId === "b-bg").length,
    0,
    "unfocused window MUST block auto-read in BOTH sidebar and brief",
  );

  // (b) Focus window, but switch ws-B focused tab to a terminal tab (NOT paseo/agent) -> MUST NOT auto-read!
  wsFocusedTabByWs["ws-B"] = { panelId: "paseo/terminal" };
  await act(async () => {
    notifyWsLayout("ws-B");
    docFocused = true;
    emitWin("focus");
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 90)); });
  assert.equal(
    rpcCalls.filter((c) => c.name === autoReadReceiptRpc.name && c.input.agentId === "b-bg").length,
    0,
    "non-agent focused tab (terminal) MUST block auto-read even when window is focused",
  );

  // (c) Switch ws-B focused tab back to paseo/agent(b-bg) while window is focused -> MUST auto-read b-bg!
  wsFocusedTabByWs["ws-B"] = { panelId: "paseo/agent", agentId: "b-bg" };
  await act(async () => { notifyWsLayout("ws-B"); });
  await act(async () => { await new Promise((r) => setTimeout(r, 90)); });
  assert.ok(
    rpcCalls.some((c) => c.name === autoReadReceiptRpc.name && c.input.agentId === "b-bg"),
    "auto-read MUST trigger once window is visible+focused, workspace is active, and paseo/agent tab is strictly focused",
  );

  // [Review P0-4 & P1-7]:
  // 1) Switching active workspace in Sidebar to ANOTHER host (`host-other`) sets `activeWorkspaceKnown=true, lastActiveWorkspaceId=null`
  //    -> local host Brief panels MUST NOT subscribe or auto-read!
  const subCountBeforeOtherHost = mod.getSubscriptionCalls().length;
  const autoReadCountBeforeOtherHost = rpcCalls.filter((c) => c.name === autoReadReceiptRpc.name).length;
  await act(async () => {
    sidebarR!.update(
      React.createElement(SidebarView!, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: {
          workspace: { kind: "workspace", key: "k-other", hostId: "host-other", id: "ws-other" },
          agent: { kind: "agent", key: "k-a-other", hostId: "host-other", id: "a-other" },
        },
        navigation: { openAgent: () => {}, openWorkspace: () => {}, openTerminal: () => {}, openProject: () => {} },
        dismiss: () => {},
      }),
    );
  });
  await act(async () => {
    watchCb?.({
      instanceId: "srv-5b",
      hostId: "host-local",
      revision: 4,
      ledgers: {
        "b-bg": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 9, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null, errorDismissedAt: null, errorDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-b2",
          latestTurnEndedAt: "2027-01-20T12:05:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
          aiSummaryError: null,
        },
      },
      soundCue: null,
    });
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 90)); });
  assert.equal(
    rpcCalls.filter((c) => c.name === autoReadReceiptRpc.name).length,
    autoReadCountBeforeOtherHost,
    "P0-4: switching Sidebar to another host MUST block local kept-alive brief panels from auto-reading",
  );
  assert.equal(
    mod.getSubscriptionCalls().length,
    subCountBeforeOtherHost,
    "P0-4: switching Sidebar to another host MUST NOT open new local session-stats subscriptions",
  );

  // 2) Unmounting Sidebar while MULTIPLE kept-alive Brief panels remain mounted (in DOM-less/non-Web fallback)
  //    MUST fail closed (no auto-read across ambiguous multi-brief panels)!
  await act(async () => {
    sidebarR?.unmount();
    sidebarR = null;
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 90)); });
  assert.equal(
    rpcCalls.filter((c) => c.name === autoReadReceiptRpc.name).length,
    autoReadCountBeforeOtherHost,
    "P0-4: unmounted Sidebar with multiple ambiguous kept-alive briefs MUST fail closed for auto-read",
  );

  // [R2-P0-2] Even when reduced down to ONLY ONE kept-alive Brief panel after switching cross-host and unmounting Sidebar,
  //           without positive DOM/host confirmation NEITHER auto-read NOR session-stats subscription may fire!
  await act(async () => {
    briefAR?.unmount();
    briefAR = null;
    briefDraftR?.unmount();
    briefDraftR = null;
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 90)); });
  assert.equal(
    rpcCalls.filter((c) => c.name === autoReadReceiptRpc.name).length,
    autoReadCountBeforeOtherHost,
    "R2-P0-2: single remaining kept-alive brief after cross-host switch + Sidebar unmount MUST NOT auto-read",
  );
  assert.equal(
    mod.getSubscriptionCalls().length,
    subCountBeforeOtherHost,
    "R2-P0-2: single remaining kept-alive brief after cross-host switch MUST NOT re-subscribe session-stats",
  );

  // 3) [P1-7] Re-confirm local ws-B via Sidebar, then verify companion session-stats error survives unrelated watch.revision updates!
  mod.setSubscriptionResponder((name: string, input: { agentId: string }, onEvent: (ev: unknown) => void) => {
    if (name === companionSessionStatsWatchSub.name) {
      onEvent({ agentId: input.agentId, status: "error" });
    }
    return () => {};
  });
  await act(async () => {
    sidebarR = create(
      React.createElement(SidebarView!, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: {
          workspace: { kind: "workspace", key: "k-wsB", hostId: "host-local", id: "ws-B" },
          agent: { kind: "agent", key: "k-bBg", hostId: "host-local", id: "b-bg" },
        },
        navigation: { openAgent: () => {}, openWorkspace: () => {}, openTerminal: () => {}, openProject: () => {} },
        dismiss: () => {},
      }),
    );
    briefBR?.unmount();
    briefBR = create(
      React.createElement(BriefPanel!, {
        theme: THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        workspaceId: "ws-B",
        params: {},
        revision: 2,
        tab: { id: "brief-ws-B", setTitle: () => {}, setModified: () => {}, state: {}, setState: () => {}, close: () => {} },
        navigation: { openAgent: () => {}, openWorkspace: () => {} },
      }),
    );
  });
  assert.match(collectText(briefBR!), /返回异常状态，请点击刷新重试/);
  // Push unrelated watch.revision -> error text & retry MUST persist!
  await act(async () => {
    watchCb?.({
      instanceId: "srv-5b",
      hostId: "host-local",
      revision: 5,
      ledgers: {
        "b-bg": {
          receipt: { readAt: null, readTurnId: null, unreadVersion: 9, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null, errorDismissedAt: null, errorDismissedTurnId: null },
          pendingPermissions: [],
          activeTurn: null,
          latestTurnId: "t-b2",
          latestTurnEndedAt: "2027-01-20T12:05:00.000Z",
          lastError: null,
          deterministicSummary: null,
          aiSummary: null,
          aiSummaryError: null,
        },
      },
      soundCue: null,
    });
  });
  assert.match(
    collectText(briefBR!),
    /返回异常状态，请点击刷新重试/,
    "P1-7: unrelated watch.revision MUST NOT wipe session-stats error state",
  );

  // [R3-P1-2] Same-host workspace switch (ws-B -> ws-A) followed by Sidebar unmount leaving ONLY ws-B brief mounted:
  // ws-B MUST NOT re-subscribe session-stats because ws-A was the last confirmed local workspace!
  const subCountBeforeSameHostSwitch = mod.getSubscriptionCalls().length;
  await act(async () => {
    sidebarR!.update(
      React.createElement(SidebarView!, {
        theme: THEME,
        layout: { compact: false, platform: "web" },
        active: {
          workspace: { kind: "workspace", key: "k-wsA", hostId: "host-local", id: "ws-A" },
          agent: { kind: "agent", key: "k-aReal", hostId: "host-local", id: "a-real" },
        },
        navigation: { openAgent: () => {}, openWorkspace: () => {}, openTerminal: () => {}, openProject: () => {} },
        dismiss: () => {},
      }),
    );
  });
  await act(async () => {
    sidebarR?.unmount();
    sidebarR = null;
  });
  assert.equal(
    mod.getSubscriptionCalls().length,
    subCountBeforeSameHostSwitch,
    "R3-P1-2: switching to same-host ws-A then unmounting Sidebar MUST NOT let background ws-B re-subscribe session-stats",
  );
});
