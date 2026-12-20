import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { PaseoApi, PaseoAgent, PaseoAgentTimelineEvent } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { startSessionStatsServer } from "../server/index";
import contributeRpc from "../server/rpc";
import { SessionStatsService } from "../server/service";
import {
  refreshAgentStatsRpc,
  resetAgentStatsRpc,
  watchAgentStatsSubscription,
  type AgentStatsSnapshot,
} from "../shared/contracts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => delay(15);

type FakePage = {
  requestId: string;
  agentId: string;
  agent: PaseoAgent | null;
  direction: "tail" | "before" | "after";
  projection: "canonical" | "projected";
  epoch: string;
  reset: boolean;
  staleCursor: boolean;
  gap: boolean;
  window: { minSeq: number; maxSeq: number; nextSeq: number };
  startCursor: { epoch: string; seq: number } | null;
  endCursor: { epoch: string; seq: number } | null;
  hasOlder: boolean;
  hasNewer: boolean;
  entries: Array<{
    provider: string;
    item: AgentTimelineItem;
    turnId?: string;
    timestamp: string;
    seqStart: number;
    seqEnd: number;
    sourceSeqRanges: Array<{ startSeq: number; endSeq: number }>;
    collapsed: Array<"identity" | "assistant_merge" | "reasoning_merge" | "tool_lifecycle">;
    turnMetrics?: Array<{ label: string; value: string; tone?: "default" | "ok" | "warning" | "danger" }>;
  }>;
  retirements?: Array<{ seq: number; retireFromSeq: number }>;
  error: string | null;
};

function makeEntry(
  item: AgentTimelineItem,
  seq: number,
  options: { turnId?: string; provider?: string; turnMetrics?: FakePage["entries"][number]["turnMetrics"] } = {},
): FakePage["entries"][number] {
  return {
    provider: options.provider ?? "pi",
    item,
    turnId: options.turnId,
    timestamp: "2026-12-20T00:00:00.000Z",
    seqStart: seq,
    seqEnd: seq,
    sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
    collapsed: [],
    ...(options.turnMetrics ? { turnMetrics: options.turnMetrics } : {}),
  };
}

function makePage(
  agentId: string,
  entries: FakePage["entries"] = [],
  options: Partial<FakePage> = {},
): FakePage {
  const epoch = options.epoch ?? "e1";
  const firstSeq = entries[0]?.seqStart ?? 0;
  const lastSeq = entries.at(-1)?.seqEnd ?? 0;
  return {
    requestId: "req",
    agentId,
    agent: null,
    direction: "tail",
    projection: "canonical",
    epoch,
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq: firstSeq, maxSeq: lastSeq, nextSeq: lastSeq + 1 },
    startCursor: entries.length > 0 ? { epoch, seq: firstSeq } : null,
    endCursor: entries.length > 0 ? { epoch, seq: lastSeq } : null,
    hasOlder: false,
    hasNewer: false,
    entries,
    error: null,
    ...options,
  };
}

function makeAgentSnapshot(id: string, patch: Partial<PaseoAgent> = {}): PaseoAgent {
  return {
    id,
    provider: "pi",
    cwd: "/repo",
    workspaceId: "w1",
    model: "gemini-4-neon",
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    lastUserMessageAt: null,
    status: "idle",
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Test Agent",
    labels: {},
    ...patch,
  } as PaseoAgent;
}

function createFakePaseo() {
  const handlers = new Map<string, Array<(msg: PaseoAgentTimelineEvent) => void>>();
  const readyOverrides = new Map<string, Promise<void>>();
  const released: string[] = [];
  const fetches: Array<{ agentId: string; options: unknown }> = [];
  let subscribeCount = 0;
  let readImpl: (agentId: string, options: unknown) => Promise<FakePage> = async (agentId) => makePage(agentId);

  const paseo = {
    agents: {
      ref(agentId: string) {
        return {
          id: agentId,
          timeline: {
            refetch: async (options: unknown) => {
              fetches.push({ agentId, options });
              return readImpl(agentId, options);
            },
            subscribe(handler: (msg: PaseoAgentTimelineEvent) => void) {
              subscribeCount += 1;
              const list = handlers.get(agentId) ?? [];
              list.push(handler);
              handlers.set(agentId, list);
              const ready = readyOverrides.get(agentId) ?? Promise.resolve();
              let isReleased = false;
              const release = async () => {
                if (isReleased) return;
                isReleased = true;
                released.push(agentId);
                const current = handlers.get(agentId);
                if (current) {
                  const idx = current.indexOf(handler);
                  if (idx >= 0) current.splice(idx, 1);
                }
              };
              const fn = () => {
                void release();
              };
              return Object.assign(fn, { ready, subscriptionId: `sub-${subscribeCount}`, release });
            },
          },
        };
      },
    },
  } as unknown as PaseoApi;

  return {
    paseo,
    handlers,
    readyOverrides,
    released,
    fetches,
    getSubscribeCount: () => subscribeCount,
    setRead(fn: (agentId: string, options: unknown) => Promise<FakePage>) {
      readImpl = fn;
    },
    emit(agentId: string, message: PaseoAgentTimelineEvent) {
      for (const h of [...(handlers.get(agentId) ?? [])]) h(message);
    },
  };
}

function createFakeServerContext() {
  const rpcHandlers = new Map<string, (input: unknown, ctx: unknown) => unknown>();
  const hooks = new Map<string, Array<(payload: unknown, ctx: unknown) => Promise<unknown>>>();
  const context = {
    handle(contract: { name: string }, handler: (input: unknown, ctx: unknown) => unknown) {
      rpcHandlers.set(contract.name, handler);
    },
    addHook(name: string, handler: (payload: unknown, ctx: unknown) => Promise<unknown>) {
      const list = hooks.get(name) ?? [];
      list.push(handler);
      hooks.set(name, list);
      return () => {
        const cur = hooks.get(name);
        if (cur) {
          const idx = cur.indexOf(handler);
          if (idx >= 0) cur.splice(idx, 1);
        }
      };
    },
  } as unknown as PluginServerContext;
  return { context, rpcHandlers, hooks };
}

