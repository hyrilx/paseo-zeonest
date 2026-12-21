import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { build } from "esbuild";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type {
  PluginClientContext,
  PluginNotificationOpenContext,
  PluginNotificationOpenHandler,
  PluginPanelParamsSchema,
  PluginScreenContribution,
  PluginScreenProps,
  PluginSidebarItemContribution,
  PluginSubscriptionHandle,
  PluginWorkspacePanelContribution,
  PluginWorkspacePanelProps,
  PluginWorkspaceRowBadgeItemContribution,
  PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import type { PluginClientStateSource, PluginSubscribe, PluginSubscriptionObserver } from "@getpaseo/plugin/client/host";
import * as rpc from "../shared/contracts";
import type { Run, RunEvent, RunsEvent } from "../shared/contracts";

const require = createRequire(import.meta.url);
const compiled = await build({
  stdin: {
    contents: `
      export { default as contribute } from "./index";
      export { BuildPanel } from "./panel.tsx";
      export { BuildScreen } from "./screen.tsx";
      export { clearWorkbenchSessions } from "./session-store";
      export { resolveScopeBadge, resolveGlobalSidebarBadge, SUCCESS_BADGE_TTL_MS } from "./status-store";
      export { PluginRpcProvider, PluginClientStateProvider } from "@getpaseo/plugin/client/host";
    `,
    resolveDir: new URL("../client", import.meta.url).pathname,
    loader: "tsx",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  external: ["react", "react/jsx-runtime", "zod"],
  plugins: [
    {
      name: "rn-ui-stub",
      setup(builder) {
        builder.onResolve({ filter: /^(react-native|@getpaseo\/plugin\/client\/ui)$/ }, (args) => ({
          path: args.path,
          namespace: "rn-stub",
        }));
        builder.onLoad({ filter: /.*/, namespace: "rn-stub" }, (args) => {
          if (args.path === "react-native") {
            return {
              loader: "js",
              contents: `
                import React from "react";
                const component = (name) => React.forwardRef((props, ref) => React.createElement(name, { ...props, ref }, props.children));
                export const View = component("View");
                export const Text = component("Text");
                export const Pressable = component("Pressable");
                export const TextInput = component("TextInput");
                export const Platform = { OS: "ios" };
                export const StyleSheet = { create: (s) => s, absoluteFillObject: {} };
                export const PanResponder = { create: () => ({ panHandlers: {} }) };
              `,
            };
          }
          return {
            loader: "js",
            contents: `
              import React from "react";
              const component = (name) => React.forwardRef((props, ref) => React.createElement(name, { ...props, ref }, props.children));
              export const Icon = component("Icon");
              export const Loading = component("Loading");
              const ModalBase = component("Modal");
              ModalBase.Content = component("ModalContent");
              export const Modal = ModalBase;
              export const ScrollView = component("ScrollView");
              export const SidebarRow = component("SidebarRow");
              export const WorkspaceRowBadge = component("WorkspaceRowBadge");
              export const TextInput = component("TextInput");
              export const copyText = async () => {};
              export const useToast = () => ({ show() {}, error() {} });
            `,
          };
        });
      },
    },
  ],
});

const loaded = {
  exports: {} as {
    contribute(client: PluginClientContext): () => void;
    BuildPanel: React.ComponentType<PluginWorkspacePanelProps>;
    BuildScreen: React.ComponentType<PluginScreenProps>;
    clearWorkbenchSessions(): void;
    resolveScopeBadge: typeof import("../client/status-store").resolveScopeBadge;
    resolveGlobalSidebarBadge: typeof import("../client/status-store").resolveGlobalSidebarBadge;
    SUCCESS_BADGE_TTL_MS: number;
    PluginRpcProvider: React.ComponentType<{
      children: React.ReactNode;
      invoke(method: string, input: unknown): Promise<unknown>;
      subscribe: PluginSubscribe;
    }>;
    PluginClientStateProvider: React.ComponentType<{
      children: React.ReactNode;
      source: PluginClientStateSource;
    }>;
  },
};
new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, loaded, loaded.exports);
const {
  contribute,
  BuildPanel,
  BuildScreen,
  clearWorkbenchSessions,
  resolveScopeBadge,
  resolveGlobalSidebarBadge,
  SUCCESS_BADGE_TTL_MS,
  PluginRpcProvider,
  PluginClientStateProvider,
} = loaded.exports;
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const theme: PluginWorkspacePanelProps["theme"] = {
  colors: {
    surface0: "s0",
    surface1: "s1",
    surface2: "s2",
    border: "b0",
    foreground: "fg",
    foregroundMuted: "fgm",
    accent: "ac",
    accentForeground: "acf",
    statusSuccess: "ok",
    statusWarning: "warn",
    statusDanger: "err",
  },
};

function panelProps(
  workspaceId: string,
  params: { runId?: string } = {},
  onSetTitle?: (title: string | null) => void,
): PluginWorkspacePanelProps<{ runId?: string }> {
  return {
    workspaceId,
    params,
    revision: 1,
    context: "workspace",
    host: { id: "host-1", label: "Host" },
    layout: { compact: false, platform: "web" },
    theme,
    openScreen() {},
    tab: {
      id: `tab-${workspaceId}`,
      setModified() {},
      setTitle(title) { onSetTitle?.(title); },
      state: undefined,
      setState() {},
    },
  };
}

function makeRun(overrides: Partial<Run> = {}): Run {
  const target = { adapter: "npm" as const, project: ".", name: "build" };
  return {
    id: overrides.id ?? randomUUID(),
    sequence: overrides.sequence ?? 1,
    status: overrides.status ?? "running",
    configuration: { target, tool: "npm-1", options: [], artifacts: ["dist/app.js"] },
    command: {
      cwd: ".",
      argv: ["npm", "run", "build"],
      source: "package.json",
      tool: { id: "npm-1", label: "npm", paths: ["/usr/bin/npm"], requirement: "npm", version: "11.0.0" },
    },
    fingerprint: "a".repeat(64),
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

type ActiveSub = {
  method: string;
  input: unknown;
  observer: PluginSubscriptionObserver;
  released: boolean;
  resolveReady(): void;
  rejectReady(error: Error): void;
  emit(event: unknown): void;
  close(error?: Error): void;
};

function createRpcHarness() {
  const invoked: Array<{ method: string; input: unknown }> = [];
  const subs: ActiveSub[] = [];

  const invoke = async (method: string, input: unknown) => {
    invoked.push({ method, input });
    if (method === rpc.discover.name) {
      return { targets: [], notices: [], configurations: [] };
    }
    if (method === rpc.artifactsList.name) {
      return [];
    }
    throw new Error(`unexpected rpc call: ${method}`);
  };

  const subscribe: PluginSubscribe = (method, input, observer) => {
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const entry: ActiveSub = {
      method,
      input,
      observer,
      released: false,
      resolveReady,
      rejectReady,
      emit(event) {
        if (!entry.released) observer.event(event);
      },
      close(error) {
        if (!entry.released) observer.closed(error);
      },
    };
    subs.push(entry);
    const release = () => {
      entry.released = true;
    };
    return Object.assign(release, {
      ready,
      release: async () => {
        entry.released = true;
      },
    }) as PluginSubscriptionHandle;
  };

  return { invoked, subs, invoke, subscribe };
}

function allText(root: ReactTestRenderer) {
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === "string" || typeof node === "number") {
      parts.push(String(node));
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node && typeof node === "object" && "children" in node) {
      const children = (node as { children?: unknown[] | null }).children;
      if (Array.isArray(children)) for (const child of children) walk(child);
    }
  };
  walk(root.toJSON());
  return JSON.stringify(parts.join(" "));
}

function findButton(root: ReactTestRenderer, label: string) {
  return root.root.findAll(
    (node) => typeof node.type === "string" && (node.type as string) === "Pressable" && node.props.accessibilityLabel === label,
  )[0];
}

function findTab(root: ReactTestRenderer, label: string) {
  return root.root.findAll(
    (node) =>
      typeof node.type === "string" &&
      (node.type as string) === "Pressable" &&
      node.props.accessibilityRole === "tab" &&
      node.findAll((child) => child.children.some((c) => c === label)).length > 0,
  )[0];
}

const defaultClientStateSource = {
  subscribe: () => () => {},
  getWorkspace: () => null,
  getAgent: () => null,
  getProject: () => null,
  getTerminal: () => null,
  getSnapshot: () => ({ workspaces: [], agents: [], projects: [], terminals: [] }),
} as unknown as PluginClientStateSource;

async function mount(t: TestContext, element: React.ReactElement) {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      <PluginClientStateProvider source={defaultClientStateSource}>
        {element}
      </PluginClientStateProvider>,
    );
  });
  t.after(async () => {
    await act(async () => {
      root.unmount();
    });
  });
  return root;
}

