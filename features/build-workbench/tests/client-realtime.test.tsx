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
} from "@getpaseo/plugin/client";
import type { PluginSubscribe, PluginSubscriptionObserver } from "@getpaseo/plugin/client/host";
import * as rpc from "../shared/contracts";
import type { Run, RunEvent, RunsEvent } from "../shared/contracts";

const require = createRequire(import.meta.url);
const compiled = await build({
  stdin: {
    contents: `
      export { default as contribute } from "./index";
      export { BuildPanel } from "./panel.tsx";
      export { BuildScreen } from "./screen.tsx";
      export { PluginRpcProvider } from "@getpaseo/plugin/client/host";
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
    PluginRpcProvider: React.ComponentType<{
      children: React.ReactNode;
      invoke(method: string, input: unknown): Promise<unknown>;
      subscribe: PluginSubscribe;
    }>;
  },
};
new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, loaded, loaded.exports);
const { contribute, BuildPanel, BuildScreen, PluginRpcProvider } = loaded.exports;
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

async function mount(t: TestContext, element: React.ReactElement) {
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

  const client = {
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
    "sidebar",
    "screen",
    "panel",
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
    "sidebar",
    "screen",
    "panel",
  ]);
});

test("BuildPanel and RunDock use useSubscription for real-time runs, incremental logs, state badges, reconnect, and resets", async (t) => {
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

  // Must not poll rpc.list; must open watchRuns in connecting state.
  assert.ok(!harness.invoked.some((c) => c.method === rpc.list.name), "must not poll rpc.list");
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
      <PluginRpcProvider invoke={harness.invoke} subscribe={harness.subscribe}>
        <BuildPanel {...panelProps("ws-a", openedParams, (title) => titles.push(title))} revision={2} />
      </PluginRpcProvider>,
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
      <PluginRpcProvider invoke={harness.invoke} subscribe={harness.subscribe}>
        <BuildPanel {...panelProps("ws-b")} />
      </PluginRpcProvider>,
    );
  });
  assert.equal(runsSub2.released, true, "old workspace watchRuns must be released");
  assert.equal(liveSubReconnected.released, true, "old workspace watchRun must be released");
  const wsBSub = harness.subs.filter((s) => s.method === rpc.watchRuns.name).at(-1)!;
  assert.deepEqual(wsBSub.input, { workspaceId: "ws-b" });
  assert.match(allText(root), /正在连接运行记录/u);
  assert.ok(!harness.invoked.some((c) => c.method === rpc.detail.name), "must not poll rpc.detail");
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
      <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
        <BuildPanel {...props} params={{ runId: run.id }} revision={2} />
      </PluginRpcProvider>,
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
