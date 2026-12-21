import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AgentStreamEvent } from "@getpaseo/protocol/agent-types";
import {
  buildAgentStatsSnapshot,
  classifyProviderUsageScope,
  createStructuralCounter,
  emptyUsageBaseline,
  estimateTokens,
  extractCountSignal,
  LiveTurnTracker,
  parseNativeMetrics,
  projectCanonicalHistory,
  recomputeCalibration,
  resolveTurnUsageDelta,
  sanitizeCanonicalEntry,
  type CanonicalTimelineEntry,
  type PersistedTurnRecord,
} from "../server/metrics-engine";
import { sanitizeAgentSnapshot } from "../server/service";
import { StatsStore } from "../server/stats-store";
import { createEmptySnapshot } from "../shared/contracts";
import {
  buildLiveFooterPresentation,
  buildPillPresentation,
  formatCost,
  formatDuration,
  formatSpeed,
  formatTokens,
} from "../shared/format";
import { preferencesSchema } from "../shared/settings";

const provider = "pi";
const start = (turnId = "t1"): AgentStreamEvent => ({ type: "turn_started", provider, turnId });
const text = (value: string, turnId = "t1"): AgentStreamEvent => ({
  type: "timeline",
  provider,
  turnId,
  item: { type: "assistant_message", text: value },
});
const reasoning = (value: string, turnId = "t1"): AgentStreamEvent => ({
  type: "timeline",
  provider,
  turnId,
  item: { type: "reasoning", text: value },
});
const tool = (
  callId: string,
  status: "running" | "completed" | "failed" | "canceled",
  name = "bash",
  turnId = "t1",
): AgentStreamEvent => ({
  type: "timeline",
  provider,
  turnId,
  item: { type: "tool_call", callId, name, status, error: null, detail: { type: "unknown", input: {}, output: {} } },
});

test("character-class token estimator differentiates CJK, ASCII words, code punctuation, digits and whitespace", () => {
  assert.ok(Math.abs(estimateTokens("中文") - 1.36) < 1e-9);
  assert.ok(Math.abs(estimateTokens("abcd") - 1.0) < 1e-9);
  assert.ok(Math.abs(estimateTokens("1234") - 1.52) < 1e-9);
  assert.ok(Math.abs(estimateTokens("{};()") - 2.1) < 1e-9);
  assert.ok(Math.abs(estimateTokens("  \n") - 0.54) < 1e-9);
  assert.ok(Math.abs(estimateTokens("😀") - 0.55) < 1e-9);
  assert.equal(estimateTokens(""), 0);
});

test("structural counter tracks rounds, steps, tool statuses and compactions, and canonical projection applies half-open retirements", () => {
  const counter = createStructuralCounter();
  const push = (item: Extract<AgentStreamEvent, { type: "timeline" }>["item"], turnId = "t1") => {
    const sig = extractCountSignal(item, turnId);
    if (sig) counter.add(sig);
  };
  push({ type: "user_message", messageId: "u1", clientMessageId: "c1", text: "hi" });
  push({ type: "user_message", clientMessageId: "c1", text: "echo" });
  push({ type: "reasoning", text: "think" });
  push({ type: "assistant_message", text: "plan" });
  push({ type: "tool_call", callId: "k1", name: "bash", status: "running", error: null, detail: { type: "unknown", input: {}, output: {} } });
  push({ type: "tool_call", callId: "k1", name: "bash", status: "failed", error: "err", detail: { type: "unknown", input: {}, output: {} } });
  push({ type: "compaction", status: "completed", trigger: "auto", preTokens: 120000 });
  assert.deepEqual(counter.get(), {
    rounds: 1,
    steps: 1,
    tools: 1,
    toolsCompleted: 0,
    toolsFailed: 1,
    toolsCanceled: 0,
    compactions: 1,
  });

  // Canonical projection with half-open [10, 20) retirement preserves seq 25 (new branch!)
  const entries: CanonicalTimelineEntry[] = [
    { provider: "pi", turnId: "t1", timestamp: "2026-12-20T00:00:00Z", seqStart: 1, seqEnd: 2, item: { type: "user_message", messageId: "u1", text: "q1" } },
    { provider: "pi", turnId: "t1", timestamp: "2026-12-20T00:00:05Z", seqStart: 3, seqEnd: 5, item: { type: "assistant_message", text: "a1" }, turnMetrics: [{ label: "Speed", value: "80 tok/s" }] },
    { provider: "pi", turnId: "t2-rewound", timestamp: "2026-12-20T00:01:00Z", seqStart: 10, seqEnd: 12, item: { type: "user_message", messageId: "u2", text: "q2" } },
    { provider: "pi", turnId: "t2-rewound", timestamp: "2026-12-20T00:01:05Z", seqStart: 13, seqEnd: 18, item: { type: "assistant_message", text: "a2" } },
    { provider: "pi", turnId: "t2-new", timestamp: "2026-12-20T00:02:00Z", seqStart: 20, seqEnd: 22, item: { type: "user_message", messageId: "u2-new", text: "q2 new" } },
    { provider: "pi", turnId: "t2-new", timestamp: "2026-12-20T00:02:05Z", seqStart: 23, seqEnd: 25, item: { type: "assistant_message", text: "a2 new" } },
  ];
  const projected = projectCanonicalHistory("e1", entries, [{ retireFromSeq: 10, seq: 20 }]);
  assert.equal(projected.counts.rounds, 2);
  assert.deepEqual(projected.turns.map((t) => t.turnKey), ["turn:t1", "turn:t2-new"]);
  assert.equal(projected.turns[0]!.nativeSpeedTps, 80);
});

