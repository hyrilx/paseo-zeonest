import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { SettingsState } from "@getpaseo/plugin/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contributeSettings from "../server/settings";
import {
  mapLegacyVisibleMetrics,
  mapLegacyVisibleSections,
  preferences,
  preferencesSchema,
  type Preferences,
} from "../shared/settings";
import { deferred, SessionStatsSettings, setSettingsState, surfaceProps } from "./fixtures/host";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type State = SettingsState<typeof preferencesSchema>;
const defaults = () => preferencesSchema.parse({});
const ready = (patch: Partial<State> = {}): State =>
  ({
    status: "ready",
    values: defaults(),
    revision: "r1",
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
    ...patch,
  }) as State;

const control = (root: ReactTestRenderer, type: string, label: string) =>
  root.root.findAll((node) => String(node.type) === type && node.props.label === label)[0]!;
const kit = (root: ReactTestRenderer, testID: string) =>
  root.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID)[0]!;
const strings = (root: ReactTestRenderer) => JSON.stringify(root.toJSON());

async function render(state: State) {
  setSettingsState(state);
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<SessionStatsSettings {...surfaceProps} />);
  });
  return root;
}

async function update(root: ReactTestRenderer, state: State) {
  await act(async () => {
    setSettingsState(state);
    root.update(<SessionStatsSettings {...surfaceProps} />);
  });
}

