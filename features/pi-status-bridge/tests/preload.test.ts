import assert from "node:assert/strict";
import test from "node:test";
import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import contribute from "../server/index";
import { runtime } from "../server/runtime";
import { createBridge } from "../server/bridge";
import { createPreload, observerEnvironment } from "../server/preload";
import { MAX_SERIALIZED_BYTES, MAX_WARNINGS_PER_SESSION, WARNING_OVERFLOW_ID } from "../shared/protocol";
import { preferencesSchema } from "../shared/settings";

type TestContext = { after(fn: () => Promise<void>): void };

async function until(check: () => boolean, timeout = 6000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error("Timed out");
    await delay(20);
  }
}

async function directory(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), 'zeonest observer # "quote"-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function capture(t: TestContext, child: ChildProcessWithoutNullStreams) {
  const stdout: Buffer[] = [];
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout.push(Buffer.from(chunk));
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await closed;
  });
  return { child, closed, output: () => Buffer.concat(stdout).toString("utf8"), errors: () => stderr };
}

async function launch(t: TestContext, channel: Record<string, string> = {}, extraEnv: Record<string, string> = {}) {
  const home = await directory(t);
  const path = await createPreload(home).prepare();
  const env = observerEnvironment(path, channel, { ...extraEnv }, "--trace-warnings");
  const child = spawn(
    process.execPath,
    [new URL("./fixtures/fake-pi.mjs", import.meta.url).pathname, "--mode", "rpc", "a b"],
    { env: { ...process.env, ...env }, stdio: "pipe" },
  );
  return { ...capture(t, child), path, env };
}

const preferences = preferencesSchema.parse({});

test("generated preload observer passes Node syntax check", async (t) => {
  const home = await directory(t);
  const path = await createPreload(home).prepare();
  execFileSync(process.execPath, ["--check", path], { stdio: "pipe" });
});

