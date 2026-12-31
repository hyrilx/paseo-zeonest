import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginClientContext, PluginSurfaceProps } from "@getpaseo/plugin/client";
import type { BridgeSnapshot } from "../shared/contracts";
import { MAX_PILL_LABEL_CHARS } from "../shared/protocol";
import { preferencesSchema } from "../shared/settings";

const require = createRequire(import.meta.url);
const compiled = await build({
  stdin: {
    contents: `
      export { StatusDetails } from './details';
      export { StatusBridgeSettings } from './settings-page';
      export { startStatusClient } from './runtime';
      export { createStatusStore, statusId } from './store';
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
      name: "native-host",
      setup(builder) {
        builder.onResolve({ filter: /^(@getpaseo\/plugin\/client(?:\/ui)?|react-native)$/ }, (args) => ({
          path: args.path,
          namespace: "test-host",
        }));
        builder.onLoad({ filter: /.*/, namespace: "test-host" }, (args) => ({
          loader: "js",
          contents: args.path.endsWith("/client")
            ? `export const useRpc = contract => globalThis.__statusHost.rpc[contract.name];
               export const useSettings = () => globalThis.__statusHost.settings;`
            : `import React from 'react';
               const component = name => props => React.createElement(name, props, props.children);
               export const Text = component('Text'), View = component('View'), Pressable = component('Pressable'), ScrollView = component('ScrollView'), Icon = component('Icon');
               export const SettingsAction = component('SettingsAction'), SettingsCard = component('SettingsCard'), SettingsInput = component('SettingsInput'), SettingsRow = component('SettingsRow'), SettingsSection = component('SettingsSection'), SettingsSwitch = component('SettingsSwitch');
               export const copyText = text => globalThis.__statusHost.copy(text);`,
        }));
      },
    },
  ],
});

const moduleExports = {
  exports: {} as {
    StatusDetails: React.ComponentType<any>;
    StatusBridgeSettings: React.ComponentType<any>;
    startStatusClient(
      client: PluginClientContext,
      options?: { reconnectBaseMs?: number; reconnectMaxMs?: number; maxReconnectAttempts?: number },
    ): () => void;
    createStatusStore: () => any;
    statusId: (agentId: string, key: string, kind?: "status" | "widget") => string;
  },
};
new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, moduleExports, moduleExports.exports);
const { StatusDetails, StatusBridgeSettings, startStatusClient, createStatusStore, statusId } = moduleExports.exports;

const globals = globalThis as typeof globalThis & {
  __statusHost: { rpc: Record<string, (input: any) => Promise<any>>; settings: any; copy(text: string): Promise<void> };
  IS_REACT_ACT_ENVIRONMENT: boolean;
};
globals.IS_REACT_ACT_ENVIRONMENT = true;

const props: PluginSurfaceProps = {
  host: { id: "h", label: "host" },
  layout: { compact: true, platform: "web" },
  theme: {
    colors: {
      surface0: "#001100",
      surface1: "#002200",
      surface2: "#003300",
      border: "#004400",
      foreground: "#005500",
      foregroundMuted: "#006600",
      accent: "#007700",
      accentForeground: "#008800",
      statusSuccess: "#009900",
      statusWarning: "#00aa00",
      statusDanger: "#00bb00",
    },
  },
};

function makeSnapshot(
  overrides: Partial<BridgeSnapshot> = {},
): BridgeSnapshot {
  return {
    statuses: [
      {
        agentId: "a",
        workspaceId: "w",
        kind: "status",
        key: "lens",
        text: "full content",
        updatedAt: Date.now(),
        command: "/lens detail",
        pinned: false,
      },
    ],
    hiddenStatuses: [],
    warnings: [],
    discoveredKeys: [],
    ...overrides,
  };
}

const host = (root: ReactTestRenderer, type: string, label: string) =>
  root.root.findAll(
    (node) => typeof node.type === "string" && node.type === type && (node.props.label === label || node.props.accessibilityLabel === label),
  )[0];
const byTestId = (root: ReactTestRenderer, testID: string) =>
  root.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID)[0];
const allText = (root: ReactTestRenderer) =>
  root.root
    .findAll((node) => node.type === ("Text" as any))
    .map((node) => (Array.isArray(node.props.children) ? node.props.children.join("") : String(node.props.children ?? "")))
    .join("\n");

async function mount(t: { after(fn: () => Promise<void>): void }, component: React.ReactElement) {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(component);
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });
  return root;
}

const scope = { agentId: "a", workspaceId: "w" };

async function until(predicate: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await delay(5);
  }
  assert.ok(predicate(), "client did not settle");
}

interface MockSubscriptionRecord {
  contractName: string;
  input: unknown;
  signal?: AbortSignal;
  released: number;
  emit(snapshot: BridgeSnapshot): void;
  close(error?: Error): void;
  resolveReady(): void;
  rejectReady(error: Error): void;
}

function nativeHost(onSubscribe?: (record: MockSubscriptionRecord, index: number) => void) {
  const registrations: { pill: any; removed: number; updates: number }[] = [];
  const subscriptions: MockSubscriptionRecord[] = [];
  const openedSettings: string[] = [];
  const rpcCalls: { name: string; input: any }[] = [];
  const client = {
    openSettings: (id: string) => {
      openedSettings.push(id);
    },
    rpc: async (contract: { name: string }, input: any) => {
      rpcCalls.push({ name: contract.name, input });
      return { message: "ok" };
    },
    subscribe: (
      contract: { name: string },
      input: unknown,
      onEvent: (event: BridgeSnapshot) => void,
      options: { signal?: AbortSignal; onClosed?: (closed: { error?: Error }) => void } = {},
    ) => {
      let resolveReady!: () => void;
      let rejectReady!: (error: Error) => void;
      const ready = new Promise<void>((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
      });
      let closed = false;
      const record: MockSubscriptionRecord = {
        contractName: contract.name,
        input,
        signal: options.signal,
        released: 0,
        emit(event) {
          onEvent(event);
        },
        close(error) {
          if (closed) return;
          closed = true;
          options.onClosed?.(error ? { error } : {});
        },
        resolveReady() {
          resolveReady();
        },
        rejectReady(error) {
          rejectReady(error);
        },
      };
      const release = () => {
        record.released += 1;
        closed = true;
      };
      if (options.signal) {
        if (options.signal.aborted) release();
        else options.signal.addEventListener("abort", release, { once: true });
      }
      const handle = Object.assign(() => { release(); }, { ready, async release() { release(); } });
      subscriptions.push(record);
      onSubscribe?.(record, subscriptions.length - 1);
      return handle;
    },
    addComposerPill: (pill: any) => {
      const registration = { pill, removed: 0, updates: 0 };
      registrations.push(registration);
      return {
        update(patch: any) {
          Object.assign(pill.button, patch);
          registration.updates += 1;
        },
        remove() {
          registration.removed += 1;
        },
      };
    },
  } as unknown as PluginClientContext;
  return { client, registrations, subscriptions, openedSettings, rpcCalls };
}

function settingsHost(initialValues = preferencesSchema.parse({}), saveResult: boolean | (() => Promise<boolean>) = true) {
  const calls: { name: string; input: any }[] = [];
  const state: any = {
    status: "ready",
    revision: "v1",
    values: initialValues,
    saving: false,
    saveError: null,
    save: async (values: unknown, revision: string) => {
      calls.push({ name: "save", input: { values, revision } });
      const ok = typeof saveResult === "function" ? await saveResult() : saveResult;
      if (!ok) state.saveError = "revision conflict";
      else state.values = values;
      return ok;
    },
    reload: async () => {
      calls.push({ name: "reload", input: null });
    },
    reset: async () => true,
  };
  globals.__statusHost = {
    settings: state,
    copy: async (text) => {
      calls.push({ name: "copy", input: text });
    },
    rpc: {
      "zeonest.pi-status-bridge.list": async () => makeSnapshot({ statuses: [], discoveredKeys: [] }),
    },
  };
  return { calls, state };
}

test("multi-warnings never collide in store, first-seen order holds, and summary/pinned pills truncate safely with hover preview", async (t) => {
  settingsHost();
  const { client, registrations, subscriptions } = nativeHost((sub) => sub.resolveReady());
  const stop = startStatusClient(client, { reconnectBaseMs: 10 });
  t.after(async () => {
    await act(async () => stop());
  });
  const sub = subscriptions[0]!;

  sub.emit(
    makeSnapshot({
      statuses: [
        {
          agentId: "a",
          workspaceId: "w",
          kind: "status",
          key: "lens",
          text: "First line\nSecond line",
          updatedAt: Date.now(),
          command: "/lens detail",
          pinned: false,
        },
        {
          agentId: "a",
          workspaceId: "w",
          kind: "widget",
          key: "progress",
          text: "🚀".repeat(50) + "\nLine 2",
          placement: "aboveEditor",
          updatedAt: Date.now(),
          command: null,
          pinned: true,
        },
      ],
      warnings: [
        { id: "limit:status:a", agentId: "a", workspaceId: "w", code: "status_limit", key: "a", message: "Warn A" },
        { id: "limit:widget:b", agentId: "a", workspaceId: "w", code: "status_limit", key: "b", message: "Warn B" },
      ],
    }),
  );

  // Summary pill + pinned widget pill.
  assert.equal(registrations.length, 2);
  const summaryReg = registrations[0]!;
  const pinnedReg = registrations[1]!;
  assert.equal(summaryReg.pill.button.label, "Pi 状态 · 1 · 2 异常");
  assert.equal(summaryReg.pill.button.title, "Pi 状态（1 项显示 · 2 项异常）");
  assert.equal(typeof summaryReg.pill.button.icon, "function", "Warning summary pill uses theme-tinted icon component");
  assert.equal(Array.from(pinnedReg.pill.button.label).length, MAX_PILL_LABEL_CHARS);
  assert.equal(pinnedReg.pill.button.title, "Pi 小组件 · progress");
  assert.equal(pinnedReg.pill.button.icon, "LayoutList");

  const Content = summaryReg.pill.button.behavior.Content;
  const root = await mount(t, <Content {...props} context="agent" workspaceId="w" agentId="a" close={() => {}} />);
  assert.ok(byTestId(root, "pi-status-warning-limit:status:a"));
  assert.ok(byTestId(root, "pi-status-warning-limit:widget:b"));
  assert.match(JSON.stringify(root.toJSON()), /Warn A/);
  assert.match(JSON.stringify(root.toJSON()), /Warn B/);

  // Compact bottom sheets render pill.title as the native sheet heading; StatusDetails omits duplicate "Pi 状态" header.
  const compactRoot = await mount(
    t,
    <Content
      {...props}
      layout={{ compact: true, width: 390, height: 844, platform: "web" }}
      context="agent"
      workspaceId="w"
      agentId="a"
      close={() => {}}
    />,
  );
  assert.equal(compactRoot.root.findAll((node) => node.props?.accessibilityRole === "header").length, 0);
});

test("hiding last visible item preserves muted hidden anchor pill and cross-popover undo/unhide", async (t) => {
  const { calls } = settingsHost();
  const { client, registrations, subscriptions } = nativeHost((sub) => sub.resolveReady());
  const stop = startStatusClient(client, { reconnectBaseMs: 10 });
  t.after(async () => {
    await act(async () => stop());
  });
  const sub = subscriptions[0]!;
  sub.emit(makeSnapshot());
  assert.equal(registrations.length, 1);
  const summaryReg = registrations[0]!;
  assert.equal(summaryReg.pill.button.label, "Pi 状态 · 1");

  const Content = summaryReg.pill.button.behavior.Content;
  const root = await mount(t, <Content {...props} context="agent" workspaceId="w" agentId="a" close={() => {}} />);

  // Click Hide inside Popover -> saves to native settings and records undoHide.
  await act(async () => host(root, "Pressable", "隐藏 lens")!.props.onPress());
  assert.equal(calls.filter((c) => c.name === "save").length, 1);
  assert.deepEqual(calls[0]!.input.values.hiddenKeys, ["lens"]);

  // Server pushes snapshot where lens is now in hiddenStatuses (0 visible statuses).
  await act(async () => {
    sub.emit(
      makeSnapshot({
        statuses: [],
        hiddenStatuses: [
          { agentId: "a", workspaceId: "w", kind: "status", key: "lens", preview: "full content", updatedAt: Date.now() },
        ],
      }),
    );
  });

  // Summary pill MUST stay mounted as muted hidden anchor (removed === 0)!
  assert.equal(summaryReg.removed, 0);
  assert.equal(summaryReg.pill.button.label, "Pi 状态 · 1 已隐藏");
  assert.ok(byTestId(root, "pi-status-undo-hide"), "Undo hide banner remains visible on anchor popover");
  assert.ok(byTestId(root, "pi-status-hidden-drawer"), "Hidden items drawer remains visible");

  // Click Undo -> unhides lens cleanly.
  await act(async () => host(root, "Pressable", "撤销隐藏 lens")!.props.onPress());
  assert.equal(calls.filter((c) => c.name === "save").length, 2);
  assert.deepEqual(calls[1]!.input.values.hiddenKeys, []);
});

test("hiding a pinned pill still records cross-popover undo when watch update unmounts the pinned popover before save() resolves", async (t) => {
  let resolveSave!: (ok: boolean) => void;
  settingsHost(preferencesSchema.parse({ pinnedKeys: ["lens"] }), () => new Promise<boolean>((resolve) => { resolveSave = resolve; }));
  const { client, registrations, subscriptions } = nativeHost((sub) => sub.resolveReady());
  const stop = startStatusClient(client, { reconnectBaseMs: 10 });
  t.after(async () => {
    await act(async () => stop());
  });
  const sub = subscriptions[0]!;
  sub.emit(
    makeSnapshot({
      statuses: [
        {
          agentId: "a",
          workspaceId: "w",
          kind: "status",
          key: "lens",
          text: "pinned item",
          updatedAt: Date.now(),
          command: null,
          pinned: true,
        },
      ],
    }),
  );
  assert.equal(registrations.length, 1);
  const PinnedContent = registrations[0]!.pill.button.behavior.Content;
  const pinnedRoot = await mount(t, <PinnedContent {...props} context="agent" workspaceId="w" agentId="a" close={() => {}} />);

  // Trigger Hide on pinned pill; save() is still pending.
  await act(async () => {
    host(pinnedRoot, "Pressable", "隐藏 lens")!.props.onPress();
  });

  // Server watch push arrives BEFORE save() returns -> removes pinned pill, mounts muted anchor pill, unmounts pinned popover!
  await act(async () => {
    sub.emit(
      makeSnapshot({
        statuses: [],
        hiddenStatuses: [
          { agentId: "a", workspaceId: "w", kind: "status", key: "lens", preview: "pinned item", updatedAt: Date.now() },
        ],
      }),
    );
    pinnedRoot.unmount();
  });
  assert.equal(registrations[0]!.removed, 1);
  assert.equal(registrations.length, 2);
  assert.equal(registrations[1]!.pill.button.label, "Pi 状态 · 1 已隐藏");

  // Now save() resolves true AFTER pinned popover unmounted -> cross-popover undoHide MUST still be recorded!
  await act(async () => {
    resolveSave(true);
    await delay(10);
  });

  const SummaryContent = registrations[1]!.pill.button.behavior.Content;
  const summaryRoot = await mount(t, <SummaryContent {...props} context="agent" workspaceId="w" agentId="a" close={() => {}} />);
  assert.ok(byTestId(summaryRoot, "pi-status-undo-hide"), "Cross-popover undo banner survives pinned popover unmount");
});

test("in-popover pin/hide checks save() boolean return, preserves pinnedKeys on hide, and reloads on conflict without claiming success", async (t) => {
  const { calls, state } = settingsHost(preferencesSchema.parse({ pinnedKeys: ["lens"] }), false);
  const source = createStatusStore();
  source.apply(
    makeSnapshot({
      statuses: [
        {
          agentId: "a",
          workspaceId: "w",
          kind: "status",
          key: "lens",
          text: "hello",
          updatedAt: Date.now(),
          command: null,
          pinned: false,
        },
      ],
    }),
  );
  const root = await mount(
    t,
    <StatusDetails
      {...props}
      source={source}
      scope={scope}
      expand={async () => ({ message: "sent" })}
      reconnect={async () => ({ message: "reconnecting" })}
      retrySubscription={() => {}}
      close={() => {}}
    />,
  );

  // Conflict: save returns false -> shows conflict error, triggers reload(), does NOT record undoHide!
  await act(async () => host(root, "Pressable", "隐藏 lens")!.props.onPress());
  assert.equal(calls.filter((c) => c.name === "save").length, 1);
  assert.deepEqual(calls[0]!.input.values.pinnedKeys, ["lens"], "Hiding preserves existing pinnedKeys");
  assert.equal(calls.filter((c) => c.name === "reload").length, 1);
  assert.equal(source.get().undoHideByAgent.a, undefined);
  assert.match(JSON.stringify(root.toJSON()), /revision conflict/);
  assert.equal(state.revision, "v1");
});

test("copy is decoupled from expand lock, multiline collapses in multi-entry view, and warning cards offer contextual actions", async (t) => {
  settingsHost();
  let resolveExpand!: (res: { message: string }) => void;
  let copied = "";
  let retried = 0;
  let reconnected = 0;
  let openedSettingsCount = 0;
  globals.__statusHost.copy = async (text) => {
    copied = text;
  };

  const longLines = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}`).join("\n");
  const source = createStatusStore();
  source.apply(
    makeSnapshot({
      statuses: [
        {
          agentId: "a",
          workspaceId: "w",
          kind: "status",
          key: "lens",
          text: longLines,
          updatedAt: Date.now(),
          command: "/lens detail",
          pinned: false,
        },
        {
          agentId: "a",
          workspaceId: "w",
          kind: "widget",
          key: "progress",
          text: "step 1",
          placement: "aboveEditor",
          updatedAt: Date.now(),
          command: null,
          pinned: false,
        },
      ],
      warnings: [
        {
          id: "channel",
          agentId: "a",
          workspaceId: "w",
          code: "channel_disconnected",
          key: null,
          message: "disconnected",
        },
        {
          id: "preferences",
          agentId: "a",
          workspaceId: "w",
          code: "preferences_invalid",
          key: null,
          message: "bad settings",
        },
      ],
    }),
  );

  const root = await mount(
    t,
    <StatusDetails
      {...props}
      source={source}
      scope={scope}
      expand={() => new Promise((resolve) => { resolveExpand = resolve; })}
      reconnect={async () => {
        reconnected += 1;
        return { message: "等待观察器" };
      }}
      retrySubscription={() => {
        retried += 1;
      }}
      openSettings={() => {
        openedSettingsCount += 1;
      }}
      close={() => {}}
    />,
  );

  // Multi-entry > 8 lines starts collapsed, expands cleanly, and Copy ALWAYS copies full untruncated text.
  assert.ok(host(root, "Pressable", "展开 lens 全部 12 行"));
  assert.doesNotMatch(JSON.stringify(root.toJSON()), /Line 12/);

  // Start expand (in flight), verify Copy is NOT blocked by expand lock!
  await act(async () => host(root, "Pressable", "执行 lens 的 Pi 展开命令")!.props.onPress());
  await act(async () => host(root, "Pressable", "复制 lens 完整内容")!.props.onPress());
  assert.equal(copied, longLines, "Copy works while expand is in-flight and copies full untruncated text");

  // Reconnect button IS serialized with expand lock while expand is pending.
  assert.equal(host(root, "Pressable", "空闲时重连 Pi 会话")!.props.disabled, true);
  await act(async () => resolveExpand({ message: "已发送" }));
  assert.equal(host(root, "Pressable", "空闲时重连 Pi 会话")!.props.disabled, false);

  await act(async () => host(root, "Pressable", "空闲时重连 Pi 会话")!.props.onPress());
  assert.equal(reconnected, 1);

  await act(async () => host(root, "Pressable", "展开 lens 全部 12 行")!.props.onPress());
  assert.match(JSON.stringify(root.toJSON()), /Line 12/);

  await act(async () => host(root, "Pressable", "打开配置修复无效设置")!.props.onPress());
  assert.equal(openedSettingsCount, 1);
  assert.equal(retried, 0);
});

