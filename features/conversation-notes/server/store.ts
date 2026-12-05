import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import {
  MAX_NOTE_LENGTH,
  noteSchema,
  noteTimestamps,
  type Note,
  type NoteEvent,
  type NotePresenceItem,
  type NoteSearchMatch,
  type NoteSummary,
  type NoteUpdate,
  type SaveInput,
  type SaveResult,
} from "../shared/contracts";
import { countTasks, noteSnippet, searchExcerpt } from "../shared/snippet";
import { z } from "zod";

const MAX_RECORD_BYTES = MAX_NOTE_LENGTH * 6 + 512; // JSON escape sequences take up to six bytes per code unit.
const empty: Note = { revision: null, markdown: "" };
const diskRecordSchema = z.object({
  revision: z.uuid().nullable(),
  markdown: z.string().max(MAX_NOTE_LENGTH),
  createdAt: z.number().finite().optional(),
  updatedAt: z.number().finite().optional(),
  pinned: z.boolean().optional(),
});

interface RecordOnDisk {
  note: Note;
  timestamps: NonNullable<SaveResult["timestamps"]>;
  pinned: boolean;
}

// One Paseo daemon owns its home. Keep the queue across feature deactivation in this module.
const writes = new Map<string, Promise<unknown>>();
type Guard = () => void;

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export function noteDirectory() {
  // Match the daemon's PASEO_HOME resolution, including a literal ~/ in the environment.
  let home = process.env.PASEO_HOME ?? "~/.paseo";
  if (home === "~") home = homedir();
  else if (home.startsWith("~/")) home = join(homedir(), home.slice(2));
  return join(resolve(home), "zeonest", "conversation-notes");
}

function buildSummary(sessionId: string, record: RecordOnDisk): NoteSummary | null {
  const { markdown } = record.note;
  if (!markdown.trim()) return null;
  const tasks = countTasks(markdown);
  return {
    sessionId,
    snippet: noteSnippet(markdown),
    createdAt: record.timestamps.createdAt,
    updatedAt: record.timestamps.updatedAt,
    pinned: record.pinned,
    todoTotal: tasks.todoTotal,
    todoDone: tasks.todoDone,
    charCount: markdown.length,
  };
}

export class NoteStore {
  private readonly listeners = new Set<(event: NoteEvent) => void>();

  constructor(readonly directory = noteDirectory()) {}

