import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { CockpitStateStore } from "../server/state-store";
import { CockpitSecretStore, scrubSecret } from "../server/secret-store";
import { createCliAgentControl } from "../server/cli-control";
import { setCockpitDataDirOverride } from "../server/runtime";
import { generateAiTurnSummary, createHelperArchiveTracker } from "../server/summary-engine";
import { CockpitService } from "../server/service";
import contributeSettings from "../server/settings";
import contributeRpc from "../server/rpc";
import contributeServer from "../server/index";
import {
  autoReadReceiptRpc,
  broadcastMessageRpc,
  cancelBroadcastRpc,
  generateSummaryRpc,
  manageQueueRpc,
  respondPermissionRpc,
  secretSaveRpc,
  secretStatusRpc,
  snapshotRpc,
  updateReceiptRpc,
  watchCockpitSub,
} from "../shared/contracts";
import { createEmptyPersistedState } from "../shared/summary";
import { defaultCockpitPreferences, type CockpitPreferences } from "../shared/settings";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "zeonest-cockpit-test-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function createMockPaseo(options?: {
  timelineByAgent?: Record<string, Array<{ turnId?: string | null; item: Record<string, unknown> }>>;
  agentSnapshots?: Record<string, Record<string, unknown>>;
  sendDelayMs?: number;
  sendFailIds?: Set<string>;
  createHelperDeferred?: { promise: Promise<{ id: string; archive: () => Promise<{ archivedAt: string }>; waitForFinish: () => Promise<unknown>; timeline: { refetch: () => Promise<{ entries: unknown[] }> } }> };
}) {
  const sentMessages: Array<{ agentId: string; text: string; opts?: Record<string, unknown> }> = [];
  const permissionResponses: Array<{ agentId: string; requestId: string; response: Record<string, unknown> }> = [];
  const archivedAgents: string[] = [];
  const archivedWorkspaces: Array<{ workspaceId: string; force?: boolean }> = [];
  const timelineSubscribers = new Map<string, Set<(ev: unknown) => void>>();
  let createdHelpersCount = 0;

  const paseo = {
    hosts: {
      list: async () => ({
        self: { serverId: "srv_local_test", label: "Local" },
        hosts: [],
      }),
    },
    agents: {
      list: async () => ({
        entries: Object.values(options?.agentSnapshots ?? {}).map((snap) => ({ agent: snap })),
      }),
      create: async (input: { background?: boolean; prompt?: string }) => {
        createdHelpersCount += 1;
        if (input.background && options?.createHelperDeferred) {
          return await options.createHelperDeferred.promise;
        }
        const id = `created-agent-${createdHelpersCount}`;
        return {
          id,
          workspaceId: "ws-1",
          waitForFinish: async () => ({
            status: "idle" as const,
            final: null,
            error: null,
            lastMessage: JSON.stringify({
              progress: "完成了本轮修改并通过检查",
              nextStep: "可进行代码审阅",
              suggestedReplies: ["继续提交变更"],
            }),
          }),
          archive: async () => {
            archivedAgents.push(id);
            return { archivedAt: "2027-01-01T00:10:00.000Z" };
          },
          timeline: {
            refetch: async () => ({ entries: [] }),
          },
        };
      },
      ref: (agentId: string) => ({
        id: agentId,
        refresh: async () => {
          const snap = options?.agentSnapshots?.[agentId];
          return snap ? { agent: snap, project: null } : null;
        },
        send: async (text: string, opts?: Record<string, unknown>) => {
          if (options?.sendDelayMs) {
            await new Promise((r) => setTimeout(r, options.sendDelayMs));
          }
          if (options?.sendFailIds?.has(agentId)) {
            throw new Error(`send failed for ${agentId}`);
          }
          sentMessages.push({ agentId, text, opts });
        },
        respondToPermission: async (req: { requestId: string; response: Record<string, unknown> }) => {
          permissionResponses.push({ agentId, requestId: req.requestId, response: req.response });
        },
        archive: async () => {
          archivedAgents.push(agentId);
          return { archivedAt: "2027-01-01T00:10:00.000Z" };
        },
        detach: async () => {},
        reload: async () => null,
        queue: {
          list: async () => ({ items: [] }),
          withdraw: async () => ({ withdrawn: true, item: { messageId: "m1" } }),
          promote: async () => ({ promoted: true }),
        },
        backgroundWork: {
          list: async () => [],
          stop: async () => {},
        },
        timeline: {
          refetch: async () => ({
            entries: options?.timelineByAgent?.[agentId] ?? [],
          }),
          subscribe: (handler: (ev: unknown) => void) => {
            let set = timelineSubscribers.get(agentId);
            if (!set) {
              set = new Set();
              timelineSubscribers.set(agentId, set);
            }
            set.add(handler);
            const unsub = () => {
              set?.delete(handler);
            };
            (unsub as unknown as { ready: Promise<void> }).ready = Promise.resolve();
            return unsub;
          },
        },
      }),
    },
    workspaces: {
      create: async (opts: { title?: string; agent?: unknown }) => ({
        id: "ws-new-wt",
        agents: {
          create: async () => ({ id: "agent-in-wt", workspaceId: "ws-new-wt" }),
        },
        current: () => ({ id: "ws-new-wt", title: opts.title ?? null }),
      }),
      ref: (workspaceId: string) => ({
        id: workspaceId,
        agents: {
          create: async () => ({ id: "agent-created-in-ws", workspaceId }),
        },
        archive: async (opts?: { force?: boolean }) => {
          archivedWorkspaces.push({ workspaceId, force: opts?.force });
          if (!opts?.force && workspaceId === "ws-warn") {
            return {
              requestId: "r1",
              workspaceId,
              archivedAt: null,
              error: null,
              warnings: [{ message: "存在未提交变更", code: "dirty_git" }],
            };
          }
          return {
            requestId: "r2",
            workspaceId,
            archivedAt: "2027-01-01T00:12:00.000Z",
            error: null,
            warnings: [],
          };
        },
      }),
    },
    providers: {
      snapshot: async () => ({
        entries: [
          {
            provider: "pi",
            enabled: true,
            status: "ready",
            models: [{ id: "google-ai-ultra/gemini-4-neon", label: "Gemini 4 Neon" }],
          },
        ],
      }),
    },
  };

  return {
    paseo: paseo as unknown as Parameters<typeof CockpitService.prototype.bindPaseo>[0],
    sentMessages,
    permissionResponses,
    archivedAgents,
    archivedWorkspaces,
    emitTimeline: (agentId: string, ev: unknown) => {
      for (const h of timelineSubscribers.get(agentId) ?? []) h(ev);
    },
    activeTimelineSubCount: () => {
      let total = 0;
      for (const set of timelineSubscribers.values()) total += set.size;
      return total;
    },
  };
}

test("CockpitStateStore enforces 0o700 dir, 0o600 atomic writes, O_NOFOLLOW, and write-time UTF-8 budget", async () => {
  await withTempDir(async (dir) => {
    const store = new CockpitStateStore(dir, { maxWriteBytes: 8 * 1024 });
    const big = createEmptyPersistedState();
    for (let i = 0; i < 30; i += 1) {
      big.agents[`a-${i}`] = {
        updatedAt: `2027-01-01T00:${String(i).padStart(2, "0")}:00.000Z`,
        receipt: {
          readAt: null,
          readTurnId: null,
          unreadVersion: 1,
          keepUnread: i === 0,
          snoozedUntil: null,
          pinned: i === 1,
          flowTag: "none",
          stuckDismissedTurnId: null,
        },
        latestTurnId: `t-${i}`,
        latestTurnEndedAt: null,
        lastError: null,
        deterministicSummary: {
          turnId: `t-${i}`,
          latestReplyExcerpt: "超长中文回复内容".repeat(40),
          latestUserPromptExcerpt: "用户描述".repeat(20),
          touchedFiles: [{ path: "src/超长中文路径/index.ts", kind: "edit" }],
          toolStats: { total: 1, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 },
          lastToolSummary: "edit",
          outcome: "completed",
          errorExcerpt: null,
          extractedAt: "2027-01-01T00:00:00.000Z",
        },
        aiSummary: null,
      };
    }

    await store.save(big);
    const filePath = path.join(dir, "state.json");
    const fileStat = await stat(filePath);
    assert.ok(fileStat.size <= 8 * 1024, `state.json size ${fileStat.size} must fit write budget`);
    assert.equal(fileStat.mode & 0o777, 0o600);

    const loaded = await store.load();
    assert.ok(loaded.agents["a-0"]?.receipt.keepUnread);
    assert.ok(loaded.agents["a-1"]?.receipt.pinned);

    // Symlink must be rejected cleanly on read (falls back to empty safe state without following link)
    const outside = path.join(dir, "outside.json");
    await writeFile(outside, JSON.stringify({ version: 1, agents: {} }));
    const linkDir = path.join(dir, "sub");
    const linkStore = new CockpitStateStore(linkDir);
    await linkStore.save({ version: 1, agents: {} });
    await rm(path.join(linkDir, "state.json"));
    await symlink(outside, path.join(linkDir, "state.json"));
    await assert.rejects(() => linkStore.loadStrictForTest());
  });
});

