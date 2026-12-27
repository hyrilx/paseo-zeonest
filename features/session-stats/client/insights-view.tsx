import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type {
  AgentStatsSnapshot,
  ContextCategoryId,
  HealthTone,
  InsightHighlight,
  PanelTabId,
  PrecisionSource,
  TimelineAxisId,
  ToolStat,
  TurnSummary,
} from "../shared/contracts";
import {
  CATEGORY_META,
  CHECK_KIND_LABELS,
  CONTEXT_CATEGORY_META,
  formatCost,
  formatDuration,
  formatPercent,
  formatRatio,
  formatShortDuration,
  formatSignedPercent,
  formatSignedTokens,
  formatSpeed,
  formatTokens,
  pickLiveTps,
  precisionLabel,
  TIMELINE_AXIS_META,
} from "../shared/format";
import type { InsightCategoryId, Preferences } from "../shared/settings";

export interface DeepLinkJumpTarget {
  tab: PanelTabId;
  turnKey?: string | null;
  turnIndex?: number | null;
  actionId?: string | null;
  seqStart?: number | null;
  actionOrder?: number | null;
  contextCategory?: ContextCategoryId | null;
  contextItemId?: string | null;
}

export function isLightSurface(hexColor: string): boolean {
  const cleaned = hexColor.trim().replace(/^#/, "");
  if (cleaned.length !== 3 && cleaned.length !== 6) return false;
  const full =
    cleaned.length === 3
      ? `${cleaned[0]}${cleaned[0]}${cleaned[1]}${cleaned[1]}${cleaned[2]}${cleaned[2]}`
      : cleaned;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return false;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.58;
}

export function toneColor(theme: PluginTheme, tone: HealthTone): string {
  if (tone === "danger") return theme.colors.statusDanger;
  if (tone === "warning") return theme.colors.statusWarning;
  if (tone === "ok") return theme.colors.statusSuccess;
  return theme.colors.foregroundMuted;
}

/** Semantic non-violet palette for the 9 execution timeline axes (adapts to light/dark host surfaces). */
export function axisColor(axis: TimelineAxisId, theme: PluginTheme): string {
  const light = isLightSurface(theme.colors.surface0);
  switch (axis) {
    case "thinking":
      return light ? "#0284c7" : "#38bdf8"; // sky
    case "read":
      return light ? "#0d9488" : "#2dd4bf"; // teal
    case "write":
      return light ? "#059669" : "#34d399"; // emerald
    case "search":
      return light ? "#0891b2" : "#22d3ee"; // cyan
    case "shell":
      return light ? "#d97706" : "#fbbf24"; // amber
    case "web":
      return light ? "#2563eb" : "#60a5fa"; // steel blue
    case "agent":
      return light ? "#ea580c" : "#fb923c"; // warm orange
    case "system":
      return light ? "#e11d48" : "#fb7185"; // rose
    case "other":
    default:
      return light ? "#64748b" : "#94a3b8"; // slate
  }
}

/** Semantic non-violet palette for the 7 context composition categories (adapts to light/dark host surfaces). */
export function contextCategoryColor(category: ContextCategoryId, theme: PluginTheme): string {
  const light = isLightSurface(theme.colors.surface0);
  switch (category) {
    case "baseline":
      return light ? "#475569" : "#94a3b8"; // slate
    case "user":
      return light ? "#0284c7" : "#38bdf8"; // sky
    case "tool_output":
      return light ? "#d97706" : "#fbbf24"; // amber
    case "tool_input":
      return light ? "#0d9488" : "#2dd4bf"; // teal
    case "assistant":
      return light ? "#059669" : "#34d399"; // emerald
    case "reasoning":
      return light ? "#2563eb" : "#60a5fa"; // blue
    case "injected":
      return light ? "#ea580c" : "#fb923c"; // copper orange
  }
}

export function SectionHeader({
  title,
  icon,
  trailing,
  theme,
}: {
  title: string;
  icon?: string;
  trailing?: string;
  theme: PluginTheme;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
        {icon ? <Icon name={icon} size={13} color={theme.colors.foregroundMuted} /> : null}
        <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17, fontWeight: "600" }}>{title}</Text>
      </View>
      {trailing ? (
        <Text
          numberOfLines={1}
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: 11,
            lineHeight: 16,
            fontVariant: ["tabular-nums"],
            flexShrink: 1,
          }}
        >
          {trailing}
        </Text>
      ) : null}
    </View>
  );
}

export function LivePhaseStrip({
  snapshot,
  preferences,
  localDeltaMs,
  theme,
}: {
  snapshot: AgentStatsSnapshot;
  preferences: Preferences;
  localDeltaMs: number;
  theme: PluginTheme;
}) {
  const phase = snapshot.livePhase;
  if (phase.kind === "idle") return null;

  const liveTps = pickLiveTps(snapshot, preferences.instantWindowSeconds);
  const elapsedMs = phase.elapsedMs + Math.max(0, localDeltaMs);

  let dotColor = theme.colors.accent;
  if (phase.kind === "error") dotColor = theme.colors.statusDanger;
  else if (phase.kind === "permission") dotColor = theme.colors.statusWarning;
  else if (phase.kind === "streaming" || phase.kind === "reasoning") dotColor = theme.colors.statusSuccess;

  let trailingText = formatShortDuration(elapsedMs);
  if ((phase.kind === "streaming" || phase.kind === "reasoning") && liveTps !== null) {
    trailingText = formatSpeed(liveTps, snapshot.calibration.samples > 0 ? "calibrated" : "estimated", true);
  }

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 6,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 1, minWidth: 0 }}>
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: dotColor, flexShrink: 0 }} />
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>
          {phase.label}
        </Text>
        {phase.detail ? (
          <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16, flexShrink: 1 }}>
            {phase.detail}
          </Text>
        ) : null}
      </View>
      <Text style={{ color: dotColor, fontSize: 12, lineHeight: 16, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
        {trailingText}
      </Text>
    </View>
  );
}

