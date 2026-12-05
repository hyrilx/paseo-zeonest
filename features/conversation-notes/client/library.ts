import { settingsRpc } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import {
  noteEvents,
  pinNote,
  readGlobalNote,
  readNote,
  saveGlobalNote,
  saveNote,
  type NoteEvent,
  type NoteSummary,
  type SaveInput,
} from "../shared/contracts";
import { defaultPreferences, preferences, preferencesSchema } from "../shared/settings";
import { countTasks, noteSnippet } from "../shared/snippet";
import { loadCatalog, searchCatalogNotes, type NoteActivity } from "./catalog";
import { createNote, createSessionNote, type SessionNote } from "./note";

const readPreferences = settingsRpc(preferences.id).read;

type LibraryClient = Pick<PluginClientContext, "paseo" | "rpc"> & Partial<Pick<PluginClientContext, "subscribe">>;

export function createNoteLibrary(client: LibraryClient) {
  const notes = new Map<string, SessionNote>();
  const listeners = new Set<() => void>();
  let activity: NoteActivity = { version: 0, drafts: new Map(), saved: new Map() };
  let disposed = false;
  let stopEvents: (() => void) | undefined;

  function publish(next: NoteActivity) {
    if (disposed) return;
    activity = next;
    for (const listener of listeners) listener();
  }

  function recordSavedSummary(sessionId: string, summary: NoteSummary | null) {
    const version = activity.version + 1;
    const saved = new Map(activity.saved);
    saved.set(sessionId, { version, note: summary });
    publish({ ...activity, version, saved });
  }

  const globalNote = createNote({
    read: () => client.rpc(readGlobalNote, {}),
    save: (input) => client.rpc(saveGlobalNote, input),
  });

  const transport = {
    read: (sessionId: string) => client.rpc(readNote, { sessionId }),
    async save(input: SaveInput) {
      const result = await client.rpc(saveNote, input);
      if (result.status === "saved") {
        const { sessionId } = input;
        const { markdown } = result.note;
        const hasContent = Boolean(markdown.trim());
        if (!hasContent || result.timestamps) {
          const tasks = countTasks(markdown);
          const summary: NoteSummary | null = hasContent && result.timestamps
            ? {
                sessionId,
                snippet: noteSnippet(markdown),
                createdAt: result.timestamps.createdAt,
                updatedAt: result.timestamps.updatedAt,
                pinned: result.pinned ?? result.note.pinned ?? false,
                todoTotal: tasks.todoTotal,
                todoDone: tasks.todoDone,
                charCount: markdown.length,
              }
            : null;
          recordSavedSummary(sessionId, summary);
        }
      }
      return result;
    },
  };

  function handleEvent(event: NoteEvent) {
    if (disposed) return;
    if (event.kind === "global") {
      globalNote.applyRemoteUpdate({
        revision: event.revision,
        hasContent: event.hasContent,
        todoTotal: event.todoTotal,
        todoDone: event.todoDone,
        timestamps: event.timestamps,
      });
      return;
    }
    recordSavedSummary(event.sessionId, event.summary);
    const existing = notes.get(event.sessionId);
    if (existing) {
      existing.applyRemoteUpdate({
        revision: event.revision,
        hasContent: event.hasContent,
        todoTotal: event.summary?.todoTotal ?? 0,
        todoDone: event.summary?.todoDone ?? 0,
        pinned: event.summary?.pinned ?? false,
        timestamps: event.summary
          ? { createdAt: event.summary.createdAt, updatedAt: event.summary.updatedAt }
          : null,
      });
    }
  }

  if (typeof client.subscribe === "function") {
    try {
      const handle = client.subscribe(noteEvents, {}, handleEvent);
      stopEvents = () => {
        try { handle(); } catch {}
      };
    } catch {
      // Fall back gracefully if subscription is unavailable in a mock/older host.
    }
  }

  return {
    globalNote,
    find: (id: string) => notes.get(id),
    get(id: string) {
      const existing = notes.get(id);
      if (existing) return existing;
      const note = createSessionNote(id, transport);
      notes.set(id, note);
      note.subscribe(() => {
        const state = note.get();
        const draft = state.hasDraft ? state.markdown : undefined;
        if (activity.drafts.get(id) === draft) return;
        const drafts = new Map(activity.drafts);
        if (draft === undefined) drafts.delete(id);
        else drafts.set(id, draft);
        publish({ ...activity, drafts });
      });
      return note;
    },
    async pin(sessionId: string, pinned: boolean) {
      const result = await client.rpc(pinNote, { sessionId, pinned });
      if (disposed) return result;
      recordSavedSummary(sessionId, result.summary);
      notes.get(sessionId)?.setPinned(result.pinned);
      return result;
    },
    forgetIdle(id: string) {
      const note = notes.get(id);
      if (note && !note.isOpen() && !note.get().hasDraft) {
        note.dispose();
        notes.delete(id);
      }
    },
    getActivity: () => activity,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    loadCatalog: (signal: AbortSignal) => loadCatalog(client, activity.version, signal),
    searchNotes: (sessionIds: readonly string[], query: string, signal: AbortSignal) =>
      searchCatalogNotes(client, sessionIds, query, signal),
    async loadPreferences() {
      try {
        const result = await client.rpc(readPreferences, {});
        if (result.status === "ready") return preferencesSchema.parse(result.values);
      } catch {
        // Notes still work if preferences are temporarily unavailable.
      }
      return defaultPreferences;
    },
    dispose() {
      disposed = true;
      stopEvents?.();
      stopEvents = undefined;
      globalNote.dispose();
      for (const note of notes.values()) note.dispose();
      notes.clear();
      listeners.clear();
      activity = { version: 0, drafts: new Map(), saved: new Map() };
    },
  };
}

export type NoteLibrary = ReturnType<typeof createNoteLibrary>;
