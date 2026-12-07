import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type TextInput as NativeTextInput } from "react-native";
import { useComposers, useSettings, type PluginButtonContentProps } from "@getpaseo/plugin/client";
import { copyText, Icon, Markdown, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { MAX_NOTE_LENGTH } from "../shared/contracts";
import { preferences as preferencesDef, preferencesSchema, type Preferences } from "../shared/settings";
import { continueListOnEnter, formatMarkdown, indentLines, toggleTaskMarker, type Format, type Selection, type TaskMarker } from "./markdown";
import type { SessionNote } from "./note";
import { previewMarkdown, type PreviewPart } from "./preview";
import { formatRelativeTime } from "./time";

type Colors = PluginButtonContentProps["theme"]["colors"];
type ViewMode = "edit" | "split" | "preview";

const editorSizes = {
  small: { fontSize: 12.5, lineHeight: 19 },
  standard: { fontSize: 14, lineHeight: 22 },
  large: { fontSize: 16.5, lineHeight: 26 },
} satisfies Record<Preferences["editorSize"], { fontSize: number; lineHeight: number }>;

const toolbarGroups: readonly (readonly { format: Format; icon: string; label: string }[])[] = [
  [
    { format: "bold", icon: "Bold", label: "加粗 (⌘B)" },
    { format: "italic", icon: "Italic", label: "斜体 (⌘I)" },
    { format: "strike", icon: "Strikethrough", label: "删除线 (⌘⇧X)" },
    { format: "code", icon: "Code", label: "行内代码 (⌘E)" },
  ],
  [
    { format: "heading", icon: "Heading", label: "标题" },
    { format: "quote", icon: "Quote", label: "引用" },
    { format: "codeblock", icon: "SquareCode", label: "代码块" },
    { format: "link", icon: "Link", label: "链接" },
  ],
  [
    { format: "bullet", icon: "List", label: "无序列表" },
    { format: "ordered", icon: "ListOrdered", label: "有序列表" },
    { format: "checklist", icon: "ListTodo", label: "待办列表" },
    { format: "toggle-task", icon: "SquareCheck", label: "切换勾选状态" },
  ],
];

const styles = StyleSheet.create({
  panel: { maxWidth: "100%", gap: 8 },
  header: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32 },
  headerTitle: { fontSize: 14, lineHeight: 20, fontWeight: "600", flexShrink: 1 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 2 },
  modeTrack: { flexDirection: "row", alignItems: "center", padding: 2, borderRadius: 7, gap: 2 },
  modeTab: { alignItems: "center", justifyContent: "center", paddingHorizontal: 9, borderRadius: 5 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  button: { alignItems: "center", justifyContent: "center", minHeight: 30, paddingHorizontal: 8, borderRadius: 6 },
  pillButton: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 28, paddingHorizontal: 9, borderRadius: 6, borderWidth: 1 },
  label: { fontSize: 13, lineHeight: 18 },
  hint: { fontSize: 12, lineHeight: 16 },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 7,
    borderWidth: 1,
  },
  bannerLead: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 },
  body: { borderWidth: 1, borderRadius: 8, overflow: "hidden" },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    paddingHorizontal: 5,
    paddingVertical: 3,
    gap: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  toolbarDivider: { width: 1, height: 16, marginHorizontal: 3 },
  workspace: { flex: 1, minHeight: 0, flexDirection: "row" },
  pane: { flex: 1, minWidth: 0, minHeight: 0 },
  splitDivider: { borderLeftWidth: StyleSheet.hairlineWidth },
  viewport: { flex: 1, minHeight: 0 },
  editor: { paddingHorizontal: 12, paddingVertical: 10, textAlignVertical: "top" },
  preview: { paddingHorizontal: 12, paddingVertical: 10, gap: 6 },
  emptyPreview: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 28, gap: 8 },
  list: { gap: 4 },
  item: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  itemBody: { flex: 1, minWidth: 0, gap: 4 },
  itemChecked: { opacity: 0.56 },
  bullet: { minWidth: 20, textAlign: "center", fontSize: 13, lineHeight: 22, paddingTop: 1 },
  checkboxButton: { width: 24, minHeight: 24, alignItems: "center", justifyContent: "center", paddingTop: 1 },
  checkbox: { width: 16, height: 16, alignItems: "center", justifyContent: "center", borderWidth: 1.5, borderRadius: 4 },
  quote: { borderLeftWidth: 2.5, paddingLeft: 10, gap: 4 },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerStatus: { flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 2, paddingHorizontal: 4, borderRadius: 4, flexShrink: 1 },
  footerMeta: { flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 0 },
  conflictBox: { borderWidth: 1, borderRadius: 7, padding: 10, maxHeight: 170 },
  conflictHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 },
});