test("client/index.ts registers workspace panel, sidebar screen, commands, onNotificationOpen, and cleans up", async () => {
  const panels: Array<PluginWorkspacePanelContribution | PluginWorkspacePanelContribution<string, PluginPanelParamsSchema>> = [];
  const screens: PluginScreenContribution[] = [];
  const sidebarItems: PluginSidebarItemContribution[] = [];
  const handlers: PluginNotificationOpenHandler[] = [];
  const removed: string[] = [];
  const layoutOpens: Array<{ workspaceId: string; target: unknown; options: unknown }> = [];
  const workspaceNavs: Array<{ workspaceId: string }> = [];
  const screenOpens: Array<{ screenId: string; params?: Record<string, string> }> = [];
  let layoutShouldThrow = false;

  const badges: PluginWorkspaceRowBadgeItemContribution[] = [];
  const statusSubs: Array<{ closed: boolean; onEvent: (event: rpc.StatusEvent) => void }> = [];
  const client = {
    subscribe(contract: { name: string }, _input: unknown, onEvent: (event: rpc.StatusEvent) => void) {
      assert.equal(contract.name, rpc.watchStatus.name);
      const sub = { closed: false, onEvent };
      statusSubs.push(sub);
      const close = () => {
        if (sub.closed) return;
        sub.closed = true;
        removed.push("status-sub");
      };
      return Object.assign(close, { ready: Promise.resolve(), release: async () => close() });
    },
    addWorkspacePanel(contribution: PluginWorkspacePanelContribution | PluginWorkspacePanelContribution<string, PluginPanelParamsSchema>) {
      panels.push(contribution);
      return () => {
        removed.push("panel");
      };
    },
    addScreen(contribution: PluginScreenContribution) {
      screens.push(contribution);
      return () => {
        removed.push("screen");
      };
    },
    addSidebarHeaderItem(contribution: PluginSidebarItemContribution) {
      sidebarItems.push(contribution);
      return () => {
        removed.push("sidebar");
      };
    },
    addWorkspaceRowBadgeItem(contribution: PluginWorkspaceRowBadgeItemContribution) {
      badges.push(contribution);
      return () => {
        removed.push("workspace-row-badge");
      };
    },
    addCommandCenterItem(contribution: { id: string }) {
      return () => {
        removed.push(`command:${contribution.id}`);
      };
    },
    onNotificationOpen(handler: PluginNotificationOpenHandler) {
      handlers.push(handler);
      return () => {
        removed.push("notification");
      };
    },
    workspaceLayout(workspaceId: string) {
      return {
        open(target: unknown, options: unknown) {
          if (layoutShouldThrow) throw new Error("workspace unavailable");
          layoutOpens.push({ workspaceId, target, options });
          return { tabId: "tab-1", paneId: "pane-1" };
        },
      };
    },
  } as unknown as PluginClientContext;

  const stop = contribute(client);
  assert.equal(panels.length, 1);
  assert.equal(panels[0]?.id, "build-workbench");
  assert.ok(panels[0]?.params, "build-workbench panel must declare Zod params schema");
  assert.equal(panels[0]?.params?.safeParse({}).success, true, "params schema must accept {} for parameterless launchers");
  assert.equal(screens.length, 1);
  assert.equal(screens[0]?.id, "build-workbench-screen");
  assert.equal(sidebarItems.length, 1);
  assert.equal(sidebarItems[0]?.id, "build-workbench-sidebar");
  assert.equal(badges.length, 1);
  assert.equal(badges[0]?.id, "build-workbench-status");
  assert.equal(statusSubs.length, 1);
  assert.equal(handlers.length, 1);

  const runId = randomUUID();
  const makeContext = (data: Record<string, unknown> | undefined): PluginNotificationOpenContext =>
    ({
      event: { type: "opened", notificationId: "n-1", data },
      openScreen(input: { screenId: string; params?: Record<string, string> }) {
        screenOpens.push(input);
      },
      navigation: {
        openAgent() {},
        openWorkspace(input: { workspaceId: string }) {
          workspaceNavs.push(input);
        },
      },
    }) as unknown as PluginNotificationOpenContext;

  // Unrelated notifications are ignored.
  await handlers[0]!(makeContext(undefined));
  await handlers[0]!(makeContext({ kind: "other-feature", workspaceId: "ws-1", runId }));
  await handlers[0]!(makeContext({ kind: rpc.NOTIFICATION_KIND, workspaceId: "ws-1", runId: "not-a-uuid" }));
  assert.deepEqual(layoutOpens, []);
  assert.deepEqual(workspaceNavs, []);
  assert.deepEqual(screenOpens, []);

  // Matching workspace notification opens panel with params.runId and workspace.
  await handlers[0]!(makeContext({ kind: rpc.NOTIFICATION_KIND, workspaceId: "ws-1", runId }));
  assert.deepEqual(layoutOpens, [
    { workspaceId: "ws-1", target: { panelId: "build-workbench", params: { runId } }, options: { intent: "reveal" } },
  ]);
  assert.deepEqual(workspaceNavs, [{ workspaceId: "ws-1" }]);

  // Matching directory notification opens sidebar screen with params.directory & params.runId.
  await handlers[0]!(makeContext({ kind: rpc.NOTIFICATION_KIND, directory: "/tmp/app", runId }));
  assert.deepEqual(screenOpens, [
    { screenId: "build-workbench-screen", params: { directory: "/tmp/app", runId } },
  ]);

  // Layout error still falls through to navigation.openWorkspace.
  layoutShouldThrow = true;
  await handlers[0]!(makeContext({ kind: rpc.NOTIFICATION_KIND, workspaceId: "ws-2", runId }));
  assert.deepEqual(workspaceNavs, [{ workspaceId: "ws-1" }, { workspaceId: "ws-2" }]);

  // Cleanup runs in reverse order, is idempotent, and blocks post-cleanup events.
  stop();
  stop();
  assert.deepEqual(removed, [
    "notification",
    "command:build-workbench-open-screen",
    "command:build-workbench-open",
    "workspace-row-badge",
    "sidebar",
    "screen",
    "panel",
    "status-sub",
  ]);
  layoutShouldThrow = false;
  await handlers[0]!(makeContext({ kind: rpc.NOTIFICATION_KIND, workspaceId: "ws-3", runId }));
  assert.equal(layoutOpens.length, 1);
  assert.equal(workspaceNavs.length, 2);

  // Partial registration failure rolls back previously registered contributions.
  removed.length = 0;
  assert.throws(() =>
    contribute({
      ...client,
      onNotificationOpen() {
        throw new Error("notification registration failed");
      },
    } as unknown as PluginClientContext),
  );
  assert.deepEqual(removed, [
    "command:build-workbench-open-screen",
    "command:build-workbench-open",
    "workspace-row-badge",
    "sidebar",
    "screen",
    "panel",
    "status-sub",
  ]);
});

