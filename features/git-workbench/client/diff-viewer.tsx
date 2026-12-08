import { memo, useMemo, useState, type ReactNode } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { Icon, Loading, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { DiffResult } from "../shared/contracts";
import {
  buildHunkPatch,
  buildSideBySideRows,
  parseUnifiedDiff,
  type ParsedDiffHunk,
  type WordSegment,
} from "../shared/diff-parser";
import { Badge, Button, Caption, Notice, splitFilePath, uiStyles, type Colors } from "./ui.tsx";

export type DiffViewMode = "split" | "unified";
export type DiffScopeLabel = "staged" | "unstaged" | "untracked" | "conflicted" | "readonly";

const webWrap = Platform.OS === "web" ? ({ overflowWrap: "anywhere" } as const) : {};
const MAX_LINES_PER_HUNK_INITIAL = 180;

function WordHighlightedText({
  segments,
  fallback,
  highlightColor,
  textColor,
  wrap,
}: {
  segments?: WordSegment[];
  fallback: string;
  highlightColor: string;
  textColor: string;
  wrap: boolean;
}) {
  if (!segments || segments.length <= 1) {
    return (
      <Text
        selectable
        style={[
          local.codeText,
          { color: textColor },
          wrap ? local.wrapCell : local.nowrapCell,
        ]}
      >
        {fallback || " "}
      </Text>
    );
  }
  return (
    <Text
      selectable
      style={[
        local.codeText,
        { color: textColor },
        wrap ? local.wrapCell : local.nowrapCell,
      ]}
    >
      {segments.map((seg, idx) =>
        seg.changed ? (
          <Text key={idx} style={{ backgroundColor: highlightColor, fontWeight: "700" }}>
            {seg.text}
          </Text>
        ) : (
          seg.text
        ),
      )}
    </Text>
  );
}

function HunkHeaderBar({
  colors,
  hunk,
  active,
  scope,
  busy,
  onStageHunk,
  onUnstageHunk,
  onRevertHunk,
}: {
  colors: Colors;
  hunk: ParsedDiffHunk;
  active: boolean;
  scope: DiffScopeLabel;
  busy: boolean;
  onStageHunk?: () => void;
  onUnstageHunk?: () => void;
  onRevertHunk?: () => void;
}) {
  return (
    <View
      style={[
        local.hunkHead,
        {
          backgroundColor: colors.surface1,
          borderColor: active ? colors.accent : colors.border,
        },
      ]}
    >
      <View style={[uiStyles.tint, { backgroundColor: colors.accent, opacity: active ? 0.12 : 0.05 }]} pointerEvents="none" />
      <Text numberOfLines={1} style={[uiStyles.mono, local.hunkText, { color: colors.accent }]}>
        {hunk.header}
      </Text>
      <View style={uiStyles.inline}>
        <Text style={[uiStyles.mono, uiStyles.tabular, { fontSize: 11, color: colors.statusSuccess }]}>+{hunk.additions}</Text>
        <Text style={[uiStyles.mono, uiStyles.tabular, { fontSize: 11, color: colors.statusDanger }]}>−{hunk.deletions}</Text>
        {scope === "unstaged" && onStageHunk ? (
          <Button colors={colors} small icon="Plus" label="暂存块" disabled={busy} onPress={onStageHunk} />
        ) : null}
        {scope === "staged" && onUnstageHunk ? (
          <Button colors={colors} small icon="Minus" label="取消暂存块" disabled={busy} onPress={onUnstageHunk} />
        ) : null}
        {(scope === "unstaged" || scope === "staged") && onRevertHunk ? (
          <Button colors={colors} small danger icon="RotateCcw" label="回退块" disabled={busy} onPress={onRevertHunk} />
        ) : null}
      </View>
    </View>
  );
}

export const DiffViewer = memo(function DiffViewer({
  colors,
  diff,
  loading,
  error,
  scope,
  compact,
  narrow,
  viewMode,
  onChangeViewMode,
  ignoreWhitespace,
  onToggleIgnoreWhitespace,
  busy,
  onStageFile,
  onUnstageFile,
  onDiscardFile,
  onApplyHunk,
  onOpenFile,
  onFilterFileHistory,
  onResolveConflict,
  headerExtra,
}: {
  colors: Colors;
  diff?: DiffResult;
  loading: boolean;
  error?: string;
  scope: DiffScopeLabel;
  compact: boolean;
  narrow: boolean;
  viewMode: DiffViewMode;
  onChangeViewMode(mode: DiffViewMode): void;
  ignoreWhitespace: boolean;
  onToggleIgnoreWhitespace(): void;
  busy: boolean;
  onStageFile?: () => void;
  onUnstageFile?: () => void;
  onDiscardFile?: () => void;
  onApplyHunk?: (patch: string, mode: "stage" | "unstage" | "revert" | "revert-staged") => void;
  onOpenFile?: (path: string) => void;
  onFilterFileHistory?: (path: string) => void;
  onResolveConflict?: (strategy: "ours" | "theirs" | "mark-resolved") => void;
  headerExtra?: ReactNode;
}) {
  const toast = useToast();
  const [wordWrap, setWordWrap] = useState(true);
  const [activeHunk, setActiveHunk] = useState(0);
  const [expandedHunks, setExpandedHunks] = useState<Record<number, boolean>>({});

  const parsed = useMemo(() => (diff?.raw ? parseUnifiedDiff(diff.raw) : undefined), [diff?.raw]);
  const effectiveMode: DiffViewMode = compact || narrow ? "unified" : viewMode;

  const hunkCount = parsed?.hunks.length ?? 0;
  const clampedActiveHunk = hunkCount > 0 ? Math.min(activeHunk, hunkCount - 1) : 0;

  const scopeBadge =
    scope === "staged"
      ? { label: "已暂存", tone: "success" as const }
      : scope === "unstaged"
        ? { label: "未暂存", tone: "warning" as const }
        : scope === "untracked"
          ? { label: "未跟踪", tone: undefined }
          : scope === "conflicted"
            ? { label: "冲突", tone: "danger" as const }
            : undefined;

  const pathParts = diff ? splitFilePath(diff.path) : undefined;
  const addHighlight = `${colors.statusSuccess}33`;
  const delHighlight = `${colors.statusDanger}33`;

  const triggerHunk = (hunkIndex: number, mode: "stage" | "unstage" | "revert" | "revert-staged") => {
    if (!parsed || !onApplyHunk) return;
    const patch = buildHunkPatch(parsed, hunkIndex);
    if (!patch) {
      toast.error("无法为当前代码块生成补丁");
      return;
    }
    onApplyHunk(patch, mode);
  };

  return (
    <View style={[local.container, { backgroundColor: colors.surface0 }]}>
      {/* Diff Header Toolbar */}
      <View style={[local.toolbar, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        <View style={[uiStyles.inline, local.fileTitleWrap]}>
          <Icon name="FileDiff" size={14} color={colors.accent} />
          {pathParts ? (
            <View style={local.pathStack}>
              <View style={uiStyles.inline}>
                <Text numberOfLines={1} style={[uiStyles.mono, local.fileName, { color: colors.foreground }]}>
                  {pathParts.name}
                </Text>
                {scopeBadge ? <Badge colors={colors} tone={scopeBadge.tone}>{scopeBadge.label}</Badge> : null}
                {diff && !diff.binary ? (
                  <View style={uiStyles.inline}>
                    <Text style={[uiStyles.mono, uiStyles.tabular, { fontSize: 11, color: colors.statusSuccess, fontWeight: "700" }]}>
                      +{diff.additions}
                    </Text>
                    <Text style={[uiStyles.mono, uiStyles.tabular, { fontSize: 11, color: colors.statusDanger, fontWeight: "700" }]}>
                      −{diff.deletions}
                    </Text>
                  </View>
                ) : null}
              </View>
              {pathParts.dir ? (
                <Text numberOfLines={1} style={[uiStyles.mono, { fontSize: 11, color: colors.foregroundMuted }]}>
                  {pathParts.dir}
                </Text>
              ) : null}
            </View>
          ) : (
            <Text style={[uiStyles.label, { color: colors.foregroundMuted }]}>差异审阅</Text>
          )}
        </View>

        <View style={uiStyles.actions}>
          {headerExtra}
          {!compact && !narrow ? (
            <View style={[local.segmented, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
              <Button
                colors={colors}
                small
                icon="Columns2"
                label="分栏"
                active={effectiveMode === "split"}
                onPress={() => onChangeViewMode("split")}
              />
              <Button
                colors={colors}
                small
                icon="AlignLeft"
                label="统一"
                active={effectiveMode === "unified"}
                onPress={() => onChangeViewMode("unified")}
              />
            </View>
          ) : null}

          <Button
            colors={colors}
            small
            icon="Space"
            label="忽略空白"
            active={ignoreWhitespace}
            onPress={onToggleIgnoreWhitespace}
          />
          <Button
            colors={colors}
            small
            icon="WrapText"
            iconOnly
            label="切换自动换行"
            active={wordWrap}
            onPress={() => setWordWrap((w) => !w)}
          />

          {hunkCount > 1 ? (
            <View style={uiStyles.inline}>
              <Button
                colors={colors}
                small
                icon="ChevronUp"
                iconOnly
                label="上一处变更"
                disabled={clampedActiveHunk <= 0}
                onPress={() => setActiveHunk((i) => Math.max(0, i - 1))}
              />
              <Text style={[uiStyles.mono, uiStyles.tabular, { fontSize: 11, color: colors.foregroundMuted }]}>
                {clampedActiveHunk + 1}/{hunkCount}
              </Text>
              <Button
                colors={colors}
                small
                icon="ChevronDown"
                iconOnly
                label="下一处变更"
                disabled={clampedActiveHunk >= hunkCount - 1}
                onPress={() => setActiveHunk((i) => Math.min(hunkCount - 1, i + 1))}
              />
            </View>
          ) : null}

          {diff?.raw ? (
            <Button
              colors={colors}
              small
              icon="Copy"
              iconOnly
              label="复制差异补丁"
              onPress={() => {
                void copyText(diff.raw).then(
                  () => toast.show("已复制差异内容", { variant: "success" }),
                  () => toast.error("复制失败"),
                );
              }}
            />
          ) : null}

          {diff && onFilterFileHistory ? (
            <Button
              colors={colors}
              small
              icon="History"
              iconOnly
              label="在提交图中查看此文件历史"
              onPress={() => onFilterFileHistory(diff.path)}
            />
          ) : null}

          {diff && onOpenFile ? (
            <Button
              colors={colors}
              small
              icon="FileCode"
              label={narrow ? "" : "打开"}
              iconOnly={narrow}
              onPress={() => onOpenFile(diff.path)}
            />
          ) : null}

          {(scope === "unstaged" || scope === "untracked") && onStageFile ? (
            <Button colors={colors} small primary icon="Plus" label="暂存" disabled={busy} onPress={onStageFile} />
          ) : null}
          {scope === "staged" && onUnstageFile ? (
            <Button colors={colors} small icon="Minus" label="取消暂存" disabled={busy} onPress={onUnstageFile} />
          ) : null}
          {(scope === "unstaged" || scope === "untracked") && onDiscardFile ? (
            <Button colors={colors} small danger icon="RotateCcw" label="回退" disabled={busy} onPress={onDiscardFile} />
          ) : null}
        </View>
      </View>

      {/* Conflict Resolution Strip */}
      {scope === "conflicted" && onResolveConflict ? (
        <View style={[local.conflictBar, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
          <View style={[uiStyles.tint, { backgroundColor: colors.statusDanger, opacity: 0.1 }]} pointerEvents="none" />
          <Icon name="TriangleAlert" size={14} color={colors.statusDanger} />
          <Text style={[uiStyles.label, { color: colors.statusDanger, fontWeight: "700", flex: 1 }]}>
            该文件存在合并冲突，可快速采用一侧或手动编辑后标记解决
          </Text>
          <View style={uiStyles.actions}>
            <Button colors={colors} small label="采用当前 (Ours)" disabled={busy} onPress={() => onResolveConflict("ours")} />
            <Button colors={colors} small label="采用传入 (Theirs)" disabled={busy} onPress={() => onResolveConflict("theirs")} />
            <Button colors={colors} small primary label="标记已解决" disabled={busy} onPress={() => onResolveConflict("mark-resolved")} />
          </View>
        </View>
      ) : null}

      {/* Body */}
      {loading && !diff ? (
        <View style={local.center}>
          <Loading />
        </View>
      ) : error ? (
        <View style={local.pad}>
          <Notice colors={colors} tone="danger" title="加载差异失败">{error}</Notice>
        </View>
      ) : !diff ? (
        <View style={local.center}>
          <Icon name="FileDiff" size={26} color={colors.foregroundMuted} />
          <Caption colors={colors}>在左侧选择变更文件，或在下方提交图选择提交以审阅差异。</Caption>
        </View>
      ) : diff.binary || !parsed || parsed.hunks.length === 0 ? (
        <View style={local.center}>
          <Icon name={diff.binary ? "FileArchive" : "Check"} size={24} color={colors.foregroundMuted} />
          <Caption colors={colors}>{diff.emptyReason ?? "无文本差异可展示。"}</Caption>
        </View>
      ) : (
        <ScrollView style={uiStyles.region} contentContainerStyle={local.diffBody} nestedScrollEnabled>
          {diff.truncated ? (
            <View style={local.truncWrap}>
              <Notice colors={colors} tone="warning" title="差异过大，已截断展示">
                仅显示前 1 MB 差异内容，建议在文件编辑器中查看完整文件。
              </Notice>
            </View>
          ) : null}

          {parsed.hunks.map((hunk) => {
            const isExpanded = !!expandedHunks[hunk.index];
            const canApplyHunk = Boolean(onApplyHunk && (scope === "unstaged" || scope === "staged"));
            return (
              <View key={hunk.index} style={[local.hunkCard, { borderColor: colors.border }]}>
                <HunkHeaderBar
                  colors={colors}
                  hunk={hunk}
                  active={hunk.index === clampedActiveHunk}
                  scope={scope}
                  busy={busy}
                  onStageHunk={canApplyHunk && scope === "unstaged" ? () => triggerHunk(hunk.index, "stage") : undefined}
                  onRevertHunk={
                    canApplyHunk && (scope === "unstaged" || scope === "staged")
                      ? () => triggerHunk(hunk.index, scope === "staged" ? "revert-staged" : "revert")
                      : undefined
                  }
                  onUnstageHunk={canApplyHunk && scope === "staged" ? () => triggerHunk(hunk.index, "unstage") : undefined}
                />

                {effectiveMode === "split" ? (
                  <SplitHunkBody
                    colors={colors}
                    hunk={hunk}
                    wrap={wordWrap}
                    expanded={isExpanded}
                    onExpand={() => setExpandedHunks((prev) => ({ ...prev, [hunk.index]: true }))}
                    addHighlight={addHighlight}
                    delHighlight={delHighlight}
                  />
                ) : (
                  <UnifiedHunkBody
                    colors={colors}
                    hunk={hunk}
                    wrap={wordWrap}
                    expanded={isExpanded}
                    onExpand={() => setExpandedHunks((prev) => ({ ...prev, [hunk.index]: true }))}
                  />
                )}
              </View>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
});

const SplitHunkBody = memo(function SplitHunkBody({
  colors,
  hunk,
  wrap,
  expanded,
  onExpand,
  addHighlight,
  delHighlight,
}: {
  colors: Colors;
  hunk: ParsedDiffHunk;
  wrap: boolean;
  expanded: boolean;
  onExpand(): void;
  addHighlight: string;
  delHighlight: string;
}) {
  const rows = useMemo(() => buildSideBySideRows(hunk), [hunk]);
  const visible = expanded ? rows : rows.slice(0, MAX_LINES_PER_HUNK_INITIAL);
  const hiddenCount = rows.length - visible.length;

  return (
    <View style={local.splitTable}>
      {visible.map((row, idx) => {
        const leftRem = row.left?.kind === "remove";
        const rightAdd = row.right?.kind === "add";
        return (
          <View key={idx} style={local.splitRow}>
            {/* Left Side (Old) */}
            <View style={[local.splitHalf, { borderRightColor: colors.border }]}>
              {leftRem ? (
                <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, { backgroundColor: colors.statusDanger, opacity: 0.11 }]} />
              ) : !row.left ? (
                <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, { backgroundColor: colors.surface1, opacity: 0.65 }]} />
              ) : null}
              <Text accessible={false} style={[local.gutter, uiStyles.tabular, { color: colors.foregroundMuted, borderRightColor: colors.border }]}>
                {row.left?.lineNumber ?? ""}
              </Text>
              <Text accessible={false} style={[local.sign, { color: leftRem ? colors.statusDanger : colors.foregroundMuted }]}>
                {leftRem ? "−" : " "}
              </Text>
              <View style={local.codeCell}>
                {row.left ? (
                  <WordHighlightedText
                    segments={row.left.segments}
                    fallback={row.left.content}
                    highlightColor={delHighlight}
                    textColor={colors.foreground}
                    wrap={wrap}
                  />
                ) : (
                  <Text style={local.codeText}> </Text>
                )}
              </View>
            </View>

            {/* Right Side (New) */}
            <View style={local.splitHalf}>
              {rightAdd ? (
                <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, { backgroundColor: colors.statusSuccess, opacity: 0.11 }]} />
              ) : !row.right ? (
                <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, { backgroundColor: colors.surface1, opacity: 0.65 }]} />
              ) : null}
              <Text accessible={false} style={[local.gutter, uiStyles.tabular, { color: colors.foregroundMuted, borderRightColor: colors.border }]}>
                {row.right?.lineNumber ?? ""}
              </Text>
              <Text accessible={false} style={[local.sign, { color: rightAdd ? colors.statusSuccess : colors.foregroundMuted }]}>
                {rightAdd ? "+" : " "}
              </Text>
              <View style={local.codeCell}>
                {row.right ? (
                  <WordHighlightedText
                    segments={row.right.segments}
                    fallback={row.right.content}
                    highlightColor={addHighlight}
                    textColor={colors.foreground}
                    wrap={wrap}
                  />
                ) : (
                  <Text style={local.codeText}> </Text>
                )}
              </View>
            </View>
          </View>
        );
      })}
      {hiddenCount > 0 ? (
        <View style={[local.expandRow, { borderTopColor: colors.border, backgroundColor: colors.surface1 }]}>
          <Button colors={colors} small label={`展开剩余 ${hiddenCount} 行`} onPress={onExpand} />
        </View>
      ) : null}
    </View>
  );
});

const UnifiedHunkBody = memo(function UnifiedHunkBody({
  colors,
  hunk,
  wrap,
  expanded,
  onExpand,
}: {
  colors: Colors;
  hunk: ParsedDiffHunk;
  wrap: boolean;
  expanded: boolean;
  onExpand(): void;
}) {
  const visible = expanded ? hunk.lines : hunk.lines.slice(0, MAX_LINES_PER_HUNK_INITIAL);
  const hiddenCount = hunk.lines.length - visible.length;

  const content = (
    <View style={{ minWidth: "100%" }}>
      {visible.map((line, idx) => {
        const isAdd = line.kind === "add";
        const isRem = line.kind === "remove";
        const tone = isAdd ? colors.statusSuccess : isRem ? colors.statusDanger : undefined;
        return (
          <View key={idx} style={local.uniRow}>
            {tone ? (
              <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, { backgroundColor: tone, opacity: 0.11 }]} />
            ) : null}
            <Text accessible={false} style={[local.gutter, uiStyles.tabular, { color: colors.foregroundMuted }]}>
              {line.oldLine ?? ""}
            </Text>
            <Text accessible={false} style={[local.gutter, uiStyles.tabular, { color: colors.foregroundMuted, borderRightColor: colors.border }]}>
              {line.newLine ?? ""}
            </Text>
            <Text accessible={false} style={[local.sign, { color: tone ?? colors.foregroundMuted, fontWeight: tone ? "700" : "400" }]}>
              {isAdd ? "+" : isRem ? "−" : " "}
            </Text>
            <Text
              selectable
              style={[
                local.codeText,
                { color: line.kind === "no-newline" ? colors.foregroundMuted : colors.foreground },
                wrap ? local.wrapCell : local.nowrapCell,
              ]}
            >
              {line.content || " "}
            </Text>
          </View>
        );
      })}
      {hiddenCount > 0 ? (
        <View style={[local.expandRow, { borderTopColor: colors.border, backgroundColor: colors.surface1 }]}>
          <Button colors={colors} small label={`展开剩余 ${hiddenCount} 行`} onPress={onExpand} />
        </View>
      ) : null}
    </View>
  );

  if (wrap) return content;
  return (
    <ScrollView horizontal nestedScrollEnabled>
      {content}
    </ScrollView>
  );
});

const local = StyleSheet.create({
  container: { flex: 1, minHeight: 0, minWidth: 0 },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
    flexShrink: 0,
  },
  fileTitleWrap: { flex: 1, minWidth: 140 },
  pathStack: { flex: 1, minWidth: 0, gap: 1 },
  fileName: { fontWeight: "700", fontSize: 12.5 },
  segmented: { flexDirection: "row", borderRadius: 6, borderWidth: 1, padding: 2, gap: 2 },
  conflictBar: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderBottomWidth: 1,
    overflow: "hidden",
  },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 8 },
  pad: { padding: 12 },
  diffBody: { padding: 10, gap: 10 },
  truncWrap: { marginBottom: 4 },
  hunkCard: { borderWidth: 1, borderRadius: 6, overflow: "hidden" },
  hunkHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderBottomWidth: 1,
    overflow: "hidden",
  },
  hunkText: { fontSize: 11.5, flex: 1, minWidth: 120 },
  splitTable: { width: "100%" },
  splitRow: { flexDirection: "row", minHeight: 20 },
  splitHalf: { flex: 1, minWidth: 0, flexDirection: "row", borderRightWidth: 1 },
  uniRow: { flexDirection: "row", minHeight: 20 },
  gutter: {
    width: 40,
    paddingRight: 6,
    textAlign: "right",
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    fontSize: 11,
    lineHeight: 20,
    borderRightWidth: 1,
    borderRightColor: "transparent",
    flexShrink: 0,
  },
  sign: {
    width: 16,
    textAlign: "center",
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    fontSize: 12,
    lineHeight: 20,
    flexShrink: 0,
  },
  codeCell: { flex: 1, minWidth: 0, paddingRight: 8 },
  codeText: {
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    fontSize: 12,
    lineHeight: 20,
  },
  wrapCell: { flex: 1, minWidth: 0, ...webWrap },
  nowrapCell: { flexShrink: 0, paddingRight: 16 },
  expandRow: { padding: 8, alignItems: "center", borderTopWidth: 1 },
});
