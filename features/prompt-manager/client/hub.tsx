import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View, type ScrollView as NativeScrollView, type TextInput as NativeTextInput } from "react-native";
import { useSettings, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import {
  MAX_PROMPT_NAME_LENGTH,
  MAX_PROMPT_TEMPLATE_LENGTH,
  type PlaceholderDefinition,
  type PlaceholderType,
  type PromptDraft,
  type PromptRecord,
} from "../shared/contracts";
import {
  defaultPromptManagerPreferences,
  promptManagerPreferences,
} from "../shared/settings";
import {
  analyzeTemplate,
  createDefaultPlaceholder,
  createSamplePromptDraft,
  findPlaceholderOccurrences,
  findTemplateTokenRanges,
  findTokenAtOffset,
  insertTokenAtSelection,
  parseTemplateAnnotatedLines,
  placeholderDisplayName,
  type TemplateSelection,
} from "../shared/template";
import { PromptApplyModal } from "./apply-modal";
import type { PromptLibrary } from "./library";
import { PlaceholderConfigFields, PlaceholderEditorCard } from "./placeholder-editor";
import {
  focusAndSelectTemplateInput,
  TEMPLATE_TYPOGRAPHY_PRESETS,
  TemplateEditor,
} from "./template-editor";
import {
  ActionButton,
  Chip,
  getPlaceholderSwatch,
  getPlaceholderTypeTone,
  isDarkSurface,
  PLACEHOLDER_TYPE_META,
  PlaceholderTypeBadge,
  SectionCard,
  uiStyles,
  type PlaceholderSwatch,
  type ThemeColors,
} from "./ui";

const INSERT_BUTTONS: readonly { type: PlaceholderType; label: string; testID: string }[] = [
  { type: "text", label: "+ 填空", testID: "insert-placeholder-text" },
  { type: "select", label: "+ 多选", testID: "insert-placeholder-select" },
  { type: "checkbox", label: "+ 勾选", testID: "insert-placeholder-checkbox" },
  { type: "optional-line", label: "+ 可选行", testID: "insert-placeholder-optional-line" },
];

const styles = StyleSheet.create({
  page: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  split: {
    flexDirection: "row",
  },
  listPane: {
    width: 264,
    minWidth: 236,
    maxWidth: 300,
    borderRightWidth: StyleSheet.hairlineWidth,
    minHeight: 0,
  },
  listPaneCompact: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  detailPane: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  paneHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  paneTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  paneTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
    flexShrink: 1,
  },
  countPill: {
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: 999,
    borderWidth: 1,
  },
  countText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "600",
    fontFamily: "monospace",
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  controls: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 9,
    minHeight: 34,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 5,
    fontSize: 13,
    lineHeight: 18,
  },
  tagRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  listScroll: {
    padding: 10,
    gap: 8,
  },
  listItem: {
    borderWidth: 1,
    borderLeftWidth: 3,
    borderRadius: 10,
    padding: 10,
    gap: 5,
  },
  listItemTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  listItemTitle: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    flex: 1,
    minWidth: 0,
  },
  listItemDesc: {
    fontSize: 12,
    lineHeight: 16,
  },
  wideWorkspace: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    flexDirection: "row",
  },
  wideEditorColumn: {
    flex: 1.28,
    minWidth: 0,
    minHeight: 0,
    padding: 14,
    gap: 12,
  },
  wideInspectorColumn: {
    flex: 0.92,
    minWidth: 310,
    maxWidth: 460,
    minHeight: 0,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  inspectorHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  inspectorTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    flex: 1,
    minWidth: 0,
  },
  inspectorScroll: {
    padding: 12,
    gap: 10,
  },
  metaCard: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  metaRowTwo: {
    flexDirection: "row",
    gap: 10,
  },
  metaColName: {
    flex: 1.2,
    minWidth: 0,
  },
  metaColTags: {
    flex: 1,
    minWidth: 0,
  },
  compactInput: {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 6,
    fontSize: 13,
    lineHeight: 18,
  },
  templateCardWide: {
    flex: 1,
    minHeight: 0,
    borderWidth: 1,
    borderRadius: 10,
    overflow: "hidden",
  },
  templateCardCompact: {
    borderWidth: 1,
    borderRadius: 10,
    overflow: "hidden",
  },
  templateHeader: {
    flexDirection: "column",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  templateHeaderTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    flexWrap: "wrap",
  },
  sectionHeadingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    flexWrap: "wrap",
  },
  sectionTitleGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  sectionHeading: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
    maxWidth: "100%",
  },
  insertBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 28,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
  },
  insertBtnText: {
    fontSize: 12,
    lineHeight: 15,
    fontWeight: "600",
  },
  modeSegmented: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 8,
    padding: 2,
    gap: 2,
  },
  modeTab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
    minHeight: 26,
  },
  modeTabText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "600",
  },
  cursorContextBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  cursorContextLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  colorDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  cursorContextText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
    flexShrink: 1,
  },
  templateFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    flexWrap: "wrap",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  annotatedBody: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
    minHeight: 180,
  },
  annotatedLine: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingVertical: 2,
    paddingHorizontal: 4,
    borderRadius: 5,
  },
  annotatedOptionalLine: {
    borderLeftWidth: 3,
    paddingLeft: 8,
  },
  lineNumber: {
    width: 24,
    fontSize: 12,
    lineHeight: 26,
    fontFamily: "monospace",
    textAlign: "right",
    flexShrink: 0,
  },
  annotatedLineFlow: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    rowGap: 4,
  },
  annotatedText: {
    fontSize: 15,
    lineHeight: 26,
    fontWeight: "500",
  },
  annotatedTokenPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    marginHorizontal: 2,
    borderRadius: 5,
    borderWidth: 1,
  },
  annotatedTokenText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "700",
  },
  editorScrollCompact: {
    padding: 12,
    gap: 12,
  },
  caption: {
    fontSize: 12,
    lineHeight: 17,
  },
  captionSmall: {
    fontSize: 11,
    lineHeight: 15,
  },
  banner: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    gap: 8,
  },
  bannerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    flexWrap: "wrap",
  },
  emptyCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 28,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: "600",
  },
  emptyCopy: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    maxWidth: 360,
  },
  unusedCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 11,
    gap: 8,
  },
  unusedRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingVertical: 4,
  },
  modalActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 8,
    paddingTop: 10,
  },
  modalHeaderMeta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    flexWrap: "wrap",
    paddingBottom: 10,
    marginBottom: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  keyBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
    borderWidth: 1,
  },
  keyMono: {
    fontSize: 11,
    lineHeight: 15,
    fontFamily: "monospace",
    fontWeight: "600",
  },
});

interface EditorState {
  id: string | null;
  revision: string | null;
  name: string;
  description: string;
  tagsText: string;
  template: string;
  placeholders: PlaceholderDefinition[];
  dirty: boolean;
}

function parseTagsText(text: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of text.split(/[,，\n]/)) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function editorFromRecord(record: PromptRecord): EditorState {
  return {
    id: record.id,
    revision: record.revision,
    name: record.name,
    description: record.description,
    tagsText: record.tags.join(", "),
    template: record.template,
    placeholders: record.placeholders,
    dirty: false,
  };
}

function editorFromDraft(draft: PromptDraft): EditorState {
  return {
    id: null,
    revision: null,
    name: draft.name,
    description: draft.description,
    tagsText: draft.tags.join(", "),
    template: draft.template,
    placeholders: draft.placeholders,
    dirty: true,
  };
}

function blankEditor(): EditorState {
  return {
    id: null,
    revision: null,
    name: "",
    description: "",
    tagsText: "",
    template: "",
    placeholders: [],
    dirty: true,
  };
}

function nextUniqueKey(base: string, existingKeys: ReadonlySet<string>): string {
  if (!existingKeys.has(base)) return base;
  for (let n = 2; n < 999; n++) {
    const candidate = `${base}${n}`;
    if (!existingKeys.has(candidate)) return candidate;
  }
  return `${base}_${Date.now()}`;
}

function scheduleAfterCommit(fn: () => void): void {
  if (typeof globalThis.requestAnimationFrame === "function") {
    globalThis.requestAnimationFrame(() => fn());
  } else {
    setTimeout(fn, 0);
  }
}

