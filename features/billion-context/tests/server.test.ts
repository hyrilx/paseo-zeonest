import assert from "node:assert/strict";
import test from "node:test";
import { createServer, type RequestListener } from "node:http";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  dashboardUrl,
  expandBrowserOrigin,
  listBiliSessions,
  readBiliLogs,
  readBiliUpstreams,
  readDashboardOverview,
  resolveDashboard,
  testBiliUpstream,
} from "../shared/contracts";
import { preferencesSchema } from "../shared/settings";
import {
  buildPaseoAgentLinks,
  loadLogsSnapshot,
  loadOverviewSnapshot,
  loadSessionsPage,
  loadUpstreamsSnapshot,
  resolveTarget,
  runUpstreamTest,
} from "../server/service";
import {
  postUpstreamTest,
  readLogs,
  readManifest,
  readOverview,
  readSessions,
  readStatus,
  readUpstreamConfig,
  readUpstreamsReport,
} from "../server/http";
import { readPreferences } from "../server/configuration";
import { fakeManager } from "./fixtures/managed";
import contribute from "../server/index";
import contributeRpc from "../server/rpc";
import contributeSettings from "../server/settings";

test("origins reject credentials, paths, injection and unsafe schemes; URLs encode actual IDs", () => {
  const defaults = preferencesSchema.parse({});
  assert.equal(defaults.serverOrigin, "");
  assert.equal(defaults.browserOrigin, "");
  assert.equal(preferencesSchema.parse({ serverOrigin: "   ", browserOrigin: " " }).serverOrigin, "");
  for (const value of [
    "javascript:alert(1)",
    "file:///x",
    "http://u:secret@host",
    "http://host/__bili/",
    "http://host?x=1",
    "http://host#x",
    "http://host:0",
    "http://host:65536",
    "http://[::::]:1234",
    "http://999.999.999.999",
    "http://host\n.bad",
  ]) {
    assert.equal(preferencesSchema.safeParse({ serverOrigin: value }).success, false, value);
  }
  assert.equal(preferencesSchema.parse({ serverOrigin: " https://host.test:443/// " }).serverOrigin, "https://host.test:443");
  assert.equal(preferencesSchema.parse({ serverOrigin: "http://[::1]:8787" }).serverOrigin, "http://[::1]:8787");
  assert.equal(dashboardUrl("http://127.0.0.1:8787"), "http://127.0.0.1:8787/__bili/");
  assert.equal(dashboardUrl("https://dashboard", "actual /?#会话"), "https://dashboard/__bili/#/session/actual%20%2F%3F%23%E4%BC%9A%E8%AF%9D");
});

test("client port templates validate only the port slot and expand in memory without mutating preferences", () => {
  for (const browserOrigin of ["http://client.test:{port}", "https://[::1]:{port}", "https://localhost:{port}///"]) {
    assert.ok(preferencesSchema.safeParse({ browserOrigin }).success, browserOrigin);
  }
  for (const browserOrigin of [
    "http://{host}:{port}",
    "http://{port}.test",
    "http://host:{unknown}",
    "http://host:{port}/path",
    "http://host:12{port}",
    "http://host:{port}?x=1",
    "http://u:p@host:{port}",
    "http://host:{port}:{port}",
    "javascript:{port}",
  ]) {
    assert.equal(preferencesSchema.safeParse({ browserOrigin }).success, false, browserOrigin);
  }
  assert.equal(preferencesSchema.safeParse({ serverOrigin: "http://localhost:{port}" }).success, false);
  for (const [serviceOrigin, expectedPort] of [
    ["http://127.0.0.1:5678", "5678"],
    ["http://localhost", "80"],
    ["https://localhost", "443"],
  ] as const) {
    const prefs = preferencesSchema.parse({ browserOrigin: "https://client.test:{port}" });
    assert.equal(expandBrowserOrigin(prefs.browserOrigin, serviceOrigin), `https://client.test:${expectedPort}`);
    assert.equal(prefs.browserOrigin, "https://client.test:{port}");
  }
  // Legacy saved serverOrigin continues to deserialize cleanly without entering invalid state.
  assert.equal(preferencesSchema.parse({ serverOrigin: "http://127.0.0.1:9999", extraLegacyField: true }).serverOrigin, "http://127.0.0.1:9999");
});

