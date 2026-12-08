import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import * as rpc from "../shared/contracts";
import type { Run, RunEvent, WorkbenchScope } from "../shared/contracts";
import { activeWorkbench } from "./index";
import { browseSystemDirectory, resolveDirectoryPath } from "./directory-store";
import { digest, workspaceRoot } from "./paths";
import { ConfigurationFieldError } from "./options";
import type { Workspace } from "./workbench";

const toError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

export async function resolveWorkspace(paseo: PluginHandlerContext["paseo"], id: string): Promise<Workspace> {
  const snapshot = await paseo.workspaces.ref(id).refresh();
  if (!snapshot || snapshot.id !== id || snapshot.archivingAt || !snapshot.workspaceDirectory) throw new Error("当前宿主找不到可用的工作区");
  return { id, root: workspaceRoot(snapshot.workspaceDirectory), workspaceId: id };
}

export async function resolveTarget(paseo: PluginHandlerContext["paseo"], target: WorkbenchScope): Promise<Workspace> {
  if (target.directory) {
    const root = resolveDirectoryPath(target.directory);
    return { id: `dir:${digest(root)}`, root, directory: root };
  }
  if (target.workspaceId) {
    return resolveWorkspace(paseo, target.workspaceId);
  }
  throw new Error("未指定目标工作区或目录");
}