test("popover owns padding and ScrollView with transparent root in wide/compact and alternate palettes", async (t) => {
  settingsHost();
  const source = createStatusStore();
  source.apply(makeSnapshot());
  for (const compact of [false, true]) {
    for (const foreground of ["#111111", "#eeeeee"]) {
      const themed = { ...props, layout: { ...props.layout, compact }, theme: { colors: { ...props.theme.colors, foreground } } };
      const root = await mount(
        t,
        <StatusDetails
          {...themed}
          source={source}
          scope={scope}
          expand={async () => ({ message: "sent" })}
          reconnect={async () => ({ message: "wait" })}
          retrySubscription={() => {}}
          close={() => {}}
        />,
      );
      const body = byTestId(root, "pi-status-bridge-popover")!;
      assert.equal(body.props.style.width, compact ? undefined : 400);
      assert.equal(body.props.style.flex, 1);
      assert.equal(body.props.style.backgroundColor, undefined);
      const scrollView = root.root.findAll((node) => node.type === ("ScrollView" as any))[0]!;
      assert.equal(scrollView.props.style?.backgroundColor, undefined);
      assert.equal(scrollView.props.contentContainerStyle.paddingHorizontal, compact ? 16 : 14);
      assert.match(JSON.stringify(root.toJSON()), new RegExp(foreground));
      if (compact) {
        assert.equal(host(root, "Pressable", "复制 lens 完整内容")!.props.style({ pressed: false }).height, 44);
      }
    }
  }
});

