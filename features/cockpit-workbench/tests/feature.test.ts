import test from "node:test";
import assert from "node:assert/strict";
import { cockpitPreferences, defaultCockpitPreferences } from "../shared/settings";
import {
  createCockpitClientStore,
  isCockpitAutoReadActive,
  shouldAutoOpenBrief,
} from "../client/cockpit-store";
import { buildChimeWavBase64 } from "../client/audio";

test("cockpit preferences default schema and 4-mode shouldAutoOpenBrief behavior", () => {
  const defaults = cockpitPreferences.schema.parse({});
  assert.equal(defaults.autoOpenBriefMode, "urgent_only");

  // urgent_only: opens only for decision & alert
  assert.equal(shouldAutoOpenBrief({ mode: "urgent_only", bucket: "decision", explorerVisible: true }), true);
  assert.equal(shouldAutoOpenBrief({ mode: "urgent_only", bucket: "alert", explorerVisible: false }), true);
  assert.equal(shouldAutoOpenBrief({ mode: "urgent_only", bucket: "review", explorerVisible: false }), false);
  assert.equal(shouldAutoOpenBrief({ mode: "urgent_only", bucket: "running", explorerVisible: false }), false);

  // when_collapsed: opens for ANY bucket when Explorer is collapsed, preserves Explorer when already visible!
  assert.equal(shouldAutoOpenBrief({ mode: "when_collapsed", bucket: "idle", explorerVisible: false }), true);
  assert.equal(shouldAutoOpenBrief({ mode: "when_collapsed", bucket: "running", explorerVisible: false }), true);
  assert.equal(shouldAutoOpenBrief({ mode: "when_collapsed", bucket: "decision", explorerVisible: true }), false);
  assert.equal(shouldAutoOpenBrief({ mode: "when_collapsed", bucket: "idle", explorerVisible: true }), false);

  // always & manual
  assert.equal(shouldAutoOpenBrief({ mode: "always", bucket: "idle", explorerVisible: true }), true);
  assert.equal(shouldAutoOpenBrief({ mode: "manual", bucket: "decision", explorerVisible: false }), false);
});

test("CockpitClientStore tracks auto-read active boundary, single roster collector handoff, and multi-select cap", () => {
  const store = createCockpitClientStore();
  assert.equal(isCockpitAutoReadActive(store.getState()), false);

  const unmountSidebar = store.mountSidebarView();
  assert.equal(isCockpitAutoReadActive(store.getState()), true);
  unmountSidebar();
  assert.equal(isCockpitAutoReadActive(store.getState()), false);

  const unmountBrief = store.mountBriefPanel();
  assert.equal(isCockpitAutoReadActive(store.getState()), true);
  unmountBrief();
  assert.equal(isCockpitAutoReadActive(store.getState()), false);

  // Single roster collector ownership hands off cleanly on unmount
  const relA = store.registerRosterCollectorCandidate("a");
  const relB = store.registerRosterCollectorCandidate("b");
  assert.equal(store.getState().rosterCollectorOwnerId, "a");
  relA();
  assert.equal(store.getState().rosterCollectorOwnerId, "b");
  relB();
  assert.equal(store.getState().rosterCollectorOwnerId, null);

  // Multi-select capped at 20 targets
  store.toggleMultiSelect(true);
  for (let i = 0; i < 25; i += 1) {
    store.toggleSelectedAgent(`agent-${i}`);
  }
  assert.equal(store.getState().selectedAgentIds.length, 20);
  // Structurally identical preferences objects from multiple useSettings() surfaces MUST NOT emit (prevents React #185 loop)
  let prefEmits = 0;
  const unsubPref = store.subscribe(() => { prefEmits += 1; });
  store.setPreferences({ ...defaultCockpitPreferences });
  store.setPreferences({ ...defaultCockpitPreferences });
  assert.equal(prefEmits, 0);
  store.setPreferences({ ...defaultCockpitPreferences, autoOpenBriefMode: "when_collapsed" });
  assert.equal(prefEmits, 1);
  store.setPreferences({ ...defaultCockpitPreferences, autoOpenBriefMode: "when_collapsed" });
  assert.equal(prefEmits, 1);
  unsubPref();

  // Stale lower-revision snapshot MUST NOT overwrite newer watch revision (even after transient error status! P1-10)
  store.applyWatchEvent({ instanceId: "srv-1", hostId: "h1", revision: 5, ledgers: {}, soundCue: null });
  store.setWatchStatus("error", "disconnect");
  store.applyWatchEvent({ instanceId: "srv-1", hostId: "h1", revision: 2, ledgers: {}, soundCue: null });
  assert.equal(store.getState().watch.revision, 5);
  assert.equal(store.getState().watchStatus, "error");

  // Brand-new server instanceId (after daemon/plugin restart) cleanly resets revision floor!
  store.applyWatchEvent({ instanceId: "srv-2", hostId: "h1", revision: 0, ledgers: {}, soundCue: null });
  assert.equal(store.getState().watch.instanceId, "srv-2");
  assert.equal(store.getState().watch.revision, 0);
  assert.equal(store.getState().watchStatus, "live");
});

test("buildChimeWavBase64 generates valid RIFF WAVE PCM payload for all cue kinds", () => {
  for (const kind of ["permission", "alert", "finished"] as const) {
    const b64 = buildChimeWavBase64(kind);
    const bytes = Buffer.from(b64, "base64");
    assert.equal(bytes.subarray(0, 4).toString("ascii"), "RIFF");
    assert.equal(bytes.subarray(8, 12).toString("ascii"), "WAVE");
    assert.ok(bytes.byteLength > 44);
  }
});
