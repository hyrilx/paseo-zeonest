import test from "node:test";
import assert from "node:assert/strict";
import {
  cockpitPreferences,
  defaultCockpitPreferences,
  normalizeHttpOrigin,
} from "../shared/settings";
import {
  buildCockpitTriage,
  formatCompactCount,
  formatSnoozeRemainingZh,
  pickNextUrgentAgentId,
  type RosterAgent,
  type RosterProject,
  type RosterWorkspace,
} from "../shared/triage";
import {
  areQuestionsAnswered,
  buildQuestionFormAnswers,
  parseQuestionFormQuestions,
  questionShowsTextInput,
  shouldSubmitEmptyOnDismiss,
} from "../shared/questions";
import {
  extractDeterministicTurnSummary,
  extractTimelineProviderSubagents,
  fitStateToByteBudget,
  mergeProviderSubagents,
  parseAiSummaryResponse,
  utf8ByteLength,
} from "../shared/summary";
import {
  DEFAULT_RECEIPT,
  type CockpitAgentLedger,
  type CockpitPersistedState,
  type PendingPermissionItem,
} from "../shared/contracts";

function makeWorkspace(overrides: Partial<RosterWorkspace> = {}): RosterWorkspace {
  return {
    id: "ws-1",
    hostId: "host-1",
    name: "zeonest",
    title: "Zeonest 主仓",
    projectId: "proj-1",
    projectDisplayName: "paseo-zeonest",
    branch: "feature/cockpit",
    directory: "/tmp/ws-1",
    kind: "worktree",
    background: false,
    indicator: "done",
    diffStat: { additions: 12, deletions: 4 },
    pinnedAt: null,
    labels: [],
    ...overrides,
  };
}

function makeAgent(overrides: Partial<RosterAgent> = {}): RosterAgent {
  return {
    id: "agent-1",
    hostId: "host-1",
    workspaceId: "ws-1",
    parentAgentId: null,
    provider: "pi",
    model: "gemini-4-neon",
    status: "idle",
    background: false,
    backgroundWorkCount: 0,
    title: "默认任务",
    cwd: "/tmp/ws-1",
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:05:00.000Z",
    lastActivityAt: "2027-01-01T00:05:00.000Z",
    requiresAttention: false,
    attentionReason: null,
    currentModeId: null,
    thinkingOptionId: null,
    ...overrides,
  };
}

function makePermission(overrides: Partial<PendingPermissionItem> = {}): PendingPermissionItem {
  return {
    id: "perm-1",
    provider: "pi",
    name: "bash",
    kind: "tool",
    title: "执行命令",
    description: "npm test",
    submittedAt: null,
    ...overrides,
  };
}

test("cockpitPreferences parses empty object with safe defaults and validates bounds", () => {
  const parsed = cockpitPreferences.schema.parse({});
  assert.deepEqual(parsed, defaultCockpitPreferences);
  assert.equal(parsed.autoMarkReadOnFocus, true);
  assert.equal(parsed.autoReadDelayMs, 2000);
  assert.equal(parsed.stuckMinutes, 5);
  assert.equal(parsed.toolErrorLoopThreshold, 3);
  assert.equal(parsed.autoOpenBriefMode, "urgent_only");
  assert.equal(parsed.soundEnabled, false);
  assert.equal(parsed.notifyOnPermission, true);
  assert.equal(parsed.notifyOnErrorOrStuck, true);
  assert.equal(parsed.notifyOnFinish, false);
  assert.equal(parsed.aiSummaryEnabled, false);
  assert.equal(parsed.aiSummaryEngine, "paseo");
  assert.equal(parsed.aiDelaySeconds, 6);

  assert.throws(() => cockpitPreferences.schema.parse({ stuckMinutes: 0 }));
  assert.throws(() => cockpitPreferences.schema.parse({ toolErrorLoopThreshold: 1 }));
  assert.throws(() => cockpitPreferences.schema.parse({ autoReadDelayMs: 999_999 }));
  assert.throws(() => cockpitPreferences.schema.parse({ httpTimeoutMs: 500 }));
});

test("normalizeHttpOrigin extracts canonical http(s) origin and rejects unsafe schemes", () => {
  assert.equal(normalizeHttpOrigin("https://api.example.com:8443/v1/chat"), "https://api.example.com:8443");
  assert.equal(normalizeHttpOrigin("http://127.0.0.1:11434/v1"), "http://127.0.0.1:11434");
  assert.equal(normalizeHttpOrigin("file:///etc/passwd"), null);
  assert.equal(normalizeHttpOrigin("javascript:alert(1)"), null);
  assert.equal(normalizeHttpOrigin("not-a-url"), null);
});

