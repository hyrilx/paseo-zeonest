import assert from "node:assert/strict";
import test from "node:test";
import {
  TAB_AUTO_NAMING_METADATA_KEY,
  parseAgentNamingMetadata,
  preferences,
  type TabAutoNamingPreferences,
} from "../shared/settings";
import {
  buildNamingPrompt,
  evaluateAutoNamingEligibility,
  formatTranscriptForNaming,
  normalizeGeneratedTitle,
} from "../shared/prompt";

function defaultConfig(overrides: Partial<TabAutoNamingPreferences> = {}): TabAutoNamingPreferences {
  return {
    ...preferences.schema.parse({}),
    ...overrides,
  };
}

test("preferences schema parses empty object with full defaults and rejects out-of-range fields", () => {
  const defaults = preferences.schema.parse({});
  assert.equal(defaults.engine, "paseo");
  assert.equal(defaults.paseoModelMode, "follow_agent");
  assert.equal(defaults.paseoProviderModel, "");
  assert.equal(defaults.paseoThinkingOptionId, "");
  assert.equal(defaults.httpProtocol, "openai");
  assert.equal(defaults.httpBaseUrl, "");
  assert.equal(defaults.httpModel, "");
  assert.equal(defaults.httpTimeoutMs, 15000);
  assert.equal(defaults.triggerMode, "after_first_turn");
  assert.equal(defaults.periodicIntervalTurns, 3);
  assert.equal(defaults.maxAutoRenames, 3);
  assert.equal(defaults.includeSubagents, false);
  assert.equal(defaults.overwritePolicy, "smart");
  assert.equal(defaults.maxLength, 18);
  assert.equal(defaults.language, "auto");
  assert.equal(defaults.includeEmoji, false);
  assert.equal(defaults.extraPrompt, "");
  assert.equal(defaults.contextTurns, 3);
  assert.equal(defaults.maxContextChars, 4000);

  assert.equal(preferences.schema.safeParse({ maxLength: 5 }).success, false);
  assert.equal(preferences.schema.safeParse({ maxLength: 81 }).success, false);
  assert.equal(preferences.schema.safeParse({ periodicIntervalTurns: 1 }).success, false);
  assert.equal(preferences.schema.safeParse({ periodicIntervalTurns: 21 }).success, false);
  assert.equal(preferences.schema.safeParse({ maxAutoRenames: 0 }).success, false);
  assert.equal(preferences.schema.safeParse({ maxAutoRenames: 11 }).success, false);
  assert.equal(preferences.schema.safeParse({ contextTurns: 0 }).success, false);
  assert.equal(preferences.schema.safeParse({ contextTurns: 11 }).success, false);
  assert.equal(preferences.schema.safeParse({ maxContextChars: 499 }).success, false);
  assert.equal(preferences.schema.safeParse({ maxContextChars: 16001 }).success, false);
  assert.equal(preferences.schema.safeParse({ httpTimeoutMs: 2999 }).success, false);
  assert.equal(preferences.schema.safeParse({ httpTimeoutMs: 60001 }).success, false);
  assert.equal(preferences.schema.safeParse({ extraPrompt: "x".repeat(2001) }).success, false);
});

test("parseAgentNamingMetadata reads valid metadata and safely defaults malformed entries", () => {
  assert.equal(TAB_AUTO_NAMING_METADATA_KEY, "zeonest.tabAutoNaming");
  const empty = parseAgentNamingMetadata(null);
  assert.deepEqual(empty, {
    lastAutoTitle: null,
    namingCount: 0,
    lastNamedTurnCount: 0,
    initialTitleAtCreate: null,
    locked: false,
    updatedAt: null,
  });

  const parsed = parseAgentNamingMetadata({
    [TAB_AUTO_NAMING_METADATA_KEY]: {
      lastAutoTitle: "修复登录态",
      namingCount: 2,
      lastNamedTurnCount: 4,
      initialTitleAtCreate: null,
      locked: true,
      updatedAt: "2026-12-12T00:00:00.000Z",
    },
  });
  assert.equal(parsed.lastAutoTitle, "修复登录态");
  assert.equal(parsed.namingCount, 2);
  assert.equal(parsed.lastNamedTurnCount, 4);
  assert.equal(parsed.locked, true);
});

