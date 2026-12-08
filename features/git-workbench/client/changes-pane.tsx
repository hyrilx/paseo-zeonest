import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { FileChange, OperationState, RepoStatus } from "../shared/contracts";
import { buildNestedTree, collectTreeLeaves, type TreeNode } from "../shared/tree-utils";
import { Badge, Button, Caption, Chip, CompactFolderLabel, Notice, SearchInput, splitFilePath, statusMeta, toneColor, treeIndent, uiStyles, type Colors } from "./ui.tsx";

export type ChangeScope = "conflicted" | "staged" | "unstaged" | "untracked";

export interface SelectedChange {
  scope: ChangeScope;
  path: string;
}

export interface CommitSubmitInput {
  message: string;
  amend: boolean;
  stageAll: boolean;
  push: boolean;
  noVerify: boolean;
}

const MAX_VISIBLE_SECTION_ITEMS = 120;

const CommitComposer = memo(function CommitComposer({
  colors,
  busy,
  unborn,
  hasConflicted,
  stagedCount,
  hasStageable,
  hasRemotes,
  lastCommitSubject,
  lastCommitBody,
  skipHooks,
  onToggleSkipHooks,
  onCommit,
}: {
  colors: Colors;
  busy: boolean;
  unborn: boolean;
  hasConflicted: boolean;
  stagedCount: number;
  hasStageable: boolean;
  hasRemotes: boolean;
  lastCommitSubject?: string;
  lastCommitBody?: string;
  skipHooks: boolean;
  onToggleSkipHooks(): void;
  onCommit(input: CommitSubmitInput): Promise<boolean>;
}) {
  const [commitMessage, setCommitMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [stageAllOnCommit, setStageAllOnCommit] = useState(true);

  const canCommit =
    !busy &&
    !hasConflicted &&
    commitMessage.trim().length > 0 &&
    (amend || stagedCount > 0 || (stageAllOnCommit && hasStageable));

  const handleToggleAmend = () => {
    const next = !amend;
    setAmend(next);
    if (next && !commitMessage.trim() && lastCommitSubject) {
      const full = lastCommitBody ? `${lastCommitSubject}\n\n${lastCommitBody}` : lastCommitSubject;
      setCommitMessage(full);
    }
  };

  const submit = async (push: boolean) => {
    const trimmed = commitMessage.trim();
    if (!trimmed) return;
    const shouldStageAll = stageAllOnCommit && stagedCount === 0 && !amend;
    const ok = await onCommit({
      message: trimmed,
      amend,
      stageAll: shouldStageAll,
      push,
      noVerify: skipHooks,
    });
    if (ok) {
      setCommitMessage("");
      setAmend(false);
    }
  };

  return (
    <View style={[local.composer, { borderTopColor: colors.border, backgroundColor: colors.surface1 }]}>
      <View style={[local.msgBox, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
        <TextInput
          accessibilityLabel="提交说明"
          value={commitMessage}
          onChangeText={setCommitMessage}
          placeholder={amend ? "修订上次提交说明…" : "输入提交说明（首行标题，空行后可写详情）…"}
          placeholderTextColor={colors.foregroundMuted}
          multiline
          maxLength={16384}
          style={[local.msgInput, { color: colors.foreground }]}
        />
      </View>

      <View style={local.composerOpts}>
        <Chip
          colors={colors}
          label="Amend"
          icon="History"
          active={amend}
          disabled={busy || unborn}
          onPress={handleToggleAmend}
        />
        {stagedCount === 0 && hasStageable ? (
          <Chip
            colors={colors}
            label="自动暂存全部"
            icon="CheckCheck"
            active={stageAllOnCommit}
            disabled={busy}
            onPress={() => setStageAllOnCommit((v) => !v)}
          />
        ) : null}
        <Chip
          colors={colors}
          label="跳过 Hook"
          icon="ShieldOff"
          tone="warning"
          active={skipHooks}
          disabled={busy}
          onPress={onToggleSkipHooks}
        />
      </View>

      <View style={local.composerActions}>
        <View style={local.commitPrimary}>
          <Button
            colors={colors}
            primary
            icon="GitCommitHorizontal"
            label={amend ? "修订提交" : "提交"}
            disabled={!canCommit}
            onPress={() => void submit(false)}
          />
        </View>
        {hasRemotes ? (
          <Button
            colors={colors}
            icon="ArrowUp"
            label="提交并推送"
            disabled={!canCommit}
            onPress={() => void submit(true)}
          />
        ) : null}
      </View>
    </View>
  );
});

export interface DiscardTargetItem {
  path: string;
  untracked: boolean;
}

const OP_LABELS: Record<Exclude<OperationState, "none">, string> = {
  merging: "正在合并 (Merge)",
  rebasing: "正在变基 (Rebase)",
  "cherry-picking": "正在 Cherry-Pick",
  reverting: "正在撤销提交 (Revert)",
};

const changeKey = (scope: ChangeScope, path: string) => `${scope}:${path}`;

function CheckBox({
  colors,
  state,
  label,
  disabled,
  onPress,
}: {
  colors: Colors;
  state: "none" | "some" | "all";
  label: string;
  disabled?: boolean;
  onPress(): void;
}) {
  const icon = state === "all" ? "SquareCheck" : state === "some" ? "SquareMinus" : "Square";
  const color = state === "none" ? colors.foregroundMuted : colors.accent;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: state === "all" ? true : state === "some" ? "mixed" : false, disabled }}
      disabled={disabled}
      onPress={(e) => {
        e.stopPropagation?.();
        onPress();
      }}
      style={local.checkBtn}
    >
      <Icon name={icon} size={14} color={color} />
    </Pressable>
  );
}

