import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import type { AgentRef, PluginAgentPanelContribution, PluginClientContext, PluginCommandCenterItemContribution, PluginWorkspacePanelContribution, WorkspaceRef } from "@getpaseo/plugin/client";
import type { Observe } from "../client/panel";
import { preferencesSchema } from "../shared/settings";
import { WorkspaceFileActivityPanel, registerFileActivity, setClientAgents, setPaseo, setSettingsState, workspaceProps } from "./fixtures/host";
import { button, pick, picker } from "./fixtures/interactions";
import { fakeAgent, flush, page, record, tool, user } from "./fixtures/timeline";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Paseo = PluginClientContext["paseo"];
type WorkspaceContribution = Extract<PluginWorkspacePanelContribution, { context?: "workspace" }>;

function agentSnapshot(id: string, overrides: Partial<PluginAgentSnapshot> = {}): PluginAgentSnapshot {
  const hostId = overrides.hostId ?? "host";
  const workspaceId = overrides.workspaceId ?? "w";
  const ref: AgentRef = overrides.ref ?? { kind: "agent", key: `${hostId}:agent:${id}`, hostId, id };
  const workspace: WorkspaceRef = overrides.workspace ?? { kind: "workspace", key: `${hostId}:workspace:${workspaceId}`, hostId, id: workspaceId };
  return {
    ref,
    hostId,
    workspace,
    parentAgent: null,
    id,
    workspaceId,
    provider: "pi",
    status: "idle",
    backgroundWork: { count: 0 },
    background: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    lastActivityAt: "2026-01-01T00:00:00.000Z",
    title: "会话 " + id,
    cwd: "/workspace",
    model: null,
    currentModeId: null,
    thinkingOptionId: null,
    requiresAttention: false,
    attentionReason: null,
    parentAgentId: null,
    labels: {},
    metadata: {},
    ...overrides,
  };
}

function setup(agents: readonly PluginAgentSnapshot[] = []) {
  const refs: string[] = [];
  const released: string[] = [];
  const paseo = { agents: { ref(id: string) { refs.push(id); return { ...fakeAgent().agent, id }; } } } as unknown as Paseo;
  setPaseo(paseo);
  setClientAgents(agents);
  setSettingsState({ status: "ready", values: preferencesSchema.parse({}), revision: "r", saving: false, saveError: null, save: async () => true, reset: async () => true, reload: async () => {} });
  const observe: Observe = (agent, _, source) => {
    source.set({ status: "ready", partial: false, warning: "", records: [user(1, "turn-" + agent.id), record(tool("call-" + agent.id, { type: "read", filePath: agent.id + ".ts", content: "private body" }), 2, "turn-" + agent.id)] });
    return { retry() {}, async stop() { released.push(agent.id); } };
  };
  return { refs, released, observe, paseo };
}

function buttonText(root: ReactTestRenderer, label: string) {
  return button(root, label).findAll((node) => String(node.type) === "Text").map((node) => node.children.join("")).join("");
}

async function mount(component: React.ReactElement) {
  let root!: ReactTestRenderer;
  await act(async () => { root = create(component); await flush(); });
  return { root, async stop() { await act(async () => root.unmount()); } };
}

function registry() {
  const panels: { context: "workspace" | "agent"; id: string; locations: readonly string[] }[] = [];
  let workspace!: WorkspaceContribution;
  let command!: PluginCommandCenterItemContribution;
  const removed: string[] = [];
  const client = {
    addWorkspacePanel(value: WorkspaceContribution) { workspace = value; panels.push({ ...value, context: "workspace", locations: value.locations ?? ["workspace"] }); return () => { removed.push(value.id); }; },
    addAgentPanel(value: PluginAgentPanelContribution) { panels.push({ ...value, context: "agent", locations: value.locations ?? ["workspace"] }); return () => { removed.push(value.id); }; },
    addCommandCenterItem(value: PluginCommandCenterItemContribution) { command = value; return () => { removed.push(value.id); }; },
  } as PluginClientContext;
  return { client, panels, removed, get workspace() { return workspace; }, get command() { return command; } };
}

test("host + launcher includes the workspace contribution; current-agent command opens the exact agent panel", async () => {
  const host = registry(); const stop = registerFileActivity(host.client);
  // Mirrors the desktop launcher: agent-context registrations are excluded before location filtering.
  const launcher = host.panels.filter((panel) => panel.context === "workspace" && panel.locations.includes("explorer"));
  assert.deepEqual(launcher.map((panel) => panel.id), ["file-activity"]);
  assert.equal(new Set(host.panels.map((panel) => panel.id)).size, 2);
  const opened: unknown[] = [];
  const command = host.command;
  assert.ok(command.context === "agent");
  const context = {
    agent: { id: "agent-1" },
    workspaceLayout: { open: (...args: unknown[]) => opened.push(args) },
  } as unknown as Parameters<typeof command.onSelect>[0];
  await command.onSelect(context);
  assert.deepEqual(opened, [[
    { panelId: "file-activity-agent", params: { agentId: "agent-1" } },
    { placement: { type: "explorer" } },
  ]]);
  await stop(); await stop(); await command.onSelect(context);
  assert.equal(opened.length, 1);
  assert.deepEqual(host.removed.sort(), ["file-activity", "file-activity-agent", "file-activity-current"]);
});

