import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { build } from "esbuild";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { preferencesSchema, type Preview, type RuntimeCatalog, type Snapshot } from "../shared/contracts";

// Use real React state/effects while replacing only host-native components and RPC transport.
const require = createRequire(import.meta.url);
const compiled = await build({
  stdin: {
    contents: `export { PiSettingsPage } from "../client/page"; export { PiPluginPreferences } from "../client/settings";`,
    resolveDir: new URL(".", import.meta.url).pathname,
  },
  bundle: true,
  write: false,
  format: "cjs",
  platform: "node",
  jsx: "automatic",
  external: ["react", "react/jsx-runtime"],
  plugins: [{
    name: "paseo-test-host",
    setup(builder) {
      builder.onResolve({ filter: /^(@getpaseo\/plugin\/client(?:\/ui)?|react-native)$/ }, (args) => ({ path: args.path, namespace: "test-host" }));
      builder.onLoad({ filter: /.*/, namespace: "test-host" }, (args) => ({
        loader: "js",
        contents: args.path.endsWith("/client")
          ? `export const useRpc = contract => globalThis.__piTestRpc[contract.name];
             export const useSettings = () => globalThis.__piTestSettings;`
          : `import React from 'react';
             const component = name => props => React.createElement(name, props, props.children);
             export const Linking = { openURL: async () => {} };
             export const Text = component('Text'), View = component('View'), Pressable = component('Pressable'), TextInput = component('TextInput'), ScrollView = component('ScrollView');
             export const Icon = component('Icon'), ProviderIcon = component('ProviderIcon'), Markdown = component('Markdown');
             export const SettingsAction = component('SettingsAction'), SettingsCard = component('SettingsCard'), SettingsInput = component('SettingsInput'), SettingsRow = component('SettingsRow'), SettingsSection = component('SettingsSection'), SettingsSelect = component('SettingsSelect'), SettingsSwitch = component('SettingsSwitch');
             export const Modal = props => props.open ? React.createElement('Modal', props, props.children) : null;
             Modal.Content = component('ModalContent');`,
      }));
    },
  }],
});

const module = { exports: {} as { PiSettingsPage: React.ComponentType<PluginSurfaceProps>; PiPluginPreferences: React.ComponentType<PluginSurfaceProps> } };
new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, module, module.exports);
const { PiSettingsPage, PiPluginPreferences } = module.exports;
const globals = globalThis as typeof globalThis & {
  __piTestRpc: Record<string, (input: any) => Promise<any>>;
  __piTestSettings: any;
  IS_REACT_ACT_ENVIRONMENT: boolean;
};
globals.IS_REACT_ACT_ENVIRONMENT = true;

const theme: PluginSurfaceProps["theme"] = {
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
};

