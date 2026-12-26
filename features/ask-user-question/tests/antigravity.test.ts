import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { questionnaireSchema, questionnaireTransformer, selectedLabels, answerText } from "../client/transform";
import contribute from "../server/index";
import registerRpc from "../server/rpc";
import contributeSettings from "../server/settings";
import {
  extractAntigravitySessionId,
  isAntigravityProvider,
  parseAntigravityTranscript,
  recoverAntigravity,
  resolveAntigravityDataDir,
} from "../server/antigravity-session";
import { antigravityLookupSchema, timelineSchema } from "../shared/contracts";
import type { Questionnaire } from "../shared/questionnaire";
import { preferences, preferencesSchema } from "../shared/settings";
import {
  antigravityOutputText,
  antigravityQuestions,
  antigravityToolCall,
} from "./fixtures/antigravity";
import type { ToolCall } from "./fixtures/questionnaire";

const transform = (item = antigravityToolCall(), phase: "streaming" | "complete" = "complete") =>
  questionnaireTransformer.transform({ item, phase });

test("antigravity completed ask_question with null output projects to lazy lookup preserving raw questions", () => {
  const source = antigravityToolCall();
  const before = structuredClone(source);
  const projection = transform(source)!;
  assert.equal(projection.items.length, 1);
  const item = projection.items[0]!;
  assert.equal(item.kind, "ask-user-question");
  assert.equal(item.version, 1);
  const parsed = antigravityLookupSchema.parse(item.data);
  assert.equal(parsed.callId, "call_agy_question_1");
  assert.deepEqual(parsed.antigravityQuestions, antigravityQuestions);
  assert.ok(timelineSchema.safeParse(item.data).success);
  assert.deepEqual(source, before);
  assert.deepEqual(projection, transform(source, "streaming"));
  assert.deepEqual(projection, JSON.parse(JSON.stringify(projection)));
});

test("antigravity ask_question with string output parses directly with recommendation normalization, multi-select and custom answers", () => {
  const projection = transform(antigravityToolCall({ questions: antigravityQuestions }, antigravityOutputText))!;
  const data = questionnaireSchema.parse(projection.items[0]!.data);
  assert.equal(data.questions.length, 3);
  assert.deepEqual(data.questions[0]!.options, [
    { label: "混合双轨：直解优先 + 展开按需只读恢复", recommended: true },
    { label: "纯客户端零读盘：仅展示题目与候选选项" },
    { label: "仅直解已有输出" },
  ]);
  assert.equal(data.questions[1]!.multiSelect, true);
  assert.equal(data.questions[0]!.multiSelect, undefined);
  assert.equal(data.result.cancelled, false);
  assert.deepEqual(data.result.answers.map(({ questionIndex, kind, answer, selected }) => ({
    questionIndex, kind, answer, selected,
  })), [
    { questionIndex: 0, kind: "option", answer: "混合双轨：直解优先 + 展开按需只读恢复", selected: undefined },
    {
      questionIndex: 1,
      kind: "multi",
      answer: "顺便核对长文本换行",
      selected: ["宽屏与窄屏布局", "深浅色主题, 含高对比度"],
    },
    { questionIndex: 2, kind: "custom", answer: "需要新增 Antigravity 数据目录覆写", selected: undefined },
  ]);
  assert.deepEqual(selectedLabels(data.result.answers[0]), ["混合双轨：直解优先 + 展开按需只读恢复"]);
  assert.deepEqual(selectedLabels(data.result.answers[1]), ["宽屏与窄屏布局", "深浅色主题, 含高对比度"]);
  assert.deepEqual(selectedLabels(data.result.answers[2]), []);
  assert.equal(answerText(data.result.answers[1]!), "宽屏与窄屏布局、深浅色主题, 含高对比度、顺便核对长文本换行");
});