test("buildCockpitTriage enforces six-bucket urgency, snooze penetration, pinned order, and parent/child rules", () => {
  const now = Date.parse("2027-01-01T00:20:00.000Z");
  const workspaces: RosterWorkspace[] = [
    makeWorkspace({ id: "ws-1" }),
    makeWorkspace({
      id: "ws-managed",
      projectId: null,
      projectDisplayName: null,
      name: "scratch-pad",
      title: "独立临时空间",
      kind: "directory",
    }),
  ];
  const projects: RosterProject[] = [
    { id: "proj-1", hostId: "host-1", displayName: "paseo-zeonest", rootPath: "/tmp/repo" },
  ];

  const agents: RosterAgent[] = [
    // Snoozed agent that just received a permission -> MUST penetrate snooze into decision!
    makeAgent({
      id: "a-decision-snoozed",
      title: "待审批穿透稍后",
      requiresAttention: true,
      attentionReason: "permission",
      lastActivityAt: "2027-01-01T00:19:00.000Z",
    }),
    // Parent agent idle, but its folded child needs permission -> parent bubbles up to decision!
    makeAgent({
      id: "a-parent-child-perm",
      title: "父任务（子待审批）",
      status: "idle",
      lastActivityAt: "2027-01-01T00:18:00.000Z",
    }),
    makeAgent({
      id: "a-child-perm",
      parentAgentId: "a-parent-child-perm",
      title: "子任务权限请求",
      requiresAttention: true,
      attentionReason: "permission",
      lastActivityAt: "2027-01-01T00:18:30.000Z",
    }),
    // Parent agent idle while child is running -> waitingOnChildren -> running bucket (NOT review!)
    makeAgent({
      id: "a-parent-waiting",
      title: "父任务等子任务",
      status: "idle",
      requiresAttention: true,
      attentionReason: "finished",
      lastActivityAt: "2027-01-01T00:17:00.000Z",
    }),
    makeAgent({
      id: "a-child-running",
      parentAgentId: "a-parent-waiting",
      title: "子任务执行中",
      status: "running",
      lastActivityAt: "2027-01-01T00:19:50.000Z",
    }),
    // Running silent > 5m (no pending permission) -> alert (stuck silent_timeout)
    makeAgent({
      id: "a-stuck",
      title: "疑似卡滞任务",
      status: "running",
      lastActivityAt: "2027-01-01T00:10:00.000Z",
    }),
    // Running > 5m BUT waiting on permission -> NOT stuck (paused during permission)
    makeAgent({
      id: "a-running-perm-paused",
      title: "权限等待不误报卡滞",
      status: "running",
      requiresAttention: true,
      attentionReason: "permission",
      lastActivityAt: "2027-01-01T00:08:00.000Z",
    }),
    // Review unread (normal vs pinned)
    makeAgent({
      id: "a-review-normal",
      title: "普通未读审阅",
      requiresAttention: true,
      attentionReason: "finished",
      lastActivityAt: "2027-01-01T00:19:30.000Z",
    }),
    makeAgent({
      id: "a-review-pinned",
      title: "置顶未读审阅",
      requiresAttention: true,
      attentionReason: "finished",
      lastActivityAt: "2027-01-01T00:15:00.000Z",
    }),
    // Snoozed review -> stays in snoozed until deadline
    makeAgent({
      id: "a-snoozed",
      title: "稍后审阅",
      requiresAttention: true,
      attentionReason: "finished",
      lastActivityAt: "2027-01-01T00:16:00.000Z",
    }),
    // Orphan child whose parent is NOT in roster -> promoted to root!
    makeAgent({
      id: "a-orphan-child",
      workspaceId: "ws-managed",
      parentAgentId: "archived-missing-parent",
      title: "孤儿子任务",
      status: "idle",
      lastActivityAt: "2027-01-01T00:12:00.000Z",
    }),
  ];

  const ledgers: Record<string, CockpitAgentLedger> = {
    "a-decision-snoozed": {
      receipt: {
        readAt: null,
        readTurnId: null,
        unreadVersion: 2,
        keepUnread: false,
        snoozedUntil: "2027-01-01T01:00:00.000Z",
        pinned: false,
        flowTag: "none",
        stuckDismissedTurnId: null,
        errorDismissedAt: null,
        errorDismissedTurnId: null,
      },
      pendingPermissions: [makePermission({ id: "p-1" })],
      activeTurn: null,
      latestTurnId: "t-1",
      latestTurnEndedAt: null,
      lastError: null,
      deterministicSummary: null,
      aiSummary: null,
    },
    "a-child-perm": {
      receipt: {
        readAt: null,
        readTurnId: null,
        unreadVersion: 1,
        keepUnread: false,
        snoozedUntil: null,
        pinned: false,
        flowTag: "none",
        stuckDismissedTurnId: null,
        errorDismissedAt: null,
        errorDismissedTurnId: null,
      },
      pendingPermissions: [makePermission({ id: "p-child", name: "edit" })],
      activeTurn: null,
      latestTurnId: null,
      latestTurnEndedAt: null,
      lastError: null,
      deterministicSummary: null,
      aiSummary: null,
    },
    "a-stuck": {
      receipt: {
        readAt: null,
        readTurnId: null,
        unreadVersion: 0,
        keepUnread: false,
        snoozedUntil: null,
        pinned: false,
        flowTag: "none",
        stuckDismissedTurnId: null,
        errorDismissedAt: null,
        errorDismissedTurnId: null,
      },
      pendingPermissions: [],
      activeTurn: {
        turnId: "t-stuck",
        startedAt: "2027-01-01T00:10:00.000Z",
        lastProgressAt: "2027-01-01T00:10:00.000Z",
        consecutiveErrorTool: null,
        consecutiveErrorCount: 0,
      },
      latestTurnId: "t-stuck",
      latestTurnEndedAt: null,
      lastError: null,
      deterministicSummary: null,
      aiSummary: null,
    },
    "a-running-perm-paused": {
      receipt: {
        readAt: null,
        readTurnId: null,
        unreadVersion: 1,
        keepUnread: false,
        snoozedUntil: null,
        pinned: false,
        flowTag: "none",
        stuckDismissedTurnId: null,
        errorDismissedAt: null,
        errorDismissedTurnId: null,
      },
      pendingPermissions: [makePermission({ id: "p-paused" })],
      activeTurn: {
        turnId: "t-perm",
        startedAt: "2027-01-01T00:08:00.000Z",
        lastProgressAt: "2027-01-01T00:08:00.000Z",
        consecutiveErrorTool: null,
        consecutiveErrorCount: 0,
      },
      latestTurnId: "t-perm",
      latestTurnEndedAt: null,
      lastError: null,
      deterministicSummary: null,
      aiSummary: null,
    },
    "a-review-pinned": {
      receipt: {
        readAt: null,
        readTurnId: null,
        unreadVersion: 1,
        keepUnread: false,
        snoozedUntil: null,
        pinned: true,
        flowTag: "reviewing",
        stuckDismissedTurnId: null,
        errorDismissedAt: null,
        errorDismissedTurnId: null,
      },
      pendingPermissions: [],
      activeTurn: null,
      latestTurnId: "t-rp",
      latestTurnEndedAt: "2027-01-01T00:15:00.000Z",
      lastError: null,
      deterministicSummary: null,
      aiSummary: null,
    },
    "a-snoozed": {
      receipt: {
        readAt: null,
        readTurnId: null,
        unreadVersion: 1,
        keepUnread: false,
        snoozedUntil: "2027-01-01T01:20:00.000Z",
        pinned: false,
        flowTag: "followup",
        stuckDismissedTurnId: null,
        errorDismissedAt: null,
        errorDismissedTurnId: null,
      },
      pendingPermissions: [],
      activeTurn: null,
      latestTurnId: "t-sn",
      latestTurnEndedAt: "2027-01-01T00:16:00.000Z",
      lastError: null,
      deterministicSummary: null,
      aiSummary: null,
    },
  };

  const result = buildCockpitTriage({
    agents,
    workspaces,
    projects,
    ledgers,
    preferences: defaultCockpitPreferences,
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: true,
    },
  });

  // Top-level roots should have 9 entries (2 children folded under their parents, 1 orphan promoted to root!)
  assert.equal(result.roots.length, 9);

  const byId = new Map(result.roots.map((item) => [item.agent.id, item]));
  assert.equal(byId.get("a-decision-snoozed")?.bucket, "decision");
  assert.equal(byId.get("a-running-perm-paused")?.bucket, "decision");
  assert.equal(byId.get("a-running-perm-paused")?.stuckReason, null, "permission wait pauses stuck detection");
  assert.equal(byId.get("a-parent-child-perm")?.bucket, "decision");
  assert.equal(byId.get("a-parent-child-perm")?.childDecisionCount, 1);
  assert.equal(byId.get("a-parent-child-perm")?.children.length, 1);
  assert.equal(byId.get("a-stuck")?.bucket, "alert");
  assert.equal(byId.get("a-stuck")?.stuckReason, "silent_timeout");
  assert.equal(byId.get("a-parent-waiting")?.bucket, "running");
  assert.equal(byId.get("a-parent-waiting")?.waitingOnChildren, true);
  assert.equal(byId.get("a-snoozed")?.bucket, "snoozed");

  // Orphan child promoted to root and placed in projectless group
  const orphan = byId.get("a-orphan-child");
  assert.ok(orphan);
  assert.equal(orphan.isOrphanPromoted, true);
  assert.equal(orphan.projectGroupKey, "__projectless__");
  assert.equal(orphan.projectDisplayName, "无项目工作区");

  // Within review bucket, pinned item MUST come before newer unpinned item
  const reviewItems = result.buckets.find((b) => b.bucket === "review")?.items ?? [];
  assert.deepEqual(
    reviewItems.map((item) => item.agent.id),
    ["a-review-pinned", "a-review-normal"],
  );

  // Counts reconcile with roots
  assert.equal(result.counts.decision, 3);
  assert.equal(result.counts.alert, 1);
  assert.equal(result.counts.review, 2);
  assert.equal(result.counts.running, 1);
  assert.equal(result.counts.snoozed, 1);
  assert.equal(result.counts.idle, 1);
});