test("server/rpc rejects business calls when disabled/stopped, never registers agent.open.before, and closes live subscriptions on stop", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-rpc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const fake = createFakePaseo();
  const server = createFakeServerContext();
  const stopRpc = contributeRpc(server.context);
  t.after(stopRpc);

  const refreshHandler = server.rpcHandlers.get(refreshAgentStatsRpc.name)!;
  const resetHandler = server.rpcHandlers.get(resetAgentStatsRpc.name)!;
  const watchHandler = server.rpcHandlers.get(watchAgentStatsSubscription.name)!;

  // Before index starts -> all must reject
  await assert.rejects(async () => refreshHandler({ agentId: "a1" }, { paseo: fake.paseo }), /未启用/);
  await assert.rejects(async () => resetHandler({ agentId: "a1" }, { paseo: fake.paseo }), /未启用/);
  await assert.rejects(
    async () =>
      watchHandler({ agentId: "a1" }, { paseo: fake.paseo, push: async () => {}, signal: new AbortController().signal }),
    /未启用/,
  );

  // Start server index
  const stopIndex = startSessionStatsServer(server.context, {
    dbPath: join(dir, "stats.sqlite"),
    paseo: fake.paseo,
    pushThrottleMs: 0,
    liveTickMs: 60_000,
  });

  // Never registers agent.open.before!
  assert.equal(server.hooks.has("agent.open.before"), false);
  assert.equal(server.hooks.has("agent.turn.before"), true);
  assert.equal(server.hooks.has("agent.turn.after"), true);

  // Active subscription receives immediate first frame and resolves cleanly when index stops
  const received: AgentStatsSnapshot[] = [];
  const ac = new AbortController();
  const subPromise = Promise.resolve(
    watchHandler(
      { agentId: "a1" },
      {
        paseo: fake.paseo,
        signal: ac.signal,
        push: async (snap: AgentStatsSnapshot) => {
          received.push(snap);
        },
      },
    ),
  );
  await flush();
  assert.ok(received.length >= 1, "must immediately push first frame on subscribe");

  await stopIndex();
  await subPromise; // Must resolve cleanly when runtime stops!

  // After stop -> rejects again
  await assert.rejects(async () => refreshHandler({ agentId: "a1" }, { paseo: fake.paseo }), /未启用/);
});

test("multi-entry subscribers share one daemon watcher with refcount release and immediate first frames", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-shared-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const fake = createFakePaseo();
  const service = new SessionStatsService({
    dbPath: join(dir, "stats.sqlite"),
    paseo: fake.paseo,
    graceMs: 40,
    pushThrottleMs: 0,
    liveTickMs: 60_000,
  });
  t.after(() => service.stop());

  const frames1: AgentStatsSnapshot[] = [];
  const frames2: AgentStatsSnapshot[] = [];
  const frames3: AgentStatsSnapshot[] = [];
  const u1 = service.subscribeAgent("a1", (s) => frames1.push(s));
  const u2 = service.subscribeAgent("a1", (s) => frames2.push(s));
  const u3 = service.subscribeAgent("a1", (s) => frames3.push(s));

  assert.equal(frames1.length, 1);
  assert.equal(frames2.length, 1);
  assert.equal(frames3.length, 1);
  assert.equal(fake.getSubscribeCount(), 1, "all 3 UI surfaces must share 1 daemon timeline subscription");

  u1();
  u2();
  await delay(60);
  assert.equal(fake.released.length, 0, "must stay alive while 3rd subscriber remains");

  u3();
  await delay(80);
  assert.deepEqual(fake.released, ["a1"], "must release after idle grace period once all subscribers detach");
});

test("agent reload (replacement) and plugin restart preserve all persisted timings, TPS, tools and store zero chat text", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-persist-"));
  const dbPath = join(dir, "stats.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let clock = 1000;
  const fake = createFakePaseo();
  const secretPrompt = "TOP_SECRET_USER_PROMPT_DO_NOT_PERSIST";
  const secretReply = "TOP_SECRET_ASSISTANT_REPLY_DO_NOT_PERSIST";
  const secretToolArg = "TOP_SECRET_TOOL_ARG_DO_NOT_PERSIST";

  fake.setRead(async (agentId) =>
    makePage(
      agentId,
      [
        makeEntry({ type: "user_message", messageId: "u1", text: secretPrompt }, 1, { turnId: "t1" }),
        makeEntry({ type: "assistant_message", text: secretReply }, 2, { turnId: "t1" }),
        makeEntry(
          { type: "tool_call", callId: "c1", name: "bash", status: "completed", error: null, detail: { type: "shell", command: secretToolArg } },
          3,
          { turnId: "t1" },
        ),
      ],
      {
        epoch: "e1",
        agent: makeAgentSnapshot(agentId, {
          lastUsage: { inputTokens: 1200, cachedInputTokens: 900, outputTokens: 200, contextWindowUsedTokens: 45_000, contextWindowMaxTokens: 200_000, totalCostUsd: 0.02 },
        }),
      },
    ),
  );

  const service1 = new SessionStatsService({
    dbPath,
    paseo: fake.paseo,
    now: () => clock,
    pushThrottleMs: 0,
    liveTickMs: 60_000,
  });

  const frames: AgentStatsSnapshot[] = [];
  const unsub = service1.subscribeAgent("a1", (s) => frames.push(s));
  await flush();

  // Observe a live turn with real timings, tool call, and streaming decode
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 10, timestamp: "2026-12-20T00:00:01Z", event: { type: "turn_started", provider: "pi", turnId: "t2" } });
  clock = 1300;
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 11, timestamp: "2026-12-20T00:00:01.3Z", event: { type: "timeline", provider: "pi", turnId: "t2", item: { type: "assistant_message", text: "a".repeat(40) } } });
  clock = 1800;
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 12, timestamp: "2026-12-20T00:00:01.8Z", event: { type: "timeline", provider: "pi", turnId: "t2", item: { type: "assistant_message", text: "b".repeat(160) } } });
  clock = 2000;
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 13, timestamp: "2026-12-20T00:00:02Z", event: { type: "timeline", provider: "pi", turnId: "t2", item: { type: "tool_call", callId: "c2", name: "edit", status: "running", error: null, detail: { type: "edit", filePath: "/secret", oldString: secretToolArg, newString: "ok" } } } });
  clock = 3200;
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 14, timestamp: "2026-12-20T00:00:03.2Z", event: { type: "timeline", provider: "pi", turnId: "t2", item: { type: "tool_call", callId: "c2", name: "edit", status: "completed", error: null, detail: { type: "edit", filePath: "/secret" } } } });
  clock = 3500;
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 15, timestamp: "2026-12-20T00:00:03.5Z", event: { type: "turn_completed", provider: "pi", turnId: "t2" } });
  await flush();

  // Now simulate AGENT RELOAD (`replacement` with brand new epoch "e2"!)
  fake.setRead(async (agentId) =>
    makePage(
      agentId,
      [
        makeEntry({ type: "user_message", messageId: "u1", text: secretPrompt }, 1, { turnId: "t1" }),
        makeEntry({ type: "assistant_message", text: secretReply }, 2, { turnId: "t1" }),
        makeEntry({ type: "user_message", messageId: "u2", text: "q2" }, 3, { turnId: "t2" }),
        makeEntry({ type: "tool_call", callId: "c2", name: "edit", status: "completed", error: null, detail: { type: "unknown", input: {}, output: {} } }, 4, { turnId: "t2" }),
      ],
      { epoch: "e2" },
    ),
  );
  fake.emit("a1", { agentId: "a1", event: { type: "replacement", epoch: "e2" } });
  await flush();

  const afterReload = frames.at(-1)!;
  assert.equal(afterReload.timeSplit.modelMs, 1300, "modelMs MUST survive agent reload");
  assert.equal(afterReload.timeSplit.toolWallMs, 1200, "toolWallMs MUST survive agent reload");
  assert.equal(afterReload.latency.averageTtftMs, 300, "TTFT MUST survive agent reload");
  assert.ok(afterReload.speed.averageTps !== null && Math.abs(afterReload.speed.averageTps - 80) < 1e-6, "averageTps MUST survive agent reload");
  assert.ok(afterReload.toolBreakdown.some((tool) => tool.name === "edit" && tool.totalMs === 1200));

  unsub();
  await service1.stop();

  // Verify ZERO chat text or tool args were written to SQLite file!
  const rawDb = readFileSync(dbPath).toString("latin1");
  assert.equal(rawDb.includes(secretPrompt), false);
  assert.equal(rawDb.includes(secretReply), false);
  assert.equal(rawDb.includes(secretToolArg), false);

  // Now simulate PLUGIN RELOAD (fresh SessionStatsService on same SQLite file, before backfill even completes!)
  const pendingRead = deferred<FakePage>();
  fake.setRead(() => pendingRead.promise);
  const service2 = new SessionStatsService({ dbPath, paseo: fake.paseo, now: () => clock, pushThrottleMs: 0, liveTickMs: 60_000 });
  t.after(() => service2.stop());
  const firstFrames: AgentStatsSnapshot[] = [];
  const u2 = service2.subscribeAgent("a1", (s) => firstFrames.push(s));
  t.after(u2);

  assert.equal(firstFrames.length, 1);
  assert.equal(firstFrames[0]!.status, "ready");
  assert.equal(firstFrames[0]!.timeSplit.modelMs, 1300);
  assert.equal(firstFrames[0]!.timeSplit.toolWallMs, 1200);
  assert.equal(firstFrames[0]!.latency.averageTtftMs, 300);
});

