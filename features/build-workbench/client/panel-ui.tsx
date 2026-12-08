import { createElement, memo, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, Ref, RefObject } from "react";
import { PanResponder, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { StyleProp, TextInput as NativeTextInput, ViewStyle } from "react-native";
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { live } from "../shared/contracts";
import type { ActionKind, Command, Run } from "../shared/contracts";
import { formatArguments } from "../shared/arguments";

export type Colors = PluginWorkspacePanelProps["theme"]["colors"];
export type Tone = "warning" | "danger" | "success" | "accent";

export const labels: Record<Run["status"], string> = {
  queued: "排队中",
  running: "运行中",
  stopping: "正在停止",
  success: "成功",
  failed: "失败",
  stopped: "已停止",
  interrupted: "中断",
};

export const actionLabels: Record<ActionKind, string> = {
  build: "构建",
  run: "运行",
  sync: "Sync",
  clean: "清理",
  probe: "探测",
};

export const errorMessage = (error: unknown) => {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/^Request failed:\s*/u, "")
    .replace(/\s*requestType=\S+(?:\s+code=\S+)?\s*$/u, "")
    .trim();
};
const control = 32;
type PressState = { pressed: boolean; hovered?: boolean };

export function toneColor(colors: Colors, tone?: Tone) {
  if (tone === "warning") return colors.statusWarning;
  if (tone === "danger") return colors.statusDanger;
  if (tone === "success") return colors.statusSuccess;
  if (tone === "accent") return colors.accent;
  return colors.foregroundMuted;
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 2 : 1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function formatDurationShort(ms?: number): string {
  if (ms === undefined || ms < 0) return "";
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec < 10 ? sec.toFixed(1) : Math.round(sec)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem ? `${min}m ${rem}s` : `${min}m`;
}

export function formatRelativeTime(timestamp?: number): string {
  if (!timestamp) return "";
  const diff = Math.max(0, Date.now() - timestamp);
  if (diff < 60_000) return "刚刚";
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

export function useLiveElapsed(startedAt?: number, active?: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!active || startedAt === undefined) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active, startedAt]);
  if (startedAt === undefined) return 0;
  return Math.max(0, nowMs - startedAt);
}

export const LiveRunMeta = memo(function LiveRunMeta({
  colors,
  sequence,
  status,
  startedAt,
  endedAt,
  hideLiveElapsed,
}: {
  colors: Colors;
  sequence: number;
  status: Run["status"];
  startedAt?: number;
  endedAt?: number;
  hideLiveElapsed?: boolean;
}) {
  const isLive = live(status) && endedAt === undefined && !hideLiveElapsed;
  const liveMs = useLiveElapsed(startedAt, isLive);
  const elapsed = startedAt !== undefined
    ? (endedAt !== undefined
      ? formatDurationShort(endedAt - startedAt)
      : isLive
        ? formatElapsed(liveMs)
        : undefined)
    : undefined;
  return <Caption colors={colors}>#{sequence}{elapsed ? ` · ${elapsed}` : ""}</Caption>;
});

export const StopRunButton = memo(function StopRunButton({
  colors,
  run,
  disabled,
  small,
  tight,
  compactLabel,
  onPress,
}: {
  colors: Colors;
  run: Run;
  disabled?: boolean;
  small?: boolean;
  tight?: boolean;
  compactLabel?: boolean;
  onPress(): void;
}) {
  const isLive = live(run.status) && run.endedAt === undefined && run.status !== "queued";
  const elapsedMs = useLiveElapsed(run.startedAt, isLive);
  const elapsedText = run.startedAt !== undefined ? formatElapsed(elapsedMs) : undefined;
  const label = run.status === "queued"
    ? "移出队列"
    : compactLabel && elapsedText
      ? elapsedText
      : elapsedText
        ? `停止 (${elapsedText})`
        : "停止";
  return (
    <Button
      colors={colors}
      small={small}
      danger
      icon={tight ? undefined : "Square"}
      label={label}
      disabled={disabled || run.status === "stopping"}
      onPress={onPress}
    />
  );
});