test("extractDeterministicTurnSummary strictly filters targetTurnId and counts consecutive errors by distinct callId", () => {
  const entries = [
    {
      turnId: "turn-A",
      item: { type: "user_message", text: "请修复登录校验并运行单测" },
    },
    {
      turnId: "turn-A",
      item: {
        type: "tool_call",
        callId: "c1",
        name: "edit",
        status: "completed",
        error: null,
        detail: { type: "edit", filePath: "src/auth.ts" },
      },
    },
    {
      turnId: "turn-A",
      item: {
        type: "tool_call",
        callId: "c2",
        name: "bash",
        status: "running",
        error: null,
        detail: { type: "shell", command: "npm test" },
      },
    },
    // Duplicate streaming updates for the SAME callId c2 must NOT double count!
    {
      turnId: "turn-A",
      item: {
        type: "tool_call",
        callId: "c2",
        name: "bash",
        status: "failed",
        error: "exit 1",
        detail: { type: "shell", command: "npm test" },
      },
    },
    {
      turnId: "turn-A",
      item: {
        type: "tool_call",
        callId: "c2",
        name: "bash",
        status: "failed",
        error: "exit 1",
        detail: { type: "shell", command: "npm test" },
      },
    },
    {
      turnId: "turn-A",
      item: {
        type: "tool_call",
        callId: "c3",
        name: "bash",
        status: "failed",
        error: "exit 1",
        detail: { type: "shell", command: "npm test" },
      },
    },
    {
      turnId: "turn-A",
      item: {
        type: "tool_call",
        callId: "c4",
        name: "bash",
        status: "failed",
        error: "exit 1",
        detail: { type: "shell", command: "npm test" },
      },
    },
    {
      turnId: "turn-A",
      item: { type: "assistant_message", text: "已修改 auth.ts，但单测连续失败 3 次，需要排查环境变量。" },
    },
    {
      turnId: "turn-B",
      item: { type: "assistant_message", text: "这是新轮次 B 的内容，绝不能混入 A" },
    },
  ];

  const summaryA = extractDeterministicTurnSummary(entries, "turn-A");
  assert.ok(summaryA);
  assert.equal(summaryA.turnId, "turn-A");
  assert.match(summaryA.latestReplyExcerpt, /auth\.ts/);
  assert.doesNotMatch(summaryA.latestReplyExcerpt, /轮次 B/);
  assert.equal(summaryA.touchedFiles.length, 1);
  assert.equal(summaryA.touchedFiles[0]?.path, "src/auth.ts");
  assert.equal(summaryA.toolStats.total, 4);
  assert.equal(summaryA.toolStats.failed, 3);
  assert.equal(summaryA.toolStats.consecutiveErrorTool, "bash");
  assert.equal(summaryA.toolStats.consecutiveErrorCount, 3);

  // Non-existent turnId returns null and NEVER falls back to turn-B
  assert.equal(extractDeterministicTurnSummary(entries, "turn-missing"), null);
});

test("parseAiSummaryResponse strips <think>, parses JSON, and bounds suggestedReplies", () => {
  const raw = `<think>内部推理过程不应泄露</think>\n\`\`\`json\n{"progress":"完成了认证模块重构并通过单测","nextStep":"可合并或补充边界用例","suggestedReplies":["继续补充空密码边界单测","准备提交当前改动","多余第三条应裁掉"]}\n\`\`\``;
  const parsed = parseAiSummaryResponse(raw);
  assert.ok(parsed);
  assert.equal(parsed.progress, "完成了认证模块重构并通过单测");
  assert.equal(parsed.nextStep, "可合并或补充边界用例");
  assert.deepEqual(parsed.suggestedReplies, ["继续补充空密码边界单测", "准备提交当前改动"]);
});

test("fitStateToByteBudget guarantees serialized UTF-8 bytes stay within budget for multibyte Chinese & long filenames", () => {
  assert.equal(utf8ByteLength("abc"), 3);
  assert.equal(utf8ByteLength("驾驶舱"), 9);
  assert.equal(utf8ByteLength("🚀"), 4);

  const agents: CockpitPersistedState["agents"] = {};
  for (let i = 0; i < 60; i += 1) {
    const id = `agent-${String(i).padStart(3, "0")}`;
    agents[id] = {
      updatedAt: new Date(Date.parse("2027-01-01T00:00:00.000Z") + i * 60_000).toISOString(),
      receipt: {
        readAt: null,
        readTurnId: null,
        unreadVersion: i === 0 ? 5 : 0,
        keepUnread: i === 0,
        snoozedUntil: null,
        pinned: i === 1,
        flowTag: i === 1 ? "reviewing" : "none",
        stuckDismissedTurnId: null,
        errorDismissedAt: null,
        errorDismissedTurnId: null,
      },
      latestTurnId: `turn-${i}`,
      latestTurnEndedAt: new Date(Date.parse("2027-01-01T00:00:00.000Z") + i * 60_000).toISOString(),
      lastError: null,
      deterministicSummary: {
        turnId: `turn-${i}`,
        latestReplyExcerpt: "中文摘要内容".repeat(45),
        latestUserPromptExcerpt: "用户请求描述".repeat(25),
        touchedFiles: Array.from({ length: 20 }, (_, j) => ({
          path: `src/模块/${"超长目录名".repeat(8)}/file-${j}.ts`,
          kind: "edit" as const,
        })),
        toolStats: {
          total: 12,
          failed: 0,
          consecutiveErrorTool: null,
          consecutiveErrorCount: 0,
        },
        lastToolSummary: "edit: src/file.ts",
        outcome: "completed",
        errorExcerpt: null,
        extractedAt: "2027-01-01T00:00:00.000Z",
      },
      aiSummary: {
        turnId: `turn-${i}`,
        progress: "阶段性进展说明".repeat(12),
        nextStep: "下一步行动建议".repeat(12),
        suggestedReplies: ["继续优化性能并补齐测试", "直接准备代码审阅"],
        engine: "paseo",
        model: "gemini-4-neon",
        generatedAt: "2027-01-01T00:00:00.000Z",
      },
    };
  }

  const input: CockpitPersistedState = { version: 1, agents };
  const budget = 16 * 1024; // Tight 16 KiB budget to force multi-stage trimming + eviction
  const fitted = fitStateToByteBudget(input, budget);
  const serialized = JSON.stringify(fitted);
  assert.ok(utf8ByteLength(serialized) <= budget, `expected <= ${budget}, got ${utf8ByteLength(serialized)}`);
  // Pinned and unread receipts MUST be prioritized over older idle entries
  assert.ok(fitted.agents["agent-000"], "keepUnread receipt preserved");
  assert.ok(fitted.agents["agent-001"], "pinned receipt preserved");
  assert.equal(fitted.agents["agent-001"]?.receipt.pinned, true);
  assert.equal(fitted.agents["agent-000"]?.receipt.keepUnread, true);
});

