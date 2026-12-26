import { z } from "zod";
import type { Answer, Question, Questionnaire } from "./questionnaire";

export const MAX_ANTIGRAVITY_QUESTIONS = 64;
export const MAX_ANTIGRAVITY_LOOKUP_BYTES = 262_144;

const nonBlankString = z.string().refine((value) => value.trim().length > 0);

export const antigravityQuestionInputSchema = z.object({
  question: nonBlankString,
  options: z.array(nonBlankString).nonempty(),
  is_multi_select: z.boolean().optional(),
});

export const antigravityArgsSchema = z.object({
  questions: z.array(antigravityQuestionInputSchema).min(1).max(MAX_ANTIGRAVITY_QUESTIONS),
});

export type AntigravityQuestionInput = z.infer<typeof antigravityQuestionInputSchema>;

interface NormalizedOption {
  rawLabel: string;
  label: string;
  recommended?: true;
}

const RECOMMENDED_PREFIX = /^\(Recommended\)[ \t]+([\s\S]+)$/i;
const METADATA_HEADER = /^(?:(?:Created At|Completed At|Duration): [^\n]*\n)+/;
const CANCELLED_BODIES = new Set([
  "Step was canceled",
  "AskQuestion cancelled by user",
  "user cancelled ask_question",
]);
const USER_SKIPPED = "User Skipped";
const MAX_MULTI_SEARCH_STEPS = 256;

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function normalizeOptions(rawOptions: readonly string[]): NormalizedOption[] {
  const state = rawOptions.map((rawLabel) => {
    const match = RECOMMENDED_PREFIX.exec(rawLabel);
    const stripped = match?.[1]?.trim();
    if (stripped) return { rawLabel, label: stripped, recommended: true };
    return { rawLabel, label: rawLabel, recommended: false };
  });

  // Fixed-point collision guard: revert any stripped option whose label collides with a distinct
  // raw option (including cascading collisions with options that reverted to their raw text).
  let changed = true;
  while (changed) {
    changed = false;
    const distinctRawsByLabel = new Map<string, Set<string>>();
    for (const item of state) {
      let set = distinctRawsByLabel.get(item.label);
      if (!set) {
        set = new Set();
        distinctRawsByLabel.set(item.label, set);
      }
      set.add(item.rawLabel);
    }
    for (const item of state) {
      if (item.recommended && (distinctRawsByLabel.get(item.label)?.size ?? 0) > 1) {
        item.label = item.rawLabel;
        item.recommended = false;
        changed = true;
      }
    }
  }

  return state.map(({ rawLabel, label, recommended }) =>
    recommended ? { rawLabel, label, recommended: true } : { rawLabel, label },
  );
}

export function normalizeAntigravityQuestions(rawQuestions: readonly AntigravityQuestionInput[]): Question[] {
  return rawQuestions.map((item) => ({
    question: item.question,
    ...(item.is_multi_select ? { multiSelect: true } : {}),
    options: normalizeOptions(item.options).map(({ label, recommended }) => ({
      label,
      ...(recommended ? { recommended: true } : {}),
    })),
  }));
}

export function antigravityQuestionsEqual(
  left: readonly AntigravityQuestionInput[],
  right: readonly AntigravityQuestionInput[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    const a = left[index]!;
    const b = right[index]!;
    if (a.question !== b.question) return false;
    if (Boolean(a.is_multi_select) !== Boolean(b.is_multi_select)) return false;
    if (a.options.length !== b.options.length) return false;
    for (let optIndex = 0; optIndex < a.options.length; optIndex++) {
      if (a.options[optIndex] !== b.options[optIndex]) return false;
    }
  }
  return true;
}

function parseMultiSelectAnswer(
  rawAnswer: string,
  options: readonly NormalizedOption[],
): { kind: Answer["kind"]; answer: string | null; selected?: string[] } {
  if (!rawAnswer) return { kind: "custom", answer: null };

  const rawCounts = new Map<string, number>();
  const uniqueByRaw = new Map<string, NormalizedOption>();
  for (const option of options) {
    rawCounts.set(option.rawLabel, (rawCounts.get(option.rawLabel) ?? 0) + 1);
    if (!uniqueByRaw.has(option.rawLabel)) uniqueByRaw.set(option.rawLabel, option);
  }
  const ordered = [...uniqueByRaw.values()].sort((a, b) => b.rawLabel.length - a.rawLabel.length);

  // Prefer an exact full consumption of unique options before falling back to greedy prefix + custom text.
  let steps = 0;
  const searchExact = (remaining: string, used: Set<string>): NormalizedOption[] | null => {
    if (!remaining) return [];
    if (steps >= MAX_MULTI_SEARCH_STEPS) return null;
    steps++;
    for (const option of ordered) {
      if (used.has(option.rawLabel)) continue;
      let nextRemaining: string | null = null;
      if (remaining === option.rawLabel) {
        nextRemaining = "";
      } else if (remaining.startsWith(`${option.rawLabel}, `)) {
        nextRemaining = remaining.slice(option.rawLabel.length + 2);
      }
      if (nextRemaining === null) continue;
      used.add(option.rawLabel);
      const tail = searchExact(nextRemaining, used);
      used.delete(option.rawLabel);
      if (tail !== null) return [option, ...tail];
    }
    return null;
  };

  const exact = searchExact(rawAnswer, new Set());
  if (exact && exact.length > 0) {
    if (exact.some((option) => (rawCounts.get(option.rawLabel) ?? 0) > 1)) {
      return { kind: "unspecified", answer: rawAnswer };
    }
    return { kind: "multi", selected: exact.map((option) => option.label), answer: null };
  }

  let remaining = rawAnswer;
  const matched: NormalizedOption[] = [];
  const used = new Set<string>();
  while (remaining.length > 0) {
    const candidate = ordered.find(
      (option) => !used.has(option.rawLabel)
        && (remaining === option.rawLabel || remaining.startsWith(`${option.rawLabel}, `)),
    );
    if (!candidate) break;
    used.add(candidate.rawLabel);
    matched.push(candidate);
    remaining = remaining === candidate.rawLabel ? "" : remaining.slice(candidate.rawLabel.length + 2);
  }

  if (matched.length === 0) return { kind: "custom", answer: rawAnswer };
  if (matched.some((option) => (rawCounts.get(option.rawLabel) ?? 0) > 1)) {
    return { kind: "unspecified", answer: rawAnswer };
  }
  return {
    kind: "multi",
    selected: matched.map((option) => option.label),
    answer: remaining || null,
  };
}