test("native session hook result launches a Node observer that connects and forwards status", async (t) => {
  const home = await directory(t);
  const hooks = new Map<string, Function>();
  const server = {
    addHook: (name: string, callback: Function) => {
      hooks.set(name, callback);
      return () => {
        hooks.delete(name);
      };
    },
  } as unknown as PluginServerContext;
  const cleanup = contribute(server, createPreload(home));
  t.after(async () => {
    await cleanup();
  });
  const request: PluginSessionOpenRequest = {
    agentId: "hook-agent",
    workspaceId: "w",
    provider: "pi",
    cwd: home,
    reason: "create",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    capabilities: { tools: false, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
    tools: [],
    mcpServers: {},
    env: { NODE_OPTIONS: "--trace-warnings", KEEP: "yes" },
  };
  const result = await hooks.get("agent.open.before")!(
    { request: structuredClone(request) },
    { signal: new AbortController().signal },
  );
  const opened: PluginSessionOpenRequest = result === undefined ? request : structuredClone(result);
  assert.deepEqual(request.env, { NODE_OPTIONS: "--trace-warnings", KEEP: "yes" });
  assert.ok(opened.env.ZEONEST_PI_STATUS_PRELOAD, "The actual launch environment must include the observer");
  assert.equal(opened.env.KEEP, "yes");

  const f = capture(
    t,
    spawn(process.execPath, [new URL("./fixtures/fake-pi.mjs", import.meta.url).pathname, "--mode", "rpc"], {
      cwd: home,
      env: { ...process.env, ...opened.env },
      stdio: "pipe",
    }),
  );
  const bridge = runtime.requireActive().bridge;
  await until(() => bridge.snapshot(preferences).statuses.length === 1);
  const snapshot = bridge.snapshot(preferences);
  assert.equal(snapshot.statuses[0]!.agentId, "hook-agent");
  assert.match(snapshot.statuses[0]!.text, /^😀分析/);
  assert.deepEqual(snapshot.warnings, []);
  f.child.stdin.write("update\n");
  await until(() => bridge.snapshot(preferences).statuses[0]?.text === "Updated detail");
  f.child.stdin.write("exit\n");
  assert.equal((await f.closed).code, 7);
  assert.equal(f.errors(), "");
});

test("preload captures setStatus, setWidget, CRLF framing, same-key isolation, and independent multi-key warning recovery", async (t) => {
  const bridge = createBridge();
  t.after(() => bridge.close());
  const f = await launch(t, await bridge.open("a", "w"));
  await until(() => bridge.snapshot(preferences).statuses.length === 1);
  assert.match(bridge.snapshot(preferences).statuses[0]!.text, /^😀分析\nlong/);

  const firstLine = JSON.parse(f.output().split("\n")[0]!);
  assert.deepEqual(firstLine.args, ["--mode", "rpc", "a b"]);
  assert.equal(firstLine.tokenInherited, false);

  // setWidget with placement + same key as status ("lens") do not collide.
  f.child.stdin.write("widget\nwidget-same-key\ncrlf-status\n");
  await until(() => bridge.snapshot(preferences).statuses.length === 4);
  const snap = bridge.snapshot(preferences);
  const progressWidget = snap.statuses.find((s) => s.kind === "widget" && s.key === "progress");
  assert.equal(progressWidget?.text, "Step 1\nStep 2");
  assert.equal(progressWidget?.placement, "belowEditor");
  assert.ok(snap.statuses.some((s) => s.kind === "status" && s.key === "lens"));
  assert.ok(snap.statuses.some((s) => s.kind === "widget" && s.key === "lens" && s.text === "Widget line A\nWidget line B"));
  assert.ok(snap.statuses.some((s) => s.kind === "status" && s.key === "crlf" && s.text === "Line via CRLF"));

  // Clear widget with empty array [] and undefined.
  f.child.stdin.write("clear-widget-empty\n");
  await until(() => !bridge.snapshot(preferences).statuses.some((s) => s.kind === "widget" && s.key === "progress"));

  // Invalid widget line count and non-string items emit independent widget warnings.
  f.child.stdin.write("widget-too-many-lines\nwidget-bad-item\n");
  await until(() => bridge.snapshot(preferences).warnings.length === 2);
  assert.ok(bridge.snapshot(preferences).warnings.some((w) => w.id === "limit:widget:many"));
  assert.ok(bridge.snapshot(preferences).warnings.some((w) => w.id === "limit:widget:bad-widget"));

  // Two oversized status keys track and recover independently without overwriting or falsely clearing each other.
  f.child.stdin.write("oversized\noversized-2\n");
  await until(() => bridge.snapshot(preferences).warnings.length === 4);
  f.child.stdin.write("clear-big2\n");
  await until(() => !bridge.snapshot(preferences).warnings.some((w) => w.key === "big2"));
  assert.ok(bridge.snapshot(preferences).warnings.some((w) => w.key === "big"), "Recovering big2 must NOT clear big");
  f.child.stdin.write("clear-big\n");
  await until(() => !bridge.snapshot(preferences).warnings.some((w) => w.key === "big"));

  f.child.stdin.write("exit\n");
  assert.equal((await f.closed).code, 7);
});

test("more than 15 concurrent warnings fold into limit:overflow and self-heal when overflowed keys clear", async (t) => {
  const bridge = createBridge();
  t.after(() => bridge.close());
  const f = await launch(t, await bridge.open("a", "w"));
  await until(() => bridge.snapshot(preferences).statuses.length === 1);
  f.child.stdin.write("overflow-warnings\n");
  await until(() => bridge.snapshot(preferences).warnings.some((w) => w.id === WARNING_OVERFLOW_ID));
  const warnings = bridge.snapshot(preferences).warnings;
  assert.equal(warnings.length, MAX_WARNINGS_PER_SESSION);
  assert.ok(warnings.some((w) => w.id === WARNING_OVERFLOW_ID));

  // Clearing the overflowed keys (w16..w18) heals limit:overflow while w1..w15 remain tracked.
  f.child.stdin.write("clear-overflow-tail\n");
  await until(() => !bridge.snapshot(preferences).warnings.some((w) => w.id === WARNING_OVERFLOW_ID));
  assert.equal(bridge.snapshot(preferences).warnings.length, MAX_WARNINGS_PER_SESSION - 1);

  // Saturating all 256 overflow slots + repeating an existing overflow ID must NOT latch overflow permanently.
  f.child.stdin.write("saturate-and-repeat-overflow\n");
  await until(() => bridge.snapshot(preferences).warnings.some((w) => w.id === WARNING_OVERFLOW_ID));
  f.child.stdin.write("clear-saturated-overflow\n");
  await until(() => !bridge.snapshot(preferences).warnings.some((w) => w.id === WARNING_OVERFLOW_ID));

  f.child.stdin.write("exit\n");
  assert.equal((await f.closed).code, 7);
});

test("near-limit entries plus 15 multi-byte Chinese key warnings fold within 500,000 B wire budget, and existing-entry total overflow hides stale text", async (t) => {
  // Real HTTP wire-level capture asserting EVERY request body stays <= MAX_SERIALIZED_BYTES (500,000 B).
  const recordedPackets: Array<{ bytes: number; body: any }> = [];
  const wireServer = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const buf = Buffer.concat(chunks);
    recordedPackets.push({ bytes: buf.length, body: JSON.parse(buf.toString("utf8")) });
    res.writeHead(204).end();
  });
  await new Promise<void>((resolve) => wireServer.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    wireServer.closeAllConnections();
    await new Promise<void>((resolve) => wireServer.close(() => resolve()));
  });
  const wireAddr = wireServer.address();
  assert.ok(wireAddr && typeof wireAddr !== "string");

  const wf = await launch(t, {
    ZEONEST_PI_STATUS_URL: `http://127.0.0.1:${wireAddr.port}/snapshot`,
    ZEONEST_PI_STATUS_TOKEN: "wire-token",
  });
  await until(() => recordedPackets.some((p) => p.body.entries.length === 1));

  // Emit ~490KB of normal entries + 15 oversized 256-char Chinese keys (unfolded warnings > 20KB, would exceed 500,000 B!).
  wf.child.stdin.write("near-budget-and-multibyte-warnings\n");
  await until(() =>
    recordedPackets.some(
      (p) =>
        p.body.entries.some((e: any) => e.key === "fill-8") &&
        p.body.warnings.some((w: any) => w.id === WARNING_OVERFLOW_ID),
    ),
  );
  assert.ok(
    recordedPackets.every((p) => p.bytes <= MAX_SERIALIZED_BYTES),
    `Every wire packet must stay <= ${MAX_SERIALIZED_BYTES} bytes (max observed: ${Math.max(...recordedPackets.map((p) => p.bytes))})`,
  );
  const criticalPacket = recordedPackets.find((p) =>
    p.body.entries.some((e: any) => e.key === "fill-8") &&
    p.body.warnings.some((w: any) => w.id === WARNING_OVERFLOW_ID),
  )!;
  assert.equal(criticalPacket.body.entries.filter((e: any) => e.key.startsWith("fill-")).length, 8);
  assert.ok(criticalPacket.body.entries.some((e: any) => e.key === "lens"));

  // Updating existing "lens" to blow total byte budget MUST hide stale "lens" text (not keep old text) while fill-1..8 remain.
  wf.child.stdin.write("total-budget-overflow-existing\n");
  await until(() =>
    recordedPackets.some(
      (p) =>
        p.body.entries.some((e: any) => e.key === "fill-8") &&
        !p.body.entries.some((e: any) => e.key === "lens"),
    ),
  );
  assert.ok(recordedPackets.every((p) => p.bytes <= MAX_SERIALIZED_BYTES));
  wf.child.stdin.write("exit\n");
  assert.equal((await wf.closed).code, 7);
});

