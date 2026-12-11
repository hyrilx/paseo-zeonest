import type { PaseoApi } from "@getpaseo/client";
import type { PluginHookAgent, PluginTurnOutcome } from "@getpaseo/plugin/server";
import {
  TAB_AUTO_NAMING_METADATA_KEY,
  isHelperAgentMetadata,
  parseAgentNamingMetadata,
  type AgentNamingMetadata,
  type TabAutoNamingPreferences,
} from "../shared/settings";
import type { PaseoModelOption } from "../shared/contracts";
import {
  buildNamingPrompt,
  evaluateAutoNamingEligibility,
  formatTranscriptForNaming,
  normalizeGeneratedTitle,
} from "../shared/prompt";
import type { AgentRenamer } from "./cli-renamer";
import { discoverHttpModels, generateTitleWithEngine } from "./llm-client";
import type { SecretStore } from "./secrets";
import { readAgentTranscript } from "./transcript";

export interface TabAutoNamingServiceOptions {
  readSettings: () => Promise<TabAutoNamingPreferences>;
  secretStore: SecretStore;
  renamer: AgentRenamer;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export interface RenameAgentNowResult {
  agentId: string;
  title: string | null;
  previousTitle: string | null;
  changed: boolean;
  skippedReason: string | null;
}

export interface TestNamingResult {
  title: string | null;
  keptExisting: boolean;
  rawOutput: string;
  durationMs: number;
  engineUsed: "paseo" | "http";
  modelUsed: string;
}

export interface TabAutoNamingService {
  handleAgentCreated(agent: PluginHookAgent, paseo: PaseoApi): Promise<void>;
  handleTurnEvent(
    trigger: "turn_before" | "turn_after",
    payload: { agent: PluginHookAgent; turnId: string | null; outcome?: PluginTurnOutcome },
    paseo: PaseoApi,
    isStillActive: () => boolean,
  ): Promise<void>;
  renameAgentNow(
    input: { agentId: string; extraInstruction?: string; force?: boolean },
    paseo: PaseoApi,
    isStillActive: () => boolean,
  ): Promise<RenameAgentNowResult>;
  toggleAgentLock(
    input: { agentId: string; locked?: boolean },
    paseo: PaseoApi,
  ): Promise<{ agentId: string; locked: boolean }>;
  testNaming(
    input: {
      config: TabAutoNamingPreferences;
      sampleTranscript: string;
      currentTitle?: string | null;
      apiKey?: string;
      keepExistingKey?: boolean;
    },
    paseo: PaseoApi,
    signal?: AbortSignal,
  ): Promise<TestNamingResult>;
  listPaseoModels(paseo: PaseoApi): Promise<PaseoModelOption[]>;
  discoverHttpModels(input: {
    protocol: "openai" | "anthropic";
    baseUrl: string;
    apiKey?: string;
    keepExistingKey?: boolean;
    timeoutMs?: number;
  }, signal?: AbortSignal): Promise<string[]>;
  dispose(): void;
}

function toJsonMetadataRecord(meta: AgentNamingMetadata) {
  return {
    lastAutoTitle: meta.lastAutoTitle,
    namingCount: meta.namingCount,
    lastNamedTurnCount: meta.lastNamedTurnCount,
    initialTitleAtCreate: meta.initialTitleAtCreate,
    locked: meta.locked,
    updatedAt: meta.updatedAt,
  };
}

export function createTabAutoNamingService(options: TabAutoNamingServiceOptions): TabAutoNamingService {
  const { readSettings, secretStore, renamer, fetchImpl } = options;
  const now = options.now ?? (() => new Date());
  const controller = new AbortController();
  const inFlight = new Map<string, Promise<void>>();

  async function persistMetadata(
    paseo: PaseoApi,
    agentId: string,
    meta: AgentNamingMetadata,
  ): Promise<void> {
    await paseo.agents.ref(agentId).setMetadata({
      [TAB_AUTO_NAMING_METADATA_KEY]: toJsonMetadataRecord(meta),
    });
  }

  async function handleAgentCreated(agent: PluginHookAgent, paseo: PaseoApi): Promise<void> {
    if (controller.signal.aborted) return;
    if (agent.background || isHelperAgentMetadata(agent.metadata)) return;
    const explicitTitle = agent.title?.trim();
    if (!explicitTitle) return;

    const existing = parseAgentNamingMetadata(agent.metadata);
    if (existing.initialTitleAtCreate || existing.namingCount > 0) return;

    await persistMetadata(paseo, agent.id, {
      ...existing,
      initialTitleAtCreate: explicitTitle,
      updatedAt: now().toISOString(),
    });
  }

  async function runAutoNaming(
    trigger: "turn_before" | "turn_after",
    agent: PluginHookAgent,
    paseo: PaseoApi,
    isStillActive: () => boolean,
  ): Promise<void> {
    if (controller.signal.aborted || !isStillActive()) return;
    const config = await readSettings();
    if (controller.signal.aborted || !isStillActive()) return;

    // Cheap pre-filter before fetching timeline
    if (config.triggerMode === "on_first_message" && trigger !== "turn_before") return;
    if (config.triggerMode !== "on_first_message" && trigger !== "turn_after") return;

    const refreshed = await paseo.agents.ref(agent.id).refresh();
    const liveAgent = refreshed?.agent ?? null;
    if (!liveAgent || controller.signal.aborted || !isStillActive()) return;
    if (liveAgent.background || isHelperAgentMetadata(liveAgent.metadata)) return;

    const metadata = parseAgentNamingMetadata(liveAgent.metadata);
    const transcriptData = await readAgentTranscript(paseo, agent.id, {
      contextTurns: config.contextTurns,
      waitForUserMessage: trigger === "turn_before",
      signal: controller.signal,
    });
    if (controller.signal.aborted || !isStillActive()) return;

    const eligibility = evaluateAutoNamingEligibility({
      config,
      agentTitle: liveAgent.title ?? null,
      metadata,
      turnCount: transcriptData.turnCount,
      trigger,
      isSubagent: Boolean(agent.parentAgentId),
      isBackground: Boolean(liveAgent.background),
    });

    if (!eligibility.shouldName) {
      if (eligibility.shouldLock && !metadata.locked) {
        await persistMetadata(paseo, agent.id, {
          ...metadata,
          locked: true,
          updatedAt: now().toISOString(),
        }).catch(() => {});
      }
      return;
    }

    const formattedTranscript = formatTranscriptForNaming(
      transcriptData.turns,
      config.maxContextChars,
    );
    if (!formattedTranscript) return;

    const titleBeforeGeneration = liveAgent.title?.trim() ?? "";
    const promptPair = buildNamingPrompt({
      config,
      transcript: formattedTranscript,
      currentTitle: titleBeforeGeneration || null,
      mode: eligibility.mode,
    });

    const apiKey = config.engine === "http" ? await secretStore.readApiKey() : null;
    if (controller.signal.aborted || !isStillActive()) return;

    const generated = await generateTitleWithEngine({
      config,
      promptPair,
      apiKey,
      paseo,
      agentContext: {
        provider: liveAgent.provider,
        model: liveAgent.runtimeInfo?.model ?? null,
        cwd: liveAgent.cwd || agent.cwd,
      },
      signal: controller.signal,
      fetchImpl,
    });

    if (controller.signal.aborted || !isStillActive()) return;

    const normalized = normalizeGeneratedTitle(generated.rawOutput, {
      maxLength: config.maxLength,
      includeEmoji: config.includeEmoji,
      allowKeepToken: eligibility.mode === "reevaluate",
    });

    // Re-read live agent title right before writing to catch concurrent manual rename
    const latestSnap = await paseo.agents.ref(agent.id).refresh();
    const latestAgent = latestSnap?.agent ?? liveAgent;
    if (controller.signal.aborted || !isStillActive()) return;

    const latestTitle = latestAgent.title?.trim() ?? "";
    const latestMeta = parseAgentNamingMetadata(latestAgent.metadata);
    if (latestMeta.locked) return;

    if (config.overwritePolicy === "smart" && latestTitle !== titleBeforeGeneration) {
      // User (or another explicit update) changed title while model was generating -> respect & lock!
      if (latestTitle && latestTitle !== latestMeta.lastAutoTitle?.trim()) {
        await persistMetadata(paseo, agent.id, {
          ...latestMeta,
          locked: true,
          updatedAt: now().toISOString(),
        }).catch(() => {});
        return;
      }
    }

    if (normalized.kind === "empty") return;

    if (normalized.kind === "keep") {
      await persistMetadata(paseo, agent.id, {
        ...latestMeta,
        lastNamedTurnCount: Math.max(latestMeta.lastNamedTurnCount, transcriptData.turnCount),
        updatedAt: now().toISOString(),
      });
      return;
    }

    const nextTitle = normalized.title;
    if (nextTitle !== latestTitle) {
      await renamer.renameAgent(agent.id, nextTitle, controller.signal);
    }
    if (controller.signal.aborted || !isStillActive()) return;

    await persistMetadata(paseo, agent.id, {
      ...latestMeta,
      lastAutoTitle: nextTitle,
      namingCount: latestMeta.namingCount + 1,
      lastNamedTurnCount: Math.max(latestMeta.lastNamedTurnCount, transcriptData.turnCount),
      locked: false,
      updatedAt: now().toISOString(),
    });
  }

  async function handleTurnEvent(
    trigger: "turn_before" | "turn_after",
    payload: { agent: PluginHookAgent; turnId: string | null; outcome?: PluginTurnOutcome },
    paseo: PaseoApi,
    isStillActive: () => boolean,
  ): Promise<void> {
    if (controller.signal.aborted || !isStillActive()) return;
    if (payload.agent.background || isHelperAgentMetadata(payload.agent.metadata)) return;
    if (trigger === "turn_after" && payload.outcome?.kind === "canceled") return;

    const agentId = payload.agent.id;
    const existingTask = inFlight.get(agentId);
    if (existingTask) {
      await existingTask;
      return;
    }

    const task = runAutoNaming(trigger, payload.agent, paseo, isStillActive)
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.error("[tab-auto-naming] Auto naming failed for agent:", agentId, error);
        }
      })
      .finally(() => {
        if (inFlight.get(agentId) === task) {
          inFlight.delete(agentId);
        }
      });

    inFlight.set(agentId, task);
    await task;
  }

  async function renameAgentNow(
    input: { agentId: string; extraInstruction?: string; force?: boolean },
    paseo: PaseoApi,
    isStillActive: () => boolean,
  ): Promise<RenameAgentNowResult> {
    if (controller.signal.aborted || !isStillActive()) {
      return {
        agentId: input.agentId,
        title: null,
        previousTitle: null,
        changed: false,
        skippedReason: "stopped",
      };
    }

    const config = await readSettings();
    const refreshed = await paseo.agents.ref(input.agentId).refresh();
    const liveAgent = refreshed?.agent ?? null;
    if (!liveAgent) {
      throw new Error("未找到目标会话。");
    }
    const previousTitle = liveAgent.title?.trim() || null;
    if (liveAgent.background || isHelperAgentMetadata(liveAgent.metadata)) {
      return {
        agentId: input.agentId,
        title: previousTitle,
        previousTitle,
        changed: false,
        skippedReason: "background",
      };
    }

    const metadata = parseAgentNamingMetadata(liveAgent.metadata);
    if (!input.force && metadata.locked) {
      return {
        agentId: input.agentId,
        title: previousTitle,
        previousTitle,
        changed: false,
        skippedReason: "locked",
      };
    }

    const transcriptData = await readAgentTranscript(paseo, input.agentId, {
      contextTurns: config.contextTurns,
      signal: controller.signal,
    });
    const formattedTranscript = formatTranscriptForNaming(
      transcriptData.turns,
      config.maxContextChars,
    );
    if (!formattedTranscript) {
      return {
        agentId: input.agentId,
        title: previousTitle,
        previousTitle,
        changed: false,
        skippedReason: "empty_transcript",
      };
    }

    const promptPair = buildNamingPrompt({
      config,
      transcript: formattedTranscript,
      currentTitle: previousTitle,
      mode: "manual",
      extraInstruction: input.extraInstruction,
    });

    const apiKey = config.engine === "http" ? await secretStore.readApiKey() : null;
    const generated = await generateTitleWithEngine({
      config,
      promptPair,
      apiKey,
      paseo,
      agentContext: {
        provider: liveAgent.provider,
        model: liveAgent.runtimeInfo?.model ?? null,
        cwd: liveAgent.cwd,
      },
      signal: controller.signal,
      fetchImpl,
    });

    if (controller.signal.aborted || !isStillActive()) {
      return {
        agentId: input.agentId,
        title: previousTitle,
        previousTitle,
        changed: false,
        skippedReason: "stopped",
      };
    }

    const normalized = normalizeGeneratedTitle(generated.rawOutput, {
      maxLength: config.maxLength,
      includeEmoji: config.includeEmoji,
      allowKeepToken: false,
    });
    if (normalized.kind !== "title") {
      return {
        agentId: input.agentId,
        title: previousTitle,
        previousTitle,
        changed: false,
        skippedReason: "empty_output",
      };
    }

    const nextTitle = normalized.title;
    if (nextTitle !== previousTitle) {
      await renamer.renameAgent(input.agentId, nextTitle, controller.signal);
    }

    if (controller.signal.aborted || !isStillActive()) {
      return {
        agentId: input.agentId,
        title: previousTitle,
        previousTitle,
        changed: false,
        skippedReason: "stopped",
      };
    }

    await persistMetadata(paseo, input.agentId, {
      ...metadata,
      lastAutoTitle: nextTitle,
      namingCount: metadata.namingCount + 1,
      lastNamedTurnCount: Math.max(metadata.lastNamedTurnCount, transcriptData.turnCount),
      locked: false,
      updatedAt: now().toISOString(),
    });

    return {
      agentId: input.agentId,
      title: nextTitle,
      previousTitle,
      changed: nextTitle !== previousTitle,
      skippedReason: null,
    };
  }

  async function toggleAgentLock(
    input: { agentId: string; locked?: boolean },
    paseo: PaseoApi,
  ): Promise<{ agentId: string; locked: boolean }> {
    const refreshed = await paseo.agents.ref(input.agentId).refresh();
    const liveAgent = refreshed?.agent ?? null;
    if (!liveAgent) {
      throw new Error("未找到目标会话。");
    }
    const existing = parseAgentNamingMetadata(liveAgent.metadata);
    const nextLocked = typeof input.locked === "boolean" ? input.locked : !existing.locked;
    await persistMetadata(paseo, input.agentId, {
      ...existing,
      locked: nextLocked,
      updatedAt: now().toISOString(),
    });
    return {
      agentId: input.agentId,
      locked: nextLocked,
    };
  }

  async function testNaming(
    input: {
      config: TabAutoNamingPreferences;
      sampleTranscript: string;
      currentTitle?: string | null;
      apiKey?: string;
      keepExistingKey?: boolean;
    },
    paseo: PaseoApi,
    signal?: AbortSignal,
  ): Promise<TestNamingResult> {
    const startedAt = Date.now();
    const trimmedCurrent = input.currentTitle?.trim() || null;
    const isReeval = Boolean(trimmedCurrent && input.config.triggerMode === "periodic");
    const promptPair = buildNamingPrompt({
      config: input.config,
      transcript: input.sampleTranscript,
      currentTitle: trimmedCurrent,
      mode: isReeval ? "reevaluate" : "initial",
    });

    let apiKey: string | null = null;
    if (input.config.engine === "http") {
      if (typeof input.apiKey === "string" && input.apiKey.trim()) {
        apiKey = input.apiKey.trim();
      } else if (input.keepExistingKey !== false) {
        apiKey = await secretStore.readApiKey();
      }
    }

    const generated = await generateTitleWithEngine({
      config: input.config,
      promptPair,
      apiKey,
      paseo,
      signal: signal ?? controller.signal,
      fetchImpl,
    });

    const normalized = normalizeGeneratedTitle(generated.rawOutput, {
      maxLength: input.config.maxLength,
      includeEmoji: input.config.includeEmoji,
      allowKeepToken: isReeval,
    });

    const durationMs = Math.max(0, Date.now() - startedAt);
    if (normalized.kind === "keep") {
      return {
        title: trimmedCurrent,
        keptExisting: true,
        rawOutput: generated.rawOutput,
        durationMs,
        engineUsed: generated.engineUsed,
        modelUsed: generated.modelUsed,
      };
    }
    return {
      title: normalized.kind === "title" ? normalized.title : null,
      keptExisting: false,
      rawOutput: generated.rawOutput,
      durationMs,
      engineUsed: generated.engineUsed,
      modelUsed: generated.modelUsed,
    };
  }

  async function listPaseoModels(paseo: PaseoApi): Promise<PaseoModelOption[]> {
    const snapshot = await paseo.providers.snapshot();
    const options: PaseoModelOption[] = [];
    for (const providerEntry of snapshot.entries) {
      if (!providerEntry.enabled || providerEntry.status !== "ready") continue;
      const providerLabel = providerEntry.label?.trim() || providerEntry.provider;
      const models = providerEntry.models ?? [];
      for (const model of models) {
        if (model.isSelectable === false) continue;
        const value = model.id.startsWith(`${providerEntry.provider}/`)
          ? model.id
          : `${providerEntry.provider}/${model.id}`;
        options.push({
          value,
          label: model.label?.trim() || model.id,
          provider: providerEntry.provider,
          providerLabel,
          modelId: model.id,
          thinkingOptions: (model.thinkingOptions ?? []).map((opt) => ({
            id: opt.id,
            label: opt.label,
          })),
        });
      }
    }
    return options;
  }

  async function discoverModels(
    input: {
      protocol: "openai" | "anthropic";
      baseUrl: string;
      apiKey?: string;
      keepExistingKey?: boolean;
      timeoutMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<string[]> {
    let apiKey: string | null = null;
    if (typeof input.apiKey === "string" && input.apiKey.trim()) {
      apiKey = input.apiKey.trim();
    } else if (input.keepExistingKey !== false) {
      apiKey = await secretStore.readApiKey();
    }
    return discoverHttpModels(
      {
        protocol: input.protocol,
        baseUrl: input.baseUrl,
        apiKey,
        timeoutMs: input.timeoutMs,
        signal: signal ?? controller.signal,
      },
      fetchImpl,
    );
  }

  return {
    handleAgentCreated,
    handleTurnEvent,
    renameAgentNow,
    toggleAgentLock,
    testNaming,
    listPaseoModels,
    discoverHttpModels: discoverModels,
    dispose() {
      controller.abort();
      inFlight.clear();
    },
  };
}
