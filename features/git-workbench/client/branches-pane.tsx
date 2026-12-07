import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon, Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import type { BranchInfo, BranchList } from "../shared/contracts";
import { Badge, Button, Caption, SearchInput, formatRelativeTime, uiStyles, type Colors } from "./ui.tsx";

function BranchRow({
  colors,
  branch,
  currentBranch,
  expanded,
  busy,
  onToggleExpand,
  onCheckout,
  onMerge,
  onRebase,
  onCompare,
  onRename,
  onDelete,
  onCreateFrom,
}: {
  colors: Colors;
  branch: BranchInfo;
  currentBranch?: string;
  expanded: boolean;
  busy: boolean;
  onToggleExpand(): void;
  onCheckout(): void;
  onMerge(): void;
  onRebase(): void;
  onCompare(): void;
  onRename?: () => void;
  onDelete?: () => void;
  onCreateFrom(): void;
}) {
  const icon = branch.kind === "tag" ? "Tag" : branch.kind === "remote" ? "Cloud" : "GitBranch";
  const iconColor = branch.current ? colors.accent : branch.kind === "tag" ? colors.statusWarning : colors.foregroundMuted;

  return (
    <View
      style={[
        local.branchCard,
        {
          borderColor: expanded || branch.current ? colors.accent : "transparent",
          backgroundColor: expanded ? colors.surface0 : branch.current ? colors.surface2 : "transparent",
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${branch.kind === "tag" ? "标签" : "分支"} ${branch.name}`}
        onPress={onToggleExpand}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
          local.branchHead,
          !expanded && (pressed || hovered) && { backgroundColor: colors.surface0 },
        ]}
      >
        <Icon name={icon} size={13} color={iconColor} />
        <View style={local.branchInfo}>
          <View style={uiStyles.inline}>
            <Text
              numberOfLines={1}
              style={[
                uiStyles.mono,
                local.branchName,
                { color: colors.foreground, fontWeight: branch.current ? "700" : "500" },
              ]}
            >
              {branch.name}
            </Text>
            {branch.current ? <Badge colors={colors} tone="accent">HEAD</Badge> : null}
            {branch.ahead ? (
              <Text style={[uiStyles.mono, uiStyles.tabular, local.ab, { color: colors.statusSuccess }]}>
                ↑{branch.ahead}
              </Text>
            ) : null}
            {branch.behind ? (
              <Text style={[uiStyles.mono, uiStyles.tabular, local.ab, { color: colors.statusWarning }]}>
                ↓{branch.behind}
              </Text>
            ) : null}
          </View>
          <Caption colors={colors} numberOfLines={1}>
            {branch.shortOid} · {branch.subject || formatRelativeTime(branch.authorDate)}
          </Caption>
        </View>
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={12} color={colors.foregroundMuted} />
      </Pressable>

      {expanded ? (
        <View style={[local.branchActions, { borderTopColor: colors.border }]}>
          {!branch.current ? (
            <Button colors={colors} small primary icon="LogIn" label="检出" disabled={busy} onPress={onCheckout} />
          ) : null}
          <Button colors={colors} small icon="GitBranchPlus" label="建分支" disabled={busy} onPress={onCreateFrom} />
          {!branch.current && currentBranch ? (
            <>
              <Button colors={colors} small icon="GitMerge" label="合并" disabled={busy} onPress={onMerge} />
              <Button colors={colors} small icon="GitPullRequestArrow" label="变基" disabled={busy} onPress={onRebase} />
              <Button colors={colors} small icon="GitCompare" label="与当前比较" disabled={busy} onPress={onCompare} />
            </>
          ) : null}
          {branch.kind === "local" && onRename ? (
            <Button colors={colors} small icon="Pencil" label="重命名" disabled={busy} onPress={onRename} />
          ) : null}
          {branch.kind === "local" && !branch.current && onDelete ? (
            <Button colors={colors} small danger icon="Trash2" label="删除" disabled={busy} onPress={onDelete} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function BranchesPane({
  colors,
  branches,
  loading,
  currentBranch,
  busy,
  onNewBranch,
  onCheckout,
  onMerge,
  onRebase,
  onCompare,
  onRename,
  onDelete,
  onCreateFrom,
}: {
  colors: Colors;
  branches?: BranchList;
  loading: boolean;
  currentBranch?: string;
  busy: boolean;
  onNewBranch(): void;
  onCheckout(branch: BranchInfo): void;
  onMerge(branch: BranchInfo): void;
  onRebase(branch: BranchInfo): void;
  onCompare(branch: BranchInfo): void;
  onRename(branch: BranchInfo): void;
  onDelete(branch: BranchInfo): void;
  onCreateFrom(branch: BranchInfo): void;
}) {
  const [search, setSearch] = useState("");
  const [expandedKey, setExpandedKey] = useState<string>("");

  const q = search.trim().toLowerCase();
  const filter = (list: BranchInfo[]) =>
    q ? list.filter((b) => b.name.toLowerCase().includes(q) || b.subject.toLowerCase().includes(q)) : list;

  const localList = useMemo(() => filter(branches?.local ?? []), [branches?.local, q]);
  const remoteList = useMemo(() => filter(branches?.remote ?? []), [branches?.remote, q]);
  const tagList = useMemo(() => filter(branches?.tags ?? []), [branches?.tags, q]);

  const toggle = (key: string) => setExpandedKey((prev) => (prev === key ? "" : key));

  return (
    <View style={local.root}>
      <View style={local.topBar}>
        <SearchInput
          colors={colors}
          value={search}
          onChange={setSearch}
          placeholder="搜索本地、远端分支或标签…"
          label="搜索分支"
        />
        <Button colors={colors} small primary icon="GitBranchPlus" label="新建" disabled={busy} onPress={onNewBranch} />
      </View>

      <ScrollView style={uiStyles.region} contentContainerStyle={local.list} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        {loading && !branches ? (
          <View style={local.center}><Loading /></View>
        ) : (
          <>
            <View style={local.group}>
              <View style={local.groupHead}>
                <Text style={[local.groupTitle, { color: colors.foregroundMuted }]}>本地分支</Text>
                <Badge colors={colors}>{localList.length}</Badge>
              </View>
              {localList.length === 0 ? <Caption colors={colors}>无本地分支。</Caption> : null}
              {localList.map((b) => (
                <BranchRow
                  key={b.fullName}
                  colors={colors}
                  branch={b}
                  currentBranch={currentBranch}
                  expanded={expandedKey === b.fullName}
                  busy={busy}
                  onToggleExpand={() => toggle(b.fullName)}
                  onCheckout={() => onCheckout(b)}
                  onMerge={() => onMerge(b)}
                  onRebase={() => onRebase(b)}
                  onCompare={() => onCompare(b)}
                  onRename={() => onRename(b)}
                  onDelete={() => onDelete(b)}
                  onCreateFrom={() => onCreateFrom(b)}
                />
              ))}
            </View>

            {remoteList.length > 0 ? (
              <View style={local.group}>
                <View style={local.groupHead}>
                  <Text style={[local.groupTitle, { color: colors.foregroundMuted }]}>远程分支</Text>
                  <Badge colors={colors}>{remoteList.length}</Badge>
                </View>
                {remoteList.map((b) => (
                  <BranchRow
                    key={b.fullName}
                    colors={colors}
                    branch={b}
                    currentBranch={currentBranch}
                    expanded={expandedKey === b.fullName}
                    busy={busy}
                    onToggleExpand={() => toggle(b.fullName)}
                    onCheckout={() => onCheckout(b)}
                    onMerge={() => onMerge(b)}
                    onRebase={() => onRebase(b)}
                    onCompare={() => onCompare(b)}
                    onCreateFrom={() => onCreateFrom(b)}
                  />
                ))}
              </View>
            ) : null}

            {tagList.length > 0 ? (
              <View style={local.group}>
                <View style={local.groupHead}>
                  <Text style={[local.groupTitle, { color: colors.foregroundMuted }]}>标签 (Tags)</Text>
                  <Badge colors={colors}>{tagList.length}</Badge>
                </View>
                {tagList.map((b) => (
                  <BranchRow
                    key={b.fullName}
                    colors={colors}
                    branch={b}
                    currentBranch={currentBranch}
                    expanded={expandedKey === b.fullName}
                    busy={busy}
                    onToggleExpand={() => toggle(b.fullName)}
                    onCheckout={() => onCheckout(b)}
                    onMerge={() => onMerge(b)}
                    onRebase={() => onRebase(b)}
                    onCompare={() => onCompare(b)}
                    onCreateFrom={() => onCreateFrom(b)}
                  />
                ))}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const local = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0 },
  topBar: { flexDirection: "row", alignItems: "center", gap: 6, padding: 8, paddingBottom: 4 },
  list: { paddingHorizontal: 6, paddingBottom: 14, gap: 10 },
  center: { padding: 24, alignItems: "center" },
  group: { gap: 3 },
  groupHead: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4, paddingVertical: 2 },
  groupTitle: { fontSize: 11.5, fontWeight: "700" },
  branchCard: { borderRadius: 6, borderWidth: 1, overflow: "hidden" },
  branchHead: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 8, paddingVertical: 6 },
  branchInfo: { flex: 1, minWidth: 0, gap: 2 },
  branchName: { fontSize: 12.5, flexShrink: 1 },
  ab: { fontSize: 11, fontWeight: "700" },
  branchActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 5,
    padding: 7,
    borderTopWidth: 1,
  },
});