interface WebKeyEventLike {
  nativeEvent?: {
    key?: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    isComposing?: boolean;
  };
  preventDefault?: () => void;
}

function Preview({ parts, colors, toggle }: { parts: PreviewPart[]; colors: Colors; toggle(marker: TaskMarker): void }) {
  return parts.map((part, index) => {
    if (part.kind === "text") {
      return <Text key={index} selectable style={[styles.label, { color: colors.foreground }]}>{part.markdown}</Text>;
    }
    if (part.kind === "markdown") return <Markdown key={index}>{part.markdown}</Markdown>;
    if (part.kind === "quote") {
      return (
        <View key={index} style={[styles.quote, { borderLeftColor: colors.border }]}>
          <Preview parts={part.content} colors={colors} toggle={toggle} />
        </View>
      );
    }
    return (
      <View key={index} style={styles.list}>
        {part.items.map(({ bullet, task, content }, item) => (
          <View key={item} style={styles.item}>
            {task ? (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityLabel={task.label}
                accessibilityState={{ checked: task.checked }}
                aria-checked={task.checked}
                onPress={() => toggle(task)}
                hitSlop={4}
                style={styles.checkboxButton}
              >
                <View
                  style={[
                    styles.checkbox,
                    {
                      borderColor: task.checked ? colors.accent : colors.foregroundMuted,
                      backgroundColor: task.checked ? colors.accent : undefined,
                    },
                  ]}
                >
                  {task.checked && <Icon name="Check" size={11} color={colors.accentForeground} />}
                </View>
              </Pressable>
            ) : (
              <Text accessibilityElementsHidden importantForAccessibility="no" style={[styles.bullet, { color: colors.foregroundMuted }]}>
                {bullet}
              </Text>
            )}
            <View style={[styles.itemBody, task?.checked && styles.itemChecked]}>
              <Preview parts={content} colors={colors} toggle={toggle} />
            </View>
          </View>
        ))}
      </View>
    );
  });
}

function useSafeSettings(): Preferences | undefined {
  const state = useSettings(preferencesDef);
  if (state?.status === "ready") {
    return preferencesSchema.parse(state.values);
  }
  return undefined;
}

function useSafeAgentComposer(agentId?: string) {
  const composers = useComposers(agentId ? { agentId } : { focused: true });
  return agentId ? composers[0] ?? null : null;
}

export interface NotesPanelProps extends Pick<PluginButtonContentProps, "theme" | "layout"> {
  note: SessionNote;
  loadPreferences(): Promise<Preferences>;
  agentId?: string;
  allowSplit?: boolean;
  close?(): void;
  onPopOut?(): void;
  bodyHeight?: number;
  title?: string;
  placeholder?: string;
}

