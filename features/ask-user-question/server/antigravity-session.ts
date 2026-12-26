import type { PaseoApi } from "@getpaseo/client";
import { homedir } from "node:os";
import path, { isAbsolute } from "node:path";
import { z } from "zod";
import {
  antigravityArgsSchema,
  antigravityQuestionsEqual,
  parseAntigravityOutput,
  type AntigravityQuestionInput,
} from "../shared/antigravity";
import type { Questionnaire } from "../shared/questionnaire";
import type { Preferences } from "../shared/settings";
import { readSession, refreshAgentPersistence } from "./session";
import { readPreferences } from "./settings-store";

const MAX_PAYLOAD_BYTES = 1024 * 1024;
const MAX_SESSION_ID_LENGTH = 256;
const ANTIGRAVITY_PROVIDER = /^(?:antigravity|agy)(?:$|[-_/])/i;

const persistenceSessionDataSchema = z.object({
  sessionId: z.string().min(1).optional(),
  conversationId: z.string().min(1).optional(),
});
const persistenceEnvelopeSchema = z.object({
  data: persistenceSessionDataSchema,
});

interface AntigravityRecoverRequest {
  agentId: string;
  callId: string;
  antigravityQuestions: readonly AntigravityQuestionInput[];
}

export interface RecoverAntigravityOptions {
  read?: (filePath: string) => Promise<string | null>;
  readPrefs?: () => Promise<Preferences | null>;
  env?: Readonly<Record<string, string | undefined>>;
  home?: string;
}

export function isAntigravityProvider(provider: string | undefined): boolean {
  if (!provider) return false;
  return ANTIGRAVITY_PROVIDER.test(provider.trim());
}

function isSafeSessionId(id: string): boolean {
  return (
    id.length > 0
    && id.length <= MAX_SESSION_ID_LENGTH
    && id !== "."
    && id !== ".."
    && !/[\\/]/.test(id)
    && !id.includes("\0")
  );
}

function extractIdFromEnvelope(value: unknown): string | null {
  const parsed = persistenceEnvelopeSchema.safeParse(value);
  if (!parsed.success) return null;
  const id = parsed.data.data.sessionId ?? parsed.data.data.conversationId;
  return id && isSafeSessionId(id) ? id : null;
}

export function extractAntigravitySessionId(
  persistence: { provider?: string; sessionId?: string; metadata?: Record<string, unknown> } | null | undefined,
): string | null {
  if (!persistence) return null;
  const fromMeta = extractIdFromEnvelope(persistence.metadata?.pluginProviderPersistence);
  if (fromMeta) return fromMeta;

  const rawSessionId = persistence.sessionId;
  if (typeof rawSessionId !== "string" || !rawSessionId) return null;
  if (rawSessionId.startsWith("plugin:")) {
    try {
      return extractIdFromEnvelope(JSON.parse(rawSessionId.slice("plugin:".length)));
    } catch {
      return null;
    }
  }
  return isSafeSessionId(rawSessionId) ? rawSessionId : null;
}

function expandHome(value: string, home: string): string | null {
  if (value.includes("\0") || /[\r\n]/.test(value)) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed === "~") return path.resolve(home);
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.resolve(home, trimmed.slice(2));
  }
  if (!isAbsolute(trimmed)) return null;
  return path.resolve(trimmed);
}

export function resolveAntigravityDataDir(
  configuredDir: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = env.HOME || env.USERPROFILE || homedir(),
): string | null {
  const trimmedConfig = configuredDir.trim();
  if (trimmedConfig) return expandHome(trimmedConfig, home);
  const envHome = env.ANTIGRAVITY_HOME?.trim();
  if (envHome) {
    if (envHome.includes("\0") || /[\r\n]/.test(envHome)) return null;
    if (envHome === "~" || envHome.startsWith("~/") || envHome.startsWith("~\\")) {
      return expandHome(envHome, home);
    }
    return path.resolve(envHome);
  }
  return path.resolve(home, ".gemini", "antigravity-cli");
}

