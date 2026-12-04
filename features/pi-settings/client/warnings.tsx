import { useState } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";

export function ConfigWarnings({ warnings, theme, layout }: Pick<PluginSurfaceProps, "theme" | "layout"> & { warnings: readonly string[] }) {
  const [expanded, setExpanded] = useState(false);
  if (warnings.length === 0) return null;
  const c = theme.colors;
  const textStyle = { color: c.statusWarning, fontSize: 12, lineHeight: 18 };
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: c.border, backgroundColor: c.surface1 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${expanded ? "收起" : "展开"}配置警告，共 ${warnings.length} 条`}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        style={({ pressed }) => ({
          minHeight: 36,
          paddingHorizontal: layout.compact ? 10 : 16,
          paddingVertical: 6,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          backgroundColor: pressed ? c.surface2 : c.surface1,
        })}
      >
        <Icon name="AlertTriangle" size={14} color={c.statusWarning} />
        <Text style={{ ...textStyle, fontWeight: "600" }}>配置警告（{warnings.length}）</Text>
        {!expanded && (
          <Text numberOfLines={1} ellipsizeMode="tail" style={{ ...textStyle, flex: 1 }}>
            {warnings[0]}
          </Text>
        )}
        {expanded && <View style={{ flex: 1 }} />}
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{expanded ? "收起" : "展开全部"}</Text>
      </Pressable>
      {expanded && (
        <View style={{ paddingHorizontal: layout.compact ? 10 : 16, paddingBottom: 10 }}>
          <ScrollView
            accessibilityLabel="配置警告列表"
            nestedScrollEnabled
            showsVerticalScrollIndicator
            style={{ maxHeight: layout.compact ? 160 : 220, flexGrow: 0 }}
            contentContainerStyle={{ gap: 6 }}
          >
            {warnings.map((warning, index) => <Text key={index} selectable style={textStyle}>{warning}</Text>)}
          </ScrollView>
        </View>
      )}
    </View>
  );
}
