import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginAgentPanelContribution, PluginClientContext, SettingsState } from "@getpaseo/plugin/client";
import { preferencesSchema } from "../shared/settings";
import { createTimelineStore, type TimelineStore } from "../client/timeline";
import {
  ActivityView,
  FileActivityPanel,
  panelProps,
  registerFileActivity,
  setComposers,
  setCopyText,
  setLayoutOpenHandler,
  setPaseo,
  setSettingsState,
  setToastHandler,
  setWorkspaceSnapshot,
} from "./fixtures/host";
import { button, pick, picker } from "./fixtures/interactions";
import { deferred, fakeAgent, flush, page, record, tool, user } from "./fixtures/timeline";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const defaults = preferencesSchema.parse({});
const control = (root: ReactTestRenderer, type: string, label: string) =>
  root.root.findAll((node) => String(node.type) === type && node.props.label === label)[0]!;

const data = (root: ReactTestRenderer) =>
  root.root.findAll((node) => String(node.type) === "FlatList")[0]!.props.data as (
    | { entryType: "activity"; item: { path: string } }
    | { entryType: "group"; group: { path: string; activities: { path: string }[] } }
  )[];

const paths = (root: ReactTestRenderer) =>
  data(root).map((entry) => (entry.entryType === "activity" ? entry.item.path : entry.group.path));

const initial = () => [
  user(1, "first", "第一项任务"),
  record(tool("r", { type: "read", filePath: "/repo/src/a.ts", offset: 2, limit: 3, content: "read" }), 2, "first"),
  user(3, "second", "第二项任务"),
  record(tool("e", { type: "edit", filePath: "/repo/src/z.ts", oldString: "old", newString: "new" }), 4, "second"),
];

const ready = (): Extract<SettingsState<typeof preferencesSchema>, { status: "ready" }> => ({
  status: "ready",
  values: defaults,
  revision: "r1",
  saving: false,
  saveError: null,
  save: async () => true,
  reset: async () => true,
  reload: async () => {},
});

async function render(source: TimelineStore, props = panelProps()) {
  setWorkspaceSnapshot({ id: "w", directory: "/repo" });
  setComposers([]);
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<ActivityView {...props} source={source} defaults={defaults} retry={() => {}} />);
  });
  return root;
}

const sourceWithRecords = () => {
  const source = createTimelineStore();
  source.set({ records: initial(), status: "ready", partial: false, warning: "" });
  return source;
};

test("latest tracks new turns, manual holds the selection and all covers loaded conversation", async (t) => {
  const source = sourceWithRecords();
  const props = panelProps();
  let saved: unknown;
  props.tab.setState = (value) => {
    saved = value;
  };
  const root = await render(source, props);
  t.after(async () => {
    await act(async () => root.unmount());
  });
  assert.deepEqual(paths(root), ["/repo/src/z.ts"]);
  await act(async () =>
    source.set({
      ...source.get(),
      records: [
        ...initial(),
        user(5, "third"),
        record(tool("n", { type: "read", filePath: "/repo/new.ts" }), 6, "third"),
      ],
    }),
  );
  assert.deepEqual(paths(root), ["/repo/new.ts"]);
  await act(async () => button(root, "手动选轮").props.onPress());
  await pick(root, "轮次", "first");
  await act(async () =>
    source.set({ ...source.get(), records: [...source.get().records, user(7, "fourth")] }),
  );
  assert.deepEqual(paths(root), ["/repo/src/a.ts"]);
  await act(async () => button(root, "下一轮").props.onPress());
  assert.deepEqual(paths(root), ["/repo/src/z.ts"]);
  await act(async () => button(root, "上一轮").props.onPress());
  await act(async () => button(root, "全会话").props.onPress());
  assert.equal(data(root).length, 3);
  assert.ok(!JSON.stringify(saved).includes("第一项任务"));
  assert.ok(!JSON.stringify(saved).includes("old"));
});

