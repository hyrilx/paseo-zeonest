import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import type {
  AgentRef,
  PluginAgentPanelContribution,
  PluginClientContext,
  PluginClientSlashCommandContribution,
  PluginCommandCenterItemContribution,
  PluginWorkspaceLayoutState,
  PluginWorkspacePanelContribution,
  WorkspaceRef,
} from "@getpaseo/plugin/client";
import type { Observe } from "../client/panel";
import { preferencesSchema } from "../shared/settings";
import {
  WorkspaceFileActivityPanel,
  registerFileActivity,
  selectFocusedAgentId,
  setClientAgents,
  setLayoutState,
  setPaseo,
  setSettingsState,
  setWorkspaceSnapshot,
  workspaceProps,
} from "./fixtures/host";
import { button, pick, picker } from "./fixtures/interactions";
import { fakeAgent, flush, page, record, tool, user } from "./fixtures/timeline";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Paseo = PluginClientContext["paseo"];
type WorkspaceContribution = Extract<PluginWorkspacePanelContribution, { context?: "workspace" }>;

const emptyLayout: PluginWorkspaceLayoutState = {
  panes: [],
  tabs: [],
  focusedPaneId: null,
  focusedTabId: null,
  explorer: { visible: true },
};

function agentLayout(agentId: string): PluginWorkspaceLayoutState {
  return {
    panes: [{ id: "main-1", kind: "main", tabIds: ["tab-agent"], activeTabId: "tab-agent" }],
    tabs: [
      {
        id: "tab-agent",
        paneId: "main-1",
        panelId: "paseo/agent",
        params: { agentId },
        locations: ["workspace"],
        title: "Agent",
        modified: false,
      },
    ],
    focusedPaneId: "main-1",
    focusedTabId: "tab-agent",
    explorer: { visible: true },
  };
}

function fileLayout(): PluginWorkspaceLayoutState {
  return {
    panes: [{ id: "main-1", kind: "main", tabIds: ["tab-file"], activeTabId: "tab-file" }],
    tabs: [
      {
        id: "tab-file",
        paneId: "main-1",
        panelId: "paseo/file",
        params: { path: "README.md" },
        locations: ["workspace"],
        title: "README.md",
        modified: false,
      },
    ],
    focusedPaneId: "main-1",
    focusedTabId: "tab-file",
    explorer: { visible: true },
  };
}

function agentSnapshot(id: string, overrides: Partial<PluginAgentSnapshot> = {}): PluginAgentSnapshot {
  const hostId = overrides.hostId ?? "host";
  const workspaceId = overrides.workspaceId ?? "w";
  const ref: AgentRef = overrides.ref ?? { kind: "agent", key: `${hostId}:agent:${id}`, hostId, id };
  const workspace: WorkspaceRef = overrides.workspace ?? {
    kind: "workspace",
    key: `${hostId}:workspace:${workspaceId}`,
    hostId,
    id: workspaceId,
  };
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

function setup(
  agents: readonly PluginAgentSnapshot[] = [],
  layout: PluginWorkspaceLayoutState = emptyLayout,
) {
  const refs: string[] = [];
  const released: string[] = [];
  const paseo = {
    agents: {
      ref(id: string) {
        refs.push(id);
        return { ...fakeAgent().agent, id };
      },
    },
  } as unknown as Paseo;
  setPaseo(paseo);
  setClientAgents(agents);
  setWorkspaceSnapshot({ id: "w", directory: "/workspace" });
  setLayoutState(layout);
  setSettingsState({
    status: "ready",
    values: preferencesSchema.parse({}),
    revision: "r",
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  });
  const observe: Observe = (agent, _, source) => {
    source.set({
      status: "ready",
      partial: false,
      warning: "",
      records: [
        user(1, "turn-" + agent.id),
        record(
          tool("call-" + agent.id, { type: "read", filePath: agent.id + ".ts", content: "private body" }),
          2,
          "turn-" + agent.id,
        ),
      ],
    });
    return {
      retry() {},
      async stop() {
        released.push(agent.id);
      },
    };
  };
  return { refs, released, observe, paseo };
}

function buttonText(root: ReactTestRenderer, label: string) {
  return button(root, label)
    .findAll((node) => String(node.type) === "Text")
    .map((node) => node.children.join(""))
    .join("");
}

async function mount(component: React.ReactElement) {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(component);
    await flush();
  });
  return {
    root,
    async stop() {
      await act(async () => root.unmount());
    },
  };
}

