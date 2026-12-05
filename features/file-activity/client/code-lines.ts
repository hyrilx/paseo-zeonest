export type CodeLine = {
  text: string;
  kind: "context" | "add" | "remove" | "hunk" | "meta";
  old?: number;
  next?: number;
};

export interface DiffStats {
  additions: number;
  deletions: number;
  firstNewLine?: number;
  firstNewLineEnd?: number;
}

const DIFF_HEADER_PATTERN = /^(?:Index: |={3,}$|--- |\+\+\+ |diff --git |index [0-9a-f])/;

export function codeLines(text: string, diff: boolean): CodeLine[] {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  if (!diff) {
    return lines.map((line, index) => ({ text: line, kind: "context", next: index + 1 }));
  }

  let old: number | undefined;
  let next: number | undefined;
  let inHunk = false;
  let oldRemaining = 0;
  let nextRemaining = 0;

  return lines.map((line): CodeLine => {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (line.startsWith("@@")) {
      old = hunk ? Number(hunk[1]) : undefined;
      next = hunk ? Number(hunk[3]) : undefined;
      oldRemaining = hunk ? Number(hunk[2] ?? 1) : 0;
      nextRemaining = hunk ? Number(hunk[4] ?? 1) : 0;
      inHunk = !hunk || oldRemaining + nextRemaining > 0;
      return { text: line, kind: "hunk" };
    }
    if (line.startsWith("\\") || (!inHunk && (line.startsWith("--- ") || line.startsWith("+++ ")))) {
      return { text: line, kind: "meta" };
    }
    const kind = line.startsWith("+")
      ? "add"
      : line.startsWith("-")
        ? "remove"
        : line.startsWith(" ")
          ? "context"
          : "meta";
    const row: CodeLine = { text: line, kind };
    if (inHunk && kind !== "meta") {
      if (kind !== "add" && old !== undefined) {
        row.old = old++;
        oldRemaining--;
      }
      if (kind !== "remove" && next !== undefined) {
        row.next = next++;
        nextRemaining--;
      }
      if (old !== undefined && next !== undefined && oldRemaining <= 0 && nextRemaining <= 0) {
        inHunk = false;
      }
    }
    return row;
  });
}

export function visibleCodeLines(text: string, diff: boolean): CodeLine[] {
  return codeLines(text, diff).filter(
    (line) => !diff || line.kind !== "meta" || !DIFF_HEADER_PATTERN.test(line.text),
  );
}

export function countTextLines(text: string): number {
  if (!text) return 0;
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines.length;
}

export function analyzeDiff(diff: string): DiffStats {
  const lines = codeLines(diff, true);
  let additions = 0;
  let deletions = 0;
  let firstNewLine: number | undefined;
  let firstNewLineEnd: number | undefined;

  for (const line of lines) {
    if (line.kind === "hunk" && firstNewLine === undefined) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line.text);
      if (hunk) {
        const start = Number(hunk[3]);
        const count = Number(hunk[4] ?? 1);
        if (start > 0) {
          firstNewLine = start;
          firstNewLineEnd = count > 1 ? start + count - 1 : start;
        }
      }
    } else if (line.kind === "add") {
      additions++;
      if (firstNewLine === undefined) {
        const inlineLine = /^\+\s*(\d+)(?:\s|$)/.exec(line.text);
        if (inlineLine) {
          const parsed = Number(inlineLine[1]);
          if (parsed > 0) firstNewLine = parsed;
        }
      }
    } else if (line.kind === "remove") {
      deletions++;
    }
  }

  return { additions, deletions, firstNewLine, firstNewLineEnd };
}