test("registration failure rolls back previously registered launchers", async () => {
  let removed = 0;
  const client = { addWorkspacePanel() { return () => { removed++; }; }, addAgentPanel() { throw new Error("registration failed"); } } as unknown as PluginClientContext;
  assert.throws(() => registerFileActivity(client), /registration failed/);
  await flush(); assert.equal(removed, 1);
});

test("workspace directory filters by host, workspace and non-background, orders by createdAt asc, and formats labels", async () => {
  const host = setup([
    agentSnapshot("foreign-host", { hostId: "other-host", createdAt: "2026-01-01T00:00:01.000Z" }),
    agentSnapshot("foreign-workspace", { workspaceId: "other-w", createdAt: "2026-01-01T00:00:02.000Z" }),
    agentSnapshot("helper-bg", { background: true, createdAt: "2026-01-01T00:00:03.000Z" }),
    agentSnapshot("bbbb11112222", { title: null, provider: "codex", createdAt: "2026-01-01T00:02:00.000Z" }),
    agentSnapshot("aaaa11112222", { title: "修复构建", provider: "pi", createdAt: "2026-01-01T00:01:00.000Z" }),
    agentSnapshot("cccc11112222", { title: "已完成会话", status: "closed", createdAt: "2026-01-01T00:03:00.000Z" }),
  ]);
  const view = await mount(<WorkspaceFileActivityPanel {...workspaceProps()} observe={host.observe} />);
  await act(async () => button(view.root, "会话").props.onPress());
  const options = view.root.root
    .findAll((node) => String(node.type) === "Pressable" && typeof node.props.testID === "string" && node.props.testID.startsWith("file-activity-option-"))
    .map((node) => ({ testID: node.props.testID, label: node.props.accessibilityLabel }));
  assert.deepEqual(options, [
    { testID: "file-activity-option-", label: "选择会话" },
    { testID: "file-activity-option-aaaa11112222", label: "修复构建 · aaaa1111" },
    { testID: "file-activity-option-bbbb11112222", label: "codex · bbbb1111" },
    { testID: "file-activity-option-cccc11112222", label: "已完成会话 · cccc1111" },
  ]);
  await view.stop();
});

test("workspace panel requires an explicit choice for multiple agents, preserves per-agent views and restores selection", async () => {
  const agents = [
    agentSnapshot("a", { createdAt: "2026-01-01T00:01:00.000Z" }),
    agentSnapshot("b", { createdAt: "2026-01-01T00:02:00.000Z" }),
  ];
  const host = setup(agents); const props = workspaceProps(); let saved: unknown;
  props.tab.setState = (value) => { saved = value; };
  const view = await mount(<WorkspaceFileActivityPanel {...props} observe={host.observe} />);
  assert.deepEqual(host.refs, []); assert.match(JSON.stringify(view.root.toJSON()), /请选择要查看的会话/);
  await pick(view.root, "会话", "a");
  assert.equal(buttonText(view.root, "会话"), "会话 a · a");
  await act(async () => button(view.root, "全会话").props.onPress());
  await pick(view.root, "会话", "b");
  assert.equal(buttonText(view.root, "会话"), "会话 b · b");
  assert.equal(button(view.root, "最新轮").props.accessibilityState.checked, true);
  await pick(view.root, "排序", "path");
  await pick(view.root, "会话", "a");
  assert.equal(button(view.root, "全会话").props.accessibilityState.checked, true);
  assert.equal(picker(view.root, "排序").props.value, "time");
  assert.deepEqual(host.refs, ["a", "b", "a"]); assert.deepEqual(host.released, ["a", "b"]);
  assert.ok(!JSON.stringify(saved).includes("private body"));
  await view.stop();
  props.tab = { ...props.tab, state: saved };
  const restored = await mount(<WorkspaceFileActivityPanel {...props} observe={host.observe} />);
  assert.equal(buttonText(restored.root, "会话"), "会话 a · a");
  assert.equal(button(restored.root, "全会话").props.accessibilityState.checked, true);
  await restored.stop();
});

test("single-agent workspace auto-selects (ignoring background helpers); invalid persisted state falls back safely", async () => {
  const agents = [
    agentSnapshot("a"),
    agentSnapshot("bg-helper", { background: true }),
  ];
  for (const state of [null, { selectedAgentId: 123, views: { unsafe: "bad" } }]) {
    const host = setup(agents); const props = workspaceProps(); props.tab = { ...props.tab, state };
    const view = await mount(<WorkspaceFileActivityPanel {...props} observe={host.observe} />);
    assert.equal(buttonText(view.root, "会话"), "会话 a · a"); assert.deepEqual(host.refs, ["a"]);
    await view.stop();
  }
});

