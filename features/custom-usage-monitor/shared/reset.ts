import { coerceNumber, evaluateFormula, type FormulaEvalContext } from "./formula";
import type { ResetRule } from "./schema";

export interface ResetComputation {
  resetsAt: string | null;
  durationSeconds?: number;
  error?: string;
}

export const COMMON_TIMEZONES = [
  { value: "UTC", label: "UTC（协调世界时）" },
  { value: "Asia/Shanghai", label: "Asia/Shanghai（北京时间 UTC+8）" },
  { value: "local", label: "宿主本地时区" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles（太平洋时间）" },
  { value: "America/New_York", label: "America/New_York（美东时间）" },
  { value: "Asia/Tokyo", label: "Asia/Tokyo（东京时间 UTC+9）" },
  { value: "Europe/London", label: "Europe/London（伦敦时间）" },
] as const;

export const WEEKDAY_OPTIONS = [
  { value: 1, label: "周一" },
  { value: 2, label: "周二" },
  { value: 3, label: "周三" },
  { value: 4, label: "周四" },
  { value: 5, label: "周五" },
  { value: 6, label: "周六" },
  { value: 0, label: "周日" },
] as const;

interface WallParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
  weekday: number; // 0=Sun..6=Sat
}

function parseTimeHHmm(time: string): { hour: number; minute: number } {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time.trim());
  if (!match) return { hour: 0, minute: 0 };
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function parseFixedOffsetMinutes(timezone: string): number | null {
  const trimmed = timezone.trim().toUpperCase();
  if (trimmed === "UTC" || trimmed === "GMT" || trimmed === "Z") return 0;
  const match = /^(?:UTC|GMT)?([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(trimmed);
  if (!match) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const hours = Number(match[2]);
  const minutes = match[3] ? Number(match[3]) : 0;
  if (hours > 14 || minutes > 59) return null;
  return sign * (hours * 60 + minutes);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function getWallParts(ms: number, timezone: string): WallParts {
  if (timezone === "local") {
    const d = new Date(ms);
    return {
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
      second: d.getSeconds(),
      weekday: d.getDay(),
    };
  }
  const fixedOffset = parseFixedOffsetMinutes(timezone);
  if (fixedOffset !== null) {
    const shifted = new Date(ms + fixedOffset * 60_000);
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      second: shifted.getUTCSeconds(),
      weekday: shifted.getUTCDay(),
    };
  }
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(new Date(ms));
  const map = new Map(parts.map((part) => [part.type, part.value]));
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const hourRaw = Number(map.get("hour") ?? 0);
  return {
    year: Number(map.get("year") ?? 1970),
    month: Number(map.get("month") ?? 1),
    day: Number(map.get("day") ?? 1),
    hour: hourRaw === 24 ? 0 : hourRaw,
    minute: Number(map.get("minute") ?? 0),
    second: Number(map.get("second") ?? 0),
    weekday: weekdayMap[map.get("weekday") ?? "Sun"] ?? 0,
  };
}

function zonedWallToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): number {
  if (timezone === "local") {
    return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
  }
  const fixedOffset = parseFixedOffsetMinutes(timezone);
  if (fixedOffset !== null) {
    return Date.UTC(year, month - 1, day, hour, minute, 0, 0) - fixedOffset * 60_000;
  }
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let candidate = targetAsUtc;
  for (let pass = 0; pass < 2; pass += 1) {
    const actual = getWallParts(candidate, timezone);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0,
    );
    const delta = actualAsUtc - targetAsUtc;
    if (delta === 0) break;
    candidate -= delta;
  }
  return candidate;
}

