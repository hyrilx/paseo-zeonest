import assert from "node:assert/strict";
import test from "node:test";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { createBridge, LEASE_MS, STARTUP_LEASE_MS } from "../server/bridge";
import { MAX_DISCOVERED_KEYS, MAX_PILL_LABEL_CHARS, MAX_PREVIEW_CHARS } from "../shared/protocol";
import {
  applyQuickHide,
  applyQuickPin,
  applyQuickUnhide,
  applyQuickUnpin,
  findOverlappingKeys,
  normalizeKeyList,
  parseManualKeyInput,
  preferences,
  preferencesSchema,
} from "../shared/settings";
import { formatRelativeTime, pillLabel, plainStatus, previewText } from "../shared/text";

export function post(
  env: Record<string, string>,
  packet: unknown,
  extra: Record<string, string> = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      env.ZEONEST_PI_STATUS_URL!,
      { method: "POST", headers: { authorization: `Bearer ${env.ZEONEST_PI_STATUS_TOKEN}`, ...extra } },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode!));
      },
    );
    req.on("error", reject);
    req.end(typeof packet === "string" ? packet : JSON.stringify(packet));
  });
}

function packet(
  entries: Array<{ kind?: "status" | "widget"; key: string; text: string; placement?: "aboveEditor" | "belowEditor" }> = [
    { kind: "status", key: "lens", text: "\u001b[32mReady\u001b[0m\nFull detail" },
  ],
  sequence = 0,
  warnings: Array<{ id: string; key: string | null; message: string }> = [],
) {
  return {
    version: 1 as const,
    sequence,
    entries: entries.map((entry) => ({ kind: entry.kind ?? ("status" as const), ...entry })),
    warnings,
  };
}

test("v4 settings defaults, v1-v3 migration, Chinese validation, quick helpers and text sanitization", () => {
  assert.deepEqual(preferencesSchema.parse({}), {
    includeWidgets: true,
    hiddenKeys: [],
    pinnedKeys: [],
    actions: [],
  });
  assert.equal(preferences.version, 4);

  const emptyKeyError = preferencesSchema.safeParse({ pinnedKeys: [""] });
  assert.equal(emptyKeyError.success, false);
  assert.match(emptyKeyError.error.issues[0]!.message, /不能为空/);

  assert.equal(preferencesSchema.safeParse({ pinnedKeys: Array(129).fill("lens") }).success, false);
  for (const command of ["oops", "/review\n/quit", "/review\0", "/review\r", ""]) {
    const res = preferencesSchema.safeParse({ actions: [{ key: "lens", command }] });
    assert.equal(res.success, false);
    assert.match(res.error.issues[0]!.message, /不能为空|单行/);
  }
  assert.equal(preferencesSchema.safeParse({ actions: [{ key: "lens", command: "/review:1 all" }] }).success, true);
  assert.equal(
    preferencesSchema.safeParse({
      actions: [
        { key: "x", command: "/a" },
        { key: "x", command: "/b" },
      ],
    }).success,
    false,
  );

  // Lossless v1/v2/v3 -> v4 migration.
  const v1 = { labelLength: 24, hiddenKeys: ["hidden"], actions: [{ key: "lens", command: "/lens" }] };
  const v3 = { hiddenKeys: ["hidden"], pinnedKeys: ["pin"], actions: [{ key: "lens", command: "/lens" }] };
  for (const version of [1, 2]) {
    assert.deepEqual(preferences.migrate!(v1, version), {
      includeWidgets: true,
      hiddenKeys: v1.hiddenKeys,
      pinnedKeys: [],
      actions: v1.actions,
    });
  }
  assert.deepEqual(preferences.migrate!(v3, 3), {
    includeWidgets: true,
    hiddenKeys: v3.hiddenKeys,
    pinnedKeys: v3.pinnedKeys,
    actions: v3.actions,
  });

  // Quick mutation semantics: hide preserves pinnedKeys; pin removes from hiddenKeys; lossless comma keys.
  const base = preferencesSchema.parse({ pinnedKeys: ["build,queue"], actions: [{ key: "a", command: "/a" }] });
  const hidden = applyQuickHide(base, "build,queue");
  assert.deepEqual(hidden.hiddenKeys, ["build,queue"]);
  assert.deepEqual(hidden.pinnedKeys, ["build,queue"]);
  assert.deepEqual(findOverlappingKeys(hidden.hiddenKeys, hidden.pinnedKeys), ["build,queue"]);
  const unhidden = applyQuickUnhide({ ...hidden, actions: [{ key: "b", command: "/b" }] }, "build,queue");
  assert.deepEqual(unhidden.hiddenKeys, []);
  assert.deepEqual(unhidden.pinnedKeys, ["build,queue"]);
  assert.deepEqual(unhidden.actions, [{ key: "b", command: "/b" }]);
  const pinnedFromHidden = applyQuickPin(hidden, "build,queue");
  assert.deepEqual(pinnedFromHidden.hiddenKeys, []);
  assert.deepEqual(pinnedFromHidden.pinnedKeys, ["build,queue"]);
  assert.deepEqual(applyQuickUnpin(pinnedFromHidden, "build,queue").pinnedKeys, []);
  assert.deepEqual(normalizeKeyList(["a,b", "a,b", "c"]), ["a,b", "c"]);
  assert.deepEqual(parseManualKeyInput("a, b，c\na"), ["a", "b", "c"]);

  // Text sanitization: OSC, CSI, 3-byte ESC (B, 2-byte ESC 7/8/=/</>, CR/CRLF, C0 controls.
  assert.equal(
    plainStatus("\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007\u001b(B\u001b7saved\u001b8\u001b=\u001b[32mOK\u001b[0m\u001b>\r\nstep1\rstep2\t!"),
    "linksavedOK\nstep1\nstep2\t!",
  );

  // pillLabel extracts first non-empty line and truncates safely by codepoints.
  assert.equal(pillLabel("key", "\n\n  😀第一行  \n第二行很长"), "😀第一行");
  assert.equal(pillLabel("key", "\n"), "key");
  const longEmoji = "😀".repeat(MAX_PILL_LABEL_CHARS + 10);
  const label = pillLabel("key", longEmoji);
  assert.equal(Array.from(label).length, MAX_PILL_LABEL_CHARS);
  assert.ok(label.endsWith("…"));

  // previewText & relative time.
  assert.equal(Array.from(previewText("x".repeat(MAX_PREVIEW_CHARS + 20))).length, MAX_PREVIEW_CHARS);
  assert.equal(formatRelativeTime(10_000, 15_000), "刚刚");
  assert.equal(formatRelativeTime(10_000, 35_000), "25 秒前");
  assert.equal(formatRelativeTime(10_000, 190_000), "3 分钟前");
});

