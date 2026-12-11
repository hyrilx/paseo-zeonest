import type { PaseoApi } from "@getpaseo/client";
import {
  TAB_AUTO_NAMING_HELPER_METADATA_KEY,
  type HttpProtocol,
  type TabAutoNamingPreferences,
} from "../shared/settings";
import type { NamingPromptPair } from "../shared/prompt";
import { scrubSecret } from "./secrets";

const MAX_HTTP_RESPONSE_BYTES = 512 * 1024;
const MAX_MODELS_RESPONSE_BYTES = 1024 * 1024;
const PASEO_HELPER_TIMEOUT_MS = 45_000;

export interface EngineAgentContext {
  provider: string;
  model: string | null;
  cwd: string;
}

export interface EngineGenerationResult {
  rawOutput: string;
  engineUsed: "paseo" | "http";
  modelUsed: string;
}

function parseHttpUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("请先配置自定义 HTTP 接口的 Base URL。");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("自定义接口 Base URL 格式无效。");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("自定义接口仅支持 http(s):// 协议。");
  }
  return parsed;
}

export function normalizeHttpEndpoint(
  baseUrl: string,
  protocol: HttpProtocol,
  target: "chat" | "models",
): string {
  const url = parseHttpUrl(baseUrl);
  const cleanPath = url.pathname.replace(/\/+$/, "");

  if (protocol === "openai") {
    if (target === "chat") {
      if (cleanPath.endsWith("/chat/completions")) {
        url.pathname = cleanPath;
      } else if (cleanPath.endsWith("/v1") || /\/v\d+(?:alpha|beta)?$/i.test(cleanPath)) {
        url.pathname = `${cleanPath}/chat/completions`;
      } else {
        url.pathname = `${cleanPath}/v1/chat/completions`;
      }
      return url.toString();
    }
    const base = cleanPath.replace(/\/chat\/completions$/, "");
    if (base.endsWith("/models")) {
      url.pathname = base;
    } else if (base.endsWith("/v1") || /\/v\d+(?:alpha|beta)?$/i.test(base)) {
      url.pathname = `${base}/models`;
    } else {
      url.pathname = `${base}/v1/models`;
    }
    return url.toString();
  }

  // anthropic
  if (target === "chat") {
    if (cleanPath.endsWith("/messages")) {
      url.pathname = cleanPath;
    } else if (cleanPath.endsWith("/v1")) {
      url.pathname = `${cleanPath}/messages`;
    } else {
      url.pathname = `${cleanPath}/v1/messages`;
    }
    return url.toString();
  }
  const base = cleanPath.replace(/\/messages$/, "");
  if (base.endsWith("/models")) {
    url.pathname = base;
  } else if (base.endsWith("/v1")) {
    url.pathname = `${base}/models`;
  } else {
    url.pathname = `${base}/v1/models`;
  }
  return url.toString();
}

function linkAbortSignals(timeoutMs: number, parentSignal?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  timer.unref();

  const onParentAbort = () => {
    controller.abort();
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    },
  };
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`接口响应体超过上限（${maxBytes} 字节）。`);
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`接口响应体超过上限（${maxBytes} 字节）。`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

function extractOpenAiText(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return "";
  const first = choices[0] as { message?: { content?: unknown }; text?: unknown } | undefined;
  if (!first) return "";
  const content = first.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
        ? (part as { text: string }).text
        : ""))
      .join("\n");
  }
  if (typeof first.text === "string") return first.text;
  return "";
}

function extractAnthropicText(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const content = (payload as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block && typeof block === "object" && (block as { type?: unknown }).type === "text")
    .map((block) => (typeof (block as { text?: unknown }).text === "string" ? (block as { text: string }).text : ""))
    .join("\n");
}