test("averageTps excludes first chunk (no fencepost bias), isolates >2.5s dead gaps and kind switches, and never divides whole-turn exact tokens by stream decodeMs", () => {
  const tracker = new LiveTurnTracker();
  tracker.observeEvent(start("t1"), 0);
  // First chunk has 100 estimated tokens ("a" * 400 = 100 tokens) at t=100
  tracker.observeEvent(text("a".repeat(400), "t1"), 100);
  // Second chunk arrives 100ms later with 10 estimated tokens ("b" * 40 = 10 tokens)
  tracker.observeEvent(text("b".repeat(40), "t1"), 200);
  // 4-second dead gap (> 2500ms) -> must start a fresh sub-run, NOT drag decode speed down
  tracker.observeEvent(text("c".repeat(40), "t1"), 4200);
  tracker.observeEvent(text("d".repeat(40), "t1"), 4300);
  // Kind switch (assistant -> reasoning) -> fresh sub-run
  tracker.observeEvent(reasoning("e".repeat(40), "t1"), 4350);
  tracker.observeEvent(reasoning("f".repeat(40), "t1"), 4450);

  const finished = tracker.finishTurn({
    outcome: "completed",
    now: 4500,
    // Exact whole-turn output = 150 tokens, NO nativeModelMs / nativeSpeedTps reported
    usageDelta: {
      inputTokens: 1000,
      outputTokens: 150,
      cachedInputTokens: 800,
      costUsd: 0.01,
      cacheHitPercent: 44.4,
      nextBaseline: emptyUsageBaseline(),
    },
  })!;

  // Decode spans: (200-100)=100ms for 10 tok, (4300-4200)=100ms for 10 tok, (4450-4350)=100ms for 10 tok -> 30 tok / 300ms = 100 tok/s
  assert.equal(finished.decodeMs, 300);
  assert.ok(Math.abs(finished.decodeTokens - 30) < 1e-9);
  assert.ok(Math.abs(finished.fullEstimatedTokens - 150) < 1e-9);

  // Build snapshot: calibration ratio = 150 / 150 = 1.0, averageTps MUST be ~100 tok/s (calibrated), NEVER 150 / 0.3 = 500 tok/s!
  const snap = buildAgentStatsSnapshot({
    agentId: "a1",
    status: "ready",
    partial: false,
    warning: "",
    agentMeta: { provider: "claude", model: "claude-sonnet", thinkingOptionId: null, status: "idle" },
    counts: { rounds: 1, steps: 1, tools: 0, toolsCompleted: 0, toolsFailed: 0, toolsCanceled: 0, compactions: 0 },
    turns: [{ ...finished, turnIndex: 1 }],
    liveTurn: null,
    latestUsage: null,
    sessionMetrics: [],
    canonicalToolsByName: new Map(),
    updatedAt: 4500,
  });

  assert.equal(snap.speed.averageSource, "calibrated");
  assert.ok(snap.speed.averageTps !== null && Math.abs(snap.speed.averageTps - 100) < 1e-6);
  assert.equal(snap.latency.averageTtftMs, 100);
});

test("single-chunk turn with exact usage does not fabricate decode speed without nativeModelMs", () => {
  const tracker = new LiveTurnTracker();
  tracker.observeEvent(start("t1"), 0);
  tracker.observeEvent(text("a".repeat(200), "t1"), 400);
  const finished = tracker.finishTurn({
    outcome: "completed",
    now: 500,
    usageDelta: {
      inputTokens: 100,
      outputTokens: 60,
      cachedInputTokens: 0,
      costUsd: 0.001,
      cacheHitPercent: 0,
      nextBaseline: emptyUsageBaseline(),
    },
  })!;
  assert.equal(finished.decodeMs, 0);
  assert.equal(finished.ttftSumMs, 400);
  assert.equal(finished.ttftCount, 1);

  const snap = buildAgentStatsSnapshot({
    agentId: "a1",
    status: "ready",
    partial: false,
    warning: "",
    agentMeta: { provider: "claude", model: null, thinkingOptionId: null, status: "idle" },
    counts: { rounds: 1, steps: 1, tools: 0, toolsCompleted: 0, toolsFailed: 0, toolsCanceled: 0, compactions: 0 },
    turns: [{ ...finished, turnIndex: 1 }],
    liveTurn: null,
    latestUsage: null,
    sessionMetrics: [],
    canonicalToolsByName: new Map(),
    updatedAt: 500,
  });
  assert.equal(snap.speed.averageTps, null);
  assert.equal(snap.latency.averageTtftMs, 400);
});

test("mutually exclusive wall-clock attribution (permission > tool > model) stays non-negative and sums to observed wall clock", () => {
  const tracker = new LiveTurnTracker();
  tracker.observeEvent(start("t1"), 0);
  // [0, 2000]: model
  tracker.observeEvent(tool("c1", "running", "bash", "t1"), 2000);
  // [2000, 3000]: tool (c1)
  tracker.observeEvent({ type: "permission_requested", provider, request: { id: "p1", provider, name: "bash", kind: "tool" } }, 3000);
  // [3000, 7000]: permission (overlaps with c1!)
  tracker.observeEvent({ type: "permission_resolved", provider, requestId: "p1", resolution: { behavior: "allow" } }, 7000);
  // [7000, 9000]: tool (c1 still running, plus parallel c2 at 7500..9000)
  tracker.observeEvent(tool("c2", "running", "read", "t1"), 7500);
  tracker.observeEvent(tool("c1", "completed", "bash", "t1"), 9000);
  tracker.observeEvent(tool("c2", "completed", "read", "t1"), 9000);
  // [9000, 10000]: model
  const finished = tracker.finishTurn({ outcome: "completed", now: 10000 })!;

  assert.equal(finished.permissionMs, 4000);
  assert.equal(finished.toolWallMs, 3000);
  assert.equal(finished.modelMs, 3000);
  assert.equal((finished.modelMs ?? 0) + (finished.toolWallMs ?? 0) + (finished.permissionMs ?? 0), 10000);
  // Independent tool cumulative time: c1 (2000..9000 = 7000) + c2 (7500..9000 = 1500) = 8500
  assert.equal(finished.toolCumulativeMs, 8500);
});

test("hanging unclosed tool is truncated when new model output arrives and late terminal status does not double-count duration", () => {
  const tracker = new LiveTurnTracker();
  tracker.observeEvent(start("t1"), 0);
  tracker.observeEvent(tool("hung-1", "running", "bash", "t1"), 200);
  // Model resumes outputting at t=1200 even though hung-1 never sent completed!
  tracker.observeEvent(text("a".repeat(40), "t1"), 1200);
  tracker.observeEvent(text("b".repeat(40), "t1"), 1400);
  // Late terminal status arrives at t=5000
  tracker.observeEvent(tool("hung-1", "completed", "bash", "t1"), 5000);
  const finished = tracker.finishTurn({ outcome: "completed", now: 5200 })!;

  assert.equal(finished.toolWallMs, 1000); // [200, 1200] ONLY!
  assert.equal(finished.modelMs, 4200); // [0, 200] + [1200, 5200]
  assert.equal(finished.decodeMs, 200); // Output was NOT dropped!
  assert.equal(finished.tools.length, 1);
  assert.equal(finished.tools[0]!.durationMs, 1000);
  assert.equal(finished.tools[0]!.truncated, true);
  assert.equal(finished.tools[0]!.status, "completed");
});