function registry() {
  const panels: { context: "workspace" | "agent"; id: string; locations: readonly string[]; minWidth?: number }[] = [];
  const actions: Array<{ id: string; context: string; title: unknown; icon?: unknown; run?: (ctx: any) => void | Promise<void> }> = [];
  const keybindings: Array<{ action: string; combo: string }> = [];
  const commands: PluginCommandCenterItemContribution[] = [];
  const slashCommands: PluginClientSlashCommandContribution[] = [];
  let workspace!: WorkspaceContribution;
  const removed: string[] = [];
  const client = {
    addWorkspacePanel(value: WorkspaceContribution) {
      workspace = value;
      panels.push({ ...value, context: "workspace", locations: value.locations ?? ["workspace"] });
      return () => {
        removed.push(value.id);
      };
    },
    addAgentPanel(value: PluginAgentPanelContribution) {
      panels.push({ ...value, context: "agent", locations: value.locations ?? ["workspace"] });
      return () => {
        removed.push(value.id);
      };
    },
    addAction(value: { id: string; context: string; title: unknown; icon?: unknown; run?: (ctx: any) => void | Promise<void> }) {
      actions.push(value);
      return () => {
        removed.push("action:" + value.id);
      };
    },
    addKeybinding(value: { action: string; combo: string }) {
      keybindings.push(value);
      return () => {
        removed.push("key:" + value.action);
      };
    },
    addCommandCenterItem(value: PluginCommandCenterItemContribution | { id: string; action: string; keywords?: readonly string[] }) {
      if ("action" in value) {
        const linked = actions.find((a) => a.id === value.action);
        assert.ok(linked, `Expected action "${value.action}" to be registered before Command Center item`);
        commands.push({
          id: value.id,
          title: linked.title,
          icon: linked.icon ?? "Files",
          context: linked.context,
          keywords: value.keywords,
          onSelect: linked.run ?? (() => {}),
        } as PluginCommandCenterItemContribution);
      } else {
        commands.push(value);
      }
      return () => {
        removed.push(value.id);
      };
    },
    addSlashCommand(value: PluginClientSlashCommandContribution) {
      slashCommands.push(value);
      return () => {
        removed.push("slash:" + value.name);
      };
    },
  } as unknown as PluginClientContext;
  return {
    client,
    panels,
    actions,
    keybindings,
    commands,
    slashCommands,
    removed,
    get workspace() {
      return workspace;
    },
  };
}

test("host + launcher includes the workspace contribution; agent/workspace commands and slash command open exact panels", async () => {
  const host = registry();
  const stop = registerFileActivity(host.client);
  const launcher = host.panels.filter((panel) => panel.context === "workspace" && panel.locations.includes("explorer"));
  assert.deepEqual(
    launcher.map((panel) => panel.id),
    ["file-activity"],
  );
  assert.equal(new Set(host.panels.map((panel) => panel.id)).size, 2);
  assert.ok(host.panels.every((panel) => panel.minWidth === 340), "file-activity panels should declare Explorer minWidth");
  assert.ok(host.actions.some((action) => action.id === "files.activity" && action.context === "agent"));
  assert.ok(host.keybindings.some((binding) => binding.action === "files.activity" && binding.combo === "Mod+Alt+F"));

  const opened: unknown[] = [];
  const agentCommand = host.commands.find((c) => c.id === "file-activity-current")!;
  assert.equal(agentCommand.context, "agent");
  const agentCtx = {
    agent: { id: "agent-1" },
    workspaceLayout: { open: (...args: unknown[]) => opened.push(args) },
  } as unknown as Parameters<Extract<PluginCommandCenterItemContribution, { context: "agent" }>["onSelect"]>[0];
  await (agentCommand as Extract<PluginCommandCenterItemContribution, { context: "agent" }>).onSelect(agentCtx);

  const wsCommand = host.commands.find((c) => c.id === "file-activity-open")!;
  assert.equal(wsCommand.context, "workspace");
  await (wsCommand as Extract<PluginCommandCenterItemContribution, { context: "workspace" }>).onSelect({
    workspaceLayout: { open: (...args: unknown[]) => opened.push(args) },
  } as unknown as Parameters<Extract<PluginCommandCenterItemContribution, { context: "workspace" }>["onSelect"]>[0]);

  assert.equal(host.slashCommands.length, 1);
  assert.equal(host.slashCommands[0]!.name, "file-activity");
  await (host.slashCommands[0] as Extract<PluginClientSlashCommandContribution, { context: "agent" }>).onSubmit({
    ...agentCtx,
    args: "",
  });

  assert.deepEqual(opened, [
    [{ panelId: "file-activity-agent", params: { agentId: "agent-1" } }, { placement: { type: "explorer" } }],
    [{ panelId: "file-activity" }, { placement: { type: "explorer" } }],
    [{ panelId: "file-activity-agent", params: { agentId: "agent-1" } }, { placement: { type: "explorer" } }],
  ]);

  await stop();
  await stop();
  await (agentCommand as Extract<PluginCommandCenterItemContribution, { context: "agent" }>).onSelect(agentCtx);
  assert.equal(opened.length, 3);
  assert.deepEqual(host.removed.sort(), [
    "action:files.activity",
    "file-activity",
    "file-activity-agent",
    "file-activity-current",
    "file-activity-open",
    "key:files.activity",
    "slash:file-activity",
  ]);
});

