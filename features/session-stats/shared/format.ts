import type {
  AgentStatsSnapshot,
  CacheDropReason,
  CheckKind,
  ContextCategoryId,
  HealthTone,
  PrecisionSource,
  TimelineAxisId,
} from "./contracts";
import type { InsightCategoryId, InstantWindowSeconds, Preferences } from "./settings";

export const CATEGORY_META: Record<InsightCategoryId, { label: string; shortLabel: string; icon: string }> = {
  speed: { label: "速度与耗时", shortLabel: "速度耗时", icon: "Zap" },
  context: { label: "上下文与记忆", shortLabel: "上下文", icon: "Layers" },
  usage: { label: "用量与缓存", shortLabel: "用量缓存", icon: "Coins" },
  tools: { label: "工具与执行", shortLabel: "工具执行", icon: "Wrench" },
};

export const TIMELINE_AXIS_META: Record<TimelineAxisId, { label: string; shortLabel: string; icon: string }> = {
  thinking: { label: "思考与回复", shortLabel: "思考", icon: "Brain" },
  read: { label: "读文件", shortLabel: "读文件", icon: "FileText" },
  write: { label: "写改文件", shortLabel: "写文件", icon: "FilePen" },
  search: { label: "搜索检索", shortLabel: "搜索", icon: "Search" },
  shell: { label: "命令执行", shortLabel: "命令", icon: "SquareTerminal" },
  web: { label: "联网请求", shortLabel: "联网", icon: "Globe" },
  agent: { label: "子 Agent 与规划", shortLabel: "子任务", icon: "Bot" },
  system: { label: "等待与系统", shortLabel: "系统", icon: "ShieldAlert" },
  other: { label: "其他工具", shortLabel: "其他", icon: "Puzzle" },
};

export const CONTEXT_CATEGORY_META: Record<ContextCategoryId, { label: string; shortLabel: string; icon: string }> = {
  baseline: { label: "系统与工具基座", shortLabel: "系统基座", icon: "Cpu" },
  user: { label: "用户消息与附件", shortLabel: "用户输入", icon: "User" },
  tool_output: { label: "工具返回结果", shortLabel: "工具结果", icon: "Terminal" },
  tool_input: { label: "工具调用参数", shortLabel: "工具参数", icon: "Code" },
  assistant: { label: "助手回复", shortLabel: "助手回复", icon: "MessageSquare" },
  reasoning: { label: "思考推理", shortLabel: "思考推理", icon: "Brain" },
  injected: { label: "注入与结构事件", shortLabel: "技能与事件", icon: "Sparkles" },
};

export const CHECK_KIND_LABELS: Record<CheckKind, string> = {
  test: "测试",
  typecheck: "类型检查",
  lint: "Lint",
  build: "构建",
};

export const CACHE_DROP_REASON_LABELS: Record<CacheDropReason, string> = {
  compaction: "上下文压缩重置",
  context_edit: "上下文编辑裁剪",
  model_switch: "切换模型/供应方",
  system_changed: "系统提示词变更",
  tools_changed: "工具 Schema 变更",
  ttl_or_eviction: "缓存 TTL 过期",
  prefix_mutated: "历史前缀变更",
  unknown: "缓存淘汰或未知原因",
};

export const BASELINE_SECTION_LABELS: Record<string, string> = {
  preamble: "基础引导词",
  tools: "工具使用指引",
  rules: "行为规则",
  docs: "文档说明",
  project_context: "项目上下文",
  skills: "技能目录",
  cwd: "工作目录环境",
  model: "模型上下文",
  paseo_tools: "Paseo 工具指令",
  paseo_system_prompt: "Paseo 系统指令",
  mcp_servers: "MCP 服务器",
  codemode: "代码模式",
  agent_browser: "浏览器工具指引",
};

export function formatBaselineSectionLabel(id: string): string {
  return BASELINE_SECTION_LABELS[id] ?? id;
}

export function pickLiveTps(snapshot: AgentStatsSnapshot, windowSeconds: InstantWindowSeconds): number | null {
  if (windowSeconds === 1) return snapshot.speed.liveTpsByWindow.w1;
  if (windowSeconds === 5) return snapshot.speed.liveTpsByWindow.w5;
  return snapshot.speed.liveTpsByWindow.w3;
}

export function formatSpeed(value: number | null, source: PrecisionSource | null = "estimated", compact = false): string {
  if (value === null || !Number.isFinite(value)) return "未采集";
  const prefix = source === "exact" ? "" : "≈ ";
  const formatted = value >= 100 ? Math.round(value).toString() : value.toFixed(1);
  return compact ? `${formatted} t/s` : `${prefix}${formatted} tok/s`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "未采集";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = Math.round(seconds % 60);
  if (minutes < 60) return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

export function formatShortDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = Math.round(seconds % 60);
  return remSeconds > 0 ? `${minutes}m${remSeconds}s` : `${minutes}m`;
}