test("ingestion authenticates, isolates status vs widget, omits hidden samples and filters disabled widgets", async (t) => {
  let now = 1_000;
  const bridge = createBridge({ now: () => now });
  t.after(() => bridge.close());

  const a = await bridge.open("a", "wa");
  const b = await bridge.open("b", "wb");
  assert.equal(await post({ ...a, ZEONEST_PI_STATUS_TOKEN: "bad" }, packet()), 403);
  assert.equal(await post(a, packet(), { origin: "https://evil.test" }), 403);
  assert.equal(await post(a, "not JSON"), 400);
  assert.equal(await post(a, packet([{ key: "a", text: "x".repeat(65537) }])), 400);

  assert.equal(
    await post(
      a,
      packet([
        { kind: "status", key: "lens", text: "\u001b[32mReady\u001b[0m\nFull detail" },
        { kind: "widget", key: "lens", text: "Widget A\nLine 2", placement: "belowEditor" },
      ]),
    ),
    204,
  );
  assert.equal(await post(b, packet([{ kind: "status", key: "lens", text: "B" }])), 204);

  const prefs = preferencesSchema.parse({
    includeWidgets: true,
    actions: [{ key: "lens", command: "/lens" }],
    pinnedKeys: ["lens"],
  });
  const snap = bridge.snapshot(prefs);
  assert.equal(snap.statuses.length, 3);
  assert.ok(snap.statuses.every((s) => s.pinned && s.updatedAt === 1_000));
  assert.deepEqual(
    snap.statuses.filter((s) => s.agentId === "a").map((s) => [s.kind, s.key, s.placement ?? null]),
    [
      ["status", "lens", null],
      ["widget", "lens", "belowEditor"],
    ],
  );

  // Disabling widgets hides widget entries and clears widget sampleText in discoveredKeys.
  const noWidgets = bridge.snapshot({ ...prefs, includeWidgets: false });
  assert.equal(noWidgets.statuses.filter((s) => s.kind === "widget").length, 0);
  const widgetDiscovered = noWidgets.discoveredKeys.find((d) => d.kind === "widget" && d.key === "lens");
  assert.equal(widgetDiscovered?.sampleText, "");

  // Hiding a key moves it to hiddenStatuses with bounded preview and clears discoveredKeys.sampleText.
  const hiddenSnap = bridge.snapshot({ ...prefs, hiddenKeys: ["lens"] });
  assert.equal(hiddenSnap.statuses.length, 0);
  assert.equal(hiddenSnap.hiddenStatuses.length, 3);
  assert.ok(hiddenSnap.hiddenStatuses.every((h) => h.preview.length <= MAX_PREVIEW_CHARS));
  assert.ok(hiddenSnap.discoveredKeys.every((d) => d.sampleText === ""));

  // Identical heartbeat keeps updatedAt and discoveredKeys.lastSeenAt unchanged.
  now = 5_000;
  assert.equal(
    await post(
      a,
      packet(
        [
          { kind: "status", key: "lens", text: "Ready\nFull detail" },
          { kind: "widget", key: "lens", text: "Widget A\nLine 2", placement: "belowEditor" },
        ],
        1,
      ),
    ),
    204,
  );
  const afterHeartbeat = bridge.snapshot(prefs);
  assert.equal(afterHeartbeat.statuses.find((s) => s.agentId === "a" && s.kind === "status")?.updatedAt, 1_000);
  assert.equal(afterHeartbeat.discoveredKeys.find((d) => d.kind === "status" && d.key === "lens")?.lastSeenAt, 1_000);

  // Updating content refreshes updatedAt and lastSeenAt.
  now = 8_000;
  assert.equal(await post(a, packet([{ kind: "status", key: "lens", text: "Changed" }], 2)), 204);
  const afterUpdate = bridge.snapshot(prefs);
  assert.equal(afterUpdate.statuses.find((s) => s.agentId === "a" && s.kind === "status")?.updatedAt, 8_000);
  assert.equal(afterUpdate.discoveredKeys.find((d) => d.kind === "status" && d.key === "lens")?.lastSeenAt, 8_000);
});

