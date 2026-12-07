import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import type {
  PluginActionContribution,
  PluginClientContext,
  PluginCommandCenterActionItem,
  PluginCommandCenterItemContribution,
  PluginComposer,
  PluginKeybindingContribution,
  PluginScreenContribution,
  PluginScreenProps,
  PluginSidebarItemContribution,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { build } from "esbuild";
import { act, createElement } from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import type { startPromptManager as StartFn } from "../client/runtime";
import { deletePrompt, listPrompts, savePrompt, type PromptRecord } from "../shared/contracts";
import { defaultPromptManagerPreferences, type PromptManagerPreferences } from "../shared/settings";
import { createSamplePromptDraft } from "../shared/template";

interface MockHostState {
  copied: string[];
  copyFailure: Error | null;
  toasts: Array<{ kind: "show" | "error"; message: string; variant?: string }>;
  preferences: PromptManagerPreferences;
  focusedComposers: PluginComposer[];
}

const mockHostState: MockHostState = {
  copied: [],
  copyFailure: null,
  toasts: [],
  preferences: { ...defaultPromptManagerPreferences },
  focusedComposers: [],
};

interface FakeComposerHandle {
  composer: PluginComposer;
  calls: Array<{ method: "insertText" | "setPrompt" | "focus"; value?: string }>;
}

function createFakeComposer(options?: {
  context?: PluginComposer["context"];
  insertError?: Error | null;
  focusError?: Error | null;
  onFocus?: () => void;
}): FakeComposerHandle {
  const calls: FakeComposerHandle["calls"] = [];
  let prompt = "";
  const composer: PluginComposer = {
    context: options?.context ?? "agent",
    get prompt() {
      return prompt;
    },
    attachments: [],
    agent: {
      provider: null,
      model: null,
      mode: null,
      thinking: null,
      options: {},
      metadata: {},
    },
    setPrompt(text: string) {
      calls.push({ method: "setPrompt", value: text });
      prompt = text;
    },
    insertText(text: string) {
      calls.push({ method: "insertText", value: text });
      if (options?.insertError) throw options.insertError;
      prompt += text;
    },
    async focus() {
      calls.push({ method: "focus" });
      options?.onFocus?.();
      if (options?.focusError) throw options.focusError;
    },
    addAttachment() {},
    removeAttachment() {},
    async setProvider() {},
    async setModel() {},
    async setMode() {},
    async setThinking() {},
    async setOptions() {},
    async setMetadata() {},
  };
  return { composer, calls };
}

function resetMockHost() {
  mockHostState.copied = [];
  mockHostState.copyFailure = null;
  mockHostState.toasts = [];
  mockHostState.focusedComposers = [];
  mockHostState.preferences = { ...defaultPromptManagerPreferences };
}

const nativeHostPlugin = {
  name: "prompt-manager-test-host",
  setup(builder: import("esbuild").PluginBuild) {
    builder.onResolve({ filter: /^(@getpaseo\/plugin\/client(\/ui)?|react-native)$/ }, (args) => ({
      path: args.path,
      namespace: "test-host",
    }));
    builder.onLoad({ filter: /.*/, namespace: "test-host" }, () => ({
      loader: "js",
      contents: `
        import React from 'react';
        const make = name => props => React.createElement(name, props, props.children);
        export const Text = make('Text'), View = make('View'), Pressable = make('Pressable');
        export const TextInput = React.forwardRef((props, ref) => React.createElement('TextInput', { ...props, ref }));
        export const ScrollView = React.forwardRef((props, ref) => React.createElement('ScrollView', { ...props, ref }, props.children));
        export const Icon = make('Icon'), SidebarRow = make('SidebarRow');
        export const Modal = Object.assign(
          ({ open, visible, children, ...props }) => (open ?? visible) ? React.createElement('Modal', props, children) : null,
          { Content: make('ModalContent') },
        );
        export const StyleSheet = { hairlineWidth: 1, absoluteFillObject: {}, create: styles => styles };
        export const copyText = async (text) => {
          if (globalThis.__promptMockHost.copyFailure) throw globalThis.__promptMockHost.copyFailure;
          globalThis.__promptMockHost.copied.push(text);
        };
        export const useToast = () => ({
          show(message, options) { globalThis.__promptMockHost.toasts.push({ kind: 'show', message, variant: options?.variant }); },
          error(message) { globalThis.__promptMockHost.toasts.push({ kind: 'error', message }); },
        });
        export const useComposers = (selector) => {
          if (selector && selector.focused) return globalThis.__promptMockHost.focusedComposers;
          return [];
        };
        export const useSettings = () => ({
          status: 'ready',
          values: globalThis.__promptMockHost.preferences,
          revision: 'rev-1',
          saving: false,
          saveError: null,
          save: async () => true,
          reset: async () => true,
          reload: async () => {},
        });
      `,
    }));
  },
};

const require = createRequire(import.meta.url);

async function loadRuntime() {
  const compiled = await build({
    entryPoints: [new URL("../client/runtime.tsx", import.meta.url).pathname],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    jsx: "automatic",
    external: ["react", "react/jsx-runtime"],
    plugins: [nativeHostPlugin],
  });
  const mod = { exports: {} as { startPromptManager: typeof StartFn } };
  new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, mod, mod.exports);
  return mod.exports;
}