test("registration failure rolls back previously registered launchers", async () => {
  let removed = 0;
  const client = {
    addWorkspacePanel() {
      return () => {
        removed++;
      };
    },
    addAgentPanel() {
      throw new Error("registration failed");
    },
  } as unknown as PluginClientContext;
  assert.throws(() => registerFileActivity(client), /registration failed/);
  await flush();
  assert.equal(removed, 1);
});

test("selectFocusedAgentId reads focused agent tab and falls back to active main pane agent tab", () => {
  assert.equal(selectFocusedAgentId(emptyLayout), null);
  assert.equal(selectFocusedAgentId(agentLayout("a1")), "a1");
  assert.equal(selectFocusedAgentId(fileLayout()), null);
  const splitLayout: PluginWorkspaceLayoutState = {
    panes: [
      { id: "main-1", kind: "main", tabIds: ["t-file"], activeTabId: "t-file" },
      { id: "main-2", kind: "main", tabIds: ["t-agent"], activeTabId: "t-agent" },
    ],
    tabs: [
      { id: "t-file", paneId: "main-1", panelId: "paseo/file", params: { path: "a.ts" }, locations: ["workspace"], title: "a.ts", modified: false },
      { id: "t-agent", paneId: "main-2", panelId: "paseo/agent", params: { agentId: "a2" }, locations: ["workspace"], title: "Agent 2", modified: false },
    ],
    focusedPaneId: "main-1",
    focusedTabId: "t-file",
    explorer: { visible: true },
  };
  assert.equal(selectFocusedAgentId(splitLayout), "a2");
});

test("workspace directory filters by host/workspace/non-background, orders by lastActivityAt desc, and formats labels", async () => {
  const host = setup([
    agentSnapshot("foreign-host", { hostId: "other-host", lastActivityAt: "2026-01-01T00:05:00.000Z" }),
    agentSnapshot("foreign-workspace", { workspaceId: "other-w", lastActivityAt: "2026-01-01T00:05:00.000Z" }),
    agentSnapshot("helper-bg", { background: true, lastActivityAt: "2026-01-01T00:05:00.000Z" }),
    agentSnapshot("aaaa11112222", { title: "修复构建", provider: "pi", lastActivityAt: "2026-01-01T00:01:00.000Z" }),
    agentSnapshot("bbbb11112222", { title: null, provider: "codex", lastActivityAt: "2026-01-01T00:03:00.000Z" }),
    agentSnapshot("cccc11112222", { title: "已完成会话", status: "closed", lastActivityAt: "2026-01-01T00:02:00.000Z" }),
  ]);
  const view = await mount(<WorkspaceFileActivityPanel {...workspaceProps()} observe={host.observe} />);
  await act(async () => button(view.root, "会话").props.onPress());
  const options = view.root.root
    .findAll(
      (node) =>
        String(node.type) === "Pressable" &&
        typeof node.props.testID === "string" &&
        node.props.testID.startsWith("file-activity-option-"),
    )
    .map((node) => ({ testID: node.props.testID, label: node.props.accessibilityLabel }));
  assert.deepEqual(options, [
    { testID: "file-activity-option-__follow__", label: "跟随当前聚焦会话" },
    { testID: "file-activity-option-bbbb11112222", label: "codex · bbbb1111" },
    { testID: "file-activity-option-cccc11112222", label: "已完成会话 · cccc1111" },
    { testID: "file-activity-option-aaaa11112222", label: "修复构建 · aaaa1111" },
  ]);
  await view.stop();
});

