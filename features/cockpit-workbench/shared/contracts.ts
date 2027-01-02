import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { QuestionFormItemSchema } from "./questions";
import { HttpProtocolSchema } from "./settings";

export const FlowTagSchema = z.enum(["none", "followup", "reviewing", "blocked", "ready"]);
export type FlowTag = z.infer<typeof FlowTagSchema>;

export const FLOW_TAG_LABELS: Record<FlowTag, string> = {
  none: "无标记",
  followup: "待跟进",
  reviewing: "审阅中",
  blocked: "已阻塞",
  ready: "可合并",
};

export const CockpitReceiptSchema = z.object({
  readAt: z.string().nullable().default(null),
  readTurnId: z.string().nullable().default(null),
  unreadVersion: z.number().int().min(0).default(0),
  keepUnread: z.boolean().default(false),
  snoozedUntil: z.string().nullable().default(null),
  pinned: z.boolean().default(false),
  flowTag: FlowTagSchema.default("none"),
  stuckDismissedTurnId: z.string().nullable().default(null),
  errorDismissedAt: z.string().nullable().default(null),
  errorDismissedTurnId: z.string().nullable().default(null),
});
export type CockpitReceipt = z.infer<typeof CockpitReceiptSchema>;

export const DEFAULT_RECEIPT: CockpitReceipt = CockpitReceiptSchema.parse({});

export const PendingPermissionActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  behavior: z.enum(["allow", "deny"]),
  variant: z.enum(["primary", "secondary", "danger"]).optional(),
  intent: z.enum(["implement", "implement_resume", "dismiss"]).optional(),
});
export type PendingPermissionAction = z.infer<typeof PendingPermissionActionSchema>;

export const PendingPermissionItemSchema = z.object({
  id: z.string(),
  provider: z.string(),
  name: z.string(),
  kind: z.enum(["tool", "plan", "question", "mode", "other"]),
  title: z.string().optional(),
  description: z.string().optional(),
  commandOrTarget: z.string().optional(),
  commandTruncated: z.boolean().optional(),
  planText: z.string().optional(),
  questions: z.array(QuestionFormItemSchema).optional(),
  requiresNativeUi: z.boolean().optional(),
  actions: z.array(PendingPermissionActionSchema).optional(),
  submittedAt: z.string().nullable().default(null),
});
export type PendingPermissionItem = z.infer<typeof PendingPermissionItemSchema>;

export const ActiveTurnStateSchema = z.object({
  turnId: z.string().nullable(),
  startedAt: z.string(),
  lastProgressAt: z.string(),
  consecutiveErrorTool: z.string().nullable(),
  consecutiveErrorCount: z.number().int().min(0),
});
export type ActiveTurnState = z.infer<typeof ActiveTurnStateSchema>;

export const TouchedFileSchema = z.object({
  path: z.string(),
  kind: z.enum(["read", "edit", "write", "shell"]),
});
export type TouchedFile = z.infer<typeof TouchedFileSchema>;

export const ToolTurnStatsSchema = z.object({
  total: z.number().int().min(0),
  failed: z.number().int().min(0),
  consecutiveErrorTool: z.string().nullable(),
  consecutiveErrorCount: z.number().int().min(0),
});
export type ToolTurnStats = z.infer<typeof ToolTurnStatsSchema>;

export const DeterministicTurnSummarySchema = z.object({
  turnId: z.string().nullable(),
  latestReplyExcerpt: z.string(),
  latestUserPromptExcerpt: z.string(),
  touchedFiles: z.array(TouchedFileSchema),
  toolStats: ToolTurnStatsSchema,
  lastToolSummary: z.string().nullable(),
  outcome: z.enum(["completed", "failed", "canceled", "running"]),
  errorExcerpt: z.string().nullable(),
  extractedAt: z.string(),
});
export type DeterministicTurnSummary = z.infer<typeof DeterministicTurnSummarySchema>;

