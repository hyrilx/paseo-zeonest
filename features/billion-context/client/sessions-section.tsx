import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { openExternalUrl, useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { copyText, ExternalLink, TextInput } from "@getpaseo/plugin/client/ui";
import {
  dashboardUrl,
  errorMessage,
  listBiliSessions,
  type BiliSessionSummary,
  type BiliSessionsPage,
  type PaseoAgentLink,
} from "../shared/contracts";
import {
  formatHitCell,
  formatHost,
  formatRelativeTime,
  formatSwitches,
  formatTokens,
  formatUsd,
  isLiveSession,
  NONE,
  sessionContextTokens,
  sessionDisplayName,
} from "./format";
import { ActionButton, FilterChip, SectionCard, StatusBadge } from "./ui-primitives";

function savedColor(theme: PluginSurfaceProps["theme"], saved: number): string {
  if (saved > 0) return theme.colors.statusSuccess;
  if (saved < 0) return theme.colors.statusDanger;
  return theme.colors.foregroundMuted;
}

function sessionSavedValue(session: BiliSessionSummary): number {
  if (session.netSaved !== null && session.netSaved !== undefined) return session.netSaved;
  return session.tokensSaved || 0;
}

function SessionBadges({
  theme,
  session,
}: {
  theme: PluginSurfaceProps["theme"];
  session: BiliSessionSummary;
}) {
  const live = isLiveSession(session);
  let lane: string | null = null;
  if (session.engineLane === "inline") lane = "inline";
  else if (session.engineLane === "server") lane = "srv";
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
      {live ? <StatusBadge theme={theme} tone="success" dot label="运行中" /> : null}
      {session.parentSessionId ? <StatusBadge theme={theme} tone="accent" label="子会话" /> : null}
      {session.protocol ? <StatusBadge theme={theme} tone="neutral" label={session.protocol} /> : null}
      {session.clientHint ? <StatusBadge theme={theme} tone="neutral" label={session.clientHint} /> : null}
      {lane ? <StatusBadge theme={theme} tone="neutral" label={lane} /> : null}
      {session.selfHeal ? <StatusBadge theme={theme} tone="warning" label="自愈" /> : null}
      {session.autoModeForge ? <StatusBadge theme={theme} tone="accent" label="Forge" /> : null}
      {session.keepalive?.pingCount ? (
        <StatusBadge theme={theme} tone="accent" label={`保活×${session.keepalive.pingCount}`} />
      ) : null}
    </View>
  );
}

function SessionMetricCell({
  theme,
  label,
  value,
  sub,
  color,
}: {
  theme: PluginSurfaceProps["theme"];
  label: string;
  value: string;
  sub?: string;
  color?: string;
}) {
  return (
    <View style={{ minWidth: 68, gap: 1 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>{label}</Text>
      <Text style={{ color: color ?? theme.colors.foreground, fontSize: 12, fontWeight: "600" }} numberOfLines={1}>
        {value}
      </Text>
      {sub ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }} numberOfLines={1}>
          {sub}
        </Text>
      ) : null}
    </View>
  );
}