test("antigravity supports 5+ questions, 5+ options, repeated headers, skipped and cancelled outputs", () => {
  const fiveQuestions = Array.from({ length: 5 }, (_, index) => ({
    question: `问题 ${index + 1}`,
    options: ["(Recommended) A", "B", "C", "D", "E"],
  }));
  const repeatedHeaders = [
    "Created At: 2026-12-01T13:00:00+08:00",
    "Completed At: 2026-12-01T13:07:22+08:00",
    "Created At: 2026-12-01T13:00:00+08:00",
    "Completed At: 2026-12-01T13:07:22+08:00",
    "A1: (Recommended) A",
    "A2: User Skipped",
    "A3: C",
    "A4: User Skipped",
    "A5: 自定义多行\n第二行",
  ].join("\n");
  const data = questionnaireSchema.parse(transform(antigravityToolCall({ questions: fiveQuestions }, repeatedHeaders))!.items[0]!.data);
  assert.equal(data.questions.length, 5);
  assert.equal(data.questions[0]!.options.length, 5);
  assert.deepEqual(data.result.skipped, [1, 3]);
  assert.deepEqual(data.result.answers.map((entry) => [entry.questionIndex, entry.kind, entry.answer]), [
    [0, "option", "A"],
    [2, "option", "C"],
    [4, "custom", "自定义多行\n第二行"],
  ]);

  const allSkipped = questionnaireSchema.parse(
    transform(antigravityToolCall({ questions: fiveQuestions.slice(0, 2) }, "A1: User Skipped\nA2: User Skipped"))!.items[0]!.data,
  );
  assert.deepEqual(allSkipped.result, { answers: [], cancelled: false, skipped: [0, 1] });

  const cancelled = questionnaireSchema.parse(
    transform(antigravityToolCall({ questions: fiveQuestions.slice(0, 1) }, "Created At: x\nStep was canceled"))!.items[0]!.data,
  );
  assert.deepEqual(cancelled.result, { answers: [], cancelled: true });
});

test("antigravity avoids false highlights on duplicate options and colliding Recommended labels", () => {
  const duplicateInput = {
    questions: [
      { question: "同名选项？", options: ["本地", "本地"] },
      { question: "多选同名？", is_multi_select: true, options: ["本地", "本地", "远程"] },
      { question: "推荐撞名？", options: ["(Recommended) 本地", "本地"] },
      { question: "嵌套推荐撞名？", is_multi_select: true, options: ["A", "(Recommended) A", "(Recommended) (Recommended) A"] },
    ],
  };
  const output = "A1: 本地\nA2: 本地, 远程\nA3: (Recommended) 本地\nA4: (Recommended) A";
  const data = questionnaireSchema.parse(transform(antigravityToolCall(duplicateInput, output))!.items[0]!.data);
  assert.equal(data.result.answers[0]!.kind, "unspecified");
  assert.deepEqual(selectedLabels(data.result.answers[0]), []);
  assert.equal(data.result.answers[1]!.kind, "unspecified");
  assert.deepEqual(selectedLabels(data.result.answers[1]), []);
  // When stripping (Recommended) would collide with "本地", keep raw labels distinct so only the chosen one highlights.
  assert.deepEqual(data.questions[2]!.options, [{ label: "(Recommended) 本地" }, { label: "本地" }]);
  assert.equal(data.result.answers[2]!.kind, "option");
  assert.equal(data.result.answers[2]!.answer, "(Recommended) 本地");
  assert.deepEqual(selectedLabels(data.result.answers[2]), ["(Recommended) 本地"]);
  // Cascading (Recommended) collisions must also stay distinct across all three options.
  assert.deepEqual(data.questions[3]!.options, [
    { label: "A" },
    { label: "(Recommended) A" },
    { label: "(Recommended) (Recommended) A" },
  ]);
  assert.equal(data.result.answers[3]!.kind, "multi");
  assert.deepEqual(selectedLabels(data.result.answers[3]), ["(Recommended) A"]);
});

test("antigravity rejects non-completed status, malformed inputs, ambiguous answer delimiters and oversized lookups", () => {
  for (const status of ["running", "failed", "canceled"] as const) {
    assert.equal(transform(antigravityToolCall({ questions: antigravityQuestions }, null, { status } as Partial<ToolCall>)), undefined);
  }
  for (const input of [
    null,
    {},
    { questions: [] },
    { questions: [{ question: "  ", options: ["A"] }] },
    { questions: [{ question: "Q1", options: [] }] },
    { questions: [{ question: "Q1", options: ["  "] }] },
    { questions: Array.from({ length: 65 }, (_, i) => ({ question: `Q${i}`, options: ["A"] })) },
    { questions: [{ question: "超大", options: ["x".repeat(262_145)] }] },
  ]) {
    assert.equal(transform(antigravityToolCall(input, null)), undefined);
  }
  // Ambiguous delimiter inside answer falls back to native instead of mis-splitting.
  const twoQs = { questions: [{ question: "一", options: ["甲"] }, { question: "二", options: ["乙"] }] };
  assert.equal(transform(antigravityToolCall(twoQs, "A1: 前\nA2: 中\nA2: 后")), undefined);
  assert.equal(transform(antigravityToolCall(twoQs, "不是答案格式")), undefined);
  assert.equal(transform(antigravityToolCall(twoQs, { unexpected: true })), undefined);
});

