import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import * as rpc from "../shared/contracts";
import contributeIndex from "../server/index";
import contributeRpc, { resolveTargetDir } from "../server/rpc";
import { browseSystemDirectory, DirectoryStore, listProjectDirectories, resolveDirectoryPath } from "../server/directory-store";

function makeTempDir(prefix: string) {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

test("git-workbench DirectoryStore persists lastDirectory, detects Git markers, and browses system paths", async (t) => {
  const root = makeTempDir("gw-dir-");
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const dataDir = join(root, "data");
  const gitRepo = join(root, "my-repo");
  const nonGitDir = join(root, "notes");
  const hiddenDir = join(root, ".secret");
  mkdirSync(gitRepo, { recursive: true });
  mkdirSync(nonGitDir, { recursive: true });
  mkdirSync(hiddenDir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: gitRepo, stdio: "ignore" });

  const fakePaseo = {
    projects: {
      async list() {
        return {
          projects: [
            { projectId: "p1", projectDisplayName: "My Repo", projectRootPath: gitRepo, projectKind: "git" },
          ],
        };
      },
    },
    workspaces: {
      async list() {
        return { entries: [], pageInfo: { hasMore: false } };
      },
    },
  } as unknown as PluginHandlerContext["paseo"];

  assert.equal(resolveDirectoryPath(gitRepo), gitRepo);
  assert.throws(() => resolveDirectoryPath("not/absolute"), /绝对路径/u);

  const browsed = browseSystemDirectory(root, false);
  const repoEntry = browsed.entries.find((e) => e.name === "my-repo");
  const notesEntry = browsed.entries.find((e) => e.name === "notes");
  assert.equal(repoEntry?.isGitRepo, true);
  assert.equal(notesEntry?.isGitRepo, false);
  assert.ok(!browsed.entries.some((e) => e.name === ".secret"));

  const projects = await listProjectDirectories(fakePaseo);
  assert.equal(projects.length, 1);
  assert.equal(projects[0]?.isGitRepo, true);

  const store1 = new DirectoryStore(dataDir);
  store1.selectDirectory(gitRepo);

  const store2 = new DirectoryStore(dataDir);
  const state = await store2.getState(fakePaseo);
  assert.equal(state.lastDirectory, gitRepo);
  assert.equal(state.lastDirectoryValid, true);
  assert.equal(state.recentDirectories[0]?.isGitRepo, true);
});

test("git-workbench DirectoryStore handles Paseo 0.22.1 projectless workspaces and empty directories within RPC output schema", async (t) => {
  const root = makeTempDir("gw-projectless-");
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const standaloneDir = join(root, "standalone-ws");
  mkdirSync(standaloneDir, { recursive: true });

  const fakePaseo = {
    projects: {
      async list() {
        return { projects: [] };
      },
    },
    workspaces: {
      async list() {
        return {
          entries: [
            {
              id: "ws-standalone",
              projectId: null,
              projectDisplayName: null,
              projectRootPath: null,
              workspaceDirectory: standaloneDir,
              projectKind: null,
              workspaceKind: "directory",
              name: "standalone",
              title: "Standalone Workspace",
            },
            {
              id: "ws-empty",
              projectId: null,
              projectDisplayName: null,
              projectRootPath: null,
              workspaceDirectory: "",
              projectKind: null,
              workspaceKind: "directory",
              name: "empty-ws",
              title: null,
            },
          ],
          pageInfo: { hasMore: false },
        };
      },
    },
  } as unknown as PluginHandlerContext["paseo"];

  const listed = await listProjectDirectories(fakePaseo);
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.path, standaloneDir);
  assert.equal(listed[0]?.workspaceId, "ws-standalone");
  assert.equal(listed[0]?.kind, "workspace");
  assert.equal(listed[0]?.projectKind, undefined);
  assert.equal(listed[0]?.projectName, undefined);

  const store = new DirectoryStore(join(root, "data"));
  const state = await store.getState(fakePaseo);
  const parsed = rpc.directoryStateRpc.output.parse(state);
  assert.equal(parsed.projects.length, 1);
  assert.equal(parsed.projects[0]?.workspaceId, "ws-standalone");
  assert.equal(parsed.projects[0]?.projectKind, undefined);
});