export function formatTokens(count: number | null): string {
  if (count === null || !Number.isFinite(count)) return "未采集";
  const abs = Math.abs(count);
  const sign = count < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}${(abs / 1000).toFixed(1)}K`;
  if (abs >= 1_000) return `${sign}${(abs / 1000).toFixed(2)}K`;
  return `${sign}${Math.round(abs).toLocaleString("en-US")}`;
}

export function formatSignedTokens(delta: number | null): string {
  if (delta === null || !Number.isFinite(delta)) return "—";
  if (Math.round(delta) === 0) return "±0";
  const prefix = delta > 0 ? "+" : "";
  return `${prefix}${formatTokens(delta)}`;
}

export function formatPercent(value: number | null, digits = 0): string {
  if (value === null || !Number.isFinite(value)) return "未采集";
  return `${value.toFixed(digits)}%`;
}

export function formatSignedPercent(ratio: number | null): string | null {
  if (ratio === null || !Number.isFinite(ratio)) return null;
  const pct = Math.round(ratio * 100);
  if (pct === 0) return "0%";
  return pct > 0 ? `+${pct}%` : `${pct}%`;
}

export function formatRatio(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return "未采集";
  if (ratio >= 100) return `${Math.round(ratio)}:1`;
  return `${ratio.toFixed(1)}:1`;
}

export function formatCost(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd)) return "未采集";
  if (usd === 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatClockTime(timestampMs: number | null, withSeconds = false): string {
  if (timestampMs === null || !Number.isFinite(timestampMs) || timestampMs <= 0) return "—";
  const d = new Date(timestampMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (!withSeconds) return `${hh}:${mm}`;
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export const HEALTH_TONE_SEVERITY_RANK: Record<HealthTone, number> = {
  danger: 0,
  warning: 1,
  default: 2,
  ok: 3,
};

/**
 * Stably sorts highlight/alert items by severity: `danger > warning > default > ok`.
 */
export function sortByHealthSeverity<T extends { tone: HealthTone }>(items: readonly T[]): T[] {
  return items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => HEALTH_TONE_SEVERITY_RANK[a.item.tone] - HEALTH_TONE_SEVERITY_RANK[b.item.tone] || a.idx - b.idx)
    .map((entry) => entry.item);
}

export function precisionLabel(source: PrecisionSource | null): string {
  if (source === "exact") return "精确";
  if (source === "calibrated") return "已校准";
  if (source === "estimated") return "估算";
  return "";
}

export type PillTone = HealthTone | "active";

export interface PillPresentation {
  icon: "Gauge" | "Zap" | "Wrench" | "ShieldAlert" | "AlertTriangle" | "Brain";
  /** Constant empty label keeps the native ComposerPill width fixed across every phase. */
  label: "";
  title: string;
  tone: PillTone;
}

export interface LiveFooterPresentation {
  icon: "Gauge" | "Zap" | "Wrench" | "ShieldAlert" | "Brain";
  tone: PillTone;
  phaseLabel: string;
  detail: string | null;
  primaryMetric: string;
  accessibilityLabel: string;
}

export function buildPillPresentation(
  snapshot: AgentStatsSnapshot | null,
  preferences: Preferences,
  localDeltaMs = 0,
): PillPresentation {
  if (!snapshot) {
    return { icon: "Gauge", label: "", title: "会话洞察 · 正在连接…", tone: "default" };
  }
  if (snapshot.status === "error" || snapshot.livePhase.kind === "error") {
    return {
      icon: "AlertTriangle",
      label: "",
      title: `会话洞察 · ${snapshot.warning || "连接或读取失败，点击重试"}`,
      tone: "danger",
    };
  }

  const liveTps = pickLiveTps(snapshot, preferences.instantWindowSeconds);
  const phase = snapshot.livePhase;
  const elapsedMs = phase.elapsedMs + Math.max(0, localDeltaMs);
  const liveSource: PrecisionSource = snapshot.calibration.samples > 0 ? "calibrated" : "estimated";

  if (phase.kind === "streaming" || phase.kind === "reasoning") {
    const kindText = phase.kind === "reasoning" ? "思考中" : "输出中";
    const icon = phase.kind === "reasoning" ? "Brain" : "Zap";
    if (liveTps !== null) {
      return {
        icon,
        label: "",
        title: `会话洞察 · ${kindText} ${formatSpeed(liveTps, liveSource)}（近 ${preferences.instantWindowSeconds}s）`,
        tone: "ok",
      };
    }
    return {
      icon,
      label: "",
      title: `会话洞察 · ${kindText}（${formatShortDuration(elapsedMs)}）`,
      tone: "active",
    };
  }

  if (phase.kind === "permission") {
    return {
      icon: "ShieldAlert",
      label: "",
      title: `会话洞察 · 等待权限确认（已等待 ${formatShortDuration(elapsedMs)}）`,
      tone: "warning",
    };
  }
  if (phase.kind === "tool") {
    const toolDetail = phase.detail ? `（${phase.detail}）` : "";
    return {
      icon: "Wrench",
      label: "",
      title: `会话洞察 · 工具执行中${toolDetail} · ${formatShortDuration(elapsedMs)}`,
      tone: "active",
    };
  }
  if (phase.kind === "prefill") {
    return {
      icon: "Gauge",
      label: "",
      title: `会话洞察 · 等待首字输出（${formatShortDuration(elapsedMs)}）`,
      tone: "active",
    };
  }
  if (phase.kind === "thinking") {
    return {
      icon: "Brain",
      label: "",
      title: `会话洞察 · 思考处理中（${formatShortDuration(elapsedMs)}）`,
      tone: "active",
    };
  }

  const summaryParts: string[] = ["会话洞察"];
  if (snapshot.status === "ready") {
    summaryParts.push(`${snapshot.counts.rounds} 轮 ${snapshot.counts.steps} 步`);
  }
  if (snapshot.context.percent !== null) {
    summaryParts.push(`上下文 ${Math.round(snapshot.context.percent)}%`);
  }
  if (snapshot.speed.averageTps !== null) {
    summaryParts.push(`均速 ${formatSpeed(snapshot.speed.averageTps, snapshot.speed.averageSource)}`);
  }

  let idleTone: PillTone = "default";
  if (snapshot.alerts.some((alert) => alert.tone === "danger")) idleTone = "danger";
  else if (snapshot.alerts.some((alert) => alert.tone === "warning")) idleTone = "warning";

  return {
    icon: "Gauge",
    label: "",
    title: summaryParts.join(" · "),
    tone: idleTone,
  };
}

export function buildLiveFooterPresentation(
  snapshot: AgentStatsSnapshot | null,
  preferences: Preferences,
  localDeltaMs = 0,
): LiveFooterPresentation | null {
  if (!preferences.showLiveFooter || !snapshot || snapshot.status !== "ready") return null;
  const phase = snapshot.livePhase;
  if (phase.kind === "idle" || phase.kind === "error") return null;

  const liveTps = pickLiveTps(snapshot, preferences.instantWindowSeconds);
  const elapsedMs = phase.elapsedMs + Math.max(0, localDeltaMs);
  const liveSource: PrecisionSource = snapshot.calibration.samples > 0 ? "calibrated" : "estimated";

  let icon: LiveFooterPresentation["icon"] = "Gauge";
  let tone: PillTone = "active";
  let phaseLabel = phase.label || "运行中";
  let detail: string | null = null;
  let primaryMetric = formatShortDuration(elapsedMs);

  if (phase.kind === "streaming" || phase.kind === "reasoning") {
    icon = phase.kind === "reasoning" ? "Brain" : "Zap";
    phaseLabel = phase.kind === "reasoning" ? "思考中" : "输出中";
    if (liveTps !== null) {
      tone = "ok";
      primaryMetric = formatSpeed(liveTps, liveSource, true);
    }
  } else if (phase.kind === "permission") {
    icon = "ShieldAlert";
    tone = "warning";
    phaseLabel = "等待授权";
    detail = phase.detail;
  } else if (phase.kind === "tool") {
    icon = "Wrench";
    tone = "active";
    phaseLabel = "执行工具";
    detail = phase.detail;
  } else if (phase.kind === "prefill") {
    icon = "Gauge";
    tone = "active";
    phaseLabel = "等待首字";
  } else if (phase.kind === "thinking") {
    icon = "Brain";
    tone = "active";
    phaseLabel = phase.label || "思考中";
  }

  const detailSuffix = detail ? `（${detail}）` : "";
  return {
    icon,
    tone,
    phaseLabel,
    detail,
    primaryMetric,
    accessibilityLabel: `会话洞察 · ${phaseLabel}${detailSuffix} · ${primaryMetric}`,
  };
}

export function buildPanelTabTitle(
  snapshot: AgentStatsSnapshot | null,
  windowSeconds: InstantWindowSeconds = 3,
  showCounts = true,
): string {
  if (!snapshot) return "会话洞察";
  const liveTps = pickLiveTps(snapshot, windowSeconds);
  if ((snapshot.livePhase.kind === "streaming" || snapshot.livePhase.kind === "reasoning") && liveTps !== null) {
    return `会话洞察 · ${formatSpeed(liveTps, "estimated", true)}`;
  }
  if (snapshot.context.percent !== null) {
    return `会话洞察 · ${Math.round(snapshot.context.percent)}%`;
  }
  if (showCounts && snapshot.counts.rounds > 0) {
    return `会话洞察 · ${snapshot.counts.rounds} 轮`;
  }
  return "会话洞察";
}