test("cold-start session backfills rich historical metrics from Paseo native turnMetrics and agent.lastUsage", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-cold-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const fake = createFakePaseo();
  fake.setRead(async (agentId) =>
    makePage(
      agentId,
      [
        makeEntry({ type: "user_message", messageId: "u1", text: "hi" }, 1, { turnId: "t1" }),
        makeEntry({ type: "assistant_message", text: "done" }, 2, {
          turnId: "t1",
          turnMetrics: [
            { label: "Model", value: "gemini-4-neon (high)" },
            { label: "Speed", value: "95 tok/s" },
            { label: "Model time", value: "4.0s" },
            { label: "Tool time", value: "1.5s" },
            { label: "TTFT", value: "420ms" },
            { label: "Tokens", value: "8k in / 380 out" },
            { label: "Cache", value: "92%" },
            { label: "Cost", value: "$0.015" },
          ],
        }),
      ],
      {
        epoch: "e1",
        agent: makeAgentSnapshot(agentId, {
          lastUsage: { contextWindowUsedTokens: 160_000, contextWindowMaxTokens: 200_000, inputTokens: 8000, cachedInputTokens: 7360, outputTokens: 380, totalCostUsd: 0.015 },
          sessionMetrics: [{ label: "Cache (last reply)", value: "92%", tone: "ok" }],
        }),
      },
    ),
  );

  const service = new SessionStatsService({ dbPath: join(dir, "stats.sqlite"), paseo: fake.paseo, pushThrottleMs: 0, liveTickMs: 60_000 });
  t.after(() => service.stop());

  const snap = await service.refreshAgent("cold-agent");
  assert.equal(snap.status, "ready");
  assert.equal(snap.counts.rounds, 1);
  assert.equal(snap.speed.averageSource, "exact");
  assert.equal(snap.speed.averageTps, 95);
  assert.equal(snap.timeSplit.modelMs, 4000);
  assert.equal(snap.timeSplit.toolWallMs, 1500);
  assert.equal(snap.latency.averageTtftMs, 420);
  assert.equal(snap.context.percent, 80);
  assert.equal(snap.context.tone, "warning");
  assert.equal(snap.cache.hitPercent, 92);
  assert.equal(snap.cache.tone, "ok");
  assert.ok(snap.alerts.some((a) => a.id === "context-high"));
});

test("reset atomically increments generation and blocks stale in-flight refresh and late turn.after from resurrecting data", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-reset-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let clock = 5000;
  const fake = createFakePaseo();
  const service = new SessionStatsService({ dbPath: join(dir, "stats.sqlite"), paseo: fake.paseo, now: () => clock, pushThrottleMs: 0, liveTickMs: 60_000 });
  t.after(() => service.stop());

  // Seed one observed turn
  const unsub = service.subscribeAgent("a1", () => {});
  t.after(unsub);
  await flush();
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 1, timestamp: "2026-12-20T00:00:05Z", event: { type: "turn_started", provider: "pi", turnId: "old-t" } });
  clock = 6000;
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 2, timestamp: "2026-12-20T00:00:06Z", event: { type: "turn_completed", provider: "pi", turnId: "old-t" } });
  await flush();
  assert.equal(service.getSnapshot("a1").timeSplit.modelMs, 1000);

  // Client A starts a slow refresh
  const stalePage = deferred<FakePage>();
  let call = 0;
  fake.setRead(async (agentId) => (++call === 1 ? stalePage.promise : makePage(agentId, [], { epoch: "e1" })));
  const refreshPromise = service.refreshAgent("a1");
  await flush();

  // Client B triggers reset while Client A's refresh is still pending!
  const resetResult = await service.resetAgent("a1");
  assert.equal(resetResult.timeSplit.modelMs, null);
  assert.equal(resetResult.recentTurns.length, 0);

  // Stale refresh resolves late with old entry -> MUST BE IGNORED!
  stalePage.resolve(
    makePage("a1", [makeEntry({ type: "user_message", messageId: "u-stale", text: "stale" }, 1, { turnId: "old-t" })], { epoch: "e1" }),
  );
  await refreshPromise;
  await flush();

  // Late turn.after from old turn -> MUST NOT resurrect observed timings!
  service.onHookTurnAfter({ id: "a1", provider: "pi" }, "old-t", "completed", fake.paseo);
  await flush();

  const finalSnap = service.getSnapshot("a1");
  assert.equal(finalSnap.timeSplit.modelMs, null);
  assert.equal(finalSnap.counts.rounds, 0);
});

