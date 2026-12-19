import type { AgentStatus, ContentKind, MatchField, MatchRange } from "./contracts";
import { ALL_SEARCH_SCOPES, type SearchScope } from "./settings";

export interface QueryError {
  message: string;
  start: number;
  end: number;
}

export type TextFieldKey =
  | "title"
  | "workspace"
  | "project"
  | "branch"
  | "path"
  | "provider"
  | "model"
  | "status"
  | "id"
  | "label"
  | "user"
  | "assistant"
  | "thinking"
  | "tool";

export type DateFieldKey = "created" | "active";
export type FlagValue = "archived" | "active" | "background" | "attention";

export interface DateBounds {
  min: number | null;
  minInclusive: boolean;
  max: number | null;
  maxInclusive: boolean;
}

export interface TextMatcher {
  kind: "literal" | "phrase" | "regex";
  value: string;
  flags?: string;
}

export type QueryNode =
  | { type: "and"; children: QueryNode[] }
  | { type: "or"; children: QueryNode[] }
  | { type: "not"; child: QueryNode }
  | { type: "free"; matcher: TextMatcher }
  | { type: "field"; field: TextFieldKey; matcher: TextMatcher }
  | { type: "flag"; flag: FlagValue; expected: boolean }
  | { type: "scope"; scope: SearchScope }
  | { type: "date"; field: DateFieldKey; bounds: DateBounds; raw: string };

export interface ParsedSearchQuery {
  ok: true;
  raw: string;
  ast: QueryNode | null;
  inScopes: SearchScope[];
  referencesContent: boolean;
  referencesBackground: boolean;
  hasDateFilter: boolean;
  highlightMatchers: TextMatcher[];
}

export interface FailedSearchQuery {
  ok: false;
  raw: string;
  error: QueryError;
}

export type ParseSearchQueryResult = ParsedSearchQuery | FailedSearchQuery;

export interface QuerySyntaxItem {
  token: string;
  label: string;
  description: string;
  category: "logic" | "meta" | "content" | "time";
}

export const QUERY_SYNTAX_GUIDE: readonly QuerySyntaxItem[] = [
  { token: '"精确短语"', label: "精确短语", description: "按连续完整文本匹配", category: "logic" },
  { token: "-排除词", label: "排除条件", description: "排除包含该词或字段的对话", category: "logic" },
  { token: "A OR B", label: "逻辑或", description: "大写 OR 表示任一条件命中即可", category: "logic" },
  { token: "(A OR B) C", label: "括号分组", description: "组合复杂布尔条件", category: "logic" },
  { token: "/err\\d+/i", label: "正则匹配", description: "支持 i/m/u/s 标志的正则表达式", category: "logic" },
  { token: "title:", label: "标题", description: "仅匹配对话标题", category: "meta" },
  { token: "ws:", label: "Workspace", description: "按工作区名称过滤（同 workspace:）", category: "meta" },
  { token: "branch:", label: "分支", description: "按 Git 分支名过滤", category: "meta" },
  { token: "path:", label: "路径", description: "按工作目录路径过滤（同 cwd:）", category: "meta" },
  { token: "status:", label: "状态", description: "running / idle / error / closed", category: "meta" },
  { token: "provider:", label: "Provider", description: "按 Agent 提供方筛选（如 pi / claude）", category: "meta" },
  { token: "model:", label: "模型", description: "按模型名称筛选", category: "meta" },
  { token: "is:archived", label: "归档状态", description: "is:archived / is:active / is:background", category: "meta" },
  { token: "user:", label: "用户输入", description: "仅在用户提问正文中检索", category: "content" },
  { token: "assistant:", label: "Agent 输出", description: "仅在 Agent 回复中检索（同 agent:）", category: "content" },
  { token: "thinking:", label: "思考过程", description: "仅在推理思考内容中检索", category: "content" },
  { token: "tool:", label: "工具调用", description: "仅在工具名称、参数与输出中检索", category: "content" },
  { token: "in:tool", label: "限定自由词范围", description: "将自由词限定到 meta/user/assistant/thinking/tool", category: "content" },
  { token: "active:7d", label: "最近活跃", description: "支持 today / 24h / 7d / >2026-12-01", category: "time" },
  { token: "created:2026-12-01..2026-12-10", label: "创建时间区间", description: "支持日期区间与 < / <= / > / >= 比较", category: "time" },
];

const TEXT_FIELD_ALIASES: Record<string, TextFieldKey> = {
  title: "title",
  ws: "workspace",
  workspace: "workspace",
  project: "project",
  proj: "project",
  branch: "branch",
  path: "path",
  cwd: "path",
  dir: "path",
  provider: "provider",
  model: "model",
  status: "status",
  id: "id",
  label: "label",
  tag: "label",
  user: "user",
  assistant: "assistant",
  agent: "assistant",
  thinking: "thinking",
  reasoning: "thinking",
  tool: "tool",
};

const DATE_FIELD_ALIASES: Record<string, DateFieldKey> = {
  created: "created",
  createdat: "created",
  active: "active",
  updated: "active",
  updatedat: "active",
  lastactive: "active",
};

const SCOPE_ALIASES: Record<string, SearchScope> = {
  meta: "meta",
  metadata: "meta",
  user: "user",
  assistant: "assistant",
  agent: "assistant",
  thinking: "thinking",
  reasoning: "thinking",
  tool: "tool",
  tools: "tool",
};

const CONTENT_TEXT_FIELDS = new Set<TextFieldKey>(["user", "assistant", "thinking", "tool"]);

const MAX_REGEX_LENGTH = 200;
const VALID_REGEX_FLAGS = new Set(["i", "m", "u", "s"]);
// Reject classic nested-quantifier patterns that can cause catastrophic backtracking.
const UNSAFE_REGEX_PATTERN = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/;

