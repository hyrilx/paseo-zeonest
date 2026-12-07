import assert from "node:assert/strict";
import test from "node:test";
import { preferencesSchema } from "../shared/settings";
import type { StepItem } from "../shared/steps";
import {
  agent,
  deferred,
  entry,
  fakeHost,
  message,
  page,
  startAgySteps,
  stepsToolItem,
} from "./fixtures/host";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const sampleSteps: StepItem[] = [
  { title: "分析需求", status: "done" },
  { title: "实现胶囊", status: "in_progress" },
  { title: "补充测试", status: "pending" },
];

const finishedSteps: StepItem[] = [
  { title: "分析需求", status: "done" },
  { title: "实现胶囊", status: "done" },
  { title: "补充测试", status: "done" },
];

test("only watches antigravity/agy agents by default, backfills latest steps, and stops paging early", async () => {
  const agyAgent = agent("agy-1", "w1", "antigravity");
  const piAgent = agent("pi-1", "w1", "pi");
  const host = fakeHost([agyAgent, piAgent]);
  const readCalls: string[] = [];

  host.setRead(async (id, options) => {
    readCalls.push(`${id}:${(options as { direction?: string }).direction}`);
    if (id === "agy-1") {
      return page([entry(stepsToolItem(sampleSteps), 10)], {
        agentId: id,
        hasOlder: true,
        startCursor: { epoch: "e", seq: 10 },
      });
    }
    return page([], { agentId: id });
  });

  const stop = startAgySteps(host.client);
  await flush();

  // Pi agent is never fetched or subscribed when providerScope === "antigravity".
  assert.deepEqual(readCalls, ["agy-1:tail"]);
  assert.equal(host.pills.length, 1);
  assert.equal(host.pills[0]!.contribution.agentId, "agy-1");
  assert.equal(host.pills[0]!.label, "任务 1/3");
  assert.deepEqual(host.pills[0]!.source().get().steps, sampleSteps);

  await stop();
  assert.equal(host.pills[0]!.removed, 1);
  assert.equal(host.directoryReleases, 1);
  assert.equal(host.unobserves, 1);
  assert.equal(host.transformers.length, 0);
  assert.equal(host.renderers[0]!.removed, 1);
});

test("does not create a pill when agent has no update_steps, and updates in place once steps arrive", async () => {
  const host = fakeHost([agent("agy-1", "w1", "antigravity")]);
  host.setRead(async (id) => page([], { agentId: id }));

  const stop = startAgySteps(host.client);
  await flush();
  assert.equal(host.pills.length, 0);

  host.emit(message({ type: "timeline", provider: "antigravity", item: stepsToolItem(sampleSteps, { status: "running" }) }, 12, "agy-1"));
  assert.equal(host.pills.length, 1);
  assert.equal(host.pills[0]!.label, "任务 1/3");
  assert.equal(host.pills[0]!.updates, 0);

  // Completed call with identical steps does not trigger redundant pill updates.
  host.emit(message({ type: "timeline", provider: "antigravity", item: stepsToolItem(sampleSteps, { status: "completed" }) }, 13, "agy-1"));
  assert.equal(host.pills.length, 1);
  assert.equal(host.pills[0]!.updates, 0);

  // Next update modifies pill in place without removing/recreating it.
  host.emit(message({ type: "timeline", provider: "antigravity", item: stepsToolItem(finishedSteps) }, 14, "agy-1"));
  assert.equal(host.pills.length, 1);
  assert.equal(host.pills[0]!.removed, 0);
  assert.equal(host.pills[0]!.updates, 1);
  assert.equal(host.pills[0]!.label, "任务 3/3");
  assert.equal(host.pills[0]!.icon, "SquareCheck");

  // Failed tool call does not overwrite valid steps.
  host.emit(message({ type: "timeline", provider: "antigravity", item: stepsToolItem([{ title: "Bad", status: "failed" }], { status: "failed" }) }, 15, "agy-1"));
  assert.equal(host.pills[0]!.label, "任务 3/3");

  // Explicit empty array clears the checklist and removes the pill.
  host.emit(message({ type: "timeline", provider: "antigravity", item: stepsToolItem([], { status: "completed" }) }, 16, "agy-1"));
  assert.equal(host.pills[0]!.removed, 1);

  await stop();
});

test("rewind retires steps from rewound range and refetches active history", async () => {
  const host = fakeHost([agent("agy-1", "w1", "antigravity")]);
  let reads = 0;
  host.setRead(async (id) => {
    reads++;
    if (reads === 1) {
      return page([entry(stepsToolItem(finishedSteps), 20)], { agentId: id });
    }
    return page([entry(stepsToolItem(sampleSteps), 10)], { agentId: id });
  });

  const stop = startAgySteps(host.client);
  await flush();
  assert.equal(host.pills[0]!.label, "任务 3/3");

  // Rewind retires [15, 25), which includes seq 20 -> must refetch.
  host.emit(message({ type: "rewind", epoch: "e", seq: 25, retireFromSeq: 15 }, undefined, "agy-1"));
  await flush();
  assert.equal(reads, 2);
  assert.equal(host.pills[0]!.label, "任务 1/3");

  await stop();
});

test("handles historical empty-array clear without falling back to older update_steps", async () => {
  const host = fakeHost([agent("agy-1", "w1", "antigravity")]);
  host.setRead(async (id) =>
    page(
      [
        entry(stepsToolItem(sampleSteps), 5),
        entry(stepsToolItem([], { status: "completed" }), 12),
      ],
      { agentId: id },
    ),
  );

  const stop = startAgySteps(host.client);
  await flush();
  assert.equal(host.pills.length, 0);

  await stop();
});