test("review regressions: bucket urgency outranks pinned in roots, stale turn summaries are hidden, and raw touched file paths survive compaction", () => {
  const now = Date.parse("2027-01-01T00:20:00.000Z");
  const agents = [
    makeAgent({ id: "a-pinned-idle", title: "置顶空闲", status: "idle" }),
    makeAgent({
      id: "a-unpinned-decision",
      title: "未置顶待决策",
      status: "idle",
      requiresAttention: true,
      attentionReason: "permission",
    }),
  ];
  const ledgers: Record<string, CockpitAgentLedger> = {
    "a-pinned-idle": {
      receipt: {
        readAt: "2027-01-01T00:19:00.000Z",
        readTurnId: "t-2",
        unreadVersion: 0,
        keepUnread: false,
        snoozedUntil: null,
        pinned: true,
        flowTag: "none",
        stuckDismissedTurnId: null,
        errorDismissedAt: null,
        errorDismissedTurnId: null,
      },
      pendingPermissions: [],
      activeTurn: null,
      latestTurnId: "t-2",
      latestTurnEndedAt: "2027-01-01T00:19:00.000Z",
      lastError: null,
      // Stale turn t-1 summaries must NOT leak into t-2 headline (P0-3)
      deterministicSummary: {
        turnId: "t-1",
        latestReplyExcerpt: "上一轮旧回复",
        latestUserPromptExcerpt: "",
        touchedFiles: [],
        toolStats: { total: 0, failed: 0, consecutiveErrorTool: null, consecutiveErrorCount: 0 },
        lastToolSummary: null,
        outcome: "completed",
        errorExcerpt: null,
        extractedAt: "2027-01-01T00:00:00.000Z",
      },
      aiSummary: {
        turnId: "t-1",
        progress: "上一轮旧AI总结",
        nextStep: "旧下一步",
        suggestedReplies: [],
        engine: "paseo",
        model: "m",
        generatedAt: "2027-01-01T00:00:00.000Z",
      },
    },
  };

  const triage = buildCockpitTriage({
    agents,
    workspaces: [makeWorkspace()],
    projects: [],
    ledgers,
    preferences: defaultCockpitPreferences,
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: true,
    },
  });

  // P1-11: decision MUST rank before pinned idle in roots!
  assert.equal(triage.roots[0]?.agent.id, "a-unpinned-decision");
  assert.equal(pickNextUrgentAgentId(triage.roots, null), "a-unpinned-decision");
  // P0-3: stale t-1 headline MUST NOT appear for t-2
  const idleNode = triage.allNodesById.get("a-pinned-idle");
  assert.doesNotMatch(idleNode?.headline ?? "", /上一轮旧/);

  // P2-1: paths with multiple consecutive spaces are preserved verbatim (never normalized or ellipsis-truncated)
  const spacedPath = "src/my  spaced   dir/deep  file.ts";
  const extracted = extractDeterministicTurnSummary(
    [
      {
        turnId: "t-sp",
        item: {
          type: "tool_call",
          callId: "c1",
          name: "edit",
          status: "completed",
          error: null,
          detail: { type: "edit", filePath: spacedPath },
        },
      },
    ],
    "t-sp",
  );
  assert.equal(extracted?.touchedFiles[0]?.path, spacedPath);
});

test("dormant bucket, hybrid workspace aggregation, snooze countdown formatting, and structured ask_question helpers", () => {
  const now = Date.parse("2027-01-20T12:00:00.000Z");
  const workspaces: RosterWorkspace[] = [
    makeWorkspace({ id: "ws-mixed", title: "混合工作区", branch: "feat/mixed" }),
    makeWorkspace({ id: "ws-dormant", title: "沉睡工作区", branch: "old-branch" }),
    makeWorkspace({ id: "ws-pinned-old", title: "置顶老工作区", branch: "keep-alive" }),
  ];
  const projects: RosterProject[] = [
    { id: "proj-1", hostId: "host-1", displayName: "paseo-zeonest", rootPath: "/repo" },
  ];

  const agents: RosterAgent[] = [
    // ws-mixed has one recent idle (2d) + one stale idle (15d) -> MUST stay together in idleWorkspaces!
    makeAgent({ id: "a-mix-new", workspaceId: "ws-mixed", title: "近期会话", lastActivityAt: "2027-01-18T12:00:00.000Z" }),
    makeAgent({ id: "a-mix-old", workspaceId: "ws-mixed", title: "较旧会话", lastActivityAt: "2027-01-05T12:00:00.000Z" }),
    // ws-dormant only has stale unpinned agents (10d) -> MUST enter dormantWorkspaces!
    makeAgent({ id: "a-dorm-1", workspaceId: "ws-dormant", title: "老会话一", lastActivityAt: "2027-01-10T11:00:00.000Z" }),
    // ws-pinned-old is 20d old but pinned -> exempt from dormant, stays in idleWorkspaces!
    makeAgent({ id: "a-pin-old", workspaceId: "ws-pinned-old", title: "置顶老会话", lastActivityAt: "2026-12-31T12:00:00.000Z" }),
  ];

  const ledgers: Record<string, CockpitAgentLedger> = {
    "a-pin-old": {
      receipt: {
        readAt: "2026-12-31T12:00:00.000Z",
        readTurnId: null,
        unreadVersion: 0,
        keepUnread: false,
        snoozedUntil: null,
        pinned: true,
        flowTag: "none",
        stuckDismissedTurnId: null,
        errorDismissedAt: null,
        errorDismissedTurnId: null,
      },
      pendingPermissions: [],
      activeTurn: null,
      latestTurnId: null,
      latestTurnEndedAt: null,
      lastError: null,
      deterministicSummary: null,
      aiSummary: null,
    },
  };

  const result = buildCockpitTriage({
    agents,
    workspaces,
    projects,
    ledgers,
    preferences: { ...defaultCockpitPreferences, staleInactiveDays: 7 },
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: true,
    },
  });

  assert.deepEqual(
    result.idleWorkspaces.map((g) => g.workspaceId),
    ["ws-pinned-old", "ws-mixed"],
    "pinned workspace ranks first and mixed workspace stays unsplit in idle",
  );
  assert.equal(result.idleWorkspaces[1]?.members.length, 2);
  assert.deepEqual(
    result.dormantWorkspaces.map((g) => g.workspaceId),
    ["ws-dormant"],
  );
  assert.equal(result.agentCountByWorkspaceId.get("ws-mixed"), 2);

  // staleInactiveDays = 0 disables dormant classification completely
  const disabledDormant = buildCockpitTriage({
    agents,
    workspaces,
    projects,
    ledgers,
    preferences: { ...defaultCockpitPreferences, staleInactiveDays: 0 },
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: true,
    },
  });
  assert.equal(disabledDormant.dormantWorkspaces.length, 0);
  assert.equal(disabledDormant.idleWorkspaces.length, 3);

  // formatSnoozeRemainingZh
  assert.equal(formatSnoozeRemainingZh(null, now), null);
  assert.equal(formatSnoozeRemainingZh("2027-01-20T11:59:00.000Z", now), null);
  const rem14 = formatSnoozeRemainingZh("2027-01-20T12:14:00.000Z", now);
  assert.ok(rem14);
  assert.equal(rem14.remainingLabel, "剩 14m");
  assert.match(rem14.fullLabel, /^剩 14m（至 /);
  const rem1h20 = formatSnoozeRemainingZh("2027-01-20T13:20:00.000Z", now);
  assert.equal(rem1h20?.remainingLabel, "剩 1h 20m");

  // Structured ask_question parsing & answer building (matching Paseo QuestionFormCard)
  const parsedQs = parseQuestionFormQuestions({
    questions: [
      {
        header: "框架",
        question: "选择哪个方案？",
        multiSelect: false,
        options: [
          { label: "方案A", description: "推荐" },
          { label: "方案B" },
        ],
      },
      {
        header: "特性",
        question: "启用哪些能力？",
        multiSelect: true,
        allowOther: true,
        options: [{ label: "缓存" }, { label: "日志" }],
      },
    ],
  });
  assert.ok(parsedQs && parsedQs.length === 2);
  assert.equal(areQuestionsAnswered(parsedQs, { 0: new Set([0]) }, {}), false);
  const selected = { 0: new Set([0]), 1: new Set([0, 1]) };
  const custom = { 1: "监控" };
  assert.equal(areQuestionsAnswered(parsedQs, selected, custom), true);
  const answers = buildQuestionFormAnswers(parsedQs, selected, custom);
  assert.equal(answers["框架"], "方案A");
  assert.equal(answers["选择哪个方案？"], "方案A");
  assert.equal(answers["特性"], "缓存, 日志, 监控");
  assert.equal(answers["启用哪些能力？"], "缓存, 日志, 监控");

  const optionalFreeText = parseQuestionFormQuestions({
    questions: [{ header: "备注", question: "补充说明", options: [], allowEmpty: true }],
  });
  assert.ok(optionalFreeText);
  assert.equal(shouldSubmitEmptyOnDismiss(optionalFreeText), true);

  // [P1-6] Searching ONLY the older member of a mixed/pinned workspace MUST NOT flip it into dormant!
  const searchOldInMixed = buildCockpitTriage({
    agents,
    workspaces,
    projects,
    ledgers,
    preferences: { ...defaultCockpitPreferences, staleInactiveDays: 7 },
    now,
    filter: {
      query: "较旧会话",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: true,
    },
  });
  assert.deepEqual(
    searchOldInMixed.idleWorkspaces.map((g) => g.workspaceId),
    ["ws-mixed"],
    "matching older member in mixed workspace MUST keep workspace in idleWorkspaces",
  );
  assert.equal(searchOldInMixed.dormantWorkspaces.length, 0);

  // [P1-6] Filtering bucket=dormant MUST NOT pull mixed workspace's older member out of idle!
  const filterDormant = buildCockpitTriage({
    agents,
    workspaces,
    projects,
    ledgers,
    preferences: { ...defaultCockpitPreferences, staleInactiveDays: 7 },
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "dormant",
      showBackground: false,
      showSnoozed: true,
    },
  });
  assert.deepEqual(
    filterDormant.dormantWorkspaces.map((g) => g.workspaceId),
    ["ws-dormant"],
  );

  // [P1-3] Paseo v0.22.1 parity: fixed options without allowOther/isOther disallow free text;
  // allowOther: false does NOT override isOther: true; multiSelect preserves Set insertion order!
  const fixedAndIsOther = parseQuestionFormQuestions({
    questions: [
      {
        header: "固定",
        question: "单选固定？",
        options: [{ label: "A" }, { label: "B" }],
      },
      {
        header: "兼容",
        question: "测试 isOther",
        allowOther: false,
        isOther: true,
        multiSelect: true,
        options: [{ label: "首项" }, { label: "次项" }],
      },
    ],
  });
  assert.ok(fixedAndIsOther && fixedAndIsOther.length === 2);
  assert.equal(questionShowsTextInput(fixedAndIsOther[0]!), false, "fixed options without allowOther/isOther must hide text input");
  assert.equal(fixedAndIsOther[1]!.allowOther, true, "isOther:true must enable allowOther even if allowOther:false");
  const reverseSelected = new Set<number>();
  reverseSelected.add(1);
  reverseSelected.add(0);
  const orderedAnswers = buildQuestionFormAnswers(fixedAndIsOther, { 0: new Set([0]), 1: reverseSelected }, {});
  assert.equal(orderedAnswers["兼容"], "次项, 首项", "multiSelect must preserve Set insertion order");
});