function resolveDisplayHighlights(snapshot: AgentStatsSnapshot): InsightHighlight[] {
  if (snapshot.highlights.length > 0) return snapshot.highlights;
  return snapshot.alerts.map((alert) => ({
    id: alert.id,
    category: alert.category ?? "context",
    tone: alert.tone,
    title: alert.message,
    detail: "",
    badge: alert.tone === "danger" ? "告警" : "提示",
    targetTab: alert.targetTab ?? "overview",
    turnKey: alert.turnKey ?? null,
    turnIndex: alert.turnIndex ?? null,
    actionId: alert.actionId ?? null,
    seqStart: alert.seqStart ?? null,
  }));
}

export function PinnedHighlightsSection({
  snapshot,
  theme,
  maxItems,
  onSelectJump,
}: {
  snapshot: AgentStatsSnapshot;
  theme: PluginTheme;
  maxItems?: number;
  onSelectJump?: (target: DeepLinkJumpTarget) => void;
}) {
  const all = resolveDisplayHighlights(snapshot);
  if (all.length === 0) return null;
  const displayed = maxItems === undefined ? all : all.slice(0, maxItems);

  return (
    <View style={{ gap: 6 }}>
      {displayed.map((hl) => {
        const accent = toneColor(theme, hl.tone);
        const catMeta = CATEGORY_META[hl.category];
        const content = (
          <View
            style={{
              flexDirection: "row",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: 8,
              paddingHorizontal: 10,
              paddingVertical: 7,
              borderRadius: 6,
              backgroundColor: theme.colors.surface1,
              borderLeftWidth: 3,
              borderLeftColor: accent,
            }}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17, fontWeight: "600" }}>
                  {hl.title}
                </Text>
                {hl.badge ? (
                  <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: theme.colors.surface2 }}>
                    <Text style={{ color: accent, fontSize: 10, lineHeight: 14, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                      {hl.badge}
                    </Text>
                  </View>
                ) : null}
              </View>
              {hl.detail ? (
                <Text numberOfLines={maxItems ? 2 : 3} style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                  {hl.detail}
                </Text>
              ) : null}
            </View>
            <View style={{ alignItems: "flex-end", justifyContent: "center", gap: 2, flexShrink: 0 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 14 }}>{catMeta.shortLabel}</Text>
              {onSelectJump ? <Icon name="ChevronRight" size={12} color={theme.colors.foregroundMuted} /> : null}
            </View>
          </View>
        );

        if (!onSelectJump) {
          return <View key={hl.id}>{content}</View>;
        }
        return (
          <Pressable
            key={hl.id}
            accessibilityRole="button"
            accessibilityLabel={`查看重点：${hl.title}`}
            onPress={() =>
              onSelectJump({
                tab: hl.targetTab,
                turnKey: hl.turnKey,
                turnIndex: hl.turnIndex,
                actionId: hl.actionId ?? null,
                seqStart: hl.seqStart,
              })
            }
          >
            {content}
          </Pressable>
        );
      })}
    </View>
  );
}

function PrecisionTag({ source, theme }: { source: PrecisionSource | null; theme: PluginTheme }) {
  const label = precisionLabel(source);
  if (!label) return null;
  const color = source === "exact" ? theme.colors.statusSuccess : theme.colors.foregroundMuted;
  return (
    <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: theme.colors.surface2 }}>
      <Text style={{ color, fontSize: 10, lineHeight: 14, fontWeight: "500" }}>{label}</Text>
    </View>
  );
}

function CategoryCardShell({
  category,
  trailing,
  theme,
  children,
}: {
  category: InsightCategoryId;
  trailing?: string;
  theme: PluginTheme;
  children: React.ReactNode;
}) {
  const meta = CATEGORY_META[category];
  return (
    <View
      style={{
        padding: 11,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        gap: 8,
      }}
    >
      <SectionHeader title={meta.label} icon={meta.icon} trailing={trailing} theme={theme} />
      {children}
    </View>
  );
}

