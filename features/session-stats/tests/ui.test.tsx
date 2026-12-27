import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PluginClientContext, SettingsState } from "@getpaseo/plugin/client";
import {
  createEmptySnapshot,
  getAgentActionDetailRpc,
  inspectAgentSessionRpc,
  refreshAgentStatsRpc,
  resetAgentStatsRpc,
  type ActionDetailPayload,
  type AgentStatsSnapshot,
  type SessionInspectionFull,
} from "../shared/contracts";
import { preferencesSchema, type Preferences } from "../shared/settings";
import {
  baseTheme,
  contributeClient,
  footerProps,
  getCopiedTexts,
  getScrollCalls,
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
      remainingTokens: 40_000,
      percent: 80,
      tone: "warning",
      compactions: 1,
      reclaimedTokens: 32_000,
      avgTurnGrowthTokens: 14_500,
      estimatedTurnsRemaining: 3,
      topCategory: "tool_output",
      topCategoryPercent: 48,
      inputTokens: 12_000,
      cachedInputTokens: 10_000,
      outputTokens: 1800,
      totalCostUsd: 0.042,
    },
    cache: { hitPercent: 91, tone: "ok", scope: "last_turn" },
    usage: {
      inputTokens: 12_000,
      cachedInputTokens: 10_000,
      outputTokens: 1800,
      totalBillableTokens: 13_800,
      ioRatio: 6.7,
      totalCostUsd: 0.042,
      avgTurnCostUsd: 0.0105,
      maxCostTurnIndex: 4,
      maxCostTurnUsd: 0.018,
      cacheDropPercent: null,
      modelSwitches: 1,
    },
    execution: {
      avgStepsPerTurn: 2.3,
      toolSuccessPercent: 83.3,
      toolsTruncated: 1,
      maxFailStreak: 2,
      currentFailStreak: 0,
      repeatedFailTool: "bash",
      filesTouched: 5,
      linesAdded: 128,
      linesRemoved: 34,
      checksPassed: 2,
      checksFailed: 1,
      lastFailedCheck: "test",
    },
    speed: {
      liveTps: null,
      liveTpsByWindow: { w1: null, w3: null, w5: null },
      lastTurnTps: 88.4,
      lastTurnSource: "exact",
      averageTps: 76.2,
      averageSource: "calibrated",
      peakTps: 104.2,
      tpsChangeRatio: 0.16,
    },
    latency: { lastTurnTtftMs: 420, averageTtftMs: 650, maxTtftMs: 1450, ttftSamples: 4 },
    timeSplit: {
      observedWallMs: 10_000,
      modelMs: 4500,
      toolWallMs: 4500,
      toolCumulativeMs: 6200,
      parallelSavedMs: 1700,
      permissionMs: 1000,
      modelShare: 0.45,
      toolShare: 0.45,
      permissionShare: 0.1,
      avgTurnWallMs: 2500,
      maxTurnWallMs: 4000,
      maxTurnIndex: 4,
    },
    toolBreakdown: [
      { name: "bash", axis: "shell", count: 6, completed: 4, failed: 2, canceled: 0, truncated: 0, totalMs: 3200, avgMs: 533, maxMs: 1200 },
      { name: "edit", axis: "write", count: 4, completed: 4, failed: 0, canceled: 0, truncated: 0, totalMs: 900, avgMs: 225, maxMs: 400 },
      { name: "read", axis: "read", count: 1, completed: 1, failed: 0, canceled: 0, truncated: 0, totalMs: 300, avgMs: 300, maxMs: 300 },
      { name: "search", axis: "search", count: 1, completed: 1, failed: 0, canceled: 0, truncated: 0, totalMs: 100, avgMs: 100, maxMs: 100 },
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
        costUsd: 0.018,
        contextUsedTokens: 160_000,
        source: "fused",
      },
    ],
    nativeMetrics: [{ label: "Cache (last reply)", value: "91%", tone: "ok" }],
    alerts: [
      {
        id: "context-high",
        tone: "warning",
        message: "上下文占用 80%，预计约剩 3 轮触顶",
        category: "context",
        targetTab: "context",
        turnKey: "turn:t4",
        turnIndex: 4,
        seqStart: 12,
      },
    ],
    highlights: [
      {
        id: "hl-context-high",
        category: "context",
        tone: "warning",
        title: "上下文高水位 80%",
        detail: "头号占用为工具返回结果（48%），预计约剩 3 轮触顶",
        badge: "余 3 轮",
        targetTab: "context",
        turnKey: "turn:t4",
        turnIndex: 4,
        seqStart: 12,
      },
      {
        id: "hl-tool-streak",
        category: "tools",
        tone: "danger",
        title: "bash 连续失败 2 次",
        detail: "最近测试检查未通过，建议定位失败退出码",
        badge: "2 连败",
        targetTab: "timeline",
        turnKey: "turn:t4",
        turnIndex: 4,
        seqStart: 12,
      },
      {
        id: "hl-parallel",
        category: "speed",
        tone: "ok",
        title: "并行工具节省 1.7s",
        detail: "多工具并发重叠执行缩短了墙钟等待",
        badge: "-1.7s",
        targetTab: "timeline",
        turnKey: "turn:t4",
        turnIndex: 4,
        seqStart: 10,
      },
      {
        id: "hl-extra-fourth",
        category: "usage",
        tone: "ok",
        title: "缓存命中稳定 91%",
        detail: "仅侧栏完整展示第 4 条重点",
        badge: "91%",
        targetTab: "overview",
        turnKey: null,
        turnIndex: null,
        seqStart: null,
      },
    ],
    calibration: { factor: 1.12, samples: 2 },
    updatedAt: 5000,
    ...patch,
  };
}

function makeRichInspection(): SessionInspectionFull {
  return {
    mode: "full",
    revision: "rev-1",
    snapshotToken: "ep1:pv1:0",
    agentId: "a1",
    epoch: "ep1",
    truncated: false,
    loadedEntries: 16,
    generatedAt: 6000,
    timeline: {
      activeAxes: ["thinking", "read", "write", "shell", "system"],
      totalActiveMs: 9500,
      parallelSavedMs: 1700,
      turns: [
        {
          turnKey: "turn:t1",
          turnIndex: 1,
          outcome: "completed",
          promptExcerpt: "阅读配置并梳理指标分类",
          replyExcerpt: "已完成配置读取与方案梳理。",
          startedAt: 1_000_000,
          endedAt: 1_003_000,
          durationMs: 3000,
          actionCount: 2,
          toolCount: 1,
          failedCount: 0,
          outputTokens: 220,
          costUsd: 0.008,
        },
        {
          turnKey: "turn:t4",
          turnIndex: 4,
          outcome: "completed",
          promptExcerpt: "实现时间轴与上下文浏览器并跑单测",
          replyExcerpt: "已修复单测并通过验证。",
          startedAt: 1_200_000,
          endedAt: 1_206_500,
          durationMs: 6500,
          actionCount: 3,
          toolCount: 2,
          failedCount: 1,
          outputTokens: 450,
          costUsd: 0.018,
        },
      ],
      actions: [
        {
          actionId: "ep1:2",
          actionOrder: 1,
          turnKey: "turn:t1",
          turnIndex: 1,
          turnActionIndex: 1,
          axis: "read",
          itemType: "tool_call",
          name: "read_file",
          target: "features/session-stats/docs/spec.md",
          summary: "读取规格契约 (86 行)",
          previewExcerpt: "# 会话洞察 规格契约",
          status: "completed",
          startedAt: 1_000_100,
          endedAt: 1_000_500,
          durationMs: 400,
          ttftMs: null,
          tps: null,
          tpsSource: null,
          timingSource: "observed",
          seqStart: 2,
          seqEnd: 3,
          callId: "call-read-1",
          linesAdded: 0,
          linesRemoved: 0,
          exitCode: null,
          checkKind: null,
          estimatedTokens: 1800,
          attachmentCount: 0,
          hasDetail: true,
        },
        {
          actionId: "ep1:5",
          actionOrder: 2,
          turnKey: "turn:t1",
          turnIndex: 1,
          turnActionIndex: 2,
          axis: "system",
          itemType: "compaction",
          name: "上下文压缩",
          target: "auto",
          summary: "自动压缩早期历史消息",
          previewExcerpt: "Compaction completed",
          status: "completed",
          startedAt: 1_002_000,
          endedAt: 1_002_900,
          durationMs: 900,
          ttftMs: null,
          tps: null,
          tpsSource: null,
          timingSource: "timeline",
          seqStart: 5,
          seqEnd: 5,
          callId: null,
          linesAdded: 0,
          linesRemoved: 0,
          exitCode: null,
          checkKind: null,
          estimatedTokens: 120,
          attachmentCount: 0,
          hasDetail: true,
        },
        {
          actionId: "ep1:10",
          actionOrder: 3,
          turnKey: "turn:t4",
          turnIndex: 4,
          turnActionIndex: 1,
          axis: "thinking",
          itemType: "reasoning",
          name: "思考与回复",
          target: "gemini-4-neon",
          summary: "分析泳道交互与上下文快照重建",
          previewExcerpt: "先设计单调递增的面板深链意图...",
          status: "completed",
          startedAt: 1_200_100,
          endedAt: 1_201_600,
          durationMs: 1500,
          ttftMs: 420,
          tps: 88.4,
          tpsSource: "exact",
          timingSource: "observed",
          seqStart: 10,
          seqEnd: 11,
          callId: null,
          linesAdded: 0,
          linesRemoved: 0,
          exitCode: null,
          checkKind: null,
          estimatedTokens: 950,
          attachmentCount: 0,
          hasDetail: true,
        },
        {
          actionId: "ep1:12",
          actionOrder: 4,
          turnKey: "turn:t4",
          turnIndex: 4,
          turnActionIndex: 2,
          axis: "shell",
          itemType: "tool_call",
          name: "bash",
          target: "npm test -- features/session-stats/tests/ui.test.tsx",
          summary: "退出码 1 · 测试断言失败",
          previewExcerpt: "AssertionError: expected label to equal ''",
          status: "failed",
          startedAt: 1_201_700,
          endedAt: 1_204_900,
          durationMs: 3200,
          ttftMs: null,
          tps: null,
          tpsSource: null,
          timingSource: "observed",
          seqStart: 12,
          seqEnd: 13,
          callId: "call-bash-4",
          linesAdded: 0,
          linesRemoved: 0,
          exitCode: 1,
          checkKind: "test",
          estimatedTokens: 4200,
          attachmentCount: 0,
          hasDetail: true,
        },
        {
          actionId: "ep1:14",
          actionOrder: 5,
          turnKey: "turn:t4",
          turnIndex: 4,
          turnActionIndex: 3,
          axis: "write",
          itemType: "tool_call",
          name: "edit_file",
          target: "features/session-stats/client/panel.tsx",
          summary: "更新三页签面板 (+48 / -12)",
          previewExcerpt: "+ export function SessionStatsPanel",
          status: "running",
          startedAt: 1_205_000,
          endedAt: null,
          durationMs: null,
          ttftMs: null,
          tps: null,
          tpsSource: null,
          timingSource: "running",
          seqStart: 14,
          seqEnd: 14,
          callId: "call-edit-5",
          linesAdded: 48,
          linesRemoved: 12,
          exitCode: null,
          checkKind: null,
          estimatedTokens: 1100,
          attachmentCount: 0,
          hasDetail: true,
        },
      ],
      highlights: [
        {
          id: "tl-fail-bash",
          tone: "danger",
          title: "命令执行失败：bash",
          detail: "第 4 轮 #4.2 退出码 1（耗时 3.2s）",
          badge: "exit 1",
          turnKey: "turn:t4",
          turnIndex: 4,
          actionId: "ep1:12",
          seqStart: 12,
        },
      ],
    },
    context: {
      windowMaxTokens: 200_000,
      windowUsedTokens: 24_000,
      remainingTokens: 176_000,
      windowPercent: 12,
      baselineTokens: 15_000,
      baselineReason: "window_anchor",
      currentComposition: [
        { category: "baseline", tokens: 15_000, sharePercent: 62.5, windowPercent: 7.5, itemCount: 1, deltaTokens: 0, deltaItems: 0, estimated: true },
        { category: "tool_output", tokens: 4200, sharePercent: 17.5, windowPercent: 2.1, itemCount: 1, deltaTokens: 4200, deltaItems: 1, estimated: true },
        { category: "injected", tokens: 1800, sharePercent: 7.5, windowPercent: 0.9, itemCount: 1, deltaTokens: 0, deltaItems: 0, estimated: true },
        { category: "tool_input", tokens: 1100, sharePercent: 4.6, windowPercent: 0.55, itemCount: 2, deltaTokens: 800, deltaItems: 1, estimated: true },
        { category: "reasoning", tokens: 950, sharePercent: 4.0, windowPercent: 0.48, itemCount: 1, deltaTokens: 950, deltaItems: 1, estimated: true },
        { category: "user", tokens: 550, sharePercent: 2.3, windowPercent: 0.28, itemCount: 1, deltaTokens: 550, deltaItems: 1, estimated: true },
        { category: "assistant", tokens: 400, sharePercent: 1.6, windowPercent: 0.2, itemCount: 1, deltaTokens: 400, deltaItems: 1, estimated: true },
      ],
      turnPoints: [
        {
          pointId: "turn:1",
          granularity: "turn",
          order: 1,
          turnKey: "turn:t1",
          turnIndex: 1,
          actionOrder: 2,
          label: "#1",
          timestamp: 1_002_900,
          totalVisibleTokens: 120,
          totalEstimatedWindowTokens: null,
          netDeltaTokens: -1980,
          compactedDropTokens: 2100,
          categories: { baseline: 0, user: 0, tool_output: 0, tool_input: 0, assistant: 0, reasoning: 0, injected: 120 },
          deltas: { baseline: 0, user: -300, tool_output: 0, tool_input: 0, assistant: 0, reasoning: 0, injected: -1680 },
          flags: ["compaction"],
          brief: {
            user: "阅读配置并梳理指标分类",
            incoming: "自动压缩早期历史消息",
            response: "已完成配置读取与方案梳理。",
            userItemId: "item-u1",
            incomingItemId: "item-compact",
            responseItemId: null,
          },
          reportedWindowUsedTokens: null,
          reportedOutputTokens: 220,
          reportedCacheHitPercent: 85,
        },
        {
          pointId: "turn:4",
          granularity: "turn",
          order: 2,
          turnKey: "turn:t4",
          turnIndex: 4,
          actionOrder: 5,
          label: "#4",
          timestamp: 1_205_000,
          totalVisibleTokens: 9000,
          totalEstimatedWindowTokens: 24_000,
          netDeltaTokens: 8880,
          compactedDropTokens: 0,
          categories: {
            baseline: 15_000,
            user: 550,
            tool_output: 4200,
            tool_input: 1100,
            assistant: 400,
            reasoning: 950,
            injected: 1800,
          },
          deltas: {
            baseline: 0,
            user: 550,
            tool_output: 4200,
            tool_input: 1100,
            assistant: 400,
            reasoning: 950,
            injected: 1680,
          },
          flags: ["heavy_output", "skill_injection"],
          brief: {
            user: "实现时间轴与上下文浏览器并跑单测",
            incoming: "bash 返回 4.20K Token 测试日志",
            response: "更新三页签面板 (+48 / -12)",
            userItemId: "item-u4",
            incomingItemId: "item-bash-out",
            responseItemId: "item-edit-in",
          },
          reportedWindowUsedTokens: 24_000,
          reportedOutputTokens: 450,
          reportedCacheHitPercent: 91,
        },
      ],
      stepPoints: [
        {
          pointId: "step:1",
          granularity: "step",
          order: 1,
          turnKey: "turn:t1",
          turnIndex: 1,
          actionOrder: 1,
          label: "S1",
          timestamp: 1_000_500,
          totalVisibleTokens: 2100,
          totalEstimatedWindowTokens: null,
          netDeltaTokens: 2100,
          compactedDropTokens: 0,
          categories: { baseline: 0, user: 300, tool_output: 0, tool_input: 0, assistant: 0, reasoning: 0, injected: 1800 },
          deltas: { baseline: 0, user: 300, tool_output: 0, tool_input: 0, assistant: 0, reasoning: 0, injected: 1800 },
          flags: ["skill_injection"],
          brief: {
            user: "阅读配置并梳理指标分类",
            incoming: "读取 spec.md 契约",
            response: "准备梳理四分类",
            userItemId: "item-u1",
            incomingItemId: "item-archived-spec",
            responseItemId: null,
          },
          reportedWindowUsedTokens: null,
          reportedOutputTokens: null,
          reportedCacheHitPercent: null,
        },
        {
          pointId: "step:4",
          granularity: "step",
          order: 2,
          turnKey: "turn:t4",
          turnIndex: 4,
          actionOrder: 4,
          label: "S4",
          timestamp: 1_204_900,
          totalVisibleTokens: 7900,
          totalEstimatedWindowTokens: null,
          netDeltaTokens: 4200,
          compactedDropTokens: 0,
          categories: { baseline: 0, user: 550, tool_output: 4200, tool_input: 300, assistant: 400, reasoning: 950, injected: 1500 },
          deltas: { baseline: 0, user: 0, tool_output: 4200, tool_input: 300, assistant: 0, reasoning: 0, injected: 0 },
          flags: ["heavy_output"],
          brief: {
            user: "实现时间轴与上下文浏览器并跑单测",
            incoming: "bash 输出 4.20K Token",
            response: "定位失败断言",
            userItemId: "item-u4",
            incomingItemId: "item-bash-out",
            responseItemId: null,
          },
          reportedWindowUsedTokens: null,
          reportedOutputTokens: null,
          reportedCacheHitPercent: null,
        },
      ],
      events: [
        {
          eventId: "ev-compact-1",
          kind: "compaction",
          turnKey: "turn:t1",
          turnIndex: 1,
          actionOrder: 2,
          actionId: "ep1:5",
          itemId: "item-compact",
          timestamp: 1_002_900,
          title: "上下文自动压缩",
          source: "auto",
          deltaTokens: null,
          estimated: true,
        },
        {
          eventId: "ev-skill-1",
          kind: "skill_injection",
          turnKey: "turn:t4",
          turnIndex: 4,
          actionOrder: 3,
          actionId: "ep1:10",
          itemId: "item-skill-ui",
          timestamp: 1_200_100,
          title: "加载技能规范 SKILL.md",
          source: ".agents/skills/zeonest-feature/SKILL.md",
          deltaTokens: 1800,
          estimated: true,
        },
        {
          eventId: "ev-heavy-4",
          kind: "heavy_output",
          turnKey: "turn:t4",
          turnIndex: 4,
          actionOrder: 4,
          actionId: "ep1:12",
          itemId: "item-bash-out",
          timestamp: 1_204_900,
          title: "bash 大体积测试输出",
          source: "bash",
          deltaTokens: 4200,
          estimated: true,
        },
      ],
      items: [
        {
          itemId: "item-u1",
          actionId: "ep1:2",
          actionOrder: 1,
          turnKey: "turn:t1",
          turnIndex: 1,
          seqStart: 1,
          seqEnd: 1,
          category: "user",
          assistantKind: null,
          title: "用户消息 #1",
          subtitle: "第 1 轮提问",
          excerpt: "阅读配置并梳理指标分类",
          tokens: 300,
          attachmentCount: 0,
          estimatedCompactedAtOrder: 2,
        },
        {
          itemId: "item-archived-spec",
          actionId: "ep1:2",
          actionOrder: 1,
          turnKey: "turn:t1",
          turnIndex: 1,
          seqStart: 2,
          seqEnd: 3,
          category: "injected",
          assistantKind: null,
          title: "读取契约 spec.md",
          subtitle: "features/session-stats/docs/spec.md",
          excerpt: "# 会话洞察 规格契约",
          tokens: 1800,
          attachmentCount: 0,
          estimatedCompactedAtOrder: 2,
        },
        {
          itemId: "item-u4",
          actionId: "ep1:10",
          actionOrder: 3,
          turnKey: "turn:t4",
          turnIndex: 4,
          seqStart: 9,
          seqEnd: 9,
          category: "user",
          assistantKind: null,
          title: "用户消息 #4",
          subtitle: "第 4 轮提问",
          excerpt: "实现时间轴与上下文浏览器并跑单测",
          tokens: 550,
          attachmentCount: 0,
          estimatedCompactedAtOrder: null,
        },
        {
          itemId: "item-skill-ui",
          actionId: "ep1:10",
          actionOrder: 3,
          turnKey: "turn:t4",
          turnIndex: 4,
          seqStart: 10,
          seqEnd: 10,
          category: "injected",
          assistantKind: null,
          title: "技能注入 zeonest-feature",
          subtitle: ".agents/skills/zeonest-feature/SKILL.md",
          excerpt: "公开接缝垂直切片 TDD",
          tokens: 1800,
          attachmentCount: 0,
          estimatedCompactedAtOrder: null,
        },
        {
          itemId: "item-think-4",
          actionId: "ep1:10",
          actionOrder: 3,
          turnKey: "turn:t4",
          turnIndex: 4,
          seqStart: 10,
          seqEnd: 11,
          category: "reasoning",
          assistantKind: "thinking",
          title: "思考推理 #4",
          subtitle: "gemini-4-neon",
          excerpt: "先设计单调递增的面板深链意图...",
          tokens: 950,
          attachmentCount: 0,
          estimatedCompactedAtOrder: null,
        },
        {
          itemId: "item-bash-out",
          actionId: "ep1:12",
          actionOrder: 4,
          turnKey: "turn:t4",
          turnIndex: 4,
          seqStart: 12,
          seqEnd: 13,
          category: "tool_output",
          assistantKind: null,
          title: "bash 返回结果",
          subtitle: "npm test -- features/session-stats/tests/ui.test.tsx",
          excerpt: "AssertionError: expected label to equal ''",
          tokens: 4200,
          attachmentCount: 0,
          estimatedCompactedAtOrder: null,
        },
        {
          itemId: "item-edit-in",
          actionId: "ep1:14",
          actionOrder: 5,
          turnKey: "turn:t4",
          turnIndex: 4,
          seqStart: 14,
          seqEnd: 14,
          category: "tool_input",
          assistantKind: "tool",
          title: "edit_file 调用参数",
          subtitle: "features/session-stats/client/panel.tsx",
          excerpt: "export function SessionStatsPanel",
          tokens: 1100,
          attachmentCount: 0,
          estimatedCompactedAtOrder: null,
        },
        {
          itemId: "item-ans-4",
          actionId: "ep1:14",
          actionOrder: 5,
          turnKey: "turn:t4",
          turnIndex: 4,
          seqStart: 14,
          seqEnd: 14,
          category: "assistant",
          assistantKind: "answer",
          title: "助手回复 #4",
          subtitle: "gemini-4-neon",
          excerpt: "已修复单测并通过验证。",
          tokens: 400,
          attachmentCount: 0,
          estimatedCompactedAtOrder: null,
        },
      ],
      observedTools: [
        { name: "bash", sourceKind: "builtin", sourceLabel: "内置工具", calls: 6, inputTokens: 400, outputTokens: 4200, totalTokens: 4600 },
        { name: "mcp__codegraph__explore", sourceKind: "mcp", sourceLabel: "MCP: codegraph", calls: 2, inputTokens: 180, outputTokens: 920, totalTokens: 1100 },
      ],
      highlights: [
        {
          id: "ctx-hl-bash",
          tone: "warning",
          title: "单次工具结果注入 4.20K Token",
          detail: "bash 测试失败日志占可见上下文 46.7%",
          badge: "+4.20K",
          targetCategory: "tool_output",
          targetActionOrder: 4,
          targetItemId: "item-bash-out",
        },
      ],
    },
  };
}

