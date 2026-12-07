import assert from "node:assert/strict";
import test from "node:test";
import { preferences, preferencesSchema } from "../shared/settings";
import {
  extractStepsFromToolCall,
  formatPillPresentation,
  formatStepsMarkdown,
  formatStepsSummaryLine,
  isStepToolName,
  matchesProvider,
  parseStepsPayload,
  parseStepStatus,
  summarizeSteps,
  type StepItem,
} from "../shared/steps";

test("settings schema parses empty object with sensible defaults", () => {
  const defaults = preferencesSchema.parse({});
  assert.deepEqual(defaults, {
    pillStyle: "compact",
    hideWhenAllDone: false,
    timelineMode: "compact",
    providerScope: "antigravity",
  });
  assert.equal(preferences.id, "agy-steps-preferences");
  assert.equal(preferences.scope, "host");
  assert.equal(preferences.version, 1);
});

test("matchesProvider scopes to antigravity/agy variants by default and supports all", () => {
  for (const matched of [
    "antigravity",
    "ANTIGRAVITY",
    "antigravity/gemini-4-neon",
    "antigravity-work",
    "antigravity_pro",
    "agy",
    "agy-fast",
    "agy/flash",
  ]) {
    assert.equal(matchesProvider(matched, "antigravity"), true, matched);
  }
  for (const ignored of ["pi", "claude", "codex", "opencode", "my-antigravity", "", null, undefined]) {
    assert.equal(matchesProvider(ignored, "antigravity"), false, String(ignored));
  }
  assert.equal(matchesProvider("pi", "all"), true);
  assert.equal(matchesProvider("custom-profile", "all"), true);
});

test("isStepToolName recognizes update_steps and namespaced variants only", () => {
  for (const name of [
    "update_steps",
    "UPDATE_STEPS",
    "default_api:update_steps",
    "antigravity/update_steps",
    "mcp__agy__update_steps",
    "update-steps",
    "steps",
  ]) {
    assert.equal(isStepToolName(name), true, name);
  }
  for (const name of ["read_file", "run_command", "todo_write", "update_task", ""]) {
    assert.equal(isStepToolName(name), false, name);
  }
});

test("parseStepsPayload supports objects, JSON strings, status aliases, whitespace normalization, and empty clear", () => {
  const parsed = parseStepsPayload({
    steps: [
      { title: "  调研  协议\n细节 ", status: "done" },
      { title: "实现胶囊", status: "in-progress" },
      { title: "兼容已完成", status: "completed" },
      { title: "跳过项", status: "skipped" },
      { title: "失败项", status: "error" },
      { title: "待处理", status: "pending" },
    ],
  });
  assert.deepEqual(parsed, [
    { title: "调研 协议 细节", status: "done" },
    { title: "实现胶囊", status: "in_progress" },
    { title: "兼容已完成", status: "done" },
    { title: "跳过项", status: "skipped" },
    { title: "失败项", status: "failed" },
    { title: "待处理", status: "pending" },
  ]);

  const fromJson = parseStepsPayload(JSON.stringify({ steps: [{ title: "Step 1", status: "pending" }] }));
  assert.deepEqual(fromJson, [{ title: "Step 1", status: "pending" }]);

  assert.deepEqual(parseStepsPayload({ steps: [] }), []);
  assert.equal(parseStepsPayload({ steps: [{ title: "", status: "done" }] }), null);
  assert.equal(parseStepsPayload({ steps: [{ title: "Bad", status: "unknown" }] }), null);
  assert.equal(parseStepsPayload("{ invalid json"), null);
  assert.equal(parseStepsPayload({ notSteps: [] }), null);
  assert.equal(parseStepStatus(123), null);
});

