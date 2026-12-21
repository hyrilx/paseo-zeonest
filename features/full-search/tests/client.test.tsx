import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type {
  PluginClientContext,
  PluginScreenContribution,
  PluginScreenProps,
  PluginSidebarItemContribution,
  PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import {
  getConversationMatchesRpc,
  getIndexStatusRpc,
  indexStatusSubscription,
  searchConversationsRpc,
  triggerReindexRpc,
  type ConversationSearchHit,
  type IndexStatus,
  type SearchConversationsInput,
  type SearchConversationsOutput,
} from "../shared/contracts";
import { ALL_SEARCH_SCOPES, defaultPreferences } from "../shared/settings";

const require = createRequire(import.meta.url);

const compiled = await build({
  stdin: {
    contents: `
      export { FullSearchScreen } from './search-screen';
      export { FullSearchSettings } from './settings';
      export { default as contribute, FULL_SEARCH_SCREEN_ID, FULL_SEARCH_KEYBINDING } from './index';
      export { groupSearchHits, splitHighlightedText, shortenPath } from './format';
      export { createSearchSessionStore } from './session-store';
    `,
    resolveDir: new URL("../client", import.meta.url).pathname,
    loader: "tsx",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  external: ["react", "react/jsx-runtime"],
  plugins: [
    {
      name: "test-host",
      setup(builder) {
        builder.onResolve(
          { filter: /^(@getpaseo\/plugin\/client(?:\/ui)?|react-native)$/ },
          (args) => ({ path: args.path, namespace: "test-host" }),
        );
        builder.onLoad({ filter: /.*/, namespace: "test-host" }, (args) => {
          if (args.path === "@getpaseo/plugin/client") {
            return {
              loader: "js",
              contents: `
                import { useEffect, useRef, useState } from "react";
                export const useRpc = (contract) => (input) => globalThis.__fullSearchHost.rpc[contract.name](input);
                export const useSettings = () => globalThis.__fullSearchHost.settings;
                export function useSubscription(contract, input, onEvent) {
                  const ref = useRef(onEvent);
                  ref.current = onEvent;
                  const [state, setState] = useState({ status: "connecting" });
                  useEffect(() => {
                    let active = true;
                    const sub = globalThis.__fullSearchHost.subscribe;
                    if (!sub) return;
                    const handle = sub(contract.name, input, {
                      event(payload) { if (active) ref.current(payload); },
                      closed() { if (active) setState({ status: "closed" }); },
                    });
                    setState({ status: "live" });
                    return () => { active = false; handle?.(); };
                  }, [contract]);
                  return state;
                }
              `,
            };
          }
          if (args.path === "@getpaseo/plugin/client/ui") {
            return {
              loader: "js",
              contents: `
                import React from "react";
                const comp = (name) => (props) => React.createElement(name, props, props.children);
                export const Icon = comp("Icon");
                export const ProviderIcon = comp("ProviderIcon");
                export const ScrollView = comp("ScrollView");
                export const TextInput = comp("TextInput");
                export const SidebarRow = comp("SidebarRow");
                export const SettingsAction = comp("SettingsAction");
                export const SettingsCard = comp("SettingsCard");
                export const SettingsRow = comp("SettingsRow");
                export const SettingsSection = comp("SettingsSection");
                export const SettingsSelect = comp("SettingsSelect");
                export const SettingsSwitch = comp("SettingsSwitch");
                export const copyText = (text) => globalThis.__fullSearchHost.copy(text);
                export const useToast = () => globalThis.__fullSearchHost.toast;
              `,
            };
          }
          return {
            loader: "js",
            contents: `
              import React from "react";
              const comp = (name) => (props) => React.createElement(name, props, props.children);
              export const View = comp("View");
              export const Text = comp("Text");
              export const Pressable = comp("Pressable");
              export const StyleSheet = { create: (styles) => styles };
            `,
          };
        });
      },
    },
  ],
});

const mod = {
  exports: {} as {
    FullSearchScreen: React.ComponentType<
      PluginScreenProps & {
        onOpenSettings?: () => void;
        sessionStore?: import("../client/session-store").SearchSessionStore;
      }
    >;
    FullSearchSettings: React.ComponentType<PluginSurfaceProps>;
    contribute: (client: PluginClientContext) => () => void;
    FULL_SEARCH_SCREEN_ID: string;
    FULL_SEARCH_KEYBINDING: string;
    groupSearchHits: typeof import("../client/format").groupSearchHits;
    splitHighlightedText: typeof import("../client/format").splitHighlightedText;
    shortenPath: typeof import("../client/format").shortenPath;
    createSearchSessionStore: typeof import("../client/session-store").createSearchSessionStore;
  },
};
new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, mod, mod.exports);
const {
  FullSearchScreen,
  FullSearchSettings,
  contribute,
  FULL_SEARCH_SCREEN_ID,
  FULL_SEARCH_KEYBINDING,
  groupSearchHits,
  splitHighlightedText,
  shortenPath,
  createSearchSessionStore,
} = mod.exports;

interface HostMock {
  rpc: Record<string, (input: unknown) => Promise<unknown>>;
  subscribe: (
    name: string,
    input: unknown,
    observer: { event(payload: unknown): void; closed(): void },
  ) => () => void;
  settings: {
    status: "ready";
    revision: string;
    values: typeof defaultPreferences;
    saving: boolean;
    saveError: string | null;
    save: (values: typeof defaultPreferences, revision: string) => Promise<boolean>;
    reset: () => Promise<boolean>;
    reload: () => Promise<void>;
  };
  copy: (text: string) => Promise<void>;
  toast: { show: (msg: string) => void; error: (msg: string) => void };
}

const globals = globalThis as typeof globalThis & {
  __fullSearchHost: HostMock;
  IS_REACT_ACT_ENVIRONMENT: boolean;
};
globals.IS_REACT_ACT_ENVIRONMENT = true;

const theme = {
  colors: {
    surface0: "#000",
    surface1: "#111",
    surface2: "#222",
    border: "#333",
    foreground: "#fff",
    foregroundMuted: "#888",
    accent: "#09f",
    accentForeground: "#fff",
    statusSuccess: "#0c0",
    statusWarning: "#fa0",
    statusDanger: "#f33",
  },
};

const baseIndexStatus: IndexStatus = {
  phase: "idle",
  metadataReady: true,
  totalConversations: 2,
  indexedConversations: 2,
  pendingConversations: 0,
  archivedConversations: 1,
  totalChunks: 12,
  lastSyncedAt: "2026-12-12T10:00:00.000Z",
  error: null,
};

function makeHit(overrides: Partial<ConversationSearchHit> = {}): ConversationSearchHit {
  return {
    agentId: "ag-1",
    shortId: "ag-1",
    workspaceId: "ws-1",
    workspaceName: "paltry-jellyfish",
    projectName: "paseo-zeonest",
    title: "完整搜索面板设计与实现",
    branch: "feature/full-search-panel",
    cwd: "/Users/hyrilx/dev/paseo-zeonest",
    provider: "pi",
    model: "deepseek/deepseek-flash",
    status: "idle",
    archived: false,
    archivedAt: null,
    background: false,
    requiresAttention: false,
    attentionReason: null,
    labels: {},
    createdAt: "2026-12-10T08:00:00.000Z",
    updatedAt: "2026-12-12T09:00:00.000Z",
    lastActivityAt: "2026-12-12T09:00:00.000Z",
    lastUserMessageAt: "2026-12-12T08:55:00.000Z",
    score: 12.5,
    totalMatches: 4,
    matchedScopes: ["meta", "tool"],
    matchedFields: ["title", "tool"],
    titleRanges: [{ start: 0, length: 4 }],
    branchRanges: [],
    workspaceRanges: [],
    snippets: [
      {
        id: "chunk:1:tool",
        seq: 1,
        scope: "tool",
        field: "tool",
        label: "工具调用 · bash",
        text: "npm run check passed",
        timestamp: "2026-12-12T08:50:00.000Z",
        ranges: [{ start: 8, length: 5 }],
      },
    ],
    hasMoreSnippets: true,
    contentIndexed: true,
    ...overrides,
  };
}

function makeSearchOutput(
  hits: ConversationSearchHit[] = [makeHit()],
  overrides: Partial<SearchConversationsOutput> = {},
): SearchConversationsOutput {
  return {
    ok: true,
    parseError: null,
    elapsedMs: 3,
    searchMode: "full-text",
    shortQueryDeferred: false,
    cached: false,
    totalHits: hits.length,
    totalConversations: 2,
    truncated: false,
    hits,
    facets: {
      workspaces: [{ value: "paltry-jellyfish", label: "paltry-jellyfish", count: 1 }],
      branches: [{ value: "feature/full-search-panel", label: "feature/full-search-panel", count: 1 }],
      providers: [{ value: "pi", label: "pi", count: 1 }],
      statuses: [{ value: "idle", label: "空闲", count: 1 }],
      scopes: [{ value: "tool", label: "工具调用", count: 1 }],
      archivedCounts: { all: 2, active: 1, archived: 1 },
    },
    indexStatus: baseIndexStatus,
    ...overrides,
  };
}

function setupHost(overrides: Partial<HostMock> = {}) {
  const searchCalls: SearchConversationsInput[] = [];
  const matchCalls: unknown[] = [];
  const reindexCalls: unknown[] = [];
  const savedSettings: unknown[] = [];
  let resetCalls = 0;

  globals.__fullSearchHost = {
    rpc: {
      [searchConversationsRpc.name]: async (input) => {
        const typed = input as SearchConversationsInput;
        searchCalls.push(typed);
        if (typed.query === "bad(") {
          return makeSearchOutput([], {
            ok: false,
            parseError: { message: '存在未闭合的左括号 "("。', start: 3, end: 4 },
          });
        }
        const wantsContent = typed.scopes.some((s) => s !== "meta");
        if (typed.query === "搜" && wantsContent && typed.allowSingleCharFullText === false) {
          return makeSearchOutput([makeHit()], {
            searchMode: "metadata-fast",
            shortQueryDeferred: true,
          });
        }
        return makeSearchOutput([
          makeHit(),
          makeHit({
            agentId: "ag-2",
            shortId: "ag-2",
            title: "另一场归档优化会话",
            archived: true,
            status: "closed",
            totalMatches: 2,
          }),
        ]);
      },
      [getConversationMatchesRpc.name]: async (input) => {
        const typed = input as { agentId: string; offset: number; limit: number };
        matchCalls.push(typed);
        if (typed.agentId === "ag-2") {
          return {
            agentId: "ag-2",
            totalMatches: 2,
            snippets: [
              {
                id: "chunk:1:user:ag2",
                seq: 1,
                scope: "user",
                field: "user",
                label: "用户输入",
                text: "属于 ag-2 的专属命中片段",
                timestamp: null,
                ranges: [{ start: 0, length: 4 }],
              },
            ],
            hasMore: false,
          };
        }
        return {
          agentId: typed.agentId,
          totalMatches: 4,
          snippets: [
            makeHit().snippets[0]!,
            {
              id: "chunk:2:thinking",
              seq: 2,
              scope: "thinking",
              field: "thinking",
              label: "思考过程",
              text: "展开后的额外命中片段内容",
              timestamp: null,
              ranges: [{ start: 4, length: 4 }],
            },
          ],
          hasMore: false,
        };
      },
      [getIndexStatusRpc.name]: async () => baseIndexStatus,
      [triggerReindexRpc.name]: async (input) => {
        reindexCalls.push(input);
        return { ...baseIndexStatus, phase: "indexing-content" };
      },
    },
    subscribe: (name, _input, observer) => {
      if (name === indexStatusSubscription.name) {
        observer.event(baseIndexStatus);
      }
      return () => {};
    },
    settings: {
      status: "ready",
      revision: "rev-1",
      values: { ...defaultPreferences },
      saving: false,
      saveError: null,
      async save(values) {
        savedSettings.push(values);
        return true;
      },
      async reset() {
        resetCalls++;
        return true;
      },
      async reload() {},
    },
    copy: async () => {},
    toast: { show() {}, error() {} },
    ...overrides,
  };

  return { searchCalls, matchCalls, reindexCalls, savedSettings, getResetCalls: () => resetCalls };
}

async function mount(t: test.TestContext, element: React.ReactElement): Promise<ReactTestRenderer> {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(element);
  });
  t.after(async () => {
    await act(async () => {
      root.unmount();
    });
  });
  return root;
}