function fixture() {
  const agent: any = { id: "paseo-id", workspaceId: "w", title: "My Pi Task", persistence: { sessionId: "provider-id" }, archivedAt: null };
  const workspace: any = { id: "w", archivingAt: null };
  let current: any = agent;
  const handle = { refresh: async () => (current ? { agent: current } : null) };
  const paseo = {
    agents: {
      ref: () => handle,
      list: async () => ({
        entries: [
          { agent },
          { agent: { id: "archived-id", workspaceId: "w", archivedAt: "2026-01-01", persistence: { sessionId: "archived-session" } } },
          { agent: { id: "internal-id", workspaceId: "w", internal: true, persistence: { sessionId: "internal-session" } } },
        ],
        pageInfo: { hasMore: false },
      }),
    },
    workspaces: { ref: () => ({ refresh: async () => workspace }) },
  } as unknown as PluginHandlerContext["paseo"];
  const controller = new AbortController();
  const preferences = preferencesSchema.parse({ browserOrigin: "https://client.test:{port}" });
  return { agent, workspace, handle, paseo, controller, preferences, change(value: any) { current = value; } };
}

test("detail resolves exact billion-context session ID using provider identity and dual refresh", async () => {
  const f = fixture();
  const calls: unknown[] = [];
  const result = await resolveTarget(
    f.paseo,
    { workspaceId: "w", agentId: "paseo-id" },
    f.preferences,
    "http://127.0.0.1:8787",
    f.controller.signal,
    async (...args) => {
      calls.push(args);
      return { ok: true, sessionId: "actual/bili", conversationId: "canonical-id" };
    },
  );
  assert.equal((calls[0] as unknown[])[0], "http://127.0.0.1:8787");
  assert.equal((calls[0] as unknown[])[1], "provider-id");
  assert.equal(result.url, "https://client.test:8787/__bili/#/session/actual%2Fbili");
  assert.equal(result.sessionId, "actual/bili");
  assert.equal(result.workspaceId, "w");
});

test("overview resolve expands browserOrigin without reading agent or status", async () => {
  const f = fixture();
  const result = await resolveTarget(
    f.paseo,
    {},
    f.preferences,
    "http://127.0.0.1:8787",
    f.controller.signal,
    async () => { throw new Error("unexpected"); },
  );
  assert.equal(result.url, "https://client.test:8787/__bili/");
  assert.equal(result.sessionId, undefined);
});

test("missing, archived, wrong-workspace or identity-less agents do not guess", async () => {
  for (const mode of ["missing", "archived", "other-workspace", "internal", "no-session", "archived-workspace", "no-workspace"]) {
    const f = fixture();
    if (mode === "missing") f.change(null);
    if (mode === "archived") f.agent.archivedAt = "now";
    if (mode === "other-workspace") f.agent.workspaceId = "other";
    if (mode === "internal") f.agent.internal = true;
    if (mode === "no-session") f.agent.persistence = null;
    if (mode === "archived-workspace") f.workspace.archivingAt = "now";
    await assert.rejects(
      resolveTarget(
        f.paseo,
        mode === "no-workspace" ? { agentId: "a" } : { workspaceId: "w", agentId: "a" },
        f.preferences,
        "http://127.0.0.1:8787",
        f.controller.signal,
        async () => { assert.fail(mode); },
      ),
    );
  }
});

test("null session, invalid output and latest fallback never navigate", async () => {
  for (const payload of [
    { ok: true, sessionId: null },
    { ok: false, sessionId: "wrong" },
    { ok: true, sessionId: "wrong", fallback: true },
    {},
  ]) {
    const f = fixture();
    await assert.rejects(
      resolveTarget(f.paseo, { workspaceId: "w", agentId: "a" }, f.preferences, "http://127.0.0.1:8787", f.controller.signal, async () => payload),
      /不会打开最近会话/,
    );
  }
});