function makeBashActionDetail(expandFull = false): ActionDetailPayload {
  return {
    agentId: "a1",
    snapshotToken: "ep1:pv1:0",
    actionId: "ep1:12",
    overview: {
      axis: "shell",
      itemType: "tool_call",
      name: "bash",
      status: "failed",
      turnIndex: 4,
      turnActionIndex: 2,
      target: "npm test -- features/session-stats/tests/ui.test.tsx",
      summary: "退出码 1 · 测试断言失败",
      linesAdded: 0,
      linesRemoved: 0,
      exitCode: 1,
      errorMessage: "Command exited with code 1",
      estimatedTokens: 4200,
      attachments: [],
    },
    preview: {
      kind: "shell",
      title: "npm test -- features/session-stats/tests/ui.test.tsx",
      body: {
        text: expandFull
          ? "$ npm test\nAssertionError: FULL_EXPANDED_SHELL_OUTPUT_LINE"
          : "$ npm test\nAssertionError: TRUNCATED_SHELL_PREVIEW",
        truncated: !expandFull,
        totalChars: 9800,
      },
      metaLines: ["退出码 1", "检查类型：测试"],
      todoItems: [],
    },
    params: {
      entries: [
        { key: "command", value: "npm test -- features/session-stats/tests/ui.test.tsx" },
        { key: "timeoutMs", value: "30000" },
      ],
      raw: {
        text: '{"command":"npm test -- features/session-stats/tests/ui.test.tsx","timeoutMs":30000}',
        truncated: false,
        totalChars: 85,
      },
    },
    result: {
      hasResult: true,
      isError: true,
      body: {
        text: expandFull
          ? "FULL_RESULT_STACK_TRACE_FROM_NODE_TEST"
          : "TRUNCATED_RESULT_STACK_TRACE",
        truncated: !expandFull,
        totalChars: 8400,
      },
    },
    raw: {
      text: expandFull ? '{"seq":12,"full":true}' : '{"seq":12,"truncated":true}',
      truncated: !expandFull,
      totalChars: 12_400,
    },
    timing: {
      startedAt: 1_201_700,
      endedAt: 1_204_900,
      durationMs: 3200,
      ttftMs: null,
      decodeMs: null,
      tps: null,
      tpsSource: null,
      timingSource: "observed",
      seqStart: 12,
      seqEnd: 13,
    },
  };
}

const strings = (root: ReactTestRenderer) => JSON.stringify(root.toJSON());
const findButton = (root: ReactTestRenderer, label: string) => {
  const match = root.root.findAll(
    (node) => String(node.type) === "Pressable" && node.props.accessibilityLabel === label,
  )[0];
  assert.ok(match, `Pressable with accessibilityLabel="${label}" not found`);
  return match;
};

test("client/index registers declarative pill, live footer, agent panel and 3 command center jump items with idempotent cleanup", () => {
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
    "cmd:session-stats-open-timeline",
    "cmd:session-stats-open-context",
  ]);
  assert.equal(opened.length, 3);

  stop();
  stop(); // idempotent!
  assert.deepEqual(removed, [
    "cmd:session-stats-open-context",
    "cmd:session-stats-open-timeline",
    "cmd:session-stats-open-panel",
    "panel:session-stats-panel",
    "footer:session-stats-live-footer",
    "pill:session-stats-pill",
  ]);
});

test("declarative constant-width pill keeps label empty across phases and never tints idle pill on informational highlights alone", async (t) => {
  resetHostStubs();
  const listeners = new Set<(event: AgentStatsSnapshot) => void>();
  const healthyWithOkHighlight = makeRichSnapshot({
    alerts: [],
    highlights: [
      {
        id: "hl-parallel",
        category: "speed",
        tone: "ok",
        title: "并行工具节省 1.7s",
        detail: "多工具并发重叠缩短等待",
        badge: "-1.7s",
        targetTab: "timeline",
        turnKey: "turn:t4",
        turnIndex: 4,
        seqStart: 10,
      },
    ],
  });
  setSubscriptionControl({ initialEvent: healthyWithOkHighlight, listeners });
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
  assert.equal(getPill().props.icon, "Gauge", "healthy idle pill with ok highlight must remain untinted string icon");
  assert.match(getPill().props.title, /会话洞察/);

  // Streaming update MUST keep label === "" while exposing live TPS in tooltip and success-tinted Zap icon
  const streaming = makeRichSnapshot({
    livePhase: { kind: "streaming", label: "输出中", detail: null, startedAt: Date.now(), elapsedMs: 600 },
    speed: {
      ...makeRichSnapshot().speed,
      liveTps: 92.5,
      liveTpsByWindow: { w1: 105, w3: 92.5, w5: 84 },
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
  assert.equal(getPill().props.label, "");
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
  assert.equal(getPill().props.label, "");
  assert.deepEqual(
    await inspectTintedIcon(getPill().props.icon as React.ComponentType<{ size: number; color: string }>),
    { name: "ShieldAlert", color: baseTheme.colors.statusWarning },
  );

  await act(async () => {
    getPill().props.onPress();
  });
  assert.equal(openedPopover, SessionStatsPopover);
});

for (const compact of [false, true]) {
  for (const light of [false, true]) {
    test(`concise jumpboard popover follows raw 360px bounded canvas across theme/layout (compact=${compact}, light=${light})`, async (t) => {
      resetHostStubs();
      setSubscriptionControl({ initialEvent: makeRichSnapshot() });
      setSettingsState(readySettings());

      const openedPanels: Array<{ target: unknown; options: unknown }> = [];
      setWorkspaceLayoutOpen((target, options) => {
        openedPanels.push({ target, options });
      });

      const theme = light
        ? { colors: { ...baseTheme.colors, foreground: "#111111", foregroundMuted: "#555555", surface0: "#ffffff", surface1: "#f4f5f7", surface2: "#e8eaee", border: "#d6d9e0" } }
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
        // Top 2 severity-sorted compact highlights shown (danger > warning), remaining 2 collapsed in popover
        "bash 连续失败 2 次",
        "上下文高水位 80%",
        "还有 2 条洞察提醒 · 展开",
        // 4 orthogonal concise categories in 2x2 tile grid
        "速度与耗时",
        "88.4 tok/s",
        "420ms",
        "上下文与记忆",
        "160.0K / 200.0K",
        "80%",
        "用量与缓存",
        "91%",
        "$0.04",
        "工具与执行",
        "12",
        "总览",
        "时间轴",
        "上下文",
        theme.colors.foreground,
      ]) {
        assert.ok(content.includes(expected), `missing ${expected} in popover`);
      }
      assert.equal(content.includes("并行工具节省 1.7s"), false, "popover must collapse 3rd+ highlights behind expand bar");
      assert.equal(content.includes("仅侧栏完整展示第 4 条重点"), false, "popover must omit verbose detail prose");
      assert.ok(
        content.indexOf("bash 连续失败 2 次") < content.indexOf("上下文高水位 80%"),
        "popover highlights must sort danger ahead of warning",
      );

      // Expanding overflow bar inside popover reveals collapsed items; collapsing hides them again
      await act(async () => {
        findButton(root, "展开其余洞察提醒").props.onPress();
      });
      assert.ok(strings(root).includes("并行工具节省 1.7s"));
      assert.ok(strings(root).includes("缓存命中稳定 91%"));
      await act(async () => {
        findButton(root, "收起其余洞察提醒").props.onPress();
      });
      assert.equal(strings(root).includes("并行工具节省 1.7s"), false);

      const outerStyle = root.root.findAll((node) => String(node.type) === "View")[0]!.props.style;
      assert.equal(outerStyle.width, compact ? undefined : 360);
      assert.equal(outerStyle.flex, 1);
      for (const forbidden of ["backgroundColor", "borderRadius", "borderWidth"]) {
        assert.equal(outerStyle[forbidden], undefined, `outer canvas must omit ${forbidden}`);
      }
      assert.ok(content.includes("ScrollView"), "popover body must render inside ScrollView");

      // Direct jump buttons in footer open side panel and close popover
      await act(async () => {
        findButton(root, "在侧栏打开时间轴").props.onPress();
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

test("side panel overview renders 4 orthogonal expanded categories without eager inspect RPC, respects visibleCategories, and confirms reset", async (t) => {
  resetHostStubs();
  const snap = makeRichSnapshot();
  setSubscriptionControl({ initialEvent: snap });
  setSettingsState(readySettings());

  let refreshes = 0;
  let resets = 0;
  let inspectCalls = 0;
  setRpcHandlers({
    [refreshAgentStatsRpc.name]: async () => {
      refreshes += 1;
      return snap;
    },
    [resetAgentStatsRpc.name]: async () => {
      resets += 1;
      return createEmptySnapshot("a1", "ready");
    },
    [inspectAgentSessionRpc.name]: async () => {
      inspectCalls += 1;
      return makeRichInspection();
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
  assert.equal(inspectCalls, 0, "overview tab must not eagerly call inspect RPC");

  const content = strings(root);
  for (const expected of [
    "速度与耗时",
    "1.7s",
    "上下文与记忆",
    "32.0K",
    "用量与缓存",
    "6.7:1",
    "Cache (last reply)",
    "工具与执行",
    "+128",
    "-34",
    "测试",
    "最近轮次明细",
    "#4",
    "search",
    "系数 1.12×",
  ]) {
    assert.ok(content.includes(expected), `missing ${expected} in overview`);
  }

  // Refresh & two-step reset confirmation
  await act(async () => {
    findButton(root, "刷新会话洞察").props.onPress();
  });
  assert.equal(refreshes, 1);

  await act(async () => {
    findButton(root, "清空本会话实测记录").props.onPress();
  });
  assert.equal(resets, 0);
  await act(async () => {
    findButton(root, "确认清空实测记录").props.onPress();
  });
  assert.equal(resets, 1);

  // Respect visibleCategories=[] and showCounts=false
  const noContextSnap = makeRichSnapshot({
    context: {
      ...makeRichSnapshot().context,
      usedTokens: null,
      maxTokens: null,
      remainingTokens: null,
      percent: null,
    },
  });
  setSubscriptionControl({ initialEvent: noContextSnap });
  setSettingsState(readySettings({ showCounts: false, visibleCategories: [] }));
  await act(async () => {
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

  assert.equal(titles.at(-1), "会话洞察");
  const emptyContent = strings(root);
  assert.ok(emptyContent.includes("未选择显示类别"));
  for (const hidden of ["速度与耗时", "上下文与记忆", "用量与缓存", "工具与执行"]) {
    assert.equal(emptyContent.includes(hidden), false, `expected category ${hidden} to be hidden`);
  }
});

test("already-mounted side panel retargets on repeated identical deep-link clicks and shows warning banner for retired/missing targets", async (t) => {
  resetHostStubs();
  const snap = makeRichSnapshot({
    highlights: [
      {
        id: "hl-tool-streak",
        category: "tools",
        tone: "danger",
        title: "bash 连续失败 2 次",
        detail: "点击定位时间轴动作",
        badge: "2 连败",
        targetTab: "timeline",
        turnKey: "turn:t4",
        turnIndex: 4,
        seqStart: 12,
      },
      {
        id: "hl-retired",
        category: "tools",
        tone: "warning",
        title: "已撤回的旧动作",
        detail: "测试 rewind 后深链降级提示",
        badge: "旧锚点",
        targetTab: "timeline",
        turnKey: "turn:t4",
        turnIndex: 4,
        seqStart: 999,
      },
    ],
  });
  setSubscriptionControl({ initialEvent: snap });
  setSettingsState(readySettings());
  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => makeRichInspection(),
    [getAgentActionDetailRpc.name]: async (rawInput) => {
      const input = rawInput as { actionId: string };
      if (input.actionId === "ep1:10") {
        const base = makeBashActionDetail(false);
        return {
          ...base,
          actionId: "ep1:10",
          preview: {
            ...base.preview,
            body: { text: "USER_MESSAGE_4_DISTINCT_PREVIEW", truncated: false, totalChars: 31 },
          },
        };
      }
      return makeBashActionDetail(false);
    },
  });

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(SessionStatsPopover, popoverProps),
        React.createElement(SessionStatsPanel, panelProps),
      ),
    );
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  // 1st click on highlight in Popover -> mounted Panel switches to Timeline tab & loads bash action detail
  await act(async () => {
    findButton(root, "查看重点：bash 连续失败 2 次").props.onPress();
  });
  assert.ok(strings(root).includes("执行泳道"), "panel must switch to timeline tab on 1st highlight click");

  // User manually switches Panel back to Overview tab
  await act(async () => {
    findButton(root, "切换到总览页签").props.onPress();
  });
  assert.ok(strings(root).includes("最近轮次明细"));

  // 2nd click on the EXACT SAME highlight in Popover -> mounted Panel MUST retarget back to Timeline tab!
  await act(async () => {
    findButton(root, "查看重点：bash 连续失败 2 次").props.onPress();
  });
  assert.ok(strings(root).includes("执行泳道"), "panel must retarget on repeated identical deep-link click");

  // Clicking a highlight pointing to a retired/truncated seqStart (999) shows non-crashing unavailable banner
  await act(async () => {
    findButton(root, "查看重点：已撤回的旧动作").props.onPress();
  });
  assert.ok(
    strings(root).includes("目标动作已被撤回或超出当前加载窗口"),
    "missing/retired deep-link target must show explicit warning banner",
  );
});

test("timeline tab renders auto-collapsed 9-axis swimlane, scrolls ledger on block click, and inspects all 6 action dimensions with full expansion and copy", async (t) => {
  resetHostStubs();
  setSubscriptionControl({ initialEvent: makeRichSnapshot() });
  setSettingsState(readySettings());

  const detailCalls: Array<{ actionId: string; expandFull?: boolean }> = [];
  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => makeRichInspection(),
    [getAgentActionDetailRpc.name]: async (rawInput) => {
      const input = rawInput as { actionId: string; expandFull?: boolean };
      detailCalls.push(input);
      return makeBashActionDetail(Boolean(input.expandFull));
    },
  });

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(React.createElement(SessionStatsPanel, panelProps));
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  // Switch to Timeline tab
  await act(async () => {
    findButton(root, "切换到时间轴页签").props.onPress();
  });

  const timelineText = strings(root);
  for (const expected of [
    "命令执行失败：bash",
    "已自动折叠 4 条空轴",
    "思考",
    "读文件",
    "写文件",
    "命令",
    "系统",
    "运行中", // ongoing edit_file action never fabricates completion duration
  ]) {
    assert.ok(timelineText.includes(expected), `missing ${expected} in timeline tab`);
  }

  // Click swimlane block for #4.2 bash -> scrolls FlatList ledger, spotlights selected block/row, and opens 6-tab Action Inspector
  await act(async () => {
    findButton(root, "时间轴块 #4.2 bash").props.onPress();
  });
  assert.ok(getScrollCalls().length >= 1, "clicking swimlane block must scroll FlatList to corresponding action row");
  assert.equal(detailCalls.length, 1);
  assert.equal(detailCalls[0]!.actionId, "ep1:12");

  const selectedSwimBlock = findButton(root, "时间轴块 #4.2 bash");
  const unselectedSwimBlock = findButton(root, "时间轴块 #1.1 read_file");
  assert.equal(selectedSwimBlock.props.style.height, 12, "selected single-row swimlane block stays within its 18px adaptive lane");
  assert.equal(selectedSwimBlock.props.style.borderWidth, 1.5, "selected swimlane block renders high-contrast foreground frame");
  assert.equal(unselectedSwimBlock.props.style.opacity, 0.28, "unselected swimlane blocks dim during spotlight");

  const selectedLedgerRow = findButton(root, "动作行 #4.2 bash");
  const unselectedLedgerRow = findButton(root, "动作行 #1.1 read_file");
  assert.equal(selectedLedgerRow.props.style.borderLeftWidth, 4, "selected ledger row renders 4px left accent bar");
  assert.equal(unselectedLedgerRow.props.style.opacity, 0.62, "unselected ledger rows dim while an action is inspected");
  assert.ok(strings(root).includes("当前选中"), "selected ledger row displays explicit 当前选中 badge");

  // Dimension 1: 概述 (default active inspector tab)
  assert.ok(strings(root).includes("Command exited with code 1"));

  // Dimension 2: 预览 (with truncated indicator & full expansion)
  await act(async () => {
    findButton(root, "动作详情页签：预览").props.onPress();
  });
  assert.ok(strings(root).includes("TRUNCATED_SHELL_PREVIEW"));
  await act(async () => {
    findButton(root, "加载完整动作内容").props.onPress();
  });
  assert.equal(detailCalls.at(-1)?.expandFull, true);
  assert.ok(strings(root).includes("FULL_EXPANDED_SHELL_OUTPUT_LINE"));

  // Copy button copies active inspector text
  await act(async () => {
    findButton(root, "复制动作详情内容").props.onPress();
  });
  assert.ok(getCopiedTexts().some((txt) => txt.includes("FULL_EXPANDED_SHELL_OUTPUT_LINE")));

  // Dimension 3: 参数
  await act(async () => {
    findButton(root, "动作详情页签：参数").props.onPress();
  });
  assert.ok(strings(root).includes("timeoutMs"));

  // Dimension 4: 结果
  await act(async () => {
    findButton(root, "动作详情页签：结果").props.onPress();
  });
  assert.ok(strings(root).includes("FULL_RESULT_STACK_TRACE_FROM_NODE_TEST"));

  // Dimension 5: 原始内容
  await act(async () => {
    findButton(root, "动作详情页签：原始内容").props.onPress();
  });
  assert.ok(strings(root).includes('{\\"seq\\":12,\\"full\\":true}'));

  // Dimension 6: 计时
  await act(async () => {
    findButton(root, "动作详情页签：计时").props.onPress();
  });
  assert.ok(strings(root).includes("seq 12..13"));
  assert.ok(strings(root).includes("3.2s"));

  // Cross-tab jump from Timeline Inspector to Context tab pinned at this action
  await act(async () => {
    findButton(root, "在上下文查看此步").props.onPress();
  });
  assert.ok(strings(root).includes("组成类别及比例"), "must switch to Context tab pinned at selected action");
});

test("context tab renders 7-category composition, Total/Delta step & turn timeline, historical pinning without retroactive baseline, change reasons, and Grouped/DNA browser", async (t) => {
  resetHostStubs();
  setSubscriptionControl({ initialEvent: makeRichSnapshot() });
  setSettingsState(readySettings());

  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => makeRichInspection(),
    [getAgentActionDetailRpc.name]: async (rawInput) => {
      const input = rawInput as { actionId: string };
      if (input.actionId === "ep1:10") {
        const base = makeBashActionDetail(false);
        return {
          ...base,
          actionId: "ep1:10",
          preview: {
            ...base.preview,
            body: { text: "USER_MESSAGE_4_DISTINCT_PREVIEW", truncated: false, totalChars: 31 },
          },
        };
      }
      return makeBashActionDetail(false);
    },
  });

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(React.createElement(SessionStatsPanel, panelProps));
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  await act(async () => {
    findButton(root, "切换到上下文页签").props.onPress();
  });

  const initialText = strings(root);
  for (const expected of [
    "单次工具结果注入 4.20K Token",
    "组成类别及比例",
    "系统与工具基座",
    "15.0K",
    "工具返回结果",
    "4.20K",
    "浏览与组成",
    "变化与压缩",
    "缓存与基座",
  ]) {
    assert.ok(initialText.includes(expected), `missing ${expected} in context tab browse subview`);
  }

  // Sub-view 2: 变化与压缩 houses change reasons
  await act(async () => {
    findButton(root, "上下文子视图：变化与压缩").props.onPress();
  });
  const changesText = strings(root);
  for (const expected of ["变化原因", "上下文自动压缩", "未上报后置窗口锚点", "加载技能规范 SKILL.md"]) {
    assert.ok(changesText.includes(expected), `missing ${expected} in context changes subview`);
  }

  // Sub-view 3: 缓存与基座 houses observed tools / baseline catalog
  await act(async () => {
    findButton(root, "上下文子视图：缓存与基座").props.onPress();
  });
  assert.ok(strings(root).includes("MCP: codegraph"), "missing MCP: codegraph in context diagnostics subview");

  // Return to browse sub-view
  await act(async () => {
    findButton(root, "上下文子视图：浏览与组成").props.onPress();
  });

  // Switch Context Timeline to Step granularity + Delta mode, then pin historical Step S1 (before compaction!)
  await act(async () => {
    findButton(root, "上下文粒度：按步").props.onPress();
  });
  await act(async () => {
    findButton(root, "上下文趋势：净变化").props.onPress();
  });
  await act(async () => {
    findButton(root, "上下文时间线节点 S1").props.onPress();
  });

  const pinnedText = strings(root);
  assert.ok(pinnedText.includes("正在回溯动作 #1"), "must show historical pin banner for S1");
  assert.ok(pinnedText.includes("读取契约 spec.md"), "pre-compaction item must be active when pinned at S1");
  assert.ok(pinnedText.includes("新增"), "delta mode browser must tag newly added items");
  assert.equal(
    pinnedText.includes("15.0K"),
    false,
    "historical step S1 must NOT retroactively fabricate latest 15.0K baseline",
  );

  // Return to latest context snapshot and switch back to Total mode -> restores 15.0K baseline composition
  await act(async () => {
    findButton(root, "回到最新上下文状态").props.onPress();
  });
  await act(async () => {
    findButton(root, "上下文浏览器口径：全集").props.onPress();
  });
  assert.ok(strings(root).includes("15.0K"));

  // Switch Context Browser to DNA reverse-chronological flat view & toggle archived items
  await act(async () => {
    findButton(root, "上下文浏览器视图：DNA 平铺").props.onPress();
  });
  assert.ok(strings(root).includes("bash 返回结果"));

  await act(async () => {
    findButton(root, "切换显示估算已压缩归档").props.onPress();
  });
  assert.ok(strings(root).includes("读取契约 spec.md"), "enabling archived toggle reveals estimated compacted items");

  // Click an item in Context Browser to inspect its detail via action-detail RPC in the fixed bottom-docked pane
  await act(async () => {
    findButton(root, "上下文条目：bash 返回结果").props.onPress();
  });
  assert.ok(strings(root).includes("TRUNCATED_SHELL_PREVIEW"));

  // Verify the inspector is docked in a fixed bottom sibling pane OUTSIDE the main upper Context ScrollView,
  // switches items in place with distinct payload replacement, clears on non-item compaction event click, and closes cleanly!
  const topScrollViews = root.root.findAll((n) => String(n.type) === "ScrollView");
  const mainContextScroll = topScrollViews.find(
    (sv) => sv.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch.includes("上下文浏览器"))).length > 0,
  )!;
  assert.ok(strings(root).includes("TRUNCATED_SHELL_PREVIEW"), "root must display docked bash preview");
  assert.equal(
    mainContextScroll.findAll(
      (c) => c.children.some((ch) => typeof ch === "string" && ch.includes("TRUNCATED_SHELL_PREVIEW")),
    ).length,
    0,
    "Context Browser inspector MUST be docked outside the main scrollable list (substring check)",
  );

  // Switch directly to another Context Browser item (`ep1:10`) -> replaces old bash preview in place,
  // displays high-contrast "当前选中" badge + 4px left accent bar, dims unselected items & DNA segments,
  // and scrolls main ScrollView to target item when jumping via DNA ribbon or Context highlight!
  await act(async () => {
    findButton(root, "上下文条目：用户消息 #4").props.onPress();
  });
  assert.ok(strings(root).includes("USER_MESSAGE_4_DISTINCT_PREVIEW"), "switching browser items loads new item payload in fixed bottom dock");
  assert.ok(strings(root).includes("当前选中"), "selected Context Browser item must display explicit 当前选中 badge");
  assert.equal(strings(root).includes("TRUNCATED_SHELL_PREVIEW"), false, "old item payload must be replaced");

  const selectedContextCard = findButton(root, "上下文条目：用户消息 #4");
  assert.equal(selectedContextCard.props.style.borderLeftWidth, 4);
  assert.equal(selectedContextCard.props.style.opacity, 1);
  const unselectedContextCard = findButton(root, "上下文条目：bash 返回结果");
  assert.equal(unselectedContextCard.props.style.opacity, 0.62, "unselected Context Browser cards dim while an item is selected");

  const selectedDnaSeg = findButton(root, "DNA 片段：用户消息 #4");
  const unselectedDnaSeg = findButton(root, "DNA 片段：bash 返回结果");
  assert.equal(selectedDnaSeg.props.style.height, 16);
  assert.equal(selectedDnaSeg.props.style.borderWidth, 2);
  assert.equal(unselectedDnaSeg.props.style.opacity, 0.28, "unselected DNA segments dim to highlight active slice");

  // Simulate distinct layout offsets in DNA mode (browserSection=400, dnaBody=84, dnaItemsWrap=26, bashItem=130 -> y=400+84+26+130-56=584)
  for (const viewNode of root.root.findAll((n) => String(n.type) === "View" && typeof n.props.onLayout === "function")) {
    const hasSectionTitle =
      viewNode.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "上下文浏览器")).length > 0;
    const hasDnaRibbon =
      viewNode.findAll((c) => String(c.type) === "Pressable" && String(c.props.accessibilityLabel ?? "").startsWith("DNA 片段：")).length > 0;
    const cardButtons = viewNode.findAll(
      (c) => String(c.type) === "Pressable" && String(c.props.accessibilityLabel ?? "").startsWith("上下文条目："),
    );
    let y = 0;
    if (hasSectionTitle) y = 400;
    else if (hasDnaRibbon) y = 84;
    else if (cardButtons.length > 1) y = 26;
    else if (cardButtons[0]?.props.accessibilityLabel === "上下文条目：bash 返回结果") y = 130;
    else y = 12;
    await act(async () => {
      viewNode.props.onLayout({ nativeEvent: { layout: { x: 0, y, width: 360, height: 60 } } });
    });
  }
  const scrollCountBeforeDna = getScrollCalls().length;
  await act(async () => {
    unselectedDnaSeg.props.onPress();
  });
  const newScrolls = getScrollCalls().slice(scrollCountBeforeDna) as Array<{ kind?: string; y?: number }>;
  assert.ok(
    newScrolls.some((s) => s.kind === "scrollView" && s.y === 584),
    `clicking a DNA segment must scroll main ScrollView to exact DNA coordinate 584, got ${JSON.stringify(newScrolls)}`,
  );
  await act(async () => {
    findButton(root, "收起动作详情").props.onPress();
  });

  // Re-open item, then click a compaction event without a browser item (`itemId: null`) -> clears unrelated docked detail
  // while rendering the inverted "当前选中" badge on the selected Change Reason row itself!
  const inspWithNullCompItem = makeRichInspection();
  inspWithNullCompItem.context.events[0]!.itemId = null;
  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => inspWithNullCompItem,
    [getAgentActionDetailRpc.name]: async () => makeBashActionDetail(false),
  });
  await act(async () => {
    findButton(root, "刷新会话洞察").props.onPress();
  });
  await act(async () => {
    findButton(root, "上下文条目：bash 返回结果").props.onPress();
  });
  assert.ok(strings(root).includes("TRUNCATED_SHELL_PREVIEW"));
  await act(async () => {
    findButton(root, "上下文子视图：变化与压缩").props.onPress();
  });
  await act(async () => {
    findButton(root, "变化事件：上下文自动压缩").props.onPress();
  });
  assert.equal(
    strings(root).includes("TRUNCATED_SHELL_PREVIEW"),
    false,
    "navigating to a compaction event without a browser item must clear stale docked inspector",
  );
  const selectedCompactionEventRow = findButton(root, "变化事件：上下文自动压缩");
  assert.equal(selectedCompactionEventRow.props.accessibilityState?.selected, true);
  assert.ok(
    selectedCompactionEventRow.findAll((c) => c.children.includes("当前选中")).length > 0,
    "selected Change Reason row must render its own inverted 当前选中 badge even when no browser card is selected",
  );
  // Clicking the already-selected Change Reason row again toggles selection off!
  await act(async () => {
    findButton(root, "变化事件：上下文自动压缩").props.onPress();
  });
  assert.equal(
    findButton(root, "变化事件：上下文自动压缩").props.accessibilityState?.selected,
    false,
    "clicking an already-selected Change Reason row again must deselect it",
  );
  await act(async () => {
    findButton(root, "上下文子视图：浏览与组成").props.onPress();
  });
  await act(async () => {
    findButton(root, "上下文条目：bash 返回结果").props.onPress();
  });
  assert.ok(strings(root).includes("TRUNCATED_SHELL_PREVIEW"));
  await act(async () => {
    findButton(root, "收起动作详情").props.onPress();
  });
  assert.equal(strings(root).includes("TRUNCATED_SHELL_PREVIEW"), false);
});