const { startPromptManager } = await loadRuntime();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, __promptMockHost: mockHostState });

const theme = {
  colors: {
    surface0: "#ffffff",
    surface1: "#f5f5f5",
    surface2: "#e8e8e8",
    border: "#d4d4d4",
    foreground: "#111111",
    foregroundMuted: "#666666",
    accent: "#0055cc",
    accentForeground: "#ffffff",
    statusSuccess: "#15803d",
    statusWarning: "#b45309",
    statusDanger: "#b91c1c",
  },
};

function makeSampleRecord(id = "p-1"): PromptRecord {
  const draft = createSamplePromptDraft();
  return {
    ...draft,
    id,
    revision: "11111111-1111-4111-8111-111111111111",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  };
}

function createHarness(initialPrompts: PromptRecord[] = [makeSampleRecord()]) {
  let prompts = [...initialPrompts];
  let screen: PluginScreenContribution | undefined;
  let sidebar: PluginSidebarItemContribution | undefined;
  const actions = new Map<string, PluginActionContribution>();
  const keybindings: PluginKeybindingContribution[] = [];
  const commands = new Map<string, PluginCommandCenterItemContribution>();
  const openedScreens: Array<{ screenId: string; params?: Record<string, string> }> = [];
  let removed = 0;

  const client = {
    async rpc(contract: { name: string }, input: Record<string, unknown>) {
      if (contract.name === listPrompts.name) {
        return { prompts: [...prompts] };
      }
      if (contract.name === savePrompt.name) {
        const id = (input.id as string | undefined) ?? `p-${prompts.length + 1}`;
        const existing = prompts.find((item) => item.id === id);
        const saved: PromptRecord = {
          id,
          revision: "22222222-2222-4222-8222-222222222222",
          name: String(input.name ?? ""),
          description: String(input.description ?? ""),
          tags: (input.tags as string[]) ?? [],
          template: String(input.template ?? ""),
          placeholders: (input.placeholders as PromptRecord["placeholders"]) ?? [],
          createdAt: existing?.createdAt ?? 1_700_000_000_000,
          updatedAt: Date.now(),
        };
        prompts = [saved, ...prompts.filter((item) => item.id !== id)];
        return { status: "saved", prompt: saved };
      }
      if (contract.name === deletePrompt.name) {
        const id = String(input.id);
        prompts = prompts.filter((item) => item.id !== id);
        return { status: "deleted", id };
      }
      throw new Error(`Unexpected RPC: ${contract.name}`);
    },
    addScreen(contribution: PluginScreenContribution) {
      screen = contribution;
      return () => { removed++; };
    },
    addSidebarHeaderItem(contribution: PluginSidebarItemContribution) {
      sidebar = contribution;
      return () => { removed++; };
    },
    addAction(contribution: PluginActionContribution) {
      actions.set(contribution.id, contribution);
      return () => { removed++; };
    },
    addKeybinding(contribution: PluginKeybindingContribution) {
      keybindings.push(contribution);
      return () => { removed++; };
    },
    addCommandCenterItem(contribution: PluginCommandCenterItemContribution | PluginCommandCenterActionItem) {
      if ("action" in contribution) {
        const linked = actions.get(contribution.action);
        assert.ok(linked, `Expected action "${contribution.action}" to be registered before Command Center item`);
        commands.set(contribution.id, {
          id: contribution.id,
          title: linked.title,
          icon: linked.icon ?? "Sparkles",
          keywords: contribution.keywords,
          context: linked.context,
          onSelect: linked.run ?? (() => {}),
        } as PluginCommandCenterItemContribution);
      } else {
        commands.set(contribution.id, contribution);
      }
      return () => { removed++; };
    },
    openScreen(input: { screenId: string; params?: Record<string, string> }) {
      openedScreens.push(input);
    },
  };

  const cleanup = startPromptManager(client as unknown as PluginClientContext);
  return {
    get screen() { return screen!; },
    get sidebar() { return sidebar!; },
    actions,
    keybindings,
    commands,
    openedScreens,
    getPrompts: () => prompts,
    getRemoved: () => removed,
    cleanup,
  };
}

function findByTestId(root: ReactTestRenderer, testID: string): ReactTestInstance {
  const matches = root.root.findAll((node) => typeof node.type === "string" && node.props?.testID === testID);
  assert.ok(matches.length >= 1, `Expected to find element with testID="${testID}"`);
  return matches[0]!;
}

function textOf(node: ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === "string" ? child : textOf(child)))
    .join("");
}