test("BuildPanel and RunDock use useSubscription for real-time runs, incremental logs, state badges, reconnect, and resets", async (t) => {
  clearWorkbenchSessions();
  t.after(() => clearWorkbenchSessions());
  const harness = createRpcHarness();
  const run1 = makeRun({ sequence: 1, status: "running" });
  const run2 = makeRun({ sequence: 2, status: "failed", endedAt: 1_700_000_005_000, result: "退出码 2" });

  // Simulate notification open delivering params.runId to BuildPanel via workspaceLayout.open.
  let notificationHandler!: PluginNotificationOpenHandler;
  let openedParams: { runId?: string } = {};
  const titles: Array<string | null> = [];
  const stopClient = contribute({
    addWorkspacePanel: () => () => {},
    addScreen: () => () => {},
    addSidebarHeaderItem: () => () => {},
    addCommandCenterItem: () => () => {},
    onNotificationOpen: (handler: PluginNotificationOpenHandler) => {
      notificationHandler = handler;
      return () => {};
    },
    workspaceLayout: () => ({
      open: (target: { params?: { runId?: string } }) => {
        openedParams = target.params ?? {};
        return { tabId: "t", paneId: "p" };
      },
    }),
  } as unknown as PluginClientContext);
  t.after(() => stopClient());

  await notificationHandler({
    event: { type: "opened", notificationId: "n-1", data: { kind: rpc.NOTIFICATION_KIND, workspaceId: "ws-a", runId: run1.id } },
    navigation: { openAgent() {}, openWorkspace() {} },
  } as unknown as PluginNotificationOpenContext);
  assert.deepEqual(openedParams, { runId: run1.id });

  const root = await mount(
    t,
    <PluginRpcProvider invoke={harness.invoke} subscribe={harness.subscribe}>
      <BuildPanel {...panelProps("ws-a", openedParams, (title) => titles.push(title))} />
    </PluginRpcProvider>,
  );

  // Must not poll legacy unary list RPC; must open watchRuns in connecting state.
  assert.ok(!harness.invoked.some((c) => c.method === "zeonest.build-workbench.list"), "must not poll legacy list RPC");
  assert.equal(harness.subs.length, 1);
  assert.equal(harness.subs[0]?.method, rpc.watchRuns.name);
  assert.deepEqual(harness.subs[0]?.input, { workspaceId: "ws-a" });
  assert.match(allText(root), /连接中/u);

  // Transition watchRuns to live and push snapshot containing run1 & run2.
  await act(async () => {
    harness.subs[0]!.resolveReady();
    harness.subs[0]!.emit({ kind: "snapshot", runs: [run2, run1] } satisfies RunsEvent);
  });
  assert.match(allText(root), /实时/u);
  assert.equal(titles.at(-1), "工作台：构建中");

  // Notification focus should have selected run1 and subscribed to watchRun(ws-a, run1.id).
  const runSub1 = harness.subs.find((s) => s.method === rpc.watchRun.name);
  assert.ok(runSub1, "focused run must open watchRun subscription");
  assert.deepEqual(runSub1.input, { workspaceId: "ws-a", id: run1.id });

  // Stream initial snapshot, incremental append (including duplicate cursor guard), and final terminal state + close.
  await act(async () => {
    runSub1.resolveReady();
    runSub1.emit({
      kind: "snapshot",
      run: run1,
      rows: [{ cursor: 1, stream: "stdout", text: "hello " }],
      cursor: 1,
      truncated: false,
      artifacts: [],
      artifactsLimited: false,
    } satisfies RunEvent);
  });
  assert.match(allText(root), /hello /u);

  await act(async () => {
    runSub1.emit({
      kind: "append",
      rows: [
        { cursor: 1, stream: "stdout", text: "dup-ignored" },
        { cursor: 2, stream: "stdout", text: "world\n" },
        { cursor: 3, stream: "stderr", text: "note\n" },
      ],
      cursor: 3,
      truncated: false,
    } satisfies RunEvent);
  });
  assert.match(allText(root), /hello world\\n/u);
  assert.doesNotMatch(allText(root), /dup-ignored/u);

  const run1Done: Run = { ...run1, status: "success", endedAt: 1_700_000_002_000, result: "退出码 0" };
  await act(async () => {
    runSub1.emit({
      kind: "state",
      run: run1Done,
      artifacts: [{ path: "dist/app.js", state: "new" }],
      artifactsLimited: false,
    } satisfies RunEvent);
    runSub1.close();
  });
  // Terminal close must NOT display a disconnect warning.
  assert.doesNotMatch(allText(root), /实时输出连接已关闭/u);
  assert.match(allText(root), /退出码 0/u);

  // Switch to artifacts tab in RunDock (the second "产物" tab; first is the left nav tab).
  await act(async () => {
    const artifactTabs = root.root.findAll(
      (node) =>
        typeof node.type === "string" &&
        (node.type as string) === "Pressable" &&
        node.props.accessibilityRole === "tab" &&
        node.findAll((child) => child.children.some((c) => c === "产物")).length > 0,
    );
    artifactTabs.at(-1)!.props.onPress();
  });
  assert.match(allText(root), /dist\/app\.js/u);

  // Switch back to output tab and test watchRuns error + manual reconnect recovery.
  await act(async () => {
    findTab(root, "输出")!.props.onPress();
    harness.subs[0]!.close(new Error("daemon disconnected"));
  });
  assert.match(allText(root), /实时记录连接失败/u);
  assert.match(allText(root), /daemon disconnected/u);

  await act(async () => {
    findButton(root, "重新连接")!.props.onPress();
  });
  const runsSub2 = harness.subs.filter((s) => s.method === rpc.watchRuns.name).at(-1)!;
  assert.notEqual(runsSub2, harness.subs[0]);
  await act(async () => {
    runsSub2.resolveReady();
    runsSub2.emit({ kind: "snapshot", runs: [run2, run1Done] } satisfies RunsEvent);
  });
  assert.doesNotMatch(allText(root), /daemon disconnected/u);

  // Test unexpected close on an active run shows warning and reconnects cleanly.
  const liveRun = makeRun({ sequence: 3, status: "running" });
  await act(async () => {
    runsSub2.emit({ kind: "snapshot", runs: [liveRun, run2, run1Done] } satisfies RunsEvent);
  });
  await act(async () => {
    await notificationHandler({
      event: { type: "opened", notificationId: "n-2", data: { kind: rpc.NOTIFICATION_KIND, workspaceId: "ws-a", runId: liveRun.id } },
      navigation: { openAgent() {}, openWorkspace() {} },
    } as unknown as PluginNotificationOpenContext);
  });
  assert.deepEqual(openedParams, { runId: liveRun.id });
  await act(async () => {
    root.update(
      <PluginClientStateProvider source={defaultClientStateSource}>
        <PluginRpcProvider invoke={harness.invoke} subscribe={harness.subscribe}>
          <BuildPanel {...panelProps("ws-a", openedParams, (title) => titles.push(title))} revision={2} />
        </PluginRpcProvider>
      </PluginClientStateProvider>,
    );
  });
  const liveSub = harness.subs.filter((s) => s.method === rpc.watchRun.name).at(-1)!;
  assert.deepEqual(liveSub.input, { workspaceId: "ws-a", id: liveRun.id });
  assert.equal(runSub1.released, true, "previous run subscription must be released on run switch");
  assert.doesNotMatch(allText(root), /hello world/u, "switching runs must reset old output");

  await act(async () => {
    liveSub.resolveReady();
    liveSub.close();
  });
  assert.match(allText(root), /实时输出连接已关闭/u);
  await act(async () => {
    findButton(root, "重新连接")!.props.onPress();
  });
  const liveSubReconnected = harness.subs.filter((s) => s.method === rpc.watchRun.name).at(-1)!;
  assert.notEqual(liveSubReconnected, liveSub);

  // Switching workspaceId must release old subscriptions, reset runs, and open ws-b subscription.
  await act(async () => {
    root.update(
      <PluginClientStateProvider source={defaultClientStateSource}>
        <PluginRpcProvider invoke={harness.invoke} subscribe={harness.subscribe}>
          <BuildPanel {...panelProps("ws-b")} />
        </PluginRpcProvider>
      </PluginClientStateProvider>,
    );
  });
  assert.equal(runsSub2.released, true, "old workspace watchRuns must be released");
  assert.equal(liveSubReconnected.released, true, "old workspace watchRun must be released");
  const wsBSub = harness.subs.filter((s) => s.method === rpc.watchRuns.name).at(-1)!;
  assert.deepEqual(wsBSub.input, { workspaceId: "ws-b" });
  assert.match(allText(root), /正在连接运行记录/u);
  assert.ok(!harness.invoked.some((c) => c.method === "zeonest.build-workbench.detail"), "must not poll legacy detail RPC");
});

