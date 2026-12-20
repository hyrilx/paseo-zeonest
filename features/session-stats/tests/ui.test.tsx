import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginClientContext, SettingsState } from "@getpaseo/plugin/client";
import {
  createEmptySnapshot,
  refreshAgentStatsRpc,
  resetAgentStatsRpc,
  type AgentStatsSnapshot,
} from "../shared/contracts";
import { preferencesSchema, type Preferences } from "../shared/settings";
import {
  baseTheme,
  contributeClient,
  getSubscriptionCalls,
  panelProps,
  pillProps,
  popoverProps,
  resetHostStubs,
  SessionStatsPanel,
  SessionStatsPill,
  SessionStatsPopover,
  setRpcHandlers,
  setSettingsState,
  setSubscriptionControl,
  setWorkspaceLayoutOpen,
} from "./fixtures/host";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const readySettings = (overrides: Partial<Preferences> = {}): SettingsState<typeof preferencesSchema> =>
  ({
    status: "ready",
    values: { ...preferencesSchema.parse({}), ...overrides },
    revision: "r1",
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  }) as SettingsState<typeof preferencesSchema>;

function makeRichSnapshot(patch: Partial<AgentStatsSnapshot> = {}): AgentStatsSnapshot {
  const base = createEmptySnapshot("a1", "ready");
  return {
    ...base,
    agentMeta: { provider: "pi", model: "gemini-4-neon", thinkingOptionId: "high", status: "idle" },
    counts: { rounds: 4, steps: 9, tools: 12, toolsCompleted: 10, toolsFailed: 2, toolsCanceled: 0, compactions: 1 },
    context: {
      usedTokens: 160_000,
      maxTokens: 200_000,
      percent: 80,
      tone: "warning",
      compactions: 1,
      inputTokens: 12_000,
      cachedInputTokens: 10_000,
      outputTokens: 1800,
      totalCostUsd: 0.042,
    },
    cache: { hitPercent: 91, tone: "ok", scope: "last_turn" },
    speed: {
      liveTps: null,
      liveTpsByWindow: { w1: null, w3: null, w5: null },
      lastTurnTps: 88.4,
      lastTurnSource: "exact",
      averageTps: 76.2,
      averageSource: "calibrated",
    },
    latency: { lastTurnTtftMs: 420, averageTtftMs: 650, ttftSamples: 4 },
    timeSplit: {
      observedWallMs: 10_000,
      modelMs: 4500,
      toolWallMs: 4500,
      toolCumulativeMs: 6200,
      permissionMs: 1000,
      modelShare: 0.45,
      toolShare: 0.45,
      permissionShare: 0.1,
    },
    toolBreakdown: [
      { name: "bash", count: 6, completed: 4, failed: 2, canceled: 0, truncated: 0, totalMs: 3200, avgMs: 533, maxMs: 1200 },
      { name: "edit", count: 4, completed: 4, failed: 0, canceled: 0, truncated: 0, totalMs: 900, avgMs: 225, maxMs: 400 },
      { name: "read", count: 1, completed: 1, failed: 0, canceled: 0, truncated: 0, totalMs: 300, avgMs: 300, maxMs: 300 },
      { name: "search", count: 1, completed: 1, failed: 0, canceled: 0, truncated: 0, totalMs: 100, avgMs: 100, maxMs: 100 },
    ],
    recentTurns: [
      {
        turnKey: "turn:t4",
        turnIndex: 4,
        outcome: "completed",
        model: "gemini-4-neon",
        startedAt: 1000,
        endedAt: 5000,
        wallMs: 4000,
        modelMs: 2000,
        toolWallMs: 2000,
        permissionMs: 0,
        ttftMs: 420,
        tps: 88.4,
        tpsSource: "exact",
        steps: 3,
        toolCount: 3,
        toolFailedCount: 2,
        outputTokens: 450,
        cacheHitPercent: 91,
        costUsd: 0.015,
        source: "fused",
      },
    ],
    nativeMetrics: [{ label: "Cache (last reply)", value: "91%", tone: "ok" }],
    alerts: [{ id: "context-high", tone: "warning", message: "上下文占用 80%，接近高水位" }],
    calibration: { factor: 1.12, samples: 2 },
    updatedAt: 5000,
    ...patch,
  };
}

