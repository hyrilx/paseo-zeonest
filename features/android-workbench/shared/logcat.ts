import type { LogcatEntry, LogcatStyle, LogLevel } from "./contracts";

export const LOG_LEVEL_ORDER: Record<LogLevel, number> = {
  V: 0,
  D: 1,
  I: 2,
  W: 3,
  E: 4,
  A: 5,
};

export const LOG_LEVEL_NAMES: Record<LogLevel, string> = {
  V: "Verbose",
  D: "Debug",
  I: "Info",
  W: "Warn",
  E: "Error",
  A: "Assert",
};

const LEVEL_ALIAS_MAP: Record<string, LogLevel> = {
  v: "V",
  verbose: "V",
  d: "D",
  debug: "D",
  i: "I",
  info: "I",
  w: "W",
  warn: "W",
  warning: "W",
  e: "E",
  error: "E",
  a: "A",
  assert: "A",
  f: "A",
  fatal: "A",
};

export function normalizeLogLevel(raw: string): LogLevel | undefined {
  return LEVEL_ALIAS_MAP[raw.trim().toLowerCase()];
}

// Formats supported:
// 1. threadtime,uid: `12-12 10:23:45.123 u0_a123 1234 5678 I MyTag   : message`
// 2. threadtime:     `12-12 10:23:45.123  1234  5678 I MyTag   : message`
// 3. threadtime,epoch,uid: `1733999025.123 10123  1234  5678 I MyTag   : message`
// 4. brief:          `I/MyTag( 1234): message`
const RE_THREADTIME_UID = /^(\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d{3})\s+([A-Za-z0-9_]+)\s+(\d+)\s+(\d+)\s+([VDIWEAF])\s+(.*?)\s*:\s?(.*)$/u;
const RE_THREADTIME = /^(\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d{3})\s+(\d+)\s+(\d+)\s+([VDIWEAF])\s+(.*?)\s*:\s?(.*)$/u;
const RE_EPOCH_UID = /^(\d{9,13}\.\d{3})\s+([A-Za-z0-9_]+)\s+(\d+)\s+(\d+)\s+([VDIWEAF])\s+(.*?)\s*:\s?(.*)$/u;
const RE_EPOCH = /^(\d{9,13}\.\d{3})\s+(\d+)\s+(\d+)\s+([VDIWEAF])\s+(.*?)\s*:\s?(.*)$/u;
const RE_BRIEF = /^([VDIWEAF])\/([^(]+)\(\s*(\d+)\):\s?(.*)$/u;

function formatEpochToTimestamp(epochSecStr: string): { timestamp: string; epochMs: number } {
  const sec = Number(epochSecStr);
  const epochMs = Number.isFinite(sec) ? Math.round(sec * 1000) : Date.now();
  const d = new Date(epochMs);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const pad3 = (n: number) => String(n).padStart(3, "0");
  const timestamp = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}`;
  return { timestamp, epochMs };
}

function mapRawLevel(ch: string): LogLevel {
  if (ch === "F") return "A";
  if (ch === "V" || ch === "D" || ch === "I" || ch === "W" || ch === "E" || ch === "A") return ch;
  return "I";
}

export function parseLogcatLine(
  rawLine: string,
  id: number,
  processMap?: Readonly<Record<number, string>>,
): LogcatEntry | null {
  const line = rawLine.replace(/\r$/u, "");
  if (!line || line.startsWith("--------- beginning of ")) {
    return null;
  }

  let match = RE_THREADTIME_UID.exec(line);
  if (match) {
    const pid = Number.parseInt(match[3]!, 10);
    const tid = Number.parseInt(match[4]!, 10);
    return {
      id,
      timestamp: match[1]!.replace(/\s+/u, " "),
      pid,
      tid,
      uid: match[2],
      packageName: processMap?.[pid],
      level: mapRawLevel(match[5]!),
      tag: match[6]!.trim(),
      message: match[7] ?? "",
      raw: line,
    };
  }

  match = RE_THREADTIME.exec(line);
  if (match) {
    const pid = Number.parseInt(match[2]!, 10);
    const tid = Number.parseInt(match[3]!, 10);
    return {
      id,
      timestamp: match[1]!.replace(/\s+/u, " "),
      pid,
      tid,
      packageName: processMap?.[pid],
      level: mapRawLevel(match[4]!),
      tag: match[5]!.trim(),
      message: match[6] ?? "",
      raw: line,
    };
  }

  match = RE_EPOCH_UID.exec(line);
  if (match) {
    const { timestamp, epochMs } = formatEpochToTimestamp(match[1]!);
    const pid = Number.parseInt(match[3]!, 10);
    const tid = Number.parseInt(match[4]!, 10);
    return {
      id,
      timestamp,
      epochMs,
      pid,
      tid,
      uid: match[2],
      packageName: processMap?.[pid],
      level: mapRawLevel(match[5]!),
      tag: match[6]!.trim(),
      message: match[7] ?? "",
      raw: line,
    };
  }

  match = RE_EPOCH.exec(line);
  if (match) {
    const { timestamp, epochMs } = formatEpochToTimestamp(match[1]!);
    const pid = Number.parseInt(match[2]!, 10);
    const tid = Number.parseInt(match[3]!, 10);
    return {
      id,
      timestamp,
      epochMs,
      pid,
      tid,
      packageName: processMap?.[pid],
      level: mapRawLevel(match[4]!),
      tag: match[5]!.trim(),
      message: match[6] ?? "",
      raw: line,
    };
  }

  match = RE_BRIEF.exec(line);
  if (match) {
    const pid = Number.parseInt(match[3]!, 10);
    return {
      id,
      timestamp: "",
      pid,
      tid: pid,
      packageName: processMap?.[pid],
      level: mapRawLevel(match[1]!),
      tag: match[2]!.trim(),
      message: match[4] ?? "",
      raw: line,
    };
  }

  // Fallback for unstructured lines (e.g. native crash dump / stack trace lines)
  return {
    id,
    timestamp: "",
    pid: 0,
    tid: 0,
    level: "I",
    tag: "",
    message: line,
    raw: line,
  };
}

// ---- Android Studio-style Logcat Query Engine ----

export type QueryTermField = "package" | "tag" | "message" | "line" | "pid" | "level" | "any";

export interface QueryTerm {
  field: QueryTermField;
  value: string;
  negated: boolean;
  regex: boolean;
  compiled?: RegExp | null;
}

export interface ParsedLogcatQuery {
  raw: string;
  terms: QueryTerm[];
  minLevel?: LogLevel;
  regexError?: string;
}

function tokenizeQuery(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "\"" | "'" | null = null;
  let escaping = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "\"" || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (escaping) current += "\\";
  if (current) tokens.push(current);
  return tokens;
}

const KEY_VALUE_RE = /^(-?)(package|pkg|tag|message|msg|line|pid|level)(~?):(.*)$/iu;

function canonicalField(raw: string): QueryTermField {
  const lower = raw.toLowerCase();
  if (lower === "pkg") return "package";
  if (lower === "msg") return "message";
  if (lower === "package" || lower === "tag" || lower === "message" || lower === "line" || lower === "pid" || lower === "level") {
    return lower;
  }
  return "any";
}

export function parseLogcatQuery(
  rawQuery: string,
  options: { caseSensitive?: boolean; defaultRegex?: boolean } = {},
): ParsedLogcatQuery {
  const trimmed = rawQuery.trim();
  if (!trimmed) return { raw: rawQuery, terms: [] };

  const flags = options.caseSensitive ? "u" : "iu";
  const tokens = tokenizeQuery(trimmed);
  const terms: QueryTerm[] = [];
  let minLevel: LogLevel | undefined;
  let regexError: string | undefined;

  for (const token of tokens) {
    const kv = KEY_VALUE_RE.exec(token);
    if (kv) {
      const negated = kv[1] === "-";
      const field = canonicalField(kv[2]!);
      const isRegex = kv[3] === "~" || (!!options.defaultRegex && field !== "pid" && field !== "level");
      const value = kv[4] ?? "";
      if (!value) continue;

      if (field === "level" && !negated) {
        const parsedLevel = normalizeLogLevel(value);
        if (parsedLevel) {
          if (!minLevel || LOG_LEVEL_ORDER[parsedLevel] > LOG_LEVEL_ORDER[minLevel]) {
            minLevel = parsedLevel;
          }
          continue;
        }
      }

      let compiled: RegExp | null | undefined;
      if (isRegex) {
        try {
          compiled = new RegExp(value, flags);
        } catch (err) {
          compiled = null;
          regexError ??= err instanceof Error ? err.message : "无效正则表达式";
        }
      }
      terms.push({ field, value, negated, regex: isRegex, compiled });
      continue;
    }

    const negated = token.startsWith("-") && token.length > 1;
    const value = negated ? token.slice(1) : token;
    const isRegex = !!options.defaultRegex;
    let compiled: RegExp | null | undefined;
    if (isRegex) {
      try {
        compiled = new RegExp(value, flags);
      } catch (err) {
        compiled = null;
        regexError ??= err instanceof Error ? err.message : "无效正则表达式";
      }
    }
    terms.push({ field: "any", value, negated, regex: isRegex, compiled });
  }

  return { raw: rawQuery, terms, minLevel, regexError };
}

function matchString(target: string, term: QueryTerm, caseSensitive: boolean): boolean {
  if (term.regex) {
    if (!term.compiled) return false;
    return term.compiled.test(target);
  }
  if (caseSensitive) return target.includes(term.value);
  return target.toLowerCase().includes(term.value.toLowerCase());
}

export interface LogcatFilterOptions {
  enabledLevels?: ReadonlySet<LogLevel>;
  selectedPackage?: string;
  caseSensitive?: boolean;
}

export function matchesLogcatEntry(
  entry: LogcatEntry,
  query: ParsedLogcatQuery,
  options: LogcatFilterOptions = {},
): boolean {
  const caseSensitive = !!options.caseSensitive;

  if (options.enabledLevels && !options.enabledLevels.has(entry.level)) {
    return false;
  }

  if (query.minLevel && LOG_LEVEL_ORDER[entry.level] < LOG_LEVEL_ORDER[query.minLevel]) {
    return false;
  }

  if (options.selectedPackage) {
    const pkg = entry.packageName ?? "";
    if (!pkg || pkg !== options.selectedPackage) {
      return false;
    }
  }

  for (const term of query.terms) {
    let matched = false;
    switch (term.field) {
      case "package":
        matched = matchString(entry.packageName ?? "", term, caseSensitive);
        break;
      case "tag":
        matched = matchString(entry.tag, term, caseSensitive);
        break;
      case "message":
        matched = matchString(entry.message, term, caseSensitive);
        break;
      case "line":
        matched = matchString(entry.raw, term, caseSensitive);
        break;
      case "pid":
        matched = String(entry.pid) === term.value.trim();
        break;
      case "level": {
        const lvl = normalizeLogLevel(term.value);
        matched = lvl ? entry.level === lvl : false;
        break;
      }
      case "any": {
        matched =
          matchString(entry.message, term, caseSensitive) ||
          matchString(entry.tag, term, caseSensitive) ||
          matchString(entry.packageName ?? "", term, caseSensitive);
        break;
      }
    }
    if (term.negated ? matched : !matched) {
      return false;
    }
  }

  return true;
}

// ---- In-View Search & Highlight ----

export interface TextHighlightSpan {
  text: string;
  matched: boolean;
}

export function findMatchingEntryIndices(
  entries: readonly LogcatEntry[],
  search: string,
  options: { regex?: boolean; caseSensitive?: boolean } = {},
): { indices: number[]; regexError?: string } {
  const needle = search.trim();
  if (!needle) return { indices: [] };

  let re: RegExp | undefined;
  if (options.regex) {
    try {
      re = new RegExp(needle, options.caseSensitive ? "u" : "iu");
    } catch (err) {
      return { indices: [], regexError: err instanceof Error ? err.message : "无效正则表达式" };
    }
  }

  const lowerNeedle = options.caseSensitive ? needle : needle.toLowerCase();
  const indices: number[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const hay = `${entry.tag} ${entry.packageName ?? ""} ${entry.message}`;
    const hit = re
      ? re.test(hay)
      : (options.caseSensitive ? hay : hay.toLowerCase()).includes(lowerNeedle);
    if (hit) indices.push(i);
  }
  return { indices };
}

export function splitHighlightSpans(
  text: string,
  search: string,
  options: { regex?: boolean; caseSensitive?: boolean } = {},
): TextHighlightSpan[] {
  const needle = search.trim();
  if (!needle || !text) return [{ text, matched: false }];

  if (options.regex) {
    try {
      const re = new RegExp(needle, options.caseSensitive ? "gu" : "giu");
      const spans: TextHighlightSpan[] = [];
      let lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = re.exec(text)) !== null) {
        if (match[0].length === 0) {
          re.lastIndex += 1;
          continue;
        }
        if (match.index > lastIndex) {
          spans.push({ text: text.slice(lastIndex, match.index), matched: false });
        }
        spans.push({ text: match[0], matched: true });
        lastIndex = match.index + match[0].length;
        if (spans.length > 64) break;
      }
      if (lastIndex < text.length) {
        spans.push({ text: text.slice(lastIndex), matched: false });
      }
      return spans.length ? spans : [{ text, matched: false }];
    } catch {
      return [{ text, matched: false }];
    }
  }

  const haystack = options.caseSensitive ? text : text.toLowerCase();
  const target = options.caseSensitive ? needle : needle.toLowerCase();
  const spans: TextHighlightSpan[] = [];
  let cursor = 0;
  let found = haystack.indexOf(target, cursor);
  while (found !== -1) {
    if (found > cursor) {
      spans.push({ text: text.slice(cursor, found), matched: false });
    }
    spans.push({ text: text.slice(found, found + needle.length), matched: true });
    cursor = found + needle.length;
    if (spans.length > 64) break;
    found = haystack.indexOf(target, cursor);
  }
  if (cursor < text.length) {
    spans.push({ text: text.slice(cursor), matched: false });
  }
  return spans.length ? spans : [{ text, matched: false }];
}

// ---- Formatting, Style Presets & Tag Hash Colors ----

export function applyDensityPreset(style: LogcatStyle, density: LogcatStyle["density"]): LogcatStyle {
  if (density === "compact") {
    return {
      ...style,
      density: "compact",
      showTimestamp: "time",
      showPidTid: false,
      showPackage: false,
      showTag: true,
      showLevelBadge: true,
      lineSpacing: "tight",
    };
  }
  if (density === "standard") {
    return {
      ...style,
      density: "standard",
      showTimestamp: "time",
      showPidTid: true,
      showPackage: true,
      showTag: true,
      showLevelBadge: true,
      lineSpacing: "normal",
    };
  }
  return { ...style, density: "custom" };
}

export function formatEntryTimestamp(timestamp: string, mode: LogcatStyle["showTimestamp"]): string {
  if (mode === "off" || !timestamp) return "";
  if (mode === "full") return timestamp;
  const spaceIdx = timestamp.indexOf(" ");
  return spaceIdx >= 0 ? timestamp.slice(spaceIdx + 1) : timestamp;
}

export function formatLogcatEntryText(entry: LogcatEntry, style: LogcatStyle): string {
  const parts: string[] = [];
  const ts = formatEntryTimestamp(entry.timestamp, style.showTimestamp);
  if (ts) parts.push(ts);
  if (style.showPidTid && entry.pid > 0) parts.push(`${entry.pid}-${entry.tid}`);
  if (style.showTag && entry.tag) parts.push(entry.tag);
  if (style.showPackage && entry.packageName) parts.push(entry.packageName);
  if (style.showLevelBadge) parts.push(entry.level);
  parts.push(entry.message);
  return parts.join("  ");
}

const TAG_PALETTE_DARK = [
  "#68B5F8",
  "#4FD1C5",
  "#81C784",
  "#FFB74D",
  "#4FC3F7",
  "#A5D6A7",
  "#FFD54F",
  "#90CAF9",
  "#80CBC4",
  "#F48FB1",
];

const TAG_PALETTE_LIGHT = [
  "#1565C0",
  "#00796B",
  "#2E7D32",
  "#C66900",
  "#0277BD",
  "#388E3C",
  "#AD1457",
  "#283593",
  "#00695C",
  "#B71C1C",
];

export function tagHashColor(tag: string, dark: boolean): string {
  const palette = dark ? TAG_PALETTE_DARK : TAG_PALETTE_LIGHT;
  let hash = 2166136261;
  for (let i = 0; i < tag.length; i += 1) {
    hash ^= tag.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return palette[Math.abs(hash) % palette.length]!;
}
