import type {
  BiliOverviewCore,
  BiliOverviewPayload,
  BiliSessionSummary,
} from "../shared/contracts";

export const NONE = "—";

export function formatTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return NONE;
  const rounded = Math.round(Number(value));
  const abs = Math.abs(rounded);
  if (abs >= 1e9) return `${(rounded / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(rounded / 1e6).toFixed(1)}M`;
  if (abs >= 1e4) return `${Math.round(rounded / 1e3)}K`;
  if (abs >= 1e3) return `${(rounded / 1e3).toFixed(1)}K`;
  return String(rounded);
}

export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return NONE;
  const num = Number(value);
  const sign = num < 0 ? "-" : "";
  const abs = Math.abs(num);
  if (abs === 0) return "$0.00";
  if (abs < 0.01) return `${sign}$${abs.toFixed(4)}`;
  if (abs < 1) return `${sign}$${abs.toFixed(3)}`;
  return `${sign}$${abs.toFixed(2)}`;
}

export function formatRate6(value: number): string {
  return String(Math.round(value * 1e6) / 1e6);
}

export function formatHost(url: string | null | undefined): string {
  if (!url) return NONE;
  const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(url);
  return match?.[1] || url;
}

export function formatRelativeTime(value: string | number | null | undefined, now = Date.now()): string {
  if (value === null || value === undefined || value === "") return NONE;
  const ts = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ts)) return NONE;
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}

export function formatClockTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function sessionContextTokens(session: BiliSessionSummary): number | undefined {
  return session.contextBest?.tokens ?? session.contextTokens;
}

export function sessionDisplayName(session: BiliSessionSummary): { name: string; unnamed: boolean } {
  const name = session.title || session.label || session.firstBlockHint;
  return name ? { name, unnamed: false } : { name: "无标题", unnamed: true };
}

export function isLiveSession(session: BiliSessionSummary): boolean {
  return session.live === true && session.restored !== true;
}

export function formatHitCell(input: {
  hitPct?: number | null;
  cacheHitPct?: number | null;
  missDropNew?: number | null;
  missDropComp?: number | null;
  missDropTtl?: number | null;
}): string {
  const pct = input.hitPct ?? input.cacheHitPct;
  if (pct === null || pct === undefined || Number.isNaN(pct)) return NONE;
  const main = `${pct.toFixed(1)}%`;
  const drops = [input.missDropNew, input.missDropComp, input.missDropTtl];
  if (drops.every((v) => v === null || v === undefined)) return main;
  const formatted = drops.map((v) => {
    if (v === null || v === undefined) return "−";
    return v === 0 ? "0%" : `−${v}%`;
  });
  return `${main} (${formatted.join("/")})`;
}

export function formatSwitches(session: BiliSessionSummary): string {
  const parts: string[] = [];
  if (session.modelSwitches) {
    parts.push(`${session.modelSwitches}${session.switchMissedTokens ? ` · ${formatTokens(session.switchMissedTokens)}` : ""}`);
  }
  if (session.keySwitches) {
    parts.push(`🔑${session.keySwitches}${session.keySwitchMissedTokens ? ` · ${formatTokens(session.keySwitchMissedTokens)}` : ""}`);
  }
  if (session.promptSwitches) {
    parts.push(`✍️${session.promptSwitches}${session.promptSwitchMissedTokens ? ` · ${formatTokens(session.promptSwitchMissedTokens)}` : ""}`);
  }
  if (session.projSwitches) {
    parts.push(`🔀${session.projSwitches}${session.projSwitchMissedTokens ? ` · ${formatTokens(session.projSwitchMissedTokens)}` : ""}`);
  }
  return parts.length > 0 ? parts.join(" ") : NONE;
}

export type MetricTone = "default" | "success" | "danger";

export interface MetricCardModel {
  id: string;
  label: string;
  value: string;
  sub?: string;
  tone: MetricTone;
}