for (const command of ["large-rpc", "large-rpc-fragmented", "large-rpc-notify-fragmented"]) {
  test(`unrelated oversized RPC is transparent without a sticky bridge warning: ${command}`, async (t) => {
    const bridge = createBridge();
    t.after(() => bridge.close());
    const f = await launch(t, await bridge.open("a", "w"));
    await until(() => bridge.snapshot(preferences).statuses.length === 1);
    const original = bridge.snapshot(preferences).statuses;
    f.child.stdin.write(command + "\n");
    await until(() => f.output().includes('"type":"large-rpc-done"'));
    await delay(350);
    const frame = JSON.parse(f.output().split("\n").find((line) => line.length > 1048576)!);
    assert.equal(frame.data.text, "x".repeat(1048577), "The original RPC line must remain intact");
    assert.deepEqual(bridge.snapshot(preferences).statuses, original);
    assert.deepEqual(bridge.snapshot(preferences).warnings, []);
    assert.equal(f.errors(), "");
  });
}

for (const command of ["large-status", "large-status-fragmented"]) {
  test(`an oversized status hides stale text and recovers on a valid update: ${command}`, async (t) => {
    const bridge = createBridge();
    t.after(() => bridge.close());
    const f = await launch(t, await bridge.open("a", "w"));
    await until(() => bridge.snapshot(preferences).statuses.length === 1);
    f.child.stdin.write(command + "\n");
    await until(() => bridge.snapshot(preferences).warnings.length === 1);
    assert.equal(bridge.snapshot(preferences).statuses.length, 0, "A skipped status must not leave its old text visible");
    assert.match(bridge.snapshot(preferences).warnings[0]!.message, /Status RPC line/);
    f.child.stdin.write("update\n");
    await until(
      () =>
        bridge.snapshot(preferences).statuses[0]?.text === "Updated detail" &&
        bridge.snapshot(preferences).warnings.length === 0,
    );
  });
}