test("Command Center inserts prompt in-place via Sidebar Modal, guides placeholders, and falls back to clipboard when no composer is focused", async () => {
  resetMockHost();

  const harness = createHarness();
  const sidebarProps: PluginSidebarItemProps = {
    theme,
    host: { id: "local", label: "Local" },
    layout: { compact: false, platform: "web" },
    currentScreen: null,
    openScreen: (input) => { harness.openedScreens.push(input); },
    openPopover: () => {},
  };

  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(createElement(harness.sidebar.Component, sidebarProps));
  });

  // Invoke Command Center "Prompt：插入 Prompt" with no focused composer (wired via action + keybinding)
  assert.ok(harness.actions.has("prompt.insert"));
  assert.ok(harness.keybindings.some((binding) => binding.action === "prompt.insert" && binding.combo === "Mod+Alt+P"));
  const insertCmd = harness.commands.get("prompt-manager-insert");
  assert.ok(insertCmd);
  assert.equal(insertCmd.context, "global");

  await act(async () => {
    await insertCmd.onSelect({
      context: "global",
      composers: () => [],
      openScreen: (input: { screenId: string; params?: Record<string, string> }) => { harness.openedScreens.push(input); },
    } as never);
  });

  // Opened in-place without navigating away
  assert.equal(harness.openedScreens.length, 0);
  assert.equal(renderer.root.findAllByType("Modal" as never).length, 1);

  // Pick the sample prompt
  await act(async () => {
    findByTestId(renderer, "prompt-picker-item-p-1").props.onPress();
  });

  // No focused composer -> fallback UI shows copy-only primary action and no secondary copy button
  assert.match(textOf(findByTestId(renderer, "prompt-apply-target-status")), /未检测到聚焦输入框/);
  assert.match(textOf(findByTestId(renderer, "prompt-apply-confirm")), /复制到剪贴板/);
  assert.equal(
    renderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "prompt-apply-copy").length,
    0,
  );

  // Fill text placeholder, customize multi-select, toggle checkbox off, toggle optional-line off
  await act(async () => {
    findByTestId(renderer, "apply-text-target").props.onChangeText("store.ts");
  });
  await act(async () => {
    // Unselect "边界条件" (opt-1) so only "逻辑正确性" remains -> omits separator!
    findByTestId(renderer, "apply-select-focus-opt-1").props.onPress();
  });
  await act(async () => {
    findByTestId(renderer, "apply-checkbox-strict_mode").props.onPress();
  });
  await act(async () => {
    // Turn off include_tests optional line -> nested test_framework & test_cases become skipped!
    findByTestId(renderer, "apply-optional-include_tests").props.onPress();
  });

  assert.ok(findByTestId(renderer, "prompt-apply-split"));
  assert.ok(findByTestId(renderer, "prompt-apply-color-legend"));
  assert.ok(findByTestId(renderer, "apply-skipped-test_framework"));
  assert.ok(findByTestId(renderer, "apply-skipped-test_cases"));
  assert.equal(textOf(findByTestId(renderer, "preview-highlight-target")), "store.ts");
  assert.equal(textOf(findByTestId(renderer, "preview-highlight-focus")), "逻辑正确性");
  assert.equal(textOf(findByTestId(renderer, "preview-highlight-strict_mode")), "请优先总结最关键的 2~3 个问题，保持简洁。");

  const expectedText =
    "请帮我审查 store.ts 的代码改动，重点关注 逻辑正确性。\n请优先总结最关键的 2~3 个问题，保持简洁。";

  // Confirm copy to clipboard
  await act(async () => {
    findByTestId(renderer, "prompt-apply-confirm").props.onPress();
  });

  assert.deepEqual(mockHostState.copied, [expectedText]);
  assert.ok(mockHostState.toasts.some((item) => item.kind === "show" && item.message.includes("剪贴板")));
  // Modal closes after successful copy
  assert.equal(renderer.root.findAllByType("Modal" as never).length, 0);

  await act(async () => { renderer.unmount(); });
  harness.cleanup();
  assert.equal(harness.getRemoved(), 6);
});

test("Command Center falls back to openScreen when Sidebar is not mounted, and surfaces clipboard failure", async () => {
  resetMockHost();
  mockHostState.copyFailure = new Error("clipboard denied");

  const harness = createHarness();
  const insertCmd = harness.commands.get("prompt-manager-insert")!;

  // No sidebar mounted -> falls back to openScreen with modal=apply
  await insertCmd.onSelect({
    context: "global",
    openScreen: (input: { screenId: string; params?: Record<string, string> }) => { harness.openedScreens.push(input); },
  } as never);

  assert.equal(harness.openedScreens.length, 1);
  assert.equal(harness.openedScreens[0]!.screenId, "prompt-manager-hub");
  assert.equal(harness.openedScreens[0]!.params?.modal, "apply");

  // Mount screen in compact mode with params from fallback -> Apply Modal opens automatically
  const screenProps: PluginScreenProps = {
    theme,
    host: { id: "local", label: "Local" },
    layout: { compact: true, platform: "ios" },
    params: harness.openedScreens[0]!.params ?? {},
    openScreen: (input) => { harness.openedScreens.push(input); },
  };

  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(createElement(harness.screen.Component, screenProps));
  });

  assert.equal(renderer.root.findAllByType("Modal" as never).length, 1);

  await act(async () => {
    findByTestId(renderer, "prompt-picker-item-p-1").props.onPress();
  });
  await act(async () => {
    findByTestId(renderer, "prompt-apply-confirm").props.onPress();
  });

  // Clipboard failed -> modal stays open and reports error toast
  assert.equal(renderer.root.findAllByType("Modal" as never).length, 1);
  assert.ok(mockHostState.toasts.some((item) => item.kind === "error"));

  await act(async () => { renderer.unmount(); });
  harness.cleanup();
});

