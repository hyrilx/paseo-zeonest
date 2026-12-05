import { createTwoFilesPatch, parsePatch } from "diff";
import { analyzeDiff, countTextLines } from "./code-lines";
import type {
  Activity,
  DisplayPath,
  FileGroup,
  Kind,
  KindCounts,
  Projection,
  RecordEntry,
  SortKey,
  ToolItem,
  Turn,
} from "./types";

export const kinds: { value: Kind; label: string; shortLabel: string }[] = [
  { value: "create", label: "新增", shortLabel: "增" },
  { value: "delete", label: "删除", shortLabel: "删" },
  { value: "edit", label: "修改", shortLabel: "改" },
  { value: "read", label: "查询", shortLabel: "查" },
];

export const mutationKinds: Kind[] = ["create", "delete", "edit"];

const asObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const pathOf = (value: Record<string, unknown>): string | undefined =>
  asString(value.filePath) ??
  asString(value.file_path) ??
  asString(value.path) ??
  asString(value.TargetFile) ??
  asString(value.AbsolutePath);

const definedEntries = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));

export function normalizeSlashes(input: string): string {
  return input.replace(/\\/g, "/");
}

function stripTrailingSlashes(input: string): string {
  return input.replace(/\/+$/, "");
}

function isAbsolutePath(input: string): boolean {
  return input.startsWith("/") || input.startsWith("~/") || /^[a-zA-Z]:\//.test(input);
}

export function resolveDisplayPath(rawPath: string, workspaceDir?: string | null): DisplayPath {
  const normalized = normalizeSlashes(rawPath).trim();
  const baseDir = workspaceDir ? stripTrailingSlashes(normalizeSlashes(workspaceDir).trim()) : "";

  let relativePath: string | null = null;
  let inWorkspace = false;

  if (baseDir && normalized.startsWith(baseDir + "/")) {
    const rest = normalized.slice(baseDir.length + 1).replace(/^\/+/, "");
    if (rest && !rest.startsWith("../") && rest !== "..") {
      relativePath = rest;
      inWorkspace = true;
    }
  } else if (!isAbsolutePath(normalized)) {
    const cleaned = normalized.replace(/^(?:\.\/)+/, "");
    if (cleaned && !cleaned.startsWith("../") && cleaned !== "..") {
      relativePath = cleaned;
      inWorkspace = true;
    }
  }

  const display = relativePath ?? rawPath;
  const slash = Math.max(display.lastIndexOf("/"), display.lastIndexOf("\\"));
  const filename = display.slice(slash + 1) || display;
  const directory = slash >= 0 ? display.slice(0, slash + 1) : "";

  return {
    full: rawPath,
    display,
    relativePath,
    inWorkspace,
    filename,
    directory,
  };
}

export function extractErrorMessage(error: unknown): string | undefined {
  if (error === null || error === undefined) return undefined;
  if (typeof error === "string") {
    const trimmed = error.trim();
    return trimmed ? trimmed.slice(0, 400) : undefined;
  }
  if (typeof error === "object") {
    const record = asObject(error);
    const direct = asString(record.message) ?? asString(record.error) ?? asString(record.reason);
    if (direct?.trim()) return direct.trim().slice(0, 400);
    try {
      const serialized = JSON.stringify(error);
      if (serialized && serialized !== "{}") return serialized.slice(0, 400);
    } catch {
      return undefined;
    }
  }
  return String(error).slice(0, 400);
}

export function mergeRecords(records: RecordEntry[]): RecordEntry[] {
  const merged = new Map<string, RecordEntry>();
  const ordered = [...records].sort((a, b) => (a.updatedSeq ?? a.seq) - (b.updatedSeq ?? b.seq));
  for (const entry of ordered) {
    const item = entry.item;
    const key =
      item.type === "tool_call"
        ? "tool:" + item.callId
        : item.type === "user_message"
          ? "user:" + (item.messageId ?? item.clientMessageId ?? entry.turnId ?? entry.seq)
          : "seq:" + entry.seq;
    const previous = merged.get(key);
    if (previous && previous.item.type === "tool_call" && item.type === "tool_call") {
      const old = previous.item;
      const detail =
        old.detail.type === item.detail.type
          ? { ...old.detail, ...definedEntries(asObject(item.detail)) }
          : item.detail;
      merged.set(key, {
        ...entry,
        seq: previous.seq,
        updatedSeq: entry.updatedSeq ?? entry.seq,
        timestamp: previous.timestamp ?? entry.timestamp,
        turnId: previous.turnId ?? entry.turnId,
        item: { ...old, ...item, detail } as ToolItem,
      });
    } else if (!previous) {
      merged.set(key, entry);
    }
  }
  return [...merged.values()].sort((a, b) => a.seq - b.seq);
}

