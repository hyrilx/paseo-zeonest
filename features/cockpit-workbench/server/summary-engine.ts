import type { PaseoApi } from "@getpaseo/client";
import type { AiTurnSummary, DeterministicTurnSummary } from "../shared/contracts";
import {
  normalizeHttpBaseUrl,
  type CockpitPreferences,
  type HttpProtocol,
} from "../shared/settings";
import {
  buildAiSummaryPrompt,
  buildAiTurnSummaryRecord,
  parseAiSummaryResponse,
  type ParsedAiSummary,
} from "../shared/summary";
import { CockpitSecretStore, scrubSecret } from "./secret-store";

export interface TrackedHelperEntry {
  reclaim(): Promise<void>;
  done: Promise<void>;
}

export interface HelperArchiveTracker {
  track(entry: TrackedHelperEntry): void;
  reclaimAll(timeoutMs?: number): Promise<void>;
}

export function createHelperArchiveTracker(): HelperArchiveTracker {
  const active = new Set<TrackedHelperEntry>();
  return {
    track(entry: TrackedHelperEntry) {
      active.add(entry);
      void entry.done.finally(() => {
        active.delete(entry);
      });
    },
    async reclaimAll(timeoutMs = 5_000): Promise<void> {
      if (active.size === 0) return;
      const entries = Array.from(active);
      // Actively trigger idempotent archive on every helper (whether still creating OR mid waitForFinish!)
      const all = Promise.allSettled(
        entries.map((entry) => entry.reclaim().catch(() => {})),
      );
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      });
      try {
        await Promise.race([all, timeout]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}

export interface GenerateSummaryRequest {
  paseo: PaseoApi | null;
  secretStore: CockpitSecretStore;
  preferences: CockpitPreferences;
  agentTitle: string | null;
  workspaceName: string | null;
  agentProvider: string | null;
  agentModel: string | null;
  agentCwd: string;
  summary: DeterministicTurnSummary;
  signal: AbortSignal;
  helperTracker: HelperArchiveTracker;
  draftApiKey?: string;
  draftApiKeyProtocol?: HttpProtocol;
  draftApiKeyOrigin?: string;
  fetchFn?: typeof fetch;
}

function createTimedSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (parentSignal?.aborted) {
    controller.abort();
    return { signal: controller.signal, dispose: () => {} };
  }
  if (parentSignal) {
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener("abort", onParentAbort);
      }
    },
  };
}

function resolvePaseoModelString(
  preferences: CockpitPreferences,
  agentProvider: string | null,
  agentModel: string | null,
): string | null {
  if (preferences.paseoModelMode === "fixed") {
    const fixed = preferences.paseoFixedModel.trim();
    return fixed || null;
  }
  if (agentProvider && agentModel) {
    return agentModel.includes("/") && agentModel.startsWith(`${agentProvider}/`)
      ? agentModel
      : `${agentProvider}/${agentModel}`;
  }
  return agentProvider || null;
}

