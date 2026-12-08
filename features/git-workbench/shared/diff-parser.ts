import { diffWordsWithSpace } from "diff";

export type DiffLineKind = "context" | "add" | "remove" | "no-newline";

export interface WordSegment {
  text: string;
  changed: boolean;
}

export interface ParsedDiffLine {
  kind: DiffLineKind;
  oldLine?: number;
  newLine?: number;
  /** Raw line text WITHOUT the leading '+', '-', or ' ' prefix. */
  content: string;
  /** Original raw unified diff line INCLUDING prefix (needed for patch reconstruction). */
  raw: string;
}

export interface ParsedDiffHunk {
  index: number;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  heading: string;
  lines: ParsedDiffLine[];
  additions: number;
  deletions: number;
}

export interface ParsedDiff {
  headers: string[];
  oldFile?: string;
  newFile?: string;
  hunks: ParsedDiffHunk[];
  additions: number;
  deletions: number;
  isBinary: boolean;
}

export interface SideBySideRow {
  left?: {
    lineNumber?: number;
    kind: "context" | "remove";
    content: string;
    segments?: WordSegment[];
  };
  right?: {
    lineNumber?: number;
    kind: "context" | "add";
    content: string;
    segments?: WordSegment[];
  };
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/u;

export function parseUnifiedDiff(raw: string): ParsedDiff {
  if (!raw.trim()) {
    return { headers: [], hunks: [], additions: 0, deletions: 0, isBinary: false };
  }
  const normalized = raw.replace(/\r\n/gu, "\n");
  const rawLines = normalized.split("\n");
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  const headers: string[] = [];
  const hunks: ParsedDiffHunk[] = [];
  let oldFile: string | undefined;
  let newFile: string | undefined;
  let isBinary = false;
  let current: ParsedDiffHunk | null = null;
  let oldCursor = 0;
  let newCursor = 0;
  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const line of rawLines) {
    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch) {
      const oldStart = Number.parseInt(hunkMatch[1]!, 10);
      const oldCount = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
      const newStart = Number.parseInt(hunkMatch[3]!, 10);
      const newCount = hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1;
      const heading = (hunkMatch[5] ?? "").trim();
      current = {
        index: hunks.length,
        header: line,
        oldStart,
        oldCount,
        newStart,
        newCount,
        heading,
        lines: [],
        additions: 0,
        deletions: 0,
      };
      hunks.push(current);
      oldCursor = oldStart;
      newCursor = newStart;
      continue;
    }

    if (!current) {
      headers.push(line);
      if (line.startsWith("--- ")) oldFile = line.slice(4);
      else if (line.startsWith("+++ ")) newFile = line.slice(4);
      else if (line.startsWith("Binary files ") || line === "GIT binary patch") isBinary = true;
      continue;
    }

    if (line.startsWith("+")) {
      current.lines.push({
        kind: "add",
        newLine: newCursor++,
        content: line.slice(1),
        raw: line,
      });
      current.additions++;
      totalAdditions++;
    } else if (line.startsWith("-")) {
      current.lines.push({
        kind: "remove",
        oldLine: oldCursor++,
        content: line.slice(1),
        raw: line,
      });
      current.deletions++;
      totalDeletions++;
    } else if (line.startsWith("\\")) {
      current.lines.push({
        kind: "no-newline",
        content: line.slice(1).trim(),
        raw: line,
      });
    } else {
      const content = line.startsWith(" ") ? line.slice(1) : line;
      current.lines.push({
        kind: "context",
        oldLine: oldCursor++,
        newLine: newCursor++,
        content,
        raw: line.startsWith(" ") ? line : ` ${line}`,
      });
    }
  }

  return {
    headers,
    oldFile,
    newFile,
    hunks,
    additions: totalAdditions,
    deletions: totalDeletions,
    isBinary,
  };
}

/**
 * Reconstructs a valid standalone unified patch containing only a single hunk,
 * suitable for `git apply --cached` (stage), `git apply --cached -R` (unstage),
 * or `git apply -R` (revert working tree hunk).
 */
export function buildHunkPatch(parsed: ParsedDiff, hunkIndex: number): string | null {
  const hunk = parsed.hunks[hunkIndex];
  if (!hunk) return null;
  const headerLines = parsed.headers.filter(
    (line) =>
      line.startsWith("diff --git ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ "),
  );
  if (!headerLines.some((line) => line.startsWith("--- ")) || !headerLines.some((line) => line.startsWith("+++ "))) {
    return null;
  }
  const body = hunk.lines.map((line) => line.raw);
  return `${[...headerLines, hunk.header, ...body].join("\n")}\n`;
}

const MAX_WORD_DIFF_LENGTH = 400;

export function computeWordDiffPair(
  removedText: string,
  addedText: string,
): { left: WordSegment[]; right: WordSegment[] } {
  if (
    removedText.length > MAX_WORD_DIFF_LENGTH ||
    addedText.length > MAX_WORD_DIFF_LENGTH ||
    removedText === addedText
  ) {
    return {
      left: [{ text: removedText, changed: false }],
      right: [{ text: addedText, changed: false }],
    };
  }
  const parts = diffWordsWithSpace(removedText, addedText);
  const left: WordSegment[] = [];
  const right: WordSegment[] = [];
  for (const part of parts) {
    if (part.added) {
      right.push({ text: part.value, changed: true });
    } else if (part.removed) {
      left.push({ text: part.value, changed: true });
    } else {
      left.push({ text: part.value, changed: false });
      right.push({ text: part.value, changed: false });
    }
  }
  return { left, right };
}

/**
 * Converts a parsed hunk into paired rows for Side-by-Side Diff viewing,
 * including intra-line word-diff segments for paired remove/add runs.
 */
export function buildSideBySideRows(hunk: ParsedDiffHunk): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let i = 0;
  while (i < hunk.lines.length) {
    const line = hunk.lines[i]!;
    if (line.kind === "no-newline") {
      i++;
      continue;
    }
    if (line.kind === "context") {
      rows.push({
        left: { lineNumber: line.oldLine, kind: "context", content: line.content },
        right: { lineNumber: line.newLine, kind: "context", content: line.content },
      });
      i++;
      continue;
    }

    // Collect contiguous block of removes followed by contiguous adds
    const removes: ParsedDiffLine[] = [];
    const adds: ParsedDiffLine[] = [];
    while (i < hunk.lines.length && (hunk.lines[i]!.kind === "remove" || hunk.lines[i]!.kind === "no-newline")) {
      if (hunk.lines[i]!.kind === "remove") removes.push(hunk.lines[i]!);
      i++;
    }
    while (i < hunk.lines.length && (hunk.lines[i]!.kind === "add" || hunk.lines[i]!.kind === "no-newline")) {
      if (hunk.lines[i]!.kind === "add") adds.push(hunk.lines[i]!);
      i++;
    }

    const pairCount = Math.max(removes.length, adds.length);
    for (let k = 0; k < pairCount; k++) {
      const rem = removes[k];
      const add = adds[k];
      if (rem && add) {
        const words = computeWordDiffPair(rem.content, add.content);
        rows.push({
          left: { lineNumber: rem.oldLine, kind: "remove", content: rem.content, segments: words.left },
          right: { lineNumber: add.newLine, kind: "add", content: add.content, segments: words.right },
        });
      } else if (rem) {
        rows.push({
          left: { lineNumber: rem.oldLine, kind: "remove", content: rem.content },
        });
      } else if (add) {
        rows.push({
          right: { lineNumber: add.newLine, kind: "add", content: add.content },
        });
      }
    }
  }
  return rows;
}