const strings = (root: ReactTestRenderer) => JSON.stringify(root.toJSON());
const findButton = (root: ReactTestRenderer, label: string) =>
  root.root.findAll((node) => String(node.type) === "Pressable" && node.props.accessibilityLabel === label)[0]!;

test("client/index registers declarative pill item, agent panel and command center item with idempotent cleanup", () => {
  const registered: string[] = [];
  const removed: string[] = [];
  const opened: Array<{ target: unknown; options: unknown }> = [];

  const client = {
    addComposerPillItem(item: { id: string; title: string }) {
      assert.equal(item.title, "会话洞察");
      registered.push(`pill:${item.id}`);
      return () => removed.push(`pill:${item.id}`);
    },
    addAgentPanel(panel: { id: string; title: string; locations?: readonly string[]; minWidth?: number }) {
      assert.equal(panel.title, "会话洞察");
      assert.deepEqual(panel.locations, ["workspace", "explorer"]);
      assert.equal(panel.minWidth, 340);
      registered.push(`panel:${panel.id}`);
      return () => removed.push(`panel:${panel.id}`);
    },
    addCommandCenterItem(cmd: { id: string; title: string; context: string; onSelect(ctx: unknown): void }) {
      assert.equal(cmd.context, "agent");
      registered.push(`cmd:${cmd.id}`);
      cmd.onSelect({
        agent: { id: "a9" },
        workspaceLayout: {
          open(target: unknown, options: unknown) {
            opened.push({ target, options });
          },
        },
      });
      return () => removed.push(`cmd:${cmd.id}`);
    },
  } as unknown as PluginClientContext;

  const stop = contributeClient(client);
  assert.deepEqual(registered, ["pill:session-stats-pill", "panel:session-stats-panel", "cmd:session-stats-open-panel"]);
  assert.equal(opened.length, 1);

  stop();
  stop(); // idempotent!
  assert.deepEqual(removed, ["cmd:session-stats-open-panel", "panel:session-stats-panel", "pill:session-stats-pill"]);
});

test("declarative minimalist pill renders icon-only when idle by default, live TPS when streaming, and opens popover on press", async (t) => {
  resetHostStubs();
  const listeners = new Set<(event: AgentStatsSnapshot) => void>();
  setSubscriptionControl({ initialEvent: makeRichSnapshot(), listeners });
  setSettingsState(readySettings());

  let openedPopover: unknown = null;
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      React.createElement(SessionStatsPill, {
        ...pillProps,
        openPopover(Content) {
          openedPopover = Content;
        },
      }),
    );
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  const pillNode = root.root.findAll((n) => String(n.type) === "ComposerPill")[0]!;
  assert.equal(pillNode.props.label, "", "idle default pill must be icon-only (empty label)");
  assert.match(pillNode.props.title, /会话洞察/);

  // Streaming update displays live TPS immediately
  const streaming = makeRichSnapshot({
    livePhase: { kind: "streaming", label: "输出中", detail: null, startedAt: Date.now(), elapsedMs: 600 },
    speed: {
      liveTps: 92.5,
      liveTpsByWindow: { w1: 105, w3: 92.5, w5: 84 },
      lastTurnTps: 88.4,
      lastTurnSource: "exact",
      averageTps: 76.2,
      averageSource: "calibrated",
    },
  });
  await act(async () => {
    for (const l of listeners) l(streaming);
  });
  assert.equal(root.root.findAll((n) => String(n.type) === "ComposerPill")[0]!.props.label, "92.5 t/s");

  // Press opens popover component
  await act(async () => {
    root.root.findAll((n) => String(n.type) === "ComposerPill")[0]!.props.onPress();
  });
  assert.equal(openedPopover, SessionStatsPopover);
});

