import { createElement, memo, useEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { PanResponder, Platform, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { FileStatusKind } from "../shared/contracts";

export type Colors = PluginWorkspacePanelProps["theme"]["colors"];
export type Tone = "warning" | "danger" | "success" | "accent";
type PressState = { pressed: boolean; hovered?: boolean };

export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/^Request failed:\s*/u, "")
    .replace(/\s*requestType=\S+(?:\s+code=\S+)?\s*$/u, "")
    .trim();
}

export function toneColor(colors: Colors, tone?: Tone): string {
  if (tone === "warning") return colors.statusWarning;
  if (tone === "danger") return colors.statusDanger;
  if (tone === "success") return colors.statusSuccess;
  if (tone === "accent") return colors.accent;
  return colors.foregroundMuted;
}

export function statusMeta(status: FileStatusKind): { letter: string; label: string; tone?: Tone } {
  switch (status) {
    case "added":
      return { letter: "A", label: "新增", tone: "success" };
    case "deleted":
      return { letter: "D", label: "删除", tone: "danger" };
    case "renamed":
      return { letter: "R", label: "重命名", tone: "accent" };
    case "copied":
      return { letter: "C", label: "复制", tone: "accent" };
    case "typechange":
      return { letter: "T", label: "类型变更", tone: "warning" };
    case "untracked":
      return { letter: "?", label: "未跟踪" };
    case "conflicted":
      return { letter: "U", label: "冲突", tone: "danger" };
    default:
      return { letter: "M", label: "修改", tone: "warning" };
  }
}

export function formatRelativeTime(timestampMs?: number): string {
  if (!timestampMs) return "";
  const diff = Math.max(0, Date.now() - timestampMs);
  if (diff < 60_000) return "刚刚";
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return `${Math.floor(months / 12)} 年前`;
}

export function splitFilePath(path: string): { name: string; dir: string } {
  const idx = path.lastIndexOf("/");
  if (idx === -1) return { name: path, dir: "" };
  return { name: path.slice(idx + 1), dir: path.slice(0, idx) };
}

export function clampNumber(value: number, min: number, max: number): number {
  if (max <= min) return min;
  return Math.max(min, Math.min(max, value));
}

export const TREE_INDENT_STEP = 11;
export const TREE_INDENT_MAX = 66;

export function treeIndent(depth: number): number {
  if (depth <= 0) return 0;
  return Math.min(depth * TREE_INDENT_STEP, TREE_INDENT_MAX);
}

/**
 * Renders a compacted folder path (e.g. `androidHostTest/kotlin/com/escodro/alkaa`)
 * so the prefix shrinks cleanly on narrow panes while the final folder segment stays readable.
 */
export function CompactFolderLabel({
  colors,
  segments,
  fontSize = 12,
}: {
  colors: Colors;
  segments: readonly string[];
  fontSize?: number;
}) {
  if (segments.length <= 1) {
    return (
      <Text numberOfLines={1} style={[uiStyles.mono, uiStyles.folderLeaf, { fontSize, color: colors.foreground }]}>
        {segments[0] ?? ""}
      </Text>
    );
  }
  const prefix = `${segments.slice(0, -1).join("/")}/`;
  const leaf = segments[segments.length - 1] ?? "";
  return (
    <View style={uiStyles.folderLabelRow}>
      <Text
        numberOfLines={1}
        style={[uiStyles.mono, uiStyles.folderPrefix, { fontSize, color: colors.foregroundMuted }]}
      >
        {prefix}
      </Text>
      <Text
        numberOfLines={1}
        style={[uiStyles.mono, uiStyles.folderTail, { fontSize, color: colors.foreground }]}
      >
        {leaf}
      </Text>
    </View>
  );
}

export function Caption({ colors, children, tone, mono, numberOfLines }: {
  colors: Colors;
  children: ReactNode;
  tone?: Tone;
  mono?: boolean;
  numberOfLines?: number;
}) {
  return (
    <Text
      numberOfLines={numberOfLines}
      style={[
        uiStyles.wrapText,
        mono && uiStyles.mono,
        { color: toneColor(colors, tone), fontSize: 12, lineHeight: 16 },
      ]}
    >
      {children}
    </Text>
  );
}

