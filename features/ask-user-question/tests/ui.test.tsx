import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { build } from "esbuild";
import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import type { PluginClientContext, PluginSettingsScreenContribution, PluginSurfaceProps, PluginTimelineItemProps, SettingsState } from "@getpaseo/plugin/client";
import { questionnaireTransformer, type Questionnaire } from "../client/transform";
import type { TimelineData } from "../shared/contracts";
import { preferences } from "../shared/settings";
import { antigravityOutputText, antigravityQuestions, antigravityToolCall } from "./fixtures/antigravity";
import { questions, result } from "./fixtures/questionnaire";
import { goalQuestionnaireCall } from "./fixtures/goal-questionnaire";

const require = createRequire(import.meta.url);
// The compiled renderer uses CJS; share its Query context rather than the ESM copy.
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const compiled = await build({
  stdin: {
    contents: "export { default } from './index'; export { QuestionnaireRenderer } from './questionnaire'; export { default as settingsScreen, AskUserQuestionSettings } from './settings';",
    resolveDir: new URL("../client", import.meta.url).pathname,
    loader: "ts",
  },
  bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", external: ["react", "react/jsx-runtime", "@tanstack/react-query"],
  plugins: [{ name: "native-host", setup(builder) {
    builder.onResolve({ filter: /^@getpaseo\/plugin\/client$/ }, () => ({ path: "rpc", namespace: "test-rpc" }));
    builder.onLoad({ filter: /.*/, namespace: "test-rpc" }, () => ({ loader: "js", contents: `
      export const useRpc = (contract) => (input) => globalThis.__questionnaireRpc(input, contract?.name);
      export const useSettings = (definition) => globalThis.__askQuestionSettings(definition);
    ` }));
    builder.onResolve({ filter: /^(@getpaseo\/plugin\/client\/ui|react-native)$/ }, (args) => ({ path: args.path, namespace: "test-host" }));
    builder.onLoad({ filter: /.*/, namespace: "test-host" }, () => ({ loader: "js", contents: `import React from 'react';
      const component = name => props => React.createElement(name, props, props.children);
      export const Text = component('Text'), View = component('View'), Pressable = component('Pressable'), Icon = component('Icon');
      export const SettingsSection = component('SettingsSection'), SettingsCard = component('SettingsCard'),
        SettingsRow = component('SettingsRow'), SettingsInput = component('SettingsInput'), SettingsAction = component('SettingsAction');` }));
  } }],
});
const module = { exports: {} as {
  default(client: PluginClientContext): () => void;
  QuestionnaireRenderer: React.ComponentType<PluginTimelineItemProps<TimelineData>>;
  settingsScreen: PluginSettingsScreenContribution;
  AskUserQuestionSettings: React.ComponentType<PluginSurfaceProps>;
} };
new Function("require", "module", "exports", compiled.outputFiles[0]!.text)(require, module, module.exports);
const { default: contribute, QuestionnaireRenderer, settingsScreen, AskUserQuestionSettings } = module.exports;
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme: PluginTimelineItemProps["theme"] = { colors: {
  surface0: "#101010", surface1: "#202020", surface2: "#303030", border: "#404040", foreground: "#eeeeee", foregroundMuted: "#aaaaaa",
  accent: "#abcdef", accentForeground: "#111111", statusSuccess: "#00cc00", statusWarning: "#cccc00", statusDanger: "#cc0000",
} };
function props(data: TimelineData = { questions, result }): PluginTimelineItemProps<TimelineData> {
  return { agentId: "agent-1", item: { type: "plugin", kind: "ask-user-question", version: 1, data }, timestamp: new Date(0), theme, host: { id: "host", label: "Host" }, layout: { compact: false, platform: "web" } };
}
const find = (root: ReactTestRenderer, type: string, predicate: (node: ReactTestInstance) => boolean = () => true) => root.root.findAll((node) => typeof node.type === "string" && node.type === type && predicate(node));
const button = (root: ReactTestRenderer, label: string) => find(root, "Pressable", (node) => node.props.accessibilityLabel === label)[0]!;
const press = async (root: ReactTestRenderer, label: string) => { await act(async () => button(root, label).props.onPress()); };
const text = (root: ReactTestRenderer) => JSON.stringify(root.toJSON());
async function mount(t: { after(fn: () => Promise<void>): void }, input = props()) {
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<QuestionnaireRenderer {...input} />); });
  t.after(async () => { await act(async () => root.unmount()); });
  return root;
}