test("late packets cannot resurrect cleared state and session tokens rotate on reopen", async (t) => {
  const bridge = createBridge();
  t.after(() => bridge.close());
  const old = await bridge.open("a", "w");
  await post(old, packet());
  await post(old, packet([], 3));
  await post(old, packet(undefined, 2));
  assert.equal(bridge.snapshot(preferencesSchema.parse({})).statuses.length, 0);
  const next = await bridge.open("a", "w");
  assert.notEqual(next.ZEONEST_PI_STATUS_TOKEN, old.ZEONEST_PI_STATUS_TOKEN);
  assert.equal(await post(old, packet()), 403);
  bridge.remove("a");
  assert.equal(await post(next, packet()), 403);
});

test("dual-stage lease separates startup grace from steady-state, keeps snapshot read-only, and preserves multiple warnings", async (t) => {
  let now = 0;
  const bridge = createBridge({ now: () => now });
  t.after(() => bridge.close());
  const env = await bridge.open("a", "w");

  // At 17s (> steady 16s, < startup 30s), cold-starting Pi must NOT alarm yet.
  now = LEASE_MS + 1_000;
  assert.deepEqual(bridge.snapshot(preferencesSchema.parse({})).warnings, []);

  // Past startup grace (30s): unconnected warning appears.
  now = STARTUP_LEASE_MS + 1;
  const unconnected = bridge.snapshot(preferencesSchema.parse({}));
  assert.equal(unconnected.warnings[0]?.code, "channel_unconnected");
  assert.match(unconnected.warnings[0]!.message, /尚未收到/);

  // First packet with two distinct warnings transitions to connected and preserves both warnings.
  await post(
    env,
    packet(
      [{ kind: "status", key: "lens", text: "OK" }],
      0,
      [
        { id: "limit:status:a", key: "a", message: "Status a too large" },
        { id: "limit:widget:b", key: "b", message: "Widget b too large" },
      ],
    ),
  );
  const live = bridge.snapshot(preferencesSchema.parse({}), { preferencesError: "bad json" });
  assert.equal(live.statuses.length, 1);
  assert.deepEqual(
    live.warnings.map((w) => [w.id, w.code, w.key]),
    [
      ["preferences", "preferences_invalid", null],
      ["limit:status:a", "status_limit", "a"],
      ["limit:widget:b", "status_limit", "b"],
    ],
  );

  // Steady-state expiry after 16s hides stale entries and surfaces channel_disconnected.
  now += LEASE_MS;
  const disconnected = bridge.snapshot(preferencesSchema.parse({}));
  assert.equal(disconnected.statuses.length, 0);
  assert.equal(disconnected.warnings.length, 1);
  assert.equal(disconnected.warnings[0]?.code, "channel_disconnected");

  await bridge.close();
  await bridge.close();
  await assert.rejects(bridge.open("b", "w"), /停止/);
  assert.throws(() => bridge.snapshot(preferencesSchema.parse({})), /停止/);
});

