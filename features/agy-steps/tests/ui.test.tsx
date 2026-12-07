import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { SettingsState } from "@getpaseo/plugin/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contributeSettings from "../server/settings";
import { preferences, preferencesSchema } from "../shared/settings";
import type { StepItem } from "../shared/steps";
import { createPreferencesStore } from "../client/preferences";
import { createStepsStore } from "../client/store";
import {
  AgyStepsSettings,
  StepsTimelineCard,
  TaskListPopover,
  hostProps,
  setCopyHandler,
  setSettingsState,
} from "./fixtures/host";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const strings = (root: ReactTestRenderer) => JSON.stringify(root.toJSON());
const pressByLabel = (root: ReactTestRenderer, label: string) =>
  root.root.findAll((node) => String(node.type) === "Pressable" && node.props.accessibilityLabel === label)[0]!;

const allStatusSteps: StepItem[] = [
  { title: "读取规范", status: "done" },
  { title: "实现独立任务列表胶囊与弹层", status: "in_progress" },
  { title: "跳过历史兼容", status: "skipped" },
  { title: "检查失败状态", status: "failed" },
  { title: "运行全量校验", status: "pending" },
];

for (const compact of [false, true]) {
  for (const light of [false, true]) {
    test(`TaskListPopover renders all step states and respects theme & layout (compact=${compact}, light=${light})`, async (t) => {
      const source = createStepsStore();
      source.set({ steps: allStatusSteps, status: "ready", warning: "", removed: false });
      const configuration = createPreferencesStore();
      const theme = light
        ? {
            colors: {
              ...hostProps.theme.colors,
              surface0: "#ffffff",
              surface1: "#f3f4f6",
              surface2: "#e5e7eb",
              foreground: "#111111",
              foregroundMuted: "#666666",
            },
          }
        : hostProps.theme;

      let root!: ReactTestRenderer;
      await act(async () => {
        root = create(
          <TaskListPopover
            {...hostProps}
            layout={{ ...hostProps.layout, compact }}
            theme={theme}
            source={source}
            configuration={configuration}
            retry={() => {}}
            reloadPreferences={() => {}}
          />,
        );
      });
      t.after(async () => {
        await act(async () => root.unmount());
      });

      const content = strings(root);
      for (const expected of [
        "任务列表",
        "存在失败",
        "1/5",
        "读取规范",
        "实现独立任务列表胶囊与弹层",
        "进行中",
        "跳过历史兼容",
        "已跳过",
        "检查失败状态",
        "失败",
        "运行全量校验",
        "复制清单",
        theme.colors.foreground,
        theme.colors.foregroundMuted,
      ]) {
        assert.ok(content.includes(expected), `missing ${expected}`);
      }

      // Popover provides its own inner padding on host's raw bounded canvas without nested ScrollView.
      const rootView = root.root.findAll(
        (node) => String(node.type) === "View" && node.props.testID === "agy-steps-popover",
      )[0]!;
      assert.equal(rootView.props.style.width, compact ? undefined : 380);
      assert.equal(rootView.props.style.paddingHorizontal, compact ? 16 : 14);
      assert.equal(rootView.props.style.paddingVertical, compact ? 12 : 14);
      assert.equal(rootView.props.style.backgroundColor, undefined);
      assert.ok(!content.includes("ScrollView"));

      // Live store updates reflect while popover stays open.
      await act(async () => {
        source.set({
          steps: allStatusSteps.map((step) => ({ ...step, status: "done" })),
          status: "ready",
          warning: "",
          removed: false,
        });
      });
      assert.match(strings(root), /全部完成/);
      assert.match(strings(root), /5\/5/);
    });
  }
}

