import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Button, controlHeight, StatusDot, type Tone } from "./components";

export type Theme = PluginSurfaceProps["theme"];
type PressState = { pressed: boolean; hovered?: boolean };
export const row = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 } as const;
export const fieldRow = { ...row, alignItems: "flex-end" } as const;

export function Caption({ theme, children, selectable, tone }: { theme: Theme; children: ReactNode; selectable?: boolean; tone?: "muted" | "warning" | "danger" | "success" }) {
  const c = theme.colors;
  const color = tone === "danger" ? c.statusDanger : tone === "warning" ? c.statusWarning : tone === "success" ? c.statusSuccess : c.foregroundMuted;
  return <Text selectable={selectable} style={{ color, fontSize: 12, lineHeight: 18 }}>{children}</Text>;
}

export function Heading({ title, detail, leading, action, theme }: { title: string; detail?: string; leading?: ReactNode; action?: ReactNode; theme: Theme }) {
  return (
    <View style={{ ...row, justifyContent: "space-between", alignItems: "flex-start" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexGrow: 1, flexShrink: 1, minWidth: 120 }}>
        {leading}
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: 17, fontWeight: "600" }}>{title}</Text>
          {detail ? <Caption theme={theme} selectable>{detail}</Caption> : null}
        </View>
      </View>
      {action}
    </View>
  );
}

export function ListRow({
  theme,
  label,
  detail,
  badge,
  badgeTone,
  active,
  disabled,
  dimmed,
  dotTone,
  icon,
  leading,
  indented = false,
  trailing,
  onPress,
}: {
  theme: Theme;
  label: string;
  detail?: string;
  badge?: string;
  badgeTone?: Tone;
  active?: boolean;
  disabled?: boolean;
  dimmed?: boolean;
  dotTone?: Tone;
  icon?: string;
  leading?: ReactNode;
  indented?: boolean;
  trailing?: ReactNode;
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
        gap: 8,
        alignItems: "center",
        minHeight: indented ? 30 : 34,
        paddingLeft: indented ? 24 : 9,
        paddingRight: 9,
        paddingVertical: 5,
        borderRadius: 6,
        backgroundColor: active ? c.surface2 : pressed || hovered ? c.surface0 : "transparent",
        opacity: disabled ? 0.55 : 1,
      })}
    >
      {dotTone ? <StatusDot theme={theme} tone={dotTone} /> : null}
      {leading}
      {icon ? (
        <View style={{ width: 18, height: 18, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <Icon name={icon} size={14} color={active ? c.accent : c.foregroundMuted} />
        </View>
      ) : null}
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text
          numberOfLines={1}
          style={{
            color: active ? c.accent : dimmed ? c.foregroundMuted : c.foreground,
            fontWeight: active ? "600" : "500",
            fontSize: indented ? 12 : 13,
          }}
        >
          {label}
        </Text>
        {detail ? <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11 }}>{detail}</Text> : null}
      </View>
      {badge ? (
        <Text
          numberOfLines={1}
          style={{
            color: badgeTone === "accent" ? c.accent : badgeTone === "warning" ? c.statusWarning : badgeTone === "danger" ? c.statusDanger : badgeTone === "success" ? c.statusSuccess : c.foregroundMuted,
            fontSize: 11,
            fontWeight: badgeTone && badgeTone !== "muted" ? "600" : "400",
            maxWidth: 88,
          }}
        >
          {badge}
        </Text>
      ) : null}
      {trailing}
    </Pressable>
  );
}

