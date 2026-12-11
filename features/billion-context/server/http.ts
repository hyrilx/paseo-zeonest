import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { URL } from "node:url";

const SMALL_MAX_BYTES = 262_144; // 256 KiB
const LARGE_MAX_BYTES = 2_097_152; // 2 MiB
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export class DashboardRequestError extends Error {
  constructor(
    readonly kind: "unreachable" | "timeout" | "http" | "invalid",
    message: string,
    readonly statusCode?: number,
  ) {
    super(message);
    this.name = "DashboardRequestError";
  }
}

export interface SessionsQuery {
  q?: string;
  protocol?: string;
  client?: string;
  state?: "live" | "history";
  kind?: "top" | "child";
  page?: number;
  pageSize?: number;
}

export interface LogsQuery {
  q?: string;
  lines?: number;
}

function assertLoopbackUrl(origin: string, pathname: string): URL {
  let url: URL;
  try {
    url = new URL(pathname, origin);
  } catch {
    throw new DashboardRequestError("invalid", "受管服务地址格式无效");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    throw new DashboardRequestError("invalid", "服务端仅允许访问本机回环 Bili 接口");
  }
  return url;
}

export async function readStatus(origin: string, conversationId: string, signal: AbortSignal, timeoutMs = 5000): Promise<unknown> {
  const url = assertLoopbackUrl(origin, "/__bili/plugin/status");
  url.searchParams.set("conversationId", conversationId);
  return requestJson(url, { method: "GET", signal, timeoutMs, maxBytes: SMALL_MAX_BYTES, notFoundAsMissingSession: true });
}

export async function readManifest(origin: string, signal: AbortSignal, timeoutMs = 2000): Promise<unknown> {
  return requestJson(assertLoopbackUrl(origin, "/__bili/plugin/manifest"), {
    method: "GET", signal, timeoutMs, maxBytes: SMALL_MAX_BYTES,
  });
}

export async function readHealth(origin: string, signal: AbortSignal, timeoutMs = 2000): Promise<unknown> {
  return requestJson(assertLoopbackUrl(origin, "/__bili/health"), {
    method: "GET", signal, timeoutMs, maxBytes: SMALL_MAX_BYTES,
  });
}

export async function readOverview(origin: string, signal: AbortSignal, timeoutMs = 6000): Promise<unknown> {
  return requestJson(assertLoopbackUrl(origin, "/__bili/overview"), {
    method: "GET", signal, timeoutMs, maxBytes: LARGE_MAX_BYTES,
  });
}

export async function readSessions(origin: string, query: SessionsQuery, signal: AbortSignal, timeoutMs = 6000): Promise<unknown> {
  const url = assertLoopbackUrl(origin, "/__bili/sessions");
  url.searchParams.set("page", String(query.page ?? 1));
  url.searchParams.set("pageSize", String(query.pageSize ?? 20));
  if (query.q?.trim()) url.searchParams.set("q", query.q.trim());
  if (query.protocol?.trim()) url.searchParams.set("protocol", query.protocol.trim());
  if (query.client?.trim()) url.searchParams.set("client", query.client.trim());
  if (query.state) url.searchParams.set("state", query.state);
  if (query.kind) url.searchParams.set("kind", query.kind);
  return requestJson(url, { method: "GET", signal, timeoutMs, maxBytes: LARGE_MAX_BYTES });
}

export async function readUpstreamConfig(origin: string, signal: AbortSignal, timeoutMs = 5000): Promise<unknown> {
  return requestJson(assertLoopbackUrl(origin, "/__bili/upstream"), {
    method: "GET", signal, timeoutMs, maxBytes: SMALL_MAX_BYTES,
  });
}

export async function readUpstreamsReport(origin: string, signal: AbortSignal, timeoutMs = 5000): Promise<unknown> {
  return requestJson(assertLoopbackUrl(origin, "/__bili/upstreams"), {
    method: "GET", signal, timeoutMs, maxBytes: SMALL_MAX_BYTES,
  });
}

export async function postUpstreamTest(origin: string, signal: AbortSignal, timeoutMs = 16000): Promise<unknown> {
  const url = assertLoopbackUrl(origin, "/__bili/upstream/test");
  return requestJson(url, {
    method: "POST",
    signal,
    timeoutMs,
    maxBytes: SMALL_MAX_BYTES,
    headers: { origin: url.origin },
    acceptStatus: [200, 502],
  });
}

export async function readLogs(origin: string, query: LogsQuery, signal: AbortSignal, timeoutMs = 6000): Promise<unknown> {
  const url = assertLoopbackUrl(origin, "/__bili/logs");
  url.searchParams.set("lines", String(query.lines ?? 200));
  if (query.q?.trim()) url.searchParams.set("q", query.q.trim());
  return requestJson(url, { method: "GET", signal, timeoutMs, maxBytes: LARGE_MAX_BYTES });
}

// No redirects, cookies, authorization or response bodies in errors.
function requestJson(
  url: URL,
  options: {
    method: "GET" | "POST";
    signal: AbortSignal;
    timeoutMs: number;
    maxBytes: number;
    headers?: Record<string, string>;
    acceptStatus?: number[];
    notFoundAsMissingSession?: boolean;
  },
): Promise<unknown> {
  const { method, signal, timeoutMs, maxBytes, headers, acceptStatus = [200], notFoundAsMissingSession = false } = options;
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("Billion Context 已停止"));
      return;
    }
    let timedOut = false;
    let settled = false;
    const resolveFailure = (error: unknown): Error => {
      if (signal.aborted) return new Error("Billion Context 已停止");
      if (timedOut) return new DashboardRequestError("timeout", "Dashboard 请求超时，请检查实例连接及请求时限");
      if (error instanceof DashboardRequestError) return error;
      return new DashboardRequestError("unreachable", "Dashboard 实例无法连接或响应中断，请检查实例地址");
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(resolveFailure(error));
    };
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
      method,
      signal,
      headers: { accept: "application/json", ...headers },
    }, (response) => {
      response.on("error", fail);
      const code = response.statusCode ?? 0;
      if (!acceptStatus.includes(code)) {
        fail(new DashboardRequestError(
          "http",
          notFoundAsMissingSession && code === 404
            ? "此 dashboard 未找到当前会话。请确认实例地址，并在 billion-context 处理首轮请求后重试。"
            : `Dashboard 状态接口返回 HTTP ${code}`,
          code,
        ));
        response.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          const limitLabel = maxBytes >= 1_048_576 ? `${Math.round(maxBytes / 1_048_576)} MiB` : `${Math.round(maxBytes / 1024)} KiB`;
          req.destroy(new DashboardRequestError("invalid", `Dashboard 响应超过 ${limitLabel}`));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        if (settled) return;
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          settled = true;
          resolve(parsed);
        } catch {
          fail(new DashboardRequestError("invalid", "Dashboard 状态接口未返回有效 JSON"));
        }
      });
    });
    const deadline = setTimeout(() => {
      timedOut = true;
      req.destroy(new DashboardRequestError("timeout", "Dashboard 请求超时"));
    }, timeoutMs);
    req.on("close", () => clearTimeout(deadline));
    req.on("error", fail);
    req.end();
  });
}
