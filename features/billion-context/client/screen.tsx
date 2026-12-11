import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { openExternalUrl, useRpc, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { ExternalLink, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import {
  errorMessage,
  readDashboardOverview,
  resolveDashboard,
  screenId,
  type BiliOverviewPayload,
} from "../shared/contracts";
import type { ServiceStatus } from "../shared/managed-contracts";
import { DiagnosticsTabSection } from "./diagnostics-section";
import { formatClockTime } from "./format";
import { OverviewTabSection } from "./overview-section";
import { phaseTone, SERVICE_PHASE_LABELS, useManagedService } from "./service-controls";
import { SessionsTabSection } from "./sessions-section";
import { ActionButton, SegmentedTabs, StatusBadge } from "./ui-primitives";

const AUTO_REFRESH_INTERVAL_MS = 5000;

type ActiveTab = "overview" | "sessions" | "diagnostics";

export interface DashboardScreenProps extends PluginScreenProps {
  onOpenSettings?: () => void;
}

export function DashboardSidebar({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="ChartPie"
      label="Billion Context"
      active={currentScreen?.screenId === screenId}
      onPress={() => openScreen({ screenId })}
    />
  );
}

export function DashboardScreen(props: DashboardScreenProps) {
  return <DashboardPage key={props.host.id} {...props} />;
}

function DashboardPage({ theme, layout, host, params, navigation, onOpenSettings }: DashboardScreenProps) {
  const fetchOverview = useRpc(readDashboardOverview);
  const resolveUrl = useRpc(resolveDashboard);
  const rpcRef = useRef({ fetchOverview, resolveUrl });
  rpcRef.current = { fetchOverview, resolveUrl };

  const [activeTab, setActiveTab] = useState<ActiveTab>("overview");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [overview, setOverview] = useState<BiliOverviewPayload | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState("");
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [openingDashboard, setOpeningDashboard] = useState(false);
  const [openDashboardError, setOpenDashboardError] = useState("");
  const [fallbackDashboardUrl, setFallbackDashboardUrl] = useState("");
  const [dismissedSessionErrorKey, setDismissedSessionErrorKey] = useState("");

  const mounted = useRef(true);
  const overviewSeq = useRef(0);
  const lastPhaseRef = useRef<ServiceStatus["phase"] | null>(null);

  const loadOverview = useCallback(async (silent = false) => {
    const seq = ++overviewSeq.current;
    if (!silent) setOverviewLoading(true);
    setOverviewError("");
    try {
      const next = await rpcRef.current.fetchOverview({});
      if (!mounted.current || seq !== overviewSeq.current) return;
      setOverview(next);
      setLastUpdatedAt(Date.now());
    } catch (failure) {
      if (!mounted.current || seq !== overviewSeq.current) return;
      setOverviewError(errorMessage(failure));
    } finally {
      if (mounted.current && seq === overviewSeq.current && !silent) {
        setOverviewLoading(false);
      }
    }
  }, []);

  const serviceController = useManagedService((nextStatus) => {
    const prevPhase = lastPhaseRef.current;
    lastPhaseRef.current = nextStatus.phase;
    if (nextStatus.phase === "running") {
      if (prevPhase !== "running") {
        void loadOverview(false);
      }
    } else {
      overviewSeq.current++;
      setOverview(null);
      setOverviewError("");
      setOverviewLoading(false);
    }
  });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      overviewSeq.current++;
    };
  }, []);

  const serviceRunning = serviceController.status?.phase === "running";

  useEffect(() => {
    if (!serviceRunning || !autoRefresh || activeTab !== "overview") return;
    const timer = setInterval(() => {
      void loadOverview(true);
    }, AUTO_REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [activeTab, autoRefresh, loadOverview, serviceRunning]);

  async function handleOpenFullDashboard() {
    if (openingDashboard) return;
    setOpeningDashboard(true);
    setOpenDashboardError("");
    try {
      let url = overview?.dashboardUrl;
      if (!url) {
        const resolved = await rpcRef.current.resolveUrl({});
        url = resolved.url;
      }
      setFallbackDashboardUrl(url);
      await openExternalUrl(url);
    } catch (failure) {
      setOpenDashboardError(errorMessage(failure));
    } finally {
      if (mounted.current) setOpeningDashboard(false);
    }
  }

  const sessionErrorKey = `${params.sessionError ?? ""}:${params.openedAt ?? ""}`;
  const showSessionError = Boolean(params.sessionError && dismissedSessionErrorKey !== sessionErrorKey);
  const serviceStatus = serviceController.status;
  const headerVersion = overview?.version ?? serviceStatus?.version;
  const upstreamAlertCount = Array.isArray(overview?.alerts) ? overview.alerts.length : 0;

  return (
    <ScrollView
      contentContainerStyle={{
        padding: layout.compact ? 14 : 22,
        gap: 16,
        backgroundColor: theme.colors.surface0,
      }}
    >
      {/* Page Header */}
      <View
        style={{
          flexDirection: layout.compact ? "column" : "row",
          alignItems: layout.compact ? "stretch" : "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <View style={{ gap: 6, flexShrink: 1 }}>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <Text style={{ fontSize: layout.compact ? 20 : 22, fontWeight: "700", color: theme.colors.foreground }}>
              Billion Context
            </Text>
            {serviceStatus ? (
              <StatusBadge
                theme={theme}
                dot
                tone={phaseTone(serviceStatus.phase)}
                label={
                  serviceStatus.phase === "running" && serviceStatus.port
                    ? `${SERVICE_PHASE_LABELS.running} · :${serviceStatus.port}`
                    : SERVICE_PHASE_LABELS[serviceStatus.phase]
                }
              />
            ) : null}
            {headerVersion ? <StatusBadge theme={theme} tone="neutral" label={`v${headerVersion}`} /> : null}
          </View>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
            {lastUpdatedAt
              ? `全局压缩总览与托管服务管理 · 上次刷新 ${formatClockTime(lastUpdatedAt)}`
              : "全局压缩总览与托管 Bili 服务管理（覆盖内存与磁盘上的所有会话）"}
          </Text>
        </View>

        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <ActionButton
            testID="billion-open-dashboard-btn"
            theme={theme}
            compact={layout.compact}
            icon="ExternalLink"
            variant="primary"
            label={openingDashboard ? "打开中…" : "打开完整 Dashboard"}
            disabled={openingDashboard || !serviceRunning}
            onPress={() => { void handleOpenFullDashboard(); }}
          />
          <ActionButton
            testID="billion-auto-refresh-toggle"
            theme={theme}
            compact={layout.compact}
            icon={autoRefresh ? "Pause" : "Play"}
            variant="secondary"
            label={autoRefresh ? "自动刷新 5s" : "已暂停刷新"}
            onPress={() => setAutoRefresh((prev) => !prev)}
          />
          <ActionButton
            testID="billion-manual-refresh-btn"
            theme={theme}
            compact={layout.compact}
            icon="RefreshCw"
            variant="secondary"
            label="刷新"
            disabled={!serviceRunning || overviewLoading}
            onPress={() => { void loadOverview(false); }}
          />
          {onOpenSettings ? (
            <ActionButton
              testID="billion-open-settings-btn"
              theme={theme}
              compact={layout.compact}
              icon="Settings"
              variant="ghost"
              label="启动器配置"
              onPress={onOpenSettings}
            />
          ) : null}
        </View>
      </View>

      {/* External Dashboard open error + direct link fallback */}
      {openDashboardError ? (
        <View
          style={{
            padding: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.statusDanger,
            backgroundColor: theme.colors.surface1,
            gap: 6,
          }}
        >
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
            {`打开完整 Dashboard 失败：${openDashboardError}`}
          </Text>
          {fallbackDashboardUrl ? (
            <ExternalLink href={fallbackDashboardUrl} accessibilityLabel="在外部浏览器打开完整 Dashboard">
              <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                点此在浏览器手动打开：{fallbackDashboardUrl}
              </Text>
            </ExternalLink>
          ) : null}
        </View>
      ) : null}

      {/* Direct link hint when browserOrigin is configured or user wants copyable/direct link */}
      {serviceRunning && overview?.dashboardUrl ? (
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>完整 Web Dashboard 地址：</Text>
          <ExternalLink href={overview.dashboardUrl} accessibilityLabel="在外部浏览器打开 Billion Context 完整 Dashboard">
            <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: "500" }}>
              {overview.dashboardUrl}
            </Text>
          </ExternalLink>
        </View>
      ) : null}

      {/* Session Command Center error feedback banner */}
      {showSessionError ? (
        <View
          testID="billion-session-command-error"
          style={{
            padding: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.statusDanger,
            backgroundColor: theme.colors.surface1,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ color: theme.colors.statusDanger, fontSize: 13, fontWeight: "600" }}>
              无法直接打开当前会话详情
            </Text>
            <ActionButton
              theme={theme}
              variant="ghost"
              label="关闭提示"
              onPress={() => setDismissedSessionErrorKey(sessionErrorKey)}
            />
          </View>
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 18 }}>
            {params.sessionError}
          </Text>
          {params.sessionUrl ? (
            <ExternalLink href={params.sessionUrl} accessibilityLabel="手动在外部浏览器打开会话详情">
              <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
                点此手动在浏览器打开：{params.sessionUrl}
              </Text>
            </ExternalLink>
          ) : null}
        </View>
      ) : null}

      {/* Segmented Navigation */}
      <SegmentedTabs
        theme={theme}
        active={activeTab}
        onChange={setActiveTab}
        tabs={[
          { id: "overview", label: "总览", icon: "ChartPie" },
          {
            id: "sessions",
            label: "全部会话",
            icon: "List",
            badge: overview ? String(overview.overview.sessions) : undefined,
          },
          {
            id: "diagnostics",
            label: "上游与日志",
            icon: "Terminal",
            alert: upstreamAlertCount > 0,
          },
        ]}
      />

      {activeTab === "overview" ? (
        <OverviewTabSection
          theme={theme}
          compact={layout.compact}
          hostId={host.id}
          serviceController={serviceController}
          overview={overview}
          overviewLoading={overviewLoading}
          overviewError={overviewError}
          navigation={navigation}
          onViewAllSessions={() => setActiveTab("sessions")}
          onRetryOverview={() => { void loadOverview(false); }}
        />
      ) : null}

      {activeTab === "sessions" ? (
        <SessionsTabSection
          theme={theme}
          compact={layout.compact}
          hostId={host.id}
          serviceRunning={serviceRunning}
          navigation={navigation}
        />
      ) : null}

      {activeTab === "diagnostics" ? (
        <DiagnosticsTabSection
          theme={theme}
          compact={layout.compact}
          serviceRunning={serviceRunning}
        />
      ) : null}
    </ScrollView>
  );
}