test("Sidebar Management Screen supports creating, inserting placeholder tokens, saving, and deleting", async () => {
  mockHostState.copied = [];
  mockHostState.copyFailure = null;
  mockHostState.toasts = [];

  const harness = createHarness([]);
  const screenProps: PluginScreenProps = {
    theme,
    host: { id: "local", label: "Local" },
    layout: { compact: false, platform: "web" },
    params: {},
    openScreen: (input) => { harness.openedScreens.push(input); },
  };

  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(createElement(harness.screen.Component, screenProps));
  });

  // Click "+ 新建"
  await act(async () => {
    findByTestId(renderer, "prompt-manager-new-btn").props.onPress();
  });

  await act(async () => {
    findByTestId(renderer, "prompt-editor-name").props.onChangeText("我的新 Prompt");
    findByTestId(renderer, "prompt-editor-tags").props.onChangeText("开发, 常用");
  });

  // Use quick-insert toolbar buttons
  await act(async () => {
    findByTestId(renderer, "insert-placeholder-text").props.onPress();
  });
  await act(async () => {
    findByTestId(renderer, "insert-placeholder-optional-line").props.onPress();
  });

  // Save via RPC
  await act(async () => {
    findByTestId(renderer, "prompt-editor-save-btn").props.onPress();
  });

  assert.equal(harness.getPrompts().length, 1);
  assert.equal(harness.getPrompts()[0]!.name, "我的新 Prompt");
  assert.deepEqual(harness.getPrompts()[0]!.tags, ["开发", "常用"]);
  assert.equal(harness.getPrompts()[0]!.placeholders.length, 2);

  // Open delete confirmation modal and confirm
  await act(async () => {
    findByTestId(renderer, "prompt-editor-delete-btn").props.onPress();
  });
  await act(async () => {
    findByTestId(renderer, "prompt-editor-delete-confirm").props.onPress();
  });

  assert.equal(harness.getPrompts().length, 0);

  await act(async () => { renderer.unmount(); });
  harness.cleanup();
});

test("Wide editor supports collapsible list, cursor-position insert, cursor-to-card sync, collapsed summary, and locate", async () => {
  mockHostState.copied = [];
  mockHostState.copyFailure = null;
  mockHostState.toasts = [];

  const harness = createHarness([makeSampleRecord("p-1")]);
  const screenProps: PluginScreenProps = {
    theme,
    host: { id: "local", label: "Local" },
    layout: { compact: false, platform: "web" },
    params: {},
    openScreen: (input) => { harness.openedScreens.push(input); },
  };

  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(createElement(harness.screen.Component, screenProps));
  });

  // Wide split layout is active: left template editor + right placeholder inspector
  assert.ok(findByTestId(renderer, "prompt-editor-split"));
  assert.ok(findByTestId(renderer, "prompt-editor-inspector"));
  assert.ok(findByTestId(renderer, "prompt-manager-list-pane"));

  // Web template editor renders synchronized bold/colored backdrop for recognized placeholders
  assert.ok(findByTestId(renderer, "prompt-editor-highlight-backdrop"));
  assert.equal(textOf(findByTestId(renderer, "editor-highlight-token-target")), "{{target}}");
  assert.equal(textOf(findByTestId(renderer, "editor-highlight-token-include_tests")), "{{?include_tests}}");

  // Collapse template list pane on wide screen
  await act(async () => {
    findByTestId(renderer, "prompt-manager-toggle-list-btn").props.onPress();
  });
  assert.equal(
    renderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "prompt-manager-list-pane").length,
    0,
  );

  // Collapsed placeholder card shows summary chips (default collapsed when > 3 placeholders)
  assert.ok(findByTestId(renderer, "placeholder-summary-focus"));
  assert.match(textOf(findByTestId(renderer, "placeholder-summary-focus")), /5 个选项/);

  // Simulate moving cursor onto {{focus}} in template -> shows cursor context bar & auto-expands focus card
  const templateInput = findByTestId(renderer, "prompt-editor-template");
  const templateText = String(templateInput.props.value);
  const focusOffset = templateText.indexOf("{{focus}}") + 3;
  await act(async () => {
    templateInput.props.onSelectionChange({ nativeEvent: { selection: { start: focusOffset, end: focusOffset } } });
  });

  assert.ok(findByTestId(renderer, "prompt-editor-cursor-bar"));
  assert.match(textOf(findByTestId(renderer, "prompt-editor-cursor-bar")), /关注维度/);
  assert.ok(findByTestId(renderer, "placeholder-active-badge-focus"));
  assert.ok(findByTestId(renderer, "editor-select-multiple-focus"));

  // Click "定位到正文" on target card -> sets locate status notice
  await act(async () => {
    findByTestId(renderer, "placeholder-locate-target").props.onPress();
  });
  assert.match(textOf(findByTestId(renderer, "prompt-editor-locate-status")), /已定位 \{\{target\}\} · 第 1 行/);

  // Move cursor to index 3 and insert a text placeholder -> inserts at cursor position instead of end!
  await act(async () => {
    findByTestId(renderer, "prompt-editor-template").props.onSelectionChange({
      nativeEvent: { selection: { start: 3, end: 3 } },
    });
  });
  await act(async () => {
    findByTestId(renderer, "insert-placeholder-text").props.onPress();
  });

  const updatedTemplate = String(findByTestId(renderer, "prompt-editor-template").props.value);
  assert.ok(updatedTemplate.startsWith("请帮我{{变量}}审查"), `Expected cursor insertion, got: ${updatedTemplate.slice(0, 30)}`);

  await act(async () => { renderer.unmount(); });
  harness.cleanup();
});

