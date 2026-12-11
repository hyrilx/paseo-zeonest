import {
  MAX_PASEO_AGENT_TITLE_CHARS,
  type AgentNamingMetadata,
  type TabAutoNamingPreferences,
} from "./settings";

export interface TranscriptTurn {
  role: "user" | "assistant";
  text: string;
}

export type NamingMode = "initial" | "reevaluate" | "manual";

export interface NamingPromptPair {
  systemPrompt: string;
  userPrompt: string;
}

export type NormalizedTitleResult =
  | { kind: "title"; title: string }
  | { kind: "keep" }
  | { kind: "empty" };

export type AutoNamingEligibility =
  | { shouldName: true; mode: "initial" | "reevaluate" }
  | {
    shouldName: false;
    reason:
      | "background"
      | "subagent"
      | "locked"
      | "title_exists"
      | "explicit_initial_title"
      | "manual_rename_detected"
      | "trigger_mismatch"
      | "already_named"
      | "max_renames_reached"
      | "interval_not_reached"
      | "no_turns";
    shouldLock: boolean;
  };

const WRAPPER_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ["`", "`"],
  ["“", "”"],
  ["‘", "’"],
  ["「", "」"],
  ["『", "』"],
  ["《", "》"],
  ["【", "】"],
  ["[", "]"],
  ["(", ")"],
  ["（", "）"],
];

const TITLE_PREFIX_RE = /^(?:(?:tab\s*)?(?:title|name)|标题|名称|会话标题|标签标题)\s*[:：\-—]\s*/i;
const LIST_BULLET_RE = /^(?:[-*•]\s+|\d+[.)、]\s+)/;
const TRAILING_PUNCTUATION_RE = /[。．.！!？?，,；;：:、…]+$/u;
const THINK_BLOCK_RE = /<think\b[^>]*>[\s\S]*?<\/think>/gi;
const UNCLOSED_THINK_RE = /<think\b[^>]*>[\s\S]*$/i;

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    out += code < 32 || code === 127 ? " " : input[i];
  }
  return out;
}

function resolveLanguageRule(language: TabAutoNamingPreferences["language"]): string {
  if (language === "zh") return "必须使用简洁中文输出。";
  if (language === "en") return "Must output in concise English.";
  return "跟随对话的主要语言输出（中文对话用中文，英文对话用英文）。";
}

function clampCodepoints(text: string, maxChars: number): string {
  const limit = Math.max(1, Math.min(maxChars, MAX_PASEO_AGENT_TITLE_CHARS));
  const chars = [...text];
  if (chars.length <= limit) return text;

  const sliced = chars.slice(0, limit).join("");
  // Avoid cutting cleanly in the middle of an ASCII word when a space boundary exists nearby.
  const nextChar = chars[limit] ?? "";
  const lastChar = chars[limit - 1] ?? "";
  if (/[A-Za-z0-9]/.test(lastChar) && /[A-Za-z0-9]/.test(nextChar)) {
    const lastSpace = sliced.lastIndexOf(" ");
    if (lastSpace >= Math.floor(sliced.length * 0.5)) {
      return sliced.slice(0, lastSpace).trimEnd();
    }
  }
  return sliced.trimEnd();
}

function stripWrappingDelimiters(input: string): string {
  let current = input.trim();
  let changed = true;
  while (changed && current.length >= 2) {
    changed = false;
    for (const [open, close] of WRAPPER_PAIRS) {
      if (current.startsWith(open) && current.endsWith(close) && current.length > open.length + close.length) {
        current = current.slice(open.length, current.length - close.length).trim();
        changed = true;
      }
    }
  }
  return current;
}