test("settings schema parses empty object to default and rejects relative or control-char data dirs", () => {
  assert.equal(preferences.id, "ask-user-question-preferences");
  assert.equal(preferences.scope, "host");
  assert.equal(preferences.version, 1);
  assert.deepEqual(preferencesSchema.parse({}), { antigravityDataDir: "" });
  assert.deepEqual(preferencesSchema.parse({ antigravityDataDir: "/opt/agy-home" }), { antigravityDataDir: "/opt/agy-home" });
  assert.deepEqual(preferencesSchema.parse({ antigravityDataDir: "~/custom-agy" }), { antigravityDataDir: "~/custom-agy" });
  for (const bad of ["relative/path", "../escape", "/bad\0path", "/bad\npath", "   relative"]) {
    assert.equal(preferencesSchema.safeParse({ antigravityDataDir: bad }).success, false, `expected invalid: ${JSON.stringify(bad)}`);
  }
});

const agyTranscript = (...entries: unknown[]) =>
  entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";

test("parseAntigravityTranscript pairs FIFO tool calls across multi-tool turns and ignores unrelated or failed calls", () => {
  const otherQuestions = [{ question: "另一轮问题？", options: ["甲", "乙"] }];
  const transcript = agyTranscript(
    { step_index: 1, type: "USER_INPUT", status: "DONE", content: "hi" },
    // Earlier failed attempt with identical questions had no GENERIC result before next planner step.
    { step_index: 2, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "ask_question", args: { questions: antigravityQuestions } }] },
    { step_index: 3, type: "USER_INPUT", status: "DONE", content: "retry" },
    // Failed GENERIC step with ERROR status must not block a subsequent clean completion.
    { step_index: 4, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "ask_question", args: { questions: antigravityQuestions } }] },
    { step_index: 5, type: "GENERIC", status: "ERROR", content: "Tool failed" },
    // Multi-tool planner turn: read_file precedes ask_question, then another distinct ask_question later.
    {
      step_index: 6,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      tool_calls: [
        { name: "read_file", args: { Path: "/tmp/a.ts" } },
        { name: "ask_question", args: { questions: antigravityQuestions } },
      ],
    },
    { step_index: 7, type: "GENERIC", status: "DONE", content: "Created At: x\nShowing lines 1-5" },
    { step_index: 8, type: "GENERIC", status: "DONE", content: antigravityOutputText },
    {
      step_index: 9,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      tool_calls: [{ name: "ask_question", args: { questions: JSON.stringify(otherQuestions) } }],
    },
    { step_index: 10, type: "GENERIC", status: "DONE", content: "Created At: x\nA1: 乙" },
  );

  const recovered = parseAntigravityTranscript(transcript, antigravityQuestions)!;
  assert.equal(recovered.questions.length, 3);
  assert.equal(recovered.result.answers[0]!.answer, "混合双轨：直解优先 + 展开按需只读恢复");
  assert.deepEqual(recovered.result.answers[1]!.selected, ["宽屏与窄屏布局", "深浅色主题, 含高对比度"]);

  // Second distinct ask_question in the same session recovers independently (even with stringified args).
  const second = parseAntigravityTranscript(transcript, otherQuestions)!;
  assert.equal(second.result.answers[0]!.kind, "option");
  assert.equal(second.result.answers[0]!.answer, "乙");

  // Tolerate half-written trailing line, reject corrupted mid-file line.
  assert.deepEqual(parseAntigravityTranscript(transcript + '{"step_index":11', antigravityQuestions), recovered);
  assert.equal(parseAntigravityTranscript(transcript + "{broken}\n" + '{"step_index":12}\n', antigravityQuestions), null);
});

