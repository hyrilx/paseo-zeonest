import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type {
  PluginHandlerContext,
  PluginNotificationSendInput,
  PluginNotificationSendResult,
  PluginNotifications,
  PluginServerContext,
  PluginSubscriptionContext,
} from "@getpaseo/plugin/server";
import * as rpc from "../shared/contracts";
import type { Configuration, RunEvent, RunsEvent } from "../shared/contracts";
import contribute from "../server/index";
import contributeRpc from "../server/rpc";
import { workspaceRoot } from "../server/paths";
import { buildRunNotification, Workbench } from "../server/workbench";

function fixture(t: TestContext) {
  const base = workspaceRoot(mkdtempSync(join(tmpdir(), "zeonest-build-realtime-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const bin = join(base, "bin");
  mkdirSync(bin, { recursive: true });
  const npm = join(bin, "npm");
  writeFileSync(
    npm,
    `#!${process.execPath}
const fs = require("node:fs");
const script = process.argv[3];
if (process.argv[2] === "--versions") {
  console.log(JSON.stringify({ node: process.versions.node, npm: "11.0.0" }));
} else if (script === "stream") {
  let step = 0;
  const timer = setInterval(() => {
    step++;
    process.stdout.write("chunk-" + step + "\\n");
    if (step === 2) process.stderr.write("warn-2\\n");
    if (step >= 5) {
      clearInterval(timer);
      fs.writeFileSync("out.txt", "ok");
      process.exit(0);
    }
  }, 20);
} else if (script === "burst") {
  console.log("b".repeat(110_000) + "\\nTAIL-MARKER");
} else if (script === "fail") {
  process.stderr.write("boom\\n");
  process.exit(9);
} else if (script === "hang") {
  console.log("HANG-STARTED");
  setInterval(() => {}, 100);
} else {
  fs.writeFileSync("out.txt", "ok");
  console.log("FAST-OK");
}
`,
    { mode: 0o700 },
  );
  const wsA = { id: "ws-a", root: join(base, "ws-a") };
  const wsB = { id: "ws-b", root: join(base, "ws-b") };
  for (const ws of [wsA, wsB]) {
    mkdirSync(ws.root, { recursive: true });
    writeFileSync(
      join(ws.root, "package.json"),
      JSON.stringify({
        scripts: {
          stream: "stream",
          burst: "burst",
          fail: "fail",
          hang: "hang",
          fast: "fast",
        },
      }),
    );
  }
  const env = { PATH: [bin, dirname(process.execPath)].join(delimiter), PASEO_HOME: join(base, "paseo") };
  return { base, wsA, wsB, env };
}

async function until<T>(read: () => T, predicate: (value: T) => boolean, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (predicate(value)) return value;
    await wait(20);
  }
  throw new Error("timed out waiting for realtime condition");
}

function makePaseo(workspaces: Record<string, string>) {
  return {
    workspaces: {
      ref: (id: string) => ({
        refresh: async () => (workspaces[id] ? { id, workspaceDirectory: workspaces[id] } : undefined),
      }),
    },
  } as unknown as PluginHandlerContext["paseo"];
}

function makeServerRegistry(notifications?: PluginNotifications) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const server = {
    handle(contract: { name: string }, handler: (...args: unknown[]) => unknown) {
      handlers.set(contract.name, handler);
    },
    notifications,
  } as unknown as PluginServerContext;
  return { server, handlers };
}

async function prepareConfig(w: Workbench, ws: { id: string; root: string }, name: string): Promise<Configuration> {
  const target = { adapter: "npm" as const, project: ".", name };
  const candidate = w.tools(ws, target).candidates[0];
  assert.ok(candidate);
  const cfg: Configuration = { target, tool: candidate.id, options: [], artifacts: ["out.txt"] };
  await w.verify(ws, cfg);
  return cfg;
}

function startRun(w: Workbench, ws: { id: string; root: string }, cfg: Configuration) {
  const reply = w.start(ws, cfg, w.preview(ws, cfg).fingerprint);
  assert.equal(reply.kind, "started");
  return reply.run;
}

test("subscriptions are registered synchronously in server/rpc.ts and refuse calls when disabled or stopped", async (t) => {
  const { wsA, env } = fixture(t);
  const { server, handlers } = makeServerRegistry();
  const cleanupRpc = contributeRpc(server);
  t.after(() => cleanupRpc());

  assert.ok(handlers.has(rpc.watchRuns.name), "watchRuns must be registered synchronously");
  assert.ok(handlers.has(rpc.watchRun.name), "watchRun must be registered synchronously");

  const watchRunsHandler = handlers.get(rpc.watchRuns.name)! as (
    input: { workspaceId: string },
    ctx: PluginSubscriptionContext<RunsEvent>,
  ) => Promise<void>;
  const watchRunHandler = handlers.get(rpc.watchRun.name)! as (
    input: { workspaceId: string; id: string },
    ctx: PluginSubscriptionContext<RunEvent>,
  ) => Promise<void>;

  const paseo = makePaseo({ [wsA.id]: wsA.root });
  const disabledController = new AbortController();
  await assert.rejects(
    () =>
      watchRunsHandler(
        { workspaceId: wsA.id },
        { paseo, signal: disabledController.signal, push: async () => {} },
      ),
    /未启用或已停止/u,
  );
  await assert.rejects(
    () =>
      watchRunHandler(
        { workspaceId: wsA.id, id: "00000000-0000-4000-8000-000000000001" },
        { paseo, signal: disabledController.signal, push: async () => {} },
      ),
    /未启用或已停止/u,
  );

  // Enable the feature, open a live runs subscription, then stop rpc and verify rejection + cleanup.
  const originalEnv = process.env;
  process.env = { ...env };
  const cleanupServer = (() => {
    try {
      return contribute(server);
    } finally {
      process.env = originalEnv;
    }
  })();
  t.after(async () => { await cleanupServer(); });

  const events: RunsEvent[] = [];
  const controller = new AbortController();
  const activePromise = watchRunsHandler(
    { workspaceId: wsA.id },
    {
      paseo,
      signal: controller.signal,
      push: async (event) => {
        events.push(rpc.runsEvent.parse(event));
      },
    },
  );
  await until(() => events.length, (count) => count >= 1);
  assert.deepEqual(events[0], { kind: "snapshot", runs: [] });

  cleanupRpc();
  await assert.rejects(() => activePromise, /已停止/u);

  await assert.rejects(
    () =>
      watchRunsHandler(
        { workspaceId: wsA.id },
        { paseo, signal: new AbortController().signal, push: async () => {} },
      ),
    /已停止/u,
  );
});

test("watchRuns and watchRun stream snapshots, batched incremental logs, artifacts, and clean up on terminal or abort", { skip: process.platform === "win32", timeout: 15_000 }, async (t) => {
  const { wsA, wsB, env } = fixture(t);
  const { server, handlers } = makeServerRegistry();
  const originalEnv = process.env;
  process.env = { ...env };
  const cleanupServer = (() => {
    try {
      return contribute(server);
    } finally {
      process.env = originalEnv;
    }
  })();
  const cleanupRpc = contributeRpc(server);
  t.after(async () => {
    cleanupRpc();
    await cleanupServer();
  });

  const paseo = makePaseo({ [wsA.id]: wsA.root, [wsB.id]: wsB.root });
  const toolsHandler = handlers.get(rpc.tools.name)! as (input: unknown, ctx: PluginHandlerContext) => Promise<{ candidates: Array<{ id: string }> }>;
  const verifyHandler = handlers.get(rpc.verify.name)! as (input: unknown, ctx: PluginHandlerContext) => Promise<unknown>;
  const previewHandler = handlers.get(rpc.preview.name)! as (input: unknown, ctx: PluginHandlerContext) => Promise<{ kind: string; fingerprint?: string }>;
  const startHandler = handlers.get(rpc.start.name)! as (input: unknown, ctx: PluginHandlerContext) => Promise<{ kind: string; run?: rpc.Run }>;
  const stopHandler = handlers.get(rpc.stop.name)! as (input: unknown, ctx: PluginHandlerContext) => Promise<rpc.Run>;
  const watchRunsHandler = handlers.get(rpc.watchRuns.name)! as (
    input: { workspaceId: string },
    ctx: PluginSubscriptionContext<RunsEvent>,
  ) => Promise<void>;
  const watchRunHandler = handlers.get(rpc.watchRun.name)! as (
    input: { workspaceId: string; id: string },
    ctx: PluginSubscriptionContext<RunEvent>,
  ) => Promise<void>;

  const runsEvents: RunsEvent[] = [];
  const runsAbort = new AbortController();
  const runsSub = watchRunsHandler(
    { workspaceId: wsA.id },
    {
      paseo,
      signal: runsAbort.signal,
      push: async (event) => {
        runsEvents.push(rpc.runsEvent.parse(event));
      },
    },
  );
  await until(() => runsEvents.length, (n) => n === 1);
  assert.deepEqual(runsEvents[0]?.runs, []);

  const target = { adapter: "npm" as const, project: ".", name: "stream" };
  const toolList = await toolsHandler({ workspaceId: wsA.id, target }, { paseo });
  const cfg: Configuration = { target, tool: toolList.candidates[0]!.id, options: [], artifacts: ["out.txt"] };
  await verifyHandler({ workspaceId: wsA.id, configuration: cfg }, { paseo });
  const preview = await previewHandler({ workspaceId: wsA.id, configuration: cfg }, { paseo });
  assert.equal(preview.kind, "ready");
  const started = await startHandler({ workspaceId: wsA.id, configuration: cfg, fingerprint: preview.fingerprint }, { paseo });
  assert.equal(started.kind, "started");
  const run = started.run!;

  // Cross-workspace watchRun must be refused.
  await assert.rejects(
    () =>
      watchRunHandler(
        { workspaceId: wsB.id, id: run.id },
        { paseo, signal: new AbortController().signal, push: async () => {} },
      ),
    /当前工作区没有这次运行记录/u,
  );

  // Subscribe to live run detail; wait until it finishes and auto-closes.
  const detailEvents: RunEvent[] = [];
  const detailAbort = new AbortController();
  await watchRunHandler(
    { workspaceId: wsA.id, id: run.id },
    {
      paseo,
      signal: detailAbort.signal,
      push: async (event) => {
        detailEvents.push(rpc.runEvent.parse(event));
      },
    },
  );

  assert.equal(detailEvents[0]?.kind, "snapshot");
  const appendEvents = detailEvents.filter((e): e is Extract<RunEvent, { kind: "append" }> => e.kind === "append");
  const allText = [
    ...(detailEvents[0]?.kind === "snapshot" ? detailEvents[0].rows : []),
    ...appendEvents.flatMap((e) => e.rows),
  ]
    .map((r) => r.text)
    .join("");
  assert.match(allText, /chunk-1/u);
  assert.match(allText, /warn-2/u);
  assert.match(allText, /chunk-5/u);
  const lastEvent = detailEvents.at(-1);
  assert.equal(lastEvent?.kind, "state");
  if (lastEvent?.kind === "state") {
    assert.equal(lastEvent.run.status, "success");
    assert.ok(lastEvent.artifacts.some((a) => a.path === "out.txt" && a.state === "new"));
  }

  // Runs list subscription should have received the success update automatically.
  await until(
    () => runsEvents.at(-1)?.runs.find((r) => r.id === run.id)?.status,
    (status) => status === "success",
  );

  // Subscribing to an already-terminal run pushes one snapshot and closes immediately.
  const terminalEvents: RunEvent[] = [];
  await watchRunHandler(
    { workspaceId: wsA.id, id: run.id },
    {
      paseo,
      signal: new AbortController().signal,
      push: async (event) => {
        terminalEvents.push(rpc.runEvent.parse(event));
      },
    },
  );
  assert.equal(terminalEvents.length, 1);
  assert.equal(terminalEvents[0]?.kind, "snapshot");
  if (terminalEvents[0]?.kind === "snapshot") {
    assert.equal(terminalEvents[0].run.status, "success");
    assert.match(terminalEvents[0].rows.map((r) => r.text).join(""), /chunk-5/u);
  }

  // Abort a live watchRun mid-flight and ensure it resolves cleanly without affecting the run.
  const hangCfg: Configuration = { ...cfg, target: { ...target, name: "hang" } };
  const hangPreview = await previewHandler({ workspaceId: wsA.id, configuration: hangCfg }, { paseo });
  const hangStarted = await startHandler({ workspaceId: wsA.id, configuration: hangCfg, fingerprint: hangPreview.fingerprint }, { paseo });
  const hangRun = hangStarted.run!;
  const hangAbort = new AbortController();
  const hangEvents: RunEvent[] = [];
  const hangSub = watchRunHandler(
    { workspaceId: wsA.id, id: hangRun.id },
    {
      paseo,
      signal: hangAbort.signal,
      push: async (event) => {
        hangEvents.push(rpc.runEvent.parse(event));
      },
    },
  );
  await until(
    () =>
      hangEvents
        .flatMap((e) => (e.kind === "snapshot" || e.kind === "append" ? e.rows : []))
        .map((r) => r.text)
        .join(""),
    (text) => text.includes("HANG-STARTED"),
  );
  hangAbort.abort();
  await hangSub;
  await stopHandler({ workspaceId: wsA.id, id: hangRun.id }, { paseo });
  await until(
    () => runsEvents.at(-1)?.runs.find((r) => r.id === hangRun.id)?.status,
    (status) => status === "stopped",
  );

  // Cleanly abort runs subscription.
  runsAbort.abort();
  await runsSub;
});

test("Workbench cleans up internal subscribers on finish, unsubscribe, and close, and handles burst truncation", { skip: process.platform === "win32", timeout: 15_000 }, async (t) => {
  const { base, wsA, env } = fixture(t);
  const w = new Workbench(join(base, "data"), env, { batchMs: 25 });
  t.after(() => w.close());

  const runsUpdates: rpc.Run[][] = [];
  const runsSub = w.subscribeRuns(wsA, (rows) => runsUpdates.push(rows));
  assert.equal(w.subscriberCounts().runs, 1);

  const burstCfg = await prepareConfig(w, wsA, "burst");
  const burstRun = startRun(w, wsA, burstCfg);
  const burstEvents: Array<{ kind: string; truncated?: boolean; status?: string }> = [];
  const runSub = w.subscribeRun(wsA, burstRun.id, (event) => {
    burstEvents.push(
      event.kind === "append"
        ? { kind: "append", truncated: event.truncated }
        : { kind: "state", status: event.run.status },
    );
  });
  if (!runSub.terminal) assert.equal(w.subscriberCounts().run, 1);

  await until(() => w.detail(wsA, burstRun.id, 0).run.status, (s) => s === "success");
  assert.equal(w.subscriberCounts().run, 0, "terminal run must release all run listeners");
  const late = w.subscribeRun(wsA, burstRun.id, () => {});
  assert.equal(late.terminal, true);
  assert.equal(late.initial.truncated, true, "late subscriber must see truncated flag for evicted history");
  assert.match(late.initial.rows.map((r) => r.text).join(""), /TAIL-MARKER/u);
  assert.equal(burstEvents.at(-1)?.kind, "state");
  assert.equal(burstEvents.at(-1)?.status, "success");

  runsSub.unsubscribe();
  assert.equal(w.subscriberCounts().runs, 0);

  // Close must notify and clear remaining subscribers.
  let closedNotified = false;
  w.subscribeRuns(wsA, () => {}, () => { closedNotified = true; });
  assert.equal(w.subscriberCounts().runs, 1);
  await w.close();
  assert.equal(closedNotified, true);
  assert.deepEqual(w.subscriberCounts(), { runs: 0, run: 0 });
});

test("terminal build notifications fire for success and failure with dedup keys, skip stopped runs, and tolerate send failures", { skip: process.platform === "win32", timeout: 15_000 }, async (t) => {
  const { base, wsA, env } = fixture(t);
  const sent: PluginNotificationSendInput[] = [];
  let mode: "ok" | "reject" | "throw" = "ok";
  const notifications: PluginNotifications = {
    send(input: PluginNotificationSendInput): Promise<PluginNotificationSendResult> {
      sent.push(input);
      if (mode === "throw") throw new Error("sync notification failure");
      if (mode === "reject") return Promise.reject(new Error("async notification failure"));
      return Promise.resolve({ status: "sent", notificationId: `n-${sent.length}` });
    },
  };

  const w = new Workbench(join(base, "notify-data"), env, { notifications, batchMs: 10 });
  t.after(() => w.close());

  // 1) Success notification
  const fastCfg = await prepareConfig(w, wsA, "fast");
  const fastRun = startRun(w, wsA, fastCfg);
  const fastDone = await until(() => w.detail(wsA, fastRun.id, 0).run, (r) => r.status === "success");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.key, `build-workbench:${fastRun.id}:success`);
  assert.deepEqual(sent[0]?.open, { type: "workspace", workspaceId: wsA.id });
  assert.deepEqual(sent[0]?.data, { kind: rpc.NOTIFICATION_KIND, workspaceId: wsA.id, runId: fastRun.id });
  assert.match(sent[0]!.title, /构建成功：fast/u);
  assert.match(sent[0]!.body, /#1/u);
  assert.deepEqual(sent[0], buildRunNotification(wsA.id, fastDone));

  // 2) Failed notification with async rejection must not affect run state
  mode = "reject";
  const failCfg: Configuration = { ...fastCfg, target: { ...fastCfg.target, name: "fail" } };
  const failRun = startRun(w, wsA, failCfg);
  const failDone = await until(() => w.detail(wsA, failRun.id, 0).run, (r) => r.status === "failed");
  assert.equal(failDone.result, "退出码 9");
  assert.equal(sent.length, 2);
  assert.equal(sent[1]?.key, `build-workbench:${failRun.id}:failed`);
  assert.match(sent[1]!.title, /构建失败：fail/u);

  // 3) Synchronous throw from notifications.send must not affect run state
  mode = "throw";
  const syncRun = startRun(w, wsA, fastCfg);
  const syncDone = await until(() => w.detail(wsA, syncRun.id, 0).run, (r) => r.status === "success");
  assert.equal(syncDone.status, "success");
  assert.equal(sent.length, 3);

  // 4) User-stopped run and queued-then-removed run must NOT send notifications
  mode = "ok";
  const hangCfg: Configuration = { ...fastCfg, target: { ...fastCfg.target, name: "hang" } };
  const hangRun = startRun(w, wsA, hangCfg);
  const queuedRun = startRun(w, wsA, fastCfg);
  assert.equal(queuedRun.status, "queued");
  w.stop(wsA, queuedRun.id);
  await until(() => w.detail(wsA, hangRun.id, 0), (d) => d.rows.some((row) => row.text.includes("HANG-STARTED")));
  w.stop(wsA, hangRun.id);
  await until(() => w.detail(wsA, hangRun.id, 0).run, (r) => r.status === "stopped");
  assert.equal(sent.length, 3, "stopped runs must not trigger notifications");
});
