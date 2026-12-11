import type { AgentStatus, ConversationSearchHit, MatchField, MatchRange } from "../shared/contracts";
import type { ArchiveScope, GroupByKey, SearchScope, SortKey } from "../shared/settings";

export const SCOPE_OPTIONS: ReadonlyArray<{ key: SearchScope; label: string; shortLabel: string; icon: string }> = [
  { key: "meta", label: "元数据", shortLabel: "元数据", icon: "Tag" },
  { key: "user", label: "用户输入", shortLabel: "用户", icon: "User" },
  { key: "assistant", label: "Agent 输出", shortLabel: "输出", icon: "Bot" },
  { key: "thinking", label: "思考过程", shortLabel: "思考", icon: "Brain" },
  { key: "tool", label: "工具调用", shortLabel: "工具", icon: "Wrench" },
];

export const ARCHIVE_OPTIONS: ReadonlyArray<{ key: ArchiveScope; label: string }> = [
  { key: "all", label: "全部" },
  { key: "active", label: "活跃" },
  { key: "archived", label: "已归档" },
];

export const SORT_OPTIONS: ReadonlyArray<{ key: SortKey; label: string }> = [
  { key: "relevance", label: "相关性" },
  { key: "lastActivity", label: "最近活跃" },
  { key: "createdAt", label: "创建时间" },
  { key: "matchCount", label: "命中数" },
  { key: "title", label: "标题" },
];

export const GROUP_OPTIONS: ReadonlyArray<{ key: GroupByKey; label: string }> = [
  { key: "none", label: "不分组" },
  { key: "workspace", label: "Workspace" },
  { key: "project", label: "项目" },
  { key: "branch", label: "分支" },
  { key: "status", label: "状态" },
  { key: "date", label: "日期" },
];

export const STATUS_LABELS: Record<AgentStatus, string> = {
  running: "运行中",
  idle: "空闲",
  error: "错误",
  closed: "已关闭",
  initializing: "初始化中",
};

export const FIELD_LABELS: Record<MatchField, string> = {
  title: "标题",
  workspace: "Workspace",
  project: "项目",
  branch: "分支",
  path: "目录",
  provider: "Provider",
  model: "模型",
  status: "状态",
  label: "标签",
  id: "ID",
  time: "时间",
  user: "用户输入",
  assistant: "Agent 输出",
  thinking: "思考过程",
  tool: "工具调用",
};

export function formatRelativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diff = Math.max(0, now - ts);
  const minute = 60_000;
  const hour = 3_600_000;
  const day = 86_400_000;
  if (diff < minute) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  return formatShortDate(iso);
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function shortenPath(rawPath: string): string {
  if (!rawPath) return "—";
  const normalized = rawPath.replace(/^\/Users\/[^/]+/, "~").replace(/^\/home\/[^/]+/, "~");
  if (normalized.length <= 48) return normalized;
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 3) return normalized;
  const prefix = normalized.startsWith("~") ? "~" : "";
  return `${prefix}/…/${parts.slice(-2).join("/")}`;
}

export interface TextSegment {
  text: string;
  highlighted: boolean;
}

export function splitHighlightedText(text: string, ranges: readonly MatchRange[]): TextSegment[] {
  if (!text) return [];
  if (!ranges.length) return [{ text, highlighted: false }];
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const r of sorted) {
    const start = Math.max(cursor, Math.min(text.length, r.start));
    const end = Math.max(start, Math.min(text.length, r.start + r.length));
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), highlighted: false });
    }
    if (end > start) {
      segments.push({ text: text.slice(start, end), highlighted: true });
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), highlighted: false });
  }
  return segments;
}

export interface ResultGroup {
  key: string;
  label: string;
  hits: ConversationSearchHit[];
}

function dateBucketLabel(iso: string, now: number): { key: string; label: string } {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return { key: "9-unknown", label: "未知日期" };
  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  const todayMs = startToday.getTime();
  const day = 86_400_000;
  if (ts >= todayMs) return { key: "1-today", label: "今天" };
  if (ts >= todayMs - day) return { key: "2-yesterday", label: "昨天" };
  if (ts >= todayMs - 7 * day) return { key: "3-7d", label: "最近 7 天" };
  if (ts >= todayMs - 30 * day) return { key: "4-30d", label: "最近 30 天" };
  return { key: "5-older", label: "更早" };
}

export function groupSearchHits(
  hits: readonly ConversationSearchHit[],
  groupBy: GroupByKey,
  now = Date.now(),
): ResultGroup[] {
  if (groupBy === "none") {
    return [{ key: "all", label: "", hits: [...hits] }];
  }

  const map = new Map<string, ResultGroup>();
  for (const hit of hits) {
    let key: string;
    let label: string;
    switch (groupBy) {
      case "workspace":
        label = hit.workspaceName || "未关联 Workspace";
        key = label;
        break;
      case "project":
        label = hit.projectName || "未分类项目";
        key = label;
        break;
      case "branch":
        label = hit.branch || "无 Git 分支";
        key = label;
        break;
      case "status":
        key = hit.archived ? `archived:${hit.status}` : hit.status;
        label = hit.archived ? `${STATUS_LABELS[hit.status]} · 已归档` : STATUS_LABELS[hit.status];
        break;
      case "date": {
        const bucket = dateBucketLabel(hit.lastActivityAt, now);
        key = bucket.key;
        label = bucket.label;
        break;
      }
      default:
        key = "all";
        label = "";
    }
    let group = map.get(key);
    if (!group) {
      group = { key, label, hits: [] };
      map.set(key, group);
    }
    group.hits.push(hit);
  }

  const groups = [...map.values()];
  if (groupBy === "date") {
    groups.sort((a, b) => a.key.localeCompare(b.key));
  }
  return groups;
}