type Token =
  | { kind: "lparen"; start: number; end: number }
  | { kind: "rparen"; start: number; end: number }
  | { kind: "and"; start: number; end: number }
  | { kind: "or"; start: number; end: number }
  | { kind: "not"; start: number; end: number }
  | { kind: "term"; start: number; end: number; matcher: TextMatcher; negated: boolean }
  | { kind: "field"; start: number; end: number; key: string; matcher: TextMatcher; negated: boolean };

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function validateRegex(pattern: string, flags: string, start: number, end: number): QueryError | null {
  if (!pattern) return { message: "正则表达式不能为空。", start, end };
  if (pattern.length > MAX_REGEX_LENGTH) {
    return { message: `正则表达式长度不能超过 ${MAX_REGEX_LENGTH} 字符。`, start, end };
  }
  const seen = new Set<string>();
  for (const ch of flags) {
    if (!VALID_REGEX_FLAGS.has(ch) || seen.has(ch)) {
      return { message: `不支持的正则标志 "${ch}"（仅支持 i / m / u / s）。`, start, end };
    }
    seen.add(ch);
  }
  if (UNSAFE_REGEX_PATTERN.test(pattern)) {
    return { message: "正则表达式包含嵌套量词，存在回溯风险，请简化表达式。", start, end };
  }
  try {
    new RegExp(pattern, flags);
  } catch (error) {
    return {
      message: `正则表达式语法无效：${error instanceof Error ? error.message : String(error)}`,
      start,
      end,
    };
  }
  return null;
}

function readQuoted(input: string, start: number): { value: string; next: number } | { error: QueryError } {
  let index = start + 1;
  let value = "";
  while (index < input.length) {
    const ch = input[index]!;
    if (ch === "\\" && index + 1 < input.length) {
      value += input[index + 1]!;
      index += 2;
      continue;
    }
    if (ch === '"') {
      return { value, next: index + 1 };
    }
    value += ch;
    index++;
  }
  return { error: { message: "存在未闭合的双引号。", start, end: input.length } };
}

function tryReadRegex(input: string, start: number): { matcher: TextMatcher; next: number } | { error: QueryError } | null {
  if (input[start] !== "/") return null;
  let index = start + 1;
  let inClass = false;
  let foundClose = -1;
  let fallbackClose = -1;
  while (index < input.length) {
    const ch = input[index]!;
    if (isWhitespace(ch)) break;
    if (ch === "\\" && index + 1 < input.length) {
      index += 2;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/") {
      if (!inClass) {
        foundClose = index;
        break;
      }
      fallbackClose = index;
    }
    index++;
  }
  let closeIdx = -1;
  if (foundClose !== -1) {
    closeIdx = foundClose;
  } else if (inClass) {
    closeIdx = fallbackClose;
  }
  if (closeIdx === -1) return null;
  const rawPattern = input.slice(start + 1, closeIdx);
  let flagEnd = closeIdx + 1;
  while (flagEnd < input.length && !isWhitespace(input[flagEnd]!) && input[flagEnd] !== ")") {
    flagEnd++;
  }
  const flags = input.slice(closeIdx + 1, flagEnd);
  if (flags.length > 0 && ![...flags].every((ch) => VALID_REGEX_FLAGS.has(ch))) {
    return null;
  }
  if (!rawPattern) {
    return { error: { message: "正则表达式不能为空。", start, end: flagEnd } };
  }
  const err = validateRegex(rawPattern, flags, start, flagEnd);
  if (err) return { error: err };
  return {
    matcher: { kind: "regex", value: rawPattern, flags },
    next: flagEnd,
  };
}

function readBare(input: string, start: number): { value: string; next: number } {
  let index = start;
  while (index < input.length && !isWhitespace(input[index]!) && input[index] !== "(" && input[index] !== ")") {
    index++;
  }
  return { value: input.slice(start, index), next: index };
}

function tokenize(input: string): { ok: true; tokens: Token[] } | { ok: false; error: QueryError } {
  const tokens: Token[] = [];
  let index = 0;

  while (index < input.length) {
    while (index < input.length && isWhitespace(input[index]!)) index++;
    if (index >= input.length) break;

    const start = index;
    const ch = input[index]!;

    if (ch === "(") {
      tokens.push({ kind: "lparen", start, end: index + 1 });
      index++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", start, end: index + 1 });
      index++;
      continue;
    }

    // Check unary '-' before parentheses or terms
    let negated = false;
    if (ch === "-") {
      const nextCh = input[index + 1];
      if (!nextCh || isWhitespace(nextCh) || nextCh === ")") {
        return { ok: false, error: { message: "单独的 \"-\" 后缺少待排除的条件。", start, end: index + 1 } };
      }
      if (nextCh === "(") {
        tokens.push({ kind: "not", start, end: index + 1 });
        index++;
        continue;
      }
      negated = true;
      index++;
    }

    if (input[index] === '"') {
      const quoted = readQuoted(input, index);
      if ("error" in quoted) return { ok: false, error: quoted.error };
      if (!quoted.value) {
        return { ok: false, error: { message: "引号短语不能为空。", start, end: quoted.next } };
      }
      tokens.push({
        kind: "term",
        start,
        end: quoted.next,
        matcher: { kind: "phrase", value: quoted.value },
        negated,
      });
      index = quoted.next;
      continue;
    }

    if (input[index] === "/") {
      const rx = tryReadRegex(input, index);
      if (rx) {
        if ("error" in rx) return { ok: false, error: rx.error };
        tokens.push({ kind: "term", start, end: rx.next, matcher: rx.matcher, negated });
        index = rx.next;
        continue;
      }
    }

    // Scan potential key:value
    let colonPos = -1;
    let scan = index;
    while (scan < input.length && !isWhitespace(input[scan]!) && input[scan] !== "(" && input[scan] !== ")") {
      if (input[scan] === ":") {
        colonPos = scan;
        break;
      }
      if (input[scan] === '"') break;
      scan++;
    }

    if (colonPos > index) {
      const rawKey = input.slice(index, colonPos);
      const lowerKey = rawKey.toLowerCase();
      const isKnownKey =
        lowerKey in TEXT_FIELD_ALIASES ||
        lowerKey in DATE_FIELD_ALIASES ||
        lowerKey === "is" ||
        lowerKey === "archived" ||
        lowerKey === "in";
      if (isKnownKey) {
        const valStart = colonPos + 1;
        if (valStart >= input.length || isWhitespace(input[valStart]!) || input[valStart] === ")") {
          return { ok: false, error: { message: `字段 "${rawKey}:" 缺少匹配值。`, start, end: valStart } };
        }
        if (input[valStart] === '"') {
          const quoted = readQuoted(input, valStart);
          if ("error" in quoted) return { ok: false, error: quoted.error };
          if (!quoted.value) {
            return { ok: false, error: { message: `字段 "${rawKey}:" 的引号值不能为空。`, start, end: quoted.next } };
          }
          tokens.push({
            kind: "field",
            start,
            end: quoted.next,
            key: lowerKey,
            matcher: { kind: "phrase", value: quoted.value },
            negated,
          });
          index = quoted.next;
          continue;
        }
        if (input[valStart] === "/") {
          const rx = tryReadRegex(input, valStart);
          if (rx) {
            if ("error" in rx) return { ok: false, error: rx.error };
            tokens.push({ kind: "field", start, end: rx.next, key: lowerKey, matcher: rx.matcher, negated });
            index = rx.next;
            continue;
          }
        }
        const bare = readBare(input, valStart);
        tokens.push({
          kind: "field",
          start,
          end: bare.next,
          key: lowerKey,
          matcher: { kind: "literal", value: bare.value },
          negated,
        });
        index = bare.next;
        continue;
      }
    }

    const bare = readBare(input, index);
    if (!negated && bare.value === "AND") {
      tokens.push({ kind: "and", start, end: bare.next });
    } else if (!negated && bare.value === "OR") {
      tokens.push({ kind: "or", start, end: bare.next });
    } else if (!negated && bare.value === "NOT") {
      tokens.push({ kind: "not", start, end: bare.next });
    } else {
      tokens.push({
        kind: "term",
        start,
        end: bare.next,
        matcher: { kind: "literal", value: bare.value },
        negated,
      });
    }
    index = bare.next;
  }

  return { ok: true, tokens };
}

function startOfDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function parseAbsolutePoint(raw: string, bound: "start" | "end"): number | null {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const date =
      bound === "start"
        ? new Date(year, month - 1, day, 0, 0, 0, 0)
        : new Date(year, month - 1, day, 23, 59, 59, 999);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
      return null;
    }
    return date.getTime();
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseRelativeDurationMs(raw: string): number | null {
  const match = /^(\d+)(m|h|d|w)$/i.exec(raw);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = match[2]!.toLowerCase();
  if (unit === "m") return amount * 60_000;
  if (unit === "h") return amount * 3_600_000;
  if (unit === "d") return amount * 86_400_000;
  if (unit === "w") return amount * 7 * 86_400_000;
  return null;
}

export function parseDateExpression(raw: string, now = Date.now()): DateBounds | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  if (lower === "today") {
    return { min: startOfDay(now), minInclusive: true, max: null, maxInclusive: true };
  }
  if (lower === "yesterday") {
    const todayStart = startOfDay(now);
    return { min: todayStart - 86_400_000, minInclusive: true, max: todayStart, maxInclusive: false };
  }
  if (lower === "this-week" || lower === "week") {
    return { min: startOfDay(now) - 6 * 86_400_000, minInclusive: true, max: null, maxInclusive: true };
  }
  if (lower === "this-month" || lower === "month") {
    return { min: startOfDay(now) - 29 * 86_400_000, minInclusive: true, max: null, maxInclusive: true };
  }

  // Range: left..right
  const rangeIndex = trimmed.indexOf("..");
  if (rangeIndex !== -1) {
    const leftRaw = trimmed.slice(0, rangeIndex).trim();
    const rightRaw = trimmed.slice(rangeIndex + 2).trim();
    if (!leftRaw && !rightRaw) return null;
    let min: number | null = null;
    let max: number | null = null;
    if (leftRaw && leftRaw !== "*") {
      const rel = parseRelativeDurationMs(leftRaw);
      min = rel === null ? parseAbsolutePoint(leftRaw, "start") : now - rel;
      if (min === null) return null;
    }
    if (rightRaw && rightRaw !== "*") {
      const rel = parseRelativeDurationMs(rightRaw);
      max = rel === null ? parseAbsolutePoint(rightRaw, "end") : now - rel;
      if (max === null) return null;
    }
    if (min !== null && max !== null && min > max) return null;
    return { min, minInclusive: true, max, maxInclusive: true };
  }

  // Comparison operator: >=, <=, >, <
  const cmpMatch = /^(>=|<=|>|<)(.+)$/.exec(trimmed);
  if (cmpMatch) {
    const op = cmpMatch[1]!;
    const target = cmpMatch[2]!.trim();
    const rel = parseRelativeDurationMs(target);
    if (rel !== null) {
      // Relative age semantics: <7d / <=7d means within last 7 days; >7d / >=7d means older than 7 days.
      const cutoff = now - rel;
      if (op === "<") return { min: cutoff, minInclusive: false, max: null, maxInclusive: true };
      if (op === "<=") return { min: cutoff, minInclusive: true, max: null, maxInclusive: true };
      if (op === ">") return { min: null, minInclusive: true, max: cutoff, maxInclusive: false };
      return { min: null, minInclusive: true, max: cutoff, maxInclusive: true };
    }
    if (op === ">") {
      const pt = parseAbsolutePoint(target, "end");
      return pt === null ? null : { min: pt, minInclusive: false, max: null, maxInclusive: true };
    }
    if (op === ">=") {
      const pt = parseAbsolutePoint(target, "start");
      return pt === null ? null : { min: pt, minInclusive: true, max: null, maxInclusive: true };
    }
    if (op === "<") {
      const pt = parseAbsolutePoint(target, "start");
      return pt === null ? null : { min: null, minInclusive: true, max: pt, maxInclusive: false };
    }
    const pt = parseAbsolutePoint(target, "end");
    return pt === null ? null : { min: null, minInclusive: true, max: pt, maxInclusive: true };
  }

  // Bare relative duration: active:7d means within last 7 days
  const bareRel = parseRelativeDurationMs(trimmed);
  if (bareRel !== null) {
    return { min: now - bareRel, minInclusive: true, max: null, maxInclusive: true };
  }

  // Bare date: matches that full day
  const dayStart = parseAbsolutePoint(trimmed, "start");
  const dayEnd = parseAbsolutePoint(trimmed, "end");
  if (dayStart !== null && dayEnd !== null) {
    return { min: dayStart, minInclusive: true, max: dayEnd, maxInclusive: true };
  }
  return null;
}