test("an oversized widget hides stale widget and recovers on clear, while late widgetKey passes through", async (t) => {
  const bridge = createBridge();
  t.after(() => bridge.close());
  const f = await launch(t, await bridge.open("a", "w"));
  await until(() => bridge.snapshot(preferences).statuses.length === 1);
  f.child.stdin.write("widget\n");
  await until(() => bridge.snapshot(preferences).statuses.some((s) => s.kind === "widget" && s.key === "progress"));

  // Late widgetKey (outside 4096-char header) passes through without guessing or false warning.
  f.child.stdin.write("large-widget-late-key\n");
  await until(() => f.output().includes('"type":"large-widget-done"'));
  await delay(300);
  assert.equal(bridge.snapshot(preferences).warnings.length, 0);
  assert.ok(bridge.snapshot(preferences).statuses.some((s) => s.kind === "widget" && s.key === "progress"));

  // Standard Pi ordering (widgetKey before widgetLines) hides stale widget and records widget warning.
  f.child.stdin.write("large-widget\n");
  await until(() => bridge.snapshot(preferences).warnings.some((w) => w.id === "limit:widget:progress"));
  assert.equal(bridge.snapshot(preferences).statuses.some((s) => s.kind === "widget" && s.key === "progress"), false);
  f.child.stdin.write("clear-widget\n");
  await until(() => bridge.snapshot(preferences).warnings.length === 0);
});

test("oversized custom RPC with its status key outside the header is passed through without guessing", async (t) => {
  const bridge = createBridge();
  t.after(() => bridge.close());
  const f = await launch(t, await bridge.open("a", "w"));
  await until(() => bridge.snapshot(preferences).statuses.length === 1);
  const original = bridge.snapshot(preferences).statuses;
  f.child.stdin.write("large-status-late-key\n");
  await until(() => f.output().includes('"type":"large-status-done"'));
  await delay(350);
  assert.deepEqual(bridge.snapshot(preferences).statuses, original);
  assert.deepEqual(bridge.snapshot(preferences).warnings, []);
});

test("an oversized get_state response or prompt response completes the observer handshake", async (t) => {
  const bridge = createBridge();
  t.after(() => bridge.close());
  const f1 = await launch(t, await bridge.open("a", "w"), { TEST_PI_LARGE_HANDSHAKE: "1" });
  await until(() => bridge.snapshot(preferences).statuses.length === 1);
  assert.deepEqual(bridge.snapshot(preferences).warnings, []);
  f1.child.stdin.write("exit\n");
  await f1.closed;

  const f2 = await launch(t, await bridge.open("b", "w"), { TEST_PI_HANDSHAKE_COMMAND: "prompt" });
  await until(() => bridge.snapshot(preferences).statuses.some((s) => s.agentId === "b"));
  f2.child.stdin.write("exit\n");
  await f2.closed;
});