test("settings page preserves comma/space keys losslessly, supports discovered key toggles, manual batch add, overlap notice, and connection retry", async (t) => {
  const { calls, state } = settingsHost(
    preferencesSchema.parse({
      includeWidgets: true,
      hiddenKeys: ["build,queue", " space key "],
      pinnedKeys: [],
      actions: [],
    }),
    true,
  );
  globals.__statusHost.rpc["zeonest.pi-status-bridge.list"] = async () =>
    makeSnapshot({
      statuses: [],
      discoveredKeys: [
        { key: "pi-lens-lsp", kind: "status", sampleText: "LSP ready", lastSeenAt: Date.now(), activeSessions: 1 },
        { key: "web-activity", kind: "widget", sampleText: "2 searches", lastSeenAt: Date.now(), activeSessions: 1 },
      ],
    });

  // Trigger a pre-first-frame subscription error so Settings shows the sessionless manual reconnect card!
  let rejectFirst = true;
  const { client, subscriptions } = nativeHost((sub) => {
    if (rejectFirst) {
      rejectFirst = false;
      sub.rejectReady(new Error("temporary offline"));
    } else {
      sub.resolveReady();
    }
  });
  const stop = startStatusClient(client, { reconnectBaseMs: 60_000, maxReconnectAttempts: 1 });
  t.after(async () => {
    await act(async () => stop());
  });
  await until(() => subscriptions.length === 1);
  await delay(15);

  const root = await mount(t, <StatusBridgeSettings {...props} />);
  await until(() => allText(root).includes("pi-lens-lsp"));

  // Pre-first-frame subscription error banner + manual retry button works!
  assert.ok(byTestId(root, "pi-status-settings-connection-error"));
  await act(async () => byTestId(root, "pi-status-settings-reconnect-sub")!.props.onPress());
  assert.equal(subscriptions.length, 2, "Manual reconnect from settings immediately creates a fresh subscription");

  // Toggle includeWidgets + pin discovered key + add batch manual keys -> save preserves "build,queue" & " space key " intact!
  await act(async () => byTestId(root, "pi-status-include-widgets")!.props.onValueChange(false));
  await act(async () => host(root, "Pressable", "设为常驻 pi-lens-lsp")!.props.onPress());
  await act(async () => host(root, "SettingsInput", "添加常驻 key")!.props.onChangeText("alpha， beta\nalpha"));
  await act(async () => byTestId(root, "zeonest-kit-save")!.props.onPress());

  const save = calls.find((c) => c.name === "save")!;
  assert.equal(save.input.revision, "v1");
  assert.equal(save.input.values.includeWidgets, false);
  assert.deepEqual(save.input.values.hiddenKeys, ["build,queue", " space key "]);
  assert.deepEqual(save.input.values.pinnedKeys, ["pi-lens-lsp", "alpha", "beta"]);

  // Verify overlap warning when same key is in both hidden and pinned.
  state.revision = "v2";
  state.values = preferencesSchema.parse({ hiddenKeys: ["dup"], pinnedKeys: ["dup"] });
  await act(async () => root.update(<StatusBridgeSettings {...props} />));
  assert.ok(byTestId(root, "pi-status-overlap-warning"));
});

