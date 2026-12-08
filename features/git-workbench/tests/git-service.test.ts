import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import * as rpc from "../shared/contracts";
import { buildHunkPatch, parseUnifiedDiff } from "../shared/diff-parser";
import { runGit, validateNewBranchName, validateRefName, validateRelativePath } from "../server/git-exec";
import { GitService } from "../server/git-service";
import serverContribute from "../server/index";
import rpcContribute from "../server/rpc";

async function createTempRepo(): Promise<{ dir: string; cleanup(): void }> {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-git-test-"));
  await runGit(dir, ["init", "-b", "main"]);
  await runGit(dir, ["config", "user.name", "Test User"]);
  await runGit(dir, ["config", "user.email", "test@example.com"]);
  return {
    dir,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("GitService handles non-git dir, initRepo, stage/unstage, hunk stage/revert, commit & amend", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zeonest-git-init-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const service = new GitService();
  t.after(() => service.close());

  const nonGit = await service.status(dir);
  assert.equal(nonGit.isGitRepo, false);

  await service.initRepo(dir);
  await runGit(dir, ["config", "user.name", "Tester"]);
  await runGit(dir, ["config", "user.email", "tester@example.com"]);

  const emptyStatus = await service.status(dir);
  assert.equal(emptyStatus.isGitRepo, true);
  assert.equal(emptyStatus.unborn, true);
  assert.deepEqual((await service.log(dir)).commits, []);

  // Untracked file diff + stage + unstage on unborn repo
  const lines = Array.from({ length: 24 }, (_, i) => `line-${i + 1}`).join("\n") + "\n";
  writeFileSync(join(dir, "app.txt"), lines);

  const untrackedDiff = await service.diff(dir, { scope: "untracked", path: "app.txt" });
  assert.equal(untrackedDiff.additions, 24);
  assert.equal(untrackedDiff.deletions, 0);

  await service.stage(dir, ["app.txt"]);
  assert.equal((await service.status(dir)).staged.length, 1);

  await service.unstage(dir, ["app.txt"]);
  assert.equal((await service.status(dir)).staged.length, 0);
  assert.equal((await service.status(dir)).untracked.length, 1);

  // Commit with stageAll
  const firstCommit = await service.commit(dir, { message: "feat: initial commit", stageAll: true });
  assert.ok(firstCommit.hash.length >= 4);

  // Modify two separated regions -> 2 hunks -> stage only hunk 0, revert hunk 1
  const modified = lines
    .replace("line-2\n", "line-2-changed\n")
    .replace("line-22\n", "line-22-changed\n");
  writeFileSync(join(dir, "app.txt"), modified);

  const diffRes = await service.diff(dir, { scope: "unstaged", path: "app.txt" });
  const parsed = parseUnifiedDiff(diffRes.raw);
  assert.equal(parsed.hunks.length, 2);

  const hunk0Patch = buildHunkPatch(parsed, 0)!;
  await service.applyHunk(dir, hunk0Patch, "stage");

  const midStatus = await service.status(dir);
  assert.equal(midStatus.staged.length, 1);
  assert.equal(midStatus.unstaged.length, 1);

  // Revert remaining unstaged hunk
  const remainingDiff = await service.diff(dir, { scope: "unstaged", path: "app.txt" });
  const remParsed = parseUnifiedDiff(remainingDiff.raw);
  assert.equal(remParsed.hunks.length, 1);
  await service.applyHunk(dir, buildHunkPatch(remParsed, 0)!, "revert");

  const afterRevert = readFileSync(join(dir, "app.txt"), "utf8");
  assert.match(afterRevert, /line-2-changed/);
  assert.match(afterRevert, /line-22\n/);

  // Commit staged hunk then amend
  await service.commit(dir, { message: "fix: update line 2" });
  await service.commit(dir, { message: "fix: update line 2 amended", amend: true });

  const log = await service.log(dir);
  assert.equal(log.commits.length, 2);
  assert.equal(log.commits[0]!.subject, "fix: update line 2 amended");
});

test("GitService supports branches, checkout, merge conflicts, compare, stash, cherry-pick, revert, reset, and remote push/pull", async (t) => {
  const { dir, cleanup } = await createTempRepo();
  const bareDir = mkdtempSync(join(tmpdir(), "zeonest-git-remote-"));
  const peerDir = mkdtempSync(join(tmpdir(), "zeonest-git-peer-"));
  t.after(() => {
    cleanup();
    rmSync(bareDir, { recursive: true, force: true });
    rmSync(peerDir, { recursive: true, force: true });
  });

  await runGit(bareDir, ["init", "--bare"]);
  await runGit(dir, ["remote", "add", "origin", bareDir]);

  const service = new GitService();
  t.after(() => service.close());

  writeFileSync(join(dir, "main.txt"), "hello\n");
  await service.commit(dir, { message: "init", stageAll: true });

  // Push to bare remote with upstream
  const pushRes = await service.push(dir, { remote: "origin", setUpstream: true });
  assert.match(pushRes.message, /推送/);

  // Create & checkout feature branch
  await service.createBranch(dir, { name: "feature/demo", checkout: true });
  writeFileSync(join(dir, "main.txt"), "feature change\n");
  writeFileSync(join(dir, "extra.txt"), "extra file\n");
  await service.commit(dir, { message: "feat: feature work", stageAll: true });

  // Compare main..feature/demo
  const cmp = await service.compare(dir, { baseRef: "main", targetRef: "feature/demo" });
  assert.equal(cmp.commits.length, 1);
  assert.equal(cmp.files.length, 2);
  assert.ok(cmp.diff);

  // Switch back to main and create conflicting change
  await service.checkout(dir, { ref: "main" });
  writeFileSync(join(dir, "main.txt"), "main conflicting change\n");
  await service.commit(dir, { message: "chore: main change", stageAll: true });

  // Merge -> conflict -> resolve with theirs -> continue
  const mergeRes = await service.merge(dir, { sourceRef: "feature/demo" });
  assert.equal(mergeRes.conflicted, true);
  const conflictStatus = await service.status(dir);
  assert.equal(conflictStatus.operationState, "merging");
  assert.equal(conflictStatus.conflicted.length, 1);

  await service.resolveConflict(dir, "main.txt", "theirs");
  await service.merge(dir, { action: "continue" });
  assert.equal((await service.status(dir)).operationState, "none");
  assert.equal(readFileSync(join(dir, "main.txt"), "utf8"), "feature change\n");

  // Stash save, list, detail (including untracked diff & log excluding refs/stash), pop
  writeFileSync(join(dir, "wip.txt"), "temporary wip\n");
  await service.stashSave(dir, { message: "my wip", includeUntracked: true });
  const logWithStash = await service.log(dir, { all: true });
  assert.ok(!logWithStash.commits.some((c) => c.subject.includes("my wip")));
  const stashList = await service.stashes(dir);
  assert.equal(stashList.stashes.length, 1);
  const detail = await service.stashDetail(dir, { ref: "stash@{0}" });
  assert.equal(detail.files.length, 1);
  assert.equal(detail.diff?.additions, 1);
  await service.stashAction(dir, "stash@{0}", "pop");
  assert.equal((await service.stashes(dir)).stashes.length, 0);
  await service.discard(dir, ["wip.txt"], true);

  // Rename & delete branch
  await service.renameBranch(dir, "feature/demo", "feature/renamed");
  const branchList = await service.branches(dir);
  assert.ok(branchList.local.some((b) => b.name === "feature/renamed"));
  await service.deleteBranch(dir, "feature/renamed", false);

  // Push main, clone peer, push from peer, fetch + pull back
  await service.push(dir, { remote: "origin" });
  await runGit(peerDir, ["clone", bareDir, "."]);
  await runGit(peerDir, ["config", "user.name", "Peer"]);
  await runGit(peerDir, ["config", "user.email", "peer@example.com"]);
  writeFileSync(join(peerDir, "peer.txt"), "from peer\n");
  await runGit(peerDir, ["add", "-A"]);
  await runGit(peerDir, ["commit", "-m", "feat: peer commit"]);
  await runGit(peerDir, ["push", "origin", "main"]);

  await service.fetch(dir, { remote: "origin", prune: true });
  const behindStatus = await service.status(dir);
  assert.equal(behindStatus.behind, 1);
  await service.pull(dir, { remote: "origin" });
  const syncedStatus = await service.status(dir);
  assert.equal(syncedStatus.behind, 0);
  assert.equal(readFileSync(join(dir, "peer.txt"), "utf8"), "from peer\n");

  // Commit detail, revertCommit, reset soft
  const log = await service.log(dir);
  const headHash = log.commits[0]!.hash;
  const cd = await service.commitDetail(dir, { hash: headHash });
  assert.equal(cd.commit.hash, headHash);
  assert.equal(cd.files.length, 1);

  await service.revertCommit(dir, { hash: headHash });
  assert.equal((await service.log(dir)).commits.length, log.commits.length + 1);
  await service.reset(dir, headHash, "hard");
  assert.equal((await service.log(dir)).commits[0]!.hash, headHash);

  // Console log recorded commands & supports clear
  const consoleBeforeClear = service.getConsoleLog(dir);
  assert.ok(consoleBeforeClear.entries.length > 5);
  assert.ok(consoleBeforeClear.entries.some((e) => e.command.startsWith("git commit")));
  assert.ok(consoleBeforeClear.entries.some((e) => e.command.startsWith("git push")));
  service.clearConsoleLog(dir);
  assert.equal(service.getConsoleLog(dir).entries.length, 0);

  // Multi-dimensional log filters: author, path, commit hash
  const peerByAuthor = await service.log(dir, { author: "Peer" });
  assert.equal(peerByAuthor.commits.length, 1);
  assert.equal(peerByAuthor.commits[0]!.authorName, "Peer");

  const byPath = await service.log(dir, { path: "peer.txt" });
  assert.equal(byPath.commits.length, 1);
  assert.equal(byPath.commits[0]!.hash, headHash);

  const byHash = await service.log(dir, { commit: headHash.slice(0, 7) });
  assert.equal(byHash.commits.length, 1);
  assert.equal(byHash.commits[0]!.hash, headHash);

  const missingHash = await service.log(dir, { commit: "deadbeef999" });
  assert.equal(missingHash.commits.length, 0);

  // Staged hunk revert (revert-staged) + mixed discard (tracked + untracked)
  writeFileSync(join(dir, "main.txt"), "staged change to revert\n");
  await service.stage(dir, ["main.txt"]);
  const stagedDiff = await service.diff(dir, { scope: "staged", path: "main.txt" });
  const stagedParsed = parseUnifiedDiff(stagedDiff.raw);
  await service.applyHunk(dir, buildHunkPatch(stagedParsed, 0)!, "revert-staged");
  assert.equal(readFileSync(join(dir, "main.txt"), "utf8"), "feature change\n");
  assert.equal((await service.status(dir)).staged.length, 0);

  writeFileSync(join(dir, "main.txt"), "dirty tracked\n");
  writeFileSync(join(dir, "temp-untracked.txt"), "temp\n");
  await service.discard(dir, undefined, undefined, [
    { path: "main.txt", untracked: false },
    { path: "temp-untracked.txt", untracked: true },
  ]);
  assert.equal((await service.status(dir)).unstaged.length, 0);
  assert.equal((await service.status(dir)).untracked.length, 0);
});

test("Path and ref validators reject traversal and flag injection", () => {
  assert.throws(() => validateRelativePath("/repo", "../escape.txt"));
  assert.throws(() => validateRelativePath("/repo", "/abs/path"));
  assert.throws(() => validateRefName("--exec=evil"));
  assert.throws(() => validateNewBranchName("-bad-branch"));
  assert.throws(() => validateNewBranchName("feat..bad"));
  assert.equal(validateNewBranchName("feature/git-workbench"), "feature/git-workbench");
  assert.equal(validateRefName("stash@{0}"), "stash@{0}");
  assert.equal(validateRefName("HEAD~1"), "HEAD~1");
});

test("server/rpc.ts rejects RPC calls when feature is disabled or stopped", async (t) => {
  const { dir, cleanup } = await createTempRepo();
  t.after(cleanup);

  const handlers = new Map<string, (input: unknown, ctx: unknown) => Promise<unknown>>();
  const fakeServer = {
    handle(contract: { name: string }, handler: (input: unknown, ctx: unknown) => Promise<unknown>) {
      handlers.set(contract.name, handler);
      return () => handlers.delete(contract.name);
    },
  } as unknown as PluginServerContext;

  const stopRpc = rpcContribute(fakeServer);
  t.after(() => stopRpc());

  const fakeCtx = {
    paseo: {
      workspaces: {
        ref: (id: string) => ({
          refresh: async () => ({ id, workspaceDirectory: dir, archivingAt: null }),
        }),
      },
    },
  };

  const statusHandler = handlers.get(rpc.statusRpc.name)!;
  assert.ok(statusHandler);

  // Disabled -> must reject
  await assert.rejects(() => statusHandler({ workspaceId: "ws-1" }, fakeCtx), /未启用或已停止/);

  // Enabled -> works
  const stopServer = serverContribute(fakeServer);
  const res = (await statusHandler({ workspaceId: "ws-1" }, fakeCtx)) as rpc.RepoStatus;
  assert.equal(res.isGitRepo, true);

  // After stop -> rejects again
  stopServer();
  await assert.rejects(() => statusHandler({ workspaceId: "ws-1" }, fakeCtx), /未启用或已停止/);
});

test("GitService caches immutable commit metadata/files across file switches and computes local upstream tracking", async (t) => {
  const { dir, cleanup } = await createTempRepo();
  const bareDir = mkdtempSync(join(tmpdir(), "zeonest-git-track-"));
  t.after(() => {
    cleanup();
    rmSync(bareDir, { recursive: true, force: true });
  });

  await runGit(bareDir, ["init", "--bare"]);
  await runGit(dir, ["remote", "add", "origin", bareDir]);
  writeFileSync(join(dir, "a.txt"), "alpha\n");
  writeFileSync(join(dir, "b.txt"), "beta\n");

  const service = new GitService();
  t.after(() => service.close());

  await service.commit(dir, { message: "feat: two files", stageAll: true });
  await service.push(dir, { remote: "origin", setUpstream: true });

  // Create one unpushed local commit -> ahead = 1
  writeFileSync(join(dir, "a.txt"), "alpha-2\n");
  await service.commit(dir, { message: "feat: ahead commit", stageAll: true });

  const branches = await service.branches(dir);
  const mainBranch = branches.local.find((b) => b.name === "main");
  assert.ok(mainBranch);
  assert.equal(mainBranch.ahead, 1);

  // Switch between files of an immutable 40-char commit hash (uses commitDetailCache for metadata/files)
  const log = await service.log(dir);
  const firstCommitHash = log.commits[1]!.hash;
  assert.equal(firstCommitHash.length, 40);
  const d1 = await service.commitDetail(dir, { hash: firstCommitHash, path: "a.txt" });
  const d2 = await service.commitDetail(dir, { hash: firstCommitHash, path: "b.txt" });
  assert.equal(d1.files.length, 2);
  assert.equal(d2.files.length, 2);
  assert.equal(d1.diff?.path, "a.txt");
  assert.equal(d2.diff?.path, "b.txt");
});

test("GitService supports skipping Git hooks via noVerify on commit and push", async (t) => {
  const { dir, cleanup } = await createTempRepo();
  const bareDir = mkdtempSync(join(tmpdir(), "zeonest-git-nohooks-"));
  t.after(() => {
    cleanup();
    rmSync(bareDir, { recursive: true, force: true });
  });

  await runGit(bareDir, ["init", "--bare"]);
  await runGit(dir, ["remote", "add", "origin", bareDir]);

  // Install blocking pre-commit & pre-push hooks
  const preCommit = join(dir, ".git", "hooks", "pre-commit");
  const prePush = join(dir, ".git", "hooks", "pre-push");
  writeFileSync(preCommit, "#!/bin/sh\necho 'pre-commit blocked' >&2\nexit 1\n");
  writeFileSync(prePush, "#!/bin/sh\necho 'pre-push blocked' >&2\nexit 1\n");
  chmodSync(preCommit, 0o755);
  chmodSync(prePush, 0o755);

  const service = new GitService();
  t.after(() => service.close());

  writeFileSync(join(dir, "hooked.txt"), "v1\n");

  // Default commit fails due to pre-commit hook
  await assert.rejects(
    () => service.commit(dir, { message: "blocked commit", stageAll: true }),
    /pre-commit blocked/,
  );

  // Commit with noVerify succeeds
  const res = await service.commit(dir, { message: "feat: bypass hook", stageAll: true, noVerify: true });
  assert.ok(res.hash.length >= 4);

  // Default push fails due to pre-push hook
  await assert.rejects(
    () => service.push(dir, { remote: "origin", setUpstream: true }),
    /pre-push blocked/,
  );

  // Push with noVerify succeeds and logs --no-verify in Git Console
  const pushRes = await service.push(dir, { remote: "origin", setUpstream: true, noVerify: true });
  assert.match(pushRes.message, /推送/);
  const consoleEntries = service.getConsoleLog(dir).entries;
  assert.ok(consoleEntries.some((e) => e.ok && e.command.includes("commit") && e.command.includes("--no-verify")));
  assert.ok(consoleEntries.some((e) => e.ok && e.command.includes("push") && e.command.includes("--no-verify")));
});