test("BuildPanel avoids transient warning flashes on target switch/refresh, keeps single toolchain entry, and hides empty common options for npm", async (t) => {
  const npmTarget: rpc.Target = {
    adapter: "npm",
    project: ".",
    name: "build",
    source: "package.json",
    outputs: ["dist"],
  };
  const cargoTarget: rpc.Target = {
    adapter: "cargo",
    project: "cli",
    name: "my-cli",
    source: "cli/Cargo.toml",
    outputs: [],
    supportsClean: true,
  };
  let resolveTools!: (value: unknown) => void;
  const subs: ActiveSub[] = [];

  const invoke = async (method: string, input: unknown) => {
    if (method === rpc.discover.name) {
      return { targets: [npmTarget, cargoTarget], notices: [], configurations: [] };
    }
    if (method === rpc.artifactsList.name) {
      return [];
    }
    if (method === rpc.tools.name) {
      const target = (input as { target: rpc.TargetKey }).target;
      if (target.adapter === "cargo") {
        return new Promise((resolve) => {
          resolveTools = resolve;
        });
      }
      return {
        candidates: [{ id: "npm-1", label: "npm", paths: ["/usr/bin/npm"], requirement: "npm", version: "11.0.0" }],
        requirement: "npm",
        issues: [],
        selected: "npm-1",
      };
    }
    if (method === rpc.preview.name) {
      return {
        kind: "ready",
        command: {
          cwd: ".",
          argv: ["npm", "run", "build"],
          source: "package.json",
          tool: { id: "npm-1", label: "npm", paths: ["/usr/bin/npm"], requirement: "npm", version: "11.0.0" },
        },
        fingerprint: "b".repeat(64),
      };
    }
    throw new Error(`unexpected rpc call: ${method}`);
  };

  const subscribe: PluginSubscribe = (method, input, observer) => {
    const entry: ActiveSub = {
      method,
      input,
      observer,
      released: false,
      resolveReady() {},
      rejectReady() {},
      emit(event) { if (!entry.released) observer.event(event); },
      close(error) { if (!entry.released) observer.closed(error); },
    };
    subs.push(entry);
    const release = () => { entry.released = true; };
    return Object.assign(release, { ready: Promise.resolve(), release: async () => { entry.released = true; } }) as PluginSubscriptionHandle;
  };

  const root = await mount(
    t,
    <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
      <BuildPanel {...panelProps("ws-ui")} />
    </PluginRpcProvider>,
  );

  // Flush microtasks for initial discover + tools
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  const initialText = allText(root);
  // Single toolchain entry: top toolbar pill exists, NO duplicate action-bar "工具链" button
  assert.ok(findButton(root, "管理工作区工具链"), "top toolbar toolchain pill must exist");
  assert.equal(findButton(root, "工具链"), undefined, "must not render duplicate 工具链 button in action bar");
  // npm/pnpm must not show --mode staging or any option picker entry
  assert.doesNotMatch(initialText, /--mode staging/u);
  assert.equal(findButton(root, "常用选项"), undefined, "must not show redundant 常用选项 button");
  assert.equal(findButton(root, "更多 (+2)"), undefined, "npm target with no universal options must not show 更多 chip");

  // Switch to Cargo target whose rpc.tools is still pending — must NOT flash warning banner!
  const cargoChoice = findButton(root, "my-cli");
  assert.ok(cargoChoice, "cargo target choice must exist");
  await act(async () => {
    cargoChoice.props.onPress();
    await Promise.resolve();
  });

  const pendingText = allText(root);
  assert.doesNotMatch(pendingText, /当前不可执行/u, "switching targets must not flash 当前不可执行 banner");
  assert.doesNotMatch(pendingText, /正在查找工具链/u, "switching targets must not flash 正在查找工具链 banner");

  // Resolve Cargo tools and verify clean transition (4 quick chips + single 更多 (+2) overflow chip, no duplicate 常用选项 button)
  await act(async () => {
    resolveTools({
      candidates: [{ id: "cargo-1", label: "Cargo", paths: ["/usr/bin/cargo"], requirement: "Cargo", version: "1.85.0" }],
      requirement: "Cargo",
      issues: [],
      selected: "cargo-1",
    });
    await Promise.resolve();
  });
  assert.equal(findButton(root, "常用选项"), undefined, "must not duplicate 常用选项 button beside input");
  assert.ok(findButton(root, "更多 (+2)"), "cargo target with >4 options must expose inline 更多 (+2) chip");
  assert.equal(findButton(root, "工具链"), undefined, "cargo target must not duplicate 工具链 button");
});

