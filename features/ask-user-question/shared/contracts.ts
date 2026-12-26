import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { antigravityQuestionInputSchema, MAX_ANTIGRAVITY_QUESTIONS } from "./antigravity";
import { questionnaireSchema } from "./questionnaire";

export const lookupSchema = z.object({
  callId: z.string().min(1).max(2048),
  summary: z.string().max(262144),
});

export const antigravityLookupSchema = z.object({
  callId: z.string().min(1).max(2048),
  antigravityQuestions: z.array(antigravityQuestionInputSchema).min(1).max(MAX_ANTIGRAVITY_QUESTIONS),
});
export type AntigravityLookup = z.infer<typeof antigravityLookupSchema>;

export const timelineSchema = z.union([questionnaireSchema, lookupSchema, antigravityLookupSchema]);
export type TimelineData = z.infer<typeof timelineSchema>;

export const recoverQuestionnaire = defineRpc({
  name: "zeonest.ask-user-question.recover",
  input: lookupSchema.extend({ agentId: z.string().min(1).max(2048) }),
  output: questionnaireSchema.nullable(),
});

export const recoverAntigravityQuestionnaire = defineRpc({
  name: "zeonest.ask-user-question.recover-antigravity",
  input: antigravityLookupSchema.extend({ agentId: z.string().min(1).max(2048) }),
  output: questionnaireSchema.nullable(),
});
