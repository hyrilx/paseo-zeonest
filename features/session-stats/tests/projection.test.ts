import assert from "node:assert/strict";
import test from "node:test";
import {
  projectCanonicalHistory,
  type CanonicalTimelineEntry,
  type PersistedTurnRecord,
} from "../server/metrics-engine";
import {
  buildActionDetailFromEntries,
  buildSessionInspection,
  reconstructContextAtOrder,
} from "../server/projection-engine";
import {
  buildSwimlaneLayout,
  computeSwimlaneLaneMetrics,
  reconstructContextDeltaAtPoint,
} from "../shared/context-model";
import type { ContextProjection } from "../shared/contracts";

function makeTurnRecord(overrides: Partial<PersistedTurnRecord> & { turnKey: string; turnIndex: number }): PersistedTurnRecord {
  return {
    epoch: "e1",
    seqStart: 1,
    seqEnd: 10,
    turnId: null,
    userMessageKey: null,
    provider: "pi",
    outcome: "completed",
    source: "fused",
    model: "claude-sonnet-4",
    startedAt: 1000,
    endedAt: 5000,
    completeObserved: true,
    modelMs: 2000,
    toolWallMs: 2000,
    toolCumulativeMs: 2000,
    parallelSavedMs: 0,
    permissionMs: 0,
    ttftSumMs: 300,
    ttftCount: 1,
    decodeTokens: 100,
    decodeMs: 1000,
    fullEstimatedTokens: 120,
    steps: 2,
    toolCount: 1,
    toolFailedCount: 0,
    toolCanceledCount: 0,
    tools: [],
    nativeSpeedTps: null,
    nativeModelMs: null,
    nativeToolMs: null,
    nativeTtftMs: null,
    nativeSteps: null,
    nativeInputTokens: null,
    nativeOutputTokens: null,
    nativeCacheHitPercent: null,
    nativeCostUsd: null,
    contextWindowUsedTokens: null,
    contextWindowMaxTokens: null,
    compactionPreTokens: null,
    ...overrides,
  };
}

test("Timeline coalesces streaming chunks and running+completed tool pairs into 1-step=1-block across 9 axes, preserves persisted turnIndex on truncated tails, and never fabricates duration for running actions", () => {
  const entries: CanonicalTimelineEntry[] = [
    {
      provider: "claude",
      turnId: "t85",
      timestamp: "2026-12-25T00:00:00.000Z",
      seqStart: 100,
      seqEnd: 100,
      item: { type: "user_message", messageId: "u85", text: "Fix bug and search docs" },
    },
    {
      provider: "claude",
      turnId: "t85",
      timestamp: "2026-12-25T00:00:00.400Z",
      seqStart: 101,
      seqEnd: 101,
      item: { type: "reasoning", text: "Let me analyze " },
    },
    {
      provider: "claude",
      turnId: "t85",
      timestamp: "2026-12-25T00:00:01.200Z",
      seqStart: 102,
      seqEnd: 102,
      item: { type: "reasoning", text: "the module layout." },
    },
    {
      provider: "claude",
      turnId: "t85",
      timestamp: "2026-12-25T00:00:01.300Z",
      seqStart: 103,
      seqEnd: 103,
      item: {
        type: "tool_call",
        callId: "call-read",
        name: "read_file",
        status: "running",
        error: null,
        detail: { type: "read", filePath: "src/index.ts" },
      },
    },
    {
      provider: "claude",
      turnId: "t85",
      timestamp: "2026-12-25T00:00:01.900Z",
      seqStart: 104,
      seqEnd: 104,
      item: {
        type: "tool_call",
        callId: "call-read",
        name: "read_file",
        status: "completed",
        error: null,
        detail: { type: "read", filePath: "src/index.ts", content: "export const x = 1;\n" },
      },
    },
    {
      provider: "claude",
      turnId: "t85",
      timestamp: "2026-12-25T00:00:02.000Z",
      seqStart: 105,
      seqEnd: 105,
      item: {
        type: "tool_call",
        callId: "call-web",
        name: "search",
        status: "completed",
        error: null,
        detail: { type: "search", toolName: "web_search", query: "paseo plugin docs", webResults: [{ title: "Docs", url: "https://paseo.sh" }] },
      },
    },
    {
      provider: "claude",
      turnId: "t86",
      timestamp: "2026-12-25T00:05:00.000Z",
      seqStart: 110,
      seqEnd: 110,
      item: { type: "user_message", messageId: "u86", text: "Run build" },
    },
    {
      provider: "claude",
      turnId: "t86",
      timestamp: "2026-12-25T00:05:01.000Z",
      seqStart: 111,
      seqEnd: 111,
      item: {
        type: "tool_call",
        callId: "call-running",
        name: "bash",
        status: "running",
        error: null,
        detail: { type: "shell", command: "npm run build" },
      },
    },
  ];

  const persistedTurns = [
    makeTurnRecord({
      turnKey: "turn:t85",
      turnIndex: 85,
      turnId: "t85",
      seqStart: 100,
      seqEnd: 105,
      ttftSumMs: 380,
      ttftCount: 1,
      parallelSavedMs: 1400,
      tools: [
        { callId: "call-read", name: "read_file", axis: "read", status: "completed", durationMs: 620, truncated: false },
        { callId: "call-web", name: "search", axis: "web", status: "completed", durationMs: 410, truncated: false },
      ],
    }),
    makeTurnRecord({
      turnKey: "turn:t86",
      turnIndex: 86,
      turnId: "t86",
      seqStart: 110,
      seqEnd: 111,
      outcome: "completed",
    }),
  ];

  const inspection = buildSessionInspection({
    agentId: "a1",
    provider: "claude",
    epoch: "e1",
    entries,
    retirements: [],
    persistedTurns,
    liveTurn: null,
    latestUsage: null,
    calibrationFactor: 1.0,
    truncated: true,
    now: Date.parse("2026-12-25T00:05:10.000Z"),
  });

  // Turn index aligns with persisted ledger (#85, #86) even on truncated tail!
  assert.deepEqual(inspection.timeline.turns.map((t) => t.turnIndex), [85, 86]);

  // Empty axes are omitted; activeAxes follow canonical order
  assert.deepEqual(inspection.timeline.activeAxes, ["thinking", "read", "shell", "web", "system"]);

  // Two consecutive reasoning chunks coalesced into ONE thinking action node; running+completed read coalesced into ONE read node
  const t85Actions = inspection.timeline.actions.filter((a) => a.turnIndex === 85);
  assert.equal(t85Actions.filter((a) => a.axis === "thinking").length, 1);
  const readNode = t85Actions.find((a) => a.callId === "call-read")!;
  assert.equal(readNode.axis, "read");
  assert.equal(readNode.durationMs, 620); // fused exact observed duration!
  assert.equal(readNode.timingSource, "observed");
  assert.equal(readNode.actionId, "e1:103");

  const webNode = t85Actions.find((a) => a.callId === "call-web")!;
  assert.equal(webNode.axis, "web");

  // Running shell tool MUST NOT fabricate completed duration
  const runningNode = inspection.timeline.actions.find((a) => a.callId === "call-running")!;
  assert.equal(runningNode.status, "running");
  assert.equal(runningNode.endedAt, null);
  assert.equal(runningNode.durationMs, null);
  assert.equal(runningNode.timingSource, "running");
  assert.equal(runningNode.checkKind, "build");
});

test("Context baseline rejects cumulative inputTokens and truncated history, tags skill loads & estimated compaction boundaries, and reconstructs historical context snapshots", () => {
  const entries: CanonicalTimelineEntry[] = [
    {
      provider: "pi",
      turnId: "t1",
      timestamp: "2026-12-25T00:00:00Z",
      seqStart: 1,
      seqEnd: 1,
      item: { type: "user_message", messageId: "u1", text: "Read skill and large file" },
    },
    {
      provider: "pi",
      turnId: "t1",
      timestamp: "2026-12-25T00:00:02Z",
      seqStart: 2,
      seqEnd: 3,
      item: {
        type: "tool_call",
        callId: "skill-1",
        name: "read",
        status: "completed",
        error: null,
        detail: { type: "read", filePath: ".agents/skills/zeonest-spec/SKILL.md", content: "Skill guide ".repeat(200) },
      },
    },
    {
      provider: "pi",
      turnId: "t1",
      timestamp: "2026-12-25T00:00:04Z",
      seqStart: 4,
      seqEnd: 5,
      item: {
        type: "tool_call",
        callId: "big-read",
        name: "mcp__fs__read_file",
        status: "completed",
        error: null,
        detail: { type: "read", filePath: "src/huge.ts", content: "const line = 12345;\n".repeat(1200) },
      },
    },
    {
      provider: "pi",
      turnId: "t1",
      timestamp: "2026-12-25T00:00:06Z",
      seqStart: 6,
      seqEnd: 6,
      item: { type: "assistant_message", text: "Loaded huge.ts." },
    },
    {
      provider: "pi",
      turnId: "t2",
      timestamp: "2026-12-25T00:01:00Z",
      seqStart: 7,
      seqEnd: 7,
      item: { type: "compaction", status: "completed", trigger: "auto", preTokens: 42_000 },
    },
    {
      provider: "pi",
      turnId: "t2",
      timestamp: "2026-12-25T00:01:02Z",
      seqStart: 8,
      seqEnd: 8,
      item: { type: "user_message", messageId: "u2", text: "Continue after compaction" },
    },
    {
      provider: "pi",
      turnId: "t2",
      timestamp: "2026-12-25T00:01:05Z",
      seqStart: 9,
      seqEnd: 9,
      item: { type: "assistant_message", text: "Continuing cleanly." },
    },
  ];

  // Case A: Cumulative provider (`pi`) with huge cumulative `inputTokens` (480_000) but NO `contextWindowUsedTokens`
  // MUST NOT subtract visible items from cumulative `inputTokens`!
  const noWindowAnchor = buildSessionInspection({
    agentId: "a1",
    provider: "pi",
    epoch: "e1",
    entries,
    retirements: [],
    persistedTurns: [],
    liveTurn: null,
    latestUsage: { inputTokens: 480_000, outputTokens: 12_000 },
    calibrationFactor: 1.0,
    truncated: false,
    now: 100_000,
  });
  assert.equal(noWindowAnchor.context.baselineTokens, null);
  assert.equal(noWindowAnchor.context.baselineReason, "unreported");
  // Without post-compaction window occupancy, compaction event MUST NOT fabricate reclaimed deltaTokens
  const unanchoredCompactionEvt = noWindowAnchor.context.events.find((e) => e.kind === "compaction")!;
  assert.equal(unanchoredCompactionEvt.deltaTokens, null);

  // Case B: Point-in-time `contextWindowUsedTokens: 18_000` on complete (`!truncated`) history -> valid baseline!
  const anchored = buildSessionInspection({
    agentId: "a1",
    provider: "pi",
    epoch: "e1",
    entries,
    retirements: [],
    persistedTurns: [
      makeTurnRecord({ turnKey: "turn:t1", turnIndex: 1, turnId: "t1", contextWindowUsedTokens: 42_000 }),
      makeTurnRecord({ turnKey: "turn:t2", turnIndex: 2, turnId: "t2", contextWindowUsedTokens: 18_000, compactionPreTokens: 42_000 }),
    ],
    liveTurn: null,
    latestUsage: { inputTokens: 480_000, contextWindowUsedTokens: 18_000, contextWindowMaxTokens: 200_000 },
    calibrationFactor: 1.0,
    truncated: false,
    now: 100_000,
  });
  assert.equal(anchored.context.baselineReason, "window_anchor");
  assert.ok(anchored.context.baselineTokens !== null && anchored.context.baselineTokens > 10_000 && anchored.context.baselineTokens < 18_000);
  // Historical step points MUST NOT have the latest 18_000 window anchor retroactively applied as baseline!
  assert.equal(anchored.context.stepPoints[0]!.categories.baseline, 0);
  assert.equal(anchored.context.stepPoints[0]!.totalEstimatedWindowTokens, null);

  // Skill load & heavy output & compaction events detected
  assert.ok(anchored.context.events.some((e) => e.kind === "skill_injection"));
  assert.ok(anchored.context.events.some((e) => e.kind === "heavy_output"));
  const anchoredCompactionEvt = anchored.context.events.find((e) => e.kind === "compaction")!;
  assert.equal(anchoredCompactionEvt.deltaTokens, -24_000); // 18_000 - 42_000 comparable occupancy!

  // Observed tool catalog attributes `mcp__fs__read_file` to `mcp:fs`
  const mcpTool = anchored.context.observedTools.find((t) => t.name === "mcp__fs__read_file")!;
  assert.equal(mcpTool.sourceKind, "mcp");
  assert.equal(mcpTool.sourceLabel, "mcp:fs");

  // Historical context browser reconstruction before vs after compaction
  const compactionPoint = anchored.context.stepPoints.find((p) => p.flags.includes("compaction"))!;
  const beforeSnap = reconstructContextAtOrder(anchored.context, compactionPoint.actionOrder - 1);
  const afterSnap = reconstructContextAtOrder(anchored.context, compactionPoint.actionOrder + 1);
  assert.ok(beforeSnap.activeItems.some((item) => item.subtitle.includes("huge.ts")));
  assert.equal(afterSnap.activeItems.some((item) => item.subtitle.includes("huge.ts")), false);
  assert.ok(afterSnap.archivedItems.some((item) => item.subtitle.includes("huge.ts")));

  // Case C: Truncated history (`truncated: true`) with `contextWindowUsedTokens` MUST degrade baseline to `truncated_history`
  const truncatedCase = buildSessionInspection({
    agentId: "a1",
    provider: "pi",
    epoch: "e1",
    entries,
    retirements: [],
    persistedTurns: [],
    liveTurn: null,
    latestUsage: { contextWindowUsedTokens: 90_000, contextWindowMaxTokens: 200_000 },
    calibrationFactor: 1.0,
    truncated: true,
    now: 100_000,
  });
  assert.equal(truncatedCase.context.baselineTokens, null);
  assert.equal(truncatedCase.context.baselineReason, "truncated_history");
});