export const AiTurnSummarySchema = z.object({
  turnId: z.string().nullable(),
  progress: z.string(),
  nextStep: z.string(),
  suggestedReplies: z.array(z.string()).max(2),
  engine: z.enum(["paseo", "http"]),
  model: z.string(),
  generatedAt: z.string(),
});
export type AiTurnSummary = z.infer<typeof AiTurnSummarySchema>;

export const AiSummaryErrorSchema = z.object({
  turnId: z.string().nullable(),
  message: z.string(),
  at: z.string(),
});
export type AiSummaryError = z.infer<typeof AiSummaryErrorSchema>;

export const ProviderSubagentStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
  "canceled",
]);
export type ProviderSubagentStatus = z.infer<typeof ProviderSubagentStatusSchema>;

export const ProviderSubagentItemSchema = z.object({
  id: z.string(),
  parentSubagentId: z.string().nullable().default(null),
  provider: z.string().optional(),
  title: z.string(),
  description: z.string().nullable().default(null),
  subtitle: z.string().nullable().default(null),
  status: ProviderSubagentStatusSchema,
  toolCallId: z.string().nullable().default(null),
  updatedAt: z.string(),
  lastAction: z.string().nullable().default(null),
  archived: z.boolean().default(false),
});
export type ProviderSubagentItem = z.infer<typeof ProviderSubagentItemSchema>;

export const CockpitAgentLedgerSchema = z.object({
  receipt: CockpitReceiptSchema,
  pendingPermissions: z.array(PendingPermissionItemSchema),
  activeTurn: ActiveTurnStateSchema.nullable(),
  latestTurnId: z.string().nullable(),
  latestTurnEndedAt: z.string().nullable(),
  lastError: z.string().nullable(),
  deterministicSummary: DeterministicTurnSummarySchema.nullable(),
  aiSummary: AiTurnSummarySchema.nullable(),
  aiSummaryError: AiSummaryErrorSchema.nullable().optional(),
  providerSubagents: z.array(ProviderSubagentItemSchema).optional(),
  waitingOn: z.number().int().min(0).optional(),
});
export type CockpitAgentLedger = z.infer<typeof CockpitAgentLedgerSchema>;

export const CockpitPersistedAgentRecordSchema = z.object({
  updatedAt: z.string(),
  receipt: CockpitReceiptSchema,
  latestTurnId: z.string().nullable().default(null),
  latestTurnEndedAt: z.string().nullable().default(null),
  lastError: z.string().nullable().default(null),
  deterministicSummary: DeterministicTurnSummarySchema.nullable().default(null),
  aiSummary: AiTurnSummarySchema.nullable().default(null),
  notifiedSnoozeUntil: z.string().nullable().optional(),
});
export type CockpitPersistedAgentRecord = z.infer<typeof CockpitPersistedAgentRecordSchema>;

export const CockpitPersistedStateSchema = z.object({
  version: z.literal(1),
  agents: z.record(z.string(), CockpitPersistedAgentRecordSchema),
});
export type CockpitPersistedState = z.infer<typeof CockpitPersistedStateSchema>;

export const SoundCueEventSchema = z.object({
  seq: z.number().int().min(1),
  kind: z.enum(["permission", "alert", "finished"]),
  agentId: z.string(),
  at: z.string(),
});
export type SoundCueEvent = z.infer<typeof SoundCueEventSchema>;

export const CockpitWatchEventSchema = z.object({
  instanceId: z.string(),
  hostId: z.string().nullable(),
  revision: z.number().int().min(0),
  ledgers: z.record(z.string(), CockpitAgentLedgerSchema),
  soundCue: SoundCueEventSchema.nullable(),
});
export type CockpitWatchEvent = z.infer<typeof CockpitWatchEventSchema>;