function FileRow({
  colors,
  file,
  scope,
  depth,
  showDir,
  active,
  checked,
  busy,
  onToggleCheck,
  onSelect,
  onStage,
  onUnstage,
  onDiscard,
  onResolveConflict,
}: {
  colors: Colors;
  file: FileChange;
  scope: ChangeScope;
  depth: number;
  showDir: boolean;
  active: boolean;
  checked: boolean;
  busy: boolean;
  onToggleCheck(): void;
  onSelect(): void;
  onStage?: () => void;
  onUnstage?: () => void;
  onDiscard?: () => void;
  onResolveConflict?: (strategy: "ours" | "theirs" | "mark-resolved") => void;
}) {
  const meta = statusMeta(file.status);
  const badgeColor = toneColor(colors, meta.tone);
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
        accessibilityLabel={`${meta.label} ${file.path}`}
        accessibilityState={{ selected: active }}
        onPress={onSelect}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
          local.fileRow,
          {
            borderColor: active ? colors.accent : checked ? `${colors.accent}88` : "transparent",
            backgroundColor: active
              ? colors.surface2
              : pressed || hovered
                ? colors.surface0
                : "transparent",
          },
        ]}
      >
        {active ? <View pointerEvents="none" style={[local.activeEdge, { backgroundColor: colors.accent }]} /> : null}
        <CheckBox
          colors={colors}
          state={checked ? "all" : "none"}
          label={`多选 ${file.path}`}
          disabled={busy}
          onPress={onToggleCheck}
        />
        <Text style={[uiStyles.mono, local.statusLetter, { color: badgeColor }]}>{meta.letter}</Text>
        <View style={local.fileInfo}>
          <Text numberOfLines={1} style={[uiStyles.label, local.fileName, { color: colors.foreground }]}>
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
              <Text style={[uiStyles.mono, uiStyles.tabular, local.delta, { color: colors.statusSuccess }]}>
                +{file.additions}
              </Text>
            ) : null}
            {file.deletions ? (
              <Text style={[uiStyles.mono, uiStyles.tabular, local.delta, { color: colors.statusDanger }]}>
                −{file.deletions}
              </Text>
            ) : null}
          </View>
        ) : null}

        <View style={local.rowActions}>
          {scope === "conflicted" && onResolveConflict ? (
            <Button
              colors={colors}
              small
              iconOnly
              icon="Check"
              label={`标记解决 ${file.path}`}
              disabled={busy}
              onPress={() => onResolveConflict("mark-resolved")}
            />
          ) : null}
          {(scope === "unstaged" || scope === "untracked") && onStage ? (
            <Button
              colors={colors}
              small
              iconOnly
              icon="Plus"
              label={`暂存 ${file.path}`}
              disabled={busy}
              onPress={onStage}
            />
          ) : null}
          {scope === "staged" && onUnstage ? (
            <Button
              colors={colors}
              small
              iconOnly
              icon="Minus"
              label={`取消暂存 ${file.path}`}
              disabled={busy}
              onPress={onUnstage}
            />
          ) : null}
          {(scope === "unstaged" || scope === "untracked") && onDiscard ? (
            <Button
              colors={colors}
              small
              iconOnly
              icon="RotateCcw"
              label={`回退 ${file.path}`}
              disabled={busy}
              onPress={onDiscard}
            />
          ) : null}
        </View>
      </Pressable>
    </View>
  );
}

