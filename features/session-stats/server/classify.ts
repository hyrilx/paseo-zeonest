import { createHash } from "node:crypto";
import type { AgentMetric, AgentTimelineItem, ToolCallDetail } from "@getpaseo/protocol/agent-types";
import type { CheckKind, ContextCategoryId, TimelineAxisId } from "../shared/contracts";

const ALLOWED_NATIVE_METRIC_LABELS = new Set([
  "model",
  "speed",
  "elapsed",
  "model time",
  "tool time",
  "ttft",
  "average ttft",
  "steps",
  "tokens",
  "cache",
  "cache (last reply)",
  "cost",
  "context",
  "turns",
  "provider",
  "mode",
  "thinking",
  "input",
  "output",
]);

const ALLOWED_VENDOR_NAMESPACES = new Set([
  "pi",
  "omp",
  "claude",
  "codex",
  "acp",
  "antigravity",
  "agy",
  "openai",
  "anthropic",
  "google",
  "google-gemini-cli",
  "google-vertex",
  "google-antigravity",
  "gemini",
  "deepseek",
  "xai",
  "mistral",
  "mistralai",
  "meta",
  "meta-llama",
  "qwen",
  "alibaba",
  "cohere",
  "openrouter",
  "together",
  "groq",
  "fireworks",
  "perplexity",
  "bedrock",
  "azure",
  "ollama",
  "lmstudio",
  "vllm",
  "moonshot",
  "moonshotai",
  "zhipu",
  "minimax",
  "01-ai",
  "yi",
  "baichuan",
  "stepfun",
  "siliconflow",
  "huggingface",
  "nvidia",
  "microsoft",
  "amazon",
  "databricks",
  "cerebras",
  "sambanova",
  "replicate",
  "cloudflare",
  "vercel",
  "github",
  "copilot",
]);

const BEDROCK_DOT_PREFIX_RE = /^(?:(?:us|eu|apac|global)\.)?(?:anthropic|amazon|meta|mistral|cohere|ai21|deepseek|google)\./i;
const THINKING_SUFFIX_RE =
  /(?:\s*(?:·|\()\s*(?:low|medium|high|xhigh|max|minimal|none|auto|fast|standard|extended|\d+[kKmM]?)\)?|\s+\[(?:low|medium|high|xhigh|max|auto)\])$/i;
const BARE_MODEL_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$/;
const SENSITIVE_NAME_RE = /(?:^|[_-])(?:id_rsa|id_ed25519|id_ecdsa|authorized_keys|known_hosts|passwd|shadow|credentials|secret)(?:$|[_-])/i;

export function parseScaledNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, "");
  const match = cleaned.match(/^(\d+(?:\.\d+)?)\s*([kKmMbB])?$/);
  if (!match) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base) || base < 0) return null;
  const suffix = match[2]?.toLowerCase();
  if (suffix === "k") return base * 1000;
  if (suffix === "m") return base * 1_000_000;
  if (suffix === "b") return base * 1_000_000_000;
  return base;
}

