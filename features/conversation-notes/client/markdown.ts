import { parser, TaskList } from "@lezer/markdown";

export interface Selection { start: number; end: number }
export type Format =
  | "bold"
  | "italic"
  | "strike"
  | "code"
  | "codeblock"
  | "heading"
  | "quote"
  | "bullet"
  | "ordered"
  | "checklist"
  | "link"
  | "toggle-task";

interface Edit { from: number; to: number; text: string }
export interface TaskMarker { from: number; to: number; bodyEnd: number; checked: boolean }

export const taskParser = parser.configure(TaskList);

export function taskMarkers(markdown: string): TaskMarker[] {
  const markers: TaskMarker[] = [];
  taskParser.parse(markdown).iterate({ enter(node) {
    if (node.name === "TaskMarker") {
      markers.push({ from: node.from, to: node.to, bodyEnd: node.node.parent?.to ?? node.to, checked: markdown[node.from + 1] !== " " });
    }
  } });
  return markers;
}

export function toggleTaskMarker(markdown: string, marker: TaskMarker) {
  const token = markdown.slice(marker.from, marker.to);
  if (!/^\[[ xX]\]$/u.test(token) || (token[1] !== " ") !== marker.checked) return markdown;
  return markdown.slice(0, marker.from + 1) + (marker.checked ? " " : "x") + markdown.slice(marker.from + 2);
}

function clampSelection(markdown: string, range: Selection): Selection {
  const start = Math.max(0, Math.min(range.start, markdown.length));
  const end = Math.max(start, Math.min(range.end, markdown.length));
  return { start, end };
}

function replace(markdown: string, selection: Selection, edits: Edit[]) {
  const move = (offset: number) => {
    let shift = 0;
    for (const { from, to, text } of edits) {
      if (offset < from) break;
      if (offset < to) return from + shift + text.length;
      shift += text.length - (to - from);
    }
    return offset + shift;
  };
  let output = "", cursor = 0;
  for (const { from, to, text } of edits) {
    output += markdown.slice(cursor, from) + text;
    cursor = to;
  }
  return { markdown: output + markdown.slice(cursor), selection: { start: move(selection.start), end: move(selection.end) } };
}

function wrap(markdown: string, { start, end }: Selection, marker: string) {
  const before = markdown.slice(0, start), after = markdown.slice(end);
  const middle = markdown.slice(start, end);
  const size = marker.length;
  if (before.endsWith(marker) && after.startsWith(marker)) {
    return { markdown: before.slice(0, -size) + middle + after.slice(size), selection: { start: start - size, end: end - size } };
  }
  if (middle.length >= 2 * size && middle.startsWith(marker) && middle.endsWith(marker)) {
    return { markdown: before + middle.slice(size, -size) + after, selection: { start, end: end - size * 2 } };
  }
  return { markdown: before + marker + middle + marker + after, selection: { start: start + size, end: end + size } };
}

function formatLink(markdown: string, { start, end }: Selection) {
  const before = markdown.slice(0, start);
  const selected = markdown.slice(start, end);
  const after = markdown.slice(end);
  if (selected) {
    if (/^https?:\/\/\S+$/u.test(selected.trim())) {
      const label = "链接";
      const inserted = `[${label}](${selected.trim()})`;
      return {
        markdown: before + inserted + after,
        selection: { start: start + 1, end: start + 1 + label.length },
      };
    }
    const url = "https://";
    const inserted = `[${selected}](${url})`;
    const urlStart = start + selected.length + 3;
    return {
      markdown: before + inserted + after,
      selection: { start: urlStart, end: urlStart + url.length },
    };
  }
  const label = "链接文字";
  const inserted = `[${label}](https://)`;
  return {
    markdown: before + inserted + after,
    selection: { start: start + 1, end: start + 1 + label.length },
  };
}