function buildFieldNode(token: Extract<Token, { kind: "field" }>, now: number): { ok: true; node: QueryNode } | { ok: false; error: QueryError } {
  const { key, matcher, start, end } = token;

  if (key === "is") {
    if (matcher.kind === "regex") {
      return { ok: false, error: { message: "is: 不支持正则表达式，请使用 archived / active / background / attention。", start, end } };
    }
    const val = matcher.value.toLowerCase();
    if (val === "archived" || val === "active" || val === "background" || val === "attention") {
      return { ok: true, node: { type: "flag", flag: val, expected: true } };
    }
    return {
      ok: false,
      error: { message: `未知的 is: 状态 "${matcher.value}"（支持 archived / active / background / attention）。`, start, end },
    };
  }

  if (key === "archived") {
    if (matcher.kind === "regex") {
      return { ok: false, error: { message: "archived: 仅支持 true / false。", start, end } };
    }
    const val = matcher.value.toLowerCase();
    if (val === "true" || val === "yes" || val === "1") {
      return { ok: true, node: { type: "flag", flag: "archived", expected: true } };
    }
    if (val === "false" || val === "no" || val === "0") {
      return { ok: true, node: { type: "flag", flag: "archived", expected: false } };
    }
    return { ok: false, error: { message: `无效的 archived: 值 "${matcher.value}"（支持 true / false）。`, start, end } };
  }

  if (key === "in") {
    if (matcher.kind === "regex") {
      return { ok: false, error: { message: "in: 仅支持 meta / user / assistant / thinking / tool。", start, end } };
    }
    const scope = SCOPE_ALIASES[matcher.value.toLowerCase()];
    if (!scope) {
      return {
        ok: false,
        error: { message: `未知的 in: 范围 "${matcher.value}"（支持 meta / user / assistant / thinking / tool）。`, start, end },
      };
    }
    return { ok: true, node: { type: "scope", scope } };
  }

  if (key in DATE_FIELD_ALIASES) {
    if (matcher.kind === "regex") {
      return { ok: false, error: { message: `${key}: 时间筛选不支持正则表达式。`, start, end } };
    }
    const bounds = parseDateExpression(matcher.value, now);
    if (!bounds) {
      return {
        ok: false,
        error: {
          message: `无效的时间表达式 "${matcher.value}"（示例：7d、today、>2026-12-01、2026-12-01..2026-12-10）。`,
          start,
          end,
        },
      };
    }
    return { ok: true, node: { type: "date", field: DATE_FIELD_ALIASES[key]!, bounds, raw: matcher.value } };
  }

  const textField = TEXT_FIELD_ALIASES[key];
  if (!textField) {
    return { ok: false, error: { message: `未知的字段限定符 "${key}:"。`, start, end } };
  }
  return { ok: true, node: { type: "field", field: textField, matcher } };
}

export function parseSearchQuery(raw: string, now = Date.now()): ParseSearchQueryResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: true,
      raw,
      ast: null,
      inScopes: [],
      referencesContent: false,
      referencesBackground: false,
      hasDateFilter: false,
      highlightMatchers: [],
    };
  }

  const lexed = tokenize(raw);
  if (!lexed.ok) return { ok: false, raw, error: lexed.error };
  const { tokens } = lexed;
  if (!tokens.length) {
    return {
      ok: true,
      raw,
      ast: null,
      inScopes: [],
      referencesContent: false,
      referencesBackground: false,
      hasDateFilter: false,
      highlightMatchers: [],
    };
  }

  let cursor = 0;
  let parseError: QueryError | null = null;

  function peek(): Token | undefined {
    return tokens[cursor];
  }

  function consume(): Token {
    return tokens[cursor++]!;
  }

  function parseOr(): QueryNode | null {
    const first = parseAnd();
    if (!first || parseError) return null;
    const items: QueryNode[] = [first];
    while (peek()?.kind === "or") {
      const op = consume();
      const next = parseAnd();
      if (!next) {
        if (!parseError) {
          parseError = { message: "OR 右侧缺少查询条件。", start: op.start, end: op.end };
        }
        return null;
      }
      items.push(next);
    }
    return items.length === 1 ? items[0]! : { type: "or", children: items };
  }

  function parseAnd(): QueryNode | null {
    const first = parseUnary();
    if (!first || parseError) return null;
    const items: QueryNode[] = [first];
    while (cursor < tokens.length) {
      const nextToken = peek();
      if (!nextToken || nextToken.kind === "or" || nextToken.kind === "rparen") break;
      if (nextToken.kind === "and") {
        const op = consume();
        const rhs = parseUnary();
        if (!rhs) {
          if (!parseError) {
            parseError = { message: "AND 右侧缺少查询条件。", start: op.start, end: op.end };
          }
          return null;
        }
        items.push(rhs);
        continue;
      }
      const rhs = parseUnary();
      if (!rhs) return null;
      items.push(rhs);
    }
    return items.length === 1 ? items[0]! : { type: "and", children: items };
  }

  function parseUnary(): QueryNode | null {
    const tok = peek();
    if (!tok) return null;
    if (tok.kind === "not") {
      consume();
      const child = parseUnary();
      if (!child) {
        if (!parseError) {
          parseError = { message: "NOT 或 \"-\" 后缺少查询条件。", start: tok.start, end: tok.end };
        }
        return null;
      }
      return { type: "not", child };
    }
    return parsePrimary();
  }

  function parsePrimary(): QueryNode | null {
    const tok = peek();
    if (!tok) return null;
    if (tok.kind === "lparen") {
      consume();
      if (peek()?.kind === "rparen") {
        const close = consume();
        parseError = { message: "括号内不能为空。", start: tok.start, end: close.end };
        return null;
      }
      const inner = parseOr();
      if (!inner) {
        if (!parseError) {
          parseError = { message: "括号内缺少有效查询条件。", start: tok.start, end: tok.end };
        }
        return null;
      }
      if (peek()?.kind !== "rparen") {
        parseError = { message: "存在未闭合的左括号 \"(\"。", start: tok.start, end: raw.length };
        return null;
      }
      consume();
      return inner;
    }
    if (tok.kind === "rparen") {
      parseError = { message: "发现多余的右括号 \")\"。", start: tok.start, end: tok.end };
      return null;
    }
    if (tok.kind === "and" || tok.kind === "or") {
      parseError = { message: `运算符 ${tok.kind.toUpperCase()} 左侧缺少查询条件。`, start: tok.start, end: tok.end };
      return null;
    }
    if (tok.kind === "term") {
      consume();
      const base: QueryNode = { type: "free", matcher: tok.matcher };
      return tok.negated ? { type: "not", child: base } : base;
    }
    if (tok.kind === "field") {
      consume();
      const built = buildFieldNode(tok, now);
      if (!built.ok) {
        parseError = built.error;
        return null;
      }
      return tok.negated ? { type: "not", child: built.node } : built.node;
    }
    return null;
  }

  const ast = parseOr();
  if (parseError) return { ok: false, raw, error: parseError };
  if (cursor < tokens.length) {
    const stray = tokens[cursor]!;
    return {
      ok: false,
      raw,
      error: {
        message: stray.kind === "rparen" ? "发现多余的右括号 \")\"。" : "查询语法无法完整解析。",
        start: stray.start,
        end: stray.end,
      },
    };
  }

  const inScopeSet = new Set<SearchScope>();
  let referencesContent = false;
  let referencesBackground = false;
  let hasDateFilter = false;
  const highlightMatchers: TextMatcher[] = [];

  function inspect(node: QueryNode, negated: boolean) {
    switch (node.type) {
      case "and":
      case "or":
        for (const child of node.children) inspect(child, negated);
        return;
      case "not":
        inspect(node.child, !negated);
        return;
      case "scope":
        if (!negated) inScopeSet.add(node.scope);
        if (node.scope !== "meta") referencesContent = true;
        return;
      case "field":
        if (CONTENT_TEXT_FIELDS.has(node.field)) referencesContent = true;
        if (!negated) highlightMatchers.push(node.matcher);
        return;
      case "free":
        if (!negated) highlightMatchers.push(node.matcher);
        return;
      case "flag":
        if (node.flag === "background") referencesBackground = true;
        return;
      case "date":
        hasDateFilter = true;
        return;
    }
  }

  if (ast) inspect(ast, false);

  return {
    ok: true,
    raw,
    ast,
    inScopes: ALL_SEARCH_SCOPES.filter((s) => inScopeSet.has(s)),
    referencesContent,
    referencesBackground,
    hasDateFilter,
    highlightMatchers,
  };
}

