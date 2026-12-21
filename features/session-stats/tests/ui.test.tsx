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
  footerProps,
  getSubscriptionCalls,
  panelProps,
  pillProps,
  popoverProps,
  resetHostStubs,
  SessionStatsChatFooter,
  SessionStatsPanel,
  SessionStatsPill,
  SessionStatsPopover,
  setAgentSnapshot,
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

test("client/index registers declarative pill item, chat footer item, agent panel and command center item with idempotent cleanup", () => {
  const registered: string[] = [];
  const removed: string[] = [];
  const opened: Array<{ target: unknown; options: unknown }> = [];

  const client = {
    addComposerPillItem(item: { id: string; title: string }) {
      assert.equal(item.title, "会话洞察");
      registered.push(`pill:${item.id}`);
      return () => removed.push(`pill:${item.id}`);
    },
    addChatFooterItem(item: { id: string }) {
      registered.push(`footer:${item.id}`);
      return () => removed.push(`footer:${item.id}`);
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
  assert.deepEqual(registered, [
    "pill:session-stats-pill",
    "footer:session-stats-live-footer",
    "panel:session-stats-panel",
    "cmd:session-stats-open-panel",
  ]);
  assert.equal(opened.length, 1);

  stop();
  stop(); // idempotent!
  assert.deepEqual(removed, [
    "cmd:session-stats-open-panel",
    "panel:session-stats-panel",
    "footer:session-stats-live-footer",
    "pill:session-stats-pill",
  ]);
});

test("declarative constant-width pill always keeps label empty across idle, streaming, tool and permission phases", async (t) => {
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

  const getPill = () => root.root.findAll((n) => String(n.type) === "ComposerPill")[0]!;
  assert.equal(getPill().props.label, "", "idle pill must be icon-only (empty label)");
  assert.match(getPill().props.title, /会话洞察/);

  // Streaming update MUST keep label === "" (zero width shift) while exposing live TPS in tooltip and success-tinted Zap icon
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
  const inspectTintedIcon = async (IconComp: React.ComponentType<{ size: number; color: string }>) => {
    let iconRoot!: ReactTestRenderer;
    await act(async () => {
      iconRoot = create(React.createElement(IconComp, { size: 14, color: "#000" }));
    });
    const iconNode = iconRoot.root.findByType("Icon" as React.ElementType);
    const result = { name: iconNode.props.name, color: iconNode.props.color };
    await act(async () => {
      iconRoot.unmount();
    });
    return result;
  };

  assert.equal(getPill().props.label, "", "streaming pill must remain icon-only");
  assert.match(getPill().props.title, /92\.5 tok\/s/);
  assert.deepEqual(
    await inspectTintedIcon(getPill().props.icon as React.ComponentType<{ size: number; color: string }>),
    { name: "Zap", color: baseTheme.colors.statusSuccess },
  );

  // Tool phase keeps label === "" and tints Wrench with accent color
  const toolPhase = makeRichSnapshot({
    livePhase: { kind: "tool", label: "执行工具", detail: "bash", startedAt: Date.now(), elapsedMs: 2400 },
  });
  await act(async () => {
    for (const l of listeners) l(toolPhase);
  });
  assert.equal(getPill().props.label, "", "tool phase pill must remain icon-only");
  assert.match(getPill().props.title, /bash/);
  assert.deepEqual(
    await inspectTintedIcon(getPill().props.icon as React.ComponentType<{ size: number; color: string }>),
    { name: "Wrench", color: baseTheme.colors.accent },
  );

  // Permission phase keeps label === "" and tints ShieldAlert with warning color
  const permPhase = makeRichSnapshot({
    livePhase: { kind: "permission", label: "等待授权", detail: "bash", startedAt: Date.now(), elapsedMs: 1800 },
  });
  await act(async () => {
    for (const l of listeners) l(permPhase);
  });
  assert.equal(getPill().props.label, "", "permission phase pill must remain icon-only");
  assert.deepEqual(
    await inspectTintedIcon(getPill().props.icon as React.ComponentType<{ size: number; color: string }>),
    { name: "ShieldAlert", color: baseTheme.colors.statusWarning },
  );

  // Press opens popover component
  await act(async () => {
    getPill().props.onPress();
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

test("chat footer live strip skips subscription when disabled, hides when idle/error, and opens side panel when workspaceId is present", async (t) => {
  resetHostStubs();
  const listeners = new Set<(event: AgentStatsSnapshot) => void>();
  setSubscriptionControl({ initialEvent: makeRichSnapshot(), listeners });
  setSettingsState(readySettings({ showLiveFooter: false }));

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(React.createElement(SessionStatsChatFooter, footerProps));
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  // Disabled footer must render nothing and open ZERO subscriptions
  assert.equal(root.toJSON(), null);
  assert.equal(getSubscriptionCalls().length, 0);

  // Enable footer while idle -> subscribes but stays hidden (null)
  setSettingsState(readySettings({ showLiveFooter: true }));
  await act(async () => {
    root.update(React.createElement(SessionStatsChatFooter, footerProps));
  });
  assert.equal(getSubscriptionCalls().length, 1);
  assert.equal(root.toJSON(), null);

  // Active streaming without workspaceId -> renders non-interactive View strip with live TPS
  const streaming = makeRichSnapshot({
    livePhase: { kind: "streaming", label: "输出中", detail: null, startedAt: Date.now(), elapsedMs: 800 },
    speed: {
      liveTps: 84.6,
      liveTpsByWindow: { w1: 90, w3: 84.6, w5: 78 },
      lastTurnTps: 88.4,
      lastTurnSource: "exact",
      averageTps: 76.2,
      averageSource: "calibrated",
    },
  });
  await act(async () => {
    for (const l of listeners) l(streaming);
  });
  assert.ok(strings(root).includes("输出中"));
  assert.ok(strings(root).includes("84.6 t/s"));
  assert.equal(root.root.findAll((n) => String(n.type) === "Pressable").length, 0);

  // Active tool phase with workspaceId -> renders concise inline Pressable (`bash · 3.2s`) that opens side panel
  const openedPanels: Array<{ target: unknown; options: unknown }> = [];
  setWorkspaceLayoutOpen((target, options) => {
    openedPanels.push({ target, options });
  });
  setAgentSnapshot({ id: "a1", workspaceId: "w1" });
  const toolSnap = makeRichSnapshot({
    livePhase: { kind: "tool", label: "执行工具", detail: "bash", startedAt: Date.now(), elapsedMs: 3200 },
  });
  await act(async () => {
    for (const l of listeners) l(toolSnap);
  });
  assert.ok(strings(root).includes("bash"));
  assert.ok(strings(root).includes("3.2s"));
  const btn = root.root.findAll((n) => String(n.type) === "Pressable")[0]!;
  await act(async () => {
    btn.props.onPress();
  });
  assert.deepEqual(openedPanels, [
    { target: { panelId: "session-stats-panel", params: { agentId: "a1" } }, options: { placement: { type: "beside" } } },
  ]);

  // Unnamed tool falls back to phase label
  const unnamedToolSnap = makeRichSnapshot({
    livePhase: { kind: "tool", label: "执行工具", detail: null, startedAt: Date.now(), elapsedMs: 1200 },
  });
  await act(async () => {
    for (const l of listeners) l(unnamedToolSnap);
  });
  assert.ok(strings(root).includes("执行工具"));
  assert.ok(strings(root).includes("1.2s"));

  // Error snapshot hides chat footer cleanly
  await act(async () => {
    for (const l of listeners) l(createEmptySnapshot("a1", "error", "disconnect"));
  });
  assert.equal(root.toJSON(), null);
});

for (const compact of [false, true]) {
  for (const light of [false, true]) {
    test(`chat footer live strip adapts cleanly across layout and theme (compact=${compact}, light=${light})`, async (t) => {
      resetHostStubs();
      setAgentSnapshot({ id: "a1", workspaceId: "w1" });
      setSettingsState(readySettings({ showLiveFooter: true }));
      setSubscriptionControl({
        initialEvent: makeRichSnapshot({
          livePhase: { kind: "permission", label: "等待授权", detail: "bash", startedAt: Date.now(), elapsedMs: 5000 },
        }),
      });
      const theme = light
        ? { colors: { ...baseTheme.colors, foreground: "#111111", foregroundMuted: "#555555", surface1: "#f5f5f5", border: "#dddddd" } }
        : baseTheme;

      let root!: ReactTestRenderer;
      await act(async () => {
        root = create(
          React.createElement(SessionStatsChatFooter, {
            ...footerProps,
            layout: { ...footerProps.layout, compact },
            theme,
          }),
        );
      });
      t.after(async () => {
        await act(async () => root.unmount());
      });

      const out = strings(root);
      for (const expected of ["等待授权 · bash", "5.0s", theme.colors.foregroundMuted, theme.colors.statusWarning]) {
        assert.ok(out.includes(expected), `missing ${expected}`);
      }
      const btn = root.root.findAll((n) => String(n.type) === "Pressable")[0]!;
      const resolvedStyle = typeof btn.props.style === "function" ? btn.props.style({ pressed: false }) : btn.props.style;
      const flat = Array.isArray(resolvedStyle) ? Object.assign({}, ...resolvedStyle.filter(Boolean)) : resolvedStyle;
      assert.equal(flat.alignSelf, "flex-start");
      assert.equal(flat.maxWidth, "100%");
      assert.equal(flat.borderWidth, undefined);
      assert.equal(flat.backgroundColor, undefined);
      assert.equal(flat.paddingHorizontal, compact ? 8 : 0);
      assert.equal(flat.minHeight, compact ? 28 : 22);
    });
  }
}

test("chat footer waits for resolved settings before subscribing and hides stale live metrics while reconnecting", async (t) => {
  resetHostStubs();
  const listeners = new Set<(event: AgentStatsSnapshot) => void>();
  const calls: Array<{ name: string; input: unknown }> = [];
  setSubscriptionControl({ initialEvent: makeRichSnapshot(), listeners, calls });

  // Cold mount while settings are still loading -> MUST NOT open subscription
  setSettingsState({
    status: "loading",
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  } as SettingsState<typeof preferencesSchema>);

  let footerOnly!: ReactTestRenderer;
  await act(async () => {
    footerOnly = create(React.createElement(SessionStatsChatFooter, footerProps));
  });
  t.after(async () => {
    await act(async () => footerOnly.unmount());
  });
  assert.equal(footerOnly.toJSON(), null);
  assert.equal(getSubscriptionCalls().length, 0);

  // Settings resolve to showLiveFooter: false -> STILL zero subscriptions!
  setSettingsState(readySettings({ showLiveFooter: false }));
  await act(async () => {
    footerOnly.update(React.createElement(SessionStatsChatFooter, footerProps));
  });
  assert.equal(footerOnly.toJSON(), null);
  assert.equal(getSubscriptionCalls().length, 0);

  // Failed cold settings read also keeps zero subscriptions
  let failedFooter!: ReactTestRenderer;
  setSettingsState({
    status: "error",
    error: "offline",
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => {},
  } as SettingsState<typeof preferencesSchema>);
  await act(async () => {
    failedFooter = create(React.createElement(SessionStatsChatFooter, footerProps));
  });
  t.after(async () => {
    await act(async () => failedFooter.unmount());
  });
  assert.equal(failedFooter.toJSON(), null);
  assert.equal(getSubscriptionCalls().length, 0);

  // Reconnect regression: streaming -> error -> retry (connecting with delayed first event) must NOT flash stale metrics
  resetHostStubs();
  const liveListeners = new Set<(event: AgentStatsSnapshot) => void>();
  const liveCalls: Array<{ name: string; input: unknown }> = [];
  const streamingA = makeRichSnapshot({
    livePhase: { kind: "streaming", label: "输出中", detail: null, startedAt: Date.now(), elapsedMs: 900 },
    speed: {
      liveTps: 84.6,
      liveTpsByWindow: { w1: 90, w3: 84.6, w5: 78 },
      lastTurnTps: 88.4,
      lastTurnSource: "exact",
      averageTps: 76.2,
      averageSource: "calibrated",
    },
  });
  setSubscriptionControl({ status: { status: "live" }, initialEvent: streamingA, listeners: liveListeners, calls: liveCalls });
  setSettingsState(readySettings({ showLiveFooter: true }));

  let pair!: ReactTestRenderer;
  await act(async () => {
    pair = create(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(SessionStatsPill, pillProps),
        React.createElement(SessionStatsChatFooter, footerProps),
      ),
    );
  });
  t.after(async () => {
    await act(async () => pair.unmount());
  });
  assert.ok(strings(pair).includes("84.6 t/s"));

  // Disconnect -> error hides footer
  setSubscriptionControl({
    status: { status: "error", error: new Error("dropped") },
    initialEvent: null,
    listeners: liveListeners,
    calls: liveCalls,
  });
  await act(async () => {
    pair.update(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(SessionStatsPill, pillProps),
        React.createElement(SessionStatsChatFooter, footerProps),
      ),
    );
  });
  assert.equal(strings(pair).includes("84.6 t/s"), false);

  // Retry via pill press while new subscription is connecting and first event has NOT arrived yet
  setSubscriptionControl({
    status: { status: "connecting" },
    initialEvent: null,
    listeners: liveListeners,
    calls: liveCalls,
  });
  await act(async () => {
    pair.root.findAll((n) => String(n.type) === "ComposerPill")[0]!.props.onPress();
  });
  assert.equal(strings(pair).includes("84.6 t/s"), false, "reconnecting must not resurrect stale live metrics");

  // Delayed fresh event arrives on live subscription -> displays new speed cleanly
  const streamingB = makeRichSnapshot({
    livePhase: { kind: "streaming", label: "输出中", detail: null, startedAt: Date.now(), elapsedMs: 300 },
    speed: {
      liveTps: 62.4,
      liveTpsByWindow: { w1: 65, w3: 62.4, w5: 60 },
      lastTurnTps: 88.4,
      lastTurnSource: "exact",
      averageTps: 76.2,
      averageSource: "calibrated",
    },
  });
  setSubscriptionControl({
    status: { status: "live" },
    initialEvent: null,
    listeners: liveListeners,
    calls: liveCalls,
  });
  await act(async () => {
    pair.update(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(SessionStatsPill, pillProps),
        React.createElement(SessionStatsChatFooter, footerProps),
      ),
    );
    for (const l of liveListeners) l(streamingB);
  });
  assert.ok(strings(pair).includes("62.4 t/s"));
});