export function parseMetricDurationMs(raw: string): number | null {
  const text = raw.trim().toLowerCase();
  if (!text) return null;
  const msOnly = text.match(/^(\d+(?:\.\d+)?)\s*ms$/);
  if (msOnly) {
    const val = Number(msOnly[1]);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  let totalMs = 0;
  let matched = false;
  const tokenPattern = /(\d+(?:\.\d+)?)\s*(h|hr|hrs|m|min|mins|s|sec|secs|ms)\b/g;
  let consumedLength = 0;
  for (const match of text.matchAll(tokenPattern)) {
    const val = Number(match[1]);
    const unit = match[2];
    if (!Number.isFinite(val) || val < 0) return null;
    matched = true;
    consumedLength += match[0].length;
    if (unit === "h" || unit === "hr" || unit === "hrs") totalMs += val * 3_600_000;
    else if (unit === "m" || unit === "min" || unit === "mins") totalMs += val * 60_000;
    else if (unit === "s" || unit === "sec" || unit === "secs") totalMs += val * 1000;
    else if (unit === "ms") totalMs += val;
  }
  const remainder = text.replace(tokenPattern, "").trim();
  if (!matched || consumedLength === 0 || remainder.length > 0) return null;
  return Math.round(totalMs);
}

export function parseMetricSpeedTps(raw: string): number | null {
  const match = raw.trim().match(/^[~≈]?\s*(\d+(?:,\d+)*(?:\.\d+)?\s*[kKmM]?)\s*(?:tok(?:en)?s?\/s|t\/s|tps)$/i);
  if (!match || !match[1]) return null;
  return parseScaledNumber(match[1]);
}

export function parseMetricTokenPair(raw: string): { input: number; output: number } | null {
  const cleaned = raw.trim();
  const explicit = cleaned.match(
    /^(\d+(?:,\d+)*(?:\.\d+)?\s*[kKmMbB]?)\s*(?:in|input|↑)?\s*(?:\/|·|\||,)\s*(\d+(?:,\d+)*(?:\.\d+)?\s*[kKmMbB]?)\s*(?:out|output|↓)?$/i,
  );
  if (!explicit || !explicit[1] || !explicit[2]) return null;
  const input = parseScaledNumber(explicit[1]);
  const output = parseScaledNumber(explicit[2]);
  if (input === null || output === null) return null;
  return { input, output };
}

export function parseMetricPercent(raw: string): number | null {
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*%$/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0 || value > 100) return null;
  return value;
}

export function parseMetricCostUsd(raw: string): number | null {
  const match = raw.trim().match(/^\$\s*(\d+(?:,\d+)*(?:\.\d+)?)$/);
  if (!match || !match[1]) return null;
  const value = Number(match[1].replace(/,/g, ""));
  return Number.isFinite(value) && value >= 0 ? value : null;
}

const SCALAR_INTEGER_RE = /^\d+(?:,\d+)*$/;
const SCALAR_SINGLE_TOKEN_COUNT_RE =
  /^(\d+(?:,\d+)*(?:\.\d+)?\s*[kKmMbB]?)(?:\s*(?:tok|tokens|in|input|out|output|cached|used|max|↑|↓))?(?:\s*\(\s*\d+(?:\.\d+)?\s*%\s*\))?$/i;
const SCALAR_CONTEXT_PAIR_RE =
  /^(\d+(?:,\d+)*(?:\.\d+)?\s*[kKmMbB]?)\s*\/\s*(\d+(?:,\d+)*(?:\.\d+)?\s*[kKmMbB]?)(?:\s*(?:·|\()\s*\d+(?:\.\d+)?\s*%\)?)?$/i;

/**
 * Validates a model / provider / mode / thinking identifier so drive paths (`C:/Users/id_rsa`),
 * relative paths (`src/config.go`, `config/.env.local`), shell commands, and free-form chat prose
 * can never reach SQLite via `Model` or `agentMeta`.
 */
