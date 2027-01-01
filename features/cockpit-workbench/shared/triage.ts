import {
  DEFAULT_RECEIPT,
  type CockpitAgentLedger,
  type CockpitReceipt,
  type FlowTag,
  type PendingPermissionItem,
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
  | "idle";

export const COCKPIT_BUCKET_ORDER: readonly CockpitBucket[] = [
  "decision",
  "alert",
  "review",
  "running",
  "snoozed",
  "idle",
];

export const COCKPIT_BUCKET_LABELS: Record<CockpitBucket, string> = {
  decision: "待决策",
  alert: "出错/卡滞",
  review: "待审阅",
  running: "运行中",
  snoozed: "稍后处理",
  idle: "空闲",
};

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
  readonly waitingOnChildren: boolean;
  readonly isOrphanPromoted: boolean;
  readonly pendingPermissions: readonly PendingPermissionItem[];
  readonly childDecisionCount: number;
  readonly childAlertCount: number;
  readonly runningChildCount: number;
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
  readonly total: number;
  readonly urgent: number; // decision + alert
  readonly unread: number; // decision + alert + review
}

export interface CockpitBucketGroup {
  readonly bucket: CockpitBucket;
  readonly label: string;
  readonly items: readonly TriagedAgentNode[];
}

export interface CockpitTriageResult {
  readonly roots: readonly TriagedAgentNode[];
  readonly visibleRoots: readonly TriagedAgentNode[];
  readonly buckets: readonly CockpitBucketGroup[];
  readonly counts: CockpitBucketCounts;
  readonly filteredCounts: CockpitBucketCounts;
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
): {
  ownBucket: CockpitBucket;
  stuckReason: StuckReason;
  silentMinutes: number;
  isUnread: boolean;
  isSnoozed: boolean;
} {
  const receipt = ledger.receipt;
  const hasPermission =
    ledger.pendingPermissions.length > 0 || agent.attentionReason === "permission";

  const snoozedUntilMs = parseTimestamp(receipt.snoozedUntil);
  const isSnoozed = snoozedUntilMs > now;

  // Stuck detection (paused strictly while waiting for human permission!)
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
    } else {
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

  // Unread computation
  const readAtMs = parseTimestamp(receipt.readAt);
  const latestEndedMs = parseTimestamp(ledger.latestTurnEndedAt);
  const activityMs = parseTimestamp(agent.lastActivityAt);
  const hasUnseenServerTurn =
    ledger.latestTurnId !== null &&
    ledger.latestTurnEndedAt !== null &&
    receipt.readTurnId !== ledger.latestTurnId &&
    latestEndedMs > readAtMs;
  const hasUnseenAttention =
    agent.requiresAttention &&
    agent.attentionReason === "finished" &&
    activityMs > readAtMs;
  const isUnread = receipt.keepUnread || hasUnseenServerTurn || hasUnseenAttention;

  const hasError =
    agent.status === "error" ||
    (agent.requiresAttention && agent.attentionReason === "error" && activityMs > readAtMs);

  // Strict 6-bucket precedence: decision ALWAYS penetrates snooze!
  if (hasPermission) {
    return { ownBucket: "decision", stuckReason: null, silentMinutes, isUnread: true, isSnoozed: false };
  }
  if (hasError || stuckReason !== null) {
    if (isSnoozed && !hasPermission) {
      return { ownBucket: "snoozed", stuckReason, silentMinutes, isUnread, isSnoozed: true };
    }
    return { ownBucket: "alert", stuckReason, silentMinutes, isUnread: true, isSnoozed: false };
  }
  if (isSnoozed) {
    return { ownBucket: "snoozed", stuckReason: null, silentMinutes, isUnread, isSnoozed: true };
  }
  if (isRunningTurn || agent.backgroundWorkCount > 0) {
    return { ownBucket: "running", stuckReason: null, silentMinutes, isUnread, isSnoozed: false };
  }
  if (isUnread) {
    return { ownBucket: "review", stuckReason: null, silentMinutes, isUnread: true, isSnoozed: false };
  }
  return { ownBucket: "idle", stuckReason: null, silentMinutes, isUnread: false, isSnoozed: false };
}