test("questionnaire defaults to folded; expansion shows all options, descriptions and answers", async (t) => {
  const root = await mount(t);
  assert.equal(button(root, "问答选项回顾").props.accessibilityState.expanded, false);
  assert.equal(find(root, "View", (node) => /^option-/.test(node.props.testID ?? "")).length, 0);
  await press(root, "问答选项回顾");
  assert.equal(find(root, "View", (node) => /^option-/.test(node.props.testID ?? "")).length, 7);
  for (const question of questions) {
    assert.ok(text(root).includes(question.question));
    for (const option of question.options) {
      assert.ok(text(root).includes(option.label));
      assert.ok(option.description && text(root).includes(option.description));
    }
  }
  const selected = find(root, "Text", (node) => JSON.stringify(node.props.children).includes("（已选）"));
  assert.equal(selected.length, 3);
  assert.ok(selected.some((node) => JSON.stringify(node.props.children).includes("SQLite")));
  assert.ok(!selected.some((node) => JSON.stringify(node.props.children).includes("本地")));
  assert.ok(text(root).includes("自定义：本地"));
  assert.ok(text(root).includes("另外检查打包内容"));
  assert.ok(text(root).includes(result.globalNote));
  assert.ok(text(root).includes("先保持简单。"));
  assert.ok(!text(root).includes("Type something."));
  await press(root, "问答选项回顾");
  assert.equal(find(root, "View", (node) => /^option-/.test(node.props.testID ?? "")).length, 0);
});

test("pi-goal-x displays context and recommendations without blank descriptions or inferred selections", async (t) => {
  const item = questionnaireTransformer.transform({ item: goalQuestionnaireCall, phase: "complete" })!.items[0]!;
  const input = props(item.data as TimelineData);
  input.layout.compact = true;
  const root = await mount(t, input);
  await press(root, "问答选项回顾");
  for (const value of ["需要在离线环境运行。", "自由回答", "同步 / 远程", "（推荐）", "仍是答案"]) {
    assert.ok(text(root).includes(value));
  }
  const selected = find(root, "Text", (node) => JSON.stringify(node.props.children).includes("（已选）"));
  assert.equal(selected.length, 1);
  assert.ok(JSON.stringify(selected[0]!.props.children).includes("同步 / 远程"));
  assert.equal(find(root, "View", (node) => /^option-/.test(node.props.testID ?? "")).length, 7);
  assert.equal(find(root, "Text", (node) => node.props.selectable && node.props.children == null).length, 0);
});

test("previews preserve full source text and can expand independently for unselected options", async (t) => {
  const root = await mount(t);
  await press(root, "问答选项回顾");
  assert.equal(button(root, "问题 1 选项 1 预览").props.accessibilityState.expanded, false);
  await press(root, "问题 1 选项 2 预览");
  assert.equal(button(root, "问题 1 选项 1 预览").props.accessibilityState.expanded, false);
  assert.equal(button(root, "问题 1 选项 2 预览").props.accessibilityState.expanded, true);
  assert.ok(text(root).includes("连接到独立数据库。"));
  await press(root, "问题 1 选项 1 预览");
  assert.equal(find(root, "Text", (node) => node.props.children === questions[0]!.options[0]!.preview && node.props.selectable).length, 1);
  await press(root, "问题 1 选项 2 预览");
  assert.ok(!text(root).includes("连接到独立数据库。"));
});

test("partial answers, cancellations and tool errors show their state without fabricating answers", async (t) => {
  const root = await mount(t, props({ questions, result: { answers: [result.answers[0]!], cancelled: true, globalNote: "等确认后再回答。" } }));
  assert.ok(text(root).includes("已取消"));
  await press(root, "问答选项回顾");
  assert.equal(find(root, "Text", (node) => JSON.stringify(node.props.children).includes("未回答")).length, 2);
  assert.ok(text(root).includes("等确认后再回答。"));
  await act(async () => root.update(<QuestionnaireRenderer {...props({ questions, result: { answers: [], cancelled: false, error: "no_ui" } })} />));
  assert.ok(text(root).includes("出错"));
  assert.ok(text(root).includes("no_ui"));
  assert.equal(find(root, "View", (node) => /^option-/.test(node.props.testID ?? "")).length, 7);
  await act(async () => root.update(<QuestionnaireRenderer {...props({ questions, result: { answers: [], cancelled: false, unanswered: [0, 1, 2] } })} />));
  assert.ok(text(root).includes("部分回答"));
});