test("Paseo MCP command-only probes cannot publish even when session_start emits status, widget and message_start", async (t) => {
  const bridge = createBridge();
  t.after(() => bridge.close());
  const channel = await bridge.open("a", "w");
  const probe = await launch(t, channel, {
    TEST_PI_PROBE: "1",
    TEST_PI_PROBE_MESSAGE_START: "1",
    TEST_PI_LARGE_HANDSHAKE: "1",
  });
  await until(() => probe.output().includes('"command":"get_commands"'));
  await delay(450);
  assert.equal(bridge.snapshot(preferences).statuses.length, 0);
  assert.equal(bridge.snapshot(preferences).warnings.length, 0);

  const main = await launch(t, channel);
  await until(() => bridge.snapshot(preferences).statuses.length === 1);
  probe.child.stdin.write("update\n");
  await delay(350);
  assert.match(bridge.snapshot(preferences).statuses[0]!.text, /^😀分析/);
  probe.child.stdin.write("exit\n");
  main.child.stdin.write("exit\n");
  await Promise.all([probe.closed, main.closed]);
});

test("unconfigured preload, HTTP failures, 403 stop, interrupted responses, SIGTERM, stdout fidelity, child/worker isolation, and unref exit", async (t) => {
  // Unconfigured preload is transparent.
  const plain = await launch(t);
  await until(() => plain.output().includes("long"));
  plain.child.stdin.write("exit\n");
  assert.equal((await plain.closed).code, 7);
  assert.equal(plain.errors(), "");

  // HTTP failure never corrupts stdout.
  const failHttp = await launch(t, { ZEONEST_PI_STATUS_URL: "http://127.0.0.1:1/snapshot", ZEONEST_PI_STATUS_TOKEN: "test" });
  await until(() => failHttp.errors().includes("unavailable"));
  failHttp.child.stdin.write("still works\n");
  await until(() => failHttp.output().includes("still works"));
  failHttp.child.stdin.write("exit\n");
  assert.equal((await failHttp.closed).code, 7);

  // 403 stops transport after 1 request.
  let requests = 0;
  const rejectServer = createServer((req, res) => {
    requests += 1;
    req.resume();
    res.writeHead(403).end();
  });
  await new Promise<void>((resolve) => rejectServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => rejectServer.close(() => resolve())));
  const rejectAddr = rejectServer.address();
  assert.ok(rejectAddr && typeof rejectAddr !== "string");
  const rejected = await launch(t, {
    ZEONEST_PI_STATUS_URL: `http://127.0.0.1:${rejectAddr.port}/snapshot`,
    ZEONEST_PI_STATUS_TOKEN: "expired",
  });
  await until(() => rejected.errors().includes("rejected snapshot"));
  rejected.child.stdin.write("update\n");
  await delay(500);
  assert.equal(requests, 1);
  rejected.child.stdin.write("exit\n");
  assert.equal((await rejected.closed).code, 7);

  // Interrupted HTTP response cannot crash Pi or break subsequent RPC traffic.
  const interruptedServer = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-length": "5000" });
    res.write("partial");
    setTimeout(() => res.destroy(), 15);
  });
  await new Promise<void>((resolve) => interruptedServer.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    interruptedServer.closeAllConnections();
    await new Promise<void>((resolve) => interruptedServer.close(() => resolve()));
  });
  const interruptedAddr = interruptedServer.address();
  assert.ok(interruptedAddr && typeof interruptedAddr !== "string");
  const interrupted = await launch(t, {
    ZEONEST_PI_STATUS_URL: `http://127.0.0.1:${interruptedAddr.port}/snapshot`,
    ZEONEST_PI_STATUS_TOKEN: "test",
  });
  await until(() => interrupted.errors().includes("response interrupted"));
  interrupted.child.stdin.write("normal after interrupted response\n");
  await until(() => interrupted.output().includes("normal after interrupted response"));
  interrupted.child.stdin.write("exit\n");
  assert.equal((await interrupted.closed).code, 7);

  // SIGTERM retains native signal semantics.
  const sig = await launch(t);
  await until(() => sig.output().includes("long"));
  sig.child.kill("SIGTERM");
  assert.deepEqual(await sig.closed, { code: null, signal: "SIGTERM" });

  // Children, nested Pi and workers inherit user options but zero observer credentials.
  const bridge = createBridge();
  t.after(() => bridge.close());
  const nested = await launch(t, await bridge.open("nested-agent", "w"));
  await until(() => bridge.snapshot(preferences).statuses.length === 1);
  nested.child.stdin.write("nested\n");
  await until(() => nested.output().includes('"type":"nested"'));
  const report = JSON.parse(nested.output().split("\n").find((line) => line.includes('"type":"nested"'))!);
  for (const child of [report.child, report.worker]) {
    assert.equal(child.token, false);
    assert.equal(child.preload, false);
    assert.equal(child.options, "--trace-warnings");
  }
  nested.child.stdin.write("exit\n");
  assert.equal((await nested.closed).code, 7);
});