test("merges live steps buffered during history load and handles replacement/error/retry", async () => {
  const host = fakeHost([agent("agy-1", "w1", "antigravity")]);
  const firstFetch = deferred<ReturnType<typeof page>>();
  let calls = 0;
  host.setRead(async (id) => {
    calls++;
    if (calls === 1) return firstFetch.promise;
    if (calls === 2) throw new Error("network down");
    return page([entry(stepsToolItem(finishedSteps), 30)], { agentId: id });
  });

  const stop = startAgySteps(host.client);
  await flush();

  // Live step arrives while initial tail fetch is still pending.
  host.emit(message({ type: "timeline", provider: "antigravity", item: stepsToolItem(finishedSteps) }, 25, "agy-1"));
  assert.equal(host.pills.length, 1);
  assert.equal(host.pills[0]!.label, "任务 3/3");

  // Initial tail fetch resolves with older seq=10 -> buffered seq=25 wins.
  firstFetch.resolve(page([entry(stepsToolItem(sampleSteps), 10)], { agentId: "agy-1" }));
  await flush();
  assert.equal(host.pills[0]!.label, "任务 3/3");

  // Replacement triggers second fetch which throws -> pill shows sync warning, manual retry recovers.
  host.emit(message({ type: "replacement", epoch: "e2" }, undefined, "agy-1", "e2"));
  await flush();
  assert.equal(host.pills[0]!.source().get().status, "error");
  assert.equal(host.pills[0]!.label, "任务 3/3 · 异常");

  host.pills[0]!.retry();
  await flush();
  assert.equal(host.pills[0]!.source().get().status, "ready");
  assert.equal(host.pills[0]!.label, "任务 3/3");

  await stop();
});

test("preferences control hideWhenAllDone, pillStyle, providerScope, and timelineMode dynamically", async () => {
  const agyAgent = agent("agy-1", "w1", "antigravity");
  const customAgent = agent("custom-1", "w1", "custom-agy-profile");
  const host = fakeHost([agyAgent, customAgent]);

  let currentPrefs = preferencesSchema.parse({});
  host.setSettingsRead(async () => ({ status: "ready", values: currentPrefs, revision: "r1" }));
  host.setRead(async (id) => page([entry(stepsToolItem(finishedSteps), 10)], { agentId: id }));

  const stop = startAgySteps(host.client);
  await flush();

  assert.equal(host.pills.length, 1);
  assert.equal(host.pills[0]!.label, "任务 3/3");

  // Default timelineMode === "raw" does not register any timeline transformer.
  assert.equal(host.transformers.length, 0);

  // Switch preferences to compact timeline mode -> registers transformer producing plugin item.
  currentPrefs = preferencesSchema.parse({
    pillStyle: "compact",
    hideWhenAllDone: false,
    timelineMode: "compact",
    providerScope: "antigravity",
  });
  host.pills[0]!.reloadPreferences();
  await flush();

  assert.equal(host.transformers.length, 1);
  const compactResult = host.transformers[0]!.contribution.transform({
    item: stepsToolItem(sampleSteps) as never,
    phase: "complete",
  });
  assert.equal(compactResult?.items.length, 1);
  assert.equal(compactResult?.items[0]!.kind, "agy-steps-update");

  // Switch preferences: detailed pill + hideWhenAllDone + hide timeline + all providers.
  currentPrefs = preferencesSchema.parse({
    pillStyle: "progress-and-current",
    hideWhenAllDone: true,
    timelineMode: "hide",
    providerScope: "all",
  });
  host.pills[0]!.reloadPreferences();
  await flush();

  // agy-1 pill hidden because all steps are done and hideWhenAllDone is true.
  assert.equal(host.pills[0]!.removed, 1);
  // custom-1 was also fetched once providerScope became "all".
  assert.ok(host.fetches.some((item) => item.id === "custom-1"));

  // Transformer re-registered and now hides update_steps.
  assert.equal(host.transformers.length, 2);
  assert.equal(host.transformers[0]!.removed, 1);
  const hideResult = host.transformers[1]!.contribution.transform({
    item: stepsToolItem(sampleSteps) as never,
    phase: "complete",
  });
  assert.deepEqual(hideResult, { items: [] });

  // Failed tool call is never hidden even in hide mode.
  const failedResult = host.transformers[1]!.contribution.transform({
    item: stepsToolItem(sampleSteps, { status: "failed" }) as never,
    phase: "complete",
  });
  assert.equal(failedResult, undefined);

  // Switching back to "raw" removes the active transformer cleanly.
  currentPrefs = preferencesSchema.parse({
    pillStyle: "compact",
    hideWhenAllDone: false,
    timelineMode: "raw",
    providerScope: "antigravity",
  });
  host.pills[0]!.reloadPreferences();
  await flush();
  assert.equal(host.transformers[1]!.removed, 1);

  await stop();
});

test("removes pill when agent is archived or removed, and ignores late callbacks after teardown", async () => {
  const host = fakeHost([agent("agy-1", "w1", "antigravity")]);
  const pendingFetch = deferred<ReturnType<typeof page>>();
  host.setRead(() => pendingFetch.promise);

  const stop = startAgySteps(host.client);
  await flush();
  await stop();

  // Resolving history after stop must not create any pill.
  pendingFetch.resolve(page([entry(stepsToolItem(sampleSteps), 10)], { agentId: "agy-1" }));
  await flush();
  assert.equal(host.pills.length, 0);
});
