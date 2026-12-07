import { z } from "zod";
import type { PillStyle, ProviderScope } from "./settings";

export const MAX_STEPS = 64;
export const STEPS_TIMELINE_KIND = "agy-steps-update";

export const stepStatusSchema = z.enum(["pending", "in_progress", "done", "skipped", "failed"]);
export type StepStatus = z.infer<typeof stepStatusSchema>;

export const stepItemSchema = z.object({
  title: z.string().min(1),
  status: stepStatusSchema,
});
export type StepItem = z.infer<typeof stepItemSchema>;

export const stepsTimelineDataSchema = z.object({
  callId: z.string(),
  toolStatus: z.enum(["running", "completed"]),
  steps: z.array(stepItemSchema),
});
export type StepsTimelineData = z.infer<typeof stepsTimelineDataSchema>;

export interface ExtractedStepsUpdate {
  callId: string;
  toolStatus: "running" | "completed";
  steps: StepItem[];
}

export interface StepsSummary {
  total: number;
  done: number;
  inProgress: number;
  pending: number;
  skipped: number;
  failed: number;
  finished: number;
  percent: number;
  activeSteps: StepItem[];
  firstActive: StepItem | null;
  isAllFinished: boolean;
  hasFailure: boolean;
}

export interface PillPresentation {
  label: string;
  title: string;
  icon: "ListTodo" | "SquareCheck" | "TriangleAlert";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function matchesProvider(provider: string | null | undefined, scope: ProviderScope): boolean {
  if (scope === "all") return true;
  if (typeof provider !== "string") return false;
  const normalized = provider.trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === "antigravity" || normalized === "agy") return true;
  return (
    normalized.startsWith("antigravity-") ||
    normalized.startsWith("antigravity_") ||
    normalized.startsWith("antigravity/") ||
    normalized.startsWith("agy-") ||
    normalized.startsWith("agy_") ||
    normalized.startsWith("agy/")
  );
}

export function isStepToolName(name: string): boolean {
  const trimmed = name.trim().toLowerCase();
  if (!trimmed) return false;
  const segments = trimmed.split(/[:/.]|__/).filter((part) => part.length > 0);
  const leaf = (segments[segments.length - 1] ?? trimmed).replace(/[-\s]+/g, "_");
  return leaf === "update_steps" || leaf === "steps";
}

export function parseStepStatus(raw: unknown): StepStatus | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase().replace(/[-\s]+/g, "_");
  switch (normalized) {
    case "pending":
      return "pending";
    case "in_progress":
    case "running":
      return "in_progress";
    case "done":
    case "completed":
      return "done";
    case "skipped":
      return "skipped";
    case "failed":
    case "error":
      return "failed";
    default:
      return null;
  }
}

function normalizeStepTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.replace(/\s+/g, " ").trim();
  return normalized.length > 0 ? normalized : null;
}

export function parseStepsPayload(input: unknown): StepItem[] | null {
  let candidate: unknown = input;
  if (typeof candidate === "string") {
    const trimmed = candidate.trim();
    if (!trimmed.startsWith("{")) return null;
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!isRecord(candidate)) return null;
  if (!Array.isArray(candidate.steps)) return null;
  if (candidate.steps.length === 0) return [];
  if (candidate.steps.length > MAX_STEPS) return null;

  const parsed: StepItem[] = [];
  for (const entry of candidate.steps) {
    if (!isRecord(entry)) return null;
    const title = normalizeStepTitle(entry.title);
    const status = parseStepStatus(entry.status);
    if (!title || !status) return null;
    parsed.push({ title, status });
  }
  return parsed;
}

export function extractStepsFromToolCall(item: unknown): ExtractedStepsUpdate | null {
  if (!isRecord(item)) return null;
  if (item.type !== "tool_call") return null;
  if (typeof item.name !== "string" || !isStepToolName(item.name)) return null;
  const status = item.status;
  if (status !== "running" && status !== "completed") return null;

  const detail = item.detail;
  if (!isRecord(detail) || detail.type !== "unknown") return null;

  const steps = parseStepsPayload(detail.input);
  if (steps === null) return null;
  if (status === "running" && steps.length === 0) return null;

  const callId = typeof item.callId === "string" ? item.callId : "";
  return { callId, toolStatus: status, steps };
}

