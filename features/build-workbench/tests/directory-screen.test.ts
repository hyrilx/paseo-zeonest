import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import * as rpc from "../shared/contracts";
import contributeIndex from "../server/index";
import contributeRpc, { resolveTarget } from "../server/rpc";
import { ArtifactStore } from "../server/artifact-store";
import { browseSystemDirectory, DirectoryStore, listProjectDirectories, resolveDirectoryPath } from "../server/directory-store";
import { digest } from "../server/paths";
import { buildRunNotification, Workbench, type Workspace } from "../server/workbench";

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
  assert.deepEqual(restored.preferences, {});

  // Per-directory lightweight UI preferences persist across restarts
  const savedPrefs = store2.savePreferences(projA, {
    selection: JSON.stringify(["npm", ".", "build"]),
    dockHeight: 240,
    sidebarWidth: 300,
    nav: "artifacts",
    detailTab: "artifacts",
  });
  assert.equal(savedPrefs.directory, projA);
  const store2b = new DirectoryStore(dataDir);
  const restoredWithPrefs = await store2b.getState(fakePaseo);
  assert.deepEqual(restoredWithPrefs.preferences[projA], savedPrefs.preferences);

  // Deleted lastDirectory is reported as invalid without crashing
  store2.selectDirectory(worktreeA);
  rmSync(worktreeA, { recursive: true, force: true });
  const store3 = new DirectoryStore(dataDir);
  const missingState = await store3.getState(fakePaseo);
  assert.equal(missingState.lastDirectory, worktreeA);
  assert.equal(missingState.lastDirectoryValid, false);
});

test("build-workbench DirectoryStore handles Paseo 0.22.1 projectless workspaces and empty directories within RPC output schema", async (t) => {
  const root = makeTempDir("bw-projectless-");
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
  const parsed = rpc.directoryState.output.parse(state);
  assert.equal(parsed.projects.length, 1);
  assert.equal(parsed.projects[0]?.workspaceId, "ws-standalone");
  assert.equal(parsed.projects[0]?.projectKind, undefined);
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
  assert.equal(resolved.id, projectDir, "canonical scope id must be realpath");
  assert.deepEqual(resolved.legacyIds, [`dir:${digest(projectDir)}`]);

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

  const prefsSaved = (await handlers.get(rpc.saveScreenPrefs.name)!(
    { directory: projectDir, preferences: { nav: "saved", dockHeight: 220 } },
    fakeCtx,
  )) as rpc.SaveScreenPrefsResult;
  assert.equal(prefsSaved.directory, projectDir);
  assert.equal(prefsSaved.preferences.nav, "saved");

  const state = (await handlers.get(rpc.directoryState.name)!({}, fakeCtx)) as rpc.DirectoryStateResult;
  assert.equal(state.lastDirectory, projectDir);
  assert.equal(state.lastDirectoryValid, true);
  assert.equal(state.preferences[projectDir]?.nav, "saved");

  // Verify directory-scoped build notification targets sidebar screen and never leaks realpath id as workspaceId
  const dirWorkspace: Workspace = { id: resolved.id, root: projectDir, directory: projectDir };
  const sampleRun: rpc.Run = {
    id: "11111111-1111-4111-8111-111111111111",
    sequence: 1,
    status: "success",
    configuration: { target: { adapter: "npm", project: ".", name: "build" }, tool: "npm", options: [], artifacts: [] },
    command: { cwd: ".", argv: ["npm", "run", "build"], source: "package.json", tool: { id: "npm", label: "npm", paths: [], requirement: "npm" } },
    fingerprint: "a".repeat(64),
    createdAt: Date.now(),
  };
  const notif = buildRunNotification(dirWorkspace, sampleRun);
  assert.deepEqual(notif.open, {
    type: "screen",
    screenId: "build-workbench-screen",
    params: { directory: projectDir, runId: "11111111-1111-4111-8111-111111111111" },
  });
  const bareScopeNotif = buildRunNotification({ id: projectDir, root: projectDir }, sampleRun);
  assert.equal(bareScopeNotif.open, undefined, "canonical path id must never be treated as workspaceId");
  assert.deepEqual(bareScopeNotif.data, { kind: rpc.NOTIFICATION_KIND, runId: sampleRun.id });
});