type FileDetail = Pick<
  Activity,
  | "path"
  | "movedTo"
  | "kind"
  | "content"
  | "diff"
  | "isSnippetDiff"
  | "additions"
  | "deletions"
  | "lineStart"
  | "lineEnd"
  | "range"
  | "rangeShort"
  | "searchQuery"
  | "note"
>;

function buildSnippetDiff(path: string, before: string, after: string): string | undefined {
  // These are tool-provided fragments, not necessarily the whole file.
  if (before.length + after.length > 400_000) return undefined;
  return createTwoFilesPatch(path, path, before, after, "", "", { context: 3, timeout: 50 });
}

function enrichDiffMetrics(detail: FileDetail): FileDetail {
  if (detail.diff) {
    const stats = analyzeDiff(detail.diff);
    return {
      ...detail,
      additions: stats.additions,
      deletions: stats.deletions,
      lineStart: detail.lineStart ?? (detail.isSnippetDiff ? undefined : stats.firstNewLine),
      lineEnd: detail.lineEnd ?? (detail.isSnippetDiff ? undefined : stats.firstNewLineEnd),
    };
  }
  if (detail.kind === "create" && detail.content !== undefined) {
    const lines = countTextLines(detail.content);
    return { ...detail, additions: lines, deletions: 0 };
  }
  return detail;
}

