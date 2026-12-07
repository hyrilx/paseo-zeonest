import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { settingsRpc } from "@getpaseo/plugin";
import type {
  PluginAgentPanelContribution,
  PluginButtonContentProps,
  PluginClientContext,
  PluginCommandCenterItemContribution,
  PluginSettingsScreenContribution,
  PluginSurfaceProps,
  SettingsState,
} from "@getpaseo/plugin/client";
import { build } from "esbuild";
import { act, createElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import type { agentPanelId as panelIdExport, startNotes as start } from "../client/runtime";
import {
  notePresence,
  noteSummaries,
  pinNote,
  readGlobalNote,
  readNote,
  saveGlobalNote,
  saveNote,
  searchNotes,
} from "../shared/contracts";
import { defaultPreferences, preferences, preferencesSchema, type Preferences } from "../shared/settings";
import { deferred } from "./deferred";

const settingsRead = settingsRpc(preferences.id).read;

const nativeHost = {
  name: "native-host",
  setup(builder: import("esbuild").PluginBuild) {
    builder.onResolve({ filter: /^(@getpaseo\/plugin\/client(\/ui)?|react-native)$/ }, (args) => ({ path: args.path, namespace: "test-host" }));
    builder.onLoad({ filter: /.*/, namespace: "test-host" }, () => ({
      loader: "js",
      contents: `
        import React from 'react';
        const make = name => props => React.createElement(name, props, props.children);
        export function useSettings(definition) { return typeof getSettings === 'function' ? getSettings(definition) : { status: 'loading', saving: false, saveError: null, save: async () => false, reset: async () => false, reload: async () => {} }; }
        export function useComposers(selector) { return typeof getComposers === 'function' ? getComposers(selector) : []; }
        export function useToast() { return { show() {}, error() {} }; }
        export const SettingsCard = make('SettingsCard'), SettingsRow = make('SettingsRow'), SettingsSection = make('SettingsSection'), SettingsSelect = make('SettingsSelect'),
          SettingsSwitch = make('SettingsSwitch'), SettingsAction = make('SettingsAction');
        export const Text = make('Text'), View = make('View'), Pressable = make('Pressable');
        export const TextInput = React.forwardRef((props, ref) => React.createElement('TextInput', { ...props, ref }));
        export const Icon = make('Icon'), Markdown = make('Markdown'), ScrollView = make('ScrollView'), SidebarRow = make('SidebarRow');
        export const Keyboard = { dismiss() {} }, BackHandler = { addEventListener: () => ({ remove() {} }) };
        export const FlatList = ({ data, renderItem, keyExtractor, ListHeaderComponent, ListEmptyComponent, ...props }) => React.createElement('FlatList', props,
          ListHeaderComponent, ...data.map(item => React.createElement(React.Fragment, {key: keyExtractor(item)}, renderItem({item}))),
          data.length ? null : ListEmptyComponent);
        export const Modal = Object.assign(({ open, children, ...props }) => open ? React.createElement('Modal', props, children) : null, { Content: make('ModalContent') });
        export const Platform = { OS: 'web', select: options => options.default }, StyleSheet = { create: styles => styles, hairlineWidth: 1, absoluteFillObject: {} };
        export const copyText = async () => {};
      `,
    }));
  },
};

const require = createRequire(import.meta.url);

async function load<T>(
  path: string,
  options?: {
    getSettings?: (definition: typeof preferences) => SettingsState<typeof preferencesSchema>;
    getComposers?: (selector: unknown) => unknown[];
  },
) {
  const compiled = await build({
    entryPoints: [new URL(path, import.meta.url).pathname],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    jsx: "automatic",
    external: ["react", "react/jsx-runtime"],
    plugins: [nativeHost],
  });
  const module = { exports: {} as T };
  new Function("require", "module", "exports", "getSettings", "getComposers", compiled.outputFiles[0]!.text)(
    require,
    module,
    module.exports,
    options?.getSettings,
    options?.getComposers,
  );
  return module.exports;
}

const insertedTexts: string[] = [];
const mockComposer = {
  context: "agent",
  prompt: "",
  attachments: [],
  agent: { provider: null, model: null, mode: null, thinking: null, options: {}, metadata: {} },
  insertText(text: string) { insertedTexts.push(text); },
  async focus() {},
};

const { startNotes, agentPanelId } = await load<{ startNotes: typeof start; agentPanelId: typeof panelIdExport }>(
  "../client/runtime.tsx",
  { getComposers: (selector: unknown) => (selector && typeof selector === "object" && "agentId" in selector ? [mockComposer] : []) },
);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const wideProps: PluginButtonContentProps = {
  context: "agent",
  workspaceId: "w",
  agentId: "a",
  close() {},
  host: { id: "h", label: "host" },
  layout: { compact: false, platform: "web" },
  theme: {
    colors: {
      surface0: "#fff",
      surface1: "#eee",
      surface2: "#ddd",
      border: "#ccc",
      foreground: "#111",
      foregroundMuted: "#555",
      accent: "#00a",
      accentForeground: "#fff",
      statusSuccess: "#080",
      statusWarning: "#880",
      statusDanger: "#800",
    },
  },
};

const compactProps: PluginButtonContentProps = {
  ...wideProps,
  layout: { compact: true, platform: "web" },
};

const entries = (...ids: string[]) => ({
  subscriptionId: "test",
  entries: ids.map((id) => ({ agent: { id, workspaceId: "w", archivedAt: null } })),
});

test("native pills show todo counts, inline recovery banner, composer insert, side panel pop-out, and live drafts", async (t) => {
  type Pill = Parameters<PluginClientContext["addComposerPill"]>[0];
  type Directory = Awaited<ReturnType<PluginClientContext["paseo"]["agents"]["list"]>>;
  type Observer = Parameters<NonNullable<Directory["subscription"]>["subscribe"]>[0];
  insertedTexts.length = 0;
  const registered = new Map<string, Pill>();
  const actions: Array<{ id: string; context: string; title: unknown; icon?: unknown; run?: (ctx: any) => void | Promise<void> }> = [];
  const keybindings: Array<{ action: string; combo: string }> = [];
  const commands: Array<PluginCommandCenterItemContribution | { id: string; action: string; keywords?: readonly string[] }> = [];
  let registeredPanel: PluginAgentPanelContribution | undefined;
  const openedLayouts: unknown[] = [];
  const reads: string[] = [];
  let preferencesReads = 0;
  let hostPreferences: () => Promise<unknown> = async () => ({ status: "ready", revision: "1", values: {} });
  const writes: { sessionId: string; markdown: string }[] = [];
  const presence = deferred<{ present: string[]; items: { sessionId: string; todoTotal: number; todoDone: number; pinned: boolean }[] }>();
  let fail = true;
  let observer!: Observer;
  let released = 0;
  let stopListening = 0;

  const client = {
    paseo: {
      agents: {
        list: async (query: { scope: string; sync: object; signal: AbortSignal }) => {
          assert.equal(query.scope, "active");
          assert.deepEqual(query.sync, {});
          return {
            subscription: {
              subscribe: (listener: Observer) => {
                observer = listener;
                observer.snapshot(entries("a", "b") as Parameters<Observer["snapshot"]>[0]);
                return () => { stopListening++; };
              },
              release: async () => { released++; },
            },
          };
        },
      },
    },
    rpc: async ({ name }: { name: string }, input: { sessionId: string; markdown: string }) => {
      if (name === notePresence.name) return presence.promise;
      if (name === settingsRead.name) {
        assert.deepEqual(input, {});
        preferencesReads++;
        return hostPreferences();
      }
      if (name === readNote.name) { reads.push(input.sessionId); return { revision: null, markdown: "" }; }
      assert.equal(name, saveNote.name);
      writes.push(input);
      if (fail) throw new Error("offline");
      return { status: "saved", note: { revision: "f91021c2-c29f-43cb-a13f-96c220280b4f", markdown: input.markdown } };
    },
    addScreen: () => () => {},
    addSidebarHeaderItem: () => () => {},
    addAgentPanel: (panel: PluginAgentPanelContribution) => { registeredPanel = panel; return () => {}; },
    addAction: (action: { id: string; context: string; title: unknown; icon?: unknown; run?: (ctx: any) => void | Promise<void> }) => { actions.push(action); return () => {}; },
    addKeybinding: (binding: { action: string; combo: string }) => { keybindings.push(binding); return () => {}; },
    addCommandCenterItem: (item: PluginCommandCenterItemContribution | { id: string; action: string; keywords?: readonly string[] }) => { commands.push(item); return () => {}; },
    workspaceLayout: (workspaceId: string) => ({
      open: (target: unknown, options: unknown) => {
        openedLayouts.push({ workspaceId, target, options });
        return { tabId: "t1", paneId: "p1" };
      },
    }),
    addComposerPill: (pill: Pill) => {
      registered.set(pill.agentId, pill);
      return { update: (patch: Partial<Pill["button"]>) => { Object.assign(pill.button, patch); }, remove: () => registered.delete(pill.agentId) };
    },
  } as unknown as PluginClientContext;

  const stop = startNotes(client);
  t.after(stop);
  await act(async () => {});
  assert.deepEqual([...registered.keys()], ["a", "b"]);
  assert.equal(registeredPanel?.id, agentPanelId);
  assert.equal(commands.length, 4);
  assert.ok(actions.some((action) => action.id === "notes.panel" && action.context === "agent"));
  assert.ok(keybindings.some((binding) => binding.action === "notes.panel" && binding.combo === "Mod+Alt+N"));
  assert.deepEqual(reads, [], "presence does not read note bodies into the client");
  assert.equal(preferencesReads, 0, "closed pills do not fetch settings");

  // Presence populates unfinished task indicator directly on the pill.
  await act(async () => {
    presence.resolve({ present: ["b"], items: [{ sessionId: "b", todoTotal: 3, todoDone: 1, pinned: false }] });
  });
  assert.equal(registered.get("b")?.button.label, "笔记 · 2 待办");

  const content = (id: string) => {
    const behavior = registered.get(id)!.button.behavior;
    assert.equal(behavior.kind, "popover");
    return behavior.Content;
  };
  const A = content("a"), B = content("b");
  let root!: ReactTestRenderer;
  let mounted = true;
  t.after(async () => { if (mounted) await act(async () => root.unmount()); });

  await act(async () => { root = create(createElement(A, { ...wideProps, agentId: "b" })); });
  assert.equal(root.toJSON(), null);
  await act(async () => { root.update(createElement(A, wideProps)); });
  assert.deepEqual(reads, ["a"]);

  const textbox = () => root.root.findByType("TextInput" as never);
  const statusButton = () => root.root.find((node) => node.type === ("Pressable" as never) && node.props.testID === "conversation-notes-status");
  const statusLabel = () => statusButton().props.accessibilityLabel;
  const press = (matches: (props: Record<string, unknown>) => boolean) =>
    root.root.findAll((node) => node.type === ("Pressable" as never) && matches(node.props))[0]!.props.onPress();

  assert.match(statusLabel(), /没有待保存的更改/);
  await act(async () => { textbox().props.onChangeText("A 的草稿"); });
  assert.match(statusLabel(), /待保存$/);

  // Switch to B; A flushes and fails -> retains draft and displays inline recovery banner upon return.
  await act(async () => { root.update(createElement(B, { ...wideProps, agentId: "b" })); });
  assert.equal(registered.get("a")?.button.label, "笔记 · 未保存");
  await act(async () => { root.update(createElement(A, wideProps)); });
  assert.equal(textbox().props.value, "A 的草稿");
  assert.ok(root.root.find((node) => node.props.testID === "conversation-notes-issue-banner"));

  // Retry directly from the inline banner without needing to hunt for a modal.
  fail = false;
  await act(async () => { press((button) => button.accessibilityLabel === "重试保存"); });
  assert.match(statusLabel(), /没有待保存的更改/);
  assert.equal(registered.get("a")?.button.label, "笔记 ·");

  // Insert note into current agent's composer.
  await act(async () => { press((button) => button.accessibilityLabel === "插入笔记到当前对话框"); });
  assert.deepEqual(insertedTexts, ["A 的草稿"]);

  // Pop out into workspace side pane.
  await act(async () => { press((button) => button.accessibilityLabel === "在侧栏打开会话笔记"); });
  assert.deepEqual(openedLayouts, [{
    workspaceId: "w",
    target: { panelId: agentPanelId, params: { agentId: "a" } },
    options: { placement: { type: "beside" } },
  }]);

  // Format bold + preview checkbox toggle + undo/redo buttons & keyboard shortcuts + verify pill updates.
  await act(async () => { textbox().props.onChangeText("# A\n\n记录\n- [ ] 查资料"); });
  await act(async () => {
    const position = textbox().props.value.indexOf("记录");
    textbox().props.onSelectionChange({ nativeEvent: { selection: { start: position, end: position + 2 } } });
    press((button) => button.accessibilityLabel === "加粗 (⌘B)");
  });
  assert.equal(textbox().props.value, "# A\n\n**记录**\n- [ ] 查资料");
  assert.equal(registered.get("a")?.button.label, "笔记 · 1 待办");

  // Keyboard Cmd+Z undoes bold; Cmd+Shift+Z redoes bold; IME composing is ignored.
  let prevented = 0;
  await act(async () => {
    textbox().props.onKeyPress({ nativeEvent: { key: "z", metaKey: true, isComposing: true }, preventDefault() { prevented++; } });
  });
  assert.equal(prevented, 0);
  assert.equal(textbox().props.value, "# A\n\n**记录**\n- [ ] 查资料");
  await act(async () => {
    textbox().props.onKeyPress({ nativeEvent: { key: "z", metaKey: true }, preventDefault() { prevented++; } });
  });
  assert.equal(prevented, 1);
  assert.equal(textbox().props.value, "# A\n\n记录\n- [ ] 查资料");
  await act(async () => {
    textbox().props.onKeyPress({ nativeEvent: { key: "z", metaKey: true, shiftKey: true }, preventDefault() { prevented++; } });
  });
  assert.equal(prevented, 2);
  assert.equal(textbox().props.value, "# A\n\n**记录**\n- [ ] 查资料");

  const tab = (label: string) => press((button) => button.accessibilityRole === "tab" && button.accessibilityLabel === label);
  await act(async () => { tab("预览"); });
  const checkbox = () => root.root.findAll((node) => node.type === ("Pressable" as never) && node.props.accessibilityRole === "checkbox")[0]!;
  assert.equal(checkbox().props["aria-checked"], false);
  await act(async () => { checkbox().props.onPress(); });
  assert.equal(checkbox().props["aria-checked"], true);
  // Undo button works right from Preview mode to revert checkbox toggle, and Redo restores it.
  await act(async () => { press((button) => button.accessibilityLabel === "撤销 (⌘Z)"); });
  assert.equal(checkbox().props["aria-checked"], false);
  await act(async () => { press((button) => button.accessibilityLabel === "重做 (⌘⇧Z)"); });
  assert.equal(checkbox().props["aria-checked"], true);
  await act(async () => { tab("编辑"); });
  assert.equal(textbox().props.value, "# A\n\n**记录**\n- [x] 查资料");

  // Preferences with defaultView: preview, editorSize: large, showToolbar: false.
  const previewPreferences = {
    defaultView: "preview",
    editorSize: "large",
    editorFont: "mono",
    showToolbar: false,
    autoContinueList: true,
  } satisfies Preferences;
  hostPreferences = async () => ({ status: "ready", revision: "2", values: previewPreferences });
  await act(async () => { root.update(createElement(B, { ...wideProps, agentId: "b" })); });
  assert.equal(root.root.findByType("ScrollView" as never).props.testID, "conversation-notes-preview");
  await act(async () => { tab("编辑"); });
  assert.equal(textbox().props.style[2].fontSize, 16.5);
  assert.equal(root.root.findAll((node) => node.props.accessibilityRole === "toolbar").length, 0);

  // Agent Side Panel reports clean state initially, then unsaved draft state to tab.setModified on edit,
  // and reflects open todos in tab.setTitle.
  const modifiedStates: boolean[] = [];
  const panelTitles: Array<string | null> = [];
  let sidePanel!: ReactTestRenderer;
  const SideComponent = registeredPanel!.Component;
  assert.equal(registeredPanel?.minWidth, 320);
  await act(async () => {
    sidePanel = create(createElement(SideComponent, {
      ...wideProps,
      context: "agent",
      params: { agentId: "a" },
      revision: 1,
      openScreen() {},
      tab: {
        id: "tab-1",
        state: undefined,
        setState() {},
        setModified: (v: boolean) => modifiedStates.push(v),
        setTitle: (title: string | null) => panelTitles.push(title),
      },
    }));
  });
  assert.equal(modifiedStates.at(-1), false);
  assert.equal(panelTitles.at(-1), null);
  await act(async () => {
    sidePanel.root.find((node) => node.type === ("Pressable" as never) && node.props.accessibilityRole === "tab" && node.props.accessibilityLabel === "编辑").props.onPress();
  });
  await act(async () => {
    sidePanel.root.findByType("TextInput" as never).props.onChangeText("# A\n\n**记录**\n- [ ] 新待办");
  });
  assert.equal(panelTitles.at(-1), "会话笔记 (1 待办)");
  await act(async () => {
    sidePanel.root.findByType("TextInput" as never).props.onChangeText("# A\n\n**记录**\n- [x] 查资料\n补充");
  });
  assert.equal(modifiedStates.at(-1), true);
  assert.equal(panelTitles.at(-1), null);
  await act(async () => { sidePanel.unmount(); });

  await act(async () => { mounted = false; root.unmount(); observer.snapshot(entries("b") as Parameters<Observer["snapshot"]>[0]); });
  assert.equal(writes.at(-1)?.markdown, "# A\n\n**记录**\n- [x] 查资料\n补充");
  assert.equal(registered.has("a"), false);
  await stop();
  assert.equal(registered.size, 0);
  assert.equal(released, 1);
  assert.equal(stopListening, 1);
});

test("hub provides wide master-detail workspace with split preview, filters, full-text search, pinning, picker, and compact tabs", async (t) => {
  type Client = PluginClientContext;
  const sources = [
    { agent: { id: "a", title: "设计讨论", workspaceId: "w", archivedAt: null }, project: { projectName: "项目", workspaceName: "工作区" } },
    { agent: { id: "b", title: "归档会话", workspaceId: "w", archivedAt: "2026-11-20" } },
    { agent: { id: "c", title: "空白新会话", workspaceId: "w", archivedAt: null } },
  ];
  const saved: { id: string; text: string }[] = [];
  const routes: unknown[] = [];
  let global = { revision: null as string | null, markdown: "# 全局笔记正文" };
  let noteA = { revision: null as string | null, markdown: "- [ ] 编辑文档" };
  let pinnedA = false;
  let screen!: Parameters<Client["addScreen"]>[0];
  let sidebar!: Parameters<Client["addSidebarHeaderItem"]>[0];
  const pills = new Map<string, Parameters<Client["addComposerPill"]>[0]>();

  const client = {
    addScreen(value: typeof screen) { screen = value; return () => {}; },
    addSidebarHeaderItem(value: typeof sidebar) { sidebar = value; return () => {}; },
    addComposerPill(value: Parameters<Client["addComposerPill"]>[0]) { pills.set(value.agentId, value); return { remove() {}, update() {} }; },
    openSettings(id: string) { routes.push({ settings: id }); },
    paseo: {
      agents: {
        async list(query: { scope?: string; filter?: unknown }) {
          if (!query.scope) return { entries: sources, pageInfo: { hasMore: false } };
          return {
            subscription: {
              subscribe: (listener: { snapshot(value: unknown): void }) => {
                listener.snapshot({ entries: [sources[0], sources[2]] });
                return () => {};
              },
              release: async () => {},
            },
          };
        },
      },
    },
    async rpc({ name }: { name: string }, input: { sessionId?: string; markdown?: string; pinned?: boolean; query?: string }) {
      if (name === notePresence.name) return { present: ["a"], items: [{ sessionId: "a", todoTotal: 1, todoDone: 0, pinned: pinnedA }] };
      if (name === settingsRead.name) return { status: "ready", values: {} };
      if (name === noteSummaries.name) {
        return {
          notes: [
            { sessionId: "a", snippet: "编辑文档", createdAt: 4, updatedAt: 20, pinned: pinnedA, todoTotal: 1, todoDone: 0, charCount: 10 },
            { sessionId: "b", snippet: "保留结论", createdAt: 5, updatedAt: 10, pinned: false, todoTotal: 0, todoDone: 0, charCount: 4 },
          ],
          unreadable: [],
        };
      }
      if (name === searchNotes.name) {
        return { matches: input.query === "深层关键词" ? [{ sessionId: "b", excerpt: "…深层关键词…" }] : [] };
      }
      if (name === pinNote.name) {
        pinnedA = Boolean(input.pinned);
        return {
          sessionId: input.sessionId!,
          pinned: pinnedA,
          summary: { sessionId: input.sessionId!, snippet: "编辑文档", createdAt: 4, updatedAt: 20, pinned: pinnedA, todoTotal: 1, todoDone: 0, charCount: 10 },
        };
      }
      if (name === readGlobalNote.name) return global;
      if (name === readNote.name) return input.sessionId === "a" ? noteA : { revision: null, markdown: "" };
      const revision = "f91021c2-c29f-43cb-a13f-96c220280b4f";
      if (name === saveGlobalNote.name) {
        global = { revision, markdown: input.markdown ?? "" };
        saved.push({ id: "global", text: input.markdown ?? "" });
        return { status: "saved", note: global };
      }
      assert.equal(name, saveNote.name);
      if (input.sessionId === "a") noteA = { revision, markdown: input.markdown ?? "" };
      saved.push({ id: input.sessionId!, text: input.markdown ?? "" });
      return { status: "saved", note: { revision, markdown: input.markdown ?? "" }, timestamps: { createdAt: 4, updatedAt: 30 }, pinned: pinnedA };
    },
  } as unknown as Client;

  const stop = startNotes(client);
  t.after(stop);
  let nav!: ReactTestRenderer, page!: ReactTestRenderer, composer: ReactTestRenderer | undefined;
  try {
    await act(async () => {
      nav = create(createElement(sidebar.Component, { ...wideProps, currentScreen: null, openScreen(input) { routes.push(input); }, openPopover() {} }));
    });
    await act(async () => { nav.root.findByType("SidebarRow" as never).props.onPress(); });
    assert.deepEqual(routes.at(0), { screenId: screen.id });

    const navigation = { openAgent: (input: unknown) => routes.push(input), openWorkspace() {} };
    await act(async () => {
      page = create(createElement(screen.Component, { ...wideProps, params: {}, navigation, openScreen(input) { routes.push(input); } }));
    });

    const button = (label: string) => page.root.find((node) => node.type === ("Pressable" as never) && node.props.accessibilityLabel === label);
    const editor = () => page.root.find((node) => node.type === ("TextInput" as never) && node.props.testID === "conversation-notes-editor");

    // Wide screen starts on Global Note in full-height canvas with split mode available!
    assert.equal(editor().props.value, "# 全局笔记正文");
    await act(async () => { button("分栏").props.onPress(); });
    assert.ok(page.root.find((node) => node.props.testID === "conversation-notes-preview"), "split mode shows live preview alongside editor");

    // Settings shortcut in rail opens conversation-notes-settings.
    await act(async () => { button("笔记偏好设置").props.onPress(); });
    assert.deepEqual(routes.at(-1), { settings: "conversation-notes-settings" });

    // Filter chips work (有待办 shows only "a", 已归档 shows only "b").
    await act(async () => { button("筛选：有待办").props.onPress(); });
    assert.ok(button("笔记：设计讨论"));
    assert.throws(() => button("笔记：归档会话"));
    await act(async () => { button("筛选：全部").props.onPress(); });

    // Select session note "a", pin it, open source conversation, and share draft with composer popover.
    await act(async () => { button("笔记：设计讨论").props.onPress(); });
    assert.equal(editor().props.value, "- [ ] 编辑文档");
    await act(async () => { button("置顶笔记").props.onPress(); });
    assert.ok(button("取消置顶"));
    await act(async () => { button("打开会话").props.onPress(); });
    assert.deepEqual(routes.at(-1), { agentId: "a", serverId: "h" });

    const pillA = pills.get("a")!;
    assert.equal(pillA.button.behavior.kind, "popover");
    const { Content } = pillA.button.behavior;
    await act(async () => { composer = create(createElement(Content, wideProps)); });
    await act(async () => { editor().props.onChangeText("共享草稿"); });
    assert.equal(composer!.root.findByType("TextInput" as never).props.value, "共享草稿");
    await act(async () => { composer!.unmount(); composer = undefined; });

    // Compact layout renders segmented Global / Sessions tabs and transitions to full detail.
    await act(async () => {
      page.update(createElement(screen.Component, { ...compactProps, params: {}, navigation, openScreen(input) { routes.push(input); } }));
    });
    await act(async () => { button("会话笔记").props.onPress(); });
    assert.ok(button("笔记：设计讨论"));
    await act(async () => { button("笔记：设计讨论").props.onPress(); });
    assert.ok(button("返回列表"));
    assert.equal(editor().props.value, "共享草稿");
  } finally {
    await act(async () => { nav?.unmount(); page?.unmount(); composer?.unmount(); });
  }
  await stop();
  assert.ok(saved.some((item) => item.id === "a" && item.text === "共享草稿"));
});

test("native settings save the displayed revision, support defaults/reload/notice, retain failed drafts, and protect stale revisions", async () => {
  type State = SettingsState<typeof preferencesSchema>;
  const saves: [Preferences, string][] = [];
  let reloads = 0;
  const state: Extract<State, { status: "ready" }> = {
    status: "ready",
    values: defaultPreferences,
    revision: "first",
    saving: false,
    saveError: null,
    async save(values, revision) {
      saves.push([values, revision]);
      if (saves.length === 1) { state.saveError = "offline"; return false; }
      state.values = values;
      state.revision = "third";
      state.saveError = null;
      return true;
    },
    async reset() { return true; },
    async reload() { reloads++; state.saveError = null; },
  };
  const { default: { Component } } = await load<{ default: PluginSettingsScreenContribution }>(
    "../client/settings.tsx",
    { getSettings: (definition) => { assert.equal(definition.id, preferences.id); return state; } },
  );
  const page: PluginSurfaceProps = compactProps;
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Component, page)); });
  try {
    const field = (label: string) => root.root.find((node) => ["SettingsSelect", "SettingsSwitch"].includes(String(node.type)) && node.props.label === label);
    const kit = (testID: string) => root.root.find((node) => typeof node.type === "string" && node.props.testID === testID);
    assert.equal(kit("zeonest-kit-save").props.disabled, true);
    assert.equal(kit("zeonest-kit-defaults").props.disabled, true);
    assert.equal(kit("zeonest-kit-reload").props.disabled, false);
    await act(async () => { field("打开时的默认视图").props.onValueChange("split"); });
    await act(async () => { field("编辑字号").props.onValueChange("large"); });
    await act(async () => { field("编辑字体").props.onValueChange("mono"); });
    await act(async () => { field("显示 Markdown 工具栏").props.onValueChange(false); });
    await act(async () => { field("回车自动续行列表与待办").props.onValueChange(false); });
    await act(async () => { kit("zeonest-kit-save").props.onPress(); });
    assert.deepEqual(saves, [[{
      defaultView: "split",
      editorSize: "large",
      editorFont: "mono",
      showToolbar: false,
      autoContinueList: false,
    }, "first"]]);
    assert.equal(field("编辑字号").props.value, "large");
    assert.equal(kit("zeonest-kit-save").props.disabled, false, "failure leaves the draft available to retry");
    state.revision = "second";
    state.values = { ...defaultPreferences, editorSize: "small" };
    await act(async () => { root.update(createElement(Component, { ...page })); });
    assert.equal(kit("zeonest-kit-save").props.disabled, true);
    assert.equal(field("打开时的默认视图").props.value, "split", "a newer host revision does not replace the draft");
    await act(async () => { kit("zeonest-kit-discard").props.onPress(); });
    assert.equal(field("编辑字号").props.value, "small");
    await act(async () => { kit("zeonest-kit-defaults").props.onPress(); });
    assert.equal(field("编辑字号").props.value, "standard");
    assert.equal(saves.length, 1, "defaults only fills local draft");
    await act(async () => { kit("zeonest-kit-reload").props.onPress(); });
    assert.equal(reloads, 1);
    assert.equal(field("编辑字号").props.value, "small");
    await act(async () => { field("打开时的默认视图").props.onValueChange("preview"); });
    await act(async () => { kit("zeonest-kit-save").props.onPress(); });
    assert.deepEqual(saves[1], [{
      defaultView: "preview",
      editorSize: "small",
      editorFont: "sans",
      showToolbar: true,
      autoContinueList: true,
    }, "second"]);
    assert.equal(kit("zeonest-kit-save").props.disabled, true);
    assert.match(JSON.stringify(root.toJSON()), /已保存/);
  } finally {
    await act(async () => { root.unmount(); });
  }
});