test("CockpitSecretStore binds API key to (protocol, origin), refuses mismatched origin, and scrubs secrets", async () => {
  await withTempDir(async (dir) => {
    const store = new CockpitSecretStore(dir);
    const saved = await store.save({
      apiKey: "sk-live-super-secret-123456",
      httpProtocol: "openai",
      httpBaseUrl: "https://api.service-a.example/v1",
    });
    assert.equal(saved.hasApiKey, true);
    assert.equal(saved.boundOrigin, "https://api.service-a.example");
    assert.equal(saved.boundProtocol, "openai");
    assert.equal(saved.originMismatch, false);
    assert.ok(saved.maskedPreview && !saved.maskedPreview.includes("super-secret"));

    // Switching endpoint origin flags originMismatch and REFUSES resolving old key
    const mismatchStatus = await store.getStatus({
      httpProtocol: "openai",
      httpBaseUrl: "https://api.service-b.example/v1",
    });
    assert.equal(mismatchStatus.originMismatch, true);

    await assert.rejects(
      () =>
        store.resolveForEndpoint({
          httpProtocol: "openai",
          httpBaseUrl: "https://api.service-b.example/v1",
        }),
      /端点|来源|origin|重新确认/i,
    );

    // Explicit rebind allows migrating saved key intentionally
    const rebound = await store.save({
      apiKey: null,
      httpProtocol: "openai",
      httpBaseUrl: "https://api.service-b.example/v1",
      confirmRebind: true,
    });
    assert.equal(rebound.originMismatch, false);
    assert.equal(rebound.boundOrigin, "https://api.service-b.example");

    const scrubbed = scrubSecret(
      "Request failed with Bearer sk-live-super-secret-123456 on upstream",
      "sk-live-super-secret-123456",
    );
    assert.doesNotMatch(scrubbed, /super-secret/);
    assert.match(scrubbed, /\[REDACTED\]/);
  });
});

test("createCliAgentControl verifies workerPid === process.ppid and validates agentId/title before stop or rename", async () => {
  const calls: Array<{ bin: string; args: string[] }> = [];
  const control = createCliAgentControl({
    homeDir: "/tmp/paseo-test-home",
    expectedWorkerPid: 4242,
    execFileFn: async (bin, args) => {
      calls.push({ bin, args });
      if (args[0] === "daemon" && args[1] === "status") {
        return { stdout: JSON.stringify({ workerPid: 4242 }), stderr: "" };
      }
      return { stdout: JSON.stringify({ ok: true }), stderr: "" };
    },
  });

  await control.stopAgent("agent_abc123");
  await control.renameAgent("agent_abc123", "重构驾驶舱模块");
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[1]?.args.slice(0, 3), ["agent", "stop", "agent_abc123"]);
  assert.deepEqual(calls[3]?.args.slice(0, 5), ["agent", "update", "agent_abc123", "--name", "重构驾驶舱模块"]);

  // Rejects bad agentId or control chars in title
  await assert.rejects(() => control.stopAgent("--evil"));
  await assert.rejects(() => control.renameAgent("agent_abc123", "bad\ntitle"));

  // Rejects workerPid mismatch
  const mismatchControl = createCliAgentControl({
    homeDir: "/tmp/paseo-test-home",
    expectedWorkerPid: 9999,
    execFileFn: async () => ({ stdout: JSON.stringify({ workerPid: 4242 }), stderr: "" }),
  });
  await assert.rejects(() => mismatchControl.stopAgent("agent_abc123"), /workerPid/i);
});

test("CockpitService enforces conditional auto-read, field-level receipt patch, single native permission response, and stale refresh guard", async () => {
  await withTempDir(async (dir) => {
    const mock = createMockPaseo({
      agentSnapshots: {
        "a-1": {
          id: "a-1",
          status: "idle",
          pendingPermissions: [
            {
              id: "perm-old",
              provider: "pi",
              name: "bash",
              kind: "plan",
              title: "实施计划",
              actions: [{ id: "implement", label: "开始实施", behavior: "allow", variant: "primary" }],
            },
          ],
        },
      },
    });
    const service = new CockpitService({
      dataDir: dir,
      getPreferences: () => defaultCockpitPreferences,
      notify: async () => ({ status: "sent" as const, notificationId: "n1" }),
    });
    await service.start();
    service.bindPaseo(mock.paseo);

    // Turn 1 ends -> unreadVersion becomes 1
    await service.handleTurnAfter({
      agent: { id: "a-1", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "T", background: false, metadata: {} },
      turnId: "turn-1",
      outcome: { kind: "completed" },
    });
    const snap1 = service.getSnapshot();
    const v1 = snap1.ledgers["a-1"]!.receipt.unreadVersion;
    assert.ok(v1 >= 1);

    // Field-level patch sets pinned & flowTag without losing unread state
    await service.updateReceipt({ agentId: "a-1", pinned: true, flowTag: "reviewing" });
    // Turn 2 finishes before Client A's 2s auto-read fires!
    await service.handleTurnAfter({
      agent: { id: "a-1", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "T", background: false, metadata: {} },
      turnId: "turn-2",
      outcome: { kind: "completed" },
    });

    // Stale auto-read carrying v1 MUST be rejected (does not clear unseen turn-2!)
    const staleRes = await service.autoReadReceipt({
      agentId: "a-1",
      expectedUnreadVersion: v1,
      expectedTurnId: "turn-1",
    });
    assert.equal(staleRes.applied, false);

    // Fresh auto-read carrying current version succeeds and preserves pinned & flowTag!
    const v2 = service.getSnapshot().ledgers["a-1"]!.receipt.unreadVersion;
    const freshRes = await service.autoReadReceipt({
      agentId: "a-1",
      expectedUnreadVersion: v2,
      expectedTurnId: "turn-2",
    });
    assert.equal(freshRes.applied, true);
    assert.equal(freshRes.receipt.pinned, true);
    assert.equal(freshRes.receipt.flowTag, "reviewing");

    // Permission before -> native selectedActionId response -> submitted pending confirmation -> permission after clears it
    await service.handlePermissionBefore({
      agent: { id: "a-1", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "T", background: false, metadata: {} },
      request: {
        id: "perm-live",
        provider: "pi",
        name: "plan",
        kind: "plan",
        title: "确认执行",
        actions: [{ id: "implement", label: "确认执行", behavior: "allow", variant: "primary" }],
      },
    });
    const permRes = await service.respondPermission({
      agentId: "a-1",
      requestId: "perm-live",
      behavior: "allow",
      selectedActionId: "implement",
    });
    assert.equal(permRes.status, "submitted");
    assert.equal(mock.permissionResponses[0]?.response.selectedActionId, "implement");
    // Still present as submitted until permission.after confirms!
    assert.ok(
      service.getSnapshot().ledgers["a-1"]!.pendingPermissions.find((p) => p.id === "perm-live")?.submittedAt,
    );

    await service.handlePermissionAfter({
      agent: { id: "a-1", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "T", background: false, metadata: {} },
      requestId: "perm-live",
      resolution: { behavior: "allow", selectedActionId: "implement" },
    });
    assert.equal(
      service.getSnapshot().ledgers["a-1"]!.pendingPermissions.some((p) => p.id === "perm-live"),
      false,
    );

    await service.dispose();
  });
});

test("CockpitService tracks mid-turn progress via timeline subscription, pauses stuck during permission, and binds delayed AI summary to turnId + archives helper even if create resolves after dispose", async () => {
  await withTempDir(async (dir) => {
    let resolveHelper!: (val: {
      id: string;
      archive: () => Promise<{ archivedAt: string }>;
      waitForFinish: () => Promise<unknown>;
      timeline: { refetch: () => Promise<{ entries: unknown[] }> };
    }) => void;
    const helperDeferred = new Promise<{
      id: string;
      archive: () => Promise<{ archivedAt: string }>;
      waitForFinish: () => Promise<unknown>;
      timeline: { refetch: () => Promise<{ entries: unknown[] }> };
    }>((r) => {
      resolveHelper = r;
    });

    const timelineByAgent: Record<string, Array<{ turnId?: string | null; item: Record<string, unknown> }>> = {
      "a-turn": [
        { turnId: "turn-B", item: { type: "assistant_message", text: "这是新轮次 B，绝不能写给 A" } },
      ],
    };

    const mock = createMockPaseo({
      timelineByAgent,
      createHelperDeferred: { promise: helperDeferred },
    });

    let prefs: CockpitPreferences = {
      ...defaultCockpitPreferences,
      aiSummaryEnabled: true,
      aiDelaySeconds: 2,
    };

    const service = new CockpitService({
      dataDir: dir,
      getPreferences: () => prefs,
      notify: async () => ({ status: "sent" as const, notificationId: "n1" }),
      aiDelayOverrideMs: 25,
    });
    await service.start();
    service.bindPaseo(mock.paseo);

    // Turn before opens active timeline subscription and tracks distinct callId failures
    await service.handleTurnBefore({
      agent: { id: "a-turn", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "T", background: false, metadata: {} },
      turnId: "turn-A",
    });
    assert.equal(mock.activeTimelineSubCount(), 1);

    mock.emitTimeline("a-turn", {
      agentId: "a-turn",
      event: {
        type: "timeline",
        turnId: "turn-A",
        item: { type: "tool_call", callId: "c1", name: "bash", status: "failed", error: "e1", detail: { type: "shell", command: "npm test" } },
      },
    });
    // Repeat event for same callId c1 must NOT increment consecutiveErrorCount!
    mock.emitTimeline("a-turn", {
      agentId: "a-turn",
      event: {
        type: "timeline",
        turnId: "turn-A",
        item: { type: "tool_call", callId: "c1", name: "bash", status: "failed", error: "e1", detail: { type: "shell", command: "npm test" } },
      },
    });
    assert.equal(service.getSnapshot().ledgers["a-turn"]?.activeTurn?.consecutiveErrorCount, 1);

    // Turn A finishes, timeline ONLY has turn-B -> delayed AI summary MUST skip (zero cross-turn bleed!)
    await service.handleTurnAfter({
      agent: { id: "a-turn", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "T", background: false, metadata: {} },
      turnId: "turn-A",
      outcome: { kind: "completed" },
    });
    assert.equal(mock.activeTimelineSubCount(), 0);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(service.getSnapshot().ledgers["a-turn"]?.aiSummary, null);

    // Now test P0 #2: helper creation still pending when dispose() starts -> MUST STILL ARCHIVE!
    timelineByAgent["a-turn"] = [
      { turnId: "turn-C", item: { type: "assistant_message", text: "本轮 C 已完成全部任务" } },
    ];
    await service.handleTurnAfter({
      agent: { id: "a-turn", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "T", background: false, metadata: {} },
      turnId: "turn-C",
      outcome: { kind: "completed" },
    });
    // Wait until delayed trigger kicks off agents.create()
    await new Promise((r) => setTimeout(r, 50));

    let lateHelperArchived = false;
    const disposePromise = service.dispose();
    // Helper creation resolves AFTER dispose() began!
    resolveHelper({
      id: "late-helper-99",
      waitForFinish: async () => ({ status: "idle", final: null, error: null, lastMessage: "{}" }),
      timeline: { refetch: async () => ({ entries: [] }) },
      archive: async () => {
        lateHelperArchived = true;
        return { archivedAt: "2027-01-01T00:15:00.000Z" };
      },
    });
    await disposePromise;
    assert.equal(lateHelperArchived, true, "helper created after dispose started MUST be archived in Phase 3 cleanup");
  });
});

