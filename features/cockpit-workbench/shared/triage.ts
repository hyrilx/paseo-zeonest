import {
  DEFAULT_RECEIPT,
  type CockpitAgentLedger,
  type CockpitReceipt,
  type FlowTag,
  type PendingPermissionItem,
  type ProviderSubagentItem,
} from "./contracts";
import type { CockpitPreferences } from "./settings";

export const PROJECTLESS_GROUP_KEY = "__projectless__" as const;
export const PROJECTLESS_GROUP_LABEL = "无项目工作区" as const;

export type CockpitBucket =
  | "decision"
  | "alert"
  | "review"
  | "running"
  | "snoozed"
  | "idle"
  | "dormant";

export const COCKPIT_BUCKET_ORDER: readonly CockpitBucket[] = [
  "decision",
  "alert",
  "review",
  "running",
  "snoozed",
  "idle",
  "dormant",
];

export const COCKPIT_BUCKET_LABELS: Record<CockpitBucket, string> = {
  decision: "待决策",
  alert: "出错/卡滞",
  review: "待审阅",
  running: "运行中",
  snoozed: "稍后处理",
  idle: "空闲",
  dormant: "沉睡",
};

const MS_PER_DAY = 86_400_000;

export type StuckReason = "silent_timeout" | "tool_error_loop" | "child_alert" | null;

export interface RosterWorkspace {
  readonly id: string;
  readonly hostId: string;
  readonly name: string;
  readonly title: string | null;
  readonly projectId: string | null;
  readonly projectDisplayName: string | null;
  readonly branch: string | null;
  readonly directory: string;
  readonly kind: "directory" | "local_checkout" | "checkout" | "worktree";
  readonly background: boolean;
  readonly indicator: string;
  readonly diffStat: { readonly additions: number; readonly deletions: number } | null;
  readonly pinnedAt: string | null;
  readonly labels: readonly string[];
}

export interface RosterProject {
  readonly id: string;
  readonly hostId: string;
  readonly displayName: string;
  readonly rootPath: string;
}

export interface RosterAgent {
  readonly id: string;
  readonly hostId: string;
  readonly workspaceId: string;
  readonly parentAgentId: string | null;
  readonly provider: string;
  readonly model: string | null;
  readonly status: "initializing" | "idle" | "running" | "error" | "closed";
  readonly background: boolean;
  readonly backgroundWorkCount: number;
  readonly title: string | null;
  readonly cwd: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastActivityAt: string;
  readonly requiresAttention: boolean;
  readonly attentionReason: "finished" | "error" | "permission" | null;
  readonly currentModeId: string | null;
  readonly thinkingOptionId: string | null;
}

export interface CockpitFilterState {
  readonly query: string;
  readonly projectKey: string; // "all" | projectId | PROJECTLESS_GROUP_KEY
  readonly workspaceId: string; // "all" | workspaceId
  readonly provider: string; // "all" | provider
  readonly bucket: "all" | CockpitBucket;
  readonly showBackground: boolean;
  readonly showSnoozed: boolean;
}

export const DEFAULT_COCKPIT_FILTER: CockpitFilterState = {
  query: "",
  projectKey: "all",
  workspaceId: "all",
  provider: "all",
  bucket: "all",
  showBackground: false,
  showSnoozed: true,
};

export interface TriagedAgentNode {
  readonly agent: RosterAgent;
  readonly workspace: RosterWorkspace | null;
  readonly projectGroupKey: string;
  readonly projectDisplayName: string;
  readonly ledger: CockpitAgentLedger;
  readonly receipt: CockpitReceipt;
  readonly bucket: CockpitBucket;
  readonly ownBucket: CockpitBucket;
  readonly stuckReason: StuckReason;
  readonly silentMinutes: number;
  readonly isUnread: boolean;
  readonly isSnoozed: boolean;
  readonly isSnoozeExpired: boolean;
  readonly hasActiveError: boolean;
  readonly waitingOnChildren: boolean;
  readonly isOrphanPromoted: boolean;
  readonly pendingPermissions: readonly PendingPermissionItem[];
  readonly childDecisionCount: number;
  readonly childAlertCount: number;
  readonly runningChildCount: number;
  readonly providerSubagents: readonly ProviderSubagentItem[];
  readonly runningProviderSubagentCount: number;
  readonly runningSubtaskCount: number;
  readonly totalSubagentCount: number;
  readonly waitingOnCount: number;
  readonly headline: string;
  readonly children: readonly TriagedAgentNode[];
}

export interface CockpitBucketCounts {
  readonly decision: number;
  readonly alert: number;
  readonly review: number;
  readonly running: number;
  readonly snoozed: number;
  readonly idle: number;
  readonly dormant: number;
  readonly total: number;
  readonly urgent: number; // decision + alert
  readonly unread: number; // decision + alert + review
}

export interface CockpitBucketGroup {
  readonly bucket: CockpitBucket;
  readonly label: string;
  readonly items: readonly TriagedAgentNode[];
}

export type ActiveFlowTag = Exclude<FlowTag, "none">;

export const FLOW_TAG_PRIORITY: readonly ActiveFlowTag[] = [
  "blocked",
  "followup",
  "reviewing",
  "ready",
];

