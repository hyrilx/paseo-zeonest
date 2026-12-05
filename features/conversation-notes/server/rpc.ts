import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  noteEvents,
  notePresence,
  noteSummaries,
  pinNote,
  readGlobalNote,
  readNote,
  saveGlobalNote,
  saveNote,
  searchNotes,
  type NoteEvent,
} from "../shared/contracts";
import { activeStore, onStoreStop } from "./index";

export default function contribute(server: PluginServerContext) {
  let stopped = false;
  const activeSubscriptions = new Set<(error?: Error) => void>();

  function access() {
    if (stopped) throw new Error("会话笔记已停止");
    const store = activeStore();
    function guard() {
      if (stopped || activeStore() !== store) throw new Error("会话笔记已停止");
    }
    return { store, guard };
  }

  server.handle(readNote, async ({ sessionId }) => {
    const { store, guard } = access();
    try { return await store.read(sessionId, guard); }
    catch { guard(); throw new Error("宿主无法读取会话笔记"); }
  });
  server.handle(saveNote, async (input) => {
    const { store, guard } = access();
    try { return await store.save(input, guard); }
    catch { guard(); throw new Error("宿主无法保存会话笔记"); }
  });
  server.handle(notePresence, async ({ sessionIds }) => {
    const { store, guard } = access();
    return await store.presence(sessionIds, guard);
  });
  server.handle(readGlobalNote, async () => {
    const { store, guard } = access();
    try { return await store.readGlobal(guard); }
    catch { guard(); throw new Error("宿主无法读取全局笔记"); }
  });
  server.handle(saveGlobalNote, async (input) => {
    const { store, guard } = access();
    try { return await store.saveGlobal(input, guard); }
    catch { guard(); throw new Error("宿主无法保存全局笔记"); }
  });
  server.handle(noteSummaries, async ({ sessionIds }) => {
    const { store, guard } = access();
    try { return await store.summaries(sessionIds, guard); }
    catch { guard(); throw new Error("宿主无法读取笔记列表"); }
  });
  server.handle(pinNote, async ({ sessionId, pinned }) => {
    const { store, guard } = access();
    try { return await store.pin(sessionId, pinned, guard); }
    catch { guard(); throw new Error("宿主无法更新笔记置顶状态"); }
  });
  server.handle(searchNotes, async ({ sessionIds, query }) => {
    const { store, guard } = access();
    try { return { matches: await store.search(sessionIds, query, guard) }; }
    catch { guard(); throw new Error("宿主无法搜索会话笔记"); }
  });

  server.handle(noteEvents, (_input, context) => {
    const { store, guard } = access();
    if (context.signal.aborted) return;
    return new Promise<void>((resolve, reject) => {
      let done = false;
      const queue: NoteEvent[] = [];
      let flushing = false;
      let unsubStore: (() => void) | undefined;
      let unsubStop: (() => void) | undefined;

      const onAbort = () => finish();

      function finish(error?: Error) {
        if (done) return;
        done = true;
        queue.length = 0;
        activeSubscriptions.delete(finish);
        context.signal.removeEventListener("abort", onAbort);
        try { unsubStore?.(); } catch {}
        try { unsubStop?.(); } catch {}
        unsubStore = undefined;
        unsubStop = undefined;
        if (error) reject(error);
        else resolve();
      }

      async function pump() {
        if (flushing || done || context.signal.aborted) return;
        flushing = true;
        try {
          while (!done && !context.signal.aborted && queue.length > 0) {
            guard();
            const next = queue.shift()!;
            await context.push(next);
          }
        } catch (error) {
          if (!done && !context.signal.aborted) {
            finish(error instanceof Error ? error : new Error(String(error)));
          }
        } finally {
          flushing = false;
        }
      }

      activeSubscriptions.add(finish);
      context.signal.addEventListener("abort", onAbort, { once: true });
      unsubStop = onStoreStop(() => finish(new Error("会话笔记已停止")));
      unsubStore = store.subscribe((event) => {
        if (done || context.signal.aborted) return;
        queue.push(event);
        void pump();
      });
    });
  });

  return () => {
    stopped = true;
    for (const stop of [...activeSubscriptions]) stop(new Error("会话笔记已停止"));
  };
}