export const QueueItemBriefSchema = z.object({
  messageId: z.string(),
  /** Single-line truncated display summary */
  text: z.string(),
  /** Verbatim un-normalized raw text for lossless editing (null when not editable) */
  rawText: z.string().nullable().default(null),
  editable: z.boolean().default(false),
  editBlockedReason: z.string().nullable().default(null),
  createdAt: z.string().optional(),
  source: z.string().optional(),
});
export type QueueItemBrief = z.infer<typeof QueueItemBriefSchema>;

export const BackgroundWorkBriefSchema = z.object({
  id: z.string(),
  kind: z.string(),
  label: z.string(),
  status: z.string().optional(),
  raw: z.unknown(),
});
export type BackgroundWorkBrief = z.infer<typeof BackgroundWorkBriefSchema>;

export const AgentUsageBriefSchema = z.object({
  inputTokens: z.number().optional(),
  cachedInputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  totalCostUsd: z.number().optional(),
  contextWindowMaxTokens: z.number().optional(),
  contextWindowUsedTokens: z.number().optional(),
});
export type AgentUsageBrief = z.infer<typeof AgentUsageBriefSchema>;

export const QueueRecoveryItemSchema = z.object({
  id: z.string(),
  text: z.string(),
  status: z.enum(["unrecovered", "uncertain"]),
  reason: z.string().optional(),
});
export type QueueRecoveryItem = z.infer<typeof QueueRecoveryItemSchema>;

export const AgentBriefSchema = z.object({
  agentId: z.string(),
  ledger: CockpitAgentLedgerSchema,
  queueItems: z.array(QueueItemBriefSchema),
  queueRecoveryItems: z.array(QueueRecoveryItemSchema).default([]),
  backgroundWorkItems: z.array(BackgroundWorkBriefSchema),
  lastUsage: AgentUsageBriefSchema.nullable(),
  aiSummaryInFlight: z.boolean(),
});
export type AgentBrief = z.infer<typeof AgentBriefSchema>;

export const ActiveTurnBehaviorSchema = z.enum(["queue", "steer", "interrupt"]);
export type CockpitTurnBehavior = z.infer<typeof ActiveTurnBehaviorSchema>;

export const BroadcastModeSchema = z.enum(["queue", "steer", "interrupt", "skip_running"]);
export type BroadcastMode = z.infer<typeof BroadcastModeSchema>;

export const BroadcastTargetResultSchema = z.object({
  agentId: z.string(),
  status: z.enum(["submitted", "skipped", "canceled", "error"]),
  reason: z.string().optional(),
});
export type BroadcastTargetResult = z.infer<typeof BroadcastTargetResultSchema>;

export const AgentIdSchema = z.string().trim().min(1).max(160);

// === Business Subscription & RPCs (synced in server/rpc.ts) ===

export const watchCockpitSub = defineSubscription({
  name: "zeonest.cockpit-workbench.watch",
  input: z.object({}),
  event: CockpitWatchEventSchema,
});

export const snapshotRpc = defineRpc({
  name: "zeonest.cockpit-workbench.snapshot",
  input: z.object({}),
  output: CockpitWatchEventSchema,
});

export const enrichAgentsRpc = defineRpc({
  name: "zeonest.cockpit-workbench.enrich",
  input: z.object({
    agentIds: z.array(AgentIdSchema).max(60),
  }),
  output: z.object({
    enriched: z.number().int().min(0),
    revision: z.number().int().min(0),
  }),
});

export const updateReceiptRpc = defineRpc({
  name: "zeonest.cockpit-workbench.receipt.update",
  input: z.object({
    agentId: AgentIdSchema,
    markRead: z.boolean().optional(),
    keepUnread: z.boolean().optional(),
    snoozedUntil: z.string().nullable().optional(),
    pinned: z.boolean().optional(),
    flowTag: FlowTagSchema.optional(),
    dismissStuckTurnId: z.string().nullable().optional(),
    dismissError: z.boolean().optional(),
    dismissErrorAt: z.string().optional(),
    expectedUnreadVersion: z.number().int().min(0).optional(),
    expectedTurnId: z.string().nullable().optional(),
  }),
  output: z.object({
    applied: z.boolean(),
    receipt: CockpitReceiptSchema,
  }),
});