test("dual-layer subagent perception & unified workspace-first 7-bucket model (zero split workspaces)", () => {
  const now = Date.parse("2027-01-20T12:00:00.000Z");

  // 1. Timeline detail.type === "sub_agent" extraction & authoritative live merge
  const extracted = extractTimelineProviderSubagents([
    {
      turnId: "t-1",
      timestamp: "2027-01-20T11:50:00.000Z",
      item: {
        type: "tool_call",
        callId: "call_sub_1",
        name: "invoke_subagent",
        status: "completed",
        detail: {
          type: "sub_agent",
          subAgentType: "Dev Stack Researcher",
          description: "调研本地环境与工具链",
          childSessionId: "sub_1",
          actions: [{ index: 0, toolName: "bash", summary: "sw_vers" }],
        },
      },
    },
    {
      turnId: "t-2",
      timestamp: "2027-01-20T11:58:00.000Z",
      item: {
        type: "tool_call",
        callId: "call_sub_2",
        name: "invoke_subagent",
        status: "running",
        detail: {
          type: "sub_agent",
          subAgentType: "System Health",
          description: "系统负载分析",
        },
      },
    },
  ]);
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0]?.title, "System Health", "running provider subagent MUST sort first");
  assert.equal(extracted[0]?.status, "running");
  assert.equal(extracted[1]?.lastAction, "bash: sw_vers");

  // Live async provider_subagents.update wins on status even if parent tool_call already returned completed!
  const merged = mergeProviderSubagents(
    [
      {
        id: "sub_1",
        parentSubagentId: null,
        title: "Dev Stack Researcher",
        description: null,
        subtitle: "异步调研中",
        status: "running",
        toolCallId: "call_sub_1",
        updatedAt: "2027-01-20T11:59:30.000Z",
        lastAction: null,
        archived: false,
      },
    ],
    extracted,
  );
  assert.equal(merged.length, 2, "matching id/toolCallId MUST deduplicate");
  const liveMerged = merged.find((s) => s.id === "sub_1");
  assert.equal(liveMerged?.status, "running", "live daemon status MUST win over completed tool_call");
  assert.equal(liveMerged?.lastAction, "bash: sw_vers", "timeline lastAction backfills missing live field");

  // 2. Unified Workspace-first bucketing: multi-agent workspace where 1 agent runs & 1 is dormant NEVER splits!
  const workspaces: RosterWorkspace[] = [
    makeWorkspace({ id: "ws-multi", hostId: "host-a", title: "测试用", projectId: "p-1", projectDisplayName: "hyrilx" }),
    makeWorkspace({ id: "ws-idle-wait", hostId: "host-a", title: "等待子任务空间", projectId: "p-1", projectDisplayName: "hyrilx" }),
  ];
  const projects: RosterProject[] = [{ id: "p-1", hostId: "host-a", displayName: "hyrilx", rootPath: "/hyrilx" }];
  const agents: RosterAgent[] = [
    makeAgent({
      id: "a-running",
      hostId: "host-a",
      workspaceId: "ws-multi",
      title: "🤖 测试提问",
      status: "running",
      lastActivityAt: "2027-01-20T11:50:00.000Z",
    }),
    makeAgent({
      id: "a-sibling-old",
      hostId: "host-a",
      workspaceId: "ws-multi",
      title: "测试用",
      status: "closed",
      lastActivityAt: "2027-01-01T12:00:00.000Z",
    }),
    makeAgent({
      id: "a-idle-parent",
      hostId: "host-a",
      workspaceId: "ws-idle-wait",
      title: "主控会话",
      status: "idle",
      lastActivityAt: "2027-01-20T11:55:00.000Z",
    }),
  ];

  const ledgers: Record<string, CockpitAgentLedger> = {
    "a-running": {
      receipt: { ...DEFAULT_RECEIPT },
      pendingPermissions: [],
      activeTurn: {
        turnId: "t-run",
        startedAt: "2027-01-20T11:40:00.000Z",
        lastProgressAt: "2027-01-20T11:40:00.000Z", // 20m silent, would be stuck EXCEPT running provider subagent pauses it!
        consecutiveErrorTool: null,
        consecutiveErrorCount: 0,
      },
      latestTurnId: "t-run",
      latestTurnEndedAt: null,
      lastError: null,
      deterministicSummary: null,
      aiSummary: null,
      providerSubagents: [
        {
          id: "ps-1",
          parentSubagentId: null,
          title: "Deep Analyst",
          description: "深度分析",
          subtitle: null,
          status: "running",
          toolCallId: "c-ps-1",
          updatedAt: "2027-01-20T11:59:00.000Z",
          lastAction: "rg: search",
          archived: false,
        },
      ],
    },
    "a-idle-parent": {
      receipt: { ...DEFAULT_RECEIPT },
      pendingPermissions: [],
      activeTurn: null,
      latestTurnId: null,
      latestTurnEndedAt: null,
      lastError: null,
      deterministicSummary: null,
      aiSummary: null,
      providerSubagents: [
        {
          id: "ps-2",
          parentSubagentId: null,
          title: "Async Worker",
          description: null,
          subtitle: null,
          status: "running",
          toolCallId: "c-ps-2",
          updatedAt: "2027-01-20T11:59:00.000Z",
          lastAction: null,
          archived: false,
        },
      ],
    },
  };

  const triage = buildCockpitTriage({
    agents,
    workspaces,
    projects,
    ledgers,
    preferences: { ...defaultCockpitPreferences, stuckMinutes: 5, staleInactiveDays: 7 },
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: true,
    },
  });

  // Running provider subagent pauses silent_timeout stuck on parent & surfaces runningSubtaskCount even when parent is running!
  const runningParent = triage.allNodesById.get("a-running");
  assert.equal(runningParent?.bucket, "running", "running provider subagent MUST pause silent_timeout stuck alert");
  assert.equal(runningParent?.runningSubtaskCount, 1);
  assert.match(runningParent?.headline ?? "", /1 个子任务运行中/);

  // Idle parent with running provider subagent promotes to running with waitingOnChildren = true!
  const waitingParent = triage.allNodesById.get("a-idle-parent");
  assert.equal(waitingParent?.bucket, "running");
  assert.equal(waitingParent?.waitingOnChildren, true);
  assert.match(waitingParent?.headline ?? "", /等待 1 个子任务/);

  // Unified workspace bucketing: ws-multi rises WHOLE into running with BOTH members; ZERO split into dormant!
  const runningBucket = triage.workspaceBuckets.find((b) => b.bucket === "running");
  assert.equal(runningBucket?.workspaces.length, 2);
  const wsMulti = runningBucket?.workspaces.find((w) => w.workspaceId === "ws-multi");
  assert.ok(wsMulti);
  assert.deepEqual(
    wsMulti.members.map((m) => m.agent.id),
    ["a-running", "a-sibling-old"],
    "sibling agent in active workspace MUST stay attached inside the workspace card",
  );
  assert.equal(triage.dormantWorkspaces.length, 0, "sibling dormant agent MUST NOT split workspace into dormant");
  assert.equal(triage.workspaceCounts.running, 2);

  // formatCompactCount parity
  assert.equal(formatCompactCount(46130), "46.1k");
  assert.equal(formatCompactCount(950), "950");
  assert.equal(formatCompactCount(120_400), "120k");

  // [P1-3] Explicit ledger.waitingOn === 0 overrides coarse client backgroundWorkCount (heartbeat-only)
  const heartbeatTriage = buildCockpitTriage({
    agents: [
      makeAgent({
        id: "a-hb",
        hostId: "host-a",
        workspaceId: "ws-multi",
        status: "idle",
        backgroundWorkCount: 1,
        lastActivityAt: "2027-01-20T11:55:00.000Z",
      }),
    ],
    workspaces,
    projects,
    ledgers: {
      "a-hb": {
        receipt: { ...DEFAULT_RECEIPT },
        pendingPermissions: [],
        activeTurn: null,
        latestTurnId: null,
        latestTurnEndedAt: null,
        lastError: null,
        deterministicSummary: null,
        aiSummary: null,
        waitingOn: 0,
      },
    },
    preferences: defaultCockpitPreferences,
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: true,
    },
  });
  assert.equal(heartbeatTriage.allNodesById.get("a-hb")?.bucket, "idle", "explicit waitingOn: 0 MUST override heartbeat backgroundWorkCount");

  // [P1-6] Explicit showSnoozed:false removes snoozed members from mixed running+snoozed AND reveals idle sibling in snoozed+idle!
  const snoozeMixed = buildCockpitTriage({
    agents: [
      makeAgent({ id: "a-m-run", hostId: "host-a", workspaceId: "ws-multi", status: "running", lastActivityAt: "2027-01-20T11:59:00.000Z" }),
      makeAgent({ id: "a-m-snz", hostId: "host-a", workspaceId: "ws-multi", status: "idle", lastActivityAt: "2027-01-20T11:50:00.000Z" }),
      makeAgent({ id: "a-s-snz", hostId: "host-a", workspaceId: "ws-idle-wait", status: "idle", lastActivityAt: "2027-01-20T11:52:00.000Z" }),
      makeAgent({ id: "a-s-idl", hostId: "host-a", workspaceId: "ws-idle-wait", status: "idle", lastActivityAt: "2027-01-20T11:51:00.000Z" }),
    ],
    workspaces,
    projects,
    ledgers: {
      "a-m-snz": {
        receipt: { ...DEFAULT_RECEIPT, snoozedUntil: "2027-01-20T14:00:00.000Z" },
        pendingPermissions: [],
        activeTurn: null,
        latestTurnId: null,
        latestTurnEndedAt: null,
        lastError: null,
        deterministicSummary: null,
        aiSummary: null,
      },
      "a-s-snz": {
        receipt: { ...DEFAULT_RECEIPT, snoozedUntil: "2027-01-20T14:00:00.000Z" },
        pendingPermissions: [],
        activeTurn: null,
        latestTurnId: null,
        latestTurnEndedAt: null,
        lastError: null,
        deterministicSummary: null,
        aiSummary: null,
      },
    },
    preferences: defaultCockpitPreferences,
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: false,
    },
  });
  const wsRunFiltered = snoozeMixed.workspaceBuckets.find((b) => b.bucket === "running")?.workspaces[0];
  assert.deepEqual(wsRunFiltered?.members.map((m) => m.agent.id), ["a-m-run"], "showSnoozed:false MUST exclude snoozed sibling from active workspace");
  const wsIdleFiltered = snoozeMixed.workspaceBuckets.find((b) => b.bucket === "idle")?.workspaces[0];
  assert.equal(wsIdleFiltered?.workspaceId, "ws-idle-wait", "showSnoozed:false MUST keep idle sibling visible when snoozed sibling is hidden");
  assert.deepEqual(wsIdleFiltered?.members.map((m) => m.agent.id), ["a-s-idl"]);

  // [P1-7 & P1-5] 3-level hierarchy A(running, silent 20m) -> B(idle) -> C(running):
  // A's runningSubtaskCount MUST be 1 (<= totalSubagentCount 1, NEVER 2/1!) AND pauses A's silent_timeout!
  const threeLevel = buildCockpitTriage({
    agents: [
      makeAgent({ id: "a-top", hostId: "host-a", workspaceId: "ws-multi", status: "running", lastActivityAt: "2027-01-20T11:40:00.000Z" }),
      makeAgent({ id: "a-mid", hostId: "host-a", workspaceId: "ws-multi", parentAgentId: "a-top", status: "idle", lastActivityAt: "2027-01-20T11:50:00.000Z" }),
      makeAgent({ id: "a-leaf", hostId: "host-a", workspaceId: "ws-multi", parentAgentId: "a-mid", status: "running", lastActivityAt: "2027-01-20T11:59:00.000Z" }),
    ],
    workspaces,
    projects,
    ledgers: {
      "a-top": {
        receipt: { ...DEFAULT_RECEIPT },
        pendingPermissions: [],
        activeTurn: {
          turnId: "t-top",
          startedAt: "2027-01-20T11:40:00.000Z",
          lastProgressAt: "2027-01-20T11:40:00.000Z",
          consecutiveErrorTool: null,
          consecutiveErrorCount: 0,
        },
        latestTurnId: "t-top",
        latestTurnEndedAt: null,
        lastError: null,
        deterministicSummary: null,
        aiSummary: null,
      },
    },
    preferences: { ...defaultCockpitPreferences, stuckMinutes: 5 },
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: true,
    },
  });
  const topNode = threeLevel.allNodesById.get("a-top");
  assert.equal(topNode?.runningSubtaskCount, 1, "direct child running count MUST NOT double-count grandchildren");
  assert.equal(topNode?.totalSubagentCount, 1);
  assert.equal(topNode?.bucket, "running", "running Paseo child branch MUST pause parent silent_timeout stuck");

  // [Bug #2A & #2B] Same-turnId async subagent reply (latestTurnEndedAt > readAt) MUST become review,
  // while post-read metadata rename (tab-auto-naming bumping lastActivityAt) MUST NOT resurrect review!
  const unreadEdge = buildCockpitTriage({
    agents: [
      makeAgent({
        id: "a-same-turn-async",
        hostId: "host-a",
        workspaceId: "ws-multi",
        status: "idle",
        lastActivityAt: "2027-01-20T11:59:00.000Z",
        requiresAttention: false,
        attentionReason: null,
      }),
      makeAgent({
        id: "a-renamed-after-read",
        hostId: "host-a",
        workspaceId: "ws-idle-wait",
        status: "idle",
        lastActivityAt: "2027-01-20T11:59:05.000Z", // bumped by tab-auto-naming AFTER readAt!
        requiresAttention: true,
        attentionReason: "finished",
      }),
    ],
    workspaces,
    projects,
    ledgers: {
      "a-same-turn-async": {
        receipt: {
          ...DEFAULT_RECEIPT,
          readAt: "2027-01-20T11:57:00.000Z",
          readTurnId: "acp:msg_same",
        },
        pendingPermissions: [],
        activeTurn: null,
        latestTurnId: "acp:msg_same", // SAME turnId, newer async subagent completion!
        latestTurnEndedAt: "2027-01-20T11:59:00.000Z",
        lastError: null,
        deterministicSummary: null,
        aiSummary: null,
      },
      "a-renamed-after-read": {
        receipt: {
          ...DEFAULT_RECEIPT,
          readAt: "2027-01-20T11:59:00.000Z",
          readTurnId: "turn-done",
        },
        pendingPermissions: [],
        activeTurn: null,
        latestTurnId: "turn-done",
        latestTurnEndedAt: "2027-01-20T11:58:55.000Z",
        lastError: null,
        deterministicSummary: null,
        aiSummary: null,
      },
    },
    preferences: defaultCockpitPreferences,
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: true,
    },
  });
  assert.equal(
    unreadEdge.allNodesById.get("a-same-turn-async")?.bucket,
    "review",
    "same-turnId newer latestTurnEndedAt (async subagent reply) MUST enter review",
  );
  assert.equal(
    unreadEdge.allNodesById.get("a-renamed-after-read")?.bucket,
    "idle",
    "post-read metadata rename MUST NOT flip an already-read turn back to review",
  );
});