test("canonical realpath scope unifies workspace panel and directory screen, keeps worktrees isolated, and lazily migrates legacy state and artifacts", async (t) => {
  const root = makeTempDir("bw-unify-");
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const dataDir = join(root, "data");
  const repoMain = join(root, "repo-main");
  const repoWorktree = join(root, "repo-wt2");
  mkdirSync(repoMain, { recursive: true });
  mkdirSync(repoWorktree, { recursive: true });
  writeFileSync(join(repoMain, "package.json"), JSON.stringify({ name: "app", scripts: { build: "echo ok" } }));
  writeFileSync(join(repoWorktree, "package.json"), JSON.stringify({ name: "app", scripts: { build: "echo ok" } }));

  const fakePaseo = {
    workspaces: {
      ref: (id: string) => ({
        refresh: async () =>
          id === "ws-main"
            ? { id, workspaceDirectory: repoMain }
            : id === "ws-wt2"
              ? { id, workspaceDirectory: repoWorktree }
              : undefined,
      }),
    },
  } as unknown as PluginHandlerContext["paseo"];

  const wsMain = await resolveTarget(fakePaseo, { workspaceId: "ws-main" });
  const dirMain = await resolveTarget(fakePaseo, { directory: repoMain });
  const wsWt2 = await resolveTarget(fakePaseo, { workspaceId: "ws-wt2" });

  // Same physical directory resolves to identical canonical id across both entrypoints; different worktree stays isolated
  assert.equal(wsMain.id, repoMain);
  assert.equal(dirMain.id, repoMain);
  assert.equal(wsMain.workspaceId, "ws-main");
  assert.equal(wsMain.directory, undefined);
  assert.equal(dirMain.directory, repoMain);
  assert.equal(dirMain.workspaceId, undefined);
  assert.notEqual(wsMain.id, wsWt2.id);

  // Seed legacy split state files (<sha256(workspaceId)>.json and <sha256("dir:" + sha256(realpath))>.json)
  mkdirSync(dataDir, { recursive: true });
  const targetKey = { adapter: "npm" as const, project: ".", name: "build" };
  const legacyWsFile = join(dataDir, `${digest("ws-main")}.json`);
  const legacyDirId = `dir:${digest(repoMain)}`;
  const legacyDirFile = join(dataDir, `${digest(legacyDirId)}.json`);
  writeFileSync(legacyWsFile, JSON.stringify({
    sequence: 3,
    configurations: [
      { name: "共有预设", target: targetKey, tool: "npm-ws", options: [], artifacts: [] },
      { name: "工作区预设", target: targetKey, tool: "npm-ws", options: [], artifacts: [] },
    ],
    tools: { npm: "npm-ws" },
    history: [],
  }));
  writeFileSync(legacyDirFile, JSON.stringify({
    sequence: 5,
    configurations: [
      { name: "共有预设", target: targetKey, tool: "npm-dir", options: ["--silent"], artifacts: [] },
      { name: "目录预设", target: targetKey, tool: "npm-dir", options: [], artifacts: [] },
    ],
    tools: { cargo: "cargo-dir" },
    history: [],
  }));

  // Seed legacy ArtifactStore directory with a pinned archived file
  const artifactsRoot = join(dataDir, "artifacts");
  const legacyArtDir = join(artifactsRoot, digest("ws-main"));
  const legacyArtFileDir = join(legacyArtDir, "files", "art-pinned-1");
  mkdirSync(legacyArtFileDir, { recursive: true });
  const legacyArtBin = join(legacyArtFileDir, "app-debug.apk");
  writeFileSync(legacyArtBin, "APK-BYTES");
  writeFileSync(join(legacyArtDir, "index.json"), JSON.stringify({
    version: 1,
    items: [{
      id: "art-pinned-1",
      runId: "22222222-2222-4222-8222-222222222222",
      runSequence: 1,
      adapter: "android",
      project: ".",
      targetName: ":app (debug)",
      kind: "apk",
      name: "app-debug.apk",
      sourcePath: "app/build/outputs/apk/debug/app-debug.apk",
      storedPath: legacyArtBin,
      sizeBytes: 9,
      createdAt: 1_700_000_000_000,
      pinned: true,
      exists: true,
    }],
  }));

  const wb = new Workbench(dataDir, process.env);
  t.after(() => wb.close());

  // Accessing via workspace panel merges BOTH legacy files (ws-main + dir:...) and deletes migrated legacy files
  const discoveredFromWs = wb.discover(wsMain);
  const presetNames = discoveredFromWs.configurations.map((c) => c.name);
  assert.deepEqual(presetNames, ["共有预设", "工作区预设", "目录预设"]);
  assert.equal(existsSync(legacyWsFile), false, "migrated legacy workspace state file should be cleaned up");
  assert.equal(existsSync(legacyDirFile), false, "migrated legacy dir state file should be cleaned up");
  assert.equal(existsSync(join(dataDir, `${digest(repoMain)}.json`)), true, "canonical state file must exist");

  // Accessing same physical directory via directory screen sees the exact same merged presets & separate worktree does not
  const discoveredFromDir = wb.discover(dirMain);
  assert.deepEqual(discoveredFromDir.configurations.map((c) => c.name), presetNames);
  assert.deepEqual(wb.discover(wsWt2).configurations, []);

  // ArtifactStore lazily migrates legacy artifacts, rewrites storedPath to relative on disk & hydrated absolute path on return
  const migratedArtifacts = wb.artifactsList(wsMain);
  assert.equal(migratedArtifacts.length, 1);
  assert.equal(migratedArtifacts[0]?.pinned, true);
  assert.equal(migratedArtifacts[0]?.exists, true);
  assert.ok(migratedArtifacts[0]?.storedPath && existsSync(migratedArtifacts[0].storedPath));
  assert.ok(!migratedArtifacts[0].storedPath.includes(digest("ws-main")), "storedPath must point to canonical directory");
  assert.equal(existsSync(legacyArtDir), false, "migrated legacy artifact dir should be removed");
  const persistedIndex = JSON.parse(readFileSync(join(artifactsRoot, digest(repoMain), "index.json"), "utf8")) as {
    items: Array<{ storedPath?: string }>;
  };
  assert.equal(persistedIndex.items[0]?.storedPath, join("files", "art-pinned-1", "app-debug.apk"));

  // Directory screen sees the exact same artifacts immediately
  assert.equal(wb.artifactsList(dirMain).length, 1);
  assert.equal(wb.artifactsList(wsWt2).length, 0);

  // Corrupt legacy state file must throw and NEVER be overwritten or deleted
  const corruptDir = join(root, "repo-corrupt");
  mkdirSync(corruptDir, { recursive: true });
  writeFileSync(join(corruptDir, "package.json"), JSON.stringify({ name: "c", scripts: { build: "echo ok" } }));
  const corruptLegacyFile = join(dataDir, `${digest("ws-corrupt")}.json`);
  writeFileSync(corruptLegacyFile, "{corrupt json");
  assert.throws(
    () => wb.discover({ id: corruptDir, root: corruptDir, workspaceId: "ws-corrupt", legacyIds: ["ws-corrupt"] }),
    /无法读取构建工作台的工作区记录/u,
  );
  assert.equal(readFileSync(corruptLegacyFile, "utf8"), "{corrupt json");

  // Direct ArtifactStore smoke check: newly recorded artifact persists relative path on disk
  const artStore = new ArtifactStore(join(root, "art-store-check"));
  writeFileSync(join(repoMain, "sample.bin"), "BIN");
  const rec = artStore.record(repoMain, repoMain, [{
    runId: "33333333-3333-4333-8333-333333333333",
    runSequence: 1,
    adapter: "cargo",
    project: ".",
    targetName: "app",
    kind: "binary",
    name: "sample.bin",
    sourcePath: "sample.bin",
    archive: true,
  }]);
  assert.ok(rec[0]?.storedPath && existsSync(rec[0].storedPath));
});