function formatCodeBlock(markdown: string, { start, end }: Selection) {
  const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
  const before = markdown.slice(0, start);
  const middle = markdown.slice(start, end);
  const after = markdown.slice(end);
  const lead = before.length > 0 && !before.endsWith("\n") && !before.endsWith("\r") ? newline : "";
  const trail = after.length > 0 && !after.startsWith("\n") && !after.startsWith("\r") ? newline : "";
  const open = `${lead}\`\`\`${newline}`;
  const close = `${newline}\`\`\`${trail}`;
  return {
    markdown: before + open + middle + close + after,
    selection: { start: start + open.length, end: start + open.length + middle.length },
  };
}

function formatQuote(markdown: string, selection: Selection) {
  const { start, end } = selection;
  const lines = markdown.split(/(\r\n|\r|\n)/u);
  const selected: { from: number; quotePrefix: string; text: string }[] = [];
  let offset = 0;
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i] ?? "";
    const next = offset + line.length + (lines[i + 1]?.length ?? 0);
    if ((start < next || i === lines.length - 1) && (offset < end || (start === end && offset <= start))) {
      const quotePrefix = /^[\t ]*>[\t ]?/u.exec(line)?.[0] ?? "";
      selected.push({ from: offset, quotePrefix, text: line });
    }
    offset = next;
  }
  const remove = selected.length > 0 && selected.every((item) => item.quotePrefix.length > 0);
  const edits: Edit[] = selected.map(({ from, quotePrefix }) =>
    remove
      ? { from, to: from + quotePrefix.length, text: "" }
      : { from, to: from, text: "> " },
  );
  return replace(markdown, selection, edits);
}

function formatLines(markdown: string, selection: Selection, format: "heading" | "bullet" | "ordered" | "checklist") {
  const { start, end } = selection;
  const lines = markdown.split(/(\r\n|\r|\n)/u);
  const selected: { from: number; prefix: string; kind: "heading" | "checklist" | "bullet" | "ordered" | "plain"; text: string }[] = [];
  let offset = 0;
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i] ?? "";
    const next = offset + line.length + (lines[i + 1]?.length ?? 0);
    if ((start < next || i === lines.length - 1) && (offset < end || (start === end && offset <= start))) {
      const indent = /^[\t ]*(?:>[\t ]*)*/u.exec(line)?.[0] ?? "";
      const text = line.slice(indent.length);
      const heading = /^#{1,6}(?:[\t ]+|$)/u.exec(text)?.[0];
      const list = /^(?:[-+*]|\d{1,9}[.)])(?:[\t ]+|$)/u.exec(text)?.[0];
      const task = list && /^\[[ xX]\](?:[\t ]+|$)/u.exec(text.slice(list.length))?.[0];
      let kind: (typeof selected)[number]["kind"] = "plain";
      if (heading) kind = "heading";
      else if (task) kind = "checklist";
      else if (list) kind = /^\d/u.test(list) ? "ordered" : "bullet";
      selected.push({ from: offset + indent.length, prefix: heading || (list ? list + (task || "") : ""), kind, text });
    }
    offset = next;
  }
  const linesToChange = selected.length > 1 ? selected.filter(({ text }) => text.trim()) : selected;
  const affected = linesToChange.length ? linesToChange : selected.slice(0, 1);
  const remove = affected.every(({ kind }) => kind === format);
  let orderedIndex = 1;
  const edits = affected.flatMap(({ from, prefix, kind }) => {
    if (!remove && kind === format) {
      if (format === "ordered") orderedIndex++;
      return [];
    }
    const text = remove
      ? ""
      : format === "ordered"
        ? `${orderedIndex++}. `
        : { heading: "## ", bullet: "- ", checklist: "- [ ] " }[format];
    return [{ from, to: from + prefix.length, text }];
  });
  return replace(markdown, selection, edits);
}