test("format helpers group hits cleanly and split highlight ranges without dropping text", () => {
  const hits = [
    makeHit({ agentId: "a1", workspaceName: "ws-alpha", branch: "main", lastActivityAt: "2026-12-12T10:00:00.000Z" }),
    makeHit({ agentId: "a2", workspaceName: "ws-beta", branch: null, archived: true, status: "closed", lastActivityAt: "2026-11-01T10:00:00.000Z" }),
  ];

  const byWs = groupSearchHits(hits, "workspace");
  assert.equal(byWs.length, 2);
  assert.equal(byWs[0]!.label, "ws-alpha");

  const byDate = groupSearchHits(hits, "date", Date.parse("2026-12-12T12:00:00.000Z"));
  assert.deepEqual(
    byDate.map((g) => g.label),
    ["今天", "更早"],
  );

  const segs = splitHighlightedText("hello world", [{ start: 6, length: 5 }]);
  assert.deepEqual(segs, [
    { text: "hello ", highlighted: false },
    { text: "world", highlighted: true },
  ]);

  assert.equal(shortenPath("/Users/hyrilx/dev/app"), "~/dev/app");
});

test("contribute registers screen, sidebar item, action, keybinding, commands and rolls back cleanly", async (t) => {
  const removed: string[] = [];
  let screen!: PluginScreenContribution;
  let sidebar!: PluginSidebarItemContribution;
  let keybinding!: { action: string; combo: string };

  const client = {
    addScreen(spec: PluginScreenContribution) {
      screen = spec;
      return () => removed.push("screen");
    },
    addSidebarHeaderItem(spec: PluginSidebarItemContribution) {
      sidebar = spec;
      return () => removed.push("sidebar");
    },
    addAction() {
      return () => removed.push("action");
    },
    addKeybinding(spec: { action: string; combo: string }) {
      keybinding = spec;
      return () => removed.push("keybinding");
    },
    addCommandCenterItem(spec: { id: string }) {
      return () => removed.push(`cmd:${spec.id}`);
    },
    openSettings() {},
  } as unknown as PluginClientContext;

  const stop = contribute(client);
  assert.equal(screen.id, FULL_SEARCH_SCREEN_ID);
  assert.equal(keybinding.combo, FULL_SEARCH_KEYBINDING);

  const routes: unknown[] = [];
  const sidebarRoot = await mount(
    t,
    React.createElement(sidebar.Component, {
      theme,
      host: { id: "h1", label: "Local" },
      layout: { compact: false, platform: "web" },
      currentScreen: { screenId: FULL_SEARCH_SCREEN_ID, params: {} },
      openScreen: (input) => routes.push(input),
      openPopover() {},
    }),
  );
  const row = sidebarRoot.root.findByType("SidebarRow" as never);
  assert.equal(row.props.active, true);
  row.props.onPress();
  assert.deepEqual(routes, [{ screenId: FULL_SEARCH_SCREEN_ID }]);

  stop();
  stop(); // Idempotent
  assert.deepEqual(removed, [
    "cmd:full-search-command-settings",
    "cmd:full-search-command-open",
    "keybinding",
    "action",
    "sidebar",
    "screen",
  ]);
});