function NestedChangeNodes({
  colors,
  nodes,
  scope,
  selected,
  checkedKeys,
  collapsedFolders,
  busy,
  onToggleFolder,
  onToggleKey,
  onToggleKeys,
  onSelect,
  onStage,
  onUnstage,
  onDiscard,
  onResolveConflict,
}: {
  colors: Colors;
  nodes: Array<TreeNode<FileChange>>;
  scope: ChangeScope;
  selected?: SelectedChange;
  checkedKeys: ReadonlySet<string>;
  collapsedFolders: ReadonlySet<string>;
  busy: boolean;
  onToggleFolder(key: string): void;
  onToggleKey(key: string): void;
  onToggleKeys(keys: string[], checkAll: boolean): void;
  onSelect(item: SelectedChange): void;
  onStage(path: string): void;
  onUnstage(path: string): void;
  onDiscard(items: DiscardTargetItem[]): void;
  onResolveConflict(path: string, strategy: "ours" | "theirs" | "mark-resolved"): void;
}) {
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === "folder") {
          const isCollapsed = collapsedFolders.has(node.key);
          let checkState: "none" | "some" | "all" = "none";
          if (checkedKeys.size > 0) {
            const leaves = collectTreeLeaves(node);
            let checkedCount = 0;
            for (const f of leaves) {
              if (checkedKeys.has(changeKey(scope, f.path))) checkedCount++;
            }
            checkState = checkedCount === 0 ? "none" : checkedCount === leaves.length ? "all" : "some";
          }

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
                  <CheckBox
                    colors={colors}
                    state={checkState}
                    label={`全选目录 ${node.name}`}
                    disabled={busy}
                    onPress={() => {
                      const keys = collectTreeLeaves(node).map((f) => changeKey(scope, f.path));
                      onToggleKeys(keys, checkState !== "all");
                    }}
                  />
                  <Icon
                    name={isCollapsed ? "ChevronRight" : "ChevronDown"}
                    size={12}
                    color={colors.foregroundMuted}
                  />
                  <Icon
                    name={isCollapsed ? "Folder" : "FolderOpen"}
                    size={12}
                    color={colors.accent}
                  />
                  <CompactFolderLabel colors={colors} segments={node.segments} fontSize={12} />
                  <Text style={[uiStyles.mono, local.folderCount, { color: colors.foregroundMuted }]}>
                    {node.count}
                  </Text>
                </Pressable>
              </View>
              {!isCollapsed ? (
                <NestedChangeNodes
                  colors={colors}
                  nodes={node.children}
                  scope={scope}
                  selected={selected}
                  checkedKeys={checkedKeys}
                  collapsedFolders={collapsedFolders}
                  busy={busy}
                  onToggleFolder={onToggleFolder}
                  onToggleKey={onToggleKey}
                  onToggleKeys={onToggleKeys}
                  onSelect={onSelect}
                  onStage={onStage}
                  onUnstage={onUnstage}
                  onDiscard={onDiscard}
                  onResolveConflict={onResolveConflict}
                />
              ) : null}
            </View>
          );
        }

        const file = node.item;
        const key = changeKey(scope, file.path);
        return (
          <FileRow
            key={key}
            colors={colors}
            file={file}
            scope={scope}
            depth={node.depth}
            showDir={false}
            active={selected?.scope === scope && selected.path === file.path}
            checked={checkedKeys.has(key)}
            busy={busy}
            onToggleCheck={() => onToggleKey(key)}
            onSelect={() => onSelect({ scope, path: file.path })}
            onStage={() => onStage(file.path)}
            onUnstage={() => onUnstage(file.path)}
            onDiscard={() => onDiscard([{ path: file.path, untracked: scope === "untracked" }])}
            onResolveConflict={(strategy) => onResolveConflict(file.path, strategy)}
          />
        );
      })}
    </>
  );
}