export function sanitizeModelIdentifier(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return null;
  if (trimmed.includes("..") || trimmed.includes("//") || trimmed.includes("\\")) return null;
  // Reject Windows drive-qualified strings (`C:...` / `C:/...`)
  if (/^[A-Za-z]:/.test(trimmed)) return null;

  const core = trimmed.replace(THINKING_SUFFIX_RE, "").trim();
  if (!core) return null;

  const segments = core.split("/");
  if (segments.length > 3) return null;
  // Any slash-bearing identifier MUST use recognized provider/vendor namespaces in all prefix segments!
  for (let i = 0; i < segments.length - 1; i += 1) {
    const ns = segments[i]!.toLowerCase();
    if (!ALLOWED_VENDOR_NAMESPACES.has(ns)) return null;
  }

  const leaf = segments[segments.length - 1]!;
  if (!BARE_MODEL_SEGMENT_RE.test(leaf)) return null;
  if (SENSITIVE_NAME_RE.test(leaf)) return null;

  // Only recognize Bedrock vendor dot-prefixes (`us.anthropic.claude-3-7-sonnet-...`, `bedrock/amazon.nova-pro-v1:0`)
  // at root or under `bedrock`/`aws`/`pi`, AND require a hyphenated `<family>-<variant>` model body afterwards
  // so arbitrary paths like `google/anthropic.key` or `anthropic.pem` never strip `.key`/`.pem`!
  const allowBedrockPrefix =
    segments.length === 1 || segments.slice(0, -1).every((seg) => /^(?:bedrock|aws|pi)$/i.test(seg));
  let leafWithoutVendorPrefix = leaf;
  if (allowBedrockPrefix && BEDROCK_DOT_PREFIX_RE.test(leaf)) {
    const stripped = leaf.replace(BEDROCK_DOT_PREFIX_RE, "");
    if (/^[A-Za-z0-9]+-[A-Za-z0-9._:-]{2,}$/.test(stripped)) {
      leafWithoutVendorPrefix = stripped;
    }
  }
  const dotParts = leafWithoutVendorPrefix.split(".");
  for (let i = 1; i < dotParts.length; i += 1) {
    if (!/^\d/.test(dotParts[i]!)) return null;
  }

  return trimmed;
}

function isValidScalarMetricValue(lowerLabel: string, value: string): boolean {
  switch (lowerLabel) {
    case "model":
    case "provider":
    case "mode":
    case "thinking":
      return sanitizeModelIdentifier(value) !== null;
    case "speed":
      return parseMetricSpeedTps(value) !== null;
    case "elapsed":
    case "model time":
    case "tool time":
    case "ttft":
    case "average ttft":
      return parseMetricDurationMs(value) !== null;
    case "steps":
    case "turns":
      return SCALAR_INTEGER_RE.test(value);
    case "cache":
    case "cache (last reply)":
      return parseMetricPercent(value) !== null;
    case "cost":
      return parseMetricCostUsd(value) !== null;
    case "tokens":
      return parseMetricTokenPair(value) !== null || SCALAR_SINGLE_TOKEN_COUNT_RE.test(value);
    case "context":
      return (
        SCALAR_CONTEXT_PAIR_RE.test(value) ||
        parseMetricPercent(value) !== null ||
        SCALAR_SINGLE_TOKEN_COUNT_RE.test(value)
      );
    case "input":
    case "output":
      return SCALAR_SINGLE_TOKEN_COUNT_RE.test(value);
    default:
      return false;
  }
}

/**
 * Strict allowlist projection for persisted `sessionMetrics` and `turnMetrics`:
 * - Only permits known scalar/model summary labels
 * - Enforces anchored label-specific scalar formats and constrained model identifiers
 *   so paths, shell commands, or prose under allowed labels are rejected before persistence.
 */
export function sanitizePersistedSessionMetrics(metrics: readonly AgentMetric[] | undefined | null): AgentMetric[] {
  if (!Array.isArray(metrics) || metrics.length === 0) return [];
  const out: AgentMetric[] = [];
  for (const metric of metrics) {
    if (!metric || typeof metric.label !== "string" || typeof metric.value !== "string") continue;
    const label = metric.label.trim();
    const value = metric.value.trim();
    if (!label || !value || label.length > 48 || value.length > 80) continue;
    if (/[\r\n]/.test(label) || /[\r\n]/.test(value)) continue;
    const lowerLabel = label.toLowerCase();
    if (!ALLOWED_NATIVE_METRIC_LABELS.has(lowerLabel)) continue;
    if (!isValidScalarMetricValue(lowerLabel, value)) continue;
    const clean: AgentMetric = { label, value };
    if (metric.tone === "default" || metric.tone === "ok" || metric.tone === "warning" || metric.tone === "danger") {
      clean.tone = metric.tone;
    }
    out.push(clean);
  }
  return out;
}

