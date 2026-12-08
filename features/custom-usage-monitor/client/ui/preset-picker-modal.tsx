import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { getUsageIcon } from "../../shared/icons";
import { STRATEGY_PRESETS, type StrategyPreset } from "../../shared/presets";

export interface PresetPickerModalProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  onSelect(preset: StrategyPreset): void;
  theme: PluginTheme;
  compact: boolean;
}

export function PresetPickerModal({
  open,
  onOpenChange,
  onSelect,
  theme,
  compact,
}: PresetPickerModalProps) {
  return (
    <Modal title="选择用量监控模板" open={open} onOpenChange={onOpenChange}>
      <Modal.Content>
        <View style={{ gap: 10 }}>
          <Text style={{ fontSize: 13, lineHeight: 19, color: theme.colors.foregroundMuted }}>
            预置模板已自动填好常用网关的接口路径、计算公式与重置规则，选用后只需补充 API Key（自建中转需替换域名）即可测试并启用。
          </Text>
          <View style={{ gap: 10 }}>
            {STRATEGY_PRESETS.map((preset) => {
              const iconDef = getUsageIcon(preset.template.icon);
              return (
                <Pressable
                  key={preset.id}
                  accessibilityRole="button"
                  onPress={() => {
                    onSelect(preset);
                    onOpenChange(false);
                  }}
                  style={({ pressed }) => ({
                    padding: compact ? 12 : 14,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: pressed ? theme.colors.accent : theme.colors.border,
                    backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
                    gap: 6,
                  })}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <View
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 7,
                        backgroundColor: theme.colors.surface2,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Icon icon={{ svg: iconDef.svg }} size={16} color={theme.colors.foreground} />
                    </View>
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: "600",
                        color: theme.colors.foreground,
                        flex: 1,
                      }}
                    >
                      {preset.title}
                    </Text>
                    <View
                      style={{
                        paddingHorizontal: 7,
                        paddingVertical: 2,
                        borderRadius: 6,
                        backgroundColor: theme.colors.surface2,
                      }}
                    >
                      <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                        {preset.badge}
                      </Text>
                    </View>
                  </View>
                  <Text style={{ fontSize: 12, lineHeight: 18, color: theme.colors.foregroundMuted }}>
                    {preset.description}
                  </Text>
                  <Text style={{ fontSize: 11, color: theme.colors.accent }}>
                    {preset.setupHint}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}