test("TriagedWorkspaceGroup aggregates member and child flowTags in priority order with counts", () => {
  const now = Date.parse("2027-01-20T12:00:00.000Z");
  const projects: RosterProject[] = [
    { id: "p1", hostId: "host-a", displayName: "Repo", rootPath: "/repo" },
  ];
  const workspaces: RosterWorkspace[] = [
    makeWorkspace({ id: "ws-flow", hostId: "host-a", projectId: "p1", title: "多会话流程测试" }),
  ];
  const agents: RosterAgent[] = [
    makeAgent({ id: "a-1", hostId: "host-a", workspaceId: "ws-flow", status: "idle", lastActivityAt: "2027-01-20T11:55:00.000Z" }),
    makeAgent({ id: "a-2", hostId: "host-a", workspaceId: "ws-flow", status: "idle", lastActivityAt: "2027-01-20T11:50:00.000Z" }),
    makeAgent({ id: "a-3", hostId: "host-a", workspaceId: "ws-flow", status: "idle", lastActivityAt: "2027-01-20T11:45:00.000Z" }),
    makeAgent({ id: "a-child", hostId: "host-a", workspaceId: "ws-flow", parentAgentId: "a-1", status: "idle", lastActivityAt: "2027-01-20T11:40:00.000Z" }),
  ];
  const emptyLedger = (flowTag: CockpitAgentLedger["receipt"]["flowTag"], snoozedUntil: string | null = null): CockpitAgentLedger => ({
    receipt: { ...DEFAULT_RECEIPT, flowTag, snoozedUntil },
    pendingPermissions: [],
    activeTurn: null,
    latestTurnId: null,
    latestTurnEndedAt: null,
    lastError: null,
    deterministicSummary: null,
    aiSummary: null,
  });

  const triage = buildCockpitTriage({
    agents,
    workspaces,
    projects,
    ledgers: {
      "a-1": emptyLedger("ready"),
      "a-2": emptyLedger("followup"),
      "a-3": emptyLedger("followup", "2027-01-20T14:00:00.000Z"),
      "a-child": emptyLedger("blocked"),
    },
    preferences: defaultCockpitPreferences,
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: true,
    },
  });

  const wsGroup = triage.workspaceBuckets.find((b) => b.bucket === "snoozed")?.workspaces[0];
  assert.ok(wsGroup);
  assert.deepEqual(
    wsGroup.flowTags,
    ["blocked", "followup", "ready"],
    "workspace flowTags MUST follow blocked > followup > reviewing > ready and include child flowTag",
  );
  assert.deepEqual(wsGroup.flowTagCounts, { blocked: 1, followup: 2, ready: 1 });

  // When showSnoozed:false hides a-3 (followup), projected workspace counts update accurately!
  const filtered = buildCockpitTriage({
    agents,
    workspaces,
    projects,
    ledgers: {
      "a-1": emptyLedger("ready"),
      "a-2": emptyLedger("followup"),
      "a-3": emptyLedger("followup", "2027-01-20T14:00:00.000Z"),
      "a-child": emptyLedger("blocked"),
    },
    preferences: defaultCockpitPreferences,
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: false,
    },
  });
  const idleGroup = filtered.workspaceBuckets.find((b) => b.bucket === "idle")?.workspaces[0];
  assert.deepEqual(idleGroup?.flowTags, ["blocked", "followup", "ready"]);
  assert.deepEqual(idleGroup?.flowTagCounts, { blocked: 1, followup: 1, ready: 1 });

  // [P1-3] Snoozed child holding blocked flowTag MUST be excluded when showSnoozed:false
  // even when root member count stays unchanged!
  const agentsWithSnoozedChild: RosterAgent[] = [
    makeAgent({ id: "r-1", hostId: "host-a", workspaceId: "ws-flow", status: "idle", lastActivityAt: "2027-01-20T11:55:00.000Z" }),
    makeAgent({ id: "r-2", hostId: "host-a", workspaceId: "ws-flow", status: "idle", lastActivityAt: "2027-01-20T11:50:00.000Z" }),
    makeAgent({ id: "c-snz", hostId: "host-a", workspaceId: "ws-flow", parentAgentId: "r-1", status: "idle", lastActivityAt: "2027-01-20T11:45:00.000Z" }),
    makeAgent({ id: "c-dec", hostId: "host-a", workspaceId: "ws-flow", parentAgentId: "r-2", status: "idle", requiresAttention: true, attentionReason: "permission", lastActivityAt: "2027-01-20T11:46:00.000Z" }),
  ];
  const childSnoozeLedgers: Record<string, CockpitAgentLedger> = {
    "c-snz": emptyLedger("blocked", "2027-01-20T14:00:00.000Z"),
    "c-dec": emptyLedger("reviewing", "2027-01-20T14:00:00.000Z"), // decision penetrates snooze -> stays visible!
  };
  const showSnoozedTrue = buildCockpitTriage({
    agents: agentsWithSnoozedChild,
    workspaces,
    projects,
    ledgers: childSnoozeLedgers,
    preferences: defaultCockpitPreferences,
    now,
    filter: { query: "", projectKey: "all", workspaceId: "all", provider: "all", bucket: "all", showBackground: false, showSnoozed: true },
  });
  const showSnoozedFalse = buildCockpitTriage({
    agents: agentsWithSnoozedChild,
    workspaces,
    projects,
    ledgers: childSnoozeLedgers,
    preferences: defaultCockpitPreferences,
    now,
    filter: { query: "", projectKey: "all", workspaceId: "all", provider: "all", bucket: "all", showBackground: false, showSnoozed: false },
  });
  const decWsAll = showSnoozedTrue.workspaceBuckets.find((b) => b.bucket === "decision")?.workspaces[0];
  const decWsFiltered = showSnoozedFalse.workspaceBuckets.find((b) => b.bucket === "decision")?.workspaces[0];
  assert.deepEqual(decWsAll?.flowTags, ["blocked", "reviewing"]);
  assert.deepEqual(
    decWsFiltered?.flowTags,
    ["reviewing"],
    "showSnoozed:false MUST exclude snoozed child blocked tag while preserving decision-penetrating child tag",
  );
});