export function normalizeGeneratedTitle(
  raw: string,
  options: {
    maxLength: number;
    includeEmoji: boolean;
    allowKeepToken: boolean;
  },
): NormalizedTitleResult {
  const withoutThink = raw
    .replace(THINK_BLOCK_RE, "\n")
    .replace(UNCLOSED_THINK_RE, "")
    .replace(/\r\n/g, "\n");

  const lines = withoutThink
    .split("\n")
    .map((line) => stripControlChars(line).trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) return { kind: "empty" };

  let candidate = lines[0] ?? "";
  candidate = candidate.replace(LIST_BULLET_RE, "").trim();
  candidate = candidate.replace(TITLE_PREFIX_RE, "").trim();
  candidate = stripWrappingDelimiters(candidate);
  candidate = candidate.replace(/\s+/g, " ").trim();

  if (options.allowKeepToken && /^keep$/i.test(candidate)) {
    return { kind: "keep" };
  }

  candidate = candidate.replace(TRAILING_PUNCTUATION_RE, "").trim();
  candidate = stripWrappingDelimiters(candidate);
  candidate = candidate.replace(TRAILING_PUNCTUATION_RE, "").trim();

  if (!candidate) return { kind: "empty" };
  if (/^[\p{P}\p{S}\s]+$/u.test(candidate)) return { kind: "empty" };

  const clamped = clampCodepoints(candidate, options.maxLength).replace(TRAILING_PUNCTUATION_RE, "").trim();
  if (!clamped) return { kind: "empty" };
  return { kind: "title", title: clamped };
}

function compressTurnText(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";
  // Collapse oversized fenced code blocks while keeping language hints.
  const compactCode = normalized.replace(/```([^\n`]*)\n([\s\S]*?)```/g, (_match, lang: string, body: string) => {
    const bodyChars = [...body.trim()];
    if (bodyChars.length <= 240) {
      return `\`\`\`${lang}\n${body.trim()}\n\`\`\``;
    }
    const preview = bodyChars.slice(0, 160).join("").trimEnd();
    return `\`\`\`${lang}\n${preview}\n... [代码已省略]\n\`\`\``;
  });
  return compactCode.replace(/\n{3,}/g, "\n\n");
}

function truncateSegment(text: string, maxChars: number): string {
  const chars = [...text];
  if (chars.length <= maxChars) return text;
  if (maxChars <= 12) return chars.slice(0, maxChars).join("");
  const head = Math.floor(maxChars * 0.7);
  const tail = maxChars - head - 5;
  return `${chars.slice(0, head).join("").trimEnd()} ... ${chars.slice(chars.length - tail).join("").trimStart()}`;
}

export function formatTranscriptForNaming(
  turns: readonly TranscriptTurn[],
  maxContextChars: number,
): string {
  const cleaned = turns
    .map((turn) => ({
      role: turn.role,
      text: compressTurnText(turn.text),
    }))
    .filter((turn) => turn.text.length > 0);

  if (cleaned.length === 0) return "";

  const budget = Math.max(200, maxContextChars);
  const labels = cleaned.map((turn) => `${turn.role === "user" ? "用户" : "助手"}：${turn.text}`);
  const joined = labels.join("\n\n");
  if ([...joined].length <= budget) return joined;

  // Allocate budget fairly per turn, keeping first user message and recent messages visible.
  const separatorOverhead = (cleaned.length - 1) * 2;
  const usableBudget = Math.max(120, budget - separatorOverhead);
  const perTurnBase = Math.max(48, Math.floor(usableBudget / cleaned.length));

  const pieces = cleaned.map((turn, index) => {
    const prefix = turn.role === "user" ? "用户：" : "助手：";
    const weight = index === 0 || index === cleaned.length - 1 ? 1.2 : 0.9;
    const targetChars = Math.max(36, Math.floor(perTurnBase * weight) - [...prefix].length);
    return `${prefix}${truncateSegment(turn.text, targetChars)}`;
  });

  let result = pieces.join("\n\n");
  if ([...result].length > budget) {
    result = [...result].slice(0, budget).join("").trimEnd();
  }
  return result;
}