function parseToolCallQuestions(rawArgs: unknown): AntigravityQuestionInput[] | null {
  if (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs)) return null;
  let questions = (rawArgs as Record<string, unknown>).questions;
  if (typeof questions === "string") {
    try { questions = JSON.parse(questions); }
    catch { return null; }
  }
  const parsed = antigravityArgsSchema.safeParse({ questions });
  return parsed.success ? parsed.data.questions : null;
}

// Track only FIFO tool-call slots and target ask_question matches; drop unrelated message payloads.
export function parseAntigravityTranscript(
  text: string,
  targetQuestions: readonly AntigravityQuestionInput[],
): Questionnaire | null {
  const lines = text.split("\n");
  const pendingSlots: boolean[] = [];
  let completedAttempts = 0;
  let matchedResult: Questionnaire | null = null;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (!line.trim()) continue;
    let raw: unknown;
    try { raw = JSON.parse(line); }
    catch {
      // The provider may still be appending the final line.
      if (index === lines.length - 1) break;
      return null;
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const step = raw as Record<string, unknown>;
    const stepType = step.type;
    if (stepType === "PLANNER_RESPONSE") {
      pendingSlots.length = 0;
      if (Array.isArray(step.tool_calls)) {
        for (const call of step.tool_calls) {
          if (typeof call !== "object" || call === null || Array.isArray(call)) {
            pendingSlots.push(false);
            continue;
          }
          const record = call as Record<string, unknown>;
          if (record.name === "ask_question") {
            const parsedQuestions = parseToolCallQuestions(record.args);
            pendingSlots.push(parsedQuestions !== null && antigravityQuestionsEqual(parsedQuestions, targetQuestions));
          } else {
            pendingSlots.push(false);
          }
        }
      }
      continue;
    }
    if (stepType === "GENERIC") {
      const matched = pendingSlots.shift();
      if (!matched) continue;
      const stepStatus = typeof step.status === "string" ? step.status : undefined;
      if (stepStatus === "ERROR") continue;
      completedAttempts += 1;
      if (completedAttempts > 1) return null;
      const content = typeof step.content === "string" ? step.content : "";
      const parsed = parseAntigravityOutput(targetQuestions, content, stepStatus);
      matchedResult = parsed ?? null;
    }
  }

  if (completedAttempts !== 1 || !matchedResult) return null;
  if (Buffer.byteLength(JSON.stringify(matchedResult)) > MAX_PAYLOAD_BYTES) return null;
  return matchedResult;
}

export async function recoverAntigravity(
  paseo: Pick<PaseoApi, "agents">,
  input: AntigravityRecoverRequest,
  check: () => void,
  options: RecoverAntigravityOptions = {},
): Promise<Questionnaire | null> {
  const read = options.read ?? readSession;
  const readPrefs = options.readPrefs ?? readPreferences;
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? env.USERPROFILE ?? homedir();

  check();
  const handle = paseo.agents.ref(input.agentId);
  const persistence = await refreshAgentPersistence(handle, check);
  check();
  const provider = persistence?.provider;
  if (!isAntigravityProvider(provider)) return null;
  const conversationId = extractAntigravitySessionId(persistence);
  if (!conversationId) return null;

  let configuredDir = "";
  try {
    configuredDir = (await readPrefs())?.antigravityDataDir ?? "";
  } catch {
    check();
    configuredDir = "";
  }
  check();

  const dataDir = resolveAntigravityDataDir(configuredDir, env, home);
  if (!dataDir) return null;
  const brainDir = path.join(dataDir, "brain");
  const transcriptPath = path.join(brainDir, conversationId, ".system_generated", "logs", "transcript_full.jsonl");
  const relative = path.relative(brainDir, transcriptPath);
  if (!relative || relative.startsWith("..") || isAbsolute(relative)) return null;

  let text: string | null;
  try { text = await read(transcriptPath); }
  catch { check(); return null; }
  check();
  if (text === null) return null;

  const current = handle.current()?.persistence;
  if (current?.provider !== provider || extractAntigravitySessionId(current) !== conversationId) {
    return null;
  }
  return parseAntigravityTranscript(text, input.antigravityQuestions);
}