test("turn-level context jump pins target turn, running-to-completed action updates detail cache, and 160K ceiling hides expand button", async (t) => {
  resetHostStubs();
  const snapWithTurn1 = makeRichSnapshot({
    recentTurns: [
      {
        turnKey: "turn:t1",
        turnIndex: 1,
        outcome: "completed",
        model: "gemini-4-neon",
        startedAt: 100,
        endedAt: 900,
        wallMs: 800,
        modelMs: 500,
        toolWallMs: 300,
        permissionMs: 0,
        ttftMs: 200,
        tps: 70,
        tpsSource: "exact",
        steps: 2,
        toolCount: 1,
        toolFailedCount: 0,
        outputTokens: 220,
        cacheHitPercent: 85,
        costUsd: 0.008,
        contextUsedTokens: null,
        source: "fused",
      },
      ...makeRichSnapshot().recentTurns,
    ],
  });
  const listeners = new Set<(event: AgentStatsSnapshot) => void>();
  setSubscriptionControl({ initialEvent: snapWithTurn1, listeners });
  setSettingsState(readySettings());

  let currentInspection = makeRichInspection();
  let editCompleted = false;
  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => currentInspection,
    [getAgentActionDetailRpc.name]: async (rawInput) => {
      const input = rawInput as { actionId: string; seqEnd: number; expandFull?: boolean };
      if (input.actionId === "ep1:14") {
        const base = makeBashActionDetail(Boolean(input.expandFull));
        return {
          ...base,
          actionId: "ep1:14",
          expanded: Boolean(input.expandFull),
          overview: {
            ...base.overview,
            axis: "write",
            name: "edit_file",
            status: editCompleted ? "completed" : "running",
            summary: editCompleted ? "FINISHED_EDIT_SUMMARY" : "RUNNING_EDIT_SUMMARY",
          },
          preview: {
            ...base.preview,
            body: {
              text: editCompleted ? "COMPLETED_EDIT_DIFF" : "RUNNING_EDIT_DIFF",
              truncated: true,
              totalChars: 200_000,
            },
          },
        };
      }
      return makeBashActionDetail(Boolean(input.expandFull));
    },
  });

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(React.createElement(SessionStatsPanel, panelProps));
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  // 1. Clicking "在上下文查看第 1 轮" from Overview Recent Turns jumps to Context tab AND pins Turn #1 (`actionOrder: 2`)!
  await act(async () => {
    findButton(root, "在上下文查看第 1 轮").props.onPress();
  });
  assert.ok(strings(root).includes("正在回溯动作 #2"), "must pin Context tab to historical Turn #1");

  // 2. Switch to Timeline tab, inspect running `edit_file` (`ep1:14`), then complete `ep1:14` (`seqEnd: 15`) -> open detail refreshes!
  await act(async () => {
    findButton(root, "切换到时间轴页签").props.onPress();
  });
  await act(async () => {
    findButton(root, "时间轴块 #4.3 edit_file").props.onPress();
  });
  assert.ok(strings(root).includes("RUNNING_EDIT_SUMMARY"));

  editCompleted = true;
  const completedInspection = makeRichInspection();
  completedInspection.revision = "rev-2";
  const editNode = completedInspection.timeline.actions.find((a) => a.actionId === "ep1:14")!;
  editNode.status = "completed";
  editNode.seqEnd = 15;
  editNode.durationMs = 1100;
  editNode.endedAt = 1_206_100;
  currentInspection = completedInspection;

  await act(async () => {
    for (const l of listeners) l(makeRichSnapshot({ updatedAt: 9999 }));
  });
  assert.ok(strings(root).includes("FINISHED_EDIT_SUMMARY"), "completed open action must invalidate running detail cache");

  // 3. When expanded payload still hits the 160K ceiling (`expanded: true, truncated: true`), hide no-op expand button
  await act(async () => {
    findButton(root, "动作详情页签：预览").props.onPress();
  });
  await act(async () => {
    findButton(root, "加载完整动作内容").props.onPress();
  });
  assert.ok(strings(root).includes("已达单步展开安全上限"));
  const remainingExpandButtons = root.root.findAll(
    (node) => String(node.type) === "Pressable" && node.props.accessibilityLabel === "加载完整动作内容",
  );
  assert.equal(remainingExpandButtons.length, 0, "must replace expand button with ceiling notice once expanded=true");
});

