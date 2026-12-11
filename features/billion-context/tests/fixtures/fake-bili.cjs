#!/usr/bin/env node
// Test-only HTTP process. It never reads Bili config, sessions or user data.
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
if (args[0] !== "start" || args[1] !== "--host" || args[2] !== "127.0.0.1" || args[3] !== "--port" || args[5] !== "--no-auto-update") process.exit(2);
if (process.env.BILI_STRICT_PORT !== "1" || process.env.ACP_AUTO_UPDATE !== "0" || process.env.ACP_AUTO_RESTART_ON_UPDATE !== "0" || process.env.BILI_PARENT_PID || process.env.BILI_LAUNCH_TOKEN) process.exit(3);
const identity = { ok: true, pid: process.pid, instanceId: randomUUID(), startedAt: Date.now(), version: "test-fixture" };
const sampleSession = {
  id: "fixture/session-1",
  title: "Fixture Session",
  protocol: "anthropic",
  upstreamOrigin: "https://api.anthropic.com",
  clientHint: "pi",
  engineLane: "server",
  live: true,
  restored: false,
  requests: 4,
  contextTokens: 32000,
  inputTokens: 120000,
  cachedTokens: 96000,
  outputTokens: 8000,
  tokensSaved: 45000,
  netSaved: 42000,
  savedUsd: 0.42,
  cacheHitPct: 80.0,
  foldCount: 2,
  blocks: 2,
  lastSeen: new Date().toISOString(),
};
const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  response.setHeader("content-type", "application/json");
  if (url.pathname === "/__bili/plugin/manifest") response.end(JSON.stringify({ ok: true, proxy: "billion-context", version: "test-fixture" }));
  else if (url.pathname === "/__bili/health") response.end(JSON.stringify(identity));
  else if (url.pathname === "/__bili/plugin/status" && url.searchParams.get("conversationId")) response.end(JSON.stringify({ ok: true, sessionId: `fixture/${url.searchParams.get("conversationId")}` }));
  else if (url.pathname === "/__bili/overview") response.end(JSON.stringify({
    version: "test-fixture",
    commit: "fixture00",
    origin: request.headers.host || `127.0.0.1:${args[4]}`,
    diskVersion: "test-fixture",
    stale: false,
    inFlight: 0,
    blindTunnels: { total: 0 },
    passthrough: { enabled: false, source: null },
    overview: {
      sessions: 1,
      live: 1,
      requests: 4,
      inputTokens: 120000,
      cachedTokens: 96000,
      outputTokens: 8000,
      tokensSaved: 45000,
      savedEstimated: 0,
      grossSavedTotal: 45000,
      netSavedTotal: 42000,
      hasFoldData: true,
      repayTotal: 2000,
      summaryCostTotal: 1000,
      costUsdTotal: 1.25,
      savedUsdTotal: 0.42,
      savedUsdGrossTotal: 0.50,
      foldsTotal: 2,
      hasMoneyData: true,
      hitPct: 80.0,
      blocks: 2,
      byProtocol: [{ protocol: "anthropic", sessions: 1, requests: 4, inputTokens: 120000, cachedTokens: 96000, savedNet: 42000, folds: 2, hitPct: 80.0, savedUsd: 0.42 }],
      recent: [sampleSession],
      hiddenEmpty: 0,
    },
  }));
  else if (url.pathname === "/__bili/sessions") response.end(JSON.stringify({
    sessions: [sampleSession],
    total: 1,
    unfilteredTotal: 1,
    protocols: ["anthropic"],
    clients: ["pi"],
    page: 1,
    pageSize: 20,
    hiddenEmpty: 0,
  }));
  else if (url.pathname === "/__bili/upstream") response.end(JSON.stringify({
    target: "https://api.anthropic.com",
    proxy: null,
    source: "direct",
    mode: "auto",
    connected: true,
    checkedAt: Date.now(),
  }));
  else if (url.pathname === "/__bili/upstreams") response.end(JSON.stringify({ upstreams: [] }));
  else if (url.pathname === "/__bili/upstream/test" && request.method === "POST") response.end(JSON.stringify({ ok: true, status: 200, target: "https://api.anthropic.com", proxy: null }));
  else if (url.pathname === "/__bili/logs") response.end(JSON.stringify({ path: "/tmp/fake-bili.log", total: 1, shown: 1, omitted: 0, lines: ["[fixture] server ready"] }));
  else { response.statusCode = 404; response.end("{}"); }
});
server.listen(Number(args[4]), "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