test("Compact editor provides Edit/Annotate mode toggle and opens focused placeholder config modal on tap", async () => {
  mockHostState.copied = [];
  mockHostState.copyFailure = null;
  mockHostState.toasts = [];

  const harness = createHarness([makeSampleRecord("p-1")]);
  const screenProps: PluginScreenProps = {
    theme,
    host: { id: "local", label: "Local" },
    layout: { compact: true, platform: "ios" },
    params: {},
    openScreen: (input) => { harness.openedScreens.push(input); },
  };

  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(createElement(harness.screen.Component, screenProps));
  });

  // Open sample prompt from compact list
  await act(async () => {
    findByTestId(renderer, "prompt-list-item-p-1").props.onPress();
  });

  // Compact mode has Edit / Annotate toggle and does NOT render wide split
  assert.ok(findByTestId(renderer, "template-mode-edit"));
  assert.ok(findByTestId(renderer, "template-mode-annotate"));
  assert.equal(
    renderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "prompt-editor-split").length,
    0,
  );

  // Switch to Annotate mode and tap {{target}} inline pill -> opens focused config modal
  await act(async () => {
    findByTestId(renderer, "template-mode-annotate").props.onPress();
  });
  assert.ok(findByTestId(renderer, "template-annotated-view"));

  const targetPills = renderer.root.findAll(
    (node) => typeof node.type === "string" && typeof node.props?.testID === "string" && node.props.testID.startsWith("annotated-token-target-"),
  );
  assert.ok(targetPills.length >= 1, "Expected clickable annotated token pill for target");

  await act(async () => {
    targetPills[0]!.props.onPress();
  });

  assert.ok(findByTestId(renderer, "placeholder-config-modal"));
  assert.ok(findByTestId(renderer, "editor-label-target"));

  // Update label inside modal and locate back to template -> closes modal and returns to edit mode
  await act(async () => {
    findByTestId(renderer, "editor-label-target").props.onChangeText("目标文件");
  });
  await act(async () => {
    findByTestId(renderer, "placeholder-modal-locate-btn").props.onPress();
  });

  assert.equal(
    renderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "placeholder-config-modal").length,
    0,
  );
  assert.ok(findByTestId(renderer, "prompt-editor-template"));
  assert.match(textOf(findByTestId(renderer, "prompt-editor-locate-status")), /已定位 \{\{target\}\}/);

  await act(async () => { renderer.unmount(); });
  harness.cleanup();
});