test("live completion updates preserve expansion and empty custom text is explicit", async (t) => {
  const root = await mount(t, props({ questions, result: { answers: [], cancelled: true } }));
  await press(root, "问答选项回顾");
  await act(async () => root.update(<QuestionnaireRenderer {...props({ questions, result: { ...result, answers: [{ ...result.answers[2]!, answer: null }] } })} />));
  assert.equal(button(root, "问答选项回顾").props.accessibilityState.expanded, true);
  assert.ok(text(root).includes("自定义：（空回答）"));
  assert.equal(find(root, "Text", (node) => JSON.stringify(node.props.children).includes("（已选）")).length, 0);
});

test("wide/compact layouts use only supplied theme colors including error state", async (t) => {
  for (const compact of [false, true]) {
    const input = props({ questions, result: { ...result, error: "no_ui" } });
    input.layout.compact = compact;
    if (compact) input.theme = { colors: Object.fromEntries(Object.keys(theme.colors).map((key, index) => [key, `color-${index}`])) as unknown as typeof theme.colors };
    const root = await mount(t, input);
    assert.equal(button(root, "问答选项回顾").props.style.minHeight, 30);
    assert.equal(find(root, "Icon")[0]!.props.color, input.theme.colors.statusDanger);
    await press(root, "问答选项回顾");
    const details = find(root, "View", (node) => node.props.testID === "questionnaire-details")[0]!;
    assert.equal(details.props.style.paddingHorizontal, compact ? 10 : 12);
    assert.equal(details.props.style.borderTopWidth, 1);
    assert.equal(details.props.style.borderTopColor, input.theme.colors.border);
    await press(root, "问题 1 选项 1 预览");
    const palette = new Set([...Object.values(input.theme.colors), "transparent"]);
    for (const node of find(root, "Text")) {
      assert.ok(palette.has(node.props.style.color), `un-themed text: ${JSON.stringify(node.props.children)}`);
    }
    for (const node of find(root, "View")) {
      for (const property of ["borderColor", "borderTopColor", "backgroundColor"]) {
        if (node.props.style?.[property]) assert.ok(palette.has(node.props.style[property]));
      }
    }
  }
});

test("tool row aligns with native tool-call-badge box model and expands inside unified rounded border", async (t) => {
  const root = await mount(t);
  const outer = find(root, "View", (node) => node.props.testID === "questionnaire")[0]!;
  const card = find(root, "View", (node) => node.props.testID === "questionnaire-card")[0]!;
  assert.equal(outer.props.style.marginHorizontal, -13);
  assert.equal(outer.props.style.paddingBottom, undefined);
  assert.equal(card.props.style.borderRadius, 8);
  assert.equal(card.props.style.borderWidth, 1);
  assert.equal(card.props.style.borderColor, "transparent");
  assert.equal(card.props.style.overflow, "hidden");
  assert.equal(button(root, "问答选项回顾").props.style.backgroundColor, "transparent");
  assert.equal(find(root, "Icon")[0]!.props.name, "MessageCircleQuestion");
  assert.equal(find(root, "Icon")[0]!.props.size, 12);
  await act(async () => button(root, "问答选项回顾").props.onHoverIn());
  assert.equal(find(root, "Icon")[0]!.props.name, "ChevronRight");
  assert.equal(button(root, "问答选项回顾").props.style.backgroundColor, theme.colors.surface1);
  assert.equal(find(root, "View", (node) => node.props.testID === "questionnaire-card")[0]!.props.style.borderColor, "transparent");
  await act(async () => button(root, "问答选项回顾").props.onPressIn());
  assert.equal(button(root, "问答选项回顾").props.style.opacity, 0.9);
  await act(async () => button(root, "问答选项回顾").props.onHoverOut());
  assert.equal(button(root, "问答选项回顾").props.style.opacity, 1);
  assert.equal(button(root, "问答选项回顾").props.style.backgroundColor, "transparent");
  await press(root, "问答选项回顾");
  assert.equal(find(root, "Icon")[0]!.props.name, "ChevronDown");
  assert.equal(find(root, "View", (node) => node.props.testID === "questionnaire-card")[0]!.props.style.borderColor, theme.colors.border);
  assert.equal(button(root, "问答选项回顾").props.style.backgroundColor, theme.colors.surface1);
  const details = find(root, "View", (node) => node.props.testID === "questionnaire-details")[0]!;
  assert.equal(details.props.style.borderTopWidth, 1);
  assert.equal(details.props.style.borderTopColor, theme.colors.border);
  assert.equal(details.props.style.borderLeftWidth, undefined);
  assert.equal(details.props.style.backgroundColor, undefined);
  assert.equal(find(root, "Icon", (node) => node.props.name === "Check").length, 3);
  for (const option of find(root, "View", (node) => /^option-/.test(node.props.testID ?? ""))) {
    assert.equal(option.props.style.borderWidth, undefined);
    assert.equal(option.props.style.backgroundColor, undefined);
  }
  await act(async () => button(root, "问答选项回顾").props.onPressIn());
  await act(async () => button(root, "问答选项回顾").props.onPressOut());
  assert.equal(button(root, "问答选项回顾").props.style.opacity, 1);
  assert.equal(button(root, "问答选项回顾").props.style.backgroundColor, theme.colors.surface1);
});

