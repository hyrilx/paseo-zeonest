import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { FileChange, OperationState, RepoStatus } from "../shared/contracts";
import { Badge, Button, Caption, Chip, Notice, SearchInput, splitFilePath, statusMeta, toneColor, uiStyles, type Colors } from "./ui.tsx";

export type ChangeScope = "conflicted" | "staged" | "unstaged" | "untracked";

export interface SelectedChange {
  scope: ChangeScope;
  path: string;
}

const OP_LABELS: Record<Exclude<OperationState, "none">, string> = {
  merging: "正在合并 (Merge)",
  rebasing: "正在变基 (Rebase)",
  "cherry-picking": "正在 Cherry-Pick",
  reverting: "正在撤销提交 (Revert)",
};

function FileRow({
  colors,
  file,
  scope,
  active,
  busy,
  onSelect,
  onStage,
  onUnstage,
  onDiscard,
  onResolveConflict,
}: {
  colors: Colors;
  file: FileChange;
  scope: ChangeScope;
  active: boolean;
  busy: boolean;
  onSelect(): void;
  onStage?: () => void;
  onUnstage?: () => void;
  onDiscard?: () => void;
  onResolveConflict?: (strategy: "ours" | "theirs" | "mark-resolved") => void;
}) {
  const meta = statusMeta(file.status);
  const badgeColor = toneColor(colors, meta.tone);
  const { name, dir } = splitFilePath(file.path);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${meta.label} ${file.path}`}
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
      <Text style={[uiStyles.mono, local.statusLetter, { color: badgeColor }]}>{meta.letter}</Text>
      <View style={local.fileInfo}>
        <Text numberOfLines={1} style={[uiStyles.label, local.fileName, { color: colors.foreground }]}>
          {name}
        </Text>
        {dir ? (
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
  );
}

function SectionGroup({
  colors,
  title,
  tone,
  files,
  scope,
  selected,
  busy,
  grouped,
  batchAction,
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
  busy: boolean;
  grouped: boolean;
  batchAction?: { icon: string; label: string; onPress(): void };
  onSelect(item: SelectedChange): void;
  onStage(path: string): void;
  onUnstage(path: string): void;
  onDiscard(file: FileChange, scope: ChangeScope): void;
  onResolveConflict(path: string, strategy: "ours" | "theirs" | "mark-resolved"): void;
}) {
  const [collapsed, setCollapsed] = useState(false);

  const dirGroups = useMemo(() => {
    if (!grouped) return null;
    const map = new Map<string, FileChange[]>();
    for (const f of files) {
      const { dir } = splitFilePath(f.path);
      const key = dir || "(根目录)";
      const list = map.get(key) ?? [];
      list.push(f);
      map.set(key, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [files, grouped]);

  if (files.length === 0) return null;

  return (
    <View style={local.section}>
      <View style={local.sectionHead}>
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
        dirGroups ? (
          <View style={local.groupList}>
            {dirGroups.map(([dir, list]) => (
              <View key={dir} style={local.dirGroup}>
                <View style={local.dirHead}>
                  <Icon name="Folder" size={11} color={colors.foregroundMuted} />
                  <Text numberOfLines={1} style={[uiStyles.mono, local.dirLabel, { color: colors.foregroundMuted }]}>
                    {dir}
                  </Text>
                </View>
                {list.map((file) => (
                  <FileRow
                    key={`${scope}:${file.path}`}
                    colors={colors}
                    file={file}
                    scope={scope}
                    active={selected?.scope === scope && selected.path === file.path}
                    busy={busy}
                    onSelect={() => onSelect({ scope, path: file.path })}
                    onStage={() => onStage(file.path)}
                    onUnstage={() => onUnstage(file.path)}
                    onDiscard={() => onDiscard(file, scope)}
                    onResolveConflict={(strategy) => onResolveConflict(file.path, strategy)}
                  />
                ))}
              </View>
            ))}
          </View>
        ) : (
          <View style={local.groupList}>
            {files.map((file) => (
              <FileRow
                key={`${scope}:${file.path}`}
                colors={colors}
                file={file}
                scope={scope}
                active={selected?.scope === scope && selected.path === file.path}
                busy={busy}
                onSelect={() => onSelect({ scope, path: file.path })}
                onStage={() => onStage(file.path)}
                onUnstage={() => onUnstage(file.path)}
                onDiscard={() => onDiscard(file, scope)}
                onResolveConflict={(strategy) => onResolveConflict(file.path, strategy)}
              />
            ))}
          </View>
        )
      ) : null}
    </View>
  );
}

export function ChangesPane({
  colors,
  status,
  selected,
  busy,
  onSelect,
  onStage,
  onStageAll,
  onUnstage,
  onUnstageAll,
  onDiscard,
  onResolveConflict,
  onOperationAction,
  commitMessage,
  onChangeCommitMessage,
  amend,
  onToggleAmend,
  stageAllOnCommit,
  onToggleStageAllOnCommit,
  onCommit,
  onOpenStashModal,
}: {
  colors: Colors;
  status: RepoStatus;
  selected?: SelectedChange;
  busy: boolean;
  onSelect(item: SelectedChange): void;
  onStage(path: string): void;
  onStageAll(): void;
  onUnstage(path: string): void;
  onUnstageAll(): void;
  onDiscard(file: FileChange, scope: ChangeScope): void;
  onResolveConflict(path: string, strategy: "ours" | "theirs" | "mark-resolved"): void;
  onOperationAction(op: Exclude<OperationState, "none">, action: "continue" | "abort" | "skip"): void;
  commitMessage: string;
  onChangeCommitMessage(msg: string): void;
  amend: boolean;
  onToggleAmend(): void;
  stageAllOnCommit: boolean;
  onToggleStageAllOnCommit(): void;
  onCommit(pushAfter: boolean): void;
  onOpenStashModal(): void;
}) {
  const [search, setSearch] = useState("");
  const [grouped, setGrouped] = useState(false);

  const q = search.trim().toLowerCase();
  const filterFiles = (list: FileChange[]) =>
    q ? list.filter((f) => f.path.toLowerCase().includes(q)) : list;

  const conflicted = useMemo(() => filterFiles(status.conflicted), [status.conflicted, q]);
  const staged = useMemo(() => filterFiles(status.staged), [status.staged, q]);
  const unstaged = useMemo(() => filterFiles(status.unstaged), [status.unstaged, q]);
  const untracked = useMemo(() => filterFiles(status.untracked), [status.untracked, q]);

  const totalCount =
    status.conflicted.length + status.staged.length + status.unstaged.length + status.untracked.length;
  const filteredCount = conflicted.length + staged.length + unstaged.length + untracked.length;
  const hasStageable = status.unstaged.length + status.untracked.length > 0;
  const canCommit =
    !busy &&
    status.conflicted.length === 0 &&
    commitMessage.trim().length > 0 &&
    (amend || status.staged.length > 0 || (stageAllOnCommit && hasStageable));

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
          label={grouped ? "切换为平铺列表" : "按目录分组显示"}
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
              busy={busy}
              grouped={grouped}
              onSelect={onSelect}
              onStage={onStage}
              onUnstage={onUnstage}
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
              busy={busy}
              grouped={grouped}
              batchAction={{ icon: "Minus", label: "全部取消", onPress: onUnstageAll }}
              onSelect={onSelect}
              onStage={onStage}
              onUnstage={onUnstage}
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
              busy={busy}
              grouped={grouped}
              batchAction={{ icon: "Plus", label: "全部暂存", onPress: onStageAll }}
              onSelect={onSelect}
              onStage={onStage}
              onUnstage={onUnstage}
              onDiscard={onDiscard}
              onResolveConflict={onResolveConflict}
            />
            <SectionGroup
              colors={colors}
              title="未跟踪文件"
              files={untracked}
              scope="untracked"
              selected={selected}
              busy={busy}
              grouped={grouped}
              batchAction={unstaged.length === 0 ? { icon: "Plus", label: "全部暂存", onPress: onStageAll } : undefined}
              onSelect={onSelect}
              onStage={onStage}
              onUnstage={onUnstage}
              onDiscard={onDiscard}
              onResolveConflict={onResolveConflict}
            />
          </>
        )}
      </ScrollView>

      {/* Sticky JetBrains-Style Commit Composer */}
      <View style={[local.composer, { borderTopColor: colors.border, backgroundColor: colors.surface1 }]}>
        <View style={[local.msgBox, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
          <TextInput
            accessibilityLabel="提交说明"
            value={commitMessage}
            onChangeText={onChangeCommitMessage}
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
            disabled={busy || status.unborn}
            onPress={onToggleAmend}
          />
          {status.staged.length === 0 && hasStageable ? (
            <Chip
              colors={colors}
              label="自动暂存全部"
              icon="CheckCheck"
              active={stageAllOnCommit}
              disabled={busy}
              onPress={onToggleStageAllOnCommit}
            />
          ) : null}
        </View>

        <View style={local.composerActions}>
          <View style={local.commitPrimary}>
            <Button
              colors={colors}
              primary
              icon="GitCommitHorizontal"
              label={amend ? "修订提交" : "提交"}
              disabled={!canCommit}
              onPress={() => onCommit(false)}
            />
          </View>
          {status.remotes.length > 0 ? (
            <Button
              colors={colors}
              icon="ArrowUp"
              label="提交并推送"
              disabled={!canCommit}
              onPress={() => onCommit(true)}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

const local = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0 },
  opWrap: { padding: 8, gap: 6 },
  searchBar: { flexDirection: "row", alignItems: "center", gap: 6, padding: 8, paddingBottom: 4 },
  listBody: { paddingHorizontal: 6, paddingBottom: 10, gap: 8 },
  cleanBox: { paddingVertical: 28, paddingHorizontal: 14, alignItems: "center", gap: 6 },
  section: { gap: 2 },
  sectionHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    paddingHorizontal: 4,
    paddingVertical: 3,
  },
  sectionToggle: { flexDirection: "row", alignItems: "center", gap: 4, flex: 1, minWidth: 0 },
  sectionTitle: { fontSize: 11.5, fontWeight: "700" },
  groupList: { gap: 2 },
  dirGroup: { gap: 2, marginBottom: 4 },
  dirHead: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingTop: 2 },
  dirLabel: { fontSize: 11, flex: 1 },
  fileRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 5,
    paddingHorizontal: 7,
    borderRadius: 5,
    borderWidth: 1,
    position: "relative",
    overflow: "hidden",
  },
  activeEdge: { position: "absolute", left: 0, top: 0, bottom: 0, width: 3 },
  statusLetter: { width: 14, textAlign: "center", fontWeight: "700", fontSize: 11.5, flexShrink: 0 },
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
