import type { PaseoApi } from "@getpaseo/client";
import type { TranscriptTurn } from "../shared/prompt";

export interface ExtractedTranscript {
  turns: TranscriptTurn[];
  turnCount: number;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref();
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function extractTurnsFromItems(
  items: ReadonlyArray<{ item?: { type?: string; text?: string } }>,
  contextTurns: number,
): ExtractedTranscript {
  // Group messages into conversational turns anchored by user_message
  const groups: TranscriptTurn[][] = [];
  let currentGroup: TranscriptTurn[] | null = null;

  for (const row of items) {
    const item = row.item;
    if (!item) continue;
    if (item.type === "user_message" && typeof item.text === "string" && item.text.trim()) {
      currentGroup = [{ role: "user", text: item.text.trim() }];
      groups.push(currentGroup);
    } else if (item.type === "assistant_message" && typeof item.text === "string" && item.text.trim()) {
      if (!currentGroup) {
        currentGroup = [];
        groups.push(currentGroup);
      }
      const prev = currentGroup[currentGroup.length - 1];
      if (prev && prev.role === "assistant") {
        prev.text = `${prev.text}\n${item.text.trim()}`;
      } else {
        currentGroup.push({ role: "assistant", text: item.text.trim() });
      }
    }
  }

  const userTurnGroups = groups.filter((group) => group.some((entry) => entry.role === "user"));
  const turnCount = userTurnGroups.length;
  if (turnCount === 0) {
    return { turns: [], turnCount: 0 };
  }

  let selectedGroups: TranscriptTurn[][];
  if (userTurnGroups.length <= contextTurns) {
    selectedGroups = userTurnGroups;
  } else if (contextTurns === 1) {
    selectedGroups = userTurnGroups.slice(-1);
  } else {
    // Keep the initial user intent + most recent turns
    const firstGroup = userTurnGroups[0];
    selectedGroups = firstGroup
      ? [firstGroup, ...userTurnGroups.slice(-(contextTurns - 1))]
      : userTurnGroups.slice(-contextTurns);
  }

  return {
    turns: selectedGroups.flat(),
    turnCount,
  };
}

export async function readAgentTranscript(
  paseo: PaseoApi,
  agentId: string,
  options: {
    contextTurns: number;
    waitForUserMessage?: boolean;
    signal?: AbortSignal;
  },
): Promise<ExtractedTranscript> {
  const limit = Math.min(200, Math.max(40, options.contextTurns * 20));
  const maxAttempts = options.waitForUserMessage ? 4 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (options.signal?.aborted) {
      return { turns: [], turnCount: 0 };
    }
    const page = await paseo.agents.ref(agentId).timeline.refetch({
      direction: "tail",
      limit,
      projection: "canonical",
    });
    const extracted = extractTurnsFromItems(page.entries ?? [], options.contextTurns);
    if (extracted.turnCount > 0 || attempt === maxAttempts - 1) {
      return extracted;
    }
    await sleepAbortable(120, options.signal);
  }

  return { turns: [], turnCount: 0 };
}
