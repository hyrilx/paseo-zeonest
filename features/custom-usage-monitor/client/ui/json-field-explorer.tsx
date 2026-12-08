import type { PluginTheme } from "@getpaseo/plugin";
import { TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { JsonFieldSuggestion } from "../../shared/formula";

export interface JsonFieldExplorerProps {
  fields: readonly JsonFieldSuggestion[];
  activeTargetLabel: string | null;
  onInsertPath?: (path: string) => void;
  theme: PluginTheme;
}

export function JsonFieldExplorer({
  fields,
  activeTargetLabel,
  onInsertPath,
  theme,
}: JsonFieldExplorerProps) {
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [onlyNumeric, setOnlyNumeric] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return fields.filter((field) => {
      if (onlyNumeric && field.numericValue === null) return false;
      if (!q) return true;
      return field.path.toLowerCase().includes(q) || field.preview.toLowerCase().includes(q);
    });
  }, [fields, onlyNumeric, query]);

  async function handleSelect(path: string) {
    if (onInsertPath && activeTargetLabel) {
      onInsertPath(path);
      toast.show(`已填入「${activeTargetLabel}」：${path}`, { variant: "success" });
      return;
    }
    try {
      await copyText(path);
      toast.show(`已复制路径：${path}`, { variant: "info" });
    } catch {
      toast.error("复制失败，请手动输入路径");
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="搜索响应字段路径或数值…"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={{
            flex: 1,
            minWidth: 160,
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 6,
            fontSize: 12,
            color: theme.colors.foreground,
            backgroundColor: theme.colors.surface0,
          }}
        />
        <Pressable
          accessibilityRole="button"
          onPress={() => setOnlyNumeric((prev) => !prev)}
          style={{
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: onlyNumeric ? theme.colors.accent : theme.colors.border,
            backgroundColor: onlyNumeric ? theme.colors.surface2 : theme.colors.surface0,
          }}
        >
          <Text
            style={{
              fontSize: 12,
              color: onlyNumeric ? theme.colors.accent : theme.colors.foregroundMuted,
              fontWeight: onlyNumeric ? "600" : "400",
            }}
          >
            仅看数值
          </Text>
        </Pressable>
      </View>

      <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
        {activeTargetLabel
          ? `点击任意字段将直接填入「${activeTargetLabel}」；共 ${filtered.length} / ${fields.length} 项`
          : `点击任意字段即可复制路径（先点选下方任意公式框即可一键填入）；共 ${filtered.length} / ${fields.length} 项`}
      </Text>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {filtered.slice(0, 40).map((field) => (
          <Pressable
            key={field.path}
            accessibilityRole="button"
            onPress={() => void handleSelect(field.path)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 8,
              paddingVertical: 5,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface0,
              maxWidth: "100%",
            })}
          >
            <Text
              numberOfLines={1}
              style={{
                fontSize: 12,
                fontWeight: "500",
                color: theme.colors.foreground,
                flexShrink: 1,
              }}
            >
              {field.path}
            </Text>
            <Text
              numberOfLines={1}
              style={{
                fontSize: 11,
                color:
                  field.numericValue !== null
                    ? theme.colors.accent
                    : theme.colors.foregroundMuted,
              }}
            >
              = {field.preview}
            </Text>
          </Pressable>
        ))}
        {filtered.length === 0 ? (
          <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
            没有匹配的响应字段。
          </Text>
        ) : null}
      </View>
    </View>
  );
}