test("parallel tool seqStart selects exact starting action, newly appended highlight retries after fresh inspection, and step-level context jump syncs step brief", async (t) => {
  resetHostStubs();
  const listeners = new Set<(event: AgentStatsSnapshot) => void>();
  const initialSnap = makeRichSnapshot({ highlights: [] });
  setSubscriptionControl({ initialEvent: initialSnap, listeners });
  setSettingsState(readySettings());

  // Parallel tools: `parallel_outer` spans `[10, 15]` while `parallel_failed` starts at `12` (`[12, 13]`)
  const baseInsp = makeRichInspection();
  baseInsp.timeline.actions = [
    {
      ...baseInsp.timeline.actions[0]!,
      actionId: "ep1:10",
      actionOrder: 1,
      turnKey: "turn:t4",
      turnIndex: 4,
      turnActionIndex: 1,
      axis: "read",
      name: "parallel_outer",
      seqStart: 10,
      seqEnd: 15,
      callId: "c-outer",
    },
    {
      ...baseInsp.timeline.actions[3]!,
      actionId: "ep1:12",
      actionOrder: 2,
      turnKey: "turn:t4",
      turnIndex: 4,
      turnActionIndex: 2,
      axis: "shell",
      name: "parallel_failed",
      seqStart: 12,
      seqEnd: 13,
      callId: "c-inner-fail",
    },
  ];

  let liveInsp = baseInsp;
  const requestedDetailIds: string[] = [];
  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => liveInsp,
    [getAgentActionDetailRpc.name]: async (rawInput) => {
      const input = rawInput as { actionId: string };
      requestedDetailIds.push(input.actionId);
      return {
        ...makeBashActionDetail(false),
        actionId: input.actionId,
        overview: {
          ...makeBashActionDetail(false).overview,
          name: input.actionId === "ep1:12" ? "parallel_failed" : input.actionId === "ep1:20" ? "newly_appended_fail" : "parallel_outer",
        },
      };
    },
  });

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(React.createElement(SessionStatsPanel, panelProps));
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  // 1. Visit Timeline once so `rev-1` is cached in `SessionStatsPanel`
  await act(async () => {
    findButton(root, "切换到时间轴页签").props.onPress();
  });

  // 2. Switch back to Overview; emit a highlight with `seqStart: 12` (overlapping `parallel_outer` [10..15]!)
  await act(async () => {
    findButton(root, "切换到总览页签").props.onPress();
  });
  await act(async () => {
    for (const l of listeners) {
      l(
        makeRichSnapshot({
          updatedAt: 7000,
          highlights: [
            {
              id: "hl-parallel-fail",
              category: "tools",
              tone: "danger",
              title: "并行内层命令失败",
              detail: "应精确命中 seqStart=12 而非外层 [10,15]",
              badge: "exit 1",
              targetTab: "timeline",
              turnKey: "turn:t4",
              turnIndex: 4,
              seqStart: 12,
            },
          ],
        }),
      );
    }
  });
  await act(async () => {
    findButton(root, "查看重点：并行内层命令失败").props.onPress();
  });
  assert.equal(requestedDetailIds.at(-1), "ep1:12", "must select exact seqStart=12 action, not overlapping [10,15] action");

  // 3. Cross-tab step jump from `#4.2` (`ep1:12` is already selected from step 2) to Context tab switches to step granularity & syncs Step Brief!
  const fullInsp = makeRichInspection();
  liveInsp = fullInsp;
  await act(async () => {
    for (const l of listeners) l(makeRichSnapshot({ updatedAt: 7500 }));
  });
  // Clicking already-selected swimlane block toggles selection off; clicking again re-selects it cleanly!
  await act(async () => {
    findButton(root, "时间轴块 #4.2 bash").props.onPress();
  });
  assert.equal(
    findButton(root, "时间轴块 #4.2 bash").props.accessibilityState?.selected,
    false,
    "clicking an already-selected timeline swimlane block must toggle selection off",
  );
  await act(async () => {
    findButton(root, "时间轴块 #4.2 bash").props.onPress();
  });
  await act(async () => {
    findButton(root, "在上下文查看此步").props.onPress();
  });
  assert.ok(strings(root).includes("节点 S4（第 4 轮 · 动作 #4）"), "step jump must switch Context timeline to exact step S4 brief");

  // 4. Switch to Overview, append a brand-new action `ep1:20` (`same snapshotToken`, newer `revision`), and click its highlight:
  //    must wait for fresh inspection and select `ep1:20` without flashing the unavailable warning banner!
  await act(async () => {
    findButton(root, "切换到总览页签").props.onPress();
  });
  const appendedInsp = makeRichInspection();
  appendedInsp.revision = "rev-appended-20";
  appendedInsp.timeline.actions.push({
    ...appendedInsp.timeline.actions[3]!,
    actionId: "ep1:20",
    actionOrder: 6,
    turnActionIndex: 4,
    name: "newly_appended_fail",
    seqStart: 20,
    seqEnd: 21,
    callId: "c-new-20",
  });
  liveInsp = appendedInsp;

  await act(async () => {
    for (const l of listeners) {
      l(
        makeRichSnapshot({
          updatedAt: 12_000,
          highlights: [
            {
              id: "hl-new-20",
              category: "tools",
              tone: "danger",
              title: "新追加命令失败",
              detail: "刚产生的 seq 20 失败",
              badge: "exit 1",
              targetTab: "timeline",
              turnKey: "turn:t4",
              turnIndex: 4,
              seqStart: 20,
            },
          ],
        }),
      );
    }
  });
  await act(async () => {
    findButton(root, "查看重点：新追加命令失败").props.onPress();
  });
  assert.equal(requestedDetailIds.at(-1), "ep1:20", "deep link must retry against newly fetched revision and select ep1:20");
  assert.equal(
    strings(root).includes("目标动作已被撤回或超出当前加载窗口"),
    false,
    "must not show false unavailable banner for newly appended action",
  );

  // 5. Calibration update changing `estimatedTokens` on currently open action `ep1:20` invalidates detail cache & reloads detail!
  const beforeCalCount = requestedDetailIds.length;
  const calibratedInsp = makeRichInspection();
  calibratedInsp.revision = "rev-calibrated-20";
  calibratedInsp.timeline.actions.push({
    ...calibratedInsp.timeline.actions[3]!,
    actionId: "ep1:20",
    actionOrder: 6,
    turnActionIndex: 4,
    name: "newly_appended_fail",
    seqStart: 20,
    seqEnd: 21,
    callId: "c-new-20",
    estimatedTokens: 9999, // calibrated token estimate changed without changing span/status/duration/summary!
  });
  liveInsp = calibratedInsp;
  await act(async () => {
    for (const l of listeners) l(makeRichSnapshot({ updatedAt: 13_000 }));
  });
  assert.equal(requestedDetailIds.length, beforeCalCount + 1, "calibrated estimatedTokens change must reload open action detail");

  // 6. Switch to Overview, rewind removes `ep1:20` (`rev-rewound-no-20`), and click stale highlight for `seqStart: 20`:
  //    must NOT prematurely consume against retained `calibratedInsp`; once `rev-rewound-no-20` settles, shows retired warning!
  await act(async () => {
    findButton(root, "切换到总览页签").props.onPress();
  });
  const rewoundInsp = makeRichInspection();
  rewoundInsp.revision = "rev-rewound-no-20";
  liveInsp = rewoundInsp;
  await act(async () => {
    for (const l of listeners) {
      l(
        makeRichSnapshot({
          updatedAt: 14_000,
          highlights: [
            {
              id: "hl-stale-rewound-20",
              category: "tools",
              tone: "warning",
              title: "已撤回动作跳转",
              detail: "已被撤回的 seq 20",
              badge: "rewound",
              targetTab: "timeline",
              turnKey: "turn:t4",
              turnIndex: 4,
              seqStart: 20,
            },
          ],
        }),
      );
    }
  });
  await act(async () => {
    findButton(root, "查看重点：已撤回动作跳转").props.onPress();
  });
  assert.ok(
    strings(root).includes("目标动作已被撤回或超出当前加载窗口"),
    "stale hit in retained inspection must wait for pending rewind refresh and then show retired banner",
  );

  // 7. Jump to current final step (`#4.2`, `actionOrder: 4 === maxActionOrder` in `stepPoints`) on ContextTab,
  //    then append a new step `S5` (`actionOrder: 6`): Context browser & 3-line brief stay synchronized on `S4`!
  const fourStepInsp = makeRichInspection();
  fourStepInsp.revision = "rev-four-step";
  // Align maxActionOrder to 4 so `actionOrder: 4` is the current final step
  fourStepInsp.timeline.actions = fourStepInsp.timeline.actions.slice(0, 4);
  fourStepInsp.context.items = fourStepInsp.context.items.filter((item) => item.actionOrder <= 4);
  liveInsp = fourStepInsp;
  await act(async () => {
    for (const l of listeners) l(makeRichSnapshot({ updatedAt: 15_000 }));
  });
  await act(async () => {
    findButton(root, "时间轴块 #4.2 bash").props.onPress();
  });
  await act(async () => {
    findButton(root, "在上下文查看此步").props.onPress();
  });
  assert.ok(strings(root).includes("节点 S4（第 4 轮 · 动作 #4）"));

  // Append step 5 (`actionOrder: 5`) -> both brief (`节点 S4`) and historical pin banner (`截止动作 #4`) stay locked together!
  const fiveStepInsp = makeRichInspection();
  fiveStepInsp.revision = "rev-five-step";
  fiveStepInsp.context.items = fiveStepInsp.context.items.map((it) =>
    it.itemId === "item-edit-in" ? { ...it, title: "新追加第5步编辑项_STEP5_SENTINEL" } : it,
  );
  liveInsp = fiveStepInsp;
  await act(async () => {
    for (const l of listeners) l(makeRichSnapshot({ updatedAt: 16_000 }));
  });
  assert.ok(strings(root).includes("节点 S4（第 4 轮 · 动作 #4）"), "brief must remain on explicitly selected S4");
  assert.equal(
    strings(root).includes("新追加第5步编辑项_STEP5_SENTINEL"),
    false,
    "pinned browser snapshot must remain synchronized on S4 instead of advancing ahead of brief",
  );
  assert.ok(strings(root).includes("回到最新"), "historical banner appears once a newer step arrives after pinned S4");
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

  assert.equal(getSubscriptionCalls().length, 2);

  await act(async () => {
    findButton(root, "重新连接会话洞察").props.onPress();
  });
  const callsAfterPopoverRetry = getSubscriptionCalls();
  assert.equal(callsAfterPopoverRetry.length, 4);
  assert.deepEqual(callsAfterPopoverRetry[2]!.input, { agentId: "a1", nonce: 1 });
  assert.deepEqual(callsAfterPopoverRetry[3]!.input, { agentId: "a1", nonce: 1 });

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

  assert.equal(root.toJSON(), null);
  assert.equal(getSubscriptionCalls().length, 0);

  setSettingsState(readySettings({ showLiveFooter: true }));
  await act(async () => {
    root.update(React.createElement(SessionStatsChatFooter, footerProps));
  });
  assert.equal(getSubscriptionCalls().length, 1);
  assert.equal(root.toJSON(), null);

  const streaming = makeRichSnapshot({
    livePhase: { kind: "streaming", label: "输出中", detail: null, startedAt: Date.now(), elapsedMs: 800 },
    speed: {
      ...makeRichSnapshot().speed,
      liveTps: 84.6,
      liveTpsByWindow: { w1: 90, w3: 84.6, w5: 78 },
    },
  });
  await act(async () => {
    for (const l of listeners) l(streaming);
  });
  assert.ok(strings(root).includes("输出中"));
  assert.ok(strings(root).includes("84.6 t/s"));
  assert.equal(root.root.findAll((n) => String(n.type) === "Pressable").length, 0);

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

  const unnamedToolSnap = makeRichSnapshot({
    livePhase: { kind: "tool", label: "执行工具", detail: null, startedAt: Date.now(), elapsedMs: 1200 },
  });
  await act(async () => {
    for (const l of listeners) l(unnamedToolSnap);
  });
  assert.ok(strings(root).includes("执行工具"));
  assert.ok(strings(root).includes("1.2s"));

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

  setSettingsState(readySettings({ showLiveFooter: false }));
  await act(async () => {
    footerOnly.update(React.createElement(SessionStatsChatFooter, footerProps));
  });
  assert.equal(footerOnly.toJSON(), null);
  assert.equal(getSubscriptionCalls().length, 0);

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

  resetHostStubs();
  const liveListeners = new Set<(event: AgentStatsSnapshot) => void>();
  const liveCalls: Array<{ name: string; input: unknown }> = [];
  const streamingA = makeRichSnapshot({
    livePhase: { kind: "streaming", label: "输出中", detail: null, startedAt: Date.now(), elapsedMs: 900 },
    speed: {
      ...makeRichSnapshot().speed,
      liveTps: 84.6,
      liveTpsByWindow: { w1: 90, w3: 84.6, w5: 78 },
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

  const streamingB = makeRichSnapshot({
    livePhase: { kind: "streaming", label: "输出中", detail: null, startedAt: Date.now(), elapsedMs: 300 },
    speed: {
      ...makeRichSnapshot().speed,
      liveTps: 62.4,
      liveTpsByWindow: { w1: 65, w3: 62.4, w5: 60 },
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

test("selection spotlight and jump scrolling handle zero-offset grouped layout, 62px step timeline stride, mounted-tab repeated deep links, search auto-clear, turn filter scoping, and settle timer cancellation", async (t) => {
  resetHostStubs();
  const listeners = new Set<(event: AgentStatsSnapshot) => void>();
  const snap = makeRichSnapshot({
    highlights: [
      {
        id: "hl-repeat-timeline",
        category: "tools",
        tone: "danger",
        title: "重复定位命令失败",
        detail: "点击定位时间轴 bash",
        badge: "exit 1",
        targetTab: "timeline",
        turnKey: "turn:t4",
        turnIndex: 4,
        seqStart: 12,
      },
      {
        id: "hl-repeat-context",
        category: "context",
        tone: "warning",
        title: "重复定位上下文大输出",
        detail: "点击定位上下文 bash 返回结果",
        badge: "4.2K",
        targetTab: "context",
        turnKey: "turn:t4",
        turnIndex: 4,
        seqStart: 12,
      },
    ],
  });
  setSubscriptionControl({ initialEvent: snap, listeners });
  setSettingsState(readySettings());

  // Build an inspection with 125 step points to verify the exact 62px stride (index 120 -> 120 * 62 - 96 = 7344)
  let currentInsp = makeRichInspection();
  const baseStep = currentInsp.context.stepPoints[0]!;
  const manyStepPoints = Array.from({ length: 125 }, (_, idx) => {
    const order = idx + 1;
    return {
      ...baseStep,
      pointId: `step:${order}`,
      label: `S${order}`,
      turnKey: order <= 2 ? "turn:t1" : "turn:t4",
      turnIndex: order <= 2 ? 1 : 4,
      actionOrder: order,
    };
  });
  currentInsp.context.stepPoints = manyStepPoints;
  currentInsp.context.turnPoints = [
    {
      ...currentInsp.context.turnPoints[0]!,
      pointId: "turn:turn:t1",
      label: "#1",
      turnKey: "turn:t1",
      turnIndex: 1,
      actionOrder: 2,
    },
    {
      ...currentInsp.context.turnPoints.at(-1)!,
      pointId: "turn:turn:t4",
      label: "#4",
      turnKey: "turn:t4",
      turnIndex: 4,
      actionOrder: 125,
    },
  ];
  // Put bash action & item at actionOrder 121 (index 120 in stepPoints!) and trailing edit_file at 125
  const bashAct = currentInsp.timeline.actions.find((a) => a.actionId === "ep1:12")!;
  bashAct.actionOrder = 121;
  const trailingEditAct = currentInsp.timeline.actions.find((a) => a.actionId === "ep1:14")!;
  trailingEditAct.actionOrder = 125;
  const bashItem = currentInsp.context.items.find((it) => it.actionId === "ep1:12")!;
  bashItem.actionOrder = 121;
  // Ensure a Change Reason event explicitly points to bashItem at actionOrder 121
  currentInsp.context.events.push({
    eventId: "ev-heavy-bash",
    kind: "heavy_output",
    turnKey: "turn:t4",
    turnIndex: 4,
    actionOrder: 121,
    actionId: "ep1:12",
    itemId: bashItem.itemId,
    timestamp: 1_204_900,
    title: "bash 大体积返回",
    source: "tool_output · bash",
    deltaTokens: 4200,
    estimated: true,
  });

  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => currentInsp,
    [getAgentActionDetailRpc.name]: async () => makeBashActionDetail(false),
  });

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(SessionStatsPopover, popoverProps),
        React.createElement(SessionStatsPanel, panelProps),
      ),
    );
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  // 1. Jump from Popover into Timeline tab; measure header height (>0 warm state) and narrow swimlane viewport (100px < trackWidth)
  await act(async () => {
    findButton(root, "查看重点：重复定位命令失败").props.onPress();
  });
  for (const viewNode of root.root.findAll((n) => String(n.type) === "View" && typeof n.props.onLayout === "function")) {
    const hasSwimlaneHeader =
      viewNode.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "执行泳道")).length > 0;
    await act(async () => {
      viewNode.props.onLayout({
        nativeEvent: { layout: { x: 0, y: 0, width: hasSwimlaneHeader ? 360 : 100, height: hasSwimlaneHeader ? 260 : 120 } },
      });
    });
  }

  // Repeat the EXACT SAME Popover highlight click WITHOUT leaving the already-mounted Timeline tab:
  // MUST re-trigger BOTH FlatList vertical scroll AND horizontal swimlane scroll!
  const beforeRepeatTimeline = getScrollCalls().length;
  await act(async () => {
    findButton(root, "查看重点：重复定位命令失败").props.onPress();
  });
  const repeatTimelineScrolls = getScrollCalls().slice(beforeRepeatTimeline) as Array<{
    kind?: string;
    x?: number;
    index?: number;
  }>;
  assert.ok(
    repeatTimelineScrolls.some((s) => typeof s.index === "number"),
    `repeated deep link on mounted Timeline tab must recenter vertical FlatList, got ${JSON.stringify(repeatTimelineScrolls)}`,
  );
  assert.ok(
    repeatTimelineScrolls.some((s) => s.kind === "scrollView" && typeof s.x === "number" && s.x > 0),
    `repeated deep link on mounted Timeline tab must recenter horizontal swimlane, got ${JSON.stringify(repeatTimelineScrolls)}`,
  );

  // Immediately close inspector BEFORE 90ms settle timer elapses -> timer must be cancelled (no late scroll)!
  await act(async () => {
    findButton(root, "收起动作详情").props.onPress();
  });
  const countAfterTimelineClose = getScrollCalls().length;
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(
    getScrollCalls().length,
    countAfterTimelineClose,
    "closing Timeline inspector within 90ms settle window must cancel pending settle scroll",
  );

  // Warm inspection refresh after previous warm jump must NOT unexpectedly recenter old coldMountTargetIdRef!
  const refreshedInsp = { ...currentInsp, revision: "rev-warm-refresh" };
  currentInsp = refreshedInsp;
  const countBeforeRefresh = getScrollCalls().length;
  await act(async () => {
    for (const l of listeners) l({ ...snap, updatedAt: 55_000 });
  });
  assert.equal(
    getScrollCalls().length,
    countBeforeRefresh,
    "warm Timeline jump must not arm coldMountTargetIdRef to fire on subsequent inspection refresh",
  );

  // 2. Select an action in Turn #1, then filter to Turn #4 -> visible Turn #4 blocks and rows must NOT stay dimmed!
  //    Also verify filtering to the SAME turn (#4) within 90ms after locating #4.2 cancels pre-filter settle indices!
  await act(async () => {
    findButton(root, "时间轴块 #4.2 bash").props.onPress();
  });
  await act(async () => {
    findButton(root, "筛选轮次：第 4 轮").props.onPress();
  });
  const countAfterSameTurnFilter = getScrollCalls().length;
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(
    getScrollCalls().length,
    countAfterSameTurnFilter,
    "changing turn filter within 90ms settle window must cancel stale pre-filter settle timer",
  );
  await act(async () => {
    findButton(root, "筛选轮次：全部").props.onPress();
  });
  await act(async () => {
    findButton(root, "时间轴块 #1.1 read_file").props.onPress();
  });
  await act(async () => {
    findButton(root, "筛选轮次：第 4 轮").props.onPress();
  });
  assert.equal(
    findButton(root, "时间轴块 #4.2 bash").props.style.opacity,
    1,
    "filtering to Turn #4 after selecting Turn #1 must not dim Turn #4 swimlane blocks",
  );
  assert.equal(
    findButton(root, "动作行 #4.2 bash").props.style.opacity,
    1,
    "filtering to Turn #4 after selecting Turn #1 must not dim Turn #4 ledger rows",
  );

  // 3. Jump from Popover into Context tab at index 120 (`actionOrder: 121`, historical since max is 125 -> hides baseline card!)
  await act(async () => {
    findButton(root, "查看重点：重复定位上下文大输出").props.onPress();
  });
  // Verify horizontal Context Timeline used exact 62px stride: 120 * 62 - 96 = 7344
  assert.ok(
    (getScrollCalls() as Array<{ kind?: string; x?: number }>).some((s) => s.kind === "scrollView" && s.x === 7344),
    `Context Timeline must scroll horizontally using 62px stride (expected x=7344), got ${JSON.stringify(getScrollCalls().slice(-6))}`,
  );

  // Repeat the EXACT SAME Popover highlight click while Context tab is already mounted -> must recenter x=7344 again!
  const beforeRepeatContext = getScrollCalls().length;
  await act(async () => {
    findButton(root, "查看重点：重复定位上下文大输出").props.onPress();
  });
  const repeatContextScrolls = getScrollCalls().slice(beforeRepeatContext) as Array<{ kind?: string; x?: number }>;
  assert.ok(
    repeatContextScrolls.some((s) => s.kind === "scrollView" && s.x === 7344),
    "repeated deep link on mounted Context tab must recenter horizontal Context Timeline",
  );

  // Switching Context Timeline granularity from Step to Turn resolves activePoint (`turn:turn:t4`, index 1 -> max(0, 1*62-96)=0)
  const beforeGranularitySwitch = getScrollCalls().length;
  await act(async () => {
    findButton(root, "上下文粒度：按轮").props.onPress();
  });
  const granularityScrolls = getScrollCalls().slice(beforeGranularitySwitch) as Array<{ kind?: string; x?: number }>;
  assert.ok(
    granularityScrolls.some((s) => s.kind === "scrollView" && s.x === 0),
    "switching granularity while pinned must scroll horizontal timeline to resolved activePoint",
  );

  // 4. Grouped Context Browser layout with zero-offset first category (`y = 0` when historical pin hides baseline!)
  //    PLUS incompatible search query auto-clear on Change Reason jump!
  const searchInput = root.root.findAll(
    (n) => String(n.type) === "TextInput" && n.props.accessibilityLabel === "搜索上下文条目",
  )[0]!;
  await act(async () => {
    searchInput.props.onChangeText("用户消息");
  });
  // While bashItem is filtered out by search, visible "用户消息 #4" card MUST NOT be dimmed!
  const visibleUserCardWhileFiltered = findButton(root, "上下文条目：用户消息 #4");
  assert.equal(
    visibleUserCardWhileFiltered.props.style.opacity,
    1,
    "visible Context Browser cards must not dim when the selected item is filtered out by search",
  );

  // Switch to Changes sub-view and locate bashItem via Change Reason -> switches back to Browse,
  // auto-clears incompatible searchQuery, and reveals bashItem!
  await act(async () => {
    findButton(root, "上下文子视图：变化与压缩").props.onPress();
  });
  await act(async () => {
    findButton(root, "在浏览器定位变化事件：bash 大体积返回").props.onPress();
  });
  assert.equal(
    root.root.findAll((n) => String(n.type) === "TextInput" && n.props.accessibilityLabel === "搜索上下文条目")[0]!.props.value,
    "",
    "explicitly locating an item via Change Reason must clear an incompatible browser search query",
  );

  // Simulate distinct Grouped mode layout coordinates with `catY = 0` on the target category:
  // browserSection=400, groupedBody=80, toolOutputCategoryCard=0, toolOutputItemsWrap=30, bashItem=120 -> y = 400+80+0+30+120-56 = 574!
  const beforeGroupedLayoutScroll = getScrollCalls().length;
  for (const viewNode of root.root.findAll(
    (n) => String(n.type) === "View" && typeof n.props.onLayout === "function" && n.props.style?.flex !== 1,
  )) {
    const hasTimelineSectionTitle =
      viewNode.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "上下文时间线与趋势")).length > 0;
    assert.equal(
      hasTimelineSectionTitle,
      false,
      "Context Timeline section must NOT attach an onLayout writer to browserSectionYRef",
    );
    const hasBrowserSectionTitle =
      viewNode.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "上下文浏览器")).length > 0;
    const catHeaders = viewNode.findAll(
      (c) => String(c.type) === "Pressable" && String(c.props.accessibilityLabel ?? "").startsWith("折叠或展开类别："),
    );
    const cardButtons = viewNode.findAll(
      (c) => String(c.type) === "Pressable" && String(c.props.accessibilityLabel ?? "").startsWith("上下文条目："),
    );

    let y = 10;
    if (hasBrowserSectionTitle) y = 400;
    else if (catHeaders.length > 1) y = 80;
    else if (catHeaders.length === 1) {
      y = catHeaders[0]!.props.accessibilityLabel === "折叠或展开类别：工具返回结果" ? 0 : 220;
    } else if (
      cardButtons.some((b) => b.props.accessibilityLabel === "上下文条目：bash 返回结果") &&
      cardButtons.length >= 1 &&
      // Distinguish categoryItemsWrap (parent of item wrappers) from the single item wrapper
      viewNode.findAll((child) => child !== viewNode && String(child.type) === "View" && typeof child.props.onLayout === "function").length > 0
    ) {
      y = 30;
    } else if (cardButtons.length === 1 && cardButtons[0]!.props.accessibilityLabel === "上下文条目：bash 返回结果") {
      y = 120;
    }

    await act(async () => {
      viewNode.props.onLayout({ nativeEvent: { layout: { x: 0, y, width: 360, height: 60 } } });
    });
  }
  const groupedScrolls = getScrollCalls().slice(beforeGroupedLayoutScroll) as Array<{ kind?: string; y?: number }>;
  assert.ok(
    groupedScrolls.some((s) => s.kind === "scrollView" && s.y === 574),
    `grouped Context Browser jump with zero-offset category must scroll to exact y=574, got ${JSON.stringify(groupedScrolls)}`,
  );

  // Immediately close Context inspector within 85ms settle window -> must cancel settle timer!
  await act(async () => {
    findButton(root, "收起动作详情").props.onPress();
  });
  const countAfterContextClose = getScrollCalls().length;
  await new Promise((resolve) => setTimeout(resolve, 115));
  assert.equal(
    getScrollCalls().length,
    countAfterContextClose,
    "closing Context inspector within 85ms settle window must cancel pending settle scroll",
  );

  // 5. Collapsing the selected item's category in Grouped mode MUST NOT leave remaining visible cards dimmed,
  //    whereas DNA mode preserves sibling dimming; and navigating Context Timeline points within 85ms cancels item settle scrolling!
  await act(async () => {
    findButton(root, "上下文子视图：变化与压缩").props.onPress();
  });
  await act(async () => {
    findButton(root, "在浏览器定位变化事件：bash 大体积返回").props.onPress();
  });
  // Immediately click "回到最新上下文状态" within 85ms settle window -> cancels vertical item settle scroll!
  await act(async () => {
    findButton(root, "回到最新上下文状态").props.onPress();
  });
  const countAfterReturnLatest = getScrollCalls().length;
  await new Promise((resolve) => setTimeout(resolve, 115));
  assert.equal(
    getScrollCalls().length,
    countAfterReturnLatest,
    "returning to latest context within 85ms settle window must cancel previous item settle scroll",
  );

  // Trigger another jump, then immediately click a Context Timeline point within 85ms -> cancels vertical item settle scroll!
  await act(async () => {
    findButton(root, "上下文子视图：变化与压缩").props.onPress();
  });
  await act(async () => {
    findButton(root, "在浏览器定位变化事件：bash 大体积返回").props.onPress();
  });
  await act(async () => {
    findButton(root, "上下文时间线节点 S1").props.onPress();
  });
  const countAfterPointNav = getScrollCalls().length;
  await new Promise((resolve) => setTimeout(resolve, 115));
  assert.equal(
    getScrollCalls().filter((s) => (s as { kind?: string; y?: number }).kind === "scrollView" && typeof (s as { y?: number }).y === "number").length,
    getScrollCalls()
      .slice(0, countAfterPointNav)
      .filter((s) => (s as { kind?: string; y?: number }).kind === "scrollView" && typeof (s as { y?: number }).y === "number").length,
    "selecting another Context Timeline point must cancel pending vertical item scroll",
  );

  // Return to latest, select bashItem in Grouped mode, then collapse its category ("工具返回结果"):
  // visible cards in other categories ("上下文条目：用户消息 #4") must NOT stay dimmed in Grouped mode,
  // while switching to DNA mode still dims unselected siblings!
  await act(async () => {
    findButton(root, "回到最新上下文状态").props.onPress();
  });
  assert.equal(findButton(root, "上下文条目：bash 返回结果").props.accessibilityState?.selected, true);
  assert.equal(findButton(root, "上下文条目：用户消息 #4").props.style.opacity, 0.62);
  await act(async () => {
    findButton(root, "折叠或展开类别：工具返回结果").props.onPress();
  });
  assert.equal(
    findButton(root, "上下文条目：用户消息 #4").props.style.opacity,
    1,
    "collapsing the selected item's category in Grouped mode must undim remaining visible browser cards",
  );
  await act(async () => {
    findButton(root, "上下文浏览器视图：DNA 平铺").props.onPress();
  });
  assert.equal(
    findButton(root, "上下文条目：用户消息 #4").props.style.opacity,
    0.62,
    "DNA mode must preserve sibling dimming even when that category was collapsed in Grouped mode",
  );
});

