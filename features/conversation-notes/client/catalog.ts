import type { PluginClientContext } from "@getpaseo/plugin/client";
import { noteSummaries, PRESENCE_BATCH_SIZE, searchNotes, type NoteSummary } from "../shared/contracts";
import { countTasks, noteSnippet } from "../shared/snippet";

type Client = Pick<PluginClientContext, "paseo" | "rpc">;

export interface NoteSource {
  id: string;
  workspaceId: string | null;
  title: string;
  location: string;
  archived: boolean;
  sessionCreatedAt: number | undefined;
  sessionUpdatedAt: number | undefined;
}

export interface Catalog {
  sources: Map<string, NoteSource>;
  notes: Map<string, NoteSummary>;
  unreadable: Set<string>;
  since: number;
}

export interface NoteActivity {
  version: number;
  drafts: ReadonlyMap<string, string>;
  saved: ReadonlyMap<string, { version: number; note: NoteSummary | null }>;
}

export type CatalogRow = NoteSource & {
  snippet: string;
  noteCreatedAt: number | undefined;
  noteUpdatedAt: number | undefined;
  pinned: boolean;
  todoTotal: number;
  todoDone: number;
  charCount: number;
  draft: boolean;
  unreadable: boolean;
};

export type NoteFilter = "all" | "active" | "todo" | "archived";

export const sortOptions = [
  { key: "noteUpdatedAt", label: "笔记更新时间" },
  { key: "noteCreatedAt", label: "笔记创建时间" },
  { key: "sessionUpdatedAt", label: "对话更新时间" },
  { key: "sessionCreatedAt", label: "对话创建时间" },
  { key: "name", label: "名称" },
] as const;

export type NoteSort = { key: typeof sortOptions[number]["key"]; direction: "asc" | "desc" };
export const defaultSort: NoteSort = { key: "noteUpdatedAt", direction: "desc" };