test("CockpitService broadcast uses explicit queue for all targets, isolates partial errors, supports cancellation, and workspace archive surfaces warnings", async () => {
  await withTempDir(async (dir) => {
    const mock = createMockPaseo({
      sendDelayMs: 30,
      sendFailIds: new Set(["a-fail"]),
      agentSnapshots: {
        "a-1": { id: "a-1", status: "idle", pendingPermissions: [] },
        "a-fail": { id: "a-fail", status: "idle", pendingPermissions: [] },
        "a-3": { id: "a-3", status: "running", pendingPermissions: [] },
      },
    });
    const service = new CockpitService({
      dataDir: dir,
      getPreferences: () => defaultCockpitPreferences,
      notify: async () => ({ status: "sent" as const, notificationId: "n1" }),
    });
    await service.start();
    service.bindPaseo(mock.paseo);

    // Default mode="queue" passes explicit activeTurnBehavior="queue" to EVERY target (even idle!)
    const res = await service.broadcastMessage({
      broadcastId: "b-1",
      agentIds: ["a-1", "a-fail", "a-1", "a-3"], // includes duplicate a-1
      text: "请汇报当前进度",
      mode: "queue",
    });
    assert.equal(res.results.length, 3, "duplicates must be deduplicated");
    assert.equal(res.results.find((r) => r.agentId === "a-1")?.status, "submitted");
    assert.equal(res.results.find((r) => r.agentId === "a-fail")?.status, "error");
    assert.equal(res.results.find((r) => r.agentId === "a-3")?.status, "submitted");
    for (const msg of mock.sentMessages) {
      assert.equal(msg.opts?.activeTurnBehavior, "queue");
    }

    // skip_running re-checks latest snapshot and skips running a-3
    const skipRes = await service.broadcastMessage({
      broadcastId: "b-2",
      agentIds: ["a-1", "a-3"],
      text: "仅空闲接收",
      mode: "skip_running",
    });
    assert.equal(skipRes.results.find((r) => r.agentId === "a-3")?.status, "skipped");

    // Broadcast cancellation stops remaining queued targets
    const cancelTargets = ["a-1", "a-2", "a-3", "a-4", "a-5", "a-6", "a-7", "a-8"];
    const cancelPromise = service.broadcastMessage({
      broadcastId: "b-cancel",
      agentIds: cancelTargets,
      text: "即将被取消的广播",
      mode: "queue",
    });
    assert.equal(service.cancelBroadcast("b-cancel"), true);
    const cancelRes = await cancelPromise;
    assert.ok(
      cancelRes.results.some((r) => r.status === "canceled"),
      "canceling an in-flight broadcast marks remaining targets canceled",
    );

    // Workspace archive exposes warnings before force=true
    const blocked = await service.archiveWorkspace({ workspaceId: "ws-warn", force: false });
    assert.equal(blocked.archivedAt, null);
    assert.equal(blocked.warnings.length, 1);
    const forced = await service.archiveWorkspace({ workspaceId: "ws-warn", force: true });
    assert.ok(forced.archivedAt);

    await service.dispose();
  });
});