export const autoReadReceiptRpc = defineRpc({
  name: "zeonest.cockpit-workbench.receipt.auto-read",
  input: z.object({
    agentId: AgentIdSchema,
    expectedUnreadVersion: z.number().int().min(0),
    expectedTurnId: z.string().nullable().optional(),
  }),
  output: z.object({
    applied: z.boolean(),
    receipt: CockpitReceiptSchema,
  }),
});

export const markAllReadRpc = defineRpc({
  name: "zeonest.cockpit-workbench.receipt.mark-all-read",
  input: z.object({
    agentIds: z.array(AgentIdSchema).min(1).max(200),
  }),
  output: z.object({
    updated: z.number().int().min(0),
  }),
});

export const getAgentBriefRpc = defineRpc({
  name: "zeonest.cockpit-workbench.brief",
  input: z.object({
    agentId: AgentIdSchema,
    forceRefresh: z.boolean().optional(),
  }),
  output: AgentBriefSchema,
});

export const respondPermissionRpc = defineRpc({
  name: "zeonest.cockpit-workbench.permission.respond",
  input: z.object({
    agentId: AgentIdSchema,
    requestId: z.string().trim().min(1).max(200),
    behavior: z.enum(["allow", "deny"]),
    selectedActionId: z.string().trim().min(1).max(200).optional(),
    message: z.string().max(4000).optional(),
    interrupt: z.boolean().optional(),
    updatedInput: z.record(z.string(), z.unknown()).optional(),
  }),
  output: z.object({
    status: z.enum(["submitted", "already_resolved"]),
    requestId: z.string(),
  }),
});

export const sendMessageRpc = defineRpc({
  name: "zeonest.cockpit-workbench.message.send",
  input: z.object({
    agentId: AgentIdSchema,
    text: z.string().trim().min(1).max(32_000),
    activeTurnBehavior: ActiveTurnBehaviorSchema.default("queue"),
  }),
  output: z.object({
    status: z.literal("submitted"),
  }),
});

export const broadcastMessageRpc = defineRpc({
  name: "zeonest.cockpit-workbench.message.broadcast",
  input: z.object({
    broadcastId: z.string().trim().min(1).max(120),
    agentIds: z.array(AgentIdSchema).min(1).max(20),
    text: z.string().trim().min(1).max(32_000),
    mode: BroadcastModeSchema.default("queue"),
  }),
  output: z.object({
    broadcastId: z.string(),
    results: z.array(BroadcastTargetResultSchema),
  }),
});

export const cancelBroadcastRpc = defineRpc({
  name: "zeonest.cockpit-workbench.message.broadcast-cancel",
  input: z.object({
    broadcastId: z.string().trim().min(1).max(120),
  }),
  output: z.object({
    canceled: z.boolean(),
  }),
});

export const stopAgentRpc = defineRpc({
  name: "zeonest.cockpit-workbench.agent.stop",
  input: z.object({
    agentId: AgentIdSchema,
  }),
  output: z.object({
    ok: z.literal(true),
  }),
});

export const renameAgentRpc = defineRpc({
  name: "zeonest.cockpit-workbench.agent.rename",
  input: z.object({
    agentId: AgentIdSchema,
    title: z.string().trim().min(1).max(200),
  }),
  output: z.object({
    ok: z.literal(true),
    title: z.string(),
  }),
});

export const archiveAgentRpc = defineRpc({
  name: "zeonest.cockpit-workbench.agent.archive",
  input: z.object({
    agentId: AgentIdSchema,
  }),
  output: z.object({
    archivedAt: z.string(),
  }),
});

