import { toolCall, type ToolCall } from "./questionnaire";

export interface RawAntigravityQuestion {
  question: string;
  options: string[];
  is_multi_select?: boolean;
}

export const antigravityQuestions: RawAntigravityQuestion[] = [
  {
    question: "Q1. 希望采用哪种答案恢复策略？",
    is_multi_select: false,
    options: [
      "(Recommended) 混合双轨：直解优先 + 展开按需只读恢复",
      "纯客户端零读盘：仅展示题目与候选选项",
      "仅直解已有输出",
    ],
  },
  {
    question: "Q2. 本次需要覆盖哪些验收项？",
    is_multi_select: true,
    options: [
      "(Recommended) 宽屏与窄屏布局",
      "深浅色主题, 含高对比度",
      "配置页保存与冲突",
    ],
  },
  {
    question: "Q3. 还有其他补充要求吗？",
    options: [
      "(Recommended) 保持默认即可",
      "需要额外配置项",
    ],
  },
];

export const antigravityOutputText = [
  "Created At: 2026-12-26T17:30:59+08:00",
  "Completed At: 2026-12-26T17:33:32+08:00",
  "Duration: 2m33s",
  "A1: (Recommended) 混合双轨：直解优先 + 展开按需只读恢复",
  "A2: (Recommended) 宽屏与窄屏布局, 深浅色主题, 含高对比度, 顺便核对长文本换行",
  "A3: 需要新增 Antigravity 数据目录覆写",
].join("\n");

export function antigravityToolCall(
  input: unknown = { questions: antigravityQuestions },
  output: unknown = null,
  overrides: Partial<ToolCall> = {},
): ToolCall {
  return toolCall({
    callId: "call_agy_question_1",
    name: "ask_question",
    detail: { type: "unknown", input, output },
    ...overrides,
  });
}