test("live rewind removes only half-open [retireFromSeq, seq) in same epoch and preserves newer branch turns", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-rewind-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let clock = 1000;
  const fake = createFakePaseo();
  const service = new SessionStatsService({ dbPath: join(dir, "stats.sqlite"), paseo: fake.paseo, now: () => clock, pushThrottleMs: 0, liveTickMs: 60_000 });
  t.after(() => service.stop());

  const unsub = service.subscribeAgent("a1", () => {});
  t.after(unsub);
  await flush();

  // Turn 1 at seq 10..12
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 10, timestamp: "2026-12-20T00:00:01Z", event: { type: "turn_started", provider: "pi", turnId: "t1" } });
  clock = 1500;
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 11, timestamp: "2026-12-20T00:00:01.5Z", event: { type: "timeline", provider: "pi", turnId: "t1", item: { type: "assistant_message", text: "hello" } } });
  clock = 2000;
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 12, timestamp: "2026-12-20T00:00:02Z", event: { type: "turn_completed", provider: "pi", turnId: "t1" } });

  // Turn 2 at seq 20..22 (will be rewound!)
  clock = 3000;
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 20, timestamp: "2026-12-20T00:00:03Z", event: { type: "turn_started", provider: "pi", turnId: "t2" } });
  clock = 4000;
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 21, timestamp: "2026-12-20T00:00:04Z", event: { type: "timeline", provider: "pi", turnId: "t2", item: { type: "assistant_message", text: "rewound" } } });
  clock = 5000;
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 22, timestamp: "2026-12-20T00:00:05Z", event: { type: "turn_completed", provider: "pi", turnId: "t2" } });
  await flush();
  assert.equal(service.getSnapshot("a1").timeSplit.modelMs, 3000);

  // Rewind [20, 30)
  fake.setRead(async (agentId) =>
    makePage(
      agentId,
      [
        makeEntry({ type: "user_message", messageId: "u1", text: "q1" }, 10, { turnId: "t1" }),
        makeEntry({ type: "assistant_message", text: "hello" }, 11, { turnId: "t1" }),
      ],
      { epoch: "e1", retirements: [{ retireFromSeq: 20, seq: 30 }] },
    ),
  );
  fake.emit("a1", { agentId: "a1", event: { type: "rewind", epoch: "e1", retireFromSeq: 20, seq: 30 } });
  await flush();

  const afterRewind = service.getSnapshot("a1");
  assert.equal(afterRewind.timeSplit.modelMs, 1000, "only Turn 1's 1000ms should remain after rewinding Turn 2");
  assert.equal(afterRewind.recentTurns.length, 1);
  assert.equal(afterRewind.recentTurns[0]!.turnKey, "turn:t1");
});

test("background hooks record turns with zero UI clients open and recover cleanly after timeline errors", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-hooks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let clock = 1000;
  const fake = createFakePaseo();
  const service = new SessionStatsService({
    dbPath: join(dir, "stats.sqlite"),
    paseo: fake.paseo,
    now: () => clock,
    retryMs: 30,
    pushThrottleMs: 0,
    liveTickMs: 60_000,
  });
  t.after(() => service.stop());

  // No UI client subscribed! Turn executes via server hooks + daemon timeline
  service.onHookTurnBefore({ id: "bg-1", provider: "pi" }, "bg-turn", fake.paseo);
  await flush();
  clock = 2500;
  service.onHookTurnAfter({ id: "bg-1", provider: "pi" }, "bg-turn", "completed", fake.paseo);
  await flush();

  // Later UI client subscribes and immediately gets persisted background turn!
  const snaps: AgentStatsSnapshot[] = [];
  const unsub = service.subscribeAgent("bg-1", (s) => snaps.push(s));
  t.after(unsub);
  assert.equal(snaps[0]!.timeSplit.modelMs, 1500);

  // Timeline error enters error state, preserves persisted turns, and auto-retries cleanly
  fake.setRead(async () => {
    throw new Error("offline");
  });
  fake.emit("bg-1", { agentId: "bg-1", event: { type: "error", error: "disconnect" } });
  await flush();
  assert.equal(snaps.at(-1)!.status, "error");
  assert.equal(snaps.at(-1)!.timeSplit.modelMs, 1500, "error state preserves persisted timings");

  fake.setRead(async (agentId) => makePage(agentId, [], { epoch: "e1" }));
  await delay(60);
  assert.equal(snaps.at(-1)!.status, "ready");
});

test("history backfill enforces bounded 4-way concurrency and subscribe-before-read buffers live events without double counting", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-conc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const fake = createFakePaseo();
  const gate = deferred<FakePage>();
  fake.setRead(() => gate.promise);

  const service = new SessionStatsService({ dbPath: join(dir, "stats.sqlite"), paseo: fake.paseo, pushThrottleMs: 0, liveTickMs: 60_000 });
  t.after(() => service.stop());

  const unsubs: Array<() => void> = [];
  for (let i = 0; i < 6; i += 1) {
    unsubs.push(service.subscribeAgent(`agent-${i}`, () => {}));
  }
  t.after(() => {
    for (const u of unsubs) u();
  });

  await flush();
  assert.equal(fake.fetches.length, 4, "concurrent canonical history fetches must be bounded to 4");

  // Buffer live events on agent-0 while backfill is still pending: seq 1 overlaps page, seq 3 is newer
  fake.emit("agent-0", { agentId: "agent-0", epoch: "e1", seq: 1, timestamp: "2026-12-20T00:00:00Z", event: { type: "timeline", provider: "pi", item: { type: "user_message", messageId: "u1", text: "q1" } } });
  fake.emit("agent-0", { agentId: "agent-0", epoch: "e1", seq: 3, timestamp: "2026-12-20T00:00:01Z", event: { type: "timeline", provider: "pi", item: { type: "user_message", messageId: "u2", text: "q2" } } });

  fake.setRead(async (agentId) =>
    makePage(agentId, [makeEntry({ type: "user_message", messageId: "u1", text: "q1" }, 1), makeEntry({ type: "assistant_message", text: "a1" }, 2)], { epoch: "e1" }),
  );
  gate.resolve(
    makePage("agent-0", [makeEntry({ type: "user_message", messageId: "u1", text: "q1" }, 1), makeEntry({ type: "assistant_message", text: "a1" }, 2)], { epoch: "e1" }),
  );
  await flush();

  const snap0 = service.getSnapshot("agent-0");
  assert.equal(snap0.counts.rounds, 2);
  assert.equal(snap0.counts.steps, 1);
  assert.equal(snap0.partial, false);
});