test("workspace panel automatically follows focused agent tab, retains last followed when opening a file, and allows pinning/unpinning", async () => {
  const agents = [
    agentSnapshot("a", { title: "会话 A", lastActivityAt: "2026-01-01T00:01:00.000Z" }),
    agentSnapshot("b", { title: "会话 B", lastActivityAt: "2026-01-01T00:02:00.000Z" }),
  ];
  const host = setup(agents, agentLayout("a"));
  const view = await mount(<WorkspaceFileActivityPanel {...workspaceProps()} observe={host.observe} />);
  assert.deepEqual(host.refs, ["a"]);
  assert.match(buttonText(view.root, "会话"), /会话 A.*跟随中/);

  // Opening a file in main pane keeps showing the last followed agent instead of going blank.
  await act(async () => {
    setLayoutState(fileLayout());
    await flush();
  });
  assert.deepEqual(host.refs, ["a"]);
  assert.deepEqual(host.released, []);

  // Focusing agent B switches seamlessly.
  await act(async () => {
    setLayoutState(agentLayout("b"));
    await flush();
  });
  assert.deepEqual(host.refs, ["a", "b"]);
  assert.deepEqual(host.released, ["a"]);
  assert.match(buttonText(view.root, "会话"), /会话 B.*跟随中/);

  // Manually pinning agent A ignores focus changes to B and shows quick follow-back button.
  await pick(view.root, "会话", "a");
  assert.match(buttonText(view.root, "会话"), /会话 A.*已锁定/);
  assert.deepEqual(host.refs, ["a", "b", "a"]);

  await act(async () => button(view.root, "切回跟随当前会话").props.onPress());
  assert.match(buttonText(view.root, "会话"), /会话 B.*跟随中/);
  assert.deepEqual(host.refs, ["a", "b", "a", "b"]);
  await view.stop();
});

test("workspace panel preserves per-agent views and restores pinned selection (including legacy persisted state)", async () => {
  const agents = [
    agentSnapshot("a", { lastActivityAt: "2026-01-01T00:01:00.000Z" }),
    agentSnapshot("b", { lastActivityAt: "2026-01-01T00:02:00.000Z" }),
  ];
  const host = setup(agents, emptyLayout);
  const props = workspaceProps();
  let saved: unknown;
  props.tab.setState = (value) => {
    saved = value;
  };
  const view = await mount(<WorkspaceFileActivityPanel {...props} observe={host.observe} />);
  assert.deepEqual(host.refs, []);
  assert.match(JSON.stringify(view.root.toJSON()), /等待聚焦会话/);

  await pick(view.root, "会话", "a");
  assert.match(buttonText(view.root, "会话"), /会话 a.*已锁定/);
  await act(async () => button(view.root, "全会话").props.onPress());
  await pick(view.root, "会话", "b");
  assert.match(buttonText(view.root, "会话"), /会话 b.*已锁定/);
  assert.equal(button(view.root, "最新轮").props.accessibilityState.checked, true);
  await pick(view.root, "排序", "path");
  await pick(view.root, "会话", "a");
  assert.equal(button(view.root, "全会话").props.accessibilityState.checked, true);
  assert.equal(picker(view.root, "排序").props.value, "time");
  assert.deepEqual(host.refs, ["a", "b", "a"]);
  assert.deepEqual(host.released, ["a", "b"]);
  assert.ok(!JSON.stringify(saved).includes("private body"));
  await view.stop();

  props.tab = { ...props.tab, state: saved };
  const restored = await mount(<WorkspaceFileActivityPanel {...props} observe={host.observe} />);
  assert.match(buttonText(restored.root, "会话"), /会话 a.*已锁定/);
  assert.equal(button(restored.root, "全会话").props.accessibilityState.checked, true);
  await restored.stop();
});

test("single-agent workspace auto-selects (ignoring background helpers); invalid persisted state falls back safely", async () => {
  const agents = [agentSnapshot("a"), agentSnapshot("bg-helper", { background: true })];
  for (const state of [null, { selectedAgentId: 123, views: { unsafe: "bad" } }]) {
    const host = setup(agents, emptyLayout);
    const props = workspaceProps();
    props.tab = { ...props.tab, state };
    const view = await mount(<WorkspaceFileActivityPanel {...props} observe={host.observe} />);
    assert.match(buttonText(view.root, "会话"), /会话 a/);
    assert.deepEqual(host.refs, ["a"]);
    await view.stop();
  }
});

