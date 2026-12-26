import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext, PluginSettingsState } from "@getpaseo/plugin/server";
import {
  actionDetailPayloadSchema,
  agentStatsSnapshotSchema,
  sessionInspectionResponseSchema,
} from "../shared/contracts";
import { reconstructContextAtOrder } from "../shared/context-model";
import { preferencesSchema, type Preferences } from "../shared/settings";
import {
  analyzeCacheDiagnostics,
  analyzeErrorClusters,
  analyzeFileChurn,
} from "../server/diagnostics";
import { extractAntigravityConversationId, locateAntigravityTranscript } from "../server/antigravity-enricher";
import { startSessionStatsServer } from "../server/index";
import { LocalSessionEnricher } from "../server/local-enricher";
import { assertSafeRegularFile, scanJsonlWithOffsets } from "../server/local-enricher-types";
import { buildAgentStatsSnapshot, computeCacheHitPercent, projectCanonicalHistory } from "../server/metrics-engine";
import { buildSessionInspection } from "../server/projection-engine";
import { getActiveRuntime } from "../server/runtime";
import { SessionStatsService } from "../server/service";
import { StatsStore } from "../server/stats-store";

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeJsonl(filePath: string, records: unknown[]): void {
  const content = `${records.map((r) => JSON.stringify(r)).join("\n")}\n`;
  writeFileSync(filePath, content, "utf8");
}

/* ============================================================================
 * 1. Pure Diagnostics Tests (File Churn, Error Clusters, KV Cache Root-Cause)
 * ========================================================================== */

test("analyzeFileChurn distinguishes non-overlapping paginated reads from duplicate read waste and resets after edit/compaction", () => {
  const result = analyzeFileChurn([
    // Non-overlapping paginated slices of src/app.ts -> ZERO duplicate waste
    { kind: "read", filePath: "src/app.ts", offset: 1, limit: 200, estimatedTokens: 800, status: "completed" },
    { kind: "read", filePath: "src/app.ts", offset: 201, limit: 200, estimatedTokens: 800, status: "completed" },
    // Overlapping re-read without intervening edit -> counted as duplicate waste
    { kind: "read", filePath: "src/app.ts", offset: 50, limit: 150, estimatedTokens: 600, status: "completed" },
    // Edit resets active read intervals -> next read is legitimate (not waste)
    { kind: "edit", filePath: "src/app.ts", linesAdded: 12, linesRemoved: 4, status: "completed" },
    { kind: "read", filePath: "src/app.ts", offset: 1, limit: 200, estimatedTokens: 800, status: "completed" },
    // Compaction also resets active read intervals
    { kind: "compaction" },
    { kind: "read", filePath: "src/app.ts", offset: 1, limit: 200, estimatedTokens: 800, status: "completed" },
  ]);

  assert.equal(result.length, 1);
  assert.equal(result[0]!.path, "src/app.ts");
  assert.equal(result[0]!.reads, 5);
  assert.equal(result[0]!.edits, 1);
  assert.equal(result[0]!.linesAdded, 12);
  assert.equal(result[0]!.linesRemoved, 4);
  assert.equal(result[0]!.repeatReadCount, 1);
  assert.equal(result[0]!.estimatedWastedReadTokens, 600);
});

test("analyzeErrorClusters detects thrashing fingerprints and resolves ONLY on matching target/checkKind", () => {
  const clusters = analyzeErrorClusters([
    {
      toolName: "bash",
      status: "failed",
      turnIndex: 1,
      targetKey: "check:test",
      checkKind: "test",
      errorText: "TypeError at /repo/src/a.ts:42:10 expected 1 got 2",
    },
    {
      toolName: "bash",
      status: "failed",
      turnIndex: 2,
      targetKey: "check:test",
      checkKind: "test",
      errorText: "TypeError at /repo/src/a.ts:88:3 expected 1 got 2",
    },
    // Unrelated successful bash command (`pwd`) MUST NOT mark test failure resolved!
    {
      toolName: "bash",
      status: "completed",
      turnIndex: 2,
      targetKey: "pwd",
      checkKind: null,
    },
  ]);

  assert.equal(clusters.length, 1);
  assert.equal(clusters[0]!.count, 2);
  assert.equal(clusters[0]!.isThrashing, true);
  assert.equal(clusters[0]!.resolved, false);

  // Subsequent passing `test` check DOES resolve the cluster
  const resolved = analyzeErrorClusters([
    {
      toolName: "bash",
      status: "failed",
      turnIndex: 1,
      targetKey: "check:test",
      checkKind: "test",
      errorText: "AssertionError: boom at line 12",
    },
    {
      toolName: "bash",
      status: "completed",
      turnIndex: 2,
      targetKey: "check:test",
      checkKind: "test",
    },
  ]);
  assert.equal(resolved[0]!.resolved, true);
  assert.equal(resolved[0]!.isThrashing, false);
});

test("analyzeCacheDiagnostics ignores continuous cold/low caches and attributes real drops deterministically", () => {
  // 1. Persistent cold cache (0% -> 0%) and stable low cache (15% -> 12%) -> ZERO false positives
  const cold = analyzeCacheDiagnostics([
    {
      apiStepId: "s1",
      stepOrder: 1,
      turnIndex: 1,
      timestamp: 1000,
      model: "m1",
      provider: "pi",
      inputTokens: 10_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalPromptTokens: 10_000,
    },
    {
      apiStepId: "s2",
      stepOrder: 2,
      turnIndex: 1,
      timestamp: 2000,
      model: "m1",
      provider: "pi",
      inputTokens: 10_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalPromptTokens: 10_000,
    },
    {
      apiStepId: "s3",
      stepOrder: 3,
      turnIndex: 2,
      timestamp: 3000,
      model: "m1",
      provider: "pi",
      inputTokens: 8_500,
      cacheReadTokens: 1_500,
      cacheWriteTokens: 0,
      totalPromptTokens: 10_000,
    },
    {
      apiStepId: "s4",
      stepOrder: 4,
      turnIndex: 2,
      timestamp: 4000,
      model: "m1",
      provider: "pi",
      inputTokens: 8_800,
      cacheReadTokens: 1_200,
      cacheWriteTokens: 0,
      totalPromptTokens: 10_000,
    },
  ]);
  assert.equal(cold.length, 0);

  // 2. Real warm-cache drops across system_changed, tools_changed, ttl_or_eviction, and unknown (no fake prefix_mutated)
  const drops = analyzeCacheDiagnostics([
    {
      apiStepId: "w1",
      stepOrder: 1,
      turnIndex: 1,
      timestamp: 10_000,
      model: "m1",
      provider: "pi",
      inputTokens: 1_000,
      cacheReadTokens: 19_000,
      cacheWriteTokens: 0,
      totalPromptTokens: 20_000,
      systemHash: "sysA",
      toolsHash: "toolsA",
    },
    {
      apiStepId: "w2",
      stepOrder: 2,
      turnIndex: 2,
      timestamp: 15_000,
      model: "m1",
      provider: "pi",
      inputTokens: 18_000,
      cacheReadTokens: 2_000,
      cacheWriteTokens: 0,
      totalPromptTokens: 20_000,
      systemHash: "sysB",
      changedSystemSections: ["skills", "rules"],
      toolsHash: "toolsA",
      inputCostUsd: 0.054,
      cacheReadCostUsd: 0.0006,
    },
    {
      apiStepId: "w3",
      stepOrder: 3,
      turnIndex: 3,
      timestamp: 20_000,
      model: "m1",
      provider: "pi",
      inputTokens: 1_500,
      cacheReadTokens: 20_500,
      cacheWriteTokens: 0,
      totalPromptTokens: 22_000,
      systemHash: "sysB",
      toolsHash: "toolsA",
    },
    {
      apiStepId: "w4",
      stepOrder: 4,
      turnIndex: 4,
      timestamp: 20_000 + 7 * 60_000,
      model: "m1",
      provider: "pi",
      inputTokens: 22_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalPromptTokens: 22_000,
      systemHash: "sysB",
      toolsHash: "toolsA",
    },
    {
      apiStepId: "w5",
      stepOrder: 5,
      turnIndex: 5,
      timestamp: 20_000 + 7 * 60_000 + 5_000,
      model: "m1",
      provider: "pi",
      inputTokens: 2_000,
      cacheReadTokens: 20_000,
      cacheWriteTokens: 0,
      totalPromptTokens: 22_000,
      systemHash: "sysB",
      toolsHash: "toolsA",
    },
    {
      apiStepId: "w6",
      stepOrder: 6,
      turnIndex: 6,
      timestamp: 20_000 + 7 * 60_000 + 10_000,
      model: "m1",
      provider: "pi",
      inputTokens: 20_000,
      cacheReadTokens: 2_000,
      cacheWriteTokens: 0,
      totalPromptTokens: 22_000,
      systemHash: "sysB",
      toolsHash: "toolsA",
      // No structural or prefix evidence -> MUST be `unknown`, never `prefix_mutated`!
    },
  ]);

  assert.equal(drops.length, 3);
  assert.equal(drops[0]!.reason, "system_changed");
  assert.match(drops[0]!.detail, /skills/);
  assert.equal(drops[0]!.estimatedExtraInputTokens, 17_000);
  assert.ok(drops[0]!.estimatedExtraCostUsd !== null && drops[0]!.estimatedExtraCostUsd > 0);
  assert.equal(drops[1]!.reason, "ttl_or_eviction");
  assert.equal(drops[2]!.reason, "unknown");
});

/* ============================================================================
 * 2. Pi Enricher Tests (Dynamic System Replay, Context Edit, DAG Leaf, Offsets)
 * ========================================================================== */