function patchDetails(patch: string): FileDetail[] {
  if (patch.includes("*** Begin Patch")) {
    const lines = patch.split(/\r?\n/);
    const files: FileDetail[] = [];
    let current: { path: string; kind: Kind; lines: string[]; move?: string } | undefined;
    const flush = () => {
      if (!current) return;
      const content =
        current.kind === "create"
          ? current.lines.map((line) => (line.startsWith("+") ? line.slice(1) : line)).join("\n") + "\n"
          : undefined;
      const diff = current.kind === "edit" ? current.lines.join("\n") : undefined;
      files.push(
        enrichDiffMetrics({
          path: current.path,
          movedTo: current.move,
          kind: current.kind,
          ...(content !== undefined ? { content } : {}),
          ...(diff !== undefined ? { diff } : {}),
          note: current.move
            ? "移动到 " + current.move
            : current.kind === "delete"
              ? "补丁未包含删除前的正文。"
              : undefined,
        }),
      );
    };
    for (const line of lines) {
      const header = /^\*\*\* (Add|Delete|Update) File: (.+)$/.exec(line);
      if (header) {
        flush();
        current = {
          path: header[2]!,
          kind: header[1] === "Add" ? "create" : header[1] === "Delete" ? "delete" : "edit",
          lines: [],
        };
      } else if (line.startsWith("*** Move to: ") && current) {
        current.move = line.slice(13);
      } else if (line === "*** End Patch") {
        flush();
        current = undefined;
      } else if (current && line !== "*** End of File") {
        current.lines.push(line);
      }
    }
    flush();
    return files;
  }

  try {
    return parsePatch(patch).flatMap((file) => {
      const added = file.oldFileName === "/dev/null";
      const deleted = file.newFileName === "/dev/null";
      const rawTarget = deleted ? file.oldFileName : file.newFileName;
      if (!rawTarget) return [];
      const cleanOld = file.oldFileName?.replace(/^[ab]\//, "");
      const cleanNew = file.newFileName?.replace(/^[ab]\//, "");
      const path = rawTarget.replace(/^[ab]\//, "");
      const content = added
        ? file.hunks
            .flatMap((hunk) => hunk.lines.filter((line) => line.startsWith("+")).map((line) => line.slice(1)))
            .join("\n") +
          (file.hunks.at(-1)?.lines.at(-1)?.startsWith("\\ No newline") ? "" : "\n")
        : undefined;
      const diff = added
        ? undefined
        : [
            "--- " + file.oldFileName,
            "+++ " + file.newFileName,
            ...file.hunks.flatMap((hunk) => [
              "@@ -" + hunk.oldStart + "," + hunk.oldLines + " +" + hunk.newStart + "," + hunk.newLines + " @@",
              ...hunk.lines,
            ]),
          ].join("\n");
      const renamed = !added && !deleted && cleanOld && cleanNew && cleanOld !== cleanNew;
      return [
        enrichDiffMetrics({
          path: renamed ? cleanOld : path,
          movedTo: renamed ? cleanNew : undefined,
          kind: added ? "create" : deleted ? "delete" : "edit",
          content,
          diff,
          note: renamed ? "原路径：" + file.oldFileName : undefined,
        }),
      ];
    });
  } catch {
    return [];
  }
}

interface ReadRangeInfo {
  range: string;
  rangeShort?: string;
  lineStart?: number;
  lineEnd?: number;
}

function readRange(input: Record<string, unknown>): ReadRangeInfo {
  const offset =
    asNumber(input.offset) ??
    asNumber(input.start_line) ??
    asNumber(input.startLine) ??
    asNumber(input.lineStart) ??
    asNumber(input.StartLine);
  const limit = asNumber(input.limit);
  const end =
    asNumber(input.end_line) ??
    asNumber(input.endLine) ??
    asNumber(input.lineEnd) ??
    asNumber(input.EndLine);

  if (offset !== undefined && end !== undefined) {
    const start = Math.max(1, Math.floor(offset));
    const finish = Math.max(start, Math.floor(end));
    return {
      range: `第 ${offset}–${end} 行（工具参数）`,
      rangeShort: `L${offset}–${end}`,
      lineStart: start,
      lineEnd: finish,
    };
  }
  if (offset !== undefined && limit !== undefined) {
    const start = Math.max(1, Math.floor(offset));
    const finish = limit > 0 ? start + Math.floor(limit) - 1 : start;
    return {
      range: `起始行 ${offset}，请求 ${limit} 行（工具参数）`,
      rangeShort: limit > 0 ? `L${offset}–${offset + Math.floor(limit) - 1}` : `L${offset}+`,
      lineStart: start,
      lineEnd: finish,
    };
  }
  if (offset !== undefined) {
    const start = Math.max(1, Math.floor(offset));
    return {
      range: `起始行 ${offset}，结束位置未记录`,
      rangeShort: `L${offset}+`,
      lineStart: start,
    };
  }
  if (limit !== undefined) {
    return {
      range: `请求最多 ${limit} 行，起始位置未记录`,
      rangeShort: `≤${limit} 行`,
    };
  }
  return { range: "工具未记录行范围；不能据此判断读取了全文。" };
}

function textOutput(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  const content = asObject(value).content;
  return Array.isArray(content)
    ? content.flatMap((part) => asString(asObject(part).text) ?? []).join("\n")
    : undefined;
}

function extractReplacementDiffs(path: string, input: Record<string, unknown>): FileDetail[] {
  const rawList = Array.isArray(input.edits)
    ? input.edits
    : Array.isArray(input.chunks)
      ? input.chunks
      : Array.isArray(input.replacementChunks)
        ? input.replacementChunks
        : Array.isArray(input.ReplacementChunks)
          ? input.ReplacementChunks
          : [input];

  return rawList.map((replacement) => {
    const part = asObject(replacement);
    const before =
      asString(part.oldText) ??
      asString(part.old_string) ??
      asString(part.oldString) ??
      asString(part.old_str) ??
      asString(part.TargetContent);
    const after =
      asString(part.newText) ??
      asString(part.new_string) ??
      asString(part.newString) ??
      asString(part.new_str) ??
      asString(part.ReplacementContent);
    const lineStart = asNumber(part.StartLine) ?? asNumber(part.startLine) ?? asNumber(part.start_line);
    const lineEnd = asNumber(part.EndLine) ?? asNumber(part.endLine) ?? asNumber(part.end_line);
    const diff = before !== undefined && after !== undefined ? buildSnippetDiff(path, before, after) : undefined;
    return enrichDiffMetrics({
      path,
      kind: "edit",
      diff,
      isSnippetDiff: diff !== undefined,
      lineStart: lineStart !== undefined && lineStart > 0 ? Math.floor(lineStart) : undefined,
      lineEnd: lineEnd !== undefined && lineEnd > 0 ? Math.floor(lineEnd) : undefined,
      note: diff
        ? "替换片段差异，行号相对于片段。"
        : "未生成片段差异：缺少替换正文、片段过大或计算超时。",
    });
  });
}

function extractDetails(tool: ToolItem): FileDetail[] {
  const detail = tool.detail;

  if (detail.type === "read") {
    const info = readRange(asObject(detail));
    return [
      {
        path: detail.filePath,
        kind: "read",
        content: detail.content,
        ...info,
      },
    ];
  }

  if (detail.type === "write") {
    return [
      {
        path: detail.filePath,
        kind: "edit",
        content: detail.content,
        note: "写入未区分新增或覆盖，按修改记录；正文为提交内容。",
      },
    ];
  }

  if (detail.type === "edit") {
    const files = detail.unifiedDiff ? patchDetails(detail.unifiedDiff) : [];
    if (files.length) return files;
    const isSnippet = !detail.unifiedDiff;
    const diff =
      detail.unifiedDiff ??
      (detail.oldString !== undefined && detail.newString !== undefined
        ? buildSnippetDiff(detail.filePath, detail.oldString, detail.newString)
        : undefined);
    return [
      enrichDiffMetrics({
        path: detail.filePath,
        kind: "edit",
        diff,
        isSnippetDiff: isSnippet && diff !== undefined,
        note: detail.unifiedDiff
          ? undefined
          : diff
            ? "替换片段差异，行号相对于片段。"
            : "未生成片段差异：缺少替换正文、片段过大或计算超时。",
      }),
    ];
  }

  if (detail.type === "search") {
    if (detail.toolName === "web_search") return [];
    const searchLabel = detail.toolName === "glob" ? "查找" : "搜索";
    const summaryNote =
      detail.numMatches !== undefined
        ? `搜索匹配路径（共 ${detail.numMatches} 处命中），未记录确切查看范围。`
        : "搜索匹配路径，未记录确切查看范围。";
    return [...new Set(detail.filePaths ?? [])].map((path) => ({
      path,
      kind: "read",
      searchQuery: detail.query,
      range: `${searchLabel}：${detail.query}`,
      rangeShort: `${searchLabel}: ${detail.query.slice(0, 20)}`,
      note: summaryNote,
    }));
  }

  if (detail.type !== "unknown") return [];

  const name = tool.name.toLowerCase().split(/[./:]/).at(-1) ?? "";
  const input = asObject(detail.input);
  if (name === "apply_patch") {
    return patchDetails(asString(detail.input) ?? asString(input.patch) ?? asString(input.input) ?? "");
  }

  const path = pathOf(input);
  if (!path) return [];

  const content =
    asString(input.content) ??
    asString(input.text) ??
    asString(input.CodeContent) ??
    asString(input.file_text) ??
    asString(input.new_content);

  if (["read", "read_file", "view_file", "get_file"].includes(name)) {
    const info = readRange(input);
    return [{ path, kind: "read", content: textOutput(detail.output), ...info }];
  }
  if (["delete_file", "remove_file"].includes(name)) {
    return [{ path, kind: "delete", note: "工具未提供删除前的正文。" }];
  }
  if (name === "create_file") {
    return [enrichDiffMetrics({ path, kind: "create", content })];
  }
  if (["write", "write_file", "write_to_file"].includes(name)) {
    return [{ path, kind: "edit", content, note: "写入未区分新增或覆盖，按修改记录。" }];
  }
  if (
    [
      "edit",
      "edit_file",
      "multi_edit",
      "str_replace",
      "str_replace_editor",
      "replace_file_content",
      "multi_replace_file_content",
    ].includes(name)
  ) {
    return extractReplacementDiffs(path, input);
  }
  return [];
}

export function projectActivity(input: RecordEntry[]): Projection {
  const records = mergeRecords(input);
  const turns: Turn[] = [];
  const byId = new Map<string, Turn>();
  const activities: Activity[] = [];
  let current = "unassigned";
  let pendingSyntheticTurnId: string | null = null;

  const ensureTurn = (id: string, title: string) => {
    if (!byId.has(id)) {
      const turn: Turn = { id, number: turns.length + 1, title };
      turns.push(turn);
      byId.set(id, turn);
    } else if (title !== "未提供用户消息") {
      byId.get(id)!.title = title;
    }
  };

  const rebindSyntheticTurn = (realTurnId: string) => {
    if (!pendingSyntheticTurnId || pendingSyntheticTurnId === realTurnId || byId.has(realTurnId)) {
      return;
    }
    const pendingTurn = byId.get(pendingSyntheticTurnId);
    if (!pendingTurn) return;
    byId.delete(pendingSyntheticTurnId);
    pendingTurn.id = realTurnId;
    byId.set(realTurnId, pendingTurn);
    for (const act of activities) {
      if (act.turnId === pendingSyntheticTurnId) act.turnId = realTurnId;
    }
    if (current === pendingSyntheticTurnId) current = realTurnId;
    pendingSyntheticTurnId = null;
  };

  for (const entry of records) {
    const item = entry.item;
    if (item.type === "user_message") {
      const explicitTurnId = entry.turnId ?? undefined;
      current = explicitTurnId ?? item.messageId ?? item.clientMessageId ?? "user:" + entry.seq;
      pendingSyntheticTurnId = explicitTurnId ? null : current;
      ensureTurn(current, item.text.replace(/\s+/g, " ").trim().slice(0, 100) || "（空消息）");
    } else if (item.type === "tool_call") {
      if (entry.turnId && pendingSyntheticTurnId) {
        rebindSyntheticTurn(entry.turnId);
      }
      const turnId = entry.turnId ?? current;
      const validFiles = extractDetails(item).filter(
        (file) => file.path && !/^(?:https?|data):/i.test(file.path),
      );
      if (!validFiles.length) continue;
      ensureTurn(turnId, turnId === "unassigned" ? "未归属轮次" : "未提供用户消息");
      const errorMessage = item.status === "failed" ? extractErrorMessage(item.error) : undefined;
      validFiles.forEach((file, index) => {
        activities.push({
          ...file,
          id: item.callId + ":" + index,
          callId: item.callId,
          tool: item.name,
          status: item.status,
          turnId,
          seq: entry.seq,
          timestamp: entry.timestamp,
          ...(errorMessage ? { errorMessage } : {}),
        });
      });
    }
  }

  return { turns, activities };
}

export function matchesSearchQuery(
  activity: Activity,
  query: string,
  workspaceDir?: string | null,
): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const display = resolveDisplayPath(activity.path, workspaceDir).display;
  const kindLabel = kinds.find((item) => item.value === activity.kind)?.label ?? "";
  const haystack = [
    activity.path,
    display,
    activity.movedTo ?? "",
    activity.tool,
    activity.searchQuery ?? "",
    kindLabel,
  ]
    .join(" ")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function selectActivities(
  projection: Projection,
  turnId: string | null,
  filter: Kind[],
  sort: SortKey,
  descending: boolean,
  includeUnsuccessful: boolean,
  query = "",
  workspaceDir?: string | null,
): Activity[] {
  const rank = (kind: Kind) => kinds.findIndex((item) => item.value === kind);
  return projection.activities
    .filter(
      (item) =>
        (turnId === null || item.turnId === turnId) &&
        filter.includes(item.kind) &&
        (includeUnsuccessful || item.status === "completed") &&
        matchesSearchQuery(item, query, workspaceDir),
    )
    .sort((a, b) => {
      const primary =
        sort === "kind"
          ? rank(a.kind) - rank(b.kind)
          : sort === "path"
            ? resolveDisplayPath(a.path, workspaceDir).display.localeCompare(
                resolveDisplayPath(b.path, workspaceDir).display,
              )
            : a.seq - b.seq;
      return (primary || a.seq - b.seq || a.id.localeCompare(b.id)) * (descending ? -1 : 1);
    });
}

function choosePrimaryKind(activities: Activity[], counts: KindCounts): Kind {
  const writes = activities.filter((item) => item.kind !== "read");
  if (!writes.length) return "read";
  const lastWrite = writes.reduce((latest, item) => (item.seq >= latest.seq ? item : latest), writes[0]!);
  if (lastWrite.kind === "delete") return "delete";
  if (counts.create > 0) return "create";
  return "edit";
}

export function groupActivitiesByFile(
  activities: Activity[],
  workspaceDir: string | null | undefined,
  sort: SortKey,
  descending: boolean,
): FileGroup[] {
  const map = new Map<string, { displayPath: DisplayPath; items: Activity[] }>();

  for (const item of activities) {
    const displayPath = resolveDisplayPath(item.path, workspaceDir);
    const key = displayPath.relativePath ?? displayPath.full;
    const existing = map.get(key);
    if (existing) {
      existing.items.push(item);
    } else {
      map.set(key, { displayPath, items: [item] });
    }
  }

  const rank = (kind: Kind) => kinds.findIndex((item) => item.value === kind);

  const groups: FileGroup[] = [...map.entries()].map(([key, { displayPath, items }]) => {
    const chronological = [...items].sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id));
    const counts: KindCounts = { create: 0, delete: 0, edit: 0, read: 0 };
    let additions = 0;
    let deletions = 0;
    let hasIncomplete = false;
    let hasFailed = false;
    let hasRunning = false;
    let lineStart: number | undefined;
    let lineEnd: number | undefined;
    let movedTo: string | undefined;

    for (const item of chronological) {
      counts[item.kind]++;
      additions += item.additions ?? 0;
      deletions += item.deletions ?? 0;
      if (item.status !== "completed") hasIncomplete = true;
      if (item.status === "failed") hasFailed = true;
      if (item.status === "running") hasRunning = true;
      if (item.movedTo) movedTo = item.movedTo;
      if (item.lineStart !== undefined) {
        lineStart = item.lineStart;
        lineEnd = item.lineEnd;
      }
    }

    const first = chronological[0]!;
    const last = chronological[chronological.length - 1]!;

    return {
      key,
      path: last.path,
      displayPath,
      primaryKind: choosePrimaryKind(chronological, counts),
      counts,
      activities: descending ? [...chronological].reverse() : chronological,
      additions,
      deletions,
      hasIncomplete,
      hasFailed,
      hasRunning,
      firstSeq: first.seq,
      latestSeq: last.seq,
      latestTimestamp: last.timestamp ?? first.timestamp,
      lineStart,
      lineEnd,
      movedTo,
    };
  });

  return groups.sort((a, b) => {
    const primary =
      sort === "kind"
        ? rank(a.primaryKind) - rank(b.primaryKind)
        : sort === "path"
          ? a.displayPath.display.localeCompare(b.displayPath.display)
          : (descending ? a.latestSeq - b.latestSeq : a.firstSeq - b.firstSeq);
    return (primary || a.firstSeq - b.firstSeq || a.key.localeCompare(b.key)) * (descending ? -1 : 1);
  });
}

export interface TurnSummary {
  turn: Turn;
  total: number;
  counts: KindCounts;
}

export function summarizeTurns(projection: Projection, includeUnsuccessful: boolean): Map<string, TurnSummary> {
  const result = new Map<string, TurnSummary>();
  for (const turn of projection.turns) {
    result.set(turn.id, { turn, total: 0, counts: { create: 0, delete: 0, edit: 0, read: 0 } });
  }
  for (const activity of projection.activities) {
    if (!includeUnsuccessful && activity.status !== "completed") continue;
    const summary = result.get(activity.turnId);
    if (!summary) continue;
    summary.total++;
    summary.counts[activity.kind]++;
  }
  return result;
}

export function formatTurnSummarySuffix(summary: TurnSummary | undefined): string {
  if (!summary || summary.total === 0) return "无文件活动";
  const parts: string[] = [];
  for (const kind of kinds) {
    const value = summary.counts[kind.value];
    if (value > 0) parts.push(`${kind.shortLabel} ${value}`);
  }
  return parts.join(" · ");
}

export function findLatestActiveTurn(
  projection: Projection,
  includeUnsuccessful: boolean,
  excludeTurnId?: string,
): Turn | undefined {
  const summaries = summarizeTurns(projection, includeUnsuccessful);
  for (let i = projection.turns.length - 1; i >= 0; i--) {
    const turn = projection.turns[i]!;
    if (excludeTurnId && turn.id === excludeTurnId) continue;
    if ((summaries.get(turn.id)?.total ?? 0) > 0) return turn;
  }
  return undefined;
}