async function runPaseoHelperSummary(
  req: GenerateSummaryRequest,
  prompt: string,
): Promise<{ parsed: ParsedAiSummary; model: string }> {
  if (!req.paseo) {
    throw new Error("当前宿主连接不可用，无法使用 Paseo 模型生成小结。");
  }
  let providerSpec = resolvePaseoModelString(
    req.preferences,
    req.agentProvider,
    req.agentModel,
  );
  if (!providerSpec) {
    const snap = await req.paseo.providers.snapshot().catch(() => null);
    const ready = snap?.entries?.find((p) => p.enabled && p.status === "ready");
    if (ready) {
      const firstModel = ready.models?.[0]?.id;
      providerSpec = firstModel ? `${ready.provider}/${firstModel}` : ready.provider;
    }
  }
  if (!providerSpec) {
    throw new Error("未找到可用的 Paseo Provider / 模型，请在配置页指定固定模型。");
  }
  if (req.signal.aborted) {
    throw new Error("摘要生成已取消。");
  }

  let archivePromise: Promise<void> | null = null;
  const archiveOnce = (helper: { archive: () => Promise<unknown> }): Promise<void> => {
    if (!archivePromise) {
      archivePromise = helper.archive().then(
        () => undefined,
        () => undefined,
      );
    }
    return archivePromise;
  };

  let resolveLifecycle!: () => void;
  const lifecycleDone = new Promise<void>((r) => {
    resolveLifecycle = r;
  });

  // Start creation and track the FULL helper lifecycle (create -> waitForFinish -> archive!)
  // so abort/dispose during create() OR during waitForFinish() immediately archives the helper.
  const createPromise = req.paseo.agents.create({
    config: {
      provider: providerSpec,
      systemPrompt:
        "你是驾驶舱只读复盘助手。禁止调用任何工具、禁止执行命令或读写文件，仅输出严格 JSON。",
    },
    cwd: req.agentCwd,
    background: true,
    title: "驾驶舱小结助手",
    prompt,
  });

  const reclaimHelper = async (): Promise<void> => {
    try {
      const created = await createPromise;
      await archiveOnce(created);
    } catch {
      // create failed; nothing to archive
    }
  };

  req.helperTracker.track({
    reclaim: reclaimHelper,
    done: lifecycleDone,
  });

  const onAbort = () => {
    void reclaimHelper();
  };
  req.signal.addEventListener("abort", onAbort, { once: true });

  let helper: Awaited<typeof createPromise> | null = null;
  try {
    helper = await createPromise;
    if (req.signal.aborted) {
      throw new Error("摘要生成已取消。");
    }
    // Race waitForFinish against abort so dispose/cancel unblocks immediately instead of stalling on timeout!
    const waitPromise = helper.waitForFinish(req.preferences.httpTimeoutMs);
    const abortRace = new Promise<never>((_, reject) => {
      if (req.signal.aborted) {
        reject(new Error("摘要生成已取消。"));
        return;
      }
      req.signal.addEventListener("abort", () => reject(new Error("摘要生成已取消。")), { once: true });
    });
    const result = await Promise.race([waitPromise, abortRace]);
    if (req.signal.aborted) {
      throw new Error("摘要生成已取消。");
    }
    let candidateText = result.lastMessage ?? "";
    if (!candidateText.trim()) {
      const tl = await helper.timeline
        .refetch({ direction: "tail", limit: 1, wholeTurns: true })
        .catch(() => null);
      const entries = (tl as { entries?: Array<{ item?: { type?: string; text?: string } }> } | null)?.entries ?? [];
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const item = entries[i]?.item;
        if (item?.type === "assistant_message" && typeof item.text === "string") {
          candidateText = item.text;
          break;
        }
      }
    }
    const parsed = parseAiSummaryResponse(candidateText);
    if (!parsed) {
      throw new Error("模型未返回可解析的 JSON 小结。");
    }
    return { parsed, model: providerSpec };
  } finally {
    req.signal.removeEventListener("abort", onAbort);
    if (helper) {
      await archiveOnce(helper);
    } else {
      await reclaimHelper();
    }
    resolveLifecycle();
  }
}

async function runHttpSummary(
  req: GenerateSummaryRequest,
  prompt: string,
): Promise<{ parsed: ParsedAiSummary; model: string }> {
  const baseUrl = normalizeHttpBaseUrl(req.preferences.httpBaseUrl);
  if (!baseUrl) {
    throw new Error("HTTP Base URL 无效，仅支持 http:// 或 https://。");
  }
  const model = req.preferences.httpModel.trim();
  if (!model) {
    throw new Error("请先在配置页填写 HTTP 模型名称。");
  }
  const apiKey = await req.secretStore.resolveForEndpoint({
    httpProtocol: req.preferences.httpProtocol,
    httpBaseUrl: baseUrl,
    draftApiKey: req.draftApiKey,
    draftApiKeyProtocol: req.draftApiKeyProtocol,
    draftApiKeyOrigin: req.draftApiKeyOrigin,
  });

  const doFetch = req.fetchFn ?? fetch;
  const timed = createTimedSignal(req.signal, req.preferences.httpTimeoutMs);

  try {
    let response: Response;
    if (req.preferences.httpProtocol === "anthropic") {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
      };
      if (apiKey) headers["x-api-key"] = apiKey;
      response = await doFetch(`${baseUrl}/messages`, {
        method: "POST",
        headers,
        redirect: "error",
        signal: timed.signal,
        body: JSON.stringify({
          model,
          max_tokens: 320,
          temperature: 0.2,
          messages: [{ role: "user", content: prompt }],
        }),
      });
    } else {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      response = await doFetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        redirect: "error",
        signal: timed.signal,
        body: JSON.stringify({
          model,
          max_tokens: 320,
          temperature: 0.2,
          messages: [
            { role: "system", content: "仅输出严格 JSON，不要附加任何解释或工具调用。" },
            { role: "user", content: prompt },
          ],
        }),
      });
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      throw new Error(
        scrubSecret(
          `HTTP 接口返回 ${response.status}: ${bodyText.slice(0, 200)}`,
          apiKey,
        ),
      );
    }

    const data = (await response.json()) as Record<string, unknown>;
    let content = "";
    if (req.preferences.httpProtocol === "anthropic") {
      const blocks = Array.isArray(data.content) ? data.content : [];
      content = blocks
        .map((b) =>
          b && typeof b === "object" && (b as { type?: string }).type === "text"
            ? String((b as { text?: unknown }).text ?? "")
            : "",
        )
        .join("\n");
    } else {
      const choices = Array.isArray(data.choices) ? data.choices : [];
      const first = choices[0] as { message?: { content?: unknown } } | undefined;
      content = typeof first?.message?.content === "string" ? first.message.content : "";
    }

    const parsed = parseAiSummaryResponse(content);
    if (!parsed) {
      throw new Error("HTTP 接口未返回可解析的 JSON 小结。");
    }
    return { parsed, model };
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    throw new Error(scrubSecret(rawMsg, apiKey));
  } finally {
    timed.dispose();
  }
}