export default function contribute(server: PluginServerContext) {
  let stopped = false;
  const activeSubscriptions = new Set<() => void>();

  function activeStore() {
    if (stopped) throw new Error("构建工作台已停止");
    const store = activeWorkbench();
    store.accept();
    return store;
  }

  async function access(paseo: Parameters<typeof resolveWorkspace>[0], target: WorkbenchScope) {
    if (stopped) throw new Error("构建工作台已停止");
    const store = activeWorkbench();
    const workspace = await resolveTarget(paseo, target);
    if (stopped || activeWorkbench() !== store) throw new Error("构建工作台已停止");
    store.accept();
    return { store, workspace };
  }

  server.handle(rpc.directoryState, async (_input, { paseo }) => {
    const store = activeStore();
    return store.directories.getState(paseo);
  });
  server.handle(rpc.selectDirectory, async ({ directory }) => {
    const store = activeStore();
    return store.directories.selectDirectory(directory);
  });
  server.handle(rpc.browseDirectory, async ({ path, showHidden }) => {
    activeStore();
    return browseSystemDirectory(path, showHidden);
  });

  server.handle(rpc.discover, async ({ workspaceId, directory }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.discover(workspace);
  });
  server.handle(rpc.tools, async ({ workspaceId, directory, target }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.tools(workspace, target);
  });
  server.handle(rpc.selectTool, async ({ workspaceId, directory, target, tool }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.selectTool(workspace, target, tool);
  });
  server.handle(rpc.verify, async ({ workspaceId, directory, configuration }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.verify(workspace, configuration);
  });
  server.handle(rpc.preview, async ({ workspaceId, directory, configuration }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    try { return { kind: "ready" as const, ...store.preview(workspace, configuration) }; }
    catch (error) {
      if (error instanceof ConfigurationFieldError) return { kind: "invalid" as const, field: error.field, message: error.message };
      throw error;
    }
  });
  server.handle(rpc.save, async ({ workspaceId, directory, configuration }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.save(workspace, configuration);
  });
  server.handle(rpc.remove, async ({ workspaceId, directory, name }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.remove(workspace, name);
  });
  server.handle(rpc.start, async ({ workspaceId, directory, configuration, fingerprint }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.start(workspace, configuration, fingerprint);
  });
  server.handle(rpc.retry, async ({ workspaceId, directory, id, fingerprint, previewOnly }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.retry(workspace, id, fingerprint, previewOnly);
  });
  server.handle(rpc.stop, async ({ workspaceId, directory, id }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.stop(workspace, id);
  });
  server.handle(rpc.list, async ({ workspaceId, directory }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.list(workspace);
  });
  server.handle(rpc.detail, async ({ workspaceId, directory, id, cursor }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.detail(workspace, id, cursor);
  });
  server.handle(rpc.androidDevices, async ({ workspaceId, directory }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.androidDevices(workspace);
  });
  server.handle(rpc.androidLaunchEmulator, async ({ workspaceId, directory, avd }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.androidLaunchEmulator(workspace, avd);
  });
  server.handle(rpc.androidStopApp, async ({ workspaceId, directory, deviceSerial, applicationId }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.androidStopApp(workspace, deviceSerial, applicationId);
  });
  server.handle(rpc.artifactsList, async ({ workspaceId, directory }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.artifactsList(workspace);
  });
  server.handle(rpc.artifactUpdate, async ({ workspaceId, directory, id, pinned, note }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.artifactUpdate(workspace, id, { pinned, note });
  });
  server.handle(rpc.artifactDelete, async ({ workspaceId, directory, id }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.artifactDelete(workspace, id);
  });
  server.handle(rpc.artifactReveal, async ({ workspaceId, directory, id }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.artifactReveal(workspace, id);
  });
  server.handle(rpc.artifactInstall, async ({ workspaceId, directory, id, deviceSerial, launch }, { paseo }) => {
    const { store, workspace } = await access(paseo, { workspaceId, directory });
    return store.artifactInstall(workspace, id, deviceSerial, launch);
  });
  server.handle(rpc.watchRuns, async ({ workspaceId, directory }, context) => {
    if (stopped) throw new Error("构建工作台已停止");
    if (context.signal.aborted) return;
    const { store, workspace } = await access(context.paseo, { workspaceId, directory });
    if (context.signal.aborted) return;

    let closed = false;
    let pushing = true;
    let pendingRuns: Run[] | undefined;
    let unsubscribe: (() => void) | undefined;
    let resolveDone!: (error?: Error) => void;
    const done = new Promise<Error | undefined>((resolve) => { resolveDone = resolve; });

    const onAbort = () => finish();
    const closeOnStop = () => finish(new Error("构建工作台已停止"));
    const finish = (error?: Error) => {
      if (closed) return;
      closed = true;
      pendingRuns = undefined;
      activeSubscriptions.delete(closeOnStop);
      context.signal.removeEventListener("abort", onAbort);
      unsubscribe?.();
      resolveDone(error);
    };
    const drain = () => {
      if (pushing || closed || context.signal.aborted) return;
      pushing = true;
      void (async () => {
        try {
          while (!closed && !context.signal.aborted && pendingRuns !== undefined) {
            const runs = pendingRuns;
            pendingRuns = undefined;
            await context.push({ kind: "snapshot", runs });
          }
        } catch (error) {
          if (!closed && !context.signal.aborted) finish(toError(error));
        } finally {
          pushing = false;
          if (!closed && !context.signal.aborted && pendingRuns !== undefined) drain();
        }
      })();
    };

    const sub = store.subscribeRuns(
      workspace,
      (runs) => {
        if (closed || context.signal.aborted) return;
        pendingRuns = runs;
        drain();
      },
      () => {
        if (context.signal.aborted) finish();
        else finish(new Error("构建工作台已停止"));
      },
    );
    unsubscribe = sub.unsubscribe;
    activeSubscriptions.add(closeOnStop);
    context.signal.addEventListener("abort", onAbort, { once: true });

    try {
      await context.push({ kind: "snapshot", runs: sub.initial });
    } catch (error) {
      finish(context.signal.aborted ? undefined : toError(error));
    }
    pushing = false;
    if (!closed && !context.signal.aborted && pendingRuns !== undefined) drain();

    const error = await done;
    if (error) throw error;
  });
  server.handle(rpc.watchRun, async ({ workspaceId, directory, id }, context) => {
    if (stopped) throw new Error("构建工作台已停止");
    if (context.signal.aborted) return;
    const { store, workspace } = await access(context.paseo, { workspaceId, directory });
    if (context.signal.aborted) return;

    let closed = false;
    let pushing = true;
    let reachedTerminal = false;
    const queue: RunEvent[] = [];
    let unsubscribe: (() => void) | undefined;
    let resolveDone!: (error?: Error) => void;
    const done = new Promise<Error | undefined>((resolve) => { resolveDone = resolve; });

    const onAbort = () => finish();
    const closeOnStop = () => finish(new Error("构建工作台已停止"));
    const finish = (error?: Error) => {
      if (closed) return;
      closed = true;
      queue.length = 0;
      activeSubscriptions.delete(closeOnStop);
      context.signal.removeEventListener("abort", onAbort);
      unsubscribe?.();
      resolveDone(error);
    };
    const drain = () => {
      if (pushing || closed || context.signal.aborted) return;
      pushing = true;
      void (async () => {
        try {
          while (!closed && !context.signal.aborted && queue.length > 0) {
            const next = queue.shift()!;
            await context.push(next);
          }
        } catch (error) {
          if (!closed && !context.signal.aborted) finish(toError(error));
        } finally {
          pushing = false;
          if (!closed && !context.signal.aborted) {
            if (queue.length > 0) drain();
            else if (reachedTerminal) finish();
          }
        }
      })();
    };

    const sub = store.subscribeRun(
      workspace,
      id,
      (event) => {
        if (closed || context.signal.aborted) return;
        if (event.kind === "append") {
          const last = queue.at(-1);
          if (last?.kind === "append") {
            queue[queue.length - 1] = event.truncated
              ? event
              : {
                  kind: "append",
                  rows: [...last.rows, ...event.rows].slice(-2000),
                  cursor: event.cursor,
                  truncated: last.truncated || event.truncated,
                };
          } else {
            queue.push(event);
          }
        } else {
          queue.push(event);
          if (rpc.terminal(event.run)) {
            reachedTerminal = true;
            unsubscribe?.();
          }
        }
        drain();
      },
      () => {
        if (context.signal.aborted) finish();
        else finish(new Error("构建工作台已停止"));
      },
    );
    if (sub.terminal) {
      sub.unsubscribe();
      if (!context.signal.aborted) {
        await context.push({ kind: "snapshot", ...sub.initial });
      }
      return;
    }

    unsubscribe = sub.unsubscribe;
    activeSubscriptions.add(closeOnStop);
    context.signal.addEventListener("abort", onAbort, { once: true });

    try {
      await context.push({ kind: "snapshot", ...sub.initial });
    } catch (error) {
      finish(context.signal.aborted ? undefined : toError(error));
    }
    pushing = false;
    if (!closed && !context.signal.aborted) {
      if (queue.length > 0) drain();
      else if (reachedTerminal) finish();
    }

    const error = await done;
    if (error) throw error;
  });

  return () => {
    stopped = true;
    for (const close of [...activeSubscriptions]) close();
    activeSubscriptions.clear();
  };
}