test("manual defaults lock the initial turn; evicted selections never silently switch to latest", async (t) => {
  setWorkspaceSnapshot({ id: "w", directory: "/repo" });
  const source = sourceWithRecords();
  const props = panelProps();
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      <ActivityView
        {...props}
        source={source}
        defaults={{ ...defaults, defaultMode: "manual" }}
        retry={() => {}}
      />,
    );
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });
  await act(async () =>
    source.set({ ...source.get(), records: [...initial(), user(5, "new")] }),
  );
  assert.deepEqual(paths(root), ["/repo/src/z.ts"]);
  await act(async () =>
    source.set({ ...source.get(), records: [user(5, "new")], partial: true }),
  );
  assert.deepEqual(data(root), []);
  assert.equal(picker(root, "轮次").props.value, "second");
  assert.match(JSON.stringify(root.toJSON()), /所选轮次不在已加载历史/);
});

test("category/order/search/mutations-only controls, multi-expand, file grouping and open/reference actions work", async (t) => {
  const opened: unknown[] = [];
  const inserted: string[] = [];
  const toasts: string[] = [];
  setLayoutOpenHandler((target, options) => {
    opened.push([target, options]);
    return { tabId: "file-tab", paneId: "main" };
  });
  setToastHandler({
    show(msg) {
      toasts.push(msg);
    },
    error(msg) {
      toasts.push("ERR:" + msg);
    },
  });

  const source = sourceWithRecords();
  source.set({
    ...source.get(),
    records: [
      ...initial(),
      record(
        tool("e2", {
          type: "edit",
          filePath: "/repo/src/a.ts",
          unifiedDiff: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -10,1 +10,2 @@\n keep\n+added\n",
        }),
        5,
        "second",
      ),
    ],
  });
  const root = await render(source);
  await act(async () => {
    setComposers([
      {
        insertText(text: string) {
          inserted.push(text);
        },
        async focus() {},
      },
    ]);
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  // Switch to 全会话
  await act(async () => button(root, "全会话").props.onPress());
  assert.equal(data(root).length, 3);

  // Multi-expand: opening both rows keeps both expanded and shows collapse-all
  await act(async () => button(root, "查询 /repo/src/a.ts").props.onPress());
  await act(async () => button(root, "修改 /repo/src/z.ts").props.onPress());
  assert.equal(button(root, "查询 /repo/src/a.ts").props["aria-expanded"], true);
  assert.equal(button(root, "修改 /repo/src/z.ts").props["aria-expanded"], true);
  assert.match(JSON.stringify(root.toJSON()), /"old"/);

  // Open file passes workspace-relative path and line range to paseo/file
  await act(async () => button(root, "在编辑器中打开 src/a.ts").props.onPress());
  assert.deepEqual(opened[0], [
    { panelId: "paseo/file", params: { path: "src/a.ts", lineStart: 2, lineEnd: 4 } },
    { placement: { type: "focused" } },
  ]);

  // Insert reference to composer
  await act(async () => button(root, "引用路径到输入框 src/a.ts").props.onPress());
  assert.deepEqual(inserted, ["src/a.ts:2-4 "]);
  assert.match(toasts[0] ?? "", /已插入文件路径/);

  // Copy path
  let copiedPath = "";
  setCopyText(async (val) => {
    copiedPath = val;
  });
  await act(async () => button(root, "复制路径 src/z.ts").props.onPress());
  assert.equal(copiedPath, "src/z.ts");

  // Collapse all
  await act(async () => button(root, "全部收起").props.onPress());
  assert.equal(button(root, "查询 /repo/src/a.ts").props["aria-expanded"], false);
  assert.equal(button(root, "修改 /repo/src/z.ts").props["aria-expanded"], false);

  // Switch to 按文件汇总 view: /repo/src/a.ts appears once with 2 activities
  await act(async () => button(root, "按文件汇总").props.onPress());
  assert.equal(data(root).length, 2);
  assert.equal(data(root)[0]!.entryType, "group");

  // Quick mutations-only toggle filters out read-only activities
  await act(async () => button(root, "仅看变更文件").props.onPress());
  assert.equal(button(root, "查询").props["aria-checked"], false);
  await act(async () => button(root, "仅看变更文件").props.onPress());
  assert.equal(button(root, "查询").props["aria-checked"], true);

  // Search filter narrows down list
  const searchInput = root.root.findAll((node) => String(node.type) === "TextInput")[0]!;
  await act(async () => searchInput.props.onChangeText("z.ts"));
  assert.deepEqual(paths(root), ["/repo/src/z.ts"]);
  await act(async () => button(root, "清除筛选").props.onPress());
  assert.equal(data(root).length, 2);

  // Switch back to timeline, sort by path, descending, and jump to turn 1
  await act(async () => button(root, "时间线视图").props.onPress());
  await pick(root, "排序", "path");
  assert.deepEqual(paths(root), ["/repo/src/a.ts", "src/a.ts", "/repo/src/z.ts"]);
  await act(async () => button(root, "降序").props.onPress());
  assert.deepEqual(paths(root), ["/repo/src/z.ts", "src/a.ts", "/repo/src/a.ts"]);
  await act(async () => button(root, "查询 /repo/src/a.ts").props.onPress());
  await act(async () => button(root, "查看第 1 轮的活动").props.onPress());
  assert.equal(button(root, "手动选轮").props.accessibilityState.checked, true);
  assert.equal(picker(root, "轮次").props.value, "first");
});

test("empty latest turn offers quick jump to latest active turn or full conversation", async (t) => {
  const source = createTimelineStore();
  source.set({
    records: [
      user(1, "t1", "修改代码"),
      record(tool("e", { type: "edit", filePath: "/repo/a.ts", oldString: "a", newString: "b" }), 2, "t1"),
      user(3, "t2", "总结一下"),
    ],
    status: "ready",
    partial: false,
    warning: "",
  });
  const root = await render(source);
  t.after(async () => {
    await act(async () => root.unmount());
  });
  assert.equal(data(root).length, 0);
  assert.match(JSON.stringify(root.toJSON()), /第 2 轮暂无文件活动/);
  await act(async () => button(root, "查看第 1 轮").props.onPress());
  assert.equal(button(root, "手动选轮").props.accessibilityState.checked, true);
  assert.deepEqual(paths(root), ["/repo/a.ts"]);
});

test("invalid persisted tab state falls back; empty/error/partial/failed-error states remain visible in compact and light themes", async (t) => {
  const source = createTimelineStore();
  const props = panelProps();
  props.tab = { ...props.tab, state: { mode: "unsupported" } };
  props.layout = { compact: true, platform: "ios" };
  props.theme = { colors: { ...props.theme.colors, surface0: "#ffffff", foreground: "#101010" } };
  let retries = 0;
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      <ActivityView
        {...props}
        source={source}
        defaults={defaults}
        retry={() => {
          retries++;
        }}
      />,
    );
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });
  assert.match(JSON.stringify(root.toJSON()), /正在读取文件活动/);
  await act(async () => source.set({ records: [], status: "error", partial: true, warning: "历史缺页" }));
  assert.match(JSON.stringify(root.toJSON()), /历史缺页/);
  await act(async () => button(root, "重新读取会话历史").props.onPress());
  assert.equal(retries, 1);

  // Failed tool surfaces its error message when expanded
  await act(async () =>
    source.set({
      records: [
        user(1, "t1"),
        record(tool("bad", { type: "edit", filePath: "broken.ts" }, "failed"), 2, "t1"),
      ],
      status: "ready",
      partial: false,
      warning: "",
    }),
  );
  await act(async () => button(root, "修改 broken.ts").props.onPress());
  assert.match(JSON.stringify(root.toJSON()), /test failure/);

  await act(async () => source.set({ records: [], status: "ready", partial: false, warning: "" }));
  assert.match(JSON.stringify(root.toJSON()), /当前范围没有可识别/);
  for (const label of ["新增", "删除", "修改", "查询"]) {
    await act(async () => button(root, label).props.onPress());
  }
  assert.match(JSON.stringify(root.toJSON()), /请选择要显示的活动类别/);
});

