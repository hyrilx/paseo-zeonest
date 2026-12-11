import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { build } from "esbuild";
import React, { StrictMode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type {
  PluginAgentCommandContext,
  PluginClientContext,
  PluginCommandCenterItemContribution,
  PluginNotificationOpenContext,
  PluginNotificationOpenHandler,
  PluginScreenProps,
} from "@getpaseo/plugin/client";
import {
  listBiliSessions,
  readBiliLogs,
  readBiliUpstreams,
  readDashboardOverview,
  resolveDashboard,
  screenId,
  testBiliUpstream,
  type BiliOverviewPayload,
} from "../shared/contracts";
import {
  serviceAlertNotificationKind,
  serviceControl,
  serviceStatus,
  serviceStatusSubscription,
  settingsScreenId,
  type ServiceStatus,
} from "../shared/managed-contracts";
import { preferencesSchema } from "../shared/settings";

const require = createRequire(import.meta.url);
const compiled = await build({
  stdin: {
    contents: `
      export { DashboardScreen, DashboardSidebar } from './screen';
      export { DashboardSettings } from './settings';
      export { default as contribute } from './index';
      export { buildMetricCards, extractOverviewBanners } from './format';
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
            ? `import { useEffect, useRef, useState } from "react";
              export const useRpc = contract => input => globalThis.__billionHost.rpc[contract.name](input);
              export const useSettings = () => globalThis.__billionHost.settings;
              export const openExternalUrl = url => globalThis.__billionHost.external(url);
              export function useSubscription(contract, input, onEvent) {
                const onEventRef = useRef(onEvent);
                onEventRef.current = onEvent;
                const key = JSON.stringify(input ?? {});
                const [state, setState] = useState({ status: "connecting" });
                useEffect(() => {
                  let active = true;
                  setState({ status: "connecting" });
                  const sub = globalThis.__billionHost.subscribe;
                  if (!sub) {
                    setState({ status: "error", error: new Error("subscribe mock missing") });
                    return;
                  }
                  let cleanup;
                  try {
                    const handle = sub(contract.name, input, {
                      event(payload) { if (active) onEventRef.current(payload); },
                      closed(error) { if (active) setState(error ? { status: "error", error } : { status: "closed" }); },
                    });
                    cleanup = handle;
                    Promise.resolve(handle?.ready).then(
                      () => { if (active) setState((current) => current.status === "connecting" ? { status: "live" } : current); },
                      (error) => { if (active) setState({ status: "error", error: error instanceof Error ? error : new Error(String(error)) }); },
                    );
                  } catch (error) {
                    setState({ status: "error", error: error instanceof Error ? error : new Error(String(error)) });
                    return;
                  }
                  return () => { active = false; cleanup?.(); };
                }, [contract, key]);
                return state;
              }`
            : `import React from 'react';
              const component = name => props => React.createElement(name, props, props.children);
              export const Text = component('Text');
              export const View = component('View');
              export const Pressable = component('Pressable');
              export const ScrollView = component('ScrollView');
              export const TextInput = component('TextInput');
              export const Icon = component('Icon');
              export const ExternalLink = component('ExternalLink');
              export const SidebarRow = component('SidebarRow');
              export const SettingsAction = component('SettingsAction');
              export const SettingsCard = component('SettingsCard');
              export const SettingsInput = component('SettingsInput');
              export const SettingsRow = component('SettingsRow');
              export const SettingsSection = component('SettingsSection');
              export const SettingsSelect = component('SettingsSelect');
              export const copyText = text => globalThis.__billionHost.copy(text);`,
        }));
      },
    },
  ],
});

const mod = {
  exports: {} as {
    DashboardScreen: React.ComponentType<PluginScreenProps & { onOpenSettings?: () => void }>;
    DashboardSidebar: React.ComponentType<any>;
    DashboardSettings: React.ComponentType<any>;
    contribute(client: PluginClientContext): () => void;
    buildMetricCards: (o: any) => any[];
    extractOverviewBanners: (p: any) => any[];
  },
};
new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, mod, mod.exports);
const { DashboardScreen, DashboardSidebar, DashboardSettings, contribute } = mod.exports;

type SubscriptionObserver = { event(payload: unknown): void; closed(error?: Error): void };
type SubscribeFn = (name: string, input: any, observer: SubscriptionObserver) => ((() => void) & { ready?: Promise<void> });

const globals = globalThis as typeof globalThis & {
  __billionHost: {
    rpc: Record<string, (input: any) => Promise<any>>;
    subscribe?: SubscribeFn;
    settings: any;
    external(url: string): Promise<void>;
    copy(text: string): Promise<void>;
  };
  IS_REACT_ACT_ENVIRONMENT: boolean;
};
globals.IS_REACT_ACT_ENVIRONMENT = true;

const baseTheme: PluginScreenProps["theme"] = {
  colors: {
    surface0: "surface0",
    surface1: "surface1",
    surface2: "surface2",
    border: "border",
    foreground: "foreground",
    foregroundMuted: "muted",
    accent: "accent",
    accentForeground: "accentText",
    statusSuccess: "success",
    statusWarning: "warning",
    statusDanger: "danger",
  },
};

const baseProps: PluginScreenProps = {
  params: {},
  openScreen() {},
  host: { id: "host-1", label: "Host" },
  layout: { compact: false, platform: "web" },
  theme: baseTheme,
};

const sampleStatus: ServiceStatus = {
  enabled: true,
  busy: false,
  revision: "rev-1",
  phase: "running",
  desired: "running",
  origin: "http://127.0.0.1:42001",
  port: 42001,
  pid: 9876,
  instanceId: "inst-abcdef123456",
  startedAt: 1700000000000,
  version: "0.1.219",
};

const sampleOverview: BiliOverviewPayload = {
  version: "0.1.219",
  commit: "9c4e7d4b",
  origin: "127.0.0.1:42001",
  diskVersion: "0.1.220",
  stale: true,
  inFlight: 2,
  blindTunnels: { total: 1 },
  passthrough: { enabled: true, source: "file" },
  alerts: [{ host: "api.anthropic.com:443" }],
  storage: { splitBrain: { sessionId: "split-sess" } },
  serviceOrigin: "http://127.0.0.1:42001",
  dashboardOrigin: "https://client.test:42001",
  dashboardUrl: "https://client.test:42001/__bili/",
  fetchedAt: 1700000100000,
  paseoLinks: {
    "sess-pi-1": { agentId: "agent-pi-1", workspaceId: "ws-1", title: "Pi Refactor" },
  },
  overview: {
    sessions: 5,
    live: 2,
    requests: 42,
    inputTokens: 1_500_000,
    cachedTokens: 1_200_000,
    outputTokens: 64_000,
    tokensSaved: 320_000,
    savedEstimated: 0,
    grossSavedTotal: 320_000,
    netSavedTotal: 280_000,
    hasFoldData: true,
    repayTotal: 30_000,
    summaryCostTotal: 10_000,
    coverageLostFoldTotal: 0,
    coverageLostFrozenTotal: 0,
    costUsdTotal: 4.25,
    costUsdSplitTotal: { i: 1.5, r: 0.6, w: 0.15, o: 2.0 },
    savedUsdTotal: 1.45,
    savedUsdGrossTotal: 1.8,
    foldsTotal: 6,
    moneyRates: { w: 3, r: 0.3, q: 15 },
    paybackUsdTotal: { spent: 0.35, saved: 1.8, turns: 18 },
    missSplitUsdTotal: { n: 0.8, c: 0.3, x: 0.2 },
    hasMoneyData: true,
    missNewTotal: 150_000,
    missCompTotal: 90_000,
    missTtlTotal: 60_000,
    missInputTotal: 1_500_000,
    hitPct: 80.0,
    blocks: 12,
    byProtocol: [
      {
        protocol: "anthropic",
        sessions: 4,
        requests: 36,
        inputTokens: 1_200_000,
        cachedTokens: 1_000_000,
        savedNet: 250_000,
        folds: 5,
        hitPct: 83.3,
        missDropNew: 8.1,
        missDropComp: 4.2,
        missDropTtl: 4.4,
        savedUsd: 1.25,
      },
    ],
    recent: [
      {
        id: "sess-pi-1",
        title: "Pi Refactor",
        protocol: "anthropic",
        upstreamOrigin: "https://api.anthropic.com",
        clientHint: "pi",
        engineLane: "server",
        live: true,
        restored: false,
        requests: 12,
        contextTokens: 85_000,
        inputTokens: 400_000,
        cachedTokens: 340_000,
        netSaved: 120_000,
        savedUsd: 0.65,
        cacheHitPct: 85.0,
        missDropNew: 6.0,
        missDropComp: 5.0,
        missDropTtl: 4.0,
        modelSwitches: 1,
        switchMissedTokens: 12_000,
        foldCount: 3,
        blocks: 4,
        lastSeen: new Date().toISOString(),
      },
    ],
    hiddenEmpty: 2,
  },
};

function createHostHarness(initialStatus: ServiceStatus | null = sampleStatus) {
  let activeObserver: SubscriptionObserver | null = null;
  let subscribeCalls = 0;
  let unsubscribed = 0;
  const externalUrls: string[] = [];
  const copiedTexts: string[] = [];
  const controlCalls: any[] = [];
  const sessionQueries: any[] = [];
  const logQueries: any[] = [];

  globals.__billionHost = {
    settings: {
      status: "ready",
      values: preferencesSchema.parse({ biliCommand: "bili", browserOrigin: "" }),
      revision: "pref-1",
      saving: false,
      saveError: null,
      save: async () => true,
      reset: async () => true,
      reload: async () => {},
    },
    external: async (url) => { externalUrls.push(url); },
    copy: async (text) => { copiedTexts.push(text); },
    subscribe(name, _input, observer) {
      assert.equal(name, serviceStatusSubscription.name);
      subscribeCalls++;
      activeObserver = observer;
      const cleanup = (() => {
        unsubscribed++;
        if (activeObserver === observer) activeObserver = null;
      }) as (() => void) & { ready?: Promise<void> };
      cleanup.ready = Promise.resolve();
      if (initialStatus) {
        queueMicrotask(() => {
          if (activeObserver === observer) observer.event(initialStatus);
        });
      }
      return cleanup;
    },
    rpc: {
      [serviceStatus.name]: async () => initialStatus ?? { ...sampleStatus, phase: "stopped", desired: "stopped" },
      [serviceControl.name]: async (input) => {
        controlCalls.push(input);
        return { ...sampleStatus, revision: `rev-${controlCalls.length + 1}`, phase: input.action === "stop" ? "stopped" : "running" };
      },
      [resolveDashboard.name]: async () => ({ url: sampleOverview.dashboardUrl }),
      [readDashboardOverview.name]: async () => sampleOverview,
      [listBiliSessions.name]: async (input) => {
        sessionQueries.push(input);
        return {
          sessions: sampleOverview.overview.recent,
          total: 25,
          unfilteredTotal: 30,
          protocols: ["anthropic", "openai"],
          clients: ["pi"],
          page: input.page ?? 1,
          pageSize: input.pageSize ?? 20,
          hiddenEmpty: 2,
          dashboardOrigin: sampleOverview.dashboardOrigin,
          paseoLinks: sampleOverview.paseoLinks,
        };
      },
      [readBiliUpstreams.name]: async () => ({
        target: "https://api.anthropic.com",
        proxy: "http://127.0.0.1:7890",
        source: "env",
        mode: "auto",
        connected: true,
        checkedAt: Date.now(),
        upstreams: [
          { host: "api.anthropic.com:443", kind: "timeout", count: 2, lastSeen: Date.now(), circuit: { state: "open", nextProbeInMs: 5000 }, hint: "上游超时" },
        ],
      }),
      [testBiliUpstream.name]: async () => ({ ok: true, status: 200, target: "https://api.anthropic.com", proxy: "http://127.0.0.1:7890" }),
      [readBiliLogs.name]: async (input) => {
        logQueries.push(input);
        return {
          path: "/tmp/bili.log",
          total: 120,
          shown: 2,
          omitted: 118,
          lines: ["[info] proxy ready", "[warn] compress triggered"],
          isMatch: [false, true],
        };
      },
    },
  };

  return {
    externalUrls,
    copiedTexts,
    controlCalls,
    sessionQueries,
    logQueries,
    get subscribeCalls() { return subscribeCalls; },
    get unsubscribed() { return unsubscribed; },
    pushStatus(status: ServiceStatus) { activeObserver?.event(status); },
    closeStream(error?: Error) { activeObserver?.closed(error); },
  };
}

function findByTestID(root: ReactTestRenderer, testID: string) {
  return root.root.findAll((node) => typeof node.type === "string" && node.props?.testID === testID)[0];
}

function findByAccessibilityLabel(root: ReactTestRenderer, label: string) {
  return root.root.findAll((node) => typeof node.type === "string" && node.props?.accessibilityLabel === label)[0];
}

function findAllByType(root: ReactTestRenderer, type: string) {
  return root.root.findAll((node) => typeof node.type === "string" && node.type === type);
}

async function mount(t: { after(fn: () => Promise<void>): void }, element: React.ReactElement) {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(element);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 15));
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });
  return root;
}

test("sidebar opens native overview screen and exposes active state", async (t) => {
  let location: any;
  const root = await mount(
    t,
    <DashboardSidebar
      {...baseProps}
      currentScreen={{ screenId, params: {} }}
      openScreen={(value: any) => { location = value; }}
    />,
  );
  const row = findAllByType(root, "SidebarRow")[0]!;
  assert.equal(row.props.active, true);
  row.props.onPress();
  assert.deepEqual(location, { screenId });
});

test("native overview screen renders full Web overview parity, managed service panel, banners, and external browser open", async (t) => {
  const h = createHostHarness(sampleStatus);
  let settingsOpened = 0;
  const openedAgents: any[] = [];
  const root = await mount(
    t,
    <StrictMode>
      <DashboardScreen
        {...baseProps}
        navigation={{
          openAgent: (input) => { openedAgents.push(input); },
          openWorkspace() {},
          openBrowser() { assert.fail("desktop openBrowser must not be called; unified external browser is required"); },
        }}
        onOpenSettings={() => { settingsOpened++; }}
      />
    </StrictMode>,
  );

  const json = JSON.stringify(root.toJSON());
  // All 10 core Web overview stat cards present
  for (const statId of ["sessions", "requests", "gross", "net", "payback", "hitpct", "input", "cached", "output", "spend"]) {
    assert.ok(findByTestID(root, `billion-stat-${statId}`), `missing stat ${statId}`);
  }
  assert.match(json, /已回本/);
  assert.match(json, /\$4\.25/);
  assert.match(json, /anthropic/);
  assert.match(json, /Passthrough 已开启/);
  assert.match(json, /磁盘已有新版本/);
  assert.match(json, /split-brain/);
  assert.match(json, /Pi Refactor/);
  assert.match(json, /PID 9876/);
  assert.match(json, /9c4e7d4b/);
  assert.match(json, /进行中 2 · 盲隧道 1/);

  // Primary "打开完整 Dashboard" uses openExternalUrl
  await act(async () => {
    await findByTestID(root, "billion-open-dashboard-btn")!.props.onPress();
  });
  assert.deepEqual(h.externalUrls, [sampleOverview.dashboardUrl]);

  // "启动器配置" shortcut invokes onOpenSettings
  await act(async () => {
    findByTestID(root, "billion-open-settings-btn")!.props.onPress();
  });
  assert.equal(settingsOpened, 1);

  // Recent session row: Web detail open, Paseo Pi agent jump, Copy ID
  await act(async () => {
    await findByAccessibilityLabel(root, "在浏览器打开会话 Pi Refactor 详情")!.props.onPress();
  });
  assert.equal(h.externalUrls[1], "https://client.test:42001/__bili/#/session/sess-pi-1");

  await act(async () => {
    findByAccessibilityLabel(root, "跳转对话")!.props.onPress();
  });
  assert.deepEqual(openedAgents, [{ agentId: "agent-pi-1", serverId: "host-1" }]);

  await act(async () => {
    await findByAccessibilityLabel(root, "复制 ID")!.props.onPress();
  });
  assert.deepEqual(h.copiedTexts, ["sess-pi-1"]);
});

test("managed service controls inside native screen support confirmation, revision invalidation, and stopped empty state", async (t) => {
  const h = createHostHarness(sampleStatus);
  const root = await mount(t, <DashboardScreen {...baseProps} />);

  // Open rotate confirmation
  await act(async () => {
    findByAccessibilityLabel(root, "强制更换端口")!.props.onPress();
  });
  assert.ok(findByTestID(root, "billion-service-confirmation"));

  // Push new revision from live stream -> confirmation must be invalidated!
  await act(async () => {
    h.pushStatus({ ...sampleStatus, revision: "rev-newer" });
  });
  assert.equal(findByTestID(root, "billion-service-confirmation"), undefined);

  // Confirm stop with latest revision
  await act(async () => {
    findByAccessibilityLabel(root, "停止服务")!.props.onPress();
  });
  assert.ok(findByTestID(root, "billion-service-confirmation"));
  await act(async () => {
    await findByAccessibilityLabel(root, "确认停止服务")!.props.onPress();
  });
  assert.deepEqual(h.controlCalls, [{ action: "stop", revision: "rev-newer" }]);
  assert.ok(findByTestID(root, "billion-overview-stopped-card"));

  // Stream error offers reconnect
  await act(async () => {
    h.closeStream(new Error("socket dropped"));
  });
  assert.match(JSON.stringify(root.toJSON()), /socket dropped/);
  const before = h.subscribeCalls;
  await act(async () => {
    findByAccessibilityLabel(root, "重连实时状态")!.props.onPress();
  });
  assert.equal(h.subscribeCalls, before + 1);
});

test("sessions tab supports search, filters, pagination; diagnostics tab runs upstream test and loads logs", async (t) => {
  const h = createHostHarness(sampleStatus);
  const root = await mount(t, <DashboardScreen {...baseProps} />);

  // Toggle auto-refresh
  const toggleBtn = findByTestID(root, "billion-auto-refresh-toggle")!;
  assert.match(JSON.stringify(toggleBtn.props.accessibilityLabel), /自动刷新 5s/);
  await act(async () => { toggleBtn.props.onPress(); });
  assert.match(JSON.stringify(findByTestID(root, "billion-auto-refresh-toggle")!.props.accessibilityLabel), /已暂停刷新/);

  // Switch to 全部会话 tab
  await act(async () => {
    findByAccessibilityLabel(root, "全部会话")!.props.onPress();
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
  assert.ok(findByTestID(root, "billion-sessions-tab"));
  assert.equal(h.sessionQueries.length >= 1, true);

  // Search & next page
  await act(async () => {
    findByTestID(root, "billion-sessions-search")!.props.onChangeText("Refactor");
  });
  await act(async () => {
    findByAccessibilityLabel(root, "搜索")!.props.onPress();
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
  assert.equal(h.sessionQueries.at(-1)?.q, "Refactor");

  await act(async () => {
    findByAccessibilityLabel(root, "下一页")!.props.onPress();
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
  assert.equal(h.sessionQueries.at(-1)?.page, 2);

  // Switch to 上游与日志 tab
  await act(async () => {
    findByAccessibilityLabel(root, "上游与日志")!.props.onPress();
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
  assert.ok(findByTestID(root, "billion-diagnostics-tab"));
  assert.match(JSON.stringify(root.toJSON()), /api\.anthropic\.com/);
  assert.match(JSON.stringify(root.toJSON()), /compress triggered/);

  // Test upstream connection
  await act(async () => {
    await findByAccessibilityLabel(root, "测试上游连接")!.props.onPress();
  });
  assert.ok(findByTestID(root, "billion-upstream-test-result"));
  assert.match(JSON.stringify(root.toJSON()), /HTTP 200/);

  // Copy logs
  await act(async () => {
    await findByAccessibilityLabel(root, "复制日志")!.props.onPress();
  });
  assert.equal(h.copiedTexts.at(-1), "[info] proxy ready\n[warn] compress triggered");
});

test("settings screen hides service management when enabled+valid, and shows escape hatch only when disabled/invalid with active process", async (t) => {
  // 1. Enabled + valid preferences -> NO escape hatch, NO service controls!
  const h1 = createHostHarness({ ...sampleStatus, enabled: true, phase: "running" });
  const rootEnabled = await mount(t, <DashboardSettings {...baseProps} />);
  assert.equal(findByTestID(rootEnabled, "billion-settings-escape-hatch"), undefined);
  assert.equal(findByTestID(rootEnabled, "billion-managed-service-panel"), undefined);
  assert.match(JSON.stringify(rootEnabled.toJSON()), /启动器配置/);

  // 2. Disabled + running background process -> escape hatch appears and can stop!
  await act(async () => {
    h1.pushStatus({ ...sampleStatus, enabled: false, phase: "running", revision: "rev-escape" });
  });
  assert.ok(findByTestID(rootEnabled, "billion-settings-escape-hatch"));
  const stopAction = findAllByType(rootEnabled, "SettingsAction").find((n) => n.props.label === "停止后台托管服务")!;
  await act(async () => { stopAction.props.onPress(); });
  const confirmAction = findAllByType(rootEnabled, "SettingsAction").find((n) => n.props.label === "确认停止服务")!;
  await act(async () => { await confirmAction.props.onPress(); });
  assert.deepEqual(h1.controlCalls, [{ action: "stop", revision: "rev-escape" }]);

  // 3. Disabled + already stopped -> escape hatch hides again!
  assert.equal(findByTestID(rootEnabled, "billion-settings-escape-hatch"), undefined);

  // 4. Enabled + invalid preferences + running process -> escape hatch still appears!
  createHostHarness({ ...sampleStatus, enabled: true, phase: "running" });
  globals.__billionHost.settings = {
    status: "invalid",
    error: "corrupt preferences",
    revision: "bad-1",
    saving: false,
    saveError: null,
    save: async () => false,
    reset: async () => true,
    reload: async () => {},
  };
  const rootInvalid = await mount(t, <DashboardSettings {...baseProps} />);
  assert.ok(findByTestID(rootInvalid, "billion-settings-escape-hatch"));
  assert.match(JSON.stringify(rootInvalid.toJSON()), /恢复启动器默认配置/);
});

test("contribute registers no composer pill, opens session detail directly via external browser, and routes alerts to native screen", async () => {
  const h = createHostHarness(sampleStatus);
  let command: PluginCommandCenterItemContribution | undefined;
  let notificationHandler: PluginNotificationOpenHandler | undefined;
  const removed: string[] = [];
  let openedSettingsId = "";
  let registeredScreen: any;

  const client = {
    addScreen: (entry: any) => { registeredScreen = entry; return () => removed.push("screen"); },
    addSidebarHeaderItem: () => () => removed.push("sidebar"),
    addCommandCenterItem: (entry: PluginCommandCenterItemContribution) => { command = entry; return () => removed.push("command"); },
    onNotificationOpen: (handler: PluginNotificationOpenHandler) => { notificationHandler = handler; return () => removed.push("notification"); },
    openSettings: (id: string) => { openedSettingsId = id; },
    addComposerPill() { assert.fail("composer pills are forbidden"); },
  } as unknown as PluginClientContext;

  const cleanup = contribute(client);
  assert.ok(registeredScreen);
  assert.equal(command?.context, "agent");

  // Command center success: opens external browser directly WITHOUT navigating away to screen!
  const openedScreens: Array<{ screenId: string; params?: Record<string, string> }> = [];
  const rpcCalls: any[] = [];
  await command!.onSelect({
    workspace: { id: "ws-1" },
    agent: { id: "ag-1" },
    rpc: async (_contract: any, input: any) => {
      rpcCalls.push(input);
      return { url: "https://client.test:42001/__bili/#/session/exact-1", sessionId: "exact-1", workspaceId: "ws-1" };
    },
    openScreen: (input: { screenId: string; params?: Record<string, string> }) => { openedScreens.push(input); },
  } as unknown as PluginAgentCommandContext);

  assert.deepEqual(rpcCalls, [{ workspaceId: "ws-1", agentId: "ag-1" }]);
  assert.deepEqual(h.externalUrls, ["https://client.test:42001/__bili/#/session/exact-1"]);
  assert.equal(openedScreens.length, 0);

  // Command center failure: opens native screen with sessionError feedback!
  await command!.onSelect({
    workspace: { id: "ws-1" },
    agent: { id: "ag-1" },
    rpc: async () => { throw new Error("会话尚未建立压缩记录"); },
    openScreen: (input: { screenId: string; params?: Record<string, string> }) => { openedScreens.push(input); },
  } as unknown as PluginAgentCommandContext);
  assert.equal(openedScreens.length, 1);
  assert.equal(openedScreens[0]?.screenId, screenId);
  assert.match(openedScreens[0]?.params?.sessionError ?? "", /会话尚未建立压缩记录/);

  // Notification open routes directly to native overview screen
  const notifScreens: any[] = [];
  notificationHandler!({
    event: { type: "opened", notificationId: "n1", data: { kind: serviceAlertNotificationKind } },
    openScreen: (input: any) => { notifScreens.push(input); },
    openSettings: () => { assert.fail("alert notification must open native screen, not settings"); },
  } as unknown as PluginNotificationOpenContext);
  assert.deepEqual(notifScreens, [{ screenId }]);

  // Unrelated notification ignored
  notificationHandler!({
    event: { type: "opened", notificationId: "n2", data: { kind: "other-alert" } },
    openScreen: () => { assert.fail("unrelated notification must not navigate"); },
  } as unknown as PluginNotificationOpenContext);

  // Screen component forwards onOpenSettings to client.openSettings(settingsScreenId)
  const el = registeredScreen.Component(baseProps);
  el.props.onOpenSettings();
  assert.equal(openedSettingsId, settingsScreenId);

  cleanup();
  assert.deepEqual(removed, ["notification", "command", "sidebar", "screen"]);
});

test("compact layout uses compact padding, theme tokens, and renders session error banner with fallback link", async (t) => {
  createHostHarness(sampleStatus);
  const root = await mount(
    t,
    <DashboardScreen
      {...baseProps}
      layout={{ compact: true, platform: "ios" }}
      params={{ sessionError: "弹窗被拦截", sessionUrl: "https://client.test:42001/__bili/#/session/s1", openedAt: "1" }}
    />,
  );
  const scroll = findAllByType(root, "ScrollView")[0]!;
  assert.equal(scroll.props.contentContainerStyle.padding, 14);
  assert.ok(findByTestID(root, "billion-session-command-error"));
  const links = findAllByType(root, "ExternalLink");
  assert.ok(links.some((link) => link.props.href === "https://client.test:42001/__bili/#/session/s1"));
  const json = JSON.stringify(root.toJSON());
  assert.match(json, /surface0/);
  assert.match(json, /foreground/);
});