test("buildActionDetailFromEntries extracts 6 inspector dimensions and enforces bounded character truncation with expandFull", () => {
  const hugeOutput = "OUTPUT_LINE_0123456789\n".repeat(2000); // ~46,000 chars > 24,000 default cap
  const entries: CanonicalTimelineEntry[] = [
    {
      provider: "claude",
      turnId: "t1",
      timestamp: "2026-12-25T00:00:01.000Z",
      seqStart: 10,
      seqEnd: 10,
      item: {
        type: "tool_call",
        callId: "c-huge",
        name: "bash",
        status: "running",
        error: null,
        detail: { type: "shell", command: "cat big.log", cwd: "/repo" },
      },
    },
    {
      provider: "claude",
      turnId: "t1",
      timestamp: "2026-12-25T00:00:03.500Z",
      seqStart: 11,
      seqEnd: 11,
      item: {
        type: "tool_call",
        callId: "c-huge",
        name: "bash",
        status: "completed",
        error: null,
        detail: { type: "shell", command: "cat big.log", cwd: "/repo", exitCode: 0, output: hugeOutput },
      },
    },
  ];

  const inspection = buildSessionInspection({
    agentId: "a1",
    provider: "claude",
    epoch: "e1",
    entries,
    retirements: [],
    persistedTurns: [],
    liveTurn: null,
    latestUsage: null,
    calibrationFactor: 1.0,
    truncated: false,
    now: 5000,
  });
  const node = inspection.timeline.actions[0]!;

  const compactDetail = buildActionDetailFromEntries({
    agentId: "a1",
    snapshotToken: inspection.snapshotToken,
    node,
    entries,
    expandFull: false,
  });
  assert.equal(compactDetail.overview.axis, "shell");
  assert.equal(compactDetail.overview.exitCode, 0);
  assert.equal(compactDetail.preview.kind, "shell");
  assert.ok(compactDetail.params.entries.some((e) => e.key === "command" && e.value === "cat big.log"));
  assert.equal(compactDetail.result.hasResult, true);
  assert.equal(compactDetail.result.body.truncated, true);
  assert.equal(compactDetail.result.body.totalChars, hugeOutput.length);
  assert.ok(compactDetail.result.body.text.length <= 24_000);
  assert.equal(compactDetail.timing.durationMs, 2500);
  assert.equal(compactDetail.timing.seqStart, 10);
  assert.equal(compactDetail.timing.seqEnd, 11);

  const expandedDetail = buildActionDetailFromEntries({
    agentId: "a1",
    snapshotToken: inspection.snapshotToken,
    node,
    entries,
    expandFull: true,
  });
  assert.equal(expandedDetail.expanded, true);
  assert.equal(expandedDetail.result.body.truncated, false);
  assert.equal(expandedDetail.result.body.text.length, hugeOutput.length);
});