test("FullSearchScreen wide master-detail, client-side grouping, single-char force full-text, compact expand and navigation", async (t) => {
  const { searchCalls, matchCalls } = setupHost();
  const openedAgents: unknown[] = [];
  const openedWorkspaces: unknown[] = [];

  const screenProps: PluginScreenProps = {
    theme,
    host: { id: "srv-preview", label: "Preview" },
    layout: { compact: false, platform: "web" },
    params: {},
    openScreen() {},
    navigation: {
      openAgent: (input) => openedAgents.push(input),
      openWorkspace: (input) => openedWorkspaces.push(input),
    },
  };

  const root = await mount(t, React.createElement(FullSearchScreen, screenProps));
  // Wait for initial debounced search
  await act(async () => {
    await new Promise((r) => setTimeout(r, 220));
  });
  assert.ok(searchCalls.length >= 1);

  // Wide layout renders master-detail split view with inspector
  assert.ok(root.root.findByProps({ testID: "full-search-split-layout" }));
  assert.ok(root.root.findByProps({ testID: "full-search-inspector" }));

  // Switching pure client-side groupBy MUST NOT trigger a server search RPC!
  const callsBeforeGroup = searchCalls.length;
  const groupWsBtn = root.root.findByProps({ testID: "full-search-group-workspace" });
  await act(async () => {
    groupWsBtn.props.onPress();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 220));
  });
  assert.equal(searchCalls.length, callsBeforeGroup);

  // Switch to metadata-fast preset
  const metaBtn = root.root.findByProps({ testID: "full-search-scope-meta-fast" });
  await act(async () => {
    metaBtn.props.onPress();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 220));
  });
  assert.deepEqual(searchCalls.at(-1)?.scopes, ["meta"]);

  // Select second row on left pane -> updates inspector selection; quick-open arrow opens directly
  const row2 = root.root.findByProps({ testID: "full-search-result-ag-2" });
  await act(async () => {
    row2.props.onPress();
  });
  const openRow1 = root.root.findByProps({ testID: "full-search-open-ag-1" });
  await act(async () => {
    openRow1.props.onPress();
  });
  assert.deepEqual(openedAgents, [{ agentId: "ag-1", serverId: "srv-preview" }]);

  // Inspector primary CTA & workspace CTA work cleanly
  const openInspectorBtn = root.root.findByProps({ testID: "full-search-inspector-open-agent" });
  await act(async () => {
    openInspectorBtn.props.onPress();
  });
  assert.equal(openedAgents.length, 2);

  const wsInspectorBtn = root.root.findByProps({ testID: "full-search-inspector-open-workspace" });
  wsInspectorBtn.props.onPress();
  assert.deepEqual(openedWorkspaces, [{ workspaceId: "ws-1", serverId: "srv-preview" }]);

  // Non-empty query auto-loads full matches in wide inspector and supports scope tab filtering
  const input = root.root.findByProps({ testID: "full-search-input" });
  await act(async () => {
    input.props.onChangeText("check");
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 220));
  });
  assert.ok(matchCalls.length >= 1);
  const wideJson = JSON.stringify(root.toJSON());
  assert.match(wideJson, /展开后的/);
  const thinkingTab = root.root.findByProps({ testID: "full-search-inspector-tab-thinking" });
  await act(async () => {
    thinkingTab.props.onPress();
  });
  assert.match(JSON.stringify(root.toJSON()), /额外命中/);

  // Switch back to all scopes and clear query so single-char typing starts from empty query
  await act(async () => {
    root.root.findByProps({ testID: "full-search-scope-all" }).props.onPress();
    input.props.onChangeText("");
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 240));
  });

  // Single-character live input shows metadata-fast notice and NEVER fires detail RPC before explicit force!
  const matchesBeforeSingle = matchCalls.length;
  await act(async () => {
    input.props.onChangeText("搜");
  });
  assert.equal(matchCalls.length, matchesBeforeSingle);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 240));
  });
  assert.equal(searchCalls.at(-1)?.allowSingleCharFullText, false);
  assert.equal(matchCalls.length, matchesBeforeSingle);
  assert.ok(root.root.findByProps({ testID: "full-search-single-char-notice" }));

  const searchCountBeforeForce = searchCalls.length;
  const forceBtn = root.root.findByProps({ testID: "full-search-force-fulltext" });
  await act(async () => {
    forceBtn.props.onPress();
  });
  // Wait PAST the 160ms debounce window to prove NO duplicate second RPC is scheduled!
  await act(async () => {
    await new Promise((r) => setTimeout(r, 240));
  });
  assert.equal(searchCalls.length, searchCountBeforeForce + 1);
  assert.equal(searchCalls.at(-1)?.allowSingleCharFullText, true);

  // Malformed query displays inline syntax error without crashing
  await act(async () => {
    input.props.onChangeText("bad(");
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 220));
  });
  const errBanner = root.root.findByProps({ testID: "full-search-syntax-error" });
  assert.ok(errBanner);
  assert.match(JSON.stringify(root.toJSON()), /未闭合的左括号/);

  // Compact layout renders single-column cards, direct card press opens agent, inline expand loads matches
  await act(async () => {
    root.update(
      React.createElement(FullSearchScreen, {
        ...screenProps,
        layout: { compact: true, platform: "web" },
      }),
    );
  });
  await act(async () => {
    root.root.findByProps({ testID: "full-search-input" }).props.onChangeText("check");
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 220));
  });
  const compactCard = root.root.findByProps({ testID: "full-search-result-ag-1" });
  await act(async () => {
    compactCard.props.onPress();
  });
  assert.equal(openedAgents.length, 3);
  const expandBtn = root.root.findByProps({ testID: "full-search-expand-ag-1" });
  await act(async () => {
    await expandBtn.props.onPress();
  });
  assert.match(JSON.stringify(root.toJSON()), /额外命中/);
});

