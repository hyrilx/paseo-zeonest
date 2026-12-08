import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { CommitDetailResult, CompareResult, FileChange, StashDetailResult } from "../shared/contracts";
import { buildNestedTree, type TreeNode } from "../shared/tree-utils";
import { DiffViewer, type DiffViewMode } from "./diff-viewer.tsx";
import { Badge, Button, Caption, CompactFolderLabel, SearchInput, VerticalResizeHandle, clampNumber, formatRelativeTime, splitFilePath, statusMeta, toneColor, treeIndent, uiStyles, type Colors } from "./ui.tsx";

function InspectorFileRow({
  colors,
  file,
  depth,
  showDir,
  active,
  onSelect,
}: {
  colors: Colors;
  file: FileChange;
  depth: number;
  showDir: boolean;
  active: boolean;
  onSelect(): void;
}) {
  const meta = statusMeta(file.status);
  const { name, dir } = splitFilePath(file.path);
  const indent = treeIndent(depth);
  return (
    <View style={[local.indentWrap, indent > 0 && { paddingLeft: indent }]}>
      {indent > 0 ? (
        <View
          pointerEvents="none"
          style={[local.treeGuide, { left: indent - 6, backgroundColor: colors.border }]}
        />
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`查看文件差异 ${file.path}`}
        accessibilityState={{ selected: active }}
        onPress={onSelect}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
          local.fileRow,
          {
            borderColor: active ? colors.accent : "transparent",
            backgroundColor: active
              ? colors.surface2
              : pressed || hovered
                ? colors.surface0
                : "transparent",
          },
        ]}
      >
        {active ? <View pointerEvents="none" style={[local.activeEdge, { backgroundColor: colors.accent }]} /> : null}
        <Text style={[uiStyles.mono, local.statusLetter, { color: toneColor(colors, meta.tone) }]}>
          {meta.letter}
        </Text>
        <View style={local.fileInfo}>
          <Text numberOfLines={1} style={[uiStyles.mono, local.fileName, { color: colors.foreground, fontWeight: active ? "700" : "500" }]}>
            {name}
          </Text>
          {showDir && dir ? (
            <Text numberOfLines={1} style={[uiStyles.mono, local.fileDir, { color: colors.foregroundMuted }]}>
              {dir}
            </Text>
          ) : null}
        </View>
        {!file.binary && (file.additions !== undefined || file.deletions !== undefined) ? (
          <View style={local.deltaWrap}>
            {file.additions ? (
              <Text style={[uiStyles.mono, uiStyles.tabular, local.delta, { color: colors.statusSuccess }]}>+{file.additions}</Text>
            ) : null}
            {file.deletions ? (
              <Text style={[uiStyles.mono, uiStyles.tabular, local.delta, { color: colors.statusDanger }]}>−{file.deletions}</Text>
            ) : null}
          </View>
        ) : null}
      </Pressable>
    </View>
  );
}

function NestedInspectorTree({
  colors,
  nodes,
  selectedPath,
  collapsedFolders,
  onToggleFolder,
  onSelectPath,
}: {
  colors: Colors;
  nodes: Array<TreeNode<FileChange>>;
  selectedPath?: string;
  collapsedFolders: ReadonlySet<string>;
  onToggleFolder(key: string): void;
  onSelectPath(path: string): void;
}) {
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === "folder") {
          const collapsed = collapsedFolders.has(node.key);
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
                  accessibilityLabel={`目录 ${node.name}（${node.count} 个文件）`}
                  onPress={() => onToggleFolder(node.key)}
                  style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                    local.folderRow,
                    (pressed || hovered) && { backgroundColor: colors.surface0 },
                  ]}
                >
                  <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} size={12} color={colors.foregroundMuted} />
                  <Icon name={collapsed ? "Folder" : "FolderOpen"} size={12} color={colors.accent} />
                  <CompactFolderLabel colors={colors} segments={node.segments} fontSize={11.5} />
                  <Text style={[uiStyles.mono, local.folderCount, { color: colors.foregroundMuted }]}>
                    {node.count}
                  </Text>
                </Pressable>
              </View>
              {!collapsed ? (
                <NestedInspectorTree
                  colors={colors}
                  nodes={node.children}
                  selectedPath={selectedPath}
                  collapsedFolders={collapsedFolders}
                  onToggleFolder={onToggleFolder}
                  onSelectPath={onSelectPath}
                />
              ) : null}
            </View>
          );
        }

        return (
          <InspectorFileRow
            key={node.key}
            colors={colors}
            file={node.item}
            depth={node.depth}
            showDir={false}
            active={selectedPath === node.item.path}
            onSelect={() => onSelectPath(node.item.path)}
          />
        );
      })}
    </>
  );
}