test("projection edge cases: upgraded turnKey sync, live thinking running state & multi-segment timing, prompt-only Turn-1 baseline, trailing compaction reconstruction, stale occupancy rejection, metric revision sensitivity, and bounded auxiliary detail fields", () => {
  // 1. User entry without turnId followed by entry with turnId upgrades turnKey across ALL actions in that turn;
  //    multi-segment thinking turn does NOT duplicate whole-turn modelMs; trailing compaction archives items at latest!
  const entries: CanonicalTimelineEntry[] = [
    {
      provider: "claude",
      timestamp: "2026-12-25T00:00:01.000Z",
      seqStart: 1,
      seqEnd: 1,
      item: { type: "user_message", messageId: "u1", text: "x".repeat(4000) }, // ~1000 tokens
    },
    {
      provider: "claude",
      turnId: "t1",
      timestamp: "2026-12-25T00:00:02.000Z",
      seqStart: 2,
      seqEnd: 2,
      item: { type: "reasoning", text: "r".repeat(4000) },
    },
    {
      provider: "claude",
      turnId: "t1",
      timestamp: "2026-12-25T00:00:03.000Z",
      seqStart: 3,
      seqEnd: 4,
      item: {
        type: "tool_call",
        callId: "c1",
        name: "write",
        status: "running",
        error: null,
        detail: { type: "write", filePath: "draft.ts", content: "const x = 1;\n" },
      },
    },
    {
      provider: "claude",
      turnId: "t1",
      timestamp: "2026-12-25T00:00:04.000Z",
      seqStart: 5,
      seqEnd: 5,
      item: { type: "assistant_message", text: "a".repeat(8000) },
    },
  ];

  const t1Record = makeTurnRecord({ turnKey: "turn:t1", turnIndex: 1, turnId: "t1", modelMs: 5000, contextWindowUsedTokens: 20_000 });
  const multiSeg = buildSessionInspection({
    agentId: "a1",
    provider: "claude",
    epoch: "e1",
    entries,
    retirements: [],
    persistedTurns: [t1Record],
    liveTurn: {
      turnKey: "turn:t1",
      turnId: "t1",
      userMessageKey: "u1",
      epoch: "e1",
      seqStart: 1,
      seqEnd: 5,
      startedAt: 1000,
      completeObserved: true,
      phase: { kind: "streaming", label: "输出中", detail: null, startedAt: 4000, elapsedMs: 200 },
      modelMs: 2000,
      toolWallMs: 0,
      toolCumulativeMs: 0,
      parallelSavedMs: 0,
      permissionMs: 0,
      ttftSumMs: 200,
      ttftCount: 1,
      decodeTokens: 50,
      decodeMs: 500,
      liveTpsByWindow: { w1: 100, w3: 100, w5: 100 },
      steps: 2,
      tools: [],
    },
    latestUsage: null,
    calibrationFactor: 1.0,
    truncated: false,
    now: 4500,
  });

  // Every action in turn 1 must carry the upgraded `turn:t1` key (zero `user:u1` orphans!)
  for (const act of multiSeg.timeline.actions) {
    assert.equal(act.turnKey, "turn:t1");
  }
  const reasoningAct = multiSeg.timeline.actions.find((a) => a.itemType === "reasoning")!;
  const streamingAct = multiSeg.timeline.actions.find((a) => a.itemType === "assistant_message")!;
  assert.equal(reasoningAct.durationMs, 0, "multi-segment turn must not fabricate whole-turn 5000ms onto instant segment");
  assert.equal(streamingAct.status, "running", "actively streaming tail output must remain running");
  assert.equal(streamingAct.durationMs, null);

  // Running write action detail must NOT claim "已写入"
  const runningWriteNode = multiSeg.timeline.actions.find((a) => a.callId === "c1")!;
  const runningWriteDetail = buildActionDetailFromEntries({
    agentId: "a1",
    snapshotToken: multiSeg.snapshotToken,
    node: runningWriteNode,
    entries,
  });
  assert.equal(runningWriteDetail.result.body.text.includes("已写入"), false);

  // 2. First-turn `per_turn` prompt baseline excludes generated assistant/reasoning output (10K input - ~1K user = ~9K baseline)
  const turn1SingleReq: CanonicalTimelineEntry[] = [
    {
      provider: "claude",
      turnId: "t1",
      timestamp: "2026-12-25T00:00:01.000Z",
      seqStart: 1,
      seqEnd: 1,
      item: { type: "user_message", messageId: "u1", text: "a".repeat(4000) }, // 4000 * 0.25 = 1000 tok
    },
    {
      provider: "claude",
      turnId: "t1",
      timestamp: "2026-12-25T00:00:02.000Z",
      seqStart: 2,
      seqEnd: 2,
      item: { type: "assistant_message", text: "b".repeat(20_000) }, // 20,000 * 0.25 = 5000 tok generated output
    },
  ];
  const promptBase = buildSessionInspection({
    agentId: "a1",
    provider: "claude",
    epoch: "e1",
    entries: turn1SingleReq,
    retirements: [],
    persistedTurns: [],
    liveTurn: null,
    latestUsage: { inputTokens: 10_000, outputTokens: 5000 },
    latestUsageAligned: true,
    calibrationFactor: 1.0,
    truncated: false,
    now: 5000,
  });
  assert.equal(promptBase.context.baselineReason, "first_turn_prompt");
  assert.equal(promptBase.context.baselineTokens, 9000);

  // 3. Turn 2 ending at a completed compaction without post-compaction usage:
  //    - does NOT fabricate 22K recovery or T2 baseline from T1's 20K occupancy
  //    - reconstructContextAtOrder(ctx, null) archives pre-compaction items; reconstructContextAtOrder(ctx, 2) stays historical
  const trailingCompactionEntries: CanonicalTimelineEntry[] = [
    ...turn1SingleReq,
    {
      provider: "claude",
      turnId: "t2",
      timestamp: "2026-12-25T00:00:10.000Z",
      seqStart: 3,
      seqEnd: 3,
      item: { type: "user_message", messageId: "u2", text: "compact now" },
    },
    {
      provider: "claude",
      turnId: "t2",
      timestamp: "2026-12-25T00:00:11.000Z",
      seqStart: 4,
      seqEnd: 4,
      item: { type: "compaction", status: "completed", trigger: "manual", preTokens: 42_000 },
    },
  ];
  const trailingComp = buildSessionInspection({
    agentId: "a1",
    provider: "claude",
    epoch: "e1",
    entries: trailingCompactionEntries,
    retirements: [],
    persistedTurns: [
      makeTurnRecord({ turnKey: "turn:t1", turnIndex: 1, turnId: "t1", contextWindowUsedTokens: 20_000 }),
      makeTurnRecord({ turnKey: "turn:t2", turnIndex: 2, turnId: "t2", contextWindowUsedTokens: null, compactionPreTokens: 42_000 }),
    ],
    liveTurn: null,
    latestUsage: { contextWindowUsedTokens: 20_000, contextWindowMaxTokens: 200_000 },
    latestUsageAligned: false,
    calibrationFactor: 1.0,
    truncated: false,
    now: 12_000,
  });
  assert.equal(trailingComp.context.baselineTokens, null);
  assert.equal(trailingComp.context.events[0]!.deltaTokens, null);
  const latestAfterComp = reconstructContextAtOrder(trailingComp.context, null);
  assert.equal(latestAfterComp.activeItems.length, 0, "default latest view after trailing compaction must archive prior items");
  assert.ok(latestAfterComp.archivedItems.length >= 3);
  const historicalBeforeComp = reconstructContextAtOrder(trailingComp.context, 3);
  assert.ok(historicalBeforeComp.activeItems.length >= 3);

  // 4. Persisted-turn metric enrichment changes `revision` even when seq and turn count are unchanged
  const enrichedComp = buildSessionInspection({
    agentId: "a1",
    provider: "claude",
    epoch: "e1",
    entries: trailingCompactionEntries,
    retirements: [],
    persistedTurns: [
      makeTurnRecord({ turnKey: "turn:t1", turnIndex: 1, turnId: "t1", contextWindowUsedTokens: 20_000, nativeCostUsd: 0.42 }),
      makeTurnRecord({ turnKey: "turn:t2", turnIndex: 2, turnId: "t2", contextWindowUsedTokens: null, compactionPreTokens: 42_000 }),
    ],
    liveTurn: null,
    latestUsage: { contextWindowUsedTokens: 20_000, contextWindowMaxTokens: 200_000 },
    latestUsageAligned: false,
    calibrationFactor: 1.0,
    truncated: false,
    now: 12_500,
  });
  assert.notEqual(enrichedComp.revision, trailingComp.revision);

  // 5. Auxiliary detail strings (`preview.title`, `params.entries`) are strictly bounded and tail-intersecting retirements reject
  const longCmd = `echo ${"Z".repeat(5000)}`;
  const auxEntries: CanonicalTimelineEntry[] = [
    {
      provider: "claude",
      turnId: "t1",
      timestamp: "2026-12-25T00:00:01Z",
      seqStart: 10,
      seqEnd: 12,
      item: {
        type: "tool_call",
        callId: "c-aux",
        name: "bash",
        status: "completed",
        error: null,
        detail: { type: "shell", command: longCmd, exitCode: 0, output: "ok" },
      },
    },
  ];
  const auxInsp = buildSessionInspection({
    agentId: "a1",
    provider: "claude",
    epoch: "e1",
    entries: auxEntries,
    retirements: [],
    persistedTurns: [],
    liveTurn: null,
    latestUsage: null,
    calibrationFactor: 1.0,
    truncated: false,
    now: 2000,
  });
  const auxDetail = buildActionDetailFromEntries({
    agentId: "a1",
    snapshotToken: auxInsp.snapshotToken,
    node: auxInsp.timeline.actions[0]!,
    entries: auxEntries,
    expandFull: false,
  });
  assert.ok(auxDetail.preview.title.length <= 240);
  assert.ok(auxDetail.params.entries[0]!.value.length <= 320);

  // Retirement `[12, 15)` intersecting the tail of `[10..12]` MUST reject!
  assert.throws(
    () =>
      buildActionDetailFromEntries({
        agentId: "a1",
        snapshotToken: auxInsp.snapshotToken,
        node: auxInsp.timeline.actions[0]!,
        entries: auxEntries,
        retirements: [{ retireFromSeq: 12, seq: 15 }],
      }),
    /撤回|历史范围/,
  );

  // 6. Coalescing NEVER bridges across a retired gap `[11, 12)` so every advertised action span is retrievable,
  //    single-thinking-segment turn at 9s with `modelMs: 10_000` never invents `endedAt = 19s`,
  //    post-output `notification` is excluded from Turn-1 `first_turn_prompt` subtraction,
  //    and same-turn manual compaction (`seq 14 > contextWindowUsedSeq 12`) does NOT reuse pre-compaction 20K occupancy!
  const splitAcrossRetireEntries: CanonicalTimelineEntry[] = [
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T00:00:01Z", seqStart: 9, seqEnd: 9, item: { type: "user_message", messageId: "u1", text: "a".repeat(4000) } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T00:00:09Z", seqStart: 10, seqEnd: 10, item: { type: "assistant_message", text: "part1" } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T00:00:09.5Z", seqStart: 11, seqEnd: 11, item: { type: "assistant_message", text: "retired" } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T00:00:10Z", seqStart: 12, seqEnd: 12, item: { type: "assistant_message", text: "part2" } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T00:00:11Z", seqStart: 13, seqEnd: 13, item: { type: "notification", level: "info", message: "n".repeat(4000) } },
  ];
  const gapRetirements = [{ retireFromSeq: 11, seq: 12 }];
  const splitInsp = buildSessionInspection({
    agentId: "a1",
    provider: "claude",
    epoch: "e1",
    entries: splitAcrossRetireEntries,
    retirements: gapRetirements,
    persistedTurns: [],
    liveTurn: null,
    latestUsage: { inputTokens: 10_000, outputTokens: 500 },
    latestUsageAligned: true,
    calibrationFactor: 1.0,
    truncated: false,
    now: 15_000,
  });
  const replyActions = splitInsp.timeline.actions.filter((a) => a.itemType === "assistant_message");
  assert.equal(replyActions.length, 2, "must not coalesce assistant chunks across retired seq 11");
  for (const node of replyActions) {
    const det = buildActionDetailFromEntries({
      agentId: "a1",
      snapshotToken: splitInsp.snapshotToken,
      node,
      entries: splitAcrossRetireEntries,
      retirements: gapRetirements,
    });
    assert.equal(det.actionId, node.actionId);
  }
  assert.equal(
    splitInsp.context.baselineTokens,
    9000,
    "post-output notification at seq 13 must NOT be subtracted from pre-output request prompt baseline",
  );

  // Single thinking segment arriving at 9s with `modelMs: 10_000` must NOT fabricate `endedAt = 19s`
  const singleSeg9s = buildSessionInspection({
    agentId: "a1",
    provider: "claude",
    epoch: "e1",
    entries: [
      { provider: "claude", turnId: "t1", timestamp: "1970-01-01T00:00:00.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "hi" } },
      { provider: "claude", turnId: "t1", timestamp: "1970-01-01T00:00:09.000Z", seqStart: 2, seqEnd: 2, item: { type: "assistant_message", text: "done" } },
      { provider: "claude", turnId: "t1", timestamp: "1970-01-01T00:00:12.000Z", seqStart: 3, seqEnd: 3, item: { type: "compaction", status: "completed", trigger: "manual", preTokens: 42_000 } },
    ],
    retirements: [],
    persistedTurns: [
      makeTurnRecord({
        turnKey: "turn:t1",
        turnIndex: 1,
        turnId: "t1",
        modelMs: 10_000,
        contextWindowUsedTokens: 20_000,
        contextWindowUsedSeq: 2,
        compactionPreTokens: 42_000,
        compactionSeq: 3,
      }),
    ],
    liveTurn: null,
    latestUsage: { contextWindowUsedTokens: 20_000, contextWindowMaxTokens: 200_000 },
    latestUsageSeq: 2,
    latestUsageAligned: false,
    calibrationFactor: 1.0,
    truncated: false,
    now: 13_000,
  });
  const reply9s = singleSeg9s.timeline.actions.find((a) => a.itemType === "assistant_message")!;
  assert.equal(reply9s.endedAt, 9000, "must not add 10_000ms whole-turn modelMs onto 9000ms output timestamp");
  assert.equal(singleSeg9s.context.events[0]!.deltaTokens, null, "same-turn trailing manual compaction must not reuse seq 2 20K occupancy");
  assert.equal(singleSeg9s.context.baselineTokens, null);

  // 7. Multiple completed compactions within one turn (42K at seq 2, 30K at seq 3, single 18K occupancy at seq 5):
  //    earlier compaction without intervening occupancy leaves deltaTokens === null; only final compaction reports -12K!
  const multiCompInsp = buildSessionInspection({
    agentId: "a1",
    provider: "claude",
    epoch: "e1",
    entries: [
      { provider: "claude", turnId: "t1", timestamp: "1970-01-01T00:00:01Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "go" } },
      { provider: "claude", turnId: "t1", timestamp: "1970-01-01T00:00:02Z", seqStart: 2, seqEnd: 2, item: { type: "compaction", status: "completed", trigger: "auto", preTokens: 42_000 } },
      { provider: "claude", turnId: "t1", timestamp: "1970-01-01T00:00:03Z", seqStart: 3, seqEnd: 3, item: { type: "compaction", status: "completed", trigger: "manual", preTokens: 30_000 } },
      { provider: "claude", turnId: "t1", timestamp: "1970-01-01T00:00:05Z", seqStart: 5, seqEnd: 5, item: { type: "assistant_message", text: "after both" } },
    ],
    retirements: [],
    persistedTurns: [
      makeTurnRecord({
        turnKey: "turn:t1",
        turnIndex: 1,
        turnId: "t1",
        contextWindowUsedTokens: 18_000,
        contextWindowUsedSeq: 5,
        compactionPreTokens: 30_000,
        compactionSeq: 3,
      }),
    ],
    liveTurn: null,
    latestUsage: { contextWindowUsedTokens: 18_000, contextWindowMaxTokens: 200_000 },
    latestUsageSeq: 5,
    latestUsageAligned: true,
    calibrationFactor: 1.0,
    truncated: false,
    now: 6000,
  });
  const compEvents = multiCompInsp.context.events.filter((ev) => ev.kind === "compaction");
  assert.equal(compEvents.length, 2);
  assert.equal(compEvents[0]!.deltaTokens, null, "first compaction lacks an intervening post-occupancy before second compaction");
  assert.equal(compEvents[0]!.estimated, true);
  assert.equal(compEvents[1]!.deltaTokens, -12_000, "second compaction measures 18K - 30K = -12K");
  assert.equal(compEvents[1]!.estimated, false);

  // 8. Tool call split across a retired gap (`seq 10` running check -> retirement `[11, 15)` -> `seq 16` failed terminal):
  //    closes pre-gap fragment (`canceled`) so turn is NOT stuck `running`, and canonical failure anchors point to `e1:16`!
  const splitToolEntries: CanonicalTimelineEntry[] = [
    { provider: "claude", turnId: "t1", timestamp: "1970-01-01T00:00:01Z", seqStart: 9, seqEnd: 9, item: { type: "user_message", messageId: "u1", text: "run tests" } },
    {
      provider: "claude",
      turnId: "t1",
      timestamp: "1970-01-01T00:00:02Z",
      seqStart: 10,
      seqEnd: 10,
      item: { type: "tool_call", callId: "c-split", name: "bash", status: "running", error: null, detail: { type: "shell", command: "npm test" } },
    },
    {
      provider: "claude",
      turnId: "t1",
      timestamp: "1970-01-01T00:00:05Z",
      seqStart: 16,
      seqEnd: 16,
      item: { type: "tool_call", callId: "c-split", name: "bash", status: "failed", error: { message: "exit 1" }, detail: { type: "shell", command: "npm test", exitCode: 1, output: "FAIL" } },
    },
  ];
  const splitToolRetirements = [{ retireFromSeq: 11, seq: 15 }];
  const splitToolCanonical = projectCanonicalHistory("e1", splitToolEntries, splitToolRetirements);
  assert.equal(splitToolCanonical.executionSummary.lastFailedCheckActionId, "e1:16");
  assert.equal(splitToolCanonical.executionSummary.lastFailedCheckSeqStart, 16);
  assert.equal(splitToolCanonical.executionSummary.lastFailedToolActionId, "e1:16");
  assert.equal(splitToolCanonical.executionSummary.lastFailedToolSeqStart, 16);

  const splitToolInsp = buildSessionInspection({
    agentId: "a1",
    provider: "claude",
    epoch: "e1",
    entries: splitToolEntries,
    retirements: splitToolRetirements,
    persistedTurns: splitToolCanonical.turns,
    liveTurn: null,
    latestUsage: null,
    calibrationFactor: 1.0,
    truncated: false,
    now: 6000,
  });
  const splitNodes = splitToolInsp.timeline.actions.filter((a) => a.callId === "c-split");
  assert.equal(splitNodes.length, 2);
  assert.equal(splitNodes[0]!.actionId, "e1:10");
  assert.equal(splitNodes[0]!.status, "canceled", "pre-gap running fragment must close when superseded across retired gap");
  assert.equal(splitNodes[1]!.actionId, "e1:16");
  assert.equal(splitNodes[1]!.status, "failed");
  assert.notEqual(splitToolInsp.timeline.turns[0]!.outcome, "running", "completed turn must not remain stuck running");
});

test("buildSwimlaneLayout connects sequential canonical steps head-to-tail without overlap or right-edge overflow, and stacks same-axis parallel tools into sub-rows", () => {
  // 1. Reproduce 7-step canonical Turn #1 with 0ms point timestamps clustered at 0..150ms and 14.1..14.3s:
  //    system(1) -> thinking(2) -> read(3) -> thinking(4) -> other(5) -> thinking(6) -> thinking(7)
  const sevenStepEntries: CanonicalTimelineEntry[] = [
    { provider: "antigravity", turnId: "t1", timestamp: "2026-12-25T05:00:00.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "analyze repo" } },
    { provider: "antigravity", turnId: "t1", timestamp: "2026-12-25T05:00:00.050Z", seqStart: 2, seqEnd: 2, item: { type: "reasoning", text: "initial plan ".repeat(30) } },
    {
      provider: "antigravity",
      turnId: "t1",
      timestamp: "2026-12-25T05:00:00.100Z",
      seqStart: 3,
      seqEnd: 3,
      item: { type: "tool_call", callId: "c-r1", name: "read_file", status: "completed", error: null, detail: { type: "read", filePath: "README.md", content: "ok" } },
    },
    { provider: "antigravity", turnId: "t1", timestamp: "2026-12-25T05:00:00.150Z", seqStart: 4, seqEnd: 4, item: { type: "reasoning", text: "deep analysis ".repeat(80) } },
    { provider: "antigravity", turnId: "t1", timestamp: "2026-12-25T05:00:14.100Z", seqStart: 5, seqEnd: 5, item: { type: "plugin", id: "p1", version: 1, pluginId: "z", kind: "step", data: {} } },
    { provider: "antigravity", turnId: "t1", timestamp: "2026-12-25T05:00:14.200Z", seqStart: 6, seqEnd: 6, item: { type: "reasoning", text: "final check ".repeat(25) } },
    { provider: "antigravity", turnId: "t1", timestamp: "2026-12-25T05:00:14.300Z", seqStart: 7, seqEnd: 7, item: { type: "assistant_message", text: "summary answer ".repeat(40) } },
  ];

  const insp = buildSessionInspection({
    agentId: "a-swim",
    provider: "antigravity",
    epoch: "e1",
    entries: sevenStepEntries,
    retirements: [],
    persistedTurns: [],
    liveTurn: null,
    latestUsage: null,
    calibrationFactor: 1.0,
    truncated: false,
    now: Date.parse("2026-12-25T05:00:15.000Z"),
  });

  const layout = buildSwimlaneLayout(insp.timeline.turns, insp.timeline.actions, 420, {
    minStageWidth: 20,
    now: insp.generatedAt,
  });

  assert.equal(layout.trackWidth, 420, "7 stages * 20px fits inside 420px viewport and fills 100% of trackWidth");
  assert.equal(layout.turns.length, 1);
  assert.equal(layout.turns[0]!.left, 0);
  assert.equal(layout.turns[0]!.width, 420, "turn header must align flush with trackWidth");

  const orderedBlocks = insp.timeline.actions.map((act) => layout.blocksByActionId[act.actionId]!);
  assert.equal(orderedBlocks.length, 7);
  assert.equal(orderedBlocks[0]!.left, 0, "first block starts at x=0");

  // Every sequential block connects strictly head-to-tail (`prev.endX === next.left`) and never overflows `trackWidth`
  for (let i = 0; i < orderedBlocks.length; i += 1) {
    const blk = orderedBlocks[i]!;
    assert.ok(blk.left >= 0 && blk.width >= 16);
    assert.ok(blk.left + blk.width <= layout.trackWidth, `block ${blk.actionId} must not overflow trackWidth`);
    if (i > 0) {
      const prev = orderedBlocks[i - 1]!;
      assert.equal(prev.endX, blk.left, `sequential stage ${i - 1} -> ${i} must meet head-to-tail`);
    }
  }
  const lastBlk = orderedBlocks[orderedBlocks.length - 1]!;
  assert.equal(lastBlk.left + lastBlk.width, layout.trackWidth, "final block ends flush at trackWidth");

  // Consecutive same-axis `thinking` blocks (#1.6 reasoning & #1.7 assistant_message) have a 1px visual seam with zero overlap!
  const think6 = orderedBlocks[5]!;
  const think7 = orderedBlocks[6]!;
  assert.equal(think6.axis, "thinking");
  assert.equal(think7.axis, "thinking");
  assert.equal(think6.touchesNextSameAxis, true);
  assert.equal(think7.touchesPrevSameAxis, true);
  assert.equal(think6.left + think6.width + 1, think7.left, "same-axis touching blocks keep an exact 1px non-overlapping seam");

  // Long 13.95s inference gap stage (#1.4) gets noticeably wider visual allocation than instant user_message (#1.1)
  assert.ok(orderedBlocks[3]!.width > orderedBlocks[0]!.width * 2);

  // 2. Parallel tools (2 on `read` + 1 on `shell`) in Turn 1 + 120s idle pause before Turn 2:
  //    stacks same-axis concurrent reads into subRow 0 and 1 without overlap, and inserts 16px idle break
  const parallelEntries: CanonicalTimelineEntry[] = [
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T05:00:00.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "parallel" } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T05:00:01.000Z", seqStart: 10, seqEnd: 10, item: { type: "tool_call", callId: "r-a", name: "read_file", status: "running", error: null, detail: { type: "read", filePath: "a.ts" } } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T05:00:01.050Z", seqStart: 11, seqEnd: 11, item: { type: "tool_call", callId: "r-b", name: "read_file", status: "running", error: null, detail: { type: "read", filePath: "b.ts" } } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T05:00:01.100Z", seqStart: 12, seqEnd: 12, item: { type: "tool_call", callId: "sh-c", name: "bash", status: "running", error: null, detail: { type: "shell", command: "ls" } } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T05:00:02.000Z", seqStart: 13, seqEnd: 13, item: { type: "tool_call", callId: "r-a", name: "read_file", status: "completed", error: null, detail: { type: "read", filePath: "a.ts", content: "1" } } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T05:00:02.100Z", seqStart: 14, seqEnd: 14, item: { type: "tool_call", callId: "r-b", name: "read_file", status: "completed", error: null, detail: { type: "read", filePath: "b.ts", content: "2" } } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T05:00:02.500Z", seqStart: 15, seqEnd: 15, item: { type: "tool_call", callId: "sh-c", name: "bash", status: "completed", error: null, detail: { type: "shell", command: "ls", exitCode: 0, output: "ok" } } },
    // 120s idle gap before Turn 2
    { provider: "claude", turnId: "t2", timestamp: "2026-12-25T05:02:05.000Z", seqStart: 20, seqEnd: 20, item: { type: "user_message", messageId: "u2", text: "next" } },
    { provider: "claude", turnId: "t2", timestamp: "2026-12-25T05:02:07.000Z", seqStart: 21, seqEnd: 21, item: { type: "assistant_message", text: "done" } },
  ];

  const parInsp = buildSessionInspection({
    agentId: "a-par",
    provider: "claude",
    epoch: "e1",
    entries: parallelEntries,
    retirements: [],
    persistedTurns: [],
    liveTurn: null,
    latestUsage: null,
    calibrationFactor: 1.0,
    truncated: false,
    now: Date.parse("2026-12-25T05:02:08.000Z"),
  });

  const parLayout = buildSwimlaneLayout(parInsp.timeline.turns, parInsp.timeline.actions, 360);
  assert.equal(parLayout.subRowsByAxis.read, 2, "two concurrent read_file calls must stack into 2 non-overlapping sub-rows");
  assert.equal(parLayout.laneHeightByAxis.read, 24);
  assert.equal(parLayout.subRowsByAxis.shell, 1);
  assert.equal(parLayout.laneHeightByAxis.shell, 18);
  assert.equal(parLayout.breaks.length, 1, "120s inter-turn idle pause folds into 1 break column");
  assert.equal(parLayout.breaks[0]!.width, 16);

  const readBlocks = parInsp.timeline.actions
    .filter((a) => a.axis === "read")
    .map((a) => parLayout.blocksByActionId[a.actionId]!);
  assert.equal(readBlocks.length, 2);
  assert.notEqual(readBlocks[0]!.subRow, readBlocks[1]!.subRow, "concurrent blocks on same axis never share a subRow");
  assert.equal(parLayout.turns[1]!.left + parLayout.turns[1]!.width, parLayout.trackWidth);

  // 3. Live open tool (`r-live-a` running at seq 10) + intervening sideband notification (`seq 11`) + completed sibling read (`r-live-b` at seq 12..13):
  //    stays concurrent across 2 sub-rows instead of collapsing onto 1 sequential row!
  const liveConcurrentEntries: CanonicalTimelineEntry[] = [
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T05:10:00.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "live parallel" } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T05:10:01.000Z", seqStart: 10, seqEnd: 10, item: { type: "tool_call", callId: "r-live-a", name: "read_file", status: "running", error: null, detail: { type: "read", filePath: "slow.ts" } } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T05:10:01.100Z", seqStart: 11, seqEnd: 11, item: { type: "notification", level: "info", message: "progress" } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T05:10:01.200Z", seqStart: 12, seqEnd: 12, item: { type: "tool_call", callId: "r-live-b", name: "read_file", status: "running", error: null, detail: { type: "read", filePath: "fast.ts" } } },
    { provider: "claude", turnId: "t1", timestamp: "2026-12-25T05:10:01.400Z", seqStart: 13, seqEnd: 13, item: { type: "tool_call", callId: "r-live-b", name: "read_file", status: "completed", error: null, detail: { type: "read", filePath: "fast.ts", content: "done" } } },
  ];
  const liveConcInsp = buildSessionInspection({
    agentId: "a-live-conc",
    provider: "claude",
    epoch: "e1",
    entries: liveConcurrentEntries,
    retirements: [],
    persistedTurns: [],
    liveTurn: null,
    latestUsage: null,
    calibrationFactor: 1.0,
    truncated: false,
    now: Date.parse("2026-12-25T05:10:03.000Z"),
  });
  const liveConcLayout = buildSwimlaneLayout(liveConcInsp.timeline.turns, liveConcInsp.timeline.actions, 360, {
    now: liveConcInsp.generatedAt,
  });
  assert.equal(liveConcLayout.subRowsByAxis.read, 2, "running tool + completed sibling across sideband notification must keep 2 sub-rows");

  // 4. Parallel stage with 100ms fast read + 10s long shell command followed by a short thinking stage (10.5s total turn):
  //    parallel stage retains its 10s explicit weight (wider than the short trailing thinking stage),
  //    and 50ms-overlapping same-axis reads (`0..30s` and `29.95..60s`) never share a sub-row even when pixel rounding touches!
  const weightedTurn = [
    {
      turnKey: "turn:tw",
      turnIndex: 1,
      outcome: "completed" as const,
      promptExcerpt: "build",
      replyExcerpt: "ok",
      startedAt: 0,
      endedAt: 10_500,
      durationMs: 10_500,
      actionCount: 3,
      toolCount: 2,
      failedCount: 0,
      outputTokens: 30,
      costUsd: null,
    },
  ];
  const weightedActions = [
    {
      actionId: "e1:1",
      actionOrder: 1,
      turnKey: "turn:tw",
      turnIndex: 1,
      turnActionIndex: 1,
      axis: "read" as const,
      itemType: "tool_call",
      name: "read_file",
      target: "a.ts",
      summary: "read a.ts",
      previewExcerpt: "",
      status: "completed" as const,
      startedAt: 0,
      endedAt: 100,
      durationMs: 100,
      ttftMs: null,
      tps: null,
      tpsSource: null,
      timingSource: "observed" as const,
      seqStart: 1,
      seqEnd: 3,
      callId: "c1",
      linesAdded: 0,
      linesRemoved: 0,
      exitCode: null,
      checkKind: null,
      estimatedTokens: 30,
      attachmentCount: 0,
      hasDetail: true,
    },
    {
      actionId: "e1:2",
      actionOrder: 2,
      turnKey: "turn:tw",
      turnIndex: 1,
      turnActionIndex: 2,
      axis: "shell" as const,
      itemType: "tool_call",
      name: "bash",
      target: "npm test",
      summary: "npm test",
      previewExcerpt: "",
      status: "completed" as const,
      startedAt: 10,
      endedAt: 10_010,
      durationMs: 10_000,
      ttftMs: null,
      tps: null,
      tpsSource: null,
      timingSource: "observed" as const,
      seqStart: 2,
      seqEnd: 4,
      callId: "c2",
      linesAdded: 0,
      linesRemoved: 0,
      exitCode: 0,
      checkKind: "test" as const,
      estimatedTokens: 40,
      attachmentCount: 0,
      hasDetail: true,
    },
    {
      actionId: "e1:5",
      actionOrder: 3,
      turnKey: "turn:tw",
      turnIndex: 1,
      turnActionIndex: 3,
      axis: "thinking" as const,
      itemType: "assistant_message",
      name: "助手回复",
      target: "文本输出",
      summary: "done",
      previewExcerpt: "done",
      status: "completed" as const,
      startedAt: 10_500,
      endedAt: 10_500,
      durationMs: 0,
      ttftMs: null,
      tps: null,
      tpsSource: null,
      timingSource: "timeline" as const,
      seqStart: 5,
      seqEnd: 5,
      callId: null,
      linesAdded: 0,
      linesRemoved: 0,
      exitCode: null,
      checkKind: null,
      estimatedTokens: 25,
      attachmentCount: 0,
      hasDetail: true,
    },
  ];
  const weightedLayout = buildSwimlaneLayout(weightedTurn, weightedActions, 400);
  assert.ok(
    weightedLayout.blocksByActionId["e1:2"]!.width > weightedLayout.blocksByActionId["e1:5"]!.width * 2,
    "10s parallel shell stage must outweigh 0.5s trailing thinking stage",
  );

  // 50ms overlap (`0..30_000` and `29_950..60_000`) whose rounded pixel boundary touches at 180px still allocates 2 sub-rows
  const roundedOverlapActions = [
    { ...weightedActions[0]!, actionId: "e1:r1", startedAt: 0, endedAt: 30_000, durationMs: 30_000, seqStart: 1, seqEnd: 3 },
    { ...weightedActions[0]!, actionId: "e1:r2", actionOrder: 2, turnActionIndex: 2, startedAt: 29_950, endedAt: 60_000, durationMs: 30_050, seqStart: 2, seqEnd: 4 },
  ];
  const roundedOverlapLayout = buildSwimlaneLayout(
    [{ ...weightedTurn[0]!, endedAt: 60_000, durationMs: 60_000, actionCount: 2 }],
    roundedOverlapActions,
    360,
  );
  assert.equal(roundedOverlapLayout.subRowsByAxis.read, 2, "genuine 50ms overlap must not collapse onto 1 sub-row after pixel rounding");

  // 5. Zero-duration sideband notification at 8s inside a 0..10s shell stage MUST NOT erase relative timing of two sequential reads (0..5s and 5..10s):
  //    both reads share subRow 0 and touch head-to-tail at x=180!
  const sidebandTimedActions = [
    { ...weightedActions[1]!, actionId: "e1:sh10", startedAt: 0, endedAt: 10_000, durationMs: 10_000, seqStart: 1, seqEnd: 7 },
    { ...weightedActions[0]!, actionId: "e1:rd0_5", actionOrder: 2, turnActionIndex: 2, startedAt: 0, endedAt: 5000, durationMs: 5000, seqStart: 2, seqEnd: 3 },
    { ...weightedActions[0]!, actionId: "e1:rd5_10", actionOrder: 3, turnActionIndex: 3, startedAt: 5000, endedAt: 10_000, durationMs: 5000, seqStart: 4, seqEnd: 5 },
    {
      ...weightedActions[2]!,
      actionId: "e1:notif8",
      actionOrder: 4,
      turnActionIndex: 4,
      axis: "system" as const,
      itemType: "notification",
      name: "通知",
      startedAt: 8000,
      endedAt: 8000,
      durationMs: 0,
      seqStart: 6,
      seqEnd: 6,
    },
  ];
  const sidebandTimedLayout = buildSwimlaneLayout(
    [{ ...weightedTurn[0]!, endedAt: 10_000, durationMs: 10_000, actionCount: 4 }],
    sidebandTimedActions,
    360,
  );
  assert.equal(sidebandTimedLayout.subRowsByAxis.read, 1, "two sequential reads inside a long shell stage with a notification must share subRow 0");
  assert.equal(sidebandTimedLayout.blocksByActionId["e1:rd0_5"]!.subRow, 0);
  assert.equal(sidebandTimedLayout.blocksByActionId["e1:rd5_10"]!.subRow, 0);
  assert.equal(sidebandTimedLayout.blocksByActionId["e1:rd0_5"]!.touchesNextSameAxis, true);
});