export function Field({
  label,
  value,
  onChangeText,
  theme,
  disabled,
  placeholder,
  secret,
  onSubmit,
  search,
  action,
  mono,
  hint,
}: {
  label: string;
  value: string;
  onChangeText(value: string): void;
  theme: Theme;
  disabled?: boolean;
  placeholder?: string;
  secret?: boolean;
  onSubmit?(): void;
  search?: boolean;
  action?: ReactNode;
  mono?: boolean;
  hint?: string;
}) {
  const c = theme.colors;
  const input = (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: c.surface0,
        minHeight: controlHeight,
        borderWidth: 1,
        borderColor: c.border,
        borderRadius: 6,
        paddingHorizontal: 9,
        gap: 6,
        opacity: disabled ? 0.6 : 1,
      }}
    >
      {search ? <Icon name="Search" size={14} color={c.foregroundMuted} /> : null}
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmit}
        editable={!disabled}
        secureTextEntry={secret}
        placeholder={placeholder}
        placeholderTextColor={c.foregroundMuted}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        style={{
          flex: 1,
          minWidth: 0,
          color: c.foreground,
          fontSize: 13,
          fontFamily: mono ? "monospace" : undefined,
          paddingVertical: 5,
        }}
      />
      {search && value ? (
        <Pressable accessibilityRole="button" accessibilityLabel="清除搜索" onPress={() => onChangeText("")} style={{ padding: 2 }}>
          <Icon name="X" size={13} color={c.foregroundMuted} />
        </Pressable>
      ) : null}
    </View>
  );
  return (
    <View style={{ gap: 4, minWidth: 0 }}>
      {!search && <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "500" }}>{label}</Text>}
      {action ? <View style={fieldRow}><View style={{ flex: 1, minWidth: 95 }}>{input}</View>{action}</View> : input}
      {hint ? <Caption theme={theme}>{hint}</Caption> : null}
    </View>
  );
}

export function Pane({
  theme,
  compact,
  inDetail,
  onBack,
  backLabel,
  backIcon,
  list,
  tools,
  sidebarFooter,
  detail,
  revision,
}: {
  theme: Theme;
  compact: boolean;
  inDetail: boolean;
  onBack(): void;
  backLabel?: string;
  backIcon?: ReactNode;
  list: ReactNode;
  tools?: ReactNode;
  sidebarFooter?: ReactNode;
  detail: ReactNode;
  revision?: string;
}) {
  const c = theme.colors;
  const showList = !compact || !inDetail;
  const showDetail = !compact || inDetail;
  return (
    <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
      {showList && (
        <View
          style={{
            ...(compact ? { flex: 1 } : { width: 268, borderRightWidth: 1, borderRightColor: c.border }),
            minHeight: 0,
            backgroundColor: c.surface1,
          }}
        >
          {tools && <View style={{ padding: 10, gap: 7, borderBottomWidth: 1, borderBottomColor: c.border }}>{tools}</View>}
          <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ padding: 6, gap: 2 }}>
            {list}
          </ScrollView>
          {sidebarFooter && <View style={{ padding: 8, borderTopWidth: 1, borderTopColor: c.border }}>{sidebarFooter}</View>}
        </View>
      )}
      {showDetail && (
        <View style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: c.surface0 }}>
          {compact && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: c.border, backgroundColor: c.surface1 }}>
              <Button label="返回列表" icon="ChevronLeft" small theme={theme} onPress={onBack} />
              {backIcon}
              {backLabel ? <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 13, fontWeight: "600" }}>{backLabel}</Text> : null}
            </View>
          )}
          <ScrollView
            key={revision}
            keyboardShouldPersistTaps="handled"
            style={{ flex: 1, minWidth: 0 }}
            contentContainerStyle={{
              paddingHorizontal: compact ? 12 : 24,
              paddingVertical: compact ? 12 : 18,
              gap: 14,
              maxWidth: 820,
              width: "100%",
              alignSelf: "flex-start",
            }}
          >
            {detail}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

export function matches(search: string, ...values: (string | undefined)[]) {
  const query = search.trim().toLowerCase();
  if (!query) return true;
  return values.some((value) => value?.toLowerCase().includes(query));
}

export function shortenPath(fullPath: string): string {
  return fullPath.replace(/^\/(?:Users|home)\/[^/]+/, "~").replace(/^[A-Za-z]:\\Users\\[^\\]+/, "~");
}