export function buildNamingPrompt(input: {
  config: TabAutoNamingPreferences;
  transcript: string;
  currentTitle: string | null;
  mode: NamingMode;
  extraInstruction?: string;
}): NamingPromptPair {
  const { config, transcript, currentTitle, mode, extraInstruction } = input;
  const languageRule = resolveLanguageRule(config.language);

  const emojiRule = config.includeEmoji
    ? "在标题最前面附带 1 个贴切的表情符号（Emoji）并空一格。"
    : "不要使用表情符号（Emoji）。";

  const rules: string[] = [
    "你是会话标签页（Tab）标题生成助手。",
    `请根据对话内容提炼一个简短、准确、可读性高的 Tab 标题，严格不超过 ${config.maxLength} 个字符。`,
    languageRule,
    emojiRule,
    "只输出最终标题本身，不要添加引号、书名号、前缀（如“标题：”）、编号、句末标点或任何解释。",
  ];

  if (mode === "reevaluate" && currentTitle) {
    rules.push(
      "当前对话已有标题；仅当对话核心主题已明显转移、原标题不再准确时才生成新标题；如果原标题依然合适，请严格只输出 KEEP。",
    );
  }

  const trimmedExtra = config.extraPrompt.trim();
  if (trimmedExtra) {
    rules.push(`附加风格要求：${trimmedExtra}`);
  }

  const userLines: string[] = [];
  if (currentTitle && mode !== "initial") {
    userLines.push(`当前标题：${currentTitle}`);
  }
  if (extraInstruction && extraInstruction.trim()) {
    userLines.push(`本次额外要求：${extraInstruction.trim()}`);
  }
  userLines.push("对话内容：", transcript.trim());

  return {
    systemPrompt: rules.join("\n"),
    userPrompt: userLines.join("\n\n"),
  };
}

export function evaluateAutoNamingEligibility(input: {
  config: TabAutoNamingPreferences;
  agentTitle: string | null;
  metadata: AgentNamingMetadata;
  turnCount: number;
  trigger: "turn_before" | "turn_after";
  isSubagent: boolean;
  isBackground: boolean;
}): AutoNamingEligibility {
  const { config, agentTitle, metadata, turnCount, trigger, isSubagent, isBackground } = input;

  if (isBackground) {
    return { shouldName: false, reason: "background", shouldLock: false };
  }
  if (isSubagent && !config.includeSubagents) {
    return { shouldName: false, reason: "subagent", shouldLock: false };
  }
  if (metadata.locked) {
    return { shouldName: false, reason: "locked", shouldLock: false };
  }
  if (turnCount <= 0) {
    return { shouldName: false, reason: "no_turns", shouldLock: false };
  }

  const trimmedTitle = agentTitle?.trim() ?? "";

  if (config.overwritePolicy === "empty_only") {
    if (trimmedTitle.length > 0) {
      return { shouldName: false, reason: "title_exists", shouldLock: false };
    }
  } else if (config.overwritePolicy === "smart") {
    if (metadata.lastAutoTitle && trimmedTitle.length > 0 && trimmedTitle !== metadata.lastAutoTitle.trim()) {
      return { shouldName: false, reason: "manual_rename_detected", shouldLock: true };
    }
    if (!metadata.lastAutoTitle && metadata.initialTitleAtCreate) {
      return { shouldName: false, reason: "explicit_initial_title", shouldLock: false };
    }
  }

  if (config.triggerMode === "on_first_message") {
    if (trigger !== "turn_before") {
      return { shouldName: false, reason: "trigger_mismatch", shouldLock: false };
    }
    if (metadata.namingCount > 0 || turnCount > 1) {
      return { shouldName: false, reason: "already_named", shouldLock: false };
    }
    return { shouldName: true, mode: "initial" };
  }

  if (config.triggerMode === "after_first_turn") {
    if (trigger !== "turn_after") {
      return { shouldName: false, reason: "trigger_mismatch", shouldLock: false };
    }
    if (metadata.namingCount > 0) {
      return { shouldName: false, reason: "already_named", shouldLock: false };
    }
    return { shouldName: true, mode: "initial" };
  }

  // periodic mode
  if (trigger !== "turn_after") {
    return { shouldName: false, reason: "trigger_mismatch", shouldLock: false };
  }
  if (metadata.namingCount === 0) {
    return { shouldName: true, mode: "initial" };
  }
  if (metadata.namingCount >= config.maxAutoRenames) {
    return { shouldName: false, reason: "max_renames_reached", shouldLock: false };
  }
  if (turnCount - metadata.lastNamedTurnCount < config.periodicIntervalTurns) {
    return { shouldName: false, reason: "interval_not_reached", shouldLock: false };
  }
  return { shouldName: true, mode: "reevaluate" };
}