export interface WebStyleTarget {
  style?: Record<string, string>;
  setAttribute?(name: string, value: string): void;
}

interface WebGlobal {
  document?: { body?: { style?: Record<string, string> } };
  requestAnimationFrame?: (cb: () => void) => number;
  cancelAnimationFrame?: (id: number) => void;
}

export function webGlobal(): WebGlobal {
  return globalThis as unknown as WebGlobal;
}

export function lockWebDragVisuals(cursor: "ns-resize" | "ew-resize"): () => void {
  const bodyStyle = webGlobal().document?.body?.style;
  if (!bodyStyle) return () => {};
  const prevCursor = bodyStyle.cursor ?? "";
  const prevUserSelect = bodyStyle.userSelect ?? "";
  bodyStyle.cursor = cursor;
  bodyStyle.userSelect = "none";
  return () => {
    bodyStyle.cursor = prevCursor;
    bodyStyle.userSelect = prevUserSelect;
  };
}

export const VerticalResizeHandle = memo(function VerticalResizeHandle({
  colors,
  width,
  min,
  max,
  set,
  targetRef,
  secondaryTargetRef,
  secondaryOffset = 0,
  label = "调整侧边栏宽度",
}: {
  colors: Colors;
  width: number;
  min: number;
  max: number;
  set(value: number): void;
  targetRef?: RefObject<unknown>;
  secondaryTargetRef?: RefObject<unknown>;
  secondaryOffset?: number;
  label?: string;
}) {
  const origin = useRef(width);
  const latest = useRef({ width, min, max, set, secondaryOffset });
  latest.current = { width, min, max, set, secondaryOffset };

  const clamp = (value: number) => Math.max(latest.current.min, Math.min(latest.current.max, value));
  const resize = (value: number) => latest.current.set(clamp(value));
  const drag = useMemo(
    () =>
      Platform.OS === "web"
        ? undefined
        : PanResponder.create({
            onStartShouldSetPanResponder: () => true,
            onPanResponderGrant: () => { origin.current = latest.current.width; },
            onPanResponderMove: (_, gesture) => resize(origin.current + gesture.dx),
          }),
    [],
  );

  const session = useRef<{
    x: number;
    width: number;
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
    const applyDomWidth = (v: number) => {
      const primary = targetRef?.current as WebStyleTarget | null | undefined;
      if (primary?.style) primary.style.flexBasis = `${v}px`;
      const secondary = secondaryTargetRef?.current as WebStyleTarget | null | undefined;
      if (secondary?.style) secondary.style.width = `${v + latest.current.secondaryOffset}px`;
    };

    const finishDrag = () => {
      const s = session.current;
      if (!s) return;
      session.current = undefined;
      if (s.rafId !== undefined) webGlobal().cancelAnimationFrame?.(s.rafId);
      if (s.handleEl?.style) s.handleEl.style.background = colors.surface1;
      s.unlockBody?.();
      const finalValue = clamp(s.pending);
      if (s.directDom) applyDomWidth(finalValue);
      latest.current.set(finalValue);
    };

    return createElement(
      "div",
      {
        "aria-label": label,
        "aria-valuemin": min,
        "aria-valuemax": max,
        "aria-valuenow": width,
        role: "separator" as const,
        tabIndex: 0 as const,
        "aria-orientation": "vertical" as const,
        style: {
          width: 7,
          minWidth: 7,
          flexShrink: 0,
          cursor: "ew-resize",
          touchAction: "none",
          boxSizing: "border-box",
          display: "grid",
          placeItems: "center",
          background: colors.surface1,
          borderInline: `1px solid ${colors.border}`,
        },
        onKeyDown: (event: { key: string; shiftKey: boolean; preventDefault(): void; stopPropagation(): void }) => {
          const step = event.shiftKey ? 48 : 16;
          const next = { ArrowRight: width + step, ArrowLeft: width - step, Home: min, End: max }[event.key];
          if (next !== undefined) {
            event.preventDefault();
            event.stopPropagation();
            resize(next);
          }
        },
        onPointerDown: (event: {
          button: number;
          pointerId: number;
          clientX: number;
          currentTarget: WebStyleTarget & { focus(): void; setPointerCapture(id: number): void };
          preventDefault(): void;
        }) => {
          if (event.button !== 0) return;
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          const primary = targetRef?.current as WebStyleTarget | null | undefined;
          const directDom = Boolean(primary?.style);
          if (event.currentTarget.style) event.currentTarget.style.background = colors.surface2;
          session.current = {
            x: event.clientX,
            width,
            pending: width,
            directDom,
            handleEl: event.currentTarget,
            unlockBody: lockWebDragVisuals("ew-resize"),
          };
          event.preventDefault();
        },
        onPointerMove: (event: {
          pointerId: number;
          clientX: number;
          currentTarget: WebStyleTarget & { hasPointerCapture(id: number): boolean };
        }) => {
          const s = session.current;
          if (!s || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const next = clamp(s.width + (event.clientX - s.x));
          if (next === s.pending) return;
          s.pending = next;
          if (s.rafId !== undefined) return;
          const apply = () => {
            s.rafId = undefined;
            const v = s.pending;
            if (s.directDom) {
              applyDomWidth(v);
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
      <View style={[styles.verticalGrip, { backgroundColor: colors.foregroundMuted }]} />,
    );
  }

  return (
    <View
      {...(drag?.panHandlers ?? {})}
      accessible
      accessibilityLabel={label}
      accessibilityRole="adjustable"
      accessibilityValue={{ min, max, now: width }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => resize(width + (event.nativeEvent.actionName === "increment" ? 16 : -16))}
      style={[styles.verticalHandle, { backgroundColor: colors.surface1, borderColor: colors.border }]}
    >
      <View style={[styles.verticalGrip, { backgroundColor: colors.foregroundMuted }]} />
    </View>
  );
});

export function Caption({ colors, children, tone }: { colors: Colors; children: ReactNode; tone?: Tone }) {
  return <Text selectable style={[styles.wrapText, { color: toneColor(colors, tone), lineHeight: 17, fontSize: 12 }]}>{children}</Text>;
}

export function Heading({ colors, children }: { colors: Colors; children: ReactNode }) {
  return <Text accessibilityRole="header" style={[styles.wrapText, styles.label, { color: colors.foreground, fontWeight: "700" }]}>{children}</Text>;
}

export function Badge({ colors, children, tone, top }: { colors: Colors; children: ReactNode; tone?: Tone; top?: boolean }) {
  const color = toneColor(colors, tone);
  return <Text style={[styles.badge, { color, borderColor: tone ? color : colors.border }, top && { alignSelf: "flex-start" }]}>{children}</Text>;
}

export function Button({ colors, label, onPress, disabled, primary, danger, icon, iconOnly, small, muted }: {
  colors: Colors;
  label: string;
  onPress(): void;
  disabled?: boolean;
  primary?: boolean;
  danger?: boolean;
  icon?: string;
  iconOnly?: boolean;
  small?: boolean;
  muted?: boolean;
}) {
  const color = primary ? colors.accentForeground : danger ? colors.statusDanger : iconOnly || muted ? colors.foregroundMuted : colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => [
        styles.button,
        (small || iconOnly) && styles.smallButton,
        iconOnly && styles.iconButton,
        {
          borderColor: primary ? "transparent" : danger ? colors.statusDanger : iconOnly ? "transparent" : colors.border,
          backgroundColor: primary ? colors.accent : (pressed || hovered || !iconOnly) ? colors.surface2 : "transparent",
          opacity: disabled ? 0.5 : pressed ? 0.78 : 1,
        },
      ]}
    >
      {icon ? <Icon name={icon} size={small ? 13 : 14} color={color} /> : null}
      {!iconOnly ? <Text numberOfLines={1} style={[styles.label, small && { fontSize: 12 }, { color, fontWeight: primary || danger ? "700" : "500" }]}>{label}</Text> : null}
    </Pressable>
  );
}

export function Chip({ colors, label, active, onPress, disabled, icon, badge, mono }: {
  colors: Colors;
  label: string;
  active?: boolean;
  onPress(): void;
  disabled?: boolean;
  icon?: string;
  badge?: string;
  mono?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => [
        styles.chip,
        {
          borderColor: active ? colors.accent : colors.border,
          backgroundColor: pressed || hovered ? colors.surface2 : colors.surface0,
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      {active ? <View pointerEvents="none" style={[styles.tint, { backgroundColor: colors.accent }]} /> : null}
      {icon ? <Icon name={icon} size={12} color={active ? colors.accent : colors.foregroundMuted} /> : null}
      <Text numberOfLines={1} style={[styles.label, mono && styles.mono, { fontSize: 12, color: active ? colors.foreground : colors.foregroundMuted, fontWeight: active ? "700" : "500" }]}>
        {label}
      </Text>
      {badge ? <Text style={[styles.chipBadge, { color: active ? colors.accent : colors.foregroundMuted, borderColor: colors.border }]}>{badge}</Text> : null}
    </Pressable>
  );
}

export function Tabs({ children, label, fill }: { children: ReactNode; label: string; fill?: boolean }) {
  return <View accessibilityRole="tablist" accessibilityLabel={label} style={[styles.tabs, fill && styles.fill]}>{children}</View>;
}

export function Tab({ colors, label, active, count, icon, tight, fill, onPress }: {
  colors: Colors; label: string; active: boolean; count?: number; icon?: string; tight?: boolean; fill?: boolean; onPress(): void;
}) {
  const color = active ? colors.foreground : colors.foregroundMuted;
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      aria-selected={active}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => [
        styles.tab,
        fill && styles.fill,
        tight && { paddingHorizontal: 4 },
        {
          borderColor: active ? colors.accent : "transparent",
          backgroundColor: pressed || hovered ? colors.surface2 : "transparent",
        },
      ]}
    >
      {icon ? <Icon name={icon} size={14} color={color} /> : null}
      <Text style={[styles.label, { color, fontWeight: active ? "700" : "400" }]}>{label}</Text>
      {count !== undefined ? <Badge colors={colors}>{count}</Badge> : null}
    </Pressable>
  );
}

export function Choice({ colors, children, active, onPress, disabled, card, label }: {
  colors: Colors; children: ReactNode; active?: boolean; onPress(): void; disabled?: boolean; card?: boolean; label?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      aria-pressed={active}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed, hovered }: PressState) => [
        styles.choice,
        {
          borderColor: active ? colors.accent : card ? colors.border : "transparent",
          backgroundColor: pressed || hovered ? colors.surface2 : card ? colors.surface0 : "transparent",
        },
      ]}
    >
      {active ? <View pointerEvents="none" style={[styles.tint, { backgroundColor: colors.accent }]} /> : null}
      {children}
    </Pressable>
  );
}

