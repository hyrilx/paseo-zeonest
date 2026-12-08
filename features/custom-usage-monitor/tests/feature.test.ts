import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { findSvgIconProblem } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { UsageSourceRegistration } from "@getpaseo/plugin/server/usage";
import {
  deleteStrategyRpc,
  importStrategiesRpc,
  listStrategiesRpc,
  reorderStrategiesRpc,
  saveStrategyRpc,
  testStrategyRpc,
  toggleStrategyRpc,
} from "../shared/contracts";
import { evaluateStrategyReport } from "../shared/evaluate";
import {
  evaluateFormula,
  flattenJsonFields,
  validateFormula,
} from "../shared/formula";
import { USAGE_ICON_CATALOG } from "../shared/icons";
import { STRATEGY_PRESETS } from "../shared/presets";
import { computeResetAt } from "../shared/reset";
import {
  computePendingReloadReasons,
  DEFAULT_RESET_RULE,
  toExportedStrategy,
  usageSourceIdForStrategy,
  type StrategyWriteInput,
} from "../shared/schema";
import { activateFeature, assertFeatureActive } from "../server/activation";
import { fetchStrategyData } from "../server/fetcher";
import { registerSettingsHandlers } from "../server/settings";
import { readStrategiesSync, StrategyStore } from "../server/store";
import { registerCustomUsageSources } from "../server/usage-sources";

function makeOpenRouterDraft(overrides: Partial<StrategyWriteInput> = {}): StrategyWriteInput {
  const base = STRATEGY_PRESETS[0]!.template;
  return {
    ...base,
    request: {
      ...base.request,
      apiKey: "sk-or-v1-secret-1234567890",
      headers: [...base.request.headers],
      secondary: { ...base.request.secondary },
    },
    windows: base.windows.map((w) => ({ ...w, reset: { ...w.reset } })),
    balances: base.balances.map((b) => ({ ...b, reset: { ...b.reset } })),
    details: base.details.map((d) => ({ ...d })),
    ...overrides,
  };
}

test("all usage icons match assets/usage-icons/*.svg and pass Paseo SVG validation", async () => {
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  for (const icon of USAGE_ICON_CATALOG) {
    assert.equal(findSvgIconProblem(icon.svg), null, `invalid inline svg: ${icon.id}`);
    const fileContent = (await readFile(path.join(repoRoot, icon.path), "utf8")).trim();
    assert.equal(fileContent, icon.svg, `svg file mismatch for ${icon.id}`);
    assert.equal(findSvgIconProblem(fileContent), null, `invalid file svg: ${icon.path}`);
  }
});

test("safe formula engine evaluates expressions, builtins, and blocks prototype access", () => {
  const ctx = {
    res: {
      data: {
        usage: 12.5,
        limit: 50,
        used_str: "30.5",
        items: [
          { currency: "CNY", total_balance: "42.68" },
          { currency: "USD", total_balance: "9.50" },
        ],
      },
    },
    res2: { total_usage: 1500 },
    headers: { "x-ratelimit-remaining": "18" },
    status: 200,
    nowMs: 1_700_000_000_000,
  };

  assert.equal(evaluateFormula("pct(data.usage, data.limit)", ctx), 25);
  assert.equal(evaluateFormula("round(num(res2.total_usage) / 100, 2)", ctx), 15);
  assert.equal(evaluateFormula('num(find(data.items, "currency", "USD").total_balance)', ctx), 9.5);
  assert.equal(evaluateFormula('num(headers["x-ratelimit-remaining"])', ctx), 18);
  assert.equal(evaluateFormula("data.missing?.nested ?? 42", ctx), 42);
  assert.equal(evaluateFormula('data.usage > 10 ? "high" : "low"', ctx), "high");
  assert.equal(evaluateFormula('sum(data.items, "total_balance")', ctx), 52.18);
  assert.equal(evaluateFormula("data.usage / 0", ctx), null);
  assert.equal(evaluateFormula("data.__proto__", ctx), undefined);
  assert.equal(evaluateFormula("data.constructor", ctx), undefined);

  assert.equal(validateFormula("pct(a, b)").ok, true);
  assert.equal(validateFormula("pct(a, ").ok, false);

  const fields = flattenJsonFields(ctx.res);
  assert.ok(fields.some((f) => f.path === "data.usage" && f.numericValue === 12.5));
  assert.ok(fields.some((f) => f.path === "data.items[1].total_balance" && f.numericValue === 9.5));
});

