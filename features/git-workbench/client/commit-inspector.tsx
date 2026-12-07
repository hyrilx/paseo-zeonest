import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { CommitDetailResult, CompareResult, FileChange, StashDetailResult } from "../shared/contracts";
import { DiffViewer, type DiffViewMode } from "./diff-viewer.tsx";
import { Badge, Button, Caption, formatRelativeTime, splitFilePath, statusMeta, toneColor, uiStyles, type Colors } from "./ui.tsx";

function FileStrip({
  colors,
  files,
  selectedPath,
  onSelectPath,
}: {
  colors: Colors;
  files: FileChange[];
  selectedPath?: string;
  onSelectPath(path: string): void;
}) {
  if (files.length === 0) {
    return (
      <View style={[local.emptyStrip, { borderBottomColor: colors.border, backgroundColor: colors.surface1 }]}>
        <Caption colors={colors}>此范围下无文件变更。</Caption>
      </View>
    );
  }
  return (
    <ScrollView
      horizontal
      style={[local.fileStrip, { borderBottomColor: colors.border, backgroundColor: colors.surface1 }]}
      contentContainerStyle={local.fileStripContent}
      nestedScrollEnabled
    >
      {files.map((file) => {
        const active = selectedPath === file.path;
        const meta = statusMeta(file.status);
        const { name } = splitFilePath(file.path);
        return (
          <Pressable
            key={file.path}
            accessibilityRole="button"
            accessibilityLabel={`查看文件差异 ${file.path}`}
            accessibilityState={{ selected: active }}
            onPress={() => onSelectPath(file.path)}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
              local.fileChip,
              {
                borderColor: active ? colors.accent : colors.border,
                backgroundColor: active ? colors.surface2 : pressed || hovered ? colors.surface0 : colors.surface1,
              },
            ]}
          >
            <Text style={[uiStyles.mono, { fontSize: 11, fontWeight: "700", color: toneColor(colors, meta.tone) }]}>
              {meta.letter}
            </Text>
            <Text numberOfLines={1} style={[uiStyles.mono, { fontSize: 11.5, color: colors.foreground, fontWeight: active ? "700" : "400" }]}>
              {name}
            </Text>
            {file.additions ? (
              <Text style={[uiStyles.mono, uiStyles.tabular, { fontSize: 10.5, color: colors.statusSuccess }]}>+{file.additions}</Text>
            ) : null}
            {file.deletions ? (
              <Text style={[uiStyles.mono, uiStyles.tabular, { fontSize: 10.5, color: colors.statusDanger }]}>−{file.deletions}</Text>
            ) : null}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export function CommitInspector({
  colors,
  detail,
  loading,
  error,
  selectedPath,
  onSelectPath,
  compact,
  narrow,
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
}: {
  colors: Colors;
  detail?: CommitDetailResult;
  loading: boolean;
  error?: string;
  selectedPath?: string;
  onSelectPath(path: string): void;
  compact: boolean;
  narrow: boolean;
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
}) {
  const toast = useToast();
  const commit = detail?.commit;

  return (
    <View style={local.root}>
      {commit ? (
        <View style={[local.metaBox, { borderBottomColor: colors.border, backgroundColor: colors.surface1 }]}>
          <View style={local.metaTop}>
            <View style={local.metaTitleCol}>
              <View style={uiStyles.inline}>
                <Icon name="GitCommitHorizontal" size={15} color={colors.accent} />
                <Text selectable style={[uiStyles.label, local.subject, { color: colors.foreground }]}>
                  {commit.subject}
                </Text>
              </View>
              {commit.body ? (
                <Text selectable style={[local.body, { color: colors.foregroundMuted }]}>{commit.body}</Text>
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

      {detail ? (
        <FileStrip
          colors={colors}
          files={detail.files}
          selectedPath={selectedPath ?? detail.diff?.path ?? detail.files[0]?.path}
          onSelectPath={onSelectPath}
        />
      ) : null}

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
      />
    </View>
  );
}

export function CompareInspector({
  colors,
  compare,
  loading,
  error,
  selectedPath,
  onSelectPath,
  compact,
  narrow,
  viewMode,
  onChangeViewMode,
  ignoreWhitespace,
  onToggleIgnoreWhitespace,
  busy,
  onSwap,
  onChangeRefs,
  onClose,
  onOpenFile,
}: {
  colors: Colors;
  compare?: CompareResult;
  loading: boolean;
  error?: string;
  selectedPath?: string;
  onSelectPath(path: string): void;
  compact: boolean;
  narrow: boolean;
  viewMode: DiffViewMode;
  onChangeViewMode(mode: DiffViewMode): void;
  ignoreWhitespace: boolean;
  onToggleIgnoreWhitespace(): void;
  busy: boolean;
  onSwap(): void;
  onChangeRefs(): void;
  onClose(): void;
  onOpenFile?: (path: string) => void;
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

      {compare ? (
        <FileStrip
          colors={colors}
          files={compare.files}
          selectedPath={selectedPath ?? compare.diff?.path ?? compare.files[0]?.path}
          onSelectPath={onSelectPath}
        />
      ) : null}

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
      />
    </View>
  );
}

export function StashInspector({
  colors,
  detail,
  loading,
  error,
  selectedPath,
  onSelectPath,
  compact,
  narrow,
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
              <Text style={[uiStyles.label, local.subject, { color: colors.foreground }]}>{stash.message}</Text>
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

      {detail ? (
        <FileStrip
          colors={colors}
          files={detail.files}
          selectedPath={selectedPath ?? detail.diff?.path ?? detail.files[0]?.path}
          onSelectPath={onSelectPath}
        />
      ) : null}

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
    </View>
  );
}

const local = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0 },
  metaBox: { padding: 10, gap: 8, borderBottomWidth: 1, flexShrink: 0 },
  metaTop: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 },
  metaTitleCol: { flex: 1, minWidth: 0, gap: 4 },
  subject: { fontSize: 13.5, fontWeight: "700", flex: 1 },
  body: { fontSize: 12, lineHeight: 17 },
  fileStrip: { maxHeight: 40, flexGrow: 0, borderBottomWidth: 1, flexShrink: 0 },
  fileStripContent: { paddingHorizontal: 8, paddingVertical: 5, gap: 6, alignItems: "center" },
  emptyStrip: { paddingHorizontal: 10, paddingVertical: 6, borderBottomWidth: 1, flexShrink: 0 },
  fileChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    height: 26,
    borderRadius: 5,
    borderWidth: 1,
  },
});