for (const compact of [false, true]) {
  for (const light of [false, true]) {
    test(`structured insight popover follows 0.20.0 raw bounded canvas across theme/layout (compact=${compact}, light=${light})`, async (t) => {
      resetHostStubs();
      setSubscriptionControl({ initialEvent: makeRichSnapshot() });
      setSettingsState(readySettings());

      const openedPanels: Array<{ target: unknown; options: unknown }> = [];
      setWorkspaceLayoutOpen((target, options) => {
        openedPanels.push({ target, options });
      });

      const theme = light
        ? { colors: { ...baseTheme.colors, foreground: "#111111", foregroundMuted: "#555555", surface0: "#ffffff" } }
        : baseTheme;

      let closed = 0;
      let root!: ReactTestRenderer;
      await act(async () => {
        root = create(
          React.createElement(SessionStatsPopover, {
            ...popoverProps,
            layout: { ...popoverProps.layout, compact },
            theme,
            close() {
              closed += 1;
            },
          }),
        );
      });
      t.after(async () => {
        await act(async () => root.unmount());
      });

      const content = strings(root);
      for (const expected of [
        "会话洞察",
        "gemini-4-neon · high",
        "4 轮 9 步",
        "上下文与缓存",
        "160.0K / 200.0K · 80%",
        "91%",
        "已压缩 1 次",
        "$0.04",
        "88.4 tok/s",
        "420ms",
        "时间占比分布",
        "模型 45%",
        "工具 45%",
        "授权 10%",
        "工具健康度",
        "bash",
        "2 失败",
        "其余 1 种工具可在侧栏详情查看",
        theme.colors.foreground,
      ]) {
        assert.ok(content.includes(expected), `missing ${expected}`);
      }

      const outerStyle = root.root.findAll((node) => String(node.type) === "View")[0]!.props.style;
      assert.equal(outerStyle.width, compact ? undefined : 340);
      assert.equal(outerStyle.flex, 1);
      for (const forbidden of ["backgroundColor", "borderRadius", "borderWidth"]) {
        assert.equal(outerStyle[forbidden], undefined, `outer canvas must omit ${forbidden}`);
      }
      assert.ok(content.includes("ScrollView"), "popover body must render inside ScrollView");

      // Pop-out button opens side panel and closes popover
      await act(async () => {
        findButton(root, "在侧栏打开会话洞察").props.onPress();
      });
      assert.equal(openedPanels.length, 1);
      assert.equal(closed, 1);
    });
  }
}

test("popover retry increments subscription nonce to rebuild closed/failed subscriptions", async (t) => {
  resetHostStubs();
  setSubscriptionControl({ status: { status: "error", error: new Error("disconnect") }, initialEvent: null });
  setSettingsState(readySettings());

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(React.createElement(SessionStatsPopover, popoverProps));
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  assert.equal(getSubscriptionCalls().length, 1);
  assert.deepEqual(getSubscriptionCalls()[0]!.input, { agentId: "a1", nonce: 0 });

  const retryBtn = findButton(root, "重新连接会话洞察");
  assert.equal(retryBtn.props.style.minHeight, 44);
  await act(async () => {
    retryBtn.props.onPress();
  });

  assert.equal(getSubscriptionCalls().length, 2);
  assert.deepEqual(getSubscriptionCalls()[1]!.input, { agentId: "a1", nonce: 1 });
});