test("preload preserves write receiver, overload arguments, callback identity, errors, backpressure, non-RPC transparency, and unref exit", async (t) => {
  const home = await directory(t);
  const path = await createPreload(home).prepare();

  // stdout.write fidelity.
  const before = join(home, "before.mjs");
  const main = join(home, "main.mjs");
  await writeFile(
    before,
    `globalThis.calls = []; globalThis.raw = process.stdout.write.bind(process.stdout);
     process.stdout.write = function (...args) {
       if (args[0] === 'throw') throw globalThis.expectedError;
       globalThis.calls.push({ receiver: this, args });
       return false;
     };`,
  );
  await writeFile(
    main,
    `import assert from 'node:assert/strict';
     const receiver = {}; const callback = () => {}; const buffer = Buffer.from('x');
     assert.equal(process.stdout.write.call(receiver, buffer, callback), false);
     assert.equal(calls[0].receiver, receiver); assert.equal(calls[0].args[0], buffer); assert.equal(calls[0].args[1], callback);
     assert.equal(process.stdout.write('abc', 'latin1', callback), false);
     assert.deepEqual(calls[1].args, ['abc', 'latin1', callback]);
     globalThis.expectedError = new Error('sentinel');
     assert.throws(() => process.stdout.write('throw'), error => error === expectedError);
     raw('ok\\n');`,
  );
  const env = observerEnvironment(
    path,
    { ZEONEST_PI_STATUS_URL: "http://127.0.0.1:1/snapshot", ZEONEST_PI_STATUS_TOKEN: "test" },
    { NODE_OPTIONS: `--import=${JSON.stringify(pathToFileURL(before).href)}` },
  );
  const f = capture(t, spawn(process.execPath, [main, "--mode=rpc"], { env: { ...process.env, ...env }, stdio: "pipe" }));
  assert.equal((await f.closed).code, 0, f.errors());
  assert.equal(f.output(), "ok\n");

  // Non-RPC process clears injected env and does not patch stdout.
  const nonRpcEnv = observerEnvironment(
    path,
    { ZEONEST_PI_STATUS_URL: "http://127.0.0.1:1/snapshot", ZEONEST_PI_STATUS_TOKEN: "test" },
    {},
    "--trace-warnings",
  );
  const nonRpc = capture(
    t,
    spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `console.log(JSON.stringify({ token: !!process.env.ZEONEST_PI_STATUS_TOKEN, options: process.env.NODE_OPTIONS, patched: process.stdout.write.toString().includes('Reflect.apply') }));`,
      ],
      { env: { ...process.env, ...nonRpcEnv }, stdio: "pipe" },
    ),
  );
  assert.equal((await nonRpc.closed).code, 0);
  assert.deepEqual(JSON.parse(nonRpc.output()), { token: false, options: "--trace-warnings", patched: false });

  // Active observer HTTP and heartbeat never keep an otherwise-finished process alive.
  const stallServer = createServer((req) => {
    req.resume();
  });
  await new Promise<void>((resolve) => stallServer.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    stallServer.closeAllConnections();
    await new Promise<void>((resolve) => stallServer.close(() => resolve()));
  });
  const stallAddr = stallServer.address();
  assert.ok(stallAddr && typeof stallAddr !== "string");
  const finishScript = join(home, "finish.mjs");
  await writeFile(
    finishScript,
    `console.log(JSON.stringify({ type: 'response', command: 'get_state', success: true })); setTimeout(() => {}, 350);`,
  );
  const stallEnv = observerEnvironment(
    path,
    { ZEONEST_PI_STATUS_URL: `http://127.0.0.1:${stallAddr.port}/snapshot`, ZEONEST_PI_STATUS_TOKEN: "test" },
    {},
  );
  const stallProc = capture(
    t,
    spawn(process.execPath, [finishScript, "--mode", "rpc"], { env: { ...process.env, ...stallEnv }, stdio: "pipe" }),
  );
  assert.equal((await stallProc.closed).code, 0);
});

