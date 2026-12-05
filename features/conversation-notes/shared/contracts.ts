import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const MAX_NOTE_LENGTH = 65_536;
export const PRESENCE_BATCH_SIZE = 64;
export const MAX_SNIPPET_LENGTH = 160;
export const MAX_SEARCH_QUERY_LENGTH = 200;

const sessionId = z.string().min(1).max(256);
const revision = z.uuid().nullable();
const markdown = z.string().max(MAX_NOTE_LENGTH);
const timestamp = z.number().finite();

export const noteTimestamps = z.object({ createdAt: timestamp, updatedAt: timestamp });
export const taskStats = z.object({ todoTotal: z.number().int().min(0), todoDone: z.number().int().min(0) });

export const noteSchema = z.object({
  revision,
  markdown,
  timestamps: noteTimestamps.optional(),
  pinned: z.boolean().optional(),
});
export type Note = z.infer<typeof noteSchema>;

const noteUpdate = z.object({ expectedRevision: revision, markdown });
const saveResult = z.object({
  status: z.enum(["saved", "conflict"]),
  note: noteSchema,
  timestamps: noteTimestamps.optional(),
  pinned: z.boolean().optional(),
});

export const readNote = defineRpc({
  name: "zeonest.conversation-notes.read",
  input: z.object({ sessionId }),
  output: noteSchema,
});

export const saveNote = defineRpc({
  name: "zeonest.conversation-notes.save",
  input: noteUpdate.extend({ sessionId }),
  output: saveResult,
});

export const readGlobalNote = defineRpc({
  name: "zeonest.conversation-notes.global-read",
  input: z.object({}),
  output: noteSchema,
});

export const saveGlobalNote = defineRpc({
  name: "zeonest.conversation-notes.global-save",
  input: noteUpdate,
  output: saveResult,
});

const summary = noteTimestamps.extend(taskStats.shape).extend({
  sessionId,
  snippet: z.string().max(MAX_SNIPPET_LENGTH),
  pinned: z.boolean(),
  charCount: z.number().int().min(0),
});

export const noteSummaries = defineRpc({
  name: "zeonest.conversation-notes.summaries",
  input: z.object({ sessionIds: z.array(sessionId).max(PRESENCE_BATCH_SIZE) }),
  output: z.object({
    notes: z.array(summary).max(PRESENCE_BATCH_SIZE),
    unreadable: z.array(sessionId).max(PRESENCE_BATCH_SIZE),
  }),
});

const presenceItem = taskStats.extend({ sessionId, pinned: z.boolean() });
export const notePresence = defineRpc({
  name: "zeonest.conversation-notes.presence",
  input: z.object({ sessionIds: z.array(sessionId).max(PRESENCE_BATCH_SIZE) }),
  output: z.object({
    present: z.array(sessionId).max(PRESENCE_BATCH_SIZE),
    items: z.array(presenceItem).max(PRESENCE_BATCH_SIZE),
  }),
});

export const pinNote = defineRpc({
  name: "zeonest.conversation-notes.pin",
  input: z.object({ sessionId, pinned: z.boolean() }),
  output: z.object({
    sessionId,
    pinned: z.boolean(),
    summary: summary.nullable(),
  }),
});

const searchMatch = z.object({
  sessionId,
  excerpt: z.string().max(MAX_SNIPPET_LENGTH),
});
export const searchNotes = defineRpc({
  name: "zeonest.conversation-notes.search",
  input: z.object({
    sessionIds: z.array(sessionId).max(PRESENCE_BATCH_SIZE),
    query: z.string().trim().min(1).max(MAX_SEARCH_QUERY_LENGTH),
  }),
  output: z.object({
    matches: z.array(searchMatch).max(PRESENCE_BATCH_SIZE),
  }),
});

export const noteEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("global"),
    revision,
    hasContent: z.boolean(),
    snippet: z.string().max(MAX_SNIPPET_LENGTH),
    timestamps: noteTimestamps,
    todoTotal: z.number().int().min(0),
    todoDone: z.number().int().min(0),
    charCount: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("session"),
    sessionId,
    revision,
    hasContent: z.boolean(),
    summary: summary.nullable(),
  }),
]);

export const noteEvents = defineSubscription({
  name: "zeonest.conversation-notes.events",
  input: z.object({}),
  event: noteEventSchema,
});

export type NoteUpdate = z.input<typeof noteUpdate>;
export type NoteSummary = z.output<typeof summary>;
export type NotePresenceItem = z.output<typeof presenceItem>;
export type NoteSearchMatch = z.output<typeof searchMatch>;
export type NoteEvent = z.output<typeof noteEventSchema>;
export type SaveInput = z.input<typeof saveNote.input>;
export type SaveResult = z.output<typeof saveNote.output>;