test("Local enrichment UI: source badge, file churn, error clusters, Pi branch & whitebox baseline, Agy subagent tree, KV diagnostics & >160K chunked continuation", async (t) => {
  resetHostStubs();
  setSettingsState(readySettings());

  const enrichedSnapshot = makeRichSnapshot({
    enrichment: {
      mode: "local",
      provider: "pi",
      label: "Pi 本地日志",
      detail: "已绑定 session.jsonl，启用白盒基座、分支沉没成本与 KV 归因。",
      fileLabel: "session.jsonl",
      lastSyncedAt: 5000,
    },
    usage: {
      ...makeRichSnapshot().usage,
      cacheWriteTokens: 4200,
      reasoningTokens: 640,
      costBreakdown: { input: 0.012, output: 0.018, cacheRead: 0.004, cacheWrite: 0.008, total: 0.042 },
    },
    execution: {
      ...makeRichSnapshot().execution,
      fileChurn: [
        {
          path: "/repo/features/session-stats/server/service.ts",
          reads: 4,
          writes: 0,
          edits: 2,
          totalTouches: 6,
          linesAdded: 45,
          linesRemoved: 12,
          repeatReadCount: 2,
          estimatedWastedReadTokens: 3100,
        },
      ],
      errorClusters: [
        {
          fingerprint: "fp-ts-1",
          toolName: "bash",
          sampleMessage: "TS2339: Property missing on ContextTab",
          count: 3,
          firstTurnIndex: 2,
          lastTurnIndex: 4,
          resolved: false,
          isThrashing: true,
          lastActionId: "ep1:12",
          lastSeqStart: 12,
        },
      ],
      checkHistory: [
        {
          kind: "test",
          commandSummary: "npm run test",
          status: "passed",
          turnIndex: 4,
          actionId: "ep1:12",
          seqStart: 12,
        },
      ],
    },
    branchSummary: {
      activeLeafConfirmed: true,
      totalEntries: 28,
      activeBranchEntries: 20,
      abandonedBranchCount: 2,
      abandonedEntries: 8,
      sunkInputTokens: 15_000,
      sunkOutputTokens: 2400,
      sunkCostUsd: 0.064,
    },
    subagentTree: {
      rootConversationId: "conv-root-001",
      parentConversationId: null,
      totalDescendants: 2,
      maxDepth: 2,
      degradedReason: null,
      aggregateInputTokens: 24_000,
      aggregateCacheReadTokens: 18_000,
      aggregateOutputTokens: 3200,
      aggregateSteps: 9,
      nodes: [
        {
          conversationId: "conv-child-001",
          parentConversationId: "conv-root-001",
          title: "Codebase Researcher",
          agentName: "research",
          status: "completed",
          depth: 1,
          coordinator: false,
          stepCount: 5,
          inputTokens: 14_000,
          cacheReadTokens: 10_000,
          outputTokens: 1800,
          lastModifiedAt: 4900,
        },
      ],
    },
  });

  const enrichedInspection: SessionInspectionFull = {
    ...makeRichInspection(),
    localBacked: true,
    enrichment: enrichedSnapshot.enrichment,
    timeline: {
      ...makeRichInspection().timeline,
      subagentTree: enrichedSnapshot.subagentTree,
      actions: makeRichInspection().timeline.actions.map((a, idx) =>
        idx === 0 ? { ...a, timingSource: "local" as const } : a,
      ),
    },
    context: {
      ...makeRichInspection().context,
      baselineReason: "whitebox_sections",
      compactionExact: true,
      baselineSections: [
        { id: "identity", label: "系统身份与约束", tokens: 1200, chars: 4200 },
        { id: "tool_schemas", label: "工具定义 Schema", tokens: 3800, chars: 13_000 },
      ],
      toolSchemas: [
        { name: "read_file", sourceKind: "builtin", sourceLabel: "内置工具", schemaTokens: 420, calledCount: 2, unused: false },
        { name: "unused_mcp_tool", sourceKind: "mcp", sourceLabel: "MCP 工具", schemaTokens: 1850, calledCount: 0, unused: true },
      ],
      unusedToolSchemaTokens: 1850,
      cacheDiagnostics: [
        {
          id: "cd-1",
          apiStepId: "e-step-4",
          stepOrder: 4,
          turnIndex: 4,
          timestamp: 4500,
          prevHitPercent: 92,
          currHitPercent: 34,
          dropPercent: 58,
          prevCacheReadTokens: 22_000,
          currCacheReadTokens: 6000,
          reason: "tools_changed",
          detail: "动态增删注册工具集导致前缀失效",
          estimatedExtraInputTokens: 16_000,
          estimatedExtraCostUsd: 0.024,
          actionId: "ep1:2",
          seqStart: 2,
        },
      ],
      compactionSummaries: [
        {
          actionOrder: 2,
          summary: "已完成服务端引擎设计并进入 UI 联调。",
          tokensBefore: 120_000,
          tokensAfter: 38_000,
          readFiles: ["a.ts", "b.ts"],
          modifiedFiles: ["c.ts"],
        },
      ],
    },
  };

  const detailCalls: Array<{ expandFull?: boolean; charOffset?: number }> = [];
  setSubscriptionControl({ initialEvent: enrichedSnapshot });
  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => enrichedInspection,
    [getAgentActionDetailRpc.name]: async (rawInput) => {
      const input = rawInput as { actionId: string; expandFull?: boolean; charOffset?: number };
      detailCalls.push({ expandFull: input.expandFull, charOffset: input.charOffset });
      const offset = input.charOffset ?? 0;
      const isSecondChunk = offset === 160_000;
      const payload: ActionDetailPayload = {
        agentId: "a1",
        snapshotToken: enrichedInspection.snapshotToken,
        actionId: input.actionId,
        expanded: Boolean(input.expandFull),
        overview: {
          axis: "read",
          itemType: "tool_call",
          name: "read_file",
          target: "features/session-stats/docs/spec.md",
          status: "completed",
          turnIndex: 1,
          turnActionIndex: 1,
          summary: "读取超大文件",
          errorMessage: null,
          exitCode: null,
          linesAdded: 0,
          linesRemoved: 0,
          estimatedTokens: 50_000,
          attachments: [],
        },
        preview: {
          kind: "text",
          title: "预览",
          metaLines: [],
          todoItems: [],
          body: {
            text: isSecondChunk ? "[CHUNK_2_TAIL]" : input.expandFull ? "[CHUNK_1_EXPANDED]" : "[PREVIEW]",
            truncated: !isSecondChunk,
            totalChars: 210_000,
            charOffset: offset,
            nextCharOffset: isSecondChunk ? null : input.expandFull ? 160_000 : null,
          },
        },
        params: { entries: [], raw: { text: "{}", truncated: false, totalChars: 2, charOffset: 0, nextCharOffset: null } },
        result: {
          hasResult: true,
          isError: false,
          body: {
            text: isSecondChunk ? "[RES_CHUNK_2]" : input.expandFull ? "[RES_CHUNK_1]" : "[RES_PREVIEW]",
            truncated: !isSecondChunk,
            totalChars: 210_000,
            charOffset: offset,
            nextCharOffset: isSecondChunk ? null : input.expandFull ? 160_000 : null,
          },
        },
        raw: { text: "{}", truncated: false, totalChars: 2, charOffset: 0, nextCharOffset: null },
        timing: {
          startedAt: 1_000_100,
          endedAt: 1_000_500,
          durationMs: 400,
          ttftMs: null,
          decodeMs: null,
          tps: null,
          tpsSource: null,
          timingSource: "local",
          seqStart: 2,
          seqEnd: 3,
        },
      };
      return payload;
    },
  });

  // Render in compact + light theme to verify full responsive + contrast compatibility
  const lightCompactProps = {
    ...panelProps,
    layout: { compact: true, platform: "web" as const },
    theme: {
      colors: {
        ...baseTheme.colors,
        surface0: "#ffffff",
        surface1: "#f5f6f8",
        surface2: "#e9ecf0",
        foreground: "#111827",
        foregroundMuted: "#6b7280",
        border: "#d1d5db",
      },
    },
  };

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<SessionStatsPanel {...lightCompactProps} />);
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  const overviewJson = JSON.stringify(root.toJSON());
  assert.match(overviewJson, /Pi 本地日志/);
  assert.match(overviewJson, /缓存写入/);
  assert.match(overviewJson, /推理思考.*含于输出/);
  assert.match(overviewJson, /文件返工与重复读取/);
  assert.match(overviewJson, /重复读 2 次/);
  assert.match(overviewJson, /报错指纹聚类/);
  assert.match(overviewJson, /同错打转/);
  assert.match(overviewJson, /验证检查轨迹/);
  assert.match(overviewJson, /Pi 分支探索与沉没成本/);
  assert.match(overviewJson, /子 Agent \/ Swarm 树聚合/);
  assert.match(overviewJson, /Codebase Researcher/);

  // Toggle source badge info panel
  await act(async () => {
    findButton(root, "数据源：Pi 本地日志").props.onPress();
  });
  assert.match(JSON.stringify(root.toJSON()), /已绑定 session\.jsonl/);

  // Switch to Context tab -> verify sub-views cleanly isolate whitebox baseline sections, unused tool tax, KV Cache diagnostics & exact compaction
  await act(async () => {
    findButton(root, "切换到上下文页签").props.onPress();
  });
  const contextBrowseJson = JSON.stringify(root.toJSON());
  assert.match(contextBrowseJson, /Pi 本地日志白盒解析/);

  await act(async () => {
    findButton(root, "上下文子视图：变化与压缩").props.onPress();
  });
  const contextChangesJson = JSON.stringify(root.toJSON());
  assert.match(contextChangesJson, /精确压缩边界与摘要/);

  await act(async () => {
    findButton(root, "上下文子视图：缓存与基座").props.onPress();
  });
  const contextDiagJson = JSON.stringify(root.toJSON());
  assert.match(contextDiagJson, /KV Cache 失效根因诊断/);
  assert.match(contextDiagJson, /工具 Schema 变更/);
  assert.match(contextDiagJson, /Pi 系统提示白盒分段/);
  assert.match(contextDiagJson, /系统身份与约束/);
  assert.match(contextDiagJson, /unused_mcp_tool/);
  assert.match(contextDiagJson, /未调用隐性税/);

  // Switch to Timeline tab -> verify zero-truncation local banner, subagent strip, local timingSource & >160K chunked continuation
  await act(async () => {
    findButton(root, "切换到时间轴页签").props.onPress();
  });
  const timelineJson = JSON.stringify(root.toJSON());
  assert.match(timelineJson, /完整历史已由本地偏移索引接管（零截断/);
  assert.match(timelineJson, /含 2 个子 Agent \/ Swarm 会话/);

  await act(async () => {
    findButton(root, "动作行 #1.1 read_file").props.onPress();
  });
  await act(async () => {
    findButton(root, "动作详情页签：计时").props.onPress();
  });
  assert.match(JSON.stringify(root.toJSON()), /本地日志精确计时/);

  // Switch to Result tab, expand full, then load next chunk (charOffset = 160_000) and verify concatenated text!
  await act(async () => {
    findButton(root, "动作详情页签：结果").props.onPress();
  });
  await act(async () => {
    findButton(root, "加载完整动作内容").props.onPress();
  });
  assert.match(JSON.stringify(root.toJSON()), /\[RES_CHUNK_1\]/);
  await act(async () => {
    findButton(root, "加载下一段正文").props.onPress();
  });
  const afterChunk2Json = JSON.stringify(root.toJSON());
  assert.match(afterChunk2Json, /\[RES_CHUNK_1\]\[RES_CHUNK_2\]/);
  assert.equal(afterChunk2Json.includes("已达单步展开安全上限"), false);
  assert.equal(afterChunk2Json.includes("加载下一段正文"), false);
  assert.equal(detailCalls.at(-1)?.charOffset, 160_000);
});

test("UX overhaul: timeline toggle-deselect & cockpit filters, synced context net-delta browser & sub-views, and overview highlight/list folding", async (t) => {
  resetHostStubs();
  setSettingsState(readySettings());

  // Build long-session snapshot with 6 turns, 6 tools, 5 unsorted highlights -> verifies severity ordering & bounded folding!
  const longSnapshot = makeRichSnapshot({
    toolBreakdown: [
      { name: "bash", axis: "shell", count: 8, completed: 6, failed: 2, canceled: 0, truncated: 0, totalMs: 4200, avgMs: 525, maxMs: 1200 },
      { name: "edit", axis: "write", count: 5, completed: 5, failed: 0, canceled: 0, truncated: 0, totalMs: 900, avgMs: 180, maxMs: 300 },
      { name: "read", axis: "read", count: 4, completed: 4, failed: 0, canceled: 0, truncated: 0, totalMs: 400, avgMs: 100, maxMs: 150 },
      { name: "search", axis: "search", count: 3, completed: 3, failed: 0, canceled: 0, truncated: 0, totalMs: 300, avgMs: 100, maxMs: 120 },
      { name: "mcp_extra_tool", axis: "other", count: 1, completed: 1, failed: 0, canceled: 0, truncated: 0, totalMs: 50, avgMs: 50, maxMs: 50 },
    ],
    recentTurns: Array.from({ length: 7 }, (_, i) => ({
      turnKey: `turn:t${7 - i}`,
      turnIndex: 7 - i,
      outcome: "completed" as const,
      model: "gemini-4-neon",
      startedAt: 1000 * (7 - i),
      endedAt: 1000 * (7 - i) + 800,
      wallMs: 800,
      modelMs: 500,
      toolWallMs: 300,
      permissionMs: 0,
      ttftMs: 220,
      tps: 82,
      tpsSource: "exact" as const,
      steps: 2,
      toolCount: 1,
      toolFailedCount: 0,
      outputTokens: 180,
      cacheHitPercent: 90,
      costUsd: 0.01,
      contextUsedTokens: 50_000,
      source: "fused" as const,
    })),
    highlights: [
      {
        id: "hl-ok-first-raw",
        category: "speed",
        tone: "ok",
        title: "正向亮点排在后面",
        detail: "应排在 danger/warning 之后",
        badge: "+1s",
        targetTab: "timeline",
        turnKey: null,
        turnIndex: null,
        seqStart: null,
      },
      {
        id: "hl-def-raw",
        category: "context",
        tone: "default",
        title: "普通信息排第三",
        detail: "信息提示",
        badge: "40%",
        targetTab: "context",
        turnKey: null,
        turnIndex: null,
        seqStart: null,
      },
      {
        id: "hl-warn-raw",
        category: "usage",
        tone: "warning",
        title: "警告提醒排第二",
        detail: "缓存失温",
        badge: "-35%",
        targetTab: "context",
        turnKey: null,
        turnIndex: null,
        seqStart: null,
      },
      {
        id: "hl-danger-raw",
        category: "tools",
        tone: "danger",
        title: "严重告警排第一",
        detail: "连败 3 次",
        badge: "3 败",
        targetTab: "timeline",
        turnKey: "turn:t4",
        turnIndex: 4,
        seqStart: 12,
      },
      {
        id: "hl-ok-fifth",
        category: "usage",
        tone: "ok",
        title: "第五条应默认折叠",
        detail: "折叠态隐藏",
        badge: "OK",
        targetTab: "overview",
        turnKey: null,
        turnIndex: null,
        seqStart: null,
      },
    ],
  });

  // Build inspection with added + edited + compacted items across Turn 1 -> Turn 4 so Net Delta browser exercises every kind!
  const richInsp = makeRichInspection();
  richInsp.context.items.push({
    itemId: "item-edited-t1",
    actionId: "ep1:2",
    actionOrder: 1,
    turnKey: "turn:t1",
    turnIndex: 1,
    seqStart: 2,
    seqEnd: 2,
    category: "tool_output",
    assistantKind: null,
    title: "被裁剪的旧工具输出",
    subtitle: "src/big.ts",
    excerpt: "trimmed in turn 4",
    tokens: 3000,
    attachmentCount: 0,
    estimatedCompactedAtOrder: null,
    contextEdits: [{ editActionOrder: 4, tokensAfter: 800, removed: false }],
  });
  richInsp.context.items.push({
    itemId: "item-compacted-t4",
    actionId: "ep1:2",
    actionOrder: 1,
    turnKey: "turn:t1",
    turnIndex: 1,
    seqStart: 3,
    seqEnd: 3,
    category: "injected",
    assistantKind: null,
    title: "第4轮压缩移除的旧条目",
    subtitle: "old-rule.md",
    excerpt: "compacted at order 4",
    tokens: 1500,
    attachmentCount: 0,
    estimatedCompactedAtOrder: 4,
  });
  richInsp.context.toolSchemas = [
    { name: "read_file", sourceKind: "builtin", sourceLabel: "内置工具", schemaTokens: 320, calledCount: 4, unused: false },
    { name: "unused_heavy_mcp", sourceKind: "mcp", sourceLabel: "MCP 工具", schemaTokens: 2100, calledCount: 0, unused: true },
  ];
  richInsp.context.unusedToolSchemaTokens = 2100;

  setSubscriptionControl({ initialEvent: longSnapshot });
  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => richInsp,
    [getAgentActionDetailRpc.name]: async () => makeBashActionDetail(false),
  });

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<SessionStatsPanel {...panelProps} />);
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  // 1. Overview: Hero KPI strip, severity-sorted top-3 highlights with expand toggle, bounded tools (4) & recent turns (5)
  const ovInitial = strings(root);
  assert.ok(ovInitial.indexOf("严重告警排第一") < ovInitial.indexOf("警告提醒排第二"));
  assert.ok(ovInitial.indexOf("警告提醒排第二") < ovInitial.indexOf("普通信息排第三"));
  assert.equal(ovInitial.includes("正向亮点排在后面"), false, "overview defaults to top 3 severity-sorted highlights");
  assert.equal(ovInitial.includes("第五条应默认折叠"), false);
  assert.equal(ovInitial.includes("mcp_extra_tool"), false, "tool breakdown collapses 5th+ tool by default");
  assert.equal(ovInitial.includes("在时间轴查看第 1 轮"), false, "recent turns collapses 6th+ turn by default");

  await act(async () => {
    findButton(root, "展开全部洞察提醒").props.onPress();
    findButton(root, "展开全部工具调用分布").props.onPress();
    findButton(root, "展开全部最近轮次明细").props.onPress();
  });
  const ovExpanded = strings(root);
  assert.ok(ovExpanded.includes("第五条应默认折叠"));
  assert.ok(ovExpanded.includes("mcp_extra_tool"));
  assert.ok(ovExpanded.includes("在时间轴查看第 1 轮"));

  // 2. Timeline: toggle-deselect on BOTH ledger row & swimlane block, plus axis/status filtering & swimlane collapse
  await act(async () => {
    findButton(root, "切换到时间轴页签").props.onPress();
  });

  // Click ledger row -> opens inspector; click same ledger row AGAIN -> deselects and closes inspector!
  await act(async () => {
    findButton(root, "动作行 #4.2 bash").props.onPress();
  });
  assert.ok(strings(root).includes("Command exited with code 1"));
  assert.equal(findButton(root, "动作行 #4.2 bash").props.accessibilityState?.selected, true);

  await act(async () => {
    findButton(root, "动作行 #4.2 bash").props.onPress();
  });
  assert.equal(strings(root).includes("Command exited with code 1"), false, "re-clicking selected timeline ledger row must close inspector");
  assert.equal(findButton(root, "动作行 #4.2 bash").props.accessibilityState?.selected, false);

  // Click swimlane block -> opens inspector; click highlight chip -> keeps it selected (non-toggling); click swimlane block AGAIN -> deselects!
  await act(async () => {
    findButton(root, "时间轴块 #4.2 bash").props.onPress();
  });
  assert.equal(findButton(root, "时间轴块 #4.2 bash").props.accessibilityState?.selected, true);
  await act(async () => {
    findButton(root, "时间轴重点：命令执行失败：bash").props.onPress();
  });
  assert.equal(findButton(root, "时间轴块 #4.2 bash").props.accessibilityState?.selected, true, "highlight jump must not accidentally toggle off");
  await act(async () => {
    findButton(root, "时间轴块 #4.2 bash").props.onPress();
  });
  assert.equal(findButton(root, "时间轴块 #4.2 bash").props.accessibilityState?.selected, false, "re-clicking selected swimlane block must deselect");

  // Click left swimlane axis label to filter ledger to just `命令` (`shell`), then click again to clear!
  await act(async () => {
    findButton(root, "按泳道筛选：命令").props.onPress();
  });
  assert.ok(strings(root).includes("动作行 #4.2 bash"));
  assert.equal(strings(root).includes("动作行 #1.1 read_file"), false, "axis label filter must narrow ledger rows");
  await act(async () => {
    findButton(root, "按泳道筛选：命令").props.onPress();
  });
  assert.ok(strings(root).includes("动作行 #1.1 read_file"));

  // Status filter (`仅异常`) isolates failed action; swimlane collapse toggle hides/shows swimlane
  await act(async () => {
    findButton(root, "时间轴筛选：仅异常 (1)").props.onPress();
  });
  assert.ok(strings(root).includes("动作行 #4.2 bash"));
  assert.equal(strings(root).includes("动作行 #1.1 read_file"), false);
  await act(async () => {
    findButton(root, "重置时间轴筛选条件").props.onPress();
    findButton(root, "切换折叠执行泳道").props.onPress();
  });
  assert.equal(strings(root).includes("时间轴块 #4.2 bash"), false, "collapsing swimlane hides swimlane blocks");
  await act(async () => {
    findButton(root, "切换折叠执行泳道").props.onPress();
  });
  assert.ok(strings(root).includes("时间轴块 #4.2 bash"));

  // 3. Context: synced Net Delta browser (added + edited + compacted), DNA toggle-deselect, category filter & 3 sub-views
  await act(async () => {
    findButton(root, "切换到上下文页签").props.onPress();
  });

  // Switch to Net Delta mode from Browser header -> syncs Timeline & Composition & Browser to Turn #4 delta!
  await act(async () => {
    findButton(root, "上下文浏览器口径：净变化").props.onPress();
  });
  const deltaText = strings(root);
  assert.ok(deltaText.includes("类别净变化"), "composition must switch to signed net delta header");
  assert.ok(deltaText.includes("第 4 轮净变化"), "browser must label active turn net delta scope");
  assert.ok(deltaText.includes("bash 返回结果"), "added Turn 4 item appears in net delta browser");
  assert.ok(deltaText.includes("被裁剪的旧工具输出"), "context_edit trimmed item appears in net delta browser");
  assert.ok(deltaText.includes("第4轮压缩移除的旧条目"), "compacted item appears in net delta browser");
  assert.ok(deltaText.includes("-2.20K"), "trimmed item shows signed -2.20K delta");
  assert.ok(deltaText.includes("-1.50K"), "compacted item shows signed -1.50K delta");
  assert.equal(deltaText.includes("读取契约 spec.md"), false, "already-archived Turn 1 item must not pollute Turn 4 net delta");

  // Filter delta browser to `压缩/移除` only
  await act(async () => {
    findButton(root, "净变化筛选：压缩/移除 1 (-1.50K)").props.onPress();
  });
  assert.ok(strings(root).includes("第4轮压缩移除的旧条目"));
  assert.equal(strings(root).includes("bash 返回结果"), false);

  // Switch to DNA flat view in delta mode -> verify DNA segment toggle-deselect works!
  await act(async () => {
    findButton(root, "净变化筛选：全部变更 (8)").props.onPress();
    findButton(root, "上下文浏览器视图：DNA 平铺").props.onPress();
  });
  await act(async () => {
    findButton(root, "DNA 片段：bash 返回结果").props.onPress();
  });
  assert.equal(findButton(root, "DNA 片段：bash 返回结果").props.accessibilityState?.selected, true);
  await act(async () => {
    findButton(root, "DNA 片段：bash 返回结果").props.onPress();
  });
  assert.equal(
    findButton(root, "DNA 片段：bash 返回结果").props.accessibilityState?.selected,
    false,
    "re-clicking an already-selected DNA segment must toggle selection off",
  );

  // Switch back to Total mode via Timeline switch -> verify clicking `系统与工具基座` jumps to `缓存与基座` & `仅未调用` filters tool schemas!
  await act(async () => {
    findButton(root, "上下文趋势：累计总量").props.onPress();
  });
  await act(async () => {
    findButton(root, "查看系统与工具基座明细").props.onPress();
  });
  assert.ok(strings(root).includes("unused_heavy_mcp"));
  assert.ok(strings(root).includes("read_file"));
  await act(async () => {
    findButton(root, "工具 Schema 筛选：仅未调用").props.onPress();
  });
  assert.ok(strings(root).includes("unused_heavy_mcp"));
  assert.equal(strings(root).includes("read_file"), false, "unused-only filter isolates zero-call tool schemas");

  // Collapse trend chart to maximize sub-view vertical space
  await act(async () => {
    findButton(root, "切换折叠上下文时间线").props.onPress();
  });
  assert.equal(strings(root).includes("上下文时间线节点 #4"), false);
});

