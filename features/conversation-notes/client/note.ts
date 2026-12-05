import { MAX_NOTE_LENGTH, type Note, type NoteUpdate, type SaveInput, type SaveResult } from "../shared/contracts";
import { countTasks } from "../shared/snippet";

interface NoteTransport {
  read(): Promise<Note>;
  save(input: NoteUpdate): Promise<SaveResult>;
}

export type NoteStatus = "loading" | "load-error" | "ready" | "pending" | "saving" | "save-error" | "too-long" | "conflict";

export interface NoteSnapshot {
  status: NoteStatus;
  markdown: string;
  hasContent: boolean;
  hasDraft: boolean;
  conflict: Note | null;
  timestamps: { createdAt: number; updatedAt: number } | null;
  pinned: boolean;
  todoTotal: number;
  todoDone: number;
}

export interface PresencePatch {
  hasContent: boolean;
  todoTotal?: number;
  todoDone?: number;
  pinned?: boolean;
}

export interface RemoteUpdate {
  revision: string | null;
  hasContent: boolean;
  todoTotal?: number;
  todoDone?: number;
  pinned?: boolean;
  timestamps?: { createdAt: number; updatedAt: number } | null;
}

export function createSessionNote(sessionId: string, transport: {
  read(sessionId: string): Promise<Note>;
  save(input: SaveInput): Promise<SaveResult>;
}, delay?: number) {
  return createNote({ read: () => transport.read(sessionId), save: (input) => transport.save({ ...input, sessionId }) }, delay);
}