// Optional local compatibility check: no package install, model request or personal Pi state.
function localPiLaunch() {
  if (process.env.ZEONEST_TEST_PI_ENTRY) return { command: process.execPath, args: [process.env.ZEONEST_TEST_PI_ENTRY] };
  try {
    const command = execFileSync("which", ["pi"], { encoding: "utf8" }).trim();
    return { command, args: [] as string[] };
  } catch {
    return undefined;
  }
}

const piLaunch = localPiLaunch();
test(
  "real installed Pi publishes both setStatus and setWidget through its stdout takeover without altering RPC",
  { skip: piLaunch ? false : "Set ZEONEST_TEST_PI_ENTRY to an installed Pi CLI JS entry", timeout: 30000 },
  async (t) => {
    const home = await directory(t);
    const path = await createPreload(home).prepare();
    const bridge = createBridge();
    t.after(() => bridge.close());
    const env = observerEnvironment(path, await bridge.open("real", "w"), {});
    const extension = new URL("./fixtures/real-pi-extension.mjs", import.meta.url).pathname;
    const f = capture(
      t,
      spawn(
        piLaunch!.command,
        [
          ...piLaunch!.args,
          "--mode",
          "rpc",
          "--no-session",
          "--no-extensions",
          "--no-skills",
          "--no-prompt-templates",
          "--no-themes",
          "--extension",
          extension,
        ],
        { cwd: home, env: { ...process.env, ...env, PI_CODING_AGENT_DIR: join(home, "pi-home") }, stdio: "pipe" },
      ),
    );
    f.child.stdin.write(JSON.stringify({ id: "state", type: "get_state" }) + "\n");
    await until(
      () =>
        bridge.snapshot(preferences).statuses.some((s) => s.kind === "status" && s.key === "startup") &&
        bridge.snapshot(preferences).statuses.some((s) => s.kind === "widget" && s.key === "startup-widget"),
      20000,
    );
    const initialSnap = bridge.snapshot(preferences);
    assert.equal(initialSnap.statuses.find((s) => s.kind === "status")?.text, "启动 😀\nFull startup detail");
    assert.equal(initialSnap.statuses.find((s) => s.kind === "widget")?.text, "Widget headline\nWidget line 2");

    f.child.stdin.write(JSON.stringify({ id: "command", type: "prompt", message: "/bridge-test-update" }) + "\n");
    await until(
      () =>
        bridge.snapshot(preferences).statuses.some((s) => s.kind === "status" && s.text === "Command detail") &&
        bridge.snapshot(preferences).statuses.some((s) => s.kind === "widget" && s.text === "Updated widget"),
    );

    f.child.stdin.write(JSON.stringify({ id: "clear", type: "prompt", message: "/bridge-test-clear" }) + "\n");
    await until(() => bridge.snapshot(preferences).statuses.length === 0);
    f.child.kill("SIGTERM");
    await f.closed;
  },
);