test("light and dark themes preserve hierarchy and touch target sizing on compact native layouts", async (t) => {
  const light: typeof theme = { colors: {
    surface0: "#ffffff", surface1: "#f5f5f5", surface2: "#eeeeee", border: "#dddddd", foreground: "#202020", foregroundMuted: "#666666",
    accent: "#226644", accentForeground: "#ffffff", statusSuccess: "#228844", statusWarning: "#886600", statusDanger: "#aa2222",
  } };
  for (const palette of [theme, light]) {
    for (const platform of ["web", "ios", "android"] as const) {
      const input = props(); input.theme = palette; input.layout = { compact: true, platform };
      const root = await mount(t, input);
      assert.equal(button(root, "问答选项回顾").props.style.minHeight, platform === "web" ? 30 : 44);
      await press(root, "问答选项回顾");
      await press(root, "问题 1 选项 1 预览");
      assert.equal(button(root, "问题 1 选项 1 预览").props.style.minHeight, platform === "web" ? undefined : 44);
      for (const node of find(root, "Icon")) assert.ok(Object.values(palette.colors).includes(node.props.color));
      const chosen = find(root, "Text", (node) => JSON.stringify(node.props.children).includes("（已选）"));
      assert.equal(chosen.length, 3);
      for (const node of chosen) assert.equal(node.props.style.color, palette.colors.accent);
      const option = find(root, "View", (node) => node.props.testID === "option-0-1")[0]!;
      assert.equal(option.props.style.backgroundColor, undefined);
    }
  }
});

test("long questions and option text wrap without truncation or fixed content widths", async (t) => {
  const long = "较长的选项说明需要自然换行，不截断用户回顾时需要的信息。".repeat(12);
  const input = props({ questions: [{ question: long, header: "长文案", options: [
    { label: long, description: long, preview: long }, { label: "短选项", description: "短说明" },
  ] }], result: { answers: [{ questionIndex: 0, question: long, kind: "custom", answer: long }], cancelled: false } });
  input.layout.compact = true;
  const root = await mount(t, input);
  await press(root, "问答选项回顾"); await press(root, "问题 1 选项 1 预览");
  const texts = find(root, "Text", (node) => JSON.stringify(node.props.children).includes(long));
  assert.ok(texts.length >= 5);
  for (const node of texts) {
    assert.equal(node.props.numberOfLines, undefined);
    assert.equal(node.props.style.width, undefined);
  }
  const option = find(root, "View", (node) => node.props.testID === "option-0-0")[0]!;
  assert.equal(option.props.style.minWidth, 0);
  const content = find(root, "View", (node) => node.props.style?.flex === 1 && node.props.style?.minWidth === 0);
  assert.equal(content.length, 2);
});