export function Field({ colors, label, value, set, placeholder, multiline, error, hint, action, hideLabel, sideLabel, mono, icon, clearable, inputRef, maxLength = 2048 }: {
  colors: Colors;
  label: string;
  value: string;
  set(value: string): void;
  placeholder?: string;
  multiline?: boolean;
  error?: string;
  hint?: string;
  action?: ReactNode;
  hideLabel?: boolean;
  sideLabel?: boolean;
  mono?: boolean;
  icon?: string;
  clearable?: boolean;
  maxLength?: number;
  inputRef?: Ref<NativeTextInput>;
}) {
  return (
    <View style={sideLabel ? styles.sideField : styles.field}>
      {!hideLabel ? <Text style={[styles.label, sideLabel && styles.sideLabel, { color: colors.foregroundMuted }]}>{label}</Text> : null}
      <View style={styles.fieldBody}>
        <View style={styles.inline}>
          <View style={[styles.inputBox, { backgroundColor: colors.surface0, borderColor: error ? colors.statusDanger : colors.border }]}>
            {icon ? <Icon name={icon} size={14} color={colors.foregroundMuted} /> : null}
            <TextInput
              ref={inputRef}
              accessibilityLabel={label}
              onChangeText={set}
              value={value}
              placeholder={placeholder}
              placeholderTextColor={colors.foregroundMuted}
              autoCapitalize="none"
              autoCorrect={false}
              multiline={multiline}
              maxLength={maxLength}
              style={[styles.input, mono && styles.mono, multiline ? styles.multiline : styles.singleLine, { color: colors.foreground }]}
            />
            {clearable && value ? (
              <Pressable accessibilityRole="button" accessibilityLabel="清空输入" onPress={() => set("")} style={styles.clearBtn}>
                <Icon name="X" size={13} color={colors.foregroundMuted} />
              </Pressable>
            ) : null}
          </View>
          {action}
        </View>
        {error || hint ? <Caption colors={colors} tone={error ? "danger" : undefined}>{error ?? hint}</Caption> : null}
      </View>
    </View>
  );
}