test("review regressions: granularity sync, independent change-event selection, edit-removed reveal, mixed compaction precision, compact height reservation, vertical swimlane scroll & P2 filter/cap polish", async (t) => {
  resetHostStubs();
  setSettingsState(readySettings());

  // Build 9-axis timeline + rich context with:
  // - mixed compaction precision (compactionExact=true, item A exact, item B estimated)
  // - two consecutive change events sharing itemId ("item-bash-out")
  // - edit-removed item ("item-edit-removed") + event targeting it
  // - 10 items in `tool_output` to verify category cap collapse on 9th/10th selected item
  // - unmatched compaction summary (projectedActionOrder: null) vs verified summary
  const baseInsp = makeRichInspection();
  const nineAxisActions = [
    ...baseInsp.timeline.actions,
    { ...baseInsp.timeline.actions[0]!, actionId: "ep1:21", actionOrder: 6, turnActionIndex: 4, axis: "search" as const, name: "grep", seqStart: 21, seqEnd: 21 },
    { ...baseInsp.timeline.actions[0]!, actionId: "ep1:22", actionOrder: 7, turnActionIndex: 5, axis: "web" as const, name: "fetch_url", seqStart: 22, seqEnd: 22 },
    { ...baseInsp.timeline.actions[0]!, actionId: "ep1:23", actionOrder: 8, turnActionIndex: 6, axis: "agent" as const, name: "subagent", seqStart: 23, seqEnd: 23 },
    { ...baseInsp.timeline.actions[0]!, actionId: "ep1:24", actionOrder: 9, turnActionIndex: 7, axis: "other" as const, name: "custom_tool", seqStart: 24, seqEnd: 24 },
  ];

  const extraToolOutputs = Array.from({ length: 9 }, (_, i) => ({
    itemId: `item-extra-out-${i + 1}`,
    actionId: "ep1:12",
    actionOrder: 4,
    turnKey: "turn:t4",
    turnIndex: 4,
    seqStart: 12,
    seqEnd: 13,
    category: "tool_output" as const,
    assistantKind: null,
    title: `额外输出条目 #${i + 1}`,
    subtitle: `out-${i + 1}.log`,
    excerpt: `extra output ${i + 1}`,
    tokens: 120 + i,
    attachmentCount: 0,
    estimatedCompactedAtOrder: null,
  }));

  const reviewInsp: SessionInspectionFull = {
    ...baseInsp,
    timeline: {
      ...baseInsp.timeline,
      activeAxes: ["thinking", "read", "write", "search", "shell", "web", "agent", "system", "other"],
      actions: nineAxisActions,
    },
    context: {
      ...baseInsp.context,
      compactionExact: true,
      compactionSummaries: [
        {
          actionOrder: 2,
          projectedActionOrder: null,
          summary: "未对齐检查点摘要",
          tokensBefore: 50_000,
          tokensAfter: 18_000,
          readFiles: [],
          modifiedFiles: [],
        },
      ],
      highlights: [
        ...baseInsp.context.highlights,
        {
          id: "ctx-top-category",
          tone: "warning",
          title: "头号可见组成：工具结果",
          detail: "当前占 58%",
          badge: "58%",
          targetCategory: "tool_output",
          targetActionOrder: 5,
          targetItemId: null,
        },
        {
          id: "ctx-compactions",
          tone: "ok",
          title: "已压缩 1 次",
          detail: "自动压缩完成",
          badge: "1 次",
          targetCategory: null,
          targetActionOrder: 2,
          targetItemId: null,
        },
      ],
      events: [
        ...baseInsp.context.events,
        {
          eventId: "ev-edit-bash-out",
          kind: "context_edit",
          turnKey: "turn:t4",
          turnIndex: 4,
          actionOrder: 5,
          actionId: "ep1:12",
          itemId: "item-bash-out",
          timestamp: 1_205_000,
          title: "二次裁剪 bash 输出",
          source: "Pi context_edit",
          deltaTokens: -1200,
          estimated: false,
        },
        {
          eventId: "ev-remove-old",
          kind: "context_edit",
          turnKey: "turn:t4",
          turnIndex: 4,
          actionOrder: 5,
          actionId: "ep1:2",
          itemId: "item-edit-removed",
          timestamp: 1_205_000,
          title: "移除旧工具输出",
          source: "Pi context_edit",
          deltaTokens: -900,
          estimated: false,
        },
      ],
      items: [
        ...baseInsp.context.items.map((it) =>
          it.itemId === "item-u1"
            ? { ...it, compactionPrecision: "exact" as const }
            : it.itemId === "item-archived-spec"
              ? { ...it, compactionPrecision: "estimated" as const }
              : it,
        ),
        {
          itemId: "item-edit-removed",
          actionId: "ep1:2",
          actionOrder: 1,
          turnKey: "turn:t1",
          turnIndex: 1,
          seqStart: 2,
          seqEnd: 3,
          category: "tool_input",
          assistantKind: "tool",
          title: "仅被编辑移除的条目",
          subtitle: "removed-by-edit.ts",
          excerpt: "removed at order 5",
          tokens: 900,
          attachmentCount: 0,
          estimatedCompactedAtOrder: null,
          contextEdits: [{ editActionOrder: 5, tokensAfter: 0, removed: true }],
        },
        {
          itemId: "item-edit-trimmed",
          actionId: "ep1:2",
          actionOrder: 1,
          turnKey: "turn:t1",
          turnIndex: 1,
          seqStart: 2,
          seqEnd: 3,
          category: "tool_input",
          assistantKind: "tool",
          title: "被二次裁剪的旧条目",
          subtitle: "trimmed-by-edit.ts",
          excerpt: "trimmed at order 5",
          tokens: 1200,
          attachmentCount: 0,
          estimatedCompactedAtOrder: null,
          contextEdits: [{ editActionOrder: 5, tokensAfter: 400, removed: false }],
        },
        ...extraToolOutputs,
      ],
    },
  };

  setSubscriptionControl({ initialEvent: makeRichSnapshot() });
  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => reviewInsp,
    [getAgentActionDetailRpc.name]: async () => makeBashActionDetail(false),
  });

  const compactProps = {
    ...panelProps,
    layout: { compact: true, platform: "web" as const },
  };
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<SessionStatsPanel {...compactProps} />);
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  // 1. Timeline compact 560px height budget + single outer cockpit scroll (NO inner nested swimlane vertical scroll!) for lower 9th axis (`other`)!
  await act(async () => {
    findButton(root, "切换到时间轴页签").props.onPress();
  });
  const tlRootView = root.root.findAll(
    (n) => String(n.type) === "View" && typeof n.props.onLayout === "function" && n.props.style?.flex === 1,
  )[0]!;
  await act(async () => {
    tlRootView.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 560 } } });
  });
  const swimlaneCardView = root.root.findAll(
    (n) =>
      String(n.type) === "View" &&
      typeof n.props.onLayout === "function" &&
      n.props.style?.flex !== 1 &&
      n.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "执行泳道")).length > 0,
  )[0]!;
  const innerVerticalSwimlaneScrolls = swimlaneCardView.findAll(
    (n) => String(n.type) === "ScrollView" && n.props.horizontal !== true,
  );
  assert.equal(
    innerVerticalSwimlaneScrolls.length,
    0,
    "swimlane card must NOT wrap axes in an inner vertical ScrollView",
  );
  const cockpitScrollView = tlRootView.findAll(
    (n) => String(n.type) === "ScrollView" && typeof n.props.onScroll === "function" && n.props.horizontal !== true,
  )[0]!;
  await act(async () => {
    cockpitScrollView.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 246 } } });
    swimlaneCardView.props.onLayout({ nativeEvent: { layout: { x: 0, y: 140, width: 366, height: 248 } } });
  });
  const scrollBeforeLowerAxis = getScrollCalls().length;
  await act(async () => {
    findButton(root, "动作行 #1.7 custom_tool").props.onPress();
  });
  const tlScrolls = getScrollCalls().slice(scrollBeforeLowerAxis) as Array<{ kind?: string; y?: number }>;
  // 9th axis (`other`, index 8): gridTop(28) + ruler(23) + 8*(18+3)=168 => axisTopInCard=219, block [222..234] -> cockpit [362..374]
  // With viewportH=246, targetY = 374 - 246 + 12 = 140 -> [362..374] sits cleanly inside [140..386]!
  const outerCockpitScroll = tlScrolls.find((s) => s.kind === "scrollView" && typeof s.y === "number");
  assert.ok(outerCockpitScroll, `expected outer cockpit scroll to reveal 9th axis, got ${JSON.stringify(tlScrolls)}`);
  assert.ok(
    outerCockpitScroll!.y! <= 362 && outerCockpitScroll!.y! + 246 >= 374,
    `resulting cockpit viewport [${outerCockpitScroll!.y}..${outerCockpitScroll!.y! + 246}] must contain 9th axis block [362..374]`,
  );

  // Now simulate cockpit staying at y=140 and selecting the 1st axis (`thinking`, block [194..206]) which is ALREADY visible inside [140..386] -> MUST NOT jump back to y=0!
  await act(async () => {
    cockpitScrollView.props.onScroll({ nativeEvent: { contentOffset: { y: outerCockpitScroll!.y! } } });
  });
  const scrollsBeforeVisibleFirstAxis = getScrollCalls().length;
  await act(async () => {
    findButton(root, "动作行 #1.1 read_file").props.onPress();
  });
  const visibleAxisCockpitScrolls = (
    getScrollCalls().slice(scrollsBeforeVisibleFirstAxis) as Array<{ kind?: string; y?: number }>
  ).filter((s) => s.kind === "scrollView" && typeof s.y === "number");
  assert.equal(
    visibleAxisCockpitScrolls.length,
    0,
    `selecting an already-visible axis at current cockpit scroll offset must NOT scroll back to y=0, got ${JSON.stringify(visibleAxisCockpitScrolls)}`,
  );
  // Verify Timeline root uses 2 locked-height flex panes (cockpit + budgeted ledger region) + 1 floating overlay drawer!
  const tlPaneViews = tlRootView.children
    .filter((ch): ch is ReturnType<typeof findButton> => typeof ch === "object" && ch !== null)
    .map((ch) => (String(ch.type) === "View" ? ch : ch.findAll((n) => String(n.type) === "View")[0]!))
    .filter(Boolean);
  assert.equal(tlPaneViews.length, 3, "Timeline root must contain cockpit, ledger region, and floating overlay inspector");
  const [cockpitPane, ledgerRegionPane, inspectorPane] = tlPaneViews;
  assert.ok(
    ledgerRegionPane!.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "按轮动作记录")).length > 0 &&
      ledgerRegionPane!.findAll((c) => String(c.type) === "FlatList").length === 1,
    "budgeted ledger region must contain BOTH the independent ledger subheader and FlatList",
  );
  const cockpitMaxH = Number(cockpitPane!.props.style.maxHeight);
  const ledgerMinH = Number(ledgerRegionPane!.props.style.minHeight);
  const inspectorMaxH = Number(inspectorPane!.props.style.maxHeight);
  assert.equal(inspectorPane!.props.style.position, "absolute", "inspector must float as an overlay drawer");
  assert.equal(inspectorPane!.props.style.bottom, 0);
  assert.ok(ledgerMinH >= 140, `expected compact ledger region minHeight >= 140, got ${ledgerMinH}`);
  assert.ok(
    cockpitMaxH + ledgerMinH <= 560,
    `locked Timeline flex panes (${cockpitMaxH} + ${ledgerMinH}) must fit within 560px tab height`,
  );
  assert.ok(
    560 - cockpitMaxH - inspectorMaxH >= 100,
    `unobstructed ledger space above overlay drawer (${560 - cockpitMaxH - inspectorMaxH}px) must fit at least ~2 rows`,
  );

  // 2. Context tab regressions
  await act(async () => {
    findButton(root, "切换到上下文页签").props.onPress();
  });
  // P1-1: Pin S1 (`按步`), switch to `按轮` -> pinnedOrder reconciles to Turn #1 (`actionOrder: 2`) AND clicking #1 deselects!
  await act(async () => {
    findButton(root, "上下文粒度：按步").props.onPress();
  });
  await act(async () => {
    findButton(root, "上下文时间线节点 S1").props.onPress();
  });
  assert.ok(strings(root).includes("正在回溯动作 #1"));
  await act(async () => {
    findButton(root, "上下文粒度：按轮").props.onPress();
  });
  assert.ok(strings(root).includes("正在回溯动作 #2"), "switching from step S1 to turn must reconcile pinned order to turn endpoint #2");
  await act(async () => {
    findButton(root, "上下文时间线节点 #1").props.onPress();
  });
  assert.equal(strings(root).includes("正在回溯动作"), false, "clicking visibly selected turn after granularity switch must deselect");

  // P1-6: Mixed compaction precision renders exact vs estimated per item!
  const collectText = (node: ReturnType<typeof findButton>): string =>
    node
      .findAll((c) => String(c.type) === "Text")
      .flatMap((c) => c.children)
      .filter((ch): ch is string => typeof ch === "string")
      .join(" ");
  await act(async () => {
    findButton(root, "切换显示精确已压缩归档").props.onPress();
  });
  const exactCard = findButton(root, "上下文条目：用户消息 #1");
  const estimatedCard = findButton(root, "上下文条目：读取契约 spec.md");
  assert.ok(collectText(exactCard).includes("精确已压缩"), "exact item must render 精确已压缩");
  assert.ok(collectText(estimatedCard).includes("估算已归档"), "estimated item in exact session must NOT claim 精确已压缩");
  await act(async () => {
    findButton(root, "切换显示精确已压缩归档").props.onPress();
  });

  // P1-3 & P1-2: Two Change Reason events sharing `itemId` stay independently selectable; unmatched compaction summary disables jump!
  await act(async () => {
    findButton(root, "上下文子视图：变化与压缩").props.onPress();
  });
  assert.ok(strings(root).includes("未对齐检查点摘要"));
  assert.equal(
    root.root.findAll((n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel ?? "").startsWith("回溯压缩动作")).length,
    0,
    "compaction summary with projectedActionOrder=null must disable precise jump",
  );
  await act(async () => {
    findButton(root, "变化事件：bash 大体积测试输出").props.onPress();
  });
  assert.equal(findButton(root, "变化事件：bash 大体积测试输出").props.accessibilityState?.selected, true);
  assert.equal(findButton(root, "变化事件：二次裁剪 bash 输出").props.accessibilityState?.selected, false);
  await act(async () => {
    findButton(root, "变化事件：二次裁剪 bash 输出").props.onPress();
  });
  assert.equal(
    findButton(root, "变化事件：二次裁剪 bash 输出").props.accessibilityState?.selected,
    true,
    "clicking second event sharing itemId must select it instead of toggling off",
  );

  // P1-4: Clicking 浏览器定位 on an edit-removed item while showArchived=false reveals it!
  await act(async () => {
    findButton(root, "在浏览器定位变化事件：移除旧工具输出").props.onPress();
  });
  assert.ok(strings(root).includes("仅被编辑移除的条目"), "locating an edit-removed item must enable showArchived and reveal its card");

  // P1-5: Context highlights clear conflicting filters (`大体积返回` on compaction highlight; `净变化`+search on dominant category highlight)
  await act(async () => {
    findButton(root, "上下文子视图：变化与压缩").props.onPress();
  });
  await act(async () => {
    findButton(root, "筛选变化原因：大体积返回").props.onPress();
  });
  assert.equal(strings(root).includes("上下文自动压缩"), false);
  await act(async () => {
    findButton(root, "上下文重点：已压缩 1 次").props.onPress();
  });
  assert.ok(strings(root).includes("上下文自动压缩"), "compaction highlight must clear incompatible 大体积返回 event filter");

  // Switch to Delta + incompatible search, then click dominant category highlight -> resets to Total & clears search!
  await act(async () => {
    findButton(root, "上下文子视图：浏览与组成").props.onPress();
  });
  await act(async () => {
    findButton(root, "上下文浏览器口径：净变化").props.onPress();
  });
  const searchBox = root.root.findAll(
    (n) => String(n.type) === "TextInput" && n.props.accessibilityLabel === "搜索上下文条目",
  )[0]!;
  await act(async () => {
    searchBox.props.onChangeText("不存在的关键字");
  });
  await act(async () => {
    findButton(root, "上下文重点：头号可见组成：工具结果").props.onPress();
  });
  assert.ok(strings(root).includes("组成类别及比例"), "current-composition category highlight must switch back to Total mode");
  assert.ok(strings(root).includes("bash 返回结果"), "category highlight must clear conflicting search query");

  // P2-3: Category cap collapse honors explicit 收起 even when item #9/#10 is selected!
  await act(async () => {
    findButton(root, "展开类别全部条目：工具返回结果").props.onPress();
  });
  await act(async () => {
    findButton(root, "上下文条目：额外输出条目 #9").props.onPress();
  });
  assert.equal(findButton(root, "上下文条目：额外输出条目 #9").props.accessibilityState?.selected, true);
  await act(async () => {
    findButton(root, "收起类别条目：工具返回结果").props.onPress();
  });
  assert.equal(strings(root).includes("额外输出条目 #9"), false, "explicitly collapsing category cap must collapse even when an out-of-cap item was selected");

  // P2-2 & P2-1: Direct DNA click preserves compatible delta filter (`压缩/移除`); `裁剪` filter stays visible at 0 edits!
  await act(async () => {
    findButton(root, "上下文粒度：按轮").props.onPress();
    findButton(root, "清除类别筛选：工具返回结果").props.onPress();
    findButton(root, "上下文浏览器口径：净变化").props.onPress();
    findButton(root, "上下文浏览器视图：DNA 平铺").props.onPress();
  });
  await act(async () => {
    findButton(root, "净变化筛选：压缩/移除 1 (-900)").props.onPress();
  });
  await act(async () => {
    findButton(root, "DNA 片段：仅被编辑移除的条目").props.onPress();
  });
  assert.equal(
    findButton(root, "净变化筛选：压缩/移除 1 (-900)").props.accessibilityState?.selected,
    true,
    "direct DNA selection must preserve compatible delta filter instead of resetting to 全部变更",
  );
  // P2-1: Select `裁剪` chip on Turn #4 (1 edit), then pin Turn #1 (0 edits) -> selected `裁剪 0` chip stays visible & clearable!
  await act(async () => {
    findButton(root, "净变化筛选：裁剪 1 (-800)").props.onPress();
  });
  await act(async () => {
    findButton(root, "上下文时间线节点 #1").props.onPress();
  });
  assert.equal(
    findButton(root, "净变化筛选：裁剪 0").props.accessibilityState?.selected,
    true,
    "active edit filter chip must remain visible and selected even on a zero-edit point",
  );
});

test("session-stats: round-2 review regressions — highlight target scrolling and granularity layout preservation", async (t) => {
  resetHostStubs();
  const baseInsp = makeRichInspection();
  const latestOrderItem = {
    itemId: "item-turn4-end-largest",
    actionId: "ep1:14",
    actionOrder: 5,
    turnKey: "turn:t4",
    turnIndex: 4,
    seqStart: 14,
    seqEnd: 14,
    category: "tool_output" as const,
    assistantKind: null,
    title: "轮末最大输出载荷",
    subtitle: "turn4-end.log",
    excerpt: "largest output at turn 4 endpoint order 5",
    tokens: 9600,
    attachmentCount: 0,
    estimatedCompactedAtOrder: null,
  };

  const r2Insp: SessionInspectionFull = {
    ...baseInsp,
    context: {
      ...baseInsp.context,
      stepPoints: [
        ...baseInsp.context.stepPoints,
        {
          ...baseInsp.context.turnPoints[1]!,
          pointId: "step:5",
          granularity: "step",
          order: 3,
          label: "S5",
          actionOrder: 5,
        },
      ],
      cacheDiagnostics: [
        {
          id: "cd-1",
          apiStepId: "api-1",
          stepOrder: 1,
          turnIndex: 1,
          timestamp: 1_001_000,
          actionId: "ep1:2",
          seqStart: 2,
          prevHitPercent: 92,
          currHitPercent: 18,
          dropPercent: 74,
          prevCacheReadTokens: 18_000,
          currCacheReadTokens: 3_600,
          reason: "model_switch",
          estimatedExtraInputTokens: 12_000,
          estimatedExtraCostUsd: 0.04,
          detail: "第 1 轮切换模型导致 KV Cache 失效",
        },
        {
          id: "cd-2",
          apiStepId: "api-2",
          stepOrder: 4,
          turnIndex: 4,
          timestamp: 1_204_000,
          actionId: "ep1:12",
          seqStart: 12,
          prevHitPercent: 88,
          currHitPercent: 21,
          dropPercent: 67,
          prevCacheReadTokens: 16_000,
          currCacheReadTokens: 3_800,
          reason: "ttl_or_eviction",
          estimatedExtraInputTokens: 9_000,
          estimatedExtraCostUsd: 0.03,
          detail: "第 4 轮超过缓存 TTL 窗口",
        },
      ],
      events: [
        ...baseInsp.context.events,
        {
          eventId: "ev-extra-1",
          kind: "heavy_output",
          turnKey: "turn:t4",
          turnIndex: 4,
          actionOrder: 4,
          actionId: "ep1:12",
          itemId: "item-bash-out",
          timestamp: 1_204_950,
          title: "前置大输出事件 A",
          source: "bash",
          deltaTokens: 4200,
          estimated: true,
        },
        {
          eventId: "ev-compact-latest",
          kind: "compaction",
          turnKey: "turn:t4",
          turnIndex: 4,
          actionOrder: 5,
          actionId: "ep1:14",
          itemId: null,
          timestamp: 1_205_500,
          title: "最新自动压缩",
          source: "auto",
          deltaTokens: -18_500,
          estimated: false,
        },
      ],
      items: [...baseInsp.context.items, latestOrderItem],
      highlights: [
        {
          id: "ctx-largest-item",
          tone: "warning",
          title: "最大单条载荷：轮末最大输出载荷",
          detail: "turn4-end.log",
          badge: "9.6K",
          targetCategory: "tool_output",
          targetActionOrder: 5,
          targetItemId: "item-turn4-end-largest",
        },
        {
          id: "ctx-compactions",
          tone: "ok",
          title: "已压缩 2 次",
          detail: "最近一次净变化 -18.5K",
          badge: "-18.5K",
          targetCategory: null,
          targetActionOrder: 5,
          targetItemId: null,
        },
        {
          id: "ctx-baseline-share",
          tone: "default",
          title: "系统提示词与工具基座",
          detail: "差值估算约 15.0K",
          badge: "62%",
          targetCategory: "baseline",
          targetActionOrder: 5,
          targetItemId: null,
        },
      ],
    },
  };

  setSubscriptionControl({ initialEvent: makeRichSnapshot() });
  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => r2Insp,
    [getAgentActionDetailRpc.name]: async () => makeBashActionDetail(false),
  });

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<SessionStatsPanel {...panelProps} />);
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  await act(async () => {
    findButton(root, "切换到上下文页签").props.onPress();
  });

  // 1. R2-P1 #4: Locate largest item at turn #4 endpoint (order 5), emit layout once -> switch step -> turn
  //    WITHOUT replaying unchanged onLayout events -> repeat largest-item highlight jump MUST hit exact item Y!
  await act(async () => {
    findButton(root, "上下文重点：最大单条载荷：轮末最大输出载荷").props.onPress();
  });
  const beforeInitialItemLayout = getScrollCalls().length;
  for (const viewNode of root.root.findAll(
    (n) => String(n.type) === "View" && typeof n.props.onLayout === "function" && n.props.style?.flex !== 1,
  )) {
    const hasBrowserSection =
      viewNode.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "上下文浏览器")).length > 0;
    const catHeaders = viewNode.findAll(
      (c) => String(c.type) === "Pressable" && String(c.props.accessibilityLabel ?? "").startsWith("折叠或展开类别："),
    );
    const cardButtons = viewNode.findAll(
      (c) => String(c.type) === "Pressable" && String(c.props.accessibilityLabel ?? "").startsWith("上下文条目："),
    );
    let y = 10;
    if (hasBrowserSection) y = 300;
    else if (catHeaders.length > 1) y = 60;
    else if (catHeaders.length === 1) {
      y = catHeaders[0]!.props.accessibilityLabel === "折叠或展开类别：工具返回结果" ? 20 : 210;
    } else if (
      cardButtons.some((b) => b.props.accessibilityLabel === "上下文条目：轮末最大输出载荷") &&
      viewNode.findAll((child) => child !== viewNode && String(child.type) === "View" && typeof child.props.onLayout === "function").length > 0
    ) {
      y = 32;
    } else if (cardButtons.length === 1 && cardButtons[0]!.props.accessibilityLabel === "上下文条目：轮末最大输出载荷") {
      y = 110;
    }
    await act(async () => {
      viewNode.props.onLayout({ nativeEvent: { layout: { x: 0, y, width: 360, height: 60 } } });
    });
  }
  const initialItemScrolls = getScrollCalls().slice(beforeInitialItemLayout) as Array<{ kind?: string; y?: number }>;
  // 300 + 60 + 20 + 32 + 110 - 56 = 466
  assert.ok(
    initialItemScrolls.some((s) => s.kind === "scrollView" && s.y === 466),
    `expected initial item jump to y=466, got ${JSON.stringify(initialItemScrolls)}`,
  );

  // Switch granularity step -> turn (same endpoint order 5, unchanged DOM layout; do NOT replay onLayout!)
  await act(async () => {
    findButton(root, "上下文粒度：按轮").props.onPress();
  });
  const beforeRepeatItemJump = getScrollCalls().length;
  await act(async () => {
    findButton(root, "上下文重点：最大单条载荷：轮末最大输出载荷").props.onPress();
  });
  const repeatItemScrolls = getScrollCalls().slice(beforeRepeatItemJump) as Array<{ kind?: string; y?: number }>;
  assert.ok(
    repeatItemScrolls.some((s) => s.kind === "scrollView" && s.y === 466),
    `repeat largest-item jump after step->turn switch must still scroll to exact item y=466 without replaying onLayout, got ${JSON.stringify(repeatItemScrolls)}`,
  );

  // 2. R2-P1 #3 (Compaction highlight): Targets the LATEST compaction event (order 5), selects it, and scrolls to its row!
  await act(async () => {
    findButton(root, "上下文重点：已压缩 2 次").props.onPress();
  });
  assert.equal(
    findButton(root, "变化事件：最新自动压缩").props.accessibilityState?.selected,
    true,
    "compaction highlight must select the latest compaction event matching targetActionOrder",
  );
  assert.equal(
    findButton(root, "变化事件：上下文自动压缩").props.accessibilityState?.selected,
    false,
    "earlier compaction event must NOT be selected by latest compaction highlight",
  );
  const beforeCompLayout = getScrollCalls().length;
  for (const viewNode of root.root.findAll(
    (n) => String(n.type) === "View" && typeof n.props.onLayout === "function" && n.props.style?.flex !== 1,
  )) {
    const hasEventsHeader =
      viewNode.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "变化原因")).length > 0;
    const eventButtons = viewNode.findAll(
      (c) => String(c.type) === "Pressable" && String(c.props.accessibilityLabel ?? "").startsWith("变化事件："),
    );
    let y = 0;
    if (hasEventsHeader) y = 20;
    else if (eventButtons.length > 1) y = 84;
    else if (eventButtons.length === 1 && eventButtons[0]!.props.accessibilityLabel === "变化事件：最新自动压缩") {
      y = 260;
    } else {
      y = 40;
    }
    await act(async () => {
      viewNode.props.onLayout({ nativeEvent: { layout: { x: 0, y, width: 360, height: 52 } } });
    });
  }
  const compScrolls = getScrollCalls().slice(beforeCompLayout) as Array<{ kind?: string; y?: number }>;
  // 20 + 84 + 260 - 36 = 328
  assert.ok(
    compScrolls.some((s) => s.kind === "scrollView" && s.y === 328),
    `compaction highlight must scroll to measured latest compaction row y=328, got ${JSON.stringify(compScrolls)}`,
  );
  // Repeated compaction highlight click (without replaying onLayout) must scroll again to y=328 and keep selection!
  const beforeRepeatCompJump = getScrollCalls().length;
  await act(async () => {
    findButton(root, "上下文重点：已压缩 2 次").props.onPress();
  });
  const repeatCompScrolls = getScrollCalls().slice(beforeRepeatCompJump) as Array<{ kind?: string; y?: number }>;
  assert.ok(
    repeatCompScrolls.some((s) => s.kind === "scrollView" && s.y === 328),
    `repeated compaction highlight jump must scroll again to y=328, got ${JSON.stringify(repeatCompScrolls)}`,
  );
  assert.equal(findButton(root, "变化事件：最新自动压缩").props.accessibilityState?.selected, true);

  // R3-P1: Switching to compatible `上下文压缩` filter and re-clicking compaction highlight without replaying onLayout must retain row offset!
  await act(async () => {
    findButton(root, "筛选变化原因：上下文压缩").props.onPress();
  });
  const beforeCompatFilterCompJump = getScrollCalls().length;
  await act(async () => {
    findButton(root, "上下文重点：已压缩 2 次").props.onPress();
  });
  const compatFilterCompScrolls = getScrollCalls().slice(beforeCompatFilterCompJump) as Array<{ kind?: string; y?: number }>;
  assert.ok(
    compatFilterCompScrolls.some((s) => s.kind === "scrollView" && s.y === 328),
    `compaction highlight after compatible 上下文压缩 filter transition must preserve measured row offset y=328, got ${JSON.stringify(compatFilterCompScrolls)}`,
  );

  // 3. R2-P1 #3 (Baseline highlight): Scrolls past preceding KV Cache diagnostics directly to 系统与工具基座!
  await act(async () => {
    findButton(root, "上下文重点：系统提示词与工具基座").props.onPress();
  });
  assert.ok(strings(root).includes("KV Cache 失效根因诊断"));
  const baselineCardView = root.root.findAll(
    (n) =>
      String(n.type) === "View" &&
      typeof n.props.onLayout === "function" &&
      n.props.style?.flex !== 1 &&
      n.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "系统与工具基座")).length > 0,
  )[0]!;
  const beforeBaselineLayout = getScrollCalls().length;
  await act(async () => {
    baselineCardView.props.onLayout({ nativeEvent: { layout: { x: 0, y: 420, width: 360, height: 220 } } });
  });
  const baselineScrolls = getScrollCalls().slice(beforeBaselineLayout) as Array<{ kind?: string; y?: number }>;
  // 420 - 16 = 404
  assert.ok(
    baselineScrolls.some((s) => s.kind === "scrollView" && s.y === 404),
    `baseline highlight must scroll past cache diagnostics to baseline section y=404, got ${JSON.stringify(baselineScrolls)}`,
  );
  // Repeated baseline highlight click without replaying onLayout must scroll again to y=404!
  const beforeRepeatBaselineJump = getScrollCalls().length;
  await act(async () => {
    findButton(root, "上下文重点：系统提示词与工具基座").props.onPress();
  });
  const repeatBaselineScrolls = getScrollCalls().slice(beforeRepeatBaselineJump) as Array<{ kind?: string; y?: number }>;
  assert.ok(
    repeatBaselineScrolls.some((s) => s.kind === "scrollView" && s.y === 404),
    `repeated baseline highlight jump must scroll again to y=404, got ${JSON.stringify(repeatBaselineScrolls)}`,
  );
});