const rpcGlobal = globalThis as typeof globalThis & {
  __questionnaireRpc: (input: unknown, rpcName?: string) => Promise<Questionnaire | null>;
  __askQuestionSettings: (definition: typeof preferences) => SettingsState<typeof preferences.schema>;
};
function readySettingsState(antigravityDataDir = "", revision = "rev-default"): SettingsState<typeof preferences.schema> {
  return {
    status: "ready",
    revision,
    values: { antigravityDataDir },
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  };
}

async function mountRecovered(
  t: { after(fn: () => Promise<void>): void },
  rpc: typeof rpcGlobal.__questionnaireRpc,
  input = props({ callId: "call-1", summary: "原始问题: 用户答案" }),
  settingsProvider: () => SettingsState<typeof preferences.schema> = () => readySettingsState(),
) {
  rpcGlobal.__questionnaireRpc = rpc;
  rpcGlobal.__askQuestionSettings = () => settingsProvider();
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  let root!: ReactTestRenderer;
  await act(async () => { root = create(<QueryClientProvider client={client}><QuestionnaireRenderer {...input} /></QueryClientProvider>); });
  t.after(async () => { await act(async () => root.unmount()); client.clear(); });
  return { root, client };
}
const flushQuery = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

test("projected Questions rows recover on first expansion and retain expansion on arrival", async (t) => {
  let calls = 0;
  let resolve!: (data: Questionnaire) => void;
  const pending = new Promise<Questionnaire>((done) => { resolve = done; });
  const { root } = await mountRecovered(t, async (input) => {
    calls++; assert.deepEqual(input, { agentId: "agent-1", callId: "call-1", summary: "原始问题: 用户答案" });
    return pending;
  });
  assert.equal(calls, 0);
  await press(root, "问答选项回顾");
  assert.equal(calls, 1);
  assert.ok(text(root).includes("正在读取原始选项"));
  assert.ok(text(root).includes("原始问题: 用户答案"));
  await act(async () => { resolve({ questions, result }); });
  await flushQuery();
  assert.equal(button(root, "问答选项回顾").props.accessibilityState.expanded, true);
  assert.equal(find(root, "View", (node) => /^option-/.test(node.props.testID ?? "")).length, 7);
  assert.ok(!text(root).includes("原始选项不可用"));
  await press(root, "问答选项回顾"); await press(root, "问答选项回顾");
  assert.equal(calls, 1);
});

test("missing session and RPC errors retain Q/A and allow manual recovery retry", async (t) => {
  for (const missing of [true, false]) {
    let calls = 0;
    let ready = false;
    const { root } = await mountRecovered(t, async () => {
      calls++;
      if (ready) return { questions, result };
      if (missing) return null;
      throw new Error("read failed");
    });
    await press(root, "问答选项回顾");
    await flushQuery(); await flushQuery();
    assert.equal(calls, 2);
    assert.ok(text(root).includes("原始选项不可用"));
    assert.ok(text(root).includes("原始问题: 用户答案"));
    for (const node of find(root, "Text")) assert.ok(Object.values(theme.colors).includes(node.props.style.color));
    ready = true;
    await press(root, "重试读取选项"); await flushQuery();
    assert.equal(find(root, "View", (node) => /^option-/.test(node.props.testID ?? "")).length, 7);
  }
});

function clientStub(events: string[], fail: "setup" | "cleanup" | undefined = undefined): PluginClientContext {
  return {
    addTimelineRenderer(contribution: { kind: string; version: number; schema: { safeParse(value: unknown): { success: boolean } } }) {
      events.push("renderer:add");
      assert.equal(contribution.kind, "ask-user-question");
      assert.equal(contribution.version, 1);
      assert.ok(contribution.schema.safeParse({ questions, result }).success);
      return () => { events.push("renderer:remove"); };
    },
    addTimelineTransformer(contribution: { query: { itemType: string } }) {
      events.push("transformer:add");
      assert.equal(contribution.query.itemType, "tool_call");
      if (fail === "setup") throw new Error("registration failed");
      return () => { events.push("transformer:remove"); if (fail === "cleanup") throw new Error("cleanup failed"); };
    },
  } as unknown as PluginClientContext;
}

test("registration orders renderer before transformer and cleanup is idempotent", () => {
  const events: string[] = [];
  const cleanup = contribute(clientStub(events));
  cleanup();
  cleanup();
  assert.deepEqual(events, ["renderer:add", "transformer:add", "transformer:remove", "renderer:remove"]);
});

