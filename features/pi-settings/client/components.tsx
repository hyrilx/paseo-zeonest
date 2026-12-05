import { useEffect, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { Icon, Modal, ScrollView, SettingsAction, TextInput } from "@getpaseo/plugin/client/ui";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import type { Preview } from "../shared/contracts";

type Theme = PluginSurfaceProps["theme"];
type PressState = { pressed: boolean; hovered?: boolean };
export type Tone = "default" | "accent" | "success" | "warning" | "danger" | "muted";

export const controlHeight = 34;

export function toneColor(theme: Theme, tone: Tone = "default"): string {
  const c = theme.colors;
  if (tone === "accent") return c.accent;
  if (tone === "success") return c.statusSuccess;
  if (tone === "warning") return c.statusWarning;
  if (tone === "danger") return c.statusDanger;
  if (tone === "muted") return c.foregroundMuted;
  return c.foreground;
}

export function Button({
  label,
  onPress,
  disabled,
  theme,
  active = false,
  primary = false,
  danger = false,
  ghost = false,
  small = false,
  icon,
  iconOnly = false,
}: {
  label: string;
  onPress(): void;
  disabled?: boolean;
  theme: Theme;
  active?: boolean;
  primary?: boolean;
  danger?: boolean;
  ghost?: boolean;
  small?: boolean;
  icon?: string;
  iconOnly?: boolean;
}) {
  const c = theme.colors;
  const fg = primary
    ? c.accentForeground
    : danger
      ? c.statusDanger
      : active
        ? c.accent
        : iconOnly || ghost
          ? c.foregroundMuted
          : c.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active || undefined }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        minHeight: small ? 30 : controlHeight,
        minWidth: iconOnly ? (small ? 30 : controlHeight) : undefined,
        paddingHorizontal: iconOnly ? 6 : small ? 9 : 11,
        paddingVertical: small ? 4 : 5,
        borderRadius: 6,
        borderWidth: ghost || iconOnly ? 0 : 1,
        borderColor: primary || active ? c.accent : danger ? c.statusDanger : c.border,
        backgroundColor: primary
          ? c.accent
          : pressed
            ? c.surface2
            : active || hovered
              ? c.surface2
              : ghost || iconOnly
                ? "transparent"
                : c.surface1,
        opacity: disabled ? 0.45 : pressed ? 0.82 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={small ? 13 : 14} color={fg} /> : null}
      {!iconOnly && (
        <Text numberOfLines={1} style={{ color: fg, fontSize: small ? 12 : 13, fontWeight: primary || active ? "600" : "500" }}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

export function StatusDot({ theme, tone = "muted", size = 7 }: { theme: Theme; tone?: Tone; size?: number }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: tone === "muted" ? theme.colors.border : toneColor(theme, tone),
        flexShrink: 0,
      }}
    />
  );
}

export function Badge({
  theme,
  children,
  tone = "muted",
}: {
  theme: Theme;
  children: ReactNode;
  tone?: Tone;
}) {
  const c = theme.colors;
  return (
    <View
      style={{
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: tone === "accent" ? c.accent : tone === "danger" ? c.statusDanger : tone === "warning" ? c.statusWarning : tone === "success" ? c.statusSuccess : c.border,
        backgroundColor: c.surface1,
        alignSelf: "center",
      }}
    >
      <Text numberOfLines={1} style={{ color: toneColor(theme, tone), fontSize: 11, fontWeight: "500" }}>
        {children}
      </Text>
    </View>
  );
}

export function ScopeTag({ scope, theme }: { scope: "global" | "project" | "path"; theme: Theme }) {
  const label = scope === "project" ? "项目" : scope === "global" ? "全局" : "路径";
  return <Badge theme={theme} tone={scope === "project" ? "accent" : "muted"}>{label}</Badge>;
}

export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  theme,
  disabled = false,
  compact = false,
}: {
  label: string;
  value: T;
  options: readonly { value: NoInfer<T>; label: string; disabled?: boolean }[];
  onChange(value: NoInfer<T>): void;
  theme: Theme;
  disabled?: boolean;
  compact?: boolean;
}) {
  const c = theme.colors;
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        padding: 2,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c.surface0,
        gap: 2,
      }}
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        const optDisabled = disabled || opt.disabled;
        return (
          <Pressable
            key={opt.value}
            accessibilityRole="radio"
            accessibilityLabel={opt.label}
            accessibilityState={{ selected, checked: selected, disabled: optDisabled }}
            disabled={optDisabled}
            onPress={() => onChange(opt.value)}
            style={({ pressed, hovered }: PressState) => ({
              flexGrow: 1,
              minHeight: compact ? 28 : 30,
              paddingHorizontal: compact ? 8 : 10,
              paddingVertical: 4,
              borderRadius: 5,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: selected ? c.surface2 : pressed || hovered ? c.surface1 : "transparent",
              opacity: optDisabled ? 0.45 : 1,
            })}
          >
            <Text
              numberOfLines={1}
              style={{
                color: selected ? c.foreground : c.foregroundMuted,
                fontSize: 12,
                fontWeight: selected ? "600" : "500",
              }}
            >
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function SectionCard({
  theme,
  title,
  subtitle,
  leading,
  action,
  children,
}: {
  theme: Theme;
  title?: string;
  subtitle?: string;
  leading?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const c = theme.colors;
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: c.border,
        borderRadius: 8,
        backgroundColor: c.surface1,
        padding: 14,
        gap: 10,
      }}
    >
      {(title || action) && (
        <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1, minWidth: 120 }}>
            {leading}
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              {title && <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{title}</Text>}
              {subtitle && <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{subtitle}</Text>}
            </View>
          </View>
          {action}
        </View>
      )}
      {children}
    </View>
  );
}

