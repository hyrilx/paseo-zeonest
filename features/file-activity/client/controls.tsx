import { useState, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { Kind } from "./types";

export type Colors = PluginSurfaceProps["theme"]["colors"];
type PressState = { pressed: boolean; hovered?: boolean };
type ControlProps = { colors: Colors; compact?: boolean };

export function kindToneColor(kind: Kind, colors: Colors): string {
  if (kind === "create") return colors.statusSuccess;
  if (kind === "delete") return colors.statusDanger;
  if (kind === "edit") return colors.accent;
  return colors.foregroundMuted;
}

export function Action({
  label,
  text = label,
  icon,
  selected,
  disabled,
  count,
  tone,
  subtle,
  onPress,
  colors,
  compact,
  role = "button",
  align = "center",
  testID,
}: ControlProps & {
  label: string;
  text?: string;
  icon?: string;
  selected?: boolean;
  disabled?: boolean;
  count?: number;
  tone?: string;
  subtle?: boolean;
  onPress(): void;
  role?: "button" | "checkbox" | "radio";
  align?: "center" | "flex-start";
  testID?: string;
}) {
  const activeColor = tone ?? colors.foreground;
  const color = disabled
    ? colors.foregroundMuted
    : selected
      ? activeColor
      : subtle
        ? colors.foregroundMuted
        : colors.foreground;
  const iconOnly = !text && count === undefined;
  return (
    <Pressable
      testID={testID}
      accessibilityRole={role}
      accessibilityLabel={label}
      aria-checked={role === "checkbox" || role === "radio" ? !!selected : undefined}
      aria-disabled={!!disabled}
      accessibilityState={{
        disabled: !!disabled,
        ...(role === "checkbox" || role === "radio"
          ? { checked: !!selected }
          : selected !== undefined
            ? { selected }
            : {}),
      }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => ({
        minHeight: compact ? 44 : 28,
        minWidth: compact ? 44 : iconOnly ? 28 : 26,
        paddingHorizontal: iconOnly ? 5 : 8,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: align,
        gap: 5,
        flexShrink: 1,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: selected ? colors.border : "transparent",
        backgroundColor: selected
          ? colors.surface2
          : pressed || hovered
            ? colors.surface1
            : "transparent",
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={13} color={color} /> : null}
      {text ? (
        <Text
          numberOfLines={1}
          style={{
            color,
            fontSize: 12,
            fontWeight: selected ? "600" : "400",
            flexShrink: 1,
          }}
        >
          {text}
        </Text>
      ) : null}
      {count !== undefined ? (
        <Text
          style={{
            color: colors.foregroundMuted,
            fontSize: 11,
            fontVariant: ["tabular-nums"],
          }}
        >
          {count}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function Choices<Value extends string>({
  label,
  value,
  options,
  onChange,
  colors,
  compact,
  iconOnly,
}: ControlProps & {
  label: string;
  value: Value;
  options: readonly { label: string; shortLabel?: string; icon?: string; value: Value }[];
  onChange(value: Value): void;
  iconOnly?: boolean;
}) {
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        flexDirection: "row",
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 7,
        padding: 2,
        gap: 2,
        flexShrink: 1,
      }}
    >
      {options.map((option) => {
        const selected = option.value === value;
        const displayText = iconOnly ? "" : (option.shortLabel ?? option.label);
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            aria-checked={selected}
            accessibilityState={{ checked: selected }}
            onPress={() => onChange(option.value)}
            style={({ pressed, hovered }: PressState) => ({
              minHeight: compact ? 38 : 24,
              minWidth: compact ? 38 : iconOnly ? 26 : 24,
              paddingHorizontal: iconOnly ? 6 : 8,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              borderRadius: 5,
              backgroundColor: selected
                ? colors.surface2
                : pressed || hovered
                  ? colors.surface0
                  : "transparent",
              opacity: pressed ? 0.85 : 1,
            })}
          >
            {option.icon ? (
              <Icon
                name={option.icon}
                size={13}
                color={selected ? colors.foreground : colors.foregroundMuted}
              />
            ) : null}
            {displayText ? (
              <Text
                numberOfLines={1}
                style={{
                  color: selected ? colors.foreground : colors.foregroundMuted,
                  fontSize: 12,
                  fontWeight: selected ? "600" : "400",
                }}
              >
                {displayText}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function KindChip({
  kind,
  label,
  count,
  selected,
  colors,
  compact,
  onPress,
}: ControlProps & {
  kind: Kind;
  label: string;
  count: number;
  selected: boolean;
  onPress(): void;
}) {
  const tone = kindToneColor(kind, colors);
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      aria-checked={selected}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={({ pressed, hovered }: PressState) => ({
        minHeight: compact ? 38 : 25,
        paddingHorizontal: compact ? 7 : 5,
        flexDirection: "row",
        alignItems: "center",
        gap: compact ? 5 : 3.5,
        borderRadius: 5,
        borderWidth: 1,
        borderColor: selected ? colors.border : "transparent",
        backgroundColor: selected
          ? colors.surface2
          : pressed || hovered
            ? colors.surface1
            : "transparent",
        opacity: selected ? 1 : pressed ? 0.75 : 0.6,
      })}
    >
      <View
        style={{
          width: 5,
          height: 5,
          borderRadius: 2.5,
          backgroundColor: tone,
          opacity: selected ? 1 : 0.55,
        }}
      />
      <Text
        numberOfLines={1}
        style={{
          color: selected ? colors.foreground : colors.foregroundMuted,
          fontSize: 11,
          fontWeight: selected ? "600" : "400",
        }}
      >
        {label}
      </Text>
      <Text
        style={{
          color: count > 0 && selected ? colors.foreground : colors.foregroundMuted,
          fontSize: 10.5,
          fontVariant: ["tabular-nums"],
        }}
      >
        {count}
      </Text>
    </Pressable>
  );
}

export function KindBadge({
  kind,
  label,
  colors,
}: {
  kind: Kind;
  label: string;
  colors: Colors;
}) {
  const tone = kindToneColor(kind, colors);
  return (
    <View
      style={{
        minWidth: 22,
        height: 20,
        paddingHorizontal: 5,
        borderRadius: 4,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: colors.border,
      }}
    >
      <View
        pointerEvents="none"
        style={{
          ...StyleSheet.absoluteFillObject,
          backgroundColor: tone,
          opacity: kind === "read" ? 0.08 : 0.14,
        }}
      />
      <Text
        style={{
          color: tone,
          fontSize: 10.5,
          fontWeight: "700",
          includeFontPadding: false,
        }}
      >
        {label}
      </Text>
    </View>
  );
}

export function SearchField({
  value,
  onChange,
  placeholder,
  colors,
  compact,
}: ControlProps & {
  value: string;
  onChange(next: string): void;
  placeholder: string;
}) {
  return (
    <View
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: compact ? 40 : 28,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 8,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: value ? colors.accent : colors.border,
        backgroundColor: colors.surface1,
      }}
    >
      <Icon name="Search" size={13} color={colors.foregroundMuted} />
      <TextInput
        accessibilityLabel="筛选路径或工具"
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.foregroundMuted}
        autoCapitalize="none"
        autoCorrect={false}
        style={{
          flex: 1,
          minWidth: 0,
          paddingVertical: Platform.OS === "web" ? 4 : 2,
          paddingHorizontal: 0,
          fontSize: 12,
          color: colors.foreground,
          includeFontPadding: false,
        }}
      />
      {value ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="清除筛选"
          onPress={() => onChange("")}
          hitSlop={6}
          style={({ pressed }) => ({
            minWidth: compact ? 32 : 20,
            minHeight: compact ? 32 : 20,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 4,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Icon name="X" size={13} color={colors.foregroundMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function PickerOption({
  label,
  description,
  badge,
  badgeTone,
  leading,
  value,
  selected,
  colors,
  onSelect,
}: {
  label: string;
  description?: string;
  badge?: string;
  badgeTone?: string;
  leading?: ReactNode;
  value: string;
  selected: boolean;
  colors: Colors;
  onSelect(): void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      aria-checked={selected}
      accessibilityState={{ checked: selected }}
      testID={"file-activity-option-" + value}
      onPress={onSelect}
      style={({ pressed, hovered }: PressState) => ({
        minHeight: 44,
        paddingHorizontal: 10,
        paddingVertical: 8,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        borderRadius: 6,
        backgroundColor: selected
          ? colors.surface2
          : pressed || hovered
            ? colors.surface1
            : "transparent",
      })}
    >
      {leading ?? (
        <Icon
          name={selected ? "Check" : "Minus"}
          size={14}
          color={selected ? colors.accent : colors.foregroundMuted}
        />
      )}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text
          numberOfLines={2}
          style={{
            color: colors.foreground,
            fontSize: 13,
            fontWeight: selected ? "600" : "400",
          }}
        >
          {label}
        </Text>
        {description ? (
          <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11 }}>
            {description}
          </Text>
        ) : null}
      </View>
      {badge ? (
        <Text
          style={{
            color: badgeTone ?? colors.foregroundMuted,
            fontSize: 11,
            fontVariant: ["tabular-nums"],
            flexShrink: 0,
          }}
        >
          {badge}
        </Text>
      ) : null}
      {leading && selected ? <Icon name="Check" size={14} color={colors.accent} /> : null}
    </Pressable>
  );
}

export interface PickerItem<Value extends string> {
  label: string;
  value: Value;
  description?: string;
  badge?: string;
  badgeTone?: string;
}

export function Picker<Value extends string>({
  label,
  value,
  options,
  onChange,
  display,
  ...appearance
}: ControlProps & {
  label: string;
  value: Value;
  options: readonly PickerItem<Value>[];
  onChange(value: Value): void;
  display?: string;
}) {
  const [open, setOpen] = useState(false);
  const colors = appearance.colors;
  const activeOption = options.find((option) => option.value === value);
  return (
    <View style={{ minWidth: 0, flexShrink: 1 }}>
      <Action
        {...appearance}
        label={label}
        text={display ?? activeOption?.label ?? label}
        icon="ChevronsUpDown"
        align="flex-start"
        onPress={() => setOpen(true)}
      />
      {open ? (
        <Modal title={label} open onOpenChange={setOpen}>
          <Modal.Content scrollable={false} contentContainerStyle={{ padding: 8 }}>
            <ScrollView style={{ maxHeight: 420 }}>
              {options.map((option) => (
                <PickerOption
                  key={option.value}
                  label={option.label}
                  description={option.description}
                  badge={option.badge}
                  badgeTone={option.badgeTone}
                  value={option.value}
                  selected={option.value === value}
                  colors={colors}
                  onSelect={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                />
              ))}
            </ScrollView>
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}