test("FullSearchSettings follows kit/client save & non-destructive restore defaults and triggers reindex", async (t) => {
  const { savedSettings, reindexCalls, getResetCalls } = setupHost();

  const root = await mount(
    t,
    React.createElement(FullSearchSettings, {
      theme,
      host: { id: "srv-preview", label: "Preview" },
      layout: { compact: false, platform: "web" },
    }),
  );

  // Change default archive scope
  const archiveSelect = root.root.find(
    (node) => node.type === ("SettingsSelect" as never) && node.props.label === "默认归档范围",
  );
  await act(async () => {
    archiveSelect.props.onValueChange("archived");
  });

  // Save draft
  const saveBtn = root.root.find(
    (node) => node.type === ("Pressable" as never) && node.props.accessibilityLabel === "保存",
  );
  await act(async () => {
    await saveBtn.props.onPress();
  });
  assert.equal(savedSettings.length, 1);
  assert.equal((savedSettings[0] as { defaultArchiveScope: string }).defaultArchiveScope, "archived");
  assert.equal(getResetCalls(), 0);

  // Non-destructive restore defaults must NOT call settings.reset()
  const restoreBtn = root.root.find(
    (node) => node.type === ("Pressable" as never) && node.props.accessibilityLabel === "恢复默认",
  );
  await act(async () => {
    restoreBtn.props.onPress();
  });
  assert.equal(getResetCalls(), 0);

  // Trigger full reindex from settings page
  const rebuildAction = root.root.find(
    (node) => node.type === ("SettingsAction" as never) && node.props.actionLabel === "全量重建",
  );
  await act(async () => {
    await rebuildAction.props.onPress();
  });
  assert.deepEqual(reindexCalls, [{ mode: "full" }]);
  assert.deepEqual(ALL_SEARCH_SCOPES.length, 5);
});

test("SearchSessionStore balances short-term retention, TTL auto-reset, recent snapshots and cleanup", () => {
  let now = 1_000_000;
  const store = createSearchSessionStore(() => now);
  const prefs10m = { ...defaultPreferences, stateRetention: "10m" as const };

  // First entry starts fresh
  const first = store.enter(prefs10m, 50);
  assert.equal(first.mode, "fresh");

  // Save a custom search & leave
  store.leave({
    ...first.snapshot,
    query: "tool:bash",
    scopes: ["tool"],
    archiveScope: "archived",
    scrollY: 320,
    lastOpenedAgentId: "ag-1",
    lastResult: makeSearchOutput(),
  });

  // Re-enter after 2 minutes (within 10m TTL) -> restored intact
  now += 2 * 60_000;
  const restored = store.enter(prefs10m, 50);
  assert.equal(restored.mode, "restored");
  assert.equal(restored.snapshot.query, "tool:bash");
  assert.deepEqual(restored.snapshot.scopes, ["tool"]);
  assert.equal(restored.snapshot.scrollY, 320);
  assert.equal(restored.snapshot.lastOpenedAgentId, "ag-1");

  // Leave again and wait 12 minutes (> 10m TTL) -> auto-reset with restore banner & recent entry
  store.leave(restored.snapshot);
  now += 12 * 60_000;
  const expired = store.enter(prefs10m, 50);
  assert.equal(expired.mode, "auto-reset");
  assert.equal(expired.snapshot.query, "");
  assert.deepEqual(expired.snapshot.scopes, [...ALL_SEARCH_SCOPES]);
  assert.ok(expired.autoResetFrom);
  assert.equal(expired.autoResetFrom?.query, "tool:bash");
  assert.equal(expired.recent.length, 1);

  // One-click restore from recent snapshot brings back exact criteria
  const back = store.restoreRecent(expired.autoResetFrom!.id, prefs10m, 50);
  assert.ok(back);
  assert.equal(back?.query, "tool:bash");
  assert.equal(back?.archiveScope, "archived");

  // "always" retention ignores long elapsed gap; "reset" always auto-resets
  store.leave(back!);
  now += 24 * 3_600_000;
  assert.equal(store.enter({ ...prefs10m, stateRetention: "always" }, 50).mode, "restored");
  store.leave(back!);
  assert.equal(store.enter({ ...prefs10m, stateRetention: "reset" }, 50).mode, "auto-reset");

  // Cleanup wipes all memory state
  store.clear();
  assert.equal(store.getRecent().length, 0);
  assert.equal(store.enter(prefs10m, 50).mode, "fresh");
});