test("normalizeGeneratedTitle strips think blocks, quotes, prefixes, punctuation and enforces Unicode maxLength", () => {
  const fromReasoning = normalizeGeneratedTitle(
    "<think>先分析一下这段对话，核心是在排查 SQLite 锁表问题</think>\n\n标题：「排查 SQLite 并发锁表问题。」\n补充说明行",
    { maxLength: 18, includeEmoji: false, allowKeepToken: false },
  );
  assert.deepEqual(fromReasoning, { kind: "title", title: "排查 SQLite 并发锁表问题" });

  const truncated = normalizeGeneratedTitle(
    '"重构用户权限与多租户隔离架构设计方案讨论"',
    { maxLength: 12, includeEmoji: false, allowKeepToken: false },
  );
  assert.equal(truncated.kind, "title");
  if (truncated.kind === "title") {
    assert.equal([...truncated.title].length, 12);
    assert.equal(truncated.title, "重构用户权限与多租户隔离");
  }

  const kept = normalizeGeneratedTitle(
    "<think>theme unchanged</think>\nKEEP",
    { maxLength: 18, includeEmoji: false, allowKeepToken: true },
  );
  assert.deepEqual(kept, { kind: "keep" });

  const notKeptWhenDisallowed = normalizeGeneratedTitle(
    "KEEP",
    { maxLength: 18, includeEmoji: false, allowKeepToken: false },
  );
  assert.deepEqual(notKeptWhenDisallowed, { kind: "title", title: "KEEP" });

  const empty = normalizeGeneratedTitle("   <think>only thinking</think>  ", {
    maxLength: 18,
    includeEmoji: false,
    allowKeepToken: false,
  });
  assert.deepEqual(empty, { kind: "empty" });

  const asciiWordTrim = normalizeGeneratedTitle(
    "Title: Refactor authentication middleware pipeline",
    { maxLength: 24, includeEmoji: false, allowKeepToken: false },
  );
  assert.equal(asciiWordTrim.kind, "title");
  if (asciiWordTrim.kind === "title") {
    assert.ok([...asciiWordTrim.title].length <= 24);
    assert.equal(asciiWordTrim.title, "Refactor authentication");
  }
});

test("buildNamingPrompt includes language, maxLength, emoji, extraPrompt, extraInstruction and KEEP instruction in reevaluate mode", () => {
  const config = defaultConfig({
    maxLength: 14,
    language: "zh",
    includeEmoji: true,
    extraPrompt: "使用动宾短语，不要出现系统二字",
  });
  const initial = buildNamingPrompt({
    config,
    transcript: "用户：帮我排查构建超时\n助手：我检查了 esbuild 配置。",
    currentTitle: null,
    mode: "initial",
  });
  assert.match(initial.systemPrompt, /14/);
  assert.match(initial.systemPrompt, /中文/);
  assert.match(initial.systemPrompt, /表情符号|Emoji/i);
  assert.match(initial.systemPrompt, /使用动宾短语/);
  assert.doesNotMatch(initial.systemPrompt, /\bKEEP\b/);

  const reeval = buildNamingPrompt({
    config,
    transcript: "用户：顺便改下 CI 缓存\n助手：已更新 workflow。",
    currentTitle: "排查构建超时",
    mode: "reevaluate",
    extraInstruction: "突出 CI",
  });
  assert.match(reeval.systemPrompt, /\bKEEP\b/);
  assert.match(reeval.userPrompt, /排查构建超时/);
  assert.match(reeval.userPrompt, /突出 CI/);
});

test("formatTranscriptForNaming compresses long code blocks and stays within maxContextChars", () => {
  const hugeCode = "```ts\n" + "const a = 1;\n".repeat(400) + "```";
  const formatted = formatTranscriptForNaming(
    [
      { role: "user", text: "帮我新增 Tab 自动命名功能" },
      { role: "assistant", text: `好的，这是实现代码：\n${hugeCode}` },
      { role: "user", text: "再加上最大字数和附加提示词配置" },
      { role: "assistant", text: "已补充字数上限和附加提示词。" },
    ],
    600,
  );
  assert.ok([...formatted].length <= 600);
  assert.match(formatted, /Tab 自动命名/);
  assert.match(formatted, /附加提示词/);
});