/** Smart Enter continuation for bullet, ordered, and checklist items. Returns null when normal newline should run. */
export function continueListOnEnter(markdown: string, range: Selection): { markdown: string; selection: Selection } | null {
  const selection = clampSelection(markdown, range);
  if (selection.start !== selection.end) return null;
  const cursor = selection.start;
  const lineStart = Math.max(markdown.lastIndexOf("\n", cursor - 1), markdown.lastIndexOf("\r", cursor - 1)) + 1;
  const nextLf = markdown.indexOf("\n", cursor);
  const nextCr = markdown.indexOf("\r", cursor);
  const lineEnd = nextLf < 0 && nextCr < 0
    ? markdown.length
    : nextLf < 0
      ? nextCr
      : nextCr < 0
        ? nextLf
        : Math.min(nextLf, nextCr);
  const line = markdown.slice(lineStart, lineEnd);
  const beforeCursor = markdown.slice(lineStart, cursor);
  const match = /^([\t ]*(?:>[\t ]*)*)((?:[-+*])|(\d{1,9})([.)]))[ \t]+(\[[ xX]\][ \t]+)?(.*)$/u.exec(line);
  if (!match) return null;
  const [, indent = "", listMark = "", orderedDigits, orderedPunct, taskMark = "", body = ""] = match;
  const prefixLength = indent.length + listMark.length + 1 + taskMark.length;
  // Don't hijack Enter if the cursor is inside the marker prefix itself.
  if (beforeCursor.length < indent.length + listMark.length) return null;
  // Pressing Enter on an empty list item exits the list cleanly.
  if (!body.trim() && cursor >= lineStart + Math.min(prefixLength, line.length)) {
    const nextMarkdown = markdown.slice(0, lineStart) + indent + markdown.slice(lineEnd);
    const nextCursor = lineStart + indent.length;
    return { markdown: nextMarkdown, selection: { start: nextCursor, end: nextCursor } };
  }
  const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
  const nextMark = orderedDigits ? `${Number.parseInt(orderedDigits, 10) + 1}${orderedPunct ?? "."}` : listMark;
  const nextTask = taskMark ? "[ ] " : "";
  const insertion = `${newline}${indent}${nextMark} ${nextTask}`;
  const nextMarkdown = markdown.slice(0, cursor) + insertion + markdown.slice(cursor);
  const nextCursor = cursor + insertion.length;
  return { markdown: nextMarkdown, selection: { start: nextCursor, end: nextCursor } };
}

/** Indent or outdent the current line or all selected lines by 2 spaces. */
export function indentLines(markdown: string, range: Selection, outdent: boolean) {
  const selection = clampSelection(markdown, range);
  const { start, end } = selection;
  const lines = markdown.split(/(\r\n|\r|\n)/u);
  const edits: Edit[] = [];
  let offset = 0;
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i] ?? "";
    const next = offset + line.length + (lines[i + 1]?.length ?? 0);
    if ((start < next || i === lines.length - 1) && (offset < end || (start === end && offset <= start))) {
      if (outdent) {
        if (line.startsWith("  ")) edits.push({ from: offset, to: offset + 2, text: "" });
        else if (line.startsWith("\t") || line.startsWith(" ")) edits.push({ from: offset, to: offset + 1, text: "" });
      } else {
        edits.push({ from: offset, to: offset, text: "  " });
      }
    }
    offset = next;
  }
  return replace(markdown, selection, edits);
}

export function formatMarkdown(markdown: string, range: Selection, format: Format) {
  const selection = clampSelection(markdown, range);
  if (format === "bold") return wrap(markdown, selection, "**");
  if (format === "italic") return wrap(markdown, selection, "*");
  if (format === "strike") return wrap(markdown, selection, "~~");
  if (format === "code") return wrap(markdown, selection, "`");
  if (format === "codeblock") return formatCodeBlock(markdown, selection);
  if (format === "link") return formatLink(markdown, selection);
  if (format === "quote") return formatQuote(markdown, selection);
  if (format === "toggle-task") {
    const { start, end } = selection;
    const markers = taskMarkers(markdown).filter(({ from, bodyEnd }) => {
      const lineStart = Math.max(markdown.lastIndexOf("\n", from - 1), markdown.lastIndexOf("\r", from - 1)) + 1;
      return bodyEnd >= start && (start === end ? lineStart <= end : lineStart < end);
    });
    const text = markers.some(({ checked }) => !checked) ? "x" : " ";
    return replace(markdown, selection, markers.map(({ from }) => ({ from: from + 1, to: from + 2, text })));
  }
  return formatLines(markdown, selection, format);
}