export function SessionListView({
  theme,
  compact,
  hostId,
  sessions,
  dashboardOrigin,
  paseoLinks,
  navigation,
  emptyLabel = "暂无会话数据",
}: {
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  hostId: string;
  sessions: readonly BiliSessionSummary[];
  dashboardOrigin: string;
  paseoLinks: Readonly<Record<string, PaseoAgentLink>>;
  navigation?: PluginSurfaceProps["navigation"];
  emptyLabel?: string;
}) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<{ id: string; url: string; message: string } | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  async function handleCopyId(id: string) {
    try {
      await copyText(id);
      setCopiedId(id);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }

  async function handleOpenDetail(sessionId: string, linkedWorkspaceId?: string) {
    const url = dashboardUrl(dashboardOrigin, sessionId);
    setOpenError(null);
    try {
      if (navigation?.openBrowser && linkedWorkspaceId) {
        navigation.openBrowser({
          url,
          workspaceId: linkedWorkspaceId,
          serverId: hostId,
        });
        return;
      }
      await openExternalUrl(url);
    } catch (failure) {
      setOpenError({ id: sessionId, url, message: errorMessage(failure) });
    }
  }

  if (sessions.length === 0) {
    return (
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, paddingVertical: 8 }}>
        {emptyLabel}
      </Text>
    );
  }

  return (
    <View style={{ gap: 10 }}>
      {openError ? (
        <View
          style={{
            padding: 10,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.statusDanger,
            backgroundColor: theme.colors.surface0,
            gap: 4,
          }}
        >
          <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
            {`打开会话详情失败：${openError.message}`}
          </Text>
          <ExternalLink href={openError.url} accessibilityLabel="手动在外部浏览器打开会话详情">
            <Text style={{ color: theme.colors.accent, fontSize: 12, fontWeight: "600" }}>
              点此手动打开：{openError.url}
            </Text>
          </ExternalLink>
        </View>
      ) : null}

      {sessions.map((session) => {
        const { name, unnamed } = sessionDisplayName(session);
        const saved = sessionSavedValue(session);
        const savedText = saved === 0 ? NONE : formatTokens(saved);
        const savedUsdSub = session.savedUsd === null || session.savedUsd === undefined
          ? undefined
          : `${session.savedUsd >= 0 ? "≈ " : ""}${formatUsd(session.savedUsd)}`;
        const hitText = formatHitCell({
          cacheHitPct: session.cacheHitPct,
          missDropNew: session.missDropNew,
          missDropComp: session.missDropComp,
          missDropTtl: session.missDropTtl,
        });
        const switchText = formatSwitches(session);
        const ctxTokens = sessionContextTokens(session);
        const link = paseoLinks[session.id];
        const canJumpAgent = Boolean(link && navigation?.openAgent);

        return (
          <View
            key={session.id}
            testID={`billion-session-row-${session.id}`}
            style={{
              padding: compact ? 10 : 12,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface0,
              gap: 8,
            }}
          >
            <View
              style={{
                flexDirection: compact ? "column" : "row",
                justifyContent: "space-between",
                alignItems: compact ? "stretch" : "flex-start",
                gap: 8,
              }}
            >
              <View style={{ flex: 1, gap: 4 }}>
                <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                  <Text
                    style={{
                      color: unnamed ? theme.colors.foregroundMuted : theme.colors.foreground,
                      fontSize: 13,
                      fontWeight: "600",
                      flexShrink: 1,
                    }}
                    numberOfLines={2}
                  >
                    {name}
                  </Text>
                  <SessionBadges theme={theme} session={session} />
                </View>
                <Text
                  selectable
                  style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}
                  numberOfLines={1}
                >
                  {`${session.id} · 上游 ${formatHost(session.upstreamOrigin)} · ${formatRelativeTime(session.lastSeen)}`}
                </Text>
              </View>

              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                {canJumpAgent && link ? (
                  <ActionButton
                    theme={theme}
                    compact={compact}
                    icon="MessageSquare"
                    variant="secondary"
                    label="跳转对话"
                    onPress={() => {
                      navigation?.openAgent({ agentId: link.agentId, serverId: hostId });
                    }}
                  />
                ) : null}
                <ActionButton
                  theme={theme}
                  compact={compact}
                  icon={navigation?.openBrowser && link ? "AppWindow" : "ExternalLink"}
                  variant="secondary"
                  label={navigation?.openBrowser && link ? "工作区详情" : "Web 详情"}
                  accessibilityLabel={
                    navigation?.openBrowser && link
                      ? `在工作区浏览器打开会话 ${name} 详情`
                      : `在浏览器打开会话 ${name} 详情`
                  }
                  onPress={() => { void handleOpenDetail(session.id, link?.workspaceId); }}
                />
                <ActionButton
                  theme={theme}
                  compact={compact}
                  icon={copiedId === session.id ? "Check" : "Copy"}
                  variant="ghost"
                  label={copiedId === session.id ? "已复制" : "复制 ID"}
                  onPress={() => { void handleCopyId(session.id); }}
                />
              </View>
            </View>

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: compact ? 10 : 14 }}>
              <SessionMetricCell theme={theme} label="请求" value={session.requests ? String(session.requests) : NONE} />
              <SessionMetricCell theme={theme} label="上下文" value={formatTokens(ctxTokens)} />
              <SessionMetricCell theme={theme} label="输入" value={session.inputTokens ? formatTokens(session.inputTokens) : NONE} />
              <SessionMetricCell
                theme={theme}
                label="净节省"
                value={savedText}
                sub={savedUsdSub}
                color={savedColor(theme, saved)}
              />
              <SessionMetricCell theme={theme} label="缓存命中率" value={hitText} />
              <SessionMetricCell theme={theme} label="切换" value={switchText} />
              <SessionMetricCell
                theme={theme}
                label="折叠 / 块"
                value={`${session.foldCount ?? 0} / ${session.blocks ?? 0}`}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

export function SessionsTabSection({
  theme,
  compact,
  hostId,
  serviceRunning,
  navigation,
}: {
  theme: PluginSurfaceProps["theme"];
  compact: boolean;
  hostId: string;
  serviceRunning: boolean;
  navigation?: PluginSurfaceProps["navigation"];
}) {
  const fetchSessions = useRpc(listBiliSessions);
  const fetchRef = useRef(fetchSessions);
  fetchRef.current = fetchSessions;

  const [queryText, setQueryText] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [protocol, setProtocol] = useState("");
  const [client, setClient] = useState("");
  const [stateFilter, setStateFilter] = useState<"" | "live" | "history">("");
  const [kindFilter, setKindFilter] = useState<"" | "top" | "child">("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<BiliSessionsPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestSeq = useRef(0);

  const load = useCallback(async (targetPage = page) => {
    if (!serviceRunning) {
      setData(null);
      setError("");
      setLoading(false);
      return;
    }
    const seq = ++requestSeq.current;
    setLoading(true);
    setError("");
    try {
      const result = await fetchRef.current({
        ...(appliedQuery ? { q: appliedQuery } : {}),
        ...(protocol ? { protocol } : {}),
        ...(client ? { client } : {}),
        ...(stateFilter ? { state: stateFilter } : {}),
        ...(kindFilter ? { kind: kindFilter } : {}),
        page: targetPage,
        pageSize: 20,
      });
      if (seq !== requestSeq.current) return;
      setData(result);
    } catch (failure) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(failure));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [appliedQuery, client, kindFilter, page, protocol, serviceRunning, stateFilter]);

  useEffect(() => {
    void load(page);
  }, [load, page]);

  function resetFilters() {
    setQueryText("");
    setAppliedQuery("");
    setProtocol("");
    setClient("");
    setStateFilter("");
    setKindFilter("");
    setPage(1);
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.total / Math.max(1, data.pageSize))) : 1;

  if (!serviceRunning) {
    return (
      <SectionCard theme={theme} title="全部会话" subtitle="搜索、筛选并打开任意会话的完整详情">
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          托管 Bili 服务当前未运行，请先切回「总览」启动服务后再检索会话列表。
        </Text>
      </SectionCard>
    );
  }

  return (
    <SectionCard
      testID="billion-sessions-tab"
      theme={theme}
      title="全部会话"
      subtitle={data ? `当前匹配 ${data.total} 条（总计 ${data.unfilteredTotal} 条）${data.hiddenEmpty > 0 ? ` · 已隐藏 ${data.hiddenEmpty} 个空会话` : ""}` : "检索全部内存与磁盘会话"}
      trailing={
        <>
          <ActionButton
            theme={theme}
            compact={compact}
            icon="RotateCcw"
            variant="ghost"
            label="重置筛选"
            onPress={resetFilters}
          />
          <ActionButton
            theme={theme}
            compact={compact}
            icon="RefreshCw"
            variant="secondary"
            label={loading ? "刷新中…" : "刷新"}
            disabled={loading}
            onPress={() => { void load(page); }}
          />
        </>
      }
    >
      <View style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>
        <TextInput
          testID="billion-sessions-search"
          value={queryText}
          onChangeText={setQueryText}
          onSubmitEditing={() => {
            setPage(1);
            setAppliedQuery(queryText.trim());
          }}
          placeholder="搜索会话标题、标签或 Session ID…"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={{
            flex: 1,
            minHeight: 36,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            color: theme.colors.foreground,
            fontSize: 13,
          }}
        />
        <ActionButton
          theme={theme}
          compact={compact}
          icon="Search"
          variant="primary"
          label="搜索"
          onPress={() => {
            setPage(1);
            setAppliedQuery(queryText.trim());
          }}
        />
      </View>

      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>状态</Text>
          {(
            [
              { value: "", label: "全部" },
              { value: "live", label: "运行中" },
              { value: "history", label: "历史" },
            ] as const
          ).map((item) => (
            <FilterChip
              key={item.value || "all-state"}
              theme={theme}
              label={item.label}
              active={stateFilter === item.value}
              onPress={() => {
                setStateFilter(item.value);
                setPage(1);
              }}
            />
          ))}
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, marginLeft: 4 }}>层级</Text>
          {(
            [
              { value: "", label: "全部" },
              { value: "top", label: "顶层会话" },
              { value: "child", label: "子会话" },
            ] as const
          ).map((item) => (
            <FilterChip
              key={item.value || "all-kind"}
              theme={theme}
              label={item.label}
              active={kindFilter === item.value}
              onPress={() => {
                setKindFilter(item.value);
                setPage(1);
              }}
            />
          ))}
        </View>

        {data && data.protocols.length > 0 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>协议</Text>
            <FilterChip
              theme={theme}
              label="全部协议"
              active={protocol === ""}
              onPress={() => {
                setProtocol("");
                setPage(1);
              }}
            />
            {data.protocols.map((proto) => (
              <FilterChip
                key={proto}
                theme={theme}
                label={proto}
                active={protocol === proto}
                onPress={() => {
                  setProtocol(proto);
                  setPage(1);
                }}
              />
            ))}
          </View>
        ) : null}

        {data && data.clients.length > 0 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>客户端</Text>
            <FilterChip
              theme={theme}
              label="全部客户端"
              active={client === ""}
              onPress={() => {
                setClient("");
                setPage(1);
              }}
            />
            {data.clients.map((item) => (
              <FilterChip
                key={item}
                theme={theme}
                label={item}
                active={client === item}
                onPress={() => {
                  setClient(item);
                  setPage(1);
                }}
              />
            ))}
          </View>
        ) : null}
      </View>

      {error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
          {error}
        </Text>
      ) : null}

      {data ? (
        <SessionListView
          theme={theme}
          compact={compact}
          hostId={hostId}
          sessions={data.sessions}
          dashboardOrigin={data.dashboardOrigin}
          paseoLinks={data.paseoLinks}
          navigation={navigation}
          emptyLabel="没有匹配当前筛选条件的会话"
        />
      ) : null}
      {!data && loading ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>正在加载会话列表…</Text>
      ) : null}

      {data && data.total > data.pageSize ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <ActionButton
            theme={theme}
            compact={compact}
            variant="secondary"
            label="上一页"
            disabled={loading || page <= 1}
            onPress={() => setPage((p) => Math.max(1, p - 1))}
          />
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {`第 ${data.page} / ${totalPages} 页`}
          </Text>
          <ActionButton
            theme={theme}
            compact={compact}
            variant="secondary"
            label="下一页"
            disabled={loading || page >= totalPages}
            onPress={() => setPage((p) => Math.min(totalPages, p + 1))}
          />
        </View>
      ) : null}
    </SectionCard>
  );
}