export const archiveWorkspaceRpc = defineRpc({
  name: "zeonest.cockpit-workbench.workspace.archive",
  input: z.object({
    workspaceId: z.string().trim().min(1).max(160),
    force: z.boolean().optional(),
  }),
  output: z.object({
    archivedAt: z.string().nullable(),
    error: z.string().nullable(),
    warnings: z.array(
      z.object({
        message: z.string(),
        code: z.string().optional(),
        plugin: z.string().optional(),
      }),
    ),
  }),
});

export const manageQueueRpc = defineRpc({
  name: "zeonest.cockpit-workbench.queue.manage",
  input: z.discriminatedUnion("action", [
    z.object({
      action: z.literal("withdraw"),
      agentId: AgentIdSchema,
      messageId: z.string().trim().min(1).max(200),
    }),
    z.object({
      action: z.literal("promote"),
      agentId: AgentIdSchema,
      messageId: z.string().trim().min(1).max(200),
      behavior: z.enum(["steer", "interrupt"]),
    }),
    z.object({
      action: z.literal("edit"),
      agentId: AgentIdSchema,
      messageId: z.string().trim().min(1).max(200),
      // Preserve leading/trailing whitespace & indentation verbatim — only check non-blank!
      text: z
        .string()
        .min(1)
        .max(32_000)
        .refine((s) => s.trim().length > 0, "排队消息内容不能为空"),
    }),
    z.object({
      action: z.literal("resend_recovery"),
      agentId: AgentIdSchema,
      recoveryId: z.string().trim().min(1).max(200),
    }),
    z.object({
      action: z.literal("dismiss_recovery"),
      agentId: AgentIdSchema,
      recoveryId: z.string().trim().min(1).max(200),
    }),
  ]),
  output: z.object({
    ok: z.boolean(),
    reason: z
      .enum([
        "not_found",
        "already_dispatching",
        "not_editable",
        "partial_requeue_failed",
        "uncertain_state",
        "unknown",
      ])
      .optional(),
    orderPreserved: z.boolean().optional(),
    requeuedCount: z.number().int().min(0).optional(),
    recoveryItems: z.array(QueueRecoveryItemSchema).optional(),
    detail: z.string().optional(),
  }),
});

export const stopBackgroundWorkRpc = defineRpc({
  name: "zeonest.cockpit-workbench.background-work.stop",
  input: z.object({
    agentId: AgentIdSchema,
    itemId: z.string().trim().min(1).max(200),
  }),
  output: z.object({
    ok: z.literal(true),
  }),
});

export const generateSummaryRpc = defineRpc({
  name: "zeonest.cockpit-workbench.summary.generate",
  input: z.object({
    agentId: AgentIdSchema,
  }),
  output: z.object({
    summary: AiTurnSummarySchema,
  }),
});

export const clearSummariesRpc = defineRpc({
  name: "zeonest.cockpit-workbench.summary.clear",
  input: z.object({}),
  output: z.object({
    cleared: z.number().int().min(0),
  }),
});

// === Settings-only RPCs (always available in server/settings.ts) ===

export const secretStatusRpc = defineRpc({
  name: "zeonest.cockpit-workbench.settings.secret.status",
  input: z.object({
    httpProtocol: HttpProtocolSchema.optional(),
    httpBaseUrl: z.string().max(500).optional(),
  }),
  output: z.object({
    hasApiKey: z.boolean(),
    maskedPreview: z.string().nullable(),
    boundProtocol: HttpProtocolSchema.nullable(),
    boundOrigin: z.string().nullable(),
    originMismatch: z.boolean(),
  }),
});

export const secretSaveRpc = defineRpc({
  name: "zeonest.cockpit-workbench.settings.secret.save",
  input: z.object({
    apiKey: z.string().max(1000).nullable(),
    httpProtocol: HttpProtocolSchema,
    httpBaseUrl: z.string().max(500),
    confirmRebind: z.boolean().optional(),
  }),
  output: z.object({
    hasApiKey: z.boolean(),
    maskedPreview: z.string().nullable(),
    boundProtocol: HttpProtocolSchema.nullable(),
    boundOrigin: z.string().nullable(),
    originMismatch: z.boolean(),
  }),
});