  subscribe(listener: (event: NoteEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: NoteEvent) {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // One subscriber error must not disrupt other subscribers or completed writes.
      }
    }
  }

  private path(sessionId: string) {
    return join(this.directory, createHash("sha256").update(sessionId).digest("hex") + ".json");
  }

  private async verifyDirectory() {
    try {
      const directory = await lstat(this.directory);
      if (!directory.isDirectory()) throw new Error("会话笔记目录无效");
      return true;
    } catch (error) {
      if (missing(error)) return false;
      throw error;
    }
  }

  private async readRecord(path: string): Promise<RecordOnDisk | null> {
    let file;
    try {
      file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_RECORD_BYTES) throw new Error("会话笔记记录无效");
      const parsed = diskRecordSchema.parse(JSON.parse(await file.readFile("utf8")));
      if (parsed.revision === null) throw new Error("会话笔记缺少版本");
      // Previous versions kept neither date. Use the last recorded write until the next save stamps it.
      const timestamps = {
        createdAt: parsed.createdAt ?? stat.mtimeMs,
        updatedAt: parsed.updatedAt ?? stat.mtimeMs,
      };
      const pinned = parsed.pinned ?? false;
      const note = noteSchema.parse({
        revision: parsed.revision,
        markdown: parsed.markdown,
        timestamps,
        pinned,
      });
      return { note, timestamps, pinned };
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    } finally {
      await file?.close();
    }
  }

  private async record(path: string, guard: Guard): Promise<RecordOnDisk | null> {
    guard();
    const exists = await this.verifyDirectory();
    guard();
    const result = exists ? await this.readRecord(path) : null;
    guard();
    return result;
  }

  private async writeRecordAtomically(
    path: string,
    payload: { revision: string; markdown: string; createdAt: number; updatedAt: number; pinned?: boolean },
    guard: Guard,
  ) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (!(await this.verifyDirectory())) throw new Error("会话笔记目录不存在");
    guard();
    const temporary = join(this.directory, ".note-" + randomUUID());
    const file = await open(temporary, "wx", 0o600);
    try {
      try {
        await file.writeFile(JSON.stringify(payload));
        await file.sync();
      } finally {
        await file.close();
      }
      guard();
      await rename(temporary, path);
    } finally {
      await unlink(temporary).catch(() => {});
    }
    guard();
  }

  private enqueue<T>(path: string, work: () => Promise<T>): Promise<T> {
    const job = (writes.get(path) ?? Promise.resolve()).catch(() => {}).then(work);
    writes.set(path, job);
    const release = () => {
      if (writes.get(path) === job) writes.delete(path);
    };
    void job.then(release, release);
    return job;
  }

  async read(sessionId: string, guard: Guard): Promise<Note> {
    return (await this.record(this.path(sessionId), guard))?.note ?? empty;
  }

  async readGlobal(guard: Guard): Promise<Note> {
    return (await this.record(join(this.directory, "global.json"), guard))?.note ?? empty;
  }

  async summaries(sessionIds: readonly string[], guard: Guard) {
    guard();
    const notes: NoteSummary[] = [];
    const unreadable: string[] = [];
    if (await this.verifyDirectory()) {
      const entries = await Promise.all([...new Set(sessionIds)].map(async (sessionId) => {
        guard();
        try {
          const record = await this.readRecord(this.path(sessionId));
          return { sessionId, record } as const;
        } catch {
          return { sessionId, error: true } as const;
        }
      }));
      for (const entry of entries) {
        if ("error" in entry) {
          unreadable.push(entry.sessionId);
        } else if (entry.record) {
          const summary = buildSummary(entry.sessionId, entry.record);
          if (summary) notes.push(summary);
        }
      }
    }
    guard();
    return { notes, unreadable };
  }

  async presence(sessionIds: readonly string[], guard: Guard): Promise<{ present: string[]; items: NotePresenceItem[] }> {
    guard();
    const present: string[] = [];
    const items: NotePresenceItem[] = [];
    if (await this.verifyDirectory()) {
      const unique = [...new Set(sessionIds)];
      const records = await Promise.all(unique.map(async (id) => {
        try {
          const record = await this.record(this.path(id), guard);
          return record && record.note.markdown.trim() ? { id, record } : null;
        } catch {
          // One unreadable note must not hide other notes. Opening it reports the error.
          return null;
        }
      }));
      for (const entry of records) {
        if (!entry) continue;
        present.push(entry.id);
        const tasks = countTasks(entry.record.note.markdown);
        items.push({
          sessionId: entry.id,
          todoTotal: tasks.todoTotal,
          todoDone: tasks.todoDone,
          pinned: entry.record.pinned,
        });
      }
    }
    guard();
    return { present, items };
  }

  async search(sessionIds: readonly string[], query: string, guard: Guard): Promise<NoteSearchMatch[]> {
    guard();
    const trimmed = query.trim();
    if (!trimmed) return [];
    const matches: NoteSearchMatch[] = [];
    if (await this.verifyDirectory()) {
      const unique = [...new Set(sessionIds)];
      const results = await Promise.all(unique.map(async (sessionId) => {
        guard();
        try {
          const record = await this.readRecord(this.path(sessionId));
          if (!record?.note.markdown.trim()) return null;
          const excerpt = searchExcerpt(record.note.markdown, trimmed);
          return excerpt ? { sessionId, excerpt } : null;
        } catch {
          return null;
        }
      }));
      for (const item of results) {
        if (item) matches.push(item);
      }
    }
    guard();
    return matches;
  }

  pin(sessionId: string, pinned: boolean, guard: Guard): Promise<{ sessionId: string; pinned: boolean; summary: NoteSummary | null }> {
    guard();
    const path = this.path(sessionId);
    return this.enqueue(path, async () => {
      const record = await this.record(path, guard);
      if (!record || !record.note.markdown.trim() || !record.note.revision) {
        return { sessionId, pinned: false, summary: null };
      }
      if (record.pinned === pinned) {
        return { sessionId, pinned, summary: buildSummary(sessionId, record) };
      }
      const nextNote = noteSchema.parse({
        revision: record.note.revision,
        markdown: record.note.markdown,
        timestamps: record.timestamps,
        pinned,
      });
      await this.writeRecordAtomically(path, {
        revision: record.note.revision,
        markdown: record.note.markdown,
        createdAt: record.timestamps.createdAt,
        updatedAt: record.timestamps.updatedAt,
        pinned,
      }, guard);
      const nextRecord: RecordOnDisk = { note: nextNote, timestamps: record.timestamps, pinned };
      const summary = buildSummary(sessionId, nextRecord);
      this.emit({
        kind: "session",
        sessionId,
        revision: record.note.revision,
        hasContent: Boolean(summary),
        summary,
      });
      return { sessionId, pinned, summary };
    });
  }

  save(input: SaveInput, guard: Guard): Promise<SaveResult> {
    return this.saveNote(this.path(input.sessionId), input, guard, input.sessionId);
  }

  saveGlobal(input: NoteUpdate, guard: Guard): Promise<SaveResult> {
    return this.saveNote(join(this.directory, "global.json"), input, guard, null);
  }

  private saveNote(path: string, input: NoteUpdate, guard: Guard, sessionId: string | null): Promise<SaveResult> {
    guard();
    return this.enqueue(path, async (): Promise<SaveResult> => {
      const record = await this.record(path, guard);
      const current = record?.note ?? empty;
      if (current.markdown === input.markdown) {
        return { status: "saved", note: current, timestamps: record?.timestamps, pinned: record?.pinned ?? false };
      }
      if (current.revision !== input.expectedRevision) {
        return { status: "conflict", note: current };
      }
      const revision = randomUUID();
      const updatedAt = Math.max(Date.now(), record?.timestamps.updatedAt ?? 0);
      const timestamps = noteTimestamps.parse({ createdAt: record?.timestamps.createdAt ?? updatedAt, updatedAt });
      // Clearing a note resets pinned so an empty tombstone does not remain pinned if re-used later.
      const pinned = input.markdown.trim() ? (record?.pinned ?? false) : false;
      const note = noteSchema.parse({ revision, markdown: input.markdown, timestamps, pinned });
      await this.writeRecordAtomically(path, {
        revision,
        markdown: input.markdown,
        createdAt: timestamps.createdAt,
        updatedAt: timestamps.updatedAt,
        ...(pinned ? { pinned: true } : {}),
      }, guard);
      const savedRecord: RecordOnDisk = { note, timestamps, pinned };
      if (sessionId === null) {
        const tasks = countTasks(input.markdown);
        this.emit({
          kind: "global",
          revision,
          hasContent: Boolean(input.markdown.trim()),
          snippet: noteSnippet(input.markdown),
          timestamps,
          todoTotal: tasks.todoTotal,
          todoDone: tasks.todoDone,
          charCount: input.markdown.length,
        });
      } else {
        const summary = buildSummary(sessionId, savedRecord);
        this.emit({
          kind: "session",
          sessionId,
          revision,
          hasContent: Boolean(summary),
          summary,
        });
      }
      return { status: "saved", note, timestamps, pinned };
    });
  }
}