test("FullSearchScreen preserves state across remount within TTL, highlights last opened card, and supports New Search + Restore", async (t) => {
  setupHost();
  let now = 2_000_000;
  const sessionStore = createSearchSessionStore(() => now);
  const openedAgents: unknown[] = [];

  const screenProps: PluginScreenProps & { sessionStore: typeof sessionStore } = {
    theme,
    host: { id: "srv-preview", label: "Preview" },
    layout: { compact: false, platform: "web" },
    params: {},
    openScreen() {},
    sessionStore,
    navigation: {
      openAgent: (input) => openedAgents.push(input),
      openWorkspace() {},
    },
  };

  // Mount 1: enter query, switch to meta-fast, click result card
  let root1!: ReactTestRenderer;
  await act(async () => {
    root1 = create(React.createElement(FullSearchScreen, screenProps));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 220));
  });
  await act(async () => {
    root1.root.findByProps({ testID: "full-search-input" }).props.onChangeText("完整搜索");
    root1.root.findByProps({ testID: "full-search-scope-meta-fast" }).props.onPress();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 220));
  });
  await act(async () => {
    root1.root.findByProps({ testID: "full-search-open-ag-1" }).props.onPress();
  });
  assert.equal(openedAgents.length, 1);

  // Unmount (simulate navigating away to inspect conversation)
  await act(async () => {
    root1.unmount();
  });

  // Remount after 30s (within 10m TTL) -> restores query, scopes, cached results, and "上次查看" badge!
  now += 30_000;
  const root2 = await mount(t, React.createElement(FullSearchScreen, screenProps));
  assert.equal(root2.root.findByProps({ testID: "full-search-input" }).props.value, "完整搜索");
  assert.ok(root2.root.findByProps({ testID: "full-search-last-opened-ag-1" }));

  // Click "新建搜索" -> resets query to empty and shows restore banner
  const newSearchBtn = root2.root.findByProps({ testID: "full-search-new-search" });
  await act(async () => {
    newSearchBtn.props.onPress();
  });
  assert.equal(root2.root.findByProps({ testID: "full-search-input" }).props.value, "");
  assert.ok(root2.root.findByProps({ testID: "full-search-auto-reset-banner" }));

  // Click "恢复上次" -> immediately restores previous query!
  const restoreBtn = root2.root.findByProps({ testID: "full-search-restore-previous" });
  await act(async () => {
    restoreBtn.props.onPress();
  });
  assert.equal(root2.root.findByProps({ testID: "full-search-input" }).props.value, "完整搜索");
});

test("async race guards reject stale inspector pagination, stale debounced search, and preserve scroll on unmount", async (t) => {
  type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
  const defer = <T,>(): Deferred<T> => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  let delayedLoadMoreA: Deferred<{ agentId: string; totalMatches: number; snippets: ConversationSearchHit["snippets"]; hasMore: boolean }> | null = null;
  let delayedSearchA: Deferred<SearchConversationsOutput> | null = null;
  const searchInputs: SearchConversationsInput[] = [];

  setupHost({
    rpc: {
      [searchConversationsRpc.name]: (input) => {
        const typed = input as SearchConversationsInput;
        searchInputs.push(typed);
        if (typed.query === "slowA") {
          delayedSearchA = defer();
          return delayedSearchA.promise;
        }
        if (typed.offset > 0) {
          return Promise.resolve(
            makeSearchOutput([makeHit({ agentId: "ag-page-2", title: "第二页对话" })], {
              totalHits: 3,
              truncated: false,
            }),
          );
        }
        return Promise.resolve(
          makeSearchOutput(
            [
              makeHit({ agentId: "ag-1", title: "对话A" }),
              makeHit({ agentId: "ag-2", title: "对话B" }),
            ],
            { totalHits: 3, truncated: true },
          ),
        );
      },
      [getConversationMatchesRpc.name]: (input) => {
        const typed = input as { agentId: string; offset: number };
        if (typed.agentId === "ag-1" && typed.offset === 0) {
          return Promise.resolve({
            agentId: "ag-1",
            totalMatches: 80,
            snippets: [
              {
                id: "a-1",
                seq: 1,
                scope: "user",
                field: "user",
                label: "用户输入",
                text: "对话A第一页内容",
                timestamp: null,
                ranges: [],
              },
            ],
            hasMore: true,
          });
        }
        if (typed.agentId === "ag-1" && typed.offset > 0) {
          delayedLoadMoreA = defer();
          return delayedLoadMoreA.promise;
        }
        return Promise.resolve({
          agentId: "ag-2",
          totalMatches: 1,
          snippets: [
            {
              id: "b-1",
              seq: 1,
              scope: "assistant",
              field: "assistant",
              label: "Agent 输出",
              text: "对话B正确内容",
              timestamp: null,
              ranges: [],
            },
          ],
          hasMore: false,
        });
      },
      [getIndexStatusRpc.name]: async () => baseIndexStatus,
      [triggerReindexRpc.name]: async () => baseIndexStatus,
    },
  });

  const sessionStore = createSearchSessionStore(() => 5_000_000);
  const screenProps: PluginScreenProps & { sessionStore: typeof sessionStore } = {
    theme,
    host: { id: "srv-preview", label: "Preview" },
    layout: { compact: false, platform: "web" },
    params: {},
    openScreen() {},
    sessionStore,
    navigation: { openAgent() {}, openWorkspace() {} },
  };

  const root = await mount(t, React.createElement(FullSearchScreen, screenProps));
  const input = root.root.findByProps({ testID: "full-search-input" });

  // 1. Trigger search for "hello" so inspector loads ag-1 with hasMore=true
  await act(async () => {
    input.props.onChangeText("hello");
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 220));
  });

  // Start delayed load-more on ag-1, then immediately switch selection to ag-2
  const loadMoreInspector = root.root.findByProps({ testID: "full-search-inspector-load-more" });
  await act(async () => {
    loadMoreInspector.props.onPress();
  });
  assert.ok(delayedLoadMoreA);
  const row2 = root.root.findByProps({ testID: "full-search-result-ag-2" });
  await act(async () => {
    row2.props.onPress();
  });
  await act(async () => {
    await Promise.resolve();
  });

  // Now resolve delayed A pagination -> MUST NOT overwrite B's inspector!
  await act(async () => {
    delayedLoadMoreA!.resolve({
      agentId: "ag-1",
      totalMatches: 80,
      snippets: [
        {
          id: "a-stale",
          seq: 99,
          scope: "user",
          field: "user",
          label: "用户输入",
          text: "迟到的对话A污染内容",
          timestamp: null,
          ranges: [],
        },
      ],
      hasMore: false,
    });
    await Promise.resolve();
  });
  const treeAfterRace = JSON.stringify(root.toJSON());
  assert.match(treeAfterRace, /对话B正确内容/);
  assert.doesNotMatch(treeAfterRace, /迟到的对话A污染内容/);

  // 2. Main list offset pagination appends page 2 cleanly
  const loadMoreList = root.root.findByProps({ testID: "full-search-load-more" });
  await act(async () => {
    await loadMoreList.props.onPress();
  });
  assert.equal(searchInputs.at(-1)?.offset, 2);
  assert.ok(root.root.findByProps({ testID: "full-search-result-ag-page-2" }));

  // 3. Stale search A arriving during 160ms debounce after typing B is rejected immediately!
  await act(async () => {
    input.props.onChangeText("slowA");
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 200));
  });
  assert.ok(delayedSearchA);
  await act(async () => {
    input.props.onChangeText("fastB");
  });
  // Resolve slowA BEFORE fastB's 160ms debounce even fires!
  await act(async () => {
    delayedSearchA!.resolve(
      makeSearchOutput([makeHit({ agentId: "ag-stale-A", title: "迟到查询A结果" })]),
    );
    await Promise.resolve();
  });
  assert.doesNotMatch(JSON.stringify(root.toJSON()), /迟到查询A结果/);

  // 4. Scroll right before unmount without triggering re-render still persists scrollY!
  const listScroll = root.root.findAllByType("ScrollView" as never).find((n) => typeof n.props.onScroll === "function");
  assert.ok(listScroll);
  listScroll!.props.onScroll({ nativeEvent: { contentOffset: { y: 412 } } });
  await act(async () => {
    root.unmount();
  });
  const reentered = sessionStore.enter(defaultPreferences, 50);
  assert.equal(reentered.mode, "restored");
  assert.equal(reentered.snapshot.scrollY, 412);
});