test("late turn_completed(T1) cannot close active T2, slow refresh preserves concurrent live signals, and stale activeTurn never resurrects finished turns", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-races-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let clock = 1000;
  const fake = createFakePaseo();
  fake.setRead(async (agentId) => makePage(agentId, [makeEntry({ type: "user_message", messageId: "u0", text: "init" }, 1)], { epoch: "e1" }));
  const service = new SessionStatsService({ dbPath: join(dir, "stats.sqlite"), paseo: fake.paseo, now: () => clock, pushThrottleMs: 0, liveTickMs: 60_000 });
  t.after(() => service.stop());

  const unsub = service.subscribeAgent("a1", () => {});
  t.after(unsub);
  await flush();

  // T1 starts and is closed by hook; T2 immediately starts!
  service.onHookTurnBefore({ id: "a1", provider: "claude" }, "t1", fake.paseo);
  clock = 2000;
  service.onHookTurnAfter({ id: "a1", provider: "claude" }, "t1", "completed", fake.paseo);
  clock = 2100;
  service.onHookTurnBefore({ id: "a1", provider: "claude" }, "t2", fake.paseo);
  await flush();

  // Late turn_completed for T1 arrives while T2 is active -> MUST enrich T1 ONLY and leave T2 running!
  fake.emit("a1", {
    agentId: "a1",
    epoch: "e1",
    seq: 20,
    timestamp: "2026-12-20T00:00:02Z",
    event: {
      type: "turn_completed",
      provider: "claude",
      turnId: "t1",
      usage: { inputTokens: 100, outputTokens: 80, totalCostUsd: 0.01 },
    },
  });
  await flush();
  const midSnap = service.getSnapshot("a1");
  assert.equal(midSnap.livePhase.kind, "prefill", "T2 must remain active");
  const t1Row = midSnap.recentTurns.find((r) => r.turnKey === "turn:t1");
  assert.equal(t1Row?.outputTokens, 80, "late T1 usage must enrich T1 only");

  // Finish T2, then test slow refresh on ALREADY-LOADED history + stale activeTurn snapshot!
  clock = 3000;
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 21, timestamp: "2026-12-20T00:00:03Z", event: { type: "turn_completed", provider: "claude", turnId: "t2" } });
  await flush();
  assert.equal(service.getSnapshot("a1").livePhase.kind, "idle");

  const page2Gate = deferred<FakePage>();
  let callNum = 0;
  fake.setRead(async (agentId) => {
    callNum += 1;
    if (callNum === 1) {
      // Tail page carries STALE activeTurn: t2!
      return makePage(agentId, [makeEntry({ type: "user_message", messageId: "u1", text: "q1" }, 25)], {
        epoch: "e1",
        hasOlder: true,
        startCursor: { epoch: "e1", seq: 25 },
        agent: makeAgentSnapshot(agentId, { status: "running", activeTurn: { turnId: "t2", startedAt: "2026-12-20T00:00:02Z" } }),
      });
    }
    return page2Gate.promise;
  });

  const refreshP = service.refreshAgent("a1");
  await flush();
  // Concurrent live user message (seq=30) arrives DURING slow refresh on already-loaded history!
  fake.emit("a1", { agentId: "a1", epoch: "e1", seq: 30, timestamp: "2026-12-20T00:00:04Z", event: { type: "timeline", provider: "claude", item: { type: "user_message", messageId: "u-live", text: "live" } } });
  page2Gate.resolve(makePage("a1", [makeEntry({ type: "user_message", messageId: "u0", text: "init" }, 1)], { epoch: "e1", hasOlder: false }));
  const refreshed = await refreshP;

  assert.equal(refreshed.counts.rounds, 3, "concurrent live signal during slow refresh MUST NOT be overwritten");
  assert.equal(refreshed.livePhase.kind, "idle", "stale activeTurn=t2 MUST NOT resurrect already-finished t2");
});

test("repeated cross-epoch replacements without stable IDs do not duplicate native rows, subscription_restored new epoch resets lastSeq & degrades active turn, and sync subscribe failure never hangs refreshAgent", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-epoch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const clock = 1000;
  const fake = createFakePaseo();
  // Pure historical turn with NO turnId, NO messageId, NO tool callId!
  fake.setRead(async (agentId) =>
    makePage(
      agentId,
      [
        makeEntry({ type: "user_message", text: "anon" }, 10),
        makeEntry({ type: "assistant_message", text: "reply" }, 11, { turnMetrics: [{ label: "Model time", value: "2.0s" }, { label: "Speed", value: "50 tok/s" }] }),
      ],
      { epoch: "e1" },
    ),
  );

  const service = new SessionStatsService({ dbPath: join(dir, "stats.sqlite"), paseo: fake.paseo, now: () => clock, pushThrottleMs: 0, liveTickMs: 60_000 });
  t.after(() => service.stop());

  const unsub = service.subscribeAgent("a1", () => {});
  t.after(unsub);
  await flush();
  assert.equal(service.getSnapshot("a1").timeSplit.modelMs, 2000);
  assert.equal(service.getSnapshot("a1").recentTurns.length, 1);

  // Two consecutive replacements (e2, then e3) with different seqs and no stable IDs!
  for (const [ep, baseSeq] of [["e2", 100], ["e3", 5]] as const) {
    fake.setRead(async (agentId) =>
      makePage(
        agentId,
        [
          makeEntry({ type: "user_message", text: "anon" }, baseSeq),
          makeEntry({ type: "assistant_message", text: "reply" }, baseSeq + 1, { turnMetrics: [{ label: "Model time", value: "2.0s" }, { label: "Speed", value: "50 tok/s" }] }),
        ],
        { epoch: ep },
      ),
    );
    fake.emit("a1", { agentId: "a1", event: { type: "replacement", epoch: ep } });
    await flush();
  }
  assert.equal(service.getSnapshot("a1").timeSplit.modelMs, 2000, "pure native rows must NOT duplicate across replacements");
  assert.equal(service.getSnapshot("a1").recentTurns.length, 1);

  // Active turn started at high seq=1000 in e3, then subscription_restored discovers epoch e4 -> lastSeq must reset AND turn degrades!
  fake.emit("a1", { agentId: "a1", epoch: "e3", seq: 1000, timestamp: "2026-12-20T00:00:01Z", event: { type: "turn_started", provider: "pi", turnId: "t-gap" } });
  fake.emit("a1", { agentId: "a1", epoch: "e3", seq: 1001, timestamp: "2026-12-20T00:00:01Z", event: { type: "timeline", provider: "pi", turnId: "t-gap", item: { type: "assistant_message", text: "part1" } } });
  fake.setRead(async (agentId) => makePage(agentId, [], { epoch: "e4" }));
  fake.emit("a1", { agentId: "a1", subscriptionId: "s", event: { type: "subscription_restored" } });
  await flush();

  // In new epoch e4, low seq=2 (< old 1001!) MUST be accepted instead of dropped!
  fake.emit("a1", { agentId: "a1", epoch: "e4", seq: 2, timestamp: "2026-12-20T00:00:02Z", event: { type: "timeline", provider: "pi", item: { type: "user_message", messageId: "u-e4", text: "new" } } });
  assert.equal(service.getSnapshot("a1").counts.rounds, 1, "low seq in new epoch after subscription_restored must NOT be dropped");

  // Synchronous timeline.subscribe() failure must NEVER hang refreshAgent
  const brokenPaseo = {
    agents: {
      ref() {
        return {
          timeline: {
            subscribe() {
              throw new Error("sync subscribe boom");
            },
            refetch: async () => makePage("broken"),
          },
        };
      },
    },
  } as unknown as PaseoApi;
  const service2 = new SessionStatsService({ dbPath: join(dir, "stats2.sqlite"), paseo: brokenPaseo, pushThrottleMs: 0, liveTickMs: 60_000 });
  t.after(() => service2.stop());
  const brokenSnap = await service2.refreshAgent("broken");
  assert.equal(brokenSnap.status, "error");

  // SQLite write error during resetAgent MUST propagate, preserve in-memory consistency, and allow subsequent turns!
  const failResetService = new SessionStatsService({ dbPath: join(dir, "stats3.sqlite"), paseo: fake.paseo, pushThrottleMs: 0, liveTickMs: 60_000 });
  t.after(() => failResetService.stop());
  const failResetUnsub = failResetService.subscribeAgent("a-res", () => {});
  t.after(failResetUnsub);
  await flush();
  const realReset = failResetService.store.resetAgent.bind(failResetService.store);
  failResetService.store.resetAgent = () => {
    throw new Error("SQLITE_FULL");
  };
  await assert.rejects(() => failResetService.resetAgent("a-res"), /SQLITE_FULL/);
  // Restore SQLite and verify live timeline ingestion still works cleanly on subsequent turn!
  failResetService.store.resetAgent = realReset;
  fake.emit("a-res", { agentId: "a-res", epoch: "e4", seq: 10, timestamp: "2026-12-20T00:00:05Z", event: { type: "turn_started", provider: "pi", turnId: "after-err" } });
  fake.emit("a-res", { agentId: "a-res", epoch: "e4", seq: 11, timestamp: "2026-12-20T00:00:06Z", event: { type: "turn_completed", provider: "pi", turnId: "after-err" } });
  await flush();
  assert.equal(failResetService.getSnapshot("a-res").status, "ready");
});