function InsertPlaceholderButton({
  colors,
  dark,
  type,
  label,
  testID,
  onPress,
}: {
  colors: ThemeColors;
  dark: boolean;
  type: PlaceholderType;
  label: string;
  testID: string;
  onPress(): void;
}) {
  const tone = getPlaceholderTypeTone(type, dark);
  const meta = PLACEHOLDER_TYPE_META[type];
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`在光标位置插入${meta.label}占位符`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.insertBtn,
        {
          backgroundColor: pressed ? tone.bg : colors.surface0,
          borderColor: pressed ? tone.solid : tone.border,
        },
      ]}
    >
      <Icon name={meta.icon} size={12} color={tone.fg} />
      <Text style={[styles.insertBtnText, { color: tone.fg }]}>{label}</Text>
    </Pressable>
  );
}

export function PromptManagerHub({
  library,
  theme,
  layout,
  host,
  params,
}: PluginScreenProps & { library: PromptLibrary }) {
  const { colors } = theme;
  const dark = useMemo(() => isDarkSurface(colors.surface0), [colors.surface0]);
  const toast = useToast();
  const settingsState = useSettings(promptManagerPreferences);
  const prefs = settingsState.status === "ready" ? settingsState.values : defaultPromptManagerPreferences;
  const useWideSplit = !layout.compact && prefs.wideEditorLayout === "split";
  const useCompactModal = layout.compact && prefs.compactPlaceholderInteraction === "modal";
  const allowCompactAnnotate = layout.compact && prefs.compactAnnotateMode;
  const typography = TEMPLATE_TYPOGRAPHY_PRESETS[prefs.editorFontSize];
  const listState = useSyncExternalStore(library.subscribeList, library.getListState, library.getListState);

  const [query, setQuery] = useState("");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [listCollapsed, setListCollapsed] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [conflictRecord, setConflictRecord] = useState<PromptRecord | null | undefined>(undefined);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  // Editor UX enhancements: cursor sync, card expansion, compact annotate view & modal
  const [activePlaceholderKey, setActivePlaceholderKey] = useState<string | null>(null);
  const [cursorTokenLine, setCursorTokenLine] = useState<number | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [compactTemplateMode, setCompactTemplateMode] = useState<"edit" | "annotate">("edit");
  const [modalPlaceholderKey, setModalPlaceholderKey] = useState<string | null>(null);
  const [locateNotice, setLocateNotice] = useState<string | null>(null);

  const hostId = `screen:${host.id}`;
  const appliedParamRef = useRef<string | null>(null);
  const templateInputRef = useRef<NativeTextInput | null>(null);
  const templateBackdropScrollRef = useRef<NativeScrollView | null>(null);
  const placeholderScrollRef = useRef<NativeScrollView | null>(null);
  const compactScrollRef = useRef<NativeScrollView | null>(null);
  const selectionRef = useRef<TemplateSelection | null>(null);
  const lastCursorHitKeyRef = useRef<string | null>(null);
  const cardOffsetMapRef = useRef<Record<string, number>>({});
  const locateCycleRef = useRef<{ key: string; index: number }>({ key: "", index: -1 });
  const templateCardOffsetRef = useRef<number>(0);

  useEffect(() => library.registerModalHost(hostId), [library, hostId]);

  useEffect(() => {
    void library.refresh().catch(() => {});
  }, [library]);

  // Fallback support when Command Center opened this screen with modal=apply
  useEffect(() => {
    const token = params.modal === "apply" ? `${params.modal}:${params.promptId ?? ""}:${params.ts ?? ""}` : null;
    if (token && appliedParamRef.current !== token) {
      appliedParamRef.current = token;
      library.openApplyModal({
        promptId: params.promptId || undefined,
        preserveCapturedComposer: true,
      });
    }
  }, [library, params.modal, params.promptId, params.ts]);

  // On wide screen, auto-select the first prompt once loaded if nothing is open yet
  useEffect(() => {
    if (!layout.compact && editor === null && listState.status === "ready" && listState.prompts.length > 0) {
      resetEditorSession(editorFromRecord(listState.prompts[0]!));
    }
  }, [layout.compact, editor, listState.status, listState.prompts]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const item of listState.prompts) {
      for (const tag of item.tags) set.add(tag);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [listState.prompts]);

  const filteredPrompts = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return listState.prompts.filter((item) => {
      if (activeTag && !item.tags.includes(activeTag)) return false;
      if (!needle) return true;
      const haystack = `${item.name}\n${item.description}\n${item.tags.join(" ")}\n${item.template}`.toLowerCase();
      return haystack.includes(needle);
    });
  }, [listState.prompts, query, activeTag]);

  const analysis = useMemo(() => {
    if (!editor) return null;
    return analyzeTemplate(editor.template, editor.placeholders);
  }, [editor]);

  const swatchMap = useMemo(() => {
    const map = new Map<string, PlaceholderSwatch>();
    if (!analysis) return map;
    analysis.effectivePlaceholders.forEach((def, index) => {
      map.set(def.key, getPlaceholderSwatch(index, dark));
    });
    return map;
  }, [analysis, dark]);

  const occurrenceCountMap = useMemo(() => {
    const map = new Map<string, number>();
    if (!editor) return map;
    for (const token of findTemplateTokenRanges(editor.template)) {
      if (token.kind === "optional-close") continue;
      map.set(token.key, (map.get(token.key) ?? 0) + 1);
    }
    return map;
  }, [editor?.template]);

  const effectiveCompactMode = allowCompactAnnotate ? compactTemplateMode : "edit";

  const annotatedLines = useMemo(() => {
    if (!editor || effectiveCompactMode !== "annotate") return [];
    return parseTemplateAnnotatedLines(editor.template, editor.placeholders);
  }, [editor, effectiveCompactMode]);

  const templateStats = useMemo(() => {
    if (!editor) return { lines: 0, chars: 0 };
    const chars = editor.template.length;
    const lines = chars === 0 ? 0 : editor.template.split("\n").length;
    return { lines, chars };
  }, [editor?.template]);

  function resetEditorSession(nextEditor: EditorState | null) {
    setEditor(nextEditor);
    setErrorMessage(null);
    setConflictRecord(undefined);
    setActivePlaceholderKey(null);
    setCursorTokenLine(null);
    setCompactTemplateMode("edit");
    setModalPlaceholderKey(null);
    setLocateNotice(null);
    selectionRef.current = null;
    lastCursorHitKeyRef.current = null;
    cardOffsetMapRef.current = {};
    locateCycleRef.current = { key: "", index: -1 };
    if (nextEditor) {
      const parsed = analyzeTemplate(nextEditor.template, nextEditor.placeholders);
      const initialExpanded = new Set<string>();
      if (!layout.compact && parsed.effectivePlaceholders.length > 0 && parsed.effectivePlaceholders.length <= 3) {
        initialExpanded.add(parsed.effectivePlaceholders[0]!.key);
      }
      setExpandedKeys(initialExpanded);
    } else {
      setExpandedKeys(new Set());
    }
  }

  function openExisting(record: PromptRecord) {
    resetEditorSession(editorFromRecord(record));
  }

  function startNewPrompt() {
    resetEditorSession(blankEditor());
  }

  function startSamplePrompt() {
    resetEditorSession(editorFromDraft(createSamplePromptDraft()));
  }

  function patchEditor(patch: Partial<EditorState>) {
    setEditor((prev) => (prev ? { ...prev, ...patch, dirty: true } : prev));
    setErrorMessage(null);
  }

  function upsertPlaceholder(nextDef: PlaceholderDefinition) {
    setEditor((prev) => {
      if (!prev) return prev;
      const exists = prev.placeholders.some((item) => item.key === nextDef.key);
      const nextList = exists
        ? prev.placeholders.map((item) => (item.key === nextDef.key ? nextDef : item))
        : [...prev.placeholders, nextDef];
      return { ...prev, placeholders: nextList, dirty: true };
    });
  }

  function removeUnusedPlaceholder(key: string) {
    setEditor((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        placeholders: prev.placeholders.filter((item) => item.key !== key),
        dirty: true,
      };
    });
  }

  const stackedPlaceholdersOffsetRef = useRef<number>(0);

  function scrollToPlaceholderCard(key: string, shouldExpand = true) {
    setActivePlaceholderKey(key);
    if (shouldExpand) {
      setExpandedKeys((prev) => {
        if (prev.has(key)) return prev;
        const next = new Set(prev);
        next.add(key);
        return next;
      });
    }
    if (useWideSplit) {
      scheduleAfterCommit(() => {
        const y = cardOffsetMapRef.current[key];
        if (typeof y === "number") {
          placeholderScrollRef.current?.scrollTo({ y: Math.max(0, y - 10), animated: true });
        }
      });
    } else {
      scheduleAfterCommit(() => {
        const y = cardOffsetMapRef.current[key];
        if (typeof y === "number") {
          compactScrollRef.current?.scrollTo({
            y: Math.max(0, stackedPlaceholdersOffsetRef.current + y - 10),
            animated: true,
          });
        }
      });
    }
  }

  function handleTemplateSelectionChange(selection: TemplateSelection) {
    selectionRef.current = selection;
    if (!editor) return;
    if (!prefs.cursorSyncPlaceholder) {
      lastCursorHitKeyRef.current = null;
      setCursorTokenLine(null);
      setActivePlaceholderKey(null);
      return;
    }
    const hit = findTokenAtOffset(editor.template, selection.start);
    if (hit) {
      setActivePlaceholderKey(hit.key);
      setCursorTokenLine(hit.lineIndex);
      if (lastCursorHitKeyRef.current !== hit.key) {
        lastCursorHitKeyRef.current = hit.key;
        if (useWideSplit) {
          scrollToPlaceholderCard(hit.key, true);
        }
      }
    } else {
      lastCursorHitKeyRef.current = null;
      setCursorTokenLine(null);
      setActivePlaceholderKey(null);
    }
  }

  function insertPlaceholderToken(type: PlaceholderType) {
    if (!editor) return;
    const existingKeys = new Set<string>([
      ...editor.placeholders.map((item) => item.key),
      ...(analysis?.discovered.map((item) => item.key) ?? []),
    ]);
    const baseName =
      type === "text" ? "变量" : type === "select" ? "选项" : type === "checkbox" ? "开关" : "可选行";
    const key = nextUniqueKey(baseName, existingKeys);
    const def = createDefaultPlaceholder(key, type);
    const inserted = insertTokenAtSelection(
      editor.template,
      prefs.insertAtCursor ? selectionRef.current : null,
      key,
      type,
    );

    selectionRef.current = inserted.selection;
    if (layout.compact && compactTemplateMode === "annotate") {
      setCompactTemplateMode("edit");
    }

    setEditor((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        template: inserted.template,
        placeholders: [...prev.placeholders.filter((item) => item.key !== key), def],
        dirty: true,
      };
    });

    if (prefs.cursorSyncPlaceholder) {
      setActivePlaceholderKey(key);
      lastCursorHitKeyRef.current = key;
    }
    const tokenDisplay = type === "optional-line" ? `{{?${key}}}` : `{{${key}}}`;
    setLocateNotice(
      prefs.insertAtCursor ? `已在光标位置插入 ${tokenDisplay}` : `已在正文末尾插入 ${tokenDisplay}`,
    );

    if (useWideSplit && prefs.cursorSyncPlaceholder) {
      scrollToPlaceholderCard(key, true);
    }

    scheduleAfterCommit(() => {
      focusAndSelectTemplateInput(
        templateInputRef.current,
        inserted.selection,
        inserted.template,
        (y) => {
          templateBackdropScrollRef.current?.scrollTo({ y, animated: false });
        },
        typography.lineHeight,
      );
    });
  }

  function reinsertUnusedPlaceholder(def: PlaceholderDefinition) {
    if (!editor) return;
    const inserted = insertTokenAtSelection(
      editor.template,
      prefs.insertAtCursor ? selectionRef.current : null,
      def.key,
      def.type,
    );
    selectionRef.current = inserted.selection;
    if (layout.compact && compactTemplateMode === "annotate") {
      setCompactTemplateMode("edit");
    }
    patchEditor({ template: inserted.template });
    if (prefs.cursorSyncPlaceholder) {
      setActivePlaceholderKey(def.key);
      lastCursorHitKeyRef.current = def.key;
    }
    const tokenDisplay = def.type === "optional-line" ? `{{?${def.key}}}` : `{{${def.key}}}`;
    setLocateNotice(
      prefs.insertAtCursor ? `已在光标位置插入 ${tokenDisplay}` : `已在正文末尾插入 ${tokenDisplay}`,
    );

    if (useWideSplit && prefs.cursorSyncPlaceholder) {
      scrollToPlaceholderCard(def.key, true);
    }

    scheduleAfterCommit(() => {
      focusAndSelectTemplateInput(
        templateInputRef.current,
        inserted.selection,
        inserted.template,
        (y) => {
          templateBackdropScrollRef.current?.scrollTo({ y, animated: false });
        },
        typography.lineHeight,
      );
    });
  }

  function locatePlaceholderInTemplate(key: string) {
    if (!editor) return;
    const occurrences = findPlaceholderOccurrences(editor.template, key);
    if (occurrences.length === 0) return;

    const prevCycle = locateCycleRef.current;
    const nextIndex = prevCycle.key === key ? (prevCycle.index + 1) % occurrences.length : 0;
    locateCycleRef.current = { key, index: nextIndex };
    const occ = occurrences[nextIndex]!;

    const targetSelection: TemplateSelection = { start: occ.start, end: occ.end };
    selectionRef.current = targetSelection;
    lastCursorHitKeyRef.current = key;
    if (prefs.cursorSyncPlaceholder) {
      setActivePlaceholderKey(key);
      setCursorTokenLine(occ.lineIndex);
    }
    setLocateNotice(
      occurrences.length > 1
        ? `已定位 ${occ.raw} · 第 ${occ.lineIndex + 1} 行（${nextIndex + 1}/${occurrences.length}）`
        : `已定位 ${occ.raw} · 第 ${occ.lineIndex + 1} 行`,
    );

    const syncBackdrop = (y: number) => {
      templateBackdropScrollRef.current?.scrollTo({ y, animated: false });
    };

    if (!useWideSplit) {
      setModalPlaceholderKey(null);
      setCompactTemplateMode("edit");
      scheduleAfterCommit(() => {
        compactScrollRef.current?.scrollTo({ y: Math.max(0, templateCardOffsetRef.current - 8), animated: true });
        focusAndSelectTemplateInput(
          templateInputRef.current,
          targetSelection,
          editor.template,
          syncBackdrop,
          typography.lineHeight,
        );
      });
    } else {
      scheduleAfterCommit(() => {
        focusAndSelectTemplateInput(
          templateInputRef.current,
          targetSelection,
          editor.template,
          syncBackdrop,
          typography.lineHeight,
        );
      });
    }
  }

  function toggleCardExpanded(key: string) {
    if (useCompactModal) {
      setActivePlaceholderKey(key);
      setModalPlaceholderKey(key);
      return;
    }
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleExpandAll() {
    if (!analysis || analysis.effectivePlaceholders.length === 0) return;
    const allExpanded = analysis.effectivePlaceholders.every((item) => expandedKeys.has(item.key));
    if (allExpanded) {
      setExpandedKeys(new Set());
    } else {
      setExpandedKeys(new Set(analysis.effectivePlaceholders.map((item) => item.key)));
    }
  }

  function buildDraftFromEditor(state: EditorState): PromptDraft {
    const parsed = analyzeTemplate(state.template, state.placeholders);
    const combined = [...parsed.effectivePlaceholders, ...parsed.unusedPlaceholders];
    return {
      name: state.name.trim(),
      description: state.description.trim(),
      tags: parseTagsText(state.tagsText),
      template: state.template,
      placeholders: combined,
    };
  }

  async function saveCurrent(overrideRevision?: string | null) {
    if (!editor || saving) return;
    const trimmedName = editor.name.trim();
    if (!trimmedName) {
      setErrorMessage("请先填写 Prompt 名称。");
      return;
    }
    if (trimmedName.length > MAX_PROMPT_NAME_LENGTH) {
      setErrorMessage(`Prompt 名称不能超过 ${MAX_PROMPT_NAME_LENGTH} 字。`);
      return;
    }
    if (editor.template.length > MAX_PROMPT_TEMPLATE_LENGTH) {
      setErrorMessage(`模板正文不能超过 ${MAX_PROMPT_TEMPLATE_LENGTH} 字。`);
      return;
    }

    const draft = buildDraftFromEditor(editor);
    setSaving(true);
    setErrorMessage(null);
    setConflictRecord(undefined);

    try {
      const result = await library.save({
        ...draft,
        id: editor.id ?? undefined,
        expectedRevision: overrideRevision !== undefined ? overrideRevision : editor.revision,
      });
      if (result.status === "saved") {
        setEditor(editorFromRecord(result.prompt));
        toast.show("Prompt 已保存", { variant: "success" });
      } else {
        setConflictRecord(result.current);
        setErrorMessage(
          result.current
            ? "该 Prompt 已被其他客户端更新，可刷新为最新版本或以当前编辑内容覆盖。"
            : "该 Prompt 已在其他客户端被删除，可重新另存为新 Prompt。",
        );
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "保存 Prompt 失败");
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!editor?.id || deleting) return;
    setDeleting(true);
    setErrorMessage(null);
    try {
      const result = await library.remove({ id: editor.id, expectedRevision: editor.revision });
      setDeleteConfirmOpen(false);
      if (result.status === "deleted" || result.status === "not-found") {
        toast.show("已删除 Prompt", { variant: "info" });
        const remaining = library.getListState().prompts.filter((item) => item.id !== editor.id);
        resetEditorSession(!layout.compact && remaining.length > 0 ? editorFromRecord(remaining[0]!) : null);
      } else {
        setConflictRecord(result.current);
        setErrorMessage("该 Prompt 已被其他客户端修改，请先刷新后再决定是否删除。");
      }
    } catch (error) {
      setDeleteConfirmOpen(false);
      setErrorMessage(error instanceof Error ? error.message : "删除 Prompt 失败");
    } finally {
      setDeleting(false);
    }
  }

  function openApplyForCurrent() {
    if (!editor) return;
    const draft = buildDraftFromEditor({
      ...editor,
      name: editor.name.trim() || "未命名 Prompt",
    });
    library.openApplyModal({ draft });
  }

  const activePlaceholderDef = useMemo(() => {
    if (!analysis || !activePlaceholderKey) return null;
    return analysis.effectivePlaceholders.find((item) => item.key === activePlaceholderKey) ?? null;
  }, [analysis, activePlaceholderKey]);

  const modalPlaceholderDef = useMemo(() => {
    if (!analysis || !modalPlaceholderKey) return null;
    return analysis.effectivePlaceholders.find((item) => item.key === modalPlaceholderKey) ?? null;
  }, [analysis, modalPlaceholderKey]);

  const modalPlaceholderDiscovered = useMemo(() => {
    if (!analysis || !modalPlaceholderKey) return undefined;
    return analysis.discovered.find((item) => item.key === modalPlaceholderKey);
  }, [analysis, modalPlaceholderKey]);

  const allExpanded = Boolean(
    analysis &&
      analysis.effectivePlaceholders.length > 0 &&
      analysis.effectivePlaceholders.every((item) => expandedKeys.has(item.key)),
  );

  const showList = layout.compact ? editor === null : !listCollapsed;
  const showDetail = !layout.compact || editor !== null;

  const errorBanner = errorMessage ? (
    <View style={[styles.banner, { backgroundColor: colors.surface1, borderColor: colors.statusDanger }]}>
      <Text accessibilityLiveRegion="polite" style={[styles.caption, { color: colors.statusDanger }]}>
        {errorMessage}
      </Text>
      {conflictRecord !== undefined ? (
        <View style={styles.headerActions}>
          {conflictRecord ? (
            <ActionButton
              colors={colors}
              small
              label="采用最新版本"
              onPress={() => openExisting(conflictRecord)}
            />
          ) : null}
          <ActionButton
            colors={colors}
            small
            variant="primary"
            label={conflictRecord ? "用当前内容覆盖" : "另存为新 Prompt"}
            onPress={() => {
              if (conflictRecord) {
                void saveCurrent(conflictRecord.revision);
              } else {
                setEditor((prev) => (prev ? { ...prev, id: null, revision: null } : prev));
                void saveCurrent(null);
              }
            }}
          />
        </View>
      ) : null}
    </View>
  ) : null;

  const metadataCard = editor ? (
    <View style={[styles.metaCard, { backgroundColor: colors.surface1, borderColor: colors.border }]}>
      {layout.compact ? (
        <>
          <View style={uiStyles.fieldWrap}>
            <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>Prompt 名称 *</Text>
            <TextInput
              testID="prompt-editor-name"
              accessibilityLabel="Prompt 名称"
              placeholder="例如：代码审查模板"
              placeholderTextColor={colors.foregroundMuted}
              value={editor.name}
              onChangeText={(name) => patchEditor({ name })}
              style={[
                styles.compactInput,
                { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
              ]}
            />
          </View>
          <View style={uiStyles.fieldWrap}>
            <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>标签（逗号分隔）</Text>
            <TextInput
              testID="prompt-editor-tags"
              accessibilityLabel="Prompt 标签"
              placeholder="例如：代码审查, 重构"
              placeholderTextColor={colors.foregroundMuted}
              value={editor.tagsText}
              onChangeText={(tagsText) => patchEditor({ tagsText })}
              style={[
                styles.compactInput,
                { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
              ]}
            />
          </View>
          <View style={uiStyles.fieldWrap}>
            <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>简介（可选）</Text>
            <TextInput
              testID="prompt-editor-description"
              accessibilityLabel="Prompt 简介"
              placeholder="说明这个 Prompt 的适用场景"
              placeholderTextColor={colors.foregroundMuted}
              value={editor.description}
              onChangeText={(description) => patchEditor({ description })}
              style={[
                styles.compactInput,
                { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
              ]}
            />
          </View>
        </>
      ) : (
        <>
          <View style={styles.metaRowTwo}>
            <View style={[uiStyles.fieldWrap, styles.metaColName]}>
              <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>Prompt 名称 *</Text>
              <TextInput
                testID="prompt-editor-name"
                accessibilityLabel="Prompt 名称"
                placeholder="例如：代码审查模板"
                placeholderTextColor={colors.foregroundMuted}
                value={editor.name}
                onChangeText={(name) => patchEditor({ name })}
                style={[
                  styles.compactInput,
                  { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
                ]}
              />
            </View>
            <View style={[uiStyles.fieldWrap, styles.metaColTags]}>
              <Text style={[uiStyles.fieldLabel, { color: colors.foreground }]}>标签（逗号分隔）</Text>
              <TextInput
                testID="prompt-editor-tags"
                accessibilityLabel="Prompt 标签"
                placeholder="例如：代码审查, 重构"
                placeholderTextColor={colors.foregroundMuted}
                value={editor.tagsText}
                onChangeText={(tagsText) => patchEditor({ tagsText })}
                style={[
                  styles.compactInput,
                  { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
                ]}
              />
            </View>
          </View>
          <View style={uiStyles.fieldWrap}>
            <Text style={[uiStyles.fieldLabel, { color: colors.foregroundMuted }]}>简介（可选）</Text>
            <TextInput
              testID="prompt-editor-description"
              accessibilityLabel="Prompt 简介"
              placeholder="一句话说明这个 Prompt 的适用场景"
              placeholderTextColor={colors.foregroundMuted}
              value={editor.description}
              onChangeText={(description) => patchEditor({ description })}
              style={[
                styles.compactInput,
                { backgroundColor: colors.surface0, borderColor: colors.border, color: colors.foreground },
              ]}
            />
          </View>
        </>
      )}
    </View>
  ) : null;

  const activeSwatch = activePlaceholderDef ? swatchMap.get(activePlaceholderDef.key) : undefined;

  const templateCard = editor ? (
    <View
      onLayout={(event) => {
        templateCardOffsetRef.current = event.nativeEvent.layout.y;
      }}
      style={[
        useWideSplit ? styles.templateCardWide : styles.templateCardCompact,
        { backgroundColor: colors.surface0, borderColor: colors.border },
      ]}
    >
      <View style={[styles.templateHeader, { backgroundColor: colors.surface1, borderBottomColor: colors.border }]}>
        <View style={styles.templateHeaderTop}>
          <View style={styles.sectionTitleGroup}>
            <Icon name="FileText" size={14} color={colors.accent} />
            <Text style={[styles.sectionHeading, { color: colors.foreground }]}>Prompt 模板正文</Text>
            <View style={[styles.countPill, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
              <Text style={[styles.countText, { color: colors.foregroundMuted }]}>
                {templateStats.lines} 行 · {templateStats.chars} 字
              </Text>
            </View>
          </View>

          {allowCompactAnnotate ? (
            <View style={[styles.modeSegmented, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
              <Pressable
                testID="template-mode-edit"
                accessibilityRole="tab"
                accessibilityState={{ selected: effectiveCompactMode === "edit" }}
                onPress={() => setCompactTemplateMode("edit")}
                style={[
                  styles.modeTab,
                  effectiveCompactMode === "edit" ? { backgroundColor: colors.accent } : null,
                ]}
              >
                <Icon
                  name="PenLine"
                  size={12}
                  color={effectiveCompactMode === "edit" ? colors.accentForeground : colors.foregroundMuted}
                />
                <Text
                  style={[
                    styles.modeTabText,
                    { color: effectiveCompactMode === "edit" ? colors.accentForeground : colors.foregroundMuted },
                  ]}
                >
                  编辑
                </Text>
              </Pressable>
              <Pressable
                testID="template-mode-annotate"
                accessibilityRole="tab"
                accessibilityState={{ selected: effectiveCompactMode === "annotate" }}
                onPress={() => setCompactTemplateMode("annotate")}
                style={[
                  styles.modeTab,
                  effectiveCompactMode === "annotate" ? { backgroundColor: colors.accent } : null,
                ]}
              >
                <Icon
                  name="MousePointerClick"
                  size={12}
                  color={effectiveCompactMode === "annotate" ? colors.accentForeground : colors.foregroundMuted}
                />
                <Text
                  style={[
                    styles.modeTabText,
                    { color: effectiveCompactMode === "annotate" ? colors.accentForeground : colors.foregroundMuted },
                  ]}
                >
                  标注点选
                </Text>
              </Pressable>
            </View>
          ) : !layout.compact ? (
            <View style={styles.toolbar}>
              {INSERT_BUTTONS.map((btn) => (
                <InsertPlaceholderButton
                  key={btn.type}
                  colors={colors}
                  dark={dark}
                  type={btn.type}
                  label={btn.label}
                  testID={btn.testID}
                  onPress={() => insertPlaceholderToken(btn.type)}
                />
              ))}
            </View>
          ) : null}
        </View>

        {layout.compact && effectiveCompactMode === "edit" ? (
          <View style={styles.toolbar}>
            {INSERT_BUTTONS.map((btn) => (
              <InsertPlaceholderButton
                key={btn.type}
                colors={colors}
                dark={dark}
                type={btn.type}
                label={btn.label}
                testID={btn.testID}
                onPress={() => insertPlaceholderToken(btn.type)}
              />
            ))}
          </View>
        ) : null}
      </View>

      {prefs.cursorSyncPlaceholder && activePlaceholderDef && effectiveCompactMode === "edit" ? (
        <View
          testID="prompt-editor-cursor-bar"
          style={[
            styles.cursorContextBar,
            {
              backgroundColor: activeSwatch ? activeSwatch.lineBg : colors.surface1,
              borderBottomColor: activeSwatch ? activeSwatch.border : colors.border,
            },
          ]}
        >
          <View style={styles.cursorContextLeft}>
            <View
              style={[
                styles.colorDot,
                { backgroundColor: activeSwatch ? activeSwatch.solid : colors.accent },
              ]}
            />
            <Text numberOfLines={1} style={[styles.cursorContextText, { color: colors.foreground }]}>
              光标位于：{placeholderDisplayName(activePlaceholderDef)}
              {cursorTokenLine !== null ? ` · 第 ${cursorTokenLine + 1} 行` : ""}
            </Text>
            <View
              style={[
                styles.keyBadge,
                activeSwatch
                  ? { backgroundColor: activeSwatch.bg, borderColor: activeSwatch.border }
                  : { backgroundColor: colors.surface2, borderColor: colors.border },
              ]}
            >
              <Text style={[styles.keyMono, { color: activeSwatch ? activeSwatch.fg : colors.foregroundMuted }]}>
                {activePlaceholderDef.type === "optional-line"
                  ? `{{?${activePlaceholderDef.key}}}`
                  : `{{${activePlaceholderDef.key}}}`}
              </Text>
            </View>
          </View>
          <ActionButton
            colors={colors}
            small
            variant="secondary"
            icon={useCompactModal ? "SlidersHorizontal" : useWideSplit ? "ArrowRight" : "ArrowDown"}
            label={useCompactModal ? "配置此项" : useWideSplit ? "查看右侧配置" : "定位配置项"}
            testID="prompt-editor-cursor-action"
            onPress={() => {
              if (useCompactModal) {
                setModalPlaceholderKey(activePlaceholderDef.key);
              } else {
                scrollToPlaceholderCard(activePlaceholderDef.key, true);
              }
            }}
          />
        </View>
      ) : null}

      {effectiveCompactMode === "annotate" ? (
        <View testID="template-annotated-view" style={styles.annotatedBody}>
          {annotatedLines.length === 0 ? (
            <Text style={[styles.caption, { color: colors.foregroundMuted }]}>
              正文为空，切换到「编辑」输入模板或点击上方按钮插入占位符。
            </Text>
          ) : (
            annotatedLines.map((line) => {
              const optKey = line.controllingOptionalKeys[0];
              const optSwatch = optKey ? swatchMap.get(optKey) : undefined;
              return (
                <View
                  key={line.lineIndex}
                  style={[
                    styles.annotatedLine,
                    optSwatch
                      ? [
                          styles.annotatedOptionalLine,
                          { borderLeftColor: optSwatch.solid, backgroundColor: optSwatch.lineBg },
                        ]
                      : null,
                  ]}
                >
                  <Text
                    style={[
                      styles.lineNumber,
                      { color: colors.foregroundMuted, lineHeight: typography.lineHeight },
                    ]}
                  >
                    {line.lineIndex + 1}
                  </Text>
                  <View style={styles.annotatedLineFlow}>
                    {line.segments.length === 0 ? (
                      <Text
                        style={[
                          styles.annotatedText,
                          {
                            color: colors.foregroundMuted,
                            fontSize: typography.fontSize,
                            lineHeight: typography.lineHeight,
                            fontWeight: typography.fontWeight,
                          },
                        ]}
                      >
                        {" "}
                      </Text>
                    ) : (
                      line.segments.map((seg, segIdx) => {
                        if (!seg.token) {
                          return (
                            <Text
                              key={segIdx}
                              style={[
                                styles.annotatedText,
                                {
                                  color: colors.foreground,
                                  fontSize: typography.fontSize,
                                  lineHeight: typography.lineHeight,
                                  fontWeight: typography.fontWeight,
                                },
                              ]}
                            >
                              {seg.text}
                            </Text>
                          );
                        }
                        const token = seg.token;
                        const swatch = swatchMap.get(token.key);
                        const def = analysis?.effectivePlaceholders.find((item) => item.key === token.key);
                        const displayName = def ? placeholderDisplayName(def) : token.key;
                        return (
                          <Pressable
                            key={segIdx}
                            testID={`annotated-token-${token.key}-${segIdx}`}
                            accessibilityRole="button"
                            accessibilityLabel={`配置占位符 ${displayName}`}
                            onPress={() => {
                              setActivePlaceholderKey(token.key);
                              if (useCompactModal) {
                                setModalPlaceholderKey(token.key);
                              } else {
                                scrollToPlaceholderCard(token.key, true);
                              }
                            }}
                            style={({ pressed }) => [
                              styles.annotatedTokenPill,
                              {
                                backgroundColor: swatch ? swatch.bg : colors.surface2,
                                borderColor: swatch ? (pressed ? swatch.solid : swatch.border) : colors.border,
                                opacity: pressed ? 0.85 : 1,
                              },
                            ]}
                          >
                            <View
                              style={[
                                styles.colorDot,
                                { backgroundColor: swatch ? swatch.solid : colors.accent, width: 6, height: 6 },
                              ]}
                            />
                            <Text
                              style={[
                                styles.annotatedTokenText,
                                {
                                  color: swatch ? swatch.fg : colors.foreground,
                                  fontSize: Math.max(12.5, typography.fontSize - 1),
                                },
                              ]}
                            >
                              {seg.text}
                            </Text>
                          </Pressable>
                        );
                      })
                    )}
                  </View>
                </View>
              );
            })
          )}
        </View>
      ) : (
        <TemplateEditor
          inputRef={templateInputRef}
          backdropScrollRef={templateBackdropScrollRef}
          colors={colors}
          compact={layout.compact}
          autoGrow={!useWideSplit}
          platform={layout.platform}
          fontSizePreset={prefs.editorFontSize}
          highlightPlaceholders={prefs.highlightPlaceholdersInEditor}
          value={editor.template}
          swatchMap={swatchMap}
          activePlaceholderKey={prefs.cursorSyncPlaceholder ? activePlaceholderKey : null}
          onChangeText={(template) => {
            patchEditor({ template });
            setLocateNotice(null);
          }}
          onSelectionChange={handleTemplateSelectionChange}
        />
      )}

      <View style={[styles.templateFooter, { backgroundColor: colors.surface1, borderTopColor: colors.border }]}>
        {locateNotice ? (
          <Text testID="prompt-editor-locate-status" style={[styles.captionSmall, { color: colors.accent, fontWeight: "600" }]}>
            {locateNotice}
          </Text>
        ) : (
          <Text style={[styles.captionSmall, { color: colors.foregroundMuted, flex: 1 }]}>
            {effectiveCompactMode === "annotate"
              ? useCompactModal
                ? "点击正文中的彩色占位符胶囊，直接弹窗配置该项参数。"
                : "点击正文中的彩色占位符胶囊，自动跳转并展开下方配置。"
              : prefs.cursorSyncPlaceholder
                ? "语法：{{名称}} 占位符 · {{?名称}} 行首可选行 · \\{{ 字面量 · 点击占位符联动配置"
                : "语法：{{名称}} 占位符 · {{?名称}} 行首可选行 · \\{{ 字面量"}
          </Text>
        )}
      </View>
    </View>
  ) : null;

  const placeholdersListContent = (
    <>
      {!analysis || analysis.effectivePlaceholders.length === 0 ? (
        <SectionCard colors={colors}>
          <Text style={[styles.caption, { color: colors.foregroundMuted }]}>
            模板中尚未检测到占位符。点击上方「+ 填空 / + 多选 / + 勾选 / + 可选行」或在正文输入 {"{{名称}}"} 即可自动添加。
          </Text>
        </SectionCard>
      ) : (
        analysis.effectivePlaceholders.map((def) => {
          const swatch = swatchMap.get(def.key);
          const count = occurrenceCountMap.get(def.key) ?? 0;
          const isActive = activePlaceholderKey === def.key;
          return (
            <View
              key={def.key}
              onLayout={(event) => {
                cardOffsetMapRef.current[def.key] = event.nativeEvent.layout.y;
              }}
            >
              <PlaceholderEditorCard
                colors={colors}
                compact={layout.compact}
                def={def}
                discovered={analysis.discovered.find((item) => item.key === def.key)}
                swatch={swatch}
                occurrenceCount={count}
                active={prefs.cursorSyncPlaceholder && isActive}
                showCollapsedSummary={prefs.showCollapsedSummary}
                expanded={useCompactModal ? false : expandedKeys.has(def.key)}
                onToggleExpanded={() => toggleCardExpanded(def.key)}
                onLocate={prefs.showLocateButton && count > 0 ? () => locatePlaceholderInTemplate(def.key) : undefined}
                onChange={upsertPlaceholder}
              />
            </View>
          );
        })
      )}

      {analysis && analysis.unusedPlaceholders.length > 0 ? (
        <View
          style={[
            styles.unusedCard,
            { backgroundColor: colors.surface1, borderColor: colors.statusWarning },
          ]}
        >
          <View style={styles.sectionTitleGroup}>
            <Icon name="AlertTriangle" size={13} color={colors.statusWarning} />
            <Text style={[styles.sectionHeading, { color: colors.statusWarning }]}>
              未在正文中引用的配置（{analysis.unusedPlaceholders.length}）
            </Text>
          </View>
          {analysis.unusedPlaceholders.map((def) => (
            <View key={def.key} style={styles.unusedRow}>
              <Text numberOfLines={1} style={[styles.caption, { color: colors.foreground, flex: 1 }]}>
                {def.label ? `${def.label} (${def.key})` : def.key}
              </Text>
              <ActionButton
                colors={colors}
                small
                icon="CornerDownLeft"
                label={prefs.insertAtCursor ? "插入光标处" : "追加到正文"}
                onPress={() => reinsertUnusedPlaceholder(def)}
              />
              <ActionButton
                colors={colors}
                small
                variant="ghost"
                iconOnly
                icon="Trash2"
                accessibilityLabel={`移除未使用的占位符 ${def.key}`}
                onPress={() => removeUnusedPlaceholder(def.key)}
              />
            </View>
          ))}
        </View>
      ) : null}
    </>
  );

  return (
    <View testID="prompt-manager-hub" style={[styles.page, !layout.compact && styles.split, { backgroundColor: colors.surface0 }]}>
      {showList ? (
        <View
          testID="prompt-manager-list-pane"
          style={[
            layout.compact ? styles.listPaneCompact : styles.listPane,
            { backgroundColor: colors.surface1, borderRightColor: colors.border },
          ]}
        >
          <View style={[styles.paneHeader, { borderBottomColor: colors.border }]}>
            <View style={styles.paneTitleRow}>
              <Text accessibilityRole="header" style={[styles.paneTitle, { color: colors.foreground }]}>
                Prompt 模板
              </Text>
              <View style={[styles.countPill, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
                <Text style={[styles.countText, { color: colors.foregroundMuted }]}>
                  {listState.prompts.length}
                </Text>
              </View>
            </View>
            <View style={styles.headerActions}>
              <ActionButton
                colors={colors}
                small
                variant="ghost"
                iconOnly
                icon="RefreshCw"
                accessibilityLabel="刷新 Prompt 列表"
                disabled={listState.status === "loading"}
                onPress={() => { void library.refresh().catch(() => {}); }}
              />
              <ActionButton
                colors={colors}
                small
                variant="primary"
                icon="Plus"
                label="新建"
                testID="prompt-manager-new-btn"
                onPress={startNewPrompt}
              />
            </View>
          </View>

          <View style={[styles.controls, { borderBottomColor: colors.border }]}>
            <View style={[styles.searchBox, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
              <Icon name="Search" size={14} color={colors.foregroundMuted} />
              <TextInput
                testID="prompt-manager-search"
                accessibilityLabel="搜索 Prompt 模板"
                placeholder="搜索名称、说明、标签或正文…"
                placeholderTextColor={colors.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                value={query}
                onChangeText={setQuery}
                style={[styles.searchInput, { color: colors.foreground }]}
              />
              {query ? (
                <ActionButton
                  colors={colors}
                  small
                  variant="ghost"
                  iconOnly
                  icon="X"
                  accessibilityLabel="清除搜索"
                  onPress={() => setQuery("")}
                />
              ) : null}
            </View>

            {allTags.length > 0 ? (
              <View style={styles.tagRow}>
                <Chip
                  colors={colors}
                  compact
                  label="全部"
                  selected={activeTag === null}
                  onPress={() => setActiveTag(null)}
                />
                {allTags.map((tag) => (
                  <Chip
                    key={tag}
                    colors={colors}
                    compact
                    label={`#${tag}`}
                    selected={activeTag === tag}
                    onPress={() => setActiveTag((prev) => (prev === tag ? null : tag))}
                  />
                ))}
              </View>
            ) : null}

            {listState.status === "error" ? (
              <View style={[styles.banner, { backgroundColor: colors.surface0, borderColor: colors.statusDanger }]}>
                <View style={styles.bannerRow}>
                  <Text style={[styles.caption, { color: colors.statusDanger, flex: 1 }]}>
                    {listState.error ?? "读取 Prompt 列表失败"}
                  </Text>
                  <ActionButton
                    colors={colors}
                    small
                    icon="RefreshCw"
                    label="重试"
                    onPress={() => { void library.refresh().catch(() => {}); }}
                  />
                </View>
              </View>
            ) : null}
          </View>

          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.listScroll}>
            {listState.status === "loading" && listState.prompts.length === 0 ? (
              <Text style={[styles.caption, { color: colors.foregroundMuted, padding: 12 }]}>正在读取 Prompt 模板…</Text>
            ) : filteredPrompts.length === 0 ? (
              <View style={styles.emptyCenter}>
                <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
                  {query || activeTag ? "没有匹配的 Prompt" : "还没有 Prompt 模板"}
                </Text>
                <Text style={[styles.emptyCopy, { color: colors.foregroundMuted }]}>
                  {query || activeTag
                    ? "请调整搜索关键词或标签筛选条件。"
                    : layout.compact
                      ? "新建一个模板，使用 {{变量}} 和 {{?可选行}} 定义动态占位符，或一键导入完整示例体验。"
                      : "点击上方「新建」或右侧「导入示例模板」开始创建。"}
                </Text>
                {!query && !activeTag && layout.compact ? (
                  <View style={styles.headerActions}>
                    <ActionButton
                      colors={colors}
                      variant="primary"
                      icon="Plus"
                      label="新建 Prompt"
                      onPress={startNewPrompt}
                    />
                    <ActionButton
                      colors={colors}
                      icon="Sparkles"
                      label="导入示例"
                      testID="prompt-manager-sample-btn"
                      onPress={startSamplePrompt}
                    />
                  </View>
                ) : null}
              </View>
            ) : (
              filteredPrompts.map((item) => {
                const selected = editor?.id === item.id;
                const count = analyzeTemplate(item.template, item.placeholders).effectivePlaceholders.length;
                return (
                  <Pressable
                    key={item.id}
                    testID={`prompt-list-item-${item.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`编辑 Prompt：${item.name}`}
                    accessibilityState={{ selected }}
                    onPress={() => openExisting(item)}
                    style={({ pressed }) => [
                      styles.listItem,
                      {
                        backgroundColor: selected ? colors.surface0 : pressed ? colors.surface2 : colors.surface0,
                        borderColor: selected ? colors.accent : colors.border,
                        borderLeftColor: selected ? colors.accent : colors.border,
                      },
                    ]}
                  >
                    <View style={styles.listItemTop}>
                      <Text numberOfLines={1} style={[styles.listItemTitle, { color: colors.foreground }]}>
                        {item.name}
                      </Text>
                      <ActionButton
                        colors={colors}
                        small
                        variant="ghost"
                        iconOnly
                        icon="Play"
                        accessibilityLabel={`应用 ${item.name}`}
                        testID={`prompt-list-apply-${item.id}`}
                        onPress={() => library.openApplyModal({ promptId: item.id })}
                      />
                    </View>
                    {item.description ? (
                      <Text numberOfLines={2} style={[styles.listItemDesc, { color: colors.foregroundMuted }]}>
                        {item.description}
                      </Text>
                    ) : null}
                    <View style={styles.tagRow}>
                      <View
                        style={[
                          uiStyles.badge,
                          count > 0
                            ? {
                                backgroundColor: getPlaceholderTypeTone("text", dark).bg,
                                borderColor: getPlaceholderTypeTone("text", dark).border,
                              }
                            : { backgroundColor: colors.surface1, borderColor: colors.border },
                        ]}
                      >
                        <Text
                          style={[
                            uiStyles.badgeText,
                            { color: count > 0 ? getPlaceholderTypeTone("text", dark).fg : colors.foregroundMuted },
                          ]}
                        >
                          {count > 0 ? `${count} 个占位符` : "无占位符"}
                        </Text>
                      </View>
                      {item.tags.slice(0, 3).map((tag) => (
                        <View key={tag} style={[uiStyles.badge, { backgroundColor: colors.surface1, borderColor: colors.border }]}>
                          <Text style={[uiStyles.badgeText, { color: colors.foregroundMuted }]}>#{tag}</Text>
                        </View>
                      ))}
                    </View>
                  </Pressable>
                );
              })
            )}
          </ScrollView>
        </View>
      ) : null}

      {showDetail ? (
        <View testID="prompt-manager-detail-pane" style={[styles.detailPane, { backgroundColor: colors.surface0 }]}>
          {!editor ? (
            <View style={styles.emptyCenter}>
              <Text style={[styles.emptyTitle, { color: colors.foreground }]}>选择或新建一个 Prompt</Text>
              <Text style={[styles.emptyCopy, { color: colors.foregroundMuted }]}>
                支持填空、多选/单选（含自填与间隔符）、勾选展开和可选行嵌套占位符；随时在命令中心搜索「插入 Prompt」快速套用。
              </Text>
              <View style={styles.headerActions}>
                <ActionButton colors={colors} variant="primary" icon="Plus" label="新建 Prompt" onPress={startNewPrompt} />
                <ActionButton colors={colors} icon="Sparkles" label="导入示例模板" onPress={startSamplePrompt} />
              </View>
            </View>
          ) : (
            <>
              <View style={[styles.paneHeader, { backgroundColor: colors.surface0, borderBottomColor: colors.border }]}>
                <View style={styles.paneTitleRow}>
                  {layout.compact ? (
                    <ActionButton
                      colors={colors}
                      small
                      variant="ghost"
                      icon="ChevronLeft"
                      label="列表"
                      testID="prompt-manager-back-btn"
                      onPress={() => resetEditorSession(null)}
                    />
                  ) : (
                    <ActionButton
                      colors={colors}
                      small
                      variant="ghost"
                      iconOnly
                      icon={listCollapsed ? "PanelLeftOpen" : "PanelLeftClose"}
                      accessibilityLabel={listCollapsed ? "展开左侧模板列表" : "收起左侧模板列表"}
                      testID="prompt-manager-toggle-list-btn"
                      onPress={() => setListCollapsed((prev) => !prev)}
                    />
                  )}
                  <Text numberOfLines={1} style={[styles.paneTitle, { color: colors.foreground }]}>
                    {editor.name.trim() || (editor.id ? "编辑 Prompt" : "新建 Prompt")}
                  </Text>
                  {editor.dirty ? (
                    <View
                      style={[
                        uiStyles.badge,
                        { backgroundColor: getPlaceholderTypeTone("checkbox", dark).bg, borderColor: colors.statusWarning },
                      ]}
                    >
                      <Text style={[uiStyles.badgeText, { color: colors.statusWarning }]}>未保存</Text>
                    </View>
                  ) : null}
                </View>

                <View style={styles.headerActions}>
                  {!layout.compact && listCollapsed ? (
                    <ActionButton
                      colors={colors}
                      small
                      variant="secondary"
                      icon="Plus"
                      label="新建"
                      testID="prompt-manager-new-btn"
                      onPress={startNewPrompt}
                    />
                  ) : null}
                  <ActionButton
                    colors={colors}
                    small
                    icon="Play"
                    label={layout.compact ? undefined : "应用"}
                    iconOnly={layout.compact}
                    accessibilityLabel="应用并预览当前 Prompt"
                    testID="prompt-editor-apply-btn"
                    onPress={openApplyForCurrent}
                  />
                  {editor.id ? (
                    <ActionButton
                      colors={colors}
                      small
                      variant="danger"
                      icon="Trash2"
                      label={layout.compact ? undefined : "删除"}
                      iconOnly={layout.compact}
                      accessibilityLabel="删除当前 Prompt"
                      disabled={deleting}
                      testID="prompt-editor-delete-btn"
                      onPress={() => setDeleteConfirmOpen(true)}
                    />
                  ) : null}
                  <ActionButton
                    colors={colors}
                    small
                    variant="primary"
                    icon="Save"
                    label={saving ? "保存中…" : "保存"}
                    disabled={saving || !editor.name.trim()}
                    testID="prompt-editor-save-btn"
                    onPress={() => { void saveCurrent(); }}
                  />
                </View>
              </View>

              {useWideSplit ? (
                <View testID="prompt-editor-split" style={styles.wideWorkspace}>
                  <View style={styles.wideEditorColumn}>
                    {errorBanner}
                    {metadataCard}
                    {templateCard}
                  </View>

                  <View
                    testID="prompt-editor-inspector"
                    style={[
                      styles.wideInspectorColumn,
                      { backgroundColor: colors.surface0, borderLeftColor: colors.border },
                    ]}
                  >
                    <View
                      style={[
                        styles.inspectorHeader,
                        { backgroundColor: colors.surface1, borderBottomColor: colors.border },
                      ]}
                    >
                      <View style={styles.inspectorTitleRow}>
                        <Icon name="SlidersHorizontal" size={14} color={colors.accent} />
                        <Text style={[styles.sectionHeading, { color: colors.foreground }]}>占位符配置</Text>
                        <View
                          style={[
                            styles.countPill,
                            { backgroundColor: colors.surface0, borderColor: colors.border },
                          ]}
                        >
                          <Text style={[styles.countText, { color: colors.foreground }]}>
                            {analysis?.effectivePlaceholders.length ?? 0}
                          </Text>
                        </View>
                      </View>
                      {analysis && analysis.effectivePlaceholders.length > 0 ? (
                        <ActionButton
                          colors={colors}
                          small
                          variant="ghost"
                          icon={allExpanded ? "ChevronsDownUp" : "ChevronsUpDown"}
                          label={allExpanded ? "全部收起" : "全部展开"}
                          testID="placeholder-toggle-all-btn"
                          onPress={toggleExpandAll}
                        />
                      ) : null}
                    </View>

                    <ScrollView
                      ref={placeholderScrollRef}
                      keyboardShouldPersistTaps="handled"
                      contentContainerStyle={styles.inspectorScroll}
                    >
                      {placeholdersListContent}
                    </ScrollView>
                  </View>
                </View>
              ) : (
                <ScrollView
                  ref={compactScrollRef}
                  testID="prompt-editor-stacked"
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={layout.compact ? styles.editorScrollCompact : { padding: 14, gap: 14 }}
                >
                  {errorBanner}
                  {metadataCard}
                  {templateCard}

                  <View
                    onLayout={(event) => {
                      stackedPlaceholdersOffsetRef.current = event.nativeEvent.layout.y;
                    }}
                    style={{ gap: 10 }}
                  >
                    <View style={styles.sectionHeadingRow}>
                      <View style={styles.sectionTitleGroup}>
                        <Icon name="SlidersHorizontal" size={14} color={colors.accent} />
                        <Text style={[styles.sectionHeading, { color: colors.foreground }]}>
                          占位符配置（{analysis?.effectivePlaceholders.length ?? 0}）
                        </Text>
                      </View>
                      <View style={styles.headerActions}>
                        {!useCompactModal && analysis && analysis.effectivePlaceholders.length > 0 ? (
                          <ActionButton
                            colors={colors}
                            small
                            variant="ghost"
                            icon={allExpanded ? "ChevronsDownUp" : "ChevronsUpDown"}
                            label={allExpanded ? "全部收起" : "全部展开"}
                            testID="placeholder-toggle-all-btn"
                            onPress={toggleExpandAll}
                          />
                        ) : (
                          <Text style={[styles.captionSmall, { color: colors.foregroundMuted }]}>
                            {useCompactModal
                              ? prefs.showLocateButton
                                ? "点击卡片弹窗配置 · 图标可定位正文"
                                : "点击卡片弹窗配置"
                              : "点击卡片展开配置"}
                          </Text>
                        )}
                      </View>
                    </View>
                    {placeholdersListContent}
                  </View>
                </ScrollView>
              )}
            </>
          )}
        </View>
      ) : null}

      <Modal
        open={useCompactModal && modalPlaceholderDef !== null}
        title={modalPlaceholderDef ? `配置占位符：${placeholderDisplayName(modalPlaceholderDef)}` : "配置占位符"}
        onOpenChange={(next) => {
          if (!next) setModalPlaceholderKey(null);
        }}
      >
        <Modal.Content style={{ backgroundColor: colors.surface1 }}>
          {modalPlaceholderDef ? (
            <View testID="placeholder-config-modal" style={{ gap: 10 }}>
              <View style={[styles.modalHeaderMeta, { borderBottomColor: colors.border }]}>
                <View style={styles.sectionTitleGroup}>
                  <View
                    style={[
                      styles.colorDot,
                      {
                        backgroundColor:
                          swatchMap.get(modalPlaceholderDef.key)?.solid ?? colors.accent,
                      },
                    ]}
                  />
                  <View
                    style={[
                      styles.keyBadge,
                      swatchMap.get(modalPlaceholderDef.key)
                        ? {
                            backgroundColor: swatchMap.get(modalPlaceholderDef.key)!.bg,
                            borderColor: swatchMap.get(modalPlaceholderDef.key)!.border,
                          }
                        : { backgroundColor: colors.surface2, borderColor: colors.border },
                    ]}
                  >
                    <Text
                      style={[
                        styles.keyMono,
                        { color: swatchMap.get(modalPlaceholderDef.key)?.fg ?? colors.foregroundMuted },
                      ]}
                    >
                      {modalPlaceholderDef.type === "optional-line"
                        ? `{{?${modalPlaceholderDef.key}}}`
                        : `{{${modalPlaceholderDef.key}}}`}
                    </Text>
                  </View>
                  <PlaceholderTypeBadge
                    colors={colors}
                    type={modalPlaceholderDef.type}
                    multiple={modalPlaceholderDef.type === "select" ? modalPlaceholderDef.multiple : undefined}
                  />
                </View>

                {prefs.showLocateButton && (occurrenceCountMap.get(modalPlaceholderDef.key) ?? 0) > 0 ? (
                  <ActionButton
                    colors={colors}
                    small
                    icon="LocateFixed"
                    label="定位正文"
                    testID="placeholder-modal-locate-btn"
                    onPress={() => locatePlaceholderInTemplate(modalPlaceholderDef.key)}
                  />
                ) : null}
              </View>

              <PlaceholderConfigFields
                colors={colors}
                compact
                def={modalPlaceholderDef}
                discovered={modalPlaceholderDiscovered}
                onChange={upsertPlaceholder}
              />

              <View style={styles.modalActions}>
                <ActionButton
                  colors={colors}
                  variant="primary"
                  icon="Check"
                  label="完成"
                  testID="placeholder-modal-done-btn"
                  onPress={() => setModalPlaceholderKey(null)}
                />
              </View>
            </View>
          ) : null}
        </Modal.Content>
      </Modal>

      <Modal
        open={deleteConfirmOpen}
        title="删除 Prompt"
        onOpenChange={(next) => {
          if (!next && !deleting) setDeleteConfirmOpen(false);
        }}
      >
        <Modal.Content style={{ backgroundColor: colors.surface1 }}>
          <Text style={[styles.caption, { color: colors.foreground }]}>
            确定删除「{editor?.name.trim() || "该 Prompt"}」吗？删除后无法恢复。
          </Text>
          <View style={styles.modalActions}>
            <ActionButton colors={colors} label="取消" disabled={deleting} onPress={() => setDeleteConfirmOpen(false)} />
            <ActionButton
              colors={colors}
              variant="danger"
              icon="Trash2"
              label={deleting ? "正在删除…" : "确认删除"}
              disabled={deleting}
              testID="prompt-editor-delete-confirm"
              onPress={() => { void confirmDelete(); }}
            />
          </View>
        </Modal.Content>
      </Modal>

      <PromptApplyModal library={library} theme={theme} layout={layout} hostId={hostId} />
    </View>
  );
}