test("side panel sets dynamic tab title, lists all tools and recent turns, and guards reset behind confirmation", async (t) => {
  resetHostStubs();
  const snap = makeRichSnapshot();
  setSubscriptionControl({ initialEvent: snap });
  setSettingsState(readySettings());

  let refreshes = 0;
  let resets = 0;
  setRpcHandlers({
    [refreshAgentStatsRpc.name]: async () => {
      refreshes += 1;
      return snap;
    },
    [resetAgentStatsRpc.name]: async () => {
      resets += 1;
      return createEmptySnapshot("a1", "ready");
    },
  });

  const titles: Array<string | null> = [];
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      React.createElement(SessionStatsPanel, {
        ...panelProps,
        tab: {
          ...panelProps.tab,
          setTitle(title) {
            titles.push(title);
          },
        },
      }),
    );
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  assert.equal(titles.at(-1), "会话洞察 · 80%");
  const content = strings(root);
  for (const expected of ["最近轮次明细", "#4", "search", "系数 1.12×"]) {
    assert.ok(content.includes(expected), `missing ${expected}`);
  }

  // Refresh RPC
  await act(async () => {
    findButton(root, "刷新会话洞察").props.onPress();
  });
  assert.equal(refreshes, 1);

  // Two-step reset confirmation
  await act(async () => {
    findButton(root, "清空本会话实测记录").props.onPress();
  });
  assert.equal(resets, 0, "first tap must ask for confirmation");
  await act(async () => {
    findButton(root, "确认清空实测记录").props.onPress();
  });
  assert.equal(resets, 1);
});

test("side panel respects visibleSections and showCounts preferences, including empty selection and tab title", async (t) => {
  resetHostStubs();
  const noContextSnap = makeRichSnapshot({
    context: {
      usedTokens: null,
      maxTokens: null,
      percent: null,
      tone: "default",
      compactions: 0,
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      totalCostUsd: null,
    },
  });
  setSubscriptionControl({ initialEvent: noContextSnap });
  setSettingsState(readySettings({ showCounts: false, visibleSections: [] }));

  const titles: Array<string | null> = [];
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      React.createElement(SessionStatsPanel, {
        ...panelProps,
        tab: {
          ...panelProps.tab,
          setTitle(title) {
            titles.push(title);
          },
        },
      }),
    );
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  assert.equal(titles.at(-1), "会话洞察", "tab title must omit round count when showCounts is false");
  const emptyContent = strings(root);
  assert.ok(emptyContent.includes("未选择显示分区"));
  for (const hidden of ["4 轮", "上下文与缓存", "速度与首字延迟", "时间占比分布", "工具健康度", "提供方原生指标"]) {
    assert.equal(emptyContent.includes(hidden), false, `expected ${hidden} to be hidden`);
  }

  await act(async () => {
    setSettingsState(readySettings({ showCounts: true, visibleSections: ["speed"] }));
    root.update(
      React.createElement(SessionStatsPanel, {
        ...panelProps,
        tab: {
          ...panelProps.tab,
          setTitle(title) {
            titles.push(title);
          },
        },
      }),
    );
  });
  assert.equal(titles.at(-1), "会话洞察 · 4 轮");
  const subsetContent = strings(root);
  assert.ok(subsetContent.includes("速度与首字延迟"));
  assert.ok(subsetContent.includes("4 轮"));
  assert.equal(subsetContent.includes("工具健康度"), false);
});

test("shared resubscribe recovers both pill and popover when pill subscription fails", async (t) => {
  resetHostStubs();
  setSubscriptionControl({ status: { status: "error", error: new Error("dropped") }, initialEvent: null });
  setSettingsState(readySettings());

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(SessionStatsPill, pillProps),
        React.createElement(SessionStatsPopover, popoverProps),
      ),
    );
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  // Both pill and popover mounted with nonce: 0
  assert.equal(getSubscriptionCalls().length, 2);

  // Clicking retry in popover broadcasts resubscribe to BOTH pill and popover!
  await act(async () => {
    findButton(root, "重新连接会话洞察").props.onPress();
  });
  const callsAfterPopoverRetry = getSubscriptionCalls();
  assert.equal(callsAfterPopoverRetry.length, 4);
  assert.deepEqual(callsAfterPopoverRetry[2]!.input, { agentId: "a1", nonce: 1 });
  assert.deepEqual(callsAfterPopoverRetry[3]!.input, { agentId: "a1", nonce: 1 });

  // Clicking errored pill directly also triggers resubscribe!
  await act(async () => {
    root.root.findAll((n) => String(n.type) === "ComposerPill")[0]!.props.onPress();
  });
  assert.equal(getSubscriptionCalls().length, 6);
});