export function Heading({ colors, children }: { colors: Colors; children: ReactNode }) {
  return (
    <Text accessibilityRole="header" numberOfLines={1} style={[uiStyles.label, { color: colors.foreground, fontWeight: "700" }]}>
      {children}
    </Text>
  );
}

export function Badge({ colors, children, tone, mono }: {
  colors: Colors;
  children: ReactNode;
  tone?: Tone;
  mono?: boolean;
}) {
  const color = toneColor(colors, tone);
  return (
    <View style={[uiStyles.badgeWrap, { borderColor: tone ? color : colors.border }]}>
      {tone ? <View pointerEvents="none" style={[uiStyles.tint, { backgroundColor: color }]} /> : null}
      <Text numberOfLines={1} style={[uiStyles.badgeText, mono && uiStyles.mono, { color }]}>
        {children}
      </Text>
    </View>
  );
}

export function Button({
  colors,
  label,
  onPress,
  disabled,
  primary,
  danger,
  warning,
  icon,
  iconOnly,
  small,
  active,
  badge,
  testID,
}: {
  colors: Colors;
  label: string;
  onPress(): void;
  disabled?: boolean;
  primary?: boolean;
  danger?: boolean;
  warning?: boolean;
  icon?: string;
  iconOnly?: boolean;
  small?: boolean;
  active?: boolean;
  badge?: string;
  testID?: string;
}) {
  const iconColor = primary
    ? colors.accentForeground
    : danger
      ? colors.statusDanger
      : warning
        ? colors.statusWarning
        : active
          ? colors.accent
          : iconOnly
            ? colors.foregroundMuted
            : colors.foreground;

  const textColor = primary
    ? colors.accentForeground
    : danger
      ? colors.statusDanger
      : warning
        ? colors.statusWarning
        : iconOnly
          ? colors.foregroundMuted
          : colors.foreground;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => [
        uiStyles.button,
        (small || iconOnly) && uiStyles.smallButton,
        iconOnly && uiStyles.iconButton,
        {
          borderColor: primary
            ? "transparent"
            : danger
              ? colors.statusDanger
              : warning
                ? colors.statusWarning
                : active
                  ? colors.accent
                  : iconOnly
                    ? "transparent"
                    : colors.border,
          backgroundColor: primary
            ? colors.accent
            : pressed || hovered || (!iconOnly && !active)
              ? colors.surface2
              : "transparent",
          opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
        },
      ]}
    >
      {active && !primary ? <View pointerEvents="none" style={[uiStyles.tint, { backgroundColor: colors.accent }]} /> : null}
      {icon ? <Icon name={icon} size={small || iconOnly ? 13 : 14} color={iconColor} /> : null}
      {!iconOnly ? (
        <Text
          numberOfLines={1}
          style={[uiStyles.label, small && { fontSize: 12 }, { color: textColor, fontWeight: primary || danger || active ? "700" : "500" }]}
        >
          {label}
        </Text>
      ) : null}
      {badge ? (
        <Text style={[uiStyles.btnBadge, { color: primary ? colors.accentForeground : colors.accent }]}>
          {badge}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function Chip({
  colors,
  label,
  active,
  onPress,
  disabled,
  icon,
  tone,
}: {
  colors: Colors;
  label: string;
  active?: boolean;
  onPress(): void;
  disabled?: boolean;
  icon?: string;
  tone?: Tone;
}) {
  const accent = tone ? toneColor(colors, tone) : colors.accent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => [
        uiStyles.chip,
        {
          borderColor: active ? accent : colors.border,
          backgroundColor: pressed || hovered ? colors.surface2 : colors.surface0,
          opacity: disabled ? 0.45 : 1,
        },
      ]}
    >
      {active ? <View pointerEvents="none" style={[uiStyles.tint, { backgroundColor: accent }]} /> : null}
      {icon ? <Icon name={icon} size={12} color={active ? accent : colors.foregroundMuted} /> : null}
      <Text
        numberOfLines={1}
        style={[
          uiStyles.label,
          { fontSize: 12, color: active ? colors.foreground : colors.foregroundMuted, fontWeight: active ? "700" : "500" },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function Tabs({ children, label, fill }: { children: ReactNode; label: string; fill?: boolean }) {
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label} style={[uiStyles.tabs, fill && uiStyles.fill]}>
      {children}
    </View>
  );
}

export function Tab({
  colors,
  label,
  active,
  count,
  icon,
  fill,
  onPress,
  testID,
}: {
  colors: Colors;
  label: string;
  active: boolean;
  count?: number;
  icon?: string;
  fill?: boolean;
  onPress(): void;
  testID?: string;
}) {
  const color = active ? colors.foreground : colors.foregroundMuted;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => [
        uiStyles.tab,
        fill && uiStyles.fill,
        {
          borderColor: active ? colors.accent : "transparent",
          backgroundColor: pressed || hovered ? colors.surface2 : "transparent",
        },
      ]}
    >
      {icon ? <Icon name={icon} size={13} color={color} /> : null}
      <Text numberOfLines={1} style={[uiStyles.label, { color, fontWeight: active ? "700" : "500" }]}>
        {label}
      </Text>
      {count !== undefined && count > 0 ? <Badge colors={colors}>{count}</Badge> : null}
    </Pressable>
  );
}