test("extractStepsFromToolCall handles running/completed and ignores failed/canceled or empty running", () => {
  const validSteps: StepItem[] = [
    { title: "分析需求", status: "done" },
    { title: "实现代码", status: "in_progress" },
  ];

  const completed = extractStepsFromToolCall({
    type: "tool_call",
    callId: "c1",
    name: "update_steps",
    status: "completed",
    error: null,
    detail: { type: "unknown", input: { steps: validSteps }, output: null },
  });
  assert.deepEqual(completed, { callId: "c1", toolStatus: "completed", steps: validSteps });

  const running = extractStepsFromToolCall({
    type: "tool_call",
    callId: "c2",
    name: "default_api:update_steps",
    status: "running",
    error: null,
    detail: { type: "unknown", input: { steps: validSteps }, output: null },
  });
  assert.deepEqual(running, { callId: "c2", toolStatus: "running", steps: validSteps });

  // Empty array clears only on completed, not mid-stream running.
  assert.equal(
    extractStepsFromToolCall({
      type: "tool_call",
      callId: "c3",
      name: "update_steps",
      status: "running",
      error: null,
      detail: { type: "unknown", input: { steps: [] }, output: null },
    }),
    null,
  );
  assert.deepEqual(
    extractStepsFromToolCall({
      type: "tool_call",
      callId: "c4",
      name: "update_steps",
      status: "completed",
      error: null,
      detail: { type: "unknown", input: { steps: [] }, output: null },
    }),
    { callId: "c4", toolStatus: "completed", steps: [] },
  );

  // Failed and canceled tool calls are ignored.
  for (const status of ["failed", "canceled"] as const) {
    assert.equal(
      extractStepsFromToolCall({
        type: "tool_call",
        callId: "c5",
        name: "update_steps",
        status,
        error: status === "failed" ? "boom" : null,
        detail: { type: "unknown", input: { steps: validSteps }, output: null },
      }),
      null,
    );
  }
});

test("summarizeSteps, formatPillPresentation, formatStepsSummaryLine, and formatStepsMarkdown", () => {
  const parallelSteps: StepItem[] = [
    { title: "阅读文档", status: "done" },
    { title: "实现前端任务胶囊与超长标题截断检查", status: "in_progress" },
    { title: "编写单元测试", status: "in_progress" },
    { title: "预览宿主验收", status: "pending" },
  ];
  const summary = summarizeSteps(parallelSteps);
  assert.equal(summary.total, 4);
  assert.equal(summary.done, 1);
  assert.equal(summary.inProgress, 2);
  assert.equal(summary.pending, 1);
  assert.equal(summary.percent, 25);
  assert.equal(summary.isAllFinished, false);
  assert.equal(summary.hasFailure, false);

  const detailedPill = formatPillPresentation(parallelSteps, "progress-and-current");
  assert.equal(detailedPill.icon, "ListTodo");
  assert.match(detailedPill.label, /^任务 1\/4 · .*等 2 项$/);

  const compactPill = formatPillPresentation(parallelSteps, "compact");
  assert.equal(compactPill.label, "任务 1/4");

  const finishedSteps: StepItem[] = [
    { title: "A", status: "done" },
    { title: "B", status: "skipped" },
  ];
  const donePill = formatPillPresentation(finishedSteps, "progress-and-current");
  assert.equal(donePill.icon, "SquareCheck");
  assert.equal(donePill.label, "任务 1/2 · 已完成");
  assert.equal(formatStepsSummaryLine(finishedSteps), "1/2 已完成 · 已结束（跳过 1）");

  const failedSteps: StepItem[] = [
    { title: "A", status: "done" },
    { title: "B", status: "failed" },
  ];
  const failPill = formatPillPresentation(failedSteps, "progress-and-current");
  assert.equal(failPill.icon, "TriangleAlert");
  assert.equal(failPill.label, "任务 1/2 · 1 失败");

  const syncErrPill = formatPillPresentation(parallelSteps, "progress-and-current", true);
  assert.equal(syncErrPill.icon, "TriangleAlert");
  assert.equal(syncErrPill.label, "任务 1/4 · 异常");

  assert.equal(
    formatStepsMarkdown([
      { title: "Done", status: "done" },
      { title: "Active", status: "in_progress" },
      { title: "Todo", status: "pending" },
      { title: "Skip", status: "skipped" },
      { title: "Fail", status: "failed" },
    ]),
    [
      "- [x] Done",
      "- [-] Active（进行中）",
      "- [ ] Todo",
      "- [~] Skip（已跳过）",
      "- [!] Fail（失败）",
    ].join("\n"),
  );
});