test("startup probe prunes dead ghost sessions even with zero subscribers and survives all mid-probe races", async (t) => {
  // 1. Dead ghost session (probe returns false) is silently pruned without subscribers.
  {
    let probeCalls = 0;
    const bridge = createBridge({
      startupLeaseMs: 25,
      leaseMs: 40,
      probeAgentAlive: async () => {
        probeCalls += 1;
        return false;
      },
    });
    t.after(() => bridge.close());
    await bridge.open("ghost", "w");
    await delay(60);
    assert.equal(probeCalls, 1);
    assert.equal(bridge.getSessionHandle("ghost"), null);
    assert.deepEqual(bridge.snapshot(preferencesSchema.parse({})).warnings, []);
  }

  // 2. First packet arrives mid-probe -> late probe returning false MUST NOT delete recovered session.
  {
    let resolveProbe!: (value: boolean | null) => void;
    const bridge = createBridge({
      startupLeaseMs: 20,
      leaseMs: 200,
      probeAgentAlive: () => new Promise<boolean | null>((resolve) => { resolveProbe = resolve; }),
    });
    t.after(() => bridge.close());
    const env = await bridge.open("race-packet", "w");
    await delay(35);
    assert.equal(await post(env, packet([{ key: "lens", text: "Alive!" }], 0)), 204);
    resolveProbe(false);
    await delay(15);
    assert.equal(bridge.snapshot(preferencesSchema.parse({})).statuses.length, 1);
    assert.deepEqual(bridge.snapshot(preferencesSchema.parse({})).warnings, []);
  }

  // 3. Reopen occurs mid-probe -> old probe returning false MUST NOT delete the new session.
  {
    let resolveProbe!: (value: boolean | null) => void;
    const bridge = createBridge({
      startupLeaseMs: 20,
      leaseMs: 200,
      probeAgentAlive: () => new Promise<boolean | null>((resolve) => { resolveProbe = resolve; }),
    });
    t.after(() => bridge.close());
    await bridge.open("race-reopen", "w");
    await delay(35);
    const secondEnv = await bridge.open("race-reopen", "w");
    resolveProbe(false);
    await delay(15);
    assert.ok(bridge.getSessionHandle("race-reopen"));
    assert.equal(await post(secondEnv, packet([{ key: "lens", text: "New session" }], 0)), 204);
    assert.equal(bridge.snapshot(preferencesSchema.parse({})).statuses[0]?.text, "New session");
  }

  // 4. Probe throws/rejects -> never treated as dead, transitions safely to channel_unconnected.
  {
    const bridge = createBridge({
      startupLeaseMs: 20,
      leaseMs: 200,
      probeAgentAlive: async () => {
        throw new Error("daemon busy");
      },
    });
    t.after(() => bridge.close());
    await bridge.open("probe-err", "w");
    await delay(50);
    const snap = bridge.snapshot(preferencesSchema.parse({}));
    assert.equal(snap.warnings.length, 1);
    assert.equal(snap.warnings[0]?.code, "channel_unconnected");
  }
});

