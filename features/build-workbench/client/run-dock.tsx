import { createElement, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { PanResponder, Platform, StyleSheet, Text, View } from "react-native";
import { useSubscription } from "@getpaseo/plugin/client";
import type { PluginSubscriptionState } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import * as rpc from "../shared/contracts";
import type { AndroidDevice, Artifact, Log, RememberedArtifact, Run, WorkbenchScope } from "../shared/contracts";
import {
  Badge,
  Button,
  Caption,
  Choice,
  Code,
  Heading,
  LiveRunMeta,
  PaneHead,
  Region,
  StopRunButton,
  Tab,
  Tabs,
  actionLabels,
  errorMessage,
  labels,
  lockWebDragVisuals,
  styles,
  webGlobal,
} from "./panel-ui.tsx";
import type { Colors, WebStyleTarget } from "./panel-ui.tsx";
import { limitDock } from "./workbench-state";
import { RunOutput } from "./run-output.tsx";
import { ensureWorkbenchSession, getWorkbenchSession, setCachedRunDetail, type CachedOutputUi } from "./session-store";
import { ArtifactCard } from "./artifacts-pane.tsx";

export type DetailTab = "output" | "artifacts";
const assetLabels = { new: "新增", changed: "变化", existing: "已有", missing: "缺失", removed: "已移除", unavailable: "无法观察" };

export const ResizeHandle = memo(function ResizeHandle({
  colors,
  height,
  min,
  max,
  set,
  targetRef,
}: {
  colors: Colors;
  height: number;
  min: number;
  max: number;
  set(value: number): void;
  targetRef?: RefObject<unknown>;
}) {
  const origin = useRef(height);
  const latest = useRef({ height, min, max, set });
  latest.current = { height, min, max, set };

  const resize = (value: number) => latest.current.set(limitDock(value, latest.current.min, latest.current.max));
  const drag = useMemo(
    () =>
      Platform.OS === "web"
        ? undefined
        : PanResponder.create({
            onStartShouldSetPanResponder: () => true,
            onPanResponderGrant: () => { origin.current = latest.current.height; },
            onPanResponderMove: (_, gesture) => resize(origin.current - gesture.dy),
          }),
    [],
  );

  const session = useRef<{
    y: number;
    height: number;
    pending: number;
    rafId?: number;
    directDom: boolean;
    handleEl?: WebStyleTarget;
    unlockBody?: () => void;
  } | undefined>(undefined);

  useEffect(() => {
    return () => {
      const s = session.current;
      if (!s) return;
      if (s.rafId !== undefined) webGlobal().cancelAnimationFrame?.(s.rafId);
      s.unlockBody?.();
      session.current = undefined;
    };
  }, []);

  if (Platform.OS === "web") {
    const finishDrag = () => {
      const s = session.current;
      if (!s) return;
      session.current = undefined;
      if (s.rafId !== undefined) webGlobal().cancelAnimationFrame?.(s.rafId);
      if (s.handleEl?.style) s.handleEl.style.background = colors.surface1;
      s.unlockBody?.();
      const finalValue = limitDock(s.pending, latest.current.min, latest.current.max);
      const target = targetRef?.current as WebStyleTarget | null | undefined;
      if (s.directDom && target?.style) {
        target.style.height = `${finalValue}px`;
      }
      latest.current.set(finalValue);
    };

    return createElement(
      "div",
      {
        "aria-label": "调整运行区高度",
        "aria-valuemin": min,
        "aria-valuemax": max,
        "aria-valuenow": height,
        style: {
          minHeight: 13,
          flexShrink: 0,
          cursor: "ns-resize",
          touchAction: "none",
          boxSizing: "border-box",
          display: "grid",
          placeItems: "center",
          background: colors.surface1,
          borderBlock: `1px solid ${colors.border}`,
        },
        role: "separator" as const,
        tabIndex: 0 as const,
        "aria-orientation": "horizontal" as const,
        onKeyDown: (event: { key: string; shiftKey: boolean; preventDefault(): void; stopPropagation(): void }) => {
          const step = event.shiftKey ? 64 : 16;
          const next = { ArrowUp: height + step, ArrowDown: height - step, Home: min, End: max }[event.key];
          if (next !== undefined) {
            event.preventDefault();
            event.stopPropagation();
            resize(next);
          }
        },
        onPointerDown: (event: {
          button: number;
          pointerId: number;
          clientY: number;
          currentTarget: WebStyleTarget & { focus(): void; setPointerCapture(id: number): void };
          preventDefault(): void;
        }) => {
          if (event.button !== 0) return;
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          const target = targetRef?.current as WebStyleTarget | null | undefined;
          const directDom = Boolean(target?.style);
          if (event.currentTarget.style) event.currentTarget.style.background = colors.surface2;
          session.current = {
            y: event.clientY,
            height,
            pending: height,
            directDom,
            handleEl: event.currentTarget,
            unlockBody: lockWebDragVisuals("ns-resize"),
          };
          event.preventDefault();
        },
        onPointerMove: (event: {
          pointerId: number;
          clientY: number;
          currentTarget: WebStyleTarget & { hasPointerCapture(id: number): boolean };
        }) => {
          const s = session.current;
          if (!s || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const next = limitDock(s.height + s.y - event.clientY, latest.current.min, latest.current.max);
          if (next === s.pending) return;
          s.pending = next;
          if (s.rafId !== undefined) return;
          const apply = () => {
            s.rafId = undefined;
            const v = s.pending;
            if (s.directDom) {
              const target = targetRef?.current as WebStyleTarget | null | undefined;
              if (target?.style) target.style.height = `${v}px`;
              s.handleEl?.setAttribute?.("aria-valuenow", String(Math.round(v)));
            } else {
              latest.current.set(v);
            }
          };
          const raf = webGlobal().requestAnimationFrame;
          if (raf) s.rafId = raf(apply);
          else apply();
        },
        onPointerUp: finishDrag,
        onPointerCancel: finishDrag,
        onLostPointerCapture: finishDrag,
      },
      <View style={[local.grip, { backgroundColor: colors.foregroundMuted }]} />,
    );
  }

  return (
    <View
      {...(drag?.panHandlers ?? {})}
      accessible
      accessibilityLabel="调整运行区高度"
      accessibilityRole="adjustable"
      accessibilityValue={{ min, max, now: height }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => resize(height + (event.nativeEvent.actionName === "increment" ? 16 : -16))}
      style={[local.handle, { backgroundColor: colors.surface1, borderColor: colors.border }]}
    >
      <View style={[local.grip, { backgroundColor: colors.foregroundMuted }]} />
    </View>
  );
});

const statusTone = (run: Run) => (run.status === "failed" ? "danger" : run.status === "success" ? "success" : rpc.live(run.status) ? "accent" : undefined);

function runDisplayTitle(run: Run): string {
  if (run.configuration.android && run.configuration.tool !== "adb") {
    return `${run.configuration.android.module} · ${run.configuration.android.variant}`;
  }
  return run.configuration.target.name;
}

function runActionLabel(run: Run): string {
  const act = run.action ?? (run.operation === "probe" ? "probe" : "build");
  return actionLabels[act];
}

function StreamBadge({ colors, state, terminal }: { colors: Colors; state: PluginSubscriptionState; terminal?: boolean }) {
  if (state.status === "connecting") return <Badge colors={colors}>连接中</Badge>;
  if (state.status === "live") return terminal ? null : <Badge colors={colors} tone="success">实时</Badge>;
  if (state.status === "error") return <Badge colors={colors} tone="danger">异常</Badge>;
  return terminal ? null : <Badge colors={colors} tone="warning">已断开</Badge>;
}

const RunHistoryRow = memo(function RunHistoryRow({
  colors,
  run,
  active,
  tight,
  onSelect,
}: {
  colors: Colors;
  run: Run;
  active: boolean;
  tight: boolean;
  onSelect(id: string): void;
}) {
  return (
    <Choice colors={colors} active={active} onPress={() => onSelect(run.id)}>
      {!tight ? (
        <Icon
          name={run.action === "sync" || run.operation === "probe" ? "RefreshCw" : run.action === "clean" ? "Trash2" : run.action === "run" ? "Play" : "Hammer"}
          size={13}
          color={rpc.live(run.status) ? colors.accent : colors.foregroundMuted}
        />
      ) : null}
      <View style={local.historyLine}>
        <Text numberOfLines={1} style={[styles.wrapText, styles.mono, local.historyName, { color: colors.foreground }]}>{runDisplayTitle(run)}</Text>
        <View style={local.historyMeta}>
          <LiveRunMeta colors={colors} sequence={run.sequence} status={run.status} startedAt={run.startedAt} endedAt={run.endedAt} />
          <Badge colors={colors} tone={statusTone(run)}>{runActionLabel(run)} · {labels[run.status]}</Badge>
        </View>
      </View>
    </Choice>
  );
});

export const RunDock = memo(function RunDock({
  colors,
  scope,
  scopeKey,
  height,
  navWidth,
  tight,
  runs,
  id,
  select,
  tab,
  setTab,
  runsState,
  reconnectRuns,
  busy,
  retry,
  stop,
  rememberedArtifacts,
  onlineDevice,
  onInstallArtifact,
  onRevealArtifact,
  onPinArtifact,
  onDeleteArtifact,
  containerRef,
  historyPaneRef,
}: {
  colors: Colors;
  scope: WorkbenchScope;
  scopeKey: string;
  height: number;
  navWidth: number;
  tight: boolean;
  runs: Run[];
  id: string;
  select(id: string): void;
  tab: DetailTab;
  setTab(tab: DetailTab): void;
  runsState: PluginSubscriptionState;
  reconnectRuns(): void;
  busy: boolean;
  retry(): void;
  stop(): void;
  rememberedArtifacts: RememberedArtifact[];
  onlineDevice?: AndroidDevice;
  onInstallArtifact(item: RememberedArtifact, launch: boolean): void;
  onRevealArtifact(item: RememberedArtifact): void;
  onPinArtifact(item: RememberedArtifact): void;
  onDeleteArtifact(item: RememberedArtifact): void;
  containerRef?: RefObject<View | null>;
  historyPaneRef?: RefObject<View | null>;
}) {
  const current = useMemo(() => runs.find((run) => run.id === id), [runs, id]);
  const [detailReconnect, setDetailReconnect] = useState(0);
  const views = useMemo(() => ensureWorkbenchSession(scopeKey).outputViews, [scopeKey]);
  useEffect(() => {
    if (!runs.length) return;
    const kept = new Set(runs.map((run) => run.id));
    for (const key of views.keys()) if (!kept.has(key)) views.delete(key);
  }, [runs, views]);
  const runsError = runsState.status === "error" ? errorMessage(runsState.error) : "";
  const reconnectDetail = useCallback(() => setDetailReconnect((n) => n + 1), []);

  return (
    <View ref={containerRef} style={[local.dock, { height }]}>
      <View ref={historyPaneRef} style={[styles.frame, { width: navWidth, borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        <PaneHead colors={colors} bar>
          <View style={styles.inline}><Heading colors={colors}>运行记录</Heading><Badge colors={colors}>{runs.length}</Badge></View>
          {!tight ? <StreamBadge colors={colors} state={runsState} /> : null}
        </PaneHead>
        <Region label="运行记录" content={local.history}>
          {runsError ? (
            <View style={local.streamAlert}>
              <Caption colors={colors} tone="warning">实时记录连接失败，保留上次结果：{runsError}</Caption>
              <View style={styles.actions}><Button colors={colors} small icon="RefreshCw" label="重新连接" onPress={reconnectRuns} /></View>
            </View>
          ) : runsState.status === "closed" ? (
            <View style={local.streamAlert}>
              <Caption colors={colors} tone="warning">实时记录连接已关闭，保留上次结果。</Caption>
              <View style={styles.actions}><Button colors={colors} small icon="RefreshCw" label="重新连接" onPress={reconnectRuns} /></View>
            </View>
          ) : null}
          {runs.length === 0 ? <Caption colors={colors}>{runsState.status === "connecting" ? "正在连接运行记录…" : "还没有运行记录。"}</Caption> : null}
          {runs.map((run) => (
            <RunHistoryRow
              key={run.id}
              colors={colors}
              run={run}
              active={id === run.id}
              tight={tight}
              onSelect={select}
            />
          ))}
        </Region>
      </View>
      {current ? (
        <RunDetail
          key={`${scopeKey}:${current.id}:${detailReconnect}`}
          run={current}
          reconnect={reconnectDetail}
          colors={colors}
          scope={scope}
          scopeKey={scopeKey}
          height={height}
          tight={tight}
          busy={busy}
          retry={retry}
          stop={stop}
          tab={tab}
          setTab={setTab}
          rememberedArtifacts={rememberedArtifacts}
          onlineDevice={onlineDevice}
          onInstallArtifact={onInstallArtifact}
          onRevealArtifact={onRevealArtifact}
          onPinArtifact={onPinArtifact}
          onDeleteArtifact={onDeleteArtifact}
          views={views}
        />
      ) : (
        <View style={styles.pane}>
          <PaneHead colors={colors} bar><DetailTabs {...{ colors, tight, tab, setTab }} /></PaneHead>
          <Region label="运行详情"><Caption colors={colors}>运行后，在左侧选择记录查看实时输出与产物。</Caption></Region>
        </View>
      )}
    </View>
  );
});

function DetailTabs({ colors, tight, tab, setTab, artifactCount }: { colors: Colors; tight: boolean; tab: DetailTab; setTab(tab: DetailTab): void; artifactCount?: number }) {
  return (
    <Tabs label="运行详情">
      <Tab colors={colors} label="输出" icon={tight ? undefined : "SquareTerminal"} tight={tight} active={tab === "output"} onPress={() => setTab("output")} />
      <Tab colors={colors} label="产物" count={artifactCount || undefined} tight={tight} active={tab === "artifacts"} onPress={() => setTab("artifacts")} />
    </Tabs>
  );
}

type DetailSnapshot = { run: Run; artifacts: Artifact[]; artifactsLimited: boolean };

const RunDetail = memo(function RunDetail({
  colors,
  scope,
  scopeKey,
  height,
  tight,
  run: current,
  reconnect,
  busy,
  retry,
  stop,
  tab,
  setTab,
  views,
  rememberedArtifacts,
  onlineDevice,
  onInstallArtifact,
  onRevealArtifact,
  onPinArtifact,
  onDeleteArtifact,
}: {
  colors: Colors;
  scope: WorkbenchScope;
  scopeKey: string;
  height: number;
  tight: boolean;
  run: Run;
  reconnect(): void;
  busy: boolean;
  retry(): void;
  stop(): void;
  tab: DetailTab;
  setTab(tab: DetailTab): void;
  views: Map<string, CachedOutputUi>;
  rememberedArtifacts: RememberedArtifact[];
  onlineDevice?: AndroidDevice;
  onInstallArtifact(item: RememberedArtifact, launch: boolean): void;
  onRevealArtifact(item: RememberedArtifact): void;
  onPinArtifact(item: RememberedArtifact): void;
  onDeleteArtifact(item: RememberedArtifact): void;
}) {
  const { id } = current;
  const cachedRun = getWorkbenchSession(scopeKey)?.runDetails.get(id);
  const [view] = useState<CachedOutputUi>(() => views.get(id) ?? { open: false });
  useEffect(() => { views.set(id, view); }, [views, id, view]);
  const [detail, setDetail] = useState<DetailSnapshot | undefined>(() => cachedRun?.detail);
  const [rows, setRows] = useState<Log[]>(() => cachedRun?.rows ?? []);
  const [trimmed, setTrimmed] = useState(() => cachedRun?.trimmed ?? false);
  const stateRef = useRef({ detail, rows, trimmed });
  stateRef.current = { detail, rows, trimmed };
  const mountedKey = useRef(`${scopeKey}:${id}`);
  useEffect(() => {
    const nextKey = `${scopeKey}:${id}`;
    if (mountedKey.current === nextKey) return;
    mountedKey.current = nextKey;
    const nextCached = getWorkbenchSession(scopeKey)?.runDetails.get(id);
    setDetail(nextCached?.detail);
    setRows(nextCached?.rows ?? []);
    setTrimmed(nextCached?.trimmed ?? false);
  }, [scopeKey, id]);

  const runInput = useMemo(() => ({ ...scope, id }), [scope, id]);
  const streamState = useSubscription(rpc.watchRun, runInput, (event) => {
    if (event.kind === "snapshot") {
      const nextDetail = { run: event.run, artifacts: event.artifacts, artifactsLimited: event.artifactsLimited };
      const nextRows = event.rows.slice(-2000);
      const nextTrimmed = event.truncated || event.cursor > 2000;
      setDetail(nextDetail);
      setRows(nextRows);
      setTrimmed(nextTrimmed);
      setCachedRunDetail(scopeKey, id, { detail: nextDetail, rows: nextRows, trimmed: nextTrimmed });
      return;
    }
    if (event.kind === "append") {
      const nextTrimmed = stateRef.current.trimmed || event.truncated || event.cursor > 2000;
      if (event.truncated || event.cursor > 2000) setTrimmed(true);
      if (event.truncated || event.rows.length) {
        setRows((old) => {
          const nextRows = event.truncated
            ? event.rows.slice(-2000)
            : (() => {
                const lastCursor = old.at(-1)?.cursor ?? 0;
                const fresh = event.rows.filter((row) => row.cursor > lastCursor);
                return fresh.length ? [...old, ...fresh].slice(-2000) : old;
              })();
          setCachedRunDetail(scopeKey, id, { detail: stateRef.current.detail, rows: nextRows, trimmed: nextTrimmed });
          return nextRows;
        });
      }
      return;
    }
    const nextDetail = { run: event.run, artifacts: event.artifacts, artifactsLimited: event.artifactsLimited };
    setDetail(nextDetail);
    setCachedRunDetail(scopeKey, id, { detail: nextDetail, rows: stateRef.current.rows, trimmed: stateRef.current.trimmed });
  });

  const run = detail?.run ?? current;
  const finished = rpc.terminal(run);
  const failure = streamState.status === "error" ? errorMessage(streamState.error) : "";
  const disconnected = streamState.status === "closed" && !finished;
  const connecting = streamState.status === "connecting" && !detail;

  const runRemembered = useMemo(
    () => rememberedArtifacts.filter((a) => a.runId === run.id || run.rememberedArtifactIds?.includes(a.id)),
    [rememberedArtifacts, run.id, run.rememberedArtifactIds],
  );
  const artifactCount = runRemembered.length || detail?.artifacts.length || 0;

  return (
    <View style={styles.pane}>
      <PaneHead colors={colors} bar>
        <DetailTabs {...{ colors, tight, tab, setTab, artifactCount }} />
        <View style={styles.inline}>
          {rpc.live(run.status) ? (
            <StopRunButton colors={colors} small tight={tight} run={run} disabled={busy} onPress={stop} />
          ) : null}
          {rpc.retryable(run.status) ? (
            <Button colors={colors} small icon={tight ? undefined : "RotateCcw"} label="重试" disabled={busy || run.endedAt === undefined} onPress={retry} />
          ) : null}
          <LiveRunMeta colors={colors} sequence={run.sequence} status={run.status} startedAt={run.startedAt} endedAt={run.endedAt} hideLiveElapsed />
          {!tight ? <StreamBadge colors={colors} state={streamState} terminal={finished} /> : null}
          {!tight ? <Badge colors={colors} tone={statusTone(run)}>{runActionLabel(run)} · {labels[run.status]}</Badge> : null}
        </View>
      </PaneHead>
      {tab === "output" ? (
        <RunOutput {...{ colors, run, rows, failure, disconnected, connecting, onReconnect: reconnect, trimmed, height, tight, view }} />
      ) : (
        <Region label="运行产物">
          {failure ? (
            <View style={styles.actions}>
              <Caption colors={colors} tone="warning">实时详情连接失败，保留上次结果：{failure}</Caption>
              <Button colors={colors} small icon="RefreshCw" label="重新连接" onPress={reconnect} />
            </View>
          ) : disconnected ? (
            <View style={styles.actions}>
              <Caption colors={colors} tone="warning">实时详情连接已关闭，保留上次结果。</Caption>
              <Button colors={colors} small icon="RefreshCw" label="重新连接" onPress={reconnect} />
            </View>
          ) : null}
          {run.result ? <Caption colors={colors} tone={run.status === "failed" ? "danger" : run.status === "success" ? "success" : undefined}>{run.result}</Caption> : null}

          {runRemembered.length ? (
            <View style={local.rememberedList}>
              {runRemembered.map((item) => (
                <ArtifactCard
                  key={item.id}
                  colors={colors}
                  item={item}
                  busy={busy}
                  onlineDevice={onlineDevice}
                  onInstall={onInstallArtifact}
                  onReveal={onRevealArtifact}
                  onPin={onPinArtifact}
                  onDelete={onDeleteArtifact}
                />
              ))}
            </View>
          ) : null}

          {detail?.artifactsLimited ? <Caption colors={colors} tone="warning">已达到扫描上限，仅显示部分结果。</Caption> : null}
          {detail?.artifacts.length ? (
            <View style={local.observedList}>
              {runRemembered.length ? <Caption colors={colors}>工作区文件变化观察</Caption> : null}
              {detail.artifacts.map((a) => (
                <Code key={a.path} colors={colors}>{a.origin === "hint" ? "线索" : a.origin === "native" ? "工具报告" : assetLabels[a.state]} · {a.path}</Code>
              ))}
            </View>
          ) : !runRemembered.length ? (
            <Caption colors={colors}>{rpc.live(run.status) ? "运行结束后自动识别并归档产物" : detail ? "没有可展示的产物记录" : connecting ? "正在连接产物状态…" : "正在读取产物"}</Caption>
          ) : null}
        </Region>
      )}
    </View>
  );
});

const local = StyleSheet.create({
  handle: { minHeight: 13, flexShrink: 0, borderTopWidth: 1, borderBottomWidth: 1, alignItems: "center", justifyContent: "center" },
  grip: { width: 28, height: 3, borderRadius: 2 },
  dock: { flexDirection: "row", minWidth: 0, flexShrink: 0 },
  history: { padding: 5, gap: 2 },
  streamAlert: { gap: 4, paddingVertical: 2 },
  historyLine: { flex: 1, minWidth: 0, gap: 2 },
  historyName: { fontWeight: "700", lineHeight: 17 },
  historyMeta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 },
  rememberedList: { gap: 8, marginTop: 4 },
  observedList: { gap: 3, marginTop: 4 },
});
