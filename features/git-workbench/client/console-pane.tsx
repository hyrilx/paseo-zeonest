import { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Icon, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { GitConsoleEntry } from "../shared/contracts";
import { Badge, Button, Caption, Chip, SearchInput, uiStyles, type Colors } from "./ui.tsx";

function formatClock(timestampMs: number): string {
  const d = new Date(timestampMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function GitConsolePane({
  colors,
  entries,
  busy,
  onClear,
  onRefresh,
}: {
  colors: Colors;
  entries: GitConsoleEntry[];
  busy: boolean;
  onClear(): void;
  onRefresh(): void;
}) {
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [onlyErrors, setOnlyErrors] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = entries.filter((entry) => {
      if (onlyErrors && entry.ok) return false;
      if (!q) return true;
      return (
        entry.command.toLowerCase().includes(q) ||
        entry.stdout.toLowerCase().includes(q) ||
        entry.stderr.toLowerCase().includes(q)
      );
    });
    return [...list].reverse();
  }, [entries, search, onlyErrors]);

  return (
    <View style={[local.root, { backgroundColor: colors.surface0 }]}>
      <View style={[local.subBar, { borderBottomColor: colors.border, backgroundColor: colors.surface1 }]}>
        <View style={local.searchWrap}>
          <SearchInput
            colors={colors}
            value={search}
            onChange={setSearch}
            placeholder="筛选 Git 命令或输出…"
            label="筛选命令行日志"
          />
        </View>
        <Chip
          colors={colors}
          label="仅看失败"
          icon="TriangleAlert"
          tone="danger"
          active={onlyErrors}
          onPress={() => setOnlyErrors((v) => !v)}
        />
        <Button
          colors={colors}
          small
          icon="RefreshCw"
          iconOnly
          label="刷新命令行输出"
          disabled={busy}
          onPress={onRefresh}
        />
        <Button
          colors={colors}
          small
          icon="Trash2"
          label="清空"
          disabled={busy || entries.length === 0}
          onPress={onClear}
        />
      </View>

      <ScrollView style={uiStyles.region} contentContainerStyle={local.list} nestedScrollEnabled>
        {filtered.length === 0 ? (
          <View style={local.empty}>
            <Icon name="SquareTerminal" size={20} color={colors.foregroundMuted} />
            <Caption colors={colors}>
              {entries.length === 0
                ? "通过面板执行暂存、提交、拉取、推送、切换分支等操作后，此处会实时记录对应的 Git 命令与输出。"
                : "没有匹配的命令记录。"}
            </Caption>
          </View>
        ) : (
          filtered.map((entry) => (
            <View
              key={entry.id}
              style={[
                local.entry,
                {
                  borderColor: entry.ok ? colors.border : colors.statusDanger,
                  backgroundColor: colors.surface1,
                },
              ]}
            >
              <View style={local.entryHead}>
                <Text style={[uiStyles.mono, uiStyles.tabular, local.clock, { color: colors.foregroundMuted }]}>
                  {formatClock(entry.timestamp)}
                </Text>
                <Text selectable style={[uiStyles.mono, local.cmd, { color: colors.accent }]}>
                  $ {entry.command}
                </Text>
                <Badge colors={colors} tone={entry.ok ? "success" : "danger"} mono>
                  {entry.ok ? `✓ ${entry.durationMs}ms` : `✗ exit ${entry.exitCode}`}
                </Badge>
                <Button
                  colors={colors}
                  small
                  icon="Copy"
                  iconOnly
                  label={`复制命令 ${entry.command}`}
                  onPress={() => {
                    void copyText(entry.command).then(
                      () => toast.show("已复制 Git 命令", { variant: "success" }),
                      () => toast.error("复制失败"),
                    );
                  }}
                />
              </View>
              {entry.stdout ? (
                <Text selectable style={[uiStyles.mono, local.out, { color: colors.foreground }]}>
                  {entry.stdout}
                </Text>
              ) : null}
              {entry.stderr ? (
                <Text
                  selectable
                  style={[
                    uiStyles.mono,
                    local.out,
                    { color: entry.ok ? colors.foregroundMuted : colors.statusDanger },
                  ]}
                >
                  {entry.stderr}
                </Text>
              ) : null}
            </View>
          ))
        )}
      </ScrollView>
    </View>
  );
}

const local = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0 },
  subBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderBottomWidth: 1,
    flexShrink: 0,
  },
  searchWrap: { flex: 1, maxWidth: 280, minWidth: 120 },
  list: { padding: 8, gap: 6, paddingBottom: 14 },
  empty: { padding: 20, alignItems: "center", gap: 6 },
  entry: { borderWidth: 1, borderRadius: 6, padding: 8, gap: 4 },
  entryHead: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  clock: { fontSize: 11, flexShrink: 0 },
  cmd: { flex: 1, minWidth: 140, fontSize: 12, fontWeight: "700" },
  out: { fontSize: 11.5, lineHeight: 16, paddingLeft: 4 },
});
