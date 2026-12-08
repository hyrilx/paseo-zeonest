import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { USAGE_ICON_CATALOG, type UsageIconId } from "../../shared/icons";

export interface IconPickerProps {
  value: UsageIconId;
  onChange(value: UsageIconId): void;
  theme: PluginTheme;
  compact: boolean;
}

export function IconPicker({ value, onChange, theme, compact }: IconPickerProps) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {USAGE_ICON_CATALOG.map((item) => {
        const selected = item.id === value;
        return (
          <Pressable
            key={item.id}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={`图标 ${item.label}`}
            onPress={() => onChange(item.id)}
            style={({ pressed }) => ({
              width: compact ? 64 : 72,
              paddingVertical: 8,
              paddingHorizontal: 6,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: selected ? theme.colors.accent : theme.colors.border,
              backgroundColor: selected
                ? theme.colors.surface2
                : pressed
                  ? theme.colors.surface2
                  : theme.colors.surface1,
              alignItems: "center",
              gap: 4,
            })}
          >
            <Icon
              icon={{ svg: item.svg }}
              size={18}
              color={selected ? theme.colors.accent : theme.colors.foreground}
            />
            <Text
              numberOfLines={1}
              style={{
                fontSize: 11,
                color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
                fontWeight: selected ? "600" : "400",
              }}
            >
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
