import { memo, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon, Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import type { BranchInfo, BranchList } from "../shared/contracts";
import { buildNestedTree, type TreeNode } from "../shared/tree-utils";
import { Badge, Button, Caption, CompactFolderLabel, SearchInput, formatRelativeTime, treeIndent, uiStyles, type Colors } from "./ui.tsx";

function BranchRow({
  colors,
  branch,
  displayName,
  depth,
  currentBranch,
  expanded,
  busy,
  onToggleExpand,
  onCheckout,
  onMerge,
  onRebase,
  onCompare,
  onFilterLog,
  onRename,
  onDelete,
  onCreateFrom,
}: {
  colors: Colors;
  branch: BranchInfo;
  displayName: string;
  depth: number;
  currentBranch?: string;
  expanded: boolean;
  busy: boolean;
  onToggleExpand(): void;
  onCheckout(): void;
  onMerge(): void;
  onRebase(): void;
  onCompare(): void;
  onFilterLog(): void;
  onRename?: () => void;
  onDelete?: () => void;
  onCreateFrom(): void;
}) {
  const icon = branch.kind === "tag" ? "Tag" : branch.kind === "remote" ? "Cloud" : "GitBranch";
  const iconColor = branch.current ? colors.accent : branch.kind === "tag" ? colors.statusWarning : colors.foregroundMuted;
  const indent = treeIndent(depth);

  return (
    <View style={[local.indentWrap, indent > 0 && { paddingLeft: indent }]}>
      {indent > 0 ? (
        <View
          pointerEvents="none"
          style={[local.treeGuide, { left: indent - 6, backgroundColor: colors.border }]}
        />
      ) : null}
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
                {displayName}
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
            <Button colors={colors} small icon="Filter" label="筛选提交图" disabled={busy} onPress={onFilterLog} />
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
    </View>
  );
}

function NestedBranchNodes({
  colors,
  nodes,
  currentBranch,
  expandedKey,
  collapsedFolders,
  busy,
  onToggleFolder,
  onToggleExpand,
  onCheckout,
  onMerge,
  onRebase,
  onCompare,
  onFilterLog,
  onRename,
  onDelete,
  onCreateFrom,
}: {
  colors: Colors;
  nodes: Array<TreeNode<BranchInfo>>;
  currentBranch?: string;
  expandedKey: string;
  collapsedFolders: ReadonlySet<string>;
  busy: boolean;
  onToggleFolder(key: string): void;
  onToggleExpand(fullName: string): void;
  onCheckout(branch: BranchInfo): void;
  onMerge(branch: BranchInfo): void;
  onRebase(branch: BranchInfo): void;
  onCompare(branch: BranchInfo): void;
  onFilterLog(branch: BranchInfo): void;
  onRename(branch: BranchInfo): void;
  onDelete(branch: BranchInfo): void;
  onCreateFrom(branch: BranchInfo): void;
}) {
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === "folder") {
          const isCollapsed = collapsedFolders.has(node.key);
          const indent = treeIndent(node.depth);
          return (
            <View key={node.key}>
              <View style={[local.indentWrap, indent > 0 && { paddingLeft: indent }]}>
                {indent > 0 ? (
                  <View
                    pointerEvents="none"
                    style={[local.treeGuide, { left: indent - 6, backgroundColor: colors.border }]}
                  />
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`分支目录 ${node.name}（${node.count} 项）`}
                  onPress={() => onToggleFolder(node.key)}
                  style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                    local.folderRow,
                    (pressed || hovered) && { backgroundColor: colors.surface0 },
                  ]}
                >
                  <Icon name={isCollapsed ? "ChevronRight" : "ChevronDown"} size={12} color={colors.foregroundMuted} />
                  <Icon name={isCollapsed ? "Folder" : "FolderOpen"} size={12} color={colors.accent} />
                  <CompactFolderLabel colors={colors} segments={node.segments} fontSize={12} />
                  <Badge colors={colors}>{node.count}</Badge>
                </Pressable>
              </View>
              {!isCollapsed ? (
                <NestedBranchNodes
                  colors={colors}
                  nodes={node.children}
                  currentBranch={currentBranch}
                  expandedKey={expandedKey}
                  collapsedFolders={collapsedFolders}
                  busy={busy}
                  onToggleFolder={onToggleFolder}
                  onToggleExpand={onToggleExpand}
                  onCheckout={onCheckout}
                  onMerge={onMerge}
                  onRebase={onRebase}
                  onCompare={onCompare}
                  onFilterLog={onFilterLog}
                  onRename={onRename}
                  onDelete={onDelete}
                  onCreateFrom={onCreateFrom}
                />
              ) : null}
            </View>
          );
        }

        const b = node.item;
        return (
          <BranchRow
            key={b.fullName}
            colors={colors}
            branch={b}
            displayName={node.name}
            depth={node.depth}
            currentBranch={currentBranch}
            expanded={expandedKey === b.fullName}
            busy={busy}
            onToggleExpand={() => onToggleExpand(b.fullName)}
            onCheckout={() => onCheckout(b)}
            onMerge={() => onMerge(b)}
            onRebase={() => onRebase(b)}
            onCompare={() => onCompare(b)}
            onFilterLog={() => onFilterLog(b)}
            onRename={() => onRename(b)}
            onDelete={() => onDelete(b)}
            onCreateFrom={() => onCreateFrom(b)}
          />
        );
      })}
    </>
  );
}