test("round-2 concurrency regressions: un-IDd T2 survives late T1 terminal, cumulative baseline never rewinds, initial backfill terminal blocks activeTurn resurrection, queued 5th agent buffers live signals, async ready rejection returns error, and gap cuts tool/permission state", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-r2-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let clock = 1000;
  const fake = createFakePaseo();
  const service = new SessionStatsService({ dbPath: join(dir, "stats.sqlite"), paseo: fake.paseo, now: () => clock, pushThrottleMs: 0, liveTickMs: 60_000 });
  t.after(() => service.stop());

  const u1 = service.subscribeAgent("pi-agent", () => {});
  t.after(u1);
  await flush();

  // 1) T1 closes via hook, T2 starts via turn.before(null) with NO turnId yet!
  service.onHookTurnBefore({ id: "pi-agent", provider: "pi" }, "t1", fake.paseo);
  clock = 2000;
  service.onHookTurnAfter({ id: "pi-agent", provider: "pi" }, "t1", "completed", fake.paseo);
  clock = 2100;
  service.onHookTurnBefore({ id: "pi-agent", provider: "pi" }, null, fake.paseo);
  // Late turn_completed(t1) arrives while un-ID'd T2 is active -> MUST NOT close T2!
  fake.emit("pi-agent", {
    agentId: "pi-agent",
    epoch: "e1",
    seq: 10,
    timestamp: "2026-12-20T00:00:02Z",
    event: { type: "turn_completed", provider: "pi", turnId: "t1", usage: { inputTokens: 100, outputTokens: 100 }, metrics: [{ label: "Speed", value: "70 tok/s" }] },
  });
  await flush();
  assert.equal(service.getSnapshot("pi-agent").livePhase.kind, "prefill", "un-IDd T2 MUST stay active");
  assert.equal(service.getSnapshot("pi-agent").recentTurns.find((r) => r.turnKey === "turn:t1")?.tps, 70, "serialized late enrichment must still enrich T1");

  // 2) Cumulative baseline never rewinds: complete T2 with output=200, emit late T1 with output=100, then complete T3 with output=250 -> T3 delta MUST be 50 (NOT 150!)
  clock = 3000;
  fake.emit("pi-agent", {
    agentId: "pi-agent",
    epoch: "e1",
    seq: 11,
    timestamp: "2026-12-20T00:00:03Z",
    event: { type: "turn_completed", provider: "pi", turnId: "t2", usage: { inputTokens: 200, outputTokens: 200 } },
  });
  await flush();
  // Out-of-order late T1 with output=100
  fake.emit("pi-agent", {
    agentId: "pi-agent",
    epoch: "e1",
    seq: 12,
    timestamp: "2026-12-20T00:00:03.1Z",
    event: { type: "turn_completed", provider: "pi", turnId: "t1", usage: { inputTokens: 100, outputTokens: 100 } },
  });
  await flush();
  clock = 4000;
  fake.emit("pi-agent", { agentId: "pi-agent", epoch: "e1", seq: 13, timestamp: "2026-12-20T00:00:04Z", event: { type: "turn_started", provider: "pi", turnId: "t3" } });
  clock = 5000;
  fake.emit("pi-agent", {
    agentId: "pi-agent",
    epoch: "e1",
    seq: 14,
    timestamp: "2026-12-20T00:00:05Z",
    event: { type: "turn_completed", provider: "pi", turnId: "t3", usage: { inputTokens: 300, outputTokens: 250 } },
  });
  await flush();
  assert.equal(service.getSnapshot("pi-agent").recentTurns.find((r) => r.turnKey === "turn:t3")?.outputTokens, 50);

  // 3) Initial backfill race: tail page returns activeTurn=T-race, turn_completed(T-race) arrives before page 2 resolves -> must NOT resurrect T-race!
  const p2Gate = deferred<FakePage>();
  let raceCalls = 0;
  fake.setRead(async (agentId) => {
    if (agentId !== "race-agent") return makePage(agentId);
    raceCalls += 1;
    if (raceCalls === 1) {
      return makePage(agentId, [makeEntry({ type: "user_message", messageId: "ur1", text: "q" }, 2)], {
        epoch: "e1",
        hasOlder: true,
        startCursor: { epoch: "e1", seq: 2 },
        agent: makeAgentSnapshot(agentId, { status: "running", activeTurn: { turnId: "T-race", startedAt: "2026-12-20T00:00:00Z" } }),
      });
    }
    return p2Gate.promise;
  });
  const uRace = service.subscribeAgent("race-agent", () => {});
  t.after(uRace);
  await flush();
  fake.emit("race-agent", { agentId: "race-agent", epoch: "e1", seq: 3, timestamp: "2026-12-20T00:00:05Z", event: { type: "turn_completed", provider: "pi", turnId: "T-race" } });
  p2Gate.resolve(makePage("race-agent", [makeEntry({ type: "user_message", messageId: "ur0", text: "old" }, 1)], { epoch: "e1", hasOlder: false }));
  await flush();
  assert.equal(service.getSnapshot("race-agent").livePhase.kind, "idle", "initial backfill must NOT resurrect T-race after turn_completed arrived");

  // 4) Queued 5th agent buffers live signals while waiting behind 4-read concurrency cap
  const slotGate = deferred<FakePage>();
  fake.setRead(async (agentId) => {
    if (agentId.startsWith("q-")) return slotGate.promise;
    return makePage(agentId);
  });
  const qUnsubs: Array<() => void> = [];
  for (let i = 0; i < 5; i += 1) qUnsubs.push(service.subscribeAgent(`q-${i}`, () => {}));
  t.after(() => {
    for (const u of qUnsubs) u();
  });
  await flush();
  // q-4 is the 5th agent (queued, has NOT acquired read slot yet!) -> emit live user message at seq 9
  fake.emit("q-4", { agentId: "q-4", epoch: "e1", seq: 9, timestamp: "2026-12-20T00:00:06Z", event: { type: "timeline", provider: "pi", item: { type: "user_message", messageId: "uq4", text: "queued" } } });
  fake.setRead(async (agentId) => makePage(agentId, [makeEntry({ type: "user_message", messageId: "u-base", text: "base" }, 1)], { epoch: "e1" }));
  slotGate.resolve(makePage("q-0", [], { epoch: "e1" }));
  await flush();
  assert.equal(service.getSnapshot("q-4").counts.rounds, 2, "5th queued session must retain live signals received before acquiring a read slot");

  // 5) subscription_restored discovering new epoch e2 with activeTurn mounts T-e2 cleanly AND clears pre-disconnect permission/tool timers
  fake.setRead(async (agentId) =>
    makePage(agentId, [], {
      epoch: "e1",
      agent: makeAgentSnapshot(agentId, { status: "running", activeTurn: { turnId: "t-old", startedAt: "2026-12-20T00:00:00Z" } }),
    }),
  );
  const uGap = service.subscribeAgent("gap-agent", () => {});
  t.after(uGap);
  await flush();
  fake.emit("gap-agent", { agentId: "gap-agent", epoch: "e1", seq: 1, timestamp: "2026-12-20T00:00:01Z", event: { type: "timeline", provider: "pi", turnId: "t-old", item: { type: "tool_call", callId: "tool-gap", name: "bash", status: "running", error: null, detail: { type: "unknown", input: {}, output: {} } } } });
  fake.emit("gap-agent", { agentId: "gap-agent", epoch: "e1", seq: 2, timestamp: "2026-12-20T00:00:01Z", event: { type: "permission_requested", provider: "pi", request: { id: "perm-old", provider: "pi", name: "bash", kind: "tool" } } });
  // Restore into new epoch e2 with fresh activeTurn T-e2 and empty pendingPermissions
  fake.setRead(async (agentId) =>
    makePage(agentId, [], {
      epoch: "e2",
      agent: makeAgentSnapshot(agentId, { status: "running", activeTurn: { turnId: "T-e2", startedAt: "2026-12-20T00:00:10Z" }, pendingPermissions: [] }),
    }),
  );
  fake.emit("gap-agent", { agentId: "gap-agent", subscriptionId: "s", event: { type: "subscription_restored" } });
  await flush();
  assert.equal(service.getSnapshot("gap-agent").livePhase.kind, "prefill", "new epoch activeTurn T-e2 must mount cleanly and not be stuck on stale permission");

  // 6) Async sub.ready rejection must return status="error" from refreshAgent immediately!
  fake.readyOverrides.set("async-fail", Promise.reject(new Error("ready rejected")));
  const asyncFailSnap = await service.refreshAgent("async-fail");
  assert.equal(asyncFailSnap.status, "error");
});