test("identity changes and cleanup during lookup discard the result", async () => {
  for (const mode of ["changed", "archived", "stopped"]) {
    const f = fixture();
    await assert.rejects(
      resolveTarget(f.paseo, { workspaceId: "w", agentId: "a" }, f.preferences, "http://127.0.0.1:8787", f.controller.signal, async () => {
        if (mode === "changed") f.change({ ...f.agent, persistence: { sessionId: "new" } });
        if (mode === "archived") f.agent.archivedAt = "now";
        if (mode === "stopped") f.controller.abort();
        return { ok: true, sessionId: "old" };
      }),
    );
  }
});

test("buildPaseoAgentLinks maps live Pi sessions by id, label or canonical prefix and ignores archived/internal", async () => {
  const f = fixture();
  const links = await buildPaseoAgentLinks(
    f.paseo,
    [
      { id: "provider-id" },
      { id: "provider-id|sub:1" },
      { id: "other-id", label: "provider-id" },
      { id: "archived-session" },
      { id: "internal-session" },
      { id: "unmatched" },
    ],
    () => true,
  );
  assert.deepEqual(links["provider-id"], { agentId: "paseo-id", workspaceId: "w", title: "My Pi Task" });
  assert.deepEqual(links["provider-id|sub:1"], { agentId: "paseo-id", workspaceId: "w", title: "My Pi Task" });
  assert.deepEqual(links["other-id"], { agentId: "paseo-id", workspaceId: "w", title: "My Pi Task" });
  assert.equal(links["archived-session"], undefined);
  assert.equal(links["internal-session"], undefined);
  assert.equal(links["unmatched"], undefined);
});

