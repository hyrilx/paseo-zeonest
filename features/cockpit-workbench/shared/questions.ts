import { z } from "zod";

export const QuestionFormOptionSchema = z.object({
  label: z.string(),
  description: z.string().optional(),
  preview: z.string().optional(),
});
export type QuestionFormOption = z.infer<typeof QuestionFormOptionSchema>;

export const QuestionFormItemSchema = z.object({
  header: z.string(),
  question: z.string(),
  options: z.array(QuestionFormOptionSchema),
  multiSelect: z.boolean().default(false),
  allowOther: z.boolean().default(false),
  allowEmpty: z.boolean().default(false),
  placeholder: z.string().optional(),
  dismissLabel: z.string().optional(),
});
export type QuestionFormItem = z.infer<typeof QuestionFormItemSchema>;

const MAX_QUESTIONS = 12;
const MAX_OPTIONS_PER_QUESTION = 20;

/**
 * Parses Paseo's native `kind: "question"` permission `input.questions` payload,
 * strictly matching Paseo v0.22.1 `question-form-card-core.ts` semantics.
 */
export function parseQuestionFormQuestions(rawInput: unknown): QuestionFormItem[] | null {
  if (typeof rawInput !== "object" || rawInput === null || !("questions" in rawInput)) {
    return null;
  }
  const rawQuestions = (rawInput as { questions?: unknown }).questions;
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0 || rawQuestions.length > MAX_QUESTIONS) {
    return null;
  }

  const parsed: QuestionFormItem[] = [];
  for (const item of rawQuestions) {
    if (typeof item !== "object" || item === null) {
      return null;
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.question !== "string" || typeof rec.header !== "string") {
      return null;
    }
    if (!Array.isArray(rec.options) || rec.options.length > MAX_OPTIONS_PER_QUESTION) {
      return null;
    }

    const options: QuestionFormOption[] = [];
    for (const rawOpt of rec.options) {
      if (typeof rawOpt !== "object" || rawOpt === null) {
        return null;
      }
      const opt = rawOpt as Record<string, unknown>;
      if (typeof opt.label !== "string") {
        return null;
      }
      const parsedOpt: QuestionFormOption = { label: opt.label };
      if (typeof opt.description === "string") {
        parsedOpt.description = opt.description;
      }
      if (typeof opt.preview === "string") {
        parsedOpt.preview = opt.preview;
      }
      options.push(parsedOpt);
    }

    const parsedItem: QuestionFormItem = {
      header: rec.header,
      question: rec.question,
      options,
      multiSelect: rec.multiSelect === true,
      // Exact Paseo v0.22.1 parity: allowOther is strictly `allowOther === true || isOther === true`.
      // Zero-option questions independently allow text input via `questionShowsTextInput`.
      allowOther: rec.allowOther === true || rec.isOther === true,
      allowEmpty: rec.allowEmpty === true,
    };
    if (typeof rec.placeholder === "string") {
      parsedItem.placeholder = rec.placeholder;
    }
    if (typeof rec.dismissLabel === "string") {
      parsedItem.dismissLabel = rec.dismissLabel;
    }
    parsed.push(parsedItem);
  }

  return parsed.length > 0 ? parsed : null;
}

export function questionShowsTextInput(q: QuestionFormItem): boolean {
  return q.options.length === 0 || q.allowOther;
}

export function isQuestionAnswered(
  q: QuestionFormItem,
  index: number,
  selectedByIdx: Readonly<Record<number, ReadonlySet<number>>>,
  customTextByIdx: Readonly<Record<number, string>>,
): boolean {
  const chosen = selectedByIdx[index];
  if (chosen && chosen.size > 0) {
    return true;
  }
  if (!questionShowsTextInput(q)) {
    return false;
  }
  const text = customTextByIdx[index]?.trim() ?? "";
  return text.length > 0 || q.allowEmpty;
}

export function areQuestionsAnswered(
  questions: readonly QuestionFormItem[],
  selectedByIdx: Readonly<Record<number, ReadonlySet<number>>>,
  customTextByIdx: Readonly<Record<number, string>>,
): boolean {
  return (
    questions.length > 0 &&
    questions.every((q, idx) => isQuestionAnswered(q, idx, selectedByIdx, customTextByIdx))
  );
}

export function shouldSubmitEmptyOnDismiss(questions: readonly QuestionFormItem[]): boolean {
  return questions.length > 0 && questions.every((q) => q.allowEmpty && q.options.length === 0);
}

/**
 * Builds the exact `answers` map expected by Paseo daemon & providers:
 * writes BOTH `answers[header]` and `answers[question]` and preserves Set insertion order for multi-select.
 */
export function buildQuestionFormAnswers(
  questions: readonly QuestionFormItem[],
  selectedByIdx: Readonly<Record<number, ReadonlySet<number>>>,
  customTextByIdx: Readonly<Record<number, string>>,
): Record<string, string> {
  const answers: Record<string, string> = {};
  const assign = (q: QuestionFormItem, value: string) => {
    answers[q.header] = value;
    answers[q.question] = value;
  };

  for (let idx = 0; idx < questions.length; idx += 1) {
    const q = questions[idx];
    if (!q) {
      continue;
    }
    const chosen = selectedByIdx[idx];
    const custom = customTextByIdx[idx]?.trim() ?? "";
    // Preserve Set insertion order to match Paseo's native `buildQuestionFormAnswers`!
    const labels: string[] = [];
    if (chosen) {
      for (const optIdx of chosen) {
        const opt = q.options[optIdx];
        if (opt) {
          labels.push(opt.label);
        }
      }
    }

    if (questionShowsTextInput(q)) {
      if (custom.length > 0) {
        assign(q, q.multiSelect ? [...labels, custom].join(", ") : custom);
        continue;
      }
      if (q.allowEmpty && q.options.length === 0) {
        assign(q, "");
        continue;
      }
    }
    if (labels.length > 0) {
      assign(q, labels.join(", "));
    }
  }

  return answers;
}