export function NotesPanel({
  note,
  loadPreferences,
  agentId,
  allowSplit = false,
  theme,
  layout,
  close,
  onPopOut,
  bodyHeight,
  title,
  placeholder,
}: NotesPanelProps) {
  const { status, markdown, conflict, timestamps, todoTotal, todoDone, canUndo, canRedo } = useSyncExternalStore(note.subscribe, note.get, note.get);
  const { colors } = theme;
  const toast = useToast();
  const livePreferences = useSafeSettings();
  const agentComposer = useSafeAgentComposer(agentId);
  const [fallbackPreferences, setFallbackPreferences] = useState<Preferences>();
  const preferences = livePreferences ?? fallbackPreferences;
  const [selectedMode, setSelectedMode] = useState<ViewMode>();
  const [statusOpen, setStatusOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [copiedJustNow, setCopiedJustNow] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState("");
  const [requested, setRequested] = useState<{ selection: Selection; focus: boolean }>();
  const input = useRef<NativeTextInput>(null);
  const selection = useRef<Selection | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (livePreferences) return;
    let active = true;
    void loadPreferences().then((value) => { if (active) setFallbackPreferences(value); });
    return () => { active = false; };
  }, [loadPreferences, livePreferences]);

  useEffect(() => note.mount(), [note]);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  useEffect(() => {
    if (!markdown.trim() && confirmClear) setConfirmClear(false);
  }, [markdown, confirmClear]);

  const rawMode: ViewMode | undefined = selectedMode ?? preferences?.defaultView;
  const mode: ViewMode | undefined = rawMode === "split" && !allowSplit ? "edit" : rawMode;
  const showPreview = mode === "preview" || mode === "split";
  const showEditor = mode === "edit" || mode === "split";

  const preview = useMemo(
    () => (showPreview && markdown.trim() ? previewMarkdown(markdown) : []),
    [showPreview, markdown],
  );

  useLayoutEffect(() => {
    if (!requested) return;
    if (requested.focus) input.current?.focus();
    setRequested(undefined);
  }, [requested]);

  function applyEdit(nextMarkdown: string, nextSelection: Selection, focus = true, selectionBefore?: Selection | null) {
    const before = selectionBefore !== undefined ? selectionBefore : selection.current;
    selection.current = nextSelection;
    note.edit(nextMarkdown, { selectionBefore: before, selectionAfter: nextSelection, coalesce: false });
    setRequested({ selection: nextSelection, focus });
  }

  function handleUndo() {
    const result = note.undo(selection.current);
    if (!result) return;
    if (result.selection) {
      selection.current = result.selection;
      if (showEditor) setRequested({ selection: result.selection, focus: true });
    }
  }

  function handleRedo() {
    const result = note.redo(selection.current);
    if (!result) return;
    if (result.selection) {
      selection.current = result.selection;
      if (showEditor) setRequested({ selection: result.selection, focus: true });
    }
  }

  function format(kind: Format) {
    const current = note.get().markdown;
    const range = selection.current ?? { start: current.length, end: current.length };
    const next = formatMarkdown(current, range, kind);
    if (next.markdown === current) return;
    applyEdit(next.markdown, next.selection, true, range);
  }

  function handleKeyPress(event: WebKeyEventLike) {
    const native = event.nativeEvent;
    if (!native || native.isComposing || native.key === "Process") return;
    const key = native.key ?? "";
    const mod = Boolean(native.metaKey || native.ctrlKey);
    const shift = Boolean(native.shiftKey);
    const alt = Boolean(native.altKey);

    if (mod && !alt) {
      const lower = key.toLowerCase();
      if (lower === "z" && !shift) {
        event.preventDefault?.();
        handleUndo();
        return;
      }
      if (lower === "z" && shift) {
        event.preventDefault?.();
        handleRedo();
        return;
      }
      if (lower === "y" && !shift && Boolean(native.ctrlKey) && !native.metaKey) {
        event.preventDefault?.();
        handleRedo();
        return;
      }
      if (lower === "b" && !shift) {
        event.preventDefault?.();
        format("bold");
        return;
      }
      if (lower === "i" && !shift) {
        event.preventDefault?.();
        format("italic");
        return;
      }
      if (lower === "e" && !shift) {
        event.preventDefault?.();
        format("code");
        return;
      }
      if (lower === "x" && shift) {
        event.preventDefault?.();
        format("strike");
        return;
      }
      if (lower === "s" && !shift) {
        event.preventDefault?.();
        void note.flush();
        return;
      }
    }

    if (!mod && !alt && key === "Tab") {
      event.preventDefault?.();
      const current = note.get().markdown;
      const range = selection.current ?? { start: current.length, end: current.length };
      const next = indentLines(current, range, shift);
      if (next.markdown !== current) applyEdit(next.markdown, next.selection, true, range);
      return;
    }

    if (!mod && !alt && !shift && key === "Enter" && preferences?.autoContinueList) {
      const current = note.get().markdown;
      const range = selection.current ?? { start: current.length, end: current.length };
      const continued = continueListOnEnter(current, range);
      if (continued) {
        event.preventDefault?.();
        applyEdit(continued.markdown, continued.selection, true, range);
      }
    }
  }

  function selectMode(next: ViewMode) {
    if (mode === next) return;
    if ((next === "edit" || next === "split") && selection.current) {
      setRequested({ selection: selection.current, focus: false });
    }
    setSelectedMode(next);
  }

  async function copy(text: string, label: string, inlineToast = false) {
    try {
      await copyText(text);
      if (inlineToast) {
        setCopiedJustNow(true);
        clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopiedJustNow(false), 1600);
        toast?.show?.(`已复制${label}`, { variant: "success" });
      } else {
        setCopyFeedback(`已复制${label}`);
      }
    } catch {
      if (inlineToast) toast?.error?.("复制失败，请重试");
      else setCopyFeedback("复制失败，请重试");
    }
  }

  async function insertIntoComposer() {
    if (!agentComposer) return;
    const range = selection.current;
    const selectedText = range && range.end > range.start ? markdown.slice(range.start, range.end) : "";
    const textToInsert = selectedText.trim() ? selectedText : markdown.trim();
    if (!textToInsert) return;
    try {
      agentComposer.insertText(textToInsert);
      await agentComposer.focus();
      toast?.show?.(selectedText.trim() ? "已插入选中笔记到输入框" : "已插入笔记到输入框", { variant: "success" });
      close?.();
    } catch {
      await copy(textToInsert, "笔记内容（已回退到剪贴板）", true);
    }
  }

  function confirmAndClear() {
    setConfirmClear(false);
    const before = selection.current;
    selection.current = { start: 0, end: 0 };
    note.edit("", { selectionBefore: before, selectionAfter: { start: 0, end: 0 }, coalesce: false });
    void note.flush();
    toast?.show?.("已清空笔记，可按 ⌘Z 或点击撤销恢复", { variant: "info" });
  }

  const iconButton = (label: string, icon: string, onPress: () => void, key?: string, tint?: string, disabled = false) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        {
          minWidth: layout.compact ? 36 : 28,
          minHeight: layout.compact ? 34 : 28,
          paddingHorizontal: 0,
          opacity: disabled ? 0.35 : 1,
          backgroundColor: pressed && !disabled ? colors.surface2 : undefined,
        },
      ]}
    >
      <Icon name={icon} size={15} color={tint ?? colors.foregroundMuted} />
    </Pressable>
  );

  const actionButton = (label: string, onPress: () => void, tone: "accent" | "danger" | "muted" = "accent") => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.pillButton,
        {
          borderColor: tone === "danger" ? colors.statusDanger : tone === "accent" ? colors.accent : colors.border,
          backgroundColor: pressed ? colors.surface2 : colors.surface0,
        },
      ]}
    >
      <Text
        style={[
          styles.hint,
          {
            fontWeight: "600",
            color: tone === "danger" ? colors.statusDanger : tone === "accent" ? colors.accent : colors.foreground,
          },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );

  const blocked = status === "loading" || status === "load-error";
  const hasText = Boolean(markdown.trim());
  const nearLimit = markdown.length >= Math.floor(MAX_NOTE_LENGTH * 0.85);
  const overLimit = markdown.length > MAX_NOTE_LENGTH;

  const statuses: Record<typeof status, readonly [icon: string, text: string, shortText: string, color: string]> = {
    loading: ["LoaderCircle", "读取中…", "读取中…", colors.foregroundMuted],
    "load-error": ["CircleAlert", "读取失败", "读取失败", colors.statusDanger],
    ready: ["Check", "没有待保存的更改", "已保存", colors.foregroundMuted],
    pending: ["Clock", "待保存", "待保存", colors.foregroundMuted],
    saving: ["LoaderCircle", "保存中…", "保存中…", colors.foregroundMuted],
    "save-error": ["CircleAlert", "保存失败，草稿已保留", "保存失败", colors.statusDanger],
    "too-long": ["TriangleAlert", `上限 ${MAX_NOTE_LENGTH.toLocaleString("zh-CN")} 字符，草稿未保存`, "超出上限", colors.statusWarning],
    conflict: ["TriangleAlert", "宿主有新版本，草稿已保留", "版本冲突", colors.statusWarning],
  };
  const [statusIcon, statusText, statusShort, statusColor] = statuses[status];

  const availableModes: readonly { key: ViewMode; label: string }[] = allowSplit
    ? [
        { key: "edit", label: "编辑" },
        { key: "split", label: "分栏" },
        { key: "preview", label: "预览" },
      ]
    : [
        { key: "edit", label: "编辑" },
        { key: "preview", label: "预览" },
      ];

  const embedded = !close;
  const heading = title ?? (!embedded && !layout.compact ? "会话笔记" : undefined);
  const fontFamily = preferences?.editorFont === "mono"
    ? Platform.select({ ios: "Menlo", default: "monospace" })
    : undefined;
  const relativeUpdated = formatRelativeTime(timestamps?.updatedAt);

  const showIssueBanner =
    status === "load-error" ||
    status === "save-error" ||
    status === "too-long" ||
    Boolean(conflict && status !== "saving");

  const bannerBorder =
    status === "load-error" || status === "save-error" ? colors.statusDanger : colors.statusWarning;

  return (
    <View
      testID="zeonest-conversation-notes"
      style={[
        styles.panel,
        {
          width: embedded || layout.compact ? undefined : 420,
          maxHeight: embedded || layout.compact ? undefined : 440,
          paddingHorizontal: embedded ? undefined : layout.compact ? 16 : 12,
          paddingVertical: embedded ? undefined : 12,
          flex: embedded && bodyHeight === undefined ? 1 : !embedded ? 1 : undefined,
          minHeight: 0,
        },
      ]}
    >
      <View style={styles.header}>
        {heading && (
          <Text accessibilityRole="header" numberOfLines={1} style={[styles.headerTitle, { color: colors.foreground }]}>
            {heading}
          </Text>
        )}
        {!blocked && preferences && (
          <View
            accessibilityRole="tablist"
            accessibilityLabel="笔记模式"
            style={[styles.modeTrack, { backgroundColor: colors.surface1 }]}
          >
            {availableModes.map((item) => {
              const selected = mode === item.key;
              return (
                <Pressable
                  key={item.key}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                  accessibilityLabel={item.label}
                  aria-selected={selected}
                  onPress={() => selectMode(item.key)}
                  style={[
                    styles.modeTab,
                    {
                      minHeight: layout.compact ? 30 : 24,
                      backgroundColor: selected ? colors.surface2 : undefined,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.hint,
                      {
                        fontWeight: selected ? "600" : "400",
                        color: selected ? colors.foreground : colors.foregroundMuted,
                      },
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
        <View style={{ flex: 1 }} />
        <View style={styles.headerActions}>
          {!blocked && preferences && (
            <>
              {iconButton("撤销 (⌘Z)", "Undo2", handleUndo, "undo-note", undefined, !canUndo)}
              {iconButton("重做 (⌘⇧Z)", "Redo2", handleRedo, "redo-note", undefined, !canRedo)}
              {(hasText || (onPopOut && !layout.compact) || (!layout.compact && close)) && (
                <View style={[styles.toolbarDivider, { backgroundColor: colors.border }]} />
              )}
            </>
          )}
          {!blocked && hasText && agentComposer && iconButton(
            "插入笔记到当前对话框",
            "CornerDownLeft",
            () => { void insertIntoComposer(); },
            "insert-composer",
            colors.accent,
          )}
          {!blocked && hasText && iconButton(
            copiedJustNow ? "已复制笔记" : "复制笔记全文",
            copiedJustNow ? "Check" : "Copy",
            () => { void copy(markdown, "笔记", true); },
            "copy-note",
            copiedJustNow ? colors.statusSuccess : undefined,
          )}
          {!blocked && hasText && !confirmClear && iconButton(
            "清空笔记",
            "Trash2",
            () => setConfirmClear(true),
            "clear-note",
          )}
          {onPopOut && !layout.compact && iconButton("在侧栏打开会话笔记", "PanelRightOpen", onPopOut, "pop-out")}
          {!layout.compact && close && iconButton("关闭笔记", "X", close, "close")}
        </View>
      </View>

      {confirmClear && (
        <View
          testID="conversation-notes-clear-confirm"
          style={[styles.banner, { borderColor: colors.statusDanger, backgroundColor: colors.surface1 }]}
        >
          <View style={styles.bannerLead}>
            <Icon name="TriangleAlert" size={14} color={colors.statusDanger} />
            <Text style={[styles.hint, { color: colors.foreground }]}>确认清空当前笔记内容？</Text>
          </View>
          <View style={styles.row}>
            {actionButton("确认清空", confirmAndClear, "danger")}
            {actionButton("取消", () => setConfirmClear(false), "muted")}
          </View>
        </View>
      )}

      {showIssueBanner && (
        <View
          testID="conversation-notes-issue-banner"
          style={[styles.banner, { borderColor: bannerBorder, backgroundColor: colors.surface1 }]}
        >
          <View style={styles.bannerLead}>
            <Icon name={statusIcon} size={14} color={statusColor} />
            <Text accessibilityLiveRegion="polite" style={[styles.hint, { color: colors.foreground, flexShrink: 1 }]}>
              {statusText}
            </Text>
          </View>
          <View style={styles.row}>
            {conflict && status !== "saving" ? (
              <>
                {actionButton("对比处理", () => { setCopyFeedback(""); setStatusOpen(true); }, "accent")}
                {actionButton("放弃草稿", note.keepServer, "muted")}
                {!overLimit && actionButton("覆盖宿主版", () => { void note.useDraft(); }, "danger")}
              </>
            ) : status === "save-error" ? (
              <>
                {actionButton("重试保存", () => { void note.flush(); }, "accent")}
                {actionButton("复制草稿", () => { void copy(markdown, "草稿", true); }, "muted")}
              </>
            ) : status === "too-long" ? (
              actionButton("复制草稿", () => { void copy(markdown, "草稿", true); }, "muted")
            ) : status === "load-error" ? (
              actionButton("重新读取", () => { void note.loadAgain(); }, "accent")
            ) : null}
          </View>
        </View>
      )}

      {(embedded || status !== "load-error") && (
        <View
          testID="conversation-notes-body"
          style={[
            styles.body,
            {
              borderColor: colors.border,
              backgroundColor: colors.surface0,
              height: embedded ? bodyHeight : layout.compact ? 280 : 330,
              flex: embedded && bodyHeight === undefined ? 1 : undefined,
              flexShrink: embedded ? undefined : 1,
              minHeight: embedded ? 0 : 160,
            },
          ]}
        >
          {blocked || !preferences ? (
            <View style={styles.emptyPreview}>
              <Text accessibilityLiveRegion="polite" style={[styles.hint, { color: colors.foregroundMuted }]}>
                {status === "load-error" ? "笔记读取失败" : "正在打开笔记…"}
              </Text>
            </View>
          ) : (
            <>
              {showEditor && preferences.showToolbar && (
                <View
                  accessibilityRole="toolbar"
                  accessibilityLabel="Markdown 格式"
                  style={[styles.toolbar, { borderBottomColor: colors.border, backgroundColor: colors.surface1 }]}
                >
                  {toolbarGroups.map((group, groupIndex) => (
                    <View key={groupIndex} style={{ flexDirection: "row", alignItems: "center", gap: 1, marginRight: layout.compact ? 4 : 0 }}>
                      {!layout.compact && groupIndex > 0 && <View style={[styles.toolbarDivider, { backgroundColor: colors.border }]} />}
                      {group.map(({ format: kind, icon, label }) => iconButton(label, icon, () => format(kind), kind))}
                    </View>
                  ))}
                </View>
              )}

              <View style={styles.workspace}>
                {showEditor && (
                  <View style={styles.pane}>
                    <TextInput
                      testID="conversation-notes-editor"
                      ref={input}
                      accessibilityLabel="笔记正文"
                      multiline
                      submitBehavior="newline"
                      autoCapitalize="none"
                      autoCorrect={false}
                      spellCheck={false}
                      value={markdown}
                      selection={requested?.selection}
                      onSelectionChange={({ nativeEvent }) => { selection.current = nativeEvent.selection; }}
                      onKeyPress={handleKeyPress as unknown as React.ComponentProps<typeof TextInput>["onKeyPress"]}
                      onChangeText={(nextText) => note.edit(nextText, { selectionBefore: selection.current, coalesce: true })}
                      placeholder={placeholder ?? "写 Markdown 笔记… 支持列表自动续行、待办清单与快捷格式"}
                      placeholderTextColor={colors.foregroundMuted}
                      style={[
                        styles.viewport,
                        styles.editor,
                        editorSizes[preferences.editorSize],
                        { color: colors.foreground, fontFamily },
                      ]}
                    />
                  </View>
                )}

                {showPreview && (
                  <View style={[styles.pane, showEditor && [styles.splitDivider, { borderLeftColor: colors.border }]]}>
                    <ScrollView
                      testID="conversation-notes-preview"
                      nestedScrollEnabled
                      style={styles.viewport}
                      contentContainerStyle={preview.length ? styles.preview : styles.emptyPreview}
                    >
                      {preview.length ? (
                        <Preview
                          parts={preview}
                          colors={colors}
                          toggle={(marker) => {
                            if (note.get().markdown === markdown) note.edit(toggleTaskMarker(markdown, marker), { coalesce: false });
                          }}
                        />
                      ) : (
                        <>
                          <Icon name="NotebookPen" size={20} color={colors.foregroundMuted} />
                          <Text style={[styles.hint, { color: colors.foregroundMuted }]}>还没有笔记内容</Text>
                          {!showEditor && actionButton("开始编辑", () => selectMode("edit"), "accent")}
                        </>
                      )}
                    </ScrollView>
                  </View>
                )}
              </View>

              <View style={[styles.footer, { borderTopColor: colors.border, backgroundColor: colors.surface1 }]}>
                <Pressable
                  testID="conversation-notes-status"
                  accessibilityRole="button"
                  accessibilityLabel={`笔记状态：${statusText}`}
                  accessibilityHint="查看状态详情和可用操作"
                  onPress={() => { setCopyFeedback(""); setStatusOpen(true); }}
                  style={({ pressed }) => [styles.footerStatus, { backgroundColor: pressed ? colors.surface2 : undefined }]}
                >
                  <Icon name={statusIcon} size={13} color={statusColor} />
                  <Text numberOfLines={1} style={[styles.hint, { color: statusColor }]}>
                    {status === "ready" && relativeUpdated ? `已保存 · ${relativeUpdated}` : statusShort}
                  </Text>
                </Pressable>
                <View style={styles.footerMeta}>
                  {todoTotal > 0 && (
                    <Text
                      style={[
                        styles.hint,
                        { color: todoDone === todoTotal ? colors.statusSuccess : colors.foregroundMuted },
                      ]}
                    >
                      待办 {todoDone}/{todoTotal}
                    </Text>
                  )}
                  <Text
                    style={[
                      styles.hint,
                      {
                        color: overLimit
                          ? colors.statusDanger
                          : nearLimit
                            ? colors.statusWarning
                            : colors.foregroundMuted,
                      },
                    ]}
                  >
                    {nearLimit
                      ? `${markdown.length.toLocaleString("zh-CN")} / ${MAX_NOTE_LENGTH.toLocaleString("zh-CN")}`
                      : `${markdown.length.toLocaleString("zh-CN")} 字`}
                  </Text>
                </View>
              </View>
            </>
          )}
        </View>
      )}

      <Modal title={conflict ? "解决版本冲突" : "笔记状态"} open={statusOpen} onOpenChange={setStatusOpen}>
        <Modal.Content>
          <View style={{ gap: 12 }}>
            <View style={styles.bannerLead}>
              <Icon name={statusIcon} size={16} color={statusColor} />
              <Text accessibilityLiveRegion="polite" style={[styles.label, { color: statusColor, fontWeight: "600" }]}>
                {statusText}
              </Text>
            </View>

            {conflict && status !== "saving" ? (
              <>
                <View style={{ gap: 6 }}>
                  <View style={styles.conflictHeader}>
                    <Text style={[styles.hint, { color: colors.foreground, fontWeight: "600" }]}>
                      我的草稿（{markdown.length.toLocaleString("zh-CN")} 字）
                    </Text>
                    {actionButton("复制草稿", () => { void copy(markdown, "草稿"); }, "muted")}
                  </View>
                  <ScrollView style={[styles.conflictBox, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
                    <Text selectable style={[styles.hint, { color: colors.foreground }]}>
                      {markdown || "（空）"}
                    </Text>
                  </ScrollView>
                </View>

                <View style={{ gap: 6 }}>
                  <View style={styles.conflictHeader}>
                    <Text style={[styles.hint, { color: colors.foreground, fontWeight: "600" }]}>
                      宿主最新版本（{conflict.markdown.length.toLocaleString("zh-CN")} 字）
                    </Text>
                    {actionButton("复制宿主版", () => { void copy(conflict.markdown, "宿主版"); }, "muted")}
                  </View>
                  <ScrollView style={[styles.conflictBox, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
                    <Text selectable style={[styles.hint, { color: colors.foreground }]}>
                      {conflict.markdown || "（空）"}
                    </Text>
                  </ScrollView>
                </View>

                <View style={styles.row}>
                  {actionButton("放弃草稿，读取宿主版", () => { note.keepServer(); setStatusOpen(false); }, "muted")}
                  {!overLimit && actionButton(
                    status === "save-error" ? "重试替换宿主版" : "用草稿替换宿主版",
                    () => { void note.useDraft(); },
                    "danger",
                  )}
                </View>
              </>
            ) : status === "save-error" || status === "too-long" ? (
              <View style={styles.row}>
                {status === "save-error" && actionButton("重试保存", () => { void note.flush(); }, "accent")}
                {actionButton("复制草稿", () => { void copy(markdown, "草稿"); }, "muted")}
              </View>
            ) : status === "load-error" ? (
              <View style={styles.row}>
                {actionButton("重新读取", () => { void note.loadAgain(); setStatusOpen(false); }, "accent")}
              </View>
            ) : (
              <Text style={[styles.hint, { color: colors.foregroundMuted }]}>
                自动保存已开启；关闭面板或切换会话时会立即保存待提交的更改。
              </Text>
            )}

            {copyFeedback ? (
              <Text accessibilityLiveRegion="polite" style={[styles.hint, { color: colors.statusSuccess }]}>
                {copyFeedback}
              </Text>
            ) : null}
          </View>
        </Modal.Content>
      </Modal>
    </View>
  );
}