test("parseAntigravityTranscript fails closed on duplicate identical questions or oversized payload", () => {
  const duplicate = agyTranscript(
    { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "ask_question", args: { questions: antigravityQuestions } }] },
    { step_index: 2, type: "GENERIC", status: "DONE", content: antigravityOutputText },
    { step_index: 3, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "ask_question", args: { questions: antigravityQuestions } }] },
    { step_index: 4, type: "GENERIC", status: "DONE", content: "A1: 仅直解已有输出\nA2: 配置页保存与冲突\nA3: 需要额外配置项" },
  );
  assert.equal(parseAntigravityTranscript(duplicate, antigravityQuestions), null);

  // One valid DONE completion plus one ambiguous/unparseable DONE completion for the same questions must still fail closed.
  const twoQs = [{ question: "一", options: ["甲"] }, { question: "二", options: ["乙"] }];
  const mixedValidAndAmbiguous = agyTranscript(
    { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "ask_question", args: { questions: twoQs } }] },
    { step_index: 2, type: "GENERIC", status: "DONE", content: "A1: 甲\nA2: 乙" },
    { step_index: 3, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "ask_question", args: { questions: twoQs } }] },
    { step_index: 4, type: "GENERIC", status: "DONE", content: "A1: 前\nA2: 中\nA2: 后" },
  );
  assert.equal(parseAntigravityTranscript(mixedValidAndAmbiguous, twoQs), null);

  const hugeAnswer = "x".repeat(1024 * 1024);
  const single = [{ question: "大回答？", options: ["A"] }];
  const oversized = agyTranscript(
    { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "ask_question", args: { questions: single } }] },
    { step_index: 2, type: "GENERIC", status: "DONE", content: `A1: ${hugeAnswer}` },
  );
  assert.equal(parseAntigravityTranscript(oversized, single), null);
});

test("provider prefix matching, sessionId extraction and data dir resolution enforce host safety boundaries", () => {
  for (const valid of ["antigravity", "agy", "antigravity/gemini-4-neon", "antigravity-pro", "agy_local"]) {
    assert.equal(isAntigravityProvider(valid), true, valid);
  }
  for (const invalid of [undefined, "", "pi", "claude", "my-antigravity", "strategy"]) {
    assert.equal(isAntigravityProvider(invalid), false, String(invalid));
  }

  assert.equal(
    extractAntigravitySessionId({
      provider: "antigravity",
      sessionId: 'plugin:{"version":1,"data":{"sessionId":"cid-from-str"}}',
      metadata: { pluginProviderPersistence: { version: 1, data: { sessionId: "cid-from-meta" } } },
    }),
    "cid-from-meta",
  );
  assert.equal(
    extractAntigravitySessionId({
      provider: "antigravity",
      sessionId: 'plugin:{"version":1,"data":{"conversationId":"cid-legacy"}}',
    }),
    "cid-legacy",
  );
  assert.equal(
    extractAntigravitySessionId({
      provider: "antigravity",
      sessionId: "plain-safe-id",
    }),
    "plain-safe-id",
  );
  for (const bad of ["../escape", "a/b", "a\\b", "..", ".", "bad\0id", ""]) {
    assert.equal(
      extractAntigravitySessionId({
        provider: "antigravity",
        sessionId: bad,
        metadata: { pluginProviderPersistence: { version: 1, data: { sessionId: bad } } },
      }),
      null,
      `should reject ${JSON.stringify(bad)}`,
    );
  }

  assert.equal(resolveAntigravityDataDir("/custom/agy", { ANTIGRAVITY_HOME: "/env/agy" }, "/Users/dev"), "/custom/agy");
  assert.equal(resolveAntigravityDataDir("~/my-agy", { ANTIGRAVITY_HOME: "/env/agy" }, "/Users/dev"), "/Users/dev/my-agy");
  assert.equal(resolveAntigravityDataDir("", { ANTIGRAVITY_HOME: "/env/agy" }, "/Users/dev"), "/env/agy");
  assert.equal(resolveAntigravityDataDir("", {}, "/Users/dev"), "/Users/dev/.gemini/antigravity-cli");
  assert.equal(resolveAntigravityDataDir("relative/path", {}, "/Users/dev"), null);
});