test("round-3 final hardening: late text cannot bind closed T1 onto un-IDd T2, reset keeps tombstones, missing-usage turn breaks baseline without active tracker, queued buffer is epoch/rewind isolated, stale permission snapshots do not overwrite live resolution, per-turn latestUsage does not regress, and backfill SQLite errors keep live subscription healthy", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-stats-r3-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let clock = 1000;
  const fake = createFakePaseo();
  const service = new SessionStatsService({ dbPath: join(dir, "stats.sqlite"), paseo: fake.paseo, now: () => clock, pushThrottleMs: 0, liveTickMs: 60_000 });
  t.after(() => service.stop());

  const u1 = service.subscribeAgent("a-r3", () => {});
  t.after(u1);
  await flush();

  // (1) Late assistant_message(T1) cannot hijack un-ID'd T2!
  service.onHookTurnBefore({ id: "a-r3", provider: "claude" }, "t1", fake.paseo);
  clock = 1500;
  service.onHookTurnAfter({ id: "a-r3", provider: "claude" }, "t1", "completed", fake.paseo);
  clock = 1600;
  service.onHookTurnBefore({ id: "a-r3", provider: "claude" }, null, fake.paseo);
  fake.emit("a-r3", { agentId: "a-r3", epoch: "e1", seq: 10, timestamp: "2026-12-20T00:00:01.6Z", event: { type: "timeline", provider: "claude", turnId: "t1", item: { type: "assistant_message", text: "late t1" } } });
  // Now T2 receives its own text + completion with id "t2" -> MUST succeed cleanly!
  clock = 1800;
  fake.emit("a-r3", { agentId: "a-r3", epoch: "e1", seq: 11, timestamp: "2026-12-20T00:00:01.8Z", event: { type: "timeline", provider: "claude", turnId: "t2", item: { type: "assistant_message", text: "real t2" } } });
  clock = 2100;
  fake.emit("a-r3", { agentId: "a-r3", epoch: "e1", seq: 12, timestamp: "2026-12-20T00:00:02.1Z", event: { type: "turn_completed", provider: "claude", turnId: "t2", usage: { inputTokens: 10, outputTokens: 20 } } });
  await flush();
  assert.equal(service.getSnapshot("a-r3").livePhase.kind, "idle");
  assert.ok(service.getSnapshot("a-r3").recentTurns.some((r) => r.turnKey === "turn:t2" && r.outputTokens === 20));

  // (2) Reset preserves bounded tombstones so pre-reset turn.after(t2) cannot close post-reset un-ID'd turn!
  await service.resetAgent("a-r3");
  clock = 3000;
  service.onHookTurnBefore({ id: "a-r3", provider: "claude" }, null, fake.paseo);
  service.onHookTurnAfter({ id: "a-r3", provider: "claude" }, "t2", "completed", fake.paseo);
  await flush();
  assert.equal(service.getSnapshot("a-r3").livePhase.kind, "prefill", "pre-reset turn.after(t2) MUST NOT close post-reset un-IDd turn");
  // Cleanly close that post-reset turn
  clock = 3200;
  service.onHookTurnAfter({ id: "a-r3", provider: "claude" }, "post-reset-1", "completed", fake.paseo);
  await flush();

  // (3) Cumulative missing-usage turn breaks continuity even when tracker is NOT active!
  const uPi = service.subscribeAgent("pi-gap", () => {});
  t.after(uPi);
  await flush();
  fake.emit("pi-gap", { agentId: "pi-gap", epoch: "e1", seq: 1, timestamp: "2026-12-20T00:00:01Z", event: { type: "turn_started", provider: "pi", turnId: "p1" } });
  fake.emit("pi-gap", { agentId: "pi-gap", epoch: "e1", seq: 2, timestamp: "2026-12-20T00:00:02Z", event: { type: "turn_completed", provider: "pi", turnId: "p1", usage: { inputTokens: 100, outputTokens: 100 } } });
  // p2 finishes WITHOUT active tracker and WITHOUT usage -> MUST break baseline!
  fake.emit("pi-gap", { agentId: "pi-gap", epoch: "e1", seq: 3, timestamp: "2026-12-20T00:00:03Z", event: { type: "turn_completed", provider: "pi", turnId: "p2" } });
  // p3 completes with cumulative output=180 -> MUST re-baseline (outputTokens = null, NOT 80!)
  fake.emit("pi-gap", { agentId: "pi-gap", epoch: "e1", seq: 4, timestamp: "2026-12-20T00:00:04Z", event: { type: "turn_started", provider: "pi", turnId: "p3" } });
  fake.emit("pi-gap", { agentId: "pi-gap", epoch: "e1", seq: 5, timestamp: "2026-12-20T00:00:05Z", event: { type: "turn_completed", provider: "pi", turnId: "p3", usage: { inputTokens: 200, outputTokens: 180 } } });
  await flush();
  assert.equal(service.getSnapshot("pi-gap").recentTurns.find((r) => r.turnKey === "turn:p3")?.outputTokens, null);

  // (4) Queued 5th agent buffer drops old-epoch signals across replacement (no countSeq pollution into e2!)
  const gate = deferred<FakePage>();
  fake.setRead(async (agentId) => (agentId.startsWith("ep-") ? gate.promise : makePage(agentId)));
  const epUnsubs: Array<() => void> = [];
  for (let i = 0; i < 5; i += 1) epUnsubs.push(service.subscribeAgent(`ep-${i}`, () => {}));
  t.after(() => {
    for (const u of epUnsubs) u();
  });
  await flush();
  // ep-4 is queued; emit e1 seq=100, then replacement -> e2!
  fake.emit("ep-4", { agentId: "ep-4", epoch: "e1", seq: 100, timestamp: "2026-12-20T00:00:01Z", event: { type: "timeline", provider: "pi", item: { type: "user_message", messageId: "old-e1", text: "old" } } });
  fake.emit("ep-4", { agentId: "ep-4", event: { type: "replacement", epoch: "e2" } });
  fake.setRead(async (agentId) => makePage(agentId, [makeEntry({ type: "user_message", messageId: "e2-1", text: "e2" }, 1)], { epoch: "e2" }));
  gate.resolve(makePage("ep-0", [], { epoch: "e1" }));
  await flush();
  // Now low seq=2 in e2 MUST be accepted (countSeq was NOT polluted to 100!)
  fake.emit("ep-4", { agentId: "ep-4", epoch: "e2", seq: 2, timestamp: "2026-12-20T00:00:02Z", event: { type: "timeline", provider: "pi", item: { type: "user_message", messageId: "e2-2", text: "e2-live" } } });
  assert.equal(service.getSnapshot("ep-4").counts.rounds, 2);

  // (5) Slow backfill with stale pendingPermissions=[P1] MUST NOT overwrite live permission_resolved(P1)!
  const permGate = deferred<FakePage>();
  let permCalls = 0;
  fake.setRead(async (agentId) => {
    if (agentId !== "perm-agent") return makePage(agentId);
    permCalls += 1;
    if (permCalls === 1) {
      return makePage(agentId, [makeEntry({ type: "user_message", messageId: "up1", text: "q" }, 2)], {
        epoch: "e1",
        hasOlder: true,
        startCursor: { epoch: "e1", seq: 2 },
        agent: makeAgentSnapshot(agentId, {
          status: "running",
          activeTurn: { turnId: "tp1", startedAt: "2026-12-20T00:00:00Z" },
          pendingPermissions: [{ id: "P1", provider: "pi", name: "bash", kind: "tool" }],
        }),
      });
    }
    return permGate.promise;
  });
  const uPerm = service.subscribeAgent("perm-agent", () => {});
  t.after(uPerm);
  await flush();
  fake.emit("perm-agent", { agentId: "perm-agent", epoch: "e1", seq: 3, timestamp: "2026-12-20T00:00:01Z", event: { type: "permission_resolved", provider: "pi", requestId: "P1", resolution: { behavior: "allow" } } });
  permGate.resolve(makePage("perm-agent", [makeEntry({ type: "user_message", messageId: "up0", text: "old" }, 1)], { epoch: "e1", hasOlder: false }));
  await flush();
  assert.notEqual(service.getSnapshot("perm-agent").livePhase.kind, "permission", "stale pendingPermissions=[P1] MUST NOT re-add resolved P1");

  // (6) Late per-turn usage from T1 MUST NOT overwrite newer T2 latestUsage!
  const uOrder = service.subscribeAgent("order-agent", () => {});
  t.after(uOrder);
  await flush();
  service.onHookTurnBefore({ id: "order-agent", provider: "claude" }, "ot1", fake.paseo);
  service.onHookTurnAfter({ id: "order-agent", provider: "claude" }, "ot1", "completed", fake.paseo);
  service.onHookTurnBefore({ id: "order-agent", provider: "claude" }, "ot2", fake.paseo);
  // Queue late ot1 enrichment, then synchronously receive ot2 completion with newer context usage!
  fake.emit("order-agent", { agentId: "order-agent", epoch: "e1", seq: 20, timestamp: "2026-12-20T00:00:01Z", event: { type: "turn_completed", provider: "claude", turnId: "ot1", usage: { inputTokens: 100, outputTokens: 10, contextWindowUsedTokens: 10_000, contextWindowMaxTokens: 200_000 } } });
  fake.emit("order-agent", { agentId: "order-agent", epoch: "e1", seq: 21, timestamp: "2026-12-20T00:00:02Z", event: { type: "turn_completed", provider: "claude", turnId: "ot2", usage: { inputTokens: 500, outputTokens: 90, contextWindowUsedTokens: 80_000, contextWindowMaxTokens: 200_000 } } });
  await flush();
  assert.equal(service.getSnapshot("order-agent").context.usedTokens, 80_000, "late T1 enrichment must not regress latestUsage from T2");

  // (7) Backfill SQLite commit failure surfaces storageError WITHOUT tearing down healthy live subscription!
  const subCountBefore = fake.getSubscribeCount();
  const realReconcile = service.store.reconcileCanonicalTurns.bind(service.store);
  service.store.reconcileCanonicalTurns = () => {
    throw new Error("SQLITE_BUSY");
  };
  fake.setRead(async (agentId) => makePage(agentId, [], { epoch: "e1" }));
  const uStore = service.subscribeAgent("store-err-agent", () => {});
  t.after(uStore);
  await flush();
  assert.equal(service.getSnapshot("store-err-agent").status, "error");
  assert.equal(fake.getSubscribeCount(), subCountBefore + 1);
  assert.equal(fake.released.includes("store-err-agent"), false, "storage error during backfill must NOT tear down healthy timeline subscription");
  service.store.reconcileCanonicalTurns = realReconcile;
  // Subsequent live turn on the SAME unbroken subscription works and clears storage error!
  fake.emit("store-err-agent", { agentId: "store-err-agent", epoch: "e1", seq: 5, timestamp: "2026-12-20T00:00:03Z", event: { type: "turn_started", provider: "pi", turnId: "ok-after-busy" } });
  fake.emit("store-err-agent", { agentId: "store-err-agent", epoch: "e1", seq: 6, timestamp: "2026-12-20T00:00:04Z", event: { type: "turn_completed", provider: "pi", turnId: "ok-after-busy" } });
  await flush();
  assert.equal(service.getSnapshot("store-err-agent").status, "ready");
});
