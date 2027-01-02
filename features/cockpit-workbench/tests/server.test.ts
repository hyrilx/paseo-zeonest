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
          errorDismissedAt: null,
          errorDismissedTurnId: null,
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
      receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null, errorDismissedAt: null, errorDismissedTurnId: null },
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
      receipt: { readAt: null, readTurnId: null, unreadVersion: 1, keepUnread: false, snoozedUntil: null, pinned: false, flowTag: "none", stuckDismissedTurnId: null, errorDismissedAt: null, errorDismissedTurnId: null },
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

test("dual-layer subagent perception: observeEvents(provider_subagents + background_work), timeline sub_agent recovery & stuck pause", async () => {
  await withTempDir(async (subDir) => {
    let observedEvents: string[] = [];
    const daemonEventBox: {
      snapshot: (() => void) | null;
      fn: ((msg: unknown) => void) | null;
      error: ((err: unknown) => void) | null;
    } = { snapshot: null, fn: null, error: null };
    let observeCallCount = 0;
    let releasedObservation = false;
    let nowClock = Date.parse("2027-01-20T12:00:00.000Z");
    const notifications: Array<{ title: string; body: string }> = [];
    let tlRefetchCount = 0;
    let tlSubStatus: "running" | "completed" = "completed";
    let tlSubTimestamp = "2027-01-20T11:50:00.000Z";

    const subSvc = new CockpitService({
      dataDir: subDir,
      getPreferences: () => ({ ...defaultCockpitPreferences, stuckMinutes: 5, soundEnabled: true }),
      notify: async (n) => {
        notifications.push({ title: n.title, body: n.body });
        return { delivered: true } as unknown as Awaited<ReturnType<NonNullable<ConstructorParameters<typeof CockpitService>[0]["notify"]>>>;
      },
      nowFn: () => nowClock,
    });
    await subSvc.start();

    const mockPaseo = {
      hosts: { list: async () => ({ self: { serverId: "host-sub" } }) },
      observeEvents: (events: string[]) => {
        observeCallCount += 1;
        observedEvents = [...events];
        return {
          ready: Promise.resolve({ subscriptionId: `sub-${observeCallCount}` }),
          subscribe: (handlers: { snapshot?: () => void; update?: (msg: unknown) => void; error?: (e: unknown) => void }) => {
            daemonEventBox.snapshot = handlers.snapshot ?? null;
            daemonEventBox.fn = handlers.update ?? null;
            daemonEventBox.error = handlers.error ?? null;
          },
          release: async () => {
            releasedObservation = true;
          },
        };
      },
      agents: {
        list: async () => ({ entries: [] }),
        ref: (id: string) => ({
          refresh: async () => ({
            agent: {
              id,
              status: id === "a-parent" ? "running" : "idle",
              title: "🤖 测试提问",
              provider: "antigravity",
              cwd: "/tmp",
              waitingOn: id === "a-hb-srv" ? 0 : undefined,
              backgroundWork: id === "a-hb-srv" ? { count: 1, runningCount: 0, heartbeatCount: 1 } : undefined,
              pendingPermissions: [],
            },
          }),
          queue: { list: async () => ({ items: [] }) },
          backgroundWork: { list: async () => [] },
          timeline: {
            subscribe: () => () => {},
            refetch: async () => {
              tlRefetchCount += 1;
              if (id === "a-plain") {
                return {
                  entries: [
                    {
                      turnId: "t-plain",
                      timestamp: "2027-01-20T11:59:00.000Z",
                      item: { type: "assistant_message", text: "普通会话无子任务回复" },
                    },
                  ],
                };
              }
              return {
                entries: [
                  {
                    turnId: "t-old",
                    timestamp: tlSubTimestamp,
                    item: {
                      type: "tool_call",
                      callId: "call_inv_1",
                      name: "invoke_subagent",
                      status: tlSubStatus,
                      detail: {
                        type: "sub_agent",
                        subAgentType: "Workspace Inspector",
                        description: "只读环境巡检",
                        actions: [{ index: 0, toolName: "bash", summary: "ls -la" }],
                      },
                    },
                  },
                  {
                    turnId: "t-latest",
                    timestamp: "2027-01-20T11:59:00.000Z",
                    item: {
                      type: "assistant_message",
                      text: "最新一轮总结回复",
                    },
                  },
                ],
              };
            },
          },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];

    subSvc.bindPaseo(mockPaseo);
    daemonEventBox.snapshot?.();
    assert.deepEqual(observedEvents, [
      "agent.provider_subagents.update",
      "agent.background_work.update",
    ]);

    // [P0-1] Ordinary agent with NO subagents: repeated getAgentBrief() MUST NOT refetch infinitely or bump watch revision!
    await subSvc.getAgentBrief("a-plain");
    const revAfterFirstPlain = subSvc.getSnapshot().revision;
    const refetchAfterFirstPlain = tlRefetchCount;
    await subSvc.getAgentBrief("a-plain");
    await subSvc.getAgentBrief("a-plain");
    assert.equal(tlRefetchCount, refetchAfterFirstPlain, "subsequent briefs on probed plain agent MUST NOT refetch timeline");
    assert.equal(subSvc.getSnapshot().revision, revAfterFirstPlain, "subsequent briefs MUST NOT bump watch revision");
    await subSvc.getAgentBrief("a-plain", true);
    assert.equal(subSvc.getSnapshot().revision, revAfterFirstPlain, "forceRefresh with identical summary MUST NOT bump revision");

    // [P2-2 positive control] Active turn WITHOUT subagent DOES fire stuck notification after 6m!
    await subSvc.handleTurnBefore({
      agent: { id: "a-ctrl", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "对照会话", background: false, metadata: {} },
      turnId: "t-ctrl",
    });
    nowClock += 6 * 60_000;
    subSvc.scanStuckTurns();
    assert.equal(notifications.length, 1, "positive control without subagent MUST fire stuck notification");
    assert.ok(subSvc.getSnapshot().soundCue?.kind === "alert");

    // 1. Live provider_subagents.update upsert & timeline action
    await subSvc.handleTurnBefore({
      agent: {
        id: "a-parent",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "antigravity",
        cwd: "/tmp",
        title: "🤖 测试提问",
        background: false,
        metadata: {},
      },
      turnId: "t-run",
    });

    daemonEventBox.fn?.({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: {
          id: "ps-live-1",
          parentAgentId: "a-parent",
          provider: "antigravity",
          title: "Dev Stack Researcher",
          description: "五阶段调研",
          status: "running",
          createdAt: "2027-01-20T12:06:05.000Z",
          updatedAt: "2027-01-20T12:06:05.000Z",
          toolCallId: "call_inv_1",
        },
      },
    });
    daemonEventBox.fn?.({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "timeline",
        parentAgentId: "a-parent",
        subagentId: "ps-live-1",
        provider: "antigravity",
        item: {
          type: "tool_call",
          name: "bash",
          detail: { command: "system_profiler SPHardwareDataType" },
        },
      },
    });

    const snap1 = subSvc.getSnapshot();
    const ledger1 = snap1.ledgers["a-parent"];
    assert.equal(ledger1?.providerSubagents?.length, 1);
    assert.equal(ledger1?.providerSubagents?.[0]?.title, "Dev Stack Researcher");
    assert.equal(ledger1?.providerSubagents?.[0]?.status, "running");
    assert.match(ledger1?.providerSubagents?.[0]?.lastAction ?? "", /system_profiler/);

    // 2. [P1-5 & P2-2] Running provider subagent MUST pause silent-timeout stuck alarm at +10m,
    // AND completing it MUST reset silence baseline (no alert at +2m, fires at +6m)!
    const notifBefore = notifications.length;
    nowClock += 10 * 60_000;
    subSvc.scanStuckTurns();
    assert.equal(notifications.length, notifBefore, "running provider subagent MUST pause stuck notification");

    daemonEventBox.fn?.({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: {
          id: "ps-live-1",
          parentAgentId: "a-parent",
          provider: "antigravity",
          title: "Dev Stack Researcher",
          status: "completed",
          createdAt: "2027-01-20T12:06:05.000Z",
          updatedAt: new Date(nowClock).toISOString(),
          toolCallId: "call_inv_1",
        },
      },
    });
    nowClock += 2 * 60_000;
    subSvc.scanStuckTurns();
    assert.equal(notifications.length, notifBefore, "silence baseline MUST reset when last subagent finishes");
    nowClock += 4 * 60_000;
    subSvc.scanStuckTurns();
    assert.equal(notifications.length, notifBefore + 1, "after baseline reset + threshold, stuck MUST fire");

    // [P1-1] remove purges BOTH live and timeline caches and prevents resurrection on subsequent brief refetch!
    const briefHist = await subSvc.getAgentBrief("a-hist", true);
    assert.equal(briefHist.ledger.deterministicSummary?.turnId, "t-latest");
    assert.match(briefHist.ledger.deterministicSummary?.latestReplyExcerpt ?? "", /最新一轮总结回复/);
    assert.equal(briefHist.ledger.providerSubagents?.length, 1);
    const histSubId = briefHist.ledger.providerSubagents![0]!.id;
    daemonEventBox.fn?.({
      type: "agent.provider_subagents.update",
      payload: { kind: "remove", parentAgentId: "a-hist", subagentId: histSubId },
    });
    assert.equal(subSvc.getSnapshot().ledgers["a-hist"]?.providerSubagents?.length, 0, "remove MUST clear timeline-discovered subagent too");
    const briefHistAfterRemove = await subSvc.getAgentBrief("a-hist", true);
    assert.equal(briefHistAfterRemove.ledger.providerSubagents?.length, 0, "tombstoned removed subagent MUST NOT resurrect on refetch");

    // [R2/R3-P1-1a] Reconnect with OLDER completed parent tool_call (11:50) MUST NOT kill NEWER async live running subagent (12:22)
    // EVEN WHEN timeline previously cached that tool_call as "running"!
    tlSubStatus = "running";
    tlSubTimestamp = "2027-01-20T11:40:00.000Z";
    await subSvc.getAgentBrief("a-parent", true);
    daemonEventBox.fn?.({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: {
          id: "ps-async-survive",
          parentAgentId: "a-parent",
          provider: "antigravity",
          title: "Async Background Sub",
          status: "running",
          createdAt: new Date(nowClock).toISOString(),
          updatedAt: new Date(nowClock).toISOString(),
          toolCallId: "call_inv_1",
        },
      },
    });
    tlSubStatus = "completed";
    tlSubTimestamp = "2027-01-20T11:50:00.000Z";
    daemonEventBox.snapshot?.();
    await new Promise((r) => setTimeout(r, 25));
    const afterAsyncReconnect = subSvc.getSnapshot().ledgers["a-parent"]?.providerSubagents?.find((s) => s.id === "ps-async-survive");
    assert.equal(afterAsyncReconnect?.status, "running", "R3-P1-1: older parent tool_call completed (even after prev running) MUST NOT terminate newer async live running subagent");

    // [R2-P1-1b] Reconnect when timeline has STRICTLY NEWER terminal evidence DOES reconcile stale live running subagent!
    tlSubStatus = "completed";
    tlSubTimestamp = new Date(nowClock + 30_000).toISOString();
    daemonEventBox.snapshot?.();
    await new Promise((r) => setTimeout(r, 25));
    const afterTerminalReconnect = subSvc.getSnapshot().ledgers["a-parent"]?.providerSubagents?.find((s) => s.id === "ps-async-survive");
    assert.equal(afterTerminalReconnect?.status, "completed", "R2-P1-1: strictly newer timeline terminal status MUST reconcile stale live running subagent");

    // [P1-3] Authoritative waitingOn: 0 with heartbeat backgroundWork emits 0, and empty background_work.update converges 1 -> 0!
    const hbBrief = await subSvc.getAgentBrief("a-hb-srv", true);
    assert.equal(hbBrief.ledger.waitingOn, 0, "authoritative waitingOn: 0 MUST NOT be inflated by heartbeat backgroundWork.count");

    daemonEventBox.fn?.({
      type: "agent.background_work.update",
      payload: {
        agentId: "a-parent",
        items: [{ id: "bg-1", kind: "shell", description: "dev server", startedAt: "2027-01-20T12:01:00.000Z" }],
      },
    });
    assert.equal(subSvc.getSnapshot().ledgers["a-parent"]?.waitingOn, 1);
    daemonEventBox.fn?.({
      type: "agent.background_work.update",
      payload: { agentId: "a-parent", items: [] },
    });
    assert.equal(subSvc.getSnapshot().ledgers["a-parent"]?.waitingOn, 0, "empty background_work.update MUST converge waitingOn to 0");

    // [R2-P1-4] Async observation error -> re-bind same PaseoApi -> FIRST snapshot on new observation reconciles missed terminal subagent!
    daemonEventBox.fn?.({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: {
          id: "ps-remount",
          parentAgentId: "a-parent",
          provider: "antigravity",
          title: "Remount Sub",
          status: "running",
          createdAt: new Date(nowClock).toISOString(),
          updatedAt: new Date(nowClock).toISOString(),
          toolCallId: "call_inv_1",
        },
      },
    });
    const obsBeforeErr = observeCallCount;
    daemonEventBox.error?.(new Error("transport dropped"));
    subSvc.bindPaseo(mockPaseo);
    assert.equal(observeCallCount, obsBeforeErr + 1, "bindPaseo(sameApi) after observation error MUST re-mount observeEvents");
    tlSubStatus = "completed";
    tlSubTimestamp = new Date(nowClock + 60_000).toISOString();
    daemonEventBox.snapshot?.();
    await new Promise((r) => setTimeout(r, 25));
    const afterRemount = subSvc.getSnapshot().ledgers["a-parent"]?.providerSubagents?.find((s) => s.id === "ps-remount");
    assert.equal(afterRemount?.status, "completed", "R2-P1-4: first snapshot after error re-mount MUST reconcile missed terminal status");

    await subSvc.dispose();
    assert.equal(releasedObservation, true, "dispose() MUST release daemon event observation");
  });
});