test("evaluateAutoNamingEligibility enforces background, subagent, trigger modes, overwrite policy and manual rename lock", () => {
  const baseMeta = parseAgentNamingMetadata(null);

  // Background agents are never named
  assert.deepEqual(
    evaluateAutoNamingEligibility({
      config: defaultConfig(),
      agentTitle: null,
      metadata: baseMeta,
      turnCount: 1,
      trigger: "turn_after",
      isSubagent: false,
      isBackground: true,
    }),
    { shouldName: false, reason: "background", shouldLock: false },
  );

  // Subagents skipped by default, allowed when includeSubagents=true
  assert.deepEqual(
    evaluateAutoNamingEligibility({
      config: defaultConfig({ includeSubagents: false }),
      agentTitle: null,
      metadata: baseMeta,
      turnCount: 1,
      trigger: "turn_after",
      isSubagent: true,
      isBackground: false,
    }),
    { shouldName: false, reason: "subagent", shouldLock: false },
  );
  assert.deepEqual(
    evaluateAutoNamingEligibility({
      config: defaultConfig({ includeSubagents: true }),
      agentTitle: null,
      metadata: baseMeta,
      turnCount: 1,
      trigger: "turn_after",
      isSubagent: true,
      isBackground: false,
    }),
    { shouldName: true, mode: "initial" },
  );

  // on_first_message triggers on turn_before only for first turn
  assert.deepEqual(
    evaluateAutoNamingEligibility({
      config: defaultConfig({ triggerMode: "on_first_message" }),
      agentTitle: null,
      metadata: baseMeta,
      turnCount: 1,
      trigger: "turn_before",
      isSubagent: false,
      isBackground: false,
    }),
    { shouldName: true, mode: "initial" },
  );
  assert.deepEqual(
    evaluateAutoNamingEligibility({
      config: defaultConfig({ triggerMode: "on_first_message" }),
      agentTitle: null,
      metadata: baseMeta,
      turnCount: 1,
      trigger: "turn_after",
      isSubagent: false,
      isBackground: false,
    }),
    { shouldName: false, reason: "trigger_mismatch", shouldLock: false },
  );

  // smart policy: allows overwriting Paseo built-in title on first auto-name, skips explicit creation title
  assert.deepEqual(
    evaluateAutoNamingEligibility({
      config: defaultConfig({ overwritePolicy: "smart" }),
      agentTitle: "Paseo Auto Title",
      metadata: baseMeta,
      turnCount: 1,
      trigger: "turn_after",
      isSubagent: false,
      isBackground: false,
    }),
    { shouldName: true, mode: "initial" },
  );
  assert.deepEqual(
    evaluateAutoNamingEligibility({
      config: defaultConfig({ overwritePolicy: "smart" }),
      agentTitle: "My Explicit Tab",
      metadata: { ...baseMeta, initialTitleAtCreate: "My Explicit Tab" },
      turnCount: 1,
      trigger: "turn_after",
      isSubagent: false,
      isBackground: false,
    }),
    { shouldName: false, reason: "explicit_initial_title", shouldLock: false },
  );

  // empty_only skips non-empty titles
  assert.deepEqual(
    evaluateAutoNamingEligibility({
      config: defaultConfig({ overwritePolicy: "empty_only" }),
      agentTitle: "Paseo Auto Title",
      metadata: baseMeta,
      turnCount: 1,
      trigger: "turn_after",
      isSubagent: false,
      isBackground: false,
    }),
    { shouldName: false, reason: "title_exists", shouldLock: false },
  );

  // periodic mode: re-evaluates after interval, respects maxAutoRenames, detects manual rename and locks
  const namedOnce = {
    ...baseMeta,
    lastAutoTitle: "初版标题",
    namingCount: 1,
    lastNamedTurnCount: 1,
  };
  assert.deepEqual(
    evaluateAutoNamingEligibility({
      config: defaultConfig({ triggerMode: "periodic", periodicIntervalTurns: 3, maxAutoRenames: 3 }),
      agentTitle: "初版标题",
      metadata: namedOnce,
      turnCount: 3,
      trigger: "turn_after",
      isSubagent: false,
      isBackground: false,
    }),
    { shouldName: false, reason: "interval_not_reached", shouldLock: false },
  );
  assert.deepEqual(
    evaluateAutoNamingEligibility({
      config: defaultConfig({ triggerMode: "periodic", periodicIntervalTurns: 3, maxAutoRenames: 3 }),
      agentTitle: "初版标题",
      metadata: namedOnce,
      turnCount: 4,
      trigger: "turn_after",
      isSubagent: false,
      isBackground: false,
    }),
    { shouldName: true, mode: "reevaluate" },
  );
  assert.deepEqual(
    evaluateAutoNamingEligibility({
      config: defaultConfig({ triggerMode: "periodic", periodicIntervalTurns: 3, maxAutoRenames: 3 }),
      agentTitle: "用户手动改的名",
      metadata: namedOnce,
      turnCount: 4,
      trigger: "turn_after",
      isSubagent: false,
      isBackground: false,
    }),
    { shouldName: false, reason: "manual_rename_detected", shouldLock: true },
  );
  assert.deepEqual(
    evaluateAutoNamingEligibility({
      config: defaultConfig({ triggerMode: "periodic", periodicIntervalTurns: 2, maxAutoRenames: 2 }),
      agentTitle: "二版标题",
      metadata: { ...namedOnce, lastAutoTitle: "二版标题", namingCount: 2, lastNamedTurnCount: 3 },
      turnCount: 6,
      trigger: "turn_after",
      isSubagent: false,
      isBackground: false,
    }),
    { shouldName: false, reason: "max_renames_reached", shouldLock: false },
  );
});