test("buildSwimlaneLayout applies B2 adaptive sub-row packing with comfortable bar height, centers isolated steps on multi-row lanes, and tracks concurrent sibling groups", () => {
  // 1. Verify B2 adaptive curve across 1..12 concurrent sub-rows: generous 7-12px bars for 1..7, soft 60px cap for 8..11, >=4px floor without clipping for >=12
  const expected: Array<[number, number, number]> = [
    [1, 18, 12],
    [2, 24, 9],
    [3, 32, 8],
    [4, 39, 8],
    [5, 43, 7],
    [6, 51, 7],
    [7, 59, 7],
    [8, 60, 6],
    [9, 60, 5],
    [10, 60, 4.5],
    [11, 60, 4],
    [12, 63, 4],
  ];
  for (const [count, laneH, barH] of expected) {
    const m = computeSwimlaneLaneMetrics(count);
    assert.equal(m.laneHeight, laneH, `subRowCount=${count} laneHeight`);
    assert.equal(m.barHeight, barH, `subRowCount=${count} barHeight`);
    const stackBottom = m.padY + count * m.barHeight + (count - 1) * m.gap;
    assert.ok(
      stackBottom <= m.laneHeight - m.padY + 1e-6,
      `subRowCount=${count} stacked bars (${stackBottom}) must fit symmetrically within laneHeight (${m.laneHeight})`,
    );
  }

  // 2. Build a 2-turn multi-stage session on the `read` axis:
  //    - Turn 1 Stage 1: 7 concurrent read_file calls (all overlapping in [1000..2000])
  //    - Turn 2 Stage 2: 1 isolated read_file call (no concurrency in this stage!)
  //    - Turn 2 Stage 3: 2 concurrent read_file calls
  const baseAction = {
    turnKey: "turn:t1",
    turnIndex: 1,
    itemType: "tool_call",
    axis: "read" as const,
    name: "read_file",
    target: "sample.ts",
    status: "completed" as const,
    summary: "read sample",
    previewExcerpt: "",
    ttftMs: null,
    tps: null,
    tpsSource: null,
    timingSource: "observed" as const,
    callId: null,
    linesAdded: 0,
    linesRemoved: 0,
    exitCode: null,
    checkKind: null,
    estimatedTokens: 120,
    attachmentCount: 0,
    hasDetail: true,
  };
  const turns = [
    {
      turnKey: "turn:t1",
      turnIndex: 1,
      outcome: "completed" as const,
      promptExcerpt: "t1",
      replyExcerpt: "r1",
      startedAt: 1000,
      endedAt: 2000,
      durationMs: 1000,
      actionCount: 7,
      toolCount: 7,
      failedCount: 0,
      outputTokens: 120,
      costUsd: null,
    },
    {
      turnKey: "turn:t2",
      turnIndex: 2,
      outcome: "completed" as const,
      promptExcerpt: "t2",
      replyExcerpt: "r2",
      startedAt: 3000,
      endedAt: 5000,
      durationMs: 2000,
      actionCount: 3,
      toolCount: 3,
      failedCount: 0,
      outputTokens: 80,
      costUsd: null,
    },
  ];
  const actions = [
    // 7 concurrent reads in Turn 1 (seqStart 1..7, all seqEnd 14)
    ...Array.from({ length: 7 }, (_, i) => ({
      ...baseAction,
      actionId: `e1:r7-${i}`,
      actionOrder: i + 1,
      turnActionIndex: i + 1,
      seqStart: i + 1,
      seqEnd: 14,
      startedAt: 1000 + i * 20,
      endedAt: 1600 + i * 50,
      durationMs: 600 + i * 30,
    })),
    // 1 isolated read in Turn 2
    {
      ...baseAction,
      turnKey: "turn:t2",
      turnIndex: 2,
      actionId: "e1:r1-solo",
      actionOrder: 8,
      turnActionIndex: 1,
      seqStart: 20,
      seqEnd: 21,
      startedAt: 3000,
      endedAt: 3500,
      durationMs: 500,
    },
    // 2 concurrent reads in Turn 2
    {
      ...baseAction,
      turnKey: "turn:t2",
      turnIndex: 2,
      actionId: "e1:r2-a",
      actionOrder: 9,
      turnActionIndex: 2,
      seqStart: 22,
      seqEnd: 25,
      startedAt: 4000,
      endedAt: 4700,
      durationMs: 700,
    },
    {
      ...baseAction,
      turnKey: "turn:t2",
      turnIndex: 2,
      actionId: "e1:r2-b",
      actionOrder: 10,
      turnActionIndex: 3,
      seqStart: 23,
      seqEnd: 26,
      startedAt: 4100,
      endedAt: 5000,
      durationMs: 900,
    },
  ];

  const layout = buildSwimlaneLayout(turns, actions, 420);
  assert.equal(layout.subRowsByAxis.read, 7);
  assert.equal(layout.laneHeightByAxis.read, 59);

  // All 7 concurrent reads get 7px bars strictly separated without overlap and share a 7-member concurrentGroupIds list
  const r7Blocks = Array.from({ length: 7 }, (_, i) => layout.blocksByActionId[`e1:r7-${i}`]!).sort(
    (a, b) => a.top - b.top,
  );
  for (let i = 0; i < 7; i += 1) {
    assert.equal(r7Blocks[i]!.height, 7);
    assert.ok(r7Blocks[i]!.top >= 2 && r7Blocks[i]!.top + r7Blocks[i]!.height <= 57);
    assert.equal(r7Blocks[i]!.concurrentGroupIds.length, 7);
    if (i > 0) {
      assert.ok(
        r7Blocks[i - 1]!.top + r7Blocks[i - 1]!.height < r7Blocks[i]!.top,
        `7-way concurrent bar ${i} must not overlap bar ${i - 1} vertically`,
      );
    }
  }

  // Isolated Turn-2 read on the 59px lane centers vertically with full 12px height (not shrunk to 7px!)
  const soloBlock = layout.blocksByActionId["e1:r1-solo"]!;
  assert.equal(soloBlock.height, 12);
  assert.equal(soloBlock.top, Math.round((59 - 12) / 2));
  assert.deepEqual(soloBlock.concurrentGroupIds, ["e1:r1-solo"]);

  // 2-way concurrent Turn-2 reads on the 59px lane get 9px bars centered vertically as a 2-row stack (20px tall -> top 20 & 31)
  const r2Blocks = [layout.blocksByActionId["e1:r2-a"]!, layout.blocksByActionId["e1:r2-b"]!].sort(
    (a, b) => a.top - b.top,
  );
  assert.equal(r2Blocks[0]!.height, 9);
  assert.equal(r2Blocks[1]!.height, 9);
  assert.equal(r2Blocks[1]!.top - (r2Blocks[0]!.top + r2Blocks[0]!.height), 2);
  assert.equal(r2Blocks[0]!.top, Math.round((59 - 20) / 2));
  assert.deepEqual(r2Blocks[0]!.concurrentGroupIds, ["e1:r2-a", "e1:r2-b"]);

  // Verify 1px horizontal seam separates solo centered block from overlapping-Y neighbor block in the adjacent stage
  assert.equal(soloBlock.touchesNextSameAxis, true, "adjacent vertically-overlapping blocks on same axis must keep a 1px horizontal seam");
  assert.equal(soloBlock.left + soloBlock.width, r2Blocks[0]!.left - 1, "1px horizontal seam leaves exact 1px separation");

  // 3. Mixed-stage concurrency vs isolation (P1 #1): long shell (0..1000ms) keeps 3 reads in one stage:
  //    A (100..300ms) & B (200..400ms) truly overlap; C (700..800ms) is isolated -> A/B get 9px + sibling group of 2, C gets 12px centered + singleton!
  const mixedTurn = [
    {
      ...turns[0]!,
      turnKey: "turn:mixed",
      startedAt: 0,
      endedAt: 1000,
      durationMs: 1000,
      actionCount: 4,
      toolCount: 4,
    },
  ];
  const mixedActions = [
    {
      ...baseAction,
      turnKey: "turn:mixed",
      axis: "shell" as const,
      name: "bash",
      actionId: "m:sh",
      actionOrder: 1,
      turnActionIndex: 1,
      seqStart: 1,
      seqEnd: 10,
      startedAt: 0,
      endedAt: 1000,
      durationMs: 1000,
    },
    {
      ...baseAction,
      turnKey: "turn:mixed",
      actionId: "m:rA",
      actionOrder: 2,
      turnActionIndex: 2,
      seqStart: 2,
      seqEnd: 4,
      startedAt: 100,
      endedAt: 300,
      durationMs: 200,
    },
    {
      ...baseAction,
      turnKey: "turn:mixed",
      actionId: "m:rB",
      actionOrder: 3,
      turnActionIndex: 3,
      seqStart: 3,
      seqEnd: 5,
      startedAt: 200,
      endedAt: 400,
      durationMs: 200,
    },
    {
      ...baseAction,
      turnKey: "turn:mixed",
      actionId: "m:rC",
      actionOrder: 4,
      turnActionIndex: 4,
      seqStart: 6,
      seqEnd: 7,
      startedAt: 700,
      endedAt: 800,
      durationMs: 100,
    },
  ];
  const mixedLayout = buildSwimlaneLayout(mixedTurn, mixedActions, 400);
  const mA = mixedLayout.blocksByActionId["m:rA"]!;
  const mB = mixedLayout.blocksByActionId["m:rB"]!;
  const mC = mixedLayout.blocksByActionId["m:rC"]!;
  assert.equal(mixedLayout.laneHeightByAxis.read, 24);
  assert.equal(mA.height, 9);
  assert.equal(mB.height, 9);
  assert.deepEqual(mA.concurrentGroupIds, ["m:rA", "m:rB"]);
  assert.deepEqual(mB.concurrentGroupIds, ["m:rA", "m:rB"]);
  assert.equal(mC.height, 12, "isolated read inside a long shell stage must stay centered at 12px");
  assert.equal(mC.top, Math.round((24 - 12) / 2));
  assert.deepEqual(mC.concurrentGroupIds, ["m:rC"], "isolated read must NOT be lumped into earlier concurrent sibling group");

  // 4. Pixel-only collision via minSubW inside a narrow stage must separate visually without faking semantic concurrency!
  const narrowSeqActions = [
    {
      ...baseAction,
      turnKey: "turn:mixed",
      axis: "shell" as const,
      name: "bash",
      actionId: "n:sh",
      actionOrder: 1,
      turnActionIndex: 1,
      seqStart: 1,
      seqEnd: 10,
      startedAt: 0,
      endedAt: 1000,
      durationMs: 1000,
    },
    {
      ...baseAction,
      turnKey: "turn:mixed",
      actionId: "n:r1",
      actionOrder: 2,
      turnActionIndex: 2,
      seqStart: 2,
      seqEnd: 3,
      startedAt: 0,
      endedAt: 50,
      durationMs: 50,
    },
    {
      ...baseAction,
      turnKey: "turn:mixed",
      actionId: "n:r2",
      actionOrder: 3,
      turnActionIndex: 3,
      seqStart: 4,
      seqEnd: 5,
      startedAt: 50,
      endedAt: 100,
      durationMs: 50,
    },
  ];
  const narrowSeqLayout = buildSwimlaneLayout(mixedTurn, narrowSeqActions, 60);
  const n1 = narrowSeqLayout.blocksByActionId["n:r1"]!;
  const n2 = narrowSeqLayout.blocksByActionId["n:r2"]!;
  assert.notEqual(n1.subRow, n2.subRow, "pixel-clamped sequential bars still separate vertically for visual legibility");
  assert.ok(n1.top + n1.height < n2.top || n2.top + n2.height < n1.top);
  assert.deepEqual(n1.concurrentGroupIds, ["n:r1"], "pixel-only collision must NOT mark sequential reads as semantic concurrent siblings");
  assert.deepEqual(n2.concurrentGroupIds, ["n:r2"]);

  // 5. Cross-subrow 1px seam test (P2 #4): 2 stacked reads in Stage 1 (subRow 0 [2..11] & subRow 1 [13..22]) immediately followed
  //    by a centered solo read in Stage 2 (subRow 0 [6..18]) -> overlaps BOTH subRow 0 AND subRow 1 vertically -> BOTH get exact 1px seam!
  const crossSeamTurns = [
    { ...turns[0]!, turnKey: "turn:cs", startedAt: 0, endedAt: 2000, durationMs: 2000, actionCount: 3, toolCount: 3 },
  ];
  const crossSeamActions = [
    { ...baseAction, turnKey: "turn:cs", actionId: "cs:a", actionOrder: 1, turnActionIndex: 1, seqStart: 1, seqEnd: 4, startedAt: 0, endedAt: 1000, durationMs: 1000 },
    { ...baseAction, turnKey: "turn:cs", actionId: "cs:b", actionOrder: 2, turnActionIndex: 2, seqStart: 2, seqEnd: 4, startedAt: 0, endedAt: 1000, durationMs: 1000 },
    { ...baseAction, turnKey: "turn:cs", actionId: "cs:solo", actionOrder: 3, turnActionIndex: 3, seqStart: 5, seqEnd: 6, startedAt: 1000, endedAt: 2000, durationMs: 1000 },
  ];
  const crossSeamLayout = buildSwimlaneLayout(crossSeamTurns, crossSeamActions, 300);
  const csA = crossSeamLayout.blocksByActionId["cs:a"]!;
  const csB = crossSeamLayout.blocksByActionId["cs:b"]!;
  const csSolo = crossSeamLayout.blocksByActionId["cs:solo"]!;
  assert.equal(csA.subRow, 0);
  assert.equal(csB.subRow, 1);
  assert.equal(csSolo.subRow, 0);
  assert.equal(csB.touchesNextSameAxis, true, "subRow 1 block overlapping centered solo block vertically must get 1px seam");
  assert.equal(csB.left + csB.width, csSolo.left - 1, "subRow 1 block ends exactly 1px before adjacent centered solo block");
  assert.equal(csA.left + csA.width, csSolo.left - 1, "subRow 0 block also ends exactly 1px before adjacent centered solo block");
});