async function startHttpServer(t: { after(fn: () => Promise<void>): void }, handler: RequestListener) {
  const instance = createServer(handler);
  await new Promise<void>((yes) => instance.listen(0, "127.0.0.1", yes));
  t.after(async () => {
    instance.closeAllConnections();
    await new Promise<void>((yes) => instance.close(() => yes()));
  });
  const address = instance.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

test("HTTP helpers enforce loopback-only origins, no redirects, no auth headers, and bounded payloads", async (t) => {
  const controller = new AbortController();
  await assert.rejects(readOverview("http://example.com:8787", controller.signal), /仅允许访问本机回环/);
  await assert.rejects(readManifest("https://10.0.0.1:8787", controller.signal), /仅允许访问本机回环/);
  await assert.rejects(readLogs("http://192.168.1.5:8787", {}, controller.signal), /仅允许访问本机回环/);

  let mode = "404";
  let redirected = 0;
  const origin = await startHttpServer(t, (req, res) => {
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    if (mode === "404") { res.writeHead(404); res.end("secret upstream body"); return; }
    if (mode === "redirect") { redirected++; res.writeHead(302, { location: "/elsewhere" }); res.end(); return; }
    if (mode === "bad") { res.end("<html>not json</html>"); return; }
    if (mode === "large") { res.end("x".repeat(262_145)); return; }
    // timeout intentionally leaves response open
  });

  const run = () => readStatus(origin, "s", new AbortController().signal, 30);
  await assert.rejects(run(), (err: unknown) => {
    assert.match(String(err), /未找到当前会话/);
    assert.doesNotMatch(String(err), /secret upstream body/);
    return true;
  });
  mode = "redirect"; await assert.rejects(run(), /HTTP 302/); assert.equal(redirected, 1);
  mode = "bad"; await assert.rejects(run(), /有效 JSON/);
  mode = "large"; await assert.rejects(run(), /256 KiB/);
  mode = "timeout"; await assert.rejects(run(), /请求时限/);
});

test("HTTP reads overview, paged sessions, upstreams, upstream test with loopback Origin, and logs", async (t) => {
  const seen: Array<{ method: string | undefined; url: string | undefined; origin: string | undefined }> = [];
  const origin = await startHttpServer(t, (req, res) => {
    seen.push({ method: req.method, url: req.url, origin: req.headers.origin });
    res.setHeader("content-type", "application/json");
    if (req.url === "/__bili/overview") {
      res.end(JSON.stringify({
        version: "0.1.219",
        commit: "9c4e7d4b",
        origin: "127.0.0.1:42001",
        diskVersion: "0.1.219",
        stale: false,
        inFlight: 1,
        blindTunnels: { total: 2 },
        overview: {
          sessions: 3,
          live: 1,
          requests: 18,
          inputTokens: 500000,
          cachedTokens: 420000,
          outputTokens: 12000,
          tokensSaved: 90000,
          grossSavedTotal: 90000,
          netSavedTotal: 80000,
          hasFoldData: true,
          repayTotal: 7000,
          summaryCostTotal: 3000,
          costUsdTotal: 2.5,
          savedUsdTotal: 0.75,
          savedUsdGrossTotal: 0.9,
          foldsTotal: 3,
          hasMoneyData: true,
          hitPct: 84.0,
          blocks: 4,
          byProtocol: [{ protocol: "anthropic", sessions: 3, requests: 18, inputTokens: 500000, cachedTokens: 420000, savedNet: 80000, folds: 3, hitPct: 84.0 }],
          recent: [{ id: "provider-id", title: "Live Pi", protocol: "anthropic", live: true, restored: false, requests: 5, contextTokens: 40000, inputTokens: 100000 }],
          hiddenEmpty: 1,
        },
      }));
      return;
    }
    if (req.url?.startsWith("/__bili/sessions")) {
      res.end(JSON.stringify({
        sessions: [{ id: "provider-id", title: "Live Pi", protocol: "anthropic" }],
        total: 1,
        unfilteredTotal: 3,
        protocols: ["anthropic", "openai"],
        clients: ["pi"],
        page: 2,
        pageSize: 10,
        hiddenEmpty: 1,
      }));
      return;
    }
    if (req.url === "/__bili/upstream") {
      res.end(JSON.stringify({ target: "https://api.anthropic.com", proxy: null, source: "direct", mode: "auto", connected: true, checkedAt: 1700000000000 }));
      return;
    }
    if (req.url === "/__bili/upstreams") {
      res.end(JSON.stringify({ upstreams: [{ host: "api.anthropic.com:443", port: 443, kind: "timeout", count: 2, firstSeen: 1000, lastSeen: 2000, circuit: { state: "open", nextProbeInMs: 15000 } }] }));
      return;
    }
    if (req.url === "/__bili/upstream/test" && req.method === "POST") {
      assert.equal(req.headers.origin, origin);
      res.end(JSON.stringify({ ok: true, status: 200, target: "https://api.anthropic.com", proxy: null }));
      return;
    }
    if (req.url?.startsWith("/__bili/logs")) {
      res.end(JSON.stringify({ path: "/tmp/bili.log", total: 50, shown: 2, omitted: 48, lines: ["line 1", "line 2"], isMatch: [false, true] }));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });

  const f = fixture();
  const ov = await loadOverviewSnapshot(f.paseo, origin, f.preferences, f.controller.signal, readOverview);
  assert.equal(ov.overview.sessions, 3);
  assert.equal(ov.dashboardUrl, `https://client.test:${origin.split(":").at(-1)}/__bili/`);
  assert.equal(ov.paseoLinks["provider-id"]?.agentId, "paseo-id");

  const page = await loadSessionsPage(f.paseo, origin, f.preferences, { q: "Pi", protocol: "anthropic", state: "live", page: 2, pageSize: 10 }, f.controller.signal, readSessions);
  assert.equal(page.total, 1);
  assert.equal(page.unfilteredTotal, 3);
  assert.deepEqual(page.protocols, ["anthropic", "openai"]);
  assert.equal(page.paseoLinks["provider-id"]?.agentId, "paseo-id");

  const ups = await loadUpstreamsSnapshot(origin, f.controller.signal, readUpstreamConfig, readUpstreamsReport);
  assert.equal(ups.target, "https://api.anthropic.com");
  assert.equal(ups.upstreams.length, 1);
  assert.equal(ups.upstreams[0]!.circuit?.state, "open");

  const testRes = await runUpstreamTest(origin, f.controller.signal, postUpstreamTest);
  assert.equal(testRes.ok, true);
  assert.equal(testRes.status, 200);

  const logs = await loadLogsSnapshot(origin, { q: "error", lines: 100 }, f.controller.signal, readLogs);
  assert.equal(logs.shown, 2);
  assert.deepEqual(logs.lines, ["line 1", "line 2"]);
  assert.ok(seen.some((entry) => entry.url === "/__bili/sessions?page=2&pageSize=10&q=Pi&protocol=anthropic&state=live"));
  assert.ok(seen.some((entry) => entry.url === "/__bili/logs?lines=100&q=error"));
});

test("abort stops an active dashboard request", async (t) => {
  const origin = await startHttpServer(t, () => {});
  const controller = new AbortController();
  const pending = readStatus(origin, "s", controller.signal);
  controller.abort();
  await assert.rejects(pending, /已停止/);
});

test("settings register while disabled; business handlers guard cleanup and overview reads never auto-start stopped service", async () => {
  let definition: unknown;
  const handlers = new Map<string, Function>();
  const fm = fakeManager();
  const context = {
    registerSettings: (value: unknown) => {
      definition = value;
      return { read: async () => ({ status: "ready", values: preferencesSchema.parse({}) }) };
    },
    handle: (contract: { name: string }, callback: Function) => handlers.set(contract.name, callback),
    addHook: () => () => {},
  } as unknown as PluginServerContext;

  const stopSettings = contributeSettings(context, fm.manager);
  assert.ok(definition);
  assert.equal(handlers.size, 3);
  assert.equal((await readPreferences()).serverOrigin, "");

  const stopRpc = contributeRpc(context);
  const expectedBusiness = [
    resolveDashboard.name,
    readDashboardOverview.name,
    listBiliSessions.name,
    readBiliUpstreams.name,
    testBiliUpstream.name,
    readBiliLogs.name,
  ];
  for (const name of expectedBusiness) assert.ok(handlers.has(name), `missing ${name}`);
  assert.equal(handlers.size, 3 + expectedBusiness.length);

  const unavailable = { paseo: new Proxy({}, { get() { assert.fail("disabled RPC performed business IO"); } }) };
  for (const name of expectedBusiness) {
    await assert.rejects(async () => handlers.get(name)!({}, unavailable), /未启用或已停止/);
  }

  const stop = contribute(context);
  // Mark managed service as manually stopped: read RPCs must NOT call ensure() / auto-start!
  fm.emit({ phase: "stopped", desired: "stopped", origin: undefined });
  fm.calls.length = 0;
  await assert.rejects(async () => handlers.get(readDashboardOverview.name)!({}, unavailable), /手动停止/);
  await assert.rejects(async () => handlers.get(listBiliSessions.name)!({}, unavailable), /手动停止/);
  await assert.rejects(async () => handlers.get(readBiliUpstreams.name)!({}, unavailable), /手动停止/);
  await assert.rejects(async () => handlers.get(testBiliUpstream.name)!({}, unavailable), /手动停止/);
  await assert.rejects(async () => handlers.get(readBiliLogs.name)!({}, unavailable), /手动停止/);
  assert.equal(fm.calls.some((call) => call.startsWith("ensure:")), false);

  await stop();
  await stop();
  for (const name of expectedBusiness) {
    await assert.rejects(async () => handlers.get(name)!({}, unavailable), /已停止/);
  }

  // A stale declaration cannot attach to a later activation after its own cleanup.
  stopRpc();
  const stopAgain = contribute(context);
  await assert.rejects(async () => handlers.get(readDashboardOverview.name)!({}, unavailable), /已停止/);
  await stopAgain();
  await stopSettings();
  await assert.rejects(readPreferences(), /尚未就绪/);
});