test("toolbar exposes selected states, per-kind counts and a compact unsuccessful filter", async (t) => {
  const source = sourceWithRecords();
  source.set({
    ...source.get(),
    records: [
      ...initial(),
      record(tool("failed", { type: "edit", filePath: "failed.ts" }, "failed"), 5, "second"),
    ],
  });
  const root = await render(source);
  t.after(async () => {
    await act(async () => root.unmount());
  });
  assert.equal(button(root, "最新轮").props["aria-checked"], true);
  assert.equal(button(root, "修改").props["aria-checked"], true);
  assert.equal(data(root).length, 2);
  await act(async () => button(root, "显示未完成请求").props.onPress());
  assert.equal(data(root).length, 1);
  assert.equal(button(root, "显示未完成请求").props["aria-checked"], false);
  assert.equal(button(root, "修改").findAll((node) => String(node.type) === "Text").at(-1)!.children.join(""), "1");
  await act(async () => button(root, "手动选轮").props.onPress());
  assert.equal(button(root, "下一轮").props.disabled, true);
});

test("agent panel unmount and plugin cleanup release observers, including pending release", async () => {
  const host = fakeAgent();
  host.setRead(async () => page(initial()));
  const release = deferred<void>();
  host.setRelease(() => release.promise);
  setPaseo({ agents: { ref: () => host.agent } } as unknown as PluginClientContext["paseo"]);
  setSettingsState(ready());
  let contribution!: PluginAgentPanelContribution;
  let removed = 0;
  const stop = registerFileActivity({
    addWorkspacePanel() {
      return () => {
        removed++;
      };
    },
    addCommandCenterItem() {
      return () => {
        removed++;
      };
    },
    addSlashCommand() {
      return () => {
        removed++;
      };
    },
    addAgentPanel(value: PluginAgentPanelContribution) {
      contribution = value;
      return () => {
        removed++;
      };
    },
  } as unknown as PluginClientContext);
  assert.deepEqual(contribution.locations, ["explorer", "workspace"]);
  assert.equal(contribution.id, "file-activity-agent");
  const Component = contribution.Component;
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<Component {...panelProps()} />);
    await flush();
  });
  assert.equal(host.calls.length, 1);
  await act(async () => root.unmount());
  let done = false;
  const pending = stop().then(() => {
    done = true;
  });
  await flush();
  assert.equal(done, false);
  assert.equal(removed, 5);
  release.resolve();
  await pending;
  await act(async () => {
    root = create(<Component {...panelProps()} />);
    await flush();
  });
  assert.equal(host.calls.length, 1);
  await act(async () => root.unmount());
});

test("configuration loading delays observation and live setting changes apply immediately", async (t) => {
  let observations = 0;
  let reloads = 0;
  const limits: number[] = [];
  const host = fakeAgent();
  setPaseo({ agents: { ref: () => host.agent } } as unknown as PluginClientContext["paseo"]);
  setSettingsState({ ...ready(), status: "loading" });
  const props = {
    ...panelProps(),
    observe: (_: unknown, limit: number) => {
      observations++;
      limits.push(limit);
      return null;
    },
  };
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<FileActivityPanel {...props} />);
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });
  assert.equal(observations, 0);
  await act(async () => {
    setSettingsState({
      ...ready(),
      status: "error",
      error: "offline",
      reload: async () => {
        reloads++;
      },
    });
    root.update(<FileActivityPanel {...props} />);
  });
  assert.equal(observations, 1);
  await act(async () => control(root, "SettingsAction", "配置读取失败，暂用默认值").props.onPress());
  assert.equal(reloads, 1);
  await act(async () => {
    setSettingsState({ ...ready(), values: { ...defaults, maxEntries: 1000 } });
    root.update(<FileActivityPanel {...props} />);
  });
  assert.deepEqual(limits, [5000, 1000]);
});