test("resolveTarget prefers authoritative workspaceId snapshot, rejects archived workspaces, and falls back to directory only when daemon returns null", async (t) => {
  const root = makeTempDir("bw-projectless-fallback-");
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

  // 1) Known workspace uses daemon authoritative directory even if directory was also provided
  const known = await resolveTarget(fakePaseo, { workspaceId: "ws-known", directory: clientDir });
  assert.equal(known.root, authoritativeDir);
  assert.equal(known.id, authoritativeDir);
  assert.equal(known.workspaceId, "ws-known");
  assert.equal(known.directory, undefined);

  // 2) Archived or empty-directory daemon snapshots must NEVER be bypassed via fallback directory
  await assert.rejects(
    () => resolveTarget(fakePaseo, { workspaceId: "ws-archived", directory: clientDir }),
    /当前宿主找不到可用的工作区/u,
  );
  await assert.rejects(
    () => resolveTarget(fakePaseo, { workspaceId: "ws-empty-dir", directory: clientDir }),
    /当前宿主找不到可用的工作区/u,
  );

  // 3) Projectless managed workspace (daemon returns null under 0.22.1) falls back to exact client directory (including trailing space) while preserving workspaceId origin
  const managed = await resolveTarget(fakePaseo, { workspaceId: "ws-managed", directory: managedTrailingDir });
  assert.equal(managed.root, managedTrailingDir);
  assert.equal(managed.id, managedTrailingDir);
  assert.equal(managed.workspaceId, "ws-managed");
  assert.equal(managed.directory, undefined);
  assert.deepEqual(managed.legacyIds, [`dir:${digest(managedTrailingDir)}`]);

  const sampleRun: rpc.Run = {
    id: "22222222-2222-4222-8222-222222222222",
    sequence: 1,
    status: "success",
    configuration: { target: { adapter: "npm", project: ".", name: "build" }, tool: "npm", options: [], artifacts: [] },
    command: { cwd: ".", argv: ["npm", "run", "build"], source: "package.json", tool: { id: "npm", label: "npm", paths: [], requirement: "npm" } },
    fingerprint: "b".repeat(64),
    createdAt: Date.now(),
  };
  const notif = buildRunNotification(managed, sampleRun);
  assert.deepEqual(notif.open, { type: "workspace", workspaceId: "ws-managed" });
  assert.deepEqual(notif.data, { kind: rpc.NOTIFICATION_KIND, workspaceId: "ws-managed", runId: sampleRun.id });

  // 4) Unverified fallback workspaceId matching another directory's canonical path must NEVER trigger cross-directory state/artifact migration
  const dataDir = join(root, "isolation-data");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(authoritativeDir, "package.json"), JSON.stringify({ name: "dir-a", scripts: { build: "echo a" } }));
  writeFileSync(join(clientDir, "package.json"), JSON.stringify({ name: "dir-b", scripts: { build: "echo b" } }));
  writeFileSync(join(authoritativeDir, "dir-a.bin"), "DIR-A");
  const stateFileA = join(dataDir, `${digest(authoritativeDir)}.json`);
  writeFileSync(stateFileA, JSON.stringify({
    sequence: 1,
    configurations: [
      { name: "Dir A Preset", target: { adapter: "npm", project: ".", name: "build" }, tool: "npm", options: [], artifacts: [] },
    ],
    tools: {},
    history: [],
  }));
  const artStoreA = new ArtifactStore(join(dataDir, "artifacts"));
  artStoreA.record(authoritativeDir, authoritativeDir, [{
    runId: "44444444-4444-4444-8444-444444444444",
    runSequence: 1,
    adapter: "npm",
    project: ".",
    targetName: "build",
    kind: "binary",
    name: "dir-a.bin",
    sourcePath: "dir-a.bin",
    archive: true,
  }]);
  const wb = new Workbench(dataDir, process.env);
  t.after(() => wb.close());
  const scopeA: Workspace = { id: authoritativeDir, root: authoritativeDir, directory: authoritativeDir };
  assert.equal(existsSync(stateFileA), true);

  const crossFallback = await resolveTarget(fakePaseo, { workspaceId: authoritativeDir, directory: clientDir });
  assert.deepEqual(crossFallback.legacyIds, [`dir:${digest(clientDir)}`]);
  assert.deepEqual(wb.discover(crossFallback).configurations, [], "dirB must NOT absorb dirA's saved presets");
  assert.equal(wb.artifactsList(crossFallback).length, 0, "dirB must NOT absorb dirA's artifacts");
  assert.equal(existsSync(stateFileA), true, "dirA state file must remain untouched on disk");
  assert.deepEqual(wb.discover(scopeA).configurations.map((c) => c.name), ["Dir A Preset"]);
  assert.equal(wb.artifactsList(scopeA).length, 1);

  // 5) Daemon null without fallback directory still rejects; invalid fallback rejects
  await assert.rejects(() => resolveTarget(fakePaseo, { workspaceId: "ws-managed" }), /当前宿主找不到可用的工作区/u);
  await assert.rejects(() => resolveTarget(fakePaseo, { workspaceId: "ws-managed", directory: "relative/path" }), /目录无效/u);
});
