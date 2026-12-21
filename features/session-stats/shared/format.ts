import type { AgentStatsSnapshot, HealthTone, PrecisionSource } from "./contracts";
import type { InstantWindowSeconds, Preferences } from "./settings";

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
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 10_000) return `${(count / 1000).toFixed(1)}K`;
  if (count >= 1_000) return `${(count / 1000).toFixed(2)}K`;
  return Math.round(count).toLocaleString("en-US");
}

export function formatPercent(value: number | null, digits = 0): string {
  if (value === null || !Number.isFinite(value)) return "未采集";
  return `${value.toFixed(digits)}%`;
}

export function formatCost(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd)) return "未采集";
  if (usd === 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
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
