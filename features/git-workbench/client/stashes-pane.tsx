import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon, Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import type { StashItem } from "../shared/contracts";
import { Badge, Button, Caption, formatRelativeTime, uiStyles, type Colors } from "./ui.tsx";

export const StashesPane = memo(function StashesPane({
  colors,
  stashes,
  loading,
  selectedRef,
  busy,
  hasChanges,
  onSaveStash,
  onSelectStash,
  onStashAction,
}: {
  colors: Colors;
  stashes: StashItem[];
  loading: boolean;
  selectedRef?: string;
  busy: boolean;
  hasChanges: boolean;
  onSaveStash(): void;
  onSelectStash(stash: StashItem): void;
  onStashAction(ref: string, action: "apply" | "pop" | "drop"): void;
}) {
  return (
    <View style={local.root}>
      <View style={local.topBar}>
        <Button
          colors={colors}
          primary
          small
          icon="Archive"
          label="保存当前更改到暂存 (Stash)"
          disabled={busy || !hasChanges}
          onPress={onSaveStash}
        />
      </View>

      <ScrollView style={uiStyles.region} contentContainerStyle={local.list} nestedScrollEnabled>
        {loading && stashes.length === 0 ? (
          <View style={local.center}><Loading /></View>
        ) : stashes.length === 0 ? (
          <View style={local.center}>
            <Icon name="Archive" size={22} color={colors.foregroundMuted} />
            <Caption colors={colors}>暂无暂存记录。需要临时切换分支时，可将工作区改动保存到此处。</Caption>
          </View>
        ) : (
          stashes.map((item) => {
            const active = selectedRef === item.ref;
            return (
              <View
                key={item.ref}
                style={[
                  local.card,
                  {
                    borderColor: active ? colors.accent : colors.border,
                    backgroundColor: active ? colors.surface2 : colors.surface0,
                  },
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`查看暂存 ${item.ref}`}
                  onPress={() => onSelectStash(item)}
                  style={local.cardTop}
                >
                  <View style={uiStyles.inline}>
                    <Badge colors={colors} tone="accent" mono>{item.ref}</Badge>
                    {item.branch ? <Badge colors={colors} mono>{item.branch}</Badge> : null}
                    <View style={{ flex: 1 }} />
                    <Caption colors={colors}>{formatRelativeTime(item.date)}</Caption>
                  </View>
                  <Text numberOfLines={2} style={[uiStyles.label, { color: colors.foreground, fontWeight: "600" }]}>
                    {item.message}
                  </Text>
                </Pressable>
                <View style={[local.cardActions, { borderTopColor: colors.border }]}>
                  <Button colors={colors} small icon="Download" label="应用" disabled={busy} onPress={() => onStashAction(item.ref, "apply")} />
                  <Button colors={colors} small primary icon="PackageOpen" label="弹出" disabled={busy} onPress={() => onStashAction(item.ref, "pop")} />
                  <Button colors={colors} small danger icon="Trash2" label="删除" disabled={busy} onPress={() => onStashAction(item.ref, "drop")} />
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
});

const local = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0 },
  topBar: { padding: 8, paddingBottom: 4 },
  list: { padding: 8, gap: 8 },
  center: { padding: 24, alignItems: "center", gap: 8 },
  card: { borderRadius: 6, borderWidth: 1, overflow: "hidden" },
  cardTop: { padding: 8, gap: 5 },
  cardActions: { flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 6, borderTopWidth: 1 },
});