function buildHeadline(input: {
  agent: RosterAgent;
  ledger: CockpitAgentLedger;
  bucket: CockpitBucket;
  stuckReason: StuckReason;
  silentMinutes: number;
  waitingOnChildren: boolean;
  runningChildCount: number;
  childDecisionCount: number;
  childAlertCount: number;
}): string {
  const {
    agent,
    ledger,
    bucket,
    stuckReason,
    silentMinutes,
    waitingOnChildren,
    runningChildCount,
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
  if (agent.status === "error" || ledger.lastError) {
    return ledger.lastError || ledger.deterministicSummary?.errorExcerpt || "本轮执行出错";
  }
  if (waitingOnChildren) {
    return `等待 ${runningChildCount} 个子任务完成`;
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
  if (agent.backgroundWorkCount > 0) return `后台运行 ${agent.backgroundWorkCount} 项任务`;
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
  return node.children.some((child) => matchesSearch(child, needle));
}

function matchesFilters(node: TriagedAgentNode, filter: CockpitFilterState, needle: string): boolean {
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
  if (filter.bucket !== "all" && node.bucket !== filter.bucket) {
    return false;
  }
  return matchesSearch(node, needle);
}

function countBuckets(nodes: readonly TriagedAgentNode[]): CockpitBucketCounts {
  let decision = 0;
  let alert = 0;
  let review = 0;
  let running = 0;
  let snoozed = 0;
  let idle = 0;
  for (const node of nodes) {
    switch (node.bucket) {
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
    }
  }
  return {
    decision,
    alert,
    review,
    running,
    snoozed,
    idle,
    total: nodes.length,
    urgent: decision + alert,
    unread: decision + alert + review,
  };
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
        waitingOnChildren: false,
        isOrphanPromoted,
        pendingPermissions: ledger.pendingPermissions,
        childDecisionCount: 0,
        childAlertCount: 0,
        runningChildCount: 0,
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

    let childDecisionCount = 0;
    let childAlertCount = 0;
    let runningChildCount = 0;
    for (const child of childNodes) {
      if (child.bucket === "decision") childDecisionCount += 1;
      if (child.bucket === "alert") childAlertCount += 1;
      if (child.bucket === "running" || child.agent.status === "running" || child.agent.status === "initializing") {
        runningChildCount += 1;
      }
      childDecisionCount += child.childDecisionCount;
      childAlertCount += child.childAlertCount;
      runningChildCount += child.runningChildCount;
    }

    const own = computeOwnClassification(agent, ledger, preferences, now);

    // Waiting on children: parent is idle/review, not errored/decision, while children are still running
    const waitingOnChildren =
      runningChildCount > 0 &&
      (own.ownBucket === "idle" || own.ownBucket === "review");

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

    const headline = buildHeadline({
      agent,
      ledger,
      bucket,
      stuckReason,
      silentMinutes: own.silentMinutes,
      waitingOnChildren,
      runningChildCount,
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
      waitingOnChildren,
      isOrphanPromoted,
      pendingPermissions: ledger.pendingPermissions,
      childDecisionCount,
      childAlertCount,
      runningChildCount,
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

  const needle = filter.query.trim().toLowerCase();
  const visibleRoots = roots.filter((node) => matchesFilters(node, filter, needle));

  const buckets: CockpitBucketGroup[] = COCKPIT_BUCKET_ORDER.map((bucket) => ({
    bucket,
    label: COCKPIT_BUCKET_LABELS[bucket],
    items: visibleRoots.filter((node) => node.bucket === bucket),
  }));

  return {
    roots,
    visibleRoots,
    buckets,
    counts: countBuckets(roots),
    filteredCounts: countBuckets(visibleRoots),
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
