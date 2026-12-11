import type { AgentTimelineItem, ToolCallDetail } from "@getpaseo/protocol/agent-types";
import type { SearchableChunk } from "../shared/query-language";
import { DEFAULT_MAX_TOOL_OUTPUT_CHARS } from "../shared/settings";

export interface TimelineEntryInput {
  seq: number;
  timestamp?: string | null;
  item: AgentTimelineItem;
}

function clipText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n…[已截断，共 ${value.length} 字符]`;
}

function safeJson(value: unknown, maxChars: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return clipText(value, maxChars);
  try {
    return clipText(JSON.stringify(value), maxChars);
  } catch {
    return "";
  }
}

function extractToolDetailText(detail: ToolCallDetail, maxChars: number): string {
  const parts: string[] = [];
  switch (detail.type) {
    case "shell":
      if (detail.command) parts.push(`$ ${detail.command}`);
      if (detail.cwd) parts.push(`cwd: ${detail.cwd}`);
      if (typeof detail.exitCode === "number") parts.push(`exit: ${detail.exitCode}`);
      if (detail.output) parts.push(clipText(detail.output, maxChars));
      break;
    case "read":
      if (detail.filePath) parts.push(detail.filePath);
      if (detail.content) parts.push(clipText(detail.content, maxChars));
      break;
    case "edit":
      if (detail.filePath) parts.push(detail.filePath);
      if (detail.unifiedDiff) {
        parts.push(clipText(detail.unifiedDiff, maxChars));
      } else {
        if (detail.oldString) parts.push(clipText(detail.oldString, Math.floor(maxChars / 2)));
        if (detail.newString) parts.push(clipText(detail.newString, Math.floor(maxChars / 2)));
      }
      break;
    case "write":
      if (detail.filePath) parts.push(detail.filePath);
      if (detail.content) parts.push(clipText(detail.content, maxChars));
      break;
    case "search":
      if (detail.query) parts.push(detail.query);
      if (detail.filePaths?.length) parts.push(detail.filePaths.join("\n"));
      if (detail.webResults?.length) {
        parts.push(detail.webResults.map((r) => `${r.title} ${r.url}`).join("\n"));
      }
      if (detail.content) parts.push(clipText(detail.content, maxChars));
      break;
    case "fetch":
      if (detail.url) parts.push(detail.url);
      if (detail.prompt) parts.push(detail.prompt);
      if (detail.result) parts.push(clipText(detail.result, maxChars));
      break;
    case "worktree_setup":
      if (detail.branchName) parts.push(detail.branchName);
      if (detail.worktreePath) parts.push(detail.worktreePath);
      for (const cmd of detail.commands) {
        parts.push(`$ ${cmd.command}`);
        if (cmd.log) parts.push(clipText(cmd.log, Math.floor(maxChars / 2)));
      }
      if (detail.log) parts.push(clipText(detail.log, maxChars));
      break;
    case "sub_agent":
      if (detail.subAgentType) parts.push(detail.subAgentType);
      if (detail.description) parts.push(detail.description);
      if (detail.actions?.length) {
        parts.push(detail.actions.map((a) => `${a.toolName}${a.summary ? `: ${a.summary}` : ""}`).join("\n"));
      }
      if (detail.log) parts.push(clipText(detail.log, maxChars));
      break;
    case "plain_text":
      if (detail.label) parts.push(detail.label);
      if (detail.text) parts.push(clipText(detail.text, maxChars));
      break;
    case "plan":
      if (detail.text) parts.push(clipText(detail.text, maxChars));
      break;
    case "unknown": {
      const half = Math.max(1024, Math.floor(maxChars / 2));
      const inputStr = safeJson(detail.input, half);
      const outputStr = safeJson(detail.output, half);
      if (inputStr) parts.push(inputStr);
      if (outputStr) parts.push(outputStr);
      break;
    }
  }
  return clipText(parts.filter(Boolean).join("\n"), maxChars);
}

export function extractTimelineChunks(
  entries: readonly TimelineEntryInput[],
  maxToolOutputChars = DEFAULT_MAX_TOOL_OUTPUT_CHARS,
): SearchableChunk[] {
  const chunks: SearchableChunk[] = [];
  const cap = Math.max(1024, maxToolOutputChars);

  for (const entry of entries) {
    const item = entry.item;
    const timestamp = entry.timestamp ?? null;

    switch (item.type) {
      case "user_message": {
        const parts: string[] = [];
        if (item.text?.trim()) parts.push(item.text);
        if (item.images?.length) {
          parts.push(item.images.map((img) => `[图片: ${img.fileName}]`).join(" "));
        }
        const text = parts.join("\n").trim();
        if (text) {
          chunks.push({ seq: entry.seq, kind: "user", label: "用户输入", text, timestamp });
        }
        break;
      }
      case "assistant_message": {
        const text = item.text?.trim();
        if (text) {
          chunks.push({ seq: entry.seq, kind: "assistant", label: "Agent 输出", text, timestamp });
        }
        break;
      }
      case "reasoning": {
        const text = item.text?.trim();
        if (text) {
          chunks.push({ seq: entry.seq, kind: "thinking", label: "思考过程", text, timestamp });
        }
        break;
      }
      case "tool_call": {
        const bodyParts: string[] = [];
        if (item.name) bodyParts.push(item.name);
        const detailText = extractToolDetailText(item.detail, cap);
        if (detailText) bodyParts.push(detailText);
        if (item.status === "failed" && item.error !== null && item.error !== undefined) {
          const errText = safeJson(item.error, 4096);
          if (errText) bodyParts.push(`error: ${errText}`);
        }
        const text = clipText(bodyParts.filter(Boolean).join("\n"), cap).trim();
        if (text) {
          const toolLabel = item.name ? `工具调用 · ${item.name}` : "工具调用";
          chunks.push({ seq: entry.seq, kind: "tool", label: toolLabel, text, timestamp });
        }
        break;
      }
      case "todo": {
        const text = item.items
          .map((t) => `[${t.status ?? (t.completed ? "completed" : "pending")}] ${t.text}`)
          .join("\n")
          .trim();
        if (text) {
          chunks.push({ seq: entry.seq, kind: "assistant", label: "任务清单", text, timestamp });
        }
        break;
      }
      case "error": {
        if (item.message?.trim()) {
          chunks.push({ seq: entry.seq, kind: "assistant", label: "会话错误", text: item.message.trim(), timestamp });
        }
        break;
      }
      case "notification": {
        if (item.message?.trim()) {
          chunks.push({ seq: entry.seq, kind: "assistant", label: "系统通知", text: item.message.trim(), timestamp });
        }
        break;
      }
      case "provider_switch": {
        const text = `切换 Provider: ${item.fromProvider}${item.fromModel ? `/${item.fromModel}` : ""} -> ${item.toProvider}${item.toModel ? `/${item.toModel}` : ""}`;
        chunks.push({ seq: entry.seq, kind: "assistant", label: "切换提供方", text, timestamp });
        break;
      }
      case "compaction":
      case "plugin":
        break;
    }
  }

  return chunks;
}