test("transformer registration failure rolls back renderer", () => {
  const events: string[] = [];
  assert.throws(() => contribute(clientStub(events, "setup")), /registration failed/);
  assert.deepEqual(events, ["renderer:add", "transformer:add", "renderer:remove"]);
});

test("transformer cleanup failure still releases renderer once", () => {
  const events: string[] = [];
  const cleanup = contribute(clientStub(events, "cleanup"));
  assert.throws(cleanup, /cleanup failed/);
  cleanup();
  assert.deepEqual(events, ["renderer:add", "transformer:add", "transformer:remove", "renderer:remove"]);
});

test("antigravity lookup rows show questions immediately on expand, lazily recover answers and retain cache", async (t) => {
  const direct = questionnaireTransformer.transform({
    item: antigravityToolCall({ questions: antigravityQuestions }, antigravityOutputText),
    phase: "complete",
  })!.items[0]!.data as Questionnaire;
  const lookup = questionnaireTransformer.transform({
    item: antigravityToolCall(),
    phase: "complete",
  })!.items[0]!.data as TimelineData;

  let calls = 0;
  let resolve!: (data: Questionnaire) => void;
  const pending = new Promise<Questionnaire>((done) => { resolve = done; });
  const { root } = await mountRecovered(t, async (input, rpcName) => {
    calls++;
    assert.equal(rpcName, "zeonest.ask-user-question.recover-antigravity");
    assert.deepEqual(input, { agentId: "agent-1", callId: "call_agy_question_1", antigravityQuestions });
    return pending;
  }, props(lookup));

  assert.equal(calls, 0);
  assert.ok(text(root).includes("3 个问题 · 选项回顾"));
  await press(root, "问答选项回顾");
  assert.equal(calls, 1);
  assert.ok(text(root).includes("正在读取答案"));
  assert.equal(find(root, "View", (node) => /^option-/.test(node.props.testID ?? "")).length, 8);
  assert.ok(text(root).includes("（推荐）"));
  assert.ok(!text(root).includes("未回答"));

  await act(async () => { resolve(direct); });
  await flushQuery();
  assert.equal(button(root, "问答选项回顾").props.accessibilityState.expanded, true);
  assert.ok(text(root).includes("3 个问题 · 已回答"));
  assert.equal(find(root, "Text", (node) => JSON.stringify(node.props.children).includes("（已选）")).length, 3);
  assert.ok(text(root).includes("自定义：需要新增 Antigravity 数据目录覆写"));

  await press(root, "问答选项回顾");
  await press(root, "问答选项回顾");
  assert.equal(calls, 1);
});

test("antigravity recovery failure preserves all questions/options and supports manual retry on mobile and web", async (t) => {
  const direct = questionnaireTransformer.transform({
    item: antigravityToolCall({ questions: antigravityQuestions }, antigravityOutputText),
    phase: "complete",
  })!.items[0]!.data as Questionnaire;
  const lookup = questionnaireTransformer.transform({
    item: antigravityToolCall(),
    phase: "complete",
  })!.items[0]!.data as TimelineData;

  for (const platform of ["web", "ios"] as const) {
    let calls = 0;
    let ready = false;
    const input = props(lookup);
    input.layout = { compact: platform === "ios", platform };
    const { root } = await mountRecovered(t, async () => {
      calls++;
      if (ready) return direct;
      return null;
    }, input);
    await press(root, "问答选项回顾");
    await flushQuery();
    await flushQuery();
    assert.equal(calls, 2);
    assert.ok(text(root).includes("答案记录暂不可用"));
    assert.equal(find(root, "View", (node) => /^option-/.test(node.props.testID ?? "")).length, 8);
    assert.ok(!text(root).includes("未回答"));
    const retryBtn = button(root, "重试读取答案");
    assert.equal(retryBtn.props.style.minHeight, platform === "web" ? undefined : 44);
    for (const node of find(root, "Text")) assert.ok(Object.values(theme.colors).includes(node.props.style.color));

    ready = true;
    await press(root, "重试读取答案");
    await flushQuery();
    assert.ok(text(root).includes("3 个问题 · 已回答"));
    assert.equal(find(root, "Text", (node) => JSON.stringify(node.props.children).includes("（已选）")).length, 3);
  }
});

