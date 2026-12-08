import {
  coerceNumber,
  evaluateFormula,
  evaluateNumberFormula,
  evaluateTextOrFormula,
  type FormulaEvalContext,
} from "./formula";
import { computeResetAt } from "./reset";
import type { BalanceRule, UsageStrategy, WindowRule } from "./schema";

export type UsageTone = "default" | "ok" | "warning" | "danger";

export interface EvaluatedUsageWindow {
  id: string;
  label: string;
  shortLabel?: string;
  summary?: boolean;
  usedPct?: number | null;
  remainingPct?: number | null;
  resetsAt?: string | null;
  durationSeconds?: number;
  tone?: UsageTone;
}

export interface EvaluatedUsageBalance {
  id: string;
  label: string;
  used?: number | null;
  remaining?: number | null;
  limit?: number | null;
  unit: BalanceRule["unit"];
  resetsAt?: string | null;
  tone?: UsageTone;
}

export interface EvaluatedUsageDetail {
  id: string;
  label: string;
  value: string;
  tone?: UsageTone;
}

export interface EvaluatedAvailableReport {
  status: "available";
  planLabel?: string;
  observedAt?: string;
  windows: EvaluatedUsageWindow[];
  balances?: EvaluatedUsageBalance[];
  details?: EvaluatedUsageDetail[];
}

export interface StrategyEvaluationResult {
  report: EvaluatedAvailableReport;
  accountLabel: string | null;
  diagnostics: string[];
}

export function deriveToneFromUsedPct(usedPct: number | null | undefined): UsageTone {
  if (typeof usedPct !== "number" || !Number.isFinite(usedPct)) return "default";
  if (usedPct > 90) return "danger";
  if (usedPct >= 70) return "warning";
  return "ok";
}

export function deriveBalanceTone(
  used: number | null | undefined,
  remaining: number | null | undefined,
  limit: number | null | undefined,
): UsageTone {
  if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) {
    const resolvedUsed =
      typeof used === "number" && Number.isFinite(used)
        ? used
        : typeof remaining === "number" && Number.isFinite(remaining)
          ? limit - remaining
          : null;
    if (resolvedUsed !== null) {
      return deriveToneFromUsedPct((resolvedUsed / limit) * 100);
    }
  }
  if (typeof remaining === "number" && Number.isFinite(remaining)) {
    return remaining <= 0 ? "danger" : "ok";
  }
  return "default";
}

function clampPct(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(Math.min(100, Math.max(0, value)) * 100) / 100;
}