test("settings page preserves leading/trailing space action keys, hides discovered samples immediately on hide/disable, and blocks silent overflow truncation", async (t) => {
  const { calls, state } = settingsHost(
    preferencesSchema.parse({
      includeWidgets: true,
      hiddenKeys: [],
      pinnedKeys: Array.from({ length: 127 }, (_, i) => `p-${i}`),
      actions: [],
    }),
    true,
  );
  let listCalls = 0;
  globals.__statusHost.rpc["zeonest.pi-status-bridge.list"] = async () => {
    listCalls += 1;
    return makeSnapshot({
      statuses: [],
      discoveredKeys: [
        { key: " build ", kind: "status", sampleText: "secret status sample", lastSeenAt: Date.now(), activeSessions: 1 },
        { key: "web-activity", kind: "widget", sampleText: "widget sample", lastSeenAt: Date.now(), activeSessions: 1 },
      ],
    });
  };

  const root = await mount(t, <StatusBridgeSettings {...props} />);
  await until(() => allText(root).includes("secret status sample"));
  assert.equal(listCalls, 1);

  // Typing into manual hidden input immediately hides discovered sample; clearing restores it.
  await act(async () => host(root, "SettingsInput", "添加隐藏 key")!.props.onChangeText("web-activity"));
  assert.equal(allText(root).includes("widget sample"), false);
  await act(async () => host(root, "SettingsInput", "添加隐藏 key")!.props.onChangeText(""));
  assert.equal(allText(root).includes("widget sample"), true);

  // Hiding discovered key and disabling widgets immediately omits their cached samples on screen!
  await act(async () => host(root, "Pressable", "隐藏  build ")!.props.onPress());
  await act(async () => byTestId(root, "pi-status-include-widgets")!.props.onValueChange(false));
  assert.equal(allText(root).includes("secret status sample"), false);
  assert.equal(allText(root).includes("widget sample"), false);

  // Adding 2 keys into a 127-key list must NOT silently truncate; shows capacity error and retains input!
  await act(async () => host(root, "SettingsInput", "添加常驻 key")!.props.onChangeText("overflow-1, overflow-2"));
  await act(async () => host(root, "SettingsAction", "加入常驻列表")!.props.onPress());
  assert.ok(byTestId(root, "pi-status-list-error"), "Capacity overflow shows explicit Chinese error");
  assert.equal(host(root, "SettingsInput", "添加常驻 key")!.props.initialValue, "overflow-1, overflow-2");

  // Clear overflowing input, add action mapping for " build " -> saves exact key with leading/trailing spaces intact!
  await act(async () => host(root, "SettingsInput", "添加常驻 key")!.props.onChangeText(""));
  await act(async () => host(root, "Pressable", "为  build  添加展开命令")!.props.onPress());
  await act(async () => host(root, "SettingsInput", "展开命令 1")!.props.onChangeText("  /build now  "));
  await act(async () => byTestId(root, "zeonest-kit-save")!.props.onPress());

  const save = calls.find((c) => c.name === "save")!;
  assert.deepEqual(save.input.values.actions, [{ key: " build ", command: "/build now" }]);

  // Advancing host revision triggers a fresh discoveredKeys fetch.
  state.revision = "v2";
  await act(async () => root.update(<StatusBridgeSettings {...props} />));
  await until(() => listCalls >= 2);
});