test("liveTps holds smoothly within 1500ms without sawtooth drop, switches cleanly to phase past 1500ms without fake 0.0 tok/s, and tolerates mid-turn attach without fabricating TTFT", () => {
  const tracker = new LiveTurnTracker();
  // Mid-turn attach: NO turn_started!
  tracker.observeEvent(text("a".repeat(40), "mid"), 1000);
  tracker.observeEvent(text("b".repeat(160), "mid"), 1400); // 40 tok in 400ms = 100 tok/s
  const snapHold = tracker.getSnapshot(1600, 1.0)!;
  assert.equal(snapHold.completeObserved, false);
  assert.equal(snapHold.ttftCount, 0); // NEVER fabricates TTFT!
  assert.equal(snapHold.phase.kind, "streaming");
  assert.ok(snapHold.liveTpsByWindow.w3 !== null && Math.abs(snapHold.liveTpsByWindow.w3 - 100) < 1e-6);

  // Past 1500ms hold window -> transitions to thinking phase, liveTps = null (NEVER 0.0!)
  const snapStall = tracker.getSnapshot(3000, 1.0)!;
  assert.equal(snapStall.phase.kind, "thinking");
  assert.equal(snapStall.liveTpsByWindow.w3, null);

  // Mid-turn incomplete turn MUST NOT enter calibration
  const finished = tracker.finishTurn({
    outcome: "completed",
    now: 3100,
    usageDelta: { inputTokens: 100, outputTokens: 200, cachedInputTokens: 0, costUsd: 0.01, cacheHitPercent: 0, nextBaseline: emptyUsageBaseline() },
  })!;
  assert.deepEqual(recomputeCalibration([finished]), { factor: 1, samples: 0 });
});

test("calibration updates only on complete zero-tool turns and ignores tool-bearing turns", () => {
  const baseTurn: PersistedTurnRecord = {
    turnKey: "turn:1",
    turnIndex: 1,
    epoch: "e1",
    seqStart: 1,
    seqEnd: 10,
    turnId: "1",
    userMessageKey: null,
    provider: "pi",
    outcome: "completed",
    source: "fused",
    model: "m",
    startedAt: 0,
    endedAt: 1000,
    completeObserved: true,
    modelMs: 1000,
    toolWallMs: 0,
    toolCumulativeMs: 0,
    permissionMs: 0,
    ttftSumMs: 100,
    ttftCount: 1,
    decodeTokens: 100,
    decodeMs: 1000,
    fullEstimatedTokens: 100,
    steps: 1,
    toolCount: 0,
    toolFailedCount: 0,
    toolCanceledCount: 0,
    tools: [],
    nativeSpeedTps: null,
    nativeModelMs: null,
    nativeToolMs: null,
    nativeTtftMs: null,
    nativeSteps: null,
    nativeInputTokens: 500,
    nativeOutputTokens: 140, // true ratio = 1.4
    nativeCacheHitPercent: 80,
    nativeCostUsd: 0.01,
  };
  const toolTurn: PersistedTurnRecord = {
    ...baseTurn,
    turnKey: "turn:2",
    turnIndex: 2,
    toolCount: 2,
    nativeOutputTokens: 5000, // huge tool args output must NOT poison text calibration
  };
  const cal = recomputeCalibration([baseTurn, toolTurn]);
  assert.equal(cal.samples, 1);
  assert.ok(Math.abs(cal.factor - (0.75 * 1.0 + 0.25 * 1.4)) < 1e-9);
});

test("cross-provider usage scope classifies cumulative, per-turn and unknown providers without double-counting", () => {
  assert.equal(classifyProviderUsageScope("pi"), "cumulative");
  assert.equal(classifyProviderUsageScope("claude"), "per_turn");
  assert.equal(classifyProviderUsageScope("custom-mystery"), "unknown");

  // Cumulative provider (pi): first establishes baseline -> null delta; second diffs cleanly; drop resets baseline
  const r1 = resolveTurnUsageDelta({
    provider: "pi",
    usageScopeKey: "scope-1",
    turnKey: "turn:1",
    usage: { inputTokens: 1000, cachedInputTokens: 500, outputTokens: 100, totalCostUsd: 0.01 },
    baseline: emptyUsageBaseline(),
  });
  assert.equal(r1.outputTokens, null);

  const r2 = resolveTurnUsageDelta({
    provider: "pi",
    usageScopeKey: "scope-1",
    turnKey: "turn:2",
    usage: { inputTokens: 1200, cachedInputTokens: 1300, outputTokens: 160, totalCostUsd: 0.015 },
    baseline: r1.nextBaseline,
  });
  assert.equal(r2.outputTokens, 60);
  assert.equal(r2.inputTokens, 200);
  assert.equal(r2.cachedInputTokens, 800);
  assert.equal(r2.cacheHitPercent, 80);

  // Duplicate snapshot for same turnKey -> ignored
  const r2Dup = resolveTurnUsageDelta({
    provider: "pi",
    usageScopeKey: "scope-1",
    turnKey: "turn:2",
    usage: { inputTokens: 1200, cachedInputTokens: 1300, outputTokens: 160, totalCostUsd: 0.015 },
    baseline: r2.nextBaseline,
  });
  assert.equal(r2Dup.outputTokens, null);

  // Drop/reset -> re-baselines without emitting negative delta
  const r3Drop = resolveTurnUsageDelta({
    provider: "pi",
    usageScopeKey: "scope-1",
    turnKey: "turn:3",
    usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 40, totalCostUsd: 0.002 },
    baseline: r2.nextBaseline,
  });
  assert.equal(r3Drop.outputTokens, null);

  // Per-turn provider (claude)
  const c1 = resolveTurnUsageDelta({
    provider: "claude",
    usageScopeKey: null,
    turnKey: "turn:c1",
    usage: { inputTokens: 200, cachedInputTokens: 800, outputTokens: 90, totalCostUsd: 0.02 },
    baseline: emptyUsageBaseline(),
  });
  assert.equal(c1.outputTokens, 90);
  assert.equal(c1.cacheHitPercent, 80);
  const c1Dup = resolveTurnUsageDelta({
    provider: "claude",
    usageScopeKey: null,
    turnKey: "turn:c1",
    usage: { inputTokens: 200, cachedInputTokens: 800, outputTokens: 90, totalCostUsd: 0.02 },
    baseline: c1.nextBaseline,
  });
  assert.equal(c1Dup.outputTokens, null);

  // Unknown provider -> null deltas
  const u1 = resolveTurnUsageDelta({
    provider: "mystery",
    usageScopeKey: null,
    turnKey: "turn:u1",
    usage: { inputTokens: 100, cachedInputTokens: 900, outputTokens: 50 },
    baseline: emptyUsageBaseline(),
  });
  assert.equal(u1.outputTokens, null);
});