export async function discoverHttpModels(
  input: {
    protocol: HttpProtocol;
    baseUrl: string;
    apiKey?: string | null;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const endpoint = normalizeHttpEndpoint(input.baseUrl, input.protocol, "models");
  const apiKey = input.apiKey?.trim() ?? "";
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (input.protocol === "openai") {
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  } else {
    headers["anthropic-version"] = "2023-06-01";
    if (apiKey) headers["x-api-key"] = apiKey;
  }

  const linked = linkAbortSignals(input.timeoutMs ?? 15_000, input.signal);
  try {
    const response = await fetchImpl(endpoint, {
      method: "GET",
      headers,
      signal: linked.signal,
    });
    const rawBody = await readBoundedText(response, MAX_MODELS_RESPONSE_BYTES);
    if (!response.ok) {
      const preview = scrubSecret(rawBody.slice(0, 240).trim(), apiKey);
      throw new Error(`获取模型列表失败（HTTP ${response.status}）${preview ? `：${preview}` : ""}`);
    }
    const parsed: unknown = JSON.parse(rawBody);
    let list: unknown[] = [];
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as { data?: unknown }).data)) {
      list = (parsed as { data: unknown[] }).data;
    } else if (Array.isArray(parsed)) {
      list = parsed;
    }

    const ids = new Set<string>();
    for (const item of list) {
      if (typeof item === "string" && item.trim()) {
        ids.add(item.trim());
      } else if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
        const id = (item as { id: string }).id.trim();
        if (id) ids.add(id);
      }
    }
    return [...ids].sort((a, b) => a.localeCompare(b));
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    throw new Error(scrubSecret(rawMsg, apiKey));
  } finally {
    linked.cleanup();
  }
}

