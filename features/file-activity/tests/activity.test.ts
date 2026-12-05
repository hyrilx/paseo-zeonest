import assert from "node:assert/strict";
import test from "node:test";
import {
  findLatestActiveTurn,
  formatTurnSummarySuffix,
  groupActivitiesByFile,
  kinds,
  mergeRecords,
  projectActivity,
  resolveDisplayPath,
  selectActivities,
  summarizeTurns,
} from "../client/activity";
import { record, tool, unknown, user } from "./fixtures/timeline";

test("native reads retain requested ranges, edits are fragment diffs, ambiguous writes are not called creates", () => {
  const projection = projectActivity([
    user(1, "t1"),
    record(tool("r", { type: "read", filePath: "/a", offset: 20, limit: 5, content: "lines" }), 2, "t1"),
    record(tool("e", { type: "edit", filePath: "/a", oldString: "old\n", newString: "new\n" }), 3, "t1"),
    user(4, "t2", "继续"),
    record(tool("w", { type: "write", filePath: "/b", content: "" }), 5, "t2"),
  ]);
  assert.equal(projection.turns.length, 2);
  assert.match(projection.activities[0]!.range!, /20.*5/);
  assert.equal(projection.activities[0]!.rangeShort, "L20–24");
  assert.equal(projection.activities[0]!.lineStart, 20);
  assert.equal(projection.activities[0]!.lineEnd, 24);
  assert.equal(projection.activities[0]!.content, "lines");
  assert.match(projection.activities[1]!.diff!, /-old\n\+new/);
  assert.equal(projection.activities[1]!.isSnippetDiff, true);
  assert.equal(projection.activities[1]!.additions, 1);
  assert.equal(projection.activities[1]!.deletions, 1);
  assert.match(projection.activities[1]!.note!, /片段/);
  assert.equal(projection.activities[2]!.kind, "edit");
  assert.equal(projection.activities[2]!.content, "");
  assert.match(projection.activities[2]!.note!, /新增或覆盖/);
});

test("apply_patch expands multi-file create/edit/delete and move without filesystem reads", () => {
  const patch =
    "*** Begin Patch\n*** Add File: new file.txt\n+hello\n+world\n*** Update File: old.txt\n*** Move to: moved.txt\n@@\n-old\n+new\n*** Delete File: gone.txt\n*** End Patch";
  const projection = projectActivity([user(0), record(unknown("patch", "functions.apply_patch", { patch }), 1)]);
  assert.deepEqual(
    projection.activities.map((activity) => [activity.kind, activity.path]),
    [
      ["create", "new file.txt"],
      ["edit", "old.txt"],
      ["delete", "gone.txt"],
    ],
  );
  assert.equal(projection.activities[0]!.content, "hello\nworld\n");
  assert.equal(projection.activities[0]!.additions, 2);
  assert.match(projection.activities[1]!.diff!, /-old/);
  assert.equal(projection.activities[1]!.movedTo, "moved.txt");
  assert.match(projection.activities[1]!.note!, /moved.txt/);
  assert.equal(projection.activities[2]!.content, undefined);
});

test("unified patches identify dev/null adds/deletes, preserve no-newline markers and extract file line numbers", () => {
  const diff =
    "--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+x\n\\ No newline at end of file\n--- a/b.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n--- a/c.ts\n+++ b/c.ts\n@@ -10,2 +12,3 @@\n keep\n-bad\n+good1\n+good2\n";
  const activities = projectActivity([record(tool("p", { type: "edit", filePath: "ignored", unifiedDiff: diff }), 1)]).activities;
  assert.deepEqual(
    activities.map((activity) => activity.kind),
    ["create", "delete", "edit"],
  );
  assert.equal(activities[0]!.content, "x");
  assert.equal(activities[1]!.path, "b.txt");
  assert.match(activities[1]!.diff!, /-old/);
  assert.equal(activities[2]!.lineStart, 12);
  assert.equal(activities[2]!.lineEnd, 14);
  assert.equal(activities[2]!.additions, 2);
  assert.equal(activities[2]!.deletions, 1);
  assert.equal(activities[2]!.isSnippetDiff, undefined);
});