export interface SearchableChunk {
  seq: number;
  kind: ContentKind;
  label: string;
  text: string;
  timestamp: string | null;
}

export interface SearchableConversation {
  agentId: string;
  shortId: string;
  workspaceId: string | null;
  workspaceName: string | null;
  projectName: string | null;
  title: string;
  branch: string | null;
  cwd: string;
  provider: string;
  model: string | null;
  status: AgentStatus;
  archived: boolean;
  archivedAt: string | null;
  background: boolean;
  requiresAttention: boolean;
  attentionReason: string | null;
  labels: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  lastUserMessageAt: string | null;
  chunks: readonly SearchableChunk[];
}

export interface EvaluatedHit {
  id: string;
  seq: number | null;
  scope: SearchScope;
  field: MatchField;
  label: string;
  text: string;
  timestamp: string | null;
  ranges: MatchRange[];
  weight: number;
}

export interface EvaluationResult {
  matched: boolean;
  score: number;
  hits: EvaluatedHit[];
}

export function findTextMatches(text: string, matcher: TextMatcher, maxMatches = 8): MatchRange[] {
  if (!text) return [];
  const ranges: MatchRange[] = [];
  if (matcher.kind === "regex") {
    const flags = matcher.flags ?? "";
    const effectiveFlags = flags.includes("g") ? flags : `${flags}g`;
    let regex: RegExp;
    try {
      regex = new RegExp(matcher.value, effectiveFlags);
    } catch {
      return [];
    }
    let match = regex.exec(text);
    while (match !== null) {
      const length = match[0]?.length ?? 0;
      if (length > 0) {
        ranges.push({ start: match.index, length });
        if (ranges.length >= maxMatches) break;
      } else {
        regex.lastIndex++;
      }
      match = regex.exec(text);
    }
    return ranges;
  }

  const needle = matcher.value.toLowerCase();
  if (!needle) return [];
  const haystack = text.toLowerCase();
  if (haystack.length === text.length) {
    let from = 0;
    while (from <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, from);
      if (idx === -1) break;
      ranges.push({ start: idx, length: needle.length });
      if (ranges.length >= maxMatches) break;
      from = idx + Math.max(1, needle.length);
    }
    return ranges;
  }

  // Rare Unicode case-expansion (e.g. 'İ' U+0130 -> 'i\u0307'): map lowered UTF-16 indices back to original text coordinates.
  const lowerToOrigStart: number[] = [];
  const lowerToOrigEnd: number[] = [];
  for (let origIdx = 0; origIdx < text.length; ) {
    const cp = text.codePointAt(origIdx) ?? 0;
    const origLen = cp > 0xffff ? 2 : 1;
    const lowered = text.slice(origIdx, origIdx + origLen).toLowerCase();
    for (let k = 0; k < lowered.length; k++) {
      lowerToOrigStart.push(origIdx);
      lowerToOrigEnd.push(origIdx + origLen);
    }
    origIdx += origLen;
  }

  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    const origStart = lowerToOrigStart[idx] ?? 0;
    const origEnd = lowerToOrigEnd[idx + needle.length - 1] ?? origStart;
    if (origEnd > origStart) {
      ranges.push({ start: origStart, length: origEnd - origStart });
      if (ranges.length >= maxMatches) break;
    }
    from = idx + Math.max(1, needle.length);
  }
  return mergeRanges(ranges);
}

export function checkDateBounds(iso: string | null, bounds: DateBounds): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  if (bounds.min !== null) {
    if (bounds.minInclusive ? ts < bounds.min : ts <= bounds.min) return false;
  }
  if (bounds.max !== null) {
    if (bounds.maxInclusive ? ts > bounds.max : ts >= bounds.max) return false;
  }
  return true;
}