export function NativeControlRow({ children }: { children: ReactNode }) {
  return <View style={{ marginHorizontal: -16, marginVertical: -6 }}>{children}</View>;
}

export function DetailGrid({ theme, children }: { theme: Theme; children: ReactNode }) {
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
        overflow: "hidden",
      }}
    >
      {children}
    </View>
  );
}

export function DetailGridRow({
  theme,
  label,
  children,
  mono = false,
  tone = "default",
  first = false,
}: {
  theme: Theme;
  label: string;
  children: ReactNode;
  mono?: boolean;
  tone?: Tone;
  first?: boolean;
}) {
  const c = theme.colors;
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "flex-start",
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 9,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: c.border,
      }}
    >
      <Text style={{ width: 96, color: c.foregroundMuted, fontSize: 12, fontWeight: "500", lineHeight: 18 }}>
        {label}
      </Text>
      <View style={{ flex: 1, minWidth: 160, alignItems: "flex-start" }}>
        {typeof children === "string" ? (
          <Text
            selectable
            style={{
              color: toneColor(theme, tone),
              fontSize: 12,
              lineHeight: 18,
              fontFamily: mono ? "monospace" : undefined,
            }}
          >
            {children}
          </Text>
        ) : (
          children
        )}
      </View>
    </View>
  );
}

export function SidebarGroupHeader({
  theme,
  label,
  count,
  checked,
  disabled,
  onToggle,
}: {
  theme: Theme;
  label: string;
  count?: string;
  checked?: boolean;
  disabled?: boolean;
  onToggle?(next: boolean): void;
}) {
  const c = theme.colors;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 8,
        paddingTop: 10,
        paddingBottom: 4,
        gap: 6,
      }}
    >
      <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 11, fontWeight: "600", letterSpacing: 0.4 }}>
        {label}
      </Text>
      {count ? <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{count}</Text> : null}
      {onToggle && checked !== undefined && (
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel={`切换整组 ${label}`}
          accessibilityState={{ checked, disabled }}
          disabled={disabled}
          onPress={() => onToggle(!checked)}
          style={{
            width: 30,
            height: 17,
            borderRadius: 9,
            padding: 2,
            justifyContent: "center",
            alignItems: checked ? "flex-end" : "flex-start",
            backgroundColor: checked ? c.accent : c.border,
            opacity: disabled ? 0.45 : 1,
          }}
        >
          <View style={{ width: 13, height: 13, borderRadius: 7, backgroundColor: checked ? c.accentForeground : c.surface0 }} />
        </Pressable>
      )}
    </View>
  );
}

export function SidebarActionButton({
  theme,
  label,
  active = false,
  disabled = false,
  icon = "Plus",
  onPress,
}: {
  theme: Theme;
  label: string;
  active?: boolean;
  disabled?: boolean;
  icon?: string;
  onPress(): void;
}) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        minHeight: 36,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: active ? c.accent : c.border,
        backgroundColor: active || pressed || hovered ? c.surface2 : c.surface0,
        opacity: disabled ? 0.45 : 1,
      })}
    >
      <Icon name={icon} size={14} color={active ? c.accent : c.foreground} />
      <Text style={{ color: active ? c.accent : c.foreground, fontSize: 13, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}

export function Banner({
  theme,
  tone = "default",
  children,
  action,
}: {
  theme: Theme;
  tone?: Tone;
  children: ReactNode;
  action?: ReactNode;
}) {
  const c = theme.colors;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: tone === "danger" ? c.statusDanger : tone === "warning" ? c.statusWarning : tone === "accent" ? c.accent : c.border,
        backgroundColor: c.surface1,
      }}
    >
      <View style={{ flex: 1, minWidth: 140 }}>
        {typeof children === "string" ? (
          <Text selectable style={{ color: toneColor(theme, tone === "default" ? "muted" : tone), fontSize: 12, lineHeight: 18 }}>
            {children}
          </Text>
        ) : (
          children
        )}
      </View>
      {action}
    </View>
  );
}