test("antigravity skipped answers render 已跳过 for partial and all-skipped sessions", async (t) => {
  const twoQs = antigravityQuestions.slice(0, 2);
  const partialData = questionnaireTransformer.transform({
    item: antigravityToolCall({ questions: twoQs }, "A1: 仅直解已有输出\nA2: User Skipped"),
    phase: "complete",
  })!.items[0]!.data as TimelineData;
  const root = await mount(t, props(partialData));
  assert.ok(text(root).includes("2 个问题 · 部分回答"));
  await press(root, "问答选项回顾");
  assert.ok(text(root).includes("已跳过"));
  assert.ok(!text(root).includes("未回答"));

  const allSkippedData = questionnaireTransformer.transform({
    item: antigravityToolCall({ questions: twoQs }, "A1: User Skipped\nA2: User Skipped"),
    phase: "complete",
  })!.items[0]!.data as TimelineData;
  await act(async () => root.update(<QuestionnaireRenderer {...props(allSkippedData)} />));
  assert.ok(text(root).includes("2 个问题 · 已跳过"));
});

test("settings screen uses kit/client for validation, revision-safe save, conflict guard and invalid reset", async (t) => {
  assert.equal(settingsScreen.id, "ask-user-question-settings");
  assert.equal(settingsScreen.title, "问答选项回顾");
  assert.equal(settingsScreen.icon, "MessageCircleQuestion");

  let state: SettingsState<typeof preferences.schema> = { status: "loading", saving: false, saveError: null, save: async () => false, reset: async () => false, reload: async () => {} };
  rpcGlobal.__askQuestionSettings = (definition) => {
    assert.equal(definition.id, "ask-user-question-preferences");
    return state;
  };
  const surfaceProps = (compact = false): PluginSurfaceProps => ({
    theme,
    host: { id: "host-1", label: "Host" },
    layout: { compact, platform: "web" },
  });

  let root!: ReactTestRenderer;
  await act(async () => { root = create(<AskUserQuestionSettings {...surfaceProps(false)} />); });
  t.after(async () => { await act(async () => root.unmount()); });
  assert.ok(text(root).includes("正在读取问答选项回顾配置"));

  let resetCalls = 0;
  state = {
    status: "invalid",
    revision: "rev-bad",
    error: "格式损坏",
    saving: false,
    saveError: null,
    save: async () => false,
    reset: async () => { resetCalls++; return true; },
    reload: async () => {},
  };
  await act(async () => root.update(<AskUserQuestionSettings {...surfaceProps(true)} />));
  assert.ok(text(root).includes("无法读取问答选项回顾配置"));
  const resetAction = find(root, "SettingsAction", (node) => node.props.testID === "zeonest-kit-settings-invalid-reset")[0]!;
  await act(async () => resetAction.props.onPress());
  assert.equal(resetCalls, 1);

  const saves: Array<{ values: { antigravityDataDir: string }; revision: string }> = [];
  let saveOk = true;
  let reloadCalls = 0;
  const setReady = (antigravityDataDir: string, revision: string) => {
    state = {
      status: "ready",
      revision,
      values: { antigravityDataDir },
      saving: false,
      saveError: null,
      save: async (values, rev) => {
        saves.push({ values, revision: rev });
        return saveOk;
      },
      reset: async () => true,
      reload: async () => { reloadCalls++; },
    };
  };
  setReady("", "rev-1");
  await act(async () => root.update(<AskUserQuestionSettings {...surfaceProps(false)} />));
  const input = () => find(root, "SettingsInput", (node) => node.props.label === "Antigravity 数据目录（可选）")[0]!;
  const saveButton = () => find(root, "Pressable", (node) => node.props.testID === "zeonest-kit-save")[0]!;
  assert.equal(input().props.initialValue, "");
  assert.equal(saveButton().props.disabled, true);

  // Invalid relative path shows validation error without invoking host save.
  await act(async () => input().props.onChangeText("relative/dir"));
  await act(async () => { await saveButton().props.onPress(); });
  assert.equal(saves.length, 0);
  assert.ok(find(root, "Text", (node) => node.props.testID === "zeonest-kit-settings-validation-error").length === 1);

  // Valid path trims whitespace and saves with exact revision.
  await act(async () => input().props.onChangeText("  /opt/custom-agy  "));
  await act(async () => { await saveButton().props.onPress(); });
  assert.deepEqual(saves, [{ values: { antigravityDataDir: "/opt/custom-agy" }, revision: "rev-1" }]);
  assert.ok(text(root).includes("立即生效"));

  // Failed save preserves draft and reports error.
  saveOk = false;
  await act(async () => input().props.onChangeText("~/alt-agy"));
  await act(async () => { await saveButton().props.onPress(); });
  assert.equal(saves.length, 2);
  assert.ok(find(root, "Text", (node) => node.props.testID === "zeonest-kit-settings-save-error").length === 1);

  // Remote revision bump while holding local draft locks save as stale.
  setReady("/opt/remote", "rev-2");
  await act(async () => root.update(<AskUserQuestionSettings {...surfaceProps(false)} />));
  assert.equal(saveButton().props.disabled, true);
  assert.ok(text(root).includes("其他客户端已更新配置"));

  // Reload clears stale draft.
  const reloadButton = find(root, "Pressable", (node) => node.props.testID === "zeonest-kit-reload")[0]!;
  await act(async () => { await reloadButton.props.onPress(); });
  assert.equal(reloadCalls, 1);
  assert.equal(input().props.initialValue, "/opt/remote");

  // Apply defaults fills "" non-destructively (marks dirty without calling reset).
  const defaultsButton = find(root, "Pressable", (node) => node.props.testID === "zeonest-kit-defaults")[0]!;
  await act(async () => defaultsButton.props.onPress());
  assert.equal(input().props.initialValue, "");
  assert.equal(saveButton().props.disabled, false);
});

