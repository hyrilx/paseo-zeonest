import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import * as rpc from "../shared/contracts";
import type { GitTargetScope } from "../shared/contracts";
import { activeGitService } from "./activation";
import { browseSystemDirectory, resolveDirectoryPath } from "./directory-store";
import { workspaceRoot } from "./git-exec";

const toError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

export async function resolveWorkspaceDir(
  paseo: PluginHandlerContext["paseo"],
  workspaceId: string,
  fallbackDirectory?: string,
) {
  const snapshot = await paseo.workspaces.ref(workspaceId).refresh();
  if (snapshot) {
    if (snapshot.id !== workspaceId || snapshot.archivingAt || !snapshot.workspaceDirectory) {
      throw new Error("当前宿主找不到可用的工作区");
    }
    return workspaceRoot(snapshot.workspaceDirectory);
  }
  if (fallbackDirectory) {
    return workspaceRoot(fallbackDirectory);
  }
  throw new Error("当前宿主找不到可用的工作区");
}

export async function resolveTargetDir(paseo: PluginHandlerContext["paseo"], scope: GitTargetScope): Promise<string> {
  if (scope.workspaceId) {
    return resolveWorkspaceDir(paseo, scope.workspaceId, scope.directory);
  }
  if (scope.directory) {
    return resolveDirectoryPath(scope.directory);
  }
  throw new Error("未指定目标工作区或目录");
}

export default function contribute(server: PluginServerContext) {
  let stopped = false;
  const activeSubscriptions = new Set<() => void>();

  function activeService() {
    if (stopped) throw new Error("Git 工作台已停止");
    const service = activeGitService();
    service.accept();
    return service;
  }

  async function access(paseo: PluginHandlerContext["paseo"], scope: GitTargetScope) {
    if (stopped) throw new Error("Git 工作台已停止");
    const service = activeGitService();
    const root = await resolveTargetDir(paseo, scope);
    if (stopped || activeGitService() !== service) throw new Error("Git 工作台已停止");
    service.accept();
    return { service, root };
  }

  // Directory management (Sidebar Screen)
  server.handle(rpc.directoryStateRpc, async (_input, { paseo }) => {
    const service = activeService();
    return service.directories.getState(paseo);
  });
  server.handle(rpc.selectDirectoryRpc, async ({ directory }) => {
    const service = activeService();
    return service.directories.selectDirectory(directory);
  });
  server.handle(rpc.browseDirectoryRpc, async ({ path, showHidden }) => {
    activeService();
    return browseSystemDirectory(path, showHidden);
  });

  // Queries
  server.handle(rpc.statusRpc, async ({ workspaceId, directory }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.status(root);
  });
  server.handle(rpc.branchesRpc, async ({ workspaceId, directory }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.branches(root);
  });
  server.handle(rpc.logRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.log(root, opts);
  });
  server.handle(rpc.diffRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.diff(root, opts);
  });
  server.handle(rpc.commitDetailRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.commitDetail(root, opts);
  });
  server.handle(rpc.compareRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.compare(root, opts);
  });
  server.handle(rpc.stashesRpc, async ({ workspaceId, directory }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.stashes(root);
  });
  server.handle(rpc.stashDetailRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.stashDetail(root, opts);
  });

  // Mutations
  server.handle(rpc.initRepoRpc, async ({ workspaceId, directory }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.initRepo(root);
  });
  server.handle(rpc.stageRpc, async ({ workspaceId, directory, paths }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.stage(root, paths);
  });
  server.handle(rpc.unstageRpc, async ({ workspaceId, directory, paths }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.unstage(root, paths);
  });
  server.handle(rpc.discardRpc, async ({ workspaceId, directory, paths, untracked, items }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.discard(root, paths, untracked, items);
  });
  server.handle(rpc.applyHunkRpc, async ({ workspaceId, directory, patch, mode }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.applyHunk(root, patch, mode);
  });
  server.handle(rpc.resolveConflictRpc, async ({ workspaceId, directory, path, strategy }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.resolveConflict(root, path, strategy);
  });
  server.handle(rpc.commitRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.commit(root, opts);
  });
  server.handle(rpc.fetchRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.fetch(root, opts);
  });
  server.handle(rpc.pullRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.pull(root, opts);
  });
  server.handle(rpc.pushRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.push(root, opts);
  });
  server.handle(rpc.checkoutRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.checkout(root, opts);
  });
  server.handle(rpc.createBranchRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.createBranch(root, opts);
  });
  server.handle(rpc.deleteBranchRpc, async ({ workspaceId, directory, name, force }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.deleteBranch(root, name, force);
  });
  server.handle(rpc.renameBranchRpc, async ({ workspaceId, directory, oldName, newName }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.renameBranch(root, oldName, newName);
  });
  server.handle(rpc.mergeRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.merge(root, opts);
  });
  server.handle(rpc.rebaseRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.rebase(root, opts);
  });
  server.handle(rpc.cherryPickRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.cherryPick(root, opts);
  });
  server.handle(rpc.revertCommitRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.revertCommit(root, opts);
  });
  server.handle(rpc.resetRpc, async ({ workspaceId, directory, ref, mode }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.reset(root, ref, mode);
  });
  server.handle(rpc.stashSaveRpc, async ({ workspaceId, directory, ...opts }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.stashSave(root, opts);
  });
  server.handle(rpc.stashActionRpc, async ({ workspaceId, directory, ref, action }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.stashAction(root, ref, action);
  });

  // Git Console
  server.handle(rpc.consoleLogRpc, async ({ workspaceId, directory }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.getConsoleLog(root);
  });
  server.handle(rpc.consoleClearRpc, async ({ workspaceId, directory }, { paseo }) => {
    const { service, root } = await access(paseo, { workspaceId, directory });
    return service.clearConsoleLog(root);
  });

  // Real-time repository watch subscription
  server.handle(rpc.watchRepoSub, async ({ workspaceId, directory }, context) => {
    if (stopped) throw new Error("Git 工作台已停止");
    if (context.signal.aborted) return;
    const { service, root } = await access(context.paseo, { workspaceId, directory });
    if (context.signal.aborted) return;

    let closed = false;
    let pushing = false;
    let pending: { seq: number; reason: string } | undefined;
    let unsubscribe: (() => void) | undefined;
    let resolveDone!: (error?: Error) => void;
    const done = new Promise<Error | undefined>((resolve) => { resolveDone = resolve; });

    const onAbort = () => finish();
    const closeOnStop = () => finish(new Error("Git 工作台已停止"));
    const finish = (error?: Error) => {
      if (closed) return;
      closed = true;
      pending = undefined;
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
          while (!closed && !context.signal.aborted && pending !== undefined) {
            const next = pending;
            pending = undefined;
            await context.push({ kind: "changed", seq: next.seq, reason: next.reason });
          }
        } catch (error) {
          if (!closed && !context.signal.aborted) finish(toError(error));
        } finally {
          pushing = false;
          if (!closed && !context.signal.aborted && pending !== undefined) drain();
        }
      })();
    };

    unsubscribe = service.subscribe(root, (seq, reason) => {
      if (closed || context.signal.aborted) return;
      pending = { seq, reason };
      drain();
    });
    activeSubscriptions.add(closeOnStop);
    context.signal.addEventListener("abort", onAbort, { once: true });

    const error = await done;
    if (error) throw error;
  });

  return () => {
    stopped = true;
    for (const close of [...activeSubscriptions]) close();
    activeSubscriptions.clear();
  };
}