export function createNote(transport: NoteTransport, delay = 600) {
  const listeners = new Set<() => void>();
  let snapshot: NoteSnapshot = {
    status: "loading",
    markdown: "",
    hasContent: false,
    hasDraft: false,
    conflict: null,
    timestamps: null,
    pinned: false,
    todoTotal: 0,
    todoDone: 0,
  };
  let base: Note | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<void> | undefined;
  let saveUnconfirmed = false;
  let loadGeneration = 0;
  let loaded = false;
  let mounts = 0;
  let disposed = false;

  function publish(patch: Partial<NoteSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  }

  function receive(note: Note) {
    base = note;
    loaded = true;
    saveUnconfirmed = false;
    const tasks = countTasks(note.markdown);
    publish({
      status: "ready",
      markdown: note.markdown,
      hasContent: !!note.markdown.trim(),
      hasDraft: false,
      conflict: null,
      timestamps: note.timestamps ?? snapshot.timestamps,
      pinned: note.pinned ?? snapshot.pinned,
      todoTotal: tasks.todoTotal,
      todoDone: tasks.todoDone,
    });
  }

  async function load(silent = false) {
    if (disposed || !mounts || snapshot.hasDraft || saving) return;
    const generation = ++loadGeneration;
    if (!silent) publish({ status: "loading" });
    try {
      const note = await transport.read();
      if (!disposed && mounts && generation === loadGeneration && !snapshot.hasDraft && !saving) receive(note);
    } catch {
      if (!disposed && mounts && generation === loadGeneration && !silent) publish({ status: "load-error" });
    }
  }

  function stopTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function schedule() {
    stopTimer();
    timer = setTimeout(() => { timer = undefined; void flush(); }, delay);
  }

  function edit(markdown: string) {
    if (disposed || !base || snapshot.status === "loading" || snapshot.status === "load-error" || markdown === snapshot.markdown) return;
    const hasDraft = !!snapshot.conflict || !!saving || saveUnconfirmed || markdown !== base.markdown;
    const tasks = countTasks(markdown);
    stopTimer();
    if (!hasDraft) {
      publish({ markdown, hasDraft, status: "ready", conflict: null, todoTotal: tasks.todoTotal, todoDone: tasks.todoDone });
      return;
    }
    let status: NoteStatus;
    if (snapshot.conflict) status = "conflict";
    else if (markdown.length > MAX_NOTE_LENGTH) status = "too-long";
    else if (saving) status = "saving";
    else if (snapshot.status === "save-error") status = "save-error";
    else { status = "pending"; schedule(); }
    publish({ markdown, hasDraft, status, todoTotal: tasks.todoTotal, todoDone: tasks.todoDone });
  }

  async function flush(expected?: Note) {
    stopTimer();
    if (disposed || !base || !snapshot.hasDraft || (snapshot.conflict && !expected)) return;
    if (saving) return saving;
    const { markdown } = snapshot;
    if (markdown.length > MAX_NOTE_LENGTH) {
      publish({ status: "too-long" });
      return;
    }
    const expectedRevision = (expected ?? base).revision;
    const job = Promise.resolve().then(async () => {
      let result: SaveResult;
      try { result = await transport.save({ expectedRevision, markdown }); }
      catch {
        saving = undefined;
        // The host may have committed before the connection failed.
        saveUnconfirmed = true;
        if (!disposed) publish({ status: "save-error" });
        return;
      }
      saving = undefined;
      saveUnconfirmed = false;
      if (disposed) return;
      if (result.status === "conflict") {
        publish({ status: "conflict", conflict: result.note });
        return;
      }
      base = result.note;
      loaded = true;
      const current = snapshot.markdown;
      const hasDraft = current !== base.markdown;
      const status: NoteStatus = !hasDraft ? "ready" : current.length > MAX_NOTE_LENGTH ? "too-long" : "pending";
      const tasks = countTasks(current);
      publish({
        status,
        hasContent: !!base.markdown.trim(),
        hasDraft,
        conflict: null,
        timestamps: result.timestamps ?? result.note.timestamps ?? snapshot.timestamps,
        pinned: result.pinned ?? result.note.pinned ?? (!!base.markdown.trim() ? snapshot.pinned : false),
        todoTotal: tasks.todoTotal,
        todoDone: tasks.todoDone,
      });
      if (!saving && snapshot.status === "pending") {
        if (mounts) schedule();
        else void flush();
      }
    });
    saving = job;
    publish({ status: "saving" });
    return job;
  }

  return {
    get: () => snapshot,
    isOpen: () => mounts > 0,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setPresence(input: boolean | PresencePatch) {
      if (disposed || loaded) return;
      const patch = typeof input === "boolean" ? { hasContent: input } : input;
      const next: Partial<NoteSnapshot> = {};
      if (snapshot.hasContent !== patch.hasContent) next.hasContent = patch.hasContent;
      if (patch.todoTotal !== undefined && snapshot.todoTotal !== patch.todoTotal) next.todoTotal = patch.todoTotal;
      if (patch.todoDone !== undefined && snapshot.todoDone !== patch.todoDone) next.todoDone = patch.todoDone;
      if (patch.pinned !== undefined && snapshot.pinned !== patch.pinned) next.pinned = patch.pinned;
      if (Object.keys(next).length > 0) publish(next);
    },
    setPinned(pinned: boolean) {
      if (disposed || snapshot.pinned === pinned) return;
      if (base) base = { ...base, pinned };
      publish({ pinned });
    },
    applyRemoteUpdate(event: RemoteUpdate) {
      if (disposed) return;
      const nextPinned = event.pinned ?? snapshot.pinned;
      if (!loaded || mounts === 0) {
        if (!snapshot.hasDraft) {
          const patch: Partial<NoteSnapshot> = {
            hasContent: event.hasContent,
            pinned: nextPinned,
          };
          if (event.todoTotal !== undefined) patch.todoTotal = event.todoTotal;
          if (event.todoDone !== undefined) patch.todoDone = event.todoDone;
          if (event.timestamps !== undefined) patch.timestamps = event.timestamps;
          publish(patch);
        } else if (nextPinned !== snapshot.pinned) {
          publish({ pinned: nextPinned });
        }
        return;
      }
      if (nextPinned !== snapshot.pinned) {
        if (base) base = { ...base, pinned: nextPinned };
        publish({ pinned: nextPinned });
      }
      // If the note is open and clean, silently sync newer revisions from other clients/surfaces.
      if (base && event.revision !== base.revision && !snapshot.hasDraft && !saving && snapshot.status === "ready") {
        void load(true);
      }
    },
    mount() {
      if (disposed) return () => {};
      if (++mounts === 1) void load();
      let mounted = true;
      return () => {
        if (!mounted) return;
        mounted = false;
        if (--mounts !== 0) return;
        ++loadGeneration;
        if (snapshot.status === "pending" || snapshot.status === "saving") void flush();
      };
    },
    async loadAgain() { await load(); },
    edit,
    flush: () => flush(),
    keepServer() {
      if (snapshot.status !== "saving" && snapshot.conflict) {
        receive(snapshot.conflict);
        void load();
      }
    },
    useDraft() {
      if (snapshot.conflict) return flush(snapshot.conflict);
    },
    dispose() {
      disposed = true;
      stopTimer();
      listeners.clear();
    },
  };
}

export type SessionNote = ReturnType<typeof createSessionNote>;