test("antigravity recovery invalidates cached answers when host settings revision changes without fetching while collapsed", async (t) => {
  const dirAAnswer = questionnaireTransformer.transform({
    item: antigravityToolCall({ questions: antigravityQuestions }, antigravityOutputText),
    phase: "complete",
  })!.items[0]!.data as Questionnaire;
  const lookup = questionnaireTransformer.transform({
    item: antigravityToolCall(),
    phase: "complete",
  })!.items[0]!.data as TimelineData;
  const input = props(lookup);

  let currentSettings = readySettingsState("/dir-a", "rev-1");
  let activeAnswer: Questionnaire | null = dirAAnswer;
  let calls = 0;

  const { root, client } = await mountRecovered(
    t,
    async () => {
      calls++;
      return activeAnswer;
    },
    input,
    () => currentSettings,
  );

  // First expand recovers from dir A.
  await press(root, "问答选项回顾");
  await flushQuery();
  assert.equal(calls, 1);
  assert.ok(text(root).includes("3 个问题 · 已回答"));

  // Collapse row, then change settings to dir B where recovery returns null.
  await press(root, "问答选项回顾");
  currentSettings = readySettingsState("/dir-b", "rev-2");
  activeAnswer = null;
  await act(async () => {
    root.update(<QueryClientProvider client={client}><QuestionnaireRenderer {...input} /></QueryClientProvider>);
  });
  await flushQuery();
  // Must stay silent while collapsed and drop stale dir A status.
  assert.equal(calls, 1);
  assert.ok(text(root).includes("3 个问题 · 选项回顾"));

  // Next expand re-fetches under rev-2 (with 1 auto retry -> +2 calls) and never leaks stale dir A answers.
  await press(root, "问答选项回顾");
  await flushQuery();
  await flushQuery();
  assert.equal(calls, 3);
  assert.ok(text(root).includes("答案记录暂不可用"));
  assert.equal(find(root, "Text", (node) => JSON.stringify(node.props.children).includes("（已选）")).length, 0);
});

test("cascading Recommended collision highlights only the single chosen multi-select option in UI", async (t) => {
  const data = questionnaireTransformer.transform({
    item: antigravityToolCall(
      { questions: [{ question: "嵌套推荐？", is_multi_select: true, options: ["A", "(Recommended) A", "(Recommended) (Recommended) A"] }] },
      "A1: (Recommended) A",
    ),
    phase: "complete",
  })!.items[0]!.data as TimelineData;
  const root = await mount(t, props(data));
  await press(root, "问答选项回顾");
  assert.equal(find(root, "Icon", (node) => node.props.name === "Check").length, 1);
  assert.equal(find(root, "Text", (node) => JSON.stringify(node.props.children).includes("（已选）")).length, 1);
});