export function SearchInput({
  colors,
  value,
  onChange,
  placeholder,
  label,
}: {
  colors: Colors;
  value: string;
  onChange(value: string): void;
  placeholder: string;
  label: string;
}) {
  return (
    <View style={[uiStyles.inputBox, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
      <Icon name="Search" size={13} color={colors.foregroundMuted} />
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        autoCapitalize="none"
        autoCorrect={false}
        style={[uiStyles.input, { color: colors.foreground }]}
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel="清空搜索" onPress={() => onChange("")} style={uiStyles.clearBtn}>
          <Icon name="X" size={12} color={colors.foregroundMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function PaneHead({ colors, children, bar }: { colors: Colors; children: ReactNode; bar?: boolean }) {
  return (
    <View style={[uiStyles.head, { borderColor: colors.border, backgroundColor: bar ? colors.surface2 : colors.surface1 }]}>
      {children}
    </View>
  );
}

export function Region({
  children,
  label,
  content,
}: {
  children: ReactNode;
  label: string;
  content?: StyleProp<ViewStyle>;
}) {
  return (
    <ScrollView
      accessibilityLabel={label}
      style={uiStyles.region}
      contentContainerStyle={[uiStyles.content, content]}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      {children}
    </ScrollView>
  );
}

export function Notice({
  colors,
  title,
  children,
  tone,
  action,
}: {
  colors: Colors;
  title: string;
  children?: ReactNode;
  tone?: Tone;
  action?: ReactNode;
}) {
  const accent = tone ? toneColor(colors, tone) : colors.accent;
  return (
    <View style={[uiStyles.notice, { borderColor: colors.border, borderLeftColor: accent, backgroundColor: colors.surface1 }]}>
      {tone ? <View pointerEvents="none" style={[uiStyles.tint, { backgroundColor: accent }]} /> : null}
      <Icon name={tone === "success" ? "Check" : tone ? "TriangleAlert" : "Info"} size={14} color={accent} />
      <View style={uiStyles.fieldBody}>
        <Text style={[uiStyles.label, { fontWeight: "700", color: accent }]}>{title}</Text>
        {children ? <Caption colors={colors}>{children}</Caption> : null}
      </View>
      {action}
    </View>
  );
}

interface WebStyleTarget {
  style?: Record<string, string>;
  setAttribute?(name: string, value: string): void;
}

interface WebGlobal {
  document?: { body?: { style?: Record<string, string> } };
  requestAnimationFrame?: (cb: () => void) => number;
  cancelAnimationFrame?: (id: number) => void;
}

function webGlobal(): WebGlobal {
  return globalThis as unknown as WebGlobal;
}

function lockWebDragVisuals(cursor: "ns-resize" | "ew-resize"): () => void {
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

export const ResizeHandle = memo(function ResizeHandle({
  colors,
  height,
  min,
  max,
  set,
  targetRef,
  label = "调整提交图高度",
}: {
  colors: Colors;
  height: number;
  min: number;
  max: number;
  set(value: number): void;
  targetRef?: RefObject<unknown>;
  label?: string;
}) {
  const origin = useRef(height);
  const latest = useRef({ height, min, max, set });
  latest.current = { height, min, max, set };

  const resize = (value: number) => latest.current.set(clampNumber(value, latest.current.min, latest.current.max));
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
    if (Platform.OS !== "web" || session.current) return;
    const target = targetRef?.current as WebStyleTarget | null | undefined;
    if (target?.style?.height) target.style.height = "";
  }, [height, targetRef]);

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
      const finalValue = clampNumber(s.pending, latest.current.min, latest.current.max);
      const target = targetRef?.current as WebStyleTarget | null | undefined;
      if (s.directDom && target?.style) {
        if (finalValue === latest.current.height) {
          target.style.height = "";
        } else {
          target.style.height = `${finalValue}px`;
        }
      }
      latest.current.set(finalValue);
    };

    return createElement(
      "div",
      {
        "aria-label": label,
        "aria-valuemin": min,
        "aria-valuemax": max,
        "aria-valuenow": height,
        role: "separator" as const,
        tabIndex: 0 as const,
        "aria-orientation": "horizontal" as const,
        style: {
          minHeight: 11,
          flexShrink: 0,
          cursor: "ns-resize",
          touchAction: "none",
          boxSizing: "border-box",
          display: "grid",
          placeItems: "center",
          background: colors.surface1,
          borderBlock: `1px solid ${colors.border}`,
        },
        onKeyDown: (event: { key: string; shiftKey: boolean; preventDefault(): void; stopPropagation(): void }) => {
          const step = event.shiftKey ? 64 : 18;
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
          const next = clampNumber(s.height + s.y - event.clientY, latest.current.min, latest.current.max);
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
      <View style={[uiStyles.grip, { backgroundColor: colors.foregroundMuted }]} />,
    );
  }

  return (
    <View
      {...(drag?.panHandlers ?? {})}
      accessible
      accessibilityLabel={label}
      accessibilityRole="adjustable"
      accessibilityValue={{ min, max, now: height }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => resize(height + (event.nativeEvent.actionName === "increment" ? 18 : -18))}
      style={[uiStyles.handle, { backgroundColor: colors.surface1, borderColor: colors.border }]}
    >
      <View style={[uiStyles.grip, { backgroundColor: colors.foregroundMuted }]} />
    </View>
  );
});

export const VerticalResizeHandle = memo(function VerticalResizeHandle({
  colors,
  width,
  min,
  max,
  set,
  targetRef,
  cssProp = "flexBasis",
  label = "调整侧边栏宽度",
}: {
  colors: Colors;
  width: number;
  min: number;
  max: number;
  set(value: number): void;
  targetRef?: RefObject<unknown>;
  cssProp?: "flexBasis" | "width";
  label?: string;
}) {
  const origin = useRef(width);
  const latest = useRef({ width, min, max, set, cssProp });
  latest.current = { width, min, max, set, cssProp };

  const resize = (value: number) => latest.current.set(clampNumber(value, latest.current.min, latest.current.max));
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
    if (Platform.OS !== "web" || session.current) return;
    const target = targetRef?.current as WebStyleTarget | null | undefined;
    if (target?.style?.[cssProp]) target.style[cssProp] = "";
  }, [width, cssProp, targetRef]);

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
      const finalValue = clampNumber(s.pending, latest.current.min, latest.current.max);
      const target = targetRef?.current as WebStyleTarget | null | undefined;
      if (s.directDom && target?.style) {
        if (finalValue === latest.current.width) {
          target.style[latest.current.cssProp] = "";
        } else {
          target.style[latest.current.cssProp] = `${finalValue}px`;
        }
      }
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
          const target = targetRef?.current as WebStyleTarget | null | undefined;
          const directDom = Boolean(target?.style);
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
          const next = clampNumber(s.width + (event.clientX - s.x), latest.current.min, latest.current.max);
          if (next === s.pending) return;
          s.pending = next;
          if (s.rafId !== undefined) return;
          const apply = () => {
            s.rafId = undefined;
            const v = s.pending;
            if (s.directDom) {
              const target = targetRef?.current as WebStyleTarget | null | undefined;
              if (target?.style) target.style[latest.current.cssProp] = `${v}px`;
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
      <View style={[uiStyles.verticalGrip, { backgroundColor: colors.foregroundMuted }]} />,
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
      style={[uiStyles.verticalHandle, { backgroundColor: colors.surface1, borderColor: colors.border }]}
    >
      <View style={[uiStyles.verticalGrip, { backgroundColor: colors.foregroundMuted }]} />
    </View>
  );
});

const webWrap = { overflowWrap: "anywhere" };

export const uiStyles = StyleSheet.create({
  wrapText: { minWidth: 0, ...(Platform.OS === "web" ? webWrap : {}) },
  label: { fontSize: 13, lineHeight: 17, includeFontPadding: false },
  mono: { fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace", fontSize: 12 },
  tabular: { fontVariant: ["tabular-nums"] },
  badgeWrap: {
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    alignSelf: "center",
    flexShrink: 0,
    overflow: "hidden",
  },
  badgeText: { fontSize: 11, lineHeight: 14, fontWeight: "600", includeFontPadding: false },
  inline: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, minWidth: 0 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    paddingHorizontal: 10,
    minHeight: 36,
    flexShrink: 0,
    borderBottomWidth: 1,
  },
  tabs: { alignSelf: "stretch", flexDirection: "row", gap: 2, minWidth: 0 },
  fill: { flex: 1 },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 8,
    borderBottomWidth: 2,
    paddingTop: 2,
  },
  region: { flex: 1, minHeight: 0, minWidth: 0 },
  content: { padding: 8, gap: 6 },
  pane: { minHeight: 0, minWidth: 0, flex: 1 },
  frame: { borderRightWidth: 1 },
  tint: { ...StyleSheet.absoluteFillObject, opacity: 0.13 },
  button: {
    borderRadius: 5,
    borderWidth: 1,
    height: 30,
    paddingHorizontal: 9,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    flexShrink: 0,
    overflow: "hidden",
  },
  smallButton: { height: 25, paddingHorizontal: 7 },
  iconButton: { width: 26, paddingHorizontal: 0 },
  btnBadge: { fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] },
  chip: {
    borderRadius: 5,
    borderWidth: 1,
    paddingHorizontal: 8,
    minHeight: 26,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    overflow: "hidden",
    maxWidth: "100%",
  },
  inputBox: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 5,
    borderWidth: 1,
    paddingHorizontal: 8,
    height: 30,
    gap: 6,
  },
  input: {
    flex: 1,
    minWidth: 0,
    padding: 0,
    fontSize: 12.5,
    lineHeight: 17,
    includeFontPadding: false,
  },
  clearBtn: { padding: 2 },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    borderWidth: 1,
    borderLeftWidth: 3,
    borderRadius: 6,
    padding: 8,
    overflow: "hidden",
  },
  fieldBody: { flex: 1, minWidth: 0, gap: 2 },
  handle: {
    height: 11,
    alignItems: "center",
    justifyContent: "center",
    borderTopWidth: 1,
    borderBottomWidth: 1,
    flexShrink: 0,
  },
  grip: { width: 32, height: 3, borderRadius: 2, opacity: 0.45 },
  verticalHandle: {
    width: 7,
    alignItems: "center",
    justifyContent: "center",
    borderLeftWidth: 1,
    borderRightWidth: 1,
    flexShrink: 0,
  },
  verticalGrip: { width: 2, height: 28, borderRadius: 2, opacity: 0.45 },
  folderLabelRow: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" },
  folderPrefix: { flexShrink: 1, minWidth: 0, fontWeight: "400" },
  folderTail: { flexShrink: 0, maxWidth: "65%", fontWeight: "700" },
  folderLeaf: { flex: 1, minWidth: 0, fontWeight: "600" },
});
