import { isObject, parseObject, type JsonObject } from "./config";

export type McpImportSource =
  | "url"
  | "command"
  | "pi-cli"
  | "claude-cli"
  | "codex-cli"
  | "gemini-cli"
  | "pi-json"
  | "claude-json"
  | "vscode-json"
  | "zed-json"
  | "single-json";

export interface McpImportNote {
  severity: "error" | "warning" | "info";
  message: string;
}

export interface McpImportEntry {
  name: string;
  config: JsonObject;
  transport: "stdio" | "http";
  target: string;
  cwd?: string;
  envKeys: string[];
  headerKeys: string[];
  source: McpImportSource;
  notes: McpImportNote[];
  hasLiteralSecrets: boolean;
}

export interface McpImportParseResult {
  ok: boolean;
  entries: McpImportEntry[];
  notes: McpImportNote[];
}

const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g;
const LOOPBACK_WITHOUT_SCHEME = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]\S*)?$/i;
const SECRET_KEY_PATTERN = /(?:token|secret|key|pass|auth|bearer|cookie|credential)/i;
const SAFE_NAME = /^[\w-]+$/;

function normalizePaste(raw: string): string {
  let input = raw.replace(INVISIBLE, "").replace(/\u00A0/g, " ").trim();
  const fenced = /```[^\n]*\n([\s\S]*?)(?:```|$)/.exec(input);
  if (fenced?.[1]) input = fenced[1].trim();
  else if (/^`[^`\n]+`$/.test(input)) input = input.slice(1, -1).trim();
  const mdLink = input.startsWith("[") ? /\]\(([^()\s]+)\)\s*$/.exec(input) : null;
  if (mdLink?.[1]) input = mdLink[1];
  if (/^<\S+>$/.test(input)) input = input.slice(1, -1);
  return input;
}

export function sanitizeServerName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^@/, "")
    .replace(/[/.:@\s]+/g, "-")
    .replace(/[^\w-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || "mcp-server";
}

export function suggestFreeName(base: string, taken: readonly string[]): string {
  const normalizedTaken = new Set(taken.map((item) => item.replace(/-/g, "_")));
  const candidate = SAFE_NAME.test(base) ? base : sanitizeServerName(base);
  if (!normalizedTaken.has(candidate.replace(/-/g, "_"))) return candidate;
  let index = 2;
  while (normalizedTaken.has(`${candidate}_${index}`.replace(/-/g, "_"))) index += 1;
  return `${candidate}-${index}`;
}

function escapeLiteralValue(value: string, rawPi: boolean): { value: string; hasShellCommand: boolean } {
  if (rawPi) return { value, hasShellCommand: value.startsWith("!") };
  // Convert common env references from Claude/Cursor/VS Code/Zed into Pi ${VAR}.
  const converted = value
    .replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, "${$1}")
    .replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, "${$1}")
    .replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, "${$1}");
  if (/\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(converted)) {
    return { value: converted, hasShellCommand: false };
  }
  if (converted.startsWith("!")) return { value: `$${converted}`, hasShellCommand: false };
  return { value: converted.replace(/\$/g, "$$"), hasShellCommand: false };
}

function splitShellWords(input: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escape = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (escape) { current += ch; escape = false; continue; }
    if (quote === "'") {
      if (ch === "'") quote = null; else current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\") escape = true;
      else current += ch;
      continue;
    }
    if (ch === "\\") { escape = true; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (/\s/.test(ch)) {
      if (current) { words.push(current); current = ""; }
      continue;
    }
    current += ch;
  }
  if (current) words.push(current);
  return words;
}

function nameFromUrl(urlString: string): string {
  try {
    const url = new URL(urlString);
    const hostParts = url.hostname.split(".").filter((part) => part && part !== "www" && part !== "mcp" && part !== "api");
    const pathParts = url.pathname.split("/").filter((part) => part && part !== "mcp" && part !== "v1" && part !== "sse");
    return sanitizeServerName(hostParts[0] || pathParts[0] || url.hostname);
  } catch {
    return "mcp-server";
  }
}

function nameFromCommand(command: string, args: readonly string[]): string {
  const pkgArg = args.find((arg) => !arg.startsWith("-") && (arg.includes("/") || arg.includes("mcp") || arg.includes("server")));
  if (pkgArg) {
    const tail = pkgArg.split("/").pop() ?? pkgArg;
    return sanitizeServerName(tail.replace(/@[\d.^~*-]+$/, "").replace(/^server-/, "").replace(/^mcp-/, ""));
  }
  const base = command.split(/[\\/]/).pop() ?? command;
  return sanitizeServerName(base);
}

function isLikelyLiteralSecret(key: string, value: string): boolean {
  if (!value.trim()) return false;
  if (/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(value.trim())) return false;
  if (/^Bearer\s+\$\{[A-Za-z_][A-Za-z0-9_]*\}$/i.test(value.trim())) return false;
  return SECRET_KEY_PATTERN.test(key) || /^Bearer\s+\S+/i.test(value.trim());
}

function buildEntry(
  rawName: string | undefined,
  rawObj: JsonObject,
  source: McpImportSource,
  rawPi: boolean,
  taken: readonly string[],
): McpImportEntry | { error: string } {
  const notes: McpImportNote[] = [];
  let hasLiteralSecrets = false;

  // Zed format uses { command: { path, args, env } }
  let command = typeof rawObj.command === "string" ? rawObj.command.trim() : "";
  let args = Array.isArray(rawObj.args) ? rawObj.args.filter((item): item is string => typeof item === "string") : [];
  let rawEnv = isObject(rawObj.env) ? rawObj.env : undefined;
  if (!command && isObject(rawObj.command) && typeof rawObj.command.path === "string") {
    command = rawObj.command.path.trim();
    if (Array.isArray(rawObj.command.args)) args = rawObj.command.args.filter((item): item is string => typeof item === "string");
    if (isObject(rawObj.command.env)) rawEnv = rawObj.command.env;
  }

  const url = typeof rawObj.url === "string"
    ? rawObj.url.trim()
    : typeof rawObj.serverUrl === "string"
      ? rawObj.serverUrl.trim()
      : typeof rawObj.httpUrl === "string"
        ? rawObj.httpUrl.trim()
        : "";

  if (!command && !url) return { error: "未找到有效的 command 或 url。" };
  if (url && !/^https?:\/\//i.test(url)) return { error: `不支持的 URL 协议：${url}` };
  if (rawObj.type === "sse") notes.push({ severity: "warning", message: "Pi 使用 Streamable HTTP（不支持旧版 SSE），已转为 streamable-http。" });

  const transport: "stdio" | "http" = url ? "http" : "stdio";
  const config: JsonObject = {};
  const envKeys: string[] = [];
  const headerKeys: string[] = [];

  if (transport === "stdio") {
    config.command = command;
    if (args.length) config.args = args;
    if (typeof rawObj.cwd === "string" && rawObj.cwd.trim()) config.cwd = rawObj.cwd.trim();
    if (rawEnv) {
      const env: Record<string, string> = {};
      for (const [key, val] of Object.entries(rawEnv)) {
        if (typeof val !== "string") continue;
        const escaped = escapeLiteralValue(val, rawPi);
        env[key] = escaped.value;
        envKeys.push(key);
        if (escaped.hasShellCommand) notes.push({ severity: "warning", message: `环境变量 ${key} 包含 !command，连接时将执行命令。` });
        if (isLikelyLiteralSecret(key, escaped.value)) hasLiteralSecrets = true;
      }
      if (Object.keys(env).length) config.env = env;
    }
  } else {
    config.url = url;
    config.type = "streamable-http";
    const rawHeaders = isObject(rawObj.headers) ? rawObj.headers : undefined;
    if (rawHeaders) {
      const headers: Record<string, string> = {};
      for (const [key, val] of Object.entries(rawHeaders)) {
        if (typeof val !== "string") continue;
        const escaped = escapeLiteralValue(val, rawPi);
        headers[key] = escaped.value;
        headerKeys.push(key);
        if (escaped.hasShellCommand) notes.push({ severity: "warning", message: `请求头 ${key} 包含 !command，连接时将执行命令。` });
        if (isLikelyLiteralSecret(key, escaped.value)) hasLiteralSecrets = true;
      }
      if (Object.keys(headers).length) config.headers = headers;
    }
    if (isObject(rawObj.oauth)) config.oauth = rawObj.oauth;
  }

  if (typeof rawObj.description === "string" && rawObj.description.trim()) config.description = rawObj.description.trim();
  if (typeof rawObj.timeout === "number" && Number.isFinite(rawObj.timeout) && rawObj.timeout > 0) config.timeout = rawObj.timeout;
  if (typeof rawObj.enabled === "boolean") config.enabled = rawObj.enabled;
  if (typeof rawObj.exposure === "string" && ["codemode", "codemode-deferred", "deferred", "direct", "hidden"].includes(rawObj.exposure)) config.exposure = rawObj.exposure;
  if (isObject(rawObj.toolExposure)) config.toolExposure = rawObj.toolExposure;

  const derived = rawName ? sanitizeServerName(rawName) : transport === "http" ? nameFromUrl(url) : nameFromCommand(command, args);
  const name = rawName && SAFE_NAME.test(rawName) ? rawName : suggestFreeName(derived, taken);
  if (hasLiteralSecrets) notes.push({ severity: "warning", message: "检测到明文凭据，建议在保存前改为 ${ENV_VAR} 引用。" });
  const target = transport === "http" ? url : [command, ...args].join(" ");
  return { name, config, transport, target, cwd: typeof config.cwd === "string" ? config.cwd : undefined, envKeys, headerKeys, source, notes, hasLiteralSecrets };
}

function parseCliAdd(words: string[], rawPi: boolean, taken: readonly string[]): McpImportParseResult | null {
  const tool = words[0]?.toLowerCase();
  if (!tool || !["pi", "claude", "codex", "gemini"].includes(tool)) return null;
  if (words[1] !== "mcp" || words[2] !== "add") return null;

  const source: McpImportSource = tool === "pi" ? "pi-cli" : tool === "claude" ? "claude-cli" : tool === "codex" ? "codex-cli" : "gemini-cli";
  const isPi = tool === "pi" || rawPi;
  const env: Record<string, string> = {};
  const headers: Record<string, string> = {};
  const positional: string[] = [];
  let transport: string | undefined;
  let afterDoubleDash = false;
  const cmdAfterDash: string[] = [];

  for (let i = 3; i < words.length; i += 1) {
    const token = words[i]!;
    if (afterDoubleDash) { cmdAfterDash.push(token); continue; }
    if (token === "--") { afterDoubleDash = true; continue; }
    if ((token === "-e" || token === "--env") && i + 1 < words.length) {
      const pair = words[++i]!;
      const eq = pair.indexOf("=");
      if (eq > 0) env[pair.slice(0, eq)] = pair.slice(eq + 1);
      continue;
    }
    if ((token === "-H" || token === "--header") && i + 1 < words.length) {
      const pair = words[++i]!;
      const colon = pair.indexOf(":");
      if (colon > 0) headers[pair.slice(0, colon).trim()] = pair.slice(colon + 1).trim();
      continue;
    }
    if ((token === "-t" || token === "--transport") && i + 1 < words.length) { transport = words[++i]; continue; }
    if ((token === "-s" || token === "--scope") && i + 1 < words.length) { i += 1; continue; }
    if (token.startsWith("-")) continue;
    positional.push(token);
  }

  const name = positional[0];
  if (!name) return { ok: false, entries: [], notes: [{ severity: "error", message: "CLI 命令缺少服务器名称。" }] };
  const rest = [...positional.slice(1), ...cmdAfterDash];
  const first = rest[0] ?? "";
  const isHttp = transport === "http" || transport === "streamable-http" || transport === "sse" || /^https?:\/\//i.test(first);
  const rawObj: JsonObject = isHttp
    ? { url: first, ...(transport === "sse" ? { type: "sse" } : {}), ...(Object.keys(headers).length ? { headers } : {}) }
    : { command: first, args: rest.slice(1), ...(Object.keys(env).length ? { env } : {}) };
  const built = buildEntry(name, rawObj, source, isPi, taken);
  if ("error" in built) return { ok: false, entries: [], notes: [{ severity: "error", message: built.error }] };
  return { ok: true, entries: [built], notes: [] };
}

export function parseMcpPaste(raw: string, options: { rawPi?: boolean; takenNames?: readonly string[] } = {}): McpImportParseResult {
  const input = normalizePaste(raw);
  if (!input) return { ok: false, entries: [], notes: [] };
  const rawPi = options.rawPi === true;
  const taken = options.takenNames ?? [];

  // 1. Plain URL (including localhost:3000/mcp)
  if (!/\s/.test(input) && (/^https?:\/\//i.test(input) || LOOPBACK_WITHOUT_SCHEME.test(input))) {
    const url = /^https?:\/\//i.test(input) ? input : `http://${input}`;
    const built = buildEntry(undefined, { url }, "url", rawPi, taken);
    if ("error" in built) return { ok: false, entries: [], notes: [{ severity: "error", message: built.error }] };
    return { ok: true, entries: [built], notes: [] };
  }

  // 2. JSON / JSONC (including bare `"name": { ... }` snippet)
  if (input.startsWith("{") || /^"[^"\n]+"\s*:/.test(input)) {
    const wrapped = input.startsWith("{") ? input : `{${input}}`;
    let parsed: JsonObject;
    try { parsed = parseObject(wrapped); }
    catch { return { ok: false, entries: [], notes: [{ severity: "error", message: "JSON 格式无法解析，请检查括号与引号。" }] }; }

    let map: JsonObject | undefined;
    let source: McpImportSource = "pi-json";
    if (isObject(parsed.mcpServers)) { map = parsed.mcpServers; source = rawPi ? "pi-json" : "claude-json"; }
    else if (isObject(parsed.servers)) { map = parsed.servers; source = "vscode-json"; }
    else if (isObject(parsed.mcp) && isObject(parsed.mcp.servers)) { map = parsed.mcp.servers; source = "vscode-json"; }
    else if (isObject(parsed.context_servers)) { map = parsed.context_servers; source = "zed-json"; }
    else if (typeof parsed.command === "string" || typeof parsed.url === "string") {
      const built = buildEntry(typeof parsed.name === "string" ? parsed.name : undefined, parsed, "single-json", rawPi, taken);
      if ("error" in built) return { ok: false, entries: [], notes: [{ severity: "error", message: built.error }] };
      return { ok: true, entries: [built], notes: [] };
    } else {
      // Bare map of `{ "my-server": { command/url } }`
      const entries = Object.entries(parsed).filter(([, value]) => isObject(value) && (typeof value.command === "string" || isObject(value.command) || typeof value.url === "string" || typeof value.serverUrl === "string"));
      if (entries.length) { map = Object.fromEntries(entries); source = "single-json"; }
    }

    if (!map || !Object.keys(map).length) {
      return { ok: false, entries: [], notes: [{ severity: "error", message: "未在 JSON 中找到 mcpServers、servers 或有效的 command/url 配置。" }] };
    }
    const results: McpImportEntry[] = [];
    const notes: McpImportNote[] = [];
    const runningTaken = [...taken];
    for (const [name, value] of Object.entries(map)) {
      if (!isObject(value)) { notes.push({ severity: "error", message: `${name}：配置不是对象，已跳过。` }); continue; }
      const built = buildEntry(name, value, source, rawPi, runningTaken);
      if ("error" in built) { notes.push({ severity: "error", message: `${name}：${built.error}` }); continue; }
      runningTaken.push(built.name);
      results.push(built);
    }
    return { ok: results.length > 0, entries: results, notes };
  }

  // 3. CLI command (`pi|claude|codex|gemini mcp add ...` or bare stdio command like `npx -y ...`)
  const stripped = input.replace(/^\$\s+/, "");
  const words = splitShellWords(stripped);
  if (!words.length) return { ok: false, entries: [], notes: [{ severity: "error", message: "未能解析粘贴的内容。" }] };
  const cli = parseCliAdd(words, rawPi, taken);
  if (cli) return cli;

  const built = buildEntry(undefined, { command: words[0]!, args: words.slice(1) }, "command", rawPi, taken);
  if ("error" in built) return { ok: false, entries: [], notes: [{ severity: "error", message: built.error }] };
  return { ok: true, entries: [built], notes: [] };
}

export const MCP_PASTE_EXAMPLES = [
  { label: "HTTP 地址", value: "https://mcp.example.com/mcp" },
  { label: "stdio 命令", value: "npx -y @modelcontextprotocol/server-filesystem /path/to/dir" },
  { label: "Pi / Claude CLI", value: "pi mcp add github -- npx -y @modelcontextprotocol/server-github" },
  { label: "JSON 配置", value: '{\n  "mcpServers": {\n    "fetch": {\n      "command": "uvx",\n      "args": ["mcp-server-fetch"]\n    }\n  }\n}' },
] as const;
