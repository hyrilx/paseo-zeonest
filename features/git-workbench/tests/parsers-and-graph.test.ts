import assert from "node:assert/strict";
import test from "node:test";
import {
  buildHunkPatch,
  buildSideBySideRows,
  computeWordDiffPair,
  parseUnifiedDiff,
} from "../shared/diff-parser";
import { computeCommitGraph } from "../shared/graph-layout";
import { buildNestedTree, collectTreeLeaves } from "../shared/tree-utils";
import type { CommitItem } from "../shared/contracts";
import {
  LOG_FIELD_SEP,
  REF_FIELD_SEP,
  REF_RECORD_SEP,
  parseForEachRef,
  parseLogZ,
  parseNumstatZ,
  parseStashList,
  parseStatusPorcelainV2,
} from "../server/git-parsers";

test("parseUnifiedDiff parses multi-hunk diffs and buildHunkPatch isolates a single hunk", () => {
  const sample = [
    "diff --git a/src/app.ts b/src/app.ts",
    "index 1111111..2222222 100644",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,3 +1,4 @@ export function main() {",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 20;",
    "+const c = 3;",
    " return a + b;",
    "@@ -20,2 +21,2 @@ export function helper() {",
    "-return 'old';",
    "+return 'new';",
    "",
  ].join("\n");

  const parsed = parseUnifiedDiff(sample);
  assert.equal(parsed.isBinary, false);
  assert.equal(parsed.hunks.length, 2);
  assert.equal(parsed.additions, 3);
  assert.equal(parsed.deletions, 2);
  assert.equal(parsed.hunks[0]!.oldStart, 1);
  assert.equal(parsed.hunks[0]!.newStart, 1);
  assert.equal(parsed.hunks[0]!.lines[1]!.oldLine, 2);
  assert.equal(parsed.hunks[0]!.lines[2]!.newLine, 2);

  const patch0 = buildHunkPatch(parsed, 0);
  assert.ok(patch0);
  assert.match(patch0, /^diff --git a\/src\/app\.ts b\/src\/app\.ts/m);
  assert.match(patch0, /@@ -1,3 \+1,4 @@/);
  assert.doesNotMatch(patch0, /@@ -20,2 \+21,2 @@/);

  const patch1 = buildHunkPatch(parsed, 1);
  assert.ok(patch1);
  assert.match(patch1, /@@ -20,2 \+21,2 @@/);
  assert.doesNotMatch(patch1, /@@ -1,3 \+1,4 @@/);
});

test("buildSideBySideRows pairs removals and additions with word-level diffs", () => {
  const raw = [
    "--- a/demo.ts",
    "+++ b/demo.ts",
    "@@ -1,3 +1,4 @@",
    " const prefix = true;",
    "-const status = 'draft';",
    "+const status = 'published';",
    "+const extra = 1;",
    " export default status;",
  ].join("\n");

  const parsed = parseUnifiedDiff(raw);
  const rows = buildSideBySideRows(parsed.hunks[0]!);
  assert.equal(rows.length, 4);
  assert.equal(rows[0]!.left?.kind, "context");
  assert.equal(rows[0]!.right?.kind, "context");
  assert.equal(rows[1]!.left?.kind, "remove");
  assert.equal(rows[1]!.right?.kind, "add");
  assert.ok(rows[1]!.left?.segments?.some((s) => s.changed && s.text.includes("draft")));
  assert.ok(rows[1]!.right?.segments?.some((s) => s.changed && s.text.includes("published")));
  assert.equal(rows[2]!.left, undefined);
  assert.equal(rows[2]!.right?.content, "const extra = 1;");

  const words = computeWordDiffPair("foo bar", "foo baz");
  assert.ok(words.left.some((s) => s.changed && s.text === "bar"));
  assert.ok(words.right.some((s) => s.changed && s.text === "baz"));
});

test("computeCommitGraph allocates topological lanes for merges and branches", () => {
  const commits: CommitItem[] = [
    {
      hash: "c4",
      shortHash: "c4",
      parents: ["c2", "c3"],
      authorName: "Alice",
      authorEmail: "a@example.com",
      authorDate: 4000,
      subject: "Merge feature",
      body: "",
      refs: [{ name: "main", kind: "head" }],
    },
    {
      hash: "c3",
      shortHash: "c3",
      parents: ["c1"],
      authorName: "Bob",
      authorEmail: "b@example.com",
      authorDate: 3000,
      subject: "Feature work",
      body: "",
      refs: [{ name: "feature/x", kind: "local" }],
    },
    {
      hash: "c2",
      shortHash: "c2",
      parents: ["c1"],
      authorName: "Alice",
      authorEmail: "a@example.com",
      authorDate: 2000,
      subject: "Main work",
      body: "",
      refs: [],
    },
    {
      hash: "c1",
      shortHash: "c1",
      parents: [],
      authorName: "Alice",
      authorEmail: "a@example.com",
      authorDate: 1000,
      subject: "Initial commit",
      body: "",
      refs: [{ name: "v0.1.0", kind: "tag" }],
    },
  ];

  const graph = computeCommitGraph(commits);
  assert.equal(graph.length, 4);
  assert.equal(graph[0]!.isHead, true);
  assert.equal(graph[0]!.isMerge, true);
  assert.equal(graph[0]!.lane, 0);
  // Secondary parent c3 spawned onto lane 1
  assert.equal(graph[1]!.lane, 1);
  // Main parent c2 stayed on lane 0
  assert.equal(graph[2]!.lane, 0);
  // Root commit c1 converges back cleanly
  assert.equal(graph[3]!.lane, 0);
  assert.equal(graph[3]!.outgoingLanes.length, 0);
});

test("git-parsers parse porcelain v2 status, numstat, log, refs, and stash list", () => {
  const statusRaw = [
    "# branch.oid 1234567890abcdef",
    "# branch.head feature/demo",
    "# branch.upstream origin/feature/demo",
    "# branch.ab +2 -1",
    "1 MM N... 100644 100644 100644 aaa bbb src/index.ts",
    "2 R. N... 100644 100644 100644 aaa bbb R100 src/new.ts",
    "src/old.ts",
    "u UU N... 100644 100644 100644 100644 a b c conflict.ts",
    "? notes.txt",
    "",
  ].join("\0");

  const st = parseStatusPorcelainV2(statusRaw);
  assert.equal(st.branch, "feature/demo");
  assert.equal(st.upstream, "origin/feature/demo");
  assert.equal(st.ahead, 2);
  assert.equal(st.behind, 1);
  assert.equal(st.staged.length, 2);
  assert.equal(st.staged[1]!.oldPath, "src/old.ts");
  assert.equal(st.unstaged.length, 1);
  assert.equal(st.conflicted.length, 1);
  assert.equal(st.untracked.length, 1);

  const numstat = parseNumstatZ("12\t4\tsrc/index.ts\0-\t-\timg.png\0");
  assert.deepEqual(numstat.get("src/index.ts"), { binary: false, additions: 12, deletions: 4 });
  assert.deepEqual(numstat.get("img.png"), { binary: true });

  const logRaw = [
    ["aaaa1111", "aaaa111", "bbbb2222", "Dev", "dev@example.com", "1700000000", "HEAD -> refs/heads/main, tag: refs/tags/v1.0", "feat: init", "body line"].join(LOG_FIELD_SEP),
    "",
  ].join("\0");
  const commits = parseLogZ(logRaw);
  assert.equal(commits.length, 1);
  assert.equal(commits[0]!.refs.length, 2);
  assert.equal(commits[0]!.refs[0]!.kind, "head");
  assert.equal(commits[0]!.refs[0]!.name, "main");
  assert.equal(commits[0]!.refs[1]!.kind, "tag");
  assert.equal(commits[0]!.refs[1]!.name, "v1.0");

  const refsRaw = [
    ["refs/heads/main", "main", "*", "aaa", "aaa", "origin/main", "[ahead 1, behind 2]", "1700000000", "init"].join(REF_FIELD_SEP),
    ["refs/remotes/origin/HEAD", "origin", "", "aaa", "aaa", "", "", "1700000000", "init"].join(REF_FIELD_SEP),
    ["refs/remotes/origin/main", "origin/main", "", "aaa", "aaa", "", "", "1700000000", "init"].join(REF_FIELD_SEP),
    ["refs/tags/v1.0", "v1.0", "", "aaa", "aaa", "", "", "1700000000", "release"].join(REF_FIELD_SEP),
  ].join(REF_RECORD_SEP);
  const refs = parseForEachRef(refsRaw);
  assert.equal(refs.local.length, 1);
  assert.equal(refs.local[0]!.ahead, 1);
  assert.equal(refs.local[0]!.behind, 2);
  assert.equal(refs.remote.length, 1);
  assert.equal(refs.tags.length, 1);

  const stashes = parseStashList(["stash@{0}", "abc1234", "abc1234", "1700000000", "On main: save work"].join(LOG_FIELD_SEP));
  assert.equal(stashes.length, 1);
  assert.equal(stashes[0]!.branch, "main");
  assert.equal(stashes[0]!.message, "save work");
});

test("buildNestedTree compacts single-child folder chains by default and preserves branch points", () => {
  const kotlinFiles = [
    { path: "config/filters/detekt.yml" },
    { path: "shared/src/androidHostTest/kotlin/com/escodro/alkaa/AndroidNotificationFlowTest.kt" },
    { path: "shared/src/commonTest/kotlin/com/escodro/alkaa/fake/DateTimeProviderFake.kt" },
    { path: "shared/build.gradle.kts" },
  ];
  const tree = buildNestedTree(kotlinFiles, (f) => f.path, "commit");
  assert.equal(tree.length, 2);

  // config/filters compacts into depth 0
  const configFilters = tree[0]!;
  assert.equal(configFilters.kind, "folder");
  assert.equal(configFilters.name, "config/filters");
  assert.deepEqual(configFilters.segments, ["config", "filters"]);
  assert.equal(configFilters.depth, 0);
  assert.equal(configFilters.children[0]!.depth, 1);

  // shared stays depth 0 because it has both src/ and build.gradle.kts
  const shared = tree[1]!;
  assert.equal(shared.kind, "folder");
  assert.equal(shared.name, "shared");
  assert.equal(shared.depth, 0);
  assert.equal(shared.count, 3);
  assert.equal(collectTreeLeaves(shared).length, 3);

  // src stays depth 1 because it branches into androidHostTest and commonTest
  const src = shared.children[0]!;
  assert.equal(src.kind, "folder");
  assert.equal(src.name, "src");
  assert.equal(src.depth, 1);

  // Deep single-child chains compact cleanly into depth 2 (instead of depth 7!)
  const androidChain = src.children[0]!;
  assert.equal(androidChain.kind, "folder");
  assert.equal(androidChain.name, "androidHostTest/kotlin/com/escodro/alkaa");
  assert.deepEqual(androidChain.segments, ["androidHostTest", "kotlin", "com", "escodro", "alkaa"]);
  assert.equal(androidChain.depth, 2);
  assert.equal(androidChain.children[0]!.depth, 3);

  const commonChain = src.children[1]!;
  assert.equal(commonChain.kind, "folder");
  assert.equal(commonChain.name, "commonTest/kotlin/com/escodro/alkaa/fake");
  assert.equal(commonChain.depth, 2);
  assert.equal(commonChain.children[0]!.depth, 3);

  // Uncompacted mode still available when explicitly requested
  const expanded = buildNestedTree(kotlinFiles, (f) => f.path, "raw", { compactFolders: false });
  assert.equal(expanded[0]!.kind, "folder");
  assert.equal(expanded[0]!.name, "config");

  // Nested branches compact single-child prefixes cleanly too
  const branchTree = buildNestedTree(
    ["main", "feature/auth/login", "feature/auth/logout", "feature/ui", "bugfix/net/retry"],
    (b) => b,
    "local",
  );
  assert.equal(branchTree[0]!.kind, "folder");
  assert.equal(branchTree[0]!.name, "bugfix/net");
  assert.equal(branchTree[1]!.kind, "folder");
  assert.equal(branchTree[1]!.name, "feature");
  assert.equal(branchTree[1]!.count, 3);
  assert.equal(branchTree[2]!.kind, "leaf");
  assert.equal(branchTree[2]!.name, "main");
});

test("computeCommitGraph frees lanes for external/filtered parents and reports true parallel laneCount", () => {
  // 25 filtered commits whose parents are not in the visible window -> must stay 1 lane wide
  const filteredCommits: CommitItem[] = Array.from({ length: 25 }, (_, i) => ({
    hash: `match-${i}`,
    shortHash: `m${i}`,
    parents: [`outside-parent-${i}`],
    authorName: "Alice",
    authorEmail: "alice@example.com",
    authorDate: 10000 - i * 10,
    subject: `perf: filtered match #${i}`,
    body: "",
    refs: [],
  }));
  const filteredGraph = computeCommitGraph(filteredCommits);
  assert.equal(filteredGraph[0]!.laneCount, 1);
  for (const row of filteredGraph) {
    assert.equal(row.lane, 0);
    assert.equal(row.outgoingLanes.length, 0);
    assert.equal(row.hasExternalParent, true);
  }

  // 15 genuinely parallel active branches all converging onto a shared base commit inside the window
  const parallelCommits: CommitItem[] = [
    ...Array.from({ length: 15 }, (_, i) => ({
      hash: `tip-${i}`,
      shortHash: `t${i}`,
      parents: [`mid-${i}`],
      authorName: "Dev",
      authorEmail: "dev@example.com",
      authorDate: 5000 - i,
      subject: `feat: branch ${i}`,
      body: "",
      refs: [{ name: `feat/b-${i}`, kind: "local" as const }],
    })),
    ...Array.from({ length: 15 }, (_, i) => ({
      hash: `mid-${i}`,
      shortHash: `d${i}`,
      parents: ["base"],
      authorName: "Dev",
      authorEmail: "dev@example.com",
      authorDate: 4000 - i,
      subject: `feat: branch ${i} base`,
      body: "",
      refs: [],
    })),
    {
      hash: "base",
      shortHash: "base",
      parents: [],
      authorName: "Dev",
      authorEmail: "dev@example.com",
      authorDate: 1000,
      subject: "chore: root",
      body: "",
      refs: [{ name: "main", kind: "head" }],
    },
  ];
  const parallelGraph = computeCommitGraph(parallelCommits);
  assert.equal(parallelGraph[0]!.laneCount, 15);
  assert.equal(parallelGraph.at(-1)!.lane, 0);
});