test("pagination generation guard, draft-on-leave single-char protection, page-2 remount preservation, and drift recovery", async (t) => {
  type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
  const defer = <T,>(): Deferred<T> => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  // --- Scenario A: P1-3 (load-more from A resolving after query B MUST NOT pollute B) ---
  let delayedPage2A: Deferred<SearchConversationsOutput> | null = null;
  setupHost({
    rpc: {
      [searchConversationsRpc.name]: (input) => {
        const typed = input as SearchConversationsInput;
        if (typed.query === "queryA" && typed.offset === 0) {
          return Promise.resolve(makeSearchOutput([makeHit({ agentId: "a1", title: "结果A1" })], { totalHits: 2, truncated: true }));
        }
        if (typed.query === "queryA" && typed.offset > 0) {
          delayedPage2A = defer();
          return delayedPage2A.promise;
        }
        if (typed.query === "queryB") {
          return Promise.resolve(makeSearchOutput([makeHit({ agentId: "b1", title: "结果B1" })], { totalHits: 1, truncated: false }));
        }
        return Promise.resolve(makeSearchOutput([makeHit({ agentId: "init1", title: "初始" })]));
      },
      [getConversationMatchesRpc.name]: async () => ({ agentId: "b1", totalMatches: 0, snippets: [], hasMore: false }),
      [getIndexStatusRpc.name]: async () => baseIndexStatus,
      [triggerReindexRpc.name]: async () => baseIndexStatus,
    },
  });

  const propsA: PluginScreenProps = {
    theme,
    host: { id: "srv-preview", label: "Preview" },
    layout: { compact: false, platform: "web" },
    params: {},
    openScreen() {},
    navigation: { openAgent() {}, openWorkspace() {} },
  };
  const rootA = await mount(t, React.createElement(FullSearchScreen, propsA));
  const inputA = rootA.root.findByProps({ testID: "full-search-input" });
  await act(async () => {
    inputA.props.onChangeText("queryA");
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 210));
  });
  // Start page-2 load for queryA, then switch to queryB before page-2A resolves
  await act(async () => {
    rootA.root.findByProps({ testID: "full-search-load-more" }).props.onPress();
  });
  assert.ok(delayedPage2A);
  await act(async () => {
    inputA.props.onChangeText("queryB");
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 210));
  });
  // Now resolve stale page-2A -> MUST NOT pollute queryB!
  await act(async () => {
    delayedPage2A!.resolve(makeSearchOutput([makeHit({ agentId: "a2", title: "迟到污染A2" })], { totalHits: 2, truncated: false }));
    await Promise.resolve();
  });
  const jsonB = JSON.stringify(rootA.toJSON());
  assert.match(jsonB, /结果B1/);
  assert.doesNotMatch(jsonB, /迟到污染A2/);

  // --- Scenario B: P1-4 (draft '搜' before debounce -> unmount -> remount MUST NOT fire detail RPC for '搜') ---
  const detailCallsB: unknown[] = [];
  setupHost({
    rpc: {
      [searchConversationsRpc.name]: async (input) => {
        const typed = input as SearchConversationsInput;
        if (typed.query === "搜" && typed.allowSingleCharFullText === false) {
          return makeSearchOutput([makeHit({ agentId: "ag-meta", title: "元数据搜" })], {
            searchMode: "metadata-fast",
            shortQueryDeferred: true,
          });
        }
        return makeSearchOutput([makeHit({ agentId: "ag-full", title: "全文结果A" })], {
          searchMode: "full-text",
          shortQueryDeferred: false,
        });
      },
      [getConversationMatchesRpc.name]: async (input) => {
        detailCallsB.push(input);
        return { agentId: "ag-full", totalMatches: 0, snippets: [], hasMore: false };
      },
      [getIndexStatusRpc.name]: async () => baseIndexStatus,
      [triggerReindexRpc.name]: async () => baseIndexStatus,
    },
  });

  const storeB = createSearchSessionStore(() => 6_000_000);
  const propsB: PluginScreenProps & { sessionStore: typeof storeB } = {
    ...propsA,
    sessionStore: storeB,
  };
  let rB1!: ReactTestRenderer;
  await act(async () => {
    rB1 = create(React.createElement(FullSearchScreen, propsB));
  });
  await act(async () => {
    rB1.root.findByProps({ testID: "full-search-input" }).props.onChangeText("fullA");
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 210));
  });
  const detailBeforeDraft = detailCallsB.length;
  // Type bare single-char '搜' and immediately unmount BEFORE 160ms debounce finishes
  await act(async () => {
    rB1.root.findByProps({ testID: "full-search-input" }).props.onChangeText("搜");
  });
  await act(async () => {
    rB1.unmount();
  });
  // Remount immediately within TTL: inspector MUST NOT fire detail RPC for draft '搜'!
  const rB2 = await mount(t, React.createElement(FullSearchScreen, propsB));
  assert.equal(detailCallsB.length, detailBeforeDraft);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 210));
  });
  assert.equal(detailCallsB.length, detailBeforeDraft);
  assert.ok(rB2.root.findByProps({ testID: "full-search-single-char-notice" }));

  // --- Scenario C: P1-5 & P1-6 (page-2 remount preservation + drift recovery without infinite loop) ---
  let driftTriggered = false;
  setupHost({
    rpc: {
      [searchConversationsRpc.name]: async (input) => {
        const typed = input as SearchConversationsInput;
        if (!driftTriggered) {
          if (typed.offset === 0) {
            return makeSearchOutput(
              [makeHit({ agentId: "p1-1", title: "页1首条" }), makeHit({ agentId: "p1-2", title: "页1二条" })],
              { totalHits: 3, truncated: true },
            );
          }
          // Simulate index drift where offset page returns only an already-seen item (zero new progress!)
          driftTriggered = true;
          return makeSearchOutput([makeHit({ agentId: "p1-2", title: "页1二条" })], {
            totalHits: 3,
            truncated: true,
            indexStatus: { ...baseIndexStatus, lastSyncedAt: "2026-12-12T10:05:00.000Z" },
          });
        }
        // Consistent prefix recovery returns all 3 items cleanly including shifted p2-new!
        const allThree = [
          makeHit({ agentId: "p2-new", title: "漂移置顶新条目" }),
          makeHit({ agentId: "p1-1", title: "页1首条" }),
          makeHit({ agentId: "p1-2", title: "页1二条" }),
        ];
        const slice = allThree.slice(typed.offset, typed.offset + typed.limit);
        return makeSearchOutput(slice, {
          totalHits: 3,
          truncated: typed.offset + slice.length < 3,
          indexStatus: { ...baseIndexStatus, lastSyncedAt: "2026-12-12T10:05:00.000Z" },
        });
      },
      [getConversationMatchesRpc.name]: async () => ({ agentId: "p2-new", totalMatches: 0, snippets: [], hasMore: false }),
      [getIndexStatusRpc.name]: async () => baseIndexStatus,
      [triggerReindexRpc.name]: async () => baseIndexStatus,
    },
  });

  const storeC = createSearchSessionStore(() => 7_000_000);
  const propsC: PluginScreenProps & { sessionStore: typeof storeC } = { ...propsA, sessionStore: storeC };
  let rC1!: ReactTestRenderer;
  await act(async () => {
    rC1 = create(React.createElement(FullSearchScreen, propsC));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 210));
  });
  // Click load more -> hits drift overlap -> automatically recovers consistent prefix including p2-new!
  await act(async () => {
    await rC1.root.findByProps({ testID: "full-search-load-more" }).props.onPress();
  });
  assert.ok(rC1.root.findByProps({ testID: "full-search-result-p2-new" }));
  // Select the newly loaded item, unmount, and remount within TTL -> must keep all 3 items and selection!
  await act(async () => {
    rC1.root.findByProps({ testID: "full-search-result-p2-new" }).props.onPress();
  });
  await act(async () => {
    rC1.unmount();
  });
  const rC2 = await mount(t, React.createElement(FullSearchScreen, propsC));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 210));
  });
  assert.ok(rC2.root.findByProps({ testID: "full-search-result-p2-new" }));
  assert.equal(rC2.root.findByProps({ testID: "full-search-result-p2-new" }).props.accessibilityState.selected, true);

  // --- Scenario D: P1-3b (empty Enter preserves remount depth), P1-4b (away index drift refreshes), P1-5b (zero-hit drift clears cleanly) ---
  let awaySyncDone = false;
  let zeroHitExpired = false;
  setupHost({
    rpc: {
      [searchConversationsRpc.name]: async (input) => {
        const typed = input as SearchConversationsInput;
        if (zeroHitExpired) {
          return makeSearchOutput([], { totalHits: 0, truncated: false });
        }
        const statusNow: IndexStatus = awaySyncDone
          ? { ...baseIndexStatus, indexedConversations: 3, totalConversations: 3, totalChunks: 20, lastSyncedAt: "2026-12-12T10:15:00.000Z" }
          : { ...baseIndexStatus, indexedConversations: 1, totalConversations: 3, totalChunks: 10, lastSyncedAt: "2026-12-12T10:00:00.000Z" };
        const pool = awaySyncDone
          ? [
              makeHit({ agentId: "d-new", title: "离场期间新入库对话" }),
              makeHit({ agentId: "d-1", title: "旧首条" }),
              makeHit({ agentId: "d-2", title: "旧二条" }),
            ]
          : [makeHit({ agentId: "d-1", title: "旧首条" }), makeHit({ agentId: "d-2", title: "旧二条" })];
        const slice = typed.offset === 0 ? pool.slice(0, 1) : pool.slice(typed.offset, typed.offset + 2);
        return makeSearchOutput(slice, {
          totalHits: pool.length,
          truncated: typed.offset + slice.length < pool.length,
          indexStatus: statusNow,
        });
      },
      [getConversationMatchesRpc.name]: async () => ({ agentId: "d-1", totalMatches: 0, snippets: [], hasMore: false }),
      [getIndexStatusRpc.name]: async () =>
        awaySyncDone
          ? { ...baseIndexStatus, indexedConversations: 3, totalConversations: 3, totalChunks: 20, lastSyncedAt: "2026-12-12T10:15:00.000Z" }
          : { ...baseIndexStatus, indexedConversations: 1, totalConversations: 3, totalChunks: 10, lastSyncedAt: "2026-12-12T10:00:00.000Z" },
      [triggerReindexRpc.name]: async () => baseIndexStatus,
    },
    subscribe: (_name, _input, observer) => {
      observer.event(
        awaySyncDone
          ? { ...baseIndexStatus, indexedConversations: 3, totalConversations: 3, totalChunks: 20, lastSyncedAt: "2026-12-12T10:15:00.000Z" }
          : { ...baseIndexStatus, indexedConversations: 1, totalConversations: 3, totalChunks: 10, lastSyncedAt: "2026-12-12T10:00:00.000Z" },
      );
      return () => {};
    },
  });

  const storeD = createSearchSessionStore(() => 8_000_000);
  const propsD: PluginScreenProps & { sessionStore: typeof storeD } = { ...propsA, sessionStore: storeD };
  let rD1!: ReactTestRenderer;
  await act(async () => {
    rD1 = create(React.createElement(FullSearchScreen, propsD));
  });
  // Press Enter on empty query, load page 2 (d-2), select d-2, then unmount
  await act(async () => {
    rD1.root.findByProps({ testID: "full-search-input" }).props.onSubmitEditing();
  });
  await act(async () => {
    await rD1.root.findByProps({ testID: "full-search-load-more" }).props.onPress();
  });
  await act(async () => {
    rD1.root.findByProps({ testID: "full-search-result-d-2" }).props.onPress();
  });
  await act(async () => {
    rD1.unmount();
  });

  // Remount with unchanged index: empty-Enter cache MUST still match and preserve page-2 d-2 & selection!
  let rD2!: ReactTestRenderer;
  await act(async () => {
    rD2 = create(React.createElement(FullSearchScreen, propsD));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 210));
  });
  assert.ok(rD2.root.findByProps({ testID: "full-search-result-d-2" }));
  assert.equal(rD2.root.findByProps({ testID: "full-search-result-d-2" }).props.accessibilityState.selected, true);
  await act(async () => {
    rD2.unmount();
  });

  // Now index finishes syncing while away; remounting MUST detect drift and refresh to reveal d-new!
  awaySyncDone = true;
  const rD3 = await mount(t, React.createElement(FullSearchScreen, propsD));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 240));
  });
  assert.ok(rD3.root.findByProps({ testID: "full-search-result-d-new" }));

  // Zero-hit drift during load-more: clears stale hits & shows empty state instead of stalling!
  zeroHitExpired = true;
  await act(async () => {
    await rD3.root.findByProps({ testID: "full-search-load-more" }).props.onPress();
  });
  assert.ok(rD3.root.findByProps({ testID: "full-search-empty" }));
});

