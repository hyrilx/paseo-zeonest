import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { SettingsState } from "@getpaseo/plugin/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contributeSettings from "../server/settings";
import { mapLegacyVisibleMetrics, preferences, preferencesSchema, type Preferences } from "../shared/settings";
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

test("native preferences register as v2, parse {} defaults and losslessly migrate v1 (v0.2 visibleMetrics & v0.3 pill options)", () => {
  assert.equal(preferences.version, 2);
  assert.deepEqual(defaults(), {
    showLiveFooter: true,
    instantWindowSeconds: 3,
    showCounts: true,
    visibleSections: ["context", "speed", "time", "tools", "native"],
    missingValues: "hide",
  });

  // Explicit legacy v0.2 migration: empty selection and subsets MUST NOT re-enable hidden sections!
  assert.deepEqual(mapLegacyVisibleMetrics([]), []);
  assert.deepEqual(
    preferences.migrate!({ showCounts: false, visibleMetrics: [], missingValues: "label", instantWindowSeconds: 5 }, 1),
    {
      showLiveFooter: true,
      instantWindowSeconds: 5,
      showCounts: false,
      visibleSections: [],
      missingValues: "label",
    },
  );
  assert.deepEqual(
    preferencesSchema.parse({ visibleMetrics: ["averageTps"] }).visibleSections,
    ["speed"],
  );
  assert.deepEqual(
    preferencesSchema.parse({ visibleMetrics: ["modelMs", "tools"] }).visibleSections,
    ["time", "tools"],
  );
  assert.deepEqual(
    preferencesSchema.parse({ visibleMetrics: ["modelMs", "toolMs", "ttftMs", "averageTps", "tools"] }).visibleSections,
    ["context", "speed", "time", "tools", "native"],
  );

  // Explicit v1 (v0.3) -> v2 migration drops legacy pill width knobs while preserving all other preferences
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
      visibleSections: ["context", "speed"],
      missingValues: "label",
    },
  );

  // Saved migrated output round-trips identically
  const migrated = preferencesSchema.parse({ visibleMetrics: ["averageTps"], instantWindowSeconds: 1 });
  assert.deepEqual(preferencesSchema.parse(migrated), migrated);

  // Invalid legacy v1 values or unsupported migration versions fail explicitly
  assert.throws(() => preferences.migrate!({}, 99));
  assert.throws(() => preferences.migrate!(null, 1));
  assert.throws(() => preferences.migrate!({ idleDisplay: "banner" }, 1));
  assert.throws(() => preferences.migrate!({ showPhaseInPill: "yes" }, 1));
  assert.throws(() => preferences.migrate!({ visibleMetrics: ["bad"] }, 1));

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
    { missingValues: "zero" },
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

test("settings omit duplicate top section, expose constant-pill & live footer controls and persistence notes", async (t) => {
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
  for (const text of ["纯图标", "统计口径", "数据持久化与边界", "stats.sqlite", "零正文落盘", "agent.open.before"]) {
    assert.ok(strings(root).includes(text), text);
  }
});

test("saves the entire draft against original revision and blocks double-submit", async (t) => {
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
    control(root, "SettingsSwitch", "提供方原生指标").props.onValueChange(false);
    control(root, "SettingsSelect", "没有样本的指标").props.onValueChange("label");
  });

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
    visibleSections: ["context", "speed", "time", "tools"],
    missingValues: "label",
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