test("realtime agent additions and title updates sync automatically without manual refresh or restarting observation", async () => {
  const host = setup([]);
  const view = await mount(<WorkspaceFileActivityPanel {...workspaceProps()} observe={host.observe} />);
  assert.match(JSON.stringify(view.root.toJSON()), /当前工作区没有可用会话/);
  assert.equal(view.root.root.findAll((node) => String(node.type) === "Pressable" && node.props.accessibilityLabel === "重新读取会话列表").length, 0);
  assert.deepEqual(host.refs, []);

  // First session arrives -> auto-selects and starts observing.
  const first = agentSnapshot("first-agent-1", { title: null, provider: "pi", createdAt: "2026-01-01T00:01:00.000Z" });
  await act(async () => { setClientAgents([first]); await flush(); });
  assert.equal(buttonText(view.root, "会话"), "pi · first-ag");
  assert.deepEqual(host.refs, ["first-agent-1"]);

  // Title updates reactively -> label updates without restarting timeline subscription.
  const renamed = { ...first, title: "实时重命名" };
  await act(async () => { setClientAgents([renamed]); await flush(); });
  assert.equal(buttonText(view.root, "会话"), "实时重命名 · first-ag");
  assert.deepEqual(host.refs, ["first-agent-1"]);
  assert.deepEqual(host.released, []);

  // Second session arrives -> keeps first selected and immediately appears in picker.
  const second = agentSnapshot("second-agent-2", { title: "新建会话", createdAt: "2026-01-01T00:02:00.000Z" });
  await act(async () => { setClientAgents([renamed, second]); await flush(); });
  assert.equal(buttonText(view.root, "会话"), "实时重命名 · first-ag");
  assert.deepEqual(host.refs, ["first-agent-1"]);
  await pick(view.root, "会话", "second-agent-2");
  assert.equal(buttonText(view.root, "会话"), "新建会话 · second-a");
  assert.deepEqual(host.refs, ["first-agent-1", "second-agent-2"]);
  assert.deepEqual(host.released, ["first-agent-1"]);
  await view.stop();
});

test("archived or unavailable selection releases subscription, warns and never silently switches to another agent", async () => {
  const a = agentSnapshot("a", { createdAt: "2026-01-01T00:01:00.000Z" });
  const b = agentSnapshot("b", { createdAt: "2026-01-01T00:02:00.000Z" });
  const host = setup([a, b]);
  const view = await mount(<WorkspaceFileActivityPanel {...workspaceProps()} observe={host.observe} />);
  await pick(view.root, "会话", "a");
  assert.deepEqual(host.refs, ["a"]);

  // Selected agent is archived/removed -> releases observation, warns, does not switch to b.
  await act(async () => { setClientAgents([b]); await flush(); });
  assert.deepEqual(host.released, ["a"]);
  assert.deepEqual(host.refs, ["a"]);
  assert.equal(buttonText(view.root, "会话"), "所选会话（当前不可用）");
  assert.match(JSON.stringify(view.root.toJSON()), /所选会话当前不可用，请重新选择会话/);

  // User can explicitly switch to the remaining session.
  await pick(view.root, "会话", "b");
  assert.equal(buttonText(view.root, "会话"), "会话 b · b");
  assert.deepEqual(host.refs, ["a", "b"]);
  await view.stop();

  // Persisted unavailable selection when workspace has no agents shows specific empty warning.
  const emptyHost = setup([]);
  const props = workspaceProps();
  props.tab = { ...props.tab, state: { selectedAgentId: "missing", views: {} } };
  const emptyView = await mount(<WorkspaceFileActivityPanel {...props} observe={emptyHost.observe} />);
  assert.equal(buttonText(emptyView.root, "会话"), "所选会话（当前不可用）");
  assert.match(JSON.stringify(emptyView.root.toJSON()), /所选会话当前不可用，当前工作区没有其他可用会话/);
  assert.deepEqual(emptyHost.refs, []);
  await emptyView.stop();
});

test("plugin cleanup stops active workspace timeline subscriptions and blocks late observations", async () => {
  const agentA = fakeAgent();
  agentA.setRead(async () => page([user(1, "t1")]));
  const agentB = fakeAgent();
  let releasedA = false;
  agentA.setRelease(async () => { releasedA = true; });
  setPaseo({
    agents: {
      ref(id: string) {
        return id === "a" ? { ...agentA.agent, id } : { ...agentB.agent, id };
      },
    },
  } as unknown as Paseo);
  setSettingsState({ status: "ready", values: preferencesSchema.parse({}), revision: "r", saving: false, saveError: null, save: async () => true, reset: async () => true, reload: async () => {} });
  const a = agentSnapshot("a", { createdAt: "2026-01-01T00:01:00.000Z" });
  const b = agentSnapshot("b", { createdAt: "2026-01-01T00:02:00.000Z" });
  setClientAgents([a]);

  const host = registry();
  const stop = registerFileActivity(host.client);
  const Component = host.workspace.Component;
  const view = await mount(<Component {...workspaceProps()} />);
  assert.equal(agentA.calls.length, 1);

  await stop();
  assert.equal(releasedA, true);

  // Adding and selecting another agent after cleanup must not start a late observation.
  await act(async () => { setClientAgents([a, b]); await flush(); });
  await pick(view.root, "会话", "b");
  assert.equal(agentB.calls.length, 0);
  await view.stop();
});