export interface TriagedWorkspaceGroup {
  readonly workspaceId: string;
  readonly workspace: RosterWorkspace | null;
  readonly projectGroupKey: string;
  readonly projectDisplayName: string;
  readonly bucket: CockpitBucket;
  readonly primaryNode: TriagedAgentNode;
  readonly members: readonly TriagedAgentNode[];
  readonly hasPinned: boolean;
  readonly latestActivityAt: string;
  readonly decisionCount: number;
  readonly alertCount: number;
  readonly reviewCount: number;
  readonly runningCount: number;
  readonly snoozedCount: number;
  readonly snoozeExpiredCount: number;
  readonly runningSubtaskCount: number;
  readonly totalSubagentCount: number;
  readonly hasPendingDecision: boolean;
  readonly flowTags: readonly ActiveFlowTag[];
  readonly flowTagCounts: Readonly<Partial<Record<ActiveFlowTag, number>>>;
}

export interface CockpitWorkspaceBucketGroup {
  readonly bucket: CockpitBucket;
  readonly label: string;
  readonly workspaces: readonly TriagedWorkspaceGroup[];
}

export interface CockpitTriageResult {
  readonly roots: readonly TriagedAgentNode[];
  readonly visibleRoots: readonly TriagedAgentNode[];
  readonly buckets: readonly CockpitBucketGroup[];
  readonly workspaceBuckets: readonly CockpitWorkspaceBucketGroup[];
  readonly idleWorkspaces: readonly TriagedWorkspaceGroup[];
  readonly dormantWorkspaces: readonly TriagedWorkspaceGroup[];
  readonly agentCountByWorkspaceId: ReadonlyMap<string, number>;
  readonly counts: CockpitBucketCounts;
  readonly filteredCounts: CockpitBucketCounts;
  readonly workspaceCounts: CockpitBucketCounts;
  readonly filteredWorkspaceCounts: CockpitBucketCounts;
  readonly allNodesById: ReadonlyMap<string, TriagedAgentNode>;
}

const EMPTY_LEDGER: CockpitAgentLedger = {
  receipt: DEFAULT_RECEIPT,
  pendingPermissions: [],
  activeTurn: null,
  latestTurnId: null,
  latestTurnEndedAt: null,
  lastError: null,
  deterministicSummary: null,
  aiSummary: null,
  providerSubagents: [],
  waitingOn: 0,
};

