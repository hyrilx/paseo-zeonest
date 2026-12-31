import { MAX_PILL_LABEL_CHARS, MAX_PREVIEW_CHARS } from "./protocol";

// Terminal styling is presentation, not status content. Keep newlines and tabs for the full-text view.
export function plainStatus(text: string): string {
  return text
    // Normalize CRLF and standalone CR before stripping remaining C0 control characters.
    .replace(/\r\n?/g, "\n")
    // Strip OSC sequences (ESC ] ... BEL/ST or C1 0x9d ... BEL/ST).
    .replace(/(?:\u001b\]|\u009d)[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)/g, "")
    // Strip DCS / SOS / PM / APC strings.
    .replace(/(?:\u001b[PX^_]|[\u0090\u0098\u009e\u009f])[^\u001b\u009c]*(?:\u001b\\|\u009c)/g, "")
    // Strip CSI sequences (ESC [ ... or C1 0x9b ...).
    .replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g, "")
    // Strip 3-byte charset/intermediate ESC sequences such as ESC ( B.
    .replace(/\u001b[()*+\-./][\x30-\x7e]/g, "")
    // Strip remaining 2-byte ESC sequences such as ESC 7 / ESC 8 / ESC = / ESC > / ESC c.
    .replace(/\u001b[\x30-\x7e]/g, "")
    // Strip remaining C0/C1 control characters except \t (0x09) and \n (0x0a).
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

export function truncateCodepoints(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  if (maxChars === 1) return "…";
  return `${chars.slice(0, maxChars - 1).join("").trimEnd()}…`;
}

export function firstNonEmptyLine(text: string): string {
  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\s+/g, " ").trim();
    if (line.length > 0) return line;
  }
  return "";
}

export function previewText(text: string, maxChars = MAX_PREVIEW_CHARS): string {
  const headline = firstNonEmptyLine(text);
  if (!headline) return "";
  return truncateCodepoints(headline, maxChars);
}

export function pillLabel(key: string, text: string, maxChars = MAX_PILL_LABEL_CHARS): string {
  const headline = firstNonEmptyLine(text) || key.replace(/\s+/g, " ").trim() || key;
  return truncateCodepoints(headline, maxChars);
}

export function formatRelativeTime(updatedAtMs: number, nowMs = Date.now()): string {
  const deltaSec = Math.max(0, Math.floor((nowMs - updatedAtMs) / 1000));
  if (deltaSec < 10) return "刚刚";
  if (deltaSec < 60) return `${deltaSec} 秒前`;
  const deltaMin = Math.floor(deltaSec / 60);
  if (deltaMin < 60) return `${deltaMin} 分钟前`;
  const deltaHour = Math.floor(deltaMin / 60);
  if (deltaHour < 24) return `${deltaHour} 小时前`;
  const deltaDay = Math.floor(deltaHour / 24);
  return `${deltaDay} 天前`;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