test("cold-start hydration race (P0-2) & out-of-order brief bgList/timeline concurrency barriers (P1-2)", async () => {
  await withTempDir(async (raceDir) => {
    // Seed persisted state with pinned + keepUnread + flowTag + snoozedUntil!
    const store = new CockpitStateStore(raceDir);
    const seeded = createEmptyPersistedState();
    seeded.agents["a-seeded"] = {
      updatedAt: "2027-01-20T10:00:00.000Z",
      receipt: {
        readAt: "2027-01-20T09:00:00.000Z",
        readTurnId: "t-0",
        unreadVersion: 3,
        keepUnread: true,
        snoozedUntil: "2027-01-20T18:00:00.000Z",
        pinned: true,
        flowTag: "blocked",
        stuckDismissedTurnId: null,
        errorDismissedAt: null,
        errorDismissedTurnId: null,
      },
      latestTurnId: "t-0",
      latestTurnEndedAt: "2027-01-20T09:50:00.000Z",
      lastError: null,
      deterministicSummary: null,
      aiSummary: null,
    };
    await store.save(seeded);

    // Block stateStore.load() while bindPaseo receives live daemon events & cold-start waitingOn!
    let releaseLoad!: () => void;
    const loadGate = new Promise<void>((r) => { releaseLoad = r; });
    const delayedStore = new CockpitStateStore(raceDir);
    const realLoad = delayedStore.load.bind(delayedStore);
    delayedStore.load = async () => {
      await loadGate;
      return realLoad();
    };

    const daemonBox: { fn: ((msg: unknown) => void) | null } = { fn: null };
    let resolveStaleBg!: (items: unknown[]) => void;
    let bgCallNum = 0;

    const svc = new CockpitService({
      dataDir: raceDir,
      stateStore: delayedStore,
      getPreferences: () => defaultCockpitPreferences,
    });
    const startP = svc.start();

    const mockApi = {
      hosts: { list: async () => ({ self: { serverId: "host-race" } }) },
      observeEvents: () => ({
        ready: Promise.resolve({ subscriptionId: "sub-race" }),
        subscribe: (h: { update?: (m: unknown) => void }) => { daemonBox.fn = h.update ?? null; },
        release: async () => {},
      }),
      agents: {
        list: async () => ({
          entries: [{ agent: { id: "a-seeded", status: "idle", waitingOn: 1, background: false, pendingPermissions: [] } }],
        }),
        ref: (id: string) => ({
          refresh: async () => ({ agent: { id, status: "idle", title: "Seeded", provider: "pi", cwd: "/tmp", pendingPermissions: [] } }),
          queue: { list: async () => ({ items: [] }) },
          backgroundWork: {
            list: async () => {
              bgCallNum += 1;
              if (bgCallNum === 1) {
                return new Promise((r) => { resolveStaleBg = r; });
              }
              return [];
            },
          },
          timeline: {
            subscribe: () => () => {},
            refetch: async () => ({ entries: [] }),
          },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];

    // Fire bindPaseo + live events BEFORE state.json hydration resolves!
    svc.bindPaseo(mockApi);
    daemonBox.fn?.({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: {
          id: "ps-early",
          parentAgentId: "a-seeded",
          provider: "antigravity",
          title: "Early Sub",
          status: "running",
          createdAt: "2027-01-20T12:00:00.000Z",
          updatedAt: "2027-01-20T12:00:00.000Z",
          toolCallId: null,
        },
      },
    });
    daemonBox.fn?.({
      type: "agent.background_work.update",
      payload: { agentId: "a-seeded", items: [] },
    });

    // Now unblock state.json hydration!
    releaseLoad();
    await startP;
    await new Promise((r) => setTimeout(r, 20));

    const hydrated = svc.getSnapshot().ledgers["a-seeded"];
    assert.ok(hydrated);
    assert.equal(hydrated.receipt.pinned, true, "P0-2: persisted pinned MUST survive early daemon events");
    assert.equal(hydrated.receipt.keepUnread, true, "P0-2: persisted keepUnread MUST survive early daemon events");
    assert.equal(hydrated.receipt.flowTag, "blocked", "P0-2: persisted flowTag MUST survive early daemon events");
    assert.equal(hydrated.receipt.snoozedUntil, "2027-01-20T18:00:00.000Z");
    assert.equal(hydrated.providerSubagents?.[0]?.id, "ps-early", "buffered daemon event MUST replay after hydration");

    // [P1-2] Out-of-order brief A returns stale bgList=[bg-1] AFTER live empty background_work.update -> MUST NOT resurrect waitingOn!
    const staleBriefP = svc.getAgentBrief("a-bg-race");
    await new Promise((r) => setTimeout(r, 10));
    daemonBox.fn?.({
      type: "agent.background_work.update",
      payload: { agentId: "a-bg-race", items: [] },
    });
    resolveStaleBg([{ id: "bg-stale", kind: "shell", description: "stale", startedAt: "2027-01-20T11:00:00.000Z" }]);
    await staleBriefP;
    assert.equal(svc.getSnapshot().ledgers["a-bg-race"]?.waitingOn, 0, "P1-2: stale bgList MUST NOT overwrite newer daemon background_work.update");

    await svc.dispose();
  });
});

test("R2 P1-2/3/5 regressions: close invalidates in-flight refresh, cold-start/fallback bgList barrier, and multi-level/detach native child stuck pause", async () => {
  await withTempDir(async (r2Dir) => {
    let clock = Date.parse("2027-01-20T12:00:00.000Z");
    const notifTitles: string[] = [];
    const daemonBox: { fn: ((msg: unknown) => void) | null } = { fn: null };
    let releaseCloseRefresh!: () => void;
    const closeRefreshGate = new Promise<void>((r) => { releaseCloseRefresh = r; });
    let releaseColdList!: () => void;
    const coldListGate = new Promise<void>((r) => { releaseColdList = r; });
    let releaseSlowBriefBg!: (v: unknown[]) => void;
    let fallbackBriefCall = 0;

    const svc = new CockpitService({
      dataDir: r2Dir,
      getPreferences: () => ({ ...defaultCockpitPreferences, stuckMinutes: 5, soundEnabled: true }),
      notify: async (n) => {
        notifTitles.push(n.title);
        return { delivered: true } as unknown as Awaited<ReturnType<NonNullable<ConstructorParameters<typeof CockpitService>[0]["notify"]>>>;
      },
      nowFn: () => clock,
    });
    await svc.start();

    const mockApi = {
      hosts: { list: async () => ({ self: { serverId: "host-r2" } }) },
      observeEvents: () => ({
        ready: Promise.resolve({ subscriptionId: "sub-r2" }),
        subscribe: (h: { update?: (m: unknown) => void }) => { daemonBox.fn = h.update ?? null; },
        release: async () => {},
      }),
      agents: {
        list: async () => {
          await coldListGate;
          return {
            entries: [
              // R2-P1-3: cold list carries stale waitingOn: 1 for a-cold-bg, while live empty update already landed!
              { agent: { id: "a-cold-bg", status: "idle", waitingOn: 1, background: false, pendingPermissions: [] } },
              // R3-P1-3: cold list carries stale waitingOn: 0 for a-cold-brief, while a newer brief already adopted bgList=[bg-1]!
              { agent: { id: "a-cold-brief", status: "idle", waitingOn: 0, background: false, pendingPermissions: [] } },
            ],
          };
        },
        ref: (id: string) => ({
          refresh: async () => {
            if (id === "a-closing") {
              await closeRefreshGate;
              return { agent: { id, status: "running", waitingOn: 1, title: "Closing", provider: "pi", cwd: "/tmp", pendingPermissions: [] } };
            }
            if (id === "a-fallback-bg" || id === "a-cold-brief") {
              throw new Error("refresh temporarily unavailable");
            }
            if (id === "a-top") {
              return { agent: { id, status: "running", title: "Top", provider: "pi", cwd: "/tmp", labels: {}, activeTurn: { turnId: "t-top", startedAt: new Date(clock).toISOString() }, pendingPermissions: [] } };
            }
            if (id === "a-mid") {
              return { agent: { id, status: "idle", title: "Mid", provider: "pi", cwd: "/tmp", labels: { "paseo.parent-agent-id": "a-top" }, pendingPermissions: [] } };
            }
            if (id === "a-leaf") {
              return { agent: { id, status: "running", title: "Leaf", provider: "pi", cwd: "/tmp", labels: { "paseo.parent-agent-id": "a-mid" }, activeTurn: { turnId: "t-leaf", startedAt: new Date(clock).toISOString() }, pendingPermissions: [] } };
            }
            return { agent: { id, status: "idle", title: id, provider: "pi", cwd: "/tmp", pendingPermissions: [] } };
          },
          queue: { list: async () => ({ items: [] }) },
          backgroundWork: {
            list: async () => {
              if (id === "a-fallback-bg") {
                fallbackBriefCall += 1;
                if (fallbackBriefCall === 1) {
                  return new Promise((r) => { releaseSlowBriefBg = r; });
                }
                return [];
              }
              if (id === "a-cold-brief") {
                return [{ id: "bg-brief", kind: "shell", description: "active", startedAt: new Date(clock).toISOString() }];
              }
              return [];
            },
          },
          timeline: {
            subscribe: () => () => {},
            refetch: async () => ({ entries: [] }),
          },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];

    // 1. [R2/R3-P1-3a] Cold-start list in-flight while live empty update AND brief bgList=[bg-brief] arrive -> stale list MUST NOT overwrite either!
    svc.bindPaseo(mockApi);
    await new Promise((r) => setTimeout(r, 10));
    daemonBox.fn?.({ type: "agent.background_work.update", payload: { agentId: "a-cold-bg", items: [] } });
    await svc.getAgentBrief("a-cold-brief");
    assert.equal(svc.getSnapshot().ledgers["a-cold-brief"]?.waitingOn, 1);
    releaseColdList();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(svc.getSnapshot().ledgers["a-cold-bg"]?.waitingOn, 0, "R2-P1-3: stale cold-start list waitingOn MUST NOT clobber live empty update");
    assert.equal(svc.getSnapshot().ledgers["a-cold-brief"]?.waitingOn, 1, "R3-P1-3: stale cold-start list waitingOn:0 MUST NOT clobber newer brief bgList:1");

    // 2. [R2-P1-3b] Concurrent fallback bgList briefs A (slow, [bg]) & B (fast, []): B commits readSeq so A cannot overwrite 0 with 1!
    const briefA = svc.getAgentBrief("a-fallback-bg");
    await new Promise((r) => setTimeout(r, 10));
    await svc.getAgentBrief("a-fallback-bg");
    assert.equal(svc.getSnapshot().ledgers["a-fallback-bg"]?.waitingOn, 0);
    releaseSlowBriefBg([{ id: "bg-old", kind: "shell", description: "old", startedAt: new Date(clock).toISOString() }]);
    await briefA;
    assert.equal(svc.getSnapshot().ledgers["a-fallback-bg"]?.waitingOn, 0, "R2-P1-3: slower brief A fallback bgList MUST NOT overwrite newer brief B");

    // 3. [R2-P1-2] handleAgentClosed bumps version so in-flight enrichAgents refresh returning running/waitingOn:1 CANNOT resurrect!
    await svc.handleTurnBefore({
      agent: { id: "a-closing", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "Closing", background: false, metadata: {} },
      turnId: "t-close",
    });
    const enrichP = svc.enrichAgents(["a-closing"]);
    await new Promise((r) => setTimeout(r, 10));
    await svc.handleAgentClosed({
      agent: { id: "a-closing", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "Closing", background: false, metadata: {} },
    });
    releaseCloseRefresh();
    await enrichP;
    const closedLedger = svc.getSnapshot().ledgers["a-closing"];
    assert.equal(closedLedger?.activeTurn, null, "R2-P1-2: stale refresh MUST NOT resurrect activeTurn after close");
    assert.equal(closedLedger?.waitingOn, 0, "R2-P1-2: stale refresh MUST NOT resurrect waitingOn after close");

    // 4. [R2-P1-5] Cold-start/enrich multi-level chain A(running) -> B(idle) -> C(running) pauses A's stuck alert,
    // AND detaching B (or C finishing) resets A's silence baseline cleanly!
    await svc.enrichAgents(["a-top", "a-mid", "a-leaf"]);
    clock += 10 * 60_000;
    svc.scanStuckTurns();
    assert.equal(notifTitles.filter((t) => t.includes("Top")).length, 0, "R2-P1-5: enriched multi-level running grandchild C MUST pause Top's stuck notification");

    // Simulate C detached & finishing (parentAgentId: null) — B's link to A still holds until C finishes!
    await svc.handleTurnAfter({
      agent: { id: "a-leaf", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "Leaf", background: false, metadata: {} },
      turnId: "t-leaf",
      outcome: { kind: "completed" },
    });
    // Baseline on Top MUST have reset at t=10m -> no alert at t=12m, fires at t=16m!
    clock += 2 * 60_000;
    svc.scanStuckTurns();
    assert.equal(notifTitles.filter((t) => t.includes("Top")).length, 0, "R2-P1-5: Top silence baseline MUST reset when detached grandchild finishes");
    clock += 4 * 60_000;
    svc.scanStuckTurns();
    assert.equal(notifTitles.filter((t) => t.includes("Top")).length, 1, "R2-P1-5: Top MUST fire stuck notification after baseline reset + threshold");

    // 5. [R3-P1-5] Idle native child B with active background work (waitingOn: 1 -> 0) pauses Parent A's stuck alert and resets baseline on 0!
    await svc.handleTurnBefore({
      agent: { id: "a-bg-parent", workspaceId: "ws-1", parentAgentId: null, provider: "pi", cwd: "/tmp", title: "BgParent", background: false, metadata: {} },
      turnId: "t-bgp",
    });
    await svc.handleAgentCreated({
      agent: { id: "a-bg-child", workspaceId: "ws-1", parentAgentId: "a-bg-parent", provider: "pi", cwd: "/tmp", title: "BgChild", background: false, metadata: {} },
    });
    daemonBox.fn?.({
      type: "agent.background_work.update",
      payload: { agentId: "a-bg-child", items: [{ id: "c-bg-1", kind: "shell", description: "build", startedAt: new Date(clock).toISOString() }] },
    });
    clock += 10 * 60_000;
    svc.scanStuckTurns();
    assert.equal(notifTitles.filter((t) => t.includes("BgParent")).length, 0, "R3-P1-5: idle child waitingOn>0 MUST pause parent stuck notification");
    daemonBox.fn?.({ type: "agent.background_work.update", payload: { agentId: "a-bg-child", items: [] } });
    clock += 2 * 60_000;
    svc.scanStuckTurns();
    assert.equal(notifTitles.filter((t) => t.includes("BgParent")).length, 0, "R3-P1-5: parent baseline MUST reset when child waitingOn clears to 0");
    clock += 4 * 60_000;
    svc.scanStuckTurns();
    assert.equal(notifTitles.filter((t) => t.includes("BgParent")).length, 1, "R3-P1-5: parent MUST fire stuck alert after baseline reset + threshold");

    await svc.dispose();
  });
});

test("live bug regressions: multi-page 6-subagent pagination, partial tail retention, async subagent completion -> review & autoRead subtask guard", async () => {
  await withTempDir(async (dir) => {
    let clock = Date.parse("2027-01-20T12:00:00.000Z");
    const daemonBox: { fn: ((msg: unknown) => void) | null } = { fn: null };
    const svc = new CockpitService({
      dataDir: dir,
      getPreferences: () => defaultCockpitPreferences,
      nowFn: () => clock,
    });
    await svc.start();

    const makeSubEntry = (idx: number, turnId: string) => ({
      turnId,
      timestamp: new Date(clock - (10 - idx) * 60_000).toISOString(),
      item: {
        type: "tool_call",
        callId: `call_sub_${idx}`,
        name: "invoke_subagent",
        status: "completed",
        detail: {
          type: "sub_agent",
          subAgentType: `Subagent ${idx}`,
          childSessionId: `child_${idx}`,
          description: `Task ${idx}`,
        },
      },
    });

    const olderPage = [makeSubEntry(1, "t-1"), makeSubEntry(2, "t-2"), makeSubEntry(3, "t-3")];
    const newerPage = [
      makeSubEntry(4, "t-4"),
      makeSubEntry(5, "t-5"),
      makeSubEntry(6, "t-6"),
      { turnId: "t-6", timestamp: new Date(clock).toISOString(), item: { type: "assistant_message", text: "全部 6 个子任务完成" } },
    ];

    const mockApi = {
      hosts: { list: async () => ({ self: { serverId: "host-bug" } }) },
      observeEvents: () => ({
        ready: Promise.resolve({ subscriptionId: "sub-bug" }),
        subscribe: (h: { update?: (m: unknown) => void }) => { daemonBox.fn = h.update ?? null; },
        release: async () => {},
      }),
      agents: {
        list: async () => ({ entries: [] }),
        ref: (id: string) => ({
          refresh: async () => ({ agent: { id, status: "idle", title: "测试提问", provider: "antigravity", cwd: "/tmp", pendingPermissions: [] } }),
          queue: { list: async () => ({ items: [] }) },
          backgroundWork: { list: async () => [] },
          timeline: {
            subscribe: () => () => {},
            refetch: async (opts?: { direction?: string; cursor?: { epoch: string; seq: number } }) => {
              if (opts?.direction === "before" && opts.cursor?.seq === 40) {
                return { epoch: "ep-1", hasOlder: false, startCursor: { epoch: "ep-1", seq: 1 }, entries: olderPage };
              }
              return { epoch: "ep-1", hasOlder: true, startCursor: { epoch: "ep-1", seq: 40 }, entries: newerPage };
            },
          },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];

    svc.bindPaseo(mockApi);

    // 1. [Bug #1] Multi-page backward pagination discovers ALL 6 subagents (not just 3 from tail)!
    const brief = await svc.getAgentBrief("a-six", true);
    assert.equal(brief.ledger.providerSubagents?.length, 6, "multi-page timeline probe MUST discover all 6 subagents");

    // 2. Subsequent single-page partial tail refresh (turn.after with hasOlder: true) MUST retain earlier subagents!
    await svc.handleTurnAfter({
      agent: { id: "a-six", workspaceId: "ws-1", parentAgentId: null, provider: "antigravity", cwd: "/tmp", title: "测试提问", background: false, metadata: {} },
      turnId: "t-6",
      outcome: { kind: "completed" },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      svc.getSnapshot().ledgers["a-six"]?.providerSubagents?.length,
      6,
      "partial tail refetch MUST NOT drop earlier historical subagents outside the tail window",
    );

    // 3. [Bug #2B] Running async provider subagent blocks premature autoReadReceipt, and completing while parent idle advances latestTurnEndedAt > readAt!
    await svc.handleTurnAfter({
      agent: { id: "a-async", workspaceId: "ws-1", parentAgentId: null, provider: "antigravity", cwd: "/tmp", title: "等待子任务", background: false, metadata: {} },
      turnId: "acp:msg_async_1",
      outcome: { kind: "completed" },
    });
    await svc.updateReceipt({ agentId: "a-async", markRead: true });
    const readAtBeforeSub = svc.getSnapshot().ledgers["a-async"]!.receipt.readAt!;
    daemonBox.fn?.({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: {
          id: "ps-async-1",
          parentAgentId: "a-async",
          provider: "antigravity",
          title: "Ecosystem Analyst",
          status: "running",
          createdAt: new Date(clock).toISOString(),
          updatedAt: new Date(clock).toISOString(),
          toolCallId: "call_async_1",
        },
      },
    });
    const blockedAutoRead = await svc.autoReadReceipt({
      agentId: "a-async",
      expectedUnreadVersion: svc.getSnapshot().ledgers["a-async"]!.receipt.unreadVersion,
      expectedTurnId: "acp:msg_async_1",
    });
    assert.equal(blockedAutoRead.applied, false, "autoReadReceipt MUST refuse while running subagents are active");

    clock += 10_000;
    daemonBox.fn?.({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: {
          id: "ps-async-1",
          parentAgentId: "a-async",
          provider: "antigravity",
          title: "Ecosystem Analyst",
          status: "completed",
          createdAt: new Date(clock - 10_000).toISOString(),
          updatedAt: new Date(clock).toISOString(),
          toolCallId: "call_async_1",
        },
      },
    });
    const afterAsyncDone = svc.getSnapshot().ledgers["a-async"]!;
    assert.ok(
      Date.parse(afterAsyncDone.latestTurnEndedAt!) > Date.parse(readAtBeforeSub),
      "async subagent completion while parent idle MUST advance latestTurnEndedAt > prior readAt so triage enters review",
    );

    // 4. [Review P1-1] Cold-start new turn B completed while disabled advances latestTurnEndedAt > readAt!
    const coldDir = await mkdtemp(path.join(os.tmpdir(), "zeonest-cockpit-cold-unread-"));
    try {
      const seedStore = new CockpitStateStore(coldDir);
      const seedState = createEmptyPersistedState();
      seedState.agents["a-cold-new"] = {
        updatedAt: "2027-01-20T10:01:00.000Z",
        receipt: {
          readAt: "2027-01-20T10:01:00.000Z",
          readTurnId: "t-A",
          unreadVersion: 1,
          keepUnread: false,
          snoozedUntil: null,
          pinned: false,
          flowTag: "none",
          stuckDismissedTurnId: null,
          errorDismissedAt: null,
          errorDismissedTurnId: null,
        },
        latestTurnId: "t-A",
        latestTurnEndedAt: "2027-01-20T10:00:00.000Z",
        lastError: null,
        deterministicSummary: null,
        aiSummary: null,
      };
      await seedStore.save(seedState);
      const coldSvc = new CockpitService({
        dataDir: coldDir,
        getPreferences: () => defaultCockpitPreferences,
        nowFn: () => clock,
      });
      await coldSvc.start();
      const coldApi = {
        hosts: { list: async () => ({ self: { serverId: "host-cold" } }) },
        agents: {
          list: async () => ({ entries: [] }),
          ref: (id: string) => ({
            refresh: async () => ({ agent: { id, status: "idle", title: id, provider: "pi", cwd: "/tmp", pendingPermissions: [] } }),
            queue: { list: async () => ({ items: [] }) },
            backgroundWork: { list: async () => [] },
            timeline: {
              subscribe: () => () => {},
              refetch: async () => ({
                epoch: "ep-c",
                hasOlder: false,
                entries: [
                  { turnId: "t-B", timestamp: "2027-01-20T10:05:00.000Z", item: { type: "assistant_message", text: "停用期间完成的新轮次 B" } },
                ],
              }),
            },
          }),
        },
      } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
      coldSvc.bindPaseo(coldApi);
      await coldSvc.enrichAgents(["a-cold-new", "a-fresh-dormant"]);
      const coldNew = coldSvc.getSnapshot().ledgers["a-cold-new"]!;
      assert.equal(coldNew.latestTurnId, "t-B");
      assert.equal(coldNew.latestTurnEndedAt, "2027-01-20T10:05:00.000Z", "P1-1: cold-start new turn B MUST advance latestTurnEndedAt > readAt");
      assert.equal(coldNew.receipt.unreadVersion, 2);
      // Brand-new never-tracked historical agent MUST NOT get fabricated unread latestTurnEndedAt
      assert.equal(coldSvc.getSnapshot().ledgers["a-fresh-dormant"]?.latestTurnEndedAt, null);
      await coldSvc.dispose();
    } finally {
      await rm(coldDir, { recursive: true, force: true });
    }

    // 5. [Review P1-2 & P1-3 & P1-4] Timeline-recovered running -> first live completed advances unread;
    // single-page partial tail does NOT suppress subsequent 8-page brief probe;
    // and >40 completed subagents resolve stale running X BEFORE capping to 40!
    await svc.handleTurnAfter({
      agent: { id: "a-six-fresh", workspaceId: "ws-1", parentAgentId: null, provider: "antigravity", cwd: "/tmp", title: "深翻页", background: false, metadata: {} },
      turnId: "t-6",
      outcome: { kind: "completed" },
    });
    await new Promise((r) => setTimeout(r, 20));
    // Single-page partial tail only saw 3 newest subagents; normal getAgentBrief(false) MUST still paginate and find all 6!
    assert.equal(svc.getSnapshot().ledgers["a-six-fresh"]?.providerSubagents?.length, 3);
    const briefAfterPartial = await svc.getAgentBrief("a-six-fresh", false);
    assert.equal(briefAfterPartial.ledger.providerSubagents?.length, 6, "P1-3: normal brief after partial tail refresh MUST still run multi-page probe");

    // P1-2: timeline-recovered running subagent receiving its first live completed advances unread!
    const tlRunEntries = [
      {
        turnId: "t-tlr",
        timestamp: new Date(clock).toISOString(),
        item: {
          type: "tool_call",
          callId: "call_tlr_1",
          name: "invoke_subagent",
          status: "running",
          detail: { type: "sub_agent", subAgentType: "TL Sub", childSessionId: "sub_tlr_1" },
        },
      },
    ];
    // P1-4: 45 newer completed subagents + completed X resolves stale running X before 40-item cap!
    const manyEntries = [
      {
        turnId: "t-many",
        timestamp: new Date(clock - 100_000).toISOString(),
        item: {
          type: "tool_call",
          callId: "call_stale_x",
          name: "invoke_subagent",
          status: "completed",
          detail: { type: "sub_agent", subAgentType: "Stale X", childSessionId: "sub_x" },
        },
      },
      ...Array.from({ length: 45 }, (_, idx) => ({
        turnId: "t-many",
        timestamp: new Date(clock - (45 - idx) * 1000).toISOString(),
        item: {
          type: "tool_call",
          callId: `call_many_${idx}`,
          name: "invoke_subagent",
          status: "completed",
          detail: { type: "sub_agent", subAgentType: `Many ${idx}`, childSessionId: `sub_many_${idx}` },
        },
      })),
    ];
    let manyPhase = 0;
    const p14Api = {
      hosts: { list: async () => ({ self: { serverId: "host-p14" } }) },
      observeEvents: () => ({
        ready: Promise.resolve({ subscriptionId: "sub-p14" }),
        subscribe: (h: { update?: (m: unknown) => void }) => { daemonBox.fn = h.update ?? null; },
        release: async () => {},
      }),
      agents: {
        list: async () => ({ entries: [] }),
        ref: (id: string) => ({
          refresh: async () => ({ agent: { id, status: "idle", title: id, provider: "antigravity", cwd: "/tmp", pendingPermissions: [] } }),
          queue: { list: async () => ({ items: [] }) },
          backgroundWork: { list: async () => [] },
          timeline: {
            subscribe: () => () => {},
            refetch: async () => {
              if (id === "a-tl-to-live") {
                return { epoch: "ep-1", hasOlder: false, entries: tlRunEntries };
              }
              manyPhase += 1;
              if (manyPhase === 1) {
                return {
                  epoch: "ep-1",
                  hasOlder: true,
                  entries: [
                    {
                      turnId: "t-many",
                      timestamp: new Date(clock - 100_000).toISOString(),
                      item: {
                        type: "tool_call",
                        callId: "call_stale_x",
                        name: "invoke_subagent",
                        status: "running",
                        detail: { type: "sub_agent", subAgentType: "Stale X", childSessionId: "sub_x" },
                      },
                    },
                  ],
                };
              }
              return { epoch: "ep-1", hasOlder: true, entries: manyEntries };
            },
          },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
    svc.bindPaseo(p14Api);

    await svc.updateReceipt({ agentId: "a-tl-to-live", markRead: true });
    const tlrReadAt = svc.getSnapshot().ledgers["a-tl-to-live"]!.receipt.readAt!;
    await svc.getAgentBrief("a-tl-to-live", true);
    clock += 5_000;
    daemonBox.fn?.({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: {
          id: "sub_tlr_1",
          parentAgentId: "a-tl-to-live",
          provider: "antigravity",
          title: "TL Sub",
          status: "completed",
          createdAt: new Date(clock - 5_000).toISOString(),
          updatedAt: new Date(clock).toISOString(),
          toolCallId: "call_tlr_1",
        },
      },
    });
    assert.ok(
      Date.parse(svc.getSnapshot().ledgers["a-tl-to-live"]!.latestTurnEndedAt!) > Date.parse(tlrReadAt),
      "P1-2: timeline-recovered running subagent completing via first live event MUST advance unread",
    );
    // [R2-P1-1] Duplicate live completed & subsequent timeline refresh returning completed MUST be idempotent (no unreadVersion bump)!
    const verAfterFirstDone = svc.getSnapshot().ledgers["a-tl-to-live"]!.receipt.unreadVersion;
    await svc.updateReceipt({ agentId: "a-tl-to-live", markRead: true });
    daemonBox.fn?.({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: {
          id: "sub_tlr_1",
          parentAgentId: "a-tl-to-live",
          provider: "antigravity",
          title: "TL Sub",
          status: "completed",
          createdAt: new Date(clock - 5_000).toISOString(),
          updatedAt: new Date(clock).toISOString(),
          toolCallId: "call_tlr_1",
        },
      },
    });
    assert.equal(
      svc.getSnapshot().ledgers["a-tl-to-live"]!.receipt.unreadVersion,
      verAfterFirstDone,
      "R2-P1-1: duplicate live completed MUST NOT bump unreadVersion again",
    );

    await svc.getAgentBrief("a-many", true);
    assert.equal(svc.getSnapshot().ledgers["a-many"]?.providerSubagents?.[0]?.status, "running");
    await svc.getAgentBrief("a-many", true);
    const hasStaleRunningX = (svc.getSnapshot().ledgers["a-many"]?.providerSubagents ?? []).some(
      (s) => s.id === "sub_x" && s.status === "running",
    );
    assert.equal(hasStaleRunningX, false, "P1-4: completed X beyond top-40 MUST resolve stale running X before bounding");

    // 6. [R2-P1-2 & R2-P1-3] Page-2 transient failure MUST NOT consume 8-page probe eligibility OR wipe uncovered reconnect pending IDs!
    let page2FailOnce = true;
    const reconnectSnapBox: { snapshot: (() => void) | null; fn: ((m: unknown) => void) | null } = {
      snapshot: null,
      fn: null,
    };
    const deepApi = {
      hosts: { list: async () => ({ self: { serverId: "host-deep" } }) },
      observeEvents: () => ({
        ready: Promise.resolve({ subscriptionId: "sub-deep" }),
        subscribe: (h: { snapshot?: () => void; update?: (m: unknown) => void }) => {
          reconnectSnapBox.snapshot = h.snapshot ?? null;
          reconnectSnapBox.fn = h.update ?? null;
        },
        release: async () => {},
      }),
      agents: {
        list: async () => ({ entries: [] }),
        ref: (id: string) => ({
          refresh: async () => ({ agent: { id, status: "idle", title: id, provider: "antigravity", cwd: "/tmp", pendingPermissions: [] } }),
          queue: { list: async () => ({ items: [] }) },
          backgroundWork: { list: async () => [] },
          timeline: {
            subscribe: () => () => {},
            refetch: async (opts?: { direction?: string; cursor?: { epoch: string; seq: number } }) => {
              if (opts?.direction === "before" && opts.cursor?.seq === 50) {
                if (page2FailOnce) {
                  page2FailOnce = false;
                  throw new Error("transient page-2 network drop");
                }
                return {
                  epoch: "ep-d",
                  hasOlder: false,
                  startCursor: { epoch: "ep-d", seq: 1 },
                  entries: [
                    {
                      turnId: "t-deep-1",
                      timestamp: new Date(clock + 60_000).toISOString(),
                      item: {
                        type: "tool_call",
                        callId: "call_deep_reconcile",
                        name: "invoke_subagent",
                        status: "completed",
                        detail: { type: "sub_agent", subAgentType: "Deep Reconcile", childSessionId: "sub_deep_1" },
                      },
                    },
                  ],
                };
              }
              return {
                epoch: "ep-d",
                hasOlder: true,
                startCursor: { epoch: "ep-d", seq: 50 },
                entries: [
                  { turnId: "t-deep-2", timestamp: new Date(clock + 10_000).toISOString(), item: { type: "assistant_message", text: "最新回复" } },
                ],
              };
            },
          },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
    svc.bindPaseo(deepApi);
    reconnectSnapBox.snapshot?.();
    await svc.updateReceipt({ agentId: "a-deep", markRead: true });
    reconnectSnapBox.fn?.({
      type: "agent.provider_subagents.update",
      payload: {
        kind: "upsert",
        subagent: {
          id: "sub_deep_1",
          parentAgentId: "a-deep",
          provider: "antigravity",
          title: "Deep Reconcile",
          status: "running",
          createdAt: new Date(clock).toISOString(),
          updatedAt: new Date(clock).toISOString(),
          toolCallId: "call_deep_reconcile",
        },
      },
    });
    // Trigger reconnect -> enrichAgents runs -> page 2 fails transiently!
    // Pending reconcile mark MUST survive AND normal getAgentBrief(false) MUST retry page 2 and reconcile to completed!
    reconnectSnapBox.snapshot?.();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(svc.getSnapshot().ledgers["a-deep"]?.providerSubagents?.[0]?.status, "running");
    const briefRecovered = await svc.getAgentBrief("a-deep", false);
    assert.equal(
      briefRecovered.ledger.providerSubagents?.find((s) => s.id === "sub_deep_1")?.status,
      "completed",
      "R2-P1-2 & R2-P1-3: normal brief after transient page-2 failure MUST retry pagination and preserve pending reconcile mark",
    );

    await svc.dispose();
  });
});

test("Bug #1 (server): persistent watch PaseoApi isolated from ephemeral hook/RPC scopes, HTTP AI summary succeeds with closed hook & trailing turnId:null, and errors surface via aiSummaryError", async () => {
  await withTempDir(async (dir) => {
    setCockpitDataDirOverride(dir);
    try {
      const hooks = new Map<string, (payload: unknown, ctx: unknown) => Promise<void>>();
      const rpcs = new Map<string, (input: unknown, ctx: unknown) => unknown>();
      const serverCtx = {
        addHook: (name: string, fn: (payload: unknown, ctx: unknown) => Promise<void>) => {
          hooks.set(name, fn);
          return () => hooks.delete(name);
        },
        handle: (contract: { name: string }, fn: (input: unknown, ctx: unknown) => unknown) => {
          rpcs.set(contract.name, fn);
        },
        notifications: { send: async () => {} },
        registerSettings: () => ({
          read: async () => ({ status: "ready", values: defaultCockpitPreferences }),
          subscribe: () => () => {},
        }),
      } as unknown as PluginServerContext;

      const stopRpc = contributeRpc(serverCtx);
      const stopServer = contributeServer(serverCtx);

      let persistent1ObserveCalls = 0;
      let persistent2ObserveCalls = 0;
      let ephemeralObserveCalls = 0;
      let lastRefetchLimit: number | null = null;

      const makeScopedPaseo = (label: string, onObserve: () => void, opts?: { closed?: () => boolean }) => ({
        hosts: { list: async () => ({ self: { serverId: `srv_${label}` }, hosts: [] }) },
        observeEvents: () => {
          onObserve();
          return {
            subscribe: () => {},
            release: async () => {},
          };
        },
        agents: {
          list: async () => ({ entries: [] }),
          ref: (agentId: string) => ({
            id: agentId,
            refresh: async () => ({ agent: { id: agentId, title: "Test", provider: "pi", cwd: dir }, project: null }),
            timeline: {
              refetch: async (req?: { limit?: number }) => {
                if (opts?.closed?.()) throw new Error(`scope ${label} already closed`);
                lastRefetchLimit = req?.limit ?? null;
                return {
                  entries: [
                    { turnId: "t-real", item: { type: "user_message", text: "帮我修 Bug" } },
                    { turnId: "t-real", item: { type: "assistant_message", text: "已经修复并验证通过。" } },
                    // Trailing null-turnId entry (observed in real abc5513f!)
                    { turnId: null, item: { type: "system", text: "metadata" } },
                  ],
                  hasOlder: false,
                };
              },
              subscribe: () => {
                if (opts?.closed?.()) throw new Error(`scope ${label} closed`);
                return () => {};
              },
            },
            queue: { list: async () => ({ items: [] }) },
            backgroundWork: { list: async () => [] },
          }),
        },
      });

      const ctrl1 = new AbortController();
      const ctrl2 = new AbortController();
      const watchHandler = rpcs.get(watchCockpitSub.name)!;
      const snapHandler = rpcs.get(snapshotRpc.name)!;
      const turnBeforeHook = hooks.get("agent.turn.before")!;
      const turnAfterHook = hooks.get("agent.turn.after")!;

      const p1 = makeScopedPaseo("p1", () => { persistent1ObserveCalls += 1; });
      const p2 = makeScopedPaseo("p2", () => { persistent2ObserveCalls += 1; });

      // Subscribe watch #1 and #2 -> only watch #1 should mount observeEvents
      const unsub1 = watchHandler({}, { paseo: p1, signal: ctrl1.signal, push: async () => {} }) as () => void;
      const unsub2 = watchHandler({}, { paseo: p2, signal: ctrl2.signal, push: async () => {} }) as () => void;
      assert.equal(persistent1ObserveCalls, 1);
      assert.equal(persistent2ObserveCalls, 0);

      // Fire multiple one-shot RPCs & hooks with ephemeral scopes that close immediately on return!
      for (let i = 0; i < 3; i += 1) {
        let closed = false;
        const eph = makeScopedPaseo(`eph-${i}`, () => { ephemeralObserveCalls += 1; }, { closed: () => closed });
        await snapHandler({}, { paseo: eph });
        closed = true;
      }
      {
        let hookClosed = false;
        const hookApi = makeScopedPaseo("hook-b", () => { ephemeralObserveCalls += 1; }, { closed: () => hookClosed });
        await turnBeforeHook(
          { agent: { id: "a-scope", title: "Scope", provider: "pi", cwd: dir, background: false, parentAgentId: null }, turnId: "t-real" },
          { paseo: hookApi },
        );
        hookClosed = true;
      }
      {
        let hookClosed = false;
        const hookApi = makeScopedPaseo("hook-a", () => { ephemeralObserveCalls += 1; }, { closed: () => hookClosed });
        await turnAfterHook(
          {
            agent: { id: "a-scope", title: "Scope", provider: "pi", cwd: dir, background: false, parentAgentId: null },
            turnId: "t-real",
            outcome: { kind: "completed" },
          },
          { paseo: hookApi },
        );
        hookClosed = true;
      }

      assert.equal(ephemeralObserveCalls, 0, "ephemeral hooks/RPCs MUST NEVER mount observeEvents");
      assert.equal(persistent1ObserveCalls, 1, "ephemeral hooks/RPCs MUST NOT churn persistent observeEvents");
      assert.equal(lastRefetchLimit, 100, "timeline.refetch MUST request limit 100 to survive trailing turnId:null");

      // Closing watch #1 MUST fail over observeEvents cleanly to live watch #2!
      ctrl1.abort();
      unsub1();
      assert.equal(persistent2ObserveCalls, 1, "closing primary watch MUST fail over persistent paseo to watch #2");
      ctrl2.abort();
      unsub2();

      await stopServer();
      stopRpc();
    } finally {
      setCockpitDataDirOverride(null);
    }

    // Now test HTTP delayed AI summary with closed ephemeral hook + failure surfacing via aiSummaryError
    let failHttp = false;
    let httpMaxTokens: number | null = null;
    const prefs: CockpitPreferences = {
      ...defaultCockpitPreferences,
      aiSummaryEnabled: true,
      aiSummaryEngine: "http",
      httpProtocol: "openai",
      httpBaseUrl: "https://example.invalid/v1",
      httpModel: "gpt-test",
    };
    const svc = new CockpitService({
      dataDir: dir,
      getPreferences: () => prefs,
      aiDelayOverrideMs: 25,
      fetchFn: (async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { max_tokens?: number };
        httpMaxTokens = body.max_tokens ?? null;
        if (failHttp) {
          return new Response("upstream 502", { status: 502 });
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    progress: "修复了短命连接覆盖",
                    nextStep: "继续验收",
                    suggestedReplies: ["运行单测"],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });
    await svc.start();

    // No persistent this.paseo bound at all! Only ephemeral hook paseo that closes immediately after handleTurnAfter!
    let hookClosed = false;
    const hookPaseo = {
      agents: {
        ref: (agentId: string) => ({
          id: agentId,
          timeline: {
            refetch: async () => {
              if (hookClosed) throw new Error("hook scope closed");
              return {
                entries: [
                  { turnId: "t-http-1", item: { type: "user_message", text: "修 Bug #1" } },
                  { turnId: "t-http-1", item: { type: "assistant_message", text: "已完成修复。" } },
                  { turnId: null, item: { type: "system", text: "tail" } },
                ],
                hasOlder: false,
              };
            },
          },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];

    await (svc as unknown as { handleTurnAfter: (p: unknown, api?: unknown) => Promise<void> }).handleTurnAfter(
      {
        agent: { id: "a-http", title: "HTTP", provider: "pi", cwd: dir, background: false, parentAgentId: null },
        turnId: "t-http-1",
        outcome: { kind: "completed" },
      },
      hookPaseo,
    );
    hookClosed = true;

    await new Promise((r) => setTimeout(r, 80));
    const snapOk = svc.getSnapshot().ledgers["a-http"] as unknown as Record<string, unknown>;
    assert.ok(snapOk?.aiSummary, "HTTP delayed AI summary MUST succeed even when hook scope closed & no persistent paseo exists");
    assert.ok((httpMaxTokens ?? 0) >= 600, "HTTP summary max_tokens MUST be >= 600");
    assert.equal(snapOk?.aiSummaryError ?? null, null);

    // Next turn fails HTTP -> aiSummaryError MUST surface instead of being silently swallowed!
    failHttp = true;
    hookClosed = false;
    await (svc as unknown as { handleTurnAfter: (p: unknown, api?: unknown) => Promise<void> }).handleTurnAfter(
      {
        agent: { id: "a-http", title: "HTTP", provider: "pi", cwd: dir, background: false, parentAgentId: null },
        turnId: "t-http-2",
        outcome: { kind: "completed" },
      },
      {
        agents: {
          ref: () => ({
            timeline: {
              refetch: async () => ({
                entries: [
                  { turnId: "t-http-2", item: { type: "assistant_message", text: "第二轮回复" } },
                ],
                hasOlder: false,
              }),
            },
          }),
        },
      },
    );
    await new Promise((r) => setTimeout(r, 80));
    const snapErr = svc.getSnapshot().ledgers["a-http"] as unknown as { aiSummaryError?: { turnId: string | null; message: string } | null };
    assert.ok(snapErr?.aiSummaryError?.message.includes("502"), "auto AI summary error MUST surface in aiSummaryError");
    assert.equal(snapErr?.aiSummaryError?.turnId, "t-http-2");

    // Starting a new turn MUST clear aiSummaryError
    await svc.handleTurnBefore({
      agent: { id: "a-http", title: "HTTP", provider: "pi", cwd: dir, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
      turnId: "t-http-3",
    });
    const snapCleared = svc.getSnapshot().ledgers["a-http"] as unknown as { aiSummaryError?: unknown };
    assert.equal(snapCleared?.aiSummaryError ?? null, null, "new turn MUST clear prior aiSummaryError");

    await svc.dispose();
  });
});

test("Bug #4 & Bug #5 (server): snooze expiry wakes with dedup notification & autoRead immunity, and dismissError clears alert without resurrecting on new turn", async () => {
  await withTempDir(async (dir) => {
    let now = Date.parse("2027-01-20T12:00:00.000Z");
    const notifications: Array<{ title: string; body: string; key?: string }> = [];
    const svc = new CockpitService({
      dataDir: dir,
      getPreferences: () => ({ ...defaultCockpitPreferences, soundEnabled: true, notifyOnFinish: false }),
      notify: async (input) => {
        notifications.push({ title: input.title, body: input.body, key: input.key });
        return { delivered: true, id: "n-test" } as unknown as Awaited<ReturnType<NonNullable<ConstructorParameters<typeof CockpitService>[0]["notify"]>>>;
      },
      nowFn: () => now,
      stuckScanIntervalMs: 60_000,
    });
    await svc.start();

    const { paseo } = createMockPaseo();
    svc.bindPaseo(paseo as unknown as Parameters<CockpitService["bindPaseo"]>[0]);

    // Bug #4: set snooze to 12:05, advance clock to 12:06
    const snoozeTarget = "2027-01-20T12:05:00.000Z";
    const futureSnooze = "2027-01-20T13:00:00.000Z";
    await svc.updateReceipt({ agentId: "a-snz", snoozedUntil: snoozeTarget });
    await svc.updateReceipt({ agentId: "a-snz-future", snoozedUntil: futureSnooze });

    now = Date.parse("2027-01-20T12:06:00.000Z");
    const verBefore = svc.getSnapshot().ledgers["a-snz"]!.receipt.unreadVersion;
    (svc as unknown as { scanExpiredSnoozes?: () => void }).scanExpiredSnoozes?.();
    const afterWake = svc.getSnapshot().ledgers["a-snz"]!;
    assert.equal(afterWake.receipt.unreadVersion, verBefore + 1, "expired snooze scan MUST bump unreadVersion");
    assert.equal(notifications.length, 1, "expired snooze MUST emit desktop notification");
    assert.match(notifications[0]!.title, /稍后提醒到期/);

    // Second scan for same snoozedUntil MUST NOT duplicate notification or unreadVersion!
    (svc as unknown as { scanExpiredSnoozes?: () => void }).scanExpiredSnoozes?.();
    assert.equal(notifications.length, 1, "same snoozedUntil MUST be deduplicated");
    assert.equal(svc.getSnapshot().ledgers["a-snz"]!.receipt.unreadVersion, verBefore + 1);

    // autoReadReceipt MUST refuse while snooze is expired!
    const autoRes = await svc.autoReadReceipt({
      agentId: "a-snz",
      expectedUnreadVersion: afterWake.receipt.unreadVersion,
      expectedTurnId: null,
    });
    assert.equal(autoRes.applied, false, "expired snooze MUST be immune to autoReadReceipt");

    // markAllRead clears expired snooze while PRESERVING future snooze!
    await svc.markAllRead(["a-snz", "a-snz-future"]);
    assert.equal(svc.getSnapshot().ledgers["a-snz"]!.receipt.snoozedUntil, null, "markAllRead clears expired snooze");
    assert.equal(
      svc.getSnapshot().ledgers["a-snz-future"]!.receipt.snoozedUntil,
      futureSnooze,
      "markAllRead MUST preserve unexpired future snooze",
    );

    // sendMessage clears expired snooze too!
    await svc.updateReceipt({ agentId: "a-snz", snoozedUntil: "2027-01-20T12:01:00.000Z" });
    await svc.sendMessage({ agentId: "a-snz", text: "继续处理", activeTurnBehavior: "queue" });
    assert.equal(svc.getSnapshot().ledgers["a-snz"]!.receipt.snoozedUntil, null, "sendMessage MUST clear expired snooze");

    // Bug #5: failed turn -> dismissError clears lastError, records errorDismissedAt/TurnId, marks read ->
    // handleTurnBefore resets dismissal WITHOUT resurrecting alert -> new failure re-alerts!
    await svc.handleTurnBefore({
      agent: { id: "a-err", title: "Err", provider: "pi", cwd: dir, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
      turnId: "t-err-1",
    });
    now += 10_000;
    await svc.handleTurnAfter({
      agent: { id: "a-err", title: "Err", provider: "pi", cwd: dir, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
      turnId: "t-err-1",
      outcome: { kind: "failed", error: { message: "boom 1" } },
    });
    assert.equal(svc.getSnapshot().ledgers["a-err"]!.lastError, "boom 1");

    now += 5_000;
    const dismissRes = await (svc as unknown as { updateReceipt: (i: Record<string, unknown>) => Promise<{ applied: boolean; receipt: Record<string, unknown> }> }).updateReceipt({
      agentId: "a-err",
      dismissError: true,
      dismissErrorAt: new Date(now + 1_000).toISOString(),
    });
    assert.equal(dismissRes.applied, true);
    assert.equal(svc.getSnapshot().ledgers["a-err"]!.lastError, null, "dismissError MUST clear lastError");
    assert.equal(dismissRes.receipt.errorDismissedTurnId, "t-err-1");
    assert.equal(dismissRes.receipt.errorDismissedAt, new Date(now + 1_000).toISOString());
    assert.equal(dismissRes.receipt.readTurnId, "t-err-1");
    assert.equal(dismissRes.receipt.keepUnread, false);

    // Starting new turn resets dismissal record without restoring old error
    now += 5_000;
    await svc.handleTurnBefore({
      agent: { id: "a-err", title: "Err", provider: "pi", cwd: dir, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
      turnId: "t-err-2",
    });
    const duringNewTurn = svc.getSnapshot().ledgers["a-err"]!;
    assert.equal((duringNewTurn.receipt as unknown as Record<string, unknown>).errorDismissedAt, null);
    assert.equal((duringNewTurn.receipt as unknown as Record<string, unknown>).errorDismissedTurnId, null);
    assert.equal(duringNewTurn.lastError, null);
    assert.ok(duringNewTurn.activeTurn !== null);

    // New turn fails -> re-alerts!
    now += 5_000;
    await svc.handleTurnAfter({
      agent: { id: "a-err", title: "Err", provider: "pi", cwd: dir, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
      turnId: "t-err-2",
      outcome: { kind: "failed", error: { message: "boom 2" } },
    });
    assert.equal(svc.getSnapshot().ledgers["a-err"]!.lastError, "boom 2");

    await svc.dispose();
  });
});

test("Review R1 regressions (server): P0-1 dismiss survives enrich/brief, P0-2 handleTurnAfter await guard, P1-5 stale dismiss guard, P1-6 persisted snooze dedup, P1-8 HTTP manual retry, P1-9 cold-start failover", async () => {
  await withTempDir(async (dir) => {
    let now = Date.parse("2027-01-20T12:00:00.000Z");
    const notifications: Array<{ title: string; key?: string }> = [];
    let httpSummaryCalls = 0;
    let failHttpManual = false;
    const prefs: CockpitPreferences = {
      ...defaultCockpitPreferences,
      aiSummaryEnabled: true,
      aiSummaryEngine: "http",
      httpProtocol: "openai",
      httpBaseUrl: "https://example.invalid/v1",
      httpModel: "gpt-test",
    };

    const svc = new CockpitService({
      dataDir: dir,
      getPreferences: () => prefs,
      notify: async (input) => {
        notifications.push({ title: input.title, key: input.key });
        return { delivered: true, id: "n-r1" } as unknown as Awaited<ReturnType<NonNullable<ConstructorParameters<typeof CockpitService>[0]["notify"]>>>;
      },
      nowFn: () => now,
      aiDelayOverrideMs: 25,
      stuckScanIntervalMs: 60_000,
      fetchFn: (async () => {
        httpSummaryCalls += 1;
        if (failHttpManual) return new Response("upstream 503", { status: 503 });
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    progress: "手动重试成功",
                    nextStep: "可提交",
                    suggestedReplies: [],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });
    await svc.start();

    // [P0-1] Dismissed error MUST NOT be written back by enrichAgents or getAgentBrief when daemon still reports snap.lastError!
    const errSnap = {
      id: "a-p01",
      title: "Err",
      provider: "pi",
      status: "error",
      lastError: "old daemon error",
      lastActivityAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      cwd: dir,
    };
    const mockApi = {
      hosts: { list: async () => ({ self: { serverId: "srv_r1" }, hosts: [] }) },
      agents: {
        list: async () => ({ entries: [] }),
        ref: (agentId: string) => ({
          id: agentId,
          refresh: async () => ({ agent: errSnap, project: null }),
          timeline: { refetch: async () => ({ entries: [], hasOlder: false }) },
          queue: { list: async () => ({ items: [] }) },
          backgroundWork: { list: async () => [] },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];

    await svc.handleTurnAfter({
      agent: { id: "a-p01", title: "Err", provider: "pi", cwd: dir, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
      turnId: "t-1",
      outcome: { kind: "failed", error: { message: "old daemon error" } },
    });
    const ver1 = svc.getSnapshot().ledgers["a-p01"]!.receipt.unreadVersion;
    now += 2_000;
    const d1 = await svc.updateReceipt({
      agentId: "a-p01",
      dismissError: true,
      dismissErrorAt: errSnap.lastActivityAt,
      expectedUnreadVersion: ver1,
      expectedTurnId: "t-1",
    });
    assert.equal(d1.applied, true);
    assert.equal(svc.getSnapshot().ledgers["a-p01"]!.lastError, null);

    await svc.enrichAgents(["a-p01"], mockApi);
    assert.equal(svc.getSnapshot().ledgers["a-p01"]!.lastError, null, "P0-1: enrichAgents MUST NOT resurrect dismissed lastError");
    const briefAfterDismiss = await svc.getAgentBrief("a-p01", false, mockApi);
    assert.equal(briefAfterDismiss.ledger.lastError, null, "P0-1: getAgentBrief MUST NOT resurrect dismissed lastError");

    // [P1-5] Stale dismissError with old expectedUnreadVersion/expectedTurnId MUST return applied:false and NOT clear T2 error!
    now += 5_000;
    await svc.handleTurnAfter({
      agent: { id: "a-p01", title: "Err", provider: "pi", cwd: dir, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
      turnId: "t-2",
      outcome: { kind: "failed", error: { message: "new T2 failure" } },
    });
    const staleDismiss = await svc.updateReceipt({
      agentId: "a-p01",
      dismissError: true,
      expectedUnreadVersion: ver1,
      expectedTurnId: "t-1",
    });
    assert.equal(staleDismiss.applied, false, "P1-5: stale dismissError MUST return applied:false");
    assert.equal(svc.getSnapshot().ledgers["a-p01"]!.lastError, "new T2 failure", "P1-5: T2 failure MUST remain intact");

    // [P0-2] Slow handleTurnAfter(T1) MUST NOT cancel T2's AI summary or resurrect an archived agent!
    let resolveT1Refetch!: () => void;
    const t1SlowApi = {
      agents: {
        ref: () => ({
          timeline: {
            refetch: () =>
              new Promise((resolve) => {
                resolveT1Refetch = () =>
                  resolve({
                    entries: [{ turnId: "t1", item: { type: "assistant_message", text: "T1 迟到" } }],
                    hasOlder: false,
                  });
              }),
          },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
    const t2FastApi = {
      agents: {
        ref: () => ({
          timeline: {
            refetch: async () => ({
              entries: [{ turnId: "t2", item: { type: "assistant_message", text: "T2 最新输出" } }],
              hasOlder: false,
            }),
          },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];

    const t1Promise = svc.handleTurnAfter(
      {
        agent: { id: "a-p02", title: "Race", provider: "pi", cwd: dir, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
        turnId: "t1",
        outcome: { kind: "completed" },
      },
      t1SlowApi,
    );
    await new Promise((r) => setTimeout(r, 10));
    await svc.handleTurnBefore({
      agent: { id: "a-p02", title: "Race", provider: "pi", cwd: dir, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
      turnId: "t2",
    });
    await svc.handleTurnAfter(
      {
        agent: { id: "a-p02", title: "Race", provider: "pi", cwd: dir, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
        turnId: "t2",
        outcome: { kind: "completed" },
      },
      t2FastApi,
    );
    resolveT1Refetch();
    await t1Promise;
    await new Promise((r) => setTimeout(r, 80));
    const p02Ledger = svc.getSnapshot().ledgers["a-p02"]!;
    assert.equal(p02Ledger.latestTurnId, "t2");
    assert.equal(p02Ledger.aiSummary?.turnId, "t2", "P0-2: late T1 handleTurnAfter MUST NOT cancel T2 delayed AI summary");

    // Archive during slow handleTurnAfter MUST NOT resurrect archived record!
    let resolveArchRefetch!: () => void;
    const archSlowApi = {
      agents: {
        ref: () => ({
          timeline: {
            refetch: () =>
              new Promise((resolve) => {
                resolveArchRefetch = () => resolve({ entries: [], hasOlder: false });
              }),
          },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
    const archTurnP = svc.handleTurnAfter(
      {
        agent: { id: "a-arch-race", title: "Arch", provider: "pi", cwd: dir, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
        turnId: "t-a1",
        outcome: { kind: "completed" },
      },
      archSlowApi,
    );
    await new Promise((r) => setTimeout(r, 10));
    await svc.handleAgentArchived({
      agent: { id: "a-arch-race", title: "Arch", provider: "pi", cwd: dir, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
      archivedAt: new Date(now).toISOString(),
    });
    resolveArchRefetch();
    await archTurnP;
    assert.equal(svc.getSnapshot().ledgers["a-arch-race"], undefined, "P0-2: slow handleTurnAfter MUST NOT resurrect archived agent");

    // [P1-8] HTTP manual retry reuses existing same-turn deterministicSummary without timeline.refetch, and preserves error on failure!
    let brokenTimelineCalls = 0;
    const brokenTimelineApi = {
      agents: {
        ref: () => ({
          refresh: async () => null,
          timeline: {
            refetch: async () => {
              brokenTimelineCalls += 1;
              throw new Error("timeline broken");
            },
          },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
    failHttpManual = true;
    await assert.rejects(() => svc.generateSummaryManual("a-p02", brokenTimelineApi), /503/);
    assert.equal(brokenTimelineCalls, 0, "P1-8: HTTP manual retry MUST reuse same-turn deterministicSummary without timeline.refetch");
    assert.match(svc.getSnapshot().ledgers["a-p02"]!.aiSummaryError?.message ?? "", /503/, "P1-8: failed manual retry MUST preserve aiSummaryError");
    failHttpManual = false;
    const manualOk = await svc.generateSummaryManual("a-p02", brokenTimelineApi);
    assert.equal(manualOk.summary.progress, "手动重试成功");
    assert.equal(svc.getSnapshot().ledgers["a-p02"]!.aiSummaryError, null);
    assert.ok(httpSummaryCalls >= 2);

    // [P1-6] Persisted notifiedSnoozeUntil prevents duplicate wake across restart while downtime first expiry notifies once!
    const snoozeAlreadyNotified = new Date(now - 60_000).toISOString();
    const snoozeDowntimeFuture = new Date(now + 60_000).toISOString();
    await svc.updateReceipt({ agentId: "a-snz-dedup", snoozedUntil: snoozeAlreadyNotified });
    await svc.updateReceipt({ agentId: "a-snz-downtime", snoozedUntil: snoozeDowntimeFuture });
    notifications.length = 0;
    svc.scanExpiredSnoozes();
    assert.equal(notifications.filter((n) => n.key?.includes("a-snz-dedup")).length, 1);
    const verBeforeRestart = svc.getSnapshot().ledgers["a-snz-dedup"]!.receipt.unreadVersion;
    await svc.dispose();

    // Advance clock past downtime snooze and restart a fresh CockpitService on the same dir!
    now += 120_000;
    notifications.length = 0;
    const svc2 = new CockpitService({
      dataDir: dir,
      getPreferences: () => prefs,
      notify: async (input) => {
        notifications.push({ title: input.title, key: input.key });
        return { delivered: true, id: "n-r2" } as unknown as Awaited<ReturnType<NonNullable<ConstructorParameters<typeof CockpitService>[0]["notify"]>>>;
      },
      nowFn: () => now,
      stuckScanIntervalMs: 60_000,
    });
    await svc2.start();
    assert.equal(
      notifications.filter((n) => n.key?.includes("a-snz-dedup")).length,
      0,
      "P1-6: already-notified expired snooze MUST NOT re-notify after plugin restart",
    );
    assert.equal(
      svc2.getSnapshot().ledgers["a-snz-dedup"]!.receipt.unreadVersion,
      verBeforeRestart,
      "P1-6: restart MUST NOT double-bump unreadVersion for already-notified snooze",
    );
    assert.equal(
      notifications.filter((n) => n.key?.includes("a-snz-downtime")).length,
      1,
      "P1-6: snooze that expired during downtime MUST notify once on start()",
    );

    // [P1-9] Cold-start compensation MUST retry on failover connection B if connection A closes while agents.list() is pending!
    let resolveListA!: (val: unknown) => void;
    let listBCalls = 0;
    let enrichBCalls = 0;
    const ctrlA = new AbortController();
    const ctrlB = new AbortController();
    const apiA = {
      hosts: { list: async () => ({ self: { serverId: "srv_a" }, hosts: [] }) },
      agents: {
        list: () => new Promise((r) => { resolveListA = r; }),
        ref: () => ({ refresh: async () => null, timeline: { refetch: async () => ({ entries: [] }) } }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
    const apiB = {
      hosts: { list: async () => ({ self: { serverId: "srv_b" }, hosts: [] }) },
      agents: {
        list: async () => {
          listBCalls += 1;
          return {
            entries: [
              {
                agent: {
                  id: "a-cold-b",
                  status: "running",
                  background: false,
                  pendingPermissions: [],
                },
              },
            ],
          };
        },
        ref: (id: string) => ({
          id,
          refresh: async () => {
            enrichBCalls += 1;
            return { agent: { id, status: "running", title: "Cold B", provider: "pi", cwd: dir, pendingPermissions: [] }, project: null };
          },
          timeline: {
            refetch: async () => ({ entries: [], hasOlder: false }),
            subscribe: () => () => {},
          },
        }),
      },
    } as unknown as Parameters<CockpitService["bindPaseo"]>[0];

    const relA = svc2.bindPersistentPaseo(apiA, ctrlA.signal);
    const relB = svc2.bindPersistentPaseo(apiB, ctrlB.signal);
    await new Promise((r) => setTimeout(r, 10));
    // Close A while A's list() is still pending!
    ctrlA.abort();
    relA();
    await new Promise((r) => setTimeout(r, 30));
    // Late resolution from A must be ignored; B must have completed cold-start compensation!
    resolveListA?.({ entries: [] });
    assert.equal(listBCalls, 1, "P1-9: failover connection B MUST run cold-start compensation when A closed mid-list");
    assert.equal(enrichBCalls, 1, "P1-9: failover cold-start MUST enrich active running agents");
    ctrlB.abort();
    relB();
    await svc2.dispose();

    // [R2-P1-3, P1-4, P1-5, P1-6, P1-7] Round-2 review regressions
    await withTempDir(async (dirR2) => {
      let r2Now = Date.parse("2027-01-21T12:00:00.000Z");
      let resolveHttpMidDismiss!: (res: Response) => void;
      const r2Svc = new CockpitService({
        dataDir: dirR2,
        getPreferences: () => prefs,
        nowFn: () => r2Now,
        stuckScanIntervalMs: 60_000,
        fetchFn: (async () =>
          new Promise<Response>((resolve) => {
            resolveHttpMidDismiss = resolve;
          })) as typeof fetch,
      });
      await r2Svc.start();

      // [R2-P1-3] Metadata-only snap.updatedAt advance MUST NOT resurrect dismissed lastError!
      await r2Svc.handleTurnAfter({
        agent: { id: "a-meta", title: "Old", provider: "pi", cwd: dirR2, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
        turnId: "t-m1",
        outcome: { kind: "failed", error: { message: "err-m1" } },
      });
      r2Now += 1_000;
      await r2Svc.updateReceipt({
        agentId: "a-meta",
        dismissError: true,
        dismissErrorAt: new Date(r2Now).toISOString(),
      });
      const renamedSnapApi = {
        agents: {
          ref: (id: string) => ({
            id,
            refresh: async () => ({
              agent: {
                id,
                title: "Renamed By Auto-Naming",
                provider: "pi",
                status: "error",
                lastError: "err-m1",
                lastActivityAt: "2027-01-21T12:00:00.000Z", // unchanged!
                updatedAt: "2027-01-21T12:05:00.000Z", // advanced only by metadata rename!
                cwd: dirR2,
              },
              project: null,
            }),
            timeline: { refetch: async () => ({ entries: [], hasOlder: false }) },
            queue: { list: async () => ({ items: [] }) },
            backgroundWork: { list: async () => [] },
          }),
        },
      } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
      await r2Svc.enrichAgents(["a-meta"], renamedSnapApi);
      assert.equal(r2Svc.getSnapshot().ledgers["a-meta"]!.lastError, null, "R2-P1-3: metadata updatedAt alone MUST NOT resurrect dismissed error");

      // [R2-P1-5] Clicking dismissError while same-turn manual HTTP summary is in-flight MUST NOT invalidate the summary!
      await r2Svc.handleTurnAfter(
        {
          agent: { id: "a-ai-dis", title: "AI", provider: "pi", cwd: dirR2, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
          turnId: "t-ai-1",
          outcome: { kind: "failed", error: { message: "err-ai" } },
        },
        {
          agents: {
            ref: () => ({
              timeline: {
                refetch: async () => ({
                  entries: [{ turnId: "t-ai-1", item: { type: "assistant_message", text: "失败详情" } }],
                  hasOlder: false,
                }),
              },
            }),
          },
        } as unknown as Parameters<CockpitService["bindPaseo"]>[0],
      );
      const manualP = r2Svc.generateSummaryManual("a-ai-dis");
      await new Promise((r) => setTimeout(r, 10));
      await r2Svc.updateReceipt({ agentId: "a-ai-dis", dismissError: true });
      resolveHttpMidDismiss(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ progress: "已定位原因", nextStep: "修复配置", suggestedReplies: [] }) } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      const manualRes = await manualP;
      assert.equal(manualRes.summary.progress, "已定位原因", "R2-P1-5: dismissError MUST NOT invalidate in-flight same-turn AI summary");

      // [R2-P1-6 & P1-7] Cold-start: (a) A's list() fails while A stays alive -> B retries cold-start;
      // (b) A's list() succeeds then A disconnects before refresh() completes -> A's late refresh() MUST NOT write stale permissions!
      const cA = new AbortController();
      const cB = new AbortController();
      let listB2Calls = 0;
      const failListApi = {
        hosts: { list: async () => ({ self: { serverId: "srv_r2" }, hosts: [] }) },
        agents: {
          list: async () => {
            throw new Error("transient list failure on A");
          },
          ref: () => ({ refresh: async () => null, timeline: { refetch: async () => ({ entries: [] }) } }),
        },
      } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
      const okBackupApi = {
        hosts: { list: async () => ({ self: { serverId: "srv_r2" }, hosts: [] }) },
        agents: {
          list: async () => {
            listB2Calls += 1;
            return { entries: [] };
          },
          ref: () => ({ refresh: async () => null, timeline: { refetch: async () => ({ entries: [] }) } }),
        },
      } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
      const relFailA = r2Svc.bindPersistentPaseo(failListApi, cA.signal);
      const relOkB = r2Svc.bindPersistentPaseo(okBackupApi, cB.signal);
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(listB2Calls, 1, "R2-P1-7: when primary A's list() fails without disconnecting, live backup B MUST retry cold-start");
      cA.abort();
      relFailA();
      cB.abort();
      relOkB();

      // [R2-P1-4] Calling dispose() mid-handleTurnAfter summary wait MUST still flush completed turn state to state.json!
      const hangingSummaryApi = {
        agents: {
          ref: () => ({
            timeline: {
              refetch: () => new Promise(() => {}), // hangs past dispose
            },
          }),
        },
      } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
      const pendingTurnP = r2Svc.handleTurnAfter(
        {
          agent: { id: "a-persist-mid", title: "Mid", provider: "pi", cwd: dirR2, workspaceId: "ws-1", background: false, parentAgentId: null, metadata: {} },
          turnId: "t-mid-1",
          outcome: { kind: "failed", error: { message: "must-persist" } },
        },
        hangingSummaryApi,
      );
      await new Promise((r) => setTimeout(r, 15));
      await r2Svc.dispose();
      await pendingTurnP.catch(() => {});

      const reloaded = new CockpitStateStore(dirR2);
      const persisted = await reloaded.loadStrictForTest();
      assert.equal(persisted.agents["a-persist-mid"]?.latestTurnId, "t-mid-1", "R2-P1-4: dispose during summary wait MUST persist completed turn");
      assert.equal(persisted.agents["a-persist-mid"]?.lastError, "must-persist");
    });

    // [R2-P1-6] Separate fresh service: failover between list() and refresh() drops A's late refresh writeback!
    await withTempDir(async (dirR2b) => {
      const r2bSvc = new CockpitService({
        dataDir: dirR2b,
        getPreferences: () => prefs,
        stuckScanIntervalMs: 60_000,
      });
      await r2bSvc.start();
      let resolveStaleRefreshA!: (val: unknown) => void;
      const ctrlA2 = new AbortController();
      const ctrlB2 = new AbortController();
      const apiA2 = {
        hosts: { list: async () => ({ self: { serverId: "srv_r2b" }, hosts: [] }) },
        agents: {
          list: async () => ({
            entries: [{ agent: { id: "a-stale-cs", status: "running", background: false, pendingPermissions: [] } }],
          }),
          ref: () => ({
            refresh: () => new Promise((r) => { resolveStaleRefreshA = r; }),
            timeline: { refetch: async () => ({ entries: [], hasOlder: false }), subscribe: () => () => {} },
          }),
        },
      } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
      const apiB2 = {
        hosts: { list: async () => ({ self: { serverId: "srv_r2b" }, hosts: [] }) },
        agents: {
          list: async () => ({ entries: [] }),
          ref: () => ({ refresh: async () => null, timeline: { refetch: async () => ({ entries: [] }) } }),
        },
      } as unknown as Parameters<CockpitService["bindPaseo"]>[0];

      const rA2 = r2bSvc.bindPersistentPaseo(apiA2, ctrlA2.signal);
      const rB2 = r2bSvc.bindPersistentPaseo(apiB2, ctrlB2.signal);
      await new Promise((r) => setTimeout(r, 20));
      ctrlA2.abort();
      rA2();
      await new Promise((r) => setTimeout(r, 20));
      // Now A's stale refresh resolves with an old pending permission -> MUST be dropped by coldStartGen barrier!
      resolveStaleRefreshA({
        agent: {
          id: "a-stale-cs",
          status: "running",
          title: "Stale",
          provider: "pi",
          cwd: dirR2b,
          pendingPermissions: [{ id: "stale-perm", provider: "pi", name: "bash", kind: "tool" }],
        },
        project: null,
      });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(
        r2bSvc.getSnapshot().ledgers["a-stale-cs"]?.pendingPermissions.length ?? 0,
        0,
        "R2-P1-6: late refresh from disconnected primary A MUST NOT commit stale permissions after failover",
      );
      ctrlB2.abort();
      rB2();
      await r2bSvc.dispose();
    });

    // [R3-P1-3] Primary A's list() fails (stays alive), backup B takes over cold-start then disconnects mid-list ->
    // coldStartState MUST reset to idle so newly joining connection C succeeds!
    await withTempDir(async (dirR3) => {
      const r3Svc = new CockpitService({
        dataDir: dirR3,
        getPreferences: () => prefs,
        stuckScanIntervalMs: 60_000,
      });
      await r3Svc.start();
      const ctrlA3 = new AbortController();
      const ctrlB3 = new AbortController();
      const ctrlC3 = new AbortController();
      let listC3Calls = 0;
      const apiA3 = {
        hosts: { list: async () => ({ self: { serverId: "srv_r3" }, hosts: [] }) },
        agents: {
          list: async () => { throw new Error("A list failed"); },
          ref: () => ({ refresh: async () => null, timeline: { refetch: async () => ({ entries: [] }) } }),
        },
      } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
      const apiB3 = {
        hosts: { list: async () => ({ self: { serverId: "srv_r3" }, hosts: [] }) },
        agents: {
          list: () => new Promise(() => {}), // hangs until B disconnects
          ref: () => ({ refresh: async () => null, timeline: { refetch: async () => ({ entries: [] }) } }),
        },
      } as unknown as Parameters<CockpitService["bindPaseo"]>[0];
      const apiC3 = {
        hosts: { list: async () => ({ self: { serverId: "srv_r3" }, hosts: [] }) },
        agents: {
          list: async () => {
            listC3Calls += 1;
            return { entries: [] };
          },
          ref: () => ({ refresh: async () => null, timeline: { refetch: async () => ({ entries: [] }) } }),
        },
      } as unknown as Parameters<CockpitService["bindPaseo"]>[0];

      const relA3 = r3Svc.bindPersistentPaseo(apiA3, ctrlA3.signal);
      const relB3 = r3Svc.bindPersistentPaseo(apiB3, ctrlB3.signal);
      await new Promise((r) => setTimeout(r, 20));
      // B disconnects while owning the fallback cold-start while primary A remains alive!
      ctrlB3.abort();
      relB3();
      const relC3 = r3Svc.bindPersistentPaseo(apiC3, ctrlC3.signal);
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(listC3Calls, 1, "R3-P1-3: disconnecting backup cold-start owner B MUST reset state so C completes cold-start");
      ctrlA3.abort();
      relA3();
      ctrlC3.abort();
      relC3();
      await r3Svc.dispose();
    });
  });
});