test("native preferences register as v4, parse {} defaults and losslessly migrate v1, v2 and v3", () => {
  assert.equal(preferences.version, 4);
  assert.deepEqual(defaults(), {
    showLiveFooter: true,
    instantWindowSeconds: 3,
    showCounts: true,
    visibleCategories: ["speed", "context", "usage", "tools"],
    missingValues: "hide",
    enableLocalEnrichment: true,
    antigravityDataDir: "",
  });

  // Explicit legacy v0.2 (v1 with visibleMetrics) direct migration to v4
  assert.deepEqual(mapLegacyVisibleMetrics([]), []);
  assert.deepEqual(
    preferences.migrate!({ showCounts: false, visibleMetrics: [], missingValues: "label", instantWindowSeconds: 5 }, 1),
    {
      showLiveFooter: true,
      instantWindowSeconds: 5,
      showCounts: false,
      visibleCategories: [],
      missingValues: "label",
      enableLocalEnrichment: true,
      antigravityDataDir: "",
    },
  );
  assert.deepEqual(
    preferences.migrate!({ visibleMetrics: ["modelMs", "tools"], instantWindowSeconds: 1 }, 1),
    {
      showLiveFooter: true,
      instantWindowSeconds: 1,
      showCounts: true,
      visibleCategories: ["speed", "tools"],
      missingValues: "hide",
      enableLocalEnrichment: true,
      antigravityDataDir: "",
    },
  );
  assert.deepEqual(
    preferencesSchema.parse({ visibleMetrics: ["averageTps"] }).visibleCategories,
    ["speed"],
  );
  assert.deepEqual(
    preferencesSchema.parse({ visibleMetrics: ["modelMs", "toolMs", "ttftMs", "averageTps", "tools"] }).visibleCategories,
    ["speed", "context", "usage", "tools"],
  );

  // Explicit v1 (v0.3 with visibleSections + pill width knobs) direct migration to v4
  assert.deepEqual(
    preferences.migrate!(
      {
        idleDisplay: "lastTps",
        showPhaseInPill: false,
        instantWindowSeconds: 5,
        showCounts: false,
        visibleSections: ["context", "speed"],
        missingValues: "label",
      },
      1,
    ),
    {
      showLiveFooter: true,
      instantWindowSeconds: 5,
      showCounts: false,
      visibleCategories: ["speed", "context", "usage"],
      missingValues: "label",
      enableLocalEnrichment: true,
      antigravityDataDir: "",
    },
  );

  // Explicit v2 (visibleSections) direct migration to v4
  assert.deepEqual(mapLegacyVisibleSections([]), []);
  assert.deepEqual(mapLegacyVisibleSections(["time"]), ["speed"]);
  assert.deepEqual(mapLegacyVisibleSections(["native"]), ["usage"]);
  assert.deepEqual(mapLegacyVisibleSections(["context"]), ["context", "usage"]);
  assert.deepEqual(mapLegacyVisibleSections(["context", "speed", "time", "tools", "native"]), [
    "speed",
    "context",
    "usage",
    "tools",
  ]);
  assert.deepEqual(
    preferences.migrate!(
      {
        showLiveFooter: false,
        instantWindowSeconds: 1,
        showCounts: true,
        visibleSections: ["time", "tools"],
        missingValues: "label",
      },
      2,
    ),
    {
      showLiveFooter: false,
      instantWindowSeconds: 1,
      showCounts: true,
      visibleCategories: ["speed", "tools"],
      missingValues: "label",
      enableLocalEnrichment: true,
      antigravityDataDir: "",
    },
  );

  // Explicit v3 direct migration to v4 preserves all existing display fields and defaults local enrichment on
  assert.deepEqual(
    preferences.migrate!(
      {
        showLiveFooter: false,
        instantWindowSeconds: 5,
        showCounts: false,
        visibleCategories: ["context", "tools"],
        missingValues: "label",
      },
      3,
    ),
    {
      showLiveFooter: false,
      instantWindowSeconds: 5,
      showCounts: false,
      visibleCategories: ["context", "tools"],
      missingValues: "label",
      enableLocalEnrichment: true,
      antigravityDataDir: "",
    },
  );

  // Explicit visibleCategories takes precedence and round-trips identically
  const migrated = preferencesSchema.parse({
    visibleCategories: ["context", "tools"],
    instantWindowSeconds: 1,
    enableLocalEnrichment: false,
    antigravityDataDir: "  ~/.gemini/antigravity-cli  ",
  });
  assert.equal(migrated.antigravityDataDir, "~/.gemini/antigravity-cli");
  assert.deepEqual(preferencesSchema.parse(migrated), migrated);

  // Invalid legacy values or unsupported migration versions fail explicitly
  assert.throws(() => preferences.migrate!({}, 99));
  assert.throws(() => preferences.migrate!(null, 1));
  assert.throws(() => preferences.migrate!(null, 2));
  assert.throws(() => preferences.migrate!(null, 3));
  assert.throws(() => preferences.migrate!({ idleDisplay: "banner" }, 1));
  assert.throws(() => preferences.migrate!({ showPhaseInPill: "yes" }, 1));
  assert.throws(() => preferences.migrate!({ visibleMetrics: ["bad"] }, 1));
  assert.throws(() => preferences.migrate!({ visibleSections: ["bad"] }, 2));
  assert.throws(() => preferences.migrate!({ visibleCategories: ["bad"] }, 3));

  // Invalid current schema values are rejected explicitly
  for (const invalid of [
    { showLiveFooter: "yes" },
    { instantWindowSeconds: 0 },
    { instantWindowSeconds: "3" },
    { instantWindowSeconds: 7 },
    { visibleMetrics: ["bad"] },
    { visibleMetrics: ["modelMs", "modelMs"] },
    { visibleSections: ["bad"] },
    { visibleSections: ["speed", "speed"] },
    { visibleCategories: ["bad"] },
    { visibleCategories: ["speed", "speed"] },
    { missingValues: "zero" },
    { enableLocalEnrichment: "yes" },
    { antigravityDataDir: "bad\0path" },
  ]) {
    assert.equal(preferencesSchema.safeParse(invalid).success, false, JSON.stringify(invalid));
  }

  let registered: unknown;
  const cleanup = contributeSettings({
    registerSettings(value: unknown) {
      registered = value;
    },
  } as unknown as PluginServerContext);
  assert.equal(registered, preferences);
  assert.equal(preferences.scope, "host");
  cleanup();
});

test("settings omit duplicate top section, expose 4 orthogonal categories, local enrichment controls and persistence notes", async (t) => {
  const root = await render(ready());
  t.after(async () => {
    await act(async () => root.unmount());
  });
  assert.equal(root.root.findAll((node) => String(node.type) === "SettingsSection" && node.props.title === "会话洞察").length, 0);
  assert.equal(root.root.findAll((node) => node.props?.label === "空闲时显示").length, 0);
  assert.equal(root.root.findAll((node) => node.props?.label === "运行态显示阶段").length, 0);
  assert.equal(control(root, "SettingsSwitch", "聊天底部实时状态条").props.value, true);
  assert.equal(control(root, "SettingsSelect", "实时速度采样窗口").props.value, "3");
  assert.equal(control(root, "SettingsSelect", "没有样本的指标").props.value, "hide");
  assert.equal(control(root, "SettingsSwitch", "启用本地日志增强").props.value, true);
  assert.equal(control(root, "SettingsInput", "Antigravity 数据目录（可选）").props.initialValue, "");
  assert.equal(control(root, "SettingsInput", "Antigravity 数据目录（可选）").props.disabled, false);
  for (const categoryLabel of ["速度与耗时", "上下文与记忆", "用量与缓存", "工具与执行"]) {
    assert.equal(control(root, "SettingsSwitch", categoryLabel).props.value, true, categoryLabel);
  }
  for (const text of ["纯图标", "本地日志增强（Pi / Antigravity）", "统计口径", "数据持久化与边界", "stats.sqlite", "原文零复制", "agent.open.before"]) {
    assert.ok(strings(root).includes(text), text);
  }
});