function runtimeFixture(): RuntimeCatalog {
  return {
    sdkAvailable: true,
    sdkVersion: "1.7.0",
    refreshFailed: false,
    providers: [
      { id: "openai", name: "ChatGPT Plus/Pro", connected: true },
      { id: "anthropic", name: "Anthropic (Claude Pro/Max)", connected: false },
    ],
    allProviders: [
      { id: "openai", name: "OpenAI", hasOAuth: true, oauthName: "ChatGPT Plus/Pro", oauthConnected: true, hasApiKey: true, apiKeyConfigured: false, modelCount: 2 },
      { id: "anthropic", name: "Anthropic", hasOAuth: true, oauthName: "Anthropic (Claude Pro/Max)", oauthConnected: false, hasApiKey: true, apiKeyConfigured: true, apiKeySource: "stored", modelCount: 1 },
      { id: "google-gemini-cli", name: "Google Gemini", hasOAuth: true, oauthName: "Google Gemini CLI", oauthConnected: false, hasApiKey: true, apiKeyConfigured: false, modelCount: 4 },
      { id: "openrouter", name: "OpenRouter", hasOAuth: false, oauthConnected: false, hasApiKey: true, apiKeyConfigured: false, modelCount: 120 },
      { id: "groq", name: "Groq", hasOAuth: false, oauthConnected: false, hasApiKey: true, apiKeyConfigured: false, modelCount: 12 },
      { id: "llama.cpp", name: "llama.cpp", hasOAuth: false, oauthConnected: false, hasApiKey: true, apiKeyConfigured: false, modelCount: 0 },
    ],
    models: [
      { provider: "openai", id: "gpt-5.4", name: "GPT-5.4", context: "200000", contextWindow: 200000, maxOutput: "16384", reasoning: true, images: true },
      { provider: "openai", id: "gpt-4.1", name: "GPT-4.1", context: "128000", contextWindow: 128000, maxOutput: "16384", reasoning: false, images: true },
      { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", context: "200000", contextWindow: 200000, maxOutput: "8192", reasoning: true, images: true },
    ],
    rules: [{ pattern: "openai/*", matches: [{ ref: "openai/gpt-5.4" }, { ref: "openai/gpt-4.1" }] }],
  };
}

function snapshot(confirmDiff = true): Snapshot {
  return {
    scope: {},
    directory: "/test/agent",
    agentDir: "/test/agent",
    defaultAgentDir: "/test/agent",
    preferences: preferencesSchema.parse({ confirmDiff }),
    documents: ["settings", "models", "mcp", "preferences"].map((kind) => ({
      kind: kind as Snapshot["documents"][number]["kind"],
      path: `/test/agent/${kind}.json`,
      text: kind === "preferences" ? JSON.stringify({ confirmDiff }) : "{}",
      revision: "v1",
      exists: true,
      error: null,
    })),
    globalSettings: "{}",
    globalMcp: "{}",
    resources: [],
    packages: [],
    warnings: [],
  };
}

async function mount(
  t: { after(fn: () => Promise<void>): void },
  options: {
    confirmDiff?: boolean;
    commitError?: boolean;
    compact?: boolean;
    preferences?: boolean;
    warnings?: string[];
    configure?(state: Snapshot): void;
    handlers?: Record<string, (input: any) => Promise<any>>;
  } = {},
) {
  const calls: { method: string; input: any }[] = [];
  const state = snapshot(options.confirmDiff ?? true);
  state.warnings = options.warnings ?? [];
  options.configure?.(state);
  const plan: Preview = {
    token: "preview-1",
    title: "Save",
    expiresAt: "2099-01-01T00:00:00Z",
    confirmationRequired: options.confirmDiff ?? true,
    changes: [{ path: "/test/agent/settings.json", diff: "--- old\n+++ new\n+new-model\n", additions: 1, deletions: 0 }],
    artifacts: [],
    warnings: [],
  };
  const savedSettingsCalls: { values: any; revision: string }[] = [];
  let savePrefResult = true;
  let prefReloads = 0;
  globals.__piTestSettings = {
    status: "ready",
    revision: "pref-rev-1",
    values: { agentDir: "", piExecutable: "pi", confirmDiff: options.confirmDiff ?? true },
    saving: false,
    saveError: null,
    save: async (values: any, revision: string) => {
      savedSettingsCalls.push({ values, revision });
      if (savePrefResult) {
        globals.__piTestSettings = {
          ...globals.__piTestSettings,
          values,
          revision: `pref-rev-${savedSettingsCalls.length + 1}`,
          saveError: null,
        };
      }
      return savePrefResult;
    },
    reload: async () => { prefReloads++; },
    reset: async () => true,
  };
  const handlers: Record<string, (input: any) => Promise<any>> = {
    read: async (scope) => ({ ...state, scope }),
    preferences: async () => ({ document: state.documents.find((d) => d.kind === "preferences")!, defaultAgentDir: "/test/agent" }),
    workspaces: async () => [{ id: "ws-1", name: "App", directory: "/worktrees/app" }],
    prepare: async () => plan,
    discard: async () => ({ discarded: true }),
    commit: async () => { if (options.commitError) throw new Error("配置已被修改"); return { message: "已应用" }; },
    models: async () => [],
    "runtime-catalog": async () => runtimeFixture(),
    "api-key-save": async () => ({ success: true }),
    "api-key-remove": async () => ({ success: true }),
    "discover-models": async () => ({ endpoint: "https://custom.example/v1/models", models: [{ id: "disc-1", contextWindow: 65536, reasoning: true }] }),
    "test-model": async () => ({ elapsedMs: 120, responseText: "OK" }),
    "probe-mcp": async () => ({ state: "connected", tools: ["echo"], elapsedMs: 42 }),
    "search-packages": async () => [{ name: "pi-demo", version: "1.0.0", description: "Demo package" }],
    "search-skills": async () => [{ package: "owner/repo@demo-skill", name: "demo-skill", installs: "4.2K 次安装", url: "https://skills.sh/owner/repo/demo-skill" }],
    resource: async () => ({ text: "---\nname: demo\ndescription: Demo skill\n---\n# demo\n\nFollow these steps.", revision: "res-1" }),
    ...options.handlers,
  };
  globals.__piTestRpc = Object.fromEntries(Object.entries(handlers).map(([key, fn]) => [`zeonest.pi-settings.${key}`, async (input: any) => {
    calls.push({ method: key, input });
    return fn(input);
  }]));
  let root!: ReactTestRenderer;
  const props = { host: { id: "h1", label: "Local" }, theme, layout: { compact: options.compact ?? false, platform: "web" as const } } as PluginSurfaceProps;
  await act(async () => { root = create(React.createElement(options.preferences ? PiPluginPreferences : PiSettingsPage, props)); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  t.after(async () => { await act(async () => { root.unmount(); }); });
  const host = (type: string, label: string) => {
    const found = root.root.findAll((node) => String(node.type) === type && (node.props.accessibilityLabel === label || node.props.label === label))[0];
    assert.ok(found, `Expected ${type} with label "${label}"`);
    return found;
  };
  return {
    root,
    calls,
    savedSettingsCalls,
    host,
    setSavePrefResult(value: boolean) { savePrefResult = value; },
    getPrefReloads() { return prefReloads; },
  };
}

test("auto-loads runtime catalog, shows connected OAuth/API Key providers, AddProviderPicker, and custom provider discovery", async (t) => {
  const { root, calls, host } = await mount(t);
  assert.ok(calls.some((call) => call.method === "runtime-catalog"), "runtime catalog auto-loads without modal gate");
  assert.ok(host("Pressable", "ChatGPT Plus/Pro"), "connected OAuth provider appears in sidebar");
  assert.ok(host("Pressable", "Anthropic"), "configured API Key provider appears in sidebar");

  // Open AddProviderPicker and add a custom provider
  await act(async () => host("Pressable", "添加供应商").props.onPress());
  assert.ok(host("Pressable", "配置 API Key OpenRouter"), "unconfigured API key provider appears in picker");
  await act(async () => host("Pressable", "添加 OpenAI / Anthropic 兼容端点").props.onPress());

  const baseUrlField = host("TextInput", "Base URL");
  await act(async () => baseUrlField.props.onChangeText("https://custom.example/v1"));
  assert.equal(host("TextInput", "Base URL"), baseUrlField, "typing does not remount input");

  // Discover models from upstream endpoint and add selected
  await act(async () => host("Pressable", "拉取模型列表").props.onPress());
  assert.ok(calls.some((call) => call.method === "discover-models"));
  await act(async () => host("Pressable", "disc-1").props.onPress());
  await act(async () => host("Pressable", "添加所选（1）").props.onPress());

  await act(async () => host("Pressable", "保存（1）").props.onPress());
  const request = calls.find((call) => call.method === "prepare")!.input;
  assert.equal(request.edits[0].kind, "models");
  const providers = JSON.parse(request.edits[0].text).providers;
  assert.equal(providers["custom-provider"].baseUrl, "https://custom.example/v1");
  assert.ok(providers["custom-provider"].models.some((m: { id: string }) => m.id === "disc-1"));
  assert.equal(calls.filter((call) => call.method === "commit").length, 0, "diff modal requires explicit confirmation");
  assert.ok(root.root.findAll((node) => String(node.type) === "Modal").length > 0);
});

test("renders native ProviderIcon across sidebar, detail headings, model inventory, add-provider picker, and compact navigation with fallbacks", async (t) => {
  const { root, host } = await mount(t, {
    configure(state) {
      const modelsDoc = state.documents.find((d) => d.kind === "models")!;
      modelsDoc.text = JSON.stringify({
        providers: {
          "custom-proxy": { api: "openai-completions", baseUrl: "https://proxy.example/v1", models: [{ id: "my-model" }] },
          mistral: { api: "openai-completions", baseUrl: "https://api.mistral.ai/v1", models: [{ id: "mistral-large" }] },
        },
      });
    },
  });

  const providerIcons = () => root.root.findAll((node) => String(node.type) === "ProviderIcon");
  const initialIcons = providerIcons();
  assert.ok(initialIcons.some((n) => n.props.provider === "codex" && n.props.hostId === "h1" && n.props.size === 15), "openai OAuth row uses codex ProviderIcon with hostId");
  assert.ok(initialIcons.some((n) => n.props.provider === "claude" && n.props.hostId === "h1" && n.props.size === 15), "anthropic API Key row uses claude ProviderIcon with hostId");
  assert.ok(initialIcons.some((n) => n.props.provider === "mistral-vibe" && n.props.hostId === "h1" && n.props.size === 15), "custom provider named mistral maps to mistral-vibe ProviderIcon");

  // Unknown custom provider falls back cleanly to Cpu Icon inside its row
  const customRow = host("Pressable", "custom-proxy");
  assert.ok(customRow.findAll((n) => String(n.type) === "Icon" && n.props.name === "Cpu").length > 0, "unmapped custom provider uses Cpu fallback icon");

  // Selecting OAuth provider renders framed ProviderIcon in detail header and highlights sidebar icon with accent color
  await act(async () => host("Pressable", "ChatGPT Plus/Pro").props.onPress());
  assert.ok(providerIcons().some((n) => n.props.provider === "codex" && n.props.size === 15 && n.props.color === theme.colors.accent), "active sidebar provider icon uses accent color");
  assert.ok(providerIcons().some((n) => n.props.provider === "codex" && n.props.size === 20 && n.props.hostId === "h1" && n.props.color === theme.colors.foreground), "provider detail heading renders 20px ProviderIcon");

  // Selecting custom model renders provider icon in model detail heading
  await act(async () => host("Pressable", "mistral-large").props.onPress());
  assert.ok(providerIcons().some((n) => n.props.provider === "mistral-vibe" && n.props.size === 18 && n.props.hostId === "h1"), "custom model detail heading renders provider icon");

  // Model inventory renders ProviderIcon in provider group headers and selected model card
  await act(async () => host("Pressable", "全部可用模型").props.onPress());
  assert.ok(providerIcons().some((n) => n.props.provider === "codex" && n.props.size === 14), "model inventory group header renders 14px ProviderIcon");
  await act(async () => host("Pressable", "gpt-5.4").props.onPress());
  assert.ok(providerIcons().some((n) => n.props.provider === "codex" && n.props.size === 18), "selected model card renders 18px ProviderIcon");

  // AddProviderPicker shows mapped ProviderIcons alongside semantic fallback Icons
  await act(async () => host("Pressable", "添加供应商").props.onPress());
  const pickerIcons = providerIcons();
  assert.ok(pickerIcons.some((n) => n.props.provider === "claude" && n.props.size === 18 && n.props.hostId === "h1"), "picker OAuth card renders claude ProviderIcon");
  assert.ok(pickerIcons.some((n) => n.props.provider === "gemini" && n.props.size === 18 && n.props.hostId === "h1"), "picker google-gemini-cli card renders gemini ProviderIcon");
  const openRouterCard = host("Pressable", "配置 API Key OpenRouter");
  assert.ok(openRouterCard.findAll((n) => String(n.type) === "Icon" && n.props.name === "Globe").length > 0, "openrouter uses Globe fallback icon");
  const llamaCard = host("Pressable", "配置 API Key llama.cpp");
  assert.ok(llamaCard.findAll((n) => String(n.type) === "Icon" && n.props.name === "Server").length > 0, "llama.cpp uses Server fallback icon");
  const groqCard = host("Pressable", "配置 API Key Groq");
  assert.ok(groqCard.findAll((n) => String(n.type) === "Icon" && n.props.name === "Cpu").length > 0, "groq uses Cpu fallback icon");
});

test("compact layout displays provider icon in detail navigation bar and returns cleanly to list", async (t) => {
  const { root, host } = await mount(t, { compact: true });
  const providerIcons = () => root.root.findAll((node) => String(node.type) === "ProviderIcon");

  // Compact list initially shows sidebar rows with icons
  assert.ok(providerIcons().some((n) => n.props.provider === "claude" && n.props.size === 15), "compact list shows provider icon");

  // Enter Anthropic detail in compact two-level navigation
  await act(async () => host("Pressable", "Anthropic").props.onPress());
  const detailIcons = providerIcons().filter((n) => n.props.provider === "claude");
  assert.ok(detailIcons.some((n) => n.props.size === 15 && n.props.hostId === "h1"), "compact back bar renders 15px ProviderIcon");
  assert.ok(detailIcons.some((n) => n.props.size === 20 && n.props.hostId === "h1"), "compact detail heading renders 20px ProviderIcon");

  // Return to list
  await act(async () => host("Pressable", "返回列表").props.onPress());
  assert.ok(host("Pressable", "ChatGPT Plus/Pro"), "returns cleanly to compact sidebar list");
});

test("general tab manages built-in tools presets and queue modes, and drafts survive across tabs", async (t) => {
  const { host, calls } = await mount(t);
  await act(async () => host("Pressable", "常规").props.onPress());
  await act(async () => host("Pressable", "只读").props.onPress());
  await act(async () => host("Pressable", "MCP").props.onPress());
  await act(async () => host("Pressable", "代码模式（Code Mode）").props.onPress());
  await act(async () => host("Pressable", "不自动启用").props.onPress());
  await act(async () => host("Pressable", "保存（2）").props.onPress());
  const edits = calls.find((call) => call.method === "prepare")!.input.edits;
  assert.deepEqual(edits.map((e: { kind: string }) => e.kind), ["settings", "mcp"]);
  assert.deepEqual(JSON.parse(edits[0].text).defaultTools, ["read", "grep", "find", "ls"]);
  assert.equal(JSON.parse(edits[1].text).autoEnableCodemode, false);
  await act(async () => host("Pressable", "取消，不写入").props.onPress());
  assert.equal(host("Pressable", "全局 / 项目工作区").props.disabled, true);
});

test("skills tab auto-selects first skill, auto-renders Markdown instructions, supports group toggle and skills.sh search", async (t) => {
  const { root, host, calls } = await mount(t, {
    configure(state) {
      state.resources = [
        { id: "sk-1", kind: "skill", name: "demo", description: "Demo skill", path: "/test/agent/skills/demo/SKILL.md", scope: "global", enabled: true, modelInvocation: true },
        { id: "sk-2", kind: "skill", name: "other", description: "Other skill", path: "/test/agent/skills/other/SKILL.md", scope: "global", enabled: false, modelInvocation: true },
      ];
    },
  });
  await act(async () => host("Pressable", "技能").props.onPress());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });

  const markdowns = root.root.findAll((node) => String(node.type) === "Markdown");
  assert.equal(markdowns.length, 1, "selected skill auto-renders SKILL.md via Markdown");
  assert.equal(markdowns[0]!.props.children, "Follow these steps.");

  // Group switch enables all skills in group
  await act(async () => host("Pressable", "切换整组 全局技能").props.onPress());
  await act(async () => host("Pressable", "保存（1）").props.onPress());
  const saved = JSON.parse(calls.find((c) => c.method === "prepare")!.input.edits[0].text);
  assert.ok(saved.skills.includes("+/test/agent/skills/other/SKILL.md"));
  await act(async () => host("Pressable", "取消，不写入").props.onPress());

  // Add skill searches skills.sh
  await act(async () => host("Pressable", "添加技能").props.onPress());
  await act(async () => host("TextInput", "搜索 skills.sh").props.onChangeText("demo"));
  await act(async () => host("Pressable", "搜索").props.onPress());
  assert.ok(calls.some((c) => c.method === "search-skills"));
  assert.match(JSON.stringify(root.toJSON()), /demo-skill/);
});

test("plugins tab separates standalone extensions from package extensions and displays package resource counts", async (t) => {
  const { root, host } = await mount(t, {
    configure(state) {
      state.packages = [{
        source: "npm:pi-lens",
        path: "/test/agent/npm/node_modules/pi-lens",
        version: "4.4.3",
        description: "Code lens tools",
        enabled: true,
        filtered: false,
        status: "loaded",
        counts: { extensions: 1, skills: 2, prompts: 0, themes: 0 },
      }];
      state.resources = [
        { id: "pkg-ext", kind: "extension", name: "pi-lens", description: "", path: "/test/agent/npm/node_modules/pi-lens/index.js", relativePath: "index.js", scope: "global", packageSource: "npm:pi-lens", packageRoot: "/test/agent/npm/node_modules/pi-lens", enabled: true, modelInvocation: true },
        { id: "standalone-ext", kind: "extension", name: "my-local.ts", description: "", path: "/test/agent/extensions/my-local.ts", scope: "global", enabled: true, modelInvocation: true },
      ];
    },
  });
  await act(async () => host("Pressable", "插件").props.onPress());
  assert.ok(host("Pressable", "npm:pi-lens"), "package appears in sidebar");
  assert.ok(host("Pressable", "my-local.ts"), "standalone extension appears in sidebar");
  const output = JSON.stringify(root.toJSON());
  assert.match(output, /1 扩展 · 2 技能/);
  assert.match(output, /Code lens tools/);
});

test("MCP smart paste import parses URL, CLI and JSON and stages clean server config", async (t) => {
  const { host, calls } = await mount(t);
  await act(async () => host("Pressable", "MCP").props.onPress());
  await act(async () => host("Pressable", "添加 MCP 服务器").props.onPress());
  await act(async () => host("TextInput", "粘贴 MCP 地址、命令或 JSON").props.onChangeText("pi mcp add linear https://mcp.linear.app/mcp"));
  await act(async () => host("Pressable", "添加到草稿").props.onPress());
  await act(async () => host("Pressable", "保存（1）").props.onPress());
  const saved = JSON.parse(calls.find((c) => c.method === "prepare")!.input.edits[0].text);
  assert.equal(saved.mcpServers.linear.url, "https://mcp.linear.app/mcp");
});

test("warnings banner stays collapsed by default and expands in bounded scroll view", async (t) => {
  const warnings = Array.from({ length: 30 }, (_, i) => `配置警告 ${i + 1}`);
  const { root, host } = await mount(t, { warnings, compact: true });
  const toggle = root.root.findAll((node) => String(node.type) === "Pressable" && typeof node.props.accessibilityLabel === "string" && node.props.accessibilityLabel.includes("配置警告，共 30 条"))[0]!;
  assert.equal(toggle.props.accessibilityState.expanded, false);
  await act(async () => toggle.props.onPress());
  assert.equal(toggle.props.accessibilityState.expanded, true);
  const list = host("ScrollView", "配置警告列表");
  assert.equal(list.props.style.maxHeight, 160);
});

test("preferences screen uses kit/client without nested ScrollView, validates paths, checks save boolean, and supports defaults/reload", async (t) => {
  const { root, host, savedSettingsCalls, setSavePrefResult, getPrefReloads } = await mount(t, { preferences: true });
  const byTestId = (testID: string) => root.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID)[0];
  // No redundant inner ScrollView (shell provides scroll viewport)
  assert.equal(root.root.findAll((node) => String(node.type) === "ScrollView").length, 0);
  // Path validation rejects relative paths
  await act(async () => host("SettingsInput", "Pi agent 目录").props.onChangeText("relative/path"));
  await act(async () => byTestId("zeonest-kit-save")!.props.onPress());
  assert.equal(savedSettingsCalls.length, 0);
  assert.match(JSON.stringify(root.toJSON()), /必须是绝对路径/);
  // Failed save returning false preserves draft and never falsely reports success
  setSavePrefResult(false);
  await act(async () => host("SettingsInput", "Pi agent 目录").props.onChangeText("~/custom-pi-agent"));
  await act(async () => host("SettingsSwitch", "写入前审阅 diff").props.onValueChange(false));
  await act(async () => byTestId("zeonest-kit-save")!.props.onPress());
  assert.equal(savedSettingsCalls.length, 1);
  assert.equal(byTestId("zeonest-kit-settings-notice"), undefined);
  assert.ok(byTestId("zeonest-kit-settings-save-error"));
  assert.equal(host("SettingsInput", "Pi agent 目录").props.initialValue, "~/custom-pi-agent");
  // Successful save returning true shows notice
  setSavePrefResult(true);
  await act(async () => byTestId("zeonest-kit-save")!.props.onPress());
  assert.equal(savedSettingsCalls.length, 2);
  assert.deepEqual(savedSettingsCalls[1]!.values, { agentDir: "~/custom-pi-agent", piExecutable: "pi", confirmDiff: false });
  assert.ok(byTestId("zeonest-kit-settings-notice"));
  // Normal-state defaults fills draft non-destructively, reload refreshes
  await act(async () => byTestId("zeonest-kit-defaults")!.props.onPress());
  assert.equal(savedSettingsCalls.length, 2);
  assert.equal(host("SettingsInput", "Pi agent 目录").props.initialValue, "");
  assert.equal(host("SettingsSwitch", "写入前审阅 diff").props.value, true);
  await act(async () => byTestId("zeonest-kit-reload")!.props.onPress());
  assert.equal(getPrefReloads(), 1);
});