function buildPaybackMetric(o: BiliOverviewCore, rates: { w: string; r: string; q: string } | null): MetricCardModel {
  if (!o.paybackUsdTotal) {
    return { id: "payback", label: "压缩回本", value: NONE, tone: "default" };
  }
  const saved = o.paybackUsdTotal.saved || 0;
  const spent = o.paybackUsdTotal.spent || 0;
  const turns = o.paybackUsdTotal.turns || 0;
  const net = saved - spent;
  const tone: MetricTone = net === 0 ? "default" : net >= 0 ? "success" : "danger";
  const parts = [`省 ≈${formatUsd(saved)} · 花 ≈${formatUsd(spent)}`];
  const avgPerTurn = turns > 0 ? saved / turns : 0;
  if (avgPerTurn > 0 && spent > 0) {
    const breakEven = spent / avgPerTurn;
    parts.push(turns >= breakEven ? "已回本" : `未回本 · 还差约 ${Math.max(1, Math.ceil(breakEven - turns))} 轮`);
  } else if (net >= 0) {
    parts.push("已回本");
  }
  if (rates) {
    parts.push(`单价 $/Mtok：重建 ${rates.w}−${rates.r} · 摘要 ${rates.q} · 抵扣 ${rates.r}`);
  }
  return { id: "payback", label: "压缩回本", value: `≈ ${formatUsd(net)}`, sub: parts.join(" · "), tone };
}

function buildHitSplitSub(o: BiliOverviewCore, rates: { w: string; r: string; q: string } | null): string | undefined {
  const missSum = (o.missNewTotal || 0) + (o.missCompTotal || 0) + (o.missTtlTotal || 0);
  const missInput = o.missInputTotal || 0;
  const part = (v: number) => `${formatTokens(v)}${missInput > 0 ? ` (−${((v / missInput) * 100).toFixed(1)}%)` : ""}`;
  const chunks: string[] = [];
  if (missSum > 0) {
    chunks.push(`未命中构成：新增 ${part(o.missNewTotal || 0)} · 重建 ${part(o.missCompTotal || 0)} · 回补 ${part(o.missTtlTotal || 0)}`);
  }
  if (o.missSplitUsdTotal) {
    const rateNote = rates ? `（新增@${rates.w} · 重建/回补@${rates.r}/Mtok）` : "";
    chunks.push(`折算 ≈ 新增 ${formatUsd(o.missSplitUsdTotal.n)} · 重建 ${formatUsd(o.missSplitUsdTotal.c)} · 回补 ${formatUsd(o.missSplitUsdTotal.x)}${rateNote}`);
  }
  return chunks.length > 0 ? chunks.join(" · ") : undefined;
}

export function buildMetricCards(o: BiliOverviewCore): MetricCardModel[] {
  const total = o.sessions || 0;
  const liveN = o.live || 0;
  const rates = o.moneyRates
    ? { w: formatRate6(o.moneyRates.w), r: formatRate6(o.moneyRates.r), q: formatRate6(o.moneyRates.q) }
    : null;

  const grossSubParts: string[] = [];
  if (o.foldsTotal > 0) grossSubParts.push(`共 ${o.foldsTotal} 次折叠`);
  if ((o.savedEstimated || 0) > 0) grossSubParts.push(`含旧版估算 ${formatTokens(o.savedEstimated)}`);
  if (o.savedUsdGrossTotal) {
    grossSubParts.push(
      rates
        ? `按缓存读价 $${rates.r}/Mtok 折合约 ${formatUsd(o.savedUsdGrossTotal)}`
        : `折合约 ${formatUsd(o.savedUsdGrossTotal)}`,
    );
  }

  const netSubParts: string[] = [];
  if (o.hasFoldData) {
    netSubParts.push(`已扣重建 ${formatTokens(o.repayTotal || 0)} 与摘要 ${formatTokens(o.summaryCostTotal || 0)}`);
    if ((o.savedEstimated || 0) > 0) netSubParts.push("不含旧版估算");
    if ((o.coverageLostFrozenTotal || 0) > 0) {
      netSubParts.push(`${o.coverageLostFoldTotal || 0} 次覆盖丢失冻结 ${formatTokens(o.coverageLostFrozenTotal)}`);
    }
    if (o.savedUsdTotal) {
      netSubParts.push(`折合约 ${formatUsd(o.savedUsdTotal)}`);
    }
  }
  const netValue = o.hasFoldData
    ? `${(o.netSavedTotal || 0) < 0 ? "-" : ""}${formatTokens(Math.abs(o.netSavedTotal || 0))}`
    : NONE;
  const netTone: MetricTone = !o.hasFoldData || !o.netSavedTotal
    ? "default"
    : o.netSavedTotal > 0
      ? "success"
      : "danger";

  const split = o.costUsdSplitTotal;
  const spendSub = o.hasMoneyData
    ? (o.savedUsdTotal || 0) !== 0
      ? `折合省钱约 ${formatUsd(o.savedUsdTotal)}`
      : "未设置模型单价，暂不折算美元"
    : undefined;

  return [
    {
      id: "sessions",
      label: "会话总数",
      value: String(total),
      sub: `${liveN} 当前运行中 · ${Math.max(0, total - liveN)} 历史`,
      tone: "default",
    },
    {
      id: "requests",
      label: "请求总数",
      value: o.requests ? formatTokens(o.requests) : NONE,
      sub: o.blocks > 0 ? `累计压缩块 ${formatTokens(o.blocks)}` : undefined,
      tone: "default",
    },
    {
      id: "gross",
      label: "压缩累计节省",
      value: o.grossSavedTotal ? formatTokens(o.grossSavedTotal) : NONE,
      sub: grossSubParts.length > 0 ? grossSubParts.join(" · ") : "Σ(单次省 token × 后续请求)",
      tone: o.grossSavedTotal > 0 ? "success" : "default",
    },
    {
      id: "net",
      label: "净节省",
      value: netValue,
      sub: netSubParts.length > 0 ? netSubParts.join(" · ") : undefined,
      tone: netTone,
    },
    buildPaybackMetric(o, rates),
    {
      id: "hitpct",
      label: "全局缓存命中率",
      value: o.hitPct === null || o.hitPct === undefined ? NONE : `${o.hitPct.toFixed(1)}%`,
      sub: buildHitSplitSub(o, rates),
      tone: "default",
    },
    {
      id: "input",
      label: "输入 token",
      value: o.inputTokens ? formatTokens(o.inputTokens) : NONE,
      sub: split ? `未命中折合约 ${formatUsd(split.i)}${rates ? ` · 输入价 $${rates.w}/Mtok` : ""}` : undefined,
      tone: "default",
    },
    {
      id: "cached",
      label: "缓存命中 token",
      value: o.cachedTokens ? formatTokens(o.cachedTokens) : NONE,
      sub: split ? `折合约 ${formatUsd(split.r)}${rates ? ` · 读价 $${rates.r}/Mtok` : ""}` : undefined,
      tone: "default",
    },
    {
      id: "output",
      label: "输出 token",
      value: o.outputTokens ? formatTokens(o.outputTokens) : NONE,
      sub: split ? `折合约 ${formatUsd(split.o)}${rates ? ` · 输出价 $${rates.q}/Mtok` : ""}` : undefined,
      tone: "default",
    },
    {
      id: "spend",
      label: "花费（美元）",
      value: o.hasMoneyData ? formatUsd(o.costUsdTotal || 0) : NONE,
      sub: spendSub,
      tone: "default",
    },
  ];
}