function SectionGroup({
  colors,
  title,
  tone,
  files,
  scope,
  selected,
  checkedKeys,
  collapsedFolders,
  busy,
  grouped,
  batchAction,
  onToggleFolder,
  onToggleKey,
  onToggleKeys,
  onSelect,
  onStage,
  onUnstage,
  onDiscard,
  onResolveConflict,
}: {
  colors: Colors;
  title: string;
  tone?: "warning" | "danger" | "success" | "accent";
  files: FileChange[];
  scope: ChangeScope;
  selected?: SelectedChange;
  checkedKeys: ReadonlySet<string>;
  collapsedFolders: ReadonlySet<string>;
  busy: boolean;
  grouped: boolean;
  batchAction?: { icon: string; label: string; onPress(): void };
  onToggleFolder(key: string): void;
  onToggleKey(key: string): void;
  onToggleKeys(keys: string[], checkAll: boolean): void;
  onSelect(item: SelectedChange): void;
  onStage(path: string): void;
  onUnstage(path: string): void;
  onDiscard(items: DiscardTargetItem[]): void;
  onResolveConflict(path: string, strategy: "ours" | "theirs" | "mark-resolved"): void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(MAX_VISIBLE_SECTION_ITEMS);

  useEffect(() => {
    if (files.length <= MAX_VISIBLE_SECTION_ITEMS && visibleLimit !== MAX_VISIBLE_SECTION_ITEMS) {
      setVisibleLimit(MAX_VISIBLE_SECTION_ITEMS);
    }
  }, [files.length, visibleLimit]);

  const visibleFiles = useMemo(
    () => (files.length > visibleLimit ? files.slice(0, visibleLimit) : files),
    [files, visibleLimit],
  );
  const hiddenCount = files.length - visibleFiles.length;

  const treeNodes = useMemo(
    () => (grouped ? buildNestedTree(visibleFiles, (f) => f.path, scope) : null),
    [visibleFiles, grouped, scope],
  );

  if (files.length === 0) return null;

  const sectionKeys = files.map((f) => changeKey(scope, f.path));
  const checkedCount = sectionKeys.filter((k) => checkedKeys.has(k)).length;
  const checkState: "none" | "some" | "all" =
    checkedCount === 0 ? "none" : checkedCount === sectionKeys.length ? "all" : "some";

  return (
    <View style={local.section}>
      <View style={local.sectionHead}>
        <CheckBox
          colors={colors}
          state={checkState}
          label={`全选 ${title}`}
          disabled={busy}
          onPress={() => onToggleKeys(sectionKeys, checkState !== "all")}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`折叠或展开 ${title}`}
          onPress={() => setCollapsed((c) => !c)}
          style={local.sectionToggle}
        >
          <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} size={13} color={colors.foregroundMuted} />
          <Text style={[uiStyles.label, local.sectionTitle, { color: tone ? toneColor(colors, tone) : colors.foregroundMuted }]}>
            {title}
          </Text>
          <Badge colors={colors} tone={tone}>{files.length}</Badge>
        </Pressable>
        {batchAction ? (
          <Button
            colors={colors}
            small
            icon={batchAction.icon}
            label={batchAction.label}
            disabled={busy}
            onPress={batchAction.onPress}
          />
        ) : null}
      </View>

      {!collapsed ? (
        <View style={local.groupList}>
          {treeNodes ? (
            <NestedChangeNodes
              colors={colors}
              nodes={treeNodes}
              scope={scope}
              selected={selected}
              checkedKeys={checkedKeys}
              collapsedFolders={collapsedFolders}
              busy={busy}
              onToggleFolder={onToggleFolder}
              onToggleKey={onToggleKey}
              onToggleKeys={onToggleKeys}
              onSelect={onSelect}
              onStage={onStage}
              onUnstage={onUnstage}
              onDiscard={onDiscard}
              onResolveConflict={onResolveConflict}
            />
          ) : (
            visibleFiles.map((file) => {
              const key = changeKey(scope, file.path);
              return (
                <FileRow
                  key={key}
                  colors={colors}
                  file={file}
                  scope={scope}
                  depth={0}
                  showDir
                  active={selected?.scope === scope && selected.path === file.path}
                  checked={checkedKeys.has(key)}
                  busy={busy}
                  onToggleCheck={() => onToggleKey(key)}
                  onSelect={() => onSelect({ scope, path: file.path })}
                  onStage={() => onStage(file.path)}
                  onUnstage={() => onUnstage(file.path)}
                  onDiscard={() => onDiscard([{ path: file.path, untracked: scope === "untracked" }])}
                  onResolveConflict={(strategy) => onResolveConflict(file.path, strategy)}
                />
              );
            })
          )}
          {hiddenCount > 0 ? (
            <View style={local.moreRow}>
              <Button
                colors={colors}
                small
                label={`显示更多（还有 ${hiddenCount} 个文件）`}
                onPress={() => setVisibleLimit((n) => n + MAX_VISIBLE_SECTION_ITEMS)}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export const ChangesPane = memo(function ChangesPane({
  colors,
  status,
  selected,
  busy,
  onSelect,
  onStagePaths,
  onStageAll,
  onUnstagePaths,
  onUnstageAll,
  onDiscard,
  onResolveConflict,
  onOperationAction,
  skipHooks,
  onToggleSkipHooks,
  onCommit,
  onOpenStashModal,
}: {
  colors: Colors;
  status: RepoStatus;
  selected?: SelectedChange;
  busy: boolean;
  onSelect(item: SelectedChange): void;
  onStagePaths(paths: string[]): void;
  onStageAll(): void;
  onUnstagePaths(paths: string[]): void;
  onUnstageAll(): void;
  onDiscard(items: DiscardTargetItem[]): void;
  onResolveConflict(path: string, strategy: "ours" | "theirs" | "mark-resolved"): void;
  onOperationAction(op: Exclude<OperationState, "none">, action: "continue" | "abort" | "skip"): void;
  skipHooks: boolean;
  onToggleSkipHooks(): void;
  onCommit(input: CommitSubmitInput): Promise<boolean>;
  onOpenStashModal(): void;
}) {
  const [search, setSearch] = useState("");
  const [grouped, setGrouped] = useState(true);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set());

  // Prune stale checked keys whenever status refreshes
  useEffect(() => {
    setCheckedKeys((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set<string>();
      for (const f of status.conflicted) valid.add(changeKey("conflicted", f.path));
      for (const f of status.staged) valid.add(changeKey("staged", f.path));
      for (const f of status.unstaged) valid.add(changeKey("unstaged", f.path));
      for (const f of status.untracked) valid.add(changeKey("untracked", f.path));
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        if (valid.has(k)) next.add(k);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [status]);

  const q = search.trim().toLowerCase();
  const filterFiles = useCallback(
    (list: FileChange[]) => (q ? list.filter((f) => f.path.toLowerCase().includes(q)) : list),
    [q],
  );

  const conflicted = useMemo(() => filterFiles(status.conflicted), [status.conflicted, filterFiles]);
  const staged = useMemo(() => filterFiles(status.staged), [status.staged, filterFiles]);
  const unstaged = useMemo(() => filterFiles(status.unstaged), [status.unstaged, filterFiles]);
  const untracked = useMemo(() => filterFiles(status.untracked), [status.untracked, filterFiles]);

  const totalCount =
    status.conflicted.length + status.staged.length + status.unstaged.length + status.untracked.length;
  const filteredCount = conflicted.length + staged.length + unstaged.length + untracked.length;
  const hasStageable = status.unstaged.length + status.untracked.length > 0;

  // Categorize currently checked items for batch toolbar
  const checkedSummary = useMemo(() => {
    const stageablePaths: string[] = [];
    const unstageablePaths: string[] = [];
    const discardItems: DiscardTargetItem[] = [];
    for (const f of status.staged) {
      if (checkedKeys.has(changeKey("staged", f.path))) unstageablePaths.push(f.path);
    }
    for (const f of status.unstaged) {
      if (checkedKeys.has(changeKey("unstaged", f.path))) {
        stageablePaths.push(f.path);
        discardItems.push({ path: f.path, untracked: false });
      }
    }
    for (const f of status.untracked) {
      if (checkedKeys.has(changeKey("untracked", f.path))) {
        stageablePaths.push(f.path);
        discardItems.push({ path: f.path, untracked: true });
      }
    }
    return {
      total: checkedKeys.size,
      stageablePaths,
      unstageablePaths,
      discardItems,
    };
  }, [checkedKeys, status]);

  const toggleFolder = (key: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleKey = (key: string) => {
    setCheckedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleKeys = (keys: string[], checkAll: boolean) => {
    setCheckedKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (checkAll) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  };

  return (
    <View style={local.root}>
      {/* Active Git Operation Banner (Merge / Rebase / Cherry-Pick / Revert) */}
      {status.operationState !== "none" ? (
        <View style={local.opWrap}>
          <Notice colors={colors} tone="warning" title={OP_LABELS[status.operationState]}>
            {status.conflicted.length > 0
              ? `还有 ${status.conflicted.length} 个冲突文件待解决。`
              : "所有冲突已解决，可以继续完成操作。"}
          </Notice>
          <View style={uiStyles.actions}>
            <Button
              colors={colors}
              small
              primary
              icon="Play"
              label="继续"
              disabled={busy || status.conflicted.length > 0}
              onPress={() => onOperationAction(status.operationState as Exclude<OperationState, "none">, "continue")}
            />
            {status.operationState === "rebasing" ? (
              <Button
                colors={colors}
                small
                icon="SkipForward"
                label="跳过"
                disabled={busy}
                onPress={() => onOperationAction("rebasing", "skip")}
              />
            ) : null}
            <Button
              colors={colors}
              small
              danger
              icon="X"
              label="中止"
              disabled={busy}
              onPress={() => onOperationAction(status.operationState as Exclude<OperationState, "none">, "abort")}
            />
          </View>
        </View>
      ) : null}

      {/* Filter Toolbar */}
      <View style={local.searchBar}>
        <SearchInput
          colors={colors}
          value={search}
          onChange={setSearch}
          placeholder="筛选变更文件…"
          label="筛选变更文件"
        />
        <Button
          colors={colors}
          small
          iconOnly
          icon={grouped ? "FolderTree" : "List"}
          label={grouped ? "切换为平铺列表" : "按嵌套目录分组显示"}
          active={grouped}
          onPress={() => setGrouped((g) => !g)}
        />
        {hasStageable ? (
          <Button
            colors={colors}
            small
            iconOnly
            icon="Archive"
            label="暂存当前更改到 Stash"
            disabled={busy}
            onPress={onOpenStashModal}
          />
        ) : null}
      </View>

      {/* Multi-Select Batch Action Bar */}
      {checkedSummary.total > 0 ? (
        <View style={[local.batchBar, { borderColor: colors.accent, backgroundColor: colors.surface0 }]}>
          <View style={[uiStyles.tint, { backgroundColor: colors.accent, opacity: 0.08 }]} pointerEvents="none" />
          <View style={local.batchHead}>
            <Badge colors={colors} tone="accent">已选 {checkedSummary.total} 项</Badge>
            <Button
              colors={colors}
              small
              icon="X"
              label="取消选择"
              onPress={() => setCheckedKeys(new Set())}
            />
          </View>
          <View style={uiStyles.actions}>
            {checkedSummary.stageablePaths.length > 0 ? (
              <Button
                colors={colors}
                small
                primary
                icon="Plus"
                label={`暂存所选 (${checkedSummary.stageablePaths.length})`}
                disabled={busy}
                onPress={() => {
                  onStagePaths(checkedSummary.stageablePaths);
                  setCheckedKeys(new Set());
                }}
              />
            ) : null}
            {checkedSummary.unstageablePaths.length > 0 ? (
              <Button
                colors={colors}
                small
                icon="Minus"
                label={`取消暂存 (${checkedSummary.unstageablePaths.length})`}
                disabled={busy}
                onPress={() => {
                  onUnstagePaths(checkedSummary.unstageablePaths);
                  setCheckedKeys(new Set());
                }}
              />
            ) : null}
            {checkedSummary.discardItems.length > 0 ? (
              <Button
                colors={colors}
                small
                danger
                icon="RotateCcw"
                label={`回退所选 (${checkedSummary.discardItems.length})`}
                disabled={busy}
                onPress={() => onDiscard(checkedSummary.discardItems)}
              />
            ) : null}
          </View>
        </View>
      ) : null}

      {/* Change Lists */}
      <ScrollView style={uiStyles.region} contentContainerStyle={local.listBody} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        {totalCount === 0 ? (
          <View style={local.cleanBox}>
            <Icon name="CircleCheck" size={22} color={colors.statusSuccess} />
            <Text style={[uiStyles.label, { color: colors.foreground, fontWeight: "700" }]}>工作区很干净</Text>
            <Caption colors={colors}>当前没有未提交的本地更改。</Caption>
          </View>
        ) : filteredCount === 0 ? (
          <View style={local.cleanBox}>
            <Caption colors={colors}>没有匹配「{search}」的文件。</Caption>
          </View>
        ) : (
          <>
            <SectionGroup
              colors={colors}
              title="合并冲突"
              tone="danger"
              files={conflicted}
              scope="conflicted"
              selected={selected}
              checkedKeys={checkedKeys}
              collapsedFolders={collapsedFolders}
              busy={busy}
              grouped={grouped}
              onToggleFolder={toggleFolder}
              onToggleKey={toggleKey}
              onToggleKeys={toggleKeys}
              onSelect={onSelect}
              onStage={(p) => onStagePaths([p])}
              onUnstage={(p) => onUnstagePaths([p])}
              onDiscard={onDiscard}
              onResolveConflict={onResolveConflict}
            />
            <SectionGroup
              colors={colors}
              title="已暂存"
              tone="success"
              files={staged}
              scope="staged"
              selected={selected}
              checkedKeys={checkedKeys}
              collapsedFolders={collapsedFolders}
              busy={busy}
              grouped={grouped}
              batchAction={{ icon: "Minus", label: "全部取消", onPress: onUnstageAll }}
              onToggleFolder={toggleFolder}
              onToggleKey={toggleKey}
              onToggleKeys={toggleKeys}
              onSelect={onSelect}
              onStage={(p) => onStagePaths([p])}
              onUnstage={(p) => onUnstagePaths([p])}
              onDiscard={onDiscard}
              onResolveConflict={onResolveConflict}
            />
            <SectionGroup
              colors={colors}
              title="未暂存更改"
              tone="warning"
              files={unstaged}
              scope="unstaged"
              selected={selected}
              checkedKeys={checkedKeys}
              collapsedFolders={collapsedFolders}
              busy={busy}
              grouped={grouped}
              batchAction={{ icon: "Plus", label: "全部暂存", onPress: onStageAll }}
              onToggleFolder={toggleFolder}
              onToggleKey={toggleKey}
              onToggleKeys={toggleKeys}
              onSelect={onSelect}
              onStage={(p) => onStagePaths([p])}
              onUnstage={(p) => onUnstagePaths([p])}
              onDiscard={onDiscard}
              onResolveConflict={onResolveConflict}
            />
            <SectionGroup
              colors={colors}
              title="未跟踪文件"
              files={untracked}
              scope="untracked"
              selected={selected}
              checkedKeys={checkedKeys}
              collapsedFolders={collapsedFolders}
              busy={busy}
              grouped={grouped}
              batchAction={unstaged.length === 0 ? { icon: "Plus", label: "全部暂存", onPress: onStageAll } : undefined}
              onToggleFolder={toggleFolder}
              onToggleKey={toggleKey}
              onToggleKeys={toggleKeys}
              onSelect={onSelect}
              onStage={(p) => onStagePaths([p])}
              onUnstage={(p) => onUnstagePaths([p])}
              onDiscard={onDiscard}
              onResolveConflict={onResolveConflict}
            />
          </>
        )}
      </ScrollView>

      {/* Sticky JetBrains-Style Commit Composer (isolated state so typing never re-renders the panel) */}
      <CommitComposer
        colors={colors}
        busy={busy}
        unborn={status.unborn}
        hasConflicted={status.conflicted.length > 0}
        stagedCount={status.staged.length}
        hasStageable={hasStageable}
        hasRemotes={status.remotes.length > 0}
        lastCommitSubject={status.lastCommitSubject}
        lastCommitBody={status.lastCommitBody}
        skipHooks={skipHooks}
        onToggleSkipHooks={onToggleSkipHooks}
        onCommit={onCommit}
      />
    </View>
  );
});

const local = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0 },
  opWrap: { padding: 8, gap: 6 },
  searchBar: { flexDirection: "row", alignItems: "center", gap: 6, padding: 8, paddingBottom: 4 },
  batchBar: {
    marginHorizontal: 8,
    marginBottom: 4,
    padding: 7,
    borderRadius: 6,
    borderWidth: 1,
    gap: 6,
    overflow: "hidden",
  },
  batchHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  listBody: { paddingHorizontal: 6, paddingBottom: 10, gap: 8 },
  cleanBox: { paddingVertical: 28, paddingHorizontal: 14, alignItems: "center", gap: 6 },
  section: { gap: 2 },
  sectionHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4,
    paddingHorizontal: 4,
    paddingVertical: 3,
  },
  sectionToggle: { flexDirection: "row", alignItems: "center", gap: 4, flex: 1, minWidth: 0 },
  sectionTitle: { fontSize: 11.5, fontWeight: "700" },
  groupList: { gap: 1 },
  moreRow: { paddingVertical: 6, alignItems: "center" },
  indentWrap: { position: "relative" },
  treeGuide: { position: "absolute", top: 0, bottom: 0, width: 1, opacity: 0.6 },
  checkBtn: { padding: 2, flexShrink: 0 },
  folderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 4,
    paddingHorizontal: 5,
    borderRadius: 4,
  },
  folderName: { fontSize: 12, fontWeight: "600", flex: 1 },
  folderCount: { fontSize: 10.5 },
  fileRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 4,
    paddingHorizontal: 5,
    borderRadius: 5,
    borderWidth: 1,
    position: "relative",
    overflow: "hidden",
  },
  activeEdge: { position: "absolute", left: 0, top: 0, bottom: 0, width: 3 },
  statusLetter: { width: 13, textAlign: "center", fontWeight: "700", fontSize: 11.5, flexShrink: 0 },
  fileInfo: { flex: 1, minWidth: 0, gap: 1 },
  fileName: { fontSize: 12.5, fontWeight: "600" },
  fileDir: { fontSize: 10.5 },
  deltaWrap: { flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 },
  delta: { fontSize: 10.5, fontWeight: "700" },
  rowActions: { flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 },
  composer: {
    borderTopWidth: 1,
    padding: 8,
    gap: 6,
    flexShrink: 0,
  },
  msgBox: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    minHeight: 62,
    maxHeight: 110,
  },
  msgInput: {
    fontSize: 12.5,
    lineHeight: 17,
    minHeight: 48,
    textAlignVertical: "top",
    padding: 0,
  },
  composerOpts: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  composerActions: { flexDirection: "row", alignItems: "center", gap: 6 },
  commitPrimary: { flex: 1 },
});