function addDaysWall(year: number, month: number, day: number, deltaDays: number): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function parseTimestampValue(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    // Heuristic: < 1e11 is seconds, >= 1e11 is ms.
    return raw < 1e11 ? raw * 1000 : raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 1e11 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toIsoSafe(ms: number): string | null {
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function computeResetAt(
  rule: ResetRule,
  ctx: FormulaEvalContext,
  nowMs = ctx.nowMs ?? Date.now(),
): ResetComputation {
  try {
    switch (rule.mode) {
      case "none":
        return { resetsAt: null };

      case "field_iso": {
        if (!rule.formula.trim()) return { resetsAt: null };
        const value = evaluateFormula(rule.formula, { ...ctx, nowMs });
        if (typeof value !== "string" || !value.trim()) return { resetsAt: null };
        const parsed = Date.parse(value.trim());
        if (!Number.isFinite(parsed)) {
          return { resetsAt: null, error: `无法解析 ISO 时间「${value}」` };
        }
        return { resetsAt: toIsoSafe(parsed) };
      }

      case "field_unix_s": {
        if (!rule.formula.trim()) return { resetsAt: null };
        const seconds = coerceNumber(evaluateFormula(rule.formula, { ...ctx, nowMs }));
        if (seconds === null || seconds <= 0) return { resetsAt: null };
        return { resetsAt: toIsoSafe(seconds * 1000) };
      }

      case "field_unix_ms": {
        if (!rule.formula.trim()) return { resetsAt: null };
        const ms = coerceNumber(evaluateFormula(rule.formula, { ...ctx, nowMs }));
        if (ms === null || ms <= 0) return { resetsAt: null };
        return { resetsAt: toIsoSafe(ms) };
      }

      case "field_relative_s": {
        if (!rule.formula.trim()) return { resetsAt: null };
        const seconds = coerceNumber(evaluateFormula(rule.formula, { ...ctx, nowMs }));
        if (seconds === null || seconds < 0) return { resetsAt: null };
        return { resetsAt: toIsoSafe(nowMs + seconds * 1000) };
      }

      case "formula": {
        if (!rule.formula.trim()) return { resetsAt: null };
        const value = evaluateFormula(rule.formula, { ...ctx, nowMs });
        const ms = parseTimestampValue(value);
        if (ms === null) return { resetsAt: null };
        return { resetsAt: toIsoSafe(ms) };
      }

      case "daily": {
        const { hour, minute } = parseTimeHHmm(rule.time);
        const nowParts = getWallParts(nowMs, rule.timezone);
        let targetMs = zonedWallToUtcMs(
          nowParts.year,
          nowParts.month,
          nowParts.day,
          hour,
          minute,
          rule.timezone,
        );
        if (targetMs <= nowMs) {
          const next = addDaysWall(nowParts.year, nowParts.month, nowParts.day, 1);
          targetMs = zonedWallToUtcMs(next.year, next.month, next.day, hour, minute, rule.timezone);
        }
        return { resetsAt: toIsoSafe(targetMs), durationSeconds: 86_400 };
      }

      case "weekly": {
        const { hour, minute } = parseTimeHHmm(rule.time);
        const nowParts = getWallParts(nowMs, rule.timezone);
        let deltaDays = (rule.weekday - nowParts.weekday + 7) % 7;
        let date = addDaysWall(nowParts.year, nowParts.month, nowParts.day, deltaDays);
        let targetMs = zonedWallToUtcMs(date.year, date.month, date.day, hour, minute, rule.timezone);
        if (targetMs <= nowMs) {
          deltaDays += 7;
          date = addDaysWall(nowParts.year, nowParts.month, nowParts.day, deltaDays);
          targetMs = zonedWallToUtcMs(date.year, date.month, date.day, hour, minute, rule.timezone);
        }
        return { resetsAt: toIsoSafe(targetMs), durationSeconds: 604_800 };
      }

      case "monthly": {
        const { hour, minute } = parseTimeHHmm(rule.time);
        const nowParts = getWallParts(nowMs, rule.timezone);
        const currentDay = Math.min(rule.dayOfMonth, daysInMonth(nowParts.year, nowParts.month));
        let targetMs = zonedWallToUtcMs(
          nowParts.year,
          nowParts.month,
          currentDay,
          hour,
          minute,
          rule.timezone,
        );
        let prevYear = nowParts.year;
        let prevMonth = nowParts.month - 1;
        if (prevMonth === 0) {
          prevMonth = 12;
          prevYear -= 1;
        }
        let prevMs = zonedWallToUtcMs(
          prevYear,
          prevMonth,
          Math.min(rule.dayOfMonth, daysInMonth(prevYear, prevMonth)),
          hour,
          minute,
          rule.timezone,
        );

        if (targetMs <= nowMs) {
          prevMs = targetMs;
          let nextYear = nowParts.year;
          let nextMonth = nowParts.month + 1;
          if (nextMonth === 13) {
            nextMonth = 1;
            nextYear += 1;
          }
          const nextDay = Math.min(rule.dayOfMonth, daysInMonth(nextYear, nextMonth));
          targetMs = zonedWallToUtcMs(nextYear, nextMonth, nextDay, hour, minute, rule.timezone);
        }
        const durationSeconds = Math.max(86_400, Math.round((targetMs - prevMs) / 1000));
        return { resetsAt: toIsoSafe(targetMs), durationSeconds };
      }

      case "rolling": {
        const periodMs = Math.max(60_000, rule.intervalMinutes * 60_000);
        const durationSeconds = Math.round(periodMs / 1000);
        if (rule.formula.trim()) {
          const rawAnchor = evaluateFormula(rule.formula, { ...ctx, nowMs });
          const anchorMs = parseTimestampValue(rawAnchor);
          if (anchorMs !== null) {
            const elapsed = nowMs - anchorMs;
            const cycles = elapsed >= 0 ? Math.floor(elapsed / periodMs) + 1 : 0;
            const nextMs = anchorMs + cycles * periodMs;
            return { resetsAt: toIsoSafe(nextMs), durationSeconds };
          }
        }
        const fixedOffset = parseFixedOffsetMinutes(rule.timezone) ?? 0;
        const offsetMs = fixedOffset * 60_000;
        const shifted = nowMs + offsetMs;
        const nextShifted = (Math.floor(shifted / periodMs) + 1) * periodMs;
        return { resetsAt: toIsoSafe(nextShifted - offsetMs), durationSeconds };
      }
    }
  } catch (error) {
    return {
      resetsAt: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function describeResetRule(rule: ResetRule): string {
  switch (rule.mode) {
    case "none":
      return "不自动重置";
    case "field_iso":
      return `从字段解析 ISO 时间（${rule.formula || "未配置"}）`;
    case "field_unix_s":
      return `从字段解析 Unix 秒时间戳（${rule.formula || "未配置"}）`;
    case "field_unix_ms":
      return `从字段解析 Unix 毫秒时间戳（${rule.formula || "未配置"}）`;
    case "field_relative_s":
      return `从字段解析剩余秒数（${rule.formula || "未配置"}）`;
    case "daily":
      return `每日 ${rule.time}（${rule.timezone}）`;
    case "weekly": {
      const weekday = WEEKDAY_OPTIONS.find((item) => item.value === rule.weekday)?.label ?? "周一";
      return `每${weekday} ${rule.time}（${rule.timezone}）`;
    }
    case "monthly":
      return `每月 ${rule.dayOfMonth} 日 ${rule.time}（${rule.timezone}）`;
    case "rolling": {
      const hours = rule.intervalMinutes / 60;
      const cycleText =
        rule.intervalMinutes % 1440 === 0
          ? `${rule.intervalMinutes / 1440} 天`
          : rule.intervalMinutes % 60 === 0
            ? `${hours} 小时`
            : `${rule.intervalMinutes} 分钟`;
      return `每 ${cycleText} 滚动窗口`;
    }
    case "formula":
      return `自定义重置公式（${rule.formula || "未配置"}）`;
  }
}