const MAX_VISIBLE_BRANCHES_PER_SECTION = 60;

export const BranchesPane = memo(function BranchesPane({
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
  onFilterLog,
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
  onFilterLog(branch: BranchInfo): void;
  onRename(branch: BranchInfo): void;
  onDelete(branch: BranchInfo): void;
  onCreateFrom(branch: BranchInfo): void;
}) {
  const [search, setSearch] = useState("");
  const [grouped, setGrouped] = useState(true);
  const [expandedKey, setExpandedKey] = useState<string>("");
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const [limits, setLimits] = useState<{ local: number; remote: number; tags: number }>({
    local: MAX_VISIBLE_BRANCHES_PER_SECTION,
    remote: MAX_VISIBLE_BRANCHES_PER_SECTION,
    tags: MAX_VISIBLE_BRANCHES_PER_SECTION,
  });

  useEffect(() => {
    setLimits({
      local: MAX_VISIBLE_BRANCHES_PER_SECTION,
      remote: MAX_VISIBLE_BRANCHES_PER_SECTION,
      tags: MAX_VISIBLE_BRANCHES_PER_SECTION,
    });
  }, [search]);

  const q = search.trim().toLowerCase();
  const filter = (list: BranchInfo[]) =>
    q ? list.filter((b) => b.name.toLowerCase().includes(q) || b.subject.toLowerCase().includes(q)) : list;

  const localList = useMemo(() => filter(branches?.local ?? []), [branches?.local, q]);
  const remoteList = useMemo(() => filter(branches?.remote ?? []), [branches?.remote, q]);
  const tagList = useMemo(() => filter(branches?.tags ?? []), [branches?.tags, q]);

  const visibleLocal = useMemo(
    () => (localList.length > limits.local ? localList.slice(0, limits.local) : localList),
    [localList, limits.local],
  );
  const visibleRemote = useMemo(
    () => (remoteList.length > limits.remote ? remoteList.slice(0, limits.remote) : remoteList),
    [remoteList, limits.remote],
  );
  const visibleTags = useMemo(
    () => (tagList.length > limits.tags ? tagList.slice(0, limits.tags) : tagList),
    [tagList, limits.tags],
  );

  const localTree = useMemo(
    () => (grouped ? buildNestedTree(visibleLocal, (b) => b.name, "local") : null),
    [visibleLocal, grouped],
  );
  const remoteTree = useMemo(
    () => (grouped ? buildNestedTree(visibleRemote, (b) => b.name, "remote") : null),
    [visibleRemote, grouped],
  );
  const tagTree = useMemo(
    () => (grouped ? buildNestedTree(visibleTags, (b) => b.name, "tags") : null),
    [visibleTags, grouped],
  );

  const toggleExpand = (key: string) => setExpandedKey((prev) => (prev === key ? "" : key));
  const toggleFolder = (key: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderSection = (
    sectionKey: "local" | "remote" | "tags",
    title: string,
    fullList: BranchInfo[],
    visibleList: BranchInfo[],
    tree: Array<TreeNode<BranchInfo>> | null,
    truncatedOnServer?: boolean,
    alwaysShow = false,
  ) => {
    if (!alwaysShow && fullList.length === 0) return null;
    const hiddenCount = fullList.length - visibleList.length;
    return (
      <View style={local.group}>
        <View style={local.groupHead}>
          <Text style={[local.groupTitle, { color: colors.foregroundMuted }]}>{title}</Text>
          <Badge colors={colors}>{truncatedOnServer ? `${fullList.length}+` : fullList.length}</Badge>
        </View>
        {fullList.length === 0 ? <Caption colors={colors}>暂无记录。</Caption> : null}
        {tree ? (
          <NestedBranchNodes
            colors={colors}
            nodes={tree}
            currentBranch={currentBranch}
            expandedKey={expandedKey}
            collapsedFolders={collapsedFolders}
            busy={busy}
            onToggleFolder={toggleFolder}
            onToggleExpand={toggleExpand}
            onCheckout={onCheckout}
            onMerge={onMerge}
            onRebase={onRebase}
            onCompare={onCompare}
            onFilterLog={onFilterLog}
            onRename={onRename}
            onDelete={onDelete}
            onCreateFrom={onCreateFrom}
          />
        ) : (
          visibleList.map((b) => (
            <BranchRow
              key={b.fullName}
              colors={colors}
              branch={b}
              displayName={b.name}
              depth={0}
              currentBranch={currentBranch}
              expanded={expandedKey === b.fullName}
              busy={busy}
              onToggleExpand={() => toggleExpand(b.fullName)}
              onCheckout={() => onCheckout(b)}
              onMerge={() => onMerge(b)}
              onRebase={() => onRebase(b)}
              onCompare={() => onCompare(b)}
              onFilterLog={() => onFilterLog(b)}
              onRename={() => onRename(b)}
              onDelete={() => onDelete(b)}
              onCreateFrom={() => onCreateFrom(b)}
            />
          ))
        )}
        {hiddenCount > 0 ? (
          <View style={local.moreRow}>
            <Button
              colors={colors}
              small
              label={`显示更多（还有 ${hiddenCount} 项）`}
              onPress={() =>
                setLimits((prev) => ({ ...prev, [sectionKey]: prev[sectionKey] + MAX_VISIBLE_BRANCHES_PER_SECTION }))
              }
            />
          </View>
        ) : null}
        {truncatedOnServer && hiddenCount === 0 ? (
          <Caption colors={colors}>已按最近提交时间加载前 {fullList.length} 项。</Caption>
        ) : null}
      </View>
    );
  };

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
        <Button
          colors={colors}
          small
          iconOnly
          icon={grouped ? "FolderTree" : "List"}
          label={grouped ? "切换为平铺分支" : "按分支前缀目录折叠"}
          active={grouped}
          onPress={() => setGrouped((g) => !g)}
        />
        <Button colors={colors} small primary icon="GitBranchPlus" label="新建" disabled={busy} onPress={onNewBranch} />
      </View>

      <ScrollView style={uiStyles.region} contentContainerStyle={local.list} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        {loading && !branches ? (
          <View style={local.center}><Loading /></View>
        ) : (
          <>
            {renderSection("local", "本地分支", localList, visibleLocal, localTree, branches?.localTruncated, true)}
            {renderSection("remote", "远程分支", remoteList, visibleRemote, remoteTree, branches?.remoteTruncated)}
            {renderSection("tags", "标签 (Tags)", tagList, visibleTags, tagTree, branches?.tagsTruncated)}
          </>
        )}
      </ScrollView>
    </View>
  );
});

const local = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0 },
  topBar: { flexDirection: "row", alignItems: "center", gap: 6, padding: 8, paddingBottom: 4 },
  list: { paddingHorizontal: 6, paddingBottom: 14, gap: 10 },
  center: { padding: 24, alignItems: "center" },
  group: { gap: 2 },
  groupHead: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4, paddingVertical: 2 },
  moreRow: { paddingVertical: 6, alignItems: "center" },
  groupTitle: { fontSize: 11.5, fontWeight: "700" },
  indentWrap: { position: "relative" },
  treeGuide: { position: "absolute", top: 0, bottom: 0, width: 1, opacity: 0.6 },
  folderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 4,
    paddingHorizontal: 6,
    borderRadius: 5,
  },
  folderName: { fontSize: 12, fontWeight: "700", flex: 1 },
  branchCard: { borderRadius: 6, borderWidth: 1, overflow: "hidden" },
  branchHead: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 8, paddingVertical: 5 },
  branchInfo: { flex: 1, minWidth: 0, gap: 1 },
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