export function hashPathIdentity(filePath: string): string | null {
  const normalized = filePath.trim().replace(/\\/g, "/");
  if (!normalized) return null;
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

export function isSkillOrRulePath(filePath: string): boolean {
  const norm = filePath.trim().replace(/\\/g, "/");
  if (!norm) return false;
  return (
    /(?:^|\/)SKILL\.md$/i.test(norm) ||
    /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)\.md$/i.test(norm) ||
    /(?:^|\/)\.cursorrules$/i.test(norm) ||
    /\/\.agents\/skills\//i.test(norm)
  );
}

export function isSkillTriggerText(text: string): boolean {
  return /^\s*\/skill[:\s]/i.test(text);
}

export function classifyToolAxis(name: string, detail?: ToolCallDetail | Record<string, unknown> | null): TimelineAxisId {
  const detailType = detail && typeof detail === "object" && "type" in detail ? String(detail.type) : "";
  if (detailType === "read") return "read";
  if (detailType === "edit" || detailType === "write" || detailType === "worktree_setup") return "write";
  if (detailType === "fetch") return "web";
  if (detailType === "search") {
    const toolName = "toolName" in (detail as Record<string, unknown>) ? String((detail as Record<string, unknown>).toolName ?? "") : "";
    if (toolName === "web_search" || /web/i.test(name)) return "web";
    return "search";
  }
  if (detailType === "shell") return "shell";
  if (detailType === "sub_agent" || detailType === "plan") return "agent";

  const low = name.trim().toLowerCase();
  if (low === "read" || low === "read_file" || low === "view_file" || low.endsWith("_read_file")) return "read";
  if (
    low === "edit" ||
    low === "edit_file" ||
    low === "multi_edit" ||
    low === "write" ||
    low === "write_file" ||
    low === "apply_patch" ||
    low === "str_replace_editor"
  ) {
    return "write";
  }
  if (low === "fetch" || low === "web_fetch" || low === "web_search" || low === "search_web" || low === "read_url_content") {
    return "web";
  }
  if (
    low === "search" ||
    low === "grep" ||
    low === "glob" ||
    low === "grep_search" ||
    low === "find_by_name" ||
    low.includes("codegraph")
  ) {
    return "search";
  }
  if (low === "bash" || low === "shell" || low === "sh" || low === "zsh" || low === "run_command" || low === "exec") {
    return "shell";
  }
  if (
    low === "sub_agent" ||
    low === "task" ||
    low === "invoke_subagent" ||
    low === "define_subagent" ||
    low === "update_steps" ||
    low === "todo" ||
    low === "todowrite" ||
    low === "todo_write" ||
    low === "plan"
  ) {
    return "agent";
  }
  return "other";
}

export function classifyTimelineItemAxis(item: AgentTimelineItem): TimelineAxisId {
  if (item.type === "reasoning" || item.type === "assistant_message") return "thinking";
  if (item.type === "tool_call") return classifyToolAxis(item.name, item.detail);
  if (item.type === "todo") return "agent";
  if (item.type === "plugin") return "other";
  return "system";
}

export function detectCheckKind(command: string): CheckKind | null {
  const firstLine = command.trim().split(/\r?\n/, 1)[0] ?? "";
  if (!firstLine) return null;
  // Strip leading env assignments and directory hops (`cd foo && ...`)
  const cleaned = firstLine
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/, "")
    .replace(/^cd\s+[^;&|]+\s*(?:&&|;)\s*/, "")
    .trim();
  if (!cleaned) return null;

  if (/\b(?:vitest|jest|pytest|mocha|ava)\b/i.test(cleaned)) return "test";
  if (/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::[A-Za-z0-9_-]+)?\b/i.test(cleaned)) return "test";
  if (/\b(?:cargo|go|dotnet|mvn|gradle|gradlew)\s+test\b/i.test(cleaned)) return "test";
  if (/\bnode\b[^\n;|&]*\s--test\b/i.test(cleaned)) return "test";

  if (/\b(?:tsc|vue-tsc|pyright|mypy)\b/i.test(cleaned)) return "typecheck";
  if (/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?typecheck\b/i.test(cleaned)) return "typecheck";
  if (/\bcargo\s+check\b/i.test(cleaned)) return "typecheck";

  if (/\b(?:eslint|biome|oxlint|ruff|flake8|stylelint)\b/i.test(cleaned)) return "lint";
  if (/\bcargo\s+clippy\b/i.test(cleaned)) return "lint";
  if (/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:lint|docs:check|bundle:check)\b/i.test(cleaned)) return "lint";

  if (/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|check)\b/i.test(cleaned)) return "build";
  if (/\b(?:cargo|go|dotnet|gradle|gradlew|cmake|xcodebuild)\s+build\b/i.test(cleaned)) return "build";
  return null;
}