test("Interactive UX features respect live host preferences toggles on both wide and compact layouts", async () => {
  mockHostState.copied = [];
  mockHostState.copyFailure = null;
  mockHostState.toasts = [];
  mockHostState.preferences = {
    wideEditorLayout: "stacked",
    editorFontSize: "large",
    highlightPlaceholdersInEditor: false,
    insertAtCursor: false,
    cursorSyncPlaceholder: false,
    compactPlaceholderInteraction: "inline",
    compactAnnotateMode: false,
    showCollapsedSummary: false,
    showLocateButton: false,
  };

  try {
    const harness = createHarness([makeSampleRecord("p-1")]);
    const wideProps: PluginScreenProps = {
      theme,
      host: { id: "local", label: "Local" },
      layout: { compact: false, platform: "web" },
      params: {},
      openScreen: (input) => { harness.openedScreens.push(input); },
    };

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(createElement(harness.screen.Component, wideProps));
    });

    // Wide stacked layout instead of split
    assert.ok(findByTestId(renderer, "prompt-editor-stacked"));
    assert.equal(
      renderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "prompt-editor-split").length,
      0,
    );

    // Highlight backdrop disabled, collapsed summaries hidden, locate button hidden
    assert.equal(
      renderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "prompt-editor-highlight-backdrop").length,
      0,
    );
    assert.equal(
      renderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "placeholder-summary-focus").length,
      0,
    );
    assert.equal(
      renderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "placeholder-locate-target").length,
      0,
    );

    // Cursor sync disabled: placing cursor on {{focus}} does NOT open cursor bar or auto-expand card
    const templateInput = findByTestId(renderer, "prompt-editor-template");
    const templateText = String(templateInput.props.value);
    const focusOffset = templateText.indexOf("{{focus}}") + 2;
    await act(async () => {
      templateInput.props.onSelectionChange({ nativeEvent: { selection: { start: focusOffset, end: focusOffset } } });
    });
    assert.equal(
      renderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "prompt-editor-cursor-bar").length,
      0,
    );

    // Insert at cursor disabled: inserting appends to end even with cursor at index 3
    await act(async () => {
      findByTestId(renderer, "prompt-editor-template").props.onSelectionChange({
        nativeEvent: { selection: { start: 3, end: 3 } },
      });
    });
    await act(async () => {
      findByTestId(renderer, "insert-placeholder-text").props.onPress();
    });
    const updatedTemplate = String(findByTestId(renderer, "prompt-editor-template").props.value);
    assert.ok(updatedTemplate.endsWith("{{变量}}"), `Expected append to end, got: ${updatedTemplate.slice(-20)}`);

    await act(async () => { renderer.unmount(); });

    // Compact mode with annotate disabled and inline expansion enabled
    let compactRenderer!: ReactTestRenderer;
    await act(async () => {
      compactRenderer = create(
        createElement(harness.screen.Component, {
          ...wideProps,
          layout: { compact: true, platform: "web" },
        }),
      );
    });
    await act(async () => {
      findByTestId(compactRenderer, "prompt-list-item-p-1").props.onPress();
    });
    assert.equal(
      compactRenderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "template-mode-annotate").length,
      0,
    );
    // Tapping placeholder card expands inline instead of opening modal
    await act(async () => {
      findByTestId(compactRenderer, "placeholder-card-toggle-target").props.onPress();
    });
    assert.ok(findByTestId(compactRenderer, "editor-label-target"));
    assert.equal(
      compactRenderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "placeholder-config-modal").length,
      0,
    );

    await act(async () => { compactRenderer.unmount(); });
    harness.cleanup();
  } finally {
    resetMockHost();
  }
});

test("Focused Composer inserts rendered prompt directly with focus, and preserves secondary manual copy", async () => {
  resetMockHost();
  let modalOpenDuringFocus: boolean | null = null;
  let renderer!: ReactTestRenderer;
  const agentHandle = createFakeComposer({
    context: "agent",
    onFocus() {
      modalOpenDuringFocus = renderer.root.findAllByType("Modal" as never).length > 0;
    },
  });
  mockHostState.focusedComposers = [agentHandle.composer];

  const plainRecord: PromptRecord = {
    id: "p-plain",
    revision: "33333333-3333-4333-8333-333333333333",
    name: "快速总结",
    description: "无占位符纯文本模板",
    tags: ["快捷"],
    template: "请总结以上变更并列出风险点。",
    placeholders: [],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_100,
  };

  const harness = createHarness([makeSampleRecord("p-1"), plainRecord]);
  const sidebarProps: PluginSidebarItemProps = {
    theme,
    host: { id: "local", label: "Local" },
    layout: { compact: false, platform: "web" },
    currentScreen: null,
    openScreen: (input) => { harness.openedScreens.push(input); },
    openPopover: () => {},
  };

  await act(async () => {
    renderer = create(createElement(harness.sidebar.Component, sidebarProps));
  });

  const insertCmd = harness.commands.get("prompt-manager-insert")!;
  await act(async () => {
    await insertCmd.onSelect({
      context: "global",
      composers: () => [agentHandle.composer],
      openScreen: (input: { screenId: string; params?: Record<string, string> }) => { harness.openedScreens.push(input); },
    } as never);
  });

  // Plain template quick action shows "直接插入" when a composer is focused
  assert.match(textOf(findByTestId(renderer, "prompt-picker-quick-apply-p-plain")), /直接插入/);

  // Pick parameterized prompt and confirm primary action -> insertText then focus
  await act(async () => {
    findByTestId(renderer, "prompt-picker-item-p-1").props.onPress();
  });
  await act(async () => {
    findByTestId(renderer, "apply-text-target").props.onChangeText("runtime.tsx");
    findByTestId(renderer, "apply-select-focus-opt-1").props.onPress();
    findByTestId(renderer, "apply-checkbox-strict_mode").props.onPress();
    findByTestId(renderer, "apply-optional-include_tests").props.onPress();
  });

  assert.match(textOf(findByTestId(renderer, "prompt-apply-target-status")), /当前对话输入框/);
  assert.match(textOf(findByTestId(renderer, "prompt-apply-confirm")), /插入到输入框/);
  assert.match(textOf(findByTestId(renderer, "prompt-apply-copy")), /复制/);

  const expectedText =
    "请帮我审查 runtime.tsx 的代码改动，重点关注 逻辑正确性。\n请优先总结最关键的 2~3 个问题，保持简洁。";

  await act(async () => {
    findByTestId(renderer, "prompt-apply-confirm").props.onPress();
  });

  assert.deepEqual(agentHandle.calls, [
    { method: "insertText", value: expectedText },
    { method: "focus" },
  ]);
  assert.equal(modalOpenDuringFocus, false, "Modal must dismiss before calling composer.focus()");
  assert.deepEqual(mockHostState.copied, []);
  assert.ok(
    mockHostState.toasts.some(
      (item) => item.kind === "show" && item.variant === "success" && item.message.includes("当前对话输入框"),
    ),
  );
  assert.equal(renderer.root.findAllByType("Modal" as never).length, 0);

  // Reopen with a "draft" composer and choose secondary manual copy instead of inserting
  const draftHandle = createFakeComposer({ context: "draft" });
  mockHostState.focusedComposers = [draftHandle.composer];
  mockHostState.toasts = [];

  await act(async () => {
    await insertCmd.onSelect({
      context: "global",
      composers: () => [draftHandle.composer],
      openScreen: (input: { screenId: string; params?: Record<string, string> }) => { harness.openedScreens.push(input); },
    } as never);
  });
  await act(async () => {
    findByTestId(renderer, "prompt-picker-item-p-plain").props.onPress();
  });
  assert.match(textOf(findByTestId(renderer, "prompt-apply-target-status")), /新会话草稿输入框/);

  await act(async () => {
    findByTestId(renderer, "prompt-apply-copy").props.onPress();
  });

  assert.deepEqual(draftHandle.calls, []);
  assert.deepEqual(mockHostState.copied, ["请总结以上变更并列出风险点。"]);
  assert.ok(mockHostState.toasts.some((item) => item.kind === "show" && item.message.includes("剪贴板")));
  assert.equal(renderer.root.findAllByType("Modal" as never).length, 0);

  // Quick-insert button on a plain prompt with "new-workspace" composer inserts directly
  const newWorkspaceHandle = createFakeComposer({ context: "new-workspace" });
  mockHostState.focusedComposers = [newWorkspaceHandle.composer];
  mockHostState.toasts = [];

  await act(async () => {
    await insertCmd.onSelect({
      context: "global",
      composers: () => [newWorkspaceHandle.composer],
      openScreen: (input: { screenId: string; params?: Record<string, string> }) => { harness.openedScreens.push(input); },
    } as never);
  });
  await act(async () => {
    findByTestId(renderer, "prompt-picker-quick-apply-p-plain").props.onPress();
  });

  assert.deepEqual(newWorkspaceHandle.calls, [
    { method: "insertText", value: "请总结以上变更并列出风险点。" },
    { method: "focus" },
  ]);
  assert.ok(
    mockHostState.toasts.some(
      (item) => item.kind === "show" && item.variant === "success" && item.message.includes("新建工作区输入框"),
    ),
  );
  assert.equal(renderer.root.findAllByType("Modal" as never).length, 0);

  await act(async () => { renderer.unmount(); });
  harness.cleanup();
  resetMockHost();
});