test("reset algorithms compute exact ISO timestamps and durations", () => {
  const nowMs = Date.parse("2026-02-28T10:30:00.000Z");
  const ctx = {
    res: {
      iso: "2026-03-01T00:00:00.000Z",
      unix_s: Math.floor(Date.parse("2026-03-02T00:00:00.000Z") / 1000),
      unix_ms: Date.parse("2026-03-03T00:00:00.000Z"),
      rel_s: 3600,
      anchor: Date.parse("2026-02-28T09:00:00.000Z"),
    },
    nowMs,
  };

  assert.equal(computeResetAt({ ...DEFAULT_RESET_RULE, mode: "none" }, ctx, nowMs).resetsAt, null);
  assert.equal(
    computeResetAt({ ...DEFAULT_RESET_RULE, mode: "field_iso", formula: "iso" }, ctx, nowMs).resetsAt,
    "2026-03-01T00:00:00.000Z",
  );
  assert.equal(
    computeResetAt({ ...DEFAULT_RESET_RULE, mode: "field_unix_s", formula: "unix_s" }, ctx, nowMs).resetsAt,
    "2026-03-02T00:00:00.000Z",
  );
  assert.equal(
    computeResetAt({ ...DEFAULT_RESET_RULE, mode: "field_unix_ms", formula: "unix_ms" }, ctx, nowMs).resetsAt,
    "2026-03-03T00:00:00.000Z",
  );
  assert.equal(
    computeResetAt({ ...DEFAULT_RESET_RULE, mode: "field_relative_s", formula: "rel_s" }, ctx, nowMs).resetsAt,
    "2026-02-28T11:30:00.000Z",
  );

  // Daily reset in Asia/Shanghai (UTC+8): 2026-02-28 18:30 CST -> next 00:00 CST is 2026-02-28T16:00:00Z
  const daily = computeResetAt(
    { ...DEFAULT_RESET_RULE, mode: "daily", time: "00:00", timezone: "Asia/Shanghai" },
    ctx,
    nowMs,
  );
  assert.equal(daily.resetsAt, "2026-02-28T16:00:00.000Z");
  assert.equal(daily.durationSeconds, 86_400);

  // Monthly reset day 31 in Feb 2026 (28 days): 10:30Z > 00:00Z on Feb 28 -> rolls to Mar 31 00:00Z
  const monthly = computeResetAt(
    { ...DEFAULT_RESET_RULE, mode: "monthly", dayOfMonth: 31, time: "00:00", timezone: "UTC" },
    ctx,
    nowMs,
  );
  assert.equal(monthly.resetsAt, "2026-03-31T00:00:00.000Z");
  assert.equal(monthly.durationSeconds, 31 * 86_400);

  // Weekly reset Monday 00:00 UTC from Sat Feb 28 -> Mon Mar 2 00:00Z
  const weekly = computeResetAt(
    { ...DEFAULT_RESET_RULE, mode: "weekly", weekday: 1, time: "00:00", timezone: "UTC" },
    ctx,
    nowMs,
  );
  assert.equal(weekly.resetsAt, "2026-03-02T00:00:00.000Z");
  assert.equal(weekly.durationSeconds, 604_800);

  // Rolling 5h window anchored at 09:00Z -> resets at 14:00Z
  const rolling = computeResetAt(
    { ...DEFAULT_RESET_RULE, mode: "rolling", intervalMinutes: 300, formula: "anchor" },
    ctx,
    nowMs,
  );
  assert.equal(rolling.resetsAt, "2026-02-28T14:00:00.000Z");
  assert.equal(rolling.durationSeconds, 18_000);
});

test("every built-in preset evaluates cleanly against its own sample JSON", () => {
  const nowMs = Date.parse("2026-04-15T12:00:00.000Z");
  for (const preset of STRATEGY_PRESETS) {
    const res = JSON.parse(preset.sampleJson);
    const res2 = preset.sampleJson2 ? JSON.parse(preset.sampleJson2) : undefined;
    const result = evaluateStrategyReport(preset.template, { res, res2, headers: {}, status: 200, nowMs });
    assert.deepEqual(result.diagnostics, [], `preset ${preset.id} had diagnostics`);
    const count =
      result.report.windows.length +
      (result.report.balances?.length ?? 0) +
      (result.report.details?.length ?? 0);
    assert.ok(count > 0, `preset ${preset.id} produced no metrics`);
  }
});