function evaluateWindowPct(rule: WindowRule, ctx: FormulaEvalContext, diagnostics: string[]): number | null {
  try {
    switch (rule.mode) {
      case "used_limit": {
        const used = evaluateNumberFormula(rule.usedFormula, ctx);
        const limit = evaluateNumberFormula(rule.limitFormula, ctx);
        if (used === null || limit === null) {
          diagnostics.push(`窗口「${rule.label}」未计算出有效的已用量或总额度`);
          return null;
        }
        if (limit <= 0) {
          diagnostics.push(`窗口「${rule.label}」总额度 <= 0，无法计算百分比`);
          return null;
        }
        return clampPct((used / limit) * 100);
      }
      case "remaining_limit": {
        const remaining = evaluateNumberFormula(rule.remainingFormula, ctx);
        const limit = evaluateNumberFormula(rule.limitFormula, ctx);
        if (remaining === null || limit === null) {
          diagnostics.push(`窗口「${rule.label}」未计算出有效的剩余量或总额度`);
          return null;
        }
        if (limit <= 0) {
          diagnostics.push(`窗口「${rule.label}」总额度 <= 0，无法计算百分比`);
          return null;
        }
        return clampPct(((limit - remaining) / limit) * 100);
      }
      case "direct_pct": {
        const raw = evaluateNumberFormula(rule.pctFormula, ctx);
        if (raw === null) {
          diagnostics.push(`窗口「${rule.label}」百分比公式返回空值`);
          return null;
        }
        if (rule.pctScale === "0_1") return clampPct(raw * 100);
        if (rule.pctScale === "auto" && raw > 0 && raw <= 1) return clampPct(raw * 100);
        return clampPct(raw);
      }
      case "formula": {
        const raw = evaluateNumberFormula(rule.pctFormula, ctx);
        if (raw === null) {
          diagnostics.push(`窗口「${rule.label}」自定义公式返回空值`);
          return null;
        }
        return clampPct(raw);
      }
    }
  } catch (error) {
    diagnostics.push(
      `窗口「${rule.label}」公式执行失败：${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

export function evaluateStrategyReport(
  strategy: Pick<UsageStrategy, "planLabel" | "accountLabel" | "windows" | "balances" | "details">,
  ctx: FormulaEvalContext,
): StrategyEvaluationResult {
  const nowMs = ctx.nowMs ?? Date.now();
  const evalCtx: FormulaEvalContext = { ...ctx, nowMs };
  const diagnostics: string[] = [];

  let planLabel: string | undefined;
  try {
    const resolved = evaluateTextOrFormula(strategy.planLabel, evalCtx);
    if (resolved) planLabel = resolved;
  } catch (error) {
    diagnostics.push(
      `套餐徽标计算失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let accountLabel: string | null = null;
  try {
    accountLabel = evaluateTextOrFormula(strategy.accountLabel, evalCtx);
  } catch (error) {
    diagnostics.push(
      `账号标签计算失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const windows: EvaluatedUsageWindow[] = [];
  for (const rule of strategy.windows) {
    const usedPct = evaluateWindowPct(rule, evalCtx, diagnostics);
    const reset = computeResetAt(rule.reset, evalCtx, nowMs);
    if (reset.error) {
      diagnostics.push(`窗口「${rule.label}」重置计算失败：${reset.error}`);
    }
    const durationSeconds = rule.durationSeconds ?? reset.durationSeconds;
    const item: EvaluatedUsageWindow = {
      id: rule.id,
      label: rule.label,
      usedPct,
      remainingPct: usedPct === null ? null : Math.round(Math.max(0, 100 - usedPct) * 100) / 100,
      resetsAt: reset.resetsAt,
      tone: deriveToneFromUsedPct(usedPct),
    };
    if (rule.shortLabel.trim()) item.shortLabel = rule.shortLabel.trim();
    if (rule.summary) item.summary = true;
    if (durationSeconds !== undefined && durationSeconds > 0) {
      item.durationSeconds = durationSeconds;
    }
    windows.push(item);
  }

  const balances: EvaluatedUsageBalance[] = [];
  for (const rule of strategy.balances) {
    let used: number | null = null;
    let remaining: number | null = null;
    let limit: number | null = null;
    try {
      if (rule.usedFormula.trim()) used = evaluateNumberFormula(rule.usedFormula, evalCtx);
      if (rule.remainingFormula.trim()) {
        remaining = evaluateNumberFormula(rule.remainingFormula, evalCtx);
      }
      if (rule.limitFormula.trim()) limit = evaluateNumberFormula(rule.limitFormula, evalCtx);
    } catch (error) {
      diagnostics.push(
        `余额「${rule.label}」公式执行失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const reset = computeResetAt(rule.reset, evalCtx, nowMs);
    if (reset.error) {
      diagnostics.push(`余额「${rule.label}」重置计算失败：${reset.error}`);
    }
    const item: EvaluatedUsageBalance = {
      id: rule.id,
      label: rule.label,
      unit: rule.unit,
      used,
      remaining,
      limit,
      resetsAt: reset.resetsAt,
      tone: deriveBalanceTone(used, remaining, limit),
    };
    balances.push(item);
  }

  const details: EvaluatedUsageDetail[] = [];
  for (const rule of strategy.details) {
    try {
      const value = evaluateFormula(rule.valueFormula, evalCtx);
      if (value !== null && value !== undefined && String(value).trim() !== "") {
        const numeric = coerceNumber(value);
        const formatted =
          typeof value === "number" && numeric !== null && !Number.isInteger(numeric)
            ? String(Math.round(numeric * 10000) / 10000)
            : String(value);
        details.push({
          id: rule.id,
          label: rule.label,
          value: formatted,
        });
      }
    } catch (error) {
      diagnostics.push(
        `明细「${rule.label}」公式执行失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const report: EvaluatedAvailableReport = {
    status: "available",
    windows,
    ...(planLabel ? { planLabel } : {}),
    ...(balances.length > 0 ? { balances } : {}),
    ...(details.length > 0 ? { details } : {}),
  };

  return { report, accountLabel, diagnostics };
}