test("session-stats: historical anchored baseline toggle & zero-jump overlay inspector drawer", async (t) => {
  resetHostStubs();
  const baseInsp = makeRichInspection();
  // Give Turn #1 its own independent measured window anchor (21.1K = 20.7K baseline + 400 visible)
  // while Step S1 remains unanchored (baseline=0, reportedWindowUsedTokens=null).
  const uxInsp: SessionInspectionFull = {
    ...baseInsp,
    timeline: {
      ...baseInsp.timeline,
      actions: [
        ...baseInsp.timeline.actions,
        { ...baseInsp.timeline.actions[0]!, actionId: "ep1:21", actionOrder: 6, turnKey: "turn:t4", turnIndex: 4, turnActionIndex: 4, name: "extra_step_4", seqStart: 21, seqEnd: 21 },
        { ...baseInsp.timeline.actions[0]!, actionId: "ep1:22", actionOrder: 7, turnKey: "turn:t4", turnIndex: 4, turnActionIndex: 5, name: "extra_step_5", seqStart: 22, seqEnd: 22 },
        { ...baseInsp.timeline.actions[0]!, actionId: "ep1:23", actionOrder: 8, turnKey: "turn:t4", turnIndex: 4, turnActionIndex: 6, name: "bottom_action", seqStart: 23, seqEnd: 23 },
      ],
    },
    context: {
      ...baseInsp.context,
      turnPoints: [
        {
          ...baseInsp.context.turnPoints[0]!,
          totalVisibleTokens: 400,
          totalEstimatedWindowTokens: 21_100,
          reportedWindowUsedTokens: 21_100,
          categories: {
            baseline: 20_700,
            user: 80,
            tool_output: 60,
            tool_input: 20,
            assistant: 120,
            reasoning: 120,
            injected: 0,
          },
        },
        baseInsp.context.turnPoints[1]!,
      ],
    },
  };

  setSubscriptionControl({ initialEvent: makeRichSnapshot() });
  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => uxInsp,
    [getAgentActionDetailRpc.name]: async () => makeBashActionDetail(false),
  });

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<SessionStatsPanel {...panelProps} />);
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  // --- PART A: Historical anchored baseline consistency & dialogue-only vs include-baseline toggle ---
  await act(async () => {
    findButton(root, "切换到上下文页签").props.onPress();
  });
  // Default `仅看对话` mode: shows `窗 21.1K` caption and visible token count `400` on Turn #1!
  assert.equal(findButton(root, "上下文柱图口径：仅看对话").props.accessibilityState?.selected, true);
  assert.ok(strings(root).includes("窗 21.1K"), "default dialogue-only mode must still annotate window total 窗 21.1K");
  assert.ok(strings(root).includes("400"), "default dialogue-only mode must show visible dialogue token value 400");

  // Pin Turn #1 -> composition MUST reflect Turn #1's measured 20.7K baseline (consistent with Turn #1's 21.1K anchor)!
  await act(async () => {
    findButton(root, "上下文时间线节点 #1").props.onPress();
  });
  const pinnedTurn1Text = strings(root);
  assert.ok(pinnedTurn1Text.includes("已锚定该轮实测窗口基座"), "anchored historical turn banner must indicate measured turn baseline");
  assert.ok(pinnedTurn1Text.includes("20.7K"), "anchored historical turn composition must include its measured 20.7K baseline");
  assert.ok(pinnedTurn1Text.includes("窗口 21.1K"), "anchored historical turn header must show measured window 21.1K");

  // Toggle `含基座` -> hides `窗 ` prefix and displays full anchored 21.1K bar scale!
  await act(async () => {
    findButton(root, "上下文柱图口径：含基座").props.onPress();
  });
  assert.equal(findButton(root, "上下文柱图口径：含基座").props.accessibilityState?.selected, true);
  assert.equal(strings(root).includes("窗 21.1K"), false, "include-baseline mode displays full 21.1K directly without 窗 prefix");
  assert.ok(strings(root).includes("21.1K"));

  // Switch to unanchored Step S1 -> MUST NOT fabricate 20.7K or latest 15.0K baseline!
  await act(async () => {
    findButton(root, "上下文粒度：按步").props.onPress();
  });
  await act(async () => {
    findButton(root, "上下文时间线节点 S1").props.onPress();
  });
  const unanchoredS1Text = strings(root);
  assert.ok(unanchoredS1Text.includes("该节点无独立窗口锚点"), "unanchored step banner must state no independent window anchor");
  assert.equal(unanchoredS1Text.includes("20.7K"), false, "unanchored step must not inherit Turn 1 baseline");
  assert.equal(unanchoredS1Text.includes("15.0K"), false, "unanchored step must not fabricate latest baseline");

  // --- PART B: ContextTab floating overlay drawer locks cockpit height & avoids jumping on visible items ---
  await act(async () => {
    findButton(root, "回到最新上下文状态").props.onPress();
  });
  const ctxRootView = root.root.findAll(
    (n) => String(n.type) === "View" && typeof n.props.onLayout === "function" && n.props.style?.flex === 1,
  )[0]!;
  await act(async () => {
    ctxRootView.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 460, height: 640 } } });
  });
  const getDirectViewPanes = (parent: ReturnType<typeof findButton>) =>
    parent.children
      .filter((ch): ch is ReturnType<typeof findButton> => typeof ch === "object" && ch !== null)
      .map((ch) => (String(ch.type) === "View" ? ch : ch.findAll((n) => String(n.type) === "View")[0]!))
      .filter(Boolean);

  const ctxCockpitBefore = getDirectViewPanes(ctxRootView)[0]!;
  const ctxCockpitMaxBefore = ctxCockpitBefore.props.style.maxHeight;
  const ctxMainScroll = root.root.findAll(
    (n) =>
      String(n.type) === "ScrollView" &&
      typeof n.props.onScroll === "function" &&
      n.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "上下文浏览器")).length > 0,
  )[0]!;
  const ctxPaddingBottomBefore = ctxMainScroll.props.contentContainerStyle.paddingBottom;

  // Measure Context main ScrollView viewport = 380px, drawer estimate = 225px -> safeVisibleH = 155px ([4, 147])
  await act(async () => {
    ctxMainScroll.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 440, height: 380 } } });
  });
  for (const viewNode of root.root.findAll(
    (n) => String(n.type) === "View" && typeof n.props.onLayout === "function" && n.props.style?.flex !== 1,
  )) {
    const hasBrowserSection =
      viewNode.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "上下文浏览器")).length > 0;
    const catHeaders = viewNode.findAll(
      (c) => String(c.type) === "Pressable" && String(c.props.accessibilityLabel ?? "").startsWith("折叠或展开类别："),
    );
    const cardButtons = viewNode.findAll(
      (c) => String(c.type) === "Pressable" && String(c.props.accessibilityLabel ?? "").startsWith("上下文条目："),
    );
    let y = 0;
    if (hasBrowserSection) y = 40;
    else if (catHeaders.length > 1) y = 20;
    else if (catHeaders.length === 1) {
      y = catHeaders[0]!.props.accessibilityLabel === "折叠或展开类别：工具返回结果" ? 0 : 220;
    } else if (
      cardButtons.length >= 1 &&
      viewNode.findAll((child) => child !== viewNode && String(child.type) === "View" && typeof child.props.onLayout === "function").length > 0
    ) {
      y = 20;
    } else if (cardButtons.length === 1 && cardButtons[0]!.props.accessibilityLabel === "上下文条目：bash 返回结果") {
      // top = 40 + 20 + 0 + 20 + 10 = 90, bottom = 144 -> fully inside [4, 147]!
      y = 10;
    } else if (cardButtons.length === 1 && cardButtons[0]!.props.accessibilityLabel === "上下文条目：用户消息 #4") {
      // top = 40 + 20 + 220 + 20 + 10 = 310, bottom = 364 -> obscured by floating drawer!
      y = 10;
    }
    await act(async () => {
      viewNode.props.onLayout({ nativeEvent: { layout: { x: 0, y, width: 420, height: 54 } } });
    });
  }

  // Click visible item (`bash 返回结果` at [90..144]) -> ZERO scroll, locked cockpit height, overlay drawer!
  const ctxScrollsBeforeVisible = getScrollCalls().length;
  await act(async () => {
    findButton(root, "上下文条目：bash 返回结果").props.onPress();
  });
  assert.equal(
    getScrollCalls().slice(ctxScrollsBeforeVisible).length,
    0,
    "selecting an already-visible Context Browser item must produce ZERO scroll jumps",
  );
  assert.equal(getDirectViewPanes(ctxRootView)[0]!.props.style.maxHeight, ctxCockpitMaxBefore);
  assert.equal(ctxMainScroll.props.contentContainerStyle.paddingBottom, ctxPaddingBottomBefore);

  // Click obscured bottom item (`用户消息 #4` at [310..364]) -> gentle minimal scroll (364 - 155 + 12 = 221)!
  const ctxScrollsBeforeObscured = getScrollCalls().length;
  await act(async () => {
    findButton(root, "上下文条目：用户消息 #4").props.onPress();
  });
  const ctxObscuredScrolls = getScrollCalls().slice(ctxScrollsBeforeObscured) as Array<{ kind?: string; y?: number }>;
  assert.ok(
    ctxObscuredScrolls.some((s) => s.kind === "scrollView" && s.y === 221),
    `selecting an obscured bottom Context item must gently scroll minimal delta y=221, got ${JSON.stringify(ctxObscuredScrolls)}`,
  );

  // Close drawer -> ZERO scroll snapback & locked paddingBottom/cockpit!
  const ctxScrollsBeforeClose = getScrollCalls().length;
  await act(async () => {
    findButton(root, "收起动作详情").props.onPress();
  });
  assert.equal(getScrollCalls().slice(ctxScrollsBeforeClose).length, 0);
  assert.equal(getDirectViewPanes(ctxRootView)[0]!.props.style.maxHeight, ctxCockpitMaxBefore);
  assert.equal(ctxMainScroll.props.contentContainerStyle.paddingBottom, ctxPaddingBottomBefore);

  // --- PART C: TimelineTab floating overlay drawer locks cockpit height & avoids jumping on visible swimlane/ledger rows ---
  await act(async () => {
    findButton(root, "切换到时间轴页签").props.onPress();
  });
  const tlRoot = root.root.findAll(
    (n) => String(n.type) === "View" && typeof n.props.onLayout === "function" && n.props.style?.flex === 1,
  )[0]!;
  await act(async () => {
    tlRoot.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 460, height: 640 } } });
  });
  const tlCockpitBefore = getDirectViewPanes(tlRoot)[0]!;
  const tlCockpitMaxBefore = tlCockpitBefore.props.style.maxHeight;
  const tlFlatList = root.root.findAll((n) => String(n.type) === "FlatList")[0]!;
  const tlPaddingBottomBefore = tlFlatList.props.contentContainerStyle.paddingBottom;

  // Measure FlatList viewport = 380px, scrollY = 0 -> safeVisibleH = 380 - 225 = 155px ([4, 147])
  await act(async () => {
    tlFlatList.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 440, height: 380 } } });
  });

  // Click visible swimlane block #1.1 (`read_file`, row idx 1: turn hdr 39 + action 52 -> [39..91] inside [4..147]!) -> ZERO FlatList scroll!
  const tlScrollsBeforeVisible = getScrollCalls().length;
  await act(async () => {
    findButton(root, "时间轴块 #1.1 read_file").props.onPress();
  });
  const tlVisibleFlatListScrolls = (
    getScrollCalls().slice(tlScrollsBeforeVisible) as Array<{ index?: number; offset?: number }>
  ).filter((s) => typeof s.index === "number" || typeof s.offset === "number");
  assert.equal(
    tlVisibleFlatListScrolls.length,
    0,
    `clicking swimlane block whose ledger row is already visible above drawer must NOT jump FlatList, got ${JSON.stringify(tlVisibleFlatListScrolls)}`,
  );
  assert.equal(getDirectViewPanes(tlRoot)[0]!.props.style.maxHeight, tlCockpitMaxBefore);
  assert.equal(tlFlatList.props.contentContainerStyle.paddingBottom, tlPaddingBottomBefore);

  // Click obscured bottom row (`bottom_action`, way below 155px) -> gently reveals via scrollToOffset (NOT scrollToIndex recenter!)
  const tlScrollsBeforeBottom = getScrollCalls().length;
  await act(async () => {
    findButton(root, "时间轴块 #4.6 bottom_action").props.onPress();
  });
  const tlBottomFlatListScrolls = (
    getScrollCalls().slice(tlScrollsBeforeBottom) as Array<{ index?: number; offset?: number }>
  ).filter((s) => typeof s.index === "number" || typeof s.offset === "number");
  assert.ok(
    tlBottomFlatListScrolls.some((s) => typeof s.offset === "number" && s.offset > 0),
    `clicking obscured bottom swimlane block must gently scroll via scrollToOffset, got ${JSON.stringify(tlBottomFlatListScrolls)}`,
  );
  assert.equal(
    tlBottomFlatListScrolls.some((s) => typeof s.index === "number"),
    false,
    "measured FlatList reveal must NOT call scrollToIndex recenter",
  );

  // Toggle-deselect same block -> ZERO FlatList scroll snapback & locked cockpit/paddingBottom!
  const tlScrollsBeforeDeselect = getScrollCalls().length;
  await act(async () => {
    findButton(root, "时间轴块 #4.6 bottom_action").props.onPress();
  });
  const tlDeselectFlatListScrolls = (
    getScrollCalls().slice(tlScrollsBeforeDeselect) as Array<{ index?: number; offset?: number }>
  ).filter((s) => typeof s.index === "number" || typeof s.offset === "number");
  assert.equal(tlDeselectFlatListScrolls.length, 0);
  assert.equal(getDirectViewPanes(tlRoot)[0]!.props.style.maxHeight, tlCockpitMaxBefore);
  assert.equal(tlFlatList.props.contentContainerStyle.paddingBottom, tlPaddingBottomBefore);
});

