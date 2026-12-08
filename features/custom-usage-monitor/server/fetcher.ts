import type { UsageStrategy } from "../shared/schema";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export interface GatewayFetchSuccess {
  ok: true;
  httpStatus: number;
  latencyMs: number;
  res: unknown;
  res2?: unknown;
  headers: Record<string, string>;
  rawText: string;
  rawText2?: string;
}

export interface GatewayFetchFailure {
  ok: false;
  kind: "rejected" | "rate_limited" | "network" | "parse" | "http_error";
  httpStatus: number | null;
  latencyMs: number;
  error: string;
  retryAt?: string;
}

export type GatewayFetchResult = GatewayFetchSuccess | GatewayFetchFailure;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function formatDateUTC(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function buildTemplateVariables(apiKey: string, nowMs: number): Record<string, string> {
  const now = new Date(nowMs);
  const tomorrow = new Date(nowMs + 86_400_000);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
  return {
    key: apiKey,
    today: formatDateUTC(now),
    tomorrow: formatDateUTC(tomorrow),
    monthStart: formatDateUTC(monthStart),
    monthEnd: formatDateUTC(monthEnd),
    timestamp: String(Math.floor(nowMs / 1000)),
    timestampMs: String(nowMs),
  };
}

export function expandTemplate(input: string, vars: Readonly<Record<string, string>>): string {
  return input.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, name: string) => {
    return Object.prototype.hasOwnProperty.call(vars, name) ? vars[name]! : match;
  });
}

export function scrubSecret(message: string, apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed || trimmed.length < 4) return message;
  return message.split(trimmed).join("[REDACTED]");
}

function parseRetryAfter(value: string | null, nowMs: number): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return new Date(nowMs + Math.min(seconds, 86_400) * 1000).toISOString();
  }
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed) && parsed > nowMs) {
    return new Date(parsed).toISOString();
  }
  return undefined;
}

function prepareUrlAndHeaders(
  endpoint: string,
  strategy: Pick<UsageStrategy, "request">,
  vars: Readonly<Record<string, string>>,
): { url: string; headers: Record<string, string> } {
  const expanded = expandTemplate(endpoint.trim(), vars);
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(expanded);
  } catch {
    throw new Error("无效的网关接口 URL");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("仅支持 http:// 或 https:// 协议");
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
  };

  for (const entry of strategy.request.headers) {
    const name = entry.name.trim();
    if (!name) continue;
    headers[name] = expandTemplate(entry.value, vars);
  }

  const apiKey = strategy.request.apiKey.trim();
  if (apiKey) {
    if (strategy.request.authType === "bearer") {
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "authorization")) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
    } else if (strategy.request.authType === "header") {
      const headerName = strategy.request.authParamName.trim() || "x-api-key";
      headers[headerName] = apiKey;
    } else if (strategy.request.authType === "query") {
      const paramName = strategy.request.authParamName.trim() || "api_key";
      parsedUrl.searchParams.set(paramName, apiKey);
    }
  }

  return { url: parsedUrl.toString(), headers };
}

async function readBoundedText(response: Response): Promise<string> {
  const contentLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    throw new Error("网关响应体积超过 2 MiB 上限");
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
    throw new Error("网关响应体积超过 2 MiB 上限");
  }
  return text;
}

async function executeSingleRequest(
  endpoint: string,
  method: "GET" | "POST",
  body: string,
  strategy: Pick<UsageStrategy, "request">,
  vars: Readonly<Record<string, string>>,
  timeoutMs: number,
  fetchImpl: FetchLike,
  nowMs: number,
): Promise<
  | { ok: true; status: number; headers: Record<string, string>; json: unknown; rawText: string }
  | Omit<GatewayFetchFailure, "latencyMs">