export async function generateAiTurnSummary(
  req: GenerateSummaryRequest,
): Promise<AiTurnSummary> {
  const prompt = buildAiSummaryPrompt({
    agentTitle: req.agentTitle,
    workspaceName: req.workspaceName,
    summary: req.summary,
  });

  const engine = req.preferences.aiSummaryEngine;
  const { parsed, model } =
    engine === "http"
      ? await runHttpSummary(req, prompt)
      : await runPaseoHelperSummary(req, prompt);

  return buildAiTurnSummaryRecord(parsed, {
    turnId: req.summary.turnId,
    engine,
    model,
  });
}

export async function listAvailableModelsForSettings(input: {
  engine: "paseo" | "http";
  paseo: PaseoApi | null;
  secretStore: CockpitSecretStore;
  httpProtocol?: HttpProtocol;
  httpBaseUrl?: string;
  draftApiKey?: string;
  draftApiKeyProtocol?: HttpProtocol;
  draftApiKeyOrigin?: string;
  fetchFn?: typeof fetch;
}): Promise<Array<{ id: string; label: string }>> {
  if (input.engine === "paseo") {
    if (!input.paseo) return [];
    const snap = await input.paseo.providers.snapshot();
    const models: Array<{ id: string; label: string }> = [];
    for (const provider of snap.entries ?? []) {
      if (!provider.enabled) continue;
      for (const m of provider.models ?? []) {
        const fullId = `${provider.provider}/${m.id}`;
        models.push({
          id: fullId,
          label: `${provider.label || provider.provider} · ${m.label || m.id}`,
        });
      }
    }
    return models;
  }

  const baseUrl = normalizeHttpBaseUrl(input.httpBaseUrl ?? "");
  if (!baseUrl) {
    throw new Error("HTTP Base URL 无效，仅允许 http:// 或 https://。");
  }
  const protocol = input.httpProtocol ?? "openai";
  const apiKey = await input.secretStore.resolveForEndpoint({
    httpProtocol: protocol,
    httpBaseUrl: baseUrl,
    draftApiKey: input.draftApiKey,
    draftApiKeyProtocol: input.draftApiKeyProtocol,
    draftApiKeyOrigin: input.draftApiKeyOrigin,
  });

  const doFetch = input.fetchFn ?? fetch;
  const headers: Record<string, string> = {};
  if (protocol === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (apiKey) headers["x-api-key"] = apiKey;
  } else if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }

  const timed = createTimedSignal(undefined, 10_000);
  try {
    const res = await doFetch(`${baseUrl}/models`, {
      method: "GET",
      headers,
      redirect: "error",
      signal: timed.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const body = (await res.json()) as { data?: Array<{ id?: unknown; display_name?: unknown }> };
    const list = Array.isArray(body.data) ? body.data : [];
    return list
      .filter((item): item is { id: string; display_name?: string } => typeof item?.id === "string" && item.id.length > 0)
      .slice(0, 120)
      .map((item) => ({
        id: item.id,
        label: typeof item.display_name === "string" && item.display_name ? item.display_name : item.id,
      }));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(scrubSecret(`获取模型列表失败：${msg}`, apiKey));
  } finally {
    timed.dispose();
  }
}