test("recoverAntigravity uses host persistence, live settings override, drift detection and safe bounded disk reads", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zeonest-agy-question-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cid = "252af7e6-e3db-4bad-b6e0-b55f0d1d03d5";
  const logsDir = join(dir, "brain", cid, ".system_generated", "logs");
  await mkdir(logsDir, { recursive: true });
  await writeFile(
    join(logsDir, "transcript_full.jsonl"),
    agyTranscript(
      { step_index: 10, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "ask_question", args: { questions: antigravityQuestions } }] },
      { step_index: 11, type: "GENERIC", status: "DONE", content: antigravityOutputText },
    ),
  );

  let persistence: Record<string, unknown> = {
    provider: "antigravity",
    sessionId: `plugin:${JSON.stringify({ version: 1, data: { sessionId: cid } })}`,
    metadata: { pluginProviderPersistence: { version: 1, data: { sessionId: cid } } },
  };
  const makePaseo = () => ({
    agents: {
      ref: (id: string) => {
        assert.equal(id, "agent-agy");
        return {
          refresh: async () => ({ agent: { persistence } }),
          current: () => ({ persistence }),
        };
      },
    },
  }) as unknown as Pick<PaseoApi, "agents">;

  const req = { agentId: "agent-agy", callId: "call_agy_question_1", antigravityQuestions };

  // Live settings override takes effect immediately via server/settings.ts without reload.
  let storedDir = "/nonexistent-dir-initially";
  let settingsStatus: "ready" | "invalid" = "ready";
  const settingsServer = {
    registerSettings(definition: typeof preferences) {
      assert.equal(definition.id, "ask-user-question-preferences");
      return {
        read: async () =>
          settingsStatus === "ready"
            ? { status: "ready" as const, revision: "rev-1", values: { antigravityDataDir: storedDir } }
            : { status: "invalid" as const, revision: "rev-bad", error: "corrupt" },
        subscribe: () => () => {},
      };
    },
  } as unknown as PluginServerContext;
  const stopSettings = contributeSettings(settingsServer);
  t.after(() => { stopSettings(); });

  assert.equal(await recoverAntigravity(makePaseo(), req, () => {}), null);
  storedDir = dir;
  const recovered = await recoverAntigravity(makePaseo(), req, () => {});
  assert.ok(recovered);
  assert.equal(recovered.result.answers[0]!.answer, "混合双轨：直解优先 + 展开按需只读恢复");

  // Invalid stored settings fall back to auto-detect (ANTIGRAVITY_HOME).
  settingsStatus = "invalid";
  const viaEnv = await recoverAntigravity(makePaseo(), req, () => {}, { env: { ANTIGRAVITY_HOME: dir } });
  assert.ok(viaEnv);
  settingsStatus = "ready";

  // Concurrent session drift during read returns null (both sessionId change and provider change with same sessionId).
  const driftedSession = await recoverAntigravity(makePaseo(), req, () => {}, {
    read: async () => {
      persistence = {
        provider: "antigravity",
        sessionId: "other-session-id",
        metadata: { pluginProviderPersistence: { version: 1, data: { sessionId: "other-session-id" } } },
      };
      return agyTranscript(
        { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "ask_question", args: { questions: antigravityQuestions } }] },
        { step_index: 2, type: "GENERIC", status: "DONE", content: antigravityOutputText },
      );
    },
  });
  assert.equal(driftedSession, null);

  persistence = {
    provider: "antigravity",
    sessionId: `plugin:${JSON.stringify({ version: 1, data: { sessionId: cid } })}`,
    metadata: { pluginProviderPersistence: { version: 1, data: { sessionId: cid } } },
  };
  const driftedProvider = await recoverAntigravity(makePaseo(), req, () => {}, {
    read: async () => {
      persistence = {
        provider: "agy_local",
        sessionId: `plugin:${JSON.stringify({ version: 1, data: { sessionId: cid } })}`,
        metadata: { pluginProviderPersistence: { version: 1, data: { sessionId: cid } } },
      };
      return agyTranscript(
        { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "ask_question", args: { questions: antigravityQuestions } }] },
        { step_index: 2, type: "GENERIC", status: "DONE", content: antigravityOutputText },
      );
    },
  });
  assert.equal(driftedProvider, null);

  // Non-antigravity provider or traversal session ID never touches disk.
  let diskReads = 0;
  for (const badPersistence of [
    { provider: "pi", sessionId: cid },
    { provider: "antigravity", sessionId: "../escape", metadata: { pluginProviderPersistence: { version: 1, data: { sessionId: "../escape" } } } },
  ]) {
    persistence = badPersistence;
    assert.equal(
      await recoverAntigravity(makePaseo(), req, () => {}, {
        read: async () => { diskReads++; return null; },
      }),
      null,
    );
  }
  assert.equal(diskReads, 0);

  // Projectless/managed workspaces return null from handle.refresh() on Paseo 0.22.x; recover falls back to timeline.refetch.
  const managedPersistence = {
    provider: "antigravity",
    sessionId: `plugin:${JSON.stringify({ version: 1, data: { sessionId: cid } })}`,
    metadata: { pluginProviderPersistence: { version: 1, data: { sessionId: cid } } },
  };
  let cachedCurrent: { persistence: typeof managedPersistence } | null = null;
  let timelineCalls = 0;
  const managedPaseo = {
    agents: {
      ref: () => ({
        refresh: async () => null,
        timeline: {
          refetch: async (options: { direction: string; limit: number }) => {
            timelineCalls++;
            assert.deepEqual(options, { direction: "tail", limit: 1 });
            cachedCurrent = { persistence: managedPersistence };
            return { agent: cachedCurrent };
          },
        },
        current: () => cachedCurrent,
      }),
    },
  } as unknown as Pick<PaseoApi, "agents">;
  const managedRecovered = await recoverAntigravity(managedPaseo, req, () => {});
  assert.equal(timelineCalls, 1);
  assert.ok(managedRecovered);
  assert.equal(managedRecovered.result.answers[0]!.answer, "混合双轨：直解优先 + 展开按需只读恢复");

  // timeline.refetch failure after refresh() === null fails safely and still honors check().
  const failingManagedPaseo = {
    agents: {
      ref: () => ({
        refresh: async () => null,
        timeline: { refetch: async () => { throw new Error("network error"); } },
        current: () => null,
      }),
    },
  } as unknown as Pick<PaseoApi, "agents">;
  assert.equal(await recoverAntigravity(failingManagedPaseo, req, () => {}), null);
  let stoppedDuringFallback = false;
  await assert.rejects(
    recoverAntigravity(
      {
        agents: {
          ref: () => ({
            refresh: async () => null,
            timeline: {
              refetch: async () => {
                stoppedDuringFallback = true;
                throw new Error("aborted");
              },
            },
            current: () => null,
          }),
        },
      } as unknown as Pick<PaseoApi, "agents">,
      req,
      () => { if (stoppedDuringFallback) throw new Error("stopped"); },
    ),
    /stopped/,
  );

  // Stop between refreshAgentPersistence settling and caller resuming must block readPrefs and disk reads.
  let releaseAgy!: (value: { agent: { persistence: typeof managedPersistence } }) => void;
  let agyMicroStopped = false;
  let agyPrefsReads = 0;
  let agyDiskReads = 0;
  const agyMicroRecover = recoverAntigravity(
    {
      agents: {
        ref: () => ({
          refresh: () => new Promise((resolve) => { releaseAgy = resolve; }),
          current: () => ({ persistence: managedPersistence }),
        }),
      },
    } as unknown as Pick<PaseoApi, "agents">,
    req,
    () => { if (agyMicroStopped) throw new Error("stopped"); },
    {
      readPrefs: async () => { agyPrefsReads++; return { antigravityDataDir: dir }; },
      read: async () => { agyDiskReads++; return null; },
    },
  );
  releaseAgy({ agent: { persistence: managedPersistence } });
  queueMicrotask(() => { agyMicroStopped = true; });
  await assert.rejects(agyMicroRecover, /stopped/);
  assert.equal(agyPrefsReads, 0);
  assert.equal(agyDiskReads, 0);
});