export const listSettingsModelsRpc = defineRpc({
  name: "zeonest.cockpit-workbench.settings.models.list",
  input: z.object({
    engine: z.enum(["paseo", "http"]),
    httpProtocol: HttpProtocolSchema.optional(),
    httpBaseUrl: z.string().max(500).optional(),
    draftApiKey: z.string().max(1000).optional(),
    draftApiKeyProtocol: HttpProtocolSchema.optional(),
    draftApiKeyOrigin: z.string().max(300).optional(),
  }),
  output: z.object({
    models: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
      }),
    ),
  }),
});

export const testSummaryRpc = defineRpc({
  name: "zeonest.cockpit-workbench.settings.summary.test",
  input: z.object({
    engine: z.enum(["paseo", "http"]),
    paseoFixedModel: z.string().max(200).optional(),
    httpProtocol: HttpProtocolSchema.optional(),
    httpBaseUrl: z.string().max(500).optional(),
    httpModel: z.string().max(200).optional(),
    httpTimeoutMs: z.number().int().min(3_000).max(60_000).optional(),
    draftApiKey: z.string().max(1000).optional(),
    draftApiKeyProtocol: HttpProtocolSchema.optional(),
    draftApiKeyOrigin: z.string().max(300).optional(),
  }),
  output: z.object({
    progress: z.string(),
    nextStep: z.string(),
    suggestedReplies: z.array(z.string()),
    model: z.string(),
    durationMs: z.number().int().min(0),
  }),
});

// === Read-only companion capability probes (zero cross-feature/shell source imports!) ===

export const CompanionSessionStatsSummarySchema = z.object({
  agentId: z.string(),
  status: z.enum(["loading", "ready", "error"]),
  counts: z
    .object({
      rounds: z.number().optional(),
      tools: z.number().optional(),
      toolsFailed: z.number().optional(),
      compactions: z.number().optional(),
    })
    .optional(),
  context: z
    .object({
      percent: z.number().nullable().optional(),
      tone: z.string().optional(),
      usedTokens: z.number().nullable().optional(),
      maxTokens: z.number().nullable().optional(),
    })
    .optional(),
  cache: z
    .object({
      hitPercent: z.number().nullable().optional(),
      tone: z.string().optional(),
    })
    .optional(),
  usage: z
    .object({
      inputTokens: z.number().nullable().optional(),
      cachedInputTokens: z.number().nullable().optional(),
      outputTokens: z.number().nullable().optional(),
      totalCostUsd: z.number().nullable().optional(),
    })
    .optional(),
  speed: z
    .object({
      liveTps: z.number().nullable().optional(),
      averageTps: z.number().nullable().optional(),
    })
    .optional(),
  execution: z
    .object({
      filesTouched: z.number().optional(),
      linesAdded: z.number().optional(),
      linesRemoved: z.number().optional(),
      checksPassed: z.number().optional(),
      checksFailed: z.number().optional(),
    })
    .optional(),
});
export type CompanionSessionStatsSummary = z.infer<typeof CompanionSessionStatsSummarySchema>;

export const companionRuntimeProbeRpc = defineRpc({
  name: "zeonest.shell.runtime",
  input: z.object({}),
  output: z.object({
    enabledIds: z.array(z.string()),
  }),
});

export const companionSessionStatsWatchSub = defineSubscription({
  name: "zeonest.session-stats.watch",
  input: z.object({
    agentId: z.string().min(1),
    nonce: z.number().int().nonnegative().optional(),
  }),
  event: CompanionSessionStatsSummarySchema,
});

export const companionSessionStatsRefreshRpc = defineRpc({
  name: "zeonest.session-stats.refresh",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: CompanionSessionStatsSummarySchema,
});