test("Pi-style and common MCP unknown tools support edits arrays, str_replace, view_file, write_to_file and failed errors", () => {
  const failedTool = tool("fail", { type: "edit", filePath: "err.ts", oldString: "a", newString: "b" }, "failed");
  const activities = projectActivity([
    record(unknown("e", "functions.edit", { path: "x", edits: [{ oldText: "a", newText: "b" }, { oldText: "b", newText: "c" }] }), 1),
    record(unknown("r", "read_file", { file_path: "x", start_line: 0, end_line: 3 }, { content: [{ type: "text", text: "abc" }] }), 2),
    record(unknown("c", "create_file", { path: "empty", content: "" }), 3),
    record(unknown("d", "delete_file", { path: "gone" }), 4),
    record(unknown("v", "view_file", { AbsolutePath: "/repo/doc.md", StartLine: 5, EndLine: 15 }, "hello"), 5),
    record(unknown("sr", "str_replace_editor", { path: "/repo/a.ts", old_str: "foo", new_str: "bar" }), 6),
    record(unknown("wf", "write_to_file", { TargetFile: "/repo/b.ts", CodeContent: "export {};\n" }), 7),
    record(failedTool, 8),
  ]).activities;
  assert.equal(activities.length, 9);
  assert.match(activities[0]!.diff!, /-a/);
  assert.match(activities[1]!.diff!, /\+c/);
  assert.match(activities[2]!.range!, /0–3/);
  assert.equal(activities[2]!.content, "abc");
  assert.equal(activities[3]!.content, "");
  assert.equal(activities[4]!.kind, "delete");
  assert.equal(activities[5]!.path, "/repo/doc.md");
  assert.equal(activities[5]!.lineStart, 5);
  assert.equal(activities[5]!.lineEnd, 15);
  assert.equal(activities[6]!.additions, 1);
  assert.equal(activities[7]!.content, "export {};\n");
  assert.equal(activities[8]!.errorMessage, "test failure");
});

test("local search emits one activity per returned path; web/shell and unknown commands are not guessed", () => {
  const activities = projectActivity([
    record(tool("s", { type: "search", query: "symbol", filePaths: ["a", "b", "a"], numMatches: 4 }), 1),
    record(tool("web", { type: "search", query: "url", toolName: "web_search", filePaths: ["https://a"] }), 2),
    record(tool("bash", { type: "shell", command: "rm a; cat b", exitCode: 0 }), 3),
    record(unknown("x", "unrecognized", { path: "a", content: "x" }), 4),
    record(tool("remote", { type: "read", filePath: "https://a" }), 5),
  ]).activities;
  assert.deepEqual(
    activities.map((item) => item.path),
    ["a", "b"],
  );
  assert.match(activities[0]!.range!, /symbol/);
  assert.equal(activities[0]!.searchQuery, "symbol");
  assert.match(activities[0]!.note!, /4 处命中/);
});

test("tool lifecycle deduplicates callId, keeps first order/turn and missing detail from running item", () => {
  const entries = [
    user(1, "first"),
    record(tool("r", { type: "read", filePath: "x", offset: 10 }, "running"), 2, "first"),
    user(3, "second"),
    record(tool("r", { type: "read", filePath: "x", content: "done" }), 4),
  ];
  const merged = mergeRecords(entries);
  assert.equal(merged.length, 3);
  assert.equal(merged[1]!.updatedSeq, 4);
  const projection = projectActivity(entries);
  assert.equal(projection.activities.length, 1);
  assert.equal(projection.activities[0]!.turnId, "first");
  assert.equal(projection.activities[0]!.status, "completed");
  assert.match(projection.activities[0]!.range!, /10/);
});

test("all/turn/category/status/search filters and every ordering are deterministic", () => {
  const projection = projectActivity([
    user(0, "a"),
    record(unknown("c", "create_file", { path: "/repo/src/z.ts", content: "x\ny\n" }), 1, "a"),
    record(tool("r", { type: "read", filePath: "/repo/src/a.ts" }, "failed"), 2, "a"),
    user(3, "b"),
    record(unknown("d", "delete_file", { path: "/repo/docs/m.md" }), 4, "b"),
  ]);
  const all = kinds.map((kind) => kind.value);
  assert.deepEqual(
    selectActivities(projection, null, all, "time", false, true).map((item) => item.callId),
    ["c", "r", "d"],
  );
  assert.deepEqual(
    selectActivities(projection, null, all, "time", true, true).map((item) => item.callId),
    ["d", "r", "c"],
  );
  assert.deepEqual(
    selectActivities(projection, null, all, "path", false, true).map((item) => item.path),
    ["/repo/docs/m.md", "/repo/src/a.ts", "/repo/src/z.ts"],
  );
  assert.deepEqual(
    selectActivities(projection, null, all, "kind", false, true).map((item) => item.kind),
    ["create", "delete", "read"],
  );
  assert.equal(selectActivities(projection, "a", all, "time", false, false).length, 1);
  assert.equal(selectActivities(projection, null, ["read"], "time", false, true).length, 1);
  assert.equal(selectActivities(projection, null, [], "time", false, true).length, 0);
  // Multi-token search query matches relative display path
  assert.deepEqual(
    selectActivities(projection, null, all, "time", false, true, "src z", "/repo").map((item) => item.callId),
    ["c"],
  );
  assert.deepEqual(
    selectActivities(projection, null, all, "time", false, true, "删除", "/repo").map((item) => item.callId),
    ["d"],
  );
});