export function PaneHead({ colors, children, bar }: { colors: Colors; children: ReactNode; bar?: boolean }) {
  return <View style={[styles.head, { borderColor: colors.border, backgroundColor: bar ? colors.surface2 : colors.surface1 }]}>{children}</View>;
}

export function Region({ children, label, content }: { children: ReactNode; label: string; content?: StyleProp<ViewStyle> }) {
  return <ScrollView accessibilityLabel={label} style={styles.region} contentContainerStyle={[styles.content, content]} keyboardShouldPersistTaps="handled" nestedScrollEnabled>{children}</ScrollView>;
}

export function Notice({ colors, title, children, tone, action }: { colors: Colors; title: string; children?: ReactNode; tone?: Tone; action?: ReactNode }) {
  return (
    <View style={[styles.notice, { borderColor: colors.border, borderLeftColor: tone ? toneColor(colors, tone) : colors.accent, backgroundColor: colors.surface1 }]}>
      {tone ? <View pointerEvents="none" style={[styles.tint, { backgroundColor: toneColor(colors, tone) }]} /> : null}
      <Icon name={tone === "success" ? "Check" : tone ? "TriangleAlert" : "Info"} size={14} color={tone ? toneColor(colors, tone) : colors.accent} />
      <View style={styles.fieldBody}>
        <Text style={[styles.label, { fontWeight: "700", color: tone ? toneColor(colors, tone) : colors.foreground }]}>{title}</Text>
        {children ? <Caption colors={colors}>{children}</Caption> : null}
      </View>
      {action}
    </View>
  );
}