export interface OverviewBanner {
  id: string;
  severity: "info" | "warning" | "danger";
  title: string;
  detail: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function extractOverviewBanners(payload: BiliOverviewPayload): OverviewBanner[] {
  const banners: OverviewBanner[] = [];

  if (payload.passthrough?.enabled) {
    const source = payload.passthrough.source === "env" ? "环境变量 / 启动参数" : "配置文件 passthrough: true";
    banners.push({
      id: "passthrough",
      severity: "warning",
      title: "Passthrough 已开启",
      detail: `所有请求正原样转发，上下文压缩已关闭（来源：${source}）。`,
    });
  }

  const update = asRecord(payload.updateReady);
  if (update && typeof update.version === "string") {
    const summary = typeof update.summaryZh === "string" && update.summaryZh
      ? update.summaryZh
      : typeof update.summary === "string"
        ? update.summary
        : "";
    banners.push({
      id: "update-ready",
      severity: "warning",
      title: update.kind === "ready" ? `关键修复已就绪 v${update.version}` : `发现关键修复 v${update.version}`,
      detail: summary || "请在终端升级并重启托管 Bili 服务以生效。",
    });
  }

  if (payload.stale && payload.diskVersion) {
    banners.push({
      id: "stale",
      severity: "warning",
      title: "磁盘已有新版本",
      detail: `磁盘版本 v${payload.diskVersion}，当前运行 v${payload.version ?? "?"}；点击下方「重启服务」后新版本生效。`,
    });
  }

  const attribution = asRecord(payload.attribution);
  if (attribution?.broken === true) {
    const agent = typeof attribution.agent === "string" ? attribution.agent : "未知宿主";
    const count = typeof attribution.directCount === "number" ? attribution.directCount : 0;
    banners.push({
      id: "attribution",
      severity: "danger",
      title: `接管归因异常（${agent}）`,
      detail: `检测到模型请求正在直连未压缩（已直连 ${count} 次），请重启宿主或检查代理配置。`,
    });
  }

  const storage = asRecord(payload.storage);
  if (storage) {
    const splitBrain = asRecord(storage.splitBrain);
    if (splitBrain && splitBrain.active !== false && typeof splitBrain.sessionId === "string") {
      banners.push({
        id: "split-brain",
        severity: "danger",
        title: "同一会话被多个实例写入（split-brain）",
        detail: `会话 ${splitBrain.sessionId} 同时被多个 Bili 实例提交，可能互相覆盖折叠状态。`,
      });
    }
    if (storage.degraded === true) {
      banners.push({
        id: "storage-degraded",
        severity: "warning",
        title: "SQLite 存储已降级为 JSON",
        detail: typeof storage.reason === "string" ? storage.reason : "当前系统暂不支持 SQLite 统一存储，已自动回退 JSON。",
      });
    }
    const secondProc = asRecord(storage.secondProcess);
    if (secondProc && typeof secondProc.pid === "number") {
      banners.push({
        id: "storage-shared",
        severity: "info",
        title: "多实例共享会话存储",
        detail: `另一 Bili 进程（PID ${secondProc.pid}）正在共享同一会话存储（正常形态）。`,
      });
    }
  }

  const conflicts = asRecord(payload.conflicts);
  const conflictCount = typeof conflicts?.total === "number"
    ? conflicts.total
    : Array.isArray(conflicts?.items)
      ? conflicts.items.length
      : 0;
  if (conflictCount > 0) {
    banners.push({
      id: "conflicts",
      severity: "warning",
      title: `检测到 ${conflictCount} 项压缩冲突告警`,
      detail: "可能存在并存的第三方压缩插件或会话身份丢失，请在完整 Dashboard 中核查详情。",
    });
  }

  const advisory = asRecord(payload.advisory);
  if (advisory && typeof advisory.message === "string" && advisory.message) {
    banners.push({
      id: "advisory",
      severity: "warning",
      title: "版本通告",
      detail: advisory.message,
    });
  }

  const updatePolicy = asRecord(payload.updatePolicy);
  if (updatePolicy?.hold === true) {
    banners.push({
      id: "policy-hold",
      severity: "info",
      title: "自动升级策略已冻结（hold）",
      detail: "远端策略当前暂停自动升级；手动升级不受影响。",
    });
  } else if (typeof updatePolicy?.pinned === "string" && updatePolicy.pinned) {
    banners.push({
      id: "policy-pinned",
      severity: "info",
      title: `更新策略已固定至 v${updatePolicy.pinned}`,
      detail: "车队版本已钉死在指定版本。",
    });
  }

  if (Array.isArray(payload.pluginAdvisories) && payload.pluginAdvisories.length > 0) {
    banners.push({
      id: "plugin-advisories",
      severity: "warning",
      title: `检测到 ${payload.pluginAdvisories.length} 条成本/插件建议`,
      detail: "建议在完整 Dashboard 查看具体配置优化项。",
    });
  }

  if (Array.isArray(payload.hostPluginNotices) && payload.hostPluginNotices.length > 0) {
    banners.push({
      id: "host-plugin-notices",
      severity: "warning",
      title: `宿主插件提示（${payload.hostPluginNotices.length} 条）`,
      detail: "存在待处理的宿主扩展提示，可在完整 Dashboard 中查看或忽略。",
    });
  }

  if (Array.isArray(payload.alerts) && payload.alerts.length > 0) {
    const hosts = payload.alerts
      .map((item) => asRecord(item)?.host)
      .filter((host): host is string => typeof host === "string");
    banners.push({
      id: "upstream-alerts",
      severity: "danger",
      title: `上游连接异常（${payload.alerts.length} 项）`,
      detail: hosts.length > 0 ? `受影响上游：${hosts.slice(0, 3).join("、")}。可切至「上游与日志」执行连通测试。` : "请切至「上游与日志」排查上游连接。",
    });
  }

  if (Array.isArray(payload.notices)) {
    for (let i = 0; i < payload.notices.length; i++) {
      const notice = asRecord(payload.notices[i]);
      if (!notice) continue;
      const title = typeof notice.titleZh === "string" && notice.titleZh
        ? notice.titleZh
        : typeof notice.title === "string" && notice.title
          ? notice.title
          : "系统通知";
      const body = typeof notice.bodyZh === "string" && notice.bodyZh
        ? notice.bodyZh
        : typeof notice.body === "string"
          ? notice.body
          : typeof notice.message === "string"
            ? notice.message
            : "";
      if (!body && title === "系统通知") continue;
      const level = notice.level ?? notice.severity;
      const severity: OverviewBanner["severity"] = level === "error" || level === "danger"
        ? "danger"
        : level === "warn" || level === "warning"
          ? "warning"
          : "info";
      banners.push({ id: `notice-${i}`, severity, title, detail: body });
    }
  }

  return banners;
}