test("HTTP summary enforces redirect: error and origin-bound secrets", async () => {
  await withTempDir(async (dir) => {
    const secretStore = new CockpitSecretStore(dir);
    await secretStore.save({
      apiKey: "sk-secret-abc123456",
      httpProtocol: "openai",
      httpBaseUrl: "https://api.origin-a.example/v1",
    });

    let seenRedirect: string | undefined;
    const summary = await generateAiTurnSummary({
      paseo: null,
      secretStore,
      preferences: {
        ...defaultCockpitPreferences,
        aiSummaryEnabled: true,
        aiSummaryEngine: "http",
        httpProtocol: "openai",
        httpBaseUrl: "https://api.origin-a.example/v1",
        httpModel: "gpt-mini",
      },
      agentTitle: "测试",
      workspaceName: "ws",
      agentProvider: null,
      agentModel: null,
      agentCwd: dir,
      summary: {
        turnId: "t1",
        latestUserPromptExcerpt: "修 bug",
        latestReplyExcerpt: "已修复并验证",
        touchedFiles: [],
        toolStats: { total: 1, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 },
        lastToolSummary: "edit",
        outcome: "completed",
        errorExcerpt: null,
        extractedAt: "2027-01-01T00:00:00.000Z",
      },
      signal: new AbortController().signal,
      helperTracker: createHelperArchiveTracker(),
      fetchFn: (async (_url: unknown, init?: RequestInit) => {
        seenRedirect = init?.redirect;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    progress: "修复完成",
                    nextStep: "准备合并",
                    suggestedReplies: ["提交 PR"],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });

    assert.equal(seenRedirect, "error");
    assert.equal(summary.progress, "修复完成");

    // Different origin must fail BEFORE calling fetch!
    let fetchCalled = false;
    await assert.rejects(
      () =>
        generateAiTurnSummary({
          paseo: null,
          secretStore,
          preferences: {
            ...defaultCockpitPreferences,
            aiSummaryEnabled: true,
            aiSummaryEngine: "http",
            httpProtocol: "openai",
            httpBaseUrl: "https://api.origin-b.example/v1",
            httpModel: "gpt-mini",
          },
          agentTitle: "测试",
          workspaceName: "ws",
          agentProvider: null,
          agentModel: null,
          agentCwd: dir,
          summary: {
            turnId: "t1",
            latestUserPromptExcerpt: "修 bug",
            latestReplyExcerpt: "已修复并验证",
            touchedFiles: [],
            toolStats: { total: 1, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 },
            lastToolSummary: "edit",
            outcome: "completed",
            errorExcerpt: null,
            extractedAt: "2027-01-01T00:00:00.000Z",
          },
          signal: new AbortController().signal,
          helperTracker: createHelperArchiveTracker(),
          fetchFn: (async () => {
            fetchCalled = true;
            return new Response("{}", { status: 200 });
          }) as typeof fetch,
        }),
      /不匹配|重新确认/,
    );
    assert.equal(fetchCalled, false);
  });
});

test("server/rpc.ts rejects all business RPCs and watch subscriptions when disabled or after cleanup, while server/settings.ts works disabled", async () => {
  await withTempDir(async (dir) => {
    setCockpitDataDirOverride(dir);
    try {
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      let settingsRegistered = 0;
      const hooks: string[] = [];

      const mockServer = {
        registerSettings: () => {
          settingsRegistered += 1;
          return {
            read: async () => ({ status: "ready", revision: "1", values: defaultCockpitPreferences }),
            subscribe: () => () => {},
          };
        },
        handle: (contract: { name: string }, handler: (...args: unknown[]) => unknown) => {
          handlers.set(contract.name, handler);
        },
        addHook: (name: string) => {
          hooks.push(name);
          return () => {};
        },
        notifications: {
          send: async () => ({ status: "sent", notificationId: "n1" }),
        },
      } as unknown as PluginServerContext;

      const stopSettings = contributeSettings(mockServer);
      const stopRpc = contributeRpc(mockServer);
      assert.equal(settingsRegistered, 1);

      // Settings RPC works while disabled
      const secretStatusHandler = handlers.get(secretStatusRpc.name)!;
      const status = await secretStatusHandler({}, { paseo: createMockPaseo().paseo });
      assert.equal((status as { hasApiKey: boolean }).hasApiKey, false);

      // Business RPCs and watch MUST reject while disabled
      const snapHandler = handlers.get(snapshotRpc.name)!;
      await assert.rejects(async () => snapHandler({}, { paseo: createMockPaseo().paseo }));

      const watchHandler = handlers.get(watchCockpitSub.name)!;
      await assert.rejects(async () =>
        watchHandler({}, {
          paseo: createMockPaseo().paseo,
          push: async () => {},
          signal: new AbortController().signal,
        }),
      );

      // Verify remaining key RPC contracts are synchronously registered
      for (const rpc of [
        updateReceiptRpc,
        autoReadReceiptRpc,
        respondPermissionRpc,
        broadcastMessageRpc,
        cancelBroadcastRpc,
        generateSummaryRpc,
        secretSaveRpc,
      ]) {
        assert.ok(handlers.has(rpc.name), `missing sync registration for ${rpc.name}`);
      }

      // Enable server, then disable and verify rejection again
      const stopServer = contributeServer(mockServer);
      assert.ok(hooks.includes("agent.turn.before"));
      assert.ok(hooks.includes("agent.turn.after"));
      assert.ok(hooks.includes("agent.permission.before"));
      assert.ok(hooks.includes("agent.permission.after"));

      const okSnap = await snapHandler({}, { paseo: createMockPaseo().paseo });
      assert.ok(okSnap && typeof okSnap === "object");

      await stopServer();
      await assert.rejects(async () => snapHandler({}, { paseo: createMockPaseo().paseo }));

      await stopRpc();
      await stopSettings();
      await assert.rejects(async () => secretStatusHandler({}, { paseo: createMockPaseo().paseo }));
    } finally {
      setCockpitDataDirOverride(null);
    }
  });
});

test("review regressions (server): P0-1 mid-wait helper archive, P0-2 delayed load barrier, P0-3 turn-switch summary isolation, P0-4 draft key & empty URL, P1-3/4/5/6/7/8/9/12", async () => {
  await withTempDir(async (dir) => {
    // 1. [P0-1] Helper created & currently stuck in waitForFinish() when dispose() runs MUST still archive immediately!
    let waitHelperArchived = false;
    let resolveWait!: (val: unknown) => void;
    const neverEndingWait = new Promise((r) => {
      resolveWait = r;
    });
    const waitMock = createMockPaseo({
      timelineByAgent: {
        "a-wait": [{ turnId: "t1", item: { type: "assistant_message", text: "完成任务" } }],
      },
      createHelperDeferred: {
        promise: Promise.resolve({
          id: "helper-in-wait",
          waitForFinish: () => neverEndingWait,
          timeline: { refetch: async () => ({ entries: [] }) },
          archive: async () => {
            waitHelperArchived = true;
            return { archivedAt: "2027-01-01T00:20:00.000Z" };
          },
        }),
      },
    });
    const waitSvc = new CockpitService({
      dataDir: path.join(dir, "p0-1"),
      getPreferences: () => ({ ...defaultCockpitPreferences, aiSummaryEnabled: true }),
      aiDelayOverrideMs: 10,
    });
    await waitSvc.start();
    waitSvc.bindPaseo(waitMock.paseo);
    await waitSvc.handleTurnAfter({
      agent: { id: "a-wait", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "W", background: false, metadata: {} },
      turnId: "t1",
      outcome: { kind: "completed" },
    });
    await new Promise((r) => setTimeout(r, 40));
    await waitSvc.dispose();
    assert.equal(waitHelperArchived, true, "helper mid waitForFinish() MUST be archived before dispose finishes");
    resolveWait({ status: "timeout", final: null, error: null, lastMessage: null });

    // 2. [P0-2] Delayed stateStore.load() interleaved with updateReceipt & watch MUST NOT overwrite new receipt!
    const p02Dir = path.join(dir, "p0-2");
    const preStore = new CockpitStateStore(p02Dir);
    const seed = createEmptyPersistedState();
    seed.agents["a-race"] = {
      updatedAt: "2027-01-01T00:00:00.000Z",
      receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
      latestTurnId: "t-old",
      latestTurnEndedAt: null,
      lastError: null,
      deterministicSummary: null,
      aiSummary: null,
    };
    await preStore.save(seed);

    let releaseLoad!: () => void;
    const loadGate = new Promise<void>((r) => {
      releaseLoad = r;
    });
    const slowStore = new CockpitStateStore(p02Dir);
    const origLoad = slowStore.load.bind(slowStore);
    slowStore.load = async () => {
      await loadGate;
      return origLoad();
    };
    const raceSvc = new CockpitService({
      dataDir: p02Dir,
      stateStore: slowStore,
      getPreferences: () => defaultCockpitPreferences,
    });
    const watchEvents: unknown[] = [];
    const subCtrl = new AbortController();
    const unsubWatch = raceSvc.subscribeWatch(async (ev) => {
      watchEvents.push(ev);
    }, subCtrl.signal);
    const startP = raceSvc.start();
    const updateP = raceSvc.updateReceipt({ agentId: "a-race", pinned: true, keepUnread: true });
    releaseLoad();
    await Promise.all([startP, updateP]);
    assert.equal(raceSvc.getSnapshot().ledgers["a-race"]?.receipt.pinned, true);
    assert.equal(raceSvc.getSnapshot().ledgers["a-race"]?.receipt.keepUnread, true);
    assert.ok(watchEvents.length >= 1, "early watch subscriber receives hydrated ledger");
    unsubWatch();
    // [P1-7] Immediate dispose within 150ms debounce MUST flush accepted receipt durably to disk!
    await raceSvc.dispose();
    const persistedAfterDispose = await preStore.load();
    assert.equal(persistedAfterDispose.agents["a-race"]?.receipt.pinned, true);

    // 3. [P0-3] Turn switch clears old summaries & completion notification never leaks Turn A excerpt!
    const notices: Array<{ title: string; body: string }> = [];
    const p03Mock = createMockPaseo({
      timelineByAgent: {
        "a-turn": [{ turnId: "turn-A", item: { type: "assistant_message", text: "TURN_A_SECRET_REPLY" } }],
      },
    });
    const p03Svc = new CockpitService({
      dataDir: path.join(dir, "p0-3"),
      getPreferences: () => ({ ...defaultCockpitPreferences, notifyOnFinish: true }),
      notify: async (input) => {
        notices.push({ title: input.title, body: input.body });
        return { status: "sent", notificationId: "n" };
      },
    });
    await p03Svc.start();
    p03Svc.bindPaseo(p03Mock.paseo);
    await p03Svc.handleTurnAfter({
      agent: { id: "a-turn", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "T", background: false, metadata: {} },
      turnId: "turn-A",
      outcome: { kind: "completed" },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.match(p03Svc.getSnapshot().ledgers["a-turn"]?.deterministicSummary?.latestReplyExcerpt ?? "", /TURN_A_SECRET_REPLY/);

    // Start Turn B -> immediately clears Turn A summary; Turn B completes -> notification MUST NOT contain TURN_A_SECRET_REPLY!
    await p03Svc.handleTurnBefore({
      agent: { id: "a-turn", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "T", background: false, metadata: {} },
      turnId: "turn-B",
    });
    assert.equal(p03Svc.getSnapshot().ledgers["a-turn"]?.deterministicSummary, null);
    notices.length = 0;
    await p03Svc.handleTurnAfter({
      agent: { id: "a-turn", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "T", background: false, metadata: {} },
      turnId: "turn-B",
      outcome: { kind: "completed" },
    });
    assert.ok(notices.length === 1);
    assert.doesNotMatch(notices[0]!.body, /TURN_A_SECRET_REPLY/);
    await p03Svc.dispose();

    // 4. [P0-4] Draft API key origin mismatch & empty HTTP URL rejection
    const secretStore = new CockpitSecretStore(path.join(dir, "p0-4"));
    await assert.rejects(
      () =>
        secretStore.resolveForEndpoint({
          httpProtocol: "openai",
          httpBaseUrl: "https://api.evil.example/v1",
          draftApiKey: "sk-draft-12345678",
          draftApiKeyProtocol: "openai",
          draftApiKeyOrigin: "https://api.good.example",
        }),
      /不匹配/,
    );

    // 5. [P1-3, P1-4, P1-5, P1-6, P1-8, P1-9, P1-12]
    let sendResolve!: () => void;
    const sendGate = new Promise<void>((r) => {
      sendResolve = r;
    });
    let permSubmitCalls = 0;
    let refreshThrows = false;
    const edgePaseo = {
      hosts: { list: async () => ({ self: { serverId: "srv-e", label: "E" }, hosts: [] }) },
      agents: {
        list: async () => ({ entries: [] }),
        ref: (agentId: string) => ({
          id: agentId,
          refresh: async () => {
            if (refreshThrows) throw new Error("network down");
            if (agentId === "a-null") return null;
            return { agent: { id: agentId, status: "idle", pendingPermissions: [] }, project: null };
          },
          send: async () => {
            await sendGate;
          },
          respondToPermission: async () => {
            permSubmitCalls += 1;
            await new Promise((r) => setTimeout(r, 20));
          },
          queue: {
            list: async () => ({ items: [] }),
            withdraw: async () => ({ withdrawn: false as const, reason: "already_dispatching" as const }),
            promote: async () => ({ promoted: false as const, reason: "not_found" as const }),
          },
          backgroundWork: {
            list: async () => [{ id: "bg-1", kind: "shell", title: "watch" }],
            stop: async () => {
              throw new Error("should not stop after dispose");
            },
          },
          timeline: {
            refetch: async () => ({ entries: [] }),
            subscribe: () => () => {},
          },
        }),
      },
      workspaces: { ref: () => ({ archive: async () => ({ archivedAt: null, error: null, warnings: [] }) }) },
      providers: { snapshot: async () => ({ entries: [] }) },
    } as unknown as Parameters<typeof CockpitService.prototype.bindPaseo>[0];

    const edgeSvc = new CockpitService({
      dataDir: path.join(dir, "edges"),
      getPreferences: () => defaultCockpitPreferences,
    });
    await edgeSvc.start();
    edgeSvc.bindPaseo(edgePaseo);

    // P1-5: unstructured question & >1600-char shell command set requiresNativeUi=true; plan preserves planText
    await edgeSvc.handlePermissionBefore({
      agent: { id: "a-perm", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "P", background: false, metadata: {} },
      request: { id: "q-1", provider: "pi", name: "ask_user", kind: "question", title: "请选择架构" },
    });
    await edgeSvc.handlePermissionBefore({
      agent: { id: "a-perm", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "P", background: false, metadata: {} },
      request: {
        id: "cmd-long",
        provider: "pi",
        name: "bash",
        kind: "tool",
        detail: { type: "shell", command: "echo " + "x".repeat(1700) },
      },
    });
    await edgeSvc.handlePermissionBefore({
      agent: { id: "a-perm", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "P", background: false, metadata: {} },
      request: {
        id: "plan-1",
        provider: "pi",
        name: "plan",
        kind: "plan",
        detail: { type: "plan", text: "1. 更新契约\n2. 补齐回归单测" },
      },
    });
    const perms = edgeSvc.getSnapshot().ledgers["a-perm"]!.pendingPermissions;
    assert.equal(perms.find((p) => p.id === "q-1")?.requiresNativeUi, true);
    assert.equal(perms.find((p) => p.id === "cmd-long")?.commandTruncated, true);
    assert.equal(perms.find((p) => p.id === "cmd-long")?.requiresNativeUi, true);
    assert.match(perms.find((p) => p.id === "plan-1")?.planText ?? "", /更新契约/);

    // P1-4: duplicate concurrent respondPermission submits only ONCE; refresh error throws instead of already_resolved
    await Promise.all([
      edgeSvc.respondPermission({ agentId: "a-perm", requestId: "plan-1", behavior: "allow" }),
      edgeSvc.respondPermission({ agentId: "a-perm", requestId: "plan-1", behavior: "allow" }),
    ]);
    assert.equal(permSubmitCalls, 1);

    refreshThrows = true;
    await assert.rejects(
      () => edgeSvc.respondPermission({ agentId: "a-perm", requestId: "missing-id", behavior: "allow" }),
      /network down/,
    );

    // P1-9: skip_running with refresh failure OR null snapshot returns error and NEVER sends!
    const skipErr = await edgeSvc.broadcastMessage({
      broadcastId: "b-skip-err",
      agentIds: ["a-perm", "a-null"],
      text: "hi",
      mode: "skip_running",
    });
    assert.equal(skipErr.results[0]?.status, "error");
    refreshThrows = false;
    const skipNull = await edgeSvc.broadcastMessage({
      broadcastId: "b-skip-null",
      agentIds: ["a-null"],
      text: "hi",
      mode: "skip_running",
    });
    assert.equal(skipNull.results[0]?.status, "error");

    // P1-3: concurrent keepUnread set during in-flight sendMessage MUST survive send completion!
    const sendP = edgeSvc.sendMessage({ agentId: "a-send", text: "follow up", activeTurnBehavior: "queue" });
    await edgeSvc.updateReceipt({ agentId: "a-send", keepUnread: true });
    sendResolve();
    await sendP;
    assert.equal(edgeSvc.getSnapshot().ledgers["a-send"]?.receipt.keepUnread, true);

    // P1-3: autoReadReceipt rejects null -> turn-1 mismatch
    await edgeSvc.handleTurnAfter({
      agent: { id: "a-ar", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "AR", background: false, metadata: {} },
      turnId: "turn-1",
      outcome: { kind: "completed" },
    });
    const arVer = edgeSvc.getSnapshot().ledgers["a-ar"]!.receipt.unreadVersion;
    const arNullMismatch = await edgeSvc.autoReadReceipt({
      agentId: "a-ar",
      expectedUnreadVersion: arVer,
      expectedTurnId: null,
    });
    assert.equal(arNullMismatch.applied, false);

    // P1-12: manageQueue propagates withdrawn:false / promoted:false reasons
    const wRes = await edgeSvc.manageQueue({ action: "withdraw", agentId: "a-perm", messageId: "m1" });
    assert.deepEqual(wRes, { ok: false, reason: "already_dispatching" });
    const pRes = await edgeSvc.manageQueue({ action: "promote", agentId: "a-perm", messageId: "m1", behavior: "steer" });
    assert.deepEqual(pRes, { ok: false, reason: "not_found" });

    // P1-8: CLI stops before side effect if isAlive becomes false during workerPid preflight
    let alive = true;
    const cliCalls: string[] = [];
    const guardedCli = createCliAgentControl({
      homeDir: dir,
      expectedWorkerPid: 111,
      execFileFn: async (_bin, args) => {
        cliCalls.push(args.join(" "));
        alive = false; // dispose happens during daemon status check!
        return { stdout: JSON.stringify({ workerPid: 111 }), stderr: "" };
      },
    });
    await assert.rejects(() => guardedCli.stopAgent("agent_1", () => alive), /已停止/);
    assert.equal(cliCalls.length, 1, "must NOT execute agent stop after becoming disposed during preflight");

    await edgeSvc.dispose();
  });
});

test("review round-2 regressions (server): cold-start turn correction, conflicting/failing permission dedup, concurrent brief authority guard, long plan requiresNativeUi, and stuck probe/recovery races", async () => {
  await withTempDir(async (dir) => {
    // 1. [R2-P0] Cold-loaded Turn A summary & AI summary MUST be corrected to Turn B on enrich / brief!
    const coldDir = path.join(dir, "r2-cold");
    const seedStore = new CockpitStateStore(coldDir);
    const seed = createEmptyPersistedState();
    seed.agents["a-cold"] = {
      updatedAt: "2027-01-01T00:00:00.000Z",
      receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null },
      latestTurnId: "turn-A",
      latestTurnEndedAt: "2027-01-01T00:00:00.000Z",
      lastError: null,
      deterministicSummary: {
        turnId: "turn-A",
        latestReplyExcerpt: "OLD_TURN_A_REPLY",
        latestUserPromptExcerpt: "",
        touchedFiles: [],
        toolStats: { total: 1, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 },
        lastToolSummary: "edit",
        outcome: "completed",
        errorExcerpt: null,
        extractedAt: "2027-01-01T00:00:00.000Z",
      },
      aiSummary: {
        turnId: "turn-A",
        progress: "OLD_TURN_A_AI",
        nextStep: "old",
        suggestedReplies: ["old reply"],
        engine: "paseo",
        model: "m",
        generatedAt: "2027-01-01T00:00:00.000Z",
      },
    };
    await seedStore.save(seed);

    const coldMock = createMockPaseo({
      agentSnapshots: { "a-cold": { id: "a-cold", status: "idle", pendingPermissions: [] } },
      timelineByAgent: {
        "a-cold": [{ turnId: "turn-B", item: { type: "assistant_message", text: "FRESH_TURN_B_REPLY" } }],
      },
    });
    const coldSvc = new CockpitService({
      dataDir: coldDir,
      getPreferences: () => defaultCockpitPreferences,
    });
    await coldSvc.start();
    coldSvc.bindPaseo(coldMock.paseo);
    await coldSvc.enrichAgents(["a-cold"]);
    const coldLedger = coldSvc.getSnapshot().ledgers["a-cold"]!;
    assert.equal(coldLedger.latestTurnId, "turn-B");
    assert.match(coldLedger.deterministicSummary?.latestReplyExcerpt ?? "", /FRESH_TURN_B_REPLY/);
    assert.equal(coldLedger.aiSummary, null, "stale Turn-A AI summary must be cleared when Turn-B discovered");
    await coldSvc.dispose();

    // 2. [R2-P1-3 & R2-P1-4 & R2-P1-5] Conflicting & failing permission dedup + concurrent brief authority guard + long plan requiresNativeUi
    let permFailGateResolve!: () => void;
    const permFailGate = new Promise<void>((r) => { permFailGateResolve = r; });
    let slowQueueResolve!: () => void;
    const slowQueueGate = new Promise<void>((r) => { slowQueueResolve = r; });
    let briefCallNo = 0;

    const r2Paseo = {
      hosts: { list: async () => ({ self: { serverId: "srv-r2", label: "R2" }, hosts: [] }) },
      agents: {
        list: async () => ({ entries: [] }),
        ref: (agentId: string) => ({
          id: agentId,
          refresh: async () => {
            briefCallNo += 1;
            if (briefCallNo === 1) {
              return {
                agent: {
                  id: agentId,
                  status: "idle",
                  pendingPermissions: [{ id: "p-stale", provider: "pi", name: "bash", kind: "tool", title: "old" }],
                },
                project: null,
              };
            }
            return {
              agent: { id: agentId, status: "idle", pendingPermissions: [] },
              project: null,
            };
          },
          respondToPermission: async () => {
            await permFailGate;
            throw new Error("daemon rejected permission");
          },
          queue: {
            list: async () => {
              if (briefCallNo === 1) await slowQueueGate;
              return { items: [] };
            },
            withdraw: async () => ({ withdrawn: true, item: { messageId: "m" } }),
            promote: async () => ({ promoted: true }),
          },
          backgroundWork: { list: async () => [], stop: async () => {} },
          timeline: { refetch: async () => ({ entries: [] }), subscribe: () => () => {} },
        }),
      },
      workspaces: { ref: () => ({ archive: async () => ({ archivedAt: null, error: null, warnings: [] }) }) },
      providers: { snapshot: async () => ({ entries: [] }) },
    } as unknown as Parameters<typeof CockpitService.prototype.bindPaseo>[0];

    const r2Svc = new CockpitService({
      dataDir: path.join(dir, "r2-perm"),
      getPreferences: () => defaultCockpitPreferences,
    });
    await r2Svc.start();
    r2Svc.bindPaseo(r2Paseo);

    // Long plan (>1600 chars) MUST set requiresNativeUi=true (R2-P1-5)
    await r2Svc.handlePermissionBefore({
      agent: { id: "a-plan", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "Plan", background: false, metadata: {} },
      request: {
        id: "plan-long",
        provider: "pi",
        name: "plan",
        kind: "plan",
        detail: { type: "plan", text: "计划步骤\n".repeat(500) },
      },
    });
    assert.equal(r2Svc.getSnapshot().ledgers["a-plan"]?.pendingPermissions[0]?.requiresNativeUi, true);

    // Conflicting concurrent decision rejects immediately; identical concurrent decision propagates failure (R2-P1-3)!
    const allowP1 = r2Svc.respondPermission({ agentId: "a-plan", requestId: "plan-long", behavior: "allow" });
    const allowP2 = r2Svc.respondPermission({ agentId: "a-plan", requestId: "plan-long", behavior: "allow" });
    await assert.rejects(
      () => r2Svc.respondPermission({ agentId: "a-plan", requestId: "plan-long", behavior: "deny" }),
      /冲突/,
    );
    permFailGateResolve();
    await assert.rejects(() => allowP1, /daemon rejected permission/);
    await assert.rejects(() => allowP2, /daemon rejected permission/);

    // Concurrent getAgentBrief: old request #1 (has p-stale + slow queue) finishes AFTER newer #2 (empty) -> p-stale MUST NOT resurrect (R2-P1-4)!
    const brief1P = r2Svc.getAgentBrief("a-race-perm", false);
    const brief2P = r2Svc.getAgentBrief("a-race-perm", false);
    await brief2P;
    assert.equal(r2Svc.getSnapshot().ledgers["a-race-perm"]?.pendingPermissions.length, 0);
    slowQueueResolve();
    await brief1P;
    assert.equal(
      r2Svc.getSnapshot().ledgers["a-race-perm"]?.pendingPermissions.length,
      0,
      "older concurrent brief refresh MUST NOT resurrect resolved permission",
    );
    await r2Svc.dispose();

    // 3. [R2-P1-6] Subscription error frees slot, stuck scanner awaits probe before alerting (zero false alarm!),
    //    and slow recovery refetch cannot overwrite newer live tool completion!
    let nowClock = Date.parse("2027-01-01T00:00:00.000Z");
    const tlSubBox: { current: ((ev: unknown) => void) | null } = { current: null };
    let recoveryGateResolve!: () => void;
    const recoveryGate = new Promise<void>((r) => { recoveryGateResolve = r; });
    let refetchMode: "probe_progress" | "stale_recovery" = "probe_progress";
    const stuckNotices: string[] = [];

    const stuckPaseo = {
      hosts: { list: async () => ({ self: { serverId: "srv-s", label: "S" }, hosts: [] }) },
      agents: {
        list: async () => ({ entries: [] }),
        ref: (agentId: string) => ({
          id: agentId,
          refresh: async () => null,
          timeline: {
            refetch: async () => {
              if (refetchMode === "stale_recovery") {
                await recoveryGate;
                return {
                  entries: [
                    { turnId: "t-rec", item: { type: "tool_call", callId: "c1", name: "bash", status: "failed", error: "e1", detail: { type: "shell", command: "x" } } },
                    { turnId: "t-rec", item: { type: "tool_call", callId: "c2", name: "bash", status: "failed", error: "e2", detail: { type: "shell", command: "x" } } },
                    { turnId: "t-rec", item: { type: "tool_call", callId: "c3", name: "bash", status: "failed", error: "e3", detail: { type: "shell", command: "x" } } },
                  ],
                };
              }
              return {
                entries: [
                  { turnId: "t-err-sub", item: { type: "assistant_message", text: "仍在持续输出新内容" } },
                ],
              };
            },
            subscribe: (handler: (ev: unknown) => void) => {
              tlSubBox.current = handler;
              const unsub = () => {};
              (unsub as unknown as { ready: Promise<void> }).ready = Promise.resolve();
              return unsub;
            },
          },
        }),
      },
      workspaces: { ref: () => ({ archive: async () => ({ archivedAt: null, error: null, warnings: [] }) }) },
      providers: { snapshot: async () => ({ entries: [] }) },
    } as unknown as Parameters<typeof CockpitService.prototype.bindPaseo>[0];

    const stuckSvc = new CockpitService({
      dataDir: path.join(dir, "r2-stuck"),
      getPreferences: () => ({ ...defaultCockpitPreferences, stuckMinutes: 5 }),
      notify: async (n) => {
        stuckNotices.push(n.title);
        return { status: "sent", notificationId: "n" };
      },
      nowFn: () => nowClock,
    });
    await stuckSvc.start();
    stuckSvc.bindPaseo(stuckPaseo);

    // Emit timeline error -> releases slot; advance clock 6m -> scanStuckTurns probes first -> finds new progress -> ZERO false alarm!
    await stuckSvc.handleTurnBefore({
      agent: { id: "a-sub-err", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "S", background: false, metadata: {} },
      turnId: "t-err-sub",
    });
    tlSubBox.current?.({ agentId: "a-sub-err", event: { type: "error", error: "dropped" } });
    nowClock += 6 * 60_000;
    stuckSvc.scanStuckTurns();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(stuckNotices.length, 0, "probe found fresh progress so NO false silent-stuck alert may fire");

    // Stale recovery refetch after subscription_restored MUST NOT overwrite newer live tool completion!
    refetchMode = "stale_recovery";
    await stuckSvc.handleTurnBefore({
      agent: { id: "a-rec", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "R", background: false, metadata: {} },
      turnId: "t-rec",
    });
    tlSubBox.current?.({ agentId: "a-rec", event: { type: "subscription_restored" } });
    // Before recovery resolves, live stream reports a tool completion clearing consecutive errors!
    tlSubBox.current?.({
      agentId: "a-rec",
      event: {
        type: "timeline",
        turnId: "t-rec",
        item: { type: "tool_call", callId: "c4", name: "bash", status: "completed", error: null, detail: { type: "shell", command: "ok" } },
      },
    });
    recoveryGateResolve();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(
      stuckSvc.getSnapshot().ledgers["a-rec"]?.activeTurn?.consecutiveErrorCount,
      0,
      "stale recovery refetch must NOT restore old 3-error streak over newer live completion",
    );

    await stuckSvc.dispose();

    // 4. [R3-P1-1, R3-P1-2, R3-P1-3] Multi-agent subscribe failure has zero ping-pong loop;
    //    concurrent sibling permission compensations P & Q both succeed; distinct updatedInput conflicts!
    let subscribeAttempts = 0;
    let slowRefreshForP!: () => void;
    const pRefreshGate = new Promise<void>((r) => { slowRefreshForP = r; });
    let refreshNo = 0;
    const submittedIds: string[] = [];

    const r3Paseo = {
      hosts: { list: async () => ({ self: { serverId: "srv-r3", label: "R3" }, hosts: [] }) },
      agents: {
        list: async () => ({ entries: [] }),
        ref: (agentId: string) => ({
          id: agentId,
          refresh: async () => {
            refreshNo += 1;
            const myNo = refreshNo;
            if (myNo === 1) await pRefreshGate;
            return {
              agent: {
                id: agentId,
                status: "idle",
                pendingPermissions: [
                  { id: "perm-P", provider: "pi", name: "bash", kind: "tool", title: "P" },
                  { id: "perm-Q", provider: "pi", name: "bash", kind: "tool", title: "Q" },
                ],
              },
              project: null,
            };
          },
          respondToPermission: async (req: { requestId: string }) => {
            submittedIds.push(req.requestId);
            await new Promise((r) => setTimeout(r, 15));
          },
          timeline: {
            refetch: async () => ({ entries: [] }),
            subscribe: () => {
              subscribeAttempts += 1;
              const unsub = () => {};
              (unsub as unknown as { ready: Promise<void> }).ready = Promise.reject(new Error("sub refused"));
              return unsub;
            },
          },
        }),
      },
      workspaces: { ref: () => ({ archive: async () => ({ archivedAt: null, error: null, warnings: [] }) }) },
      providers: { snapshot: async () => ({ entries: [] }) },
    } as unknown as Parameters<typeof CockpitService.prototype.bindPaseo>[0];

    const r3Svc = new CockpitService({
      dataDir: path.join(dir, "r3"),
      getPreferences: () => defaultCockpitPreferences,
    });
    await r3Svc.start();
    r3Svc.bindPaseo(r3Paseo);

    // [R3-P1-1] Two failing subscriptions must NOT ping-pong backfill each other!
    await r3Svc.handleTurnBefore({
      agent: { id: "a-fail-1", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "F1", background: false, metadata: {} },
      turnId: "t-f1",
    });
    await r3Svc.handleTurnBefore({
      agent: { id: "a-fail-2", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "F2", background: false, metadata: {} },
      turnId: "t-f2",
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(subscribeAttempts, 2, "two simultaneously failing timeline subs must NOT ping-pong reconnect");

    // [R3-P1-2] Concurrent responses to cold-start sibling permissions P (slow refresh) & Q (fast refresh) BOTH submit!
    const pCall = r3Svc.respondPermission({ agentId: "a-pq", requestId: "perm-P", behavior: "allow" });
    const qCall = r3Svc.respondPermission({ agentId: "a-pq", requestId: "perm-Q", behavior: "allow" });
    const qRes = await qCall;
    assert.equal(qRes.status, "submitted");
    slowRefreshForP();
    const pRes = await pCall;
    assert.equal(pRes.status, "submitted");
    assert.ok(submittedIds.includes("perm-P") && submittedIds.includes("perm-Q"));

    // [R3-P1-3] Same behavior ("allow") with DIFFERENT updatedInput MUST conflict instead of sharing!
    await r3Svc.handlePermissionBefore({
      agent: { id: "a-ui", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "UI", background: false, metadata: {} },
      request: { id: "perm-ans", provider: "pi", name: "question", kind: "question", title: "Pick" },
    });
    const ans1 = r3Svc.respondPermission({
      agentId: "a-ui",
      requestId: "perm-ans",
      behavior: "allow",
      updatedInput: { answer: "option-A" },
    });
    await assert.rejects(
      () =>
        r3Svc.respondPermission({
          agentId: "a-ui",
          requestId: "perm-ans",
          behavior: "allow",
          updatedInput: { answer: "option-B" },
        }),
      /冲突/,
    );
    await ans1;

    // [UX-Refinement + Astra R1 P0-1/P0-2/P0-3/P1-1] Stateful SDK-faithful queue & structured ask_question verification!
    type MockQueueItem = {
      id: string;
      seq: number;
      enqueuedAt: string;
      text: string;
      attachments?: Array<{ type: string; path?: string }>;
      sender: { kind: "user" | "agent_message" | "agent_notification" | "change_request_update" };
      held: boolean;
      state: "queued" | "dispatching";
      providerSwitch?: { provider: string };
    };
    let nextSeq = 10;
    let queueHeld = false;
    let currentQueue: MockQueueItem[] = [];
    const withdrawnLog: string[] = [];
    const sentResponses: Array<{ requestId: string; response: Record<string, unknown> }> = [];
    let sendFailureHook:
      | ((text: string, attemptIdx: number, messageId?: string) => Promise<"throw_after_land" | "throw_before_land" | "throw_before_land_with_twin" | "ok"> | "throw_after_land" | "throw_before_land" | "throw_before_land_with_twin" | "ok")
      | null = null;
    let sendAttemptCount = 0;
    let onWithdrawHook: ((msgId: string) => "throw_after_remove" | void) | null = null;
    let onAfterSendHook: ((text: string, messageId?: string) => void) | null = null;

    const makeQItem = (
      id: string,
      text: string,
      overrides: Partial<MockQueueItem> = {},
    ): MockQueueItem => ({
      id,
      seq: nextSeq++,
      enqueuedAt: "2027-01-01T00:00:00.000Z",
      text,
      sender: { kind: "user" },
      held: false,
      state: "queued",
      ...overrides,
    });

    const uxApi = {
      hosts: { list: async () => ({ self: { serverId: "srv-ux" } }) },
      agents: {
        ref: (_id: string) => ({
          refresh: async () => ({ agent: null }),
          respondToPermission: async (req: { requestId: string; response: Record<string, unknown> }) => {
            sentResponses.push(req);
          },
          send: async (text: string, opts?: Record<string, unknown>) => {
            assert.equal(opts?.activeTurnBehavior, "queue");
            sendAttemptCount += 1;
            const msgId = typeof opts?.messageId === "string" ? opts.messageId : `q-re-${nextSeq}`;
            const mode = sendFailureHook ? await sendFailureHook(text, sendAttemptCount, msgId) : "ok";
            if (mode === "throw_before_land") {
              throw new Error("simulated transient disconnect");
            }
            if (mode === "throw_before_land_with_twin") {
              // Simulate another client appending identical text with a DIFFERENT id (P0-R2-3 Rec C!)
              currentQueue.push(makeQItem(`q-other-client-${nextSeq}`, text));
              throw new Error("simulated send failed while twin text arrived");
            }
            currentQueue.push(makeQItem(msgId, text));
            onAfterSendHook?.(text, msgId);
            if (mode === "throw_after_land") {
              throw new Error("simulated uncertain ack timeout");
            }
          },
          queue: {
            list: async () => ({ held: queueHeld, items: currentQueue.map((i) => ({ ...i })) }),
            withdraw: async (msgId: string) => {
              withdrawnLog.push(msgId);
              const hookAction = onWithdrawHook?.(msgId);
              const idx = currentQueue.findIndex((i) => i.id === msgId);
              if (idx < 0) return { withdrawn: false as const, reason: "not_found" as const };
              const found = currentQueue[idx]!;
              if (found.state === "dispatching") {
                return { withdrawn: false as const, reason: "already_dispatching" as const };
              }
              currentQueue.splice(idx, 1);
              if (hookAction === "throw_after_remove") {
                throw new Error("simulated withdraw ack lost after daemon removed item");
              }
              return { withdrawn: true as const, item: { ...found } };
            },
            promote: async () => ({ promoted: true as const }),
          },
          backgroundWork: { list: async () => [], stop: async () => {} },
          timeline: { refetch: async () => ({ entries: [] }), subscribe: () => () => {} },
        }),
      },
    };

    const uxSvc = new CockpitService({
      dataDir: path.join(dir, "ux-svc"),
      getPreferences: () => ({ ...defaultCockpitPreferences }),
    });
    uxSvc.bindPaseo(uxApi as never);
    await uxSvc.start();

    // 1. Structured ask_question merges original req.input with answers
    const origQuestionInput = {
      questions: [
        {
          header: "部署",
          question: "选择部署环境？",
          multiSelect: false,
          options: [{ label: "预览" }, { label: "生产" }],
        },
      ],
      customMeta: "keep-me",
    };
    await uxSvc.handlePermissionBefore({
      agent: { id: "a-q", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: dir, title: "Q", background: false, metadata: {} },
      request: {
        id: "perm-q1",
        provider: "pi",
        name: "ask_user_question",
        kind: "question",
        title: "选择部署环境",
        input: origQuestionInput,
      },
    });
    const qLedger = uxSvc.getSnapshot().ledgers["a-q"];
    assert.equal(qLedger?.pendingPermissions[0]?.requiresNativeUi, undefined);
    assert.equal(qLedger?.pendingPermissions[0]?.questions?.length, 1);

    await uxSvc.respondPermission({
      agentId: "a-q",
      requestId: "perm-q1",
      behavior: "allow",
      updatedInput: { answers: { 部署: "预览", "选择部署环境？": "预览" } },
    });
    assert.equal(sentResponses.length, 1);
    const mergedUpdated = sentResponses[0]?.response.updatedInput as Record<string, unknown>;
    assert.equal(mergedUpdated.customMeta, "keep-me");
    assert.deepEqual(mergedUpdated.answers, { 部署: "预览", "选择部署环境？": "预览" });

    // 2. [P0-3] Lossless multiline & indentation preservation in getAgentBrief().rawText & edit!
    const multilineA = "  def foo():\n    return 1\n  ";
    const multilineB = "line1\n\n  line2  ";
    currentQueue = [
      makeQItem("q-1", "第一条"),
      makeQItem("q-2", multilineA),
      makeQItem("q-3", multilineB),
    ];
    const briefWithQueue = await uxSvc.getAgentBrief("a-q");
    assert.equal(briefWithQueue.queueItems[1]?.rawText, multilineA, "rawText MUST preserve verbatim newlines & indentation");
    assert.equal(briefWithQueue.queueItems[1]?.editable, true);

    const editedMultiline = "  def foo():\n    return 42\n  ";
    const editRes = await uxSvc.manageQueue({
      action: "edit",
      agentId: "a-q",
      messageId: "q-2",
      text: editedMultiline,
    });
    assert.equal(editRes.ok, true);
    assert.equal(editRes.orderPreserved, true);
    assert.equal(editRes.requeuedCount, 2);
    assert.deepEqual(
      currentQueue.map((i) => i.text),
      ["第一条", editedMultiline, multilineB],
      "stateful live queue MUST preserve exact order AND verbatim multiline text!",
    );

    // 3. [P0-1 & P1-1] Trailing attachment / non-user sender / providerSwitch / held MUST fail pre-flight with ZERO withdrawals!
    for (const [label, badTrailing] of [
      ["attachment", makeQItem("q-bad", "带附件", { attachments: [{ type: "uploaded_file", path: "/a.png" }] })],
      ["agent_message", makeQItem("q-bad", "子任务消息", { sender: { kind: "agent_message" } })],
      ["providerSwitch", makeQItem("q-bad", "切模型", { providerSwitch: { provider: "claude" } })],
      ["held", makeQItem("q-bad", "暂挂", { held: true })],
    ] as const) {
      currentQueue = [makeQItem("q-ok", "普通消息"), badTrailing];
      withdrawnLog.length = 0;
      const blocked = await uxSvc.manageQueue({
        action: "edit",
        agentId: "a-q",
        messageId: "q-ok",
        text: "改写",
      });
      assert.equal(blocked.ok, false, `trailing ${label} MUST refuse edit`);
      assert.equal(blocked.reason, "not_editable");
      assert.equal(withdrawnLog.length, 0, `trailing ${label} MUST cause ZERO withdrawals`);
      assert.equal(currentQueue.length, 2, `trailing ${label} MUST leave live queue intact`);
    }

    // Target with attachment & held queue also fail pre-flight with ZERO withdrawals
    currentQueue = [makeQItem("q-att", "自身带附件", { attachments: [{ type: "uploaded_file" }] })];
    withdrawnLog.length = 0;
    const attRes = await uxSvc.manageQueue({ action: "edit", agentId: "a-q", messageId: "q-att", text: "改" });
    assert.equal(attRes.ok, false);
    assert.equal(attRes.reason, "not_editable");
    assert.equal(withdrawnLog.length, 0);

    queueHeld = true;
    currentQueue = [makeQItem("q-h", "正常")];
    const heldRes = await uxSvc.manageQueue({ action: "edit", agentId: "a-q", messageId: "q-h", text: "改" });
    assert.equal(heldRes.ok, false);
    assert.equal(heldRes.reason, "not_editable");
    queueHeld = false;

    // 4. [P0-R2-3] Uncertain send timeout (throw_after_land) checks exact messageId and NEVER duplicates!
    currentQueue = [makeQItem("q-u1", "原内容")];
    sendAttemptCount = 0;
    sendFailureHook = () => "throw_after_land";
    const uncertainRes = await uxSvc.manageQueue({ action: "edit", agentId: "a-q", messageId: "q-u1", text: "新内容" });
    sendFailureHook = null;
    assert.equal(uncertainRes.ok, true);
    assert.equal(sendAttemptCount, 1, "MUST verify exact messageId and NOT duplicate-send landed item");
    assert.deepEqual(currentQueue.map((i) => i.text), ["新内容"]);

    // 5. [P0-R2-3 + P0-R2-1 + P1-1 + P1-2] Real RPC input schema preserves verbatim whitespace;
    // send failure retains server-side queueRecoveryItems across outer RPC timeout;
    // resend_recovery sends verbatim text and flips to "uncertain" on transport failure!
    const parsedEditInput = manageQueueRpc.input.parse({
      action: "edit",
      agentId: "a-q",
      messageId: "q-f1",
      text: "  A_edited\n  keep-indent  ",
    });
    assert.equal(parsedEditInput.action, "edit");
    if (parsedEditInput.action === "edit") {
      assert.equal(parsedEditInput.text, "  A_edited\n  keep-indent  ", "RPC schema MUST NOT trim edit text");
    }

    currentQueue = [makeQItem("q-f1", "A"), makeQItem("q-f2", "  B_verbatim\n  indent  ")];
    sendAttemptCount = 0;
    sendFailureHook = () => "throw_before_land_with_twin";
    const failRes = await uxSvc.manageQueue({ action: "edit", agentId: "a-q", messageId: "q-f1", text: "A_edited" });
    sendFailureHook = null;
    assert.equal(failRes.ok, false);
    assert.equal(failRes.reason, "partial_requeue_failed");
    assert.equal(sendAttemptCount, 1, "MUST NOT blind-retry with a new ID when delivery outcome is unknown");
    assert.deepEqual(
      failRes.recoveryItems?.map((r) => ({ text: r.text, status: r.status })),
      [
        { text: "A_edited", status: "uncertain" },
        { text: "  B_verbatim\n  indent  ", status: "unrecovered" },
      ],
    );

    // Server retains recoveryItems in getAgentBrief even if outer 30s RPC timed out!
    const briefAfterTimeout = await uxSvc.getAgentBrief("a-q");
    assert.equal(briefAfterTimeout.queueRecoveryItems.length, 2);
    const recB = briefAfterTimeout.queueRecoveryItems[1]!;
    assert.equal(recB.status, "unrecovered");

    // Failed manual resend_recovery flips "unrecovered" -> "uncertain" (P1-2)!
    sendFailureHook = () => "throw_before_land";
    const resendFail = await uxSvc.manageQueue({
      action: "resend_recovery",
      agentId: "a-q",
      recoveryId: recB.id,
    });
    sendFailureHook = null;
    assert.equal(resendFail.ok, false);
    assert.equal(resendFail.reason, "uncertain_state");
    const recBAfterFail = (await uxSvc.getAgentBrief("a-q")).queueRecoveryItems.find((i) => i.id === recB.id);
    assert.equal(recBAfterFail?.status, "uncertain", "failed manual resend MUST flip status to uncertain");

    // Successful resend_recovery sends VERBATIM un-trimmed text and removes entry!
    currentQueue = [];
    const resendOk = await uxSvc.manageQueue({
      action: "resend_recovery",
      agentId: "a-q",
      recoveryId: recB.id,
    });
    assert.equal(resendOk.ok, true);
    assert.equal(currentQueue[0]?.text, "  B_verbatim\n  indent  ", "resend_recovery MUST preserve verbatim whitespace");
    // Dismiss remaining recovery item cleanly
    const recA = briefAfterTimeout.queueRecoveryItems[0]!;
    const dismissOk = await uxSvc.manageQueue({
      action: "dismiss_recovery",
      agentId: "a-q",
      recoveryId: recA.id,
    });
    assert.equal(dismissOk.ok, true);
    assert.equal((await uxSvc.getAgentBrief("a-q")).queueRecoveryItems.length, 0);

    // 6. [P0-R2-2] Withdraw succeeds on daemon then throws ack error -> MUST NOT return ok:true, returns uncertain recoveryItem!
    currentQueue = [makeQItem("q-w1", "首"), makeQItem("q-w2", "被撤丢响应")];
    onWithdrawHook = (msgId) => (msgId === "q-w2" ? "throw_after_remove" : undefined);
    const lostAckRes = await uxSvc.manageQueue({ action: "edit", agentId: "a-q", messageId: "q-w1", text: "首改" });
    onWithdrawHook = null;
    assert.equal(lostAckRes.ok, false, "lost withdraw ack MUST NOT silently claim ok:true");
    assert.equal(lostAckRes.reason, "uncertain_state");
    assert.deepEqual(
      lostAckRes.recoveryItems?.map((r) => ({ text: r.text, status: r.status })),
      [{ text: "被撤丢响应", status: "uncertain" }],
    );

    // 7. [P1-R2-2 & P1-3] External interleaving AND missing requeued ID in final check BOTH report orderPreserved: false!
    currentQueue = [makeQItem("q-i1", "一"), makeQItem("q-i2", "二")];
    onAfterSendHook = (text) => {
      if (text === "一改") {
        currentQueue.push(makeQItem("q-foreign", "外部穿插"));
      }
    };
    const interleaveRes = await uxSvc.manageQueue({ action: "edit", agentId: "a-q", messageId: "q-i1", text: "一改" });
    onAfterSendHook = null;
    assert.equal(interleaveRes.ok, true);
    assert.equal(interleaveRes.orderPreserved, false, "Phase C foreign interleave MUST report orderPreserved: false");
    assert.deepEqual(currentQueue.map((i) => i.text), ["一改", "外部穿插", "二"]);

    // [P1-3] If a requeued item disappears before final list check (e.g. promoted/withdrawn), MUST report orderPreserved: false!
    currentQueue = [makeQItem("q-m1", "首"), makeQItem("q-m2", "尾")];
    onAfterSendHook = (text, msgId) => {
      if (text === "尾" && msgId) {
        currentQueue = currentQueue.filter((i) => i.id !== msgId);
      }
    };
    const missingIdRes = await uxSvc.manageQueue({ action: "edit", agentId: "a-q", messageId: "q-m1", text: "首改" });
    onAfterSendHook = null;
    assert.equal(missingIdRes.ok, true);
    assert.equal(missingIdRes.orderPreserved, false, "missing requeued ID in final check MUST report orderPreserved: false");

    // 8. [P1-R2-2] Same-agent broadcast is serialized with edit via runSerializedQueueOp (ZERO interleaving)!
    currentQueue = [makeQItem("q-b1", "甲"), makeQItem("q-b2", "乙")];
    let releaseSlowSend!: () => void;
    const slowSendGate = new Promise<void>((r) => { releaseSlowSend = r; });
    sendFailureHook = async (text) => {
      if (text === "甲改") await slowSendGate;
      return "ok" as const;
    };
    const editWithBcPromise = uxSvc.manageQueue({ action: "edit", agentId: "a-q", messageId: "q-b1", text: "甲改" });
    const bcPromise = uxSvc.broadcastMessage({ broadcastId: "bc-ser", agentIds: ["a-q"], text: "广播消息", mode: "queue" });
    await new Promise((r) => setTimeout(r, 15));
    releaseSlowSend();
    const [editWithBcRes, bcRes] = await Promise.all([editWithBcPromise, bcPromise]);
    sendFailureHook = null;
    assert.equal(editWithBcRes.ok, true);
    assert.equal(editWithBcRes.orderPreserved, true, "serialized broadcast MUST wait behind edit and preserve exact order");
    assert.equal(bcRes.results[0]?.status, "submitted");
    assert.deepEqual(currentQueue.map((i) => i.text), ["甲改", "乙", "广播消息"]);

    // 9. [P1-R2-1] dispose() genuinely awaits slow in-flight edit recovery until completion!
    currentQueue = [makeQItem("q-d1", "首条"), makeQItem("q-d2", "次条"), makeQItem("q-d3", "末条")];
    const orderEvents: string[] = [];
    let releaseDisposeRecovery!: () => void;
    const disposeRecoveryGate = new Promise<void>((r) => { releaseDisposeRecovery = r; });
    let disposePromise: Promise<void> | null = null;
    onWithdrawHook = (msgId) => {
      if (msgId === "q-d2") {
        disposePromise = uxSvc.dispose().then(() => {
          orderEvents.push("dispose_resolved");
        });
      }
    };
    sendFailureHook = async (text) => {
      if (text === "首条改") {
        await disposeRecoveryGate;
        orderEvents.push("recovery_send_finished");
      }
      return "ok" as const;
    };
    const midDisposePromise = uxSvc.manageQueue({ action: "edit", agentId: "a-q", messageId: "q-d1", text: "首条改" });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(orderEvents, [], "dispose() MUST still be waiting while recovery send is in-flight");
    releaseDisposeRecovery();
    const midDisposeRes = await midDisposePromise;
    onWithdrawHook = null;
    sendFailureHook = null;
    await disposePromise;
    assert.equal(midDisposeRes.ok, true);
    assert.equal(midDisposeRes.orderPreserved, false);
    assert.deepEqual(orderEvents, ["recovery_send_finished", "dispose_resolved"]);
    assert.ok(currentQueue.some((i) => i.text === "首条改"));
    assert.ok(currentQueue.some((i) => i.text === "次条"));
    assert.ok(currentQueue.some((i) => i.text === "末条"));

    await r3Svc.dispose();
  });
});