test("session-stats: round-2 gate-b regressions — whitebox latest agreement, measured-only captions, exact virtualized offsets, delayed drawer growth & zero-jump polish", async (t) => {
  resetHostStubs();
  const baseInsp = makeRichInspection();

  // Build 105 Timeline actions (105 unmounted virtualized rows) + whitebox latest turn disagreement scenario
  const manyActions = Array.from({ length: 105 }, (_, i) => ({
    ...baseInsp.timeline.actions[0]!,
    actionId: `ep1:bulk:${i + 1}`,
    actionOrder: i + 1,
    turnKey: "turn:t1",
    turnIndex: 1,
    turnActionIndex: i + 1,
    name: i === 104 ? "distant_action_105" : `bulk_step_${i + 1}`,
    seqStart: i + 1,
    seqEnd: i + 1,
  }));

  // Whitebox Pi session: latest Composition has baseline=15K + 400 visible = 15.4K,
  // while latest turnPoint carries residual baseline=20.7K & reportedWindowUsedTokens=21.1K.
  // Also include a historical step with reportedWindowUsedTokens (1_800) <= totalVisibleTokens (2_100) and baseline=0,
  // and a latest step with totalEstimatedWindowTokens=15_400 but reportedWindowUsedTokens=null (estimate only!).
  const whiteboxInsp: SessionInspectionFull = {
    ...baseInsp,
    timeline: {
      ...baseInsp.timeline,
      turns: [baseInsp.timeline.turns[0]!],
      actions: manyActions,
    },
    context: {
      ...baseInsp.context,
      baselineTokens: 15_000,
      baselineReason: "whitebox_sections",
      windowUsedTokens: 21_100,
      currentComposition: [
        { category: "baseline", tokens: 15_000, sharePercent: 97.4, windowPercent: 7.5, itemCount: 1, deltaTokens: 0, deltaItems: 0, estimated: true },
        { category: "user", tokens: 400, sharePercent: 2.6, windowPercent: 0.2, itemCount: 1, deltaTokens: 400, deltaItems: 1, estimated: true },
        { category: "tool_output", tokens: 0, sharePercent: 0, windowPercent: 0, itemCount: 0, deltaTokens: 0, deltaItems: 0, estimated: true },
        { category: "tool_input", tokens: 0, sharePercent: 0, windowPercent: 0, itemCount: 0, deltaTokens: 0, deltaItems: 0, estimated: true },
        { category: "assistant", tokens: 0, sharePercent: 0, windowPercent: 0, itemCount: 0, deltaTokens: 0, deltaItems: 0, estimated: true },
        { category: "reasoning", tokens: 0, sharePercent: 0, windowPercent: 0, itemCount: 0, deltaTokens: 0, deltaItems: 0, estimated: true },
        { category: "injected", tokens: 0, sharePercent: 0, windowPercent: 0, itemCount: 0, deltaTokens: 0, deltaItems: 0, estimated: true },
      ],
      turnPoints: [
        {
          ...baseInsp.context.turnPoints[1]!,
          pointId: "turn:1",
          turnKey: "turn:t1",
          turnIndex: 1,
          actionOrder: 105,
          label: "#1",
          totalVisibleTokens: 400,
          totalEstimatedWindowTokens: 21_100,
          reportedWindowUsedTokens: 21_100,
          categories: { baseline: 20_700, user: 400, tool_output: 0, tool_input: 0, assistant: 0, reasoning: 0, injected: 0 },
        },
      ],
      stepPoints: [
        {
          ...baseInsp.context.stepPoints[0]!,
          pointId: "step:1",
          turnKey: "turn:t1",
          turnIndex: 1,
          actionOrder: 1,
          label: "S1",
          totalVisibleTokens: 2_100,
          totalEstimatedWindowTokens: 1_800,
          reportedWindowUsedTokens: 1_800, // measured occupancy <= visible estimate, baseline=0!
          categories: { baseline: 0, user: 2_100, tool_output: 0, tool_input: 0, assistant: 0, reasoning: 0, injected: 0 },
        },
        {
          ...baseInsp.context.stepPoints[1]!,
          pointId: "step:105",
          turnKey: "turn:t1",
          turnIndex: 1,
          actionOrder: 105,
          label: "S105",
          totalVisibleTokens: 400,
          totalEstimatedWindowTokens: 15_400,
          reportedWindowUsedTokens: null, // estimate only, NOT reported!
          categories: { baseline: 15_000, user: 400, tool_output: 0, tool_input: 0, assistant: 0, reasoning: 0, injected: 0 },
        },
      ],
      items: [
        {
          ...baseInsp.context.items[0]!,
          itemId: "item-wb-1",
          actionId: "ep1:bulk:1",
          actionOrder: 1,
          turnKey: "turn:t1",
          turnIndex: 1,
          category: "user",
          title: "白盒测试条目",
          tokens: 400,
          estimatedCompactedAtOrder: null,
        },
      ],
      highlights: [
        {
          id: "ctx-baseline-share",
          tone: "default",
          title: "系统提示词与工具基座",
          detail: "白盒解析约 15.0K",
          badge: "97%",
          targetCategory: "baseline",
          targetActionOrder: 105,
          targetItemId: null,
        },
      ],
    },
  };

  setSubscriptionControl({ initialEvent: makeRichSnapshot() });
  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => whiteboxInsp,
    [getAgentActionDetailRpc.name]: async () => makeBashActionDetail(false),
  });

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<SessionStatsPanel {...panelProps} />);
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  // 1. P1 #1: Latest-turn `含基座` agrees with whitebox Composition (15.4K) and keeps reported `窗 21.1K` separate!
  await act(async () => {
    findButton(root, "切换到上下文页签").props.onPress();
  });
  await act(async () => {
    findButton(root, "上下文柱图口径：含基座").props.onPress();
  });
  const latestIncludeBaseText = strings(root);
  assert.ok(latestIncludeBaseText.includes("合计 15.4K Token"));
  assert.ok(latestIncludeBaseText.includes("窗 21.1K"), "reported window occupancy stays shown separately when differing from whitebox composition");
  // Latest turn bar button text must show 15.4K (matching Composition), NOT 21.1K as bar total!
  const latestBarNode = findButton(root, "上下文时间线节点 #1");
  const latestBarStrings = latestBarNode
    .findAll((c) => String(c.type) === "Text")
    .flatMap((c) => c.children)
    .filter((ch): ch is string => typeof ch === "string");
  assert.ok(latestBarStrings.includes("15.4K"), `latest turn bar must match Composition 15.4K, got ${JSON.stringify(latestBarStrings)}`);

  // 2. P1 #2: Measured captions strictly gated on reportedWindowUsedTokens (S1 shows `窗 1.80K` + consistent wording; S105 with null reportedWindowUsedTokens does NOT fabricate `窗 15.4K`!)
  await act(async () => {
    findButton(root, "上下文柱图口径：仅看对话").props.onPress();
    findButton(root, "上下文粒度：按步").props.onPress();
  });
  const s1BarNode = findButton(root, "上下文时间线节点 S1");
  const s105BarNode = findButton(root, "上下文时间线节点 S105");
  const s1BarStrings = s1BarNode
    .findAll((c) => String(c.type) === "Text")
    .flatMap((c) => c.children)
    .filter((ch): ch is string => typeof ch === "string");
  const s105BarStrings = s105BarNode
    .findAll((c) => String(c.type) === "Text")
    .flatMap((c) => c.children)
    .filter((ch): ch is string => typeof ch === "string");
  assert.ok(s1BarStrings.includes("窗 1.80K"), `measured historical step S1 <= visible must keep 窗 1.80K, got ${JSON.stringify(s1BarStrings)}`);
  assert.equal(
    s105BarStrings.some((s) => s.startsWith("窗 ")),
    false,
    `unreported estimate-only step S105 must NOT fabricate 窗 caption, got ${JSON.stringify(s105BarStrings)}`,
  );
  // Bar baseline alignment regression: cards with and without `窗` caption / selection / milestone flag must share identical vertical slot heights & top inset!
  const getBarSlotHeights = (btn: ReturnType<typeof findButton>) =>
    btn.children
      .filter((ch): ch is ReturnType<typeof findButton> => typeof ch === "object" && ch !== null)
      .map((ch) => (String(ch.type) === "View" ? ch : ch.findAll((n) => String(n.type) === "View")[0]!))
      .map((v) => v?.props?.style?.height);
  assert.equal(
    s1BarNode.props.style.borderWidth + s1BarNode.props.style.paddingVertical,
    s105BarNode.props.style.borderWidth + s105BarNode.props.style.paddingVertical,
    "selected and unselected bar cards must have identical top border+padding inset so bar baselines align",
  );
  assert.deepEqual(
    getBarSlotHeights(s1BarNode),
    getBarSlotHeights(s105BarNode),
    "cards with and without 窗 caption or milestone flags must reserve identical fixed vertical slot heights",
  );
  await act(async () => {
    findButton(root, "上下文时间线节点 S1").props.onPress();
  });
  const s1PinnedText = strings(root);
  assert.ok(s1PinnedText.includes("窗口 1.80K"));
  assert.ok(s1PinnedText.includes("已记录该步实测窗口占用"), "banner must not contradict 窗口 1.80K with 该节点无独立窗口锚点");
  assert.equal(s1PinnedText.includes("该节点无独立窗口锚点"), false);

  // 3. P2 #3: While pinned on S1, clicking an already-visible browser item MUST NOT recenter horizontal timelineScrollRef!
  const scrollsBeforeBrowserTap = getScrollCalls().length;
  await act(async () => {
    findButton(root, "上下文条目：白盒测试条目").props.onPress();
  });
  const horizAfterBrowserTap = (
    getScrollCalls().slice(scrollsBeforeBrowserTap) as Array<{ kind?: string; x?: number }>
  ).filter((s) => s.kind === "scrollView" && typeof s.x === "number");
  assert.equal(
    horizAfterBrowserTap.length,
    0,
    `clicking visible browser item must NOT recenter horizontal timelineScrollRef, got ${JSON.stringify(horizAfterBrowserTap)}`,
  );
  await act(async () => {
    findButton(root, "收起动作详情").props.onPress();
  });

  // 4. P2 #2: Baseline highlight on measured viewport does NOT scroll when baseline section is ALREADY visible!
  const ctxMainScroll = root.root.findAll(
    (n) => String(n.type) === "ScrollView" && typeof n.props.onScroll === "function" && n.props.scrollEventThrottle === 16,
  )[0]!;
  await act(async () => {
    ctxMainScroll.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 440, height: 380 } } });
  });
  await act(async () => {
    findButton(root, "上下文重点：系统提示词与工具基座").props.onPress();
  });
  const baselineView = root.root.findAll(
    (n) =>
      String(n.type) === "View" &&
      typeof n.props.onLayout === "function" &&
      n.props.style?.flex !== 1 &&
      n.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "系统与工具基座")).length > 0,
  )[0]!;
  // Baseline at y=120 inside 380px viewport (curY=0) -> already visible!
  const scrollsBeforeVisibleBaseline = getScrollCalls().length;
  await act(async () => {
    baselineView.props.onLayout({ nativeEvent: { layout: { x: 0, y: 120, width: 420, height: 180 } } });
  });
  assert.equal(
    getScrollCalls().slice(scrollsBeforeVisibleBaseline).length,
    0,
    "baseline highlight must NOT jump ScrollView when baseline section is already visible in measured viewport",
  );

  // 5. P1 #3 & P1 #4 & P2 #1: Timeline exact getItemLayout across 105 virtualized rows + delayed drawer growth + short 400px compact cap!
  await act(async () => {
    findButton(root, "切换到时间轴页签").props.onPress();
  });
  const tlRoot = root.root.findAll(
    (n) => String(n.type) === "View" && typeof n.props.onLayout === "function" && n.props.style?.flex === 1,
  )[0]!;
  await act(async () => {
    tlRoot.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 400 } } });
  });
  const tlFlatList = root.root.findAll((n) => String(n.type) === "FlatList")[0]!;
  assert.equal(typeof tlFlatList.props.getItemLayout, "function", "Timeline FlatList must provide exact getItemLayout");
  // Verify exact 105th row offset: 1 turn slot (37) + 104 action slots (104 * 57 = 5928) = 5965!
  const layout105 = tlFlatList.props.getItemLayout(null, 105);
  assert.equal(layout105.offset, 37 + 104 * 57);
  assert.equal(layout105.length, 57);

  // Measure 800px noncompact tab (drawerMaxHeight = 288px, estimate = 225px) & 405px FlatList viewport!
  await act(async () => {
    tlRoot.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 460, height: 800 } } });
    tlFlatList.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 440, height: 405 } } });
  });
  const findOverlayDrawer = () =>
    tlRoot.children
      .filter((ch): ch is ReturnType<typeof findButton> => typeof ch === "object" && ch !== null)
      .map((ch) => (String(ch.type) === "View" ? ch : ch.findAll((n) => String(n.type) === "View")[0]!))
      .find((v) => v?.props?.style?.position === "absolute");

  // (a) Select obscured row #1.8 (index 8 -> offset = 37 + 7*57 = 436, bottom = 488), triggers animated scroll to targetY = 320!
  //     Emit intermediate animated onScroll frames (140 -> near-destination 317 -> final 320) -> MUST NOT cancel delayed-growth reveal!
  //     Wait past 85ms settle window, finish animation (317 -> 320), then grow drawer 120px -> 288px (within 288px max) -> MUST gently nudge!
  await act(async () => {
    findButton(root, "动作行 #1.8 bulk_step_8").props.onPress();
  });
  const drawer = findOverlayDrawer()!;
  assert.ok(drawer, "overlay drawer must mount");
  await act(async () => {
    drawer.props.onLayout({ nativeEvent: { layout: { x: 0, y: 680, width: 460, height: 120 } } });
    tlFlatList.props.onScroll({ nativeEvent: { contentOffset: { y: 140 } } });
  });
  await new Promise((resolve) => setTimeout(resolve, 110));
  await act(async () => {
    tlFlatList.props.onScroll({ nativeEvent: { contentOffset: { y: 317 } } });
    tlFlatList.props.onScroll({ nativeEvent: { contentOffset: { y: 320 } } });
  });
  const scrollsBeforeLateGrowth = getScrollCalls().length;
  await act(async () => {
    drawer.props.onLayout({ nativeEvent: { layout: { x: 0, y: 512, width: 460, height: 288 } } });
  });
  const lateGrowthScrolls = (
    getScrollCalls().slice(scrollsBeforeLateGrowth) as Array<{ offset?: number }>
  ).filter((s) => typeof s.offset === "number");
  assert.ok(
    lateGrowthScrolls.length > 0,
    `intermediate animated onScroll must NOT disarm delayed drawer growth (>85ms) reveal, got ${JSON.stringify(lateGrowthScrolls)}`,
  );

  // (b) Same-height drawer replacement while open (drawer stays mounted at 288px, NO new onLayout):
  //     Scroll back to y=0 manually, then click row #1.2 (offset = 37 + 57 = 94, bottom = 146).
  //     With actual 288px drawer (safeVisibleH = 405 - 288 = 117px < 146), MUST reveal row #1.2 instead of falling back to 225px estimate!
  await act(async () => {
    tlFlatList.props.onScrollBeginDrag();
    tlFlatList.props.onScroll({ nativeEvent: { contentOffset: { y: 0 } } });
  });
  const scrollsBeforeSameHeightReplace = getScrollCalls().length;
  await act(async () => {
    findButton(root, "动作行 #1.2 bulk_step_2").props.onPress();
  });
  const sameHeightReplaceScrolls = (
    getScrollCalls().slice(scrollsBeforeSameHeightReplace) as Array<{ offset?: number }>
  ).filter((s) => typeof s.offset === "number");
  assert.ok(
    sameHeightReplaceScrolls.some((s) => s.offset === 41),
    `replacing selection while 288px drawer stays mounted must preserve 288px height and reveal [94..146] to y=41, got ${JSON.stringify(sameHeightReplaceScrolls)}`,
  );

  // (c) Manual drag within 85ms cancels BOTH settle timer AND delayed drawer growth!
  await act(async () => {
    tlFlatList.props.onScrollBeginDrag();
    tlFlatList.props.onScroll({ nativeEvent: { contentOffset: { y: 600 } } });
  });
  const scrollsAfterManualDrag = getScrollCalls().length;
  await new Promise((resolve) => setTimeout(resolve, 110));
  assert.equal(
    (getScrollCalls().slice(scrollsAfterManualDrag) as Array<{ offset?: number }>).filter(
      (s) => typeof s.offset === "number",
    ).length,
    0,
    "manual drag within 85ms must cancel pending settle timer (zero pull-back)",
  );
  await act(async () => {
    drawer.props.onLayout({ nativeEvent: { layout: { x: 0, y: 508, width: 460, height: 292 } } });
  });
  assert.equal(
    (getScrollCalls().slice(scrollsAfterManualDrag) as Array<{ offset?: number }>).filter(
      (s) => typeof s.offset === "number",
    ).length,
    0,
    "manual user scroll must cancel active reveal so late drawer growth never hijacks scroll position",
  );
});

test("session-stats: B2 adaptive swimlane eliminates inner vertical scroll, merges turn filter into ruler (with collapsed fallback), and renders concurrent sibling switcher in overlay drawer", async (t) => {
  resetHostStubs();
  setSettingsState(readySettings());

  const baseInsp = makeRichInspection();
  const baseTurn = baseInsp.timeline.turns[0]!;
  const baseAct = {
    ...baseInsp.timeline.actions[0]!,
    itemType: "tool_call",
    status: "completed" as const,
    callId: null,
    target: "",
    previewExcerpt: "",
    ttftMs: null,
    tps: null,
    tpsSource: null,
    exitCode: null,
    checkKind: null,
    linesAdded: 0,
    linesRemoved: 0,
    estimatedTokens: 120,
    timingSource: "observed" as const,
    attachmentCount: 0,
    hasDetail: true,
  };
  const b2Inspection: SessionInspectionFull = {
    ...baseInsp,
    agentId: "agent-b2-swimlane",
    timeline: {
      ...baseInsp.timeline,
      highlights: [],
      turns: [
        { ...baseTurn, turnKey: "turn:t1", turnIndex: 1, startedAt: 1000, endedAt: 3000, durationMs: 2000, actionCount: 6, toolCount: 5, failedCount: 1 },
        { ...baseTurn, turnKey: "turn:t2", turnIndex: 2, startedAt: 3200, endedAt: 5200, durationMs: 2000, actionCount: 2, toolCount: 2, failedCount: 0 },
        // Empty turn with 0 actions (e.g., empty assistant chunk): must be excluded consistently across ruler, reset count, and collapsed strip!
        { ...baseTurn, turnKey: "turn:t3-empty", turnIndex: 3, startedAt: 5300, endedAt: 5400, durationMs: 100, actionCount: 0, toolCount: 0, failedCount: 0 },
      ],
      actions: [
        {
          ...baseAct,
          actionId: "e1:t1-think",
          actionOrder: 1,
          turnKey: "turn:t1",
          turnIndex: 1,
          turnActionIndex: 1,
          itemType: "thought",
          axis: "thinking",
          name: "模型思考",
          summary: "规划并发读取",
          startedAt: 1000,
          endedAt: 1400,
          durationMs: 400,
          seqStart: 1,
          seqEnd: 1,
        },
        ...Array.from({ length: 5 }, (_, i) => ({
          ...baseAct,
          actionId: `e1:t1-read-${i}`,
          actionOrder: i + 2,
          turnKey: "turn:t1",
          turnIndex: 1,
          turnActionIndex: i + 2,
          axis: "read" as const,
          name: "read_file",
          target: `src/file-${i}.ts`,
          status: i === 2 ? ("failed" as const) : ("completed" as const),
          summary: `src/file-${i}.ts`,
          startedAt: 1500 + i * 20,
          endedAt: 2400 + i * 60,
          durationMs: 900 + i * 40,
          seqStart: 2 + i,
          seqEnd: 12,
        })),
        {
          ...baseAct,
          actionId: "e1:t2-edit-a",
          actionOrder: 7,
          turnKey: "turn:t2",
          turnIndex: 2,
          turnActionIndex: 1,
          axis: "write",
          name: "edit_file",
          target: "src/a.ts",
          summary: "src/a.ts",
          startedAt: 3200,
          endedAt: 4200,
          durationMs: 1000,
          seqStart: 13,
          seqEnd: 16,
        },
        {
          ...baseAct,
          actionId: "e1:t2-edit-b",
          actionOrder: 8,
          turnKey: "turn:t2",
          turnIndex: 2,
          turnActionIndex: 2,
          axis: "write",
          name: "edit_file",
          target: "src/b.ts",
          summary: "src/b.ts",
          startedAt: 3300,
          endedAt: 4800,
          durationMs: 1500,
          seqStart: 14,
          seqEnd: 17,
        },
      ],
    },
  };

  setSubscriptionControl({ initialEvent: makeRichSnapshot() });
  setRpcHandlers({
    [inspectAgentSessionRpc.name]: async () => b2Inspection,
    [getAgentActionDetailRpc.name]: async () => makeBashActionDetail(false),
  });

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<SessionStatsPanel {...panelProps} />);
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  await act(async () => {
    findButton(root, "切换到时间轴页签").props.onPress();
  });

  // 1. Swimlane card has NO inner vertical ScrollView, and turn filter buttons live INSIDE the swimlane card ruler!
  const swimlaneCard = root.root.findAll(
    (n) =>
      String(n.type) === "View" &&
      typeof n.props.onLayout === "function" &&
      n.props.style?.flex !== 1 &&
      n.findAll((c) => c.children.some((ch) => typeof ch === "string" && ch === "执行泳道")).length > 0,
  )[0]!;
  assert.equal(
    swimlaneCard.findAll((n) => String(n.type) === "ScrollView" && n.props.horizontal !== true).length,
    0,
    "B2 swimlane must not render an inner vertical ScrollView",
  );
  const countButtonsByLabel = (scope: ReturnType<typeof findButton>, label: string) =>
    scope.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === label).length;

  assert.equal(
    countButtonsByLabel(swimlaneCard, "筛选轮次：全部"),
    1,
    "all-turns reset button must live inside swimlane ruler corner when expanded",
  );
  assert.ok(
    countButtonsByLabel(swimlaneCard, "筛选轮次：第 1 轮") === 1 &&
      countButtonsByLabel(swimlaneCard, "筛选轮次：第 2 轮") === 1,
    "turn filter segments must live inside swimlane top ruler when expanded",
  );
  // Ensure there is NO duplicate standalone turn filter bar outside the swimlane while expanded
  assert.equal(
    countButtonsByLabel(root.root, "筛选轮次：第 1 轮"),
    1,
    "must not duplicate turn filter buttons above the expanded swimlane",
  );

  // 2. Verify B2 adaptive bar heights rendered directly from buildSwimlaneLayout:
  //    thinking (1 row -> 12px bar), read (5 concurrent -> 7px bar), write (2 concurrent -> 9px bar)
  assert.equal(findButton(root, "时间轴块 #1.1 模型思考").props.style.height, 12);
  assert.equal(findButton(root, "时间轴块 #1.2 read_file").props.style.height, 7);
  assert.equal(findButton(root, "时间轴块 #2.1 edit_file").props.style.height, 9);

  // 3. Click Turn #2 directly in the swimlane ruler -> filters ledger to Turn #2 and shows active turn chip; re-click or click 全部 resets!
  await act(async () => {
    findButton(root, "筛选轮次：第 2 轮").props.onPress();
  });
  assert.equal(
    countButtonsByLabel(root.root, "清除轮次筛选：第 2 轮"),
    1,
    "active turn filter chip must appear in filter bar when filtered via ruler",
  );
  assert.equal(
    countButtonsByLabel(root.root, "动作行 #1.2 read_file"),
    0,
    "Turn #1 actions must be filtered out when Turn #2 is selected in ruler",
  );
  await act(async () => {
    findButton(root, "筛选轮次：全部").props.onPress();
  });
  assert.equal(
    countButtonsByLabel(root.root, "动作行 #1.2 read_file"),
    1,
    "clicking 筛选轮次：全部 in ruler corner restores all turns",
  );

  // 4. Collapsing the swimlane MUST still expose turn filter buttons via collapsed fallback strip, excluding empty turns consistently!
  await act(async () => {
    findButton(root, "切换折叠执行泳道").props.onPress();
  });
  assert.equal(
    countButtonsByLabel(root.root, "筛选轮次：第 2 轮"),
    1,
    "collapsing swimlane must keep turn filter controls accessible via fallback strip",
  );
  assert.equal(
    countButtonsByLabel(root.root, "筛选轮次：第 3 轮"),
    0,
    "empty turn with zero actions must be omitted consistently from collapsed fallback strip as well as expanded ruler",
  );
  assert.ok(strings(root).includes("全部轮次 (2)"), "collapsed reset count must match selectable non-empty turns (2)");
  await act(async () => {
    findButton(root, "切换折叠执行泳道").props.onPress();
  });

  // 5. Clicking one of the 5 concurrent read bars opens floating overlay drawer WITH a 「同组并行」 sibling switcher bar!
  await act(async () => {
    findButton(root, "时间轴块 #1.2 read_file").props.onPress();
  });
  assert.ok(
    strings(root).includes("同组并行 (5)"),
    "selecting a concurrent swimlane block must render the sibling switcher bar inside the overlay drawer",
  );
  // Switch to the failed sibling (#1.4, index 2) directly from the sibling switcher bar!
  await act(async () => {
    findButton(root, "切换同组并行动作：#1.4 read_file").props.onPress();
  });
  assert.equal(
    findButton(root, "时间轴块 #1.4 read_file").props.accessibilityState?.selected,
    true,
    "clicking sibling chip in overlay drawer must switch selection to that concurrent action",
  );
  // Clicking the selected bar again deselects cleanly!
  await act(async () => {
    findButton(root, "时间轴块 #1.4 read_file").props.onPress();
  });
  assert.equal(
    strings(root).includes("同组并行"),
    false,
    "re-clicking selected concurrent block must deselect and close overlay drawer",
  );
});