const MAX_VISIBLE_INSPECTOR_FILES = 120;

function SplitFileTreeBody({
  colors,
  files,
  selectedPath,
  onSelectPath,
  compact,
  narrow,
  filesWidth,
  maxFilesWidth,
  onChangeFilesWidth,
  diffElement,
}: {
  colors: Colors;
  files: FileChange[];
  selectedPath?: string;
  onSelectPath(path: string): void;
  compact: boolean;
  narrow: boolean;
  filesWidth: number;
  maxFilesWidth: number;
  onChangeFilesWidth(width: number): void;
  diffElement: ReactNode;
}) {
  const [search, setSearch] = useState("");
  const [grouped, setGrouped] = useState(true);
  const [treeOpen, setTreeOpen] = useState(true);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const [visibleLimit, setVisibleLimit] = useState(MAX_VISIBLE_INSPECTOR_FILES);
  const filesPaneRef = useRef<View | null>(null);

  useEffect(() => {
    setVisibleLimit(MAX_VISIBLE_INSPECTOR_FILES);
  }, [files, search]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? files.filter((f) => f.path.toLowerCase().includes(q)) : files;
  }, [files, search]);

  const visibleFiles = useMemo(
    () => (filtered.length > visibleLimit ? filtered.slice(0, visibleLimit) : filtered),
    [filtered, visibleLimit],
  );
  const hiddenCount = filtered.length - visibleFiles.length;

  const treeNodes = useMemo(
    () => (grouped ? buildNestedTree(visibleFiles, (f) => f.path, "insp") : null),
    [visibleFiles, grouped],
  );

  const toggleFolder = (key: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const stackVertically = compact || narrow;
  const minFilesWidth = 160;
  const safeMaxFilesWidth = Math.max(minFilesWidth, maxFilesWidth);
  const effectiveFilesWidth = clampNumber(filesWidth, minFilesWidth, safeMaxFilesWidth);

  const fileListPanel = (
    <View
      ref={filesPaneRef}
      style={[
        stackVertically
          ? local.filesDrawer
          : [local.filesSidebar, { width: treeOpen ? effectiveFilesWidth : 38 }],
        {
          borderColor: colors.border,
          backgroundColor: colors.surface1,
        },
        !treeOpen && stackVertically && local.filesDrawerCollapsed,
      ]}
    >
      <View style={[local.filesHead, { borderBottomColor: colors.border }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={treeOpen ? "收起变更文件列表" : "展开变更文件列表"}
          onPress={() => setTreeOpen((v) => !v)}
          style={uiStyles.inline}
        >
          <Icon
            name={treeOpen ? (stackVertically ? "ChevronUp" : "PanelLeftClose") : (stackVertically ? "ChevronDown" : "PanelLeftOpen")}
            size={13}
            color={colors.foregroundMuted}
          />
          {treeOpen || stackVertically ? (
            <>
              <Text style={[uiStyles.label, { fontSize: 12, fontWeight: "700", color: colors.foreground }]}>
                变更文件
              </Text>
              <Badge colors={colors}>{files.length}</Badge>
            </>
          ) : null}
        </Pressable>
        {treeOpen ? (
          <Button
            colors={colors}
            small
            iconOnly
            icon={grouped ? "FolderTree" : "List"}
            label={grouped ? "切换为平铺列表" : "按嵌套目录分组"}
            active={grouped}
            onPress={() => setGrouped((g) => !g)}
          />
        ) : null}
      </View>

      {treeOpen ? (
        <>
          {files.length > 5 ? (
            <View style={local.filesSearch}>
              <SearchInput
                colors={colors}
                value={search}
                onChange={setSearch}
                placeholder="筛选文件…"
                label="筛选变更文件"
              />
            </View>
          ) : null}
          <ScrollView style={uiStyles.region} contentContainerStyle={local.filesScroll} nestedScrollEnabled>
            {filtered.length === 0 ? (
              <Caption colors={colors}>{files.length === 0 ? "此范围下无文件变更。" : "无匹配文件。"}</Caption>
            ) : treeNodes ? (
              <NestedInspectorTree
                colors={colors}
                nodes={treeNodes}
                selectedPath={selectedPath}
                collapsedFolders={collapsedFolders}
                onToggleFolder={toggleFolder}
                onSelectPath={onSelectPath}
              />
            ) : (
              visibleFiles.map((file) => (
                <InspectorFileRow
                  key={file.path}
                  colors={colors}
                  file={file}
                  depth={0}
                  showDir
                  active={selectedPath === file.path}
                  onSelect={() => onSelectPath(file.path)}
                />
              ))
            )}
            {hiddenCount > 0 ? (
              <View style={local.moreRow}>
                <Button
                  colors={colors}
                  small
                  label={`显示更多（还有 ${hiddenCount} 个文件）`}
                  onPress={() => setVisibleLimit((n) => n + MAX_VISIBLE_INSPECTOR_FILES)}
                />
              </View>
            ) : null}
          </ScrollView>
        </>
      ) : null}
    </View>
  );

  return (
    <View style={[local.splitBody, stackVertically && local.splitBodyVertical]}>
      {fileListPanel}
      {!stackVertically && treeOpen ? (
        <VerticalResizeHandle
          colors={colors}
          width={effectiveFilesWidth}
          min={minFilesWidth}
          max={safeMaxFilesWidth}
          set={onChangeFilesWidth}
          targetRef={filesPaneRef}
          cssProp="width"
          label="调整提交变更文件栏宽度"
        />
      ) : null}
      <View style={uiStyles.pane}>{diffElement}</View>
    </View>
  );
}

export const CommitInspector = memo(function CommitInspector({
  colors,
  detail,
  loading,
  error,
  selectedPath,
  onSelectPath,
  compact,
  narrow,
  filesWidth,
  maxFilesWidth,
  onChangeFilesWidth,
  viewMode,
  onChangeViewMode,
  ignoreWhitespace,
  onToggleIgnoreWhitespace,
  busy,
  onClose,
  onCheckout,
  onNewBranch,
  onCherryPick,
  onRevert,
  onReset,
  onCompareWithHead,
  onOpenFile,
  onFilterFileHistory,
}: {
  colors: Colors;
  detail?: CommitDetailResult;
  loading: boolean;
  error?: string;
  selectedPath?: string;
  onSelectPath(path: string): void;
  compact: boolean;
  narrow: boolean;
  filesWidth: number;
  maxFilesWidth: number;
  onChangeFilesWidth(width: number): void;
  viewMode: DiffViewMode;
  onChangeViewMode(mode: DiffViewMode): void;
  ignoreWhitespace: boolean;
  onToggleIgnoreWhitespace(): void;
  busy: boolean;
  onClose(): void;
  onCheckout(hash: string): void;
  onNewBranch(hash: string): void;
  onCherryPick(hash: string): void;
  onRevert(hash: string): void;
  onReset(hash: string): void;
  onCompareWithHead(hash: string): void;
  onOpenFile?: (path: string) => void;
  onFilterFileHistory?: (path: string) => void;
}) {
  const toast = useToast();
  const commit = detail?.commit;
  const [msgExpanded, setMsgExpanded] = useState(false);

  const hasLongMessage = Boolean(commit && (commit.body.trim().length > 0 || commit.subject.length > 85));

  return (
    <View style={local.root}>
      {commit ? (
        <View style={[local.metaBox, { borderBottomColor: colors.border, backgroundColor: colors.surface1 }]}>
          <View style={local.metaTop}>
            <View style={local.metaTitleCol}>
              <View style={uiStyles.inline}>
                <Icon name="GitCommitHorizontal" size={14} color={colors.accent} />
                <Text
                  selectable
                  numberOfLines={msgExpanded ? undefined : 1}
                  style={[uiStyles.label, local.subject, { color: colors.foreground }]}
                >
                  {commit.subject}
                </Text>
                {hasLongMessage ? (
                  <Button
                    colors={colors}
                    small
                    icon={msgExpanded ? "ChevronUp" : "ChevronDown"}
                    label={msgExpanded ? "收起说明" : "展开说明"}
                    onPress={() => setMsgExpanded((v) => !v)}
                  />
                ) : null}
              </View>

              {msgExpanded ? (
                <ScrollView
                  style={[local.msgScroll, { borderColor: colors.border, backgroundColor: colors.surface0 }]}
                  contentContainerStyle={local.msgScrollContent}
                  nestedScrollEnabled
                >
                  <Text selectable style={[uiStyles.label, { color: colors.foreground, fontWeight: "700" }]}>
                    {commit.subject}
                  </Text>
                  {commit.body ? (
                    <Text selectable style={[local.body, { color: colors.foregroundMuted }]}>{commit.body}</Text>
                  ) : null}
                </ScrollView>
              ) : null}

              <View style={uiStyles.actions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="复制完整提交哈希"
                  onPress={() => {
                    void copyText(commit.hash).then(
                      () => toast.show(`已复制 ${commit.shortHash}`, { variant: "success" }),
                      () => toast.error("复制失败"),
                    );
                  }}
                >
                  <Badge colors={colors} tone="accent" mono>{commit.shortHash}</Badge>
                </Pressable>
                <Caption colors={colors}>
                  {commit.authorName} · {formatRelativeTime(commit.authorDate)} · {detail.files.length} 个变更文件
                </Caption>
              </View>
            </View>
            <Button colors={colors} small iconOnly icon="X" label="返回工作区差异" onPress={onClose} />
          </View>

          <View style={uiStyles.actions}>
            <Button colors={colors} small icon="LogIn" label="检出" disabled={busy} onPress={() => onCheckout(commit.hash)} />
            <Button colors={colors} small icon="GitBranchPlus" label="建分支" disabled={busy} onPress={() => onNewBranch(commit.hash)} />
            <Button colors={colors} small icon="GitCommitVertical" label="Cherry-Pick" disabled={busy} onPress={() => onCherryPick(commit.hash)} />
            <Button colors={colors} small icon="Undo2" label="撤销提交" disabled={busy} onPress={() => onRevert(commit.hash)} />
            <Button colors={colors} small warning icon="RotateCcw" label="重置到此" disabled={busy} onPress={() => onReset(commit.hash)} />
            <Button colors={colors} small icon="GitCompare" label="与 HEAD 比较" disabled={busy} onPress={() => onCompareWithHead(commit.hash)} />
          </View>
        </View>
      ) : null}

      <SplitFileTreeBody
        colors={colors}
        files={detail?.files ?? []}
        selectedPath={selectedPath ?? detail?.diff?.path ?? detail?.files[0]?.path}
        onSelectPath={onSelectPath}
        compact={compact}
        narrow={narrow}
        filesWidth={filesWidth}
        maxFilesWidth={maxFilesWidth}
        onChangeFilesWidth={onChangeFilesWidth}
        diffElement={
          <DiffViewer
            colors={colors}
            diff={detail?.diff}
            loading={loading}
            error={error}
            scope="readonly"
            compact={compact}
            narrow={narrow}
            viewMode={viewMode}
            onChangeViewMode={onChangeViewMode}
            ignoreWhitespace={ignoreWhitespace}
            onToggleIgnoreWhitespace={onToggleIgnoreWhitespace}
            busy={busy}
            onOpenFile={onOpenFile}
            onFilterFileHistory={onFilterFileHistory}
          />
        }
      />
    </View>
  );
});

export const CompareInspector = memo(function CompareInspector({
  colors,
  compare,
  loading,
  error,
  selectedPath,
  onSelectPath,
  compact,
  narrow,
  filesWidth,
  maxFilesWidth,
  onChangeFilesWidth,
  viewMode,
  onChangeViewMode,
  ignoreWhitespace,
  onToggleIgnoreWhitespace,
  busy,
  onSwap,
  onChangeRefs,
  onClose,
  onOpenFile,
  onFilterFileHistory,
}: {
  colors: Colors;
  compare?: CompareResult;
  loading: boolean;
  error?: string;
  selectedPath?: string;
  onSelectPath(path: string): void;
  compact: boolean;
  narrow: boolean;
  filesWidth: number;
  maxFilesWidth: number;
  onChangeFilesWidth(width: number): void;
  viewMode: DiffViewMode;
  onChangeViewMode(mode: DiffViewMode): void;
  ignoreWhitespace: boolean;
  onToggleIgnoreWhitespace(): void;
  busy: boolean;
  onSwap(): void;
  onChangeRefs(): void;
  onClose(): void;
  onOpenFile?: (path: string) => void;
  onFilterFileHistory?: (path: string) => void;
}) {
  return (
    <View style={local.root}>
      <View style={[local.metaBox, { borderBottomColor: colors.border, backgroundColor: colors.surface1 }]}>
        <View style={local.metaTop}>
          <View style={uiStyles.inline}>
            <Icon name="GitCompare" size={15} color={colors.accent} />
            <Badge colors={colors} mono>{compare?.baseRef ?? "..."}</Badge>
            <Icon name="ArrowRight" size={13} color={colors.foregroundMuted} />
            <Badge colors={colors} tone="accent" mono>{compare?.targetRef ?? "..."}</Badge>
            {compare ? (
              <Caption colors={colors}>
                {compare.commits.length} 个提交 · {compare.files.length} 个文件
              </Caption>
            ) : null}
          </View>
          <View style={uiStyles.actions}>
            <Button colors={colors} small icon="ArrowLeftRight" label="交换" disabled={busy} onPress={onSwap} />
            <Button colors={colors} small icon="SlidersHorizontal" label="重选引用" disabled={busy} onPress={onChangeRefs} />
            <Button colors={colors} small iconOnly icon="X" label="退出比较模式" onPress={onClose} />
          </View>
        </View>
      </View>

      <SplitFileTreeBody
        colors={colors}
        files={compare?.files ?? []}
        selectedPath={selectedPath ?? compare?.diff?.path ?? compare?.files[0]?.path}
        onSelectPath={onSelectPath}
        compact={compact}
        narrow={narrow}
        filesWidth={filesWidth}
        maxFilesWidth={maxFilesWidth}
        onChangeFilesWidth={onChangeFilesWidth}
        diffElement={
          <DiffViewer
            colors={colors}
            diff={compare?.diff}
            loading={loading}
            error={error}
            scope="readonly"
            compact={compact}
            narrow={narrow}
            viewMode={viewMode}
            onChangeViewMode={onChangeViewMode}
            ignoreWhitespace={ignoreWhitespace}
            onToggleIgnoreWhitespace={onToggleIgnoreWhitespace}
            busy={busy}
            onOpenFile={onOpenFile}
            onFilterFileHistory={onFilterFileHistory}
          />
        }
      />
    </View>
  );
});

export const StashInspector = memo(function StashInspector({
  colors,
  detail,
  loading,
  error,
  selectedPath,
  onSelectPath,
  compact,
  narrow,
  filesWidth,
  maxFilesWidth,
  onChangeFilesWidth,
  viewMode,
  onChangeViewMode,
  ignoreWhitespace,
  onToggleIgnoreWhitespace,
  busy,
  onApply,
  onPop,
  onDrop,
  onClose,
}: {
  colors: Colors;
  detail?: StashDetailResult;
  loading: boolean;
  error?: string;
  selectedPath?: string;
  onSelectPath(path: string): void;
  compact: boolean;
  narrow: boolean;
  filesWidth: number;
  maxFilesWidth: number;
  onChangeFilesWidth(width: number): void;
  viewMode: DiffViewMode;
  onChangeViewMode(mode: DiffViewMode): void;
  ignoreWhitespace: boolean;
  onToggleIgnoreWhitespace(): void;
  busy: boolean;
  onApply(): void;
  onPop(): void;
  onDrop(): void;
  onClose(): void;
}) {
  const stash = detail?.stash;
  return (
    <View style={local.root}>
      {stash ? (
        <View style={[local.metaBox, { borderBottomColor: colors.border, backgroundColor: colors.surface1 }]}>
          <View style={local.metaTop}>
            <View style={local.metaTitleCol}>
              <View style={uiStyles.inline}>
                <Icon name="Archive" size={14} color={colors.accent} />
                <Badge colors={colors} tone="accent" mono>{stash.ref}</Badge>
                {stash.branch ? <Badge colors={colors} mono>{stash.branch}</Badge> : null}
                <Caption colors={colors}>{formatRelativeTime(stash.date)}</Caption>
              </View>
              <Text numberOfLines={2} style={[uiStyles.label, local.subject, { color: colors.foreground }]}>
                {stash.message}
              </Text>
            </View>
            <Button colors={colors} small iconOnly icon="X" label="返回工作区差异" onPress={onClose} />
          </View>
          <View style={uiStyles.actions}>
            <Button colors={colors} small icon="Download" label="应用暂存" disabled={busy} onPress={onApply} />
            <Button colors={colors} small primary icon="PackageOpen" label="弹出暂存" disabled={busy} onPress={onPop} />
            <Button colors={colors} small danger icon="Trash2" label="删除暂存" disabled={busy} onPress={onDrop} />
          </View>
        </View>
      ) : null}

      <SplitFileTreeBody
        colors={colors}
        files={detail?.files ?? []}
        selectedPath={selectedPath ?? detail?.diff?.path ?? detail?.files[0]?.path}
        onSelectPath={onSelectPath}
        compact={compact}
        narrow={narrow}
        filesWidth={filesWidth}
        maxFilesWidth={maxFilesWidth}
        onChangeFilesWidth={onChangeFilesWidth}
        diffElement={
          <DiffViewer
            colors={colors}
            diff={detail?.diff}
            loading={loading}
            error={error}
            scope="readonly"
            compact={compact}
            narrow={narrow}
            viewMode={viewMode}
            onChangeViewMode={onChangeViewMode}
            ignoreWhitespace={ignoreWhitespace}
            onToggleIgnoreWhitespace={onToggleIgnoreWhitespace}
            busy={busy}
          />
        }
      />
    </View>
  );
});

const local = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0 },
  metaBox: { paddingHorizontal: 10, paddingVertical: 8, gap: 6, borderBottomWidth: 1, flexShrink: 0 },
  metaTop: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 },
  metaTitleCol: { flex: 1, minWidth: 0, gap: 4 },
  subject: { fontSize: 13, fontWeight: "700", flex: 1 },
  msgScroll: { maxHeight: 136, borderWidth: 1, borderRadius: 6 },
  msgScrollContent: { padding: 8, gap: 4 },
  body: { fontSize: 12, lineHeight: 17 },
  splitBody: { flex: 1, minHeight: 0, flexDirection: "row" },
  splitBodyVertical: { flexDirection: "column" },
  filesSidebar: { flexShrink: 0, minHeight: 0 },
  filesDrawer: { maxHeight: 185, borderBottomWidth: 1, flexShrink: 0 },
  filesDrawerCollapsed: { maxHeight: 34 },
  filesHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    height: 34,
    borderBottomWidth: 1,
    flexShrink: 0,
  },
  filesSearch: { padding: 6, paddingBottom: 2 },
  filesScroll: { padding: 5, gap: 1, paddingBottom: 10 },
  moreRow: { paddingVertical: 6, alignItems: "center" },
  indentWrap: { position: "relative" },
  treeGuide: { position: "absolute", top: 0, bottom: 0, width: 1, opacity: 0.6 },
  folderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 4,
    paddingHorizontal: 5,
    borderRadius: 4,
  },
  folderName: { fontSize: 11.5, fontWeight: "600", flex: 1 },
  folderCount: { fontSize: 10.5 },
  fileRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 4,
    paddingHorizontal: 6,
    borderRadius: 4,
    borderWidth: 1,
    position: "relative",
    overflow: "hidden",
  },
  activeEdge: { position: "absolute", left: 0, top: 0, bottom: 0, width: 3 },
  statusLetter: { width: 12, textAlign: "center", fontWeight: "700", fontSize: 11, flexShrink: 0 },
  fileInfo: { flex: 1, minWidth: 0, gap: 1 },
  fileName: { fontSize: 12 },
  fileDir: { fontSize: 10 },
  deltaWrap: { flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 },
  delta: { fontSize: 10.5, fontWeight: "700" },
});