function parseSingleAnswer(
  rawAnswer: string,
  options: readonly NormalizedOption[],
): { kind: Answer["kind"]; answer: string | null; selected?: string[] } {
  if (!rawAnswer) return { kind: "custom", answer: null };
  const matches = options.filter((option) => option.rawLabel === rawAnswer);
  if (matches.length === 1) {
    const matched = matches[0]!;
    const displayMatches = options.filter((option) => option.label === matched.label);
    if (displayMatches.length === 1) return { kind: "option", answer: matched.label };
    return { kind: "unspecified", answer: rawAnswer };
  }
  if (matches.length > 1) return { kind: "unspecified", answer: rawAnswer };
  return { kind: "custom", answer: rawAnswer };
}

export function parseAntigravityOutput(
  rawQuestions: readonly AntigravityQuestionInput[],
  outputText: string,
  stepStatus?: string,
): Questionnaire | undefined {
  if (stepStatus === "ERROR") return undefined;
  const normalizedOptionsList = rawQuestions.map((item) => normalizeOptions(item.options));
  const questions: Question[] = rawQuestions.map((item, index) => ({
    question: item.question,
    ...(item.is_multi_select ? { multiSelect: true } : {}),
    options: normalizedOptionsList[index]!.map(({ label, recommended }) => ({
      label,
      ...(recommended ? { recommended: true } : {}),
    })),
  }));

  const normalized = outputText.replace(/\r\n/g, "\n");
  const body = normalized.replace(METADATA_HEADER, "").replace(/\n+$/, "");

  if (stepStatus === "CANCELED" || CANCELLED_BODIES.has(body.trim())) {
    return { questions, result: { answers: [], cancelled: true } };
  }

  if (!body.startsWith("A1: ")) return undefined;
  const boundaries: { start: number; end: number; delimiter: string }[] = [];
  let start = 4;
  for (let index = 1; index < rawQuestions.length; index++) {
    const delimiter = `\nA${index + 1}: `;
    const end = body.indexOf(delimiter, start);
    if (end < 0) return undefined;
    boundaries.push({ start, end, delimiter });
    start = end + delimiter.length;
  }
  boundaries.push({ start, end: body.length, delimiter: "" });

  const answers: Answer[] = [];
  const skipped: number[] = [];
  for (let index = 0; index < boundaries.length; index++) {
    const current = boundaries[index]!;
    const next = boundaries[index + 1];
    if (next && body.lastIndexOf(current.delimiter, next.end - current.delimiter.length) !== current.end) {
      return undefined;
    }
    const rawAnswer = body.slice(current.start, current.end);
    const rawQuestion = rawQuestions[index]!;
    const options = normalizedOptionsList[index]!;
    if (rawAnswer === USER_SKIPPED && !options.some((option) => option.rawLabel === USER_SKIPPED)) {
      skipped.push(index);
      continue;
    }
    const parsed = rawQuestion.is_multi_select
      ? parseMultiSelectAnswer(rawAnswer, options)
      : parseSingleAnswer(rawAnswer, options);
    answers.push({
      questionIndex: index,
      question: rawQuestion.question,
      kind: parsed.kind,
      answer: parsed.answer,
      ...(parsed.selected ? { selected: parsed.selected } : {}),
    });
  }

  return {
    questions,
    result: {
      answers,
      cancelled: false,
      ...(skipped.length > 0 ? { skipped } : {}),
    },
  };
}

export function parseAntigravityQuestionnaire(input: unknown, output: unknown): Questionnaire | undefined {
  if (typeof output !== "string") return undefined;
  const args = antigravityArgsSchema.safeParse(input);
  if (!args.success) return undefined;
  return parseAntigravityOutput(args.data.questions, output);
}

export function parseAntigravityLookup(
  callId: string,
  input: unknown,
): { callId: string; antigravityQuestions: AntigravityQuestionInput[] } | undefined {
  if (!callId || callId.length > 2048) return undefined;
  const args = antigravityArgsSchema.safeParse(input);
  if (!args.success) return undefined;
  const payload = { callId, antigravityQuestions: args.data.questions };
  if (utf8ByteLength(JSON.stringify(payload)) > MAX_ANTIGRAVITY_LOOKUP_BYTES) return undefined;
  return payload;
}