test("Bug #4 & Bug #5 (shared): expired snooze wakes into review and error dismissal transitions cleanly to idle until newer failure", () => {
  const now = Date.parse("2027-01-20T12:00:00.000Z");
  const workspaces = [makeWorkspace({ id: "ws-bug", hostId: "host-a" })];
  const projects: RosterProject[] = [
    { id: "proj-1", hostId: "host-a", displayName: "paseo-zeonest", rootPath: "/repo" },
  ];

  // Bug #4: snoozedUntil in the past MUST wake into review (NOT idle/dormant), even if agent was already read & old!
  const expiredSnoozeAgent = makeAgent({
    id: "a-snz-exp",
    hostId: "host-a",
    workspaceId: "ws-bug",
    status: "idle",
    lastActivityAt: "2027-01-01T10:00:00.000Z", // > 7 days old (would be dormant if not woken!)
  });
  const expiredSnoozeLedger: CockpitAgentLedger = {
    receipt: {
      ...DEFAULT_RECEIPT,
      readAt: "2027-01-01T10:05:00.000Z",
      readTurnId: "t-old",
      snoozedUntil: "2027-01-20T11:55:00.000Z", // expired 5m ago
    },
    pendingPermissions: [],
    activeTurn: null,
    latestTurnId: "t-old",
    latestTurnEndedAt: "2027-01-01T10:00:00.000Z",
    lastError: null,
    deterministicSummary: null,
    aiSummary: null,
  };
  const expiredRes = buildCockpitTriage({
    agents: [expiredSnoozeAgent],
    workspaces,
    projects,
    ledgers: { "a-snz-exp": expiredSnoozeLedger },
    preferences: defaultCockpitPreferences,
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: true,
    },
  });
  const expNode = expiredRes.allNodesById.get("a-snz-exp") as unknown as Record<string, unknown>;
  assert.equal(expNode?.bucket, "review", "expired snooze MUST wake into review instead of idle/dormant");
  assert.equal(expNode?.isSnoozed, false);
  assert.equal(expNode?.isSnoozeExpired, true);
  assert.equal(expNode?.isUnread, true);
  const expWs = expiredRes.workspaceBuckets.find((b) => b.bucket === "review")?.workspaces[0] as unknown as Record<string, unknown>;
  assert.equal(expWs?.snoozeExpiredCount, 1);

  // Higher-priority bucket (running) stays running while still flagging isSnoozeExpired
  const runningExpiredRes = buildCockpitTriage({
    agents: [makeAgent({ id: "a-run-exp", hostId: "host-a", workspaceId: "ws-bug", status: "running", lastActivityAt: "2027-01-20T11:59:00.000Z" })],
    workspaces,
    projects,
    ledgers: { "a-run-exp": expiredSnoozeLedger },
    preferences: defaultCockpitPreferences,
    now,
    filter: {
      query: "",
      projectKey: "all",
      workspaceId: "all",
      provider: "all",
      bucket: "all",
      showBackground: false,
      showSnoozed: true,
    },
  });
  const runExpNode = runningExpiredRes.allNodesById.get("a-run-exp") as unknown as Record<string, unknown>;
  assert.equal(runExpNode?.bucket, "running");
  assert.equal(runExpNode?.isSnoozeExpired, true);
  assert.equal(runExpNode?.isUnread, true);

  // Bug #5: agent.status === "error" with lastError === null -> hasActiveError === true & alert;
  // after dismissal at >= max(latestTurnEndedAt, lastActivityAt) + read -> hasActiveError === false & idle!
  const errAgent = makeAgent({
    id: "a-err",
    hostId: "host-a",
    workspaceId: "ws-bug",
    status: "error",
    lastActivityAt: "2027-01-20T11:50:00.000Z",
    requiresAttention: true,
    attentionReason: "error",
  });
  const activeErrRes = buildCockpitTriage({
    agents: [errAgent],
    workspaces,
    projects,
    ledgers: {
      "a-err": {
        receipt: { ...DEFAULT_RECEIPT },
        pendingPermissions: [],
        activeTurn: null,
        latestTurnId: "t-fail-1",
        latestTurnEndedAt: "2027-01-20T11:50:00.000Z",
        lastError: null,
        deterministicSummary: null,
        aiSummary: null,
      },
    },
    preferences: defaultCockpitPreferences,
    now,
    filter: { query: "", projectKey: "all", workspaceId: "all", provider: "all", bucket: "all", showBackground: false, showSnoozed: true },
  });
  const activeErrNode = activeErrRes.allNodesById.get("a-err") as unknown as Record<string, unknown>;
  assert.equal(activeErrNode?.bucket, "alert");
  assert.equal(activeErrNode?.hasActiveError, true);

  const dismissedErrRes = buildCockpitTriage({
    agents: [errAgent],
    workspaces,
    projects,
    ledgers: {
      "a-err": {
        receipt: {
          ...DEFAULT_RECEIPT,
          readAt: "2027-01-20T11:51:00.000Z",
          readTurnId: "t-fail-1",
          errorDismissedAt: "2027-01-20T11:51:00.000Z",
          errorDismissedTurnId: "t-fail-1",
        } as unknown as CockpitAgentLedger["receipt"],
        pendingPermissions: [],
        activeTurn: null,
        latestTurnId: "t-fail-1",
        latestTurnEndedAt: "2027-01-20T11:50:00.000Z",
        lastError: null,
        deterministicSummary: null,
        aiSummary: null,
      },
    },
    preferences: defaultCockpitPreferences,
    now,
    filter: { query: "", projectKey: "all", workspaceId: "all", provider: "all", bucket: "all", showBackground: false, showSnoozed: true },
  });
  const dismissedNode = dismissedErrRes.allNodesById.get("a-err") as unknown as Record<string, unknown>;
  assert.equal(dismissedNode?.hasActiveError, false, "dismissed error MUST NOT stay hasActiveError");
  assert.equal(dismissedNode?.bucket, "idle", "dismissed & read error MUST settle into idle");
  assert.notEqual(dismissedNode?.headline, "本轮执行出错");

  // Newer error timestamp (> errorDismissedAt) MUST re-enter alert!
  const newerErrRes = buildCockpitTriage({
    agents: [{ ...errAgent, lastActivityAt: "2027-01-20T11:55:00.000Z" }],
    workspaces,
    projects,
    ledgers: {
      "a-err": {
        receipt: {
          ...DEFAULT_RECEIPT,
          readAt: "2027-01-20T11:51:00.000Z",
          readTurnId: "t-fail-1",
          errorDismissedAt: "2027-01-20T11:51:00.000Z",
          errorDismissedTurnId: "t-fail-1",
        } as unknown as CockpitAgentLedger["receipt"],
        pendingPermissions: [],
        activeTurn: null,
        latestTurnId: "t-fail-1",
        latestTurnEndedAt: "2027-01-20T11:50:00.000Z",
        lastError: null,
        deterministicSummary: null,
        aiSummary: null,
      },
    },
    preferences: defaultCockpitPreferences,
    now,
    filter: { query: "", projectKey: "all", workspaceId: "all", provider: "all", bucket: "all", showBackground: false, showSnoozed: true },
  });
  const newerErrNode = newerErrRes.allNodesById.get("a-err") as unknown as Record<string, unknown>;
  assert.equal(newerErrNode?.hasActiveError, true);
  assert.equal(newerErrNode?.bucket, "alert");
});