test("Composer insertText or focus failure gracefully falls back to clipboard, and dual failure preserves selectable text", async () => {
  resetMockHost();

  const plainRecord: PromptRecord = {
    id: "p-plain",
    revision: "33333333-3333-4333-8333-333333333333",
    name: "快速总结",
    description: "",
    tags: [],
    template: "请输出简要结论。",
    placeholders: [],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_100,
  };

  const harness = createHarness([plainRecord]);
  const sidebarProps: PluginSidebarItemProps = {
    theme,
    host: { id: "local", label: "Local" },
    layout: { compact: false, platform: "web" },
    currentScreen: null,
    openScreen: (input) => { harness.openedScreens.push(input); },
    openPopover: () => {},
  };

  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(createElement(harness.sidebar.Component, sidebarProps));
  });

  const insertCmd = harness.commands.get("prompt-manager-insert")!;

  // Case A: insertText throws -> falls back to clipboard with warning toast & closes modal
  const failingInsert = createFakeComposer({
    context: "agent",
    insertError: new Error("composer disposed"),
  });
  mockHostState.focusedComposers = [failingInsert.composer];

  await act(async () => {
    await insertCmd.onSelect({
      context: "global",
      composers: () => [failingInsert.composer],
      openScreen: () => {},
    } as never);
  });
  await act(async () => {
    findByTestId(renderer, "prompt-picker-item-p-plain").props.onPress();
  });
  await act(async () => {
    findByTestId(renderer, "prompt-apply-confirm").props.onPress();
  });

  assert.deepEqual(mockHostState.copied, ["请输出简要结论。"]);
  assert.ok(
    mockHostState.toasts.some(
      (item) => item.kind === "show" && item.variant === "warning" && item.message.includes("回退复制到剪贴板"),
    ),
  );
  assert.equal(renderer.root.findAllByType("Modal" as never).length, 0);

  // Case B: insertText succeeds, focus rejects -> backs up to clipboard with warning toast & closes modal
  mockHostState.copied = [];
  mockHostState.toasts = [];
  const failingFocus = createFakeComposer({
    context: "agent",
    focusError: new Error("tab closed"),
  });
  mockHostState.focusedComposers = [failingFocus.composer];

  await act(async () => {
    await insertCmd.onSelect({
      context: "global",
      composers: () => [failingFocus.composer],
      openScreen: () => {},
    } as never);
  });
  await act(async () => {
    findByTestId(renderer, "prompt-picker-item-p-plain").props.onPress();
  });
  await act(async () => {
    findByTestId(renderer, "prompt-apply-confirm").props.onPress();
  });

  assert.deepEqual(failingFocus.calls, [
    { method: "insertText", value: "请输出简要结论。" },
    { method: "focus" },
  ]);
  assert.deepEqual(mockHostState.copied, ["请输出简要结论。"]);
  assert.ok(
    mockHostState.toasts.some(
      (item) => item.kind === "show" && item.variant === "warning" && item.message.includes("聚焦失败"),
    ),
  );
  assert.equal(renderer.root.findAllByType("Modal" as never).length, 0);

  // Case C: quick-insert fails AND clipboard fails -> reveals selectable fallback TextInput & keeps modal open
  mockHostState.copied = [];
  mockHostState.toasts = [];
  mockHostState.copyFailure = new Error("clipboard denied");
  const dualFail = createFakeComposer({
    context: "agent",
    insertError: new Error("input detached"),
  });
  mockHostState.focusedComposers = [dualFail.composer];

  await act(async () => {
    await insertCmd.onSelect({
      context: "global",
      composers: () => [dualFail.composer],
      openScreen: () => {},
    } as never);
  });
  await act(async () => {
    findByTestId(renderer, "prompt-picker-quick-apply-p-plain").props.onPress();
  });

  assert.equal(renderer.root.findAllByType("Modal" as never).length, 1);
  assert.match(textOf(findByTestId(renderer, "prompt-apply-error-text")), /回退复制到剪贴板失败/);
  assert.equal(findByTestId(renderer, "prompt-apply-fallback-input").props.value, "请输出简要结论。");
  assert.ok(mockHostState.toasts.some((item) => item.kind === "error"));

  await act(async () => { renderer.unmount(); });
  harness.cleanup();
  resetMockHost();
});