test("strategy store persists securely with 0600 permissions, preserves existing keys, and sanitizes exports", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "zeonest-custom-usage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new StrategyStore(dir);

  const saved = await store.save(makeOpenRouterDraft());
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.request.apiKey, "sk-or-v1-secret-1234567890");

  const fileStat = await stat(store.filePath);
  assert.equal(fileStat.mode & 0o777, 0o600);

  // Sync read matches async store
  const syncList = readStrategiesSync(store.filePath);
  assert.equal(syncList.length, 1);
  assert.equal(syncList[0]!.id, "openrouter");

  // Updating without re-sending key keeps existing secret
  const updated = await store.save(
    makeOpenRouterDraft({
      name: "OpenRouter 生产",
      keepExistingKey: true,
      request: { ...makeOpenRouterDraft().request, apiKey: "" },
    }),
    "openrouter",
  );
  assert.equal(updated[0]!.name, "OpenRouter 生产");
  assert.equal(updated[0]!.request.apiKey, "sk-or-v1-secret-1234567890");

  // Export strips secret and import deduplicates ID
  const exported = toExportedStrategy(updated[0]!);
  assert.equal("apiKey" in exported.request, false);
  const imported = await store.importTemplates([exported]);
  assert.equal(imported.importedCount, 1);
  assert.equal(imported.strategies.length, 2);
  assert.notEqual(imported.strategies[1]!.id, "openrouter");
  assert.equal(imported.strategies[1]!.request.apiKey, "");

  // Toggle, reorder, delete
  const toggled = await store.toggle("openrouter", false);
  assert.equal(toggled[0]!.enabled, false);
  const reordered = await store.reorder([imported.strategies[1]!.id, "openrouter"]);
  assert.equal(reordered[0]!.id, imported.strategies[1]!.id);
  const afterDelete = await store.delete("openrouter");
  assert.equal(afterDelete.length, 1);
});

test("fetcher expands templates, executes dual requests, handles 401/429, and scrubs secrets", async () => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const relay = STRATEGY_PRESETS.find((p) => p.id === "openai-relay")!.template;
  const strategy = {
    ...relay,
    request: {
      ...relay.request,
      endpoint: "https://relay.test/v1/sub",
      apiKey: "sk-top-secret-value",
      secondary: {
        ...relay.request.secondary,
        endpoint: "https://relay.test/v1/usage?start={{monthStart}}&end={{tomorrow}}",
      },
    },
  };

  const okResult = await fetchStrategyData(strategy, {
    nowMs: Date.parse("2026-05-10T08:00:00.000Z"),
    fetchImpl: async (url, init) => {
      calls.push({ url, headers: (init?.headers as Record<string, string>) ?? {} });
      if (url.includes("/sub")) {
        return new Response(JSON.stringify({ hard_limit_usd: 100 }), { status: 200 });
      }
      return new Response(JSON.stringify({ total_usage: 2500 }), { status: 200 });
    },
  });
  assert.equal(okResult.ok, true);
  if (okResult.ok) {
    assert.equal(calls.length, 2);
    assert.equal(calls[0]!.headers.Authorization, "Bearer sk-top-secret-value");
    assert.match(calls[1]!.url, /start=2026-05-01&end=2026-05-11/);
    assert.deepEqual(okResult.res2, { total_usage: 2500 });
  }

  const rateLimited = await fetchStrategyData(strategy, {
    nowMs: Date.parse("2026-05-10T08:00:00.000Z"),
    fetchImpl: async () =>
      new Response("rate limited", { status: 429, headers: { "retry-after": "120" } }),
  });
  assert.equal(rateLimited.ok, false);
  if (!rateLimited.ok) {
    assert.equal(rateLimited.kind, "rate_limited");
    assert.equal(rateLimited.retryAt, "2026-05-10T08:02:00.000Z");
  }

  const errored = await fetchStrategyData(strategy, {
    fetchImpl: async () => {
      throw new Error("connection failed for sk-top-secret-value");
    },
  });
  assert.equal(errored.ok, false);
  if (!errored.ok) {
    assert.equal(errored.error.includes("sk-top-secret-value"), false);
    assert.match(errored.error, /\[REDACTED\]/);
  }
});