test("server/rpc registers recover-antigravity synchronously and enforces activation and late-generation guards", async () => {
  const handlers = new Map<string, (input: unknown, context: { paseo: Pick<PaseoApi, "agents"> }) => Promise<Questionnaire | null>>();
  const context = {
    handle(contract: { name: string }, callback: (input: unknown, context: { paseo: Pick<PaseoApi, "agents"> }) => Promise<Questionnaire | null>) {
      handlers.set(contract.name, callback);
    },
  } as unknown as PluginServerContext;
  const stopRpc = registerRpc(context);
  const agyHandler = handlers.get("zeonest.ask-user-question.recover-antigravity");
  assert.ok(handlers.has("zeonest.ask-user-question.recover"));
  assert.ok(agyHandler);

  const req = { agentId: "agent-agy", callId: "call_1", antigravityQuestions };
  let releaseRefresh!: () => void;
  const waitingPaseo = {
    agents: {
      ref: () => ({
        refresh: () => new Promise<null>((resolve) => { releaseRefresh = () => resolve(null); }),
      }),
    },
  } as unknown as Pick<PaseoApi, "agents">;

  await assert.rejects(agyHandler(req, { paseo: waitingPaseo }), /未启用或已停止/);
  const stopLive = contribute(context);
  const inFlight = agyHandler(req, { paseo: waitingPaseo });
  stopLive();
  const stopNext = contribute(context);
  releaseRefresh();
  await assert.rejects(inFlight, /已停止/);
  stopRpc();
  await assert.rejects(agyHandler(req, { paseo: waitingPaseo }), /已停止/);
  stopNext();
});