function parseTimestamp(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function resolveProjectGroup(
  workspace: RosterWorkspace | null,
  projectsById: ReadonlyMap<string, RosterProject>,
): { key: string; label: string } {
  if (!workspace || !workspace.projectId) {
    return { key: PROJECTLESS_GROUP_KEY, label: PROJECTLESS_GROUP_LABEL };
  }
  const project = projectsById.get(workspace.projectId);
  return {
    key: workspace.projectId,
    label: project?.displayName || workspace.projectDisplayName || workspace.name || workspace.projectId,
  };
}

function computeOwnClassification(
  agent: RosterAgent,
  ledger: CockpitAgentLedger,
  preferences: CockpitPreferences,
  now: number,
  runningSubtaskCount: number,
  runningProviderSubagentCount: number,
  waitingOnCount: number,
): {
  ownBucket: CockpitBucket;
  stuckReason: StuckReason;
  silentMinutes: number;
  isUnread: boolean;
  isSnoozed: boolean;
  isSnoozeExpired: boolean;
  hasActiveError: boolean;
} {
  const receipt = ledger.receipt;
  const hasPermission =
    ledger.pendingPermissions.length > 0 || agent.attentionReason === "permission";

  const snoozedUntilMs = parseTimestamp(receipt.snoozedUntil);
  const isSnoozed = snoozedUntilMs > now;
  const isSnoozeExpired = snoozedUntilMs > 0 && snoozedUntilMs <= now;

  // Stuck detection (paused strictly while waiting for human permission or running child/provider subagents!)
  let stuckReason: StuckReason = null;
  let silentMinutes = 0;

  const isRunningTurn = agent.status === "running" || agent.status === "initializing";
  const activeTurnId = ledger.activeTurn?.turnId ?? ledger.latestTurnId ?? null;
  const stuckDismissed =
    activeTurnId !== null && receipt.stuckDismissedTurnId === activeTurnId;

  if (isRunningTurn && !hasPermission && !stuckDismissed) {
    const toolErrors = ledger.activeTurn?.consecutiveErrorCount ?? 0;
    if (toolErrors >= preferences.toolErrorLoopThreshold) {
      stuckReason = "tool_error_loop";
    } else if (runningSubtaskCount === 0) {
      const progressMs = Math.max(
        parseTimestamp(ledger.activeTurn?.lastProgressAt),
        parseTimestamp(ledger.activeTurn?.startedAt),
        parseTimestamp(agent.lastActivityAt),
      );
      if (progressMs > 0 && now > progressMs) {
        const elapsedMinutes = Math.floor((now - progressMs) / 60_000);
        silentMinutes = elapsedMinutes;
        if (elapsedMinutes >= preferences.stuckMinutes) {
          stuckReason = "silent_timeout";
        }
      }
    }
  }

  // Unread computation:
  // - Authoritative server turn end: either a strictly newer latestTurnEndedAt (> readAt, covering same-turnId
  //   async subagent follow-up replies & null-turnId providers), OR a distinct turnId at >= readAt (same-ms turns).
  // - Host attention fallback: only when server has not recorded a turn end yet (prevents post-read metadata
  //   renames such as tab-auto-naming from resurrecting an already-read turn!).
  // - Expired snooze (isSnoozeExpired): always wakes into unread review until user explicitly clears it!
  const readAtMs = parseTimestamp(receipt.readAt);
  const latestEndedMs = parseTimestamp(ledger.latestTurnEndedAt);
  const activityMs = parseTimestamp(agent.lastActivityAt);
  const hasUnseenServerTurn =
    ledger.latestTurnEndedAt !== null &&
    (latestEndedMs > readAtMs ||
      (ledger.latestTurnId !== null &&
        receipt.readTurnId !== ledger.latestTurnId &&
        latestEndedMs >= readAtMs));
  const hasUnseenAttention =
    agent.requiresAttention &&
    agent.attentionReason === "finished" &&
    ledger.latestTurnEndedAt === null &&
    activityMs > readAtMs;
  const isUnread = receipt.keepUnread || isSnoozeExpired || hasUnseenServerTurn || hasUnseenAttention;

  const rawHasError =
    ledger.activeTurn === null &&
    (agent.status === "error" ||
      ledger.lastError !== null ||
      (agent.requiresAttention && agent.attentionReason === "error" && activityMs > readAtMs));
  const errorDismissedMs = parseTimestamp(receipt.errorDismissedAt);
  const hasNewerErrorEvidence =
    Math.max(latestEndedMs, activityMs) > errorDismissedMs ||
    (ledger.latestTurnId !== null &&
      receipt.errorDismissedTurnId !== null &&
      ledger.latestTurnId !== receipt.errorDismissedTurnId &&
      latestEndedMs >= errorDismissedMs) ||
    ledger.lastError !== null;
  const isErrorDismissed = errorDismissedMs > 0 && !hasNewerErrorEvidence;
  const hasActiveError = rawHasError && !isErrorDismissed;

  // Strict 7-bucket precedence: decision ALWAYS penetrates snooze!
  if (hasPermission) {
    return {
      ownBucket: "decision",
      stuckReason: null,
      silentMinutes,
      isUnread: true,
      isSnoozed: false,
      isSnoozeExpired,
      hasActiveError,
    };
  }
  if (hasActiveError || stuckReason !== null) {
    if (isSnoozed && !hasPermission) {
      return {
        ownBucket: "snoozed",
        stuckReason,
        silentMinutes,
        isUnread,
        isSnoozed: true,
        isSnoozeExpired: false,
        hasActiveError,
      };
    }
    return {
      ownBucket: "alert",
      stuckReason,
      silentMinutes,
      isUnread: true,
      isSnoozed: false,
      isSnoozeExpired,
      hasActiveError,
    };
  }
  if (isSnoozed) {
    return {
      ownBucket: "snoozed",
      stuckReason: null,
      silentMinutes,
      isUnread,
      isSnoozed: true,
      isSnoozeExpired: false,
      hasActiveError: false,
    };
  }
  if (isRunningTurn || waitingOnCount > 0 || runningProviderSubagentCount > 0) {
    return {
      ownBucket: "running",
      stuckReason: null,
      silentMinutes,
      isUnread,
      isSnoozed: false,
      isSnoozeExpired,
      hasActiveError: false,
    };
  }
  if (isUnread) {
    return {
      ownBucket: "review",
      stuckReason: null,
      silentMinutes,
      isUnread: true,
      isSnoozed: false,
      isSnoozeExpired,
      hasActiveError: false,
    };
  }
  if (
    !receipt.pinned &&
    preferences.staleInactiveDays > 0 &&
    activityMs > 0 &&
    now - activityMs >= preferences.staleInactiveDays * MS_PER_DAY
  ) {
    return {
      ownBucket: "dormant",
      stuckReason: null,
      silentMinutes,
      isUnread: false,
      isSnoozed: false,
      isSnoozeExpired: false,
      hasActiveError: false,
    };
  }
  return {
    ownBucket: "idle",
    stuckReason: null,
    silentMinutes,
    isUnread: false,
    isSnoozed: false,
    isSnoozeExpired: false,
    hasActiveError: false,
  };
}

function buildHeadline(input: {
  agent: RosterAgent;
  ledger: CockpitAgentLedger;
  bucket: CockpitBucket;
  stuckReason: StuckReason;
  silentMinutes: number;
  hasActiveError: boolean;
  isSnoozeExpired: boolean;
  waitingOnChildren: boolean;
  runningSubtaskCount: number;
  runningSubagentTitle: string | null;
  waitingOnCount: number;
  childDecisionCount: number;
  childAlertCount: number;
}): string {
  const {
    agent,
    ledger,
    bucket,
    stuckReason,
    silentMinutes,
    hasActiveError,
    isSnoozeExpired,
    waitingOnChildren,
    runningSubtaskCount,
    runningSubagentTitle,
    waitingOnCount,
    childDecisionCount,
    childAlertCount,
  } = input;

  const firstPerm = ledger.pendingPermissions[0];
  if (firstPerm) {
    const kindLabel =
      firstPerm.kind === "question"
        ? "提问"
        : firstPerm.kind === "plan"
          ? "计划"
          : "权限";
    const detail = firstPerm.title || firstPerm.commandOrTarget || firstPerm.description || firstPerm.name;
    return `${kindLabel}: ${detail}`;
  }
  if (agent.attentionReason === "permission") {
    return "等待你的权限或输入决策";
  }
  if (childDecisionCount > 0) {
    return `${childDecisionCount} 个子任务等待决策`;
  }
  if (stuckReason === "tool_error_loop") {
    const tool = ledger.activeTurn?.consecutiveErrorTool ?? "工具";
    const count = ledger.activeTurn?.consecutiveErrorCount ?? 3;
    return `疑似卡滞 · ${tool} 连续失败 ${count} 次`;
  }
  if (stuckReason === "silent_timeout") {
    return `疑似卡滞 · 已静默 ${silentMinutes} 分钟`;
  }
  if (stuckReason === "child_alert" && childAlertCount > 0) {
    return `${childAlertCount} 个子任务异常或卡滞`;
  }
  if (hasActiveError) {
    return ledger.lastError || ledger.deterministicSummary?.errorExcerpt || "本轮执行出错";
  }
  if (waitingOnChildren) {
    const count = runningSubtaskCount > 0 ? runningSubtaskCount : waitingOnCount;
    return runningSubagentTitle
      ? `等待 ${count} 个子任务 · ${runningSubagentTitle}`
      : `等待 ${count} 个子任务完成`;
  }
  if (runningSubtaskCount > 0) {
    return runningSubagentTitle
      ? `${runningSubtaskCount} 个子任务运行中 · ${runningSubagentTitle}`
      : `${runningSubtaskCount} 个子任务运行中`;
  }
  const aiMatchesTurn =
    ledger.aiSummary !== null &&
    (ledger.latestTurnId === null || ledger.aiSummary.turnId === ledger.latestTurnId);
  if (aiMatchesTurn && ledger.aiSummary?.progress) {
    return ledger.aiSummary.progress;
  }
  const summaryMatchesTurn =
    ledger.deterministicSummary !== null &&
    (ledger.latestTurnId === null || ledger.deterministicSummary.turnId === ledger.latestTurnId);
  if (summaryMatchesTurn && ledger.deterministicSummary?.latestReplyExcerpt) {
    return ledger.deterministicSummary.latestReplyExcerpt;
  }
  if (summaryMatchesTurn && ledger.deterministicSummary?.lastToolSummary && bucket === "running") {
    return `执行中 · ${ledger.deterministicSummary.lastToolSummary}`;
  }
  if (agent.status === "running") return "正在执行中…";
  if (waitingOnCount > 0) return `后台运行 ${waitingOnCount} 项任务`;
  if (isSnoozeExpired) return "稍后提醒已到期，待处理";
  return "等待新指令";
}

function compareNodes(a: TriagedAgentNode, b: TriagedAgentNode): number {
  const bucketDiff =
    COCKPIT_BUCKET_ORDER.indexOf(a.bucket) - COCKPIT_BUCKET_ORDER.indexOf(b.bucket);
  if (bucketDiff !== 0) return bucketDiff;

  if (a.receipt.pinned !== b.receipt.pinned) {
    return a.receipt.pinned ? -1 : 1;
  }

  const actDiff = parseTimestamp(b.agent.lastActivityAt) - parseTimestamp(a.agent.lastActivityAt);
  if (actDiff !== 0) return actDiff;

  return a.agent.id.localeCompare(b.agent.id);
}

function matchesSearch(node: TriagedAgentNode, needle: string): boolean {
  if (!needle) return true;
  const haystacks = [
    node.agent.title ?? "",
    node.agent.id,
    node.agent.provider,
    node.agent.model ?? "",
    node.workspace?.title ?? "",
    node.workspace?.name ?? "",
    node.workspace?.branch ?? "",
    node.projectDisplayName,
    node.headline,
    node.ledger.aiSummary?.progress ?? "",
    node.ledger.aiSummary?.nextStep ?? "",
    node.ledger.deterministicSummary?.latestReplyExcerpt ?? "",
    node.receipt.flowTag,
  ];
  for (const text of haystacks) {
    if (text.toLowerCase().includes(needle)) return true;
  }
  if (
    node.providerSubagents.some(
      (sub) =>
        sub.title.toLowerCase().includes(needle) ||
        (sub.description ?? "").toLowerCase().includes(needle) ||
        (sub.lastAction ?? "").toLowerCase().includes(needle),
    )
  ) {
    return true;
  }
  return node.children.some((child) => matchesSearch(child, needle));
}

function matchesFilters(
  node: TriagedAgentNode,
  filter: CockpitFilterState,
  needle: string,
  workspaceAuthoritativeBucket: ReadonlyMap<string, CockpitBucket>,
): boolean {
  if (!filter.showBackground && (node.agent.background || node.workspace?.background)) {
    return false;
  }
  if (!filter.showSnoozed && node.bucket === "snoozed") {
    return false;
  }
  if (filter.projectKey !== "all" && node.projectGroupKey !== filter.projectKey) {
    return false;
  }
  if (filter.workspaceId !== "all" && node.agent.workspaceId !== filter.workspaceId) {
    return false;
  }
  if (filter.provider !== "all" && node.agent.provider !== filter.provider) {
    return false;
  }
  if (filter.bucket !== "all") {
    const effectiveBucket =
      workspaceAuthoritativeBucket.get(node.agent.workspaceId) ?? node.bucket;
    if (effectiveBucket !== filter.bucket) {
      return false;
    }
  }
  return matchesSearch(node, needle);
}

function countBucketsBy<T extends { readonly bucket: CockpitBucket }>(
  items: readonly T[],
): CockpitBucketCounts {
  let decision = 0;
  let alert = 0;
  let review = 0;
  let running = 0;
  let snoozed = 0;
  let idle = 0;
  let dormant = 0;
  for (const item of items) {
    switch (item.bucket) {
      case "decision":
        decision += 1;
        break;
      case "alert":
        alert += 1;
        break;
      case "review":
        review += 1;
        break;
      case "running":
        running += 1;
        break;
      case "snoozed":
        snoozed += 1;
        break;
      case "idle":
        idle += 1;
        break;
      case "dormant":
        dormant += 1;
        break;
    }
  }
  return {
    decision,
    alert,
    review,
    running,
    snoozed,
    idle,
    dormant,
    total: items.length,
    urgent: decision + alert,
    unread: decision + alert + review,
  };
}

export function isCockpitNodeExplicitlyVisible(
  node: TriagedAgentNode,
  filter: Pick<CockpitFilterState, "showSnoozed" | "provider">,
): boolean {
  if (!filter.showSnoozed && node.bucket === "snoozed") return false;
  if (filter.provider !== "all" && node.agent.provider !== filter.provider) return false;
  return true;
}

export function buildCockpitTriage(input: {
  agents: readonly RosterAgent[];
  workspaces: readonly RosterWorkspace[];
  projects: readonly RosterProject[];
  ledgers: Readonly<Record<string, CockpitAgentLedger>>;
  preferences: CockpitPreferences;
  now: number;
  filter: CockpitFilterState;
}): CockpitTriageResult {
  const { agents, workspaces, projects, ledgers, preferences, now, filter } = input;

  const workspacesById = new Map<string, RosterWorkspace>();
  for (const ws of workspaces) workspacesById.set(ws.id, ws);

  const projectsById = new Map<string, RosterProject>();
  for (const proj of projects) projectsById.set(proj.id, proj);

  const visibleAgents = agents.filter((agent) => {
    if (!filter.showBackground && agent.background) return false;
    const ws = workspacesById.get(agent.workspaceId);
    if (!filter.showBackground && ws?.background) return false;
    return true;
  });

  const agentsById = new Map<string, RosterAgent>();
  for (const agent of visibleAgents) agentsById.set(agent.id, agent);

  // Build parent -> children map; orphan children whose parent is not in visibleAgents become roots!
  const childrenByParent = new Map<string, RosterAgent[]>();
  const rootAgents: Array<{ agent: RosterAgent; isOrphanPromoted: boolean }> = [];

  for (const agent of visibleAgents) {
    if (agent.parentAgentId && agent.parentAgentId !== agent.id && agentsById.has(agent.parentAgentId)) {
      const list = childrenByParent.get(agent.parentAgentId);
      if (list) list.push(agent);
      else childrenByParent.set(agent.parentAgentId, [agent]);
    } else {
      const isOrphanPromoted = Boolean(agent.parentAgentId && agent.parentAgentId !== agent.id);
      rootAgents.push({ agent, isOrphanPromoted });
    }
  }

  const allNodesById = new Map<string, TriagedAgentNode>();
  const visiting = new Set<string>();

  function buildNode(agent: RosterAgent, isOrphanPromoted: boolean): TriagedAgentNode {
    if (visiting.has(agent.id)) {
      // Defensive cycle break
      const ws = workspacesById.get(agent.workspaceId) ?? null;
      const proj = resolveProjectGroup(ws, projectsById);
      const ledger = ledgers[agent.id] ?? EMPTY_LEDGER;
      return {
        agent,
        workspace: ws,
        projectGroupKey: proj.key,
        projectDisplayName: proj.label,
        ledger,
        receipt: ledger.receipt,
        bucket: "idle",
        ownBucket: "idle",
        stuckReason: null,
        silentMinutes: 0,
        isUnread: false,
        isSnoozed: false,
        isSnoozeExpired: false,
        hasActiveError: false,
        waitingOnChildren: false,
        isOrphanPromoted,
        pendingPermissions: ledger.pendingPermissions,
        childDecisionCount: 0,
        childAlertCount: 0,
        runningChildCount: 0,
        providerSubagents: [],
        runningProviderSubagentCount: 0,
        runningSubtaskCount: 0,
        totalSubagentCount: 0,
        waitingOnCount: 0,
        headline: "等待新指令",
        children: [],
      };
    }
    visiting.add(agent.id);

    const ws = workspacesById.get(agent.workspaceId) ?? null;
    const proj = resolveProjectGroup(ws, projectsById);
    const ledger = ledgers[agent.id] ?? EMPTY_LEDGER;

    const rawChildren = childrenByParent.get(agent.id) ?? [];
    const childNodes = rawChildren
      .map((child) => buildNode(child, false))
      .sort(compareNodes);

    const activeProviderSubagents = (ledger.providerSubagents ?? []).filter((sub) => !sub.archived);
    const runningProviderSubagents = activeProviderSubagents.filter(
      (sub) => sub.status === "running",
    );
    const runningProviderSubagentCount = runningProviderSubagents.length;
    // Follow Paseo SDK `getAgentWaitingOn` authority: explicit server `waitingOn` (including 0!)
    // overrides coarse client `backgroundWork.count` (which includes heartbeats)! (P1-3)
    const waitingOnCount =
      typeof ledger.waitingOn === "number" ? ledger.waitingOn : agent.backgroundWorkCount;

    let childDecisionCount = 0;
    let childAlertCount = 0;
    // Count DIRECT children that are running or waiting on descendants so `runningSubtaskCount`
    // is ALWAYS <= `totalSubagentCount` (matches direct child list 1-to-1, P1-7)!
    let directRunningChildCount = 0;
    for (const child of childNodes) {
      if (child.bucket === "decision") childDecisionCount += 1;
      if (child.bucket === "alert") childAlertCount += 1;
      if (
        child.bucket === "running" ||
        child.agent.status === "running" ||
        child.agent.status === "initializing" ||
        child.runningSubtaskCount > 0
      ) {
        directRunningChildCount += 1;
      }
      childDecisionCount += child.childDecisionCount;
      childAlertCount += child.childAlertCount;
    }

    const runningSubtaskCount = directRunningChildCount + runningProviderSubagentCount;
    const totalSubagentCount = childNodes.length + activeProviderSubagents.length;

    const own = computeOwnClassification(
      agent,
      ledger,
      preferences,
      now,
      runningSubtaskCount,
      runningProviderSubagentCount,
      waitingOnCount,
    );

    // Waiting on children: parent itself is NOT running/decision/alert/snoozed, while children or provider subagents are running
    const parentTurnIdleLike =
      agent.status !== "running" &&
      agent.status !== "initializing" &&
      own.ownBucket !== "decision" &&
      own.ownBucket !== "alert" &&
      own.ownBucket !== "snoozed";
    const waitingOnChildren = runningSubtaskCount > 0 && parentTurnIdleLike;

    // Bubble folded child urgency up so blocked/errored subagents are NEVER buried!
    let bucket: CockpitBucket = own.ownBucket;
    let stuckReason: StuckReason = own.stuckReason;

    if (childDecisionCount > 0) {
      bucket = "decision";
    } else if (bucket !== "decision" && childAlertCount > 0 && !own.isSnoozed) {
      bucket = "alert";
      if (!stuckReason) stuckReason = "child_alert";
    } else if (waitingOnChildren && bucket !== "decision" && bucket !== "alert" && bucket !== "snoozed") {
      bucket = "running";
    }

    const firstRunningChildTitle =
      runningProviderSubagents[0]?.title ??
      childNodes.find(
        (c) =>
          c.bucket === "running" ||
          c.agent.status === "running" ||
          c.agent.status === "initializing" ||
          c.runningSubtaskCount > 0,
      )?.agent.title ??
      null;

    const headline = buildHeadline({
      agent,
      ledger,
      bucket,
      stuckReason,
      silentMinutes: own.silentMinutes,
      hasActiveError: own.hasActiveError,
      isSnoozeExpired: own.isSnoozeExpired,
      waitingOnChildren,
      runningSubtaskCount,
      runningSubagentTitle: firstRunningChildTitle,
      waitingOnCount,
      childDecisionCount,
      childAlertCount,
    });

    const node: TriagedAgentNode = {
      agent,
      workspace: ws,
      projectGroupKey: proj.key,
      projectDisplayName: proj.label,
      ledger,
      receipt: ledger.receipt,
      bucket,
      ownBucket: own.ownBucket,
      stuckReason,
      silentMinutes: own.silentMinutes,
      isUnread: own.isUnread,
      isSnoozed: own.isSnoozed && bucket === "snoozed",
      isSnoozeExpired: own.isSnoozeExpired,
      hasActiveError: own.hasActiveError,
      waitingOnChildren,
      isOrphanPromoted,
      pendingPermissions: ledger.pendingPermissions,
      childDecisionCount,
      childAlertCount,
      runningChildCount: directRunningChildCount,
      providerSubagents: activeProviderSubagents,
      runningProviderSubagentCount,
      runningSubtaskCount,
      totalSubagentCount,
      waitingOnCount,
      headline,
      children: childNodes,
    };

    visiting.delete(agent.id);
    allNodesById.set(agent.id, node);
    return node;
  }

  const roots = rootAgents
    .map(({ agent, isOrphanPromoted }) => buildNode(agent, isOrphanPromoted))
    .sort(compareNodes);

  // Build authoritative workspace groups across ALL 7 buckets BEFORE filtering so a workspace
  // NEVER splits across buckets when one member becomes running/urgent, and searching an older
  // member never flips an active/mixed/pinned workspace into dormant!
  const allMembersByWorkspace = new Map<string, TriagedAgentNode[]>();
  for (const node of roots) {
    const wsId = node.agent.workspaceId;
    const list = allMembersByWorkspace.get(wsId);
    if (list) list.push(node);
    else allMembersByWorkspace.set(wsId, [node]);
  }

  const compareWorkspaceGroups = (a: TriagedWorkspaceGroup, b: TriagedWorkspaceGroup): number => {
    const bucketDiff =
      COCKPIT_BUCKET_ORDER.indexOf(a.bucket) - COCKPIT_BUCKET_ORDER.indexOf(b.bucket);
    if (bucketDiff !== 0) return bucketDiff;
    if (a.hasPinned !== b.hasPinned) return a.hasPinned ? -1 : 1;
    const actDiff = parseTimestamp(b.latestActivityAt) - parseTimestamp(a.latestActivityAt);
    if (actDiff !== 0) return actDiff;
    return a.workspaceId.localeCompare(b.workspaceId);
  };

  const isNodeExplicitlyVisible = (node: TriagedAgentNode): boolean =>
    isCockpitNodeExplicitlyVisible(node, filter);

  const buildWorkspaceGroup = (
    wsId: string,
    membersInput: readonly TriagedAgentNode[],
    preserveIdleBucketFromAll?: CockpitBucket,
    nodePredicate?: (node: TriagedAgentNode) => boolean,
  ): TriagedWorkspaceGroup => {
    const sortedMembers = [...membersInput].sort(compareNodes);
    const primaryNode = sortedMembers[0]!;
    const hasPinned = sortedMembers.some((m) => m.receipt.pinned);

    let bestRank = COCKPIT_BUCKET_ORDER.length - 1;
    let decisionCount = 0;
    let alertCount = 0;
    let reviewCount = 0;
    let runningCount = 0;
    let snoozedCount = 0;
    let snoozeExpiredCount = 0;
    let runningSubtaskCount = 0;
    let totalSubagentCount = 0;
    let latestMs = 0;
    let latestActivityAt = primaryNode.agent.lastActivityAt;

    const flowTagCounts: Partial<Record<ActiveFlowTag, number>> = {};
    const seenFlowAgentIds = new Set<string>();
    const collectFlowTags = (node: TriagedAgentNode) => {
      if (seenFlowAgentIds.has(node.agent.id)) return;
      seenFlowAgentIds.add(node.agent.id);
      if (!nodePredicate || nodePredicate(node)) {
        const tag = node.receipt.flowTag;
        if (tag !== "none") {
          flowTagCounts[tag] = (flowTagCounts[tag] ?? 0) + 1;
        }
      }
      for (const child of node.children) {
        collectFlowTags(child);
      }
    };

    for (const m of sortedMembers) {
      const rank = COCKPIT_BUCKET_ORDER.indexOf(m.bucket);
      if (rank >= 0 && rank < bestRank) bestRank = rank;
      if (m.bucket === "decision") decisionCount += 1;
      else if (m.bucket === "alert") alertCount += 1;
      else if (m.bucket === "review") reviewCount += 1;
      else if (m.bucket === "running") runningCount += 1;
      else if (m.bucket === "snoozed") snoozedCount += 1;
      if (m.isSnoozeExpired) snoozeExpiredCount += 1;
      runningSubtaskCount += m.runningSubtaskCount;
      totalSubagentCount += m.totalSubagentCount;
      const ms = parseTimestamp(m.agent.lastActivityAt);
      if (ms > latestMs) {
        latestMs = ms;
        latestActivityAt = m.agent.lastActivityAt;
      }
      collectFlowTags(m);
    }

    const flowTags = FLOW_TAG_PRIORITY.filter((tag) => (flowTagCounts[tag] ?? 0) > 0);

    let wsBucket: CockpitBucket = COCKPIT_BUCKET_ORDER[bestRank] ?? "idle";
    if (wsBucket === "dormant" && (hasPinned || preserveIdleBucketFromAll === "idle")) {
      wsBucket = "idle";
    }

    return {
      workspaceId: wsId,
      workspace: primaryNode.workspace,
      projectGroupKey: primaryNode.projectGroupKey,
      projectDisplayName: primaryNode.projectDisplayName,
      bucket: wsBucket,
      primaryNode,
      members: sortedMembers,
      hasPinned,
      latestActivityAt,
      decisionCount,
      alertCount,
      reviewCount,
      runningCount,
      snoozedCount,
      snoozeExpiredCount,
      runningSubtaskCount,
      totalSubagentCount,
      hasPendingDecision: decisionCount > 0,
      flowTags,
      flowTagCounts,
    };
  };

  const allWorkspaceGroups: TriagedWorkspaceGroup[] = [];
  const workspaceAuthoritativeBucket = new Map<string, CockpitBucket>();

  for (const [wsId, rawMembers] of allMembersByWorkspace.entries()) {
    const group = buildWorkspaceGroup(wsId, rawMembers);
    workspaceAuthoritativeBucket.set(wsId, group.bucket);
    allWorkspaceGroups.push(group);
  }
  allWorkspaceGroups.sort(compareWorkspaceGroups);

  const needle = filter.query.trim().toLowerCase();

  // Separate explicit member visibility hiding (showSnoozed / provider) from search context (P1-6):
  // - Hidden members (e.g. snoozed when showSnoozed=false) are removed cleanly from `group.members`
  //   so they cannot leak into active workspaces or multi-select, AND remaining idle siblings stay visible!
  // - Remaining visible members in a workspace stay grouped together intact (ZERO split workspaces).
  const visibleWorkspaceGroups: TriagedWorkspaceGroup[] = [];
  const effectiveVisibleBucketByWs = new Map<string, CockpitBucket>();
  for (const group of allWorkspaceGroups) {
    if (!filter.showBackground && group.workspace?.background) continue;
    if (filter.projectKey !== "all" && group.projectGroupKey !== filter.projectKey) continue;
    if (filter.workspaceId !== "all" && group.workspaceId !== filter.workspaceId) continue;

    const hasMemberFilter = !filter.showSnoozed || filter.provider !== "all";
    const explicitlyVisibleMembers = hasMemberFilter
      ? group.members.filter(isNodeExplicitlyVisible)
      : group.members;
    if (explicitlyVisibleMembers.length === 0) continue;

    const projected =
      !hasMemberFilter
        ? group
        : buildWorkspaceGroup(
            group.workspaceId,
            explicitlyVisibleMembers,
            group.bucket,
            isNodeExplicitlyVisible,
          );
    effectiveVisibleBucketByWs.set(group.workspaceId, projected.bucket);

    if (filter.bucket !== "all" && projected.bucket !== filter.bucket) continue;

    if (needle) {
      const wsHaystack = [
        projected.workspace?.title ?? "",
        projected.workspace?.name ?? "",
        projected.workspace?.branch ?? "",
        projected.projectDisplayName,
      ];
      const wsDirectMatch = wsHaystack.some((text) => text.toLowerCase().includes(needle));
      const matchedMembers = projected.members.filter((m) => matchesSearch(m, needle));
      if (!wsDirectMatch && matchedMembers.length === 0) continue;
      if (!wsDirectMatch && matchedMembers.length < projected.members.length) {
        // Put query-matched members first while keeping explicitly visible sibling sessions accessible
        const matchedSet = new Set(matchedMembers.map((m) => m.agent.id));
        const ordered = [
          ...matchedMembers,
          ...projected.members.filter((m) => !matchedSet.has(m.agent.id)),
        ];
        visibleWorkspaceGroups.push({
          ...projected,
          primaryNode: ordered[0]!,
          members: ordered,
        });
        continue;
      }
    }
    visibleWorkspaceGroups.push(projected);
  }
  visibleWorkspaceGroups.sort(compareWorkspaceGroups);

  const visibleRoots = roots.filter((node) =>
    matchesFilters(
      node,
      filter,
      needle,
      effectiveVisibleBucketByWs.size > 0
        ? effectiveVisibleBucketByWs
        : workspaceAuthoritativeBucket,
    ),
  );

  const buckets: CockpitBucketGroup[] = COCKPIT_BUCKET_ORDER.map((bucket) => ({
    bucket,
    label: COCKPIT_BUCKET_LABELS[bucket],
    items: visibleRoots.filter((node) => node.bucket === bucket),
  }));

  const workspaceBuckets: CockpitWorkspaceBucketGroup[] = COCKPIT_BUCKET_ORDER.map((bucket) => ({
    bucket,
    label: COCKPIT_BUCKET_LABELS[bucket],
    workspaces: visibleWorkspaceGroups.filter((ws) => ws.bucket === bucket),
  }));

  const idleWorkspaces =
    workspaceBuckets.find((b) => b.bucket === "idle")?.workspaces ?? [];
  const dormantWorkspaces =
    workspaceBuckets.find((b) => b.bucket === "dormant")?.workspaces ?? [];

  // Count total visible root agents per workspace
  const agentCountByWorkspaceId = new Map<string, number>();
  for (const node of roots) {
    const wsId = node.agent.workspaceId;
    agentCountByWorkspaceId.set(wsId, (agentCountByWorkspaceId.get(wsId) ?? 0) + 1);
  }

  return {
    roots,
    visibleRoots,
    buckets,
    workspaceBuckets,
    idleWorkspaces,
    dormantWorkspaces,
    agentCountByWorkspaceId,
    counts: countBucketsBy(roots),
    filteredCounts: countBucketsBy(visibleRoots),
    workspaceCounts: countBucketsBy(allWorkspaceGroups),
    filteredWorkspaceCounts: countBucketsBy(visibleWorkspaceGroups),
    allNodesById,
  };
}

export function pickNextUrgentAgentId(
  roots: readonly TriagedAgentNode[],
  currentAgentId: string | null,
): string | null {
  const urgent = roots.filter(
    (node) => node.bucket === "decision" || node.bucket === "alert" || node.bucket === "review",
  );
  if (urgent.length === 0) return null;
  if (!currentAgentId) return urgent[0]!.agent.id;
  const idx = urgent.findIndex((node) => node.agent.id === currentAgentId);
  if (idx === -1) return urgent[0]!.agent.id;
  return urgent[(idx + 1) % urgent.length]!.agent.id;
}

export function formatRelativeTimeZh(iso: string | null | undefined, now: number): string {
  const ms = parseTimestamp(iso);
  if (!ms) return "—";
  const diffSec = Math.max(0, Math.floor((now - ms) / 1000));
  if (diffSec < 45) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay}d`;
}

export interface SnoozeRemainingInfo {
  readonly remainingMs: number;
  readonly remainingLabel: string;
  readonly wakeAtLabel: string;
  readonly fullLabel: string;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatSnoozeRemainingZh(
  snoozedUntil: string | null | undefined,
  now: number,
): SnoozeRemainingInfo | null {
  const untilMs = parseTimestamp(snoozedUntil);
  if (!untilMs || untilMs <= now) return null;
  const remainingMs = untilMs - now;
  const totalMinutes = Math.ceil(remainingMs / 60_000);

  let remainingLabel: string;
  if (remainingMs < 60_000) {
    remainingLabel = "不足 1m";
  } else if (totalMinutes < 60) {
    remainingLabel = `剩 ${totalMinutes}m`;
  } else {
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    if (hours < 24) {
      remainingLabel = mins > 0 ? `剩 ${hours}h ${mins}m` : `剩 ${hours}h`;
    } else {
      const days = Math.floor(hours / 24);
      const remHours = hours % 24;
      remainingLabel = remHours > 0 ? `剩 ${days}d ${remHours}h` : `剩 ${days}d`;
    }
  }

  const nowDate = new Date(now);
  const untilDate = new Date(untilMs);
  const hhmm = `${pad2(untilDate.getHours())}:${pad2(untilDate.getMinutes())}`;
  const sameDay =
    nowDate.getFullYear() === untilDate.getFullYear() &&
    nowDate.getMonth() === untilDate.getMonth() &&
    nowDate.getDate() === untilDate.getDate();
  const tomorrowDate = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + 1);
  const isTomorrow =
    tomorrowDate.getFullYear() === untilDate.getFullYear() &&
    tomorrowDate.getMonth() === untilDate.getMonth() &&
    tomorrowDate.getDate() === untilDate.getDate();

  let wakeAtLabel: string;
  if (sameDay) {
    wakeAtLabel = hhmm;
  } else if (isTomorrow) {
    wakeAtLabel = `明日 ${hhmm}`;
  } else {
    wakeAtLabel = `${untilDate.getMonth() + 1}/${untilDate.getDate()} ${hhmm}`;
  }

  return {
    remainingMs,
    remainingLabel,
    wakeAtLabel,
    fullLabel: `${remainingLabel}（至 ${wakeAtLabel}）`,
  };
}

export function formatCompactCount(value: number): string {
  const n = Math.max(0, Math.floor(value));
  if (n >= 100_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(n);
}

export function formatFlowTagLabel(tag: FlowTag): string {
  switch (tag) {
    case "followup":
      return "待跟进";
    case "reviewing":
      return "审阅中";
    case "blocked":
      return "已阻塞";
    case "ready":
      return "可合并";
    default:
      return "";
  }
}
