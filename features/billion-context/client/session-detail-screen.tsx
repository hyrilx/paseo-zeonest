import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { openExternalUrl, useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { ExternalLink, ScrollView } from "@getpaseo/plugin/client/ui";
import { errorMessage, resolveDashboard, screenId } from "../shared/contracts";
import { ActionButton, SectionCard } from "./ui-primitives";

export function SessionDetailScreen(props: PluginScreenProps) {
  return (
    <SessionDetailPage
      key={JSON.stringify([props.host.id, props.params.workspaceId, props.params.agentId, props.params.openedAt])}
      {...props}
    />
  );
}

function SessionDetailPage({ theme, layout, host, params, navigation, openScreen }: PluginScreenProps) {
  const resolve = useRpc(resolveDashboard);
  const resolveRef = useRef(resolve);
  resolveRef.current = resolve;

  const openBrowserRef = useRef(navigation?.openBrowser);
  openBrowserRef.current = navigation?.openBrowser;

  const [target, setTarget] = useState<{ url: string; workspaceId: string } | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reloadTick, setReloadTick] = useState(0);

  const mounted = useRef(true);
  const generation = useRef(0);
  const inFlight = useRef(false);

  const workspaceId = params.workspaceId ?? "";
  const agentId = params.agentId ?? "";

  useEffect(() => {
    mounted.current = true;
    const reqId = ++generation.current;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    setTarget(null);

    if (!workspaceId || !agentId) {
      setError("缺少当前会话或工作区上下文，请从对话界面重新触发「查看当前会话详情」。");
      setBusy(false);
      inFlight.current = false;
      return () => {
        mounted.current = false;
        generation.current++;
      };
    }

    void resolveRef.current({ workspaceId, agentId }).then(
      async (resolved) => {
        if (!mounted.current || generation.current !== reqId) return;
        const nextTarget = { url: resolved.url, workspaceId: resolved.workspaceId ?? workspaceId };
        setTarget(nextTarget);
        try {
          if (openBrowserRef.current) {
            openBrowserRef.current({
              url: nextTarget.url,
              workspaceId: nextTarget.workspaceId,
              serverId: host.id,
            });
            if (mounted.current && generation.current === reqId) {
              setMessage("已在当前工作区浏览器标签页中打开会话详情。");
            }
          } else {
            await openExternalUrl(nextTarget.url);
            if (mounted.current && generation.current === reqId) {
              setMessage("已请求在外部浏览器打开当前会话详情。");
            }
          }
        } catch (openErr) {
          if (mounted.current && generation.current === reqId) {
            setError(errorMessage(openErr));
          }
        } finally {
          if (generation.current === reqId) {
            inFlight.current = false;
            if (mounted.current) setBusy(false);
          }
        }
      },
      (failure: unknown) => {
        if (!mounted.current || generation.current !== reqId) return;
        setError(errorMessage(failure));
        setBusy(false);
        inFlight.current = false;
      },
    );

    return () => {
      mounted.current = false;
      generation.current++;
      inFlight.current = false;
    };
  }, [agentId, host.id, reloadTick, workspaceId]);

  let cardTitle = "未能定位当前会话";
  if (busy) cardTitle = "正在定位当前会话…";
  else if (target) cardTitle = "已精确定位当前会话";

  return (
    <ScrollView
      contentContainerStyle={{
        padding: layout.compact ? 14 : 22,
        gap: 16,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: layout.compact ? 20 : 22, fontWeight: "700", color: theme.colors.foreground }}>
          Billion Context · 会话详情
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
          {navigation?.openBrowser
            ? "桌面端自动在当前工作区内置浏览器标签页打开该会话精确详情。"
            : "此客户端自动通过外部浏览器打开该会话精确详情；若被弹窗拦截，可使用下方直达链接。"}
        </Text>
      </View>

      <SectionCard
        testID="billion-session-detail-card"
        theme={theme}
        title={cardTitle}
        trailing={
          <>
            <ActionButton
              testID="billion-session-retry-btn"
              theme={theme}
              compact={layout.compact}
              icon="RefreshCw"
              variant="secondary"
              label={busy ? "定位中…" : "重新打开"}
              disabled={busy || !workspaceId || !agentId}
              onPress={() => {
                if (!inFlight.current) setReloadTick((value) => value + 1);
              }}
            />
            <ActionButton
              testID="billion-session-back-overview-btn"
              theme={theme}
              compact={layout.compact}
              icon="ChartPie"
              variant="ghost"
              label="打开原生总览页"
              onPress={() => openScreen({ screenId })}
            />
          </>
        }
      >
        {message ? (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 20 }}>
            {message}
          </Text>
        ) : null}

        {target ? (
          <View style={{ gap: 6 }}>
            <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              {target.url}
            </Text>
            <ExternalLink
              href={target.url}
              accessibilityLabel="在外部浏览器打开当前会话详情"
              onError={(failure) => setError(errorMessage(failure))}
            >
              <Text style={{ color: theme.colors.accent, fontSize: 13, fontWeight: "600" }}>
                在外部浏览器打开会话详情
              </Text>
            </ExternalLink>
          </View>
        ) : null}

        {error ? (
          <View style={{ gap: 6 }}>
            <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger, fontSize: 12, lineHeight: 18 }}>
              {error}
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              可前往原生总览页检查托管 Bili 服务状态；若会话尚未产生压缩记录，请在首轮模型请求完成后重试，绝不会跳转到最近会话。
            </Text>
          </View>
        ) : null}
      </SectionCard>
    </ScrollView>
  );
}
