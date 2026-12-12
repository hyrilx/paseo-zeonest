import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { SidebarSettings } from "../shared/settings";
import type { RegisteredSidebarItem } from "./sidebar-store";
import { ThemeSwitch, withAlpha } from "./theme-switch";

interface SidebarConfigPanelProps {
  colors: PluginSurfaceProps["theme"]["colors"];
  compact: boolean;
  orderedItems: readonly RegisteredSidebarItem[];
  config: SidebarSettings;
  disabled: boolean;
  onToggleHoverExpand(value: boolean): void;
  onMoveItem(itemId: string, delta: -1 | 1): void;
  onTogglePin(itemId: string, pinned: boolean): void;
}

export function SidebarConfigPanel({
  colors,
  compact,
  orderedItems,
  config,
  disabled,
  onToggleHoverExpand,
  onMoveItem,
  onTogglePin,
}: SidebarConfigPanelProps) {
  const pinnedCount = orderedItems.filter((item) => config.pinned[item.id] === true).length;
  const summary = orderedItems.length === 0
    ? `当前暂无已注册的侧边栏入口 · 悬停展开：${config.hoverExpand ? "开" : "关"}`
    : pinnedCount > 0
      ? `常驻外部 ${pinnedCount} / ${orderedItems.length} 项 · 悬停展开：${config.hoverExpand ? "开" : "关"}`
      : `全部 ${orderedItems.length} 项收入折叠区 · 悬停展开：${config.hoverExpand ? "开" : "关"}`;

  return (
    <View
      testID="zeonest-sidebar-settings"
      style={{
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
        borderRadius: 11,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          flexDirection: compact ? "column" : "row",
          alignItems: compact ? "flex-start" : "center",
          justifyContent: "space-between",
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 12,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 11, flex: 1, minWidth: 0 }}>
          <View
            style={{
              width: 34,
              height: 34,
              borderRadius: 9,
              backgroundColor: withAlpha(colors.accent, 0.11, colors.surface2),
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Icon name="SlidersHorizontal" size={16} color={colors.accent} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 14, fontWeight: "600", lineHeight: 20 }}>
              侧边栏折叠区
            </Text>
            <Text numberOfLines={compact ? 2 : 1} style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              {summary}
            </Text>
          </View>
        </View>

        <View
          style={{
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: 999,
            backgroundColor: withAlpha(colors.statusSuccess, 0.11, colors.surface2),
            flexShrink: 0,
          }}
        >
          <Text style={{ color: colors.statusSuccess, fontSize: 11, fontWeight: "600", lineHeight: 15 }}>
            立即生效 · 无需重载
          </Text>
        </View>
      </View>

      <View style={{ height: 1, backgroundColor: colors.border }} />

      <View
        testID="zeonest-sidebar-settings-body"
        style={{
          backgroundColor: colors.surface0,
          padding: 12,
          gap: 10,
        }}
      >
        <View
          testID="zeonest-sidebar-hover-row"
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            paddingHorizontal: 12,
            paddingVertical: 10,
            borderRadius: 9,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500", lineHeight: 18 }}>
              悬停自动展开
            </Text>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              鼠标悬停在侧边栏 Zeonest 折叠条时自动展开浮层菜单
            </Text>
          </View>
          <ThemeSwitch
            testID="zeonest-sidebar-hover-switch"
            accessibilityLabel="悬停自动展开侧边栏折叠区"
            value={config.hoverExpand}
            disabled={disabled}
            colors={colors}
            onValueChange={onToggleHoverExpand}
          />
        </View>

        {orderedItems.length === 0 ? (
          <View
            style={{
              paddingHorizontal: 12,
              paddingVertical: 14,
              borderRadius: 9,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
              gap: 4,
            }}
          >
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500", lineHeight: 18 }}>
              暂无已注册的侧边栏入口
            </Text>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              开启带有「侧边栏」入口的子功能并重新加载后，可在此调整展示顺序或设为常驻外部。
            </Text>
          </View>
        ) : (
          <View
            testID="zeonest-sidebar-pin-list"
            style={{
              borderRadius: 9,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
              overflow: "hidden",
            }}
          >
            {orderedItems.map((item, index) => {
              const pinned = config.pinned[item.id] === true;
              const showFeatureSubtitle = item.featureName && item.featureName !== item.title;
              return (
                <View
                  key={item.id}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    minHeight: compact ? 46 : 42,
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderTopWidth: index > 0 ? 1 : 0,
                    borderTopColor: colors.border,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                    <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13, fontWeight: "500", lineHeight: 18 }}>
                      {item.title}
                    </Text>
                    {showFeatureSubtitle && (
                      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 15 }}>
                        {item.featureName}
                      </Text>
                    )}
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    {orderedItems.length > 1 && (
                      <>
                        <Pressable
                          testID={`zeonest-sidebar-move-up-${item.id}`}
                          accessibilityRole="button"
                          accessibilityLabel={`上移 ${item.title}`}
                          accessibilityState={{ disabled: disabled || index === 0 }}
                          disabled={disabled || index === 0}
                          hitSlop={4}
                          onPress={() => onMoveItem(item.id, -1)}
                          style={({ pressed }) => ({
                            width: compact ? 34 : 28,
                            height: compact ? 34 : 28,
                            borderRadius: 6,
                            borderWidth: 1,
                            borderColor: colors.border,
                            alignItems: "center",
                            justifyContent: "center",
                            backgroundColor: pressed ? colors.surface2 : colors.surface0,
                            opacity: disabled || index === 0 ? 0.35 : 1,
                          })}
                        >
                          <Icon name="ArrowUp" size={13} color={colors.foregroundMuted} />
                        </Pressable>
                        <Pressable
                          testID={`zeonest-sidebar-move-down-${item.id}`}
                          accessibilityRole="button"
                          accessibilityLabel={`下移 ${item.title}`}
                          accessibilityState={{ disabled: disabled || index === orderedItems.length - 1 }}
                          disabled={disabled || index === orderedItems.length - 1}
                          hitSlop={4}
                          onPress={() => onMoveItem(item.id, 1)}
                          style={({ pressed }) => ({
                            width: compact ? 34 : 28,
                            height: compact ? 34 : 28,
                            borderRadius: 6,
                            borderWidth: 1,
                            borderColor: colors.border,
                            alignItems: "center",
                            justifyContent: "center",
                            backgroundColor: pressed ? colors.surface2 : colors.surface0,
                            opacity: disabled || index === orderedItems.length - 1 ? 0.35 : 1,
                          })}
                        >
                          <Icon name="ArrowDown" size={13} color={colors.foregroundMuted} />
                        </Pressable>
                      </>
                    )}
                    <Pressable
                      testID={`zeonest-sidebar-pin-${item.id}`}
                      accessibilityRole="checkbox"
                      accessibilityLabel={`${item.title}：常驻侧边栏外部`}
                      accessibilityState={{ checked: pinned, disabled }}
                      disabled={disabled}
                      hitSlop={4}
                      onPress={() => onTogglePin(item.id, !pinned)}
                      style={({ pressed }) => ({
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        minHeight: compact ? 34 : 28,
                        paddingHorizontal: 10,
                        borderRadius: 7,
                        borderWidth: 1,
                        borderColor: pinned ? colors.accent : colors.border,
                        backgroundColor: pinned
                          ? colors.accent
                          : pressed ? colors.surface2 : colors.surface0,
                        opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
                      })}
                    >
                      <Icon
                        name="Pin"
                        size={12}
                        color={pinned ? colors.accentForeground : colors.foregroundMuted}
                      />
                      <Text style={{
                        color: pinned ? colors.accentForeground : colors.foreground,
                        fontSize: 12,
                        fontWeight: pinned ? "600" : "500",
                        lineHeight: 16,
                      }}>
                        {pinned ? "已常驻" : "常驻"}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>
    </View>
  );
}