test("terminal stop error does not reconnect, bounded backoff stops at max attempts, and cleanup cancels timers and ignores late events", async (t) => {
  settingsHost();
  const terminalHost = nativeHost((sub) => sub.resolveReady());
  const stopTerminal = startStatusClient(terminalHost.client, { reconnectBaseMs: 10, maxReconnectAttempts: 3 });
  t.after(stopTerminal);
  terminalHost.subscriptions[0]!.emit(makeSnapshot());
  terminalHost.subscriptions[0]!.close(new Error("Pi 状态桥接已停止"));
  assert.equal(terminalHost.registrations[0]!.pill.button.label, "Pi 状态 · 1 异常");
  await delay(40);
  assert.equal(terminalHost.subscriptions.length, 1, "stopped feature must not trigger reconnect loop");

  const boundedHost = nativeHost((sub) => sub.rejectReady(new Error("temporary disconnect")));
  const stopBounded = startStatusClient(boundedHost.client, { reconnectBaseMs: 5, reconnectMaxMs: 10, maxReconnectAttempts: 2 });
  t.after(stopBounded);
  await until(() => boundedHost.subscriptions.length === 3);
  await delay(40);
  assert.equal(boundedHost.subscriptions.length, 3);

  const cancelHost = nativeHost((sub) => sub.resolveReady());
  const stopCancel = startStatusClient(cancelHost.client, { reconnectBaseMs: 30, maxReconnectAttempts: 3 });
  cancelHost.subscriptions[0]!.emit(makeSnapshot());
  cancelHost.subscriptions[0]!.close(new Error("network blip"));
  stopCancel();
  assert.equal(cancelHost.registrations[0]!.removed, 1);
  await delay(60);
  assert.equal(cancelHost.subscriptions.length, 1);
  // Late events after stop must not recreate pills.
  cancelHost.subscriptions[0]!.emit(makeSnapshot());
  assert.equal(cancelHost.registrations.length, 1);
});
