import { Text, View } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import type { BiliOverviewPayload, BiliProtocolRow } from "../shared/contracts";
import {
  buildMetricCards,
  extractOverviewBanners,
  formatHitCell,
  formatTokens,
  formatUsd,
  NONE,
  type MetricCardModel,
  type OverviewBanner,
} from "./format";
import { ManagedServicePanel, type ManagedServiceController, type SystemMetaOverlay } from "./service-controls";
import { SessionListView } from "./sessions-section";
import { ActionButton, SectionCard, StatusBadge } from "./ui-primitives";

function bannerColor(theme: PluginSurfaceProps["theme"], severity: OverviewBanner["severity"]): string {
  if (severity === "danger") return theme.colors.statusDanger;
  if (severity === "warning") return theme.colors.statusWarning;
  return theme.colors.accent;
}

function metricValueColor(theme: PluginSurfaceProps["theme"], tone: MetricCardModel["tone"]): string {
  if (tone === "success") return theme.colors.statusSuccess;
  if (tone === "danger") return theme.colors.statusDanger;
  return theme.colors.foreground;
}

function savedNetColor(theme: PluginSurfaceProps["theme"], value: number): string {
  if (value > 0) return theme.colors.statusSuccess;
  if (value < 0) return theme.colors.statusDanger;
  return theme.colors.foregroundMuted;
}

