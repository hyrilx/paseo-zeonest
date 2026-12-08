import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type {
  EvaluatedAvailableReport,
  EvaluatedUsageBalance,
  UsageTone,
} from "../../shared/evaluate";
import { getUsageIcon, type UsageIconId } from "../../shared/icons";

export interface UsagePreviewCardProps {
  name: string;
  icon: UsageIconId;
  report: EvaluatedAvailableReport;
  accountLabel: string | null;
  theme: PluginTheme;
}

function toneColor(tone: UsageTone | undefined, theme: PluginTheme): string {
  if (tone === "danger") return theme.colors.statusDanger;
  if (tone === "warning") return theme.colors.statusWarning;
  if (tone === "ok") return theme.colors.statusSuccess;
  return theme.colors.accent;
}

function formatAmount(value: number, unit: EvaluatedUsageBalance["unit"]): string {
  const formatted =
    Math.abs(value) >= 1000
      ? value.toLocaleString(undefined, { maximumFractionDigits: 2 })
      : Number.isInteger(value)
        ? String(value)
        : value.toFixed(2);
  if (unit === "usd") return `$${formatted}`;
  if (unit === "credits") return `${formatted} credits`;
  if (unit === "requests") return `${formatted} req`;
  return `${formatted} tok`;
}

function formatBalanceText(balance: EvaluatedUsageBalance): { text: string; pct: number | null } {
  const { used, remaining, limit, unit } = balance;
  if (typeof limit === "number" && limit > 0) {
    const resolvedUsed =
      typeof used === "number" ? used : typeof remaining === "number" ? limit - remaining : null;
    const pct = resolvedUsed !== null ? Math.min(100, Math.max(0, (resolvedUsed / limit) * 100)) : null;
    const usedText = resolvedUsed !== null ? formatAmount(resolvedUsed, unit) : "—";
    return { text: `${usedText} / ${formatAmount(limit, unit)}`, pct };
  }
  if (typeof remaining === "number") {
    return { text: `剩余 ${formatAmount(remaining, unit)}`, pct: null };
  }
  if (typeof used === "number") {
    return { text: formatAmount(used, unit), pct: null };
  }
  return { text: "—", pct: null };
}

function formatResetPreview(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const diffMs = ms - Date.now();
  const absMin = Math.max(1, Math.round(Math.abs(diffMs) / 60_000));
  let rel: string;
  if (absMin < 60) {
    rel = `${absMin} 分钟`;
  } else if (absMin < 1440) {
    const h = Math.floor(absMin / 60);
    const m = absMin % 60;
    rel = m > 0 ? `${h} 小时 ${m} 分` : `${h} 小时`;
  } else {
    const d = Math.floor(absMin / 1440);
    const h = Math.floor((absMin % 1440) / 60);
    rel = h > 0 ? `${d} 天 ${h} 小时` : `${d} 天`;
  }
  const dateStr = new Date(ms).toLocaleString(undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return diffMs >= 0 ? `${rel}后重置 · ${dateStr}` : `已过重置时间 · ${dateStr}`;
}

export function UsagePreviewCard({
  name,
  icon,
  report,
  accountLabel,
  theme,
}: UsagePreviewCardProps) {
  const iconDef = getUsageIcon(icon);
  const balances = report.balances ?? [];
  const details = report.details ?? [];
  const empty = report.windows.length === 0 && balances.length === 0 && details.length === 0;

  return (
    <View
      style={{
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        padding: 14,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon icon={{ svg: iconDef.svg }} size={15} color={theme.colors.foregroundMuted} />
        <Text
          numberOfLines={1}
          style={{
            color: theme.colors.foreground,
            fontSize: 14,
            fontWeight: "600",
            flexShrink: 1,
          }}
        >
          {name.trim() || "未命名策略"}
        </Text>
        {report.planLabel ? (
          <View
            style={{
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: 6,
              backgroundColor: theme.colors.surface2,
              borderWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
              {report.planLabel}
            </Text>
          </View>
        ) : null}
        <View style={{ flex: 1 }} />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View
            style={{
              width: 7,
              height: 7,
              borderRadius: 4,
              backgroundColor: theme.colors.statusSuccess,
            }}
          />
          <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>Paseo 预览</Text>
        </View>
      </View>

      {empty ? (
        <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
          尚未配置进度条、余额或明细项；添加指标后此处将实时显示 Paseo 用量卡片效果。
        </Text>
      ) : null}

      {report.windows.length > 0 || balances.length > 0 ? (
        <View style={{ gap: 10 }}>
          {report.windows.map((win) => {
            const pct = typeof win.usedPct === "number" ? Math.min(100, Math.max(0, win.usedPct)) : null;
            const barColor = toneColor(win.tone, theme);
            const resetLine = formatResetPreview(win.resetsAt);
            return (
              <View key={win.id} style={{ gap: 4 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      fontSize: 13,
                      fontWeight: "500",
                      color: theme.colors.foreground,
                    }}
                  >
                    {win.label}
                    {win.shortLabel ? ` (${win.shortLabel})` : ""}
                  </Text>
                  <Text style={{ fontSize: 13, color: theme.colors.foreground, fontWeight: "500" }}>
                    {pct !== null ? `${Math.round(pct)}% 已用` : "—"}
                  </Text>
                </View>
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
                      width: `${pct ?? 0}%`,
                      height: "100%",
                      borderRadius: 3,
                      backgroundColor: barColor,
                    }}
                  />
                </View>
                {resetLine ? (
                  <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                    {resetLine}
                  </Text>
                ) : null}
              </View>
            );
          })}

          {balances.map((bal) => {
            const { text, pct } = formatBalanceText(bal);
            const barColor = toneColor(bal.tone, theme);
            const resetLine = formatResetPreview(bal.resetsAt);
            return (
              <View key={bal.id} style={{ gap: 4 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      fontSize: 13,
                      fontWeight: "500",
                      color: theme.colors.foreground,
                    }}
                  >
                    {bal.label}
                  </Text>
                  <Text style={{ fontSize: 13, color: theme.colors.foreground }}>{text}</Text>
                </View>
                {pct !== null ? (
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
                        width: `${pct}%`,
                        height: "100%",
                        borderRadius: 3,
                        backgroundColor: barColor,
                      }}
                    />
                  </View>
                ) : null}
                {resetLine ? (
                  <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                    {resetLine}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}

      {details.length > 0 ? (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            paddingTop: 8,
            gap: 4,
          }}
        >
          {details.map((detail) => (
            <View
              key={detail.id}
              style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
            >
              <Text numberOfLines={1} style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
                {detail.label}
              </Text>
              <Text numberOfLines={1} style={{ fontSize: 12, color: theme.colors.foreground }}>
                {detail.value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {accountLabel ? (
        <Text numberOfLines={1} style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
          {accountLabel}
        </Text>
      ) : null}
    </View>
  );
}
