import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { build } from "esbuild";
import React, { StrictMode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginAgentCommandContext, PluginClientContext, PluginCommandCenterActionItem, PluginCommandCenterItemContribution, PluginNotificationOpenContext, PluginNotificationOpenHandler, PluginScreenProps } from "@getpaseo/plugin/client";
import { preferencesSchema } from "../shared/settings";
import { listDashboardWorkspaces, resolveDashboard, screenId } from "../shared/contracts";
import {
  serviceAlertNotificationKind,
  serviceControl,
  serviceStatus,
  serviceStatusSubscription,
  settingsScreenId,
  type ServiceStatus,
} from "../shared/managed-contracts";

const require = createRequire(import.meta.url);
const compiled = await build({
  stdin: { contents: `export { DashboardScreen, DashboardSidebar } from './screen'; export { DashboardSettings } from './settings'; export { default as contribute } from './index';`, resolveDir: new URL("../client", import.meta.url).pathname, loader: "tsx" },
  bundle: true, write: false, platform: "node", format: "cjs", jsx: "automatic", external: ["react", "react/jsx-runtime"],
  plugins: [{ name: "native-host", setup(builder) {
    builder.onResolve({ filter: /^(@getpaseo\/plugin\/client(?:\/ui)?|react-native)$/ }, (args) => ({ path: args.path, namespace: "test-host" }));
    builder.onLoad({ filter: /.*/, namespace: "test-host" }, (args) => ({ loader: "js", contents: args.path.endsWith("/client")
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
      : `import React from 'react'; const component = name => props => React.createElement(name, props, props.children);
        export const Text = component('Text'), View = component('View'), Pressable = component('Pressable'), ScrollView = component('ScrollView'), Icon = component('Icon'), ExternalLink = component('ExternalLink'), SidebarRow = component('SidebarRow');
        export const SettingsAction = component('SettingsAction'), SettingsCard = component('SettingsCard'), SettingsInput = component('SettingsInput'), SettingsRow = component('SettingsRow'), SettingsSection = component('SettingsSection'), SettingsSelect = component('SettingsSelect');` }));
  } }],
});
const module = { exports: {} as { DashboardScreen: React.ComponentType<PluginScreenProps>; DashboardSidebar: React.ComponentType<any>; DashboardSettings: React.ComponentType<any>; contribute(client: PluginClientContext): () => void } };
new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, module, module.exports);
const { DashboardScreen, DashboardSidebar, DashboardSettings, contribute } = module.exports;
type SubscriptionObserver = { event(payload: unknown): void; closed(error?: Error): void };
type SubscribeFn = (name: string, input: any, observer: SubscriptionObserver) => ((() => void) & { ready?: Promise<void> });
const globals = globalThis as typeof globalThis & { __billionHost: { rpc: Record<string, (input: any) => Promise<any>>; subscribe?: SubscribeFn; settings: any; external(url: string): Promise<void> }; IS_REACT_ACT_ENVIRONMENT: boolean };
globals.IS_REACT_ACT_ENVIRONMENT = true;
const props: PluginScreenProps = { params: {}, openScreen() {}, host: { id: "remote-host", label: "Host" }, layout: { compact: true, platform: "web" }, theme: { colors: {
  surface0: "surface0", surface1: "surface1", surface2: "surface2", border: "border", foreground: "foreground", foregroundMuted: "muted", accent: "accent", accentForeground: "accentText", statusSuccess: "success", statusWarning: "warning", statusDanger: "danger",
} } };
const target = { url: "https://client.test/__bili/#/session/exact", workspaceId: "w" };
const overview = { url: "https://client.test/__bili/", workspaceId: "w" };
function setup() {
  const calls: any[] = [];
  globals.__billionHost = { settings: {}, external: async () => {}, rpc: {
    [listDashboardWorkspaces.name]: async () => [{ id: "w", name: "Workspace" }, { id: "other", name: "Other" }],
    [resolveDashboard.name]: async (input) => { calls.push(input); return { ...(input.agentId ? target : overview), workspaceId: input.workspaceId }; },
  } };
  return calls;
}
function find(root: ReactTestRenderer, type: string, label?: string) {
  return root.root.findAll((node) => typeof node.type === "string" && node.type === type && (!label || node.props.label === label || node.props.accessibilityLabel === label))[0];
}
async function mount(t: { after(fn: () => Promise<void>): void }, element: React.ReactElement) {
  let root!: ReactTestRenderer; await act(async () => { root = create(element); });
  t.after(async () => { await act(async () => root.unmount()); }); return root;
}
test("sidebar opens overview and exposes active state", async (t) => {
  let location: any;
  const root = await mount(t, <DashboardSidebar {...props} currentScreen={{ screenId, params: {} }} openScreen={(value: any) => { location = value; }} />);
  assert.equal(find(root, "SidebarRow")!.props.active, true);
  find(root, "SidebarRow")!.props.onPress(); assert.equal(location.screenId, screenId);
  assert.match(location.params.openedAt, /^[0-9]+$/);
});
test("sidebar overview auto-opens once on its host without choosing between multiple workspaces", async (t) => {
  const calls = setup(); const opened: any[] = [];
  const root = await mount(t, <StrictMode><DashboardScreen {...props} navigation={{ openBrowser: (input) => { opened.push(input); }, openAgent() {}, openWorkspace() {} }} /></StrictMode>);
  assert.deepEqual(calls, [{ workspaceId: "w" }]);
  assert.deepEqual(opened, [{ ...overview, serverId: "remote-host" }]);
  assert.equal(find(root, "SettingsSelect", "工作区"), undefined);
  assert.equal(find(root, "SettingsAction", "查看 dashboard 总览"), undefined);
});
test("one session command route resolves exact detail and auto-opens desktop; strict effects do not strand loading", async (t) => {
  const calls = setup(); const opened: any[] = [];
  const root = await mount(t, <StrictMode><DashboardScreen {...props} params={{ agentId: "a", workspaceId: "w" }} navigation={{ openBrowser: (input) => { opened.push(input); }, openAgent() {}, openWorkspace() {} }} /></StrictMode>);
  assert.ok(calls.every((input) => input.agentId === "a" && input.workspaceId === "w"));
  assert.deepEqual(opened, [{ ...target, serverId: "remote-host" }]);
  assert.equal(find(root, "SettingsAction", "重新定位当前会话")!.props.disabled, false);
});
test("web/mobile detail auto-opens externally and retains a direct recovery link and theme tokens", async (t) => {
  setup(); const opened: string[] = [];
  globals.__billionHost.external = async (url) => { opened.push(url); };
  const root = await mount(t, <DashboardScreen {...props} layout={{ compact: true, platform: "ios" }} params={{ agentId: "a", workspaceId: "w" }} />);
  assert.deepEqual(opened, [target.url]);
  assert.equal(find(root, "ExternalLink")!.props.href, target.url);
  assert.equal(find(root, "SettingsAction", "在工作区浏览器重新打开"), undefined);
  assert.equal(find(root, "ScrollView")!.props.contentContainerStyle.padding, 16);
  assert.match(JSON.stringify(root.toJSON()), /surface0/); assert.match(JSON.stringify(root.toJSON()), /foreground/);
});
test("dashboard/desktop errors stay visible with explicit retries; no automatic external fallback", async (t) => {
  setup();
  globals.__billionHost.rpc[resolveDashboard.name] = async () => { throw new Error("unknown exact session"); };
  const root = await mount(t, <DashboardScreen {...props} params={{ agentId: "a", workspaceId: "w" }} />);
  assert.match(JSON.stringify(root.toJSON()), /unknown exact session/); assert.equal(find(root, "ExternalLink"), undefined);
  globals.__billionHost.rpc[resolveDashboard.name] = async () => target;
  await act(async () => find(root, "SettingsAction", "重新定位当前会话")!.props.onPress());
  assert.equal(find(root, "ExternalLink")!.props.href, target.url);
  await act(async () => root.update(<DashboardScreen {...props} params={{ agentId: "different", workspaceId: "w" }} navigation={{ openBrowser() { throw new Error("browser unavailable"); }, openAgent() {}, openWorkspace() {} }} />));
  assert.match(JSON.stringify(root.toJSON()), /browser unavailable/); assert.equal(find(root, "ExternalLink")!.props.href, target.url);
});
test("workspace list failures can retry, and empty lists cannot open overview", async (t) => {
  setup(); globals.__billionHost.rpc[listDashboardWorkspaces.name] = async () => { throw new Error("offline"); };
  const root = await mount(t, <DashboardScreen {...props} />);
  assert.match(JSON.stringify(root.toJSON()), /offline/);
  globals.__billionHost.rpc[listDashboardWorkspaces.name] = async () => [];
  await act(async () => find(root, "SettingsAction", "重新读取工作区")!.props.onPress());
  assert.match(JSON.stringify(root.toJSON()), /暂无可用工作区/);
  assert.equal(find(root, "ExternalLink"), undefined);
  assert.equal(find(root, "SettingsSelect", "工作区"), undefined);
  assert.equal(find(root, "SettingsAction", "重新读取工作区")!.props.disabled, false);
});
test("multiple instances never auto-open and selection re-resolves the chosen instance", async (t) => {
  setup(); const opened: any[] = [], calls: any[] = [];
  const instances = ["http://127.0.0.1:9001", "http://127.0.0.1:9002"];
  globals.__billionHost.rpc[resolveDashboard.name] = async (input) => {
    calls.push(input); return input.instanceOrigin ? target : { instances, workspaceId: "w" };
  };
  const root = await mount(t, <StrictMode><DashboardScreen {...props} params={{ agentId: "a", workspaceId: "w" }}
    navigation={{ openBrowser: (input) => { opened.push(input); }, openAgent() {}, openWorkspace() {} }} /></StrictMode>);
  assert.deepEqual(opened, []); assert.equal(find(root, "ExternalLink"), undefined);
  assert.equal(find(root, "SettingsAction", "打开选定实例")!.props.disabled, true);
  const selector = find(root, "SettingsSelect", "实例")!;
  assert.equal(selector.props.value, ""); assert.equal(selector.props.options.length, 3);
  await act(async () => selector.props.onValueChange(instances[1]));
  assert.equal(find(root, "SettingsAction", "打开选定实例")!.props.disabled, false);
  await act(async () => find(root, "SettingsAction", "打开选定实例")!.props.onPress());
  assert.deepEqual(calls.at(-1), { workspaceId: "w", agentId: "a", instanceOrigin: instances[1] });
  assert.deepEqual(opened, [{ ...target, serverId: "remote-host" }]);
  assert.equal(find(root, "SettingsSelect", "实例"), undefined);
});
test("instance choices show PID, startup and identity, and bind selection to that identity", async (t) => {
  setup(); const calls: any[] = [], opened: any[] = [];
  const details = [
    { origin: "http://127.0.0.1:9001", instanceId: "instance-a", pid: 123, startedAt: 1700000000000 },
    { origin: "http://127.0.0.1:9002", instanceId: "instance-b", pid: 456, startedAt: 1700000001000 },
  ];
  globals.__billionHost.rpc[resolveDashboard.name] = async (input) => {
    calls.push(input);
    if (input.instanceOrigin) throw new Error("所选地址的实例身份已改变或无法验证");
    return { instances: details.map((entry) => entry.origin), instanceDetails: details, workspaceId: "w" };
  };
  const root = await mount(t, <DashboardScreen {...props} params={{ agentId: "a", workspaceId: "w" }}
    navigation={{ openBrowser: (input) => { opened.push(input); }, openAgent() {}, openWorkspace() {} }} />);
  const selector = find(root, "SettingsSelect", "实例")!;
  assert.match(selector.props.options[1].label, /PID 123.*2023-11-14T22:13:20.000Z.*ID instance-a/);
  assert.match(selector.props.options[2].label, /PID 456/);
  assert.match(JSON.stringify(root.toJSON()), /可读取同一会话不代表它属于该进程/);
  await act(async () => selector.props.onValueChange(details[1]!.origin));
  await act(async () => find(root, "SettingsAction", "打开选定实例")!.props.onPress());
  assert.deepEqual(calls.at(-1), { workspaceId: "w", agentId: "a", instanceOrigin: details[1]!.origin, instanceKey: "instance-b/456/1700000001000" });
  assert.match(JSON.stringify(root.toJSON()), /实例身份已改变/); assert.deepEqual(opened, []);
});
test("overview only asks for an instance; failed choices can rediscover or recover in another browser workspace", async (t) => {
  setup();
  globals.__billionHost.rpc[resolveDashboard.name] = async (input) => {
    if (input.instanceOrigin) throw new Error("实例记录已改变");
    return { instances: ["http://127.0.0.1:9001", "http://127.0.0.1:9002"], workspaceId: input.workspaceId };
  };
  const root = await mount(t, <DashboardScreen {...props} />);
  assert.ok(find(root, "SettingsSelect", "实例"));
  assert.equal(find(root, "SettingsSelect", "工作区"), undefined);
  await act(async () => find(root, "SettingsSelect", "实例")!.props.onValueChange("http://127.0.0.1:9002"));
  await act(async () => find(root, "SettingsAction", "打开选定实例")!.props.onPress());
  assert.match(JSON.stringify(root.toJSON()), /实例记录已改变/); assert.equal(find(root, "ExternalLink"), undefined);
  await act(async () => find(root, "SettingsAction", "重新读取工作区")!.props.onPress());
  assert.ok(find(root, "SettingsSelect", "实例"));
  assert.equal(find(root, "SettingsSelect", "实例")!.props.value, "");
  await act(async () => find(root, "SettingsSelect", "实例")!.props.onValueChange("http://127.0.0.1:9001"));
  await act(async () => find(root, "SettingsAction", "打开选定实例")!.props.onPress());
  await act(async () => find(root, "SettingsSelect", "工作区")!.props.onValueChange("other"));
  assert.equal(find(root, "SettingsSelect", "实例")!.props.value, "");
  assert.equal(find(root, "SettingsSelect", "工作区"), undefined);
});
test("web overview automatically opens its global URL, not a second workspace-selection screen", async (t) => {
  const calls = setup(); const opened: string[] = [];
  globals.__billionHost.external = async (url) => { opened.push(url); };
  const root = await mount(t, <StrictMode><DashboardScreen {...props} /></StrictMode>);
  assert.deepEqual(calls, [{ workspaceId: "w" }]);
  assert.deepEqual(opened, [overview.url]);
  assert.equal(find(root, "SettingsSelect"), undefined);
});
test("blocked external opening preserves an explicit user-gesture link and retry", async (t) => {
  setup(); let attempts = 0;
  globals.__billionHost.external = async () => { attempts++; throw new Error("popup blocked"); };
  const root = await mount(t, <DashboardScreen {...props} params={{ agentId: "a", workspaceId: "w" }} />);
  assert.equal(attempts, 1); assert.match(JSON.stringify(root.toJSON()), /popup blocked/);
  assert.equal(find(root, "ExternalLink")!.props.href, target.url);
  assert.equal(find(root, "SettingsAction", "重新定位当前会话")!.props.disabled, false);
  globals.__billionHost.external = async () => { attempts++; };
  await act(async () => find(root, "SettingsAction", "重新定位当前会话")!.props.onPress());
  assert.equal(attempts, 2); assert.doesNotMatch(JSON.stringify(root.toJSON()), /popup blocked/);
});
test("overview browser failure exposes an optional workspace recovery, with immediate reopening", async (t) => {
  const calls = setup(); const opened: any[] = [], external: string[] = [];
  globals.__billionHost.external = async (url) => { external.push(url); };
  const root = await mount(t, <DashboardScreen {...props} navigation={{ openBrowser: (input) => {
    if (input.workspaceId === "w") throw new Error("workspace tab unavailable");
    opened.push(input);
  }, openAgent() {}, openWorkspace() {} }} />);
  assert.match(JSON.stringify(root.toJSON()), /workspace tab unavailable/);
  assert.equal(find(root, "SettingsSelect", "工作区")!.props.value, "w");
  assert.deepEqual(external, []);
  await act(async () => find(root, "SettingsSelect", "工作区")!.props.onValueChange("other"));
  assert.deepEqual(calls, [{ workspaceId: "w" }, { workspaceId: "other" }]);
  assert.deepEqual(opened, [{ ...overview, workspaceId: "other", serverId: "remote-host" }]);
  assert.equal(find(root, "SettingsSelect", "工作区"), undefined);
});
test("a missing session command workspace is an error, not an invitation to select a different workspace", async (t) => {
  const calls = setup(); const opened: string[] = [];
  globals.__billionHost.external = async (url) => { opened.push(url); };
  globals.__billionHost.rpc[listDashboardWorkspaces.name] = async () => { assert.fail("must not guess a workspace"); };
  const root = await mount(t, <DashboardScreen {...props} params={{ agentId: "a" }} />);
  assert.match(JSON.stringify(root.toJSON()), /缺少会话工作区/);
  assert.deepEqual(calls, []); assert.deepEqual(opened, []);
  assert.equal(find(root, "SettingsSelect"), undefined);
});
test("a late overview workspace list cannot navigate back to a previous host", async (t) => {
  const calls = setup(); const opened: any[] = []; let finish!: (values: { id: string; name: string }[]) => void; let reads = 0;
  globals.__billionHost.rpc[listDashboardWorkspaces.name] = async () => ++reads === 1
    ? new Promise((yes) => { finish = yes; }) : [{ id: "new-workspace", name: "New" }];
  const navigation = { openBrowser: (value: any) => { opened.push(value); }, openAgent() {}, openWorkspace() {} };
  const root = await mount(t, <DashboardScreen {...props} navigation={navigation} />);
  await act(async () => root.update(<DashboardScreen {...props} host={{ id: "new-host", label: "New" }} navigation={navigation} />));
  await act(async () => finish([{ id: "old-workspace", name: "Old" }]));
  assert.deepEqual(calls, [{ workspaceId: "new-workspace" }]);
  assert.deepEqual(opened, [{ ...overview, workspaceId: "new-workspace", serverId: "new-host" }]);
});
const reentryRoutes: PluginScreenProps["params"][] = [{}, { agentId: "a", workspaceId: "w" }];
for (const route of reentryRoutes) {
  test(`a new entry marker reopens the same ${"agentId" in route ? "detail" : "overview"} route directly`, async (t) => {
    setup(); const opened: string[] = [];
    globals.__billionHost.external = async (url) => { opened.push(url); };
    const root = await mount(t, <DashboardScreen {...props} params={{ ...route, openedAt: "1" }} />);
    await act(async () => root.update(<DashboardScreen {...props} params={{ ...route, openedAt: "2" }} />));
    assert.deepEqual(opened, ["agentId" in route ? target.url : overview.url, "agentId" in route ? target.url : overview.url]);
  });
}
test("late route/host results cannot open a previous session", async (t) => {
  setup(); const opened: any[] = []; let finish!: (value: typeof target) => void;
  globals.__billionHost.rpc[resolveDashboard.name] = async ({ agentId }) => agentId === "old" ? new Promise((yes) => { finish = yes; }) : target;
  const navigation = { openBrowser: (value: any) => opened.push(value), openAgent() {}, openWorkspace() {} };
  const root = await mount(t, <DashboardScreen {...props} params={{ agentId: "old", workspaceId: "w" }} navigation={navigation} />);
  await act(async () => root.update(<DashboardScreen {...props} host={{ id: "new-host", label: "New" }} params={{ agentId: "new", workspaceId: "w" }} navigation={navigation} />));
  await act(async () => finish({ ...target, url: "https://old.test" }));
  assert.deepEqual(opened, [{ ...target, serverId: "new-host" }]);
});
function commandHost() {
  const commands: PluginCommandCenterItemContribution[] = [], notifications: PluginNotificationOpenHandler[] = [], removed: string[] = [];
  const client = {
    rpc() { assert.fail("Command Center registration must not poll agents or call RPCs"); },
    openScreen() { assert.fail("must use the selected command host, not the client entry host"); },
    addComposerPill() { assert.fail("session entry must not occupy the composer"); },
    addScreen: () => () => { removed.push("screen"); },
    addSidebarHeaderItem: () => () => { removed.push("sidebar"); },
    addCommandCenterItem(value: PluginCommandCenterItemContribution) { commands.push(value); return () => { removed.push("command"); }; },
    onNotificationOpen(handler: PluginNotificationOpenHandler) { notifications.push(handler); return () => { removed.push("notification"); }; },
  } as unknown as PluginClientContext;
  return { client, commands, notifications, removed };
}
function notificationContext(data: Record<string, any> | undefined, openSettings: (id: string) => void) {
  return {
    event: { type: "opened", notificationId: "notif-1", data },
    openSettings,
  } as unknown as PluginNotificationOpenContext;
}
function sessionContext(agentId: string, workspaceId: string, openScreen: PluginAgentCommandContext["openScreen"]) {
  return { context: "agent", agent: { id: agentId }, workspace: { id: workspaceId }, openScreen } as PluginAgentCommandContext;
}
test("session command is agent-scoped and reads the current selection without polling or pills", async (t) => {
  const { client, commands } = commandHost();
  const stop = contribute(client); t.after(stop);
  assert.equal(commands.length, 1);
  const command = commands[0]!;
  assert.equal(command.id, "billion-context-session");
  assert.match(command.title, /Billion Context.*当前会话详情/);
  assert.ok(command.keywords?.includes("上下文详情"));
  if (command.context !== "agent") assert.fail("must be hidden outside an agent context");
  const screens: any[] = [];
  await command.onSelect(sessionContext("first-agent", "first-workspace", (input) => { screens.push(input); }));
  await command.onSelect(sessionContext("current-agent", "current-workspace", (input) => { screens.push(input); }));
  assert.deepEqual(screens.map(({ screenId: id, params }) => ({ screenId: id, agentId: params.agentId, workspaceId: params.workspaceId })), [
    { screenId, agentId: "first-agent", workspaceId: "first-workspace" },
    { screenId, agentId: "current-agent", workspaceId: "current-workspace" },
  ]);
  for (const screen of screens) assert.match(screen.params.openedAt, /^[0-9]+$/);
  stop();
  await command.onSelect(sessionContext("stale", "stale", () => { assert.fail("stopped command must not navigate"); }));
  assert.equal(screens.length, 2);
});
test("Command Center selection directly opens the exact session in its workspace and selected host", async (t) => {
  const calls = setup(), { client, commands } = commandHost(), opened: any[] = [];
  const stop = contribute(client); t.after(stop);
  const command = commands[0]!;
  if (command.context !== "agent") assert.fail("agent command required");
  let location!: Parameters<PluginAgentCommandContext["openScreen"]>[0];
  await command.onSelect(sessionContext("selected-agent", "selected-workspace", (input) => { location = input; }));
  assert.equal(location.screenId, screenId);
  globals.__billionHost.rpc[listDashboardWorkspaces.name] = async () => { assert.fail("detail must not prompt for a workspace"); };
  const root = await mount(t, <DashboardScreen {...props} host={{ id: "selected-host", label: "Selected" }}
    params={location.params ?? {}} navigation={{ openBrowser: (input) => { opened.push(input); }, openAgent() {}, openWorkspace() {} }} />);
  assert.deepEqual(calls, [{ agentId: "selected-agent", workspaceId: "selected-workspace" }]);
  assert.deepEqual(opened, [{ ...target, workspaceId: "selected-workspace", serverId: "selected-host" }]);
  assert.equal(find(root, "SettingsSelect"), undefined);
});
test("client contribution removes notification/command/sidebar/screen once and rolls back partial registration", async () => {
  const { client, commands, removed } = commandHost();
  const stop = contribute(client); stop(); stop(); assert.deepEqual(removed, ["notification", "command", "sidebar", "screen"]);
  assert.throws(() => contribute({ ...client, addSidebarHeaderItem() { throw new Error("registration failed"); } }));
  assert.deepEqual(removed, ["notification", "command", "sidebar", "screen", "screen"]);
  let partial!: PluginCommandCenterItemContribution;
  assert.throws(() => contribute({ ...client, addCommandCenterItem(value: PluginCommandCenterItemContribution | PluginCommandCenterActionItem) {
    if (!("action" in value)) partial = value;
    throw new Error("command registration failed");
  } }));
  assert.deepEqual(removed.slice(-2), ["sidebar", "screen"]);
  assert.throws(() => contribute({ ...client, onNotificationOpen() { throw new Error("notification registration failed"); } }));
  assert.deepEqual(removed.slice(-3), ["command", "sidebar", "screen"]);
  for (const command of [...commands, partial]) {
    if (command.context !== "agent") assert.fail("agent command required");
    await command.onSelect(sessionContext("a", "w", () => { assert.fail("removed command must not navigate"); }));
  }
});
test("onNotificationOpen opens Billion Context settings only for matching alerts and stops after cleanup", async (t) => {
  const { client, notifications } = commandHost();
  const stop = contribute(client); t.after(stop);
  assert.equal(notifications.length, 1);
  const opened: string[] = [];
  await notifications[0]!(notificationContext({ kind: serviceAlertNotificationKind }, (id) => { opened.push(id); }));
  assert.deepEqual(opened, [settingsScreenId]);
  await notifications[0]!(notificationContext({ kind: "other-feature-alert" }, (id) => { opened.push(id); }));
  await notifications[0]!(notificationContext(undefined, (id) => { opened.push(id); }));
  assert.deepEqual(opened, [settingsScreenId]);
  stop();
  await notifications[0]!(notificationContext({ kind: serviceAlertNotificationKind }, (id) => { opened.push(id); }));
  assert.deepEqual(opened, [settingsScreenId]);
});
function settingsHost() {
  const saves: any[] = [], controls: any[] = [], statusReads: any[] = [];
  const state: any = { status: "ready", revision: "v1", values: preferencesSchema.parse({}), saving: false, saveError: null,
    save: async (values: unknown, revision: string) => { saves.push({ values, revision }); state.saveError = "revision conflict"; return false; }, reload: async () => {}, reset: async () => true };
  const service: ServiceStatus = { enabled: true, busy: false, revision: "r1", phase: "running", origin: "http://127.0.0.1:42001", port: 42001, pid: 1234, instanceId: "owned-instance", startedAt: 1700000000000, version: "0.1.215" };
  const activeSubs = new Set<{ input: any; observer: SubscriptionObserver }>();
  const subscriptionHistory: { name: string; input: any; released: boolean }[] = [];
  let failSubscribe: Error | undefined;
  let manualInitialPush = false;
  const subscribe: SubscribeFn = (name, input, observer) => {
    const entry = { name, input, released: false };
    subscriptionHistory.push(entry);
    if (name !== serviceStatusSubscription.name) throw new Error("unexpected subscription: " + name);
    const live = { input, observer };
    activeSubs.add(live);
    const ready = failSubscribe
      ? Promise.reject(failSubscribe)
      : Promise.resolve().then(() => {
        if (!entry.released && !manualInitialPush) observer.event({ ...service });
      });
    const release = Object.assign(() => {
      entry.released = true;
      activeSubs.delete(live);
    }, { ready });
    return release;
  };
  globals.__billionHost = { settings: state, subscribe, rpc: {
    [serviceStatus.name]: async (input) => { statusReads.push(input); return { ...service }; },
    [serviceControl.name]: async (input) => { controls.push(input); return { ...service, revision: "r2" }; },
  }, external: async () => {} };
  return {
    state,
    saves,
    service,
    controls,
    statusReads,
    activeSubs,
    subscriptionHistory,
    setFailSubscribe(error?: Error) { failSubscribe = error; },
    setManualInitialPush(value: boolean) { manualInitialPush = value; },
    push(next: ServiceStatus) { for (const sub of [...activeSubs]) sub.observer.event({ ...next }); },
    closeAll(error?: Error) { for (const sub of [...activeSubs]) sub.observer.closed(error); },
  };
}
function findByTestId(root: ReactTestRenderer, testID: string) {
  return root.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID)[0];
}
test("launcher settings preserve draft/revision on save failure and remote updates, without duplicate top heading", async (t) => {
  const { state, saves } = settingsHost(); const root = await mount(t, <DashboardSettings {...props} />);
  assert.equal(find(root, "SettingsSection", "Billion Context"), undefined);
  assert.equal(findByTestId(root, "zeonest-kit-save")!.props.disabled, true);
  await act(async () => find(root, "SettingsInput", "Bili 可执行文件")!.props.onChangeText(""));
  await act(async () => findByTestId(root, "zeonest-kit-save")!.props.onPress()); assert.equal(saves.length, 0);
  assert.ok(findByTestId(root, "zeonest-kit-settings-validation-error"));
  await act(async () => find(root, "SettingsInput", "Bili 可执行文件")!.props.onChangeText("/my/bin/bili"));
  await act(async () => findByTestId(root, "zeonest-kit-save")!.props.onPress());
  assert.deepEqual(saves, [{ values: { serverOrigin: "", biliCommand: "/my/bin/bili", browserOrigin: "" }, revision: "v1" }]);
  await act(async () => root.update(<DashboardSettings {...props} />));
  assert.match(JSON.stringify(root.toJSON()), /revision conflict/);
  assert.equal(find(root, "SettingsInput", "Bili 可执行文件")!.props.initialValue, "/my/bin/bili");
  // Remote revision advances while dirty: draft stays protected and save is blocked until discard/reload
  state.revision = "v2"; state.values = preferencesSchema.parse({ biliCommand: "/other/bili" });
  await act(async () => root.update(<DashboardSettings {...props} />));
  assert.equal(findByTestId(root, "zeonest-kit-save")!.props.disabled, true);
  assert.equal(find(root, "SettingsInput", "Bili 可执行文件")!.props.initialValue, "/my/bin/bili");
  await act(async () => findByTestId(root, "zeonest-kit-discard")!.props.onPress());
  assert.equal(find(root, "SettingsInput", "Bili 可执行文件")!.props.initialValue, "/other/bili");
  await act(async () => findByTestId(root, "zeonest-kit-defaults")!.props.onPress());
  assert.equal(find(root, "SettingsInput", "Bili 可执行文件")!.props.initialValue, "bili");
});
test("managed settings remove legacy server address and retain client port template validation", async (t) => {
  const { saves } = settingsHost(); const root = await mount(t, <DashboardSettings {...props} />);
  assert.equal(find(root, "SettingsInput", "宿主侧实例地址"), undefined);
  assert.match(find(root, "SettingsRow", "总览与会话详情入口")!.props.hint, /Command Center/);
  await act(async () => find(root, "SettingsInput", "客户端访问地址（可选）")!.props.onChangeText(" https://my-host:{port}/// "));
  await act(async () => findByTestId(root, "zeonest-kit-save")!.props.onPress());
  assert.deepEqual(saves, [{ values: { serverOrigin: "", biliCommand: "bili", browserOrigin: "https://my-host:{port}" }, revision: "v1" }]);
  await act(async () => find(root, "SettingsInput", "客户端访问地址（可选）")!.props.onChangeText("http://{port}.test"));
  await act(async () => findByTestId(root, "zeonest-kit-save")!.props.onPress());
  assert.equal(saves.length, 1); assert.match(JSON.stringify(root.toJSON()), /端口可用/);
});
test("configuration subscribes to live status without 3s polling, updates in real time, and retains manual refresh", async (t) => {
  const host = settingsHost(); const root = await mount(t, <StrictMode><DashboardSettings {...props} /></StrictMode>);
  assert.equal(host.statusReads.length, 0);
  assert.equal(host.activeSubs.size, 1);
  assert.match(find(root, "SettingsRow", "服务运行状态")!.props.hint, /运行中.*实时同步/);
  assert.equal(find(root, "SettingsRow", "固定服务地址")!.props.hint, "http://127.0.0.1:42001");
  assert.match(find(root, "SettingsRow", "进程与版本")!.props.hint, /PID 1234.*0.1.215/);
  assert.match(find(root, "SettingsRow", "实例身份")!.props.hint, /owned-instance.*2023-11-14/);
  assert.match(JSON.stringify(root.toJSON()), /服务独立于插件生命周期/); assert.equal(find(root, "SettingsAction", "启动服务")!.props.disabled, true);
  // Real-time push updates UI without manual refresh
  await act(async () => host.push({ ...host.service, revision: "r2", phase: "error", error: "实时推送异常", pid: undefined }));
  assert.match(find(root, "SettingsRow", "服务运行状态")!.props.hint, /服务未就绪/);
  assert.match(JSON.stringify(root.toJSON()), /实时推送异常/);
  assert.equal(host.statusReads.length, 0);
  // Manual refresh explicitly invokes serviceStatus RPC
  await act(async () => find(root, "SettingsAction", "刷新服务状态")!.props.onPress());
  assert.equal(host.statusReads.length, 1);
  // Unmounting releases the subscription cleanly
  await act(async () => root.unmount());
  assert.equal(host.activeSubs.size, 0);
  assert.equal(host.subscriptionHistory.at(-1)?.released, true);
});
test("forced port change requires a second explicit confirmation and sends the viewed revision", async (t) => {
  const { controls } = settingsHost(); const root = await mount(t, <DashboardSettings {...props} />);
  await act(async () => find(root, "SettingsAction", "强制更换端口")!.props.onPress()); assert.deepEqual(controls, []);
  assert.match(JSON.stringify(root.toJSON()), /旧 Pi 仍持有旧地址/);
  await act(async () => find(root, "SettingsAction", "取消服务操作")!.props.onPress()); assert.deepEqual(controls, []);
  await act(async () => find(root, "SettingsAction", "强制更换端口")!.props.onPress());
  await act(async () => find(root, "SettingsAction", "确认强制更换端口")!.props.onPress());
  assert.deepEqual(controls, [{ action: "rotate", revision: "r1", confirmPortChange: true }]);
  assert.match(JSON.stringify(root.toJSON()), /端口已更换/);
});
test("disabled feature still exposes status/explicit stop but not startup/restart/rotation", async (t) => {
  const { service, controls } = settingsHost(); service.enabled = false;
  const root = await mount(t, <DashboardSettings {...props} />);
  for (const label of ["启动服务", "重启服务", "强制更换端口"]) assert.equal(find(root, "SettingsAction", label)!.props.disabled, true);
  assert.equal(find(root, "SettingsAction", "停止服务")!.props.disabled, false);
  await act(async () => find(root, "SettingsAction", "停止服务")!.props.onPress());
  await act(async () => find(root, "SettingsAction", "确认停止服务")!.props.onPress()); assert.deepEqual(controls, [{ action: "stop", revision: "r1" }]);
});
test("subscription errors and disconnects expose retry reconnection while preserving manual refresh and control error reporting", async (t) => {
  const host = settingsHost();
  host.setFailSubscribe(new Error("test subscription unavailable"));
  const root = await mount(t, <DashboardSettings {...props} />);
  assert.match(JSON.stringify(root.toJSON()), /test subscription unavailable/);
  assert.ok(find(root, "SettingsAction", "重新连接实时状态"));
  // Manual refresh still works even while subscription failed
  globals.__billionHost.rpc[serviceStatus.name] = async () => ({ enabled: true, busy: false, revision: "r3", phase: "stopped" });
  await act(async () => find(root, "SettingsAction", "刷新服务状态")!.props.onPress());
  assert.match(find(root, "SettingsRow", "服务运行状态")!.props.hint, /已手动停止/);
  // Retry reconnects subscription with a new attempt input and clears the retry banner
  host.setFailSubscribe(undefined);
  await act(async () => find(root, "SettingsAction", "重新连接实时状态")!.props.onPress());
  assert.equal(host.subscriptionHistory.at(-1)?.input.attempt, 1);
  assert.equal(find(root, "SettingsAction", "重新连接实时状态"), undefined);
  assert.match(find(root, "SettingsRow", "服务运行状态")!.props.hint, /运行中.*实时同步/);
  // Closed subscription shows reconnect action again
  await act(async () => host.closeAll());
  assert.match(JSON.stringify(root.toJSON()), /实时状态订阅已断开/);
  assert.ok(find(root, "SettingsAction", "重新连接实时状态"));
  // Control failure remains visible
  await act(async () => find(root, "SettingsAction", "刷新服务状态")!.props.onPress());
  globals.__billionHost.rpc[serviceControl.name] = async () => { throw new Error("test revision changed"); };
  await act(async () => find(root, "SettingsAction", "启动服务")!.props.onPress()); assert.match(JSON.stringify(root.toJSON()), /test revision changed/);
});
test("confirmation is discarded when a live subscription update changes service revision", async (t) => {
  const host = settingsHost(); const root = await mount(t, <DashboardSettings {...props} />);
  await act(async () => find(root, "SettingsAction", "重启服务")!.props.onPress()); assert.ok(find(root, "SettingsAction", "确认重启服务"));
  await act(async () => host.push({ ...host.service, revision: "r2" }));
  assert.equal(find(root, "SettingsAction", "确认重启服务"), undefined);
});
test("old host subscription and late refresh responses cannot overwrite the newly selected host", async (t) => {
  const host = settingsHost(); host.setManualInitialPush(true);
  let releaseRefresh!: (value: ServiceStatus) => void;
  globals.__billionHost.rpc[serviceStatus.name] = () => new Promise((resolve) => { releaseRefresh = resolve; });
  const root = await mount(t, <DashboardSettings {...props} />);
  const oldSub = [...host.activeSubs][0]!;
  await act(async () => { find(root, "SettingsAction", "刷新服务状态")!.props.onPress(); });
  host.setManualInitialPush(false);
  host.service.origin = "http://127.0.0.1:45000"; host.service.port = 45000;
  await act(async () => root.update(<DashboardSettings {...props} host={{ id: "new-host", label: "New" }} />));
  assert.equal(host.subscriptionHistory[0]!.released, true);
  await act(async () => {
    oldSub.observer.event({ ...host.service, origin: "http://127.0.0.1:42001", port: 42001 });
    releaseRefresh({ ...host.service, origin: "http://127.0.0.1:42001", port: 42001 });
  });
  assert.equal(find(root, "SettingsRow", "固定服务地址")!.props.hint, "http://127.0.0.1:45000");
});
test("invalid settings have explicit reset and reload even with business disabled", async (t) => {
  const { state } = settingsHost(); state.status = "invalid"; state.error = "invalid origin";
  const root = await mount(t, <DashboardSettings {...props} />);
  assert.ok(findByTestId(root, "zeonest-kit-settings-invalid-reset")); assert.ok(findByTestId(root, "zeonest-kit-settings-error-reload"));
});
