import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import * as rpc from "../shared/contracts";
import contributeIndex from "../server/index";
import contributeRpc, { resolveTarget } from "../server/rpc";
import { browseSystemDirectory, DirectoryStore, listProjectDirectories, resolveDirectoryPath } from "../server/directory-store";
import { buildRunNotification, type Workspace } from "../server/workbench";

function makeTempDir(prefix: string) {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

test("build-workbench DirectoryStore persists lastDirectory across restarts, lists projects/worktrees, and browses system paths", async (t) => {
  const root = makeTempDir("bw-dir-");
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const dataDir = join(root, "data");
  const projA = join(root, "project-a");
  const worktreeA = join(root, "wt-a");
  const hiddenDir = join(root, ".hidden-dir");
  const plainFile = join(root, "readme.txt");
  mkdirSync(projA, { recursive: true });
  mkdirSync(worktreeA, { recursive: true });
  mkdirSync(hiddenDir, { recursive: true });
  writeFileSync(join(projA, "package.json"), JSON.stringify({ name: "proj-a", scripts: { build: "echo ok" } }));
  writeFileSync(plainFile, "hello");

  const fakePaseo = {
    projects: {
      async list() {
        return {
          projects: [
            { projectId: "p1", projectDisplayName: "Project A", projectRootPath: projA, projectKind: "git" },
          ],
        };
      },
    },
    workspaces: {
      async list() {
        return {
          entries: [
            {
              id: "ws-1",
              projectId: "p1",
              projectDisplayName: "Project A",
              projectRootPath: projA,
              workspaceDirectory: worktreeA,
              projectKind: "git",
              workspaceKind: "worktree",
              name: "wt-feature",
              title: "Feature WT",
            },
          ],
          pageInfo: { hasMore: false },
        };
      },
    },
  } as unknown as PluginHandlerContext["paseo"];

  // Validation checks
  assert.equal(resolveDirectoryPath(projA), projA);
  assert.throws(() => resolveDirectoryPath("relative/path"), /绝对路径/u);
  assert.throws(() => resolveDirectoryPath(plainFile), /不是目录/u);
  assert.throws(() => resolveDirectoryPath(join(root, "does-not-exist")), /目录不存在/u);

  // Browse system directories (hidden filtered by default, visible when requested, project marker detected)
  const browsed = browseSystemDirectory(root, false);
  assert.equal(browsed.currentPath, root);
  assert.ok(browsed.entries.some((e) => e.name === "project-a" && e.hasProjectMarker === true));
  assert.ok(!browsed.entries.some((e) => e.name === ".hidden-dir"));
  const browsedHidden = browseSystemDirectory(root, true);
  assert.ok(browsedHidden.entries.some((e) => e.name === ".hidden-dir"));

  // Project listing merges projects and distinct worktrees cleanly
  const listed = await listProjectDirectories(fakePaseo);
  assert.equal(listed.length, 2);
  assert.equal(listed[0]?.kind, "project");
  assert.equal(listed[0]?.path, projA);
  assert.equal(listed[1]?.kind, "workspace");
  assert.equal(listed[1]?.path, worktreeA);

  // Select and persist across store re-instantiation
  const store1 = new DirectoryStore(dataDir);
  const initialState = await store1.getState(fakePaseo);
  assert.equal(initialState.lastDirectory, undefined);
  assert.equal(initialState.lastDirectoryValid, false);

  const selected = store1.selectDirectory(projA);
  assert.equal(selected.directory, projA);
  assert.equal(selected.recentDirectories[0]?.path, projA);

  const store2 = new DirectoryStore(dataDir);
  const restored = await store2.getState(fakePaseo);
  assert.equal(restored.lastDirectory, projA);
  assert.equal(restored.lastDirectoryValid, true);

  // Deleted lastDirectory is reported as invalid without crashing
  store2.selectDirectory(worktreeA);
  rmSync(worktreeA, { recursive: true, force: true });
  const store3 = new DirectoryStore(dataDir);
  const missingState = await store3.getState(fakePaseo);
  assert.equal(missingState.lastDirectory, worktreeA);
  assert.equal(missingState.lastDirectoryValid, false);
});

test("build-workbench server RPCs support directory scope and directory notifications target sidebar screen", async (t) => {
  const root = makeTempDir("bw-rpc-");
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const prevHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = join(root, "paseo-home");
  t.after(() => {
    if (prevHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prevHome;
  });

  const projectDir = join(root, "npm-app");
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, "package.json"), JSON.stringify({ name: "npm-app", scripts: { build: "echo built" } }));

  const handlers = new Map<string, (input: unknown, ctx: PluginHandlerContext) => unknown>();
  const fakeServer = {
    handle(contract: { name: string }, handler: (input: unknown, ctx: PluginHandlerContext) => unknown) {
      handlers.set(contract.name, handler);
      return () => handlers.delete(contract.name);
    },
    notifications: undefined,
  } as unknown as PluginServerContext;

  const stopRpc = contributeRpc(fakeServer);
  const stopIndex = contributeIndex(fakeServer);
  t.after(async () => {
    await stopIndex();
    stopRpc();
  });

  const fakeCtx = {
    paseo: {
      projects: { async list() { return { projects: [] }; } },
      workspaces: { async list() { return { entries: [], pageInfo: { hasMore: false } }; } },
    },
  } as unknown as PluginHandlerContext;

  const resolved = await resolveTarget(fakeCtx.paseo, { directory: projectDir });
  assert.equal(resolved.root, projectDir);
  assert.equal(resolved.directory, projectDir);
  assert.ok(resolved.id.startsWith("dir:"));

  const discovered = (await handlers.get(rpc.discover.name)!(
    { directory: projectDir },
    fakeCtx,
  )) as { targets: rpc.Target[] };
  assert.ok(discovered.targets.some((item) => item.adapter === "npm" && item.name === "build"));

  const sel = (await handlers.get(rpc.selectDirectory.name)!(
    { directory: projectDir },
    fakeCtx,
  )) as rpc.SelectDirectoryResult;
  assert.equal(sel.directory, projectDir);

  const state = (await handlers.get(rpc.directoryState.name)!({}, fakeCtx)) as rpc.DirectoryStateResult;
  assert.equal(state.lastDirectory, projectDir);
  assert.equal(state.lastDirectoryValid, true);

  // Verify directory-scoped build notification targets sidebar screen
  const dirWorkspace: Workspace = { id: resolved.id, root: projectDir, directory: projectDir };
  const notif = buildRunNotification(dirWorkspace, {
    id: "11111111-1111-4111-8111-111111111111",
    sequence: 1,
    status: "success",
    configuration: { target: { adapter: "npm", project: ".", name: "build" }, tool: "npm", options: [], artifacts: [] },
    command: { cwd: ".", argv: ["npm", "run", "build"], source: "package.json", tool: { id: "npm", label: "npm", paths: [], requirement: "npm" } },
    fingerprint: "a".repeat(64),
    createdAt: Date.now(),
  });
  assert.deepEqual(notif.open, {
    type: "screen",
    screenId: "build-workbench-screen",
    params: { directory: projectDir, runId: "11111111-1111-4111-8111-111111111111" },
  });
});