test("reconstructContextDeltaAtPoint computes exact added, edited, compacted, and removed entries with visible-token conservation across turn and step intervals", () => {
  const projection: ContextProjection = {
    windowMaxTokens: 200_000,
    windowUsedTokens: 12_000,
    remainingTokens: 188_000,
    windowPercent: 6,
    baselineTokens: 5000,
    baselineReason: "whitebox_sections",
    currentComposition: [],
    turnPoints: [
      {
        pointId: "turn:1",
        granularity: "turn",
        order: 1,
        turnKey: "turn:t1",
        turnIndex: 1,
        actionOrder: 2,
        label: "#1",
        timestamp: 1000,
        totalVisibleTokens: 3000,
        totalEstimatedWindowTokens: 8000,
        netDeltaTokens: 3000,
        compactedDropTokens: 0,
        categories: { baseline: 5000, user: 500, tool_output: 2500, tool_input: 0, assistant: 0, reasoning: 0, injected: 0 },
        deltas: { baseline: 5000, user: 500, tool_output: 2500, tool_input: 0, assistant: 0, reasoning: 0, injected: 0 },
        flags: [],
        brief: { user: "u1", incoming: "read", response: "ok", userItemId: "i-u1", incomingItemId: "i-read1", responseItemId: null },
        reportedWindowUsedTokens: null,
        reportedOutputTokens: null,
        reportedCacheHitPercent: null,
      },
      {
        pointId: "turn:2",
        granularity: "turn",
        order: 2,
        turnKey: "turn:t2",
        turnIndex: 2,
        actionOrder: 5,
        label: "#2",
        timestamp: 2000,
        totalVisibleTokens: 1900,
        totalEstimatedWindowTokens: 6900,
        netDeltaTokens: -1100,
        compactedDropTokens: 500,
        categories: { baseline: 5000, user: 0, tool_output: 900, tool_input: 0, assistant: 700, reasoning: 0, injected: 300 },
        deltas: { baseline: 0, user: -500, tool_output: -1600, tool_input: 0, assistant: 700, reasoning: 0, injected: 300 },
        flags: ["compaction", "context_edit"],
        brief: { user: "u2", incoming: "trim", response: "ans", userItemId: null, incomingItemId: null, responseItemId: "i-ans2" },
        reportedWindowUsedTokens: null,
        reportedOutputTokens: null,
        reportedCacheHitPercent: null,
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
        timestamp: 900,
        totalVisibleTokens: 500,
        totalEstimatedWindowTokens: null,
        netDeltaTokens: 500,
        compactedDropTokens: 0,
        categories: { baseline: 0, user: 500, tool_output: 0, tool_input: 0, assistant: 0, reasoning: 0, injected: 0 },
        deltas: { baseline: 0, user: 500, tool_output: 0, tool_input: 0, assistant: 0, reasoning: 0, injected: 0 },
        flags: [],
        brief: { user: "u1", incoming: "", response: "", userItemId: "i-u1", incomingItemId: null, responseItemId: null },
        reportedWindowUsedTokens: null,
        reportedOutputTokens: null,
        reportedCacheHitPercent: null,
      },
      {
        pointId: "step:2",
        granularity: "step",
        order: 2,
        turnKey: "turn:t1",
        turnIndex: 1,
        actionOrder: 2,
        label: "S2",
        timestamp: 1000,
        totalVisibleTokens: 3000,
        totalEstimatedWindowTokens: null,
        netDeltaTokens: 2500,
        compactedDropTokens: 0,
        categories: { baseline: 0, user: 500, tool_output: 2500, tool_input: 0, assistant: 0, reasoning: 0, injected: 0 },
        deltas: { baseline: 0, user: 0, tool_output: 2500, tool_input: 0, assistant: 0, reasoning: 0, injected: 0 },
        flags: [],
        brief: { user: "u1", incoming: "read", response: "", userItemId: null, incomingItemId: "i-read1", responseItemId: null },
        reportedWindowUsedTokens: null,
        reportedOutputTokens: null,
        reportedCacheHitPercent: null,
      },
      {
        pointId: "step:3",
        granularity: "step",
        order: 3,
        turnKey: "turn:t2",
        turnIndex: 2,
        actionOrder: 3,
        label: "S3",
        timestamp: 1500,
        totalVisibleTokens: 1200,
        totalEstimatedWindowTokens: null,
        netDeltaTokens: -1800,
        compactedDropTokens: 500,
        categories: { baseline: 0, user: 0, tool_output: 900, tool_input: 0, assistant: 0, reasoning: 0, injected: 300 },
        deltas: { baseline: 0, user: -500, tool_output: -1600, tool_input: 0, assistant: 0, reasoning: 0, injected: 300 },
        flags: ["compaction", "context_edit"],
        brief: { user: "—", incoming: "compact+edit", response: "", userItemId: null, incomingItemId: null, responseItemId: null },
        reportedWindowUsedTokens: null,
        reportedOutputTokens: null,
        reportedCacheHitPercent: null,
      },
      {
        pointId: "step:5",
        granularity: "step",
        order: 4,
        turnKey: "turn:t2",
        turnIndex: 2,
        actionOrder: 5,
        label: "S5",
        timestamp: 2000,
        totalVisibleTokens: 1900,
        totalEstimatedWindowTokens: null,
        netDeltaTokens: 700,
        compactedDropTokens: 0,
        categories: { baseline: 0, user: 0, tool_output: 900, tool_input: 0, assistant: 700, reasoning: 0, injected: 300 },
        deltas: { baseline: 0, user: 0, tool_output: 0, tool_input: 0, assistant: 700, reasoning: 0, injected: 0 },
        flags: [],
        brief: { user: "—", incoming: "—", response: "ans", userItemId: null, incomingItemId: null, responseItemId: "i-ans2" },
        reportedWindowUsedTokens: null,
        reportedOutputTokens: null,
        reportedCacheHitPercent: null,
      },
    ],
    events: [],
    items: [
      {
        itemId: "i-u1",
        actionId: "a1",
        actionOrder: 1,
        turnKey: "turn:t1",
        turnIndex: 1,
        seqStart: 1,
        seqEnd: 1,
        category: "user",
        assistantKind: null,
        title: "用户消息 #1",
        subtitle: "t1",
        excerpt: "u1",
        tokens: 500,
        attachmentCount: 0,
        estimatedCompactedAtOrder: 3,
      },
      {
        itemId: "i-read1",
        actionId: "a2",
        actionOrder: 2,
        turnKey: "turn:t1",
        turnIndex: 1,
        seqStart: 2,
        seqEnd: 2,
        category: "tool_output",
        assistantKind: null,
        title: "read_file 返回",
        subtitle: "src/app.ts",
        excerpt: "content",
        tokens: 2000,
        attachmentCount: 0,
        estimatedCompactedAtOrder: null,
        contextEdits: [{ editActionOrder: 3, tokensAfter: 900, removed: false }],
      },
      {
        itemId: "i-removed1",
        actionId: "a2",
        actionOrder: 2,
        turnKey: "turn:t1",
        turnIndex: 1,
        seqStart: 3,
        seqEnd: 3,
        category: "tool_output",
        assistantKind: null,
        title: "bash 冗长日志",
        subtitle: "npm test",
        excerpt: "logs",
        tokens: 500,
        attachmentCount: 0,
        estimatedCompactedAtOrder: null,
        contextEdits: [{ editActionOrder: 3, tokensAfter: 0, removed: true }],
      },
      {
        itemId: "i-compact-summary",
        actionId: "a3",
        actionOrder: 3,
        turnKey: "turn:t2",
        turnIndex: 2,
        seqStart: 4,
        seqEnd: 4,
        category: "injected",
        assistantKind: null,
        title: "压缩摘要",
        subtitle: "compaction",
        excerpt: "summary",
        tokens: 300,
        attachmentCount: 0,
        estimatedCompactedAtOrder: null,
      },
      {
        itemId: "i-ephemeral-t2",
        actionId: "a4",
        actionOrder: 4,
        turnKey: "turn:t2",
        turnIndex: 2,
        seqStart: 5,
        seqEnd: 5,
        category: "tool_input",
        assistantKind: "tool",
        title: "同轮创建并移除",
        subtitle: "tmp",
        excerpt: "tmp",
        tokens: 400,
        attachmentCount: 0,
        estimatedCompactedAtOrder: null,
        contextEdits: [{ editActionOrder: 5, tokensAfter: 0, removed: true }],
      },
      {
        itemId: "i-ans2",
        actionId: "a5",
        actionOrder: 5,
        turnKey: "turn:t2",
        turnIndex: 2,
        seqStart: 6,
        seqEnd: 6,
        category: "assistant",
        assistantKind: "answer",
        title: "助手回复 #2",
        subtitle: "t2",
        excerpt: "done",
        tokens: 700,
        attachmentCount: 0,
        estimatedCompactedAtOrder: null,
      },
    ],
    observedTools: [],
    highlights: [],
  };

  // Turn 1 delta: prevOrder=0 -> targetOrder=2 (3 added items, total +3000)
  const turn1Delta = reconstructContextDeltaAtPoint(projection, "turn", projection.turnPoints[0]!);
  assert.equal(turn1Delta.prevOrder, 0);
  assert.equal(turn1Delta.targetOrder, 2);
  assert.equal(turn1Delta.addedCount, 3);
  assert.equal(turn1Delta.editedCount, 0);
  assert.equal(turn1Delta.removedCount, 0);
  assert.equal(turn1Delta.netVisibleDeltaTokens, 3000);
  assert.equal(turn1Delta.baselineDeltaTokens, 5000);

  // Turn 2 delta: prevOrder=2 -> targetOrder=5
  // - i-u1 compacted (-500)
  // - i-read1 edited (2000 -> 900, -1100)
  // - i-removed1 edit-removed (-500)
  // - i-compact-summary added (+300)
  // - i-ephemeral-t2 added & removed inside Turn 2 (sameIntervalArchived=true, delta=0)
  // - i-ans2 added (+700)
  // Net visible delta: -500 - 1100 - 500 + 300 + 0 + 700 = -1100 (exact match to 1900 - 3000!)
  const turn2Delta = reconstructContextDeltaAtPoint(projection, "turn", projection.turnPoints[1]!);
  assert.equal(turn2Delta.prevOrder, 2);
  assert.equal(turn2Delta.targetOrder, 5);
  assert.equal(turn2Delta.addedCount, 2);
  assert.equal(turn2Delta.editedCount, 1);
  assert.equal(turn2Delta.removedCount, 3);
  assert.equal(turn2Delta.netVisibleDeltaTokens, -1100);
  const sumEntries = turn2Delta.entries.reduce((sum, e) => sum + e.deltaTokens, 0);
  assert.equal(sumEntries, turn2Delta.netVisibleDeltaTokens, "sum of entry deltas must strictly conserve visible delta");

  const byId = new Map(turn2Delta.entries.map((e) => [e.item.itemId, e]));
  assert.equal(byId.get("i-u1")?.changeKind, "compacted");
  assert.equal(byId.get("i-u1")?.deltaTokens, -500);
  assert.equal(byId.get("i-read1")?.changeKind, "edited");
  assert.equal(byId.get("i-read1")?.deltaTokens, -1100);
  assert.equal(byId.get("i-removed1")?.changeKind, "removed");
  assert.equal(byId.get("i-removed1")?.deltaTokens, -500);
  assert.equal(byId.get("i-compact-summary")?.changeKind, "added");
  assert.equal(byId.get("i-compact-summary")?.deltaTokens, 300);
  assert.equal(byId.get("i-ephemeral-t2")?.changeKind, "removed");
  assert.equal(byId.get("i-ephemeral-t2")?.sameIntervalArchived, true);
  assert.equal(byId.get("i-ephemeral-t2")?.deltaTokens, 0);
  assert.equal(byId.get("i-ans2")?.changeKind, "added");
  assert.equal(byId.get("i-ans2")?.deltaTokens, 700);

  const toolOutComp = turn2Delta.compositionDeltas.find((c) => c.category === "tool_output");
  assert.equal(toolOutComp?.deltaTokens, -1600);
  const userComp = turn2Delta.compositionDeltas.find((c) => c.category === "user");
  assert.equal(userComp?.deltaTokens, -500);
  const assistantComp = turn2Delta.compositionDeltas.find((c) => c.category === "assistant");
  assert.equal(assistantComp?.deltaTokens, 700);

  // Step 3 delta (prevOrder=2 -> targetOrder=3): isolates exact compaction + edit step without Turn 2's later assistant reply
  const step3Delta = reconstructContextDeltaAtPoint(projection, "step", projection.stepPoints[2]!);
  assert.equal(step3Delta.netVisibleDeltaTokens, -1800);
  assert.equal(step3Delta.entries.some((e) => e.item.itemId === "i-ans2"), false);
  assert.equal(step3Delta.entries.some((e) => e.item.itemId === "i-u1" && e.changeKind === "compacted"), true);

  // P0 regression: remove at S2 -> restore with 100 tokens at S3 -> compact at S4
  // Must emit +100 addition at S3, attribute S4 archival to "compacted" (NOT stale S2 "removed"),
  // and conserve exact visible token deltas against independent `reconstructContextAtOrder` at every step!
  const restoreProj: ContextProjection = {
    ...projection,
    baselineTokens: null,
    turnPoints: [],
    stepPoints: [1, 2, 3, 4].map((ord) => ({
      pointId: `step:${ord}`,
      granularity: "step" as const,
      order: ord,
      turnKey: "turn:t1",
      turnIndex: 1,
      actionOrder: ord,
      label: `S${ord}`,
      timestamp: ord * 1000,
      totalVisibleTokens: 0,
      totalEstimatedWindowTokens: null,
      netDeltaTokens: 0,
      compactedDropTokens: 0,
      categories: { baseline: 0, user: 0, tool_output: 0, tool_input: 0, assistant: 0, reasoning: 0, injected: 0 },
      deltas: { baseline: 0, user: 0, tool_output: 0, tool_input: 0, assistant: 0, reasoning: 0, injected: 0 },
      flags: [],
      brief: { user: "", incoming: "", response: "", userItemId: null, incomingItemId: null, responseItemId: null },
      reportedWindowUsedTokens: null,
      reportedOutputTokens: null,
      reportedCacheHitPercent: null,
    })),
    items: [
      {
        itemId: "i-restore",
        actionId: "a1",
        actionOrder: 1,
        turnKey: "turn:t1",
        turnIndex: 1,
        seqStart: 1,
        seqEnd: 1,
        category: "tool_output",
        assistantKind: null,
        title: "先移除后恢复再压缩",
        subtitle: "src/x.ts",
        excerpt: "restored",
        tokens: 200,
        attachmentCount: 0,
        estimatedCompactedAtOrder: 4,
        contextEdits: [
          { editActionOrder: 2, tokensAfter: 0, removed: true },
          { editActionOrder: 3, tokensAfter: 100, removed: false },
        ],
      },
    ],
  };

  let prevVisible = 0;
  for (const pt of restoreProj.stepPoints) {
    const delta = reconstructContextDeltaAtPoint(restoreProj, "step", pt);
    const snap = reconstructContextAtOrder(restoreProj, pt.actionOrder);
    const expectedNet = snap.totalTokens - prevVisible;
    assert.equal(
      delta.netVisibleDeltaTokens,
      expectedNet,
      `step ${pt.label} netVisibleDeltaTokens (${delta.netVisibleDeltaTokens}) must equal reconstructed diff (${expectedNet})`,
    );
    assert.equal(
      delta.entries.reduce((sum, e) => sum + e.deltaTokens, 0),
      expectedNet,
    );
    prevVisible = snap.totalTokens;
  }

  const s2Delta = reconstructContextDeltaAtPoint(restoreProj, "step", restoreProj.stepPoints[1]!);
  assert.equal(s2Delta.entries[0]?.changeKind, "removed");
  assert.equal(s2Delta.entries[0]?.deltaTokens, -200);

  const s3Delta = reconstructContextDeltaAtPoint(restoreProj, "step", restoreProj.stepPoints[2]!);
  assert.equal(s3Delta.addedCount, 1);
  assert.equal(s3Delta.entries[0]?.changeKind, "added");
  assert.equal(s3Delta.entries[0]?.deltaTokens, 100);

  const s4Delta = reconstructContextDeltaAtPoint(restoreProj, "step", restoreProj.stepPoints[3]!);
  assert.equal(s4Delta.removedCount, 1);
  assert.equal(s4Delta.entries[0]?.changeKind, "compacted", "item restored before compaction must be attributed to compacted, not prior edit removal");
  assert.equal(s4Delta.entries[0]?.deltaTokens, -100);

  // P1 regression: buildSessionInspection aligns compactionSummaries to unified projected actionOrder
  // when standalone context_edit steps shift projected orders, and sets projectedActionOrder=null when unmatched!
  const entriesWithPreCompEdit: CanonicalTimelineEntry[] = [
    {
      provider: "pi",
      turnId: "t1",
      timestamp: "2026-12-27T00:00:01.000Z",
      seqStart: 1,
      seqEnd: 1,
      item: { type: "user_message", messageId: "m-user-1", text: "analyze logs" },
    },
    {
      provider: "pi",
      turnId: "t1",
      timestamp: "2026-12-27T00:00:03.000Z",
      seqStart: 2,
      seqEnd: 2,
      item: { type: "compaction", status: "completed", trigger: "auto", preTokens: 40_000 },
    },
  ];
  const alignedInsp = buildSessionInspection({
    agentId: "a-comp-align",
    provider: "pi",
    epoch: "e1",
    entries: entriesWithPreCompEdit,
    retirements: [],
    persistedTurns: [],
    liveTurn: null,
    latestUsage: null,
    calibrationFactor: 1.0,
    truncated: false,
    now: Date.parse("2026-12-27T00:00:05.000Z"),
    enrichment: {
      status: { mode: "local", provider: "pi", label: "Pi 本地日志", detail: null, fileLabel: "s.jsonl", lastSyncedAt: 5000 },
      fileIdentity: null,
      usageComplete: false,
      baseline: null,
      apiSteps: [],
      toolTimingsByCallId: new Map(),
      compactions: [],
      compactedEntryIds: new Set(),
      compactionExact: false,
      compactionSummaries: [
        {
          actionOrder: 2, // raw Pi seqCounter before standalone edit shifts projected compaction to order 3!
          summary: "compacted after inline edit",
          tokensBefore: 40_000,
          tokensAfter: 12_000,
          readFiles: [],
          modifiedFiles: [],
        },
      ],
      contextEditsByTargetId: new Map(),
      contextEditTransitions: [
        {
          editId: "ed-1",
          targetEntryId: "m-user-1",
          targetCallId: null,
          timestamp: Date.parse("2026-12-27T00:00:02.000Z"),
          localSeq: 1,
          tokensAfter: 20,
          removed: false,
        },
      ],
      cacheDiagnostics: [],
      branchSummary: null,
      subagentTree: null,
      fileChurn: [],
      errorClusters: [],
      checkHistory: [],
      sessionUsage: null,
      localEntries: [],
      offsetByLocalSeq: new Map(),
      offsetByCallId: new Map(),
    },
  });
  const projectedCompStep = alignedInsp.context.stepPoints.find((p) => p.flags.includes("compaction"));
  assert.ok(projectedCompStep, "projected compaction step must exist");
  assert.equal(projectedCompStep.actionOrder, 3, "standalone edit before compaction shifts compaction to projected order 3");
  assert.equal(alignedInsp.context.compactionSummaries?.[0]?.actionOrder, 3);
  assert.equal(alignedInsp.context.compactionSummaries?.[0]?.projectedActionOrder, 3);

  const unmatchedInsp = buildSessionInspection({
    agentId: "a-comp-unmatched",
    provider: "antigravity",
    epoch: "e1",
    entries: [entriesWithPreCompEdit[0]!],
    retirements: [],
    persistedTurns: [],
    liveTurn: null,
    latestUsage: null,
    calibrationFactor: 1.0,
    truncated: false,
    now: Date.parse("2026-12-27T00:00:05.000Z"),
    enrichment: {
      status: { mode: "local", provider: "antigravity", label: "Agy 本地日志", detail: null, fileLabel: "t.jsonl", lastSyncedAt: 5000 },
      fileIdentity: null,
      usageComplete: false,
      baseline: null,
      apiSteps: [],
      toolTimingsByCallId: new Map(),
      compactions: [],
      compactedEntryIds: new Set(),
      compactionExact: false,
      compactionSummaries: [
        { actionOrder: 1, summary: "checkpoint without canonical compaction", tokensBefore: null, tokensAfter: null, readFiles: [], modifiedFiles: [] },
      ],
      contextEditsByTargetId: new Map(),
      contextEditTransitions: [],
      cacheDiagnostics: [],
      branchSummary: null,
      subagentTree: null,
      fileChurn: [],
      errorClusters: [],
      checkHistory: [],
      sessionUsage: null,
      localEntries: [],
      offsetByLocalSeq: new Map(),
      offsetByCallId: new Map(),
    },
  });
  assert.equal(unmatchedInsp.context.compactionSummaries?.[0]?.projectedActionOrder, null);

  // Preview E2E regression: unanchored Turn 1 (baseline=0) -> anchored Turn 2 (windowUsedTokens=27_700)
  // must NOT fabricate a bogus +27K baseline delta on Turn 2!
  const twoTurnEntries: CanonicalTimelineEntry[] = [
    {
      provider: "pi",
      turnId: "t1",
      timestamp: "2026-12-27T00:00:01.000Z",
      seqStart: 1,
      seqEnd: 1,
      item: { type: "user_message", messageId: "u1", text: "read notes" },
    },
    {
      provider: "pi",
      turnId: "t1",
      timestamp: "2026-12-27T00:00:02.000Z",
      seqStart: 2,
      seqEnd: 2,
      item: { type: "assistant_message", messageId: "a1", text: "done turn 1" },
    },
    {
      provider: "pi",
      turnId: "t2",
      timestamp: "2026-12-27T00:00:03.000Z",
      seqStart: 3,
      seqEnd: 3,
      item: { type: "user_message", messageId: "u2", text: "add subtract" },
    },
    {
      provider: "pi",
      turnId: "t2",
      timestamp: "2026-12-27T00:00:04.000Z",
      seqStart: 4,
      seqEnd: 4,
      item: { type: "assistant_message", messageId: "a2", text: "done turn 2" },
    },
  ];
  const twoTurnInsp = buildSessionInspection({
    agentId: "a-baseline-guard",
    provider: "pi",
    epoch: "e1",
    entries: twoTurnEntries,
    retirements: [],
    persistedTurns: [],
    liveTurn: null,
    latestUsage: {
      inputTokens: 27_700,
      cachedInputTokens: 24_000,
      outputTokens: 120,
      contextWindowMaxTokens: 1_000_000,
      contextWindowUsedTokens: 27_700,
    },
    calibrationFactor: 1.0,
    truncated: false,
    now: Date.parse("2026-12-27T00:00:05.000Z"),
  });
  assert.equal(twoTurnInsp.context.turnPoints.length, 2);
  assert.equal(twoTurnInsp.context.turnPoints[0]!.categories.baseline, 0);
  assert.ok(twoTurnInsp.context.turnPoints[1]!.categories.baseline > 20_000);
  assert.equal(
    twoTurnInsp.context.turnPoints[1]!.deltas.baseline,
    0,
    "transitioning from unanchored turn 1 (baseline=0) to anchored turn 2 must NOT fabricate a +27K baseline delta",
  );
  const guardedTurn2Delta = reconstructContextDeltaAtPoint(
    twoTurnInsp.context,
    "turn",
    twoTurnInsp.context.turnPoints[1]!,
  );
  assert.equal(guardedTurn2Delta.baselineDeltaTokens, 0);
  assert.equal(guardedTurn2Delta.netVisibleDeltaTokens, twoTurnInsp.context.turnPoints[1]!.netDeltaTokens);

  // Historical anchored baseline consistency: reconstructContextAtOrder includes an explicitly anchored
  // historical turn baseline without retroactively borrowing the latest baseline when omitted/null.
  const turn1Order = twoTurnInsp.context.turnPoints[0]!.actionOrder;
  const unanchoredTurn1 = reconstructContextAtOrder(twoTurnInsp.context, turn1Order);
  const unanchoredBaseline = unanchoredTurn1.composition.find((r) => r.category === "baseline");
  assert.equal(unanchoredBaseline?.tokens, 0, "unanchored historical turn must not borrow latest baseline");

  const anchoredTurn1 = reconstructContextAtOrder(twoTurnInsp.context, turn1Order, {
    anchoredBaselineTokens: 20_700,
  });
  const anchoredBaseline = anchoredTurn1.composition.find((r) => r.category === "baseline");
  assert.equal(anchoredBaseline?.tokens, 20_700, "anchored historical turn must include its measured baseline");
  assert.equal(anchoredBaseline?.itemCount, 1);
  assert.equal(anchoredTurn1.totalTokens, 20_700 + unanchoredTurn1.totalTokens);
});