async function generateViaHttp(input: {
  config: TabAutoNamingPreferences;
  promptPair: NamingPromptPair;
  apiKey: string | null;
  signal?: AbortSignal;
  fetchImpl: typeof fetch;
}): Promise<EngineGenerationResult> {
  const { config, promptPair, apiKey, signal, fetchImpl } = input;
  const model = config.httpModel.trim();
  if (!model) {
    throw new Error("请先在配置中填写自定义 HTTP 模型名称。");
  }
  const endpoint = normalizeHttpEndpoint(config.httpBaseUrl, config.httpProtocol, "chat");
  const cleanKey = apiKey?.trim() ?? "";

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  let body: Record<string, unknown>;

  if (config.httpProtocol === "openai") {
    if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
    body = {
      model,
      temperature: 0.2,
      max_tokens: 128,
      messages: [
        { role: "system", content: promptPair.systemPrompt },
        { role: "user", content: promptPair.userPrompt },
      ],
    };
  } else {
    headers["anthropic-version"] = "2023-06-01";
    if (cleanKey) headers["x-api-key"] = cleanKey;
    body = {
      model,
      temperature: 0.2,
      max_tokens: 128,
      system: promptPair.systemPrompt,
      messages: [
        { role: "user", content: promptPair.userPrompt },
      ],
    };
  }

  const linked = linkAbortSignals(config.httpTimeoutMs, signal);
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: linked.signal,
    });
    const rawBody = await readBoundedText(response, MAX_HTTP_RESPONSE_BYTES);
    if (!response.ok) {
      const preview = scrubSecret(rawBody.slice(0, 280).trim(), cleanKey);
      throw new Error(`模型接口返回 HTTP ${response.status}${preview ? `：${preview}` : ""}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      throw new Error("模型接口返回的不是有效 JSON。");
    }
    const text = config.httpProtocol === "openai"
      ? extractOpenAiText(parsed)
      : extractAnthropicText(parsed);
    return {
      rawOutput: text.trim(),
      engineUsed: "http",
      modelUsed: model,
    };
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    throw new Error(scrubSecret(rawMsg, cleanKey));
  } finally {
    linked.cleanup();
  }
}

async function resolvePaseoProviderModel(
  config: TabAutoNamingPreferences,
  paseo: PaseoApi,
  agentContext?: EngineAgentContext,
): Promise<string> {
  if (config.paseoModelMode === "fixed") {
    const fixed = config.paseoProviderModel.trim();
    if (!fixed) {
      throw new Error("已选择指定 Paseo 宿主模型，请先选择一个模型（格式：provider/model）。");
    }
    return fixed;
  }

  if (agentContext?.provider) {
    const model = agentContext.model?.trim();
    if (model) {
      return model.startsWith(`${agentContext.provider}/`)
        ? model
        : `${agentContext.provider}/${model}`;
    }
    return agentContext.provider;
  }

  // Fallback when running "测试生成" from settings without an active agent
  const snapshot = await paseo.providers.snapshot();
  for (const entry of snapshot.entries) {
    if (!entry.enabled || entry.status !== "ready") continue;
    const selectable = (entry.models ?? []).find((m) => m.isSelectable !== false && m.isDefault)
      ?? (entry.models ?? []).find((m) => m.isSelectable !== false);
    if (selectable) {
      return `${entry.provider}/${selectable.id}`;
    }
    return entry.provider;
  }
  throw new Error("当前宿主没有可用的 Paseo Provider，请先启用 Provider 或切换为自定义 HTTP 接口。");
}

async function generateViaPaseo(input: {
  config: TabAutoNamingPreferences;
  promptPair: NamingPromptPair;
  paseo: PaseoApi;
  agentContext?: EngineAgentContext;
}): Promise<EngineGenerationResult> {
  const { config, promptPair, paseo, agentContext } = input;
  const providerModel = await resolvePaseoProviderModel(config, paseo, agentContext);
  const thinkingOptionId = config.paseoThinkingOptionId.trim() || undefined;
  const cwd = agentContext?.cwd?.trim() || process.cwd();

  const helper = await paseo.agents.create({
    background: true,
    cwd,
    config: {
      provider: providerModel,
      systemPrompt: promptPair.systemPrompt,
      ...(thinkingOptionId ? { thinkingOptionId } : {}),
    },
    prompt: promptPair.userPrompt,
    metadata: {
      [TAB_AUTO_NAMING_HELPER_METADATA_KEY]: true,
    },
  });

  try {
    const finished = await helper.waitForFinish(PASEO_HELPER_TIMEOUT_MS);
    if (finished.status === "timeout") {
      throw new Error("Paseo 宿主后台命名模型响应超时。");
    }
    if (finished.status === "error") {
      throw new Error(finished.error || "Paseo 宿主后台命名模型执行失败。");
    }
    if (finished.status === "permission") {
      throw new Error("Paseo 宿主后台命名模型请求了权限确认，已中止。");
    }
    let text = finished.lastMessage?.trim() ?? "";
    if (!text) {
      const tail = await helper.timeline.refetch({ direction: "tail", limit: 10, projection: "canonical" });
      const entries = tail.entries ?? [];
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const item = entries[i]?.item;
        if (item && item.type === "assistant_message" && item.text.trim()) {
          text = item.text.trim();
          break;
        }
      }
    }
    return {
      rawOutput: text,
      engineUsed: "paseo",
      modelUsed: providerModel,
    };
  } finally {
    await helper.archive().catch(() => {});
  }
}

export async function generateTitleWithEngine(input: {
  config: TabAutoNamingPreferences;
  promptPair: NamingPromptPair;
  apiKey: string | null;
  paseo: PaseoApi;
  agentContext?: EngineAgentContext;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<EngineGenerationResult> {
  if (input.config.engine === "http") {
    return generateViaHttp({
      config: input.config,
      promptPair: input.promptPair,
      apiKey: input.apiKey,
      signal: input.signal,
      fetchImpl: input.fetchImpl ?? fetch,
    });
  }
  return generateViaPaseo({
    config: input.config,
    promptPair: input.promptPair,
    paseo: input.paseo,
    agentContext: input.agentContext,
  });
}