test("Compact fallback navigation preserves composer captured by Command Center and clears it after close", async () => {
  resetMockHost();
  const capturedHandle = createFakeComposer({ context: "agent" });

  const harness = createHarness([makeSampleRecord("p-1")]);
  const insertCmd = harness.commands.get("prompt-manager-insert")!;

  // Sidebar is unmounted (compact drawer closed), Command Center captures focused composer before navigating
  await insertCmd.onSelect({
    context: "global",
    composers: () => [capturedHandle.composer],
    openScreen: (input: { screenId: string; params?: Record<string, string> }) => { harness.openedScreens.push(input); },
  } as never);

  assert.equal(harness.openedScreens.length, 1);
  // After navigating to Prompt Manager screen, live focused composer is now empty
  mockHostState.focusedComposers = [];

  const compactScreenProps: PluginScreenProps = {
    theme,
    host: { id: "local", label: "Local" },
    layout: { compact: true, platform: "ios" },
    params: harness.openedScreens[0]!.params ?? {},
    openScreen: (input) => { harness.openedScreens.push(input); },
  };

  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(createElement(harness.screen.Component, compactScreenProps));
  });

  assert.equal(renderer.root.findAllByType("Modal" as never).length, 1);

  await act(async () => {
    findByTestId(renderer, "prompt-picker-item-p-1").props.onPress();
  });

  // Compact layout renders vertical footer with captured target, secondary copy, and primary insert
  assert.equal(
    renderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "prompt-apply-split").length,
    0,
  );
  assert.match(textOf(findByTestId(renderer, "prompt-apply-target-status")), /目标：当前对话输入框/);
  assert.match(textOf(findByTestId(renderer, "prompt-apply-copy")), /复制/);
  assert.match(textOf(findByTestId(renderer, "prompt-apply-confirm")), /插入到输入框/);

  await act(async () => {
    findByTestId(renderer, "prompt-apply-confirm").props.onPress();
  });

  assert.equal(capturedHandle.calls.length, 2);
  assert.equal(capturedHandle.calls[0]!.method, "insertText");
  assert.equal(capturedHandle.calls[1]!.method, "focus");
  assert.equal(renderer.root.findAllByType("Modal" as never).length, 0);

  // Opening apply modal manually from manager list afterwards does NOT leak the previous captured composer
  await act(async () => {
    findByTestId(renderer, "prompt-list-item-p-1").props.onPress();
  });
  await act(async () => {
    findByTestId(renderer, "prompt-editor-apply-btn").props.onPress();
  });
  assert.match(textOf(findByTestId(renderer, "prompt-apply-target-status")), /未检测到聚焦输入框/);
  assert.match(textOf(findByTestId(renderer, "prompt-apply-confirm")), /复制到剪贴板/);
  assert.equal(
    renderer.root.findAll((node) => typeof node.type === "string" && node.props?.testID === "prompt-apply-copy").length,
    0,
  );

  await act(async () => { renderer.unmount(); });
  harness.cleanup();
  resetMockHost();
});