test("realtime agent additions and title updates sync automatically without restarting observation", async () => {
  const host = setup([], emptyLayout);
  const view = await mount(<WorkspaceFileActivityPanel {...workspaceProps()} observe={host.observe} />);
  assert.match(JSON.stringify(view.root.toJSON()), /当前工作区没有可用会话/);
  assert.deepEqual(host.refs, []);

  const first = agentSnapshot("first-agent-1", { title: null, provider: "pi", lastActivityAt: "2026-01-01T00:01:00.000Z" });
  await act(async () => {
    setClientAgents([first]);
    await flush();
  });
  assert.match(buttonText(view.root, "会话"), /pi/);
  assert.deepEqual(host.refs, ["first-agent-1"]);

  const renamed = { ...first, title: "实时重命名" };
  await act(async () => {
    setClientAgents([renamed]);
    await flush();
  });
  assert.match(buttonText(view.root, "会话"), /实时重命名/);
  assert.deepEqual(host.refs, ["first-agent-1"]);
  assert.deepEqual(host.released, []);

  const second = agentSnapshot("second-agent-2", { title: "新建会话", lastActivityAt: "2026-01-01T00:02:00.000Z" });
  await act(async () => {
    setClientAgents([renamed, second]);
    await flush();
  });
  await pick(view.root, "会话", "second-agent-2");
  assert.match(buttonText(view.root, "会话"), /新建会话/);
  assert.deepEqual(host.refs, ["first-agent-1", "second-agent-2"]);
  assert.deepEqual(host.released, ["first-agent-1"]);
  await view.stop();
});

test("archived or unavailable pinned selection releases subscription, warns and never silently switches to another agent", async () => {
  const a = agentSnapshot("a", { lastActivityAt: "2026-01-01T00:01:00.000Z" });
  const b = agentSnapshot("b", { lastActivityAt: "2026-01-01T00:02:00.000Z" });
  const host = setup([a, b], emptyLayout);
  const view = await mount(<WorkspaceFileActivityPanel {...workspaceProps()} observe={host.observe} />);
  await pick(view.root, "会话", "a");
  assert.deepEqual(host.refs, ["a"]);

  await act(async () => {
    setClientAgents([b]);
    await flush();
  });
  assert.deepEqual(host.released, ["a"]);
  assert.deepEqual(host.refs, ["a"]);
  assert.equal(buttonText(view.root, "会话"), "所选会话（当前不可用）");
  assert.match(JSON.stringify(view.root.toJSON()), /所选会话当前不可用，请重新选择会话/);

  await pick(view.root, "会话", "b");
  assert.match(buttonText(view.root, "会话"), /会话 b/);
  assert.deepEqual(host.refs, ["a", "b"]);
  await view.stop();

  const emptyHost = setup([], emptyLayout);
  const props = workspaceProps();
  props.tab = { ...props.tab, state: { followActive: false, selectedAgentId: "missing", views: {} } };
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
  agentA.setRelease(async () => {
    releasedA = true;
  });
  setPaseo({
    agents: {
      ref(id: string) {
        return id === "a" ? { ...agentA.agent, id } : { ...agentB.agent, id };
      },
    },
  } as unknown as Paseo);
  setSettingsState({
    status: "ready",
    values: preferencesSchema.parse({}),
    revision: "r",
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  });
  const a = agentSnapshot("a", { lastActivityAt: "2026-01-01T00:01:00.000Z" });
  const b = agentSnapshot("b", { lastActivityAt: "2026-01-01T00:02:00.000Z" });
  setClientAgents([a]);
  setLayoutState(emptyLayout);

  const host = registry();
  const stop = registerFileActivity(host.client);
  const Component = host.workspace.Component;
  const view = await mount(<Component {...workspaceProps()} />);
  assert.equal(agentA.calls.length, 1);

  await stop();
  assert.equal(releasedA, true);

  await act(async () => {
    setClientAgents([a, b]);
    await flush();
  });
  await pick(view.root, "会话", "b");
  assert.equal(agentB.calls.length, 0);
  await view.stop();
});