function splitLinesNormalized(text: string): string[] {
  if (!text) return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

export function countToolDiffLines(detail: ToolCallDetail | undefined | null): { added: number; removed: number } {
  if (!detail) return { added: 0, removed: 0 };
  if (detail.type === "write") {
    return { added: splitLinesNormalized(detail.content ?? "").length, removed: 0 };
  }
  if (detail.type !== "edit") return { added: 0, removed: 0 };

  if (typeof detail.unifiedDiff === "string" && detail.unifiedDiff.trim().length > 0) {
    let added = 0;
    let removed = 0;
    for (const line of detail.unifiedDiff.split(/\r?\n/)) {
      if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
    }
    return { added, removed };
  }

  const oldLines = splitLinesNormalized(detail.oldString ?? "");
  const newLines = splitLinesNormalized(detail.newString ?? "");
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= prefix && newEnd >= prefix && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return {
    removed: Math.max(0, oldEnd - prefix + 1),
    added: Math.max(0, newEnd - prefix + 1),
  };
}

export function classifyToolSource(name: string): { sourceKind: "builtin" | "mcp" | "custom"; sourceLabel: string } {
  const trimmed = name.trim();
  const mcpMatch = trimmed.match(/^mcp[_:]+([^_:]+)[_:]+/i);
  if (mcpMatch && mcpMatch[1]) {
    return { sourceKind: "mcp", sourceLabel: `mcp:${mcpMatch[1]}` };
  }
  if (trimmed.includes("__")) {
    const server = trimmed.split("__")[0];
    if (server) return { sourceKind: "mcp", sourceLabel: `mcp:${server}` };
  }
  const axis = classifyToolAxis(trimmed);
  if (axis !== "other") {
    return { sourceKind: "builtin", sourceLabel: "内置工具" };
  }
  return { sourceKind: "custom", sourceLabel: "扩展工具" };
}

export interface ItemTokenFootprint {
  primaryCategory: Exclude<ContextCategoryId, "baseline">;
  inputTokens: number;
  outputTokens: number;
  isSkillInjection: boolean;
}

export function measureItemTokenFootprint(
  item: AgentTimelineItem,
  estimateTextTokens: (text: string) => number,
): ItemTokenFootprint {
  if (item.type === "user_message") {
    const imgTokens = Array.isArray(item.images) ? item.images.length * 258 : 0;
    const tok = estimateTextTokens(item.text) + imgTokens;
    const skill = isSkillTriggerText(item.text);
    return {
      primaryCategory: skill ? "injected" : "user",
      inputTokens: tok,
      outputTokens: 0,
      isSkillInjection: skill,
    };
  }
  if (item.type === "assistant_message") {
    return {
      primaryCategory: "assistant",
      inputTokens: 0,
      outputTokens: estimateTextTokens(item.text),
      isSkillInjection: false,
    };
  }
  if (item.type === "reasoning") {
    return {
      primaryCategory: "reasoning",
      inputTokens: 0,
      outputTokens: estimateTextTokens(item.text),
      isSkillInjection: false,
    };
  }
  if (item.type === "todo") {
    const text = item.items.map((t) => t.text).join("\n");
    return {
      primaryCategory: "injected",
      inputTokens: estimateTextTokens(text),
      outputTokens: 0,
      isSkillInjection: false,
    };
  }
  if (item.type === "provider_switch") {
    // Provider switch injects a summarized context block of `charCount` characters
    const approx = Math.max(24, (item.context?.charCount ?? 0) * 0.32);
    return {
      primaryCategory: "injected",
      inputTokens: approx,
      outputTokens: 0,
      isSkillInjection: false,
    };
  }
  if (item.type === "error" || item.type === "notification") {
    return {
      primaryCategory: "injected",
      inputTokens: estimateTextTokens(item.message),
      outputTokens: 0,
      isSkillInjection: false,
    };
  }
  if (item.type === "compaction") {
    return {
      primaryCategory: "injected",
      inputTokens: 0,
      outputTokens: 0,
      isSkillInjection: false,
    };
  }
  if (item.type === "plugin") {
    const raw = typeof item.data === "string" ? item.data : JSON.stringify(item.data ?? {});
    return {
      primaryCategory: "injected",
      inputTokens: estimateTextTokens(raw.slice(0, 16_384)),
      outputTokens: 0,
      isSkillInjection: false,
    };
  }

  // tool_call: split arguments (`tool_input`) vs returned payload (`tool_output`), and detect SKILL.md / AGENTS.md reads!
  const detail = item.detail;
  let inText = item.name;
  let outText = "";
  let skillRead = false;

  switch (detail.type) {
    case "read":
      inText += ` ${detail.filePath}`;
      outText = detail.content ?? "";
      skillRead = isSkillOrRulePath(detail.filePath);
      break;
    case "edit":
      inText += ` ${detail.filePath}\n${detail.oldString ?? ""}\n${detail.newString ?? ""}`;
      outText = detail.unifiedDiff ?? "";
      break;
    case "write":
      inText += ` ${detail.filePath}\n${detail.content ?? ""}`;
      break;
    case "shell":
      inText += ` ${detail.command}`;
      outText = detail.output ?? "";
      break;
    case "search":
      inText += ` ${detail.query}`;
      outText =
        detail.content ??
        (detail.filePaths ? detail.filePaths.join("\n") : "") +
          (detail.webResults ? detail.webResults.map((w) => `${w.title} ${w.url}`).join("\n") : "");
      break;
    case "fetch":
      inText += ` ${detail.url} ${detail.prompt ?? ""}`;
      outText = detail.result ?? "";
      break;
    case "sub_agent":
      inText += ` ${detail.subAgentType ?? ""} ${detail.description ?? ""}`;
      outText = detail.log ?? "";
      break;
    case "worktree_setup":
      inText += ` ${detail.worktreePath} ${detail.branchName}`;
      outText = detail.log ?? "";
      break;
    case "plan":
      inText += ` ${detail.text}`;
      break;
    case "plain_text":
      inText += ` ${detail.label ?? ""}`;
      outText = detail.text ?? "";
      break;
    case "unknown":
      inText += ` ${safeBoundedJson(detail.input, 32_768)}`;
      outText = safeBoundedJson(detail.output, 65_536);
      break;
  }

  if (item.status === "failed" && item.error) {
    outText += `\n${typeof item.error === "string" ? item.error : safeBoundedJson(item.error, 8192)}`;
  }

  return {
    primaryCategory: skillRead ? "injected" : outText.length >= inText.length ? "tool_output" : "tool_input",
    inputTokens: estimateTextTokens(inText),
    outputTokens: estimateTextTokens(outText),
    isSkillInjection: skillRead,
  };
}

export function safeBoundedJson(value: unknown, maxChars = 65_536): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value.length > maxChars ? value.slice(0, maxChars) : value;
  try {
    const str = JSON.stringify(value);
    if (!str) return "";
    return str.length > maxChars ? str.slice(0, maxChars) : str;
  } catch {
    return String(value).slice(0, maxChars);
  }
}
