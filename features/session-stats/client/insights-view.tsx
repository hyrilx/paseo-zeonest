import { Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type {
  AgentStatsSnapshot,
  HealthTone,
  PrecisionSource,
  ToolStat,
  TurnSummary,
} from "../shared/contracts";
import {
  formatCost,
  formatDuration,
  formatPercent,
  formatShortDuration,
  formatSpeed,
  formatTokens,
  pickLiveTps,
  precisionLabel,
} from "../shared/format";
import type { Preferences } from "../shared/settings";

export function toneColor(theme: PluginTheme, tone: HealthTone): string {
  if (tone === "danger") return theme.colors.statusDanger;
  if (tone === "warning") return theme.colors.statusWarning;
  if (tone === "ok") return theme.colors.statusSuccess;
  return theme.colors.foregroundMuted;
}

export function SectionHeader({ title, trailing, theme }: { title: string; trailing?: string; theme: PluginTheme }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16, fontWeight: "600" }}>
        {title}
      </Text>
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

export function HealthAlertsSection({ snapshot, theme }: { snapshot: AgentStatsSnapshot; theme: PluginTheme }) {
  if (snapshot.alerts.length === 0) return null;
  return (
    <View style={{ gap: 6 }}>
      {snapshot.alerts.map((alert) => {
        const accent = alert.tone === "danger" ? theme.colors.statusDanger : theme.colors.statusWarning;
        return (
          <View
            key={alert.id}
            style={{
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 7,
              paddingHorizontal: 9,
              paddingVertical: 6,
              borderRadius: 6,
              backgroundColor: theme.colors.surface1,
              borderLeftWidth: 2,
              borderLeftColor: accent,
            }}
          >
            <View style={{ marginTop: 1 }}>
              <Icon name="AlertTriangle" size={13} color={accent} />
            </View>
            <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17, flex: 1 }}>
              {alert.message}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export function ContextAndCacheSection({
  snapshot,
  preferences,
  theme,
}: {
  snapshot: AgentStatsSnapshot;
  preferences: Preferences;
  theme: PluginTheme;
}) {
  const { context, cache } = snapshot;
  const hasContextBar = context.percent !== null && context.usedTokens !== null && context.maxTokens !== null;
  const hasUsageTokens = context.inputTokens !== null || context.outputTokens !== null || context.totalCostUsd !== null;
  const hasCache = cache.hitPercent !== null;
  const hasCompactions = context.compactions > 0;
  const hasAny = hasContextBar || hasUsageTokens || hasCache || hasCompactions;

  if (!hasAny && preferences.missingValues === "hide") return null;

  const pctClamped = context.percent === null ? 0 : Math.max(0, Math.min(100, context.percent));
  let barColor = theme.colors.accent;
  if (context.tone === "danger") barColor = theme.colors.statusDanger;
  else if (context.tone === "warning") barColor = theme.colors.statusWarning;

  const contextRight = hasContextBar
    ? `${formatTokens(context.usedTokens)} / ${formatTokens(context.maxTokens)} · ${Math.round(context.percent!)}%`
    : "未采集";

  return (
    <View style={{ gap: 7 }}>
      <SectionHeader title="上下文与缓存" trailing={hasContextBar ? contextRight : undefined} theme={theme} />
      {hasContextBar ? (
        <View
          style={{
            height: 6,
            borderRadius: 3,
            backgroundColor: theme.colors.surface2,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              height: 6,
              width: `${pctClamped}%`,
              borderRadius: 3,
              backgroundColor: barColor,
            }}
          />
        </View>
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        {hasCache || preferences.missingValues === "label" ? (
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 5 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
              {cache.scope === "last_turn" ? "缓存命中" : "缓存"}
            </Text>
            <Text
              selectable
              style={{
                color: hasCache ? toneColor(theme, cache.tone) : theme.colors.foregroundMuted,
                fontSize: 12,
                lineHeight: 16,
                fontWeight: hasCache ? "600" : "400",
                fontVariant: ["tabular-nums"],
              }}
            >
              {hasCache ? formatPercent(cache.hitPercent, 0) : "未采集"}
            </Text>
          </View>
        ) : null}

        {hasCompactions ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
            {`已压缩 ${context.compactions} 次`}
          </Text>
        ) : null}

        {context.totalCostUsd === null ? null : (
          <Text selectable style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
            {formatCost(context.totalCostUsd)}
          </Text>
        )}
      </View>

      {context.inputTokens !== null || context.outputTokens !== null ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>Token 用量</Text>
          <Text selectable style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
            {`${formatTokens(context.inputTokens)} 入 / ${formatTokens(context.outputTokens)} 出`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function PrecisionTag({ source, theme }: { source: PrecisionSource | null; theme: PluginTheme }) {
  const label = precisionLabel(source);
  if (!label) return null;
  const color = source === "exact" ? theme.colors.statusSuccess : theme.colors.foregroundMuted;
  return (
    <View
      style={{
        paddingHorizontal: 5,
        paddingVertical: 1,
        borderRadius: 4,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <Text style={{ color, fontSize: 10, lineHeight: 14, fontWeight: "500" }}>{label}</Text>
    </View>
  );
}

export function SpeedAndLatencySection({
  snapshot,
  preferences,
  theme,
}: {
  snapshot: AgentStatsSnapshot;
  preferences: Preferences;
  theme: PluginTheme;
}) {
  const { speed, latency } = snapshot;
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

  const primaryTtft = latency.lastTurnTtftMs ?? latency.averageTtftMs;
  const primaryTtftCaption = latency.lastTurnTtftMs === null ? "会话均值" : "最近一轮";

  const showTps = primaryTps !== null || preferences.missingValues === "label";
  const showTtft = primaryTtft !== null || preferences.missingValues === "label";
  if (!showTps && !showTtft) return null;

  return (
    <View style={{ gap: 8 }}>
      <SectionHeader title="速度与首字延迟" theme={theme} />
      <View style={{ flexDirection: "row", gap: 12 }}>
        {showTps ? (
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
                {`输出速度 · ${primaryTpsCaption}`}
              </Text>
              <PrecisionTag source={primaryTpsSource} theme={theme} />
            </View>
            <Text
              selectable
              style={{
                color: primaryTps === null ? theme.colors.foregroundMuted : theme.colors.foreground,
                fontSize: 16,
                lineHeight: 22,
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
              }}
            >
              {primaryTps === null ? "未采集" : formatSpeed(primaryTps, primaryTpsSource)}
            </Text>
            {speed.averageTps !== null && (liveTps !== null || speed.lastTurnTps !== null) ? (
              <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                {`均值 ${formatSpeed(speed.averageTps, speed.averageSource)}`}
              </Text>
            ) : null}
          </View>
        ) : null}

        {showTps && showTtft ? <View style={{ width: 1, backgroundColor: theme.colors.border }} /> : null}

        {showTtft ? (
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
              {`首字 TTFT · ${primaryTtftCaption}`}
            </Text>
            <Text
              selectable
              style={{
                color: primaryTtft === null ? theme.colors.foregroundMuted : theme.colors.foreground,
                fontSize: 16,
                lineHeight: 22,
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
              }}
            >
              {formatDuration(primaryTtft)}
            </Text>
            {latency.averageTtftMs !== null && latency.lastTurnTtftMs !== null && latency.ttftSamples > 1 ? (
              <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
                {`均值 ${formatDuration(latency.averageTtftMs)}`}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

export function TimeDistributionSection({
  snapshot,
  preferences,
  theme,
}: {
  snapshot: AgentStatsSnapshot;
  preferences: Preferences;
  theme: PluginTheme;
}) {
  const { timeSplit } = snapshot;
  const hasTime = timeSplit.observedWallMs !== null;
  if (!hasTime && preferences.missingValues === "hide") return null;

  const modelPct = timeSplit.modelShare === null ? 0 : Math.round(timeSplit.modelShare * 100);
  const toolPct = timeSplit.toolShare === null ? 0 : Math.round(timeSplit.toolShare * 100);
  const permPct = timeSplit.permissionShare === null ? 0 : Math.round(timeSplit.permissionShare * 100);
  const showParallelNote =
    timeSplit.toolCumulativeMs !== null &&
    timeSplit.toolWallMs !== null &&
    timeSplit.toolCumulativeMs > timeSplit.toolWallMs + 100;

  return (
    <View style={{ gap: 7 }}>
      <SectionHeader
        title="时间占比分布"
        trailing={hasTime ? `总活跃 ${formatDuration(timeSplit.observedWallMs)}` : "未采集"}
        theme={theme}
      />
      {hasTime && (timeSplit.observedWallMs ?? 0) > 0 ? (
        <View
          style={{
            flexDirection: "row",
            height: 7,
            borderRadius: 4,
            overflow: "hidden",
            backgroundColor: theme.colors.surface2,
            gap: 1,
          }}
        >
          {(timeSplit.modelMs ?? 0) > 0 ? (
            <View style={{ flex: timeSplit.modelMs ?? 0, backgroundColor: theme.colors.accent }} />
          ) : null}
          {(timeSplit.toolWallMs ?? 0) > 0 ? (
            <View style={{ flex: timeSplit.toolWallMs ?? 0, backgroundColor: theme.colors.foregroundMuted }} />
          ) : null}
          {(timeSplit.permissionMs ?? 0) > 0 ? (
            <View style={{ flex: timeSplit.permissionMs ?? 0, backgroundColor: theme.colors.statusWarning }} />
          ) : null}
        </View>
      ) : null}

      {hasTime ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
          <LegendDot color={theme.colors.accent} label={`模型 ${modelPct}%`} value={formatDuration(timeSplit.modelMs)} theme={theme} />
          <LegendDot color={theme.colors.foregroundMuted} label={`工具 ${toolPct}%`} value={formatDuration(timeSplit.toolWallMs)} theme={theme} />
          {(timeSplit.permissionMs ?? 0) > 0 ? (
            <LegendDot color={theme.colors.statusWarning} label={`授权 ${permPct}%`} value={formatDuration(timeSplit.permissionMs)} theme={theme} />
          ) : null}
        </View>
      ) : null}

      {showParallelNote ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums"] }}>
          {`并行工具累计耗时 ${formatDuration(timeSplit.toolCumulativeMs)}`}
        </Text>
      ) : null}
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
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{label}</Text>
      <Text selectable style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
        {value}
      </Text>
    </View>
  );
}

function formatToolDurationText(tool: ToolStat, detailed: boolean): string {
  if (tool.avgMs === null) return "未计时";
  if (detailed) return `${formatDuration(tool.totalMs)}（均 ${formatDuration(tool.avgMs)}）`;
  return formatDuration(tool.totalMs);
}

export function ToolHealthSection({
  snapshot,
  preferences,
  theme,
  limit,
}: {
  snapshot: AgentStatsSnapshot;
  preferences: Preferences;
  theme: PluginTheme;
  limit?: number;
}) {
  const { counts, toolBreakdown } = snapshot;
  const hasTools = counts.tools > 0 || toolBreakdown.length > 0;
  if (!hasTools && preferences.missingValues === "hide") return null;

  const displayed: ToolStat[] = limit === undefined ? toolBreakdown : toolBreakdown.slice(0, limit);
  const statusSummaryParts = [`${counts.tools} 次${snapshot.partial ? "（部分）" : ""}`];
  if (counts.toolsFailed > 0) statusSummaryParts.push(`失败 ${counts.toolsFailed}`);
  if (counts.toolsCanceled > 0) statusSummaryParts.push(`取消 ${counts.toolsCanceled}`);

  return (
    <View style={{ gap: 7 }}>
      <SectionHeader title="工具健康度" trailing={hasTools ? statusSummaryParts.join(" · ") : "未采集"} theme={theme} />
      {displayed.length > 0 ? (
        <View style={{ gap: 5 }}>
          {displayed.map((tool) => (
            <View
              key={tool.name}
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17, flexShrink: 1 }}>
                  {tool.name}
                </Text>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
                  {`${tool.count} 次`}
                </Text>
                {tool.failed > 0 ? (
                  <Text style={{ color: theme.colors.statusDanger, fontSize: 11, lineHeight: 16, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                    {`${tool.failed} 失败`}
                  </Text>
                ) : null}
                {tool.truncated > 0 ? (
                  <Text style={{ color: theme.colors.statusWarning, fontSize: 11, lineHeight: 16 }}>
                    截断
                  </Text>
                ) : null}
              </View>
              <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17, fontVariant: ["tabular-nums"] }}>
                {formatToolDurationText(tool, limit === undefined)}
              </Text>
            </View>
          ))}
          {limit !== undefined && toolBreakdown.length > limit ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
              {`其余 ${toolBreakdown.length - limit} 种工具可在侧栏详情查看`}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function NativeMetricsSection({
  snapshot,
  theme,
}: {
  snapshot: AgentStatsSnapshot;
  theme: PluginTheme;
}) {
  if (snapshot.nativeMetrics.length === 0) return null;
  return (
    <View style={{ gap: 6 }}>
      <SectionHeader title="提供方原生指标" theme={theme} />
      <View style={{ gap: 5 }}>
        {snapshot.nativeMetrics.map((metric) => (
          <View
            key={`${metric.label}:${metric.value}`}
            style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}
          >
            <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17, flexShrink: 1 }}>
              {metric.label}
            </Text>
            <Text
              selectable
              style={{
                color: metric.tone && metric.tone !== "default" ? toneColor(theme, metric.tone) : theme.colors.foreground,
                fontSize: 12,
                lineHeight: 17,
                fontVariant: ["tabular-nums"],
              }}
            >
              {metric.value}
            </Text>
          </View>
        ))}
      </View>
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
}: {
  snapshot: AgentStatsSnapshot;
  theme: PluginTheme;
}) {
  if (snapshot.recentTurns.length === 0) return null;
  return (
    <View style={{ gap: 8 }}>
      <SectionHeader title="最近轮次明细" trailing={`共 ${snapshot.recentTurns.length} 轮`} theme={theme} />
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
              gap: 4,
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

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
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
          </View>
        ))}
      </View>
    </View>
  );
}