> {
  const { url, headers } = prepareUrlAndHeaders(endpoint, strategy, vars);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const init: RequestInit = {
    method,
    headers,
    signal: controller.signal,
  };
  if (method === "POST" && body.trim()) {
    const expandedBody = expandTemplate(body, vars);
    init.body = expandedBody;
    if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
      headers["Content-Type"] = "application/json";
    }
  }

  let response: Response;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    clearTimeout(timer);
    const rawMsg = error instanceof Error ? error.message : String(error);
    const isTimeout =
      timedOut ||
      (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"));
    return {
      ok: false,
      kind: "network",
      httpStatus: null,
      error: isTimeout
        ? `请求超时（>${timeoutMs}ms）`
        : `网络请求失败：${scrubSecret(rawMsg, strategy.request.apiKey)}`,
    };
  } finally {
    clearTimeout(timer);
  }

  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key.toLowerCase()] = value;
  });

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      kind: "rejected",
      httpStatus: response.status,
      error: `网关拒绝访问（HTTP ${response.status}），请检查 API Key 或鉴权头配置。`,
    };
  }

  if (response.status === 429) {
    const retryAt = parseRetryAfter(response.headers.get("retry-after"), nowMs);
    return {
      ok: false,
      kind: "rate_limited",
      httpStatus: 429,
      retryAt,
      error: retryAt ? "触发网关速率限制（HTTP 429），已读取重试时间。" : "触发网关速率限制（HTTP 429）。",
    };
  }

  let rawText: string;
  try {
    rawText = await readBoundedText(response);
  } catch (error) {
    return {
      ok: false,
      kind: "parse",
      httpStatus: response.status,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  if (!response.ok) {
    const snippet = scrubSecret(rawText.trim().slice(0, 180), strategy.request.apiKey);
    return {
      ok: false,
      kind: "http_error",
      httpStatus: response.status,
      error: snippet ? `HTTP ${response.status}：${snippet}` : `HTTP ${response.status}`,
    };
  }

  try {
    const json = rawText.trim() ? JSON.parse(rawText) : {};
    return { ok: true, status: response.status, headers: responseHeaders, json, rawText };
  } catch {
    return {
      ok: false,
      kind: "parse",
      httpStatus: response.status,
      error: "网关返回的响应不是合法 JSON 格式。",
    };
  }
}

export async function fetchStrategyData(
  strategy: Pick<UsageStrategy, "request">,
  options: { fetchImpl?: FetchLike; nowMs?: number } = {},
): Promise<GatewayFetchResult> {
  const startMs = Date.now();
  const nowMs = options.nowMs ?? startMs;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const vars = buildTemplateVariables(strategy.request.apiKey.trim(), nowMs);

  const primary = await executeSingleRequest(
    strategy.request.endpoint,
    strategy.request.method,
    strategy.request.body,
    strategy,
    vars,
    strategy.request.timeoutMs,
    fetchImpl,
    nowMs,
  );

  if (!primary.ok) {
    return { ...primary, latencyMs: Date.now() - startMs };
  }

  if (!strategy.request.secondary.enabled || !strategy.request.secondary.endpoint.trim()) {
    return {
      ok: true,
      httpStatus: primary.status,
      latencyMs: Date.now() - startMs,
      res: primary.json,
      headers: primary.headers,
      rawText: primary.rawText,
    };
  }

  const remainingTimeout = Math.max(
    1500,
    strategy.request.timeoutMs - (Date.now() - startMs),
  );
  const secondary = await executeSingleRequest(
    strategy.request.secondary.endpoint,
    strategy.request.secondary.method,
    strategy.request.secondary.body,
    strategy,
    vars,
    remainingTimeout,
    fetchImpl,
    nowMs,
  );

  if (!secondary.ok) {
    return {
      ...secondary,
      error: `附加请求失败：${secondary.error}`,
      latencyMs: Date.now() - startMs,
    };
  }

  return {
    ok: true,
    httpStatus: primary.status,
    latencyMs: Date.now() - startMs,
    res: primary.json,
    res2: secondary.json,
    headers: { ...primary.headers, ...secondary.headers },
    rawText: primary.rawText,
    rawText2: secondary.rawText,
  };
}
