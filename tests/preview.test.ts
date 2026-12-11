import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { projectRoot } from "../tools/features.mjs";
import {
  assertSafePreviewHome,
  buildSanitizedPaseoEnv,
  createPreviewCoordinator,
  EXIT_QUEUED_TIMEOUT,
  resolveOwnerIdentity,
} from "../tools/preview.mjs";

const PREVIEW_CLI = path.join(projectRoot, "tools", "preview.mjs");
const VALID_SHA = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";

async function tempPreviewHome(t: { after(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(path.join(tmpdir(), "zeonest-preview-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function createFakePaseo(options: {
  serverId?: string;
  listen?: string;
  localDaemon?: string;
  remote?: string;
  status?: string;
  failUpdate?: boolean;
  reportedRevision?: string;
} = {}) {
  let currentRevision = options.reportedRevision ?? "0000000000000000000000000000000000000000";
  const calls: string[][] = [];
  const execPaseo = async (args: string[], execOptions?: { env?: NodeJS.ProcessEnv }) => {
    calls.push(args);
    assert.equal(execOptions?.env?.PASEO_HOME, undefined, "PASEO_HOME must be stripped");
    assert.equal(execOptions?.env?.PASEO_HOST, undefined, "PASEO_HOST must be stripped");
    if (args[0] === "daemon" && args[1] === "status") {
      return {
        stdout: JSON.stringify({
          home: args[args.indexOf("--home") + 1],
          serverId: options.serverId ?? "srv_ac1vmF5PAK5F",
          listen: options.listen ?? "127.0.0.1:6799",
          localDaemon: options.localDaemon ?? "running",
          connectedDaemon: options.localDaemon === "stopped" ? "unreachable" : "reachable",
          daemonVersion: "0.20.0",
          pid: 1001,
          workerPid: 1002,
        }),
        stderr: "",
      };
    }
    if (args[0] === "plugin" && args[1] === "update") {
      if (options.failUpdate) {
        throw new Error("Simulated plugin update failure");
      }
      const refIndex = args.indexOf("--ref");
      if (refIndex !== -1 && args[refIndex + 1]) {
        currentRevision = options.reportedRevision ?? args[refIndex + 1]!;
      }
      return {
        stdout: JSON.stringify({ ok: true, revision: currentRevision }),
        stderr: "",
      };
    }
    if (args[0] === "plugin" && args[1] === "ls") {
      return {
        stdout: JSON.stringify([
          {
            id: "zeonest",
            enabled: true,
            status: options.status ?? "running",
            installation: {
              identity: {
                kind: "git",
                remote: options.remote ?? "file:///Users/test/paseo-zeonest",
                pluginPath: ".",
              },
              currentRevision,
            },
          },
        ]),
        stderr: "",
      };
    }
    if (args[0] === "plugin" && args[1] === "logs") {
      return { stdout: "[zeonest] ok\n", stderr: "" };
    }
    throw new Error(`Unexpected paseo command: ${args.join(" ")}`);
  };
  return { execPaseo, calls };
}

function runCli(args: string[], options: { env?: NodeJS.ProcessEnv } = {}) {
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      const child = spawn(process.execPath, [PREVIEW_CLI, ...args], {
        cwd: projectRoot,
        env: { ...process.env, ...options.env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
    },
  );
}

test("safety guardrails refuse daily ~/.paseo home and strip inherited PASEO env vars", () => {
  const fakeHome = "/Users/example";
  assert.throws(() => assertSafePreviewHome("~/.paseo", fakeHome), /daily Paseo host/i);
  assert.throws(() => assertSafePreviewHome("/Users/example/.paseo", fakeHome), /daily Paseo host/i);
  assert.throws(() => assertSafePreviewHome("/Users/example/.paseo/nested", fakeHome), /daily Paseo host/i);
  assert.equal(
    assertSafePreviewHome("~/.paseo-zeonest-preview", fakeHome),
    "/Users/example/.paseo-zeonest-preview",
  );

  const clean = buildSanitizedPaseoEnv({
    PATH: "/usr/bin",
    PASEO_HOME: "/Users/example/.paseo",
    PASEO_HOST: "127.0.0.1:6767",
    KEEP_ME: "1",
  });
  assert.equal(clean.PASEO_HOME, undefined);
  assert.equal(clean.PASEO_HOST, undefined);
  assert.equal(clean.KEEP_ME, "1");
});

test("resolveOwnerIdentity deterministically prioritizes agent/session env over worktree path", () => {
  const explicit = resolveOwnerIdentity({
    owner: "custom-owner",
    env: { PASEO_AGENT_ID: "agent-1" },
    cwd: projectRoot,
  });
  assert.equal(explicit.ownerId, "custom-owner");

  const fromAgent = resolveOwnerIdentity({
    env: { PASEO_AGENT_ID: "agent-1", PI_SESSION_ID: "pi-1" },
    cwd: projectRoot,
  });
  assert.equal(fromAgent.ownerId, "paseo-agent:agent-1");

  const fromPi = resolveOwnerIdentity({
    env: { PI_SESSION_ID: "pi-1", PASEO_WORKSPACE_ID: "wks-1" },
    cwd: projectRoot,
  });
  assert.equal(fromPi.ownerId, "pi-session:pi-1");

  const fromWorkspace = resolveOwnerIdentity({
    env: { PASEO_WORKSPACE_ID: "wks-1" },
    cwd: projectRoot,
  });
  assert.equal(fromWorkspace.ownerId, "paseo-workspace:wks-1");

  const fromWorktree = resolveOwnerIdentity({ env: {}, cwd: projectRoot });
  assert.ok(fromWorktree.ownerId.startsWith("worktree:"));
});

test("daemon identity and local git source guardrails fail fast before mutating preview host", async (t) => {
  const previewHome = await tempPreviewHome(t);

  const wrongServer = createFakePaseo({ serverId: "srv_WRONG" });
  const coordWrong = createPreviewCoordinator({ previewHome, execPaseo: wrongServer.execPaseo });
  await assert.rejects(() => coordWrong.checkDaemon(), /serverId mismatch/i);

  const offline = createFakePaseo({ localDaemon: "stopped" });
  const coordOffline = createPreviewCoordinator({ previewHome, execPaseo: offline.execPaseo });
  await assert.rejects(() => coordOffline.checkDaemon(), /not running|unreachable/i);

  const nonLocalGit = createFakePaseo({ remote: "https://github.com/example/zeonest.git" });
  const coordRemote = createPreviewCoordinator({
    previewHome,
    execPaseo: nonLocalGit.execPaseo,
    resolveGitRef: async () => VALID_SHA,
  });
  await coordRemote.acquire({ ownerId: "agent-a", checkDaemon: false });
  await assert.rejects(
    () => coordRemote.deploy({ ownerId: "agent-a", ref: VALID_SHA }),
    /local Git source/i,
  );
  await coordRemote.release({ ownerId: "agent-a" });
});

test("lease ownership enforces mutual exclusion, re-entrancy, renew, deploy guard, and force release", async (t) => {
  const previewHome = await tempPreviewHome(t);
  let clock = 1_000_000;
  const fake = createFakePaseo();
  const coord = createPreviewCoordinator({
    previewHome,
    now: () => clock,
    execPaseo: fake.execPaseo,
    resolveGitRef: async () => VALID_SHA,
  });

  const first = await coord.acquire({ ownerId: "agent-a", label: "A", ttlMs: 60_000, checkDaemon: false });
  assert.equal(first.status, "acquired");
  assert.equal(first.reentrant, false);
  assert.equal(first.lease.expiresAt, 1_060_000);

  // Re-entrant acquire by same owner refreshes lease without deadlocking.
  clock += 10_000;
  const reentrant = await coord.acquire({ ownerId: "agent-a", label: "A", ttlMs: 60_000, checkDaemon: false });
  assert.equal(reentrant.status, "acquired");
  assert.equal(reentrant.reentrant, true);
  assert.equal(reentrant.lease.expiresAt, 1_070_000);

  // Non-holder cannot deploy, renew, or release without --force.
  await assert.rejects(() => coord.deploy({ ownerId: "agent-b", ref: VALID_SHA }), /held by/i);
  await assert.rejects(() => coord.renew({ ownerId: "agent-b" }), /held by/i);
  await assert.rejects(() => coord.release({ ownerId: "agent-b" }), /held by/i);

  // Holder can deploy and lease records deployed ref.
  clock += 5_000;
  const deployed = await coord.deploy({ ownerId: "agent-a", ref: VALID_SHA, ttlMs: 60_000 });
  assert.equal(deployed.status, "deployed");
  assert.equal(deployed.ref, VALID_SHA);
  assert.equal(deployed.lease.ref, VALID_SHA);
  assert.equal(deployed.lease.expiresAt, 1_075_000);

  // Operator break-glass force release works.
  const forced = await coord.release({ ownerId: "operator", force: true, reason: "manual-recovery" });
  assert.equal(forced.status, "released");
  assert.equal(forced.released?.ownerId, "agent-a");
});

test("strict FIFO queue rotates sequentially across concurrent waiters without starvation", async (t) => {
  const previewHome = await tempPreviewHome(t);
  const coord = createPreviewCoordinator({ previewHome, pollMs: 15 });

  await coord.acquire({ ownerId: "agent-a", checkDaemon: false });

  const order: string[] = [];
  const waitB = coord
    .acquire({ ownerId: "agent-b", waitTimeoutMs: 5_000, checkDaemon: false })
    .then((res) => {
      order.push("B");
      return res;
    });

  // Wait until B is visibly queued at position 1 before C joins.
  for (let i = 0; i < 50; i += 1) {
    const st = await coord.status();
    if (st.queue.length === 1 && st.queue[0]?.ownerId === "agent-b") break;
    await new Promise((r) => setTimeout(r, 10));
  }

  const waitC = coord
    .acquire({ ownerId: "agent-c", waitTimeoutMs: 5_000, checkDaemon: false })
    .then((res) => {
      order.push("C");
      return res;
    });

  for (let i = 0; i < 50; i += 1) {
    const st = await coord.status();
    if (st.queue.length === 2) break;
    await new Promise((r) => setTimeout(r, 10));
  }

  await coord.release({ ownerId: "agent-a" });
  const resB = await waitB;
  assert.equal(resB.status, "acquired");
  assert.deepEqual(order, ["B"]);

  await coord.release({ ownerId: "agent-b" });
  const resC = await waitC;
  assert.equal(resC.status, "acquired");
  assert.deepEqual(order, ["B", "C"]);

  await coord.release({ ownerId: "agent-c" });
});

test("wait timeout preserves FIFO seat during grace window and skips abandoned head after handoff grace", async (t) => {
  const previewHome = await tempPreviewHome(t);
  let clock = 2_000_000;
  const coord = createPreviewCoordinator({
    previewHome,
    now: () => clock,
    pollMs: 10,
    graceMs: 120_000,
    handoffGraceMs: 30_000,
  });

  await coord.acquire({ ownerId: "agent-a", ttlMs: 300_000, checkDaemon: false });

  // B tries non-blocking (waitTimeoutMs=0) -> queued at position 1 in grace mode.
  const bQueued = await coord.acquire({ ownerId: "agent-b", waitTimeoutMs: 0, checkDaemon: false });
  assert.equal(bQueued.status, "queued");
  assert.equal(bQueued.exitCode, EXIT_QUEUED_TIMEOUT);
  assert.equal(bQueued.position, 1);

  // C queues behind B at position 2.
  clock += 1_000;
  const cQueued = await coord.acquire({ ownerId: "agent-c", waitTimeoutMs: 0, checkDaemon: false });
  assert.equal(cQueued.status, "queued");
  assert.equal(cQueued.position, 2);

  // A releases -> B is head in grace mode; C still cannot jump ahead during handoff window.
  clock += 1_000;
  await coord.release({ ownerId: "agent-a" });
  clock += 5_000;
  const cTooEarly = await coord.acquire({ ownerId: "agent-c", waitTimeoutMs: 0, checkDaemon: false });
  assert.equal(cTooEarly.status, "queued");
  assert.equal(cTooEarly.position, 2);

  // B comes back within 30s handoff grace and claims its preserved seat!
  clock += 5_000;
  const bClaimed = await coord.acquire({ ownerId: "agent-b", waitTimeoutMs: 0, checkDaemon: false });
  assert.equal(bClaimed.status, "acquired");

  // Now B releases while C is in grace, and D queues behind C.
  // C never comes back; after handoffGraceMs (30s), D automatically takes over!
  clock += 1_000;
  const dQueued = await coord.acquire({ ownerId: "agent-d", waitTimeoutMs: 0, checkDaemon: false });
  assert.equal(dQueued.status, "queued");
  assert.equal(dQueued.position, 2);

  await coord.release({ ownerId: "agent-b" });
  clock += 31_000;
  const dClaimed = await coord.acquire({ ownerId: "agent-d", waitTimeoutMs: 0, checkDaemon: false });
  assert.equal(dClaimed.status, "acquired");

  await coord.release({ ownerId: "agent-d" });
});

test("expired holder TTL and crashed waiting PID are automatically pruned to prevent deadlocks", async (t) => {
  const previewHome = await tempPreviewHome(t);
  let clock = 3_000_000;
  const alivePids = new Set<number>([100, 200, 300]);
  const makeCoord = (pid: number) =>
    createPreviewCoordinator({
      previewHome,
      now: () => clock,
      pid,
      isProcessAlive: (p: number) => alivePids.has(p),
      pollMs: 10,
    });

  const coordA = makeCoord(100);
  const coordB = makeCoord(200);
  const coordC = makeCoord(300);

  await coordA.acquire({ ownerId: "agent-a", ttlMs: 30_000, checkDaemon: false });

  // Simulate B actively waiting in state.json with pid 200, then crashing (SIGKILL).
  const queueDir = path.join(previewHome, "zeonest-preview-queue");
  const statePath = path.join(queueDir, "state.json");
  const rawState = JSON.parse(await readFile(statePath, "utf8"));
  rawState.queue.push({
    seq: 1,
    ownerId: "agent-b",
    label: "B",
    branch: null,
    worktree: previewHome,
    mode: "waiting",
    pid: 200,
    enqueuedAt: clock,
    lastSeenAt: clock,
    graceUntil: clock + 120_000,
    handoffDeadline: null,
  });
  rawState.nextSeq = 2;
  await writeFile(statePath, JSON.stringify(rawState, null, 2));

  // Kill B's PID and advance past A's TTL.
  alivePids.delete(200);
  clock += 31_000;

  const cAcquired = await coordC.acquire({ ownerId: "agent-c", waitTimeoutMs: 0, checkDaemon: false });
  assert.equal(cAcquired.status, "acquired");
  const status = await coordB.status();
  assert.equal(status.holder?.ownerId, "agent-c");
  assert.equal(status.queue.length, 0);

  await coordC.release({ ownerId: "agent-c" });
});

test("failed deploy during fresh acquire --deploy rolls back lease automatically", async (t) => {
  const previewHome = await tempPreviewHome(t);
  const failing = createFakePaseo({ failUpdate: true });
  const coord = createPreviewCoordinator({
    previewHome,
    execPaseo: failing.execPaseo,
    resolveGitRef: async () => VALID_SHA,
  });

  await assert.rejects(
    () => coord.acquire({ ownerId: "agent-a", deploy: true, ref: VALID_SHA }),
    /Simulated plugin update failure/,
  );

  const status = await coord.status();
  assert.equal(status.holder, null, "lease must be rolled back when initial deploy fails");
});

test("multi-process CLI run enforces strict mutual exclusion and autonomous FIFO completion", async (t) => {
  const previewHome = await tempPreviewHome(t);
  const traceFile = path.join(previewHome, "trace.log");
  const workerScript = [
    'const fs = require("node:fs");',
    'const id = process.argv[1];',
    'const trace = process.argv[2];',
    'fs.appendFileSync(trace, `START:${id}\\n`);',
    'setTimeout(() => { fs.appendFileSync(trace, `END:${id}\\n`); }, 80);',
  ].join(" ");

  const jobs = ["alpha", "beta", "gamma"].map((id) =>
    runCli([
      "run",
      "--home",
      previewHome,
      "--owner",
      `proc-${id}`,
      "--no-daemon-check",
      "--poll-ms",
      "20",
      "--wait-timeout",
      "15",
      "--",
      process.execPath,
      "-e",
      workerScript,
      id,
      traceFile,
    ]),
  );

  const results = await Promise.all(jobs);
  for (const res of results) {
    assert.equal(res.code, 0, `stderr=${res.stderr} stdout=${res.stdout}`);
  }

  const lines = (await readFile(traceFile, "utf8")).trim().split("\n");
  assert.equal(lines.length, 6);
  // Every START must be immediately followed by the matching END (zero overlap!).
  for (let i = 0; i < lines.length; i += 2) {
    const startId = lines[i]?.replace(/^START:/, "");
    const endId = lines[i + 1]?.replace(/^END:/, "");
    assert.ok(startId && startId === endId, `Overlapping critical sections detected: ${lines.join(", ")}`);
  }

  // Queue must be completely clean afterwards.
  const statusRes = await runCli(["status", "--home", previewHome, "--json"]);
  assert.equal(statusRes.code, 0);
  const parsed = JSON.parse(statusRes.stdout);
  assert.equal(parsed.holder, null);
  assert.deepEqual(parsed.queue, []);
});

test("blocking CLI acquire handles SIGTERM by preserving queue seat and exiting with code 75", async (t) => {
  const previewHome = await tempPreviewHome(t);
  const hold = await runCli([
    "acquire",
    "--home",
    previewHome,
    "--owner",
    "holder-1",
    "--no-daemon-check",
    "--json",
  ]);
  assert.equal(hold.code, 0);

  const waiter = spawn(
    process.execPath,
    [
      PREVIEW_CLI,
      "acquire",
      "--home",
      previewHome,
      "--owner",
      "waiter-1",
      "--no-daemon-check",
      "--poll-ms",
      "20",
      "--wait-timeout",
      "30",
      "--grace",
      "120",
      "--json",
    ],
    { cwd: projectRoot, stdio: ["ignore", "pipe", "pipe"] },
  );

  let waiterStdout = "";
  waiter.stdout.on("data", (chunk) => {
    waiterStdout += String(chunk);
  });

  // Wait until waiter-1 appears in queue as active waiting.
  for (let i = 0; i < 60; i += 1) {
    const st = await runCli(["status", "--home", previewHome, "--json"]);
    const parsed = JSON.parse(st.stdout);
    if (parsed.queue.some((item: { ownerId: string; mode: string }) => item.ownerId === "waiter-1" && item.mode === "waiting")) {
      break;
    }
    await new Promise((r) => setTimeout(r, 25));
  }

  waiter.kill("SIGTERM");
  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    waiter.on("close", (code, signal) => resolve({ code, signal })),
  );
  assert.equal(exit.code, EXIT_QUEUED_TIMEOUT);
  const waiterPayload = JSON.parse(waiterStdout);
  assert.equal(waiterPayload.status, "queued");
  assert.equal(waiterPayload.position, 1);

  // Confirm seat is preserved in grace mode in persisted state.
  const stAfter = JSON.parse((await runCli(["status", "--home", previewHome, "--json"])).stdout);
  assert.equal(stAfter.queue.length, 1);
  assert.equal(stAfter.queue[0].ownerId, "waiter-1");
  assert.equal(stAfter.queue[0].mode, "grace");

  await runCli(["release", "--home", previewHome, "--owner", "holder-1"]);
});

test("stale .mutex directory from dead PID is atomically reclaimed and run releases lease on non-zero child exit", async (t) => {
  const previewHome = await tempPreviewHome(t);
  const mutexDir = path.join(previewHome, "zeonest-preview-queue", ".mutex");
  await mkdir(mutexDir, { recursive: true });
  await writeFile(
    path.join(mutexDir, "owner.json"),
    JSON.stringify({ pid: 999_999, nonce: "dead-nonce", createdAt: Date.now() - 2_000 }),
  );

  const coord = createPreviewCoordinator({
    previewHome,
    isProcessAlive: (pid: number) => pid !== 999_999,
    mutexDeadPidDelayMs: 0,
  });

  const outcome = await coord.run({
    ownerId: "agent-failing-cmd",
    command: process.execPath,
    args: ["-e", "process.exit(42)"],
    checkDaemon: false,
  });
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.exitCode, 42);

  const st = await coord.status();
  assert.equal(st.holder, null, "lease must be released even when child command exits non-zero");
});