test("FullSearchScreen refreshes deferred queries on migration completion even when syncing-meta later errors, and FullSearchSettings tracks live status transitions", async (t) => {
  const migratingStatus: IndexStatus = {
    ...baseIndexStatus,
    phase: "indexing-content",
    totalConversations: 120,
    indexedConversations: 120,
    pendingConversations: 0,
    totalChunks: 4200,
    migrationProgress: 0.45,
  };
  let migrationFinished = false;
  let searchCalls = 0;
  const subObservers: Array<{ event(payload: unknown): void; closed(): void }> = [];

  setupHost({
    rpc: {
      [getIndexStatusRpc.name]: async () => migratingStatus,
      [searchConversationsRpc.name]: async () => {
        searchCalls++;
        if (!migrationFinished) {
          return makeSearchOutput([], {
            searchMode: "metadata-fast",
            totalHits: 0,
            totalConversations: 120,
            truncated: false,
            indexStatus: migratingStatus,
          });
        }
        return makeSearchOutput([makeHit({ agentId: "ag-migrated", title: "迁移完成后命中对话" })], {
          searchMode: "full-text",
          totalHits: 1,
          totalConversations: 120,
          truncated: false,
          indexStatus: { ...baseIndexStatus, phase: "syncing-meta", totalConversations: 120, indexedConversations: 120, totalChunks: 4200 },
        });
      },
    },
    subscribe: (_name, _input, observer) => {
      subObservers.push(observer);
      observer.event(migratingStatus);
      return () => {
        const idx = subObservers.indexOf(observer);
        if (idx >= 0) subObservers.splice(idx, 1);
      };
    },
  });

  const screenStore = createSearchSessionStore(() => 9_000_000);
  const screen = await mount(
    t,
    React.createElement(FullSearchScreen, {
      theme,
      host: { id: "srv-preview", label: "Preview" },
      layout: { compact: false, platform: "web" },
      params: {},
      navigation: { openAgent: () => {}, openWorkspace: () => {}, openSettings: () => {}, openScreen: () => {} },
      sessionStore: screenStore,
    } as never),
  );
  // Submit a deferred content query while migration is active
  await act(async () => {
    screen.root.findByProps({ testID: "full-search-input" }).props.onChangeText("tool:needle");
  });
  await act(async () => {
    screen.root.findByProps({ testID: "full-search-input" }).props.onSubmitEditing();
  });
  const screenTexts = screen.root.findAllByType("Text" as never).map((n) => String(n.props.children ?? ""));
  assert.ok(screenTexts.some((txt) => txt.includes("正在升级本地索引 45%（暂仅检索元数据）")));
  const callsBeforeDone = searchCalls;

  // Migration completes -> transitions directly to syncing-meta (no migrationProgress), then fails with error (never reaches idle!)
  migrationFinished = true;
  await act(async () => {
    for (const obs of [...subObservers]) {
      obs.event({
        ...baseIndexStatus,
        phase: "syncing-meta",
        totalConversations: 120,
        indexedConversations: 120,
        totalChunks: 4200,
      });
    }
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 220));
  });
  await act(async () => {
    for (const obs of [...subObservers]) {
      obs.event({
        ...baseIndexStatus,
        phase: "error",
        totalConversations: 120,
        indexedConversations: 120,
        totalChunks: 4200,
        error: "upstream list failed",
      });
    }
  });
  assert.ok(searchCalls > callsBeforeDone, "deferred query must refresh immediately when migration finishes even if syncing-meta later errors");
  assert.ok(screen.root.findByProps({ testID: "full-search-result-ag-migrated" }));

  // FullSearchSettings live subscription: migrating -> completed -> error
  const settings = await mount(
    t,
    React.createElement(FullSearchSettings, {
      theme,
      host: { id: "srv-preview", label: "Preview" },
      layout: { compact: false, platform: "web" },
    }),
  );
  const migratingJson = JSON.stringify(settings.toJSON());
  assert.ok(migratingJson.includes("正在后台升级索引结构（45%）"));
  assert.ok(migratingJson.includes("已存分片 4200"));

  await act(async () => {
    for (const obs of [...subObservers]) {
      obs.event({
        ...baseIndexStatus,
        phase: "idle",
        totalConversations: 120,
        indexedConversations: 120,
        totalChunks: 8400,
        lastSyncedAt: "2026-12-21T05:00:00.000Z",
      });
    }
  });
  const idleJson = JSON.stringify(settings.toJSON());
  assert.equal(idleJson.includes("正在后台升级索引结构"), false);
  assert.ok(idleJson.includes("分片 8400"));

  await act(async () => {
    for (const obs of [...subObservers]) {
      obs.event({
        ...baseIndexStatus,
        phase: "error",
        totalConversations: 120,
        indexedConversations: 120,
        totalChunks: 8400,
        error: "磁盘已满",
        migrationProgress: 0.7,
      });
    }
  });
  const errorJson = JSON.stringify(settings.toJSON());
  assert.ok(errorJson.includes("索引更新异常：磁盘已满"));
});