test("workspace path normalization, file grouping, and turn summaries work accurately", () => {
  const inside = resolveDisplayPath("/repo/features/a/panel.tsx", "/repo/");
  assert.equal(inside.inWorkspace, true);
  assert.equal(inside.relativePath, "features/a/panel.tsx");
  assert.equal(inside.filename, "panel.tsx");
  assert.equal(inside.directory, "features/a/");

  const outside = resolveDisplayPath("/tmp/other.txt", "/repo");
  assert.equal(outside.inWorkspace, false);
  assert.equal(outside.relativePath, null);
  assert.equal(outside.display, "/tmp/other.txt");

  const rel = resolveDisplayPath("./src/index.ts", "/repo");
  assert.equal(rel.inWorkspace, true);
  assert.equal(rel.relativePath, "src/index.ts");

  const escaped = resolveDisplayPath("../secret.txt", "/repo");
  assert.equal(escaped.inWorkspace, false);
  assert.equal(escaped.relativePath, null);

  const projection = projectActivity([
    user(1, "t1", "修改按钮"),
    record(tool("r1", { type: "read", filePath: "/repo/src/app.ts", offset: 5, limit: 10 }), 2, "t1"),
    record(tool("e1", { type: "edit", filePath: "src/app.ts", oldString: "a\n", newString: "b\nc\n" }), 3, "t1"),
    record(tool("r2", { type: "read", filePath: "/repo/README.md" }), 4, "t1"),
    user(5, "t2", "只聊天"),
  ]);

  const groups = groupActivitiesByFile(projection.activities, "/repo", "path", false);
  assert.equal(groups.length, 2);
  assert.equal(groups[0]!.displayPath.relativePath, "README.md");
  assert.equal(groups[0]!.primaryKind, "read");
  assert.equal(groups[1]!.displayPath.relativePath, "src/app.ts");
  assert.equal(groups[1]!.primaryKind, "edit");
  assert.equal(groups[1]!.activities.length, 2);
  assert.equal(groups[1]!.additions, 2);
  assert.equal(groups[1]!.deletions, 1);

  const summaries = summarizeTurns(projection, true);
  assert.equal(formatTurnSummarySuffix(summaries.get("t1")), "改 1 · 查 2");
  assert.equal(formatTurnSummarySuffix(summaries.get("t2")), "无文件活动");
  assert.equal(findLatestActiveTurn(projection, true, "t2")?.id, "t1");
});

test("missing ranges, malformed patches, huge snippets and absent turn IDs are explicit", () => {
  const projection = projectActivity([
    record(tool("r", { type: "read", filePath: "x" }), 1),
    record(tool("e", { type: "edit", filePath: "x", oldString: "x".repeat(400001), newString: "y" }), 2),
    record(tool("p", { type: "edit", filePath: "x", unifiedDiff: "not a diff" }), 3),
    user(4),
    record(unknown("d", "delete_file", { path: "z" }), 5),
  ]);
  assert.equal(projection.turns[0]!.title, "未归属轮次");
  assert.match(projection.activities[0]!.range!, /未记录/);
  assert.equal(projection.activities[1]!.diff, undefined);
  assert.equal(projection.activities[2]!.diff, "not a diff");
  assert.equal(projection.activities[3]!.turnId, projection.turns[1]!.id);
});

test("rebinds synthetic user turn to host turnId and ignores non-file shell calls for turn creation", () => {
  const projection = projectActivity([
    user(1, undefined, "修复导出"),
    record(tool("sh", { type: "shell", command: "npm test", exitCode: 0 }), 2, "host-turn-1"),
    record(tool("ed", { type: "edit", filePath: "src/math.ts", oldString: "a", newString: "b" }), 3, "host-turn-1"),
    user(4, undefined, "只需总结"),
    record(tool("sh2", { type: "shell", command: "echo ok", exitCode: 0 }), 5, "host-turn-2"),
  ]);
  assert.deepEqual(
    projection.turns.map((turn) => [turn.id, turn.title]),
    [
      ["host-turn-1", "修复导出"],
      ["host-turn-2", "只需总结"],
    ],
  );
  assert.equal(projection.activities.length, 1);
  assert.equal(projection.activities[0]!.turnId, "host-turn-1");
});