function BannerList({
  theme,
  banners,
}: {
  theme: PluginSurfaceProps["theme"];
  banners: readonly OverviewBanner[];
}) {
  if (banners.length === 0) return null;
  return (
    <View testID="billion-overview-banners" style={{ gap: 8 }}>
      {banners.map((banner) => {
        const stripe = bannerColor(theme, banner.severity);
        return (
          <View
            key={banner.id}
            style={{
              padding: 12,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: stripe,
              borderLeftWidth: 4,
              backgroundColor: theme.colors.surface1,
              gap: 3,
            }}
          >
            <Text style={{ color: stripe, fontSize: 13, fontWeight: "600" }}>{banner.title}</Text>
            {banner.detail ? (
              <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 18 }}>
                {banner.detail}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function MetricCardsGrid({
  theme,
  compact,
  cards,
}: {
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  cards: readonly MetricCardModel[];
}) {
  return (
    <View testID="billion-metric-grid" style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {cards.map((card) => (
          <View
            key={card.id}
            testID={`billion-stat-${card.id}`}
            style={{
              flexGrow: 1,
              flexBasis: compact ? "46%" : "18%",
              minWidth: compact ? 140 : 185,
              padding: 12,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              gap: 4,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "500" }}>
              {card.label}
            </Text>
            <Text
              style={{
                color: metricValueColor(theme, card.tone),
                fontSize: compact ? 18 : 20,
                fontWeight: "700",
              }}
              numberOfLines={1}
            >
              {card.value}
            </Text>
            {card.sub ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                {card.sub}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
        带 ≈ 的金额按当前模型列表价实时估算，只用于判断压缩是否回本，不是账单。
      </Text>
    </View>
  );
}

function ProtocolTable({
  theme,
  compact,
  rows,
}: {
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  rows: readonly BiliProtocolRow[];
}) {
  const sorted = [...rows].sort((a, b) => b.sessions - a.sessions || b.requests - a.requests);
  if (sorted.length === 0) {
    return <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>暂无协议分布数据</Text>;
  }

  if (compact) {
    return (
      <View style={{ gap: 8 }}>
        {sorted.map((row) => (
          <View
            key={row.protocol}
            style={{
              padding: 10,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
              gap: 6,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <StatusBadge theme={theme} tone="accent" label={row.protocol} />
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                {`${row.sessions} 会话 · ${row.requests ? formatTokens(row.requests) : NONE} 请求`}
              </Text>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                {`输入 ${row.inputTokens ? formatTokens(row.inputTokens) : NONE}`}
              </Text>
              <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                {`缓存 ${row.cachedTokens ? formatTokens(row.cachedTokens) : NONE}`}
              </Text>
              <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                {`命中 ${formatHitCell(row)}`}
              </Text>
              <Text style={{ color: savedNetColor(theme, row.savedNet), fontSize: 12, fontWeight: "600" }}>
                {`净省 ${row.savedNet ? formatTokens(row.savedNet) : NONE}${row.savedUsd !== null && row.savedUsd !== undefined ? ` (≈${formatUsd(row.savedUsd)})` : ""}`}
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                {`折叠 ${row.folds ? formatTokens(row.folds) : NONE}`}
              </Text>
            </View>
          </View>
        ))}
      </View>
    );
  }

  return (
    <View style={{ gap: 6 }}>
      <View
        style={{
          flexDirection: "row",
          paddingVertical: 6,
          paddingHorizontal: 8,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          gap: 8,
        }}
      >
        <Text style={{ flex: 1.2, color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>协议</Text>
        <Text style={{ flex: 0.7, color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", textAlign: "right" }}>会话</Text>
        <Text style={{ flex: 0.8, color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", textAlign: "right" }}>请求</Text>
        <Text style={{ flex: 0.9, color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", textAlign: "right" }}>输入 token</Text>
        <Text style={{ flex: 0.9, color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", textAlign: "right" }}>缓存命中</Text>
        <Text style={{ flex: 1.6, color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", textAlign: "right" }}>命中率</Text>
        <Text style={{ flex: 1.1, color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", textAlign: "right" }}>净节省</Text>
        <Text style={{ flex: 0.7, color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", textAlign: "right" }}>折叠</Text>
      </View>
      {sorted.map((row) => (
        <View
          key={row.protocol}
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingVertical: 8,
            paddingHorizontal: 8,
            borderRadius: 8,
            backgroundColor: theme.colors.surface0,
            gap: 8,
          }}
        >
          <View style={{ flex: 1.2, alignItems: "flex-start" }}>
            <StatusBadge theme={theme} tone="accent" label={row.protocol} />
          </View>
          <Text style={{ flex: 0.7, color: theme.colors.foreground, fontSize: 12, textAlign: "right" }}>
            {String(row.sessions)}
          </Text>
          <Text style={{ flex: 0.8, color: theme.colors.foreground, fontSize: 12, textAlign: "right" }}>
            {row.requests ? formatTokens(row.requests) : NONE}
          </Text>
          <Text style={{ flex: 0.9, color: theme.colors.foreground, fontSize: 12, textAlign: "right" }}>
            {row.inputTokens ? formatTokens(row.inputTokens) : NONE}
          </Text>
          <Text style={{ flex: 0.9, color: theme.colors.foreground, fontSize: 12, textAlign: "right" }}>
            {row.cachedTokens ? formatTokens(row.cachedTokens) : NONE}
          </Text>
          <Text style={{ flex: 1.6, color: theme.colors.foreground, fontSize: 12, textAlign: "right" }} numberOfLines={1}>
            {formatHitCell(row)}
          </Text>
          <View style={{ flex: 1.1, alignItems: "flex-end" }}>
            <Text style={{ color: savedNetColor(theme, row.savedNet), fontSize: 12, fontWeight: "600" }}>
              {row.savedNet ? formatTokens(row.savedNet) : NONE}
            </Text>
            {row.savedUsd !== null && row.savedUsd !== undefined ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
                {`${row.savedUsd >= 0 ? "≈ " : ""}${formatUsd(row.savedUsd)}`}
              </Text>
            ) : null}
          </View>
          <Text style={{ flex: 0.7, color: theme.colors.foreground, fontSize: 12, textAlign: "right" }}>
            {row.folds ? formatTokens(row.folds) : NONE}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function OverviewTabSection({
  theme,
  compact,
  hostId,
  serviceController,
  overview,
  overviewLoading,
  overviewError,
  navigation,
  onViewAllSessions,
  onRetryOverview,
}: {
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  hostId: string;
  serviceController: ManagedServiceController;
  overview: BiliOverviewPayload | null;
  overviewLoading: boolean;
  overviewError: string;
  navigation?: PluginSurfaceProps["navigation"];
  onViewAllSessions: () => void;
  onRetryOverview: () => void;
}) {
  const banners = overview ? extractOverviewBanners(overview) : [];
  const systemMeta: SystemMetaOverlay | undefined = overview
    ? {
        version: overview.version,
        commit: overview.commit,
        diskVersion: overview.diskVersion,
        stale: overview.stale,
        laneOrigin: overview.origin,
        inFlight: overview.inFlight,
        blindTunnelsTotal: overview.blindTunnels?.total,
      }
    : undefined;

  const isRunning = serviceController.status?.phase === "running";

  return (
    <View style={{ gap: 16 }}>
      <BannerList theme={theme} banners={banners} />

      <ManagedServicePanel
        theme={theme}
        compact={compact}
        controller={serviceController}
        systemMeta={systemMeta}
      />

      {isRunning ? null : (
        <SectionCard
          testID="billion-overview-stopped-card"
          theme={theme}
          title="全局压缩总览"
          subtitle="覆盖内存与磁盘上的所有会话"
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
            托管 Bili 服务当前未处于运行状态。启动服务后，此处将自动展示全局会话指标、压缩回本、按协议分布与最近活跃会话。
          </Text>
        </SectionCard>
      )}

      {isRunning && overviewError ? (
        <SectionCard
          theme={theme}
          title="总览数据读取失败"
          trailing={
            <ActionButton
              theme={theme}
              compact={compact}
              icon="RefreshCw"
              variant="secondary"
              label="重试读取"
              onPress={onRetryOverview}
            />
          }
        >
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12, lineHeight: 18 }}>
            {overviewError}
          </Text>
        </SectionCard>
      ) : null}

      {isRunning && !overview && overviewLoading ? (
        <SectionCard theme={theme} title="全局压缩总览" subtitle="覆盖内存与磁盘上的所有会话">
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>正在从托管 Bili 服务加载总览数据…</Text>
        </SectionCard>
      ) : null}

      {isRunning && overview ? (
        <>
          <MetricCardsGrid
            theme={theme}
            compact={compact}
            cards={buildMetricCards(overview.overview)}
          />

          <SectionCard
            testID="billion-protocol-card"
            theme={theme}
            title="按协议分布"
            subtitle="各模型协议的会话数、缓存命中率、命中率代价与净节省"
          >
            <ProtocolTable theme={theme} compact={compact} rows={overview.overview.byProtocol} />
          </SectionCard>

          <SectionCard
            testID="billion-recent-sessions-card"
            theme={theme}
            title="最近活跃会话"
            subtitle={
              overview.overview.hiddenEmpty > 0
                ? `展示最近 ${overview.overview.recent.length} 条 · 另有 ${overview.overview.hiddenEmpty} 个空会话已隐藏`
                : `展示最近 ${overview.overview.recent.length} 条活跃与历史会话`
            }
            trailing={
              <ActionButton
                theme={theme}
                compact={compact}
                icon="ArrowRight"
                variant="secondary"
                label="查看全部"
                onPress={onViewAllSessions}
              />
            }
          >
            <SessionListView
              theme={theme}
              compact={compact}
              hostId={hostId}
              sessions={overview.overview.recent}
              dashboardOrigin={overview.dashboardOrigin}
              paseoLinks={overview.paseoLinks}
              navigation={navigation}
              emptyLabel="暂无活跃会话记录，发起 Pi 对话后将自动出现在这里"
            />
          </SectionCard>
        </>
      ) : null}
    </View>
  );
}