export function EmptyState({ theme, icon, title, detail, action }: { theme: Theme; icon?: string; title: string; detail?: string; action?: ReactNode }) {
  const c = theme.colors;
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 8 }}>
      {icon ? <Icon name={icon} size={24} color={c.foregroundMuted} /> : null}
      <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600", textAlign: "center" }}>{title}</Text>
      {detail ? <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 18, textAlign: "center", maxWidth: 360 }}>{detail}</Text> : null}
      {action}
    </View>
  );
}

export function CodeInput({
  text,
  onChangeText,
  theme,
  readOnly = false,
  label = "JSON / 文本配置",
  minHeight = 200,
  placeholder,
}: {
  text: string;
  onChangeText(text: string): void;
  theme: Theme;
  readOnly?: boolean;
  label?: string;
  minHeight?: number;
  placeholder?: string;
}) {
  return (
    <TextInput
      accessibilityLabel={label}
      multiline
      value={text}
      onChangeText={onChangeText}
      editable={!readOnly}
      placeholder={placeholder}
      placeholderTextColor={theme.colors.foregroundMuted}
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      textAlignVertical="top"
      style={{
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface0,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 6,
        padding: 10,
        fontFamily: "monospace",
        fontSize: 12,
        lineHeight: 18,
        minHeight,
      }}
    />
  );
}

export function DiffModal({
  preview,
  onCancel,
  onCommit,
  busy,
  theme,
  error,
}: {
  preview: Preview | null;
  onCancel(): void;
  onCommit(): void;
  busy: boolean;
  theme: Theme;
  error: string | null;
}) {
  const [reveal, setReveal] = useState(false);
  useEffect(() => { setReveal(false); }, [preview?.token]);
  const c = theme.colors;
  const hasChanges = preview && (preview.changes.length > 0 || preview.artifacts.length > 0);
  return (
    <Modal open={preview !== null} title="确认配置改动" onOpenChange={(open) => { if (!open && !busy) { setReveal(false); onCancel(); } }}>
      <Modal.Content>
        <Text style={{ color: c.foreground, fontSize: 16, fontWeight: "600" }}>{preview?.title}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 18 }}>尚未写入。预览保留 20 分钟；应用前会再次校验文件版本。</Text>
        {preview?.warnings.map((warning) => <Text key={warning} style={{ color: c.statusWarning, fontSize: 12, lineHeight: 18 }}>{warning}</Text>)}
        {preview?.artifacts.map((artifact) => (
          <View key={artifact.path} style={{ gap: 4, padding: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1 }}>
            <Text selectable style={{ color: c.foreground, fontSize: 12, fontWeight: "600", fontFamily: "monospace" }}>{artifact.path}</Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>安装目录：+{artifact.added} 新增 / -{artifact.removed} 删除 / ~{artifact.changed} 修改</Text>
          </View>
        ))}
        {preview?.changes.length ? (
          <SettingsAction label="文件差异" hint="完整 diff 可能包含密钥或私有内容，展开前请确认未共享屏幕。" actionLabel={reveal ? "隐藏 diff" : "展开完整 diff"} onPress={() => setReveal(!reveal)} />
        ) : null}
        {preview?.changes.map((change) => (
          <View key={change.path} style={{ gap: 6, padding: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
              <Text selectable style={{ color: c.foreground, fontSize: 12, fontWeight: "600", fontFamily: "monospace", flex: 1 }}>{change.path}</Text>
              <View style={{ flexDirection: "row", gap: 6 }}>
                <Text style={{ color: c.statusSuccess, fontSize: 12, fontWeight: "600" }}>+{change.additions}</Text>
                <Text style={{ color: c.statusDanger, fontSize: 12, fontWeight: "600" }}>-{change.deletions}</Text>
              </View>
            </View>
            {reveal && (
              <ScrollView horizontal nestedScrollEnabled style={{ maxHeight: 280, borderRadius: 5, backgroundColor: c.surface0, padding: 8 }}>
                <View>
                  {change.diff.split("\n").map((line, index) => (
                    <Text
                      key={index}
                      selectable
                      style={{
                        fontFamily: "monospace",
                        fontSize: 12,
                        lineHeight: 18,
                        color: line.startsWith("+") && !line.startsWith("+++")
                          ? c.statusSuccess
                          : line.startsWith("-") && !line.startsWith("---")
                            ? c.statusDanger
                            : c.foregroundMuted,
                      }}
                    >
                      {line || " "}
                    </Text>
                  ))}
                </View>
              </ScrollView>
            )}
          </View>
        ))}
        {error && <Text accessibilityRole="alert" style={{ color: c.statusDanger, fontSize: 12 }}>{error}</Text>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, paddingTop: 4 }}>
          <Button label="取消，不写入" onPress={() => { setReveal(false); onCancel(); }} disabled={busy} theme={theme} />
          <Button label={busy ? "正在应用…" : "确认应用"} onPress={onCommit} disabled={busy || !hasChanges} theme={theme} primary />
        </View>
      </Modal.Content>
    </Modal>
  );
}