const META_FIELD_WEIGHTS: Record<Exclude<TextFieldKey, ContentKind>, number> = {
  title: 12,
  workspace: 8,
  project: 7,
  branch: 8,
  path: 6,
  provider: 5,
  model: 5,
  status: 4,
  id: 9,
  label: 6,
};

export const CONTENT_KIND_WEIGHTS: Record<ContentKind, number> = {
  user: 7,
  assistant: 5,
  thinking: 3.5,
  tool: 4,
};

const META_FIELD_LABELS: Record<Exclude<TextFieldKey, ContentKind>, string> = {
  title: "标题",
  workspace: "Workspace",
  project: "项目",
  branch: "分支",
  path: "目录",
  provider: "Provider",
  model: "模型",
  status: "状态",
  id: "会话 ID",
  label: "标签",
};

function getMetaFieldText(doc: SearchableConversation, field: Exclude<TextFieldKey, ContentKind>): string {
  switch (field) {
    case "title":
      return doc.title;
    case "workspace":
      return doc.workspaceName ?? "";
    case "project":
      return doc.projectName ?? "";
    case "branch":
      return doc.branch ?? "";
    case "path":
      return doc.cwd;
    case "provider":
      return doc.provider;
    case "model":
      return doc.model ?? "";
    case "status":
      return doc.status;
    case "id":
      return `${doc.shortId} ${doc.agentId}`;
    case "label":
      return Object.entries(doc.labels)
        .map(([k, v]) => (v ? `${k}=${v}` : k))
        .join(" ");
  }
}

export function matchMetaField(
  doc: SearchableConversation,
  field: Exclude<TextFieldKey, ContentKind>,
  matcher: TextMatcher,
): EvaluatedHit[] {
  const text = getMetaFieldText(doc, field);
  if (!text) return [];
  const ranges = findTextMatches(text, matcher, 4);
  if (!ranges.length) return [];
  const boost = ranges[0]!.start === 0 ? 1.3 : 1;
  return [
    {
      id: `meta:${field}`,
      seq: null,
      scope: "meta",
      field,
      label: META_FIELD_LABELS[field],
      text,
      timestamp: null,
      ranges,
      weight: META_FIELD_WEIGHTS[field] * boost,
    },
  ];
}

export function matchMetaTimes(doc: SearchableConversation, matcher: TextMatcher): EvaluatedHit[] {
  const timeText = `创建 ${doc.createdAt} · 活跃 ${doc.lastActivityAt}`;
  const ranges = findTextMatches(timeText, matcher, 4);
  if (!ranges.length) return [];
  return [
    {
      id: "meta:time",
      seq: null,
      scope: "meta",
      field: "time",
      label: "时间",
      text: timeText,
      timestamp: doc.lastActivityAt,
      ranges,
      weight: 3,
    },
  ];
}

function matchContentKind(doc: SearchableConversation, kind: ContentKind, matcher: TextMatcher): EvaluatedHit[] {
  const hits: EvaluatedHit[] = [];
  for (const chunk of doc.chunks) {
    if (chunk.kind !== kind) continue;
    const textRanges = findTextMatches(chunk.text, matcher, 6);
    const labelRanges = textRanges.length ? [] : findTextMatches(chunk.label, matcher, 3);
    if (!textRanges.length && !labelRanges.length) continue;
    const matchedText = textRanges.length ? chunk.text : `${chunk.label}: ${chunk.text}`;
    const ranges = textRanges.length ? textRanges : labelRanges;
    hits.push({
      id: `chunk:${chunk.seq}:${kind}`,
      seq: chunk.seq,
      scope: kind,
      field: kind,
      label: chunk.label,
      text: matchedText,
      timestamp: chunk.timestamp,
      ranges,
      weight: CONTENT_KIND_WEIGHTS[kind] + Math.min(2, ranges.length * 0.4),
    });
  }
  return hits;
}

export const ALL_META_FIELDS: readonly Exclude<TextFieldKey, ContentKind>[] = [
  "title",
  "workspace",
  "project",
  "branch",
  "path",
  "provider",
  "model",
  "status",
  "id",
  "label",
];

export function mergeHits(lists: readonly EvaluatedHit[][]): EvaluatedHit[] {
  const byId = new Map<string, EvaluatedHit>();
  for (const list of lists) {
    for (const hit of list) {
      const existing = byId.get(hit.id);
      if (existing) {
        existing.weight += hit.weight * 0.7;
        const prefix = `${existing.label}: `;
        if (existing.text === hit.text) {
          existing.ranges = mergeRanges([...existing.ranges, ...hit.ranges]);
        } else if (existing.text === `${prefix}${hit.text}`) {
          const shifted = hit.ranges.map((r) => ({ start: r.start + prefix.length, length: r.length }));
          existing.ranges = mergeRanges([...existing.ranges, ...shifted]);
        } else if (hit.text === `${prefix}${existing.text}`) {
          const shiftedExisting = existing.ranges.map((r) => ({
            start: r.start + prefix.length,
            length: r.length,
          }));
          existing.text = hit.text;
          existing.ranges = mergeRanges([...shiftedExisting, ...hit.ranges]);
        } else {
          existing.ranges = mergeRanges([...existing.ranges, ...hit.ranges]);
        }
      } else {
        byId.set(hit.id, { ...hit, ranges: [...hit.ranges] });
      }
    }
  }
  return [...byId.values()];
}

export function mergeRanges(ranges: readonly MatchRange[]): MatchRange[] {
  if (ranges.length <= 1) return [...ranges];
  const sorted = [...ranges].sort((a, b) => a.start - b.start || b.length - a.length);
  const merged: MatchRange[] = [{ ...sorted[0]! }];
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i]!;
    const prev = merged[merged.length - 1]!;
    const prevEnd = prev.start + prev.length;
    const nextEnd = next.start + next.length;
    if (next.start <= prevEnd) {
      prev.length = Math.max(prevEnd, nextEnd) - prev.start;
    } else {
      merged.push({ ...next });
    }
  }
  return merged;
}