test("native usage sources respect feature activation, live updates, and settings RPC reload tracking", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "zeonest-custom-usage-src-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new StrategyStore(dir);
  await store.save(makeOpenRouterDraft());

  const registered: UsageSourceRegistration[] = [];
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const fakeServer = {
    registerUsageSource(source: UsageSourceRegistration) {
      registered.push(source);
    },
    handle(contract: { name: string }, handler: (input: unknown) => Promise<unknown>) {
      handlers.set(contract.name, handler);
    },
  } as unknown as PluginServerContext;

  assert.throws(() => assertFeatureActive(), /未启用或已停止/);

  const fetchImpl = async () =>
    new Response(
      JSON.stringify({
        data: { label: "prod-key", usage: 20, limit: 100, limit_remaining: 80, is_free_tier: false },
      }),
      { status: 200 },
    );

  const cleanupSources = registerCustomUsageSources(fakeServer, { store, fetchImpl });
  const cleanupSettings = registerSettingsHandlers(fakeServer, { store, fetchImpl });
  t.after(() => {
    cleanupSettings();
    cleanupSources();
  });

  assert.equal(registered.length, 1);
  const source = registered[0]!;
  assert.equal(source.id, usageSourceIdForStrategy("openrouter"));
  assert.equal(source.icon, "assets/usage-icons/globe.svg");

  // Disabled feature -> discover returns [], fetch returns unavailable
  assert.deepEqual(await source.discover({ kind: "global" }), []);
  const disabledFetch = await source.fetch({ strategyId: "openrouter" });
  assert.equal(disabledFetch.status, "unavailable");

  // Activate feature -> global discover returns account (no credentials in input!)
  const deactivate = activateFeature();
  t.after(deactivate);

  assert.deepEqual(
    await source.discover({ kind: "session", provider: "codex", env: {} }),
    [],
  );
  const accounts = await source.discover({ kind: "global" });
  assert.equal(accounts.length, 1);
  assert.deepEqual(accounts[0]!.input, { strategyId: "openrouter" });

  const report = await source.fetch(accounts[0]!.input);
  assert.equal(report.status, "available");
  if (report.status === "available") {
    assert.equal(report.planLabel, "Paid");
    assert.equal(report.windows[0]?.usedPct, 20);
    assert.equal(report.windows[0]?.tone, "ok");
    assert.equal(report.balances?.[0]?.remaining, 80);
  }

  // Settings RPCs work and detect pendingReload when renaming
  const listHandler = handlers.get(listStrategiesRpc.name)!;
  const saveHandler = handlers.get(saveStrategyRpc.name)!;
  const testHandler = handlers.get(testStrategyRpc.name)!;
  const toggleHandler = handlers.get(toggleStrategyRpc.name)!;
  const reorderHandler = handlers.get(reorderStrategiesRpc.name)!;
  const importHandler = handlers.get(importStrategiesRpc.name)!;
  const deleteHandler = handlers.get(deleteStrategyRpc.name)!;

  const initialState = (await listHandler({})) as { pendingReload: boolean; strategies: Array<{ id: string; request: { hasApiKey: boolean } }> };
  assert.equal(initialState.pendingReload, false);
  assert.equal(initialState.strategies[0]!.request.hasApiKey, true);

  // Mock test works without hitting network
  const mockTest = (await testHandler({
    strategy: makeOpenRouterDraft(),
    mockJson: STRATEGY_PRESETS[0]!.sampleJson,
  })) as { ok: boolean; mode: string; report: { windows: Array<{ usedPct: number }> } };
  assert.equal(mockTest.ok, true);
  assert.equal(mockTest.mode, "mock");
  assert.equal(mockTest.report.windows[0]!.usedPct, 24.9);

  // Rename triggers pendingReload
  const renamed = (await saveHandler({
    previousId: "openrouter",
    strategy: makeOpenRouterDraft({ name: "OpenRouter 新名称", keepExistingKey: true, request: { ...makeOpenRouterDraft().request, apiKey: "" } }),
  })) as { pendingReload: boolean; pendingReasons: string[] };
  assert.equal(renamed.pendingReload, true);
  assert.ok(renamed.pendingReasons.some((r) => r.includes("名称")));

  // Toggle off hides account immediately without reload
  await toggleHandler({ id: "openrouter", enabled: false });
  assert.deepEqual(await source.discover({ kind: "global" }), []);

  // Verify remaining RPCs wired cleanly
  await reorderHandler({ ids: ["openrouter"] });
  await importHandler({ strategies: [toExportedStrategy(makeOpenRouterDraft({ id: "imported-one" }))] });
  await deleteHandler({ id: "imported-one" });

  // Verify pure pendingReload helper
  const reasons = computePendingReloadReasons(
    [{ id: "a", name: "A", icon: "wallet", refresh: "automatic" }],
    [{ id: "b", sourceId: "custom-usage.b", name: "B", icon: "gauge", refresh: "automatic" }],
  );
  assert.equal(reasons.length, 2);
});