test("git-workbench server RPCs support directory scope for git queries and refuse calls after stop", async (t) => {
  const root = makeTempDir("gw-rpc-");
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const prevHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = join(root, "paseo-home");
  t.after(() => {
    if (prevHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prevHome;
  });

  const repoDir = join(root, "repo");
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Tester"], { cwd: repoDir, stdio: "ignore" });
  writeFileSync(join(repoDir, "hello.txt"), "hello world\n");
  execFileSync("git", ["add", "hello.txt"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" });

  const handlers = new Map<string, (input: unknown, ctx: PluginHandlerContext) => unknown>();
  const fakeServer = {
    handle(contract: { name: string }, handler: (input: unknown, ctx: PluginHandlerContext) => unknown) {
      handlers.set(contract.name, handler);
      return () => handlers.delete(contract.name);
    },
  } as unknown as PluginServerContext;

  const stopRpc = contributeRpc(fakeServer);
  const stopIndex = contributeIndex(fakeServer);
  t.after(() => {
    stopIndex();
    stopRpc();
  });

  const fakeCtx = {
    paseo: {
      projects: { async list() { return { projects: [] }; } },
      workspaces: { async list() { return { entries: [], pageInfo: { hasMore: false } }; } },
    },
  } as unknown as PluginHandlerContext;

  assert.equal(await resolveTargetDir(fakeCtx.paseo, { directory: repoDir }), repoDir);
  await assert.rejects(() => resolveTargetDir(fakeCtx.paseo, {}), /未指定目标工作区或目录/u);

  const status = (await handlers.get(rpc.statusRpc.name)!({ directory: repoDir }, fakeCtx)) as rpc.RepoStatus;
  assert.equal(status.isGitRepo, true);
  assert.equal(status.branch, "main");
  assert.equal(status.lastCommitSubject, "init");

  const sel = (await handlers.get(rpc.selectDirectoryRpc.name)!({ directory: repoDir }, fakeCtx)) as rpc.SelectDirectoryResult;
  assert.equal(sel.directory, repoDir);
  const dirState = (await handlers.get(rpc.directoryStateRpc.name)!({}, fakeCtx)) as rpc.DirectoryStateResult;
  assert.equal(dirState.lastDirectory, repoDir);
  assert.equal(dirState.lastDirectoryValid, true);
});

test("resolveTargetDir prefers authoritative workspaceId snapshot, rejects archived workspaces, and falls back to directory only when daemon returns null", async (t) => {
  const root = makeTempDir("gw-projectless-fallback-");
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const authoritativeDir = join(root, "authoritative");
  const clientDir = join(root, "client-dir");
  const managedTrailingDir = join(root, "managed-ws ");
  mkdirSync(authoritativeDir, { recursive: true });
  mkdirSync(clientDir, { recursive: true });
  mkdirSync(managedTrailingDir, { recursive: true });

  const fakePaseo = {
    workspaces: {
      ref: (id: string) => ({
        refresh: async () => {
          if (id === "ws-known") return { id, workspaceDirectory: authoritativeDir, archivingAt: null };
          if (id === "ws-archived") return { id, workspaceDirectory: authoritativeDir, archivingAt: "2026-12-21T00:00:00.000Z" };
          if (id === "ws-empty-dir") return { id, workspaceDirectory: "", archivingAt: null };
          return null;
        },
      }),
    },
  } as unknown as PluginHandlerContext["paseo"];

  assert.equal(await resolveTargetDir(fakePaseo, { workspaceId: "ws-known", directory: clientDir }), authoritativeDir);
  await assert.rejects(
    () => resolveTargetDir(fakePaseo, { workspaceId: "ws-archived", directory: clientDir }),
    /当前宿主找不到可用的工作区/u,
  );
  await assert.rejects(
    () => resolveTargetDir(fakePaseo, { workspaceId: "ws-empty-dir", directory: clientDir }),
    /当前宿主找不到可用的工作区/u,
  );
  assert.equal(await resolveTargetDir(fakePaseo, { workspaceId: "ws-managed", directory: managedTrailingDir }), managedTrailingDir);
  await assert.rejects(() => resolveTargetDir(fakePaseo, { workspaceId: "ws-managed" }), /当前宿主找不到可用的工作区/u);
  await assert.rejects(() => resolveTargetDir(fakePaseo, { workspaceId: "ws-managed", directory: "relative/path" }), /目录无效/u);

  // Real Git repo in trailing-space managed workspace directory must resolve repoRoot & status cleanly via statusRpc
  execFileSync("git", ["init", "-b", "main"], { cwd: managedTrailingDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: managedTrailingDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Tester"], { cwd: managedTrailingDir, stdio: "ignore" });
  writeFileSync(join(managedTrailingDir, "space.txt"), "hello\n");
  execFileSync("git", ["add", "space.txt"], { cwd: managedTrailingDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "trailing-init"], { cwd: managedTrailingDir, stdio: "ignore" });

  const prevHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = join(root, "paseo-home");
  t.after(() => {
    if (prevHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prevHome;
  });

  const handlers = new Map<string, (input: unknown, ctx: PluginHandlerContext) => unknown>();
  const fakeServer = {
    handle(contract: { name: string }, handler: (input: unknown, ctx: PluginHandlerContext) => unknown) {
      handlers.set(contract.name, handler);
      return () => handlers.delete(contract.name);
    },
  } as unknown as PluginServerContext;
  const stopRpc = contributeRpc(fakeServer);
  const stopIndex = contributeIndex(fakeServer);
  t.after(() => {
    stopIndex();
    stopRpc();
  });

  const trailingStatus = (await handlers.get(rpc.statusRpc.name)!(
    { workspaceId: "ws-managed", directory: managedTrailingDir },
    { paseo: fakePaseo } as PluginHandlerContext,
  )) as rpc.RepoStatus;
  assert.equal(trailingStatus.isGitRepo, true);
  assert.equal(trailingStatus.repoRoot, managedTrailingDir);
  assert.equal(trailingStatus.branch, "main");
  assert.equal(trailingStatus.lastCommitSubject, "trailing-init");
});