export function evaluateQueryAst(
  doc: SearchableConversation,
  ast: QueryNode | null,
  activeScopes: ReadonlySet<SearchScope>,
): EvaluationResult {
  if (!ast) {
    return { matched: true, score: 0, hits: [] };
  }

  function evalNode(node: QueryNode): EvaluationResult {
    switch (node.type) {
      case "and": {
        let totalScore = 0;
        const collected: EvaluatedHit[][] = [];
        for (const child of node.children) {
          const res = evalNode(child);
          if (!res.matched) return { matched: false, score: 0, hits: [] };
          totalScore += res.score;
          if (res.hits.length) collected.push(res.hits);
        }
        return { matched: true, score: totalScore, hits: mergeHits(collected) };
      }
      case "or": {
        let matched = false;
        let maxScore = 0;
        const collected: EvaluatedHit[][] = [];
        for (const child of node.children) {
          const res = evalNode(child);
          if (res.matched) {
            matched = true;
            maxScore = Math.max(maxScore, res.score);
            if (res.hits.length) collected.push(res.hits);
          }
        }
        return matched ? { matched: true, score: maxScore, hits: mergeHits(collected) } : { matched: false, score: 0, hits: [] };
      }
      case "not": {
        const res = evalNode(node.child);
        return { matched: !res.matched, score: 0, hits: [] };
      }
      case "flag": {
        let actual: boolean;
        if (node.flag === "archived") actual = doc.archived;
        else if (node.flag === "active") actual = !doc.archived;
        else if (node.flag === "background") actual = doc.background;
        else actual = doc.requiresAttention;
        return { matched: actual === node.expected, score: actual === node.expected ? 1 : 0, hits: [] };
      }
      case "scope": {
        if (node.scope === "meta") return { matched: true, score: 0.5, hits: [] };
        const hasChunk = doc.chunks.some((c) => c.kind === node.scope);
        return { matched: hasChunk, score: hasChunk ? 0.5 : 0, hits: [] };
      }
      case "date": {
        const iso = node.field === "created" ? doc.createdAt : doc.lastActivityAt;
        const ok = checkDateBounds(iso, node.bounds);
        return { matched: ok, score: ok ? 1 : 0, hits: [] };
      }
      case "field": {
        if (CONTENT_TEXT_FIELDS.has(node.field)) {
          const kind = node.field as ContentKind;
          if (!activeScopes.has(kind)) return { matched: false, score: 0, hits: [] };
          const hits = matchContentKind(doc, kind, node.matcher);
          if (!hits.length) return { matched: false, score: 0, hits: [] };
          return {
            matched: true,
            score: hits.reduce((sum, h) => sum + h.weight, 0),
            hits,
          };
        }
        const metaField = node.field as Exclude<TextFieldKey, ContentKind>;
        const hits = matchMetaField(doc, metaField, node.matcher);
        if (!hits.length) return { matched: false, score: 0, hits: [] };
        return {
          matched: true,
          score: hits.reduce((sum, h) => sum + h.weight, 0),
          hits,
        };
      }
      case "free": {
        const hits: EvaluatedHit[] = [];
        if (activeScopes.has("meta")) {
          for (const f of ALL_META_FIELDS) {
            hits.push(...matchMetaField(doc, f, node.matcher));
          }
          hits.push(...matchMetaTimes(doc, node.matcher));
        }
        for (const kind of ["user", "assistant", "thinking", "tool"] as const) {
          if (activeScopes.has(kind)) {
            hits.push(...matchContentKind(doc, kind, node.matcher));
          }
        }
        if (!hits.length) return { matched: false, score: 0, hits: [] };
        return {
          matched: true,
          score: hits.reduce((sum, h) => sum + h.weight, 0),
          hits,
        };
      }
    }
  }

  return evalNode(ast);
}

/**
 * Extracts sound FTS5 trigram pre-filter clauses from the top-level conjunction.
 * Every returned clause is guaranteed to be required for a match (zero false negatives).
 */
export interface FtsPrefilterClause {
  term: string;
  scopes: SearchScope[];
}

export function extractFtsPrefilterClauses(
  ast: QueryNode | null,
  activeScopes: ReadonlySet<SearchScope>,
): FtsPrefilterClause[] {
  if (!ast) return [];
  const clauses: FtsPrefilterClause[] = [];

  function collect(node: QueryNode) {
    if (node.type === "and") {
      for (const child of node.children) collect(child);
      return;
    }
    if (node.type === "free") {
      if (node.matcher.kind !== "regex" && [...node.matcher.value].length >= 3) {
        clauses.push({ term: node.matcher.value, scopes: [...activeScopes] });
      }
      return;
    }
    if (node.type === "field") {
      if (node.matcher.kind !== "regex" && [...node.matcher.value].length >= 3) {
        if (CONTENT_TEXT_FIELDS.has(node.field)) {
          clauses.push({ term: node.matcher.value, scopes: [node.field as ContentKind] });
        } else {
          clauses.push({ term: node.matcher.value, scopes: ["meta"] });
        }
      }
    }
  }

  collect(ast);
  return clauses;
}

/**
 * Returns true only when the parsed query is a bare single-character free literal
 * (typical mid-typing input such as "s" or "搜") with no explicit content/field qualifiers.
 */
export function isBareSingleCharQuery(parsed: ParsedSearchQuery): boolean {
  if (!parsed.ast) return false;
  if (parsed.referencesContent || parsed.inScopes.length > 0) return false;
  if (parsed.ast.type !== "free") return false;
  if (parsed.ast.matcher.kind !== "literal") return false;
  return [...parsed.ast.matcher.value].length === 1;
}

const REGEX_META_CHARS = new Set([".", "^", "$", "*", "+", "?", "(", ")", "[", "]", "{", "}", "|", "\\"]);
const ESCAPABLE_LITERAL_PUNCTUATION = new Set([
  ".",
  "^",
  "$",
  "*",
  "+",
  "?",
  "(",
  ")",
  "[",
  "]",
  "{",
  "}",
  "|",
  "\\",
  "/",
  "-",
]);