test("saves the entire v4 draft against original revision and blocks double-submit", async (t) => {
  const pending = deferred<boolean>();
  const calls: { values: Preferences; revision: string }[] = [];
  const state = ready({
    save: async (values, revision) => {
      calls.push({ values, revision });
      return pending.promise;
    },
  });
  const root = await render(state);
  t.after(async () => {
    await act(async () => root.unmount());
  });

  await act(async () => {
    control(root, "SettingsSwitch", "聊天底部实时状态条").props.onValueChange(false);
    control(root, "SettingsSelect", "实时速度采样窗口").props.onValueChange("5");
    control(root, "SettingsSwitch", "轮数与步数").props.onValueChange(false);
    control(root, "SettingsSwitch", "用量与缓存").props.onValueChange(false);
    control(root, "SettingsSelect", "没有样本的指标").props.onValueChange("label");
    control(root, "SettingsInput", "Antigravity 数据目录（可选）").props.onChangeText("/custom/agy-dir");
    control(root, "SettingsSwitch", "启用本地日志增强").props.onValueChange(false);
  });
  assert.equal(control(root, "SettingsInput", "Antigravity 数据目录（可选）").props.disabled, true);

  await act(async () => {
    const press = kit(root, "zeonest-kit-save").props.onPress;
    press();
    press();
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.revision, "r1");
  assert.deepEqual(calls[0]!.values, {
    showLiveFooter: false,
    instantWindowSeconds: 5,
    showCounts: false,
    visibleCategories: ["speed", "context", "tools"],
    missingValues: "label",
    enableLocalEnrichment: false,
    antigravityDataDir: "/custom/agy-dir",
  });
  assert.equal(kit(root, "zeonest-kit-save").props.disabled, true);
  await act(async () => {
    pending.resolve(false);
  });
  assert.equal(kit(root, "zeonest-kit-save").props.disabled, false);
});

test("remote changes and save conflicts preserve local draft without rebasing revision", async (t) => {
  let revision = "";
  const state = ready({
    save: async (_, value) => {
      revision = value;
      return false;
    },
  });
  const root = await render(state);
  t.after(async () => {
    await act(async () => root.unmount());
  });

  await act(async () => control(root, "SettingsSwitch", "聊天底部实时状态条").props.onValueChange(false));
  await act(async () => kit(root, "zeonest-kit-save").props.onPress());
  assert.equal(revision, "r1");
  assert.match(strings(root), /草稿已保留/);

  const remote = ready({
    revision: "r2",
    values: { ...defaults(), instantWindowSeconds: 1 },
    save: state.save,
    saveError: "revision conflict",
  });
  await update(root, remote);
  assert.equal(control(root, "SettingsSwitch", "聊天底部实时状态条").props.value, false);
  assert.equal(control(root, "SettingsSelect", "实时速度采样窗口").props.value, "3");
  assert.equal(kit(root, "zeonest-kit-save").props.disabled, true);
  assert.match(strings(root), /revision conflict/);
});

test("loading, invalid documents, failed reads and recovery controls work through kit/client", async (t) => {
  const base = ready();
  const root = await render({ ...base, status: "loading" });
  t.after(async () => {
    await act(async () => root.unmount());
  });
  assert.match(strings(root), /正在读取会话洞察配置/);

  let resets = 0;
  await update(root, {
    ...base,
    status: "invalid",
    revision: "bad",
    error: "配置损坏",
    reset: async () => {
      resets += 1;
      return false;
    },
    saveError: "revision conflict",
  });
  await act(async () => kit(root, "zeonest-kit-settings-invalid-reset").props.onPress());
  assert.equal(resets, 1);
  assert.match(strings(root), /revision conflict/);

  await update(root, { ...base, status: "error", error: "离线" });
  assert.match(strings(root), /离线/);
  assert.ok(kit(root, "zeonest-kit-settings-error-reload"));
});