function MetricCell({
  label,
  value,
  sub,
  tone = "default",
  theme,
}: {
  label: string;
  value: string;
  sub?: string | null;
  tone?: HealthTone;
  theme: PluginTheme;
}) {
  const valueColor = tone === "default" ? theme.colors.foreground : toneColor(theme, tone);
  return (
    <View style={{ flex: 1, minWidth: 110, gap: 2 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>{label}</Text>
      <Text
        selectable
        style={{
          color: value === "未采集" ? theme.colors.foregroundMuted : valueColor,
          fontSize: 14,
          lineHeight: 19,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
        }}
      >
        {value}
      </Text>
      {sub ? (
        <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
          {sub}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Compact 4-category summary cards specifically tailored for the 360px bounded Popover jumpboard.
 */
export function PopoverCategoriesSummary({
  snapshot,
  preferences,
  theme,
}: {
  snapshot: AgentStatsSnapshot;
  preferences: Preferences;
  theme: PluginTheme;
}) {
  const visible = preferences.visibleCategories;
  const showMissing = preferences.missingValues === "label";
  const colors = theme.colors;

  const liveTps = pickLiveTps(snapshot, preferences.instantWindowSeconds);
  const primaryTps = liveTps ?? snapshot.speed.lastTurnTps ?? snapshot.speed.averageTps;
  const primaryTpsSource: PrecisionSource | null =
    liveTps !== null
      ? snapshot.calibration.samples > 0
        ? "calibrated"
        : "estimated"
      : snapshot.speed.lastTurnTps !== null
        ? snapshot.speed.lastTurnSource
        : snapshot.speed.averageSource;
  const primaryTtft = snapshot.latency.lastTurnTtftMs ?? snapshot.latency.averageTtftMs;

  const hasSpeed = primaryTps !== null || primaryTtft !== null || snapshot.timeSplit.observedWallMs !== null;
  const hasContext =
    snapshot.context.percent !== null ||
    snapshot.context.usedTokens !== null ||
    snapshot.context.compactions > 0;
  const hasUsage =
    snapshot.cache.hitPercent !== null ||
    snapshot.usage.inputTokens !== null ||
    snapshot.usage.outputTokens !== null ||
    snapshot.usage.totalCostUsd !== null ||
    snapshot.nativeMetrics.length > 0;
  const hasTools = snapshot.counts.tools > 0 || snapshot.execution.filesTouched > 0;

  return (
    <View style={{ gap: 8 }}>
      {visible.includes("speed") && (hasSpeed || showMissing) ? (
        <CategoryCardShell
          category="speed"
          trailing={
            snapshot.timeSplit.observedWallMs !== null
              ? `活跃 ${formatDuration(snapshot.timeSplit.observedWallMs)}`
              : undefined
          }
          theme={theme}
        >
          <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
            <Text selectable style={{ color: colors.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
              {primaryTps !== null ? formatSpeed(primaryTps, primaryTpsSource) : "未采集"}
            </Text>
            <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
              {`首字 ${formatDuration(primaryTtft)}`}
            </Text>
          </View>
          {snapshot.timeSplit.observedWallMs !== null ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
              {`模型 ${Math.round((snapshot.timeSplit.modelShare ?? 0) * 100)}% · 工具 ${Math.round((snapshot.timeSplit.toolShare ?? 0) * 100)}%${(snapshot.timeSplit.permissionMs ?? 0) > 0 ? ` · 授权 ${Math.round((snapshot.timeSplit.permissionShare ?? 0) * 100)}%` : ""}${(snapshot.timeSplit.parallelSavedMs ?? 0) > 100 ? ` · 并发省 ${formatDuration(snapshot.timeSplit.parallelSavedMs)}` : ""}`}
            </Text>
          ) : null}
        </CategoryCardShell>
      ) : null}

      {visible.includes("context") && (hasContext || showMissing) ? (
        <CategoryCardShell
          category="context"
          trailing={
            snapshot.context.percent !== null && snapshot.context.usedTokens !== null && snapshot.context.maxTokens !== null
              ? `${formatTokens(snapshot.context.usedTokens)} / ${formatTokens(snapshot.context.maxTokens)} · ${Math.round(snapshot.context.percent)}%`
              : showMissing
                ? "未采集"
                : undefined
          }
          theme={theme}
        >
          {snapshot.context.percent !== null ? (
            <View style={{ height: 5, borderRadius: 3, backgroundColor: colors.surface2, overflow: "hidden" }}>
              <View
                style={{
                  height: 5,
                  width: `${Math.max(0, Math.min(100, snapshot.context.percent))}%`,
                  backgroundColor:
                    snapshot.context.tone === "danger"
                      ? colors.statusDanger
                      : snapshot.context.tone === "warning"
                        ? colors.statusWarning
                        : colors.accent,
                }}
              />
            </View>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
              {snapshot.context.estimatedTurnsRemaining !== null
                ? `预计余 ${snapshot.context.estimatedTurnsRemaining} 轮`
                : snapshot.context.remainingTokens !== null
                  ? `余量 ${formatTokens(snapshot.context.remainingTokens)}`
                  : "窗口余量未上报"}
            </Text>
            {snapshot.context.compactions > 0 ? (
              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                {`已压缩 ${snapshot.context.compactions} 次`}
              </Text>
            ) : null}
          </View>
        </CategoryCardShell>
      ) : null}

      {visible.includes("usage") && (hasUsage || showMissing) ? (
        <CategoryCardShell
          category="usage"
          trailing={snapshot.usage.totalCostUsd !== null ? formatCost(snapshot.usage.totalCostUsd) : undefined}
          theme={theme}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 17, fontVariant: ["tabular-nums"] }}>
              {`缓存命中 ${snapshot.cache.hitPercent !== null ? formatPercent(snapshot.cache.hitPercent, 0) : "未采集"}`}
            </Text>
            {snapshot.usage.inputTokens !== null || snapshot.usage.outputTokens !== null ? (
              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                {`${formatTokens(snapshot.usage.inputTokens)} 入 / ${formatTokens(snapshot.usage.outputTokens)} 出`}
              </Text>
            ) : null}
          </View>
        </CategoryCardShell>
      ) : null}

      {visible.includes("tools") && (hasTools || showMissing) ? (
        <CategoryCardShell
          category="tools"
          trailing={`${snapshot.counts.tools} 次调用`}
          theme={theme}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text
              style={{
                color: snapshot.counts.toolsFailed > 0 ? colors.statusDanger : colors.foreground,
                fontSize: 12,
                lineHeight: 17,
                fontVariant: ["tabular-nums"],
              }}
            >
              {snapshot.counts.toolsFailed > 0
                ? `失败 ${snapshot.counts.toolsFailed} 次 · 成功率 ${formatPercent(snapshot.execution.toolSuccessPercent, 0)}`
                : `成功率 ${formatPercent(snapshot.execution.toolSuccessPercent, 0)}`}
            </Text>
            {snapshot.execution.filesTouched > 0 ? (
              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                {`${snapshot.execution.filesTouched} 文件 (+${snapshot.execution.linesAdded} / -${snapshot.execution.linesRemoved})`}
              </Text>
            ) : null}
          </View>
        </CategoryCardShell>
      ) : null}
    </View>
  );
}

function shortenDisplayPath(raw: string): string {
  const normalized = raw.replace(/\\/g, "/").trim();
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 2) return normalized;
  return `…/${parts.slice(-2).join("/")}`;
}

/**
 * Full 4-category detailed overview sections for the Sidebar Panel's `总览` tab.
 */
export function OverviewCategoriesView({
  snapshot,
  preferences,
  theme,
  onSelectJump,
}: {
  snapshot: AgentStatsSnapshot;
  preferences: Preferences;
  theme: PluginTheme;
  onSelectJump: (target: DeepLinkJumpTarget) => void;
}) {
  const visible = preferences.visibleCategories;
  const showMissing = preferences.missingValues === "label";
  const colors = theme.colors;

  if (visible.length === 0 && snapshot.status !== "error") {
    return (
      <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
        未选择显示类别
      </Text>
    );
  }

  const { speed, latency, timeSplit, context, cache, usage, execution, counts, toolBreakdown, nativeMetrics } = snapshot;

  const liveTps = pickLiveTps(snapshot, preferences.instantWindowSeconds);
  const primaryTps = liveTps ?? speed.lastTurnTps ?? speed.averageTps;
  let primaryTpsSource: PrecisionSource | null = speed.averageSource;
  let primaryTpsCaption = "会话均速";
  if (liveTps !== null) {
    primaryTpsSource = snapshot.calibration.samples > 0 ? "calibrated" : "estimated";
    primaryTpsCaption = `实时 (${preferences.instantWindowSeconds}s)`;
  } else if (speed.lastTurnTps !== null) {
    primaryTpsSource = speed.lastTurnSource;
    primaryTpsCaption = "最近一轮";
  }

  const speedDeltaText = formatSignedPercent(speed.tpsChangeRatio);
  const speedDegraded = speed.tpsChangeRatio !== null && speed.tpsChangeRatio <= -0.25;
  const primaryTtft = latency.lastTurnTtftMs ?? latency.averageTtftMs;
  const ttftSlow = primaryTtft !== null && primaryTtft >= 4000;

  const hasSpeedSection =
    primaryTps !== null || primaryTtft !== null || timeSplit.observedWallMs !== null || showMissing;
  const hasContextSection =
    context.percent !== null ||
    context.usedTokens !== null ||
    context.compactions > 0 ||
    context.topCategory !== null ||
    showMissing;
  const hasUsageSection =
    cache.hitPercent !== null ||
    usage.inputTokens !== null ||
    usage.outputTokens !== null ||
    usage.totalCostUsd !== null ||
    nativeMetrics.length > 0 ||
    showMissing;
  const hasToolsSection =
    counts.tools > 0 ||
    toolBreakdown.length > 0 ||
    execution.filesTouched > 0 ||
    execution.checksPassed + execution.checksFailed > 0 ||
    showMissing;

  return (
    <View style={{ gap: 14 }}>
      {visible.includes("speed") && hasSpeedSection ? (
        <CategoryCardShell
          category="speed"
          trailing={timeSplit.observedWallMs !== null ? `活跃墙钟 ${formatDuration(timeSplit.observedWallMs)}` : undefined}
          theme={theme}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
            <View style={{ flex: 1, minWidth: 130, gap: 3 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
                  {`输出速度 · ${primaryTpsCaption}`}
                </Text>
                <PrecisionTag source={primaryTpsSource} theme={theme} />
              </View>
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
                <Text
                  selectable
                  style={{
                    color: speedDegraded ? colors.statusWarning : colors.foreground,
                    fontSize: 16,
                    lineHeight: 22,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {primaryTps !== null ? formatSpeed(primaryTps, primaryTpsSource) : "未采集"}
                </Text>
                {speedDeltaText ? (
                  <Text
                    style={{
                      color: speedDegraded ? colors.statusWarning : colors.foregroundMuted,
                      fontSize: 11,
                      lineHeight: 15,
                      fontWeight: speedDegraded ? "600" : "400",
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {speedDeltaText}
                  </Text>
                ) : null}
              </View>
              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                {[
                  speed.averageTps !== null ? `均 ${formatSpeed(speed.averageTps, speed.averageSource, true)}` : null,
                  speed.peakTps !== null ? `峰 ${formatSpeed(speed.peakTps, "estimated", true)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>

            <View style={{ flex: 1, minWidth: 130, gap: 3 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
                {`首字延迟 TTFT · ${latency.lastTurnTtftMs !== null ? "最近一轮" : "会话均值"}`}
              </Text>
              <Text
                selectable
                style={{
                  color: ttftSlow ? colors.statusWarning : colors.foreground,
                  fontSize: 16,
                  lineHeight: 22,
                  fontWeight: "600",
                  fontVariant: ["tabular-nums"],
                }}
              >
                {formatDuration(primaryTtft)}
              </Text>
              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                {[
                  latency.averageTtftMs !== null ? `均 ${formatDuration(latency.averageTtftMs)}` : null,
                  latency.maxTtftMs !== null ? `峰 ${formatDuration(latency.maxTtftMs)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
          </View>

          {timeSplit.observedWallMs !== null && timeSplit.observedWallMs > 0 ? (
            <View style={{ gap: 6 }}>
              <View
                style={{
                  flexDirection: "row",
                  height: 7,
                  borderRadius: 4,
                  overflow: "hidden",
                  backgroundColor: colors.surface2,
                  gap: 1,
                }}
              >
                {(timeSplit.modelMs ?? 0) > 0 ? (
                  <View style={{ flex: timeSplit.modelMs ?? 0, backgroundColor: colors.accent }} />
                ) : null}
                {(timeSplit.toolWallMs ?? 0) > 0 ? (
                  <View style={{ flex: timeSplit.toolWallMs ?? 0, backgroundColor: axisColor("shell", theme) }} />
                ) : null}
                {(timeSplit.permissionMs ?? 0) > 0 ? (
                  <View style={{ flex: timeSplit.permissionMs ?? 0, backgroundColor: colors.statusWarning }} />
                ) : null}
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                <LegendDot
                  color={colors.accent}
                  label={`模型 ${Math.round((timeSplit.modelShare ?? 0) * 100)}%`}
                  value={formatDuration(timeSplit.modelMs)}
                  theme={theme}
                />
                <LegendDot
                  color={axisColor("shell", theme)}
                  label={`工具 ${Math.round((timeSplit.toolShare ?? 0) * 100)}%`}
                  value={formatDuration(timeSplit.toolWallMs)}
                  theme={theme}
                />
                {(timeSplit.permissionMs ?? 0) > 0 ? (
                  <LegendDot
                    color={colors.statusWarning}
                    label={`授权 ${Math.round((timeSplit.permissionShare ?? 0) * 100)}%`}
                    value={formatDuration(timeSplit.permissionMs)}
                    theme={theme}
                  />
                ) : null}
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {timeSplit.parallelSavedMs !== null && timeSplit.parallelSavedMs > 0 ? (
                  <Text style={{ color: colors.statusSuccess, fontSize: 11, lineHeight: 15, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                    {`纯并发重叠节省 ${formatDuration(timeSplit.parallelSavedMs)}`}
                  </Text>
                ) : null}
                {timeSplit.avgTurnWallMs !== null ? (
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                    {`轮均耗时 ${formatDuration(timeSplit.avgTurnWallMs)}`}
                  </Text>
                ) : null}
                {timeSplit.maxTurnWallMs !== null && timeSplit.maxTurnIndex !== null ? (
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                    {`最慢 #${timeSplit.maxTurnIndex} (${formatDuration(timeSplit.maxTurnWallMs)})`}
                  </Text>
                ) : null}
              </View>
            </View>
          ) : null}
        </CategoryCardShell>
      ) : null}

      {visible.includes("context") && hasContextSection ? (
        <CategoryCardShell
          category="context"
          trailing={
            context.percent !== null && context.usedTokens !== null && context.maxTokens !== null
              ? `${formatTokens(context.usedTokens)} / ${formatTokens(context.maxTokens)} · ${Math.round(context.percent)}%`
              : undefined
          }
          theme={theme}
        >
          {context.percent !== null ? (
            <View style={{ height: 7, borderRadius: 4, backgroundColor: colors.surface2, overflow: "hidden" }}>
              <View
                style={{
                  height: 7,
                  width: `${Math.max(0, Math.min(100, context.percent))}%`,
                  backgroundColor:
                    context.tone === "danger"
                      ? colors.statusDanger
                      : context.tone === "warning"
                        ? colors.statusWarning
                        : colors.accent,
                }}
              />
            </View>
          ) : null}

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            <MetricCell
              label="剩余窗口余量"
              value={formatTokens(context.remainingTokens)}
              sub={
                context.estimatedTurnsRemaining !== null
                  ? `预计可用约 ${context.estimatedTurnsRemaining} 轮`
                  : null
              }
              tone={
                context.estimatedTurnsRemaining !== null && context.estimatedTurnsRemaining <= 3
                  ? "warning"
                  : "default"
              }
              theme={theme}
            />
            <MetricCell
              label="轮均净增与头号来源"
              value={context.avgTurnGrowthTokens !== null ? `${formatSignedTokens(context.avgTurnGrowthTokens)} / 轮` : "未采集"}
              sub={
                context.topCategory
                  ? `${CONTEXT_CATEGORY_META[context.topCategory].shortLabel} ${context.topCategoryPercent !== null ? `${Math.round(context.topCategoryPercent)}%` : ""}`
                  : null
              }
              theme={theme}
            />
          </View>

          {context.compactions > 0 ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
              {context.reclaimedTokens !== null
                ? `已压缩 ${context.compactions} 次 · 有据回收 ${formatTokens(context.reclaimedTokens)} Token`
                : `已压缩 ${context.compactions} 次 · 后置窗口锚点未上报`}
            </Text>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="前往上下文页签查看组成与浏览器"
            onPress={() => onSelectJump({ tab: "context" })}
            style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start" }}
          >
            <Text style={{ color: colors.accent, fontSize: 11, lineHeight: 16, fontWeight: "500" }}>
              查看 7 类上下文组成与浏览器
            </Text>
            <Icon name="ArrowRight" size={11} color={colors.accent} />
          </Pressable>
        </CategoryCardShell>
      ) : null}

      {visible.includes("usage") && hasUsageSection ? (
        <CategoryCardShell
          category="usage"
          trailing={
            snapshot.agentMeta.model
              ? `${snapshot.agentMeta.model}${usage.modelSwitches > 0 ? ` · 切换 ${usage.modelSwitches} 次` : ""}`
              : undefined
          }
          theme={theme}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            <MetricCell
              label={cache.scope === "last_turn" ? "Prompt 缓存命中（最近轮）" : "Prompt 缓存命中"}
              value={cache.hitPercent !== null ? formatPercent(cache.hitPercent, 0) : "未采集"}
              sub={
                usage.cacheDropPercent !== null && usage.cacheDropPercent >= 20
                  ? `较前轮骤降 -${Math.round(usage.cacheDropPercent)}%`
                  : usage.cachedInputTokens !== null
                    ? `命中 ${formatTokens(usage.cachedInputTokens)} tok`
                    : null
              }
              tone={
                usage.cacheDropPercent !== null && usage.cacheDropPercent >= 25
                  ? "warning"
                  : cache.tone
              }
              theme={theme}
            />
            <MetricCell
              label="API 等价成本"
              value={formatCost(usage.totalCostUsd)}
              sub={
                [
                  usage.avgTurnCostUsd !== null ? `轮均 ${formatCost(usage.avgTurnCostUsd)}` : null,
                  usage.maxCostTurnIndex !== null && usage.maxCostTurnUsd !== null
                    ? `峰值 #${usage.maxCostTurnIndex} (${formatCost(usage.maxCostTurnUsd)})`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || null
              }
              theme={theme}
            />
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text selectable style={{ color: colors.foreground, fontSize: 12, lineHeight: 17, fontVariant: ["tabular-nums"] }}>
              {`输入 ${formatTokens(usage.inputTokens)} / 输出 ${formatTokens(usage.outputTokens)}`}
            </Text>
            {usage.ioRatio !== null ? (
              <Text
                selectable
                style={{
                  color: usage.ioRatio >= 45 ? colors.statusWarning : colors.foregroundMuted,
                  fontSize: 11,
                  lineHeight: 16,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {`读写放大比 ${formatRatio(usage.ioRatio)}`}
              </Text>
            ) : null}
          </View>

          {(usage.cacheWriteTokens !== null && usage.cacheWriteTokens !== undefined && usage.cacheWriteTokens > 0) ||
          (usage.reasoningTokens !== null && usage.reasoningTokens !== undefined && usage.reasoningTokens > 0) ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              {usage.cacheWriteTokens !== null && usage.cacheWriteTokens !== undefined && usage.cacheWriteTokens > 0 ? (
                <Text selectable style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                  {`缓存写入 ${formatTokens(usage.cacheWriteTokens)}`}
                </Text>
              ) : null}
              {usage.reasoningTokens !== null && usage.reasoningTokens !== undefined && usage.reasoningTokens > 0 ? (
                <Text selectable style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                  {`推理思考 ${formatTokens(usage.reasoningTokens)}（含于输出）`}
                </Text>
              ) : null}
            </View>
          ) : null}

          {usage.costBreakdown ? (
            <View
              style={{
                paddingHorizontal: 8,
                paddingVertical: 5,
                borderRadius: 5,
                backgroundColor: colors.surface0,
                flexDirection: "row",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              <Text selectable style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                {[
                  `输入 ${formatCost(usage.costBreakdown.input)}`,
                  usage.costBreakdown.cacheRead > 0 ? `缓存读 ${formatCost(usage.costBreakdown.cacheRead)}` : null,
                  usage.costBreakdown.cacheWrite > 0 ? `缓存写 ${formatCost(usage.costBreakdown.cacheWrite)}` : null,
                  `输出 ${formatCost(usage.costBreakdown.output)}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
          ) : null}

          {nativeMetrics.length > 0 ? (
            <View style={{ paddingTop: 6, borderTopWidth: 1, borderTopColor: colors.border, gap: 4 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>
                提供方原生补充指标
              </Text>
              {nativeMetrics.map((metric) => (
                <View
                  key={`${metric.label}:${metric.value}`}
                  style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}
                >
                  <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, flexShrink: 1 }}>
                    {metric.label}
                  </Text>
                  <Text
                    selectable
                    style={{
                      color: metric.tone && metric.tone !== "default" ? toneColor(theme, metric.tone) : colors.foreground,
                      fontSize: 11,
                      lineHeight: 16,
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {metric.value}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </CategoryCardShell>
      ) : null}

      {visible.includes("tools") && hasToolsSection ? (
        <CategoryCardShell
          category="tools"
          trailing={`${counts.tools} 次工具 · 轮均 ${execution.avgStepsPerTurn !== null ? execution.avgStepsPerTurn.toFixed(1) : "0"} 步`}
          theme={theme}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            <MetricCell
              label="执行成功率"
              value={formatPercent(execution.toolSuccessPercent, 0)}
              sub={
                [
                  counts.toolsFailed > 0 ? `失败 ${counts.toolsFailed}` : null,
                  counts.toolsCanceled > 0 ? `取消 ${counts.toolsCanceled}` : null,
                  execution.toolsTruncated > 0 ? `截断 ${execution.toolsTruncated}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || `${counts.toolsCompleted} 次成功`
              }
              tone={counts.toolsFailed > 0 ? "danger" : "ok"}
              theme={theme}
            />
            <MetricCell
              label="变更足迹与验证检查"
              value={`${execution.filesTouched} 文件 (+${execution.linesAdded} / -${execution.linesRemoved})`}
              sub={
                execution.checksPassed + execution.checksFailed > 0
                  ? `检查 ${execution.checksPassed} 通过 / ${execution.checksFailed} 失败${execution.lastFailedCheck ? `（${CHECK_KIND_LABELS[execution.lastFailedCheck]}未过）` : ""}`
                  : "暂无验证命令记录"
              }
              tone={execution.checksFailed > 0 ? "danger" : "default"}
              theme={theme}
            />
          </View>

          {execution.maxFailStreak >= 2 || execution.repeatedFailTool ? (
            <View
              style={{
                paddingHorizontal: 9,
                paddingVertical: 5,
                borderRadius: 5,
                backgroundColor: colors.surface2,
                flexDirection: "row",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              {execution.maxFailStreak >= 2 ? (
                <Text style={{ color: colors.statusDanger, fontSize: 11, lineHeight: 16, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                  {`最长连续失败 ${execution.maxFailStreak} 次`}
                </Text>
              ) : null}
              {execution.repeatedFailTool ? (
                <Text style={{ color: colors.statusWarning, fontSize: 11, lineHeight: 16 }}>
                  {`高频受阻工具：${execution.repeatedFailTool}`}
                </Text>
              ) : null}
            </View>
          ) : null}

          {toolBreakdown.length > 0 ? (
            <View style={{ gap: 5 }}>
              {toolBreakdown.map((tool) => (
                <ToolBreakdownRow key={tool.name} tool={tool} theme={theme} />
              ))}
            </View>
          ) : null}

          {execution.fileChurn && execution.fileChurn.length > 0 ? (
            <View style={{ paddingTop: 6, borderTopWidth: 1, borderTopColor: colors.border, gap: 5 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>
                文件返工与重复读取
              </Text>
              {execution.fileChurn.slice(0, 6).map((file) => (
                <View
                  key={file.path}
                  style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                    <Text
                      numberOfLines={1}
                      style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, flexShrink: 1 }}
                    >
                      {shortenDisplayPath(file.path)}
                    </Text>
                    {file.repeatReadCount > 0 ? (
                      <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: colors.surface2 }}>
                        <Text
                          style={{
                            color: colors.statusWarning,
                            fontSize: 10,
                            lineHeight: 14,
                            fontWeight: "600",
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {`重复读 ${file.repeatReadCount} 次 · 浪费 ~${formatTokens(file.estimatedWastedReadTokens)}`}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text
                    selectable
                    style={{
                      color: colors.foregroundMuted,
                      fontSize: 11,
                      lineHeight: 16,
                      fontVariant: ["tabular-nums"],
                      flexShrink: 0,
                    }}
                  >
                    {[
                      file.reads > 0 ? `读 ${file.reads}` : null,
                      file.edits + file.writes > 0 ? `改 ${file.edits + file.writes}` : null,
                      file.linesAdded > 0 || file.linesRemoved > 0 ? `+${file.linesAdded}/-${file.linesRemoved}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}

          {execution.errorClusters && execution.errorClusters.length > 0 ? (
            <View style={{ paddingTop: 6, borderTopWidth: 1, borderTopColor: colors.border, gap: 5 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>
                报错指纹聚类
              </Text>
              {execution.errorClusters.slice(0, 5).map((cluster) => {
                const statusText = cluster.isThrashing
                  ? "同错打转"
                  : cluster.resolved
                    ? "已解决"
                    : "未闭环";
                const statusColor = cluster.isThrashing
                  ? colors.statusDanger
                  : cluster.resolved
                    ? colors.statusSuccess
                    : colors.statusWarning;
                return (
                  <Pressable
                    key={cluster.fingerprint}
                    accessibilityRole="button"
                    accessibilityLabel={`定位报错聚类：${cluster.toolName}`}
                    onPress={() =>
                      onSelectJump({
                        tab: "timeline",
                        turnIndex: cluster.lastTurnIndex,
                        actionId: cluster.lastActionId ?? null,
                        seqStart: cluster.lastSeqStart ?? null,
                      })
                    }
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 6,
                      borderRadius: 5,
                      backgroundColor: colors.surface0,
                      borderLeftWidth: 2,
                      borderLeftColor: statusColor,
                      gap: 2,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
                        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>
                          {cluster.toolName}
                        </Text>
                        <Text style={{ color: statusColor, fontSize: 10, lineHeight: 14, fontWeight: "600" }}>
                          {statusText}
                        </Text>
                      </View>
                      <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontVariant: ["tabular-nums"] }}>
                        {`${cluster.count} 次 · #${cluster.firstTurnIndex}${cluster.lastTurnIndex !== cluster.firstTurnIndex ? `→#${cluster.lastTurnIndex}` : ""}`}
                      </Text>
                    </View>
                    <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
                      {cluster.sampleMessage}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {execution.checkHistory && execution.checkHistory.length > 0 ? (
            <View style={{ paddingTop: 6, borderTopWidth: 1, borderTopColor: colors.border, gap: 4 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>
                验证检查轨迹
              </Text>
              {execution.checkHistory.slice(-5).map((chk, idx) => {
                const chkColor =
                  chk.status === "passed"
                    ? colors.statusSuccess
                    : chk.status === "failed"
                      ? colors.statusDanger
                      : colors.statusWarning;
                return (
                  <Pressable
                    key={`${chk.kind}:${chk.turnIndex}:${idx}`}
                    accessibilityRole="button"
                    accessibilityLabel={`定位检查：${CHECK_KIND_LABELS[chk.kind]}`}
                    onPress={() =>
                      onSelectJump({
                        tab: "timeline",
                        turnIndex: chk.turnIndex,
                        actionId: chk.actionId ?? null,
                        seqStart: chk.seqStart ?? null,
                      })
                    }
                    style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                      <Text style={{ color: chkColor, fontSize: 11, lineHeight: 16, fontWeight: "700" }}>
                        {chk.status === "passed" ? "✓" : chk.status === "failed" ? "✗" : "○"}
                      </Text>
                      <Text style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, fontWeight: "500" }}>
                        {CHECK_KIND_LABELS[chk.kind]}
                      </Text>
                      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, flex: 1 }}>
                        {chk.commandSummary}
                      </Text>
                    </View>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14, fontVariant: ["tabular-nums"] }}>
                      {`#${chk.turnIndex}`}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="前往时间轴页签定位执行动作"
            onPress={() => onSelectJump({ tab: "timeline" })}
            style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start" }}
          >
            <Text style={{ color: colors.accent, fontSize: 11, lineHeight: 16, fontWeight: "500" }}>
              在执行时间轴定位工具动作
            </Text>
            <Icon name="ArrowRight" size={11} color={colors.accent} />
          </Pressable>
        </CategoryCardShell>
      ) : null}

      {snapshot.branchSummary && snapshot.branchSummary.abandonedBranchCount > 0 ? (
        <View
          style={{
            padding: 11,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            gap: 8,
          }}
        >
          <SectionHeader
            title="Pi 分支探索与沉没成本"
            icon="GitBranch"
            trailing={`废弃 ${snapshot.branchSummary.abandonedBranchCount} 支 · ${snapshot.branchSummary.abandonedEntries} 节点`}
            theme={theme}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            <MetricCell
              label="废弃分支沉没 Token"
              value={formatTokens(snapshot.branchSummary.sunkInputTokens + snapshot.branchSummary.sunkOutputTokens)}
              sub={`输入 ${formatTokens(snapshot.branchSummary.sunkInputTokens)} / 输出 ${formatTokens(snapshot.branchSummary.sunkOutputTokens)}`}
              tone="warning"
              theme={theme}
            />
            <MetricCell
              label="废弃分支沉没成本"
              value={snapshot.branchSummary.sunkCostUsd !== null ? formatCost(snapshot.branchSummary.sunkCostUsd) : "未计价"}
              sub={`活跃分支 ${snapshot.branchSummary.activeBranchEntries} / 总 ${snapshot.branchSummary.totalEntries} 节点`}
              theme={theme}
            />
          </View>
        </View>
      ) : null}

      {snapshot.subagentTree && (snapshot.subagentTree.totalDescendants > 0 || snapshot.subagentTree.degradedReason) ? (
        <View
          style={{
            padding: 11,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            gap: 8,
          }}
        >
          <SectionHeader
            title="子 Agent / Swarm 树聚合"
            icon="Network"
            trailing={
              snapshot.subagentTree.totalDescendants > 0
                ? `${snapshot.subagentTree.totalDescendants} 个子会话 · ${snapshot.subagentTree.aggregateSteps} 步`
                : "降级"
            }
            theme={theme}
          />
          {snapshot.subagentTree.degradedReason ? (
            <Text style={{ color: colors.statusWarning, fontSize: 11, lineHeight: 16 }}>
              {snapshot.subagentTree.degradedReason}
            </Text>
          ) : null}
          {snapshot.subagentTree.totalDescendants > 0 ? (
            <>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                <MetricCell
                  label="子树总输入（含缓存读）"
                  value={formatTokens(snapshot.subagentTree.aggregateInputTokens + snapshot.subagentTree.aggregateCacheReadTokens)}
                  sub={`缓存命中 ${formatTokens(snapshot.subagentTree.aggregateCacheReadTokens)}`}
                  theme={theme}
                />
                <MetricCell
                  label="子树总输出与深度"
                  value={formatTokens(snapshot.subagentTree.aggregateOutputTokens)}
                  sub={`最大层级 ${snapshot.subagentTree.maxDepth} 层`}
                  theme={theme}
                />
              </View>
              <View style={{ gap: 4 }}>
                {snapshot.subagentTree.nodes.slice(0, 8).map((node) => (
                  <View
                    key={node.conversationId}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      paddingLeft: Math.min(3, Math.max(0, node.depth - 1)) * 10,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                      <View
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: 3,
                          backgroundColor: node.coordinator ? axisColor("agent", theme) : axisColor("thinking", theme),
                        }}
                      />
                      <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 11, lineHeight: 16, flexShrink: 1 }}>
                        {node.title || node.agentName}
                      </Text>
                      <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 14 }}>
                        {node.status}
                      </Text>
                    </View>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 10, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                      {`${node.stepCount} 步 · ${formatTokens(node.inputTokens + node.cacheReadTokens + node.outputTokens)}`}
                    </Text>
                  </View>
                ))}
              </View>
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function ToolBreakdownRow({ tool, theme }: { tool: ToolStat; theme: PluginTheme }) {
  const axisMeta = TIMELINE_AXIS_META[tool.axis];
  const durationText =
    tool.avgMs === null ? "未计时" : `${formatDuration(tool.totalMs)}（均 ${formatDuration(tool.avgMs)}）`;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: axisColor(tool.axis, theme) }} />
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17, flexShrink: 1 }}>
          {tool.name}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 14 }}>{axisMeta.shortLabel}</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
          {`${tool.count} 次`}
        </Text>
        {tool.failed > 0 ? (
          <Text style={{ color: theme.colors.statusDanger, fontSize: 11, lineHeight: 16, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
            {`${tool.failed} 失败`}
          </Text>
        ) : null}
        {tool.truncated > 0 ? (
          <Text style={{ color: theme.colors.statusWarning, fontSize: 11, lineHeight: 16 }}>截断</Text>
        ) : null}
      </View>
      <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
        {durationText}
      </Text>
    </View>
  );
}

function LegendDot({
  color,
  label,
  value,
  theme,
}: {
  color: string;
  label: string;
  value: string;
  theme: PluginTheme;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <View style={{ width: 7, height: 7, borderRadius: 2, backgroundColor: color }} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>{label}</Text>
      <Text selectable style={{ color: theme.colors.foreground, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
        {value}
      </Text>
    </View>
  );
}

function outcomeLabel(outcome: TurnSummary["outcome"]): string {
  if (outcome === "running") return "运行中";
  if (outcome === "completed") return "完成";
  if (outcome === "failed") return "失败";
  if (outcome === "canceled") return "取消";
  return "历史";
}

function outcomeColor(outcome: TurnSummary["outcome"], theme: PluginTheme): string {
  if (outcome === "running") return theme.colors.accent;
  if (outcome === "failed") return theme.colors.statusDanger;
  if (outcome === "canceled") return theme.colors.statusWarning;
  return theme.colors.foregroundMuted;
}

export function RecentTurnsSection({
  snapshot,
  theme,
  onSelectJump,
}: {
  snapshot: AgentStatsSnapshot;
  theme: PluginTheme;
  onSelectJump?: (target: DeepLinkJumpTarget) => void;
}) {
  if (snapshot.recentTurns.length === 0) return null;
  return (
    <View style={{ gap: 8 }}>
      <SectionHeader title="最近轮次明细" icon="History" trailing={`共 ${snapshot.recentTurns.length} 轮`} theme={theme} />
      <View style={{ gap: 6 }}>
        {snapshot.recentTurns.map((turn) => (
          <View
            key={turn.turnKey}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: 6,
              backgroundColor: theme.colors.surface1,
              borderWidth: 1,
              borderColor: theme.colors.border,
              gap: 5,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 16, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                  {`#${turn.turnIndex}`}
                </Text>
                <Text style={{ color: outcomeColor(turn.outcome, theme), fontSize: 11, lineHeight: 15, fontWeight: "500" }}>
                  {outcomeLabel(turn.outcome)}
                </Text>
                {turn.model ? (
                  <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, flexShrink: 1 }}>
                    {turn.model}
                  </Text>
                ) : null}
              </View>
              <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
                {turn.tps === null ? formatDuration(turn.wallMs) : formatSpeed(turn.tps, turn.tpsSource, true)}
              </Text>
            </View>

            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 9 }}>
                {turn.wallMs === null ? null : (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                    {`耗时 ${formatDuration(turn.wallMs)}`}
                  </Text>
                )}
                {turn.ttftMs === null ? null : (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                    {`首字 ${formatDuration(turn.ttftMs)}`}
                  </Text>
                )}
                {turn.steps > 0 ? (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                    {`${turn.steps} 步`}
                  </Text>
                ) : null}
                {turn.toolCount > 0 ? (
                  <Text
                    style={{
                      color: turn.toolFailedCount > 0 ? theme.colors.statusDanger : theme.colors.foregroundMuted,
                      fontSize: 11,
                      lineHeight: 15,
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {turn.toolFailedCount > 0 ? `${turn.toolCount} 工具（${turn.toolFailedCount} 失败）` : `${turn.toolCount} 工具`}
                  </Text>
                ) : null}
                {turn.outputTokens === null ? null : (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                    {`${formatTokens(turn.outputTokens)} out`}
                  </Text>
                )}
                {turn.cacheHitPercent === null ? null : (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                    {`缓存 ${Math.round(turn.cacheHitPercent)}%`}
                  </Text>
                )}
                {turn.costUsd === null ? null : (
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                    {formatCost(turn.costUsd)}
                  </Text>
                )}
              </View>

              {onSelectJump ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`在时间轴查看第 ${turn.turnIndex} 轮`}
                    onPress={() => onSelectJump({ tab: "timeline", turnKey: turn.turnKey, turnIndex: turn.turnIndex })}
                  >
                    <Text style={{ color: theme.colors.accent, fontSize: 11, lineHeight: 15 }}>时间轴</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`在上下文查看第 ${turn.turnIndex} 轮`}
                    onPress={() => onSelectJump({ tab: "context", turnKey: turn.turnKey, turnIndex: turn.turnIndex })}
                  >
                    <Text style={{ color: theme.colors.accent, fontSize: 11, lineHeight: 15 }}>上下文</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}