test("TaskListPopover supports copy Markdown, error retry, and removed state", async (t) => {
  const source = createStepsStore();
  source.set({
    steps: [
      { title: "Step 1", status: "done" },
      { title: "Step 2", status: "in_progress" },
    ],
    status: "error",
    warning: "连接暂时中断",
    removed: false,
  });
  const configuration = createPreferencesStore();
  configuration.set(configuration.get().values, "配置读取失败");

  let copied = "";
  setCopyHandler(async (text) => {
    copied = text;
  });

  let retries = 0;
  let prefReloads = 0;
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      <TaskListPopover
        {...hostProps}
        source={source}
        configuration={configuration}
        retry={() => {
          retries++;
        }}
        reloadPreferences={() => {
          prefReloads++;
        }}
      />,
    );
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  await act(async () => {
    await pressByLabel(root, "复制任务清单为 Markdown").props.onPress();
    pressByLabel(root, "重新同步步骤清单").props.onPress();
    pressByLabel(root, "重新读取步骤清单配置").props.onPress();
  });

  assert.equal(copied, "- [x] Step 1\n- [-] Step 2（进行中）");
  assert.match(strings(root), /已复制 Markdown/);
  assert.equal(retries, 1);
  assert.equal(prefReloads, 1);

  await act(async () => {
    source.set({ steps: [], status: "ready", warning: "", removed: true });
  });
  assert.match(strings(root), /此会话已移除/);
});

test("StepsTimelineCard renders collapsed summary and toggles step details", async (t) => {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      <StepsTimelineCard
        host={hostProps.host}
        layout={hostProps.layout}
        theme={hostProps.theme}
        agentId="a"
        timestamp={new Date("2026-12-07T00:00:00.000Z")}
        item={{
          type: "plugin",
          kind: "agy-steps-update",
          version: 1,
          data: {
            callId: "c1",
            toolStatus: "completed",
            steps: [
              { title: "Step A", status: "done" },
              { title: "Step B", status: "in_progress" },
            ],
          },
        }}
      />,
    );
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  assert.match(strings(root), /步骤清单/);
  assert.match(strings(root), /1\/2 已完成/);
  assert.equal(
    root.root.findAll(
      (node) => String(node.type) === "View" && node.props.testID === "agy-steps-timeline-details",
    ).length,
    0,
  );

  const trigger = root.root.findAll((node) => String(node.type) === "Pressable")[0]!;
  await act(async () => {
    trigger.props.onPress();
  });
  assert.equal(
    root.root.findAll(
      (node) => String(node.type) === "View" && node.props.testID === "agy-steps-timeline-details",
    ).length,
    1,
  );
  assert.match(strings(root), /Step A/);
  assert.match(strings(root), /Step B/);
});

test("AgyStepsSettings integrates kit/client draft saving, conflict state, and server registration", async (t) => {
  const registered: unknown[] = [];
  const server = {
    registerSettings(def: unknown) {
      registered.push(def);
    },
  } as unknown as PluginServerContext;
  const cleanup = contributeSettings(server);
  assert.deepEqual(registered, [preferences]);
  await cleanup();

  const savedCalls: Array<{ values: unknown; revision: string }> = [];
  const readyState: SettingsState<typeof preferencesSchema> = {
    status: "ready",
    values: preferencesSchema.parse({}),
    revision: "rev-1",
    saving: false,
    saveError: null,
    async save(values, revision) {
      savedCalls.push({ values, revision });
      return true;
    },
    async reset() {
      return true;
    },
    async reload() {},
  };
  setSettingsState(readyState);

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      <AgyStepsSettings host={hostProps.host} layout={hostProps.layout} theme={hostProps.theme} />,
    );
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  const switchNode = root.root.findAll((node) => String(node.type) === "SettingsSwitch")[0]!;
  await act(async () => {
    switchNode.props.onValueChange(true);
  });

  const saveButton = root.root.findAll(
    (node) => String(node.type) === "Pressable" && String(node.props.accessibilityLabel ?? "").includes("保存"),
  )[0]!;
  await act(async () => {
    await saveButton.props.onPress();
  });

  assert.equal(savedCalls.length, 1);
  assert.equal(savedCalls[0]!.revision, "rev-1");
  assert.equal((savedCalls[0]!.values as { hideWhenAllDone: boolean }).hideWhenAllDone, true);
});