test("bridge subscription deduplicates heartbeats, enforces discoveredKeys cap and cleans up on close", async (t) => {
  const bridge = createBridge({ leaseMs: 40, startupLeaseMs: 40 });
  t.after(() => bridge.close());
  let changes = 0;
  let closes = 0;
  const unsubscribe = bridge.subscribe(
    () => {
      changes += 1;
    },
    () => {
      closes += 1;
    },
  );
  const env = await bridge.open("a", "w");
  assert.equal(changes, 0);
  assert.equal(await post(env, packet([{ key: "lens", text: "Ready" }], 0)), 204);
  assert.equal(changes, 1);
  // Identical fresh heartbeat should not emit a redundant change notification.
  assert.equal(await post(env, packet([{ key: "lens", text: "Ready" }], 1)), 204);
  assert.equal(changes, 1);
  // Updating text emits a change notification.
  assert.equal(await post(env, packet([{ key: "lens", text: "Updated" }], 2)), 204);
  assert.equal(changes, 2);
  // Lease expiry emits a change notification automatically.
  await delay(65);
  assert.equal(changes, 3);
  assert.equal(bridge.snapshot(preferencesSchema.parse({})).statuses.length, 0);
  assert.equal(bridge.snapshot(preferencesSchema.parse({})).warnings[0]?.code, "channel_disconnected");
  // Recovering from stale lease emits even when status text matches previous value.
  assert.equal(await post(env, packet([{ key: "lens", text: "Updated" }], 3)), 204);
  assert.equal(changes, 4);
  assert.equal(bridge.snapshot(preferencesSchema.parse({})).statuses.length, 1);

  // Verify MAX_DISCOVERED_KEYS LRU cap.
  for (let i = 0; i < MAX_DISCOVERED_KEYS + 10; i += 1) {
    assert.equal(await post(env, packet([{ key: `k-${i}`, text: `v-${i}` }], 10 + i)), 204);
  }
  assert.ok(bridge.snapshot(preferencesSchema.parse({})).discoveredKeys.length <= MAX_DISCOVERED_KEYS);

  unsubscribe();
  let secondClose = 0;
  bridge.subscribe(
    () => {},
    () => {
      secondClose += 1;
    },
  );
  await bridge.close();
  assert.equal(closes, 0);
  assert.equal(secondClose, 1);
  assert.throws(() => bridge.subscribe(() => {}), /停止/);
});

test("closing during lazy listen cannot leak a listener or create a late session", async () => {
  const bridge = createBridge();
  const pending = bridge.open("a", "w");
  const closed = bridge.close();
  await assert.rejects(pending, /停止/);
  await closed;
});

test("more than 128 simultaneously active keys across sessions keep stable LRU without reviving evicted older keys", async (t) => {
  let now = 1_000;
  const bridge = createBridge({ now: () => now });
  t.after(() => bridge.close());
  const a = await bridge.open("a", "wa");
  const b = await bridge.open("b", "wb");

  // Session A creates 128 active keys with staggered updatedAt (1001..1128).
  const entriesA: Array<{ kind: "status"; key: string; text: string }> = [];
  for (let i = 0; i < MAX_DISCOVERED_KEYS; i += 1) {
    now = 1_001 + i;
    entriesA.push({ kind: "status", key: `a-${String(i).padStart(3, "0")}`, text: `v-${i}` });
    assert.equal(await post(a, packet(entriesA, i)), 204);
  }
  // Session B adds key #129 at t=2000 -> evicts oldest key a-000.
  now = 2_000;
  assert.equal(await post(b, packet([{ key: "b-000", text: "b1" }], 0)), 204);
  const afterFirstB = bridge.snapshot(preferencesSchema.parse({})).discoveredKeys.map((d) => d.key);
  assert.equal(afterFirstB.length, MAX_DISCOVERED_KEYS);
  assert.equal(afterFirstB.includes("a-000"), false);
  assert.equal(afterFirstB.includes("a-001"), true);
  assert.equal(afterFirstB.includes("b-000"), true);

  // Updating ONLY Session B at t=3000 must NOT revive evicted a-000 or evict unchanged a-001.
  now = 3_000;
  assert.equal(await post(b, packet([{ key: "b-000", text: "b2" }], 1)), 204);
  const afterSecondB = bridge.snapshot(preferencesSchema.parse({})).discoveredKeys.map((d) => d.key);
  assert.equal(afterSecondB.length, MAX_DISCOVERED_KEYS);
  assert.equal(afterSecondB.includes("a-000"), false, "evicted older key must not revive ahead of fresher keys");
  assert.equal(afterSecondB.includes("a-001"), true, "unchanged fresher key must not be displaced");
  assert.equal(afterSecondB.includes("b-000"), true);
});