export function CommandPreview({ plan, colors, heading }: { plan: Command; colors: Colors; heading?: string }) {
  return (
    <View style={[styles.preview, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
      <View style={[styles.previewHead, { borderColor: colors.border }]}>
        <View style={styles.inline}><Icon name="SquareTerminal" size={14} color={colors.foreground} /><Heading colors={colors}>{heading ?? "命令预览"}</Heading></View>
        <Caption colors={colors}>{plan.cwd ? `工作目录 ${plan.cwd}` : null}</Caption>
      </View>
      <View style={styles.previewBody}>
        {plan.preparation?.map((step, i) => (
          <View key={i} style={styles.field}>
            <Caption colors={colors}>先准备依赖 · 目录：{step.cwd}</Caption>
            <Code colors={colors}>{formatArguments(step.argv)}</Code>
          </View>
        ))}
        {plan.preparation?.length ? <Caption colors={colors}>准备成功后执行</Caption> : null}
        <Code colors={colors} accent>{formatArguments(plan.argv)}</Code>
        <Caption colors={colors}>来源：{plan.source} · {plan.tool.version ?? "工具待检查"}</Caption>
        <Code colors={colors} muted>{plan.tool.paths.join("\n")}</Code>
        {plan.notes?.map((note, i) => <Caption key={i} colors={colors}>{note}</Caption>)}
      </View>
    </View>
  );
}

export function Code({ colors, children, muted, accent, tone }: { colors: Colors; children: ReactNode; muted?: boolean; accent?: boolean; tone?: Tone }) {
  const color = tone ? toneColor(colors, tone) : accent ? colors.accent : muted ? colors.foregroundMuted : colors.foreground;
  return <Text selectable style={[styles.wrapText, styles.mono, { color, lineHeight: 18 }]}>{children}</Text>;
}

const webWrap = { overflowWrap: "anywhere" };
export const styles = StyleSheet.create({
  wrapText: { minWidth: 0, ...(Platform.OS === "web" ? webWrap : {}) },
  label: { fontSize: 13, lineHeight: 17, includeFontPadding: false },
  mono: { fontFamily: "monospace", fontSize: 12 },
  badge: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1, fontSize: 11, lineHeight: 15, includeFontPadding: false, alignSelf: "center", flexShrink: 0 },
  field: { gap: 4, minWidth: 0 },
  sideField: { flexDirection: "row", gap: 6, alignItems: "flex-start", minWidth: 0 },
  sideLabel: { width: 67, paddingTop: 7 },
  fieldBody: { flex: 1, minWidth: 0, gap: 3 },
  inline: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, minWidth: 0 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6, paddingHorizontal: 10, minHeight: 37, flexShrink: 0, borderBottomWidth: 1 },
  tabs: { alignSelf: "stretch", flexDirection: "row", gap: 2, minWidth: 0 },
  fill: { flex: 1 },
  tab: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, paddingHorizontal: 8, borderBottomWidth: 2, paddingTop: 2 },
  region: { flex: 1, minHeight: 0, minWidth: 0 },
  content: { padding: 8, gap: 6 },
  pane: { minHeight: 0, minWidth: 0, flex: 1 },
  frame: { borderRightWidth: 1 },
  tile: { borderRadius: 6, borderWidth: 1, padding: 10, gap: 6, minWidth: 0 },
  choice: { borderRadius: 5, borderWidth: 1, padding: 6, gap: 6, minWidth: 0, flexDirection: "row", alignItems: "flex-start", overflow: "hidden" },
  chip: { borderRadius: 6, borderWidth: 1, paddingHorizontal: 8, minHeight: 28, flexDirection: "row", alignItems: "center", gap: 5, overflow: "hidden", maxWidth: "100%" },
  chipBadge: { borderWidth: 1, borderRadius: 3, paddingHorizontal: 4, fontSize: 10, lineHeight: 14, includeFontPadding: false },
  tint: { ...StyleSheet.absoluteFillObject, opacity: 0.12 },
  preview: { borderRadius: 6, borderWidth: 1 },
  previewHead: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 5, borderBottomWidth: 1 },
  previewBody: { padding: 8, gap: 4 },
  notice: { flexDirection: "row", alignItems: "center", gap: 7, borderWidth: 1, borderLeftWidth: 3, borderRadius: 6, padding: 8, overflow: "hidden" },
  inputBox: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", borderRadius: 5, borderWidth: 1, paddingHorizontal: 8, gap: 6 },
  input: { flex: 1, minWidth: 0, padding: 0, fontSize: 13, lineHeight: 18, includeFontPadding: false },
  clearBtn: { padding: 2 },
  singleLine: { height: control - 2, paddingVertical: 5 },
  multiline: { minHeight: 52, paddingVertical: 4, textAlignVertical: "top" },
  button: { borderRadius: 5, borderWidth: 1, height: control, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, flexShrink: 0 },
  smallButton: { height: 26, paddingHorizontal: 7 },
  iconButton: { width: 28, paddingHorizontal: 0 },
  verticalHandle: { width: 7, minWidth: 7, flexShrink: 0, borderRightWidth: 1, alignItems: "center", justifyContent: "center" },
  verticalGrip: { width: 2, height: 28, borderRadius: 2, opacity: 0.45 },
});