test("ToolchainModal preserves failed check status across refresh and replaces 版本待检查 with 检查失败", async (t) => {
  const pnpmTarget: rpc.Target = {
    adapter: "pnpm",
    project: ".",
    name: "build",
    source: "package.json",
    outputs: ["dist"],
  };
  let storedCheckError: string | undefined;
  let toolsCalls = 0;

  const invoke = async (method: string) => {
    if (method === rpc.discover.name) return { targets: [pnpmTarget], notices: [], configurations: [] };
    if (method === rpc.artifactsList.name) return [];
    if (method === rpc.tools.name) {
      toolsCalls++;
      return {
        candidates: [{
          id: "pnpm-bad",
          label: "pnpm · /node → /pnpm",
          paths: ["/node", "/pnpm"],
          requirement: "Node · pnpm 11.3.0",
          checkError: storedCheckError,
        }],
        requirement: "Node · pnpm 11.3.0",
        issues: [],
        selected: "pnpm-bad",
      };
    }
    if (method === rpc.verify.name) {
      storedCheckError = "版本不符合要求或声明无法验证：pnpm 12.26.0；需要 pnpm 11.3.0";
      throw new Error(`Request failed: ${storedCheckError}\nrequestType=plugin.rpc.invoke.request code=handler_error`);
    }
    if (method === rpc.preview.name) {
      return {
        kind: "ready",
        command: {
          cwd: ".",
          argv: ["pnpm", "run", "build"],
          source: "package.json",
          tool: { id: "pnpm-bad", label: "pnpm", paths: ["/pnpm"], requirement: "pnpm" },
        },
        fingerprint: "c".repeat(64),
      };
    }
    throw new Error(`unexpected rpc call: ${method}`);
  };

  const subscribe: PluginSubscribe = (_method, _input, _observer) => {
    const release = () => {};
    return Object.assign(release, { ready: Promise.resolve(), release: async () => {} }) as PluginSubscriptionHandle;
  };

  const root = await mount(
    t,
    <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
      <BuildPanel {...panelProps("ws-tool-fail")} />
    </PluginRpcProvider>,
  );

  // Let initial discover + tools + auto-verify failure + reloadTools settle
  for (let i = 0; i < 6; i++) {
    await act(async () => { await Promise.resolve(); });
  }

  // Open Toolchain Modal
  await act(async () => {
    findButton(root, "管理工作区工具链")!.props.onPress();
  });

  const beforeRefresh = allText(root);
  assert.match(beforeRefresh, /工具检查失败/u);
  assert.match(beforeRefresh, /版本不符合要求或声明无法验证：pnpm 12\.26\.0/u);
  assert.doesNotMatch(beforeRefresh, /requestType=plugin\.rpc/u, "RPC transport boilerplate must be stripped");
  assert.doesNotMatch(beforeRefresh, /版本待检查/u, "failed candidate must not display 版本待检查");
  assert.match(beforeRefresh, /检查失败/u, "failed candidate must display 检查失败");

  // Click 刷新 in Toolchain Modal — error banner and candidate failure state must persist!
  const callsBeforeRefresh = toolsCalls;
  await act(async () => {
    findButton(root, "刷新")!.props.onPress();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.ok(toolsCalls > callsBeforeRefresh, "refresh must reload tools from server");

  const afterRefresh = allText(root);
  assert.match(afterRefresh, /工具检查失败/u, "error banner must stay visible after refresh");
  assert.match(afterRefresh, /版本不符合要求或声明无法验证：pnpm 12\.26\.0/u);
  assert.doesNotMatch(afterRefresh, /版本待检查/u, "failed candidate must still not revert to 版本待检查 after refresh");
});

test("BuildPanel optimizes large target lists, large log streams, hidden modal zero-mount, tool cache, splitters, and debounced tab persistence", async (t) => {
  const targets: rpc.Target[] = Array.from({ length: 135 }, (_, i) => ({
    adapter: "npm",
    project: ".",
    name: `task-${String(i).padStart(3, "0")}`,
    source: "package.json",
    outputs: ["dist"],
  }));

  const toolCalls = new Map<string, number>();
  let previewCalls = 0;
  const savedStates: unknown[] = [];
  const subs: ActiveSub[] = [];

  const invoke = async (method: string, input: unknown) => {
    if (method === rpc.discover.name) return { targets, notices: [], configurations: [] };
    if (method === rpc.artifactsList.name) return [];
    if (method === rpc.tools.name) {
      const key = rpc.targetId((input as { target: rpc.TargetKey }).target);
      toolCalls.set(key, (toolCalls.get(key) ?? 0) + 1);
      return {
        candidates: [{ id: "npm-1", label: "npm", paths: ["/usr/bin/npm"], requirement: "npm", version: "11.0.0" }],
        requirement: "npm",
        issues: [],
        selected: "npm-1",
      };
    }
    if (method === rpc.preview.name) {
      previewCalls++;
      const cfg = (input as { configuration: rpc.Configuration }).configuration;
      return {
        kind: "ready",
        command: {
          cwd: ".",
          argv: ["npm", "run", cfg.target.name],
          source: "package.json",
          tool: { id: "npm-1", label: "npm", paths: ["/usr/bin/npm"], requirement: "npm", version: "11.0.0" },
        },
        fingerprint: "d".repeat(64),
      };
    }
    throw new Error(`unexpected rpc call: ${method}`);
  };

  const subscribe: PluginSubscribe = (method, input, observer) => {
    const entry: ActiveSub = {
      method,
      input,
      observer,
      released: false,
      resolveReady() {},
      rejectReady() {},
      emit(event) { if (!entry.released) observer.event(event); },
      close(error) { if (!entry.released) observer.closed(error); },
    };
    subs.push(entry);
    const release = () => { entry.released = true; };
    return Object.assign(release, { ready: Promise.resolve(), release: async () => { entry.released = true; } }) as PluginSubscriptionHandle;
  };

  const baseProps = panelProps("ws-perf");
  const props: PluginWorkspacePanelProps<{ runId?: string }> = {
    ...baseProps,
    tab: {
      ...baseProps.tab!,
      setState(next) { savedStates.push(next); },
    },
  };

  const root = await mount(
    t,
    <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
      <BuildPanel {...props} />
    </PluginRpcProvider>,
  );

  for (let i = 0; i < 4; i++) {
    await act(async () => { await Promise.resolve(); });
  }

  // 1. Hidden ToolchainModal must not mount Modal when closed
  assert.equal(
    root.root.findAll((node) => typeof node.type === "string" && (node.type as string) === "Modal").length,
    0,
    "hidden ToolchainModal must not mount",
  );

  // 2. Both horizontal dock resizer and vertical sidebar resizer must exist on desktop
  assert.ok(
    root.root.find((node) => node.props?.accessibilityLabel === "调整构建导航栏宽度"),
    "desktop sidebar vertical resizer must be rendered",
  );
  assert.ok(
    root.root.find((node) => node.props?.accessibilityLabel === "调整运行区高度"),
    "dock horizontal resizer must be rendered",
  );

  // 3. Large target list progressive rendering (initial 100, remaining 35 hidden behind button)
  const initialText = allText(root);
  assert.match(initialText, /显示更多（还有 35 个目标）/u);
  assert.doesNotMatch(initialText, /task-134/u);
  await act(async () => {
    findButton(root, "显示更多（还有 35 个目标）")!.props.onPress();
  });
  assert.match(allText(root), /task-134/u);

  // 4. Switching A -> B -> A must reuse cached tools for A without calling rpc.tools again
  const id0 = rpc.targetId(targets[0]!);
  const id1 = rpc.targetId(targets[1]!);
  assert.equal(toolCalls.get(id0), 1);
  await act(async () => {
    findButton(root, "task-001")!.props.onPress();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(toolCalls.get(id1), 1);
  await act(async () => {
    findButton(root, "task-000")!.props.onPress();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(toolCalls.get(id0), 1, "returning to a previously inspected target must hit tools cache");

  // Let task-000's initial debounced preview settle before measuring typing isolation
  await act(async () => {
    await new Promise((r) => setTimeout(r, 220));
  });

  // 5. Typing in target search or preset name must not trigger preview RPCs
  const previewsBeforeTyping = previewCalls;
  assert.ok(previewsBeforeTyping >= 1, "initial preview must have settled");
  const searchInput = root.root.find((node) => node.props?.accessibilityLabel === "搜索任务或路径");
  const presetInput = root.root.find((node) => node.props?.accessibilityLabel === "配置名称");
  await act(async () => {
    searchInput.props.onChangeText("task-000");
    presetInput.props.onChangeText("My Fast Preset");
    await new Promise((r) => setTimeout(r, 240));
  });
  assert.equal(previewCalls, previewsBeforeTyping, "search/preset typing must not trigger rpc.preview");

  // 6. Debounced tab.setState should coalesce rapid selection changes
  await act(async () => {
    await new Promise((r) => setTimeout(r, 380));
  });
  assert.equal(savedStates.length, 1, "rapid selection switches should coalesce into one debounced tab.setState");

  // 7. Large log stream must progressively window tail lines and allow expanding earlier output
  const run = makeRun({ sequence: 1, status: "running", startedAt: Date.now() - 2000 });
  const runsSub = subs.find((s) => s.method === rpc.watchRuns.name)!;
  await act(async () => {
    runsSub.emit({ kind: "snapshot", runs: [run] } satisfies RunsEvent);
  });
  const historyBtn = root.root.find((node) =>
    typeof node.type === "string" && (node.type as string) === "Pressable" && node.findAll((c) => c.children.some((x) => typeof x === "string" && x.includes("build"))).length > 0 && node.props.accessibilityRole === "button",
  );
  assert.ok(historyBtn);
  // Select the run via notification param update to open watchRun cleanly
  await act(async () => {
    root.update(
      <PluginClientStateProvider source={defaultClientStateSource}>
        <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
          <BuildPanel {...props} params={{ runId: run.id }} revision={2} />
        </PluginRpcProvider>
      </PluginClientStateProvider>,
    );
  });
  const runSub = subs.find((s) => s.method === rpc.watchRun.name)!;
  const bigOutput = Array.from({ length: 400 }, (_, i) => `log-line-${String(i + 1).padStart(3, "0")}`).join("\n");
  await act(async () => {
    runSub.emit({
      kind: "snapshot",
      run,
      rows: [{ cursor: 1, stream: "stdout", text: bigOutput }],
      cursor: 1,
      truncated: false,
      artifacts: [],
      artifactsLimited: false,
    } satisfies RunEvent);
  });
  const windowedLogText = allText(root);
  assert.match(windowedLogText, /log-line-400/u, "tail log line must be visible immediately");
  assert.doesNotMatch(windowedLogText, /log-line-001/u, "earliest log line should be folded behind progressive button");
  assert.match(windowedLogText, /显示更早的日志/u);

  const showAllBtn = findButton(root, "显示全部");
  assert.ok(showAllBtn);
  await act(async () => {
    showAllBtn.props.onPress();
  });
  assert.match(allText(root), /log-line-001/u, "expanding earlier output must reveal initial lines");
});

test("BuildScreen supports selecting projects or system paths and restores last directory on re-entry", async (t) => {
  let savedDirectory: string | undefined;
  const discoverCalls: Array<{ workspaceId?: string; directory?: string }> = [];
  const subs: ActiveSub[] = [];

  const invoke = async (method: string, input: unknown) => {
    if (method === rpc.directoryState.name) {
      return {
        lastDirectory: savedDirectory,
        lastDirectoryValid: Boolean(savedDirectory),
        homePath: "/Users/dev",
        recentDirectories: savedDirectory ? [{ path: savedDirectory, name: savedDirectory.split("/").pop()!, exists: true }] : [],
        projects: [
          { path: "/Users/dev/project-alpha", name: "project-alpha", kind: "project", projectKind: "git", exists: true },
        ],
        preferences: {},
      } satisfies rpc.DirectoryStateResult;
    }
    if (method === rpc.selectDirectory.name) {
      const dir = (input as { directory: string }).directory;
      savedDirectory = dir;
      return {
        directory: dir,
        name: dir.split("/").pop()!,
        recentDirectories: [{ path: dir, name: dir.split("/").pop()!, exists: true }],
      } satisfies rpc.SelectDirectoryResult;
    }
    if (method === rpc.browseDirectory.name) {
      return {
        currentPath: "/Users/dev/custom-folder",
        parentPath: "/Users/dev",
        homePath: "/Users/dev",
        breadcrumbs: [
          { name: "/", path: "/" },
          { name: "Users", path: "/Users" },
          { name: "dev", path: "/Users/dev" },
          { name: "custom-folder", path: "/Users/dev/custom-folder" },
        ],
        entries: [
          { name: "mobile-app", path: "/Users/dev/custom-folder/mobile-app", hasProjectMarker: true },
        ],
        truncated: false,
      } satisfies rpc.BrowseDirectoryResult;
    }
    if (method === rpc.discover.name) {
      discoverCalls.push(input as { workspaceId?: string; directory?: string });
      return {
        targets: [{ adapter: "npm", project: ".", name: "build", source: "package.json", outputs: ["dist"] }],
        notices: [],
        configurations: [],
      };
    }
    if (method === rpc.artifactsList.name) return [];
    if (method === rpc.tools.name) {
      return {
        candidates: [{ id: "npm-1", label: "npm", paths: ["/usr/bin/npm"], requirement: "npm", version: "11.0.0" }],
        requirement: "npm",
        issues: [],
        selected: "npm-1",
      };
    }
    if (method === rpc.preview.name) {
      return {
        kind: "ready",
        command: {
          cwd: ".",
          argv: ["npm", "run", "build"],
          source: "package.json",
          tool: { id: "npm-1", label: "npm", paths: ["/usr/bin/npm"], requirement: "npm", version: "11.0.0" },
        },
        fingerprint: "e".repeat(64),
      };
    }
    throw new Error(`unexpected rpc call: ${method}`);
  };

  const subscribe: PluginSubscribe = (method, input, observer) => {
    const entry: ActiveSub = {
      method,
      input,
      observer,
      released: false,
      resolveReady() {},
      rejectReady() {},
      emit(event) { if (!entry.released) observer.event(event); },
      close(error) { if (!entry.released) observer.closed(error); },
    };
    subs.push(entry);
    const release = () => { entry.released = true; };
    return Object.assign(release, { ready: Promise.resolve(), release: async () => { entry.released = true; } }) as PluginSubscriptionHandle;
  };

  const screenProps: PluginScreenProps = {
    host: { id: "host-build-screen-1", label: "Local" },
    layout: { compact: false, platform: "web" },
    theme,
    params: {},
    openScreen() {},
  };

  // First visit: no saved directory -> landing card shows project-alpha and Browse button
  const firstMount = await mount(
    t,
    <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
      <BuildScreen {...screenProps} />
    </PluginRpcProvider>,
  );
  for (let i = 0; i < 4; i++) {
    await act(async () => { await Promise.resolve(); });
  }
  const landingText = allText(firstMount);
  assert.match(landingText, /project-alpha/u);
  assert.match(landingText, /浏览系统路径/u);

  // Open picker on system browse tab and select a system directory
  const browseBtn = findButton(firstMount, "浏览系统路径");
  assert.ok(browseBtn);
  await act(async () => {
    browseBtn.props.onPress();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.match(allText(firstMount), /mobile-app/u);

  const pickCurrentBtn = findButton(firstMount, "选择当前目录");
  assert.ok(pickCurrentBtn);
  await act(async () => {
    pickCurrentBtn.props.onPress();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  assert.equal(savedDirectory, "/Users/dev/custom-folder");
  assert.ok(discoverCalls.some((c) => c.directory === "/Users/dev/custom-folder" && !c.workspaceId));
  assert.ok(subs.some((s) => s.method === rpc.watchRuns.name && (s.input as { directory?: string }).directory === "/Users/dev/custom-folder"));
  assert.match(allText(firstMount), /custom-folder/u);

  // Re-entering on a fresh host id with persisted lastDirectory restores directly into workbench
  const secondMount = await mount(
    t,
    <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
      <BuildScreen {...screenProps} host={{ id: "host-build-screen-2", label: "Local" }} />
    </PluginRpcProvider>,
  );
  for (let i = 0; i < 4; i++) {
    await act(async () => { await Promise.resolve(); });
  }
  assert.match(allText(secondMount), /custom-folder/u);
  assert.ok(discoverCalls.filter((c) => c.directory === "/Users/dev/custom-folder").length >= 2);
});

test("BuildPanel and BuildScreen preserve full session state on unmount/remount without Loading flash and persist lightweight preferences", async (t) => {
  clearWorkbenchSessions();
  t.after(() => clearWorkbenchSessions());

  const targetA: rpc.Target = { adapter: "cargo", project: ".", name: "server", source: "Cargo.toml", outputs: ["target/debug/server"], supportsClean: true };
  const targetB: rpc.Target = { adapter: "npm", project: "web", name: "build", source: "web/package.json", outputs: ["web/dist"] };
  const run1 = makeRun({ sequence: 7, status: "success", endedAt: 1_700_000_010_000, result: "退出码 0" });
  const savedTabStates: unknown[] = [];
  const savedScreenPrefs: Array<{ directory: string; preferences: rpc.UiPreferences }> = [];
  let holdDiscoverResolve: (() => void) | undefined;

  const subs: ActiveSub[] = [];
  const invoke = async (method: string, input: unknown) => {
    if (method === rpc.discover.name) {
      if (holdDiscoverResolve) {
        await new Promise<void>((resolve) => {
          const prev = holdDiscoverResolve!;
          holdDiscoverResolve = () => { prev(); resolve(); };
        });
      }
      return { targets: [targetA, targetB], notices: [], configurations: [] };
    }
    if (method === rpc.artifactsList.name) return [];
    if (method === rpc.tools.name) {
      return {
        candidates: [{ id: "cargo-1", label: "Cargo", paths: ["/usr/bin/cargo"], requirement: "cargo", version: "1.82.0" }],
        requirement: "cargo",
        issues: [],
        selected: "cargo-1",
      };
    }
    if (method === rpc.preview.name) {
      return {
        kind: "ready",
        command: {
          cwd: ".",
          argv: ["cargo", "build"],
          source: "Cargo.toml",
          tool: { id: "cargo-1", label: "Cargo", paths: ["/usr/bin/cargo"], requirement: "cargo", version: "1.82.0" },
        },
        fingerprint: "f".repeat(64),
      };
    }
    if (method === rpc.directoryState.name) {
      return {
        lastDirectory: "/Users/dev/cached-proj",
        lastDirectoryValid: true,
        homePath: "/Users/dev",
        recentDirectories: [{ path: "/Users/dev/cached-proj", name: "cached-proj", exists: true }],
        projects: [],
        preferences: {},
      } satisfies rpc.DirectoryStateResult;
    }
    if (method === rpc.saveScreenPrefs.name) {
      const payload = input as { directory: string; preferences: rpc.UiPreferences };
      savedScreenPrefs.push(payload);
      return payload satisfies rpc.SaveScreenPrefsResult;
    }
    throw new Error(`unexpected rpc: ${method}`);
  };
  const subscribe: PluginSubscribe = (method, input, observer) => {
    const entry: ActiveSub = {
      method,
      input,
      observer,
      released: false,
      resolveReady() {},
      rejectReady() {},
      emit(event) { if (!entry.released) observer.event(event); },
      close(error) { if (!entry.released) observer.closed(error); },
    };
    subs.push(entry);
    const release = () => { entry.released = true; };
    return Object.assign(release, { ready: Promise.resolve(), release: async () => { entry.released = true; } }) as PluginSubscriptionHandle;
  };

  const tab = {
    id: "tab-reentry",
    setModified() {},
    setTitle() {},
    state: undefined as unknown,
    setState(next: unknown) {
      savedTabStates.push(next);
      tab.state = next;
    },
  };

  const first = create(
    <PluginClientStateProvider source={defaultClientStateSource}>
      <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
        <BuildPanel {...panelProps("ws-reentry")} tab={tab} />
      </PluginRpcProvider>
    </PluginClientStateProvider>,
  );
  for (let i = 0; i < 6; i++) {
    await act(async () => { await Promise.resolve(); });
  }

  // Emit runs & run log snapshot, edit draft options, switch nav tab, and select run1
  const runsSub = subs.find((s) => s.method === rpc.watchRuns.name)!;
  await act(async () => {
    runsSub.emit({ kind: "snapshot", runs: [run1] } satisfies RunsEvent);
  });
  const runRowBtn = first.root.findAll(
    (node) => typeof node.type === "string" && (node.type as string) === "Pressable" &&
      node.findAll((c) => c.children.some((t) => t === "build")).length > 0,
  ).at(-1);
  assert.ok(runRowBtn);
  await act(async () => {
    runRowBtn.props.onPress();
    await Promise.resolve();
  });
  const runSub = subs.find((s) => s.method === rpc.watchRun.name)!;
  await act(async () => {
    runSub.emit({
      kind: "snapshot",
      run: run1,
      rows: [{ cursor: 1, stream: "stdout", text: "CACHED-OUTPUT-LINE-42\n" }],
      cursor: 1,
      truncated: false,
      artifacts: [],
      artifactsLimited: false,
    } satisfies RunEvent);
  });
  // Type custom draft options & switch nav to "产物"
  const optionsInput = first.root.findAll((n) => (n.type as string) === "TextInput" && n.props.placeholder === "留空使用项目默认值")[0];
  assert.ok(optionsInput);
  await act(async () => {
    optionsInput.props.onChangeText("--release --jobs 4");
  });
  // Open toolchain modal before leaving -> must NOT remain open after re-entry
  const toolPill = first.root.findAll((n) => (n.type as string) === "Pressable" && n.props.accessibilityLabel === "管理工作区工具链")[0];
  assert.ok(toolPill);
  await act(async () => { toolPill.props.onPress(); });
  assert.ok(first.root.findAll((n) => (n.type as string) === "Modal").length > 0);

  // Switch left nav tab to "产物" and wait for debounced tab.setState
  await act(async () => { findTab(first, "产物")!.props.onPress(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
  assert.ok(savedTabStates.length > 0, "tab.setState must persist lightweight UI preferences");
  const lastTabSaved = savedTabStates.at(-1) as Record<string, unknown>;
  assert.equal(lastTabSaved.nav, "artifacts");
  assert.equal(lastTabSaved.runId, run1.id);
  assert.equal("options" in lastTabSaved, false, "uncommitted draft options must not be persisted to tab.setState");

  // Unmount panel, then hold background discover pending to prove remount hydrates immediately with zero Loading!
  await act(async () => { first.unmount(); });
  holdDiscoverResolve = () => {};
  const second = await mount(
    t,
    <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
      <BuildPanel {...panelProps("ws-reentry")} tab={tab} />
    </PluginRpcProvider>,
  );
  // Immediately after remount (even while background discover is still in-flight):
  assert.equal(second.root.findAll((n) => (n.type as string) === "Loading").length, 0, "remount must NOT flash Loading");
  assert.equal(second.root.findAll((n) => (n.type as string) === "Modal").length, 0, "blocking modals must stay closed on remount");
  const secondText = allText(second);
  assert.match(secondText, /CACHED-OUTPUT-LINE-42/u, "cached run logs must restore instantly");
  const restoredOptionsInput = second.root.findAll((n) => (n.type as string) === "TextInput" && n.props.placeholder === "留空使用项目默认值")[0];
  assert.equal(restoredOptionsInput?.props.value, "--release --jobs 4", "uncommitted draft options must restore across re-entry");
  // Release held background discover
  await act(async () => { holdDiscoverResolve?.(); holdDiscoverResolve = undefined; await Promise.resolve(); });

  // Also verify BuildScreen re-entry restores directory & workbench immediately without Loading flash and calls saveScreenPrefs
  const screen1 = create(
    <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
      <BuildScreen host={{ id: "host-screen-reentry", label: "Local" }} layout={{ compact: false, platform: "web" }} theme={theme} params={{}} openScreen={() => {}} />
    </PluginRpcProvider>,
  );
  for (let i = 0; i < 6; i++) {
    await act(async () => { await Promise.resolve(); });
  }
  await act(async () => { findTab(screen1, "配置")!.props.onPress(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
  assert.ok(savedScreenPrefs.some((p) => p.directory === "/Users/dev/cached-proj" && p.preferences.nav === "saved"));
  await act(async () => { screen1.unmount(); });

  const screen2 = await mount(
    t,
    <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
      <BuildScreen host={{ id: "host-screen-reentry", label: "Local" }} layout={{ compact: false, platform: "web" }} theme={theme} params={{}} openScreen={() => {}} />
    </PluginRpcProvider>,
  );
  assert.equal(screen2.root.findAll((n) => (n.type as string) === "Loading").length, 0, "BuildScreen remount must NOT flash Loading");
  assert.match(allText(screen2), /cached-proj/u);
});

test("WorkspaceRowBadge and SidebarRow trailing reflect active, failed, and 30s-expiring success states and clear on panel re-entry", async (t) => {
  clearWorkbenchSessions();
  t.after(() => clearWorkbenchSessions());

  // 1) Pure state resolution checks (including 30s success expiry and stopped silence)
  const now = 1_700_000_100_000;
  const baseScope: rpc.ScopeStatusEntry = {
    root: "/repo/a",
    workspaceIds: ["ws-1"],
    runningCount: 0,
    queuedCount: 0,
    stoppingCount: 0,
    latest: {
      id: "11111111-1111-4111-8111-111111111111",
      sequence: 1,
      status: "success",
      action: "build",
      targetName: "app",
      createdAt: now - 5_000,
      endedAt: now - 5_000,
      workspaceId: "ws-1",
    },
  };
  const freshSuccess = resolveScopeBadge(baseScope, undefined, now);
  assert.equal(freshSuccess?.label, "构建成功");
  assert.equal(freshSuccess?.tone, "success");
  assert.equal(resolveScopeBadge(baseScope, baseScope.latest!.id, now), null, "acknowledged success must clear");
  assert.equal(resolveScopeBadge(baseScope, undefined, now - 5_000 + SUCCESS_BADGE_TTL_MS), null, "success must auto-expire after 30s");

  const stoppedScope: rpc.ScopeStatusEntry = { ...baseScope, latest: { ...baseScope.latest!, status: "stopped" } };
  assert.equal(resolveScopeBadge(stoppedScope, undefined, now), null, "user-stopped run must be silent externally");

  const syncRunning: rpc.ScopeStatusEntry = {
    ...baseScope,
    runningCount: 1,
    queuedCount: 1,
    latest: { ...baseScope.latest!, status: "running", action: "sync" },
  };
  assert.equal(resolveScopeBadge(syncRunning, undefined, now)?.label, "同步中 · 2");
  assert.equal(resolveGlobalSidebarBadge([syncRunning], new Map(), now)?.text, "2");

  // 2) Full client contribution wiring: WorkspaceRowBadge + SidebarRow trailing + visibility-aware acknowledgement
  let statusHandler: ((event: rpc.StatusEvent) => void) | undefined;
  let badgeContribution: PluginWorkspaceRowBadgeItemContribution | undefined;
  let sidebarContribution: PluginSidebarItemContribution | undefined;
  let activeTabId = "tab-agent-other";
  const layoutListeners = new Set<() => void>();
  const setActiveTab = (nextTabId: string) => {
    activeTabId = nextTabId;
    for (const fn of [...layoutListeners]) fn();
  };

  const client = {
    subscribe(contract: { name: string }, _input: unknown, onEvent: (event: rpc.StatusEvent) => void) {
      assert.equal(contract.name, rpc.watchStatus.name);
      statusHandler = onEvent;
      const close = () => { statusHandler = undefined; };
      return Object.assign(close, { ready: Promise.resolve(), release: async () => close() });
    },
    addWorkspacePanel() { return () => {}; },
    addScreen() { return () => {}; },
    addSidebarHeaderItem(c: PluginSidebarItemContribution) { sidebarContribution = c; return () => {}; },
    addWorkspaceRowBadgeItem(c: PluginWorkspaceRowBadgeItemContribution) { badgeContribution = c; return () => {}; },
    addCommandCenterItem() { return () => {}; },
    onNotificationOpen() { return () => {}; },
    workspaceLayout() {
      return {
        open() { return { tabId: "tab-ws-1", paneId: "p" }; },
        get() {
          return {
            panes: [{ id: "p", kind: "main", tabIds: ["tab-agent-other", "tab-ws-1"], activeTabId }],
            tabs: [],
            focusedPaneId: "p",
            focusedTabId: activeTabId,
            explorer: { visible: false },
          };
        },
        subscribe(listener: () => void) {
          layoutListeners.add(listener);
          return () => { layoutListeners.delete(listener); };
        },
      };
    },
  } as unknown as PluginClientContext;

  const stop = contribute(client);
  t.after(() => stop());
  assert.ok(statusHandler && badgeContribution && sidebarContribution);

  const clientStateSource = {
    subscribe: () => () => {},
    getWorkspace: (id: string) => (id === "ws-1" ? { id: "ws-1", directory: "/repo/a" } : id === "ws-2" ? { id: "ws-2", directory: "/repo/b" } : null),
    getAgent: () => null,
    getProject: () => null,
    getTerminal: () => null,
    getSnapshot: () => ({ workspaces: [], agents: [], projects: [], terminals: [] }),
  } as unknown as PluginClientStateSource;

  const BadgeComponent = badgeContribution.Component;
  const SidebarComponent = sidebarContribution.Component;
  const badgeProps = (workspaceId: string): PluginWorkspaceRowBadgeItemProps => ({
    workspaceId,
    host: { id: "host-1", label: "Host" },
    layout: { compact: false, platform: "web" },
    theme,
  });

  const view = await mount(
    t,
    <PluginClientStateProvider source={clientStateSource}>
      <>
        <BadgeComponent {...badgeProps("ws-1")} />
        <BadgeComponent {...badgeProps("ws-2")} />
        <SidebarComponent
          host={{ id: "host-1", label: "Host" }}
          layout={{ compact: false, platform: "web" }}
          theme={theme}
          currentScreen={null}
          openScreen={() => {}}
          openPopover={() => {}}
        />
      </>
    </PluginClientStateProvider>,
  );

  // Idle: no WorkspaceRowBadge rendered, no trailing badge on SidebarRow
  assert.equal(view.root.findAll((n) => (n.type as string) === "WorkspaceRowBadge").length, 0);
  assert.equal(view.root.findAll((n) => (n.type as string) === "SidebarRow")[0]?.props.trailing, undefined);

  // Push running build on ws-1 + failed build on external non-workspace dir /repo/ext
  const failRunId = randomUUID();
  await act(async () => {
    statusHandler!({
      kind: "snapshot",
      scopes: [
        {
          root: "/repo/a",
          workspaceIds: ["ws-1"],
          runningCount: 1,
          queuedCount: 0,
          stoppingCount: 0,
          latest: {
            id: randomUUID(),
            sequence: 2,
            status: "running",
            action: "build",
            targetName: ":app (debug)",
            createdAt: Date.now(),
            workspaceId: "ws-1",
          },
        },
        {
          root: "/repo/ext",
          workspaceIds: [],
          runningCount: 0,
          queuedCount: 0,
          stoppingCount: 0,
          latest: {
            id: failRunId,
            sequence: 1,
            status: "failed",
            action: "build",
            targetName: "cli",
            createdAt: Date.now(),
            endedAt: Date.now(),
            directory: "/repo/ext",
          },
        },
      ],
    });
  });

  const activeBadges = view.root.findAll((n) => (n.type as string) === "WorkspaceRowBadge");
  assert.equal(activeBadges.length, 1, "only ws-1 should display a workspace row badge");
  assert.equal(activeBadges[0]?.props.label, "构建中");
  assert.equal(activeBadges[0]?.props.tone, "info");
  const sidebarRow = view.root.findAll((n) => (n.type as string) === "SidebarRow")[0];
  assert.ok(sidebarRow?.props.trailing, "sidebar row should show active count pill");

  // Transition ws-1 to failed -> badge turns danger "构建失败"
  const ws1FailId = randomUUID();
  await act(async () => {
    statusHandler!({
      kind: "snapshot",
      scopes: [{
        root: "/repo/a",
        workspaceIds: ["ws-1"],
        runningCount: 0,
        queuedCount: 0,
        stoppingCount: 0,
        latest: {
          id: ws1FailId,
          sequence: 2,
          status: "failed",
          action: "build",
          targetName: ":app (debug)",
          createdAt: Date.now(),
          endedAt: Date.now(),
          workspaceId: "ws-1",
        },
      }],
    });
  });
  const failedBadges = view.root.findAll((n) => (n.type as string) === "WorkspaceRowBadge");
  assert.equal(failedBadges.length, 1);
  assert.equal(failedBadges[0]?.props.label, "构建失败");
  assert.equal(failedBadges[0]?.props.tone, "danger");

  // Mount BuildPanel for ws-1 while hidden in a background tab (activeTabId === "tab-agent-other"): badge MUST remain visible!
  const harness = createRpcHarness();
  const panelView = await mount(
    t,
    <PluginRpcProvider invoke={harness.invoke} subscribe={harness.subscribe}>
      <BuildPanel {...panelProps("ws-1")} />
    </PluginRpcProvider>,
  );
  assert.ok(panelView);
  assert.equal(view.root.findAll((n) => (n.type as string) === "WorkspaceRowBadge").length, 1, "background-mounted panel tab must NOT prematurely clear external failed badge");

  // Switching workspace layout focus to BuildPanel's tab ("tab-ws-1") clears the external failed badge immediately!
  await act(async () => {
    setActiveTab("tab-ws-1");
  });
  assert.equal(view.root.findAll((n) => (n.type as string) === "WorkspaceRowBadge").length, 0, "focusing ws-1 panel tab must clear external failed badge");
  assert.equal(view.root.findAll((n) => (n.type as string) === "SidebarRow")[0]?.props.trailing, undefined, "sidebar badge must clear once acknowledged");
});

test("BuildPanel passes directory fallback only for active projectless workspaces and recovers on late state hydration", async (t) => {
  clearWorkbenchSessions();
  t.after(() => clearWorkbenchSessions());

  const workspaces = new Map<string, Record<string, unknown>>([
    ["ws-project", { id: "ws-project", project: { id: "prj-1", hostId: "host-1" }, projectId: "prj-1", directory: "/repo/project", archivingAt: null }],
    ["ws-archiving", { id: "ws-archiving", project: null, projectId: null, directory: "/tmp/archiving", archivingAt: "2026-12-21T00:00:00.000Z" }],
    ["ws-blank", { id: "ws-blank", project: null, projectId: null, directory: "   ", archivingAt: null }],
  ]);
  const listeners = new Set<() => void>();
  const stateSource = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getWorkspace: (id: string) => workspaces.get(id) ?? null,
    getAgent: () => null,
    getProject: () => null,
    getTerminal: () => null,
    getSnapshot: () => ({ workspaces: [], agents: [], projects: [], terminals: [] }),
  } as unknown as PluginClientStateSource;

  const harness = createRpcHarness();
  const baseInvoke = harness.invoke;
  const invoke = async (method: string, input: unknown) => {
    const scope = input as { workspaceId?: string; directory?: string };
    if (method === rpc.discover.name && scope.workspaceId === "ws-managed" && !scope.directory) {
      harness.invoked.push({ method, input });
      throw new Error("当前宿主找不到可用的工作区");
    }
    return baseInvoke(method, input);
  };

  // Project-owned, archiving, and blank-directory workspaces must NOT attach directory
  await mount(
    t,
    <PluginClientStateProvider source={stateSource}>
      <PluginRpcProvider invoke={invoke} subscribe={harness.subscribe}>
        <>
          <BuildPanel {...panelProps("ws-project")} />
          <BuildPanel {...panelProps("ws-archiving")} />
          <BuildPanel {...panelProps("ws-blank")} />
        </>
      </PluginRpcProvider>
    </PluginClientStateProvider>,
  );
  for (const id of ["ws-project", "ws-archiving", "ws-blank"]) {
    const discoverCall = harness.invoked.find((c) => c.method === rpc.discover.name && (c.input as { workspaceId?: string }).workspaceId === id);
    assert.deepEqual(discoverCall?.input, { workspaceId: id });
  }

  // Projectless workspace initially missing in client state fails once, then auto-recovers once snapshot hydrates
  const managedView = await mount(
    t,
    <PluginClientStateProvider source={stateSource}>
      <PluginRpcProvider invoke={invoke} subscribe={harness.subscribe}>
        <BuildPanel {...panelProps("ws-managed")} />
      </PluginRpcProvider>
    </PluginClientStateProvider>,
  );
  assert.match(allText(managedView), /当前宿主找不到可用的工作区/);

  await act(async () => {
    workspaces.set("ws-managed", {
      id: "ws-managed",
      project: null,
      projectId: null,
      directory: "/tmp/managed-ws ",
      archivingAt: null,
    });
    for (const listener of listeners) listener();
  });

  const recoveredDiscover = harness.invoked.find(
    (c) =>
      c.method === rpc.discover.name &&
      (c.input as { workspaceId?: string; directory?: string }).workspaceId === "ws-managed" &&
      (c.input as { directory?: string }).directory === "/tmp/managed-ws ",
  );
  assert.ok(recoveredDiscover, "BuildPanel must re-discover with projectless fallback directory on hydration");
  const recoveredSub = harness.subs.find(
    (s) =>
      s.method === rpc.watchRuns.name &&
      (s.input as { workspaceId?: string; directory?: string }).workspaceId === "ws-managed" &&
      (s.input as { directory?: string }).directory === "/tmp/managed-ws ",
  );
  assert.ok(recoveredSub, "watchRuns subscription must re-subscribe with projectless fallback directory");
  assert.doesNotMatch(allText(managedView), /当前宿主找不到可用的工作区/);
});