export function summarizeSteps(steps: readonly StepItem[]): StepsSummary {
  let done = 0;
  let inProgress = 0;
  let pending = 0;
  let skipped = 0;
  let failed = 0;
  const activeSteps: StepItem[] = [];

  for (const step of steps) {
    switch (step.status) {
      case "done":
        done++;
        break;
      case "in_progress":
        inProgress++;
        activeSteps.push(step);
        break;
      case "pending":
        pending++;
        break;
      case "skipped":
        skipped++;
        break;
      case "failed":
        failed++;
        break;
    }
  }

  const total = steps.length;
  const finished = done + skipped;
  const percent = total > 0 ? Math.round((finished / total) * 100) : 0;
  const isAllFinished = total > 0 && pending === 0 && inProgress === 0 && failed === 0;
  const hasFailure = failed > 0;

  return {
    total,
    done,
    inProgress,
    pending,
    skipped,
    failed,
    finished,
    percent,
    activeSteps,
    firstActive: activeSteps[0] ?? null,
    isAllFinished,
    hasFailure,
  };
}

export function truncateStepTitle(title: string, maxChars: number): string {
  const chars = Array.from(title);
  if (chars.length <= maxChars) return title;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("")}…`;
}

export function formatPillPresentation(
  steps: readonly StepItem[],
  style: PillStyle,
  hasSyncError = false,
): PillPresentation {
  const summary = summarizeSteps(steps);
  const progress = `${summary.done}/${summary.total}`;

  if (hasSyncError) {
    return {
      icon: "TriangleAlert",
      label: `任务 ${progress} · 异常`,
      title: `任务列表 · ${progress} · 同步异常`,
    };
  }

  if (summary.hasFailure) {
    return {
      icon: "TriangleAlert",
      label: `任务 ${progress} · ${summary.failed} 失败`,
      title: `任务列表 · ${progress} · ${summary.failed} 失败`,
    };
  }

  if (summary.isAllFinished) {
    return {
      icon: "SquareCheck",
      label: style === "compact" ? `任务 ${progress}` : `任务 ${progress} · 已完成`,
      title: `任务列表 · ${progress} 已完成`,
    };
  }

  if (style === "progress-and-current" && summary.firstActive) {
    const suffix =
      summary.activeSteps.length > 1
        ? `${truncateStepTitle(summary.firstActive.title, 18)} 等 ${summary.activeSteps.length} 项`
        : truncateStepTitle(summary.firstActive.title, 22);
    return {
      icon: "ListTodo",
      label: `任务 ${progress} · ${suffix}`,
      title: `任务列表 · ${progress}`,
    };
  }

  return {
    icon: "ListTodo",
    label: `任务 ${progress}`,
    title: `任务列表 · ${progress}`,
  };
}

export function formatStepsSummaryLine(steps: readonly StepItem[]): string {
  if (steps.length === 0) return "已清空步骤清单";
  const summary = summarizeSteps(steps);
  const parts: string[] = [`${summary.done}/${summary.total} 已完成`];
  if (summary.hasFailure) {
    parts.push(`${summary.failed} 失败`);
  } else if (summary.isAllFinished) {
    parts.push(summary.skipped > 0 ? `已结束（跳过 ${summary.skipped}）` : "全部完成");
  } else if (summary.firstActive) {
    parts.push(
      summary.activeSteps.length > 1
        ? `进行中：${summary.firstActive.title} 等 ${summary.activeSteps.length} 项`
        : `进行中：${summary.firstActive.title}`,
    );
  }
  return parts.join(" · ");
}

export function formatStepsMarkdown(steps: readonly StepItem[]): string {
  return steps
    .map((step) => {
      switch (step.status) {
        case "done":
          return `- [x] ${step.title}`;
        case "in_progress":
          return `- [-] ${step.title}（进行中）`;
        case "pending":
          return `- [ ] ${step.title}`;
        case "skipped":
          return `- [~] ${step.title}（已跳过）`;
        case "failed":
          return `- [!] ${step.title}（失败）`;
      }
    })
    .join("\n");
}

export function stepStatusLabel(status: StepStatus): string {
  switch (status) {
    case "done":
      return "已完成";
    case "in_progress":
      return "进行中";
    case "pending":
      return "待处理";
    case "skipped":
      return "已跳过";
    case "failed":
      return "失败";
  }
}

export function stepsEqual(left: readonly StepItem[], right: readonly StepItem[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i]!.title !== right[i]!.title || left[i]!.status !== right[i]!.status) return false;
  }
  return true;
}