function isHexSegment(pattern: string, start: number, len: number): boolean {
  if (start + len > pattern.length) return false;
  for (let i = start; i < start + len; i++) {
    const ch = pattern[i]!;
    const ok = (ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F");
    if (!ok) return false;
  }
  return true;
}

function consumeRegexEscape(
  pattern: string,
  backslashIndex: number,
): { literal: string | null; nextIndex: number; unsafe?: boolean } {
  const next = pattern[backslashIndex + 1];
  if (next === undefined) return { literal: null, nextIndex: pattern.length, unsafe: true };
  if (ESCAPABLE_LITERAL_PUNCTUATION.has(next)) {
    return { literal: next, nextIndex: backslashIndex + 2 };
  }
  // Digit escapes (\0-\9) can be legacy octal escapes (\141) or backreferences (\1) — conservatively disable prefilter.
  if (next >= "0" && next <= "9") {
    return { literal: null, nextIndex: backslashIndex + 2, unsafe: true };
  }
  if (next === "x") {
    if (!isHexSegment(pattern, backslashIndex + 2, 2)) {
      return { literal: null, nextIndex: backslashIndex + 2, unsafe: true };
    }
    return { literal: null, nextIndex: backslashIndex + 4 };
  }
  if (next === "u") {
    if (pattern[backslashIndex + 2] === "{") {
      const close = pattern.indexOf("}", backslashIndex + 3);
      if (close === -1 || close === backslashIndex + 3 || !isHexSegment(pattern, backslashIndex + 3, close - (backslashIndex + 3))) {
        return { literal: null, nextIndex: backslashIndex + 2, unsafe: true };
      }
      return { literal: null, nextIndex: close + 1 };
    }
    if (!isHexSegment(pattern, backslashIndex + 2, 4)) {
      return { literal: null, nextIndex: backslashIndex + 2, unsafe: true };
    }
    return { literal: null, nextIndex: backslashIndex + 6 };
  }
  // \p / \P / \k can act as identity escapes in non-Unicode regex mode (e.g. /\k<a|b>xyz/),
  // hiding a live top-level alternation '|'. Conservatively disable trigram prefiltering.
  if (next === "p" || next === "P" || next === "k") {
    return { literal: null, nextIndex: backslashIndex + 2, unsafe: true };
  }
  if (next === "c") {
    const ctrl = pattern[backslashIndex + 2];
    if (!ctrl || !((ctrl >= "a" && ctrl <= "z") || (ctrl >= "A" && ctrl <= "Z"))) {
      return { literal: null, nextIndex: backslashIndex + 2, unsafe: true };
    }
    return { literal: null, nextIndex: backslashIndex + 3 };
  }
  return { literal: null, nextIndex: backslashIndex + 2 };
}

function consumeBraceBlock(pattern: string, openBraceIndex: number): { optional: boolean; nextIndex: number } {
  const close = pattern.indexOf("}", openBraceIndex + 1);
  if (close === -1) return { optional: true, nextIndex: pattern.length };
  const inner = pattern.slice(openBraceIndex + 1, close);
  const optional = inner.startsWith("0");
  let nextIndex = close + 1;
  if (pattern[nextIndex] === "?") nextIndex++;
  return { optional, nextIndex };
}

function hasTopLevelAlternationOrUnsafeEscape(pattern: string): boolean {
  let parenDepth = 0;
  let inCharClass = false;
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === "\\") {
      const esc = consumeRegexEscape(pattern, i);
      if (esc.unsafe) return true;
      i = esc.nextIndex;
      continue;
    }
    if (inCharClass) {
      if (ch === "]") inCharClass = false;
      i++;
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
    } else if (ch === "(") {
      parenDepth++;
    } else if (ch === ")" && parenDepth > 0) {
      parenDepth--;
    } else if (ch === "|" && parenDepth === 0) {
      return true;
    }
    i++;
  }
  return false;
}

/**
 * Conservatively extracts the longest provably mandatory plain literal substring (>= 3 code points)
 * from a regex pattern so FTS5 trigram can narrow candidates without false negatives.
 * Returns null if the pattern has top-level alternation, ambiguous escapes, or no safe mandatory literal run.
 */
export function extractSafeRegexLiteral(pattern: string): string | null {
  if (!pattern || hasTopLevelAlternationOrUnsafeEscape(pattern)) return null;

  let best = "";
  let current = "";
  let parenDepth = 0;
  let inCharClass = false;

  const flush = () => {
    if ([...current].length > [...best].length) best = current;
    current = "";
  };

  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (inCharClass) {
      if (ch === "\\") {
        i = consumeRegexEscape(pattern, i).nextIndex;
      } else {
        if (ch === "]") inCharClass = false;
        i++;
      }
      continue;
    }
    if (ch === "[") {
      flush();
      inCharClass = true;
      i++;
      continue;
    }
    if (ch === "(") {
      flush();
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ")") {
      flush();
      if (parenDepth > 0) parenDepth--;
      i++;
      continue;
    }
    if (parenDepth > 0) {
      if (ch === "\\") i = consumeRegexEscape(pattern, i).nextIndex;
      else i++;
      continue;
    }
    if (ch === "{") {
      flush();
      i = consumeBraceBlock(pattern, i).nextIndex;
      continue;
    }

    let literalToken: string | null = null;
    let nextIdx = i + 1;
    if (ch === "\\") {
      const esc = consumeRegexEscape(pattern, i);
      literalToken = esc.literal;
      nextIdx = esc.nextIndex;
      if (literalToken === null) {
        flush();
        i = nextIdx;
        continue;
      }
    } else if (REGEX_META_CHARS.has(ch)) {
      flush();
      i++;
      continue;
    } else {
      const cp = pattern.codePointAt(i) ?? 0;
      const charLen = cp > 0xffff ? 2 : 1;
      literalToken = pattern.slice(i, i + charLen);
      nextIdx = i + charLen;
    }

    const follower = pattern[nextIdx];
    if (follower === "?" || follower === "*") {
      flush();
      i = nextIdx + 1;
      if (pattern[i] === "?") i++;
      continue;
    }
    if (follower === "{") {
      const brace = consumeBraceBlock(pattern, nextIdx);
      if (brace.optional) {
        flush();
        i = brace.nextIndex;
        continue;
      }
      // Quantifier requires >= 1 occurrence, so literalToken itself is mandatory,
      // but anything after it is not contiguous unless it was {1}.
      current += literalToken;
      flush();
      i = brace.nextIndex;
      continue;
    }

    current += literalToken;
    i = nextIdx;
  }
  flush();

  return [...best].length >= 3 ? best : null;
}
