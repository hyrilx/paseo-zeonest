import { MAX_SNIPPET_LENGTH } from "./contracts";

export interface TaskCounts {
  todoTotal: number;
  todoDone: number;
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/(^|[\s(（【「『])\*([^*\s][^*]*?)\*(?=[\s).,，。！？；：）\]」』]|$)/g, "$1$2");
}

function cleanLine(line: string): string {
  const trimmed = line.trimStart();
  if (/^(?:`{3,}|~{3,})/.test(trimmed)) return "";
  const withoutQuote = trimmed.replace(/^(?:>[ \t]*)+/, "");
  const withoutBlockPrefix = withoutQuote.replace(
    /^(?:#{1,6}[ \t]+|(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)/,
    "",
  );
  return stripInlineMarkdown(withoutBlockPrefix);
}

function clampText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const head = text.slice(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
  return `${head}…`;
}

/** Count Markdown task list checkboxes while ignoring fenced code blocks and escaped markers. */
export function countTasks(markdown: string): TaskCounts {
  let todoTotal = 0;
  let todoDone = 0;
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  for (const rawLine of markdown.split(/\r?\n/)) {
    const withoutQuotes = rawLine.replace(/^(?:[ \t]*>[ \t]?)+/, "");
    const fence = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(withoutQuotes);
    if (fence) {
      const marker = fence[1]!;
      const char = marker[0] as "`" | "~";
      if (!fenceChar) {
        if (char !== "`" || !fence[2]?.includes("`")) {
          fenceChar = char;
          fenceLen = marker.length;
        }
        continue;
      }
      if (char === fenceChar && marker.length >= fenceLen && !fence[2]?.trim()) {
        fenceChar = null;
        fenceLen = 0;
        continue;
      }
    }
    if (fenceChar) continue;
    const taskMatch = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])\](?:[ \t]+|$)/.exec(withoutQuotes);
    if (taskMatch) {
      todoTotal++;
      if (taskMatch[1] !== " ") todoDone++;
    }
  }
  return { todoTotal, todoDone };
}

/** A clean plain-text excerpt for list rows, stripping block and inline Markdown syntax. */
export function noteSnippet(markdown: string): string {
  const excerpt = markdown
    .split(/\r?\n/)
    .map(cleanLine)
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return clampText(excerpt, MAX_SNIPPET_LENGTH);
}

/** Find a case-insensitive full-text match and build a bounded contextual excerpt around it. */
export function searchExcerpt(markdown: string, query: string): string | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  const plain = markdown
    .split(/\r?\n/)
    .map(cleanLine)
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  let source = plain;
  let matchIndex = plain.toLowerCase().indexOf(needle);
  if (matchIndex < 0) {
    const collapsedRaw = markdown.replace(/\s+/g, " ").trim();
    matchIndex = collapsedRaw.toLowerCase().indexOf(needle);
    if (matchIndex < 0) return null;
    source = collapsedRaw;
  }
  if (source.length <= MAX_SNIPPET_LENGTH) return source;
  const contextBefore = Math.min(36, Math.floor((MAX_SNIPPET_LENGTH - needle.length) / 3));
  let start = Math.max(0, matchIndex - contextBefore);
  // Avoid landing in the middle of a surrogate pair.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(source[start] ?? "")) start++;
  const prefix = start > 0 ? "…" : "";
  const remaining = MAX_SNIPPET_LENGTH - prefix.length;
  const slice = source.slice(start);
  return prefix + clampText(slice, remaining);
}