test("parseNativeMetrics extracts Paseo canonical turnMetrics fields accurately", () => {
  const parsed = parseNativeMetrics([
    { label: "Model", value: "gemini-4-neon (high)" },
    { label: "Speed", value: "1.2k tok/s" },
    { label: "Elapsed", value: "1m 12s" },
    { label: "Model time", value: "42.5s" },
    { label: "Tool time", value: "29.5s" },
    { label: "Average TTFT", value: "650ms" },
    { label: "Steps", value: "4" },
    { label: "Tokens", value: "12.5k in / 850 out" },
    { label: "Cache", value: "94%" },
    { label: "Cost", value: "$0.042" },
  ]);
  assert.equal(parsed.model, "gemini-4-neon (high)");
  assert.equal(parsed.speedTps, 1200);
  assert.equal(parsed.elapsedMs, 72_000);
  assert.equal(parsed.modelMs, 42_500);
  assert.equal(parsed.toolMs, 29_500);
  assert.equal(parsed.ttftMs, 650);
  assert.equal(parsed.steps, 4);
  assert.equal(parsed.inputTokens, 12_500);
  assert.equal(parsed.outputTokens, 850);
  assert.equal(parsed.cacheHitPercent, 94);
  assert.equal(parsed.costUsd, 0.042);

  // Real Paseo 0.20.0 native formatting: leading tilde on Speed (`~150 tok/s`) and arrows on Tokens (`15.2K ↑ · 645 ↓`)
  const parsedReal = parseNativeMetrics([
    { label: "Speed", value: "~150 tok/s" },
    { label: "Tokens", value: "15.2K ↑ · 645 ↓" },
  ]);
  assert.equal(parsedReal.speedTps, 150);
  assert.equal(parsedReal.inputTokens, 15_200);
  assert.equal(parsedReal.outputTokens, 645);
});