test("Pi enricher replays dynamic system sections/toolsRemoved, exact compaction, context_edit history & abandoned branch sunk cost", async () => {
  const dir = makeTempDir("session-stats-pi-");
  try {
    const piFile = join(dir, "2026-12-26T00-00-00-000Z_11111111-1111-1111-1111-111111111111.jsonl");
    writeJsonl(piFile, [
      { type: "session", version: 3, id: "sess-1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      {
        type: "message",
        id: "sys1",
        parentId: null,
        timestamp: "2026-12-26T00:00:01.000Z",
        message: {
          role: "system",
          content: "base",
          sections: { preamble: "Hello agent prompt", rules: "Follow strict rules", obsolete: "Will be deleted" },
          toolsAdded: [
            { name: "read", description: "Read file", parameters: { type: "object", properties: { path: { type: "string" } } } },
            { name: "unused_mcp__search", description: "Unused expensive tool schema ".repeat(20), parameters: { type: "object" } },
            { name: "temp_tool", description: "Will be removed later", parameters: { type: "object" } },
          ],
        },
      },
      {
        type: "message",
        id: "u1",
        parentId: "sys1",
        timestamp: "2026-12-26T00:00:02.000Z",
        message: { role: "user", content: [{ type: "text", text: "Check main.ts" }] },
      },
      // Abandoned branch off u1
      {
        type: "message",
        id: "abandoned-a1",
        parentId: "u1",
        timestamp: "2026-12-26T00:00:03.000Z",
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-sonnet-4",
          content: [{ type: "text", text: "Wrong direction" }],
          usage: {
            input: 5000,
            cacheRead: 0,
            cacheWrite: 1000,
            output: 400,
            reasoning: 100,
            totalTokens: 6400,
            cost: { input: 0.015, output: 0.006, cacheRead: 0, cacheWrite: 0.00375, total: 0.02475, totalFromProvider: true },
          },
          stopReason: "stop",
          durationMs: 1200,
        },
      },
      // Active branch off u1
      {
        type: "message",
        id: "a1",
        parentId: "u1",
        timestamp: "2026-12-26T00:00:04.000Z",
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-sonnet-4",
          content: [
            { type: "thinking", thinking: "Let me read main.ts first" },
            { type: "toolCall", id: "call-1", name: "read", arguments: { path: "src/main.ts", offset: 1, limit: 100 } },
            { type: "toolCall", id: "call-2", name: "read", arguments: { path: "src/util.ts", offset: 1, limit: 100 } },
          ],
          usage: {
            input: 2000,
            cacheRead: 18_000,
            cacheWrite: 1000,
            output: 300,
            reasoning: 120,
            totalTokens: 21_300,
            cost: { input: 0.006, output: 0.0045, cacheRead: 0.0054, cacheWrite: 0.00375, total: 0.01965, totalFromProvider: true },
          },
          stopReason: "toolUse",
          durationMs: 950,
        },
      },
      {
        type: "message",
        id: "tr1",
        parentId: "a1",
        timestamp: "2026-12-26T00:00:05.000Z",
        message: {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "read",
          content: [{ type: "text", text: "export const main = 1;\n".repeat(40) }],
          isError: false,
          durationMs: 42,
        },
      },
      {
        type: "message",
        id: "tr2",
        parentId: "tr1",
        timestamp: "2026-12-26T00:00:06.000Z",
        message: {
          role: "toolResult",
          toolCallId: "call-2",
          toolName: "read",
          content: [{ type: "text", text: "export const util = 2;\n".repeat(30) }],
          isError: false,
          durationMs: 31,
        },
      },
      // Dynamic system update: deletes `obsolete` section (null) and removes `temp_tool`!
      {
        type: "message",
        id: "sys2",
        parentId: "tr2",
        timestamp: "2026-12-26T00:00:07.000Z",
        message: {
          role: "system",
          sections: { obsolete: null, skills: "Loaded zeonest skill instructions" },
          toolsRemoved: ["temp_tool"],
        },
      },
      // Compaction keeping `tr2` and onwards (`firstKeptEntryId: "tr2"`) -> `u1` & `tr1` compacted, `tr2` survives!
      {
        type: "compaction",
        id: "comp1",
        parentId: "sys2",
        timestamp: "2026-12-26T00:00:08.000Z",
        summary: "Compacted earlier inspection of main.ts",
        firstKeptEntryId: "tr2",
        tokensBefore: 24_000,
        details: { readFiles: ["src/main.ts"], modifiedFiles: [] },
        fromHook: true,
      },
      // Context edit #1 shrinks tr2, Context edit #2 later removes tr2 completely!
      {
        type: "context_edit",
        id: "ce1",
        parentId: "comp1",
        timestamp: "2026-12-26T00:00:09.000Z",
        targetId: "tr2",
        replacement: "short summary",
      },
      {
        type: "message",
        id: "a2",
        parentId: "ce1",
        timestamp: "2026-12-26T00:00:10.000Z",
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-sonnet-4",
          content: [{ type: "text", text: "Done checking." }],
          usage: {
            input: 8_000,
            cacheRead: 1_000,
            cacheWrite: 0,
            output: 150,
            reasoning: 0,
            totalTokens: 9_150,
            cost: { input: 0.024, output: 0.00225, cacheRead: 0.0003, cacheWrite: 0, total: 0.02655, totalFromProvider: true },
          },
          stopReason: "stop",
          durationMs: 600,
        },
      },
      {
        type: "context_edit",
        id: "ce2",
        parentId: "a2",
        timestamp: "2026-12-26T00:00:11.000Z",
        targetId: "tr2",
        replacement: null,
      },
    ]);

    const enricher = new LocalSessionEnricher({ now: () => 1_700_000_000_000 });
    const res = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "sess-1", nativeHandle: piFile },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
      canonicalAnchors: {
        hasCanonicalHistory: true,
        activeToolCallIds: new Set(["call-1", "call-2"]),
        retiredToolCallIds: new Set(),
        lastUserText: "Check main.ts",
        lastAssistantText: "Done checking.",
        activeRounds: 1,
      },
    });

    assert.equal(res.status.mode, "local");
    assert.equal(res.status.provider, "pi");
    // Dynamic system sections: `obsolete` deleted, `skills` added, `temp_tool` removed!
    assert.ok(res.baseline);
    assert.equal(res.baseline.reason, "whitebox_sections");
    assert.equal(res.baseline.sections.some((s) => s.id === "obsolete"), false);
    assert.equal(res.baseline.sections.some((s) => s.id === "skills"), true);
    assert.equal(res.baseline.toolSchemas.some((t) => t.name === "temp_tool"), false);
    const unusedTool = res.baseline.toolSchemas.find((t) => t.name === "unused_mcp__search");
    assert.ok(unusedTool && unusedTool.unused === true && unusedTool.calledCount === 0);
    assert.ok(res.baseline.unusedToolSchemaTokens > 0);

    // Exact arithmetic: reasoning (120) is subset of output (300 + 150 = 450), NOT double-counted!
    assert.ok(res.sessionUsage);
    assert.equal(res.sessionUsage.inputTokens, 10_000);
    assert.equal(res.sessionUsage.cachedInputTokens, 19_000);
    assert.equal(res.sessionUsage.cacheWriteTokens, 1_000);
    assert.equal(res.sessionUsage.outputTokens, 450);
    assert.equal(res.sessionUsage.reasoningTokens, 120);
    assert.equal(res.sessionUsage.latestContextWindowUsedTokens, 9_000);

    // Exact compaction: tokensBefore 24_000 -> tokensAfter 9_000 => reclaimed 15_000; `tr2` survived (`call-2` NOT compacted)
    assert.equal(res.compactionExact, true);
    assert.equal(res.compactions[0]!.reclaimedTokens, 15_000);
    assert.equal(res.compactedEntryIds.has("tr1"), true);
    assert.equal(res.compactedEntryIds.has("tr2"), false);

    // Abandoned branch sunk cost counted cleanly
    assert.ok(res.branchSummary);
    assert.equal(res.branchSummary.activeLeafConfirmed, true);
    assert.equal(res.branchSummary.abandonedBranchCount, 1);
    assert.equal(res.branchSummary.sunkInputTokens, 6_000);
    assert.equal(res.branchSummary.sunkOutputTokens, 400);
    assert.equal(res.branchSummary.sunkCostUsd, 0.02475);

    // Cache drop attributed to compaction!
    assert.equal(res.cacheDiagnostics.length, 1);
    assert.equal(res.cacheDiagnostics[0]!.reason, "compaction");

    // Tool timings backfilled natively
    assert.equal(res.toolTimingsByCallId.get("call-1")?.durationMs, 42);
    assert.equal(res.toolTimingsByCallId.get("call-2")?.durationMs, 31);

    // Project with context_edit historical replay:
    // At step before ce1, tr2 has full tokens; between ce1 and ce2 it has shrunk tokens; at final step it is archived!
    const insp = buildSessionInspection({
      agentId: "pi-1",
      provider: "pi",
      epoch: "e1",
      entries: res.localEntries,
      retirements: [],
      persistedTurns: [],
      liveTurn: null,
      latestUsage: null,
      calibrationFactor: 1,
      truncated: false,
      localBacked: true,
      enrichment: res,
      now: 1_700_000_000_000,
    });
    // Validate strict Zod schema round-trip (including `timingSource: "local"`)!
    const parsedInsp = sessionInspectionResponseSchema.parse(insp);
    assert.equal(parsedInsp.mode, "full");
    const call2Node = parsedInsp.timeline.actions.find((a) => a.callId === "call-2");
    assert.equal(call2Node?.timingSource, "local");
    assert.equal(call2Node?.durationMs, 31);
    // One-to-many API step alignment: `a1` produced reasoning + 2 parallel tools -> usage attached ONLY ONCE!
    const stepsWithReportedUsed = parsedInsp.context.stepPoints.filter((p) => p.reportedWindowUsedTokens === 21_000);
    assert.equal(stepsWithReportedUsed.length, 1);

    const tr2Item = parsedInsp.context.items.find((i) => i.actionId === call2Node?.actionId && i.category === "tool_output");
    const call2InputItem = parsedInsp.context.items.find((i) => i.actionId === call2Node?.actionId && i.category === "tool_input");
    const compNode = parsedInsp.timeline.actions.find((a) => a.itemType === "compaction");
    const a2Node = parsedInsp.timeline.actions.find((a) => a.itemType === "assistant_message" && a.previewExcerpt.includes("Done checking."));
    assert.ok(compNode && a2Node && tr2Item && call2InputItem);
    assert.ok(tr2Item.contextEdits && tr2Item.contextEdits.length === 2);

    // P0-5 exact compaction separation: `firstKeptEntryId: "tr2"` compacted `call-2:in` (assistant toolCall)
    // while keeping `tr2` (`call-2:out`, toolResult) ALIVE across comp1!
    assert.equal(call2InputItem.estimatedCompactedAtOrder, compNode.actionOrder);
    assert.equal(tr2Item.estimatedCompactedAtOrder, null);

    // P0-5 / R2-P1-3 distinct ordered edit steps: inline ce1 gets its own chronological order strictly
    // between comp1 and a2, and trailing ce2 gets its own distinct order strictly AFTER a2!
    const [edit1, edit2] = tr2Item.contextEdits;
    assert.ok(edit1!.editActionOrder > compNode.actionOrder && edit1!.editActionOrder < a2Node.actionOrder);
    assert.ok(edit2!.editActionOrder > a2Node.actionOrder);

    // Snapshot 1 (at comp1): tr2 SURVIVES with FULL original tokens; trend bar matches browser replay!
    const atComp1 = reconstructContextAtOrder(parsedInsp.context, compNode.actionOrder);
    assert.ok(atComp1.activeItems.some((i) => i.itemId === tr2Item.itemId && i.tokens === tr2Item.tokens));
    assert.ok(atComp1.archivedItems.some((i) => i.itemId === call2InputItem.itemId));
    const comp1StepPoint = parsedInsp.context.stepPoints.find((p) => p.actionOrder === compNode.actionOrder)!;
    assert.equal(comp1StepPoint.categories.tool_output, tr2Item.tokens);

    // Snapshot 2 (at ce1 AND at a2): tr2 is ACTIVE with SHRUNK tokens; trend bar matches browser replay!
    const atCe1 = reconstructContextAtOrder(parsedInsp.context, edit1!.editActionOrder);
    const tr2AtCe1 = atCe1.activeItems.find((i) => i.itemId === tr2Item.itemId);
    assert.ok(tr2AtCe1 && tr2AtCe1.tokens === edit1!.tokensAfter && tr2AtCe1.tokens < tr2Item.tokens);
    const ce1StepPoint = parsedInsp.context.stepPoints.find((p) => p.actionOrder === edit1!.editActionOrder)!;
    assert.equal(ce1StepPoint.categories.tool_output, edit1!.tokensAfter);
    const a2StepPoint = parsedInsp.context.stepPoints.find((p) => p.actionOrder === a2Node.actionOrder)!;
    assert.equal(a2StepPoint.categories.tool_output, edit1!.tokensAfter);

    // Snapshot 3 (at latest after trailing ce2): tr2 is REMOVED (archived), 0 tool_output tokens in BOTH trend & browser!
    const atEnd = reconstructContextAtOrder(parsedInsp.context, null);
    assert.ok(atEnd.archivedItems.some((i) => i.itemId === tr2Item.itemId));
    const endStepPoint = parsedInsp.context.stepPoints.at(-1)!;
    assert.equal(endStepPoint.actionOrder, edit2!.editActionOrder);
    assert.equal(endStepPoint.categories.tool_output, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pi enricher degrades branch conclusions safely when canonical rewind trims tail before next file append", async () => {
  const dir = makeTempDir("session-stats-pi-rewind-");
  try {
    const piFile = join(dir, "session.jsonl");
    writeJsonl(piFile, [
      { type: "session", version: 3, id: "s2", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Turn 1" }] } },
      {
        type: "message",
        id: "a1",
        parentId: "u1",
        timestamp: "2026-12-26T00:00:02.000Z",
        message: { role: "assistant", content: [{ type: "toolCall", id: "keep-call", name: "read", arguments: { path: "a.ts" } }], usage: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 100, totalTokens: 1100 } },
      },
      { type: "message", id: "u2", parentId: "a1", timestamp: "2026-12-26T00:00:03.000Z", message: { role: "user", content: [{ type: "text", text: "Turn 2 rewound!" }] } },
      {
        type: "message",
        id: "a2",
        parentId: "u2",
        timestamp: "2026-12-26T00:00:04.000Z",
        message: { role: "assistant", content: [{ type: "toolCall", id: "retired-call", name: "bash", arguments: { command: "echo old" } }], usage: { input: 9000, cacheRead: 0, cacheWrite: 0, output: 500, totalTokens: 9500 } },
      },
    ]);

    const enricher = new LocalSessionEnricher({ now: () => 1_700_000_000_000 });
    const res = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "s2", nativeHandle: piFile },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
      canonicalAnchors: {
        hasCanonicalHistory: true,
        canonicalFetched: true,
        activeToolCallIds: new Set(["keep-call"]),
        retiredToolCallIds: new Set(["retired-call"]),
        lastUserText: "Turn 1",
        lastAssistantText: null,
        activeRounds: 1,
      },
    });

    // Must degrade cleanly AND NOT leak retired or unconfirmed local usage into SDK replacement!
    assert.equal(res.status.mode, "degraded");
    assert.equal(res.usageComplete, false);
    assert.equal(res.branchSummary, null);
    assert.equal(res.sessionUsage, null);
    assert.equal(res.apiSteps.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Incremental JSONL scanner holds incomplete trailing lines/UTF-8, rejects symlinks, and detects file rotation on slice read", async () => {
  const dir = makeTempDir("session-stats-offsets-");
  try {
    const file = join(dir, "log.jsonl");
    const firstLine = JSON.stringify({ id: "e1", text: "中文测试" });
    const partialSecond = '{"id":"e2","text":"还在写中';
    writeFileSync(file, `${firstLine}\n${partialSecond}`, "utf8");

    const scan1 = await scanJsonlWithOffsets(file, null);
    assert.equal(scan1.lines.length, 1);
    assert.equal(scan1.lines[0]!.parsed.id, "e1");
    // committedByteEnd must stay right after '\n' of line 1, NOT include partialSecond!
    assert.equal(scan1.identity.committedByteEnd, Buffer.byteLength(`${firstLine}\n`, "utf8"));

    // Finish writing second line
    appendFileSync(file, '文"}\n', "utf8");
    const scan2 = await scanJsonlWithOffsets(file, {
      identity: scan1.identity,
      lines: scan1.lines,
      malformedLines: scan1.malformedLines,
    });
    assert.equal(scan2.incrementalAppended, true);
    assert.equal(scan2.lines.length, 2);
    assert.equal(scan2.lines[1]!.parsed.id, "e2");
    assert.equal(scan2.lines[1]!.parsed.text, "还在写中文");

    // Validated slice read succeeds, then detects file replacement (different inode)!
    const enricher = new LocalSessionEnricher();
    const ref = {
      filePath: scan2.identity.filePath,
      dev: scan2.identity.dev,
      ino: scan2.identity.ino,
      byteStart: scan2.lines[1]!.byteStart,
      byteLength: scan2.lines[1]!.byteLength,
      recordId: "e2",
    };
    const okSlice = await enricher.readValidatedRecord(ref);
    assert.equal(okSlice.ok, true);

    const replacement = join(dir, "log-new.jsonl");
    writeFileSync(replacement, `${JSON.stringify({ id: "e999", text: "rotated" })}\n`, "utf8");
    renameSync(replacement, file);
    const staleSlice = await enricher.readValidatedRecord(ref);
    assert.equal(staleSlice.ok, false);
    assert.equal(staleSlice.stale, true);

    // Symlink rejection
    const sym = join(dir, "sym.jsonl");
    symlinkSync(file, sym);
    const degraded = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "s", nativeHandle: sym },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
    });
    assert.equal(degraded.status.mode, "degraded");
    assert.match(degraded.status.detail ?? "", /符号链接/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 3. Antigravity Enricher Tests (step_index Dual-File, Non-Blocking SQLite Lock)
 * ========================================================================== */

test("Antigravity enricher rejects traversal IDs, joins transcript_full by step_index, builds subagent tree, and fails fast on SQLite lock", async () => {
  assert.equal(extractAntigravityConversationId({ sessionId: "../../etc/passwd" }), null);
  assert.equal(
    extractAntigravityConversationId({
      sessionId: 'plugin:{"version":1,"data":{"sessionId":"252af7e6-e3db-4bad-b6e0-b55f0d1d03d5"}}',
    }),
    "252af7e6-e3db-4bad-b6e0-b55f0d1d03d5",
  );

  const dir = makeTempDir("session-stats-agy-");
  try {
    const rootCid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const childCid = "11111111-2222-3333-4444-555555555555";
    const rootLogs = join(dir, "brain", rootCid, ".system_generated", "logs");
    const childLogs = join(dir, "brain", childCid, ".system_generated", "logs");
    mkdirSync(rootLogs, { recursive: true });
    mkdirSync(childLogs, { recursive: true });

    const hugeOutput = "X".repeat(185_000);
    writeJsonl(join(rootLogs, "transcript.jsonl"), [
      { step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", created_at: "2026-12-26T01:00:00.000Z", content: "Run check" },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        source: "MODEL",
        status: "DONE",
        created_at: "2026-12-26T01:00:01.000Z",
        model: "gemini-4-neon-xhigh",
        input_tokens: 2000,
        cache_read_tokens: 18_000,
        output_tokens: 300,
        thinking: "Running test",
        tool_calls: [{ name: "run_command", args: { CommandLine: "npm test" } }],
      },
      {
        step_index: 2,
        type: "GENERIC",
        source: "SYSTEM",
        status: "DONE",
        created_at: "2026-12-26T01:00:02.000Z",
        exit_code: 0,
        content: "truncated preview...",
        truncated_fields: ["content"],
      },
      {
        step_index: 3,
        type: "CHECKPOINT",
        source: "SYSTEM",
        status: "DONE",
        created_at: "2026-12-26T01:00:03.000Z",
        input_tokens: 20_000,
        cache_read_tokens: 0,
        output_tokens: 200,
        content: "Checkpoint summary of npm test run",
      },
      {
        step_index: 4,
        type: "PLANNER_RESPONSE",
        source: "MODEL",
        status: "DONE",
        created_at: "2026-12-26T01:00:04.000Z",
        model: "gemini-4-neon-xhigh",
        input_tokens: 8_000,
        cache_read_tokens: 0,
        output_tokens: 150,
        content: "All passed.",
      },
    ]);

    // Deliberately put a malformed line & different line ordering in transcript_full.jsonl to prove step_index matching!
    writeFileSync(
      join(rootLogs, "transcript_full.jsonl"),
      `{not-valid-json\n${JSON.stringify({ step_index: 2, type: "GENERIC", content: hugeOutput, exit_code: 0 })}\n`,
      "utf8",
    );

    writeJsonl(join(childLogs, "transcript.jsonl"), [
      {
        step_index: 0,
        type: "PLANNER_RESPONSE",
        source: "MODEL",
        status: "DONE",
        created_at: "2026-12-26T01:00:02.000Z",
        model: "gemini-4-neon",
        input_tokens: 1500,
        cache_read_tokens: 3500,
        output_tokens: 250,
      },
    ]);

    // Build real conversation_summaries.db
    const summaryDbPath = join(dir, "conversation_summaries.db");
    const sdb = new DatabaseSync(summaryDbPath);
    sdb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT "",
        step_count INTEGER NOT NULL DEFAULT 0,
        last_modified_time DATETIME NOT NULL,
        status TEXT NOT NULL DEFAULT "",
        agent_name TEXT NOT NULL DEFAULT "",
        parent_conversation_id TEXT NOT NULL DEFAULT "",
        coordinator NUMERIC NOT NULL DEFAULT 0,
        spawner_conversation_id TEXT NOT NULL DEFAULT ""
      );
    `);
    sdb
      .prepare(
        `INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(rootCid, "Main Task", 5, "2026-12-26T01:00:04.000Z", "IDLE", "main", "", 1, "");
    sdb
      .prepare(
        `INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(childCid, "Research Helper", 1, "2026-12-26T01:00:02.000Z", "IDLE", "research", rootCid, 0, rootCid);
    sdb.close();

    const enricher = new LocalSessionEnricher({ antigravityCandidateDirs: [dir], now: () => 1_700_000_000_000 });
    const res = await enricher.enrich({
      provider: "antigravity",
      persistence: { provider: "antigravity", sessionId: rootCid },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
    });

    assert.equal(res.status.mode, "local");
    assert.equal(res.status.provider, "antigravity");
    // Step 1 totalPrompt = 2000 + 18000 = 20000; Step 4 totalPrompt = 8000 + 0 = 8000
    assert.equal(res.apiSteps.length, 2);
    assert.equal(res.apiSteps[0]!.totalPromptTokens, 20_000);
    assert.equal(res.apiSteps[1]!.totalPromptTokens, 8_000);
    assert.equal(res.compactions[0]!.reclaimedTokens, 12_000);
    assert.equal(res.cacheDiagnostics[0]!.reason, "compaction");

    // Subagent tree aggregated accurately
    assert.ok(res.subagentTree);
    assert.equal(res.subagentTree.totalDescendants, 1);
    assert.equal(res.subagentTree.nodes[0]!.conversationId, childCid);
    assert.equal(res.subagentTree.aggregateInputTokens, 10_000 + 1_500);
    assert.equal(res.subagentTree.aggregateCacheReadTokens, 18_000 + 3_500);

    // Dual-file offset read recovers exact 185K payload by step_index = 2!
    const callBinding = res.offsetByCallId.get("agy:1:0");
    assert.ok(callBinding?.fullRef);
    const fullRecord = await enricher.readValidatedRecord(callBinding.fullRef);
    assert.equal(fullRecord.ok, true);
    if (fullRecord.ok) {
      assert.equal(String(fullRecord.record.content).length, 185_000);
    }

    // Real SQLite write-lock conflict: main enrichment MUST NOT block (busy_timeout = 0)!
    const locker = new DatabaseSync(summaryDbPath);
    locker.exec("BEGIN EXCLUSIVE;");
    try {
      const t0 = Date.now();
      const lockedRes = await enricher.enrich({
        provider: "antigravity",
        persistence: { provider: "antigravity", sessionId: rootCid },
        config: { enableLocalEnrichment: true, antigravityDataDir: "" },
        configConfirmed: true,
      });
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 400, `Expected immediate non-blocking lock fail, took ${elapsed}ms`);
      assert.equal(lockedRes.status.mode, "local");
      assert.ok(lockedRes.subagentTree?.degradedReason);
      assert.match(lockedRes.subagentTree.degradedReason, /锁定/);
    } finally {
      locker.exec("ROLLBACK;");
      locker.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 4. SQLite v1 -> v2 Lossless Upgrade, Hot Config Barrier, Archive Cleanup & >160K Chunked Detail
 * ========================================================================== */

test("StatsStore upgrades v1 -> v2 losslessly without dropping agent_records or turn_records and stores zero raw prose", () => {
  const dir = makeTempDir("session-stats-v1v2-");
  try {
    const dbPath = join(dir, "stats.sqlite");
    // Construct authentic v1 schema database
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO schema_meta (key, value) VALUES ('version', '1');
      CREATE TABLE agent_records (
        agent_id TEXT PRIMARY KEY, provider TEXT, model TEXT, thinking_option_id TEXT, status TEXT,
        last_epoch TEXT, counts_json TEXT NOT NULL, latest_usage_json TEXT, usage_baseline_json TEXT NOT NULL,
        session_metrics_json TEXT NOT NULL, canonical_tools_json TEXT NOT NULL, partial INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE turn_records (
        agent_id TEXT NOT NULL, turn_key TEXT NOT NULL, turn_index INTEGER NOT NULL, epoch TEXT,
        seq_start INTEGER, seq_end INTEGER, turn_id TEXT, user_message_key TEXT, payload_json TEXT NOT NULL,
        PRIMARY KEY (agent_id, turn_key)
      );
    `);
    legacyDb
      .prepare(
        `INSERT INTO agent_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("a-legacy", "pi", "claude-sonnet-4", "high", "idle", "e1", JSON.stringify({ rounds: 2, steps: 4, tools: 1, toolsCompleted: 1, toolsFailed: 0, toolsCanceled: 0, compactions: 0 }), null, JSON.stringify({ provider: "pi", usageScopeKey: null, inputTokens: null, outputTokens: null, cachedInputTokens: null, totalCostUsd: null, lastTurnKey: null }), "[]", "{}", 0, 1000);
    legacyDb
      .prepare(`INSERT INTO turn_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run("a-legacy", "turn:old-1", 1, "e1", 1, 5, "old-1", null, JSON.stringify({ turnKey: "turn:old-1", turnIndex: 1, epoch: "e1", seqStart: 1, seqEnd: 5, turnId: "old-1", userMessageKey: null, outcome: "completed", source: "observed", model: "claude-sonnet-4", startedAt: 100, endedAt: 500, completeObserved: true, modelMs: 400, toolWallMs: 0, toolCumulativeMs: 0, permissionMs: 0, ttftSumMs: 50, ttftCount: 1, decodeTokens: 20, decodeMs: 200, fullEstimatedTokens: 25, steps: 1, toolCount: 0, toolFailedCount: 0, toolCanceledCount: 0, tools: [], nativeSpeedTps: null, nativeModelMs: null, nativeToolMs: null, nativeTtftMs: null, nativeSteps: null, nativeInputTokens: null, nativeOutputTokens: null, nativeCacheHitPercent: null, nativeCostUsd: null }));
    legacyDb.close();

    const store = new StatsStore(dbPath);
    try {
      const loaded = store.loadAgent("a-legacy");
      assert.ok(loaded);
      assert.equal(loaded.record.counts.rounds, 2);
      assert.equal(loaded.turns.length, 1);
      assert.equal(loaded.turns[0]!.turnKey, "turn:old-1");

      // Save offset cache and verify independent clearOffsetCache
      store.saveOffsetCache({
        agentId: "a-legacy",
        provider: "pi",
        sourcePath: "/tmp/fake.jsonl",
        fileIdentity: { filePath: "/tmp/fake.jsonl", dev: 1, ino: 2, sizeBytes: 100, mtimeMs: 1000, prefixSha256: "abc", committedByteEnd: 100 },
        fullIdentity: null,
        offsets: [{ localSeq: 1, localId: "e1", byteStart: 0, byteLength: 50 }],
        updatedAt: 2000,
      });
      assert.equal(store.loadOffsetCache("a-legacy")?.offsets.length, 1);
      store.clearOffsetCache("a-legacy");
      assert.equal(store.loadOffsetCache("a-legacy"), null);
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Service honors startup subscribe-before-read ordering, hot config generation barrier, watcherless archive cleanup & >160K chunked detail", async () => {
  const dir = makeTempDir("session-stats-svc-");
  try {
    const rootCid = "99999999-8888-7777-6666-555555555555";
    const logsDir = join(dir, "brain", rootCid, ".system_generated", "logs");
    mkdirSync(logsDir, { recursive: true });
    const hugeBody = "A".repeat(170_000) + "TAIL_MARKER_END";
    writeJsonl(join(logsDir, "transcript.jsonl"), [
      { step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", created_at: "2026-12-26T02:00:00.000Z", content: "Inspect big file" },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        source: "MODEL",
        status: "DONE",
        created_at: "2026-12-26T02:00:01.000Z",
        model: "gemini-4-neon",
        input_tokens: 4000,
        cache_read_tokens: 16_000,
        output_tokens: 200,
        tool_calls: [{ name: "run_command", args: { CommandLine: "cat huge.log" } }],
      },
      {
        step_index: 2,
        type: "GENERIC",
        source: "SYSTEM",
        status: "DONE",
        created_at: "2026-12-26T02:00:02.000Z",
        exit_code: 0,
        content: "short preview",
        truncated_fields: ["content"],
      },
    ]);
    writeJsonl(join(logsDir, "transcript_full.jsonl"), [
      { step_index: 2, type: "GENERIC", content: hugeBody, exit_code: 0 },
    ]);

    // 1. Test startup read() vs subscribe() out-of-order race via startSessionStatsServer (P2-2: assert final mode & enrich calls!)
    let resolveRead!: (state: PluginSettingsState<typeof preferencesSchema>) => void;
    let subListener: ((state: PluginSettingsState<typeof preferencesSchema>) => void) | null = null;
    const fakeHooks = new Map<string, (...args: unknown[]) => unknown>();
    const fakeServer = {
      addHook(name: string, fn: (...args: unknown[]) => unknown) {
        fakeHooks.set(name, fn);
        return () => fakeHooks.delete(name);
      },
    } as unknown as PluginServerContext;
    const fakeSettings = {
      read: () =>
        new Promise<PluginSettingsState<typeof preferencesSchema>>((r) => {
          resolveRead = r;
        }),
      subscribe: (fn: (state: PluginSettingsState<typeof preferencesSchema>) => void) => {
        subListener = fn;
        return () => {
          subListener = null;
        };
      },
    };
    let startupEnrichCalls = 0;
    const spyEnricher = new LocalSessionEnricher({ antigravityCandidateDirs: [dir] });
    const origEnrich = spyEnricher.enrich.bind(spyEnricher);
    spyEnricher.enrich = async (input) => {
      if (input.configConfirmed && input.config.enableLocalEnrichment) startupEnrichCalls += 1;
      return origEnrich(input);
    };
    const stopServer = startSessionStatsServer(fakeServer, {
      dbPath: ":memory:",
      settingsHandle: fakeSettings,
      localEnricher: spyEnricher,
    });
    try {
      // Newer subscribe event arrives BEFORE initial read() settles!
      const newerPrefs: Preferences = { ...preferencesSchema.parse({}), enableLocalEnrichment: false };
      subListener!({ status: "ready", revision: "r2", values: newerPrefs });
      // Stale read() resolves afterwards with enableLocalEnrichment: true -> MUST NOT overwrite r2!
      resolveRead({ status: "ready", revision: "r1", values: { ...preferencesSchema.parse({}), enableLocalEnrichment: true } });
      await new Promise((r) => setTimeout(r, 15));
      const snapAfterRace = getActiveRuntime().getSnapshot("agy-startup-race");
      assert.equal(snapAfterRace.enrichment?.mode, "disabled");
      assert.equal(startupEnrichCalls, 0);
    } finally {
      await stopServer();
    }

    // 2. Test truncated Paseo timeline -> localBacked zero-truncation + >160K chunked detail + hot config toggle invalidation + watcherless archive cleanup
    const fakePaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({
            agent: {
              id: agentId,
              provider: "antigravity",
              model: "gemini-4-neon",
              status: "idle",
              persistence: { provider: "antigravity", sessionId: rootCid },
            },
          }),
          timeline: {
            subscribe: () => {
              const fn = Object.assign(() => {}, {
                ready: Promise.resolve(),
                release: async () => {},
              });
              return fn;
            },
            refetch: async () => ({
              agentId,
              epoch: "e1",
              hasOlder: true,
              staleCursor: true, // Simulates truncation on Paseo timeline!
              entries: [
                {
                  provider: "antigravity",
                  turnId: "t1",
                  timestamp: "2026-12-26T02:00:01.000Z",
                  seqStart: 10,
                  seqEnd: 10,
                  item: { type: "assistant_message", text: "Tail only" },
                },
              ],
              agent: {
                id: agentId,
                provider: "antigravity",
                model: "gemini-4-neon",
                status: "idle",
                persistence: { provider: "antigravity", sessionId: rootCid },
              },
            }),
          },
        }),
      },
    } as unknown as PaseoApi;

    const dbPath = join(dir, "service.sqlite");
    const service = new SessionStatsService({
      dbPath,
      paseo: fakePaseo,
      localEnricher: new LocalSessionEnricher({ antigravityCandidateDirs: [dir] }),
    });
    try {
      const inspected = await service.inspectSession("agy-1", undefined, fakePaseo);
      assert.equal(inspected.mode, "full");
      // Local offset index broke Paseo's truncation!
      assert.equal(inspected.truncated, false);
      assert.equal(inspected.localBacked, true);
      const toolAction = inspected.timeline.actions.find((a) => a.callId === "agy:1:0");
      assert.ok(toolAction);

      // Read expanded chunk 0 (0..160K) and chunk 1 (160K..end) -> full lossless concatenation!
      const chunk0 = await service.getActionDetail(
        {
          agentId: "agy-1",
          snapshotToken: inspected.snapshotToken,
          actionId: toolAction.actionId,
          seqStart: toolAction.seqStart,
          seqEnd: toolAction.seqEnd,
          callId: toolAction.callId,
          expandFull: true,
          charOffset: 0,
        },
        fakePaseo,
      );
      const parsedChunk0 = actionDetailPayloadSchema.parse(chunk0);
      assert.equal(parsedChunk0.result.body.totalChars, hugeBody.length);
      assert.equal(parsedChunk0.result.body.truncated, true);
      assert.equal(parsedChunk0.result.body.nextCharOffset, 160_000);

      const chunk1 = await service.getActionDetail(
        {
          agentId: "agy-1",
          snapshotToken: inspected.snapshotToken,
          actionId: toolAction.actionId,
          seqStart: toolAction.seqStart,
          seqEnd: toolAction.seqEnd,
          callId: toolAction.callId,
          expandFull: true,
          charOffset: parsedChunk0.result.body.nextCharOffset!,
        },
        fakePaseo,
      );
      const parsedChunk1 = actionDetailPayloadSchema.parse(chunk1);
      assert.equal(parsedChunk1.result.body.truncated, false);
      assert.equal(parsedChunk1.result.body.nextCharOffset, null);
      assert.equal(parsedChunk0.result.body.text + parsedChunk1.result.body.text, hugeBody);

      // Validate full snapshot schema with enrichment
      const snap = agentStatsSnapshotSchema.parse(service.getSnapshot("agy-1"));
      assert.equal(snap.enrichment?.mode, "local");

      // Hot-disabling local enrichment synchronously invalidates old snapshotToken!
      service.updateEnrichmentConfig({ enableLocalEnrichment: false, antigravityDataDir: "" }, true);
      await assert.rejects(
        () =>
          service.getActionDetail(
            {
              agentId: "agy-1",
              snapshotToken: inspected.snapshotToken,
              actionId: toolAction.actionId,
              seqStart: toolAction.seqStart,
              seqEnd: toolAction.seqEnd,
            },
            fakePaseo,
          ),
        /快照已过期|重新选择/,
      );

      // Independent archive cleanup works even for an agentId with NO active watcher in memory!
      service.store.saveOffsetCache({
        agentId: "cold-archived-agent",
        provider: "antigravity",
        sourcePath: join(logsDir, "transcript.jsonl"),
        fileIdentity: {
          filePath: join(logsDir, "transcript.jsonl"),
          dev: 1,
          ino: 2,
          sizeBytes: 100,
          mtimeMs: 1000,
          prefixSha256: "abc",
          committedByteEnd: 100,
        },
        fullIdentity: null,
        offsets: [],
        updatedAt: 1000,
      });
      assert.ok(service.store.loadOffsetCache("cold-archived-agent"));
      service.onHookAgentArchived({ id: "cold-archived-agent", provider: "antigravity" }, fakePaseo);
      assert.equal(service.store.loadOffsetCache("cold-archived-agent"), null);
    } finally {
      await service.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 7. Code Review Round-1 Regression Matrix (P0-1..5, P1-1..11, P2-1..2)
 * ========================================================================== */

test("P0-1 & P1-6 & P1-7 & P1-11: idle inspect converges with zero push loop, disabled filter blocks stale SQLite meta, missing Pi nativeHandle refreshes once, and cold reopen hydrates offset cache", async () => {
  const dir = makeTempDir("session-stats-p01-");
  try {
    const piFile = join(dir, "pi-session.jsonl");
    writeJsonl(piFile, [
      { type: "session", version: 3, id: "pi-s1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      {
        type: "message",
        id: "sys1",
        parentId: null,
        timestamp: "2026-12-26T00:00:00.100Z",
        message: { role: "system", sections: { identity: "Pi helper" }, toolsAdded: [{ name: "read", description: "read" }] },
      },
      { type: "message", id: "u1", parentId: "sys1", timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Hello Pi" }] } },
      {
        type: "message",
        id: "a1",
        parentId: "u1",
        timestamp: "2026-12-26T00:00:02.000Z",
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-sonnet-4",
          content: [{ type: "text", text: "Hi there!" }],
          usage: { input: 2000, cacheRead: 8000, cacheWrite: 1000, output: 120, reasoning: 0, totalTokens: 11120 },
        },
      },
    ]);

    let refetchCalls = 0;
    let refreshCalls = 0;
    const fakePaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => {
            refreshCalls += 1;
            return {
              agent: {
                id: agentId,
                provider: "pi",
                model: "claude-sonnet-4",
                status: "idle",
                persistence: { provider: "pi", sessionId: "pi-s1", nativeHandle: piFile },
              },
            };
          },
          timeline: {
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
            refetch: async () => {
              refetchCalls += 1;
              return {
                agentId,
                epoch: "e1",
                hasOlder: false,
                entries: [
                  { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "Hello Pi" } },
                  { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:02.000Z", seqStart: 2, seqEnd: 2, item: { type: "assistant_message", messageId: "a1", text: "Hi there!" } },
                ],
                // Initial agent snapshot has `persistence` object WITHOUT `nativeHandle` -> P1-7 must refresh once!
                agent: {
                  id: agentId,
                  provider: "pi",
                  model: "claude-sonnet-4",
                  status: "idle",
                  persistence: { provider: "pi", sessionId: "pi-s1" },
                },
              };
            },
          },
        }),
      },
    } as unknown as PaseoApi;

    const dbPath = join(dir, "converge.sqlite");
    const service = new SessionStatsService({ dbPath, paseo: fakePaseo, pushThrottleMs: 0 });
    try {
      const pushedSnapshots: unknown[] = [];
      const unsub = service.subscribeAgent("pi-idle", (snap) => pushedSnapshots.push(snap), fakePaseo);
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(refreshCalls, 1, "P1-7: missing Pi nativeHandle must trigger single bounded handle.refresh()");

      const pushesBeforeInspect = pushedSnapshots.length;
      const r1 = await service.inspectSession("pi-idle", undefined, fakePaseo);
      assert.equal(r1.mode, "full");
      const refetchesAfterFirstInspect = refetchCalls;

      // Repeated inspectSession on idle session MUST hit cache, return unchanged, and emit ZERO extra subscription pushes (P0-1)!
      const r2 = await service.inspectSession("pi-idle", r1.revision, fakePaseo);
      assert.equal(r2.mode, "unchanged");
      assert.equal(refetchCalls, refetchesAfterFirstInspect);
      assert.equal(pushedSnapshots.length, pushesBeforeInspect, "P0-1: read-only inspect must NOT trigger pushNow loop");

      // R2-P1-7: Repeated manual refresh carrying sparse canonical snapshot `{ provider: "pi", sessionId: "pi-s1" }`
      // MUST preserve the previously refreshed `nativeHandle` and NOT trigger extra handle.refresh() calls!
      await service.refreshAgent("pi-idle", fakePaseo);
      await service.refreshAgent("pi-idle", fakePaseo);
      assert.equal(refreshCalls, 1, "R2-P1-7: sparse same-session snapshots must NOT clear nativeHandle or re-trigger refresh()");

      // P1-11: Verify step usage summary & prefixHashes persisted in v2 SQLite
      const meta = service.store.loadInsightsMeta("pi-idle");
      assert.ok(meta?.apiStepUsageSummary && meta.apiStepUsageSummary.length === 1);
      assert.ok(meta?.prefixHashes?.systemHash);
      unsub();
    } finally {
      await service.stop();
    }

    // P1-6: Reopen service with enableLocalEnrichment=false -> brand-new watcher MUST NOT resurrect stale SQLite local usage/badge!
    const disabledService = new SessionStatsService({
      dbPath,
      paseo: fakePaseo,
      initialEnrichmentConfig: { enableLocalEnrichment: false, antigravityDataDir: "" },
      enrichmentConfigConfirmed: true,
    });
    try {
      const snap = disabledService.getSnapshot("pi-idle");
      assert.equal(snap.enrichment?.mode, "disabled");
      assert.equal(snap.usage.cacheWriteTokens, undefined);
      assert.equal(snap.branchSummary, undefined);
    } finally {
      await disabledService.stop();
    }

    // P1-11: Cold reopen of Antigravity service loads persisted offset cache for transcript_full.jsonl!
    const agyCid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const agyLogs = join(dir, "brain", agyCid, ".system_generated", "logs");
    mkdirSync(agyLogs, { recursive: true });
    writeJsonl(join(agyLogs, "transcript.jsonl"), [
      { step_index: 0, type: "USER_INPUT", content: "hi", created_at: "2026-12-26T00:00:01.000Z" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-26T00:00:02.000Z", input_tokens: 1000, cache_read_tokens: 0, output_tokens: 50, thinking: "short", content: "done" },
    ]);
    writeJsonl(join(agyLogs, "transcript_full.jsonl"), [
      { step_index: 1, type: "PLANNER_RESPONSE", thinking: "FULL_REASONING_TEXT_XYZ", content: "FULL_CONTENT_TEXT_MUCH_LONGER_THAN_THINKING_1234567890" },
    ]);
    const agyPaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({ agent: { id: agentId, provider: "antigravity", status: "idle", persistence: { provider: "antigravity", sessionId: agyCid } } }),
          timeline: {
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
            refetch: async () => ({
              agentId,
              epoch: "e1",
              hasOlder: false,
              entries: [
                { provider: "antigravity", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "hi" } },
                { provider: "antigravity", turnId: "t1", timestamp: "2026-12-26T00:00:02.000Z", seqStart: 2, seqEnd: 2, item: { type: "reasoning", text: "short" } },
                { provider: "antigravity", turnId: "t1", timestamp: "2026-12-26T00:00:02.000Z", seqStart: 3, seqEnd: 3, item: { type: "assistant_message", text: "done" } },
              ],
              agent: { id: agentId, provider: "antigravity", status: "idle", persistence: { provider: "antigravity", sessionId: agyCid } },
            }),
          },
        }),
      },
    } as unknown as PaseoApi;

    const agyDb = join(dir, "agy-cold.sqlite");
    const svc1 = new SessionStatsService({ dbPath: agyDb, paseo: agyPaseo, localEnricher: new LocalSessionEnricher({ antigravityCandidateDirs: [dir] }) });
    try {
      const insp1 = await svc1.inspectSession("agy-short", undefined, agyPaseo);
      assert.equal(insp1.mode, "full");
      assert.equal(Boolean(insp1.localBacked), false);
      // P1-5: Non-localBacked short session reasoning detail reads ONLY `thinking` from transcript_full (never mixes longer `content`!)
      const reasoningAct = insp1.timeline.actions.find((a) => a.itemType === "reasoning")!;
      assert.ok(reasoningAct.apiStepId === "step:1");
      const rDetail = await svc1.getActionDetail(
        {
          agentId: "agy-short",
          snapshotToken: insp1.snapshotToken,
          actionId: reasoningAct.actionId,
          seqStart: reasoningAct.seqStart,
          seqEnd: reasoningAct.seqEnd,
          expandFull: true,
        },
        agyPaseo,
      );
      assert.equal(rDetail.preview.body.text, "FULL_REASONING_TEXT_XYZ");
      assert.equal(rDetail.preview.body.text.includes("FULL_CONTENT_TEXT"), false);
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(svc1.store.loadOffsetCache("agy-short")?.fullIdentity);
    } finally {
      await svc1.stop();
    }

    // Cold reopen consumes persisted offset cache cleanly
    const svc2 = new SessionStatsService({ dbPath: agyDb, paseo: agyPaseo, localEnricher: new LocalSessionEnricher({ antigravityCandidateDirs: [dir] }) });
    try {
      const insp2 = await svc2.inspectSession("agy-short", undefined, agyPaseo);
      assert.equal(insp2.mode, "full");
      assert.equal(insp2.enrichment?.mode, "local");
    } finally {
      await svc2.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-2: rewind, replacement, and archive block in-flight enrichment & pre-archive backfill write-backs", async () => {
  const dir = makeTempDir("session-stats-p02-");
  try {
    const piFile = join(dir, "s.jsonl");
    writeJsonl(piFile, [
      { type: "session", version: 3, id: "s1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Hi" }] } },
      { type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "Ok" }], usage: { input: 500, cacheRead: 0, cacheWrite: 0, output: 50, totalTokens: 550 } } },
    ]);

    let releaseRefetch!: () => void;
    let timelineHandler: ((msg: unknown) => void) | null = null;
    const fakePaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({ agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "s1", nativeHandle: piFile } } }),
          timeline: {
            subscribe: (fn: (msg: unknown) => void) => {
              timelineHandler = fn;
              return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
            },
            refetch: async () => {
              await new Promise<void>((r) => {
                releaseRefetch = r;
              });
              return {
                agentId,
                epoch: "e1",
                hasOlder: false,
                entries: [
                  { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "Hi" } },
                  { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:02.000Z", seqStart: 2, seqEnd: 2, item: { type: "assistant_message", messageId: "a1", text: "Ok" } },
                ],
                agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "s1", nativeHandle: piFile } },
              };
            },
          },
        }),
      },
    } as unknown as PaseoApi;

    const dbPath = join(dir, "race.sqlite");
    const service = new SessionStatsService({ dbPath, paseo: fakePaseo });
    try {
      const unsub = service.subscribeAgent("a-arch", () => {}, fakePaseo);
      await new Promise((r) => setTimeout(r, 15));
      // Archive arrives WHILE initial backfill refetch is still in flight!
      service.onHookAgentArchived({ id: "a-arch", provider: "pi" }, fakePaseo);
      // Now pre-archive refetch resolves -> MUST NOT launch enrichment or write local_offset_cache!
      releaseRefetch();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(service.store.loadOffsetCache("a-arch"), null);
      assert.equal(timelineHandler !== null, true);
      unsub();
    } finally {
      await service.stop();
    }

    // Rewind race against deferred enricher (resolve ONLY stale pre-rewind enricher while post-rewind stays pending!)
    const enrichResolvers: Array<() => void> = [];
    const baseEnricher = new LocalSessionEnricher();
    const slowEnricher = new LocalSessionEnricher();
    slowEnricher.enrich = async (inp) => {
      const res = await baseEnricher.enrich(inp);
      await new Promise<void>((r) => {
        enrichResolvers.push(r);
      });
      return res;
    };
    const fastPaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({ agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "s1", nativeHandle: piFile } } }),
          timeline: {
            subscribe: (fn: (msg: unknown) => void) => {
              timelineHandler = fn;
              return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
            },
            refetch: async () => ({
              agentId,
              epoch: "e1",
              hasOlder: false,
              entries: [
                { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "Hi" } },
                { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:02.000Z", seqStart: 2, seqEnd: 2, item: { type: "assistant_message", messageId: "a1", text: "Ok" } },
              ],
              agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "s1", nativeHandle: piFile } },
            }),
          },
        }),
      },
    } as unknown as PaseoApi;

    const svcRewind = new SessionStatsService({ dbPath: join(dir, "rw.sqlite"), paseo: fastPaseo, localEnricher: slowEnricher });
    try {
      const unsub = svcRewind.subscribeAgent("a-rw", () => {}, fastPaseo);
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(enrichResolvers.length, 1);
      const stalePreRewindResolver = enrichResolvers[0]!;
      // Trigger rewind while stale pre-rewind enricher is still awaiting!
      timelineHandler!({
        agentId: "a-rw",
        event: { type: "rewind", epoch: "e1", retireFromSeq: 2, seq: 3 },
      });
      stalePreRewindResolver();
      await new Promise((r) => setTimeout(r, 25));
      // Stale enrichment from pre-rewind projectionVersion MUST NOT have persisted offset cache!
      assert.equal(svcRewind.store.loadOffsetCache("a-rw"), null);
      // Now trigger replacement epoch transition while post-rewind enricher is pending -> it also gets blocked!
      const stalePostRewindResolver = enrichResolvers[1];
      timelineHandler!({
        agentId: "a-rw",
        event: { type: "replacement", epoch: "e2" },
      });
      stalePostRewindResolver?.();
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(svcRewind.store.loadOffsetCache("a-rw"), null);
      // Cleanly unblock any remaining deferred enrichers before stop
      for (const r of enrichResolvers) r();
      unsub();
    } finally {
      await svcRewind.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P0-3 & P0-4 & P0-5 (2-compaction) & P1-1: empty resetLeaf, same-turn assistant rewind, tied DAG, truncated long Pi session, malformed usage safety & non-positional step matching", async () => {
  const dir = makeTempDir("session-stats-p03-");
  try {
    const enricher = new LocalSessionEnricher({ now: () => 1_700_000_000_000 });

    // 1. Plain-text resetLeaf() (canonical empty) AND same-turn assistant withdrawal (P0-3)
    const plainPi = join(dir, "plain.jsonl");
    writeJsonl(plainPi, [
      { type: "session", version: 3, id: "p1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Question" }] } },
      { type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "Answer" }], usage: { input: 2000, cacheRead: 0, cacheWrite: 0, output: 100, totalTokens: 2100 } } },
    ]);
    const wipedRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "p1", nativeHandle: plainPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
      canonicalAnchors: {
        hasCanonicalHistory: false,
        canonicalFetched: true,
        canonicalTruncated: false,
        activeToolCallIds: new Set(),
        retiredToolCallIds: new Set(),
        activeMessageCount: 0,
        activeAssistantMessageCount: 0,
        lastActiveEntryKind: null,
        lastUserText: null,
        lastAssistantText: null,
        activeRounds: 0,
      },
    });
    assert.equal(wipedRes.status.mode, "degraded");
    assert.equal(wipedRes.sessionUsage, null);
    assert.equal(wipedRes.apiSteps.length, 0);

    const sameTurnWithdraw = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "p1", nativeHandle: plainPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
      canonicalAnchors: {
        hasCanonicalHistory: true,
        canonicalFetched: true,
        canonicalTruncated: false,
        activeToolCallIds: new Set(),
        retiredToolCallIds: new Set(),
        activeMessageCount: 1,
        activeAssistantMessageCount: 0,
        lastActiveEntryKind: "user",
        lastUserText: "Question",
        lastAssistantText: null,
        activeRounds: 1,
      },
    });
    assert.equal(sameTurnWithdraw.status.mode, "degraded");
    assert.equal(sameTurnWithdraw.sessionUsage, null);

    // 2. Tied multi-branch DAG MUST degrade with EMPTY apiSteps/baseline and projection MUST ignore it!
    const tiedPi = join(dir, "tied.jsonl");
    writeJsonl(tiedPi, [
      { type: "session", version: 3, id: "t1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Same prompt" }] } },
      { type: "message", id: "b1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "Same reply" }], usage: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 50, totalTokens: 1050 } } },
      { type: "message", id: "b2", parentId: "u1", timestamp: "2026-12-26T00:00:03.000Z", message: { role: "assistant", content: [{ type: "text", text: "Same reply" }], usage: { input: 2000, cacheRead: 0, cacheWrite: 0, output: 90, totalTokens: 2090 } } },
    ]);
    const tiedRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "t1", nativeHandle: tiedPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
      canonicalAnchors: {
        hasCanonicalHistory: true,
        canonicalFetched: true,
        canonicalTruncated: false,
        activeToolCallIds: new Set(),
        retiredToolCallIds: new Set(),
        activeMessageCount: 2,
        activeAssistantMessageCount: 1,
        lastActiveEntryKind: "assistant",
        lastUserText: "Same prompt",
        lastAssistantText: "Same reply",
        activeRounds: 1,
      },
    });
    assert.equal(tiedRes.status.mode, "degraded");
    assert.equal(tiedRes.apiSteps.length, 0);
    assert.equal(tiedRes.baseline, null);

    // 3. P1-1: Long-session Pi with canonicalTruncated=true (tail-only activeRounds=1 while local has 3 rounds) confirms cleanly!
    const longPi = join(dir, "long.jsonl");
    writeJsonl(longPi, [
      { type: "session", version: 3, id: "l1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Round 1" }] } },
      { type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "R1 ok" }], usage: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 50, totalTokens: 1050 } } },
      { type: "message", id: "u2", parentId: "a1", timestamp: "2026-12-26T00:00:03.000Z", message: { role: "user", content: [{ type: "text", text: "Round 2" }] } },
      { type: "message", id: "a2", parentId: "u2", timestamp: "2026-12-26T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "R2 ok" }], usage: { input: 2000, cacheRead: 0, cacheWrite: 0, output: 60, totalTokens: 2060 } } },
      { type: "message", id: "u3", parentId: "a2", timestamp: "2026-12-26T00:00:05.000Z", message: { role: "user", content: [{ type: "text", text: "Round 3 tail" }] } },
      { type: "message", id: "a3", parentId: "u3", timestamp: "2026-12-26T00:00:06.000Z", message: { role: "assistant", content: [{ type: "text", text: "R3 final tail" }], usage: { input: 3000, cacheRead: 0, cacheWrite: 0, output: 70, totalTokens: 3070 } } },
    ]);
    const truncRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "l1", nativeHandle: longPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
      canonicalAnchors: {
        hasCanonicalHistory: true,
        canonicalFetched: true,
        canonicalTruncated: true,
        activeToolCallIds: new Set(),
        retiredToolCallIds: new Set(),
        activeMessageCount: 2,
        lastUserText: "Round 3 tail",
        lastAssistantText: "R3 final tail",
        activeRounds: 1,
      },
    });
    assert.equal(truncRes.status.mode, "local");
    assert.equal(truncRes.apiSteps.length, 3);

    // 4. P0-4: Malformed JSONL line -> usageComplete=false -> MUST NOT replace complete SDK usage in snapshot!
    const badPi = join(dir, "bad.jsonl");
    writeFileSync(
      badPi,
      [
        JSON.stringify({ type: "session", version: 3, id: "b1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" }),
        "{broken json line!!!",
        JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Q" }] } }),
        JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "A" }], usage: { input: 100, cacheRead: 0, cacheWrite: 0, output: 10, totalTokens: 110 } } }),
      ].join("\n") + "\n",
      "utf8",
    );
    const badRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "b1", nativeHandle: badPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
    });
    assert.equal(badRes.usageComplete, false);
    assert.equal(badRes.sessionUsage, null);
    const snapPreservingSdk = buildAgentStatsSnapshot({
      agentId: "a-bad",
      status: "ready",
      partial: false,
      warning: "",
      agentMeta: { provider: "pi", model: "claude-sonnet-4", thinkingOptionId: null, status: "idle" },
      counts: { rounds: 1, steps: 1, tools: 0, toolsCompleted: 0, toolsFailed: 0, toolsCanceled: 0, compactions: 0 },
      turns: [],
      liveTurn: null,
      latestUsage: { inputTokens: 99_000, cachedInputTokens: 10_000, outputTokens: 5_000, contextWindowUsedTokens: 109_000, contextWindowMaxTokens: 200_000 },
      sessionMetrics: [],
      canonicalToolsByName: new Map(),
      enrichment: badRes,
      updatedAt: 1000,
    });
    assert.equal(snapPreservingSdk.usage.inputTokens, 99_000);

    // 5. P0-4: Unmatched API step MUST NOT force-pair by index onto a mismatched action or tool-only step!
    const inspNoForcePair = buildSessionInspection({
      agentId: "no-fp",
      provider: "pi",
      epoch: "e1",
      entries: [
        { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "Hi" } },
        { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:01:30.000Z", seqStart: 2, seqEnd: 2, item: { type: "assistant_message", messageId: "a-other", text: "Completely unrelated reply text" } },
      ],
      retirements: [],
      persistedTurns: [],
      liveTurn: null,
      latestUsage: null,
      calibrationFactor: 1,
      truncated: false,
      enrichment: {
        ...truncRes,
        apiSteps: [
          {
            apiStepId: "ghost-step",
            stepOrder: 1,
            turnIndexHint: 1,
            timestamp: Date.parse("2026-12-26T00:00:02.000Z"),
            provider: "anthropic",
            model: "claude",
            thinkingLevel: null,
            stopReason: "stop",
            inputTokens: 5000,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 777,
            reasoningTokens: null,
            totalPromptTokens: 5000,
            costUsd: null,
            costBreakdown: null,
            durationMs: null,
            ttftMs: null,
            toolCallIds: [],
            textAnchor: "Different missing step text",
          },
        ],
      },
      now: 1_700_000_000_000,
    });
    assert.equal(inspNoForcePair.timeline.actions.some((a) => a.apiStepId === "ghost-step"), false);

    // 6. P0-5: Two-compaction regression (comp1 keeps tr2, comp2 later compacts tr2 and keeps tr3!)
    const twoCompPi = join(dir, "two-comp.jsonl");
    writeJsonl(twoCompPi, [
      { type: "session", version: 3, id: "tc1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Step 1" }] } },
      { type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "1.ts" } }, { type: "toolCall", id: "c2", name: "read", arguments: { path: "2.ts" } }] } },
      { type: "message", id: "tr1", parentId: "a1", timestamp: "2026-12-26T00:00:03.000Z", message: { role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text: "file 1 content" }] } },
      { type: "message", id: "tr2", parentId: "tr1", timestamp: "2026-12-26T00:00:04.000Z", message: { role: "toolResult", toolCallId: "c2", toolName: "read", content: [{ type: "text", text: "file 2 content" }] } },
      { type: "compaction", id: "comp1", parentId: "tr2", timestamp: "2026-12-26T00:00:05.000Z", firstKeptEntryId: "tr2", summary: "Comp 1", tokensBefore: 10000, fromHook: true },
      { type: "message", id: "a2", parentId: "comp1", timestamp: "2026-12-26T00:00:06.000Z", message: { role: "assistant", content: [{ type: "toolCall", id: "c3", name: "read", arguments: { path: "3.ts" } }] } },
      { type: "message", id: "tr3", parentId: "a2", timestamp: "2026-12-26T00:00:07.000Z", message: { role: "toolResult", toolCallId: "c3", toolName: "read", content: [{ type: "text", text: "file 3 content" }] } },
      { type: "compaction", id: "comp2", parentId: "tr3", timestamp: "2026-12-26T00:00:08.000Z", firstKeptEntryId: "tr3", summary: "Comp 2", tokensBefore: 12000, fromHook: true },
    ]);
    const tcRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "tc1", nativeHandle: twoCompPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
    });
    const tcInsp = buildSessionInspection({
      agentId: "tc-1",
      provider: "pi",
      epoch: "e1",
      entries: tcRes.localEntries,
      retirements: [],
      persistedTurns: [],
      liveTurn: null,
      latestUsage: null,
      calibrationFactor: 1,
      truncated: false,
      localBacked: true,
      enrichment: tcRes,
      now: 1_700_000_000_000,
    });
    const comps = tcInsp.timeline.actions.filter((a) => a.itemType === "compaction");
    assert.equal(comps.length, 2);
    const [c1Node, c2Node, c3Node] = ["c1", "c2", "c3"].map((cid) => tcInsp.timeline.actions.find((a) => a.callId === cid)!);
    const tr1Out = tcInsp.context.items.find((i) => i.actionId === c1Node!.actionId && i.category === "tool_output")!;
    const tr2Out = tcInsp.context.items.find((i) => i.actionId === c2Node!.actionId && i.category === "tool_output")!;
    const tr3Out = tcInsp.context.items.find((i) => i.actionId === c3Node!.actionId && i.category === "tool_output")!;
    assert.equal(tr1Out.estimatedCompactedAtOrder, comps[0]!.actionOrder, "tr1 compacted at comp1");
    assert.equal(tr2Out.estimatedCompactedAtOrder, comps[1]!.actionOrder, "tr2 survived comp1 and compacted at comp2");
    assert.equal(tr3Out.estimatedCompactedAtOrder, null, "tr3 survived comp2");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P1-2 & P1-3 & P1-4 & P1-8 & P1-9 & P1-10: strict step_index, intermediate symlink rejection, in-place rewrite detection, interval union churn, multi-target error cluster, and cacheWrite hit denominator", async () => {
  const dir = makeTempDir("session-stats-p1-");
  try {
    // P1-3: Symlinked intermediate `brain/` directory MUST be rejected!
    const realBrain = join(dir, "real-brain");
    const appDir = join(dir, "agy-root");
    const cid = "11111111-2222-4333-8444-555555555555";
    mkdirSync(join(realBrain, cid, ".system_generated", "logs"), { recursive: true });
    mkdirSync(appDir, { recursive: true });
    writeJsonl(join(realBrain, cid, ".system_generated", "logs", "transcript.jsonl"), [{ step_index: 0, type: "USER_INPUT", content: "hi" }]);
    symlinkSync(realBrain, join(appDir, "brain"));
    assert.equal(locateAntigravityTranscript(cid, [appDir]), null);
    assert.throws(() => assertSafeRegularFile(join(appDir, "brain", cid, ".system_generated", "logs", "transcript.jsonl"), { trustedRoot: appDir }));

    // P1-4: Same-inode, same-size, same-512B-prefix in-place rewrite with changed mtime triggers rescan & fails slice integrity!
    const rwFile = join(dir, "inplace.jsonl");
    const pad512 = "A".repeat(600);
    writeFileSync(
      rwFile,
      `${JSON.stringify({ id: "e1", pad: pad512 })}\n${JSON.stringify({ id: "e2", val: "1111" })}\n`,
      "utf8",
    );
    const s1 = await scanJsonlWithOffsets(rwFile, null);
    assert.equal(s1.lines[1]!.parsed.val, "1111");
    const origRef = {
      filePath: s1.identity.filePath,
      dev: s1.identity.dev,
      ino: s1.identity.ino,
      byteStart: s1.lines[1]!.byteStart,
      byteLength: s1.lines[1]!.byteLength,
      recordId: "e2",
      lineSha256: s1.lines[1]!.lineSha256,
    };
    // Overwrite in-place with EXACT same length and identical first 600 bytes, bump mtime by +5s
    writeFileSync(
      rwFile,
      `${JSON.stringify({ id: "e1", pad: pad512 })}\n${JSON.stringify({ id: "e2", val: "9999" })}\n`,
      "utf8",
    );
    const future = new Date(Date.now() + 5000);
    utimesSync(rwFile, future, future);
    const s2 = await scanJsonlWithOffsets(rwFile, { identity: s1.identity, lines: s1.lines, malformedLines: 0 });
    assert.equal(s2.incrementalAppended, false, "P1-4: in-place same-size rewrite must trigger full rescan");
    assert.equal(s2.lines[1]!.parsed.val, "9999");
    const enricher = new LocalSessionEnricher({ antigravityCandidateDirs: [dir] });
    const sliceCheck = await enricher.readValidatedRecord(origRef);
    assert.equal(sliceCheck.ok, false);
    assert.equal(sliceCheck.stale, true);

    // P1-2 & P1-10: Missing step_index NEVER falls back to array index; SYSTEM_MESSAGE NEVER falsely asserts prefix_mutated!
    const agyCid = "22222222-3333-4444-8555-666666666666";
    const logs = join(dir, "brain", agyCid, ".system_generated", "logs");
    mkdirSync(logs, { recursive: true });
    writeJsonl(join(logs, "transcript.jsonl"), [
      { step_index: 0, type: "USER_INPUT", content: "q", created_at: "2026-12-26T00:00:01.000Z" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-26T00:00:02.000Z", input_tokens: 1000, cache_read_tokens: 9000, output_tokens: 100, content: "s1" },
      { step_index: 2, type: "SYSTEM_MESSAGE", created_at: "2026-12-26T00:00:03.000Z", content: "system notice" },
      // Missing step_index on line 3!
      { type: "PLANNER_RESPONSE", created_at: "2026-12-26T00:00:04.000Z", input_tokens: 9000, cache_read_tokens: 1000, output_tokens: 100, content: "s2" },
    ]);
    writeJsonl(join(logs, "transcript_full.jsonl"), [
      { step_index: 3, type: "PLANNER_RESPONSE", content: "WRONG_INDEX_PAYLOAD" },
    ]);
    const agyRes = await enricher.enrich({
      provider: "antigravity",
      persistence: { provider: "antigravity", sessionId: agyCid },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
    });
    assert.equal(agyRes.usageComplete, false, "P1-2: missing step_index degrades usageComplete");
    assert.equal(agyRes.offsetByApiStepId?.has("step:3"), false, "P1-2: missing step_index must NOT bind step:3");
    assert.equal(agyRes.cacheDiagnostics.length, 1);
    assert.equal(agyRes.cacheDiagnostics[0]!.reason, "unknown", "P1-10: SYSTEM_MESSAGE without prefix hash must NOT assert prefix_mutated");

    // P1-8: Interval union catches 3-chunk paginated read followed by whole-file re-read, AND SDK projection respects compaction!
    const churnUnion = analyzeFileChurn([
      { kind: "read", filePath: "big.ts", offset: 1, limit: 100, estimatedTokens: 300, status: "completed" },
      { kind: "read", filePath: "big.ts", offset: 101, limit: 100, estimatedTokens: 300, status: "completed" },
      { kind: "read", filePath: "big.ts", offset: 201, limit: 100, estimatedTokens: 300, status: "completed" },
      { kind: "read", filePath: "big.ts", estimatedTokens: 1000, status: "completed" }, // Whole-file re-read -> 90% overlap!
    ]);
    assert.equal(churnUnion[0]!.repeatReadCount, 1);
    assert.ok(churnUnion[0]!.estimatedWastedReadTokens >= 800);

    const sdkProj = projectCanonicalHistory("e1", [
      { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "tool_call", callId: "r1", name: "read", status: "completed", error: null, detail: { type: "read", filePath: "a.ts", content: "hello".repeat(200) } } },
      { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:02.000Z", seqStart: 2, seqEnd: 2, item: { type: "compaction", status: "completed", trigger: "auto" } },
      { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:03.000Z", seqStart: 3, seqEnd: 3, item: { type: "tool_call", callId: "r2", name: "read", status: "completed", error: null, detail: { type: "read", filePath: "a.ts", content: "hello".repeat(200) } } },
    ]);
    assert.equal(sdkProj.executionSummary.fileChurn?.[0]?.repeatReadCount, 0, "P1-8: SDK fileChurn must reset after compaction");

    // P1-9: Multi-target error cluster stays unresolved until ALL failed targets succeed!
    const partialResolved = analyzeErrorClusters([
      { toolName: "edit", status: "failed", turnIndex: 1, targetKey: "src/a.ts", errorText: "target not found" },
      { toolName: "edit", status: "failed", turnIndex: 1, targetKey: "src/b.ts", errorText: "target not found" },
      { toolName: "edit", status: "completed", turnIndex: 2, targetKey: "src/a.ts" },
    ]);
    assert.equal(partialResolved[0]!.resolved, false);
    const fullyResolved = analyzeErrorClusters([
      { toolName: "edit", status: "failed", turnIndex: 1, targetKey: "src/a.ts", errorText: "target not found" },
      { toolName: "edit", status: "failed", turnIndex: 1, targetKey: "src/b.ts", errorText: "target not found" },
      { toolName: "edit", status: "completed", turnIndex: 2, targetKey: "src/a.ts" },
      { toolName: "edit", status: "completed", turnIndex: 3, targetKey: "src/b.ts" },
    ]);
    assert.equal(fullyResolved[0]!.resolved, true);

    // P1-10: computeCacheHitPercent includes cacheWriteTokens in prompt denominator!
    assert.equal(computeCacheHitPercent(1000, 5000, 4000), 50);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 7. Round-2 Regression Tests (All 4 P0 + 8 P1 Items)
 * ========================================================================== */

test("R2-P0-1 & R2-P0-2 & R2-P1-1 & R2-P1-2 & R2-P1-6: archive during inspection retry, live seq isolation, inspection cache refresh, rewind anchor clear, and disabled local diagnostics filter", async () => {
  const dir = makeTempDir("session-stats-r2-svc-");
  try {
    const piFile = join(dir, "pi-r2.jsonl");
    writeJsonl(piFile, [
      { type: "session", version: 3, id: "r2-1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Run check" }] } },
      {
        type: "message",
        id: "a1",
        parentId: "u1",
        timestamp: "2026-12-26T00:00:02.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "c0", name: "read", arguments: { path: "secret-local-only.ts" } },
            { type: "toolCall", id: "c1", name: "read", arguments: { path: "missing-local-only.ts" } },
          ],
          usage: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 50, totalTokens: 1050 },
        },
      },
      {
        type: "message",
        id: "tr0",
        parentId: "a1",
        timestamp: "2026-12-26T00:00:02.500Z",
        message: { role: "toolResult", toolCallId: "c0", toolName: "read", isError: false, content: [{ type: "text", text: "export const secret = 1;" }] },
      },
      {
        type: "message",
        id: "tr1",
        parentId: "tr0",
        timestamp: "2026-12-26T00:00:03.000Z",
        message: { role: "toolResult", toolCallId: "c1", toolName: "read", isError: true, content: [{ type: "text", text: "LOCAL_ONLY_ERR: missing file" }] },
      },
    ]);

    // 1. R2-P0-1: Archive arrives while inspectSession attempt #1 refetch is in flight -> MUST throw and NEVER retry or write offset cache!
    let releaseInspectRefetch!: () => void;
    const inspectDeferred = new Promise<void>((r) => {
      releaseInspectRefetch = r;
    });
    let inspectRefetchCalls = 0;
    const archInspectPaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({ agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "r2-1", nativeHandle: piFile } } }),
          timeline: {
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
            refetch: async (opts: { limit?: number }) => {
              if (opts?.limit === 200) {
                inspectRefetchCalls += 1;
                if (inspectRefetchCalls === 1) {
                  await inspectDeferred;
                }
              } else {
                await inspectDeferred;
              }
              return {
                agentId,
                epoch: "e1",
                hasOlder: false,
                entries: [
                  { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "Run check" } },
                ],
                agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "r2-1", nativeHandle: piFile } },
              };
            },
          },
        }),
      },
    } as unknown as PaseoApi;

    const svcArch = new SessionStatsService({ dbPath: join(dir, "r2-arch.sqlite"), paseo: archInspectPaseo });
    try {
      const inspPromise = svcArch.inspectSession("arch-insp", undefined, archInspectPaseo);
      await new Promise((r) => setTimeout(r, 15));
      svcArch.onHookAgentArchived({ id: "arch-insp", provider: "pi" }, archInspectPaseo);
      releaseInspectRefetch();
      await assert.rejects(inspPromise, /归档/);
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(inspectRefetchCalls, 1, "R2-P0-1: archived inspection MUST NOT enter attempt #2");
      assert.equal(svcArch.store.loadOffsetCache("arch-insp"), null, "R2-P0-1: archived inspection MUST NOT write offset cache");
    } finally {
      await svcArch.stop();
    }

    // 2. R2-P0-2: Backfill & inspectSession see seq=101 BEFORE live timeline callback delivers seq=101 ->
    // live stream MUST still deliver seq=101 into liveTracker (tool phase observed!) without double-counting!
    let liveHandler: ((msg: unknown) => void) | null = null;
    const liveSeqPaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({ agent: { id: agentId, provider: "pi", status: "running", persistence: { provider: "pi", sessionId: "r2-seq" } } }),
          timeline: {
            subscribe: (fn: (msg: unknown) => void) => {
              liveHandler = fn;
              return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
            },
            refetch: async () => ({
              agentId,
              epoch: "e1",
              hasOlder: false,
              entries: [
                {
                  provider: "pi",
                  turnId: "t1",
                  timestamp: "2026-12-26T00:00:01.000Z",
                  seqStart: 100,
                  seqEnd: 100,
                  item: { type: "user_message", messageId: "u1", text: "Start" },
                },
                {
                  provider: "pi",
                  turnId: "t1",
                  timestamp: "2026-12-26T00:00:02.000Z",
                  seqStart: 101,
                  seqEnd: 101,
                  item: {
                    type: "tool_call",
                    callId: "live-c1",
                    name: "bash",
                    status: "running",
                    detail: { type: "shell", command: "echo hi" },
                    error: null,
                  },
                },
              ],
              agent: { id: agentId, provider: "pi", status: "running", activeTurn: { turnId: "t1" } },
            }),
          },
        }),
      },
    } as unknown as PaseoApi;

    const svcSeq = new SessionStatsService({ dbPath: join(dir, "r2-seq.sqlite"), paseo: liveSeqPaseo, pushThrottleMs: 0 });
    try {
      const unsub = svcSeq.subscribeAgent("seq-agent", () => {}, liveSeqPaseo);
      await new Promise((r) => setTimeout(r, 30));
      // Also run read-only inspectSession seeing seq=101!
      await svcSeq.inspectSession("seq-agent", undefined, liveSeqPaseo);
      // Now live stream delivers seq=101 late -> MUST NOT be swallowed by watcher.lastSeq!
      liveHandler!({
        agentId: "seq-agent",
        epoch: "e1",
        seq: 101,
        event: {
          type: "timeline",
          turnId: "t1",
          item: {
            type: "tool_call",
            callId: "live-c1",
            name: "bash",
            status: "running",
            detail: { type: "shell", command: "echo hi" },
            error: null,
          },
        },
      });
      const snap = svcSeq.getSnapshot("seq-agent");
      assert.equal(snap.livePhase.kind, "tool", "R2-P0-2: late live event at seq=101 must reach liveTracker");
      assert.equal(snap.counts.tools, 1, "R2-P0-2: structural countSeq dedup must prevent double counting");
      unsub();
    } finally {
      await svcSeq.stop();
    }

    // 3. R2-P1-1: Idle session inspection cache invalidates when local log appears/updates and user triggers manual refresh!
    const delayedPiFile = join(dir, "delayed-appear.jsonl");
    const growPaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({ agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "delay-1", nativeHandle: delayedPiFile } } }),
          timeline: {
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
            refetch: async () => ({
              agentId,
              epoch: "e1",
              hasOlder: false,
              entries: [
                { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "Hi" } },
                { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:02.000Z", seqStart: 2, seqEnd: 2, item: { type: "assistant_message", messageId: "a1", text: "Hello" } },
              ],
              agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "delay-1", nativeHandle: delayedPiFile } },
            }),
          },
        }),
      },
    } as unknown as PaseoApi;

    const svcGrow = new SessionStatsService({ dbPath: join(dir, "r2-grow.sqlite"), paseo: growPaseo });
    try {
      // First inspection before Pi file exists -> degraded
      const before = await svcGrow.inspectSession("grow-1", undefined, growPaseo);
      assert.equal(before.mode, "full");
      assert.equal(before.enrichment?.mode, "degraded");
      // Local file now appears on disk -> user clicks refreshAgent -> subsequent inspectSession MUST reflect local enrichment!
      writeJsonl(delayedPiFile, [
        { type: "session", version: 3, id: "delay-1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
        { type: "message", id: "sys1", parentId: null, timestamp: "2026-12-26T00:00:00.500Z", message: { role: "system", sections: { core: "System prompt body" } } },
        { type: "message", id: "u1", parentId: "sys1", timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Hi" }] } },
        { type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "Hello" }], usage: { input: 900, cacheRead: 0, cacheWrite: 0, output: 30, totalTokens: 930 } } },
      ]);
      await svcGrow.refreshAgent("grow-1", growPaseo);
      const after = await svcGrow.inspectSession("grow-1", undefined, growPaseo);
      assert.equal(after.mode, "full");
      assert.equal(after.enrichment?.mode, "local", "R2-P1-1: inspection cache must invalidate when manual refresh updates enrichment");
      assert.equal(after.context.baselineReason, "whitebox_sections");
    } finally {
      await svcGrow.stop();
    }

    // 4. R2-P1-2: Rewind clears `lastCanonicalAnchors` so toggling enrichment config BEFORE post-rewind backfill finishes
    // MUST NOT re-enrich with stale pre-rewind anchors!
    let rwHandler: ((msg: unknown) => void) | null = null;
    let rwRefetchCount = 0;
    let releasePostRewindRefetch!: () => void;
    let enrichCallsDuringPendingRewind = 0;
    const baseEnricher = new LocalSessionEnricher();
    const spyEnricher = new LocalSessionEnricher();
    spyEnricher.enrich = async (inp) => {
      if (rwRefetchCount >= 2) enrichCallsDuringPendingRewind += 1;
      return baseEnricher.enrich(inp);
    };
    const rwCfgPaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({ agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "r2-1", nativeHandle: piFile } } }),
          timeline: {
            subscribe: (fn: (msg: unknown) => void) => {
              rwHandler = fn;
              return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
            },
            refetch: async () => {
              rwRefetchCount += 1;
              if (rwRefetchCount === 2) {
                await new Promise<void>((r) => {
                  releasePostRewindRefetch = r;
                });
              }
              return {
                agentId,
                epoch: "e1",
                hasOlder: false,
                entries: [
                  { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "Run check" } },
                  { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:02.000Z", seqStart: 2, seqEnd: 2, item: { type: "tool_call", callId: "c0", name: "read", status: "completed", detail: { type: "read", filePath: "secret-local-only.ts" }, error: null } },
                  { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:03.000Z", seqStart: 3, seqEnd: 3, item: { type: "tool_call", callId: "c1", name: "read", status: "failed", detail: { type: "read", filePath: "missing-local-only.ts" }, error: "err" } },
                ],
                agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "r2-1", nativeHandle: piFile } },
              };
            },
          },
        }),
      },
    } as unknown as PaseoApi;

    const svcRwCfg = new SessionStatsService({ dbPath: join(dir, "r2-rwcfg.sqlite"), paseo: rwCfgPaseo, localEnricher: spyEnricher });
    try {
      const unsub = svcRwCfg.subscribeAgent("rw-cfg", () => {}, rwCfgPaseo);
      await new Promise((r) => setTimeout(r, 30));
      rwHandler!({ agentId: "rw-cfg", event: { type: "rewind", epoch: "e1", retireFromSeq: 2, seq: 3 } });
      await new Promise((r) => setTimeout(r, 15));
      // Toggle config off & on while post-rewind backfill is still awaiting!
      svcRwCfg.updateEnrichmentConfig({ enableLocalEnrichment: false, antigravityDataDir: "" }, true);
      svcRwCfg.updateEnrichmentConfig({ enableLocalEnrichment: true, antigravityDataDir: "" }, true);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(enrichCallsDuringPendingRewind, 0, "R2-P1-2: config toggle during pending post-rewind backfill MUST NOT enrich with stale pre-rewind anchors");
      releasePostRewindRefetch();
      await new Promise((r) => setTimeout(r, 20));
      unsub();
    } finally {
      await svcRwCfg.stop();
    }

    // 5. R2-P1-6: Persisted local-origin fileChurn / errorClusters / checkHistory MUST NOT leak when enrichment is disabled!
    const diagDb = join(dir, "r2-diag-origin.sqlite");
    const localDiagPaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({ agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "r2-1", nativeHandle: piFile } } }),
          timeline: {
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
            refetch: async () => ({
              agentId,
              epoch: "e1",
              hasOlder: false,
              entries: [
                { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "Run check" } },
                { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:02.000Z", seqStart: 2, seqEnd: 2, item: { type: "tool_call", callId: "c0", name: "read", status: "completed", detail: { type: "unknown", input: {}, output: null }, error: null } },
                { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:03.000Z", seqStart: 3, seqEnd: 3, item: { type: "tool_call", callId: "c1", name: "read", status: "failed", detail: { type: "unknown", input: {}, output: null }, error: "sdk-err" } },
              ],
              agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "r2-1", nativeHandle: piFile } },
            }),
          },
        }),
      },
    } as unknown as PaseoApi;

    const svcLocalOn = new SessionStatsService({ dbPath: diagDb, paseo: localDiagPaseo });
    try {
      const unsub = svcLocalOn.subscribeAgent("diag-a", () => {}, localDiagPaseo);
      await new Promise((r) => setTimeout(r, 40));
      const snapOn = svcLocalOn.getSnapshot("diag-a");
      assert.ok(snapOn.execution.fileChurn?.some((f) => f.path.includes("secret-local-only.ts")));
      assert.ok(snapOn.execution.errorClusters?.some((c) => c.sampleMessage.includes("LOCAL_ONLY_ERR")));
      assert.equal(svcLocalOn.store.loadInsightsMeta("diag-a")?.diagnosticsOrigin, "local");
      unsub();
    } finally {
      await svcLocalOn.stop();
    }

    const svcLocalOff = new SessionStatsService({
      dbPath: diagDb,
      paseo: localDiagPaseo,
      initialEnrichmentConfig: { enableLocalEnrichment: false, antigravityDataDir: "" },
      enrichmentConfigConfirmed: true,
    });
    try {
      const snapOff = svcLocalOff.getSnapshot("diag-a");
      assert.equal(snapOff.enrichment?.mode, "disabled");
      assert.equal(snapOff.execution.fileChurn, undefined, "R2-P1-6: persisted local fileChurn must NOT leak when disabled");
      assert.equal(snapOff.execution.errorClusters, undefined, "R2-P1-6: persisted local errorClusters must NOT leak when disabled");
    } finally {
      await svcLocalOff.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("R2-P0-3 & R2-P0-4 & R2-P1-3 & R2-P1-4 & R2-P1-5 & R2-P1-8: truncated tail withdrawal, tool-only assistant confirmation, partial usage/half-line safety, 2s tool-only non-steal, reasoning compaction survival, consecutive inline edits, deep Pi symlink, half-line in-place rewrite, and non-overlapping tail read", async () => {
  const dir = makeTempDir("session-stats-r2-core-");
  try {
    const enricher = new LocalSessionEnricher({ homeDir: dir, now: () => 1_700_000_000_000 });

    // 1. R2-P0-3 (a): Truncated canonical ending at `user` while local file still has withdrawn assistant reply -> MUST degrade!
    const truncWithdrawPi = join(dir, "trunc-withdraw.jsonl");
    writeJsonl(truncWithdrawPi, [
      { type: "session", version: 3, id: "tw1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Old round" }] } },
      { type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "Old reply" }], usage: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 20, totalTokens: 1020 } } },
      { type: "message", id: "u2", parentId: "a1", timestamp: "2026-12-26T00:00:03.000Z", message: { role: "user", content: [{ type: "text", text: "Latest user kept" }] } },
      { type: "message", id: "a2", parentId: "u2", timestamp: "2026-12-26T00:00:04.000Z", message: { role: "assistant", content: [{ type: "text", text: "Withdrawn reply" }], usage: { input: 2000, cacheRead: 0, cacheWrite: 0, output: 80, totalTokens: 2080 } } },
    ]);
    const twRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "tw1", nativeHandle: truncWithdrawPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
      canonicalAnchors: {
        hasCanonicalHistory: true,
        canonicalFetched: true,
        canonicalTruncated: true,
        activeToolCallIds: new Set(),
        retiredToolCallIds: new Set(),
        activeMessageCount: 1,
        activeAssistantMessageCount: 0,
        lastActiveEntryKind: "user",
        lastUserText: "Latest user kept",
        lastAssistantText: null,
        activeRounds: 1,
      },
    });
    assert.equal(twRes.status.mode, "degraded", "R2-P0-3: truncated window ending at user must NOT resurrect withdrawn assistant reply");
    // Also truncated with ZERO positive anchors MUST degrade!
    const zeroAnchorTrunc = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "tw1", nativeHandle: truncWithdrawPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
      canonicalAnchors: {
        hasCanonicalHistory: true,
        canonicalFetched: true,
        canonicalTruncated: true,
        activeToolCallIds: new Set(),
        retiredToolCallIds: new Set(),
        activeMessageCount: 2,
        activeAssistantMessageCount: 1,
        lastActiveEntryKind: "assistant",
        lastUserText: null,
        lastAssistantText: null,
        activeRounds: 1,
      },
    });
    assert.equal(zeroAnchorTrunc.status.mode, "degraded", "R2-P0-3: truncated window with zero positive tail evidence must degrade");

    // 2. R2-P0-3 (b): Normal Pi session with pure toolCall-only assistant step + final text reply
    // (canonical `activeAssistantMessageCount === 1`) MUST confirm cleanly as `local`!
    const toolOnlyNormalPi = join(dir, "tool-only-normal.jsonl");
    writeJsonl(toolOnlyNormalPi, [
      { type: "session", version: 3, id: "ton1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Read file" }] } },
      {
        type: "message",
        id: "a1-tool-only",
        parentId: "u1",
        timestamp: "2026-12-26T00:00:02.000Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "tc-only-1", name: "read", arguments: { path: "a.ts" } }],
          usage: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 40, totalTokens: 1040 },
        },
      },
      { type: "message", id: "tr1", parentId: "a1-tool-only", timestamp: "2026-12-26T00:00:03.000Z", message: { role: "toolResult", toolCallId: "tc-only-1", toolName: "read", content: [{ type: "text", text: "file body" }] } },
      {
        type: "message",
        id: "a2-reply",
        parentId: "tr1",
        timestamp: "2026-12-26T00:00:04.000Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "All done reading." }],
          usage: { input: 1500, cacheRead: 500, cacheWrite: 0, output: 99, totalTokens: 2099 },
        },
      },
    ]);
    const toolOnlyRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "ton1", nativeHandle: toolOnlyNormalPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
      canonicalAnchors: {
        hasCanonicalHistory: true,
        canonicalFetched: true,
        canonicalTruncated: false,
        activeToolCallIds: new Set(["tc-only-1"]),
        retiredToolCallIds: new Set(),
        activeMessageCount: 3,
        activeAssistantMessageCount: 1,
        lastActiveEntryKind: "assistant",
        lastUserText: "Read file",
        lastAssistantText: "All done reading.",
        activeRounds: 1,
      },
    });
    assert.equal(toolOnlyRes.status.mode, "local", "R2-P0-3: pure toolCall assistant step must NOT falsely degrade normal session");
    assert.equal(toolOnlyRes.usageComplete, true);

    // 3. R2-P0-4 (b): In the SAME turn, step 1 is pure tool-only (`t=2s`) and step 2 replies (`t=4s`, only 2s later!) ->
    // step 1 MUST NOT steal step 2's reply action; step 2 MUST match its own reply (exactTokens=99)!
    const nonStealInsp = buildSessionInspection({
      agentId: "non-steal",
      provider: "pi",
      epoch: "e1",
      entries: toolOnlyRes.localEntries,
      retirements: [],
      persistedTurns: [],
      liveTurn: null,
      latestUsage: null,
      calibrationFactor: 1,
      truncated: false,
      enrichment: toolOnlyRes,
      now: 1_700_000_000_000,
    });
    const replyAct = nonStealInsp.timeline.actions.find((a) => a.itemType === "assistant_message")!;
    assert.equal(replyAct.apiStepId, "a2-reply", "R2-P0-4: tool-only step 1 must NOT steal step 2 reply 2s later");
    assert.equal(replyAct.exactTokens, 99);

    // 4. R2-P0-4 (a): Partial usage (second valid assistant record missing `usage`) AND incomplete trailing half-line -> usageComplete MUST be false!
    const partialUsagePi = join(dir, "partial-usage.jsonl");
    writeJsonl(partialUsagePi, [
      { type: "session", version: 3, id: "pu1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Q" }] } },
      { type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "Part 1" }], usage: { input: 500, cacheRead: 0, cacheWrite: 0, output: 20, totalTokens: 520 } } },
      { type: "message", id: "a2", parentId: "a1", timestamp: "2026-12-26T00:00:03.000Z", message: { role: "assistant", content: [{ type: "text", text: "Part 2 missing usage" }] } },
    ]);
    const puRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "pu1", nativeHandle: partialUsagePi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
    });
    assert.equal(puRes.usageComplete, false, "R2-P0-4: missing usage on second valid assistant step must disable usageComplete");
    assert.equal(puRes.sessionUsage, null);

    const halfLinePi = join(dir, "half-line.jsonl");
    writeFileSync(
      halfLinePi,
      [
        JSON.stringify({ type: "session", version: 3, id: "hl1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" }),
        JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Q" }] } }),
        JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "Ok" }], usage: { input: 500, cacheRead: 0, cacheWrite: 0, output: 20, totalTokens: 520 } } }),
        '{"type":"message","id":"a2","parentId":"a1","message":{"role":"assistant"',
      ].join("\n"),
      "utf8",
    );
    const hlRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "hl1", nativeHandle: halfLinePi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
    });
    assert.equal(hlRes.usageComplete, false, "R2-P0-4: incomplete trailing half-line must disable usageComplete");
    assert.equal(hlRes.sessionUsage, null);

    // 5. R2-P1-3: (a) Reasoning node whose parent assistant step IS `firstKeptEntryId` SURVIVES exact compaction;
    // (b) Two consecutive inline `context_edit`s between two canonical actions get DISTINCT stepPoints & browser states!
    const reasonAndInlineEditsPi = join(dir, "reason-inline-edits.jsonl");
    writeJsonl(reasonAndInlineEditsPi, [
      { type: "session", version: 3, id: "rie1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Inspect carefully" }] } },
      {
        type: "message",
        id: "a1-kept",
        parentId: "u1",
        timestamp: "2026-12-26T00:00:02.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Important kept reasoning thoughts" },
            { type: "toolCall", id: "c-keep", name: "read", arguments: { path: "keep.ts" } },
          ],
          usage: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 120, totalTokens: 1120 },
        },
      },
      { type: "message", id: "tr-keep", parentId: "a1-kept", timestamp: "2026-12-26T00:00:03.000Z", message: { role: "toolResult", toolCallId: "c-keep", toolName: "read", content: [{ type: "text", text: "L".repeat(800) }] } },
      { type: "compaction", id: "comp-keep-a1", parentId: "tr-keep", timestamp: "2026-12-26T00:00:04.000Z", firstKeptEntryId: "a1-kept", summary: "Keep from a1-kept", tokensBefore: 5000, fromHook: true },
      // Two consecutive inline context_edits between comp-keep-a1 (t=4s) and a2 (t=7s)!
      { type: "context_edit", id: "ce-inline-1", parentId: "comp-keep-a1", timestamp: "2026-12-26T00:00:05.000Z", targetId: "tr-keep", replacement: "medium summary text ".repeat(8) },
      { type: "context_edit", id: "ce-inline-2", parentId: "ce-inline-1", timestamp: "2026-12-26T00:00:06.000Z", targetId: "tr-keep", replacement: "tiny" },
      {
        type: "message",
        id: "a2",
        parentId: "ce-inline-2",
        timestamp: "2026-12-26T00:00:07.000Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Final wrap up" }],
          usage: { input: 1200, cacheRead: 0, cacheWrite: 0, output: 60, totalTokens: 1260 },
        },
      },
    ]);
    const rieRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "rie1", nativeHandle: reasonAndInlineEditsPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
    });
    const rieInsp = buildSessionInspection({
      agentId: "rie-1",
      provider: "pi",
      epoch: "e1",
      entries: rieRes.localEntries,
      retirements: [],
      persistedTurns: [],
      liveTurn: null,
      latestUsage: null,
      calibrationFactor: 1,
      truncated: false,
      localBacked: true,
      enrichment: rieRes,
      now: 1_700_000_000_000,
    });
    const reasonItem = rieInsp.context.items.find((i) => i.category === "reasoning")!;
    const compAct = rieInsp.timeline.actions.find((a) => a.itemType === "compaction")!;
    const a2Act = rieInsp.timeline.actions.find((a) => a.itemType === "assistant_message")!;
    const trKeepItem = rieInsp.context.items.find((i) => i.category === "tool_output")!;
    assert.equal(reasonItem.estimatedCompactedAtOrder, null, "R2-P1-3: reasoning belonging to firstKeptEntryId MUST survive compaction");
    assert.ok(trKeepItem.contextEdits && trKeepItem.contextEdits.length === 2);
    const [ie1, ie2] = trKeepItem.contextEdits;
    assert.ok(
      compAct.actionOrder < ie1!.editActionOrder &&
        ie1!.editActionOrder < ie2!.editActionOrder &&
        ie2!.editActionOrder < a2Act.actionOrder,
      "R2-P1-3: consecutive inline context_edits MUST get distinct chronological actionOrders",
    );
    const snapIe1 = reconstructContextAtOrder(rieInsp.context, ie1!.editActionOrder);
    const snapIe2 = reconstructContextAtOrder(rieInsp.context, ie2!.editActionOrder);
    assert.equal(snapIe1.activeItems.find((i) => i.itemId === trKeepItem.itemId)?.tokens, ie1!.tokensAfter);
    assert.equal(snapIe2.activeItems.find((i) => i.itemId === trKeepItem.itemId)?.tokens, ie2!.tokensAfter);
    assert.equal(
      rieInsp.context.stepPoints.find((p) => p.actionOrder === ie1!.editActionOrder)?.categories.tool_output,
      ie1!.tokensAfter,
    );
    assert.equal(
      rieInsp.context.stepPoints.find((p) => p.actionOrder === ie2!.editActionOrder)?.categories.tool_output,
      ie2!.tokensAfter,
    );

    // 6. R2-P1-4: Pi nativeHandle with symlink 5 levels above leaf MUST be rejected!
    const realTarget = join(dir, "real-deep");
    mkdirSync(join(realTarget, "l2", "l3", "l4", "l5"), { recursive: true });
    writeJsonl(join(realTarget, "l2", "l3", "l4", "l5", "s.jsonl"), [
      { type: "session", version: 3, id: "deep", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
    ]);
    const symL1 = join(dir, "sym-l1");
    symlinkSync(realTarget, symL1);
    const deepSymPath = join(symL1, "l2", "l3", "l4", "l5", "s.jsonl");
    const deepSymRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "deep", nativeHandle: deepSymPath },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
    });
    assert.equal(deepSymRes.status.mode, "degraded", "R2-P1-4: 5-level ancestor symlink in Pi nativeHandle MUST be rejected");
    assert.match(deepSymRes.status.detail ?? "", /符号链接/);

    // 7. R2-P1-5: Same-length in-place rewrite while an uncommitted half-line exists MUST trigger full rescan!
    const halfRwFile = join(dir, "half-inplace.jsonl");
    const pad600 = "P".repeat(600);
    const halfTail = '{"id":"half","x":"unfin';
    writeFileSync(
      halfRwFile,
      `${JSON.stringify({ id: "e1", p: pad600 })}\n${JSON.stringify({ id: "e2", v: "1111" })}\n${JSON.stringify({ id: "e3", p: pad600 })}\n${halfTail}`,
      "utf8",
    );
    const h1 = await scanJsonlWithOffsets(halfRwFile, null);
    assert.equal(h1.hasIncompleteTrailingLine, true);
    assert.equal(h1.lines[1]!.parsed.v, "1111");
    // In-place rewrite modifying middle line `e2` with IDENTICAL byte length, identical first & last 512 bytes, keeping halfTail!
    writeFileSync(
      halfRwFile,
      `${JSON.stringify({ id: "e1", p: pad600 })}\n${JSON.stringify({ id: "e2", v: "9999" })}\n${JSON.stringify({ id: "e3", p: pad600 })}\n${halfTail}`,
      "utf8",
    );
    const future2 = new Date(Date.now() + 8000);
    utimesSync(halfRwFile, future2, future2);
    const h2 = await scanJsonlWithOffsets(halfRwFile, { identity: h1.identity, lines: h1.lines, malformedLines: h1.malformedLines });
    assert.equal(h2.incrementalAppended, false, "R2-P1-5: same-length in-place rewrite with half-line MUST rescan");
    assert.equal(h2.lines[1]!.parsed.v, "9999");

    // 8. R2-P1-8: Non-overlapping tail read (`offset=1, limit=100` then unbounded `offset=101`) MUST produce 0 repeat waste!
    const nonOverlapTail = analyzeFileChurn([
      { kind: "read", filePath: "tail.ts", offset: 1, limit: 100, estimatedTokens: 300, status: "completed" },
      { kind: "read", filePath: "tail.ts", offset: 101, estimatedTokens: 300, status: "completed" },
    ]);
    assert.equal(nonOverlapTail[0]!.repeatReadCount, 0, "R2-P1-8: non-overlapping unbounded tail read must NOT report repeat waste");
    assert.equal(nonOverlapTail[0]!.estimatedWastedReadTokens, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 8. Round-3 Final Hardening Regression Tests (All 3 P0 + 4 P1 Items)
 * ========================================================================== */

test("R3-P0-1 & R3-P1-1 & R3-P1-2: refreshAgent archive barrier, concurrent enrichment ordering, and full-transcript snapshotToken propagation", async () => {
  const dir = makeTempDir("session-stats-r3-svc-");
  try {
    const piFile = join(dir, "pi-r3.jsonl");
    writeJsonl(piFile, [
      { type: "session", version: 3, id: "r3-1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Hi" }] } },
      { type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "Ok" }], usage: { input: 500, cacheRead: 0, cacheWrite: 0, output: 20, totalTokens: 520 } } },
    ]);

    // 1. R3-P0-1: Archive arrives while refreshAgent awaits backfill -> MUST throw and NEVER start round 2 or write offset cache!
    let releaseRefreshBackfill!: () => void;
    let refreshBackfillCalls = 0;
    const archRefreshPaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({ agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "r3-1", nativeHandle: piFile } } }),
          timeline: {
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
            refetch: async () => {
              refreshBackfillCalls += 1;
              if (refreshBackfillCalls === 1) {
                await new Promise<void>((r) => {
                  releaseRefreshBackfill = r;
                });
              }
              return {
                agentId,
                epoch: "e1",
                hasOlder: false,
                entries: [
                  { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "Hi" } },
                  { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:02.000Z", seqStart: 2, seqEnd: 2, item: { type: "assistant_message", messageId: "a1", text: "Ok" } },
                ],
                agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "r3-1", nativeHandle: piFile } },
              };
            },
          },
        }),
      },
    } as unknown as PaseoApi;

    const svcArchRef = new SessionStatsService({ dbPath: join(dir, "r3-archref.sqlite"), paseo: archRefreshPaseo });
    try {
      const refPromise = svcArchRef.refreshAgent("ref-arch", archRefreshPaseo);
      await new Promise((r) => setTimeout(r, 15));
      svcArchRef.onHookAgentArchived({ id: "ref-arch", provider: "pi" }, archRefreshPaseo);
      releaseRefreshBackfill();
      await assert.rejects(refPromise, /归档/);
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(refreshBackfillCalls, 1, "R3-P0-1: refreshAgent must NOT enter round 2 after archive");
      assert.equal(svcArchRef.store.loadOffsetCache("ref-arch"), null, "R3-P0-1: archived refreshAgent must NOT write offset cache");
    } finally {
      await svcArchRef.stop();
    }

    // 2. R3-P1-1: Concurrent same-generation enrichment -> slow older inspect enricher settling AFTER newer refresh MUST NOT overwrite newer result!
    let releaseSlowFirst!: () => void;
    let enrichAttempt = 0;
    const baseEnr = new LocalSessionEnricher({ homeDir: dir });
    const raceEnr = new LocalSessionEnricher({ homeDir: dir });
    raceEnr.enrich = async (inp) => {
      const idx = ++enrichAttempt;
      if (idx === 1) {
        // Stale older result (degraded) settles AFTER newer attempt #2 (local)!
        await new Promise<void>((r) => {
          releaseSlowFirst = r;
        });
        return {
          ...(await baseEnr.enrich({ ...inp, config: { ...inp.config, enableLocalEnrichment: false } })),
          status: { mode: "degraded", provider: "pi", label: "已降级 · SDK", detail: "stale-older-read", fileLabel: null, lastSyncedAt: 1000 },
        };
      }
      return baseEnr.enrich(inp);
    };
    const racePaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({ agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "r3-1", nativeHandle: piFile } } }),
          timeline: {
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
            refetch: async () => ({
              agentId,
              epoch: "e1",
              hasOlder: false,
              entries: [
                { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "Hi" } },
                { provider: "pi", turnId: "t1", timestamp: "2026-12-26T00:00:02.000Z", seqStart: 2, seqEnd: 2, item: { type: "assistant_message", messageId: "a1", text: "Ok" } },
              ],
              agent: { id: agentId, provider: "pi", status: "idle", persistence: { provider: "pi", sessionId: "r3-1", nativeHandle: piFile } },
            }),
          },
        }),
      },
    } as unknown as PaseoApi;

    const svcRace = new SessionStatsService({ dbPath: join(dir, "r3-race.sqlite"), paseo: racePaseo, localEnricher: raceEnr });
    try {
      const slowInspect = svcRace.inspectSession("race-1", undefined, racePaseo);
      await new Promise((r) => setTimeout(r, 20));
      // Newer refresh runs while slowInspect enricher #1 is pending, and finishes FIRST with `local`!
      const refreshedSnap = await svcRace.refreshAgent("race-1", racePaseo);
      assert.equal(refreshedSnap.enrichment?.mode, "local");
      // Now release stale older enricher #1 -> MUST NOT downgrade watcher or overwrite cache!
      releaseSlowFirst();
      const slowInspRes = await slowInspect;
      assert.equal(slowInspRes.mode, "full");
      assert.equal(slowInspRes.enrichment?.mode, "local", "R3-P1-1: superseded older inspect must retry and observe newer local enrichment");
      assert.equal(svcRace.getSnapshot("race-1").enrichment?.mode, "local", "R3-P1-1: stale enricher must NOT overwrite newer watcher state");
    } finally {
      await svcRace.stop();
    }

    // 3. R3-P1-2: Agy `transcript_full.jsonl` updated while compact `transcript.jsonl` & SDK seq unchanged ->
    // `refreshAgent` + `inspectSession` MUST produce a NEW `snapshotToken`, rejecting old token and serving new body!
    const agyCid = "33333333-4444-4555-8666-777777777777";
    const logs = join(dir, "brain", agyCid, ".system_generated", "logs");
    mkdirSync(logs, { recursive: true });
    writeJsonl(join(logs, "transcript.jsonl"), [
      { step_index: 0, type: "USER_INPUT", content: "q", created_at: "2026-12-26T00:00:01.000Z" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-26T00:00:02.000Z", input_tokens: 800, cache_read_tokens: 0, output_tokens: 40, content: "short preview" },
    ]);
    writeJsonl(join(logs, "transcript_full.jsonl"), [
      { step_index: 1, type: "PLANNER_RESPONSE", content: "FULL_BODY_VERSION_ONE_ABCDE" },
    ]);
    const agyFullPaseo = {
      agents: {
        ref: (agentId: string) => ({
          refresh: async () => ({ agent: { id: agentId, provider: "antigravity", status: "idle", persistence: { provider: "antigravity", sessionId: agyCid } } }),
          timeline: {
            subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
            refetch: async () => ({
              agentId,
              epoch: "e1",
              hasOlder: false,
              entries: [
                { provider: "antigravity", turnId: "t1", timestamp: "2026-12-26T00:00:01.000Z", seqStart: 1, seqEnd: 1, item: { type: "user_message", messageId: "u1", text: "q" } },
                { provider: "antigravity", turnId: "t1", timestamp: "2026-12-26T00:00:02.000Z", seqStart: 2, seqEnd: 2, item: { type: "assistant_message", text: "short preview" } },
              ],
              agent: { id: agentId, provider: "antigravity", status: "idle", persistence: { provider: "antigravity", sessionId: agyCid } },
            }),
          },
        }),
      },
    } as unknown as PaseoApi;

    const svcTok = new SessionStatsService({
      dbPath: join(dir, "r3-tok.sqlite"),
      paseo: agyFullPaseo,
      localEnricher: new LocalSessionEnricher({ antigravityCandidateDirs: [dir] }),
    });
    try {
      const i1 = await svcTok.inspectSession("agy-tok", undefined, agyFullPaseo);
      assert.equal(i1.mode, "full");
      const act1 = i1.timeline.actions.find((a) => a.itemType === "assistant_message")!;
      const d1 = await svcTok.getActionDetail(
        { agentId: "agy-tok", snapshotToken: i1.snapshotToken, actionId: act1.actionId, seqStart: act1.seqStart, seqEnd: act1.seqEnd, expandFull: true },
        agyFullPaseo,
      );
      assert.equal(d1.preview.body.text, "FULL_BODY_VERSION_ONE_ABCDE");

      // Update ONLY `transcript_full.jsonl` (compact transcript & SDK seq unchanged!)
      const fullPath = join(logs, "transcript_full.jsonl");
      writeJsonl(fullPath, [
        { step_index: 1, type: "PLANNER_RESPONSE", content: "FULL_BODY_VERSION_TWO_UPDATED_LONGER_PAYLOAD" },
      ]);
      const future = new Date(Date.now() + 6000);
      utimesSync(fullPath, future, future);

      await svcTok.refreshAgent("agy-tok", agyFullPaseo);
      const i2 = await svcTok.inspectSession("agy-tok", undefined, agyFullPaseo);
      assert.equal(i2.mode, "full");
      assert.notEqual(i2.snapshotToken, i1.snapshotToken, "R3-P1-2: transcript_full change MUST advance snapshotToken so client evicts detailCache");
      await assert.rejects(
        () =>
          svcTok.getActionDetail(
            { agentId: "agy-tok", snapshotToken: i1.snapshotToken, actionId: act1.actionId, seqStart: act1.seqStart, seqEnd: act1.seqEnd, expandFull: true },
            agyFullPaseo,
          ),
        /快照已过期/,
      );
      const d2 = await svcTok.getActionDetail(
        { agentId: "agy-tok", snapshotToken: i2.snapshotToken, actionId: act1.actionId, seqStart: act1.seqStart, seqEnd: act1.seqEnd, expandFull: true },
        agyFullPaseo,
      );
      assert.equal(d2.preview.body.text, "FULL_BODY_VERSION_TWO_UPDATED_LONGER_PAYLOAD");
    } finally {
      await svcTok.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("R3-P0-2 & R3-P0-3 & R3-P1-3 & R3-P1-4: truncated tail-tool withdrawal, local lagging full round behind canonical, usage-less reasoning compaction survival, and partial cost safety", async () => {
  const dir = makeTempDir("session-stats-r3-core-");
  try {
    const enricher = new LocalSessionEnricher({ homeDir: dir, now: () => 1_700_000_000_000 });

    // 1. R3-P0-2: Truncated canonical window ends at `call-A`, while local Pi file has `call-A -> call-B` (no retired IDs!) -> MUST degrade!
    const tailToolPi = join(dir, "tail-tool.jsonl");
    writeJsonl(tailToolPi, [
      { type: "session", version: 3, id: "tt1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Run tools" }] } },
      { type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "toolCall", id: "call-A", name: "read", arguments: { path: "a.ts" } }], usage: { input: 500, cacheRead: 0, cacheWrite: 0, output: 20, totalTokens: 520 } } },
      { type: "message", id: "trA", parentId: "a1", timestamp: "2026-12-26T00:00:03.000Z", message: { role: "toolResult", toolCallId: "call-A", toolName: "read", content: [{ type: "text", text: "A" }] } },
      { type: "message", id: "a2", parentId: "trA", timestamp: "2026-12-26T00:00:04.000Z", message: { role: "assistant", content: [{ type: "toolCall", id: "call-B", name: "read", arguments: { path: "b.ts" } }], usage: { input: 900, cacheRead: 0, cacheWrite: 0, output: 30, totalTokens: 930 } } },
      { type: "message", id: "trB", parentId: "a2", timestamp: "2026-12-26T00:00:05.000Z", message: { role: "toolResult", toolCallId: "call-B", toolName: "read", content: [{ type: "text", text: "B" }] } },
    ]);
    const ttRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "tt1", nativeHandle: tailToolPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
      canonicalAnchors: {
        hasCanonicalHistory: true,
        canonicalFetched: true,
        canonicalTruncated: true,
        activeToolCallIds: new Set(["call-A"]),
        retiredToolCallIds: new Set(),
        lastActiveEntryKind: "tool",
        lastActiveToolCallId: "call-A",
        lastUserText: "Run tools",
        lastAssistantText: null,
        activeRounds: 1,
      },
    });
    assert.equal(ttRes.status.mode, "degraded", "R3-P0-2: truncated window ending at call-A must NOT revive withdrawn call-B");
    assert.equal(ttRes.sessionUsage, null);

    // 2. R3-P0-3: Complete non-truncated canonical history has 2 rounds, while local Pi JSONL cleanly ends after complete Round 1 -> MUST NOT replace SDK totals!
    const lagPi = join(dir, "lag-one-round.jsonl");
    writeJsonl(lagPi, [
      { type: "session", version: 3, id: "lag1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Round 1" }] } },
      { type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-26T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "Reply 1" }], usage: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 50, totalTokens: 1050 } } },
    ]);
    const lagRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "lag1", nativeHandle: lagPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
      canonicalAnchors: {
        hasCanonicalHistory: true,
        canonicalFetched: true,
        canonicalTruncated: false,
        activeToolCallIds: new Set(),
        retiredToolCallIds: new Set(),
        activeMessageCount: 4,
        activeAssistantMessageCount: 2,
        lastActiveEntryKind: "assistant",
        lastUserText: null, // Matches sanitized backfill anchors where text is null!
        lastAssistantText: null,
        activeRounds: 2,
      },
    });
    assert.equal(lagRes.usageComplete, false, "R3-P0-3: local file lagging behind canonical by a full round MUST NOT claim usageComplete");
    assert.equal(lagRes.sessionUsage, null);

    // 3. R3-P1-3: Reasoning on `firstKeptEntryId: "a1-kept"` WITHOUT `usage` STILL survives exact compaction!
    const noUsageReasonPi = join(dir, "no-usage-reason.jsonl");
    writeJsonl(noUsageReasonPi, [
      { type: "session", version: 3, id: "nur1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Check" }] } },
      {
        type: "message",
        id: "a1-kept",
        parentId: "u1",
        timestamp: "2026-12-26T00:00:02.000Z",
        message: {
          role: "assistant",
          // NO `usage` field on `a1-kept`!
          content: [
            { type: "thinking", thinking: "Kept reasoning without usage field" },
            { type: "toolCall", id: "c-nu", name: "read", arguments: { path: "nu.ts" } },
          ],
        },
      },
      { type: "message", id: "tr-nu", parentId: "a1-kept", timestamp: "2026-12-26T00:00:03.000Z", message: { role: "toolResult", toolCallId: "c-nu", toolName: "read", content: [{ type: "text", text: "ok" }] } },
      { type: "compaction", id: "comp-nu", parentId: "tr-nu", timestamp: "2026-12-26T00:00:04.000Z", firstKeptEntryId: "a1-kept", summary: "Keep from a1-kept", tokensBefore: 4000, fromHook: true },
    ]);
    const nurRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "nur1", nativeHandle: noUsageReasonPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
    });
    assert.equal(nurRes.apiSteps.length, 0);
    // Test BOTH canonical (localBacked=false) AND localBacked=true projection!
    for (const localBacked of [false, true]) {
      const nurInsp = buildSessionInspection({
        agentId: "nur-1",
        provider: "pi",
        epoch: "e1",
        entries: nurRes.localEntries,
        retirements: [],
        persistedTurns: [],
        liveTurn: null,
        latestUsage: null,
        calibrationFactor: 1,
        truncated: false,
        localBacked,
        enrichment: nurRes,
        now: 1_700_000_000_000,
      });
      const reasonItem = nurInsp.context.items.find((i) => i.category === "reasoning")!;
      assert.equal(
        reasonItem.estimatedCompactedAtOrder,
        null,
        `R3-P1-3 (localBacked=${localBacked}): usage-less reasoning on firstKeptEntryId MUST survive exact compaction`,
      );
    }

    // 4. R3-P1-4: Two steps with complete Tokens, ONLY step 1 has `usage.cost` -> preserve SDK totalCostUsd while keeping step 1 cost!
    const partialCostPi = join(dir, "partial-cost.jsonl");
    writeJsonl(partialCostPi, [
      { type: "session", version: 3, id: "pc1", timestamp: "2026-12-26T00:00:00.000Z", cwd: "/repo" },
      { type: "message", id: "u1", parentId: null, timestamp: "2026-12-26T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "Step 1" }] } },
      {
        type: "message",
        id: "a1",
        parentId: "u1",
        timestamp: "2026-12-26T00:00:02.000Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Reply 1" }],
          usage: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 50, totalTokens: 1050, cost: { input: 0.03, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.05, totalFromProvider: true } },
        },
      },
      { type: "message", id: "u2", parentId: "a1", timestamp: "2026-12-26T00:00:03.000Z", message: { role: "user", content: [{ type: "text", text: "Step 2" }] } },
      {
        type: "message",
        id: "a2",
        parentId: "u2",
        timestamp: "2026-12-26T00:00:04.000Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Reply 2" }],
          usage: { input: 2000, cacheRead: 0, cacheWrite: 0, output: 100, totalTokens: 2100 },
        },
      },
    ]);
    const pcRes = await enricher.enrich({
      provider: "pi",
      persistence: { provider: "pi", sessionId: "pc1", nativeHandle: partialCostPi },
      config: { enableLocalEnrichment: true, antigravityDataDir: "" },
      configConfirmed: true,
    });
    assert.equal(pcRes.usageComplete, true);
    assert.equal(pcRes.apiSteps[0]!.costUsd, 0.05, "known per-step cost still exposed");
    assert.equal(pcRes.sessionUsage?.totalCostUsd, null, "R3-P1-4: partial cost must NOT become session totalCostUsd");
    const snapKeepSdkCost = buildAgentStatsSnapshot({
      agentId: "pc-1",
      status: "ready",
      partial: false,
      warning: "",
      agentMeta: { provider: "pi", model: "claude-sonnet-4", thinkingOptionId: null, status: "idle" },
      counts: { rounds: 2, steps: 2, tools: 0, toolsCompleted: 0, toolsFailed: 0, toolsCanceled: 0, compactions: 0 },
      turns: [],
      liveTurn: null,
      latestUsage: { inputTokens: 3000, cachedInputTokens: 0, outputTokens: 150, totalCostUsd: 0.18, contextWindowUsedTokens: 2000, contextWindowMaxTokens: 200_000 },
      sessionMetrics: [],
      canonicalToolsByName: new Map(),
      enrichment: pcRes,
      updatedAt: 1000,
    });
    assert.equal(snapKeepSdkCost.usage.totalCostUsd, 0.18, "R3-P1-4: complete SDK totalCostUsd preserved when local cost is partial");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