function parseDate(value: string | undefined) {
  const timestamp = value ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

export async function loadCatalog(client: Client, since: number, signal: AbortSignal): Promise<Catalog> {
  const sources = new Map<string, NoteSource>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  const sort = [{ key: "created_at", direction: "asc" }] as const;
  const check = () => { if (signal.aborted) throw new Error("笔记列表读取已取消"); };
  do {
    check();
    const { entries, pageInfo } = await client.paseo.agents.list({
      filter: { includeArchived: true, includeBackground: true },
      sort: [...sort],
      page: { limit: 200, cursor },
      signal,
    });
    check();
    for (const { agent, project } of entries) {
      if (!agent.id || agent.id.length > 256) continue;
      sources.set(agent.id, {
        id: agent.id,
        workspaceId: agent.workspaceId ?? null,
        title: agent.title?.trim() || `未命名会话 · ${agent.id.slice(0, 8)}`,
        location: project
          ? [project.projectName, project.workspaceName].filter(Boolean).join(" / ")
          : agent.cwd?.split(/[\\/]/).filter(Boolean).at(-1) ?? "",
        archived: !!agent.archivedAt,
        sessionCreatedAt: parseDate(agent.createdAt),
        sessionUpdatedAt: parseDate(agent.updatedAt),
      });
    }
    if (!pageInfo.hasMore) break;
    const next = pageInfo.nextCursor;
    if (!next || cursors.has(next)) throw new Error("会话目录分页无效");
    cursors.add(next);
    cursor = next;
  } while (cursor);

  const notes = new Map<string, NoteSummary>();
  const unreadable = new Set<string>();
  const ids = [...sources.keys()];
  for (let index = 0; index < ids.length; index += PRESENCE_BATCH_SIZE) {
    check();
    const { notes: batch, unreadable: failed } = await client.rpc(noteSummaries, {
      sessionIds: ids.slice(index, index + PRESENCE_BATCH_SIZE),
    });
    check();
    for (const note of batch) notes.set(note.sessionId, note);
    for (const id of failed) unreadable.add(id);
  }
  return { sources, notes, unreadable, since };
}

export async function searchCatalogNotes(
  client: Pick<PluginClientContext, "rpc">,
  sessionIds: readonly string[],
  query: string,
  signal: AbortSignal,
): Promise<Map<string, string>> {
  const matches = new Map<string, string>();
  const trimmed = query.trim();
  if (!trimmed || !sessionIds.length) return matches;
  const check = () => { if (signal.aborted) throw new Error("笔记搜索已取消"); };
  for (let index = 0; index < sessionIds.length; index += PRESENCE_BATCH_SIZE) {
    check();
    const result = await client.rpc(searchNotes, {
      sessionIds: sessionIds.slice(index, index + PRESENCE_BATCH_SIZE),
      query: trimmed,
    });
    check();
    for (const item of result.matches) {
      matches.set(item.sessionId, item.excerpt);
    }
  }
  return matches;
}

export function catalogRows(catalog: Catalog, activity: NoteActivity, sort: NoteSort = defaultSort, anchor?: CatalogRow): CatalogRow[] {
  const rows: CatalogRow[] = [];
  for (const source of catalog.sources.values()) {
    const saved = activity.saved.get(source.id);
    const recent = saved && saved.version > catalog.since ? saved : undefined;
    const note = recent ? recent.note : catalog.notes.get(source.id);
    const draft = activity.drafts.get(source.id);
    const unreadable = !recent && catalog.unreadable.has(source.id);
    if (!note && draft === undefined && !unreadable) continue;
    const draftTasks = draft === undefined ? null : countTasks(draft);
    rows.push({
      ...source,
      snippet: draft === undefined ? note?.snippet ?? "" : noteSnippet(draft),
      noteCreatedAt: note?.createdAt,
      noteUpdatedAt: note?.updatedAt,
      pinned: note?.pinned ?? false,
      todoTotal: draftTasks ? draftTasks.todoTotal : note?.todoTotal ?? 0,
      todoDone: draftTasks ? draftTasks.todoDone : note?.todoDone ?? 0,
      charCount: draft === undefined ? note?.charCount ?? 0 : draft.length,
      draft: draft !== undefined,
      unreadable,
    });
  }
  // Keeping the currently selected session in the list prevents jarring unmounts while clearing or starting a note.
  if (anchor && !rows.some(({ id }) => id === anchor.id)) {
    rows.push({
      ...anchor,
      snippet: "",
      pinned: false,
      todoTotal: 0,
      todoDone: 0,
      charCount: 0,
      draft: false,
      unreadable: false,
    });
  }
  const { key, direction } = sort;
  const sign = direction === "asc" ? 1 : -1;
  const compareName = (left: CatalogRow, right: CatalogRow) => left.title.localeCompare(right.title, "zh-CN", { numeric: true });
  return rows.sort((aRow, bRow) => {
    const left = aRow.id === anchor?.id ? anchor : aRow;
    const right = bRow.id === anchor?.id ? anchor : bRow;
    if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
    let order: number;
    if (key === "name") order = sign * compareName(left, right);
    else {
      const a = left[key], b = right[key];
      if (a === undefined && b !== undefined) return 1;
      if (b === undefined && a !== undefined) return -1;
      order = a === undefined || b === undefined ? 0 : sign * (a - b);
    }
    return order || compareName(left, right) || left.id.localeCompare(right.id);
  });
}

export function filterCatalogRows(
  rows: readonly CatalogRow[],
  filter: NoteFilter,
  query: string,
  fullTextMatches?: ReadonlyMap<string, string>,
  keepSelectedId?: string,
): CatalogRow[] {
  const needle = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (row.id === keepSelectedId) return true;
    if (filter === "active" && row.archived) return false;
    if (filter === "archived" && !row.archived) return false;
    if (filter === "todo" && (row.todoTotal === 0 || row.todoDone >= row.todoTotal)) return false;
    if (!needle) return true;
    if (`${row.title}\n${row.location}\n${row.snippet}`.toLowerCase().includes(needle)) return true;
    return fullTextMatches?.has(row.id) ?? false;
  });
}