test("StatsStore persists >128 turns across restart, supports arbitrary-depth half-open rewind and preserves new branch turns", () => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-session-stats-store-"));
  const dbPath = join(dir, "stats.sqlite");
  try {
    const store1 = new StatsStore(dbPath);
    for (let i = 1; i <= 150; i += 1) {
      const seqStart = i * 10;
      store1.upsertTurn("agent-1", {
        turnKey: `turn:t-${i}`,
        turnIndex: i,
        epoch: "e1",
        seqStart,
        seqEnd: seqStart + 5,
        turnId: `t-${i}`,
        userMessageKey: `u-${i}`,
        provider: "pi",
        outcome: "completed",
        source: "observed",
        model: "gemini-4-neon",
        startedAt: i * 1000,
        endedAt: i * 1000 + 800,
        completeObserved: true,
        modelMs: 800,
        toolWallMs: 0,
        toolCumulativeMs: 0,
        permissionMs: 0,
        ttftSumMs: 120,
        ttftCount: 1,
        decodeTokens: 80,
        decodeMs: 800,
        fullEstimatedTokens: 100,
        steps: 1,
        toolCount: 0,
        toolFailedCount: 0,
        toolCanceledCount: 0,
        tools: [],
        nativeSpeedTps: null,
        nativeModelMs: null,
        nativeToolMs: null,
        nativeTtftMs: null,
        nativeSteps: null,
        nativeInputTokens: 1000,
        nativeOutputTokens: i <= 50 ? 120 : 160,
        nativeCacheHitPercent: 90,
        nativeCostUsd: 0.01,
      });
    }
    store1.close();

    // Reopen from disk (simulating plugin reload)
    const store2 = new StatsStore(dbPath);
    assert.equal(store2.listTurns("agent-1").length, 150);

    // Add a new post-rewind branch turn at seqStart = 1600 BEFORE replaying retirement [510, 1510)
    store2.upsertTurn("agent-1", {
      turnKey: "turn:t-branch",
      turnIndex: 151,
      epoch: "e1",
      seqStart: 1600,
      seqEnd: 1605,
      turnId: "t-branch",
      userMessageKey: "u-branch",
      provider: "pi",
      outcome: "completed",
      source: "observed",
      model: "gemini-4-neon",
      startedAt: 200_000,
      endedAt: 200_500,
      completeObserved: true,
      modelMs: 500,
      toolWallMs: 0,
      toolCumulativeMs: 0,
      permissionMs: 0,
      ttftSumMs: 100,
      ttftCount: 1,
      decodeTokens: 50,
      decodeMs: 500,
      fullEstimatedTokens: 60,
      steps: 1,
      toolCount: 0,
      toolFailedCount: 0,
      toolCanceledCount: 0,
      tools: [],
      nativeSpeedTps: null,
      nativeModelMs: null,
      nativeToolMs: null,
      nativeTtftMs: null,
      nativeSteps: null,
      nativeInputTokens: 500,
      nativeOutputTokens: 72,
      nativeCacheHitPercent: 92,
      nativeCostUsd: 0.005,
    });

    // Apply half-open retirement [510, 1510) twice (idempotent!) -> deletes turns 51..150, keeps 1..50 AND new branch 1600!
    store2.applyRetirements("agent-1", "e1", [{ retireFromSeq: 510, seq: 1510 }]);
    const surviving = store2.applyRetirements("agent-1", "e1", [{ retireFromSeq: 510, seq: 1510 }]);
    assert.equal(surviving.length, 51);
    assert.equal(surviving[0]!.turnKey, "turn:t-1");
    assert.equal(surviving[49]!.turnKey, "turn:t-50");
    assert.equal(surviving[50]!.turnKey, "turn:t-branch");

    // Recomputed calibration reflects ONLY the 51 surviving turns (1.2x ratio, NOT the rewound 1.6x turns!)
    const cal = recomputeCalibration(surviving);
    assert.equal(cal.samples, 51);
    assert.ok(Math.abs(cal.factor - 1.2) < 1e-4, `expected ~1.2, got ${cal.factor}`);

    // Symlink target must be refused
    const linkPath = join(dir, "symlink.sqlite");
    symlinkSync(dbPath, linkPath);
    assert.throws(() => new StatsStore(linkPath), /symbolic link/i);

    store2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("format helpers, constant icon-only pill and active-turn chat footer presentation cover all phases and alerts", () => {
  assert.equal(formatSpeed(null), "未采集");
  assert.equal(formatSpeed(82.4, "exact"), "82.4 tok/s");
  assert.equal(formatSpeed(82.4, "estimated"), "≈ 82.4 tok/s");
  assert.equal(formatSpeed(156.7, "calibrated", true), "157 t/s");
  assert.equal(formatDuration(450), "450ms");
  assert.equal(formatDuration(1500), "1.5s");
  assert.equal(formatDuration(125_000), "2m 5s");
  assert.equal(formatTokens(142_500), "142.5K");
  assert.equal(formatCost(0.0042), "$0.0042");

  const prefs = preferencesSchema.parse({});
  const idleSnap = createEmptySnapshot("a1", "ready");
  idleSnap.counts.rounds = 4;
  idleSnap.counts.steps = 9;
  idleSnap.context.percent = 42;
  idleSnap.speed.lastTurnTps = 68;
  idleSnap.speed.lastTurnSource = "exact";

  // Connecting / loading / error states keep pill label strictly empty and hide chat footer
  assert.equal(buildPillPresentation(null, prefs).label, "");
  assert.equal(buildLiveFooterPresentation(null, prefs), null);
  const loadingActiveSnap = {
    ...createEmptySnapshot("a1", "loading"),
    livePhase: { kind: "prefill" as const, label: "等待首字", detail: null, startedAt: 1000, elapsedMs: 600 },
  };
  assert.equal(buildPillPresentation(loadingActiveSnap, prefs).label, "");
  assert.equal(buildLiveFooterPresentation(loadingActiveSnap, prefs), null);
  const errSnap = createEmptySnapshot("a1", "error", "disconnect");
  const pErr = buildPillPresentation(errSnap, prefs);
  assert.equal(pErr.label, "");
  assert.equal(pErr.icon, "AlertTriangle");
  assert.equal(pErr.tone, "danger");
  assert.equal(buildLiveFooterPresentation(errSnap, prefs), null);

  // Idle: pure icon pill, footer hidden
  const pIdle = buildPillPresentation(idleSnap, prefs);
  assert.equal(pIdle.label, "");
  assert.equal(pIdle.icon, "Gauge");
  assert.equal(pIdle.tone, "default");
  assert.match(pIdle.title, /会话洞察/);
  assert.equal(buildLiveFooterPresentation(idleSnap, prefs), null);

  // Streaming: pill keeps label === "" with Zap/ok + live tooltip; footer shows live TPS per window
  const streamingSnap = {
    ...idleSnap,
    livePhase: { kind: "streaming" as const, label: "输出中", detail: null, startedAt: 1000, elapsedMs: 1200 },
    speed: { ...idleSnap.speed, liveTps: 88.2, liveTpsByWindow: { w1: 95, w3: 88.2, w5: 80 } },
  };
  const pStream = buildPillPresentation(streamingSnap, prefs);
  assert.equal(pStream.label, "");
  assert.equal(pStream.icon, "Zap");
  assert.equal(pStream.tone, "ok");
  assert.match(pStream.title, /88\.2 tok\/s/);
  assert.match(buildPillPresentation(streamingSnap, { ...prefs, instantWindowSeconds: 1 }).title, /95\.0 tok\/s/);

  const fStream = buildLiveFooterPresentation(streamingSnap, prefs)!;
  assert.equal(fStream.icon, "Zap");
  assert.equal(fStream.tone, "ok");
  assert.equal(fStream.phaseLabel, "输出中");
  assert.equal(fStream.primaryMetric, "88.2 t/s");
  assert.equal(buildLiveFooterPresentation(streamingSnap, { ...prefs, instantWindowSeconds: 1 })!.primaryMetric, "95.0 t/s");
  assert.equal(buildLiveFooterPresentation(streamingSnap, { ...prefs, showLiveFooter: false }), null);

  // Streaming before first live TPS window sample: pill stays active Zap, footer shows elapsed (never 0.0 t/s)
  const earlyStreamSnap = {
    ...idleSnap,
    livePhase: { kind: "streaming" as const, label: "输出中", detail: null, startedAt: 1000, elapsedMs: 400 },
  };
  assert.equal(buildPillPresentation(earlyStreamSnap, prefs).label, "");
  assert.equal(buildPillPresentation(earlyStreamSnap, prefs).icon, "Zap");
  assert.equal(buildPillPresentation(earlyStreamSnap, prefs).tone, "active");
  assert.equal(buildLiveFooterPresentation(earlyStreamSnap, prefs)!.primaryMetric, "400ms");

  // Prefill & thinking: pill stays empty label with active tone; footer shows phase + elapsed
  const prefillSnap = {
    ...idleSnap,
    livePhase: { kind: "prefill" as const, label: "等待首字", detail: null, startedAt: 1000, elapsedMs: 1400 },
  };
  assert.equal(buildPillPresentation(prefillSnap, prefs).label, "");
  assert.equal(buildPillPresentation(prefillSnap, prefs).tone, "active");
  assert.equal(buildLiveFooterPresentation(prefillSnap, prefs)!.phaseLabel, "等待首字");
  assert.equal(buildLiveFooterPresentation(prefillSnap, prefs)!.primaryMetric, "1.4s");

  const thinkingSnap = {
    ...idleSnap,
    livePhase: { kind: "thinking" as const, label: "思考中", detail: null, startedAt: 1000, elapsedMs: 2100 },
  };
  assert.equal(buildPillPresentation(thinkingSnap, prefs).label, "");
  assert.equal(buildPillPresentation(thinkingSnap, prefs).icon, "Brain");
  assert.equal(buildPillPresentation(thinkingSnap, prefs).tone, "active");
  assert.equal(buildLiveFooterPresentation(thinkingSnap, prefs)!.phaseLabel, "思考中");
  assert.equal(buildLiveFooterPresentation(thinkingSnap, prefs)!.primaryMetric, "2.1s");

  // Permission & tool phases (with cross-device clock skew immunity via elapsedMs + localDeltaMs)
  const permSnap = {
    ...idleSnap,
    livePhase: { kind: "permission" as const, label: "等待授权", detail: "bash", startedAt: 1000, elapsedMs: 4000 },
  };
  assert.equal(buildPillPresentation(permSnap, prefs).label, "");
  assert.equal(buildPillPresentation(permSnap, prefs).icon, "ShieldAlert");
  assert.equal(buildPillPresentation(permSnap, prefs).tone, "warning");
  const fPerm = buildLiveFooterPresentation(permSnap, prefs)!;
  assert.equal(fPerm.icon, "ShieldAlert");
  assert.equal(fPerm.tone, "warning");
  assert.equal(fPerm.phaseLabel, "等待授权");
  assert.equal(fPerm.detail, "bash");
  assert.equal(fPerm.primaryMetric, "4.0s");

  const skewedToolSnap = {
    ...idleSnap,
    livePhase: { kind: "tool" as const, label: "执行工具", detail: "bash", startedAt: Date.now() - 60_000, elapsedMs: 1000 },
  };
  const pTool = buildPillPresentation(skewedToolSnap, prefs, 2000);
  assert.equal(pTool.label, "");
  assert.equal(pTool.icon, "Wrench");
  assert.equal(pTool.tone, "active");
  assert.match(pTool.title, /bash.*3\.0s/);
  const fTool = buildLiveFooterPresentation(skewedToolSnap, prefs, 2000)!;
  assert.equal(fTool.icon, "Wrench");
  assert.equal(fTool.tone, "active");
  assert.equal(fTool.phaseLabel, "执行工具");
  assert.equal(fTool.detail, "bash");
  assert.equal(fTool.primaryMetric, "3.0s");
});

test("sanitizeCanonicalEntry strips chat text and tool args, sanitizeAgentSnapshot strips pending permission inputs, and hanging tools truncate unconditionally even during permission waits", () => {
  const secretText = "SECRET_CHAT_PROSE";
  const secretCmd = "SECRET_SHELL_CMD";
  const secretPermInput = "SECRET_PERMISSION_ARG";
  const sanitizedEntry = sanitizeCanonicalEntry({
    provider: "pi",
    turnId: "t1",
    timestamp: "2026-12-20T00:00:00Z",
    seqStart: 1,
    seqEnd: 1,
    item: { type: "tool_call", callId: "c1", name: "bash", status: "completed", error: null, detail: { type: "shell", command: secretCmd } },
  });
  assert.equal(JSON.stringify(sanitizedEntry).includes(secretCmd), false);
  const sanitizedAgent = sanitizeAgentSnapshot({
    id: "a1",
    provider: "pi",
    model: "m",
    status: "running",
    pendingPermissions: [
      { id: "perm-1", provider: "pi", name: "bash", kind: "tool", input: { command: secretPermInput }, detail: { type: "shell", command: secretPermInput } },
    ],
  } as unknown as Parameters<typeof sanitizeAgentSnapshot>[0]);
  assert.deepEqual(sanitizedAgent.pendingPermissionIds, ["perm-1"]);
  assert.equal(JSON.stringify(sanitizedAgent).includes(secretPermInput), false);

  const sanitizedUser = projectCanonicalHistory("e1", [
    sanitizeCanonicalEntry({
      provider: "pi",
      turnId: "t1",
      timestamp: "2026-12-20T00:00:00Z",
      seqStart: 1,
      seqEnd: 1,
      item: { type: "user_message", messageId: "u1", text: secretText },
    }),
    sanitizedEntry,
  ]);
  const serialized = JSON.stringify(sanitizedUser);
  assert.equal(serialized.includes(secretText), false);
  assert.equal(serialized.includes(secretCmd), false);

  // Hanging tool + pending permission + new model output -> tool truncates at t=1200 while permission stays top priority
  const tracker = new LiveTurnTracker();
  tracker.observeEvent(start("t1"), 0);
  tracker.observeEvent(tool("hung-perm", "running", "bash", "t1"), 200);
  tracker.observeEvent({ type: "permission_requested", provider, request: { id: "p1", provider, name: "bash", kind: "tool" } }, 700);
  // New output arrives while permission is still active -> tool MUST truncate at t=1200!
  tracker.observeEvent(text("a".repeat(40), "t1"), 1200);
  tracker.observeEvent({ type: "permission_resolved", provider, requestId: "p1", resolution: { behavior: "allow" } }, 2200);
  const finished = tracker.finishTurn({ outcome: "completed", now: 3000 })!;
  assert.equal(finished.toolWallMs, 500); // [200, 700] only — NOT extended after permission resolved!
  assert.equal(finished.permissionMs, 1500); // [700, 2200]
  assert.equal(finished.modelMs, 1000); // [0, 200] + [2200, 3000]
  assert.equal(finished.tools[0]!.truncated, true);
  assert.equal(finished.tools[0]!.durationMs, 1000); // [200, 1200]
});

test("cumulative usage clears stale fields on scope switch and missing fields; unknown provider with native Tokens never calibrates; native Speed is consistent", () => {
  // Scope switch A -> B where B first frame omits outputTokens must NOT carry A's 100!
  const b1 = resolveTurnUsageDelta({
    provider: "pi",
    usageScopeKey: "scope-A",
    turnKey: "turn:1",
    usage: { inputTokens: 100, outputTokens: 100 },
    baseline: emptyUsageBaseline(),
  });
  const b2 = resolveTurnUsageDelta({
    provider: "pi",
    usageScopeKey: "scope-B",
    turnKey: "turn:2",
    usage: { inputTokens: 200 }, // outputTokens missing!
    baseline: b1.nextBaseline,
  });
  assert.equal(b2.nextBaseline.outputTokens, null);
  const b3 = resolveTurnUsageDelta({
    provider: "pi",
    usageScopeKey: "scope-B",
    turnKey: "turn:3",
    usage: { inputTokens: 300, outputTokens: 150 },
    baseline: b2.nextBaseline,
  });
  assert.equal(b3.outputTokens, null, "must NOT diff scope-B 150 against stale scope-A 100");
  assert.equal(b3.inputTokens, 100);

  // Same scope missing outputTokens in turn 4 breaks continuity so turn 5 re-baselines outputTokens
  const b4 = resolveTurnUsageDelta({
    provider: "pi",
    usageScopeKey: "scope-B",
    turnKey: "turn:4",
    usage: { inputTokens: 400 },
    baseline: b3.nextBaseline,
  });
  assert.equal(b4.nextBaseline.outputTokens, null);
  const b5 = resolveTurnUsageDelta({
    provider: "pi",
    usageScopeKey: "scope-B",
    turnKey: "turn:5",
    usage: { inputTokens: 500, outputTokens: 250 },
    baseline: b4.nextBaseline,
  });
  assert.equal(b5.outputTokens, null, "must NOT span a missing-field gap");

  // Whole missing `usage` frame on cumulative provider MUST break continuity so T3 cannot span T2!
  const w1 = resolveTurnUsageDelta({
    provider: "pi",
    usageScopeKey: "scope-W",
    turnKey: "turn:w1",
    usage: { inputTokens: 100, outputTokens: 100 },
    baseline: emptyUsageBaseline(),
  });
  const w2Missing = resolveTurnUsageDelta({
    provider: "pi",
    usageScopeKey: "scope-W",
    turnKey: "turn:w2",
    usage: undefined,
    baseline: w1.nextBaseline,
  });
  assert.equal(w2Missing.nextBaseline.outputTokens, null);
  const w3 = resolveTurnUsageDelta({
    provider: "pi",
    usageScopeKey: "scope-W",
    turnKey: "turn:w3",
    usage: { inputTokens: 300, outputTokens: 180 },
    baseline: w2Missing.nextBaseline,
  });
  assert.equal(w3.outputTokens, null, "whole missing usage on T2 must break cumulative continuity for T3");

  // Unknown provider with native Tokens must be excluded from calibration
  const unknownTurn: PersistedTurnRecord = {
    turnKey: "turn:u1",
    turnIndex: 1,
    epoch: "e1",
    seqStart: 1,
    seqEnd: 5,
    turnId: "u1",
    userMessageKey: null,
    provider: "mystery-provider",
    outcome: "completed",
    source: "fused",
    model: "m",
    startedAt: 0,
    endedAt: 2000,
    completeObserved: true,
    modelMs: 2000,
    toolWallMs: 0,
    toolCumulativeMs: 0,
    permissionMs: 0,
    ttftSumMs: 100,
    ttftCount: 1,
    decodeTokens: 100,
    decodeMs: 1000,
    fullEstimatedTokens: 100,
    steps: 1,
    toolCount: 0,
    toolFailedCount: 0,
    toolCanceledCount: 0,
    tools: [],
    nativeSpeedTps: 100,
    nativeModelMs: 2000,
    nativeToolMs: null,
    nativeTtftMs: null,
    nativeSteps: 1,
    nativeInputTokens: 500,
    nativeOutputTokens: 120,
    nativeCacheHitPercent: 80,
    nativeCostUsd: 0.01,
  };
  assert.deepEqual(recomputeCalibration([unknownTurn], "mystery-provider"), { factor: 1, samples: 0 });

  // Native Speed=100 tok/s with Model time=2s and Tokens=120 out must give consistent 100 tok/s for both lastTurnTps and averageTps
  const snap = buildAgentStatsSnapshot({
    agentId: "a1",
    status: "ready",
    partial: false,
    warning: "",
    agentMeta: { provider: "pi", model: "m", thinkingOptionId: null, status: "idle" },
    counts: { rounds: 1, steps: 1, tools: 0, toolsCompleted: 0, toolsFailed: 0, toolsCanceled: 0, compactions: 0 },
    turns: [{ ...unknownTurn, provider: "pi" }],
    liveTurn: null,
    latestUsage: null,
    sessionMetrics: [],
    canonicalToolsByName: new Map(),
    updatedAt: 2000,
  });
  assert.equal(snap.speed.lastTurnTps, 100);
  assert.equal(snap.speed.averageTps, 100);
  assert.equal(snap.speed.averageSource, "exact");
});

test("dual start without turnId coalesces into one turn, >4096 tools preserve counts, running turn deduplicates against canonical history, and StatsStore refuses dangling symlinks & tightens dir mode", () => {
  // Dual start without turnId (hook + stream) does not create phantom empty turn
  const tracker = new LiveTurnTracker();
  assert.equal(tracker.beginTurn({ turnId: null, provider: "pi", now: 100 }), null);
  assert.equal(tracker.beginTurn({ turnId: "t-late-id", provider: "pi", now: 120 }), null);
  assert.equal(tracker.getTurnId(), "t-late-id");

  // >4096 unique tools preserve total count and early failures
  const counter = createStructuralCounter();
  for (let i = 0; i < 4105; i += 1) {
    counter.add({ type: "tool", id: `call-${i}`, toolName: "bash", toolStatus: i < 5 ? "failed" : "completed" });
  }
  assert.equal(counter.get().tools, 4105);
  assert.equal(counter.get().toolsFailed, 5);
  assert.equal(counter.get().toolsCompleted, 4100);

  // Running turn deduplicated against canonical partial row (no duplicate turnKey or tool count!)
  tracker.observeEvent(tool("c-run", "running", "bash", "t-late-id"), 200);
  const liveSnap = tracker.getSnapshot(500, 1.0)!;
  const canonicalPartial: PersistedTurnRecord = {
    turnKey: "turn:t-late-id",
    turnIndex: 1,
    epoch: "e1",
    seqStart: 1,
    seqEnd: 2,
    turnId: "t-late-id",
    userMessageKey: "u1",
    provider: "pi",
    outcome: "historical",
    source: "native",
    model: null,
    startedAt: 100,
    endedAt: 200,
    completeObserved: false,
    modelMs: null,
    toolWallMs: null,
    toolCumulativeMs: null,
    permissionMs: null,
    ttftSumMs: 0,
    ttftCount: 0,
    decodeTokens: 0,
    decodeMs: 0,
    fullEstimatedTokens: 0,
    steps: 1,
    toolCount: 1,
    toolFailedCount: 0,
    toolCanceledCount: 0,
    tools: [{ callId: "c-run", name: "bash", status: "running", durationMs: null, truncated: false }],
    nativeSpeedTps: null,
    nativeModelMs: null,
    nativeToolMs: null,
    nativeTtftMs: null,
    nativeSteps: null,
    nativeInputTokens: null,
    nativeOutputTokens: null,
    nativeCacheHitPercent: null,
    nativeCostUsd: null,
  };
  const deduped = buildAgentStatsSnapshot({
    agentId: "a1",
    status: "ready",
    partial: false,
    warning: "",
    agentMeta: { provider: "pi", model: "m", thinkingOptionId: null, status: "running" },
    counts: { rounds: 1, steps: 1, tools: 1, toolsCompleted: 0, toolsFailed: 0, toolsCanceled: 0, compactions: 0 },
    turns: [canonicalPartial],
    liveTurn: liveSnap,
    latestUsage: null,
    sessionMetrics: [],
    canonicalToolsByName: new Map(),
    updatedAt: 500,
  });
  assert.equal(deduped.recentTurns.length, 1);
  assert.equal(deduped.recentTurns[0]!.outcome, "running");
  assert.equal(deduped.toolBreakdown[0]!.count, 1);
  assert.equal(deduped.toolBreakdown[0]!.totalMs, 300);

  // Running turn deduplicates by shared tool callId even without turnId, userMessageKey or seq overlap!
  const noIdTracker = new LiveTurnTracker();
  noIdTracker.observeEvent(tool("shared-call-99", "completed", "bash", undefined), 900, { seq: 50, epoch: "e1" });
  const noIdCanonical: PersistedTurnRecord = {
    ...canonicalPartial,
    turnKey: "epoch:e1:seq:10",
    turnId: null,
    userMessageKey: null,
    seqStart: 10,
    seqEnd: 12,
    tools: [{ callId: "shared-call-99", name: "bash", status: "running", durationMs: null, truncated: false }],
  };
  const dedupedByCall = buildAgentStatsSnapshot({
    agentId: "a1",
    status: "ready",
    partial: false,
    warning: "",
    agentMeta: { provider: "pi", model: "m", thinkingOptionId: null, status: "running" },
    counts: { rounds: 1, steps: 1, tools: 1, toolsCompleted: 1, toolsFailed: 0, toolsCanceled: 0, compactions: 0 },
    turns: [noIdCanonical],
    liveTurn: noIdTracker.getSnapshot(950, 1.0),
    latestUsage: null,
    sessionMetrics: [],
    canonicalToolsByName: new Map(),
    updatedAt: 950,
  });
  assert.equal(dedupedByCall.recentTurns.length, 1);
  assert.equal(dedupedByCall.toolBreakdown[0]!.count, 1);

  // Mixed cross-epoch reconciliation preserves BOTH native turn 1 AND observed turn 2 without losing turn 1 or double-counting turn 2!
  const mixedStore = new StatsStore(":memory:");
  mixedStore.upsertTurn("m1", { ...canonicalPartial, turnKey: "epoch:e1:seq:1", turnIndex: 1, epoch: "e1", seqStart: 1, seqEnd: 2, turnId: null, userMessageKey: null, source: "native", tools: [], nativeModelMs: 1000 });
  mixedStore.upsertTurn("m1", { ...canonicalPartial, turnKey: "epoch:e1:seq:3", turnIndex: 2, epoch: "e1", seqStart: 3, seqEnd: 4, turnId: null, userMessageKey: null, source: "observed", tools: [], modelMs: 2500 });
  const mixedRes = mixedStore.reconcileCanonicalTurns(
    "m1",
    "e2",
    [
      { ...canonicalPartial, turnKey: "epoch:e2:seq:10", turnIndex: 1, epoch: "e2", seqStart: 10, seqEnd: 11, turnId: null, userMessageKey: null, source: "native", tools: [], nativeModelMs: 1000 },
      { ...canonicalPartial, turnKey: "epoch:e2:seq:12", turnIndex: 2, epoch: "e2", seqStart: 12, seqEnd: 13, turnId: null, userMessageKey: null, source: "native", tools: [], nativeModelMs: 2500 },
    ],
    [],
  );
  assert.equal(mixedRes.unmatchedCrossEpoch, true);
  assert.equal(mixedRes.turns.length, 2, "must preserve both native turn 1 and observed turn 2");
  assert.equal(mixedRes.turns[0]!.turnKey, "epoch:e2:seq:10");
  assert.equal(mixedRes.turns[1]!.source, "observed");
  assert.equal(mixedRes.turns[1]!.modelMs, 2500);
  // Even when unmatchedCanonical is empty, remaining prior observed still flags unmatchedCrossEpoch!
  const emptyCanonicalRes = mixedStore.reconcileCanonicalTurns("m1", "e3", [], []);
  assert.equal(emptyCanonicalRes.unmatchedCrossEpoch, true);
  mixedStore.close();

  // Dangling symlink rejected and pre-existing 0755 dir tightened to 0700
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-sec-"));
  try {
    const dangling = join(dir, "dangling.sqlite");
    symlinkSync(join(dir, "nonexistent-target.sqlite"), dangling);
    assert.throws(() => new StatsStore(dangling), /symbolic link/i);

    const wideDir = join(dir, "wide");
    mkdirSync(wideDir, { mode: 0o755 });
    const store = new StatsStore(join(wideDir, "stats.sqlite"));
    if (process.platform !== "win32") {
      assert.equal(statSync(wideDir).mode & 0o777, 0o700);
    }
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
